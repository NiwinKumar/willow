"""The number validator (GEMINI_SPEC.md): Gemini may only quote numbers that are in its input."""

import re
from typing import Any

NUMBER = re.compile(r"(?<![A-Za-z])[-+−]?\d+(?:[.,]\d+)?")


def _variants(x: float) -> set[str]:
    out = {f"{x:g}"}
    for d in range(0, 4):
        out.add(f"{x:.{d}f}")
    if float(x).is_integer():
        out.add(str(int(x)))
    return {v.lstrip("+-") for v in out}


def collect(obj: Any) -> set[str]:
    """Every number in a JSON-like structure, in the ways it may reasonably be written."""
    found: set[str] = set()
    if isinstance(obj, bool) or obj is None:
        return found
    if isinstance(obj, int | float):
        return _variants(float(obj))
    if isinstance(obj, str):
        return in_text(obj)
    if isinstance(obj, dict):
        for v in obj.values():
            found |= collect(v)
    elif isinstance(obj, list | tuple):
        for v in obj:
            found |= collect(v)
    return found


def in_text(text: str) -> set[str]:
    found: set[str] = set()
    for m in NUMBER.findall(text):
        clean = m.replace("−", "-").replace(",", ".").lstrip("+-")
        try:
            found |= _variants(float(clean))
        except ValueError:
            continue
        found.add(clean)
    return found


# A whole number written with thousands separators ("IDR 181,000", "Rp 181.000"): read as the
# integer it groups. NUMBER alone reads it as 181.0, so a price checked in the catalog failed the
# check and the whole answer fell back (Nov 29 shopper eval). Only the same integer passes.
GROUPED = re.compile(r"(?<![\d.,])\d{1,3}(?:([,.])\d{3})(?:\1\d{3})*(?![\d]|[.,]\d)")


def only_known(text: str, allowed: set[str]) -> bool:
    text = GROUPED.sub(
        lambda g: " " if re.sub(r"[,.]", "", g.group()) in allowed else g.group(), text
    )
    for m in NUMBER.findall(text):
        clean = m.replace("−", "-").replace(",", ".").lstrip("+-")
        if clean not in allowed:
            return False
    return True


def first_unknown(text: str, allowed: set[str]) -> str | None:
    """The first number in `text` that is not in `allowed`, as written (same rule as only_known)."""
    text = GROUPED.sub(
        lambda g: " " if re.sub(r"[,.]", "", g.group()) in allowed else g.group(), text
    )
    for m in NUMBER.findall(text):
        if m.replace("−", "-").replace(",", ".").lstrip("+-") not in allowed:
            return m.lstrip("+-−")
    return None


def percents(obj: Any) -> set[str]:
    """Shares in the aggregates written as whole (or one-decimal) percents.

    Only 0..1: the validator compares magnitudes, so a negative difference such as a lift of
    -0.08 must not let "8 points above" through."""
    out: set[str] = set()
    if isinstance(obj, bool) or obj is None:
        return out
    if isinstance(obj, float) and 0 <= obj <= 1:
        out |= collect(round(obj * 100)) | collect(round(obj * 100, 1))
    elif isinstance(obj, dict):
        for v in obj.values():
            out |= percents(v)
    elif isinstance(obj, list):
        for v in obj:
            out |= percents(v)
    return out


# Comparison words must agree with the numbers they compare (a juror read "dark spots moved by
# -0.3, within the 0.25 your photos usually vary": every digit was in the input, the claim was
# false). "Within" words claim |change| <= the band; "beyond" words claim |change| > it.
_WITHIN = r"no more than|not more than|within|inside|less than|smaller than|below|under"
_BEYOND = (
    r"beyond|outside|more than|larger than|bigger than|greater than|above|over|exceed(?:s|ed|ing)?"
)
_FILLER = (
    r"the|your|its|their|a|an|what|how much|of|normal|usual|typical|everyday|day-to-day|own|"
    r"expected|photos?|readings?|skin"
)
_RANGE = (
    r"range|vary|varies|variation|wobble|noise|spread|band|swing|limits?|margin|normally|"
    r"usually|typically"
)
_N = r"[-+−]?\d+(?:[.,]\d+)?"
# A band word may carry its number: "within the typical variation of about 0.25%", "inside what
# your photos usually vary by, roughly 0.25".
_BAND_NUM = (
    rf"(?:\s+(?:vary|varies))?\s*,?\s+(?:of|by)\s*,?\s+"
    rf"(?:(?:about|around|roughly|approximately|some|only|just)\s+)?(?P<bandnum>{_N})"
)
COMPARE = re.compile(
    rf"\b(?P<kw>{_WITHIN}|{_BEYOND})\b\s+(?:(?:{_FILLER})\s+){{0,4}}"
    rf"(?:(?P<num>{_N})|(?P<range>{_RANGE})\b(?:{_BAND_NUM})?)",
    re.I,
)
_NEGATED = re.compile(r"\b(not|never|no longer|isn't|wasn't|aren't|weren't)\s+(\w+\s+)?$", re.I)
_SENTENCE = re.compile(r"(?<=[.!?;])\s+")


def _num(text: str) -> float:
    return abs(float(text.replace("−", "-").replace(",", ".")))


def compared(obj: Any) -> list[dict[str, Any]]:
    """Every {delta, mdc95} pair in a JSON-like structure (a metric as the model saw it)."""
    out: list[dict[str, Any]] = []
    if isinstance(obj, dict):
        if isinstance(obj.get("delta"), int | float) and isinstance(obj.get("mdc95"), int | float):
            out.append(obj)
        for v in obj.values():
            out += compared(v)
    elif isinstance(obj, list | tuple):
        for v in obj:
            out += compared(v)
    return out


def _literal(text: str) -> set[str]:
    out: set[str] = set()
    for m in NUMBER.findall(text):
        clean = m.replace("−", "-").replace(",", ".").lstrip("+-")
        out.add(clean)
        out.add(f"{float(clean):g}")
    return out


def _label(metric: dict[str, Any]) -> str:
    return str(metric.get("label") or str(metric.get("id") or "").replace("_", " ")).lower()


def _names(sentence: str, metric: dict[str, Any]) -> bool:
    label = _label(metric)
    return bool(label) and label in sentence.lower()


def _nearest_named(before: str, metrics: list[dict[str, Any]]) -> str | None:
    """The label of the reading named last in `before` (the words ahead of a claim), if any."""
    low = before.lower()
    at = {label: low.rfind(label) for label in {_label(m) for m in metrics} if label}
    found = {label: i for label, i in at.items() if i >= 0}
    return max(found, key=lambda k: found[k]) if found else None


def false_comparison(
    text: str, metrics: list[dict[str, Any]], subject: dict[str, Any] | None = None
) -> str | None:
    """The first comparison phrase in `text` that the numbers contradict, or None.

    `metrics`: dicts with the shown `delta` and `mdc95` (the band "your photos usually vary").
    A sentence is tied to the metrics whose change it quotes; with none quoted, to `subject` (the
    metric an explanation item is about). "within 0.25" is checked against the quoted change;
    "within your usual range" against the tied metric's own band. A claim is false only when no
    tied metric bears it out, so a change two metrics share never rejects a true sentence."""
    usable = [m for m in metrics if m.get("delta") and m.get("mdc95") is not None]
    if not usable:
        return None
    for sentence in _SENTENCE.split(text):
        for match in COMPARE.finditer(sentence):
            rest = sentence[: match.start()] + " " + sentence[match.end() :]
            # The numbers as written ("0.3%" is 0.3), not their roundings: "0.25" must not tie
            # every metric whose change rounds to 0.
            quoted = _literal(rest)
            tied = [m for m in usable if collect(abs(float(m["delta"]))) & quoted]
            if not tied and subject in usable:
                tied = [subject]
            if not tied:
                continue
            # Two metrics with the same shown change: the one the sentence names
            named = [m for m in tied if _names(sentence, m)]
            tied = named or tied
            # "blemishes dropped by 26, and your redness stayed within your normal range": the
            # claim is about the reading named nearest before it, not the one whose number was
            # quoted (Dec 2, second juror: this true line was stopped). A reading with no band
            # yet cannot be judged.
            if nearest := _nearest_named(sentence[: match.start()], metrics):
                tied = [m for m in usable if _label(m) == nearest]
                if not tied:
                    continue
            within = bool(re.fullmatch(_WITHIN, match["kw"], re.I))
            if _NEGATED.search(sentence[: match.start()]):
                within = not within
            band = match["num"] or match["bandnum"]
            if band:
                limit = _num(band)
                bands = {abs(float(m["mdc95"])) for m in usable}
                if limit not in bands:
                    continue  # only the band is compared ("more than 2 weeks" is not a claim)
                # the quoted band says which metric's range is meant
                tied = [m for m in tied if abs(float(m["mdc95"])) == limit] or tied
                limits = [limit] * len(tied)
            else:
                limits = [abs(float(m["mdc95"])) for m in tied]
            changes = [abs(float(m["delta"])) for m in tied]
            holds = [
                c <= lim if within else c >= lim for c, lim in zip(changes, limits, strict=True)
            ]
            if not any(holds):
                return match.group(0)
    return None


# A change said as a fraction or a multiple ("faded by half", "down by a third", "doubled", "twice
# as red"): a number in words, held to the same rule as a digit (Dec 2 juror: "your dark spots faded
# by half and your redness is down by a third" passed the guard, though neither was in the
# readings). Only phrases that state the size of a change, so "half of your check-ins" is not one.
# Backed only by the change as a whole percent: a decimal such as 0.5 would match any reading that
# rounds to it (0.52), so "by half" would pass against a dark-spot share.
_FRACTION_VALUES = {
    "half": (50,),
    "third": (33, 34),
    "quarter": (25,),
    "fifth": (20,),
    "tenth": (10,),
    "halved": (50,),
    "doubled": (100,),
    "tripled": (200,),
    "quadrupled": (300,),
    "twice": (100,),
    "double": (100,),
    "triple": (200,),
    # "down by about two thirds" passed the first version (Dec 2, second juror): 56 -> 30 is not it
    "two thirds": (66, 67),
    "three quarters": (75,),
    "two fifths": (40,),
    "three fifths": (60,),
    "four fifths": (80,),
}
_APPROX = r"(?:(?:about|around|roughly|nearly|almost|approximately|over|more\s+than)\s+)?"
_MULTI = r"(?:two|three|four)[\s-]+(?:thirds|quarters|fifths)"
_FRACTION = re.compile(
    r"\b(?:"
    rf"by\s+{_APPROX}(?:(?P<multi>{_MULTI})|(?:a\s+|one\s+)?(?P<by>half|third|quarter|fifth|tenth))"
    rf"|(?P<multi2>{_MULTI})\s+(?:less|more|lower|higher|fewer|smaller|bigger|down|up|of\s+what\b)"
    r"|(?P<done>halved|doubled|tripled|quadrupled)"
    r"|(?P<times>twice|double|triple)\s+(?:as\b|the\b|what\b|that\b|your\b)"
    r"|(?:a|one)\s+(?P<part>third|quarter|fifth|tenth)\s+"
    r"(?:less|more|lower|higher|fewer|smaller|bigger|down|up|of\s+(?:what|your|its|the)\b)"
    r"|(?P<half>half)\s+(?:as\b|of\s+what\b|what\b)"
    r")",
    re.I,
)


def unknown_fraction(text: str, allowed: set[str]) -> str | None:
    """The first change said as a fraction or multiple whose value is not in `allowed` (half: a
    50% change), as written; None when every such phrase is backed or there is none."""
    for m in _FRACTION.finditer(text):
        word = re.sub(r"[\s-]+", " ", next(g for g in m.groups() if g).lower())
        if not any(str(v) in allowed for v in _FRACTION_VALUES[word]):
            return m.group(0)
    return None
