"""N face analyses sent to a temporary Cloud Run copy of the engine at the same moment.

Measures Cloud Run itself (instances starting, queueing, the engine's own timings), where
engine_pool.py only imitates it. Never aim it at willow-engine (production): deploy a copy first,
    gcloud run deploy willow-engine-burst --image <live engine image> --no-allow-unauthenticated
and delete it afterwards.

Frames are read from the bucket's demo samples (read-only); the engine writes its previews and
crops under gs://<bucket>/loadtest/<run>/ only, which the operator deletes after the run.

With --retry-busy, like the api's line (app/engine_gate.py), a 429/503 or Cloud Run's own
"no available instance" 500 is asked again after 3 s, within WAIT_S. Each ask is logged, so the
refusals are counted, not hidden.

    cd api && uv run python scripts/loadtest/cloudrun_burst.py --url <burst service url> \
        --people 50 --out scripts/loadtest/results/<day>-cloudrun-burst50.json
"""

import argparse
import asyncio
import json
import statistics
import subprocess
import time
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path

import httpx

BUCKET = "willow-511508-captures"
FRAMES = [f"gs://{BUCKET}/demo/samples/mei_face_week1/frame_{i}.jpg" for i in range(1, 6)]
WAIT_S = 280.0  # the api's own wait for the engine (app/engine.py ENGINE_TIMEOUT_S)
RETRY_S = 3.0


def pct(values: list[float], p: float) -> float | None:
    if not values:
        return None
    s = sorted(values)
    return round(s[min(len(s) - 1, max(0, round(p / 100 * len(s) + 0.5) - 1))], 1)


def token() -> str:
    return subprocess.run(
        ["gcloud", "auth", "print-identity-token"], capture_output=True, text=True, check=True
    ).stdout.strip()


async def person(
    i: int, client: httpx.AsyncClient, run: str, tok: str, t0: float, retry: bool
) -> dict:
    sid = f"lt_{run}_{i:03d}"
    body = {
        "schema_version": "1.0",
        "session_id": sid,
        "user_id": "loadtest",
        "site": "face_full",
        "capture_mode": "uncalibrated",
        "frames": [{"uri": u, "content_type": "image/jpeg"} for u in FRAMES],
        "baseline": None,
        "baseline_reference": None,
        "output_prefix": f"gs://{BUCKET}/loadtest/{run}/{sid}",
        "options": {"compute_overlays": True, "max_candidates": 40},
    }
    asks = []
    first = time.monotonic()
    while True:
        a0 = time.monotonic()
        try:
            r = await client.post(
                "/v1/analyze", json=body, headers={"Authorization": f"Bearer {tok}"}, timeout=300
            )
            status, res = r.status_code, (r.json() if r.status_code == 200 else None)
            if status == 500 and "waiting too long for an available instance" in r.text:
                status = "500_no_instance"  # Cloud Run's own answer after ~10 s when all are taken
        except httpx.HTTPError as exc:
            status, res = type(exc).__name__, None
        asks.append(
            {
                "start_s": round(a0 - t0, 2),
                "end_s": round(time.monotonic() - t0, 2),
                "status": status,
            }
        )
        if (
            status in (429, 503) or (retry and status == "500_no_instance")
        ) and time.monotonic() - first < WAIT_S:
            await asyncio.sleep(RETRY_S)
            continue
        break
    return {
        "i": i,
        "ok": status == 200,
        "status": status,
        "e2e_s": round(time.monotonic() - first, 2),
        "asks": asks,
        "timings_ms": (res or {}).get("timings_ms"),
        "engine_version": (res or {}).get("engine_version"),
    }


async def main(args: argparse.Namespace) -> None:
    run = datetime.now(UTC).strftime("burst%H%M%S")
    tok = token()
    async with httpx.AsyncClient(base_url=args.url) as client:
        warm = await client.get(
            "/v1/health", headers={"Authorization": f"Bearer {tok}"}, timeout=120
        )
        print("health", warm.status_code, flush=True)  # the first instance's cold start, not timed
        t0 = time.monotonic()
        started = datetime.now(UTC).isoformat()
        out = await asyncio.gather(
            *(person(i, client, run, tok, t0, args.retry_busy) for i in range(args.people))
        )
        wall = time.monotonic() - t0
    ok = [o for o in out if o["ok"]]
    e2e = [o["e2e_s"] for o in ok]
    engine_s = [
        o["timings_ms"]["request"] / 1000
        for o in ok
        if o["timings_ms"] and "request" in o["timings_ms"]
    ]
    asks = [a for o in out for a in o["asks"]]
    summary = {
        "date": started[:10],
        "started_at": started,
        "run": run,
        "people": args.people,
        "succeeded": len(ok),
        "failed": len(out) - len(ok),
        "errors": dict(Counter(str(o["status"]) for o in out if not o["ok"])),
        "answered_busy": sum(1 for a in asks if a["status"] in (429, 503, "500_no_instance")),
        "asks_total": len(asks),
        "wall_s": round(wall, 1),
        "throughput_per_min": round(len(ok) / wall * 60, 2),
        "e2e_s": {
            "p50": pct(e2e, 50),
            "p95": pct(e2e, 95),
            "p99": pct(e2e, 99),
            "max": max(e2e, default=None),
        },
        "engine_request_s": {
            "p50": pct(engine_s, 50),
            "p95": pct(engine_s, 95),
            "mean": round(statistics.fmean(engine_s), 2) if engine_s else None,
        },
        "per_request": out,
    }
    Path(args.out).write_text(json.dumps(summary, indent=1))
    print(json.dumps({k: v for k, v in summary.items() if k != "per_request"}, indent=1))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", required=True)
    ap.add_argument("--people", type=int, default=50)
    ap.add_argument("--out", required=True)
    ap.add_argument(
        "--retry-busy", action="store_true", help="ask again after 3 s when every instance is taken"
    )
    asyncio.run(main(ap.parse_args()))
