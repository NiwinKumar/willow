"""What a person already does about a goal, for Wisp (GEMINI_SPEC.md section 5).

Before Wisp suggests a product for a goal, code looks up what is in the routine for it and what
the person's readings (or, for a goal photos can't measure, their own answers) show. Gemini gets
both with the search results, and the same facts are added to the answer by code, so a suggestion
never ignores what the person already uses.
"""

from datetime import timedelta
from typing import Any

from app import cohort, explain, feel, routine_log
from app.results import measured_result
from app.store import Store

GOAL_WORDS = {
    "acne_blemishes": "blemishes",
    "dark_spots_pigmentation": "dark spots",
    "uneven_tone": "uneven tone",
    "redness_sensitivity": "redness",
    "texture_pores": "texture and pores",
    "oiliness_shine": "oiliness",
    "fine_lines": "fine lines",
    "dark_circles": "under-eye",
    "dryness_barrier": "dryness",
    "dullness": "dullness",
}
LEVEL_WORDS = {3: "very dry", 2: "a bit dry", 1: "not dry"}
SHOWN = 2  # products named in the note; the rest are counted


def words(concern: str) -> str:
    return GOAL_WORDS.get(concern, concern.replace("_", " "))


def _use(entry: dict[str, Any], entry_id: str, store: Store, uid: str) -> dict[str, int] | None:
    now = routine_log.today()
    first = now - timedelta(days=routine_log.RECENT_DAYS)
    logs = store.routine_logs(uid, first.isoformat(), now.isoformat())
    since = (store.user_get(uid) or {}).get("routine_log_since")
    return routine_log.recent_use(entry, entry_id, logs, now, since)


def in_routine(store: Store, uid: str, concern: str) -> list[dict[str, Any]]:
    """Products in use for this goal: those the person says they use for it first, then those the
    catalog lists for it (a cleanser listed for a goal is the base of a routine, not counted)."""
    found = []
    for eid, e in store.routine_list(uid):
        if e.get("ended_at"):
            continue
        said = concern in (e.get("aims") or [])
        listed = concern in (e.get("concerns") or []) and e.get("category") != "cleanser"
        if not (said or listed):
            continue
        found.append(
            {
                "product_id": e.get("product_id"),
                "product": f"{e.get('brand', '')} {e.get('custom_name', '')}".strip(),
                "why": "they use it for this" if said else "listed for this",
                "recent_use": _use(e, eid, store, uid),
                "their_answer": feel.words(e.get("feel")),
            }
        )
    return sorted(found, key=lambda p: p["why"] != "they use it for this")


def reading(store: Store, uid: str, concern: str) -> str:
    """What the latest face check-in says about the goal, in the app's own sentence; for a goal
    no photo measures, the person's latest own answer."""
    metrics = cohort.CONCERN_METRICS.get(concern) or []
    if not metrics:
        answers = [
            a
            for _, e in store.routine_list(uid)
            for a in e.get("aim_answers") or []
            if a.get("aim") == concern
        ]
        latest = max(answers, key=lambda a: str(a.get("at")), default=None)
        said = LEVEL_WORDS.get(latest.get("level")) if latest else None
        tail = f" Your latest answer: {said}." if said else ""
        return f"Photos can’t measure {words(concern)}.{tail}"
    for _, doc in sorted(
        store.sessions_list(uid), key=lambda r: str(r[1].get("created_at")), reverse=True
    ):
        result = measured_result(doc)
        if doc.get("site") != "face_full" or doc.get("status") != "done" or result is None:
            continue
        if not result["quality"]["passed"]:
            continue
        for wanted in metrics:
            for m in result["metrics"]:
                if m["id"] == wanted:
                    summary = explain.item(m, bool(doc.get("is_baseline")))["summary"]
                    return f"Latest face check-in. {summary}"
        break
    return f"No face check-in has a reading for {words(concern)} yet."


def _said(p: dict[str, Any]) -> str:
    bits = []
    use = p["recent_use"]
    if use:
        bits.append(f"ticked {use['days_used']} of the last {use['of_days']} days")
    answer = p["their_answer"]
    if answer:
        feels = ", ".join(f.lower() for f in answer["feels"])
        bits.append(f"you answered “{answer['verdict']}”" + (f": {feels}" if feels else ""))
    return f" ({'; '.join(bits)})" if bits else ""


def note(concern: str, already: list[dict[str, Any]], read: str) -> dict[str, str]:
    """The block code adds to an answer that looked for products for this goal."""
    if already:
        named = [
            (f"[product:{p['product_id']}]" if p["product_id"] else p["product"]) + _said(p)
            for p in already[:SHOWN]
        ]
        more = len(already) - SHOWN
        listed = " and ".join(named) + (f", plus {more} more" if more > 0 else "")
        start = f"**Already in your routine for {words(concern)}:** {listed}."
    else:
        start = f"**Nothing in your routine is for {words(concern)} yet.**"
    return {"type": "note", "text": f"{start} {read}"}
