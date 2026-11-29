"""A durable line in front of the engine: Cloud Tasks (infra/README.md "Scale").

The in-memory line (app/engine_gate.py) lives in one api instance and inside the person's
request: close the app while in line and the check-in is never measured. With ENGINE_QUEUE=tasks,
an analyze request that finds no free slot there is put in a Cloud Tasks queue instead and the
request answers 409 "in line" at once. The queue calls POST /v1/internal/analyze-task (this
module's route; OIDC token of sa-tasks, audience = the route's URL) at the rate its
--max-concurrent-dispatches allows, which is the engine's instance count, and that call runs the
same analysis.run as the route does. The session shows stage "queued" with a place meanwhile.

Cloud Tasks is called over REST with the api's own credentials (google-auth is already a
dependency), so no new package is added.

Failure paths:
  - the engine is busy everywhere for 150 s: answer 503, the queue retries with backoff
    (queue --max-attempts) and the session keeps showing "queued".
  - any other engine failure: the session is marked failed (analysis.run), the daily analysis is
    refunded, answer 200 (nothing to retry).
  - a task delivered twice (Cloud Tasks is at-least-once): the second finds the session done and
    does nothing; two at the same moment would both measure it (same result written twice).
  - the person deleted their data meanwhile: answer 200, nothing to do.
  - the task cannot be created (queue API down): the caller falls back to the in-memory line.
"""

import base64
import json
import logging
import time
import uuid
from datetime import UTC, datetime
from typing import Any

import google.auth
from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel

from app import analysis, engine, engine_gate, limits
from app.settings import Settings, get_settings
from app.store import Store, get_store

log = logging.getLogger("willow.tasks_queue")

router = APIRouter(prefix="/v1/internal", tags=["internal"])

API = "https://cloudtasks.googleapis.com/v2"
# only v2beta3 reads a queue's stats (tasksCount); creating tasks is the stable v2
STATS_API = "https://cloudtasks.googleapis.com/v2beta3"
_SCOPES = ["https://www.googleapis.com/auth/cloud-platform"]
# A transient engine failure is tried again by the queue this many times, then the check-in fails.
MAX_TRANSIENT_RETRIES = 3
# Cloud Run cuts a request off at 300 s; the task is given the same.
DISPATCH_DEADLINE_S = 300


def enabled(settings: Settings) -> bool:
    return settings.engine_queue == "tasks" and bool(settings.tasks_url)


class QueueUnavailable(Exception):
    """The task could not be created; the caller uses the in-memory line instead."""


_session = None


def _call(method: str, url: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
    """One Cloud Tasks REST call as the api service account. Tests replace this function."""
    global _session
    if _session is None:
        from google.auth.transport.requests import AuthorizedSession

        creds, _ = google.auth.default(scopes=_SCOPES)
        _session = AuthorizedSession(creds)
    res = _session.request(method, url, json=body, timeout=10)
    if res.status_code == 409:  # ALREADY_EXISTS: this task is in the queue already
        return {"already_exists": True}
    res.raise_for_status()
    return res.json() if res.content else {}


def _queue_path(settings: Settings) -> str:
    return (
        f"projects/{settings.project_id}/locations/{settings.tasks_location}"
        f"/queues/{settings.tasks_queue}"
    )


def depth(settings: Settings) -> int | None:
    """Tasks waiting in the queue now (its realtime stats), or None when they cannot be read."""
    try:
        queue = _call("GET", f"{STATS_API}/{_queue_path(settings)}?readMask=stats")
        return int(queue.get("stats", {}).get("tasksCount", 0))
    except Exception:
        log.warning("could not read the queue depth")
        return None


def place(settings: Settings, ahead: int | None) -> dict[str, int | bool]:
    """The place shown: the tasks ahead (+1), and whole rounds of the queue's concurrency.
    `durable`: the queue holds the place, so the person can close the app (web checkin/queue.ts)."""
    position = (ahead or 0) + 1
    rounds = -(-position // max(1, settings.tasks_concurrency))
    return {
        "position": position,
        "eta_s": round(rounds * engine_gate.DEFAULT_EXPECTED_S),
        "durable": True,
    }


def enqueue(settings: Settings, uid: str, session_id: str) -> None:
    """Put one analysis in the queue. QueueUnavailable on failure.

    The task name is unique per ask (the session claim already lets only one ask through at a
    time), so a check-in tried again after a failure is not refused as a duplicate name."""
    if not settings.tasks_url:
        raise QueueUnavailable("TASKS_URL is not set")
    body = json.dumps({"uid": uid, "session_id": session_id}).encode()
    task = {
        "name": f"{_queue_path(settings)}/tasks/a{int(time.time() * 1000)}-{uuid.uuid4().hex[:8]}",
        "dispatchDeadline": f"{DISPATCH_DEADLINE_S}s",
        "httpRequest": {
            "url": settings.tasks_url,
            "httpMethod": "POST",
            "headers": {"Content-Type": "application/json"},
            "body": base64.b64encode(body).decode(),
            "oidcToken": {
                "serviceAccountEmail": settings.tasks_service_account,
                "audience": settings.tasks_audience or settings.tasks_url,
            },
        },
    }
    try:
        _call("POST", f"{API}/{_queue_path(settings)}/tasks", {"task": task})
    except Exception as exc:
        log.exception("could not enqueue %s/%s", uid, session_id)
        raise QueueUnavailable(str(exc)) from exc


def _from_tasks(
    authorization: str | None = Header(default=None),
    settings: Settings = Depends(get_settings),
) -> None:
    """Only Cloud Tasks' OIDC token (audience = this route's URL, service account sa-tasks).
    Unlike the scheduler routes this is checked in dev mode too: it has no dev shortcut."""
    if not settings.tasks_url:
        raise HTTPException(503, {"code": "unavailable", "message": "Queued runs are not set up."})
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, {"code": "unauthenticated", "message": "Bearer token required"})
    from google.auth.transport import requests as g_requests
    from google.oauth2 import id_token

    try:
        claims = id_token.verify_oauth2_token(
            authorization.split(" ", 1)[1].strip(),
            g_requests.Request(),
            audience=settings.tasks_audience or settings.tasks_url,
        )
    except Exception as exc:
        raise HTTPException(401, {"code": "unauthenticated", "message": "Invalid token"}) from exc
    if claims.get("email") != settings.tasks_service_account or not claims.get("email_verified"):
        raise HTTPException(403, {"code": "forbidden", "message": "Not the task queue"})


class AnalyzeTask(BaseModel):
    uid: str
    session_id: str


@router.post("/analyze-task", dependencies=[Depends(_from_tasks)])
def run_task(
    task: AnalyzeTask,
    retry_count: int = Header(default=0, alias="X-CloudTasks-TaskRetryCount"),
    settings: Settings = Depends(get_settings),
    store: Store = Depends(get_store),
) -> dict[str, Any]:
    """Cloud Tasks: measure one queued check-in (it was claimed "processing" when queued)."""
    started = time.monotonic()
    uid, sid = task.uid, task.session_id
    doc = store.session_get(uid, sid)
    if doc is None:
        return {"ok": True, "note": "session gone"}
    if doc.get("status") == "done":
        return {"ok": True, "note": "already measured"}
    if doc.get("status") != "processing":
        return {"ok": True, "note": f"not queued (status {doc.get('status')})"}
    try:
        analysis.run(
            store,
            settings.bucket,
            uid,
            sid,
            doc,
            started=started,
            queued=True,
            retry_ok=retry_count < MAX_TRANSIENT_RETRIES,
        )
    except engine.EngineError as exc:
        if exc.busy or (
            retry_count < MAX_TRANSIENT_RETRIES and exc.code in analysis.TRANSIENT_CODES
        ):
            # every engine instance taken for 150 s: the queue tries again later (backoff)
            try:
                store.session_update(uid, sid, {"stage": "queued"})
            except Exception:
                log.warning("could not show %s/%s as queued again", uid, sid)
            raise HTTPException(503, {"code": "busy", "message": "engine busy"}) from exc
        limits.refund(store, uid, "analyze")  # our failure: no daily analysis spent
        return {"ok": False, "code": exc.code}
    except analysis.SessionGone:
        return {"ok": True, "note": "session deleted meanwhile"}
    except Exception:
        log.exception("queued analysis crashed for %s/%s", uid, sid)
        current = store.session_get(uid, sid) or {}
        if current.get("status") != "done":
            limits.refund(store, uid, "analyze")
            try:
                store.session_update(
                    uid,
                    sid,
                    {
                        "status": "failed",
                        "error": {"code": "internal", "message": engine.GENERIC_MESSAGE},
                        "stage": None,
                        "queue": None,
                    },
                )
            except Exception:
                log.exception("could not mark %s/%s failed", uid, sid)
        return {"ok": False, "code": "internal"}
    return {"ok": True}


def queued_fields(position: dict[str, int | bool]) -> dict[str, Any]:
    """What the session shows while its task waits."""
    return {
        "stage": "queued",
        "queue": position,
        "queue_since": datetime.now(UTC),
        "queued_by": "tasks",
    }
