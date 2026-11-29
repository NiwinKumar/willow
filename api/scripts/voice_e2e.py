"""End-to-end test of Wisp's live voice against a running api (app/live.py, docs/EVIDENCE.md).

    cd api && AUTH_MODE=dev DEV_STORE=memory ENGINE_MODE=fixture \
        uv run uvicorn app.main:app --port 8211
    cd api && uv run python scripts/voice_e2e.py --runs 3

Connects to /v1/demo/voice/live, waits for the greeting, then speaks a question the way a browser
does: a WAV made with macOS `say` (16 kHz 16-bit mono), streamed in real time in 20 ms frames,
followed by silence so Gemini's voice detection ends the turn. Per run it records:
  greeting_ms        ready -> first audio of the greeting
  first_audio_ms     end of the spoken question -> first audio of the answer
  transcript         what Gemini heard (you) and what Wisp said (wisp)
  tools              tool names called
  corrected/refused  guard events (flush, corrected, refused)
Real Vertex is called: each run is one short voice session.
"""

import argparse
import asyncio
import json
import statistics
import subprocess
import sys
import tempfile
import time
import wave
from pathlib import Path
from typing import Any

import websockets

FRAME_S = 0.02
RATE = 16000
FRAME_BYTES = int(RATE * FRAME_S) * 2
QUIET_S = 2.0
QUESTION = "Hi Wisp. Can you suggest a niacinamide serum, and what does it cost?"


def synthesize(text: str, voice: str | None) -> bytes:
    """16 kHz 16-bit mono PCM of `text`, spoken by macOS `say`."""
    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / "q.wav"
        cmd = ["say", "-o", str(path), "--data-format=LEI16@16000"]
        if voice:
            cmd += ["-v", voice]
        subprocess.run([*cmd, text], check=True)
        with wave.open(str(path), "rb") as w:
            assert (w.getframerate(), w.getnchannels(), w.getsampwidth()) == (RATE, 1, 2), (
                "say did not write 16 kHz 16-bit mono; convert with afconvert"
            )
            return w.readframes(w.getnframes())


async def one_run(
    url: str, pcm: bytes, answer_wait_s: float, lang: str, trace: bool = False
) -> dict[str, Any]:
    t0 = time.monotonic()
    events: list[tuple[float, str, Any]] = []  # (seconds since t0, kind, payload)
    async with websockets.connect(url, max_size=None) as ws:
        await ws.send(json.dumps({"type": "start", "lang": lang, "dev_uid": "voice-e2e"}))

        async def receive() -> None:
            async for msg in ws:
                now = time.monotonic() - t0
                if isinstance(msg, bytes):
                    events.append((now, "audio", len(msg)))
                else:
                    ev = json.loads(msg)
                    events.append((now, ev["type"], ev))
                    if ev["type"] in ("ended", "error"):
                        return

        rx = asyncio.create_task(receive())

        async def wait_for(pred, timeout: float) -> bool:
            end = time.monotonic() + timeout
            while time.monotonic() < end:
                if pred():
                    return True
                if rx.done():
                    return pred()
                await asyncio.sleep(0.02)
            return False

        def seen(kind: str, after: int = 0) -> int:
            return sum(1 for _, k, _ in events if k == kind) - after

        if not await wait_for(lambda: seen("ready") or seen("error"), 15):
            raise RuntimeError("no ready event")
        ready_at = next((t for t, k, _ in events if k == "ready"), None)
        if ready_at is None:
            raise RuntimeError(f"error before ready: {events[-1][2]}")
        # the greeting: audio, then its turn_complete
        await wait_for(lambda: seen("turn_complete") >= 1, 30)
        greeting_audio = next((t for t, k, _ in events if k == "audio"), None)
        greeting_done = next((t for t, k, _ in events if k == "turn_complete"), None)
        mark = len(events)

        # the question, in real time, then silence
        speech_start = time.monotonic() - t0
        for i in range(0, len(pcm), FRAME_BYTES):
            await ws.send(pcm[i : i + FRAME_BYTES])
            await asyncio.sleep(FRAME_S)
        speech_end = time.monotonic() - t0
        silence = b"\x00" * FRAME_BYTES
        answered = False
        deadline = time.monotonic() + answer_wait_s
        audio_before = seen("audio")
        while time.monotonic() < deadline and not rx.done():
            await ws.send(silence)
            await asyncio.sleep(FRAME_S)
            # answered: some audio, then a turn's end and QUIET_S with nothing more (a turn can
            # end with the question's barge-in marker or a tool round before the spoken answer)
            quiet = time.monotonic() - t0 - events[-1][0] >= QUIET_S
            if seen("audio") > audio_before and events[-1][1] == "turn_complete" and quiet:
                answered = True
                break
        answer_done = time.monotonic() - t0
        await ws.send(json.dumps({"type": "end"}))
        await asyncio.wait({rx}, timeout=5)
        rx.cancel()

    after = events[mark:]
    first_audio = next((t for t, k, _ in after if k == "audio"), None)

    def text(role: str, evs=after) -> str:
        return "".join(p["text"] for _, k, p in evs if k == "caption" and p["role"] == role)

    return {
        "greeting_ms": None
        if greeting_audio is None
        else round((greeting_audio - ready_at) * 1000),
        "greeting_text": text("wisp", events[:mark]).strip(),
        "first_audio_ms": None if first_audio is None else round((first_audio - speech_end) * 1000),
        "answer_complete_s": round(answer_done - speech_end, 1) if answered else None,
        "question_s": round(speech_end - speech_start, 1),
        "heard": text("you").strip(),
        "said": text("wisp").strip(),
        "tools": [p["name"] for _, k, p in after if k == "tool"],
        "corrected": [p.get("kind") for _, k, p in events if k == "corrected"],
        "refused": seen("refused") > 0,
        "interrupted": seen("interrupted") > 0,
        "errors": [p for _, k, p in events if k == "error"],
        "answered": answered,
        "timeline": [
            f"{t - speech_end:+.2f}s {k}" for t, k, _ in after if k not in ("audio", "caption")
        ]
        if trace
        else None,
        "greeting_done_s": None if greeting_done is None else round(greeting_done, 1),
    }


async def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="ws://127.0.0.1:8211/v1/demo/voice/live")
    ap.add_argument("--runs", type=int, default=1)
    ap.add_argument("--question", default=QUESTION)
    ap.add_argument("--voice", default=None, help="macOS say voice (default: system voice)")
    ap.add_argument("--lang", default="en")
    ap.add_argument("--trace", action="store_true", help="include the event timeline")
    ap.add_argument("--answer-wait", type=float, default=40.0)
    ap.add_argument("--pause", type=float, default=3.0, help="seconds between runs")
    args = ap.parse_args()
    pcm = synthesize(args.question, args.voice)
    results = []
    for n in range(args.runs):
        try:
            r = await one_run(args.url, pcm, args.answer_wait, args.lang, args.trace)
        except Exception as exc:
            r = {"error": f"{type(exc).__name__}: {exc}"}
        results.append(r)
        print(f"--- run {n + 1}\n{json.dumps(r, indent=1, ensure_ascii=False)}", flush=True)
        if n + 1 < args.runs:
            await asyncio.sleep(args.pause)
    for key in ("greeting_ms", "first_audio_ms"):
        xs = [r[key] for r in results if r.get(key) is not None]
        if xs:
            print(f"{key}: n={len(xs)} median={statistics.median(xs)} min={min(xs)} max={max(xs)}")
    return 0 if all(r.get("answered") for r in results) else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
