"""Deterministic explanation (GEMINI_SPEC.md section 2, the template fallback).

Used until the Gemini explanation lands, and afterwards whenever Gemini's output fails the number
validator twice. Every number here is copied from the metrics, so it always passes.
"""

import json
import logging
import re
import time
from decimal import ROUND_HALF_UP, Decimal
from difflib import SequenceMatcher
from typing import Any

from pydantic import BaseModel, Field, model_validator

from app import gemini, glossary, numbers

log = logging.getLogger("willow.explain")

DISCLAIMER = "Cosmetic appearance tracking, not a diagnosis."


def _num(x: float | int | None) -> str:
    if x is None:
        return ""
    if isinstance(x, int) or float(x).is_integer():
        return str(int(x))
    return f"{x:g}"


def _signed(x: float | int) -> str:
    s = _num(x)
    return s if s.startswith("-") or s == "0" else f"+{s}"


# Everyday words for a change in each direction, (lower, higher) (web/src/lib/metrics.ts
# METRIC_META decrease / increase). Skin tone has none: it is descriptive, never a direction.
DIRECTION_WORDS = {
    "pigment_spots": ("fewer or fainter dark spots", "more visible dark spots"),
    "tone_evenness": ("a more even tone", "a less even tone"),
    "redness": ("calmer skin", "more redness"),
    "blemishes": ("fewer blemishes", "more blemishes"),
    "pores": ("less visible pores", "more visible pores"),
    "texture": ("smoother skin", "rougher skin"),
    "lines": ("softer lines", "more visible lines"),
    "dark_circles": ("a darker under-eye", "a brighter under-eye"),
    "shine": ("less shine", "more shine"),
    "glow": ("less glow", "more glow"),
}
# Readings the app no longer shows (Dec 2): shine and glow from phone photos move with the room's
# light, the angle and the time since washing far more than with the skin (instrument retest:
# 43.5% / 46.7% false "changed" calls without the room-light floor; with it a real change is
# almost never called). The engine still measures them; nothing the person reads mentions them.
NOT_SHOWN = frozenset({"shine", "glow"})


def shown_metrics(result: dict[str, Any]) -> dict[str, Any]:
    """The result without the readings the app does not show (NOT_SHOWN)."""
    return {**result, "metrics": [m for m in result.get("metrics", []) if m["id"] not in NOT_SHOWN]}


# Words people do not know: never in an explanation (GEMINI_SPEC: plain calm words).
JARGON = re.compile(
    r"\b(delta|noise band|noise threshold|mdc\d*|variance|standard deviation|sd|threshold)\b"
    r"|ΔL\*|\ba\*",
    re.I,
)


# The direction people usually want (web/src/lib/verdict.ts WANTED): lower for most metrics,
# higher for under-eye brightness and glow. Skin tone has none.
WANTED_HIGHER = {"dark_circles", "glow"}
# A change the other way is said gently, never "worse" (UX_SPEC copy rules).
OTHER_WAY = "moved the other way"


def way_of(metric: dict[str, Any], delta: float | None) -> str | None:
    """'improved', 'other_way' or (skin tone) 'shifted' for a delta; None without one."""
    if metric["id"] == "tone_ita" or metric["id"] not in DIRECTION_WORDS:
        return "shifted"
    if not delta:
        return None
    wanted_up = metric["id"] in WANTED_HIGHER
    return "improved" if (delta > 0) == wanted_up else "other_way"


def since_start(metric: dict[str, Any], delta: float) -> str:
    """'fewer blemishes than at your start'; the other way 'moved the other way since your start';
    skin tone only ever 'a shift from your start'."""
    if metric["id"] == "tone_ita":
        return "a shift from your start"
    if way_of(metric, delta) == "other_way":
        return f"{OTHER_WAY} since your start"
    low, high = DIRECTION_WORDS.get(metric["id"], ("a lower reading", "a higher reading"))
    return f"{low if delta < 0 else high} than at your start"


def change_headline(real: list[dict[str, Any]]) -> str:
    """'3 improved since your baseline', '2 improved, 1 moved the other way since your baseline'."""
    counts = {"improved": 0, "other_way": 0, "shifted": 0}
    for m in real:
        counts[way_of(m, m.get("delta")) or "shifted"] += 1
    words = {"improved": "improved", "other_way": OTHER_WAY, "shifted": "shifted"}
    parts = [f"{n} {words[w]}" for w, n in counts.items() if n]
    return f"{', '.join(parts)} since your baseline"


# The app's names where they differ from the engine's labels (web/src/lib/metrics.ts)
APP_LABEL = {"dark_circles": "Under-eye", "tone_ita": "Skin tone (ITA°)"}


def label_of(metric: dict[str, Any]) -> str:
    return APP_LABEL.get(metric["id"], metric["label"])


def item(metric: dict[str, Any], first_reading: bool = True) -> dict[str, Any]:
    label = label_of(metric)
    verdict = metric["verdict"]
    # the numbers exactly as the app shows them, so the sentence matches the card above it
    shown = shown_numbers(metric)
    delta, mdc = shown["delta"], shown["mdc95"]
    # the app's confidence word for these readings (web lib/verdict.ts confidenceOf)
    trend = " (indicative)" if metric["confidence"] == "indicative" else ""
    quoted: list[str] = []
    # one number at most (the size of a real change), the rest in words
    if verdict == "no_baseline" and delta is not None:
        # no direction words: the reading is not judged yet (the rule Gemini is held to, problems())
        summary = (
            f"{label}{trend}: your baseline needs more photos before Willow can say if this is a "
            "real change."
        )
    elif verdict == "no_baseline" and first_reading:
        summary = f"{label}: first reading. Future photos are compared to it."
    elif verdict == "no_baseline":
        # a later session that could not compare this one (a measurement newer than the
        # baseline, a side view, counts from a different photo count): never "first reading"
        summary = f"{label}: not compared with your baseline this time."
    elif verdict == "low_quality":
        summary = f"{label}: photo quality too low to compare this time."
    elif verdict == "real_change" and delta is not None:
        quoted = [_num(abs(delta))]
        summary = f"{label}: {since_start(metric, delta)} (by {quoted[0]}){trend}."
    elif delta is not None and mdc is not None:
        summary = f"{label}: about the same as at your start{trend}."
    else:
        summary = f"{label}: no clear change yet{trend}."
    return {"metric_id": metric["id"], "summary": summary, "quoted_numbers": quoted}


RETAKE = {
    "face_full": "Retake facing a window or lamp, hair back, hands away from your face, looking "
    "straight into the camera.",
    "forearm_treated": "Retake with all four pen dots in view and white paper beside the arm.",
    "forearm_control": "Retake with all four pen dots in view and white paper beside the arm.",
    "cheek_macro": "Retake with the phone about 10 cm from your cheek, one eye still in the photo, "
    "facing a window or lamp.",
    "nose_macro": "Retake with the phone about 10 cm from your nose, one eye still in the photo, "
    "facing a window or lamp.",
    "left_cheek_macro": "Retake with the phone about 10 cm from your left cheek, one eye still in "
    "the photo, facing a window or lamp.",
    "right_cheek_macro": "Retake with the phone about 10 cm from your right cheek, one eye still "
    "in the photo, facing a window or lamp.",
    "forehead_macro": "Retake with the phone about 10 cm from your forehead, hair back and your "
    "brows still in the photo, facing a window or lamp.",
    "chin_macro": "Retake with the phone about 10 cm from your chin, your lower lip still in the "
    "photo, facing a window or lamp.",
}
RETAKE_DEFAULT = "Retake in the same light, holding the phone steady."


# Everyday names for a sentence that lists several readings ("redness, blemishes and dark spots").
PLAIN_NAME = {
    "tone_ita": "skin tone",
    "pigment_spots": "dark spots",
    "tone_evenness": "tone evenness",
    "dark_circles": "under-eye",
}
# Named first on a starting point: the marks people most often follow.
MARKS_FIRST = ("redness", "blemishes", "pigment_spots")
BASELINE_HEADLINE = "This is your baseline"
BASELINE_STEP = "Later check-ins are compared with this one: take them in the same spot and light."
MAX_BASELINE_ITEMS = 3
# From this many readings that held within the usual range, the template names them in one item.
SAME_GROUP_MIN = 3


def plain_name(metric: dict[str, Any]) -> str:
    return PLAIN_NAME.get(metric["id"]) or label_of(metric).lower()


def _listed(names: list[str]) -> str:
    """'redness', 'redness and blemishes', 'redness, blemishes and dark spots'."""
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"


# A grouped sentence names this many readings, then "and N more".
HELD_NAMED = 2


def held_sentence(metrics: list[dict[str, Any]]) -> str:
    """The readings that held, in one sentence: 'Dark spots, redness and 6 more held within your
    normal range.' (eight look-alike "about the same" lines read as a form letter, Nov 29). The
    marks people follow most are named first; the count is code's, never Gemini's."""
    ordered = sorted(
        metrics,
        key=lambda m: MARKS_FIRST.index(m["id"]) if m["id"] in MARKS_FIRST else len(MARKS_FIRST),
    )
    names = [plain_name(m) for m in ordered]
    if len(names) > HELD_NAMED + 1:
        names = [*names[:HELD_NAMED], f"{len(names) - HELD_NAMED} more"]
    listed = _listed(names)
    return f"{listed[0].upper()}{listed[1:]} held within your normal range."


def alike_grouped(
    items: list[dict[str, Any]], metrics: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Items that say the same thing after the reading's name ("Lines: not compared with your
    baseline this time." for lines, shine and glow) in one item naming them, from
    SAME_GROUP_MIN alike; the rest as they are, in order."""
    by_id = {m["id"]: m for m in metrics}
    cores: dict[str, list[dict[str, Any]]] = {}
    for it in items:
        label = label_of(by_id[it["metric_id"]])
        if it["summary"].startswith(f"{label}: ") and not it["quoted_numbers"]:
            cores.setdefault(it["summary"][len(label) + 2 :], []).append(it)
    out, done = [], set()
    for it in items:
        if id(it) in done:
            continue
        group = next((g for g in cores.values() if it in g), [])
        if len(group) < SAME_GROUP_MIN:
            out.append(it)
            continue
        names = _listed([label_of(by_id[g["metric_id"]]).lower() for g in group])
        core = group[0]["summary"][len(label_of(by_id[it["metric_id"]])) + 2 :]
        summary = f"{names[0].upper()}{names[1:]}: {core}"
        out.append({"metric_id": it["metric_id"], "summary": summary, "quoted_numbers": []})
        done.update(id(g) for g in group)
    return out


def is_starting_point(result: dict[str, Any], first_reading: bool) -> bool:
    """A baseline session: photos that passed, nothing compared with anything yet."""
    metrics = result["metrics"]
    return bool(
        first_reading
        and metrics
        and result["quality"]["passed"]
        and all(m["verdict"] in ("no_baseline", "low_quality") for m in metrics)
        and all(m.get("delta") is None for m in metrics)
    )


def baseline_template(result: dict[str, Any]) -> dict[str, Any]:
    """A baseline in one headline and at most three sentences: the readings are grouped, never
    one "first reading" line per metric (nine near-identical sentences, Nov 28)."""
    metrics = result["metrics"]
    read = [m for m in metrics if m["verdict"] == "no_baseline" and m.get("value") is not None]
    unread = [m for m in metrics if m not in read]
    marks = sorted(
        (m for m in read if m["id"] in MARKS_FIRST), key=lambda m: MARKS_FIRST.index(m["id"])
    )
    rest = [m for m in read if m["id"] not in MARKS_FIRST]
    if not marks:
        marks, rest = rest, []
    items = []
    if marks:
        names = _listed([plain_name(m) for m in marks])
        items.append((marks[0], f"Your starting point for {names} is recorded."))
    if rest:
        names = _listed([plain_name(m) for m in rest])
        names = names[0].upper() + names[1:]
        items.append((rest[0], f"{names} {'is' if len(rest) == 1 else 'are'} recorded too."))
    if unread:
        names = _listed([plain_name(m) for m in unread])
        names = names[0].upper() + names[1:]
        items.append((unread[0], f"{names} could not be read from these photos."))
    return {
        "headline": BASELINE_HEADLINE,
        "items": [
            {"metric_id": m["id"], "summary": text, "quoted_numbers": []} for m, text in items
        ],
        "next_steps": [BASELINE_STEP],
        "disclaimer": DISCLAIMER,
    }


def template(result: dict[str, Any], first_reading: bool = True) -> dict[str, Any]:
    if is_starting_point(result, first_reading):
        return baseline_template(result)
    metrics = result["metrics"]
    real = [m for m in metrics if m["verdict"] == "real_change"]
    if not result["quality"]["passed"]:
        headline = "These photos could not be measured"
        steps = [RETAKE.get(result.get("site", ""), RETAKE_DEFAULT)]
    elif metrics and all(m["verdict"] == "no_baseline" for m in metrics):
        if any(m.get("delta") is not None for m in metrics):
            headline = "Compared with your baseline (it needs more photos to judge changes)"
            steps = ["Take 5 photos in one session and make it your baseline."]
        elif first_reading:
            headline = "Your first reading"
            steps = ["Take your next photos in the same spot and light."]
        else:
            headline = "Not compared with your baseline this time"
            steps = ["Take your next photos in the same spot and light."]
    elif real:
        headline = change_headline(real)
        steps = ["Keep the routine steady so the next reading is comparable."]
    else:
        headline = "No clear change since your baseline yet"
        steps = ["Most changes take a few weeks to show. Keep the same light and distance."]
    # Readings that held are said once, by name, never as a row of look-alike sentences.
    same = [
        m
        for m in metrics
        if m["verdict"] == "within_noise"
        and m.get("delta") is not None
        and m.get("mdc95") is not None
    ]
    grouped = same if len(same) >= SAME_GROUP_MIN else []
    rest = [m for m in metrics if m["verdict"] != "real_change" and m not in grouped]
    items = [item(m, first_reading) for m in real]
    if grouped:
        items.append(
            {"metric_id": grouped[0]["id"], "summary": held_sentence(grouped), "quoted_numbers": []}
        )
    items += alike_grouped([item(m, first_reading) for m in rest], metrics)
    return {
        "headline": headline,
        "items": items,
        "next_steps": steps,
        "disclaimer": DISCLAIMER,
    }


# --- Gemini explanation (GEMINI_SPEC.md section 2) -------------------------------------------

# Words Willow never writes about a person (cosmetic language only). "Treated" stays allowed (the
# forearm test's treated square), as does "treatment" as a catalog category; "treat", "treats",
# "treating" and "treatment for" do not. Severity words count only next to what they would grade.
BANNED = re.compile(
    r"\b(diagnos\w*|rosacea|eczema|psoriasis|melasma|dermatitis|melanoma|cancer|disease|"
    r"whiten\w*|fairer|fairness|lighter skin|skin age|flaw\w*|"
    r"acne|pimples?|treat|treats|treating|treatments? (?:for|of)|cur(?:e|es|ed|ing)|"
    r"heal(?:s|ed|ing)?|therap\w*|medicat\w*|prescri\w*|antibiotic\w*|steroid\w*|infect\w*|"
    r"(?:anti-?)?fungal|hormonal|symptom\w*|clinical\w*|remed(?:y|ies)|anti-?inflammatory|"
    r"anti-?bacterial|(?:mild|moderate|severe)(?:ly)? (?:acne|breakouts?|blemishes|redness|"
    r"inflammation|irritation|condition|case|form|scarring|pigmentation|hyperpigmentation))\b",
    re.I,
)
# Willow never calls skin, a reading or a product "safe" ("have been safely set", Nov 28).
SAFE = re.compile(r"\bsafe(?:ly|r|st)?\b", re.I)
CHANGE_WORDS = re.compile(r"\b(real change|improv\w*|worse\w*|better)\b", re.I)
# "cannot be called a real change yet" or "no noise band yet to confirm a real change" is the
# hedge we ask for, not a claim: within a sentence, a mention of "real (change)" after a negation
# does not count. "Improved", "better" and "worse" always count.
NEGATION = re.compile(r"\b(?:cannot|can't|can not|could not|not|no|without|too early)\b", re.I)
REAL = re.compile(r"\breal(?:\s+change)?\b", re.I)


# Words that say a reading moved one way: for a metric with no real change (a first reading,
# within the usual range, or no band yet) they would describe noise as a result.
MOVED_WORDS = re.compile(
    r"\b(calmer|clearer|brighter|smoother|softer|fainter|fewer|more even|less visible|"
    r"healthier|firmer|tighter|plumper|evener|"
    r"less (?:shine|glow|redness)|reduc\w*|increas\w*|decreas\w*|improv\w*|better|worse\w*)\b",
    re.I,
)


SCALE = re.compile(r"\bmeans?\b", re.I)


def _says_it_moved(text: str) -> bool:
    """Direction words outside a negation ("no calmer than at your start" is a hedge)."""
    for clause in re.split(r"[.!?;:,()]", text):
        if SCALE.search(clause):
            continue  # "lower values mean calmer skin" explains the scale
        neg = NEGATION.search(clause)
        if MOVED_WORDS.search(clause[: neg.start()] if neg else clause):
            return True
    return False


def _claims_change(text: str) -> bool:
    for sentence in re.split(r"[.!?;]", text):
        neg = NEGATION.search(sentence)
        if neg:
            head, tail = sentence[: neg.start()], sentence[neg.start() :]
            sentence = head + REAL.sub(" ", tail)
        if CHANGE_WORDS.search(sentence):
            return True
    return False


INSTRUCTIONS = """Explain one skin-measurement session to the person, in plain calm words.
Rules:
- Write for someone with no science background: everyday words, short sentences, the way a friend
  would say it ("7 fewer blemishes than at your start", "your tone looks more even"), using each
  metric's when_lower / when_higher words for the direction of its delta. Never write the words
  delta, noise band, mdc, threshold, variance, standard deviation, value, reading, index, a* or ΔL*.
  Say "check-in" (never session) for one visit's photos.
- At most ONE number per item, and only for a real_change: the size of the change for counts
  ("7 fewer blemishes"); for every other metric say it in words, with no number ("your tone looks
  more even"). Never quote the measured value itself, how much photos usually vary, degrees,
  percentages or scores. The headline has no numbers except the days since the start.
- Each item is one sentence of at most 25 words. Lead with what it means for the person.
- days_between_sample_photos (instead of days_since_baseline): these are Willow's sample photos,
  not the person's own, taken that many days apart. Say "the sample photos are N days apart",
  never days since or from their start.
- Use only the metrics given. Quote numbers exactly as given (delta without its sign, days); never
  compute new numbers, percentages or estimates. Never quote dates or photo numbers ("photo 3").
- verdict real_change: say which way it went, using the metric's way field (no need to explain
  how this is judged). way improved: say plainly that it improved ("26 fewer blemishes than at
  your start"), kind but never gushing: no "lovely", "amazing", "fantastic", "great job" or
  exclamation marks. way other_way: say
  gently that it moved the other way; never "worse", "worsened", "declined", "deteriorated" or
  "got bad", and never alarm. way shifted (skin tone): say it shifted, with no direction.
  within_noise: about the same as at your start, with no number. Say ALL within_noise readings
  in ONE item that names them ("Redness, dark spots, shine and lines held within your normal
  range."), naming every one (never a count), metric_id the first one named; never one item per
  within_noise reading (eight look-alike sentences read as a form letter). The same for any
  readings that would get the same sentence (not compared this time, photo quality too low):
  one item naming them. no_baseline with a delta:
  the change is shown but the baseline needs more photos before it can be called real.
  no_baseline without a delta: this is the first reading, but only when is_baseline is true;
  on a later session it means this one could not be compared with the baseline this time (say
  so, never "first").
  low_quality: the photo could not be compared.
- confidence indicative: call it a trend.
- Never explain how counting or measuring works (photos compared, marks confirmed, averages).
- Never link a change to the routine or to a product ("may be linked to your routine"): the
  "What might explain it" sheet tests that with statistics, and a guess here can contradict it.
- Skin tone (tone_ita) is descriptive: never better or worse, never lighter or darker as a goal.
- No disease names, no diagnosis, no "better/worse" skin.
- is_baseline in the session data tells you which kind of session this is: true means the first
  reading (say so); false means a later session compared with the baseline, so never call it
  "initial" or "first". A delta of 0 or 0.0 means no measurable difference; never write "-0.0".
- When is_baseline is true, nothing has changed yet, so do NOT write one item per metric. Write
  at most 3 items, each a different sentence that groups several readings by name ("Your starting
  point for redness, blemishes and dark spots is recorded."), with metric_id set to the first
  reading it names. Never start two items with the same words. Never say which way a reading
  might go ("for calmer skin", "towards a more even tone"): a starting point has no direction.
- Never use the word "safe" or "safely" (a reading is recorded or saved, never "safely set").
- British spelling (colour, centre), as in the rest of the app.
- headline: one short sentence that says the main thing (what changed, or that everything held
  steady), e.g. "Fewer blemishes than at your start; the rest held steady." Never a bare
  status line ("Here is how your skin looks", "Your check-in is ready"). items: one per metric,
  except the within_noise readings (one grouped item) and a baseline (grouped, at most 3, when
  is_baseline is true), most important
  first, no two starting with the same words and no two saying the same thing. next_steps: up to 3
  short practical capture or routine tips. disclaimer: "Cosmetic appearance tracking, not a
  diagnosis.\""""


class _Item(BaseModel):
    metric_id: str
    summary: str = Field(max_length=200)
    quoted_numbers: list[str] = Field(default_factory=list, max_length=6)


class _Explanation(BaseModel):
    headline: str = Field(max_length=140)
    items: list[_Item] = Field(max_length=11)
    next_steps: list[str] = Field(default_factory=list, max_length=3)
    disclaimer: str = Field(max_length=120)

    @model_validator(mode="after")
    def _house_words(self) -> "_Explanation":
        """One vocabulary (glossary.py): a synonym the model wrote is rewritten to Willow's word."""
        self.headline = glossary.normalise(self.headline)
        self.next_steps = [glossary.normalise(t) for t in self.next_steps]
        for item in self.items:
            item.summary = glossary.normalise(item.summary)
        return self


# How the app displays each unit (web/src/lib/metrics.ts UNIT_LABEL): Gemini quotes these.
UNIT_DISPLAY = {
    "deg": "°",
    "a_star": " a*",
    "pct_area": "% of area",
    "index": "",
    "count": "",
    "per_cm2": " per cm²",
    "delta_l_star": " ΔL*",
}


# Where the contract's unit is too generic ("index"), the metric's own (web/src/lib/metrics.ts)
METRIC_UNIT_DISPLAY = {"lines": "mm/cm²"}


def unit_of(metric: dict[str, Any]) -> str:
    """The unit as the app writes it after the number ("" for counts and indexes)."""
    own = METRIC_UNIT_DISPLAY.get(metric["id"])
    return own if own is not None else UNIT_DISPLAY.get(metric["unit"], metric["unit"]).strip()


def plain_unit(metric: dict[str, Any]) -> str:
    """The unit for text people read: none for the colour-science scores (a*, ΔL*), which are
    plain scores to a reader; the rest as the app writes them."""
    unit = unit_of(metric)
    return "" if unit in ("a*", "ΔL*") else unit


def decimals(metric: dict[str, Any]) -> int:
    """Decimals the app shows a metric with (web/src/lib/metrics.ts decimalsFor): never more
    precision than its noise band supports. Counts are whole numbers."""
    if metric.get("unit") == "count":
        return 0
    # the band the screen formats with (this session's own), even when the band quoted is the
    # baseline's (see with_bands)
    band = metric.get("display_mdc95", metric.get("mdc95"))
    band = 1.0 if band is None else band
    return 0 if band >= 5 else 1 if band >= 0.5 else 2


def with_bands(result: dict[str, Any], bands: dict[str, float | None] | None) -> dict[str, Any]:
    """The result with each compared metric's mdc95 set to the band its verdict used: the
    baseline's. A session's own mdc95 is its spread for later comparisons; quoting it as "the
    noise threshold" contradicted the verdict (and is null for a one-photo session)."""
    if not bands:
        return result
    metrics = []
    for m in result["metrics"]:
        if m.get("delta") is not None and m["id"] in bands:
            m = {**m, "display_mdc95": m.get("mdc95"), "mdc95": bands[m["id"]]}
        metrics.append(m)
    return {**result, "metrics": metrics}


def _shown(x: float | None, places: int) -> float | int | None:
    if x is None:
        return None
    # Round half away from zero, like the web's toFixed for these values: 2.5 blemishes shows as
    # 3 on screen, so Gemini must see 3 too (Python's round() would give 2). A delta that rounds
    # to zero is written as 0, never -0.
    q = Decimal(str(x)).quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)
    return (int(q) if places == 0 else float(q)) + 0


def shown_numbers(metric: dict[str, Any]) -> dict[str, Any]:
    """value, delta and mdc95 exactly as the app shows them."""
    places = decimals(metric)
    return {k: _shown(metric.get(k), places) for k in ("value", "delta", "mdc95")}


def gemini_input(result: dict[str, Any], context: dict[str, Any]) -> dict[str, Any]:
    return {
        "site": result["site"],
        "capture_mode": result["capture_mode"],
        "frames_used": result["frames_used"],
        "quality_passed": result["quality"]["passed"],
        "quality_reasons": result["quality"]["reasons"],
        "warnings": result.get("warnings", []),
        "metrics": [
            {
                "id": m["id"],
                "label": label_of(m),
                "verdict": m["verdict"],
                "direction": m["direction"],
                "confidence": m["confidence"],
                # Unit as the app writes it; none for counts and indexes (never "index"), and
                # none for the a* / ΔL* scores (jargon in a sentence)
                "unit": plain_unit(m),
                **(
                    {}
                    if m["id"] == "tone_ita"
                    else dict(
                        zip(
                            ("when_lower", "when_higher"),
                            gentle_words(m),
                            strict=True,
                        )
                    )
                ),
                **_way_field(m),
                **shown_numbers(m),
            }
            for m in result["metrics"]
        ],
        **context,
    }


def _way_field(metric: dict[str, Any]) -> dict[str, str]:
    """{"way": ...} for a real change (improved, other_way, shifted), else nothing."""
    way = way_of(metric, metric.get("delta")) if metric["verdict"] == "real_change" else None
    return {"way": way} if way else {}


def gentle_words(metric: dict[str, Any]) -> tuple[str, str]:
    """(when_lower, when_higher) with the unwanted side said gently ("moved the other way")."""
    low, high = DIRECTION_WORDS.get(metric["id"], ("lower", "higher"))
    return (OTHER_WAY, high) if metric["id"] in WANTED_HIGHER else (low, OTHER_WAY)


# Harsh words for a change the other way: never in an explanation (it softens the news).
HARSH = re.compile(r"\b(wors\w*|declin\w*|deteriorat\w*|got bad|bad news)\b", re.I)


# Direction words: an item may not contradict the measured direction (an "increase" for a
# delta that went down). "more" / "less" are left out: "more even" is not a direction claim.
UP_WORDS = re.compile(r"\b(increas\w*|rose|risen|higher|went up|up by|gone up)\b", re.I)
DOWN_WORDS = re.compile(
    r"\b(decreas\w*|fell|fallen|lower|went down|down by|gone down|dropped|drop of)\b", re.I
)
SIGNED = re.compile(r"(?<![\d\w])([+\-−])\s?(\d+(?:[.,]\d+)?)")  # not a range: "1-2 weeks"
# Comparisons and scale explanations are not direction claims: "lower than the noise band",
# "the band is higher than the change", "lower values mean smoother skin".
COMPARATIVE = re.compile(r"\b(higher|lower)\s+(than|is|means?|values?|numbers?|scores?)\b", re.I)


def _allowed(data: dict[str, Any]) -> set[str]:
    """Numbers Gemini may quote: the metrics' own, the photo count, the days since the
    baseline and product names ("Retinol 0.3%"). Never dates: "2026-10-01" would let 10, 1
    and 2026 through as made-up day counts."""
    out = numbers.collect(data["metrics"]) | numbers.collect(data.get("frames_used"))
    out |= numbers.collect(data.get("days_since_baseline"))
    out |= numbers.collect(data.get("days_between_sample_photos"))
    for r in data.get("routine") or []:
        out |= numbers.in_text(r.get("product") or "")
    return out


def _direction_problem(summary: str, metric: dict[str, Any]) -> str | None:
    """A delta quoted with the wrong sign, or words that contradict the measured direction."""
    delta = metric.get("delta")
    if not delta:
        return None
    shown = numbers.collect(abs(float(delta)))
    for sign, digits in SIGNED.findall(summary):
        quoted_negative = sign in "-−"
        if digits.replace(",", ".") in shown and quoted_negative != (float(delta) < 0):
            return f"wrong sign for {metric['id']}: {summary}"
    plain = COMPARATIVE.sub(" ", summary)
    up, down = UP_WORDS.search(plain), DOWN_WORDS.search(plain)
    if (float(delta) < 0 and up and not down) or (float(delta) > 0 and down and not up):
        return f"direction contradicts the delta for {metric['id']}: {summary}"
    return None


# Free text (Wisp, typed and spoken) is held to the direction rule too. An explanation item is tied
# to its metric by id; a free sentence is tied to the readings it names as the person's own ("your
# dark spots"). Dec 2 juror: "your dark spots faded by half and your redness is down by a third"
# was stopped for its fractions only; "your dark spots faded" alone passed, though the reading sat
# inside her normal range.
_ADVICE = re.compile(
    r"\b(may|might|could|can|would|should|will|helps?|aims?|targets?|if|whether|to see|goal|"
    r"wants?|hop(?:e|es|ing)|try(?:ing)?)\b",
    re.I,
)
_HEDGE = re.compile(r"\b(within|inside|normal range|too small|no real change)\b", re.I)
_SAID_DOWN = re.compile(
    r"\b(faded|fading|fewer|shrunk|shrank|cleared|(?:is|are|was|were|and) down)\b", re.I
)
_SAID_UP = re.compile(r"\b((?:is|are|was|were|and) up)\b", re.I)


def readings_in(obj: Any) -> list[dict[str, Any]]:
    """Every reading with a direction (its id, label and verdict) in a JSON-like structure. Skin
    tone has no direction, and a product's own verdict ("working") is not a reading."""
    out: list[dict[str, Any]] = []
    if isinstance(obj, dict):
        if obj.get("id") in DIRECTION_WORDS and obj.get("label") and obj.get("verdict"):
            out.append(obj)
        for v in obj.values():
            out += readings_in(v)
    elif isinstance(obj, list | tuple):
        for v in obj:
            out += readings_in(v)
    return out


_CLAUSE = re.compile(r"\s*(?:;|,?\s+\b(?:but|while|though|although|yet|whereas)\b)\s*", re.I)


def _named(text: str, readings: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The readings `text` names as the person's own ("your dark spots", "your overall redness")."""
    low = text.lower()
    return [
        m
        for m in readings
        if re.search(rf"\byour\s+(?:\w+\s+)?{re.escape(str(m['label']).lower())}\b", low)
    ]


def _moved(text: str) -> tuple[bool, bool, bool]:
    """(says up, says down, says it moved at all), outside comparisons and negations."""
    plain = COMPARATIVE.sub(" ", text)
    if neg := NEGATION.search(plain):
        plain = plain[: neg.start()]
    up = bool(UP_WORDS.search(plain) or _SAID_UP.search(plain))
    down = bool(DOWN_WORDS.search(plain) or _SAID_DOWN.search(plain))
    return up, down, bool(up or down or MOVED_WORDS.search(plain) or _claims_change(text))


def false_direction(text: str, readings: list[dict[str, Any]], final: bool = True) -> str | None:
    """The first sentence that says one of the person's readings moved when it did not, or None.

    A sentence is about the readings it names as theirs ("your redness"). It is false when it says
    they moved and none of those readings is a real change (a first check-in, or inside the normal
    range), unless it says so itself ("down a little, within your normal range"); or when a
    clause's direction words all point one way and every reading it names moved the other. Advice
    and questions make no claim ("this may mean fewer blemishes"). A claim is false only when no
    named reading bears it out: the face and a close-up may both hold a reading of one name.
    `final` False (a transcript still arriving): the last, unfinished sentence waits, since its
    hedge may not have been said yet."""
    sentences = numbers._SENTENCE.split(text)
    if not final and not re.search(r"[.!?;]\s*$", text):
        sentences = sentences[:-1]
    for sentence in sentences:
        if sentence.rstrip().endswith("?") or _ADVICE.search(sentence):
            continue
        named = _named(sentence, readings)
        if not named or not _moved(sentence)[2]:
            continue
        if not any(m["verdict"] == "real_change" for m in named) and not _HEDGE.search(sentence):
            return sentence.strip()
        # the direction, clause by clause: "your blemishes went up a lot, but ... fewer" says up
        for clause in _CLAUSE.split(sentence):
            up, down, _ = _moved(clause)
            deltas = [float(m["delta"]) for m in _named(clause, named) if m.get("delta")]
            other_way = all(d < 0 for d in deltas) if up else all(d > 0 for d in deltas)
            if deltas and up != down and other_way:
                return sentence.strip()
    return None


NUMBER = re.compile(r"\d+(?:[.,]\d+)?")


def too_many_numbers(text: str, most: int) -> bool:
    """People read words, not figures: an item says at most one number (the change)."""
    return len(NUMBER.findall(text)) > most


def plain_enough(explanation: dict[str, Any] | None) -> bool:
    """A saved explanation that today's rules would still accept on wording (no jargon, few
    numbers); older ones are rewritten by scripts/reexplain.py."""
    if not explanation:
        return True
    texts = [
        explanation.get("headline", ""),
        *(i.get("summary", "") for i in explanation.get("items", [])),
    ]
    if any(JARGON.search(t) for t in texts):
        return False
    return not any(too_many_numbers(i.get("summary", ""), 1) for i in explanation.get("items", []))


def problems(exp: _Explanation, data: dict[str, Any]) -> list[str]:
    allowed = _allowed(data)
    verdicts = {m["id"]: m["verdict"] for m in data["metrics"]}
    by_id = {m["id"]: m for m in data["metrics"]}
    found = []
    texts = [exp.headline, *exp.next_steps, *(i.summary for i in exp.items)]
    for text in texts:
        if not numbers.only_known(text, allowed):
            found.append(f"unknown number in: {text}")
        if BANNED.search(text):
            found.append(f"banned wording in: {text}")
        if JARGON.search(text):
            found.append(f"jargon in: {text}")
        if SAFE.search(text):
            found.append(f"'safe' in: {text}")
        if HARSH.search(text):
            found.append(f"harsh wording in: {text}")
    apart = data.get("days_between_sample_photos")
    if apart is not None:
        for text in texts:
            said = {n.lstrip("+-−") for n in numbers.NUMBER.findall(text)}
            if str(apart) in said and not re.search(r"\bapart\b", text, re.I):
                found.append(f"sample photos' days said as days since the start: {text}")
    for text in [exp.headline, *exp.next_steps]:
        if claim := numbers.false_comparison(text, data["metrics"]):
            found.append(f"comparison the numbers contradict ({claim}): {text}")
    for item in exp.items:
        if claim := numbers.false_comparison(
            item.summary, data["metrics"], by_id.get(item.metric_id)
        ):
            found.append(f"comparison the numbers contradict ({claim}): {item.summary}")
    if too_many_numbers(exp.headline, 1):
        found.append(f"numbers in headline: {exp.headline}")
    for item in exp.items:
        if too_many_numbers(
            item.summary, 1 if verdicts.get(item.metric_id) == "real_change" else 0
        ):
            found.append(f"too many numbers in: {item.summary}")
    for item in exp.items:
        if item.metric_id not in verdicts:
            found.append(f"unknown metric {item.metric_id}")
        elif verdicts[item.metric_id] != "real_change" and _claims_change(item.summary):
            found.append(f"change language for {item.metric_id} ({verdicts[item.metric_id]})")
        elif issue := _direction_problem(item.summary, by_id[item.metric_id]):
            found.append(issue)
        elif by_id[item.metric_id].get("way") == "other_way" and re.search(
            r"\b(improv\w*|better)\b", item.summary, re.I
        ):
            found.append(f"improvement claimed for a change the other way: {item.summary}")
        elif verdicts[item.metric_id] != "real_change" and _says_it_moved(item.summary):
            found.append(f"direction words for {item.metric_id} ({verdicts[item.metric_id]})")
    if not any(v == "real_change" for v in verdicts.values()):
        if _claims_change(exp.headline) or _says_it_moved(exp.headline):
            found.append("change language in headline")
        # nothing moved, so no sentence anywhere may say which way ("for calmer skin")
        for step in exp.next_steps:
            if _says_it_moved(step):
                found.append(f"direction words in a next step: {step}")
    if repeated := repeated_openings([i.summary for i in exp.items]):
        found.append(f"items repeat the same opening: {repeated}")
    names = [n for m in data["metrics"] for n in (label_of(m), plain_name(m), m["id"])]
    if same := near_duplicates([i.summary for i in exp.items], names):
        found.append(f"items say the same thing more than {MAX_NEAR_DUPLICATES} times: {same}")
    if _is_starting_point(data) and len(exp.items) > MAX_BASELINE_ITEMS:
        found.append(f"a baseline is said in at most {MAX_BASELINE_ITEMS} items")
    return found


OPENING_WORDS = 4
MAX_SAME_OPENING = 2


def repeated_openings(summaries: list[str]) -> str | None:
    """The first words more than MAX_SAME_OPENING items start with ("this is your first" nine
    times reads as a form letter), or None."""
    seen: dict[str, int] = {}
    for text in summaries:
        words = re.findall(r"[^\W\d_]+(?:['’][^\W\d_]+)?", text.lower())[:OPENING_WORDS]
        if len(words) < OPENING_WORDS:
            continue
        opening = " ".join(words)
        seen[opening] = seen.get(opening, 0) + 1
        if seen[opening] > MAX_SAME_OPENING:
            return opening
    return None


MAX_NEAR_DUPLICATES = 2
NEAR = 0.8  # word-sequence similarity, metric names taken out, that counts as the same sentence


def near_duplicates(summaries: list[str], names: list[str]) -> str | None:
    """A sentence said, give or take the metric's name, by more than MAX_NEAR_DUPLICATES items
    ("Redness: about the same as at your start." eight times, a different name each), or None."""
    by_length = sorted({n.lower().replace("_", " ") for n in names if n}, key=len, reverse=True)
    pattern = re.compile("|".join(rf"\b{re.escape(n)}\b" for n in by_length)) if by_length else None
    cores = []
    for text in summaries:
        t = text.lower().replace("_", " ")
        if pattern:
            t = pattern.sub(" ", t)
        cores.append(re.findall(r"[^\W\d_]+", t))
    for i, a in enumerate(cores):
        if len(a) < 3:
            continue
        alike = [j for j, b in enumerate(cores) if SequenceMatcher(None, a, b).ratio() >= NEAR]
        if len(alike) > MAX_NEAR_DUPLICATES:  # alike includes itself
            return summaries[i]
    return None


def _is_starting_point(data: dict[str, Any]) -> bool:
    """gemini_input of a baseline session (is_starting_point for the data Gemini saw)."""
    metrics = data.get("metrics") or []
    return bool(
        data.get("is_baseline")
        and metrics
        and all(m["verdict"] in ("no_baseline", "low_quality") for m in metrics)
        and all(m.get("delta") is None for m in metrics)
    )


# One call's own deadline when nobody gives a shorter one (scripts/reexplain.py).
CALL_TIMEOUT_S = 35.0
# The second try (after a rejected first answer) only when this much time is left: an
# explanation takes about 5-10 s, and a try cut off by the deadline is wasted.
SECOND_TRY_MIN_S = 12.0
# Not worth a first try with less than this left.
FIRST_TRY_MIN_S = 2.0


def fallback(result: dict[str, Any], context: dict[str, Any]) -> tuple[dict[str, Any], str]:
    """(template explanation, "template"): the deterministic text, numbers from the metrics."""
    context = dict(context)
    result = with_bands(result, context.pop("bands", None))
    return template(result, context.get("is_baseline", True)), "template"


def generate(
    result: dict[str, Any],
    context: dict[str, Any],
    deadline: float | None = None,
    keep: bool = False,
) -> tuple[dict[str, Any], str]:
    """(explanation, source): Gemini when it passes the validator, else the template.

    `deadline` (time.monotonic()) caps every Gemini call; the second try is made only when
    SECOND_TRY_MIN_S are left, else the template answers. A call that hangs is hedged with the
    fallback model inside gemini.generate_json (Oct 19: 22 s on a judge's check-in). `keep`: a
    sample photo's explanation is kept (app/kept.py), so the next judge gets it at once."""
    result = shown_metrics(result)
    if not result["metrics"] or not result["quality"]["passed"]:
        # Nothing was measured: the fixed text says why and how to retake (Gemini would be told
        # this is a first reading, which a session that failed quality never is).
        return fallback(result, context)
    context = dict(context)
    banded = with_bands(result, context.pop("bands", None))
    data = gemini_input(banded, context)
    prompt = f"Session data (JSON):\n{json.dumps(data)}"
    for attempt in range(2):  # at most two Gemini calls, then the template: analysis stays quick
        timeout_s = CALL_TIMEOUT_S
        if deadline is not None:
            left = deadline - time.monotonic()
            if left < (SECOND_TRY_MIN_S if attempt else FIRST_TRY_MIN_S):
                break
            timeout_s = min(timeout_s, left)
        try:
            exp = gemini.generate_json(
                "explanation",
                [prompt],
                _Explanation,
                instructions=INSTRUCTIONS,
                temperature=0.3,
                max_output_tokens=4096,
                # the loop is the retry (GEMINI_SPEC: retry once): two tries at most, so with
                # the engine the analysis stays well inside Cloud Run's 300 s
                attempts=1,
                timeout_ms=max(1_000, round(timeout_s * 1000)),
                keep=(lambda e: not problems(e, data)) if keep else False,
            )
        except gemini.GeminiError:
            break
        issues = problems(exp, data)
        if not issues:
            out = exp.model_dump()
            out["disclaimer"] = DISCLAIMER
            return out, "gemini"
        log.warning(
            "explanation rejected: %s | %s",
            issues[:3],
            [i.summary[:160] for i in exp.items if f"for {i.metric_id} " in " ".join(issues)],
        )
    return template(banded, context.get("is_baseline", True)), "template"
