"""One analysis run: engine call, explanation, storing the result, the automatic baseline.

Shared by POST /v1/sessions/{id}/analyze and scripts/remeasure.py (which measures saved
sessions again once their site is measured, so photos taken early still become the baseline).
"""

import json
import logging
import time
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import UTC, datetime
from typing import Any

from app import baselines, engine, engine_gate, explain, labeller, previews, storage, views
from app.light import light_of, mark_torch_weak, torch_weak
from app.store import Store

log = logging.getLogger("willow.analysis")

# The Gemini work after the engine (explanation, spot labels, the preview WebP alongside) shares
# one deadline: past it the template explanation and no labels are saved instead of waiting.
# Oct 19: at 20 s, a 5-photo face check-in lost its Gemini explanation (it competed with 16
# label calls); the explanation is what a person reads first, so it gets a single call's full
# time and the labels a shorter budget (labeller.LABEL_BUDGET_S).
GEMINI_BUDGET_S = 35.0
# Cloud Run cuts a request off at 300 s. With less than GEMINI_MIN_LEFT_S of it left after the
# engine, Gemini is skipped (template, no labels): the result is saved and the request answers,
# instead of being cut off with the session left "processing" and the daily analysis spent.
REQUEST_LIMIT_S = 300.0
GEMINI_MIN_LEFT_S = 40.0
# A queued task asks a busy engine again for this long, then answers 503 so the queue tries later.
QUEUED_ENGINE_WAIT_S = 150.0
# Engine errors a queued task is tried again for: "internal" is a 500 without the engine's own
# JSON (Cloud Run's "Server Error" page, seen 10 times in 170 in the 200-at-once burst).
TRANSIENT_CODES = ("internal", "engine_timeout", "engine_unreachable")


class SessionGone(Exception):
    """The session was deleted while it was being measured."""


# Sample runs (a judge's "Run it", a guest's starter check-ins) are someone else's skin: never
# compared with this person's own baseline and never made it. Among themselves they follow the
# same rule as anyone's photos, under a baseline key of their own: the first sample run that
# passes is the sample baseline, and a later sample run (a later week of the same sample person)
# is compared with it. So the live sample run ends in real verdicts, measured both times.
SAMPLE_SUFFIX = "__sample"
SAMPLE_COUNTS_NOT_COMPARED = (
    "blemish and dark-spot counts are not compared this time: one of the two samples includes "
    "side photos of the cheeks and the other does not, so their counts cover different areas"
)


# "Try it on yourself" (the judge tour's noise demo): a judge's own selfies run as a sample-style
# series under a baseline key of their own, so they never touch Mei's sample baseline or the
# person's own, and with `no_ai` set no photo or crop is sent to Gemini.
TRY_PERSON = "try"


def baseline_key(doc: dict[str, Any]) -> str:
    k = baselines.key(doc["site"], doc["capture_mode"], light_of(doc))
    if sample_person(doc.get("sample_id")) == TRY_PERSON:
        return f"{k}__{TRY_PERSON}"
    return f"{k}{SAMPLE_SUFFIX}" if doc.get("sample_id") else k


def sample_person(sample_id: str | None) -> str:
    """mei_face_week1 -> mei: sample runs are compared only within one sample person."""
    return (sample_id or "").split("_", 1)[0]


def baseline_of(store: Store, uid: str, doc: dict[str, Any]) -> dict[str, Any] | None:
    """The baseline a session's kind is compared with: the person's own, or for a sample run the
    sample baseline of the same sample person (its session still there)."""
    if not doc.get("sample_id"):
        return baselines.get(store, uid, doc["site"], doc["capture_mode"], light_of(doc))
    base = store.baseline_get(uid, baseline_key(doc))
    if not base or sample_person(base.get("sample_id")) != sample_person(doc["sample_id"]):
        return None
    return base if store.session_get(uid, base["session_id"]) is not None else None


def start_sample_series(store: Store, uid: str, session_id: str, doc: dict[str, Any]) -> bool:
    """Make a measured sample session the sample baseline, when it passed and none exists yet."""
    result = json.loads(doc.get("result_json") or "null")
    if not result or "quality" not in result or "metrics" not in result:
        return False
    if engine.is_placeholder(result) or not baselines.qualifies(result):
        return False
    current = baseline_of(store, uid, doc)
    if current is not None and current["session_id"] != session_id:
        return False
    store.baseline_set(
        uid,
        baseline_key(doc),
        {
            **baselines.build(session_id, doc, result),
            "sample_id": doc["sample_id"],
            "sample_taken": doc.get("sample_taken"),
        },
    )
    store.session_update(uid, session_id, {"is_baseline": True})
    return True


def _sample_counts(result: dict[str, Any], baseline: dict[str, Any]) -> None:
    """Counts of a sample run against the sample baseline: compared only when both were taken
    the same way (with or without cheek photos), as for anyone's check-ins (baselines.match_counts,
    which keeps a second reference per person; sample runs keep none)."""
    if result.get("site") != "face_full":
        return
    same_way = bool(baseline.get("cheeks")) == baselines.with_cheeks(result)
    if same_way and not baselines.side_only(result):
        return
    touched = False
    for m in result.get("metrics", []):
        if m["id"] in baselines.CONFIRMED_COUNTS and m.get("verdict") != "low_quality":
            m.update(delta=None, verdict="no_baseline", direction="none")
            touched = True
    if touched:
        result.setdefault("warnings", []).append(SAMPLE_COUNTS_NOT_COMPARED)


def _stage(store: Store, uid: str, session_id: str, stage: str) -> None:
    """Best effort: a stage the check-in shows never fails the analysis (a deleted session is
    caught after the engine answers, as before)."""
    try:
        store.session_update(uid, session_id, {"stage": stage})
    except Exception:
        log.warning("could not write stage %s for %s/%s", stage, uid, session_id)


def _within[T](future: Future, deadline: float, fallback: Callable[[], T], what: str) -> T:
    """The future's result if it is ready by the deadline, else (or if it failed) the fallback."""
    try:
        return future.result(timeout=max(0.0, deadline - time.monotonic()))
    except TimeoutError:
        log.warning("%s was not ready in time; using the fallback", what)
    except Exception:
        log.exception("%s failed; using the fallback", what)
    return fallback()


def _line_done(gate: engine_gate.Gate | None) -> dict[str, Any]:
    """Out of the line for good: no place kept (only written when the line is on)."""
    return {"queue": None, "queue_since": None} if gate is not None else {}


def _through_line(
    gate: engine_gate.Gate, store: Store, uid: str, session_id: str, doc: dict, request: dict
) -> dict[str, Any]:
    """engine.analyze once this instance's line lets it through (app/engine_gate.py). While it
    waits, the session shows stage "queued" with its place; engine_gate.InLine when the wait is
    over first (the route puts the session back and the person asks again, keeping the place)."""
    since = engine_gate.place_since(doc)

    def waiting(position: int, eta_s: int) -> None:
        store.session_update(
            uid,
            session_id,
            {
                "stage": "queued",
                "queue": {"position": position, "eta_s": eta_s},
                "queue_since": since,
            },
        )
        doc["queue_since"] = since

    def starting() -> None:
        try:
            store.session_update(uid, session_id, {"stage": "engine", "queue": None})
        except Exception:
            log.warning("could not write stage engine for %s/%s", uid, session_id)

    try:
        return gate.call(lambda: engine.analyze(request), since.timestamp(), waiting, starting)
    except engine_gate.InLine:
        # keep the place for the next ask (written once even if the place was never shown)
        try:
            store.session_update(uid, session_id, {"queue_since": since})
        except Exception:
            log.warning("could not keep the place in line for %s/%s", uid, session_id)
        raise


def gemini_budget(started: float | None) -> float:
    """Seconds the Gemini work may take now: GEMINI_BUDGET_S, or 0 when the request (started at
    time.monotonic() `started`) is too close to Cloud Run's limit."""
    if started is None:
        return GEMINI_BUDGET_S
    left = REQUEST_LIMIT_S - (time.monotonic() - started)
    return GEMINI_BUDGET_S if left >= GEMINI_MIN_LEFT_S else 0.0


def run(
    store: Store,
    bucket: str,
    uid: str,
    session_id: str,
    doc: dict[str, Any],
    started: float | None = None,
    queued: bool = False,
    retry_ok: bool = False,
) -> dict:
    """Analyze one session whose frames are uploaded and return its updated doc.

    `queued`: run by a Cloud Task (app/tasks_queue.py), so no in-memory line; a busy engine is
    asked again for a while, then the busy EngineError is raised with the session left "queued".
    `retry_ok` (a queued task with attempts left): a transient engine failure (a 500 that is not
    the engine's own JSON, a timeout) is raised the same way, so the queue tries again.

    `started` (time.monotonic() when the request began) lets a slow engine run skip Gemini
    rather than outlive the request. Raises engine.EngineError after marking the session failed.
    """
    store.session_update(
        uid,
        session_id,
        {
            "status": "processing",
            "processing_started_at": datetime.now(UTC),
            "error": None,
            # Live stage the check-in polls (received, queued, engine, explaining); None when done.
            "stage": "received",
        },
    )
    # Sample photos (a judge's "Run it", a guest's starter check-ins) are someone else's skin:
    # never compared with this person's baseline and never made it; they have their own.
    sample = bool(doc.get("sample_id"))
    current = baseline_of(store, uid, doc)
    baseline_map = None
    if current and current["session_id"] != session_id:
        baseline_map = baselines.for_request(current)
    request = {
        "schema_version": "1.0",
        "session_id": session_id,
        "user_id": uid,
        "site": doc["site"],
        "capture_mode": doc["capture_mode"],
        "frames": [
            {"uri": uri, "content_type": ct}
            for uri, ct in zip(doc["frame_uris"], doc["content_types"], strict=True)
        ],
        "baseline": baseline_map,
        "baseline_reference": baselines.reference_for_request(current) if baseline_map else None,
        "output_prefix": f"gs://{bucket}/{views.results_prefix(uid, session_id)}",
        "options": {"compute_overlays": True, "max_candidates": 40},
    }
    if light_of(doc) == "torch":  # the engine's torch floor on colour bands (app/light.py)
        request["options"]["light"] = "torch"
    gate = None if queued else engine_gate.current()
    try:
        if queued:
            _stage(store, uid, session_id, "engine")
            store.session_update(uid, session_id, {"queue": None})
            result = engine_gate.call_patiently(
                lambda: engine.analyze(request), QUEUED_ENGINE_WAIT_S
            )
        elif gate is None:
            _stage(store, uid, session_id, "engine")
            result = engine.analyze(request)
        else:
            result = _through_line(gate, store, uid, session_id, doc, request)
    except engine.EngineError as exc:
        if queued and (exc.busy or (retry_ok and exc.code in TRANSIENT_CODES)):
            raise  # the queue tries again later; the session is not failed
        log.warning("engine failed for %s/%s: %s %s", uid, session_id, exc.code, exc.message)
        store.session_update(
            uid,
            session_id,
            {
                "status": "failed",
                "error": {"code": exc.code, "message": exc.public_message},
                "stage": None,
                **_line_done(gate),
            },
        )
        raise

    measured = not engine.is_placeholder(result)
    if measured and torch_weak(doc):
        mark_torch_weak(result)
    counts_with = None
    if measured and baseline_map:
        baselines.guard_engine_version(result, current)
        if sample:
            _sample_counts(result, current)
        else:
            # with and without cheek photos: counts compare with a check-in taken the same way
            counts_with = baselines.match_counts(store, uid, session_id, doc, result, current)
        baselines.guard_counts(result, counts_with or current)
    explanation, source, details = (None, None, {})
    if measured:
        _stage(store, uid, session_id, "explaining")
        # The explanation and the spot labels are independent Gemini calls: run them together,
        # and meanwhile the small WebP of the engine's preview the pages show. All within one
        # deadline; the pool is not waited for past it (late calls finish on their own).
        context = explain_context(store, uid, doc, current, session_id, result)
        budget = 0.0 if doc.get("no_ai") else gemini_budget(started)
        deadline = time.monotonic() + budget
        pool = ThreadPoolExecutor(max_workers=3)
        try:
            published = pool.submit(previews.publish, views.preview_name(uid, session_id))
            if budget > 0:
                # sample photos (the team's own): kept, so the next judge's analysis is quicker
                explained = pool.submit(explain.generate, result, context, deadline, sample)
                labelled = pool.submit(labeller.label_candidates, result, budget, sample)
                explanation, source = _within(
                    explained, deadline, lambda: explain.fallback(result, context), "explanation"
                )
                details = _within(labelled, deadline, dict, "spot labels")
            else:
                if not doc.get("no_ai"):
                    log.warning("%s/%s: too close to the request limit, no Gemini", uid, session_id)
                explanation, source = explain.fallback(result, context)
            # best effort (the page falls back to the JPEG), but usually done by now
            _within(published, max(deadline, time.monotonic() + 5), lambda: None, "preview")
        finally:
            pool.shutdown(wait=False)
    if store.session_get(uid, session_id) is None:
        # "Delete my data" ran while the engine worked: remove what it wrote since, keep nothing.
        storage.delete_prefix(views.results_prefix(uid, session_id))
        raise SessionGone(session_id)
    store.session_update(
        uid,
        session_id,
        {
            "status": "done",
            "stage": None,
            **_line_done(gate),
            "measured": measured,
            # Placeholder numbers are kept for debugging only; views never return them.
            "result_json": json.dumps(result),
            "explanation": explanation,
            "explanation_source": source,
            "compared_with": baselines.compared_with(current) if baseline_map else None,
            # blemish and dark-spot counts, when compared with another check-in than the baseline
            "counts_compared_with": counts_with,
            # CONTRACT.md: labels = {candidate_id: label}; the rest is for the "AI-suggested" UI.
            "labels": {cid: d["label"] for cid, d in details.items()},
            "label_details": details,
            "analyzed_at": datetime.now(UTC),
        },
    )
    doc = store.session_get(uid, session_id) or doc
    if sample:
        if measured:
            try:
                # the first passing sample run is what later sample runs are compared with
                if start_sample_series(store, uid, session_id, doc):
                    doc = store.session_get(uid, session_id) or doc
            except Exception:
                log.exception("could not set the sample baseline for %s/%s", uid, session_id)
        return doc
    if measured:
        try:
            baselines.remember_counts(store, uid, session_id, doc, result)
        except Exception:
            log.exception("could not record the counts reference for %s/%s", uid, session_id)
    if measured and current is not None and current["session_id"] == session_id:
        # Measured again (a fix or a new engine): the baseline keeps up with its own session,
        # and stops being one if it no longer passes (a square found in hair, for example).
        if baselines.qualifies(result):
            baselines.set_baseline(store, uid, session_id, doc)
        else:
            store.baseline_delete(
                uid, baselines.key(doc["site"], doc["capture_mode"], light_of(doc))
            )
            store.session_update(uid, session_id, {"is_baseline": False})
            current = None
        doc = store.session_get(uid, session_id) or doc
        return doc
    if measured and current is None and baselines.qualifies(result):
        try:
            baselines.set_baseline(store, uid, session_id, doc)
        except Exception:
            # The measurement is saved and shown; only the baseline pointer failed. The next
            # session becomes the baseline instead, never "failed" for a finished session.
            log.exception("could not set the baseline for %s/%s", uid, session_id)
        doc = store.session_get(uid, session_id) or doc
    return doc


def explain_context(
    store: Store,
    uid: str,
    doc: dict,
    baseline: dict | None,
    session_id: str,
    result: dict | None = None,
) -> dict[str, Any]:
    """What the explanation may refer to besides the metrics (all numbers here are quotable)."""
    is_baseline = baseline is None or baseline["session_id"] == session_id
    days = None
    created, base_created = doc.get("created_at"), (baseline or {}).get("session_created_at")
    sample = bool(doc.get("sample_id"))
    if sample:
        # two sample runs are minutes apart; their photos are as far apart as in the journey
        created, base_created = doc.get("sample_taken"), (baseline or {}).get("sample_taken")
    if not is_baseline and isinstance(created, datetime) and isinstance(base_created, datetime):
        days = (created - base_created).days
    # the sample person's photos have nothing to do with this person's routine
    routine = [
        {
            "product": f"{e.get('brand', '')} {e.get('custom_name', '')}".strip(),
            "started_at": e.get("started_at"),
            "ended_at": e.get("ended_at"),
        }
        for _, e in ([] if sample else store.routine_list(uid))
    ]
    return {
        "is_baseline": is_baseline,
        # the band each verdict was judged against (explain.with_bands; not sent to Gemini)
        "bands": None if is_baseline else baselines.verdict_bands(baseline, result or {}),
        "baseline_has_noise_band": None if is_baseline else baseline.get("has_noise_band", True),
        # a sample run's photos are the sample person's, not this person's start: Gemini is told
        # how far apart the photos are instead ("the sample photos are 49 days apart")
        **(
            {"days_between_sample_photos": days, "days_since_baseline": None}
            if sample
            else {"days_since_baseline": days}
        ),
        "routine": routine[:12],
    }


def remeasure(
    store: Store,
    bucket: str,
    uid: str,
    sites: set[str] | None = None,
    apply: bool = False,
    sessions: set[str] | None = None,
) -> list[str]:
    """Measure again, oldest first, the sessions saved while their site was not measured yet.

    Oldest first, so the earliest saved session becomes the baseline (the person's "before")
    and later ones are compared with it. `sessions` names sessions to run again even if already
    measured (after an engine or explanation fix). Returns one line per session; writes only
    with apply.
    """
    rows = [
        (sid, d)
        for sid, d in store.sessions_list(uid)
        if d.get("status") == "done"
        and (sid in sessions if sessions else d.get("measured") is False)
        and (sites is None or d["site"] in sites)
    ]
    rows.sort(key=lambda r: (r[1].get("created_at") or datetime.min.replace(tzinfo=UTC), r[0]))
    lines = []
    for sid, d in rows:
        label = f"{uid}/{sid} {d['site']} {d['capture_mode']} {d.get('n_frames')} photos"
        if not apply:
            lines.append(f"{label}: would measure")
            continue
        try:
            doc = run(store, bucket, uid, sid, d)
        except Exception as exc:  # engine, Firestore, labeller: never leave it "processing"
            # a re-run that fails leaves the session as it was (still on the timeline), not
            # "failed": the old result is the person's, the failure is ours
            store.session_update(uid, sid, {"status": d.get("status"), "error": d.get("error")})
            engine_error = isinstance(exc, engine.EngineError)
            detail = f"{exc.code}: {exc.message}" if engine_error else repr(exc)
            lines.append(f"{label}: failed, left as it was ({detail[:200]})")
            continue
        state = "measured" if doc.get("measured") else "still not measured"
        lines.append(f"{label}: {state}{', now the baseline' if doc.get('is_baseline') else ''}")
    return lines
