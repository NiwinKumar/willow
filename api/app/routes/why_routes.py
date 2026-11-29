"""Why did it change? (app/hypotheses.py): the person's own route and the demo journey's."""

import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException

from app import demo, hypotheses
from app.auth import AuthUser, current_user
from app.settings import get_settings
from app.store import Store, get_store

router = APIRouter(prefix="/v1", tags=["why"])

SESSION_ID = re.compile(r"^[A-Za-z0-9_\-]{1,64}$")
METRIC_ID = re.compile(r"^[a-z_]{2,32}$")


def _not_found() -> HTTPException:
    return HTTPException(404, {"code": "not_found", "message": "no reading to explain"})


def _latest_face(store: Store, uid: str) -> str | None:
    """The person's latest finished face check-in ("latest" in the path, for Wisp)."""
    rows = [
        (str(d.get("created_at")), sid)
        for sid, d in store.sessions_list(uid)
        if d.get("site") == "face_full" and d.get("status") == "done"
    ]
    return max(rows)[1] if rows else None


def _answer(store: Store, uid: str, session_id: str, metric_id: str, action: str) -> dict:
    if not METRIC_ID.match(metric_id) or not SESSION_ID.match(session_id):
        raise _not_found()
    if session_id == "latest":
        session_id = _latest_face(store, uid) or ""
    doc = store.session_get(uid, session_id) if session_id else None
    if doc is None:
        raise _not_found()
    out = hypotheses.explain_change(store, uid, session_id, doc, metric_id, action=action)
    if out is None:
        raise _not_found()
    return out


@router.get("/sessions/{session_id}/why/{metric_id}")
def why_changed(
    session_id: str,
    metric_id: str,
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> dict[str, Any]:
    """What might explain a reading's change: Gemini proposes, statistics test, only the
    supported explanations are shown (each with its test)."""
    return _answer(store, user.uid, session_id, metric_id, "why_changed")


@router.get("/demo/why/{session_id}/{metric_id}")
def demo_why_changed(
    session_id: str, metric_id: str, store: Store = Depends(get_store)
) -> dict[str, Any]:
    """The same on the demo journey (Mei), read-only: one shared cap, kept an hour per reading."""
    uid = get_settings().demo_user_id
    return demo._cached(
        f"why:{uid}:{session_id}:{metric_id}",
        3600,
        lambda: _answer(store, uid, session_id, metric_id, "demo_why_changed"),
    )
