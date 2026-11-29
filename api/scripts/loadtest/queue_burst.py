"""N check-ins at once through a TEMPORARY api queueing with Cloud Tasks (infra/README.md "Scale").

Never aim it at willow-api. It needs a private temporary api (willow-api-burst: AUTH_MODE=dev,
ENGINE_QUEUE=tasks, its own queue, ENGINE_URL = a temporary engine copy) called with an identity
token, because AUTH_MODE=dev trusts X-Dev-Uid and must never be on a public service.

  seed     N sessions under users/lt_qb_NNN in the real Firestore, each pointing at the demo
           sample's five face photos (read only) with no_ai set, so Gemini is not part of the test
  run      everyone presses Measure at the same instant. A person whose request is answered
           "in line" (409 queued) closes the app: they never ask again, and the queue alone must
           measure them. A person whose request runs inline stays until it answers. Done times
           come from the sessions' `analyzed_at`, read from Firestore, not from the clients.
  cleanup  deletes users/lt_qb_* (Firestore, recursively), results/lt_qb_* and loadtest/ objects
           in the bucket, and takes back the N analyses the run added to today's global count

    cd api && uv run python scripts/loadtest/queue_burst.py seed run --people 200 \
        --api https://willow-api-burst-879839118100.us-central1.run.app --out results/<file>.json
    uv run python scripts/loadtest/queue_burst.py cleanup --people 200
"""

import argparse
import asyncio
import json
import subprocess
import sys
import time
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

PROJECT = "willow-511508"
BUCKET = f"{PROJECT}-captures"
FRAMES = [f"gs://{BUCKET}/demo/samples/mei_face_week1/frame_{i}.jpg" for i in range(1, 6)]
GIVE_UP_S = 20 * 60


def uid_of(i: int) -> str:
    return f"lt_qb_{i:04d}"


def sid_of(i: int) -> str:
    return f"s_20261129_{i + 0x51000000:08x}"


def pct(values: list[float], p: float) -> float | None:
    if not values:
        return None
    s = sorted(values)
    return round(s[min(len(s) - 1, max(0, round(p / 100 * len(s) + 0.5) - 1))], 1)


def db():
    from google.cloud import firestore

    return firestore.Client(project=PROJECT)


def seed(n: int) -> None:
    client = db()
    now = datetime.now(UTC)
    batch = client.batch()
    for i in range(1, n + 1):
        batch.set(
            client.document(f"users/{uid_of(i)}/sessions/{sid_of(i)}"),
            {
                "site": "face_full",
                "capture_mode": "uncalibrated",
                "n_frames": 5,
                "created_at": now,
                "status": "uploading",
                "is_baseline": False,
                "frame_uris": FRAMES,
                "content_types": ["image/jpeg"] * 5,
                "no_ai": True,
            },
        )
        if i % 400 == 0:
            batch.commit()
            batch = client.batch()
    batch.commit()
    print(f"seeded {n} sessions", flush=True)


def identity_token() -> str:
    return subprocess.run(
        ["gcloud", "auth", "print-identity-token"], capture_output=True, text=True, check=True
    ).stdout.strip()


async def person(i: int, http: httpx.AsyncClient, tok: str, t0: float) -> dict:
    h = {"Authorization": f"Bearer {tok}", "X-Dev-Uid": uid_of(i)}
    out = {"i": i}
    try:
        r = await http.post(f"/v1/sessions/{sid_of(i)}/analyze", headers=h, timeout=150)
    except httpx.HTTPError as exc:
        return {**out, "answer": type(exc).__name__, "answered_s": round(time.monotonic() - t0, 1)}
    body = r.json() if "json" in r.headers.get("content-type", "") else {}
    detail = (body.get("detail") or {}) if isinstance(body, dict) else {}
    answer = (
        "inline_done"
        if r.status_code == 200
        else "queued_closed"
        if r.status_code == 409 and detail.get("queued")
        else f"http_{r.status_code}"
    )
    return {
        **out,
        "answer": answer,
        "answered_s": round(time.monotonic() - t0, 1),
        "position": detail.get("position"),
    }


def read_sessions(client, n: int) -> dict[int, dict]:
    refs = [client.document(f"users/{uid_of(i)}/sessions/{sid_of(i)}") for i in range(1, n + 1)]
    return {
        int(snap.reference.path.split("/")[1].rsplit("_", 1)[1]): snap.to_dict() or {}
        for snap in client.get_all(refs)
        if snap.exists
    }


async def run(args: argparse.Namespace) -> None:
    n = args.people
    tok = identity_token()
    client = db()
    async with httpx.AsyncClient(
        base_url=args.api, limits=httpx.Limits(max_connections=n + 10)
    ) as http:
        warm = await http.get("/v1/health", headers={"Authorization": f"Bearer {tok}"}, timeout=120)
        print("api health", warm.status_code, flush=True)
        t0 = time.monotonic()
        t0_wall = datetime.now(UTC)
        started = t0_wall.isoformat()
        people = [asyncio.create_task(person(i, http, tok, t0)) for i in range(1, n + 1)]
        done_at: dict[int, float] = {}
        failed: dict[int, str] = {}
        last_progress, last_change = (0, 0), time.monotonic()
        while time.monotonic() - t0 < GIVE_UP_S:
            await asyncio.sleep(5)
            for i, d in read_sessions(client, n).items():
                if i in done_at or i in failed:
                    continue
                if d.get("status") == "done" and d.get("analyzed_at"):
                    done_at[i] = (d["analyzed_at"] - t0_wall).total_seconds()
                elif d.get("status") == "failed":
                    failed[i] = (d.get("error") or {}).get("code", "failed")
            print(
                f"t={time.monotonic() - t0:5.0f}s done={len(done_at)} failed={len(failed)}",
                flush=True,
            )
            if len(done_at) + len(failed) >= n and all(p.done() for p in people):
                break
            progress = (len(done_at), len(failed))
            if progress != last_progress:
                last_progress, last_change = progress, time.monotonic()
            if all(p.done() for p in people) and time.monotonic() - last_change > 90:
                break  # nothing moved for 90 s, every client answered: the rest never started
        answers = [p.result() for p in people if p.done()]
        for p in people:
            p.cancel()
    by_answer = Counter(a["answer"] for a in answers)
    closed = {a["i"] for a in answers if a["answer"] == "queued_closed"}
    e2e = sorted(done_at.values())
    closed_e2e = sorted(done_at[i] for i in closed if i in done_at)
    summary = {
        "date": started[:10],
        "started_at": started,
        "people": n,
        "answers": dict(by_answer),
        "measured_total": len(done_at),
        "failed": len(failed),
        "never_started": n - len(done_at) - len(failed),
        "failed_codes": dict(Counter(failed.values())),
        "queued_then_closed": len(closed),
        "queued_closed_and_measured": len(closed_e2e),
        "wall_s": round(max(e2e, default=0), 1),
        "e2e_s": {
            "p50": pct(e2e, 50),
            "p95": pct(e2e, 95),
            "p99": pct(e2e, 99),
            "max": max(e2e, default=None),
        },
        "queued_closed_e2e_s": {
            "p50": pct(closed_e2e, 50),
            "p95": pct(closed_e2e, 95),
            "max": max(closed_e2e, default=None),
        },
        "answered_s_p95": pct([a["answered_s"] for a in answers], 95),
        "max_position": max((a.get("position") or 0 for a in answers), default=None),
        "per_hour": round(len(done_at) / max(e2e, default=1) * 3600) if e2e else None,
    }
    Path(args.out).write_text(
        json.dumps(
            {**summary, "answers_list": answers, "done_at_s": done_at}, indent=1, default=str
        )
    )
    print(json.dumps(summary, indent=1), flush=True)


def cleanup(n: int) -> None:
    from google.cloud import firestore

    client = db()
    removed = 0
    for i in range(1, n + 1):
        ref = client.document(f"users/{uid_of(i)}")
        client.recursive_delete(ref)
        removed += 1
    print(f"deleted {removed} lt_qb users (Firestore, recursive)", flush=True)
    # one object at a time is far too slow (a check-in writes dozens of files)
    for url in (f"gs://{BUCKET}/results/lt_qb_*", f"gs://{BUCKET}/loadtest/**"):
        subprocess.run(["gcloud", "storage", "rm", "-r", url, "--quiet"], check=False)
    day = datetime.now(UTC).date().isoformat()
    ref = client.document(f"users/_global/usage/{day}")
    before = (ref.get().to_dict() or {}).get("analyze", 0)
    print(f"global analyze count today before correction: {before}", flush=True)
    if args_correction:
        ref.set({"analyze": firestore.Increment(-args_correction)}, merge=True)
        after = (ref.get().to_dict() or {}).get("analyze", 0)
        print(f"after taking back {args_correction}: {after}", flush=True)


args_correction = 0

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("steps", nargs="+", choices=["seed", "run", "cleanup"])
    ap.add_argument("--people", type=int, default=200)
    ap.add_argument("--api")
    ap.add_argument("--out", default="results/queue-burst.json")
    ap.add_argument(
        "--take-back",
        type=int,
        default=0,
        help="analyses to subtract from today's global count (cleanup)",
    )
    a = ap.parse_args()
    args_correction = a.take_back
    for step in a.steps:
        if step == "seed":
            seed(a.people)
        elif step == "run":
            asyncio.run(run(a))
        else:
            cleanup(a.people)
