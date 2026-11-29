"""Split-face trial (docs/METRICS.md "Split-face trial", docs/GEMINI_SPEC.md 13): did this product
work, in a controlled test on one person's own skin?

The person applies one product to one side of the face only (that cheek and the same half of the
forehead) for a few weeks. The engine already reads the cheeks and the under-eyes per side
(`extras.by_zone`), so code compares the trial side with the other side at every ordinary face
check-in: each side's change from the trial's baseline check-in, and the difference between the
two changes (difference-in-differences). Room light, season, sleep and stress reach both sides at
once and cancel; what is left is judged against a band from the person's own photo-to-photo
spread on each side. Code assigns the side (at random), picks the readings, sets the length and
gives every verdict; Gemini (`trial_plan`) only words the personal protocol, and its answer is
checked (readings, length, words) or replaced by a fixed template.

Never a causal claim beyond "in this trial, on your skin".
"""

import json
import logging
import math
import re
import secrets
from datetime import UTC, date, datetime, timedelta
from statistics import stdev
from typing import Any, Literal

from pydantic import BaseModel, Field

from app import gemini, numbers, plan
from app.explain import BANNED, CHANGE_WORDS, SAFE, WANTED_HIGHER
from app.results import measured_result

log = logging.getLogger("willow.trial")

Side = Literal["right", "left"]
# The readings the engine measures per side (engine/app/pipeline_face.py ZONE_METRICS, by_zone),
# with the zones that are the two sides: (subject's right, subject's left).
PAIRS: dict[str, tuple[str, str]] = {
    "redness": ("right_cheek", "left_cheek"),
    "tone_evenness": ("right_cheek", "left_cheek"),
    "blemishes": ("right_cheek", "left_cheek"),
    "pigment_spots": ("right_cheek", "left_cheek"),
    "dark_circles": ("right_under_eye", "left_under_eye"),
}
LABELS = {
    "redness": "Redness",
    "tone_evenness": "Tone evenness",
    "blemishes": "Blemishes",
    "pigment_spots": "Dark spots",
    "dark_circles": "Under-eye",
}
# A product's concerns -> the side-measured readings that fit them (docs/CATALOG_SPEC.md
# "Concern -> metric mapping", cut to readings measured per side).
CONCERN_READINGS: dict[str, tuple[str, ...]] = {
    "acne_blemishes": ("blemishes", "redness"),
    "dark_spots_pigmentation": ("pigment_spots",),
    "uneven_tone": ("tone_evenness",),
    "redness_sensitivity": ("redness",),
    "dark_circles": ("dark_circles",),
}
# The engine's floor on the photo-to-photo SD (engine/app/config.py MIN_SD; the api does not
# import the engine): a side whose photos all agreed is not noise-free.
MIN_SD = {
    "redness": 0.2,
    "tone_evenness": 0.1,
    "pigment_spots": 0.05,
    "blemishes": 0.5,
    "dark_circles": 0.3,
}
MIN_PHOTOS = 3  # engine MIN_FRAMES_FOR_BAND: a side read on fewer photos has no band
MIN_CHECKINS = 3  # check-ins after the baseline before any verdict
MAX_READINGS = 3  # fewer readings, fewer chances of a difference by luck
MAX_TRIALS = 12  # stored per person (one runs at a time: there is one face)
BASELINE_MAX_DAYS = 30  # the baseline check-in: the latest within this many days before the start
BASELINE_GRACE_DAYS = 2  # or, failing that, the first within this many days after it
PRE_MAX_DAYS = 120  # check-ins before the baseline that show how the sides differ normally
MAX_TEXT = 180

# Two-sided 95% t quantiles; a side's SD from 3-5 photos is itself uncertain (docs/METRICS.md MDC).
_T975 = {1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262}


def t975(df: int) -> float:
    if df < 1:
        return math.inf
    return _T975.get(df, 2.228 if df <= 10 else 2.0 if df <= 30 else 1.96)


PATCH_NOTE = (
    "New to {actives}? Patch test first: a little on the same small spot (inside the forearm or "
    "behind the ear) once a day for a few days. If it stings, itches or turns red, do not start "
    "the trial."
)
FIXED_RULES = [
    "A face check-in about once a week, in the same room and light, facing the light straight "
    "on: light from one side reaches one cheek more and can look like a difference.",
    "Wash your hands after applying, so none reaches the other side.",
    "If the trial side reacts (stinging, itching, redness that stays), stop and end the trial.",
]
ALREADY_USING = (
    "You have used it on both sides for {days} days: the other side may take weeks to settle, "
    "so a small difference is hard to see."
)
CAVEAT = "In this trial, on your skin: not proof the product works for everyone."


# --- what a product can be tested on ---------------------------------------------------------


# Categories a person cannot fairly use on one side only: rinse-off products are on the skin for a
# minute and reach the whole face in the rinse; leaving half the face without sunscreen is not a
# test Willow asks for.
NOT_ONE_SIDE = {"cleanser", "mask", "sunscreen"}


def testable(product: dict[str, Any], reading: str) -> bool:
    """Can a split-face trial test this product on this reading? A leave-on facial product
    whose claimed concerns include a reading the engine measures on each side."""
    return product.get("category") not in NOT_ONE_SIDE and reading in readings_for(product)


def why_context(doc: dict[str, Any] | None, metric_id: str, entry_id: str) -> dict[str, Any] | None:
    """The trial offer the why sheet made for this product on this reading (app/hypotheses.py
    `tested[].trial`, kept on the check-in), read back on the server: the person's request names
    the check-in and the reading, never the reason's words."""
    out = ((((doc or {}).get("why") or {}).get(metric_id) or {}).get("out")) or {}
    for t in out.get("tested") or []:
        offer = t.get("trial")
        if isinstance(offer, dict) and offer.get("entry_id") == entry_id:
            return offer
    return None


def readings_for(product: dict[str, Any]) -> list[str]:
    """The side-measured readings that fit the product's claimed concerns, in a fixed order."""
    out: list[str] = []
    for c in product.get("concerns") or []:
        for r in CONCERN_READINGS.get(c, ()):
            if r not in out:
                out.append(r)
    return out


def window(product: dict[str, Any]) -> tuple[int, int]:
    """(shortest, longest) trial in weeks: the product's evidence clock (app/plan.py), from the
    first look to the verdict; the default clock for basics and unknown actives."""
    clock = plan.clock_for(product) or plan.evidence_clock()["default"]
    lo, hi = int(clock["first_look_weeks"]), int(clock["verdict_weeks"])
    return max(lo, 2), max(hi, lo, 2)


def new_actives(product: dict[str, Any], others: list[dict[str, Any]]) -> list[str]:
    """The product's key actives that no other product in the routine has: the patch-test note."""

    def names(p: dict[str, Any]) -> set[str]:
        return {a["name"].strip().lower() for a in p.get("key_actives") or [] if a.get("name")}

    seen = set().union(*(names(o) for o in others)) if others else set()
    return [a for a in sorted(names(product)) if a not in seen]


# --- the protocol (Gemini words it, code checks it) ------------------------------------------


class PlanOut(BaseModel):
    """Gemini's answer for `trial_plan`."""

    steps: list[str] = Field(min_length=1, max_length=5)
    keep_same: list[str] = Field(min_length=1, max_length=5)
    watch: list[str] = Field(min_length=1, max_length=MAX_READINGS)
    weeks: int
    invalid_if: list[str] = Field(min_length=1, max_length=5)
    why: str | None = None  # only when INPUT has why_trial


MAX_WHY = 240
# A trial can show whether the product makes a difference; nothing Willow writes says it did.
CAUSAL = re.compile(r"\b(caus\w*|prov\w*|proof|guarantee\w*|definitely|for sure)\b", re.I)


INSTRUCTIONS = """You write the protocol for a split-face trial: the person applies ONE product to
one side of the face only (that cheek and the same half of the forehead) and keeps the other side
as the comparison. Willow's code has already chosen which side; never write "left" or "right":
say "the trial side" and "the other side".
From INPUT write:
- steps: up to 5 short steps saying what to apply where and when (from the product's category and
  its slots in the routine), and that the other side gets everything else but not this product.
- keep_same: up to 5 things to keep the same on both sides (the other products in the routine by
  name, cleanser, sunscreen, how often), from the routine in INPUT.
- watch: 1 to 3 reading ids, only from allowed_readings, the ones that best fit the product's goal.
- weeks: a whole number from min_weeks to max_weeks.
- invalid_if: up to 5 things that would make the result unreliable (using it on both sides,
  starting another new product, sleeping on one side, a facial or peel, and so on).
- why: only when INPUT has why_trial, else null. One sentence under 200 characters: the reading
  why_trial.label moved after they started the product, but the check-in timing alone could not
  single the product out (quote why_trial.reason as written), and comparing the two sides can
  show whether this product makes a difference on their skin. Never say it caused, proved or
  will change anything; do not say improved, better or worse. watch must include
  why_trial.reading_id.
Plain cosmetic words, each item under 160 characters. No promises about results, no medical
words, no numbers except the weeks and numbers that are in INPUT."""

_SIDE_WORDS = re.compile(r"\b(left|right)\b", re.I)


def _bad_words(text: str) -> str | None:
    if BANNED.search(text) or SAFE.search(text) or CHANGE_WORDS.search(text):
        return f"words Willow does not use: {text!r}"
    if _SIDE_WORDS.search(text):
        return "say 'the trial side' and 'the other side', never left or right"
    return None


def check_plan(out: PlanOut, allowed: list[str], weeks: tuple[int, int], facts: Any) -> str | None:
    """Why the answer cannot be used (None: it can)."""
    watch = list(dict.fromkeys(out.watch))
    if not watch or any(w not in allowed for w in watch):
        return "watch must be ids from allowed_readings"
    known = numbers.collect(facts)
    why_trial = facts.get("why_trial") if isinstance(facts, dict) else None
    if why_trial:
        if why_trial["reading_id"] not in watch:
            return "watch must include why_trial.reading_id"
        why = (out.why or "").strip()
        if not why or len(why) > MAX_WHY:
            return "why must be one sentence of at most 240 characters"
        bad = _bad_words(why) or (f"no causal claims: {why!r}" if CAUSAL.search(why) else None)
        if bad:
            return bad
        if not numbers.only_known(why, known):
            return f"a number that is not in the input: {why!r}"
    if not weeks[0] <= out.weeks <= weeks[1]:
        return f"weeks must be from {weeks[0]} to {weeks[1]}"
    for text in [*out.steps, *out.keep_same, *out.invalid_if]:
        if not text.strip() or len(text) > MAX_TEXT:
            return "an item is empty or too long"
        bad = _bad_words(text)
        if bad:
            return bad
        if not numbers.only_known(text, known):
            return f"a number that is not in the input: {text!r}"
    return None


def why_words(name: str, context: dict[str, Any]) -> str:
    """Code's sentence for why this trial (the template's, and the fallback's)."""
    return (
        f"{context['label']} moved after you started {name}, but the timing test can't single "
        f"it out ({context['reason']}). Comparing the two sides can show whether {name} makes "
        "a difference on your skin."
    )


def template(
    name: str, allowed: list[str], weeks: tuple[int, int], context: dict[str, Any] | None = None
) -> dict[str, Any]:
    """The protocol without Gemini (and when its answer is rejected twice)."""
    return {
        "why": why_words(name, context) if context else None,
        "steps": [
            f"Apply {name} only on the trial side: that cheek and the same half of the forehead.",
            "On the other side, use the rest of your routine as usual, but not this product.",
            "Use the same amount at the same time of day each time.",
        ],
        "keep_same": [
            "Every other product, on both sides, in the same amounts",
            "Cleanser and sunscreen on the whole face",
        ],
        "watch": allowed[:MAX_READINGS],
        "weeks": weeks[1],
        "invalid_if": [
            "Using the product on both sides",
            "Starting another new product during the trial",
            "Sleeping on the same side every night",
            "A facial, peel or clinic visit during the trial",
        ],
        "source": "template",
    }


def lead_with(allowed: list[str], context: dict[str, Any] | None) -> list[str]:
    """The readings, the one the why sheet asked about first (so the template watches it too)."""
    r = (context or {}).get("metric_id")
    return [r, *(x for x in allowed if x != r)] if r in allowed else allowed


def write_plan(
    product: dict[str, Any],
    others: list[dict[str, Any]],
    allowed: list[str],
    context: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """The protocol for a product: Gemini's words when they pass check_plan (two tries), else the
    template. Readings, weeks and every rule below the steps are code's. `context`: the why
    sheet's offer (why_context) when the trial comes from it; the protocol then says why."""
    weeks = window(product)
    if context and context.get("metric_id") not in allowed:
        context = None
    allowed = lead_with(allowed, context)
    facts = {
        "product": {
            "name": product["name"],
            "brand": product.get("brand"),
            "category": product.get("category"),
            "key_actives": product.get("key_actives") or [],
            "concerns": product.get("concerns") or [],
        },
        "routine": [
            {"name": o.get("name"), "category": o.get("category"), "slots": o.get("slots") or []}
            for o in others
        ],
        "allowed_readings": [{"id": r, "label": LABELS[r]} for r in allowed],
        "min_weeks": weeks[0],
        "max_weeks": weeks[1],
    }
    if context:
        facts["why_trial"] = {
            "reading_id": context["metric_id"],
            "label": context["label"],
            "reason": context["reason"],
        }
    reason = None
    for _ in range(2):
        prompt = f"INPUT:\n{json.dumps(facts)}"
        if reason:
            prompt += f"\n\nYour last answer was rejected: {reason}. Fix that."
        try:
            out = gemini.generate_json(
                "trial_plan", [prompt], PlanOut, instructions=INSTRUCTIONS, temperature=0.2
            )
        except gemini.GeminiError as exc:
            log.warning("trial_plan: %s", exc)
            break
        reason = check_plan(out, allowed, weeks, facts)
        if reason is None:
            got = out.model_dump()
            got["watch"] = list(dict.fromkeys(out.watch))
            got["why"] = out.why.strip() if context and out.why else None
            return {**got, "source": "gemini"}
        log.info(json.dumps({"prompt_id": "trial_plan", "rejected": reason[:120]}))
    return template(product["name"], allowed, weeks, context)


# --- the analysis (code only) ----------------------------------------------------------------


def _day(v: Any) -> date:
    if isinstance(v, datetime):
        return v.astimezone(UTC).date() if v.tzinfo else v.date()
    if isinstance(v, date):
        return v
    return date.fromisoformat(str(v)[:10])


def _side_zone(reading: str, side: str) -> str:
    right, left = PAIRS[reading]
    return right if side == "right" else left


def _other(side: str) -> str:
    return "left" if side == "right" else "right"


def zone_reading(
    result: dict[str, Any], reading: str, zone: str
) -> tuple[float, float, int] | None:
    """(value, SD floored, photos) of one reading on one zone; None without a band."""
    m = next((x for x in result.get("metrics", []) if x["id"] == reading), None)
    z = (((m or {}).get("extras") or {}).get("by_zone") or {}).get(zone)
    if not isinstance(z, dict) or z.get("value") is None:
        return None
    n = int(z.get("n") or 0)
    if n < MIN_PHOTOS:
        return None
    sd = max(float(z.get("within_session_sd") or 0.0), MIN_SD.get(reading, 0.0))
    return float(z["value"]), sd, n


def _rows(sessions: list[tuple[str, dict[str, Any]]]) -> list[tuple[str, date, dict, str]]:
    """Measured, passed front-on face check-ins, oldest first: (id, day, result, capture mode)."""
    rows = []
    for sid, d in sessions:
        if d.get("site") != "face_full" or d.get("status") != "done":
            continue
        result = measured_result(d)
        if not result or not (result.get("quality") or {}).get("passed"):
            continue
        rows.append((sid, d.get("created_at"), result, d.get("capture_mode") or ""))
    rows.sort(key=lambda r: str(r[1]))
    return [(sid, _day(at), res, mode) for sid, at, res, mode in rows]


def _baseline(rows: list, start: date) -> int | None:
    before = [
        i for i, r in enumerate(rows) if start - timedelta(days=BASELINE_MAX_DAYS) <= r[1] <= start
    ]
    if before:
        return before[-1]
    grace = start + timedelta(days=BASELINE_GRACE_DAYS)
    after = [i for i, r in enumerate(rows) if start < r[1] <= grace]
    return after[0] if after else None


def _pre_floor(pre: list[dict], reading: str, t_zone: str, c_zone: str) -> float | None:
    """The person's own session-to-session spread of (trial side - other side) before the
    trial, as a band on a difference of two such gaps: catches what photo-to-photo SD misses
    (light from one side in one room). Needs 3 check-ins."""
    gaps = []
    for res in pre:
        t, c = zone_reading(res, reading, t_zone), zone_reading(res, reading, c_zone)
        if t and c:
            gaps.append(t[0] - c[0])
    if len(gaps) < 3:
        return None
    return t975(len(gaps) - 1) * math.sqrt(2) * stdev(gaps)


def analyze_reading(
    reading: str, side: str, base: dict, later: list[tuple[str, date, dict]], start: date,
    pre: list[dict] | None = None,
) -> dict[str, Any]:  # fmt: skip
    """Difference-in-differences of one reading over the trial's check-ins, with its verdict."""
    t_zone, c_zone = _side_zone(reading, side), _side_zone(reading, _other(side))
    t0, c0 = zone_reading(base, reading, t_zone), zone_reading(base, reading, c_zone)
    floor = _pre_floor(pre or [], reading, t_zone, c_zone)
    points = []
    if t0 and c0:
        for sid, day, res in later:
            tk, ck = zone_reading(res, reading, t_zone), zone_reading(res, reading, c_zone)
            if not (tk and ck):
                continue
            q = t975(min(t0[2], c0[2], tk[2], ck[2]) - 1)
            t_band = q * math.hypot(t0[1], tk[1])
            c_band = q * math.hypot(c0[1], ck[1])
            band = q * math.sqrt(t0[1] ** 2 + tk[1] ** 2 + c0[1] ** 2 + ck[1] ** 2)
            if floor is not None:
                band = max(band, floor)
            points.append(
                {
                    "session_id": sid,
                    "day": day.isoformat(),
                    "week": round((day - start).days / 7, 1),
                    "treated_change": round(tk[0] - t0[0], 3),
                    "treated_band": round(t_band, 3),
                    "control_change": round(ck[0] - c0[0], 3),
                    "control_band": round(c_band, 3),
                    "difference": round((tk[0] - t0[0]) - (ck[0] - c0[0]), 3),
                    "band": round(band, 3),
                }
            )
    out = {
        "id": reading,
        "label": LABELS[reading],
        "treated_zone": t_zone,
        "control_zone": c_zone,
        "baseline": None if not (t0 and c0) else {"treated": t0[0], "control": c0[0]},
        "points": points,
        "side_floor": None if floor is None else round(floor, 3),
    }
    return {**out, **verdict(reading, points)}


def verdict(reading: str, points: list[dict]) -> dict[str, Any]:
    """'changed_more' when the latest check-in's difference is beyond its band and the one before
    points the same way; 'no_difference' otherwise; 'not_enough' before MIN_CHECKINS."""
    if len(points) < MIN_CHECKINS:
        return {
            "verdict": "not_enough",
            "words": f"Not enough check-ins yet: {len(points)} of {MIN_CHECKINS} since the start.",
        }
    last, prev = points[-1], points[-2]
    beyond = abs(last["difference"]) > last["band"]
    same_way = last["difference"] * prev["difference"] > 0
    if not (beyond and same_way):
        return {
            "verdict": "no_difference",
            "words": "No difference between the sides beyond the normal range.",
        }
    higher = last["difference"] > 0
    way = "improved" if higher == (reading in WANTED_HIGHER) else "other_way"
    word = "higher" if higher else "lower"
    tail = "" if way == "improved" else " (the other way from what people usually want)"
    return {
        "verdict": "changed_more",
        "direction": word,
        "way": way,
        "words": (
            f"The trial side changed more than the other side, beyond the noise: its "
            f"{LABELS[reading].lower()} went {word} compared with the other side{tail}."
        ),
    }


def analyze(trial: dict[str, Any], sessions: list[tuple[str, dict[str, Any]]]) -> dict[str, Any]:
    """The trial's state from the person's ordinary face check-ins."""
    rows = _rows(sessions)
    start = _day(trial["started_at"])
    end = _day(trial["ended_at"]) if trial.get("ended_at") else None
    b = _baseline(rows, start)
    weeks_in = round(((end or datetime.now(UTC).date()) - start).days / 7, 1)
    base = {
        "weeks_in": weeks_in,
        "due": weeks_in >= trial["weeks"],
        "min_checkins": MIN_CHECKINS,
        "caveat": CAVEAT,
    }
    if b is None:
        return {
            **base,
            "baseline": None,
            "checkins": 0,
            "readings": [
                {"id": r, "label": LABELS[r], "points": [], **verdict(r, [])}
                for r in trial["readings"]
            ],
        }
    bid, bday, bres, mode = rows[b]
    # the same way of taking photos as the baseline: modes are not compared (CONTRACT 2.4)
    later = [
        (sid, day, res)
        for sid, day, res, m in rows[b + 1 :]
        if m == mode and day > bday and (end is None or day <= end)
    ]
    pre = [
        res
        for _, day, res, m in rows[:b]
        if m == mode and day >= bday - timedelta(days=PRE_MAX_DAYS)
    ]
    readings = [
        analyze_reading(r, trial["side"], bres, later, start, pre) for r in trial["readings"]
    ]
    return {
        **base,
        "baseline": {"session_id": bid, "day": bday.isoformat()},
        "checkins": len(later),
        "readings": readings,
    }


# --- a labelled example (simulated data, never a measurement) ---------------------------------


def _sim_result(treated: float, control: float, sd: float, n: int = 5) -> dict[str, Any]:
    zones = {
        z: {"value": v, "within_session_sd": sd, "mdc95": None, "n": n}
        for z, v in (("right_cheek", treated), ("left_cheek", control))
    }
    return {
        "quality": {"passed": True},
        "metrics": [{"id": "redness", "value": 0.0, "extras": {"by_zone": zones}}],
    }


def example() -> dict[str, Any]:
    """A worked example from simulated numbers (fixed seed): redness on a trial side that eases
    by 0.4 a* a week while a room-light shift moves both sides together. Labelled simulated."""
    import random

    rng = random.Random(7)
    start = date(2026, 1, 5)
    rows = []
    for k in range(7):
        light = rng.uniform(-1.2, 1.2) if k else 0.0  # each week a different room light
        treated = 14.0 + light - 0.4 * k + rng.gauss(0, 0.15)
        control = 13.6 + light + rng.gauss(0, 0.15)
        doc = {
            "site": "face_full",
            "status": "done",
            "measured": True,
            "capture_mode": "uncalibrated",
            "created_at": datetime(2026, 1, 5, 12, tzinfo=UTC) + timedelta(weeks=k),
            "result_json": json.dumps(_sim_result(treated, control, 0.25)),
        }
        rows.append((f"sim_{k}", doc))
    trial = {
        "id": "tr_example",
        "name": "Example serum",
        "side": "right",
        "started_at": start.isoformat(),
        "ended_at": (start + timedelta(weeks=6)).isoformat(),
        "weeks": 6,
        "readings": ["redness"],
        "status": "ended",
    }
    return {**trial, "simulated": True, "analysis": analyze(trial, rows)}


def new_id() -> str:
    return f"tr_{secrets.token_hex(4)}"


def pick_side() -> Side:
    """Random assignment by code, never by Gemini or the person."""
    return secrets.choice(("right", "left"))
