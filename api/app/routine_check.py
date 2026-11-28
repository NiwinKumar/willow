"""Routine compatibility check (GEMINI_SPEC.md section 4).

The rule table runs as plain code, so its findings are always the same and always marked
`source: "rule"`. Gemini may add other well-known cosmetic interactions as `source: "model"`;
those are validated (known products only, no invented numbers, never the niacinamide + vitamin C
myth) and dropped if they fail. If Gemini is unavailable the rule findings stand alone.
"""

import copy
import hashlib
import re
import threading
import time
from itertools import combinations
from typing import Any, Literal

from pydantic import BaseModel, Field

from app import gemini, numbers, schedule
from app.explain import BANNED

Entry = dict[str, Any]

# Activity classes, matched on key actives and on the first part of the INCI list (where an
# ingredient is present at a meaningful level). Names are lower-cased before matching.
CLASSES: dict[str, tuple[str, ...]] = {
    "retinoid": (
        "retinol",
        "retinal",
        "retinaldehyde",
        "adapalene",
        "tretinoin",
        "retinyl retinoate",
        "hydroxypinacolone retinoate",
    ),
    "aha": ("glycolic acid", "lactic acid", "mandelic acid"),
    "bha": ("salicylic acid", "betaine salicylate"),
    "pha": ("gluconolactone", "lactobionic acid"),
    "bpo": ("benzoyl peroxide",),
    "laa": ("ascorbic acid",),  # L-ascorbic acid only; derivatives are matched separately
    "copper_peptide": ("copper tripeptide-1", "copper peptide"),
    "niacinamide": ("niacinamide",),
}
# azelaic acid is matched by findings_for only (not a class: the synthetic cohort's table above
# stays as it was)
INCI_DEPTH = 12
LABEL = {
    "retinoid": "a retinoid",
    "aha": "an AHA",
    "bha": "a BHA",
    "pha": "a PHA",
    "bpo": "benzoyl peroxide",
    "laa": "vitamin C (L-ascorbic acid)",
    "copper_peptide": "copper peptides",
    "niacinamide": "niacinamide",
}


def _names(entry: Entry) -> list[str]:
    actives = [a["name"].lower() for a in entry.get("key_actives") or []]
    inci = [i.lower() for i in (entry.get("inci") or [])[:INCI_DEPTH]]
    return actives + inci


def classes_of(entry: Entry) -> set[str]:
    found = set()
    for name in _names(entry):
        for cls, terms in CLASSES.items():
            for term in terms:
                if term == "ascorbic acid":
                    # "ascorbic acid" but not "ethyl ascorbic acid" / "ascorbyl ..."
                    if re.search(r"(^|[^a-z-])l?-?ascorbic acid", name) and "ethyl" not in name:
                        found.add(cls)
                elif term in name:
                    found.add(cls)
    return found


def is_sunscreen(entry: Entry) -> bool:
    text = f"{entry.get('category', '')} {entry.get('custom_name', '')}".lower()
    return entry.get("category") == "sunscreen" or "spf" in text


def is_rinse_off(entry: Entry) -> bool:
    """A cleanser (washed off within a minute), by its catalog category or its name."""
    name = f"{entry.get('custom_name', '')}".lower()
    return entry.get("category") == "cleanser" or bool(
        re.search(r"\b(cleanser|face wash|cleansing (?:gel|foam|milk))\b", name)
    )


RETINOID_ACID_ISSUE = "A retinoid and an exfoliating acid in the same routine can irritate."


def _shared_slot(a: Entry, b: Entry) -> bool:
    return bool(set(a.get("slots") or []) & set(b.get("slots") or []))


def _same_routine(a: Entry, b: Entry) -> bool:
    """Same slot on at least one day: products set to alternate nights (or on different chosen
    weekdays) never meet, so a pair rule does not apply to them."""
    return _shared_slot(a, b) and schedule.share_a_day(a.get("schedule"), b.get("schedule"))


def _name(e: Entry) -> str:
    return f"{e.get('brand', '')} {e.get('custom_name', '')}".strip()


def rule_findings(entries: list[Entry]) -> dict[str, Any]:
    active = [e for e in entries if not e.get("ended_at")]
    cls = {e["id"]: classes_of(e) for e in active}
    conflicts: list[dict[str, Any]] = []
    apart = False  # a pair the rules would flag, kept apart by its schedules

    def pair_rule(x: set[str], y: set[str], issue: str, suggestion: str, severity: str) -> None:
        nonlocal apart
        for a, b in combinations(active, 2):
            if not _shared_slot(a, b):
                continue
            if not _same_routine(a, b):
                hit = (cls[a["id"]] & x and cls[b["id"]] & y) or (
                    cls[b["id"]] & x and cls[a["id"]] & y
                )
                apart = apart or bool(hit)
                continue
            for p, q in ((a, b), (b, a)):
                if cls[p["id"]] & x and cls[q["id"]] & y:
                    conflicts.append(
                        {
                            "products": [p["id"], q["id"]],
                            "issue": issue,
                            "severity": severity,
                            "suggestion": suggestion,
                            "source": "rule",
                        }
                    )
                    break  # one finding per pair (not both orders); other pairs still count

    pair_rule(
        {"retinoid"},
        {"aha", "bha"},
        RETINOID_ACID_ISSUE,
        "Alternate nights: the retinoid one night, the acid the next.",
        "caution",
    )
    pair_rule(
        {"retinoid"},
        {"bpo"},
        "Benzoyl peroxide and a retinoid in the same routine can irritate and some "
        "retinoids break down with it.",
        "Use benzoyl peroxide in the morning and the retinoid at night.",
        "caution",
    )
    pair_rule(
        {"laa"},
        {"bpo"},
        "Benzoyl peroxide can oxidise L-ascorbic acid when they are layered.",
        "Use them at different times: one in the morning, one at night.",
        "caution",
    )
    pair_rule(
        {"copper_peptide"},
        {"aha", "bha", "laa"},
        "Copper peptides are less stable next to strong acids or L-ascorbic acid.",
        "Use them in separate routines.",
        "info",
    )

    exfoliants = [e for e in active if cls[e["id"]] & {"aha", "bha", "pha"}]
    if len(exfoliants) >= 2:
        conflicts.append(
            {
                "products": [e["id"] for e in exfoliants],
                "issue": "Several exfoliating products across your routine can over-exfoliate.",
                "severity": "caution",
                "suggestion": "Reduce how often you use them, or keep one.",
                "source": "rule",
            }
        )

    duplicates = []
    for c in ("retinoid", "aha", "bha", "bpo", "laa", "niacinamide"):
        with_c = [e for e in active if c in cls[e["id"]]]
        if len(with_c) >= 2:
            duplicates.append(
                {
                    "active": LABEL[c],
                    "products": [e["id"] for e in with_c],
                    "note": "The same active in more than one product adds up; keeping one is "
                    "usually enough.",
                }
            )

    gaps = []
    strong = [e for e in active if cls[e["id"]] & {"retinoid", "aha", "bha"}]
    has_am_spf = any(is_sunscreen(e) and "am" in (e.get("slots") or []) for e in active)
    if strong and not has_am_spf:
        gaps.append(
            {
                "need": "Daily sunscreen in the morning",
                "why": "Retinoids and exfoliating acids make skin more sensitive to the sun.",
                "suggestion": "Add a broad-spectrum SPF 30 or higher to the morning routine.",
            }
        )

    notes = []
    if any("niacinamide" in cls[e["id"]] for e in active) and any(
        "laa" in cls[e["id"]] for e in active
    ):
        notes.append("Niacinamide and vitamin C are fine together; that pairing is not flagged.")
    if apart:
        notes.append("Products set to alternate days are not flagged as used together.")
    return {"conflicts": conflicts, "duplicates": duplicates, "gaps": gaps, "notes": notes}


# --- the person's own routine: checks beyond the shared table ---------------------------------
# rule_findings above is also the synthetic cohort's table (app/cohort.py), so it stays as it is;
# a real person's routine gets these as well (findings_for).

AZELAIC = ("azelaic acid",)
SUN_SENSITISING = {"retinoid", "aha", "bha", "bpo"}
OTHER_ACTIVES = {"laa", "pha", "niacinamide", "copper_peptide"}


def _has_azelaic(entry: Entry) -> bool:
    return any(t in n for n in _names(entry) for t in AZELAIC)


def findings_for(entries: list[Entry], profile: dict[str, Any] | None = None) -> dict[str, Any]:
    """The rule table plus what applies to this person: benzoyl peroxide or any active without
    a morning sunscreen, two azelaic acid products, and from their safety profile (app/safety.py)
    a retinoid with an exfoliating acid on skin that reacts easily, fragrance on reactive skin or
    on their avoid list, and strong actives beside a skin medicine from a doctor."""
    from app import safety

    result = rule_findings(entries)
    profile = profile or {}
    active = [e for e in entries if not e.get("ended_at")]
    cls = {e["id"]: classes_of(e) for e in active}
    # A rinse-off cleanser's acid is on the skin for under a minute: the retinoid-and-acid pair
    # rule is about leave-on acids, so it does not ask a person to alternate a retinoid with their
    # cleanser (the juror, Nov 29: "Alternate nights for Retinol and Gel Cleanser"). The cohort's
    # table (rule_findings) is left as it is.
    by_id = {e["id"]: e for e in active}
    rinsed = [
        c
        for c in result["conflicts"]
        if c["issue"] == RETINOID_ACID_ISSUE and is_rinse_off(by_id[c["products"][1]])
    ]
    if rinsed:
        result["conflicts"] = [c for c in result["conflicts"] if c not in rinsed]
        result["notes"].append(
            "An exfoliating acid in a rinse-off cleanser is not flagged with a retinoid."
        )
    has_am_spf = any(is_sunscreen(e) and "am" in (e.get("slots") or []) for e in active)
    if not has_am_spf and not result["gaps"]:
        if any(cls[e["id"]] & SUN_SENSITISING for e in active):
            why = (
                "Benzoyl peroxide, retinoids and exfoliating acids make skin more sensitive to "
                "the sun."
            )
        elif any(cls[e["id"]] & OTHER_ACTIVES or _has_azelaic(e) for e in active):
            why = "Sunscreen keeps the work of any active from being undone by the sun."
        else:
            why = None
        if why:
            result["gaps"].append(
                {
                    "need": "Daily sunscreen in the morning",
                    "why": why,
                    "suggestion": "Add a broad-spectrum SPF 30 or higher to the morning routine.",
                }
            )
    azelaic = [e for e in active if _has_azelaic(e)]
    if len(azelaic) >= 2:
        result["duplicates"].append(
            {
                "active": "azelaic acid",
                "products": [e["id"] for e in azelaic],
                "note": "The same active in more than one product adds up; keeping one is "
                "usually enough.",
            }
        )
    reactive = bool(profile.get("reactive"))
    retinoids = [e for e in active if "retinoid" in cls[e["id"]]]
    acids = [e for e in active if cls[e["id"]] & {"aha", "bha"}]
    if reactive and retinoids and acids:
        result["conflicts"].append(
            {
                "products": [e["id"] for e in retinoids + acids],
                "issue": "Your skin reacts easily, and this routine has a retinoid and an "
                "exfoliating acid.",
                "severity": "caution",
                "suggestion": "Start with one of them, and add the other only once your skin "
                "has settled.",
                "source": "rule",
            }
        )
    avoids_fragrance = "fragrance" in (profile.get("avoid") or [])
    if reactive or avoids_fragrance:
        reason = "you avoid fragrance" if avoids_fragrance else "your skin reacts easily"
        for e in active:
            if safety.has_fragrance(e):
                result["conflicts"].append(
                    {
                        "products": [e["id"]],
                        "issue": f"This lists fragrance, and {reason}.",
                        "severity": "caution",
                        "suggestion": "A fragrance-free option is gentler.",
                        "source": "rule",
                    }
                )
    strong = [e for e in active if cls[e["id"]] & {"retinoid", "aha", "bha", "pha", "bpo"}]
    if profile.get("rx_treatment") and strong:
        result["conflicts"].append(
            {
                "products": [e["id"] for e in strong],
                "issue": "You use a skin medicine from a doctor, and this routine has "
                "retinoids, exfoliating acids or benzoyl peroxide as well.",
                "severity": "caution",
                "suggestion": "Ask your doctor before using them with it.",
                "source": "rule",
            }
        )
    return result


class ModelConflict(BaseModel):
    products: list[str] = Field(min_length=1, max_length=4)
    issue: str = Field(max_length=240)
    severity: Literal["info", "caution", "avoid_same_routine"]
    suggestion: str = Field(max_length=200)


class ModelAdditions(BaseModel):
    conflicts: list[ModelConflict] = Field(default_factory=list, max_length=4)
    notes: list[str] = Field(default_factory=list, max_length=3)


INSTRUCTIONS = """You review a skincare routine for cosmetic compatibility.
The rule-based findings below are already final; do not repeat or contradict them.
Add only other well-known cosmetic interactions you are confident about (for example two
strong actives that destabilise each other), or say nothing. Products on alternate days or on
different weekdays are never used together; do not flag them as a pair. Never flag niacinamide with
vitamin C. Never flag a rinse-off cleanser's acid with a retinoid. In "products" lists use the
ids given; in any sentence name products by brand and name, never by id. No percentages or
other numbers unless they appear in the input. Calm, plain, cosmetic language; no medical
claims. British spelling (moisturiser, colour)."""

ENTRY_ID = re.compile(r"\br_[A-Za-z0-9_]+\b")


def _readable(text: str, names: dict[str, str]) -> str | None:
    """Swap any entry id Gemini wrote into the product's name; None if an unknown id is left."""
    for entry_id, name in names.items():
        text = re.sub(rf"\b{re.escape(entry_id)}\b", name, text)
    return None if ENTRY_ID.search(text) else text


MYTH = re.compile(r"niacinamide", re.I)


def _valid(add: ModelConflict, ids: set[str], allowed: set[str], rules: list[dict]) -> bool:
    if not set(add.products) <= ids:
        return False
    text = f"{add.issue} {add.suggestion}"
    if MYTH.search(text) and re.search(r"vitamin c|ascorbic", text, re.I):
        return False
    if not numbers.only_known(text, allowed) or BANNED.search(text):
        return False
    same = {frozenset(r["products"]) for r in rules}
    return frozenset(add.products) not in same


def _active(entries: list[Entry]) -> list[Entry]:
    return [e for e in entries if not e.get("ended_at")]


def needs_model(entries: list[Entry]) -> bool:
    """Gemini is only asked about a routine of two or more products in use."""
    return len(_active(entries)) >= 2


def _listing(active: list[Entry]) -> str:
    return "\n".join(
        f"- id {e['id']}: {_name(e)} ({', '.join(e.get('slots') or []) or 'no time set'}, "
        f"{schedule.words(e.get('schedule'))}); "
        f"actives: {', '.join(a['name'] for a in e.get('key_actives') or []) or 'not listed'}; "
        f"ingredients: {', '.join((e.get('inci') or [])[:INCI_DEPTH])}"
        for e in active
    )


# A routine Gemini already checked answers again at once for an hour (no new call, no use of the
# daily cap). Keyed by a hash of the exact prompt (the listing and the rule findings), so any
# change to the routine is a new check. Only complete answers are kept, never the rules-only
# fallback.
ANSWER_TTL_S = 3600
ANSWER_KEEP = 500
_answers: dict[str, tuple[float, dict[str, Any]]] = {}
_answers_lock = threading.Lock()


def _prompt_of(
    entries: list[Entry], profile: dict[str, Any] | None = None
) -> tuple[str, str, dict[str, Any]]:
    result = findings_for(entries, profile)
    listing = _listing(_active(entries))
    return f"Routine:\n{listing}\n\nRule-based findings (final):\n{result}", listing, result


def _key(prompt: str) -> str:
    return hashlib.sha256(prompt.encode()).hexdigest()


def answered(entries: list[Entry], profile: dict[str, Any] | None = None) -> dict[str, Any] | None:
    """The kept complete answer for this exact routine (and profile), or None."""
    if not needs_model(entries):
        return None
    key = _key(_prompt_of(entries, profile)[0])
    with _answers_lock:
        hit = _answers.get(key)
        if hit and time.time() - hit[0] < ANSWER_TTL_S:
            return copy.deepcopy(hit[1])
    return None


def clear_answers() -> None:
    with _answers_lock:
        _answers.clear()


def check(
    entries: list[Entry], use_model: bool = True, profile: dict[str, Any] | None = None
) -> dict[str, Any]:
    return run(entries, use_model, profile)[0]


def run(
    entries: list[Entry], use_model: bool = True, profile: dict[str, Any] | None = None
) -> tuple[dict[str, Any], bool]:
    """(findings, complete). complete: Gemini answered, or the routine needs no Gemini; False
    when Gemini was wanted and failed (or use_model is off), so the rules stand alone.
    `profile`: the person's safety profile (findings_for)."""
    active = _active(entries)
    if len(active) < 2:
        return findings_for(entries, profile), True
    prompt, listing, result = _prompt_of(entries, profile)
    if not use_model:
        return result, False
    try:
        extra = gemini.generate_json(
            "routine_check",
            [prompt],
            ModelAdditions,
            instructions=INSTRUCTIONS,
            temperature=0.0,
            max_output_tokens=4096,
            # products only, nothing about the person
            keep=True,
        )
    except gemini.GeminiError:
        return result, False
    ids = {e["id"] for e in active}
    names = {e["id"]: _name(e) for e in active}
    allowed = numbers.in_text(listing)
    for add in extra.conflicts:
        issue, suggestion = _readable(add.issue, names), _readable(add.suggestion, names)
        if issue and suggestion and _valid(add, ids, allowed, result["conflicts"]):
            result["conflicts"].append(
                {**add.model_dump(), "issue": issue, "suggestion": suggestion, "source": "model"}
            )
    for raw in extra.notes:
        note = _readable(raw, names)
        if (
            note
            and numbers.only_known(note, allowed)
            and not BANNED.search(note)
            and not (MYTH.search(note) and re.search(r"vitamin c|ascorbic", note, re.I))
        ):
            result["notes"].append(note)
    with _answers_lock:
        if len(_answers) >= ANSWER_KEEP:  # oldest first out
            for k in sorted(_answers, key=lambda k: _answers[k][0])[: ANSWER_KEEP // 10]:
                del _answers[k]
        _answers[_key(prompt)] = (time.time(), copy.deepcopy(result))
    return result, True
