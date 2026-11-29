"""Why did it change? Gemini proposes, statistics test (docs/GEMINI_SPEC.md 5.12, Nov 29).

For one reading on one check-in, Gemini reads the person's timeline (readings per check-in, routine
start and stop dates, logged use, noted changes, how each photo was taken) and proposes 3-5
candidate explanations from a FIXED set of kinds, each naming ids that must exist and the way it
expects the reading to have moved. Gemini writes no text at all: no number, no verdict.

Code first checks each candidate's direction against what the product is for (its catalog concerns
and key actives): starting a product aimed at a reading can only explain that reading improving,
stopping it only explain it going the other way; a candidate that says otherwise is rejected with
the reason. Code then tests every remaining candidate on the person's own series
(app/why_stats.py), corrects the request's tests together (Holm), and keeps only the
supported ones, written by code in "fits" / "lines up with" words with the test behind each. When
Gemini is down, past the daily cap, or proposes nothing valid, a fixed rule proposes instead (every
product started or stopped in the series, plus how the photos were taken) and the same tests run.

Kept per check-in and reading (`why.{metric}` on the session, keyed by a fingerprint of the facts),
so a repeat costs no Gemini call; capped per person per day (app/limits.py `why_changed`).
"""

import hashlib
import json
import logging
import math
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field

from app import baselines, catalog, changes, cohort, explain, gemini, limits, trial
from app import why_stats as st
from app.results import measured_result
from app.store import Store

log = logging.getLogger("willow.why")

PROMPT_ID = "why_changed"
VERSION = 4  # a new version recomputes kept answers (2: Holm across the request, directions;
# 3: every tested explanation in plain words, `tested`; 4: `tested[].trial`, the split-face offer)
MAX_HYPOTHESES = 5
METRIC_IDS = (
    "tone_ita", "pigment_spots", "tone_evenness", "redness", "blemishes", "pores", "texture",
    "lines", "dark_circles", "shine", "glow",
)  # fmt: skip
KINDS = (
    "product_started", "product_stopped", "usage_frequency", "zone_specific",
    "capture_conditions", "seasonal_or_time", "note_event",
)  # fmt: skip
Kind = Literal[
    "product_started", "product_stopped", "usage_frequency", "zone_specific",
    "capture_conditions", "seasonal_or_time", "note_event",
]  # fmt: skip


class Hypothesis(BaseModel):
    kind: Kind
    metric: str = Field(max_length=32)
    expected_direction: Literal["up", "down"]
    product_id: str | None = Field(default=None, max_length=80)  # product_*, usage_frequency
    zone: str | None = Field(default=None, max_length=32)  # zone_specific
    tag: str | None = Field(default=None, max_length=32)  # note_event


class Proposal(BaseModel):
    hypotheses: list[Hypothesis] = Field(default_factory=list, max_length=8)


INSTRUCTIONS = f"""You propose possible explanations for why one skin reading changed, for code to
test against the person's own data. You do not decide anything and you write no sentences.
Return 3 to 5 "hypotheses", each one of these kinds, using only ids from INPUT:
- product_started: the reading moved after the person started routine product product_id.
- product_stopped: the reading moved after they stopped product_id.
- usage_frequency: how often they used product_id (logged days) goes with how the reading moved.
- zone_specific: the change sits in one face area, zone (one of INPUT zones).
- capture_conditions: the photos were taken differently (light, sharpness, head turn).
- seasonal_or_time: season or time of day.
- note_event: something they noted at check-ins, tag (one of INPUT tags_noted).
"metric" is always INPUT metric. "expected_direction" is the way this explanation would move the
reading: "up" or "down". INPUT better_direction is the way people want this reading to go: starting
a product made for it (its concerns) moves it that way; stopping one moves it the other way.
Prefer explanations the dates make possible; always include
capture_conditions. Never invent ids. Kinds: {", ".join(KINDS)}."""


# ---------------------------------------------------------------------------------------------
# The person's series


def _when(ts: Any) -> datetime | None:
    if isinstance(ts, datetime):
        return ts if ts.tzinfo else ts.replace(tzinfo=UTC)
    try:
        return datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
    except ValueError:
        return None


def _tags(doc: dict[str, Any]) -> set[str]:
    """Tags the person confirmed on a check-in (app/changes.py). Their free-text note is not
    read into tags here: a word list misreads "always worse the week before my period"."""
    c = doc.get("changes")
    return {t for t in (c.get("tags") or []) if t in changes.TAGS} if isinstance(c, dict) else set()


def series(
    sessions: list[tuple[str, dict[str, Any]]], target: dict[str, Any], metric_id: str
) -> list[st.Point]:
    """The reading on every measured check-in taken the same way as `target` (site, capture mode,
    and for counts with or without cheeks), up to and including it, oldest first."""
    t_at = _when(target.get("created_at"))
    t_result = measured_result(target) or {}
    cheeks = baselines.with_cheeks(t_result) if metric_id in baselines.CONFIRMED_COUNTS else None
    out = []
    for sid, d in sessions:
        at = _when(d.get("created_at"))
        if (
            at is None
            or t_at is None
            or at > t_at
            or d.get("site") != target.get("site")
            or d.get("capture_mode") != target.get("capture_mode")
            or not changes._passed(d)
        ):
            continue
        result = measured_result(d) or {}
        if cheeks is not None and baselines.with_cheeks(result) != cheeks:
            continue
        m = next((x for x in result.get("metrics", []) if x["id"] == metric_id), None)
        if not m or m.get("value") is None:
            continue
        q = result.get("quality") or {}
        yaw = (q.get("pose") or {}).get("yaw")
        zones = ((m.get("extras") or {}).get("by_zone")) or {}
        out.append(
            st.Point(
                sid=sid,
                day=at.date(),
                value=float(m["value"]),
                mdc95=m.get("mdc95"),
                sd=m.get("within_session_sd"),
                zones={
                    z: float(v["value"])
                    for z, v in zones.items()
                    if isinstance(v, dict) and v.get("value") is not None
                },
                light=(result.get("light_reference") or {}).get("sclera_l_star"),
                sharpness=q.get("sharpness"),
                yaw=abs(yaw) if isinstance(yaw, int | float) else None,
                hour=at.hour,
                tags=_tags(d),
            )
        )
    return sorted(out, key=lambda p: (p.day, p.sid))


def _day(text: Any) -> date | None:
    try:
        return date.fromisoformat(str(text)[:10]) if text else None
    except ValueError:
        return None


def routine(store: Store, uid: str) -> dict[str, dict[str, Any]]:
    """Routine entries by id: name, dates, concerns, application areas."""
    out = {}
    for eid, e in store.routine_list(uid):
        if e.get("sample"):
            continue
        out[eid] = {
            "name": " ".join(x for x in (e.get("brand"), e.get("custom_name")) if x) or "a product",
            "category": e.get("category"),
            "product_id": e.get("product_id"),
            "started": _day(e.get("started_at")),
            "stopped": _day(e.get("ended_at")),
            "concerns": list(e.get("concerns") or []),
            "actives": [
                str(a.get("name", "")).lower()
                for a in e.get("key_actives") or []
                if isinstance(a, dict)
            ],
            "zones": [z for z in e.get("applied_sites") or [] if z in changes.ZONE_WORDS],
        }
    return out


def use_counts(logs: list[dict[str, Any]], entry_id: str, points: list[st.Point]) -> list[int]:
    """Days the product was ticked between each pair of consecutive check-ins (after the first,
    up to and including the second)."""
    days = sorted(d["date"] for d in logs if (d.get("used") or {}).get(entry_id))
    return [
        sum(1 for d in days if a.day.isoformat() < d <= b.day.isoformat())
        for a, b in zip(points, points[1:], strict=False)
    ]


# ---------------------------------------------------------------------------------------------
# Gemini proposes; code checks the proposal


def facts(
    metric_id: str, points: list[st.Point], products: dict[str, dict], used: dict[str, int]
) -> dict[str, Any]:
    """What Gemini reads: dates, readings, routine dates and use, noted tags, photo conditions.
    No photo, no note text, no name of the person."""
    return {
        "metric": metric_id,
        "better_direction": None
        if metric_id == "tone_ita"
        else ("up" if metric_id in explain.WANTED_HIGHER else "down"),
        "series": [
            {
                "date": p.day.isoformat(),
                "value": round(p.value, 2),
                "tags_noted": sorted(p.tags),
                "eye_white_brightness": p.light,
                "sharpness": p.sharpness,
                "head_turn_deg": p.yaw,
            }
            for p in points
        ],
        "routine": [
            {
                "product_id": eid,
                "name": e["name"],
                "category": e["category"],
                "started": e["started"].isoformat() if e["started"] else None,
                "stopped": e["stopped"].isoformat() if e["stopped"] else None,
                "concerns": e["concerns"],
                "days_logged": used.get(eid, 0),
            }
            for eid, e in sorted(products.items())
        ],
        "zones": sorted({z for p in points for z in p.zones if z in changes.ZONE_WORDS}),
        "tags_noted": sorted({t for p in points for t in p.tags}),
    }


def valid(
    hyps: list[Hypothesis], metric_id: str, products: dict[str, dict], f: dict[str, Any]
) -> tuple[list[Hypothesis], int]:
    """The proposal's usable hypotheses (ids that exist, the asked metric, the fields each kind
    needs, no repeats, at most MAX_HYPOTHESES) and how many were dropped."""
    out, seen = [], set()
    for h in hyps:
        ok = h.metric == metric_id
        if h.kind in ("product_started", "product_stopped", "usage_frequency"):
            ok = ok and h.product_id in products
            if h.kind == "product_started":
                ok = ok and products.get(h.product_id or "", {}).get("started") is not None
            if h.kind == "product_stopped":
                ok = ok and products.get(h.product_id or "", {}).get("stopped") is not None
        if h.kind == "zone_specific":
            ok = ok and h.zone in f["zones"]
        if h.kind == "note_event":
            ok = ok and h.tag in changes.TAGS
        key = (h.kind, h.product_id, h.zone, h.tag)
        if ok and key not in seen and len(out) < MAX_HYPOTHESES:
            seen.add(key)
            out.append(h)
    return out, len(hyps) - len(out)


# Key actives and the readings they are made for (a few well-known ones; the catalog concerns,
# cohort.CONCERN_METRICS, cover the rest). Lowercase substrings of the active's name.
ACTIVE_METRICS = {
    "salicylic": ("blemishes", "pores", "shine"),
    "benzoyl peroxide": ("blemishes",),
    "adapalene": ("blemishes",),
    "azelaic": ("blemishes", "redness", "pigment_spots"),
    "tranexamic": ("pigment_spots",),
    "arbutin": ("pigment_spots",),
    "retinol": ("lines", "texture"),
    "retinal": ("lines", "texture"),
}


def aimed_at(entry: dict[str, Any], metric_id: str) -> bool:
    """Is the product made for this reading (its catalog concerns or key actives)?"""
    by_concern = any(metric_id in cohort.CONCERN_METRICS.get(c, []) for c in entry["concerns"])
    by_active = any(
        metric_id in ms
        for a in entry.get("actives", [])
        for w, ms in ACTIVE_METRICS.items()
        if w in a
    )
    return by_concern or by_active


def expected_way(kind: str, entry: dict[str, Any], metric_id: str) -> str | None:
    """The way starting or stopping a product moves a reading it is made for: starting it, the
    way people want the reading to go (lower, or higher for under-eye and glow); stopping it, the
    other way. None when code has no expectation (not made for it, skin tone, other kinds)."""
    if kind not in ("product_started", "product_stopped") or metric_id == "tone_ita":
        return None
    if not aimed_at(entry, metric_id):
        return None
    better = "up" if metric_id in explain.WANTED_HIGHER else "down"
    return better if kind == "product_started" else ("down" if better == "up" else "up")


def directions(
    hyps: list[Hypothesis], metric_id: str, products: dict[str, dict]
) -> tuple[list[Hypothesis], list[dict[str, Any]]]:
    """(kept, rejected with the reason): a product hypothesis whose direction contradicts what
    the product is for is not tested (stopping a blemish product does not explain fewer
    blemishes; starting it may)."""
    kept, rejected = [], []
    for h in hyps:
        way = expected_way(h.kind, products.get(h.product_id or "", {"concerns": []}), metric_id)
        if way is None or way == h.expected_direction:
            kept.append(h)
            continue
        did = "starting" if h.kind == "product_started" else "stopping"
        rejected.append(
            {
                **h.model_dump(exclude_none=True),
                "reason": "direction_contradicts_product",
                "why": f"{did} a product made for this reading would move it {way}, "
                f"not {h.expected_direction}",
            }
        )
    return kept, rejected


def by_rules(metric_id: str, products: dict[str, dict], points: list[st.Point]) -> list[Hypothesis]:
    """Without Gemini: every product started or stopped within the series, products made for
    this reading first (the way code expects, else started down and stopped up, the other way
    for readings people want higher), plus the photos."""
    out: list[Hypothesis] = []
    if points:
        lo, hi = points[0].day, points[-1].day
        ordered = sorted(products.items(), key=lambda kv: (not aimed_at(kv[1], metric_id), kv[0]))
        for eid, e in ordered:
            for kind, day in (("product_started", e["started"]), ("product_stopped", e["stopped"])):
                if day and lo < day <= hi:
                    way = "down" if kind == "product_started" else "up"
                    out.append(
                        Hypothesis(
                            kind=kind, metric=metric_id, product_id=eid, expected_direction=way
                        )
                    )
    if metric_id in explain.WANTED_HIGHER:
        out = [h.model_copy(update={"expected_direction": _flip(h)}) for h in out]
    out = [
        h.model_copy(update={"expected_direction": way})
        if (way := expected_way(h.kind, products[h.product_id or ""], metric_id))
        else h
        for h in out
    ]
    out = out[: MAX_HYPOTHESES - 1]
    out.append(Hypothesis(kind="capture_conditions", metric=metric_id, expected_direction="down"))
    return out


def _flip(h: Hypothesis) -> str:
    return "up" if h.expected_direction == "down" else "down"


def ask_gemini(f: dict[str, Any]) -> Proposal:
    """Gemini's raw proposal for the facts (raises gemini.GeminiError)."""
    return gemini.generate_json(
        PROMPT_ID,
        [json.dumps({"INPUT": f})],
        Proposal,
        instructions=INSTRUCTIONS,
        temperature=0.0,
        max_output_tokens=1200,
    )


def propose(
    store: Store, uid: str, action: str, metric_id: str, f: dict, products: dict
) -> tuple[list[Hypothesis], str, int]:
    """(hypotheses, source, dropped): Gemini's, else the rule's."""
    try:
        limits.take(store, uid, action)
    except HTTPException:
        return [], "rules", 0  # past the cap: the rule proposes
    try:
        out = ask_gemini(f)
    except gemini.GeminiError:
        limits.refund(store, uid, action)
        return [], "rules", 0
    hyps, dropped = valid(out.hypotheses, metric_id, products, f)
    return hyps, "gemini", dropped


# ---------------------------------------------------------------------------------------------
# Tests and words


def _n(v: float, places: int) -> str:
    return f"{v:.{places}f}"


def _weeks(days: int) -> str:
    w = round(days / 7)
    return "the same week as" if w == 0 else f"{w} week{'s' if w != 1 else ''} after"


def _date(text: str) -> str:
    d = date.fromisoformat(text)
    return f"{d.day} {d:%b}"


def test(
    h: Hypothesis,
    points: list[st.Point],
    products: dict[str, dict],
    logs: list[dict[str, Any]],
) -> dict[str, Any]:
    """The hypothesis' test result (app/why_stats.py)."""
    e = products.get(h.product_id or "")
    if h.kind == "product_started":
        r = st.timing(points, e["started"], h.expected_direction, e["zones"] or None)
        if (
            r["status"] == "supported"
            and e["stopped"]
            and e["stopped"].isoformat() < r["shift_day"]
        ):
            r = {**r, "status": "not_supported", "reason": "stopped before the shift"}
        return r
    if h.kind == "product_stopped":
        return st.timing(points, e["stopped"], h.expected_direction, e["zones"] or None)
    if h.kind == "usage_frequency":
        if len(points) < 2 or not logs:
            return st.check("not_enough_data", "dose_response", n=max(0, len(points) - 1))
        counts = use_counts(logs, h.product_id or "", points)
        return st.usage(points, counts, h.expected_direction)
    if h.kind == "zone_specific":
        return st.zone_specific(points, h.zone or "", h.expected_direction)
    if h.kind == "capture_conditions":
        return st.capture(points)
    if h.kind == "seasonal_or_time":
        return st.season(points)
    return st.tagged(points, h.tag or "", h.expected_direction)


def assess(
    hyps: list[Hypothesis],
    points: list[st.Point],
    products: dict[str, dict],
    logs: list[dict[str, Any]],
) -> list[tuple[Hypothesis, dict[str, Any]]]:
    """Every hypothesis tested, then corrected together (Holm): what is supported is decided
    here, for Gemini's proposals and the rule's alike (also what api/evals/why_ablation.py runs)."""
    results = st.holm([test(h, points, products, logs) for h in hyps])
    return list(zip(hyps, results, strict=True))


COVARIATE_WORDS = {
    "light": "how bright the light was",
    "sharpness": "how sharp the photos were",
    "yaw": "how far your head was turned",
}
TEST_WORDS = {
    "shift_after_date": "Shift-after-date test",
    "dose_response": "Use vs change (Spearman)",
    "zone_concentration": "Area test (Welch t)",
    "capture_covariates": "Photo conditions (Spearman)",
    "time_of_day": "Time-of-day test (Spearman)",
    "tagged_vs_rest": "Noted weeks vs the rest (Welch t)",
}


def _p_words(r: dict[str, Any]) -> str:
    """The chip's p: Holm-adjusted across the request's tests (floored at 3 places, so an
    adjusted 0.0496 reads 0.049, never 0.050)."""
    if r.get("p_adj") is None:
        return f"p = {r['p']:.2f}" if r.get("p") is not None else ""
    adj = math.floor(r["p_adj"] * 1000) / 1000
    shown = "< 0.001" if adj < 0.001 else f"= {adj:.3f}"
    return f"adjusted p {shown} (Holm, {r['family']} test{'s' if r['family'] != 1 else ''})"


def words(
    h: Hypothesis,
    r: dict[str, Any],
    label: str,
    places: int,
    products: dict[str, dict],
) -> tuple[str, str]:
    """(sentence, checked-by chip) for a supported hypothesis, written by code from the test's
    own numbers. Never a cause."""
    name = products.get(h.product_id or "", {}).get("name", "")
    p = _p_words(r)
    if h.kind in ("product_started", "product_stopped"):
        did = "started" if h.kind == "product_started" else "stopped"
        text = (
            f"{label} moved from about {_n(r['before'], places)} to about "
            f"{_n(r['after'], places)} from {_date(r['shift_day'])}, {_weeks(r['onset_days'])} "
            f"you {did} {name}. The timing fits; an association, not proof."
        )
        chip = f"{TEST_WORDS[r['test']]} · {r['n']} check-ins · {p}"
    elif h.kind == "usage_frequency":
        text = (
            f"Between check-ins, the more days you logged {name}, the more {label.lower()} "
            f"moved {'up' if h.expected_direction == 'up' else 'down'}. It lines up; "
            "an association, not proof."
        )
        chip = f"{TEST_WORDS[r['test']]} · {r['n']} gaps · rho = {r['rho']:.2f} · {p}"
    elif h.kind == "zone_specific":
        where = changes.ZONE_WORDS.get(h.zone or "", "in one area")
        text = f"The change sits mostly {where}: it moved more there than anywhere else."
        chip = f"{TEST_WORDS[r['test']]} · {r['n_before'] + r['n_after']} check-ins · {p}"
    elif h.kind == "capture_conditions":
        text = (
            f"{label} follows {COVARIATE_WORDS[r['covariate']]} in your photos, so part of the "
            "change may be the photos, not your skin."
        )
        chip = f"{TEST_WORDS[r['test']]} · {r['n']} check-ins · rho = {r['rho']:.2f} · {p}"
    elif h.kind == "seasonal_or_time":
        text = f"{label} lines up with the time of day you took your photos."
        chip = f"{TEST_WORDS[r['test']]} · {r['n']} check-ins · rho = {r['rho']:.2f} · {p}"
    else:
        about = changes.TAGS.get(h.tag or "", ("", "that"))[1]
        text = (
            f"{label} was {'higher' if r['effect'] > 0 else 'lower'} on check-ins where you "
            f"noted {about}. It lines up; an association, not proof."
        )
        chip = f"{TEST_WORDS[r['test']]} · {r['n_with']} noted, {r['n_without']} not · {p}"
    return text, chip


COVARIATES_SHORT = "Photo light, sharpness or head turn"
TIMING_TESTS = ("product_started", "product_stopped")


def _p2(p: float) -> str:
    """A raw p in two places, floored (0.049 reads 0.04, never a rounded-up 0.05)."""
    floored = math.floor(p * 100) / 100
    return "< 0.01" if floored < 0.01 else f"{floored:.2f}"


def _signed(x: float, places: int) -> str:
    v = round(x, places)
    return ("+" if v > 0 else "−" if v < 0 else "") + _n(abs(v), places)


def _result_words(h: Hypothesis, r: dict[str, Any]) -> tuple[str, str]:
    """(outcome, words) for a test that did not pass, in plain words. outcome: not_significant
    (its own test passed, the correction across the request's tests did not), no_link or
    not_enough_data."""
    if r["status"] == "not_enough_data":
        if r.get("reason") == "no check-in before the date":
            return "not_enough_data", "no check-in before that date to compare with"
        return "not_enough_data", "not enough check-ins to test yet"
    if r.get("reason") == "not significant once corrected":
        n = r["family"]
        return "not_significant", (
            f"p {_p2(r['p'])}, not significant once corrected for {n} test{'s' if n != 1 else ''}"
        )
    if r.get("reason") == "stopped before the shift":
        return "no_link", "it was stopped before the change began"
    p = r.get("p")
    if p is None or p * r.get("looks", 1) >= st.ALPHA:
        return "no_link", "no clear link" + (f" (p {_p2(p)})" if p is not None else "")
    # its p passed, another of the test's conditions did not
    if r.get("band") is not None and r.get("effect") is not None and abs(r["effect"]) <= r["band"]:
        return "no_link", "the shift stayed within your normal range"
    if h.kind in TIMING_TESTS and not 0 <= r.get("onset_days", 0) <= st.MAX_ONSET_DAYS:
        return "no_link", "the shift did not come in the weeks after it"
    if r.get("top_zone"):
        return "no_link", "the biggest change was in another area"
    return "no_link", "no clear link"


def tested_line(
    h: Hypothesis,
    r: dict[str, Any],
    label: str,
    places: int,
    products: dict[str, dict],
    m: dict[str, Any],
) -> dict[str, Any]:
    """One tested explanation in plain words, written by code from the test's own numbers
    ("Started X 27 Sep → blemishes −19 from 4 Oct; p 0.04, not significant once corrected for 4
    tests"). A product started before this reading improved gets that said first (Home's
    "improved since you started it" is the same reading's verdict; the timing test is the
    stricter question). Never a cause."""
    e = products.get(h.product_id or "", {})
    name = e.get("name", "")
    if r["status"] == "supported":
        outcome, said = "supported", "fits"
    else:
        outcome, said = _result_words(h, r)
    if h.kind in TIMING_TESTS:
        did = "Started" if h.kind == "product_started" else "Stopped"
        day = e.get("started") if h.kind == "product_started" else e.get("stopped")
        what = f"{did} {name}" + (f" {_date(day.isoformat())}" if day else "")
        if r.get("effect") is not None and r.get("shift_day"):
            what += (
                f" → {label.lower()} {_signed(r['effect'], places)} from {_date(r['shift_day'])}"
            )
        improved = (
            h.kind == "product_started"
            and outcome != "supported"
            and m.get("verdict") == "real_change"
            and explain.way_of(m, m.get("delta")) == "improved"
            and day is not None
        )
        offer = trial_offer(h, e, outcome, improved, label, said, m)
        if improved:
            text = (
                f"{label} improved after you started {name} ({_date(day.isoformat())}); the "
                f"timing test can't single it out yet ({said})."
            )
            return {"kind": h.kind, "text": text, "outcome": outcome, "improved_since": True,
                    **offer}  # fmt: skip
        return {"kind": h.kind, "text": f"{what}; {said}", "outcome": outcome,
                "improved_since": False, **offer}  # fmt: skip
    elif h.kind == "usage_frequency":
        text = f"How often you used {name}: {said}"
    elif h.kind == "zone_specific":
        where = changes.ZONE_WORDS.get(h.zone or "", "in one area")
        text = f"Change mostly {where}: {said}"
    elif h.kind == "capture_conditions":
        text = f"{COVARIATES_SHORT}: {said}"
    elif h.kind == "seasonal_or_time":
        text = f"Time of day of your photos: {said}"
    else:
        short = changes.TAGS.get(h.tag or "", ("a note", ""))[0]
        text = f"Check-ins tagged {short}: {said}"
    return {"kind": h.kind, "text": text, "outcome": outcome, "improved_since": False}


def trial_offer(
    h: Hypothesis,
    e: dict[str, Any],
    outcome: str,
    improved: bool,
    label: str,
    said: str,
    m: dict[str, Any],
) -> dict[str, Any]:
    """{"trial": offer} when statistics could not confirm a product the person started and a
    split-face trial could (app/trial.py): the reading improved after it or its timing test passed
    alone but not once corrected; the product is still in the routine, from the catalog, and can
    be used on one side for this reading (trial.testable). Else {} (no field)."""
    if (
        h.kind != "product_started"
        or e.get("stopped")
        or not (improved or outcome == "not_significant")
    ):
        return {}
    product = catalog.by_id(e.get("product_id") or "")
    if product is None or not trial.testable(product, m["id"]):
        return {}
    reason = f"timing test: {said}"
    return {"trial": {"entry_id": h.product_id, "metric_id": m["id"], "label": label,
                      "name": e.get("name", ""), "reason": reason}}  # fmt: skip


ORDER = {"supported": 0, "not_significant": 2, "no_link": 3, "not_enough_data": 4}


def _also(h: Hypothesis, r: dict[str, Any], products: dict[str, dict], first: date) -> list[str]:
    """Other products started or stopped after the first check-in and within the onset window
    before the same shift: timing alone cannot tell them apart."""
    if h.kind not in ("product_started", "product_stopped") or "shift_day" not in r:
        return []
    shift_day = date.fromisoformat(r["shift_day"])
    lo = max(shift_day - timedelta(days=st.MAX_ONSET_DAYS), first)
    out = []
    for eid, e in sorted(products.items()):
        if eid == h.product_id:
            continue
        if any(d and lo < d <= shift_day for d in (e["started"], e["stopped"])):
            out.append(e["name"])
    return out


def fingerprint(f: dict[str, Any], logs_n: int) -> str:
    raw = json.dumps({"f": f, "logs": logs_n, "v": VERSION}, sort_keys=True, default=str)
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


def explain_change(
    store: Store,
    uid: str,
    sid: str,
    doc: dict[str, Any],
    metric_id: str,
    action: str = "why_changed",
) -> dict[str, Any] | None:
    """GET /v1/sessions/{id}/why/{metric}: the supported explanations, each with its test, and
    `tested`: every explanation checked, in plain words, supported first. None when the
    check-in has no such reading."""
    result = measured_result(doc) or {}
    m = next((x for x in result.get("metrics", []) if x["id"] == metric_id), None)
    if metric_id not in METRIC_IDS or not m or m.get("value") is None:
        return None
    points = series(store.sessions_list(uid), doc, metric_id)
    products = routine(store, uid)
    logs = []
    if points:
        lo, hi = points[0].day - timedelta(days=1), points[-1].day
        logs = store.routine_logs(uid, lo.isoformat(), hi.isoformat())
    used = {eid: sum(1 for d in logs if (d.get("used") or {}).get(eid)) for eid in products}
    f = facts(metric_id, points, products, used)
    key = fingerprint(f, len(logs))
    kept = ((doc.get("why") or {}).get(metric_id)) or {}
    if kept.get("key") == key and kept.get("v") == VERSION:
        return kept["out"]

    label = explain.label_of(m)
    base = {"metric_id": metric_id, "session_id": sid, "n_check_ins": len(points)}
    if len(points) < st.MIN_POINTS:
        out = {**base, "source": "none", "enough": False, "proposed": 0, "dropped": 0,
               "rejected": [], "supported": [], "checked": [], "tested": []}  # fmt: skip
    else:
        hyps, source, dropped = propose(store, uid, action, metric_id, f, products)
        hyps, rejected = directions(hyps, metric_id, products)
        if not hyps:
            hyps, source = by_rules(metric_id, products, points), "rules"
        places = explain.decimals(m)
        supported, checked, tested = [], [], []
        for h, r in assess(hyps, points, products, logs):
            checked.append({**h.model_dump(exclude_none=True), "result": r})
            tested.append({**tested_line(h, r, label, places, products, m), "p": r.get("p", 1.0)})
            if r["status"] == "supported":
                text, chip = words(h, r, label, places, products)
                supported.append(
                    {
                        "kind": h.kind,
                        "text": text,
                        "checked_by": chip,
                        "also": _also(h, r, products, points[0].day),
                        "result": r,
                    }
                )
        supported.sort(key=lambda x: x["result"].get("p_adj", 1.0))  # strongest first
        # supported first, then a product this reading improved after, then the closest calls
        tested.sort(key=lambda t: (1 if t["improved_since"] else ORDER[t["outcome"]], t["p"]))
        tested = [{k: v for k, v in t.items() if k != "p"} for t in tested]
        out = {**base, "source": source, "enough": True, "proposed": len(hyps),
               "dropped": dropped, "rejected": rejected, "supported": supported,
               "checked": checked, "tested": tested}  # fmt: skip
    try:
        store.session_update(uid, sid, {f"why.{metric_id}": {"key": key, "v": VERSION, "out": out}})
    except Exception:  # a cache write never fails the answer
        log.warning("why: could not keep the answer for %s", metric_id)
    return out
