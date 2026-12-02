"""A routine product against the reason the person uses it (PUT /v1/routine/{id}/review).

The person says what each product is for (`aims`, the catalog's concern ids). Later they answer
how it went: the same verdict as "how it feels" (app/feel.py), how a goal Willow cannot measure
feels now (`levels`, dryness) and what they will do (`decision`). All of it is self-reported, so
it is never part of a measurement.
"""

from contextlib import suppress
from datetime import UTC, date, datetime
from typing import Any, Literal

from app import feel

MAX_AIMS = 2
# goals no photo reading covers: the person's own answer is the only record
# (web/src/features/routine/review.ts UNMEASURED)
UNMEASURED = ("dryness_barrier",)
# 3 = bothers them a lot, 1 = not at all
LEVELS = (1, 2, 3)
HISTORY = 26
Decision = Literal["keep", "longer", "swap", "stop"]


def _week(doc: dict[str, Any], now: datetime) -> int:
    day = now.date()
    with suppress(ValueError):
        day = min(day, date.fromisoformat(doc.get("ended_at") or ""))
    return feel.week_of(doc.get("started_at"), day)


def record(
    doc: dict[str, Any],
    levels: dict[str, int],
    verdict: str | None,
    decision: str | None,
    now: datetime | None = None,
) -> None:
    """Keep an answer on the routine entry: one level per goal per week (a new one replaces that
    week's), the verdict as the person's latest "how it feels" (tags stay), and the decision."""
    now = now or datetime.now(UTC)
    week = _week(doc, now)
    if levels:
        kept = [
            a
            for a in doc.get("aim_answers") or []
            if not (a.get("week") == week and a.get("aim") in levels)
        ]
        new = [
            {"aim": aim, "level": level, "week": week, "at": now.isoformat()}
            for aim, level in levels.items()
        ]
        doc["aim_answers"] = (kept + new)[-HISTORY:]
    if verdict:
        feel.record(doc, verdict, list((doc.get("feel") or {}).get("tags") or []), now)
    if decision:
        doc["review"] = {
            "decision": decision,
            "verdict": verdict,
            "week": week,
            "at": now.isoformat(),
        }
