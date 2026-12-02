"""Gemini where it helps a skincare brand act on Proof by Willow (docs/RETAILER_INSIGHTS.md "AI in
Willow Proof"). Two jobs, both grounded in the product view the page already shows:

- **Claim drafts** (`claims`): marketing copy for one channel written only from the product's
  measured evidence statements (and, labelled as such, what users said). Every draft cites the
  statements it rests on; every number in it must be in those statements; claims a regulator
  would challenge ("clinically proven", "cures", condition names) are rejected. If no draft
  passes, the evidence statements themselves are returned: never unchecked copy.
- **Next steps** (`actions`): the possible actions are worked out here from the facts (promote
  where it works best, tell buyers when results show, answer a texture complaint, keep users past
  week 8, ...), each with its numbers and a link to the place in Proof that does it. Gemini only
  picks the three that matter most for this product and says why, quoting that action's numbers.
  Without Gemini, the same actions in a fixed priority with sentences written here.

Self-reported answers (app/feel.py) stay labelled: a perception claim must say people *said* it,
and it is never mixed into a measured claim.
"""

import difflib
import hashlib
import json
import logging
import re
import threading
import time
from typing import Any, Literal

from pydantic import BaseModel, Field

from app import gemini, numbers, retail_intel
from app.explain import BANNED

log = logging.getLogger("willow.proof_ai")

Channel = Literal["pdp", "social", "email", "shelf", "pack", "listing"]
CHANNELS: dict[str, tuple[str, int]] = {
    "pdp": ("the brand's own product page: one or two sentences", 320),
    "social": ("a social post caption: friendly, one or two sentences", 240),
    "email": ("an email: a subject line (subject) and the preview text shown after it (text)", 140),
    "shelf": ("a retailer shelf talker: a short card read in passing, one punchy line", 110),
    "pack": ("the front or back of pack: one short line", 110),
    "listing": ("a retailer's product listing (e.g. Nykaa, Sephora): one or two sentences", 240),
}
SUBJECT_MAX = 70
# Claims a regulator or a platform would challenge without clinical substantiation (UK CAP 12 /
# ASA, FTC, EU 655/2013): never in a draft, whatever the evidence says.
OVERCLAIM = re.compile(
    r"\b(clinically|clinical|proven to|scientifically proven|guarantee\w*|cures?|cured|heals?|"
    r"treats?|treatment for|repairs? damage|dermatologist[- ](approved|recommended|tested)|"
    r"medical|miracle|instant\w*|permanent\w*|100 ?%|every(one| user)|all users|acne|"
    r"anti-?ageing|anti-?aging|reverses?|stud(y|ies)|trials?|tested|testing|lab)\b",
    re.I,
)
SAID = re.compile(r"\b(said|say|says|agreed|reported|self-reported|told us)\b", re.I)
# Claims only on Proven (retail_intel._evidence gives no statements below it): a Promising lift
# may still be chance, so there is nothing to draft from, only what it would take.
CLAIMS_TIERS = ("proven",)
PERCEPTION_MIN = 0.5
# the evidence pack's caveat says no self-reported results are included; drafts may cite one
CLAIMS_CAVEAT = (
    "Observational real-world data, not a controlled trial. Do not present as clinical "
    "substantiation. Drafts citing Self-reported use what users said, labelled as such; every "
    "other number is measured."
)


# Claims rest on observational data from a cohort that may be simulated: every claim carries which
# cohort it came from, n, the window and the method, and only a real-only cohort can be exported
# (app/routes/proof_routes.py refuses the rest with this message).
EXPORT_REFUSED = "Claims from simulated data can't be exported"


def cohort_of(counts: dict[str, Any] | None) -> dict[str, Any]:
    """simulated (no real people), real (no simulated people) or mixed, from a view's head
    counts (retailer.cohort_counts_of)."""
    counts = counts or {}
    real, synthetic = int(counts.get("real") or 0), int(counts.get("synthetic") or 0)
    kind = "simulated" if real == 0 else "real" if synthetic == 0 else "mixed"
    return {
        "kind": kind,
        "label": retail_intel.cohort_label(counts),
        "real": real,
        "simulated": synthetic,
    }


def _allowed(texts: list[str]) -> set[str]:
    out: set[str] = set()
    for t in texts:
        out |= numbers.collect(t)
    return out


def sources(view: dict[str, Any]) -> list[dict[str, Any]]:
    """What a claim may rest on: the measured evidence statements, then one self-reported line."""
    out = [
        {"id": e["id"], "kind": e["kind"], "text": e["text"], "n": e["n"], "measured": True}
        for e in view.get("evidence") or []
    ]
    feel = view.get("feel")
    # a perception claim only when most people said so (a minority share is not a claim)
    if feel and feel.get("working") is not None and feel["working"] >= PERCEPTION_MIN:
        out.append(
            {
                "id": "perception",
                "kind": "perception",
                "text": f"Asked how it works for them, {round(feel['working'] * 100)}% of "
                f"{feel['n']} Willow users said it is working (self-reported).",
                "n": feel["n"],
                "measured": False,
            }
        )
    return out


class Draft(BaseModel):
    text: str = Field(max_length=500)
    # the email channel only: the subject line (`text` is the preview shown after it)
    subject: str | None = Field(default=None, max_length=120)
    sources: list[str] = Field(default_factory=list, max_length=4)


class Drafts(BaseModel):
    drafts: list[Draft] = Field(default_factory=list, max_length=4)


CLAIMS_INSTRUCTIONS = """You are the copywriter for a skincare brand. Write marketing copy for
CHANNEL in the BRAND's own voice (how its packs and site already sound), from SOURCES: claim
statements measured by Willow (standardised phone photos against each person's own baseline,
held to week 8) and possibly one self-reported line. Write 3 drafts, each a different angle
(overall result, a goal or skin type, timing, what users said). The first draft rests on the
product's headline result, the statement with id "efficacy"; the other angles follow it.
- Write fresh copy a shopper would read, not the statement reworded: lead with the benefit in the
  brand's words, then the proof. Never copy a statement's sentence structure.
- Each draft lists in sources the ids of the statements it rests on (1 to 3), and at least one of
  them has a comparison ("against B% of M people").
- Every draft gives a rate WITH its comparison: the rate, its group size, the comparison group's
  rate and its size ("44% of 50 users saw a visible change, against 39% of 1200 people with the same
  goals not using it"). Never a bare percent.
- Use only numbers that appear in the cited statements, exactly as written there.
- No superlatives ("best", "number one", "unbeatable", "leading"): Willow compares a product with
  people not using it, never with every other product. "Outperforms" or "better than" only for a
  statement measured in 30 or more users.
- Measured wording: "had a visible change", "measured in N Willow users"; when the statements say
  "simulated Willow users", every draft says "simulated" too. The self-reported line
  may only be used as what people said ("said it is working for them"), never as a measurement,
  and never in the same sentence as a measured number.
- Willow users tracked their own skin with photos: never call it a study, trial, test or lab.
- Never: clinically, clinically proven, proven to, cures, treats, heals, repairs, guaranteed,
  dermatologist-approved, miracle, instant, permanent, 100%, everyone, anti-ageing, any skin
  condition or disease name, or anything about skin tone or lightness.
- Email: subject is the subject line (under 60 characters, no numbers needed), text is the preview.
  Other channels: leave subject empty.
- Cosmetic, observational, plain British English. Stay within MAX_CHARACTERS."""


# A rate with its comparison group, as retail_intel._evidence writes it: n, rate, base rate, base n.
COMPARED = re.compile(
    r"Measured in (\d+) (?:simulated )?Willow users[^:]*: (\d+)% .*? against (\d+)% of (\d+) "
)
# Ranking against every other product: the evidence never does that (it compares users with people
# not using it), so these are always beyond it.
SUPERLATIVE = re.compile(
    r"\b(best|#\s?1|no\.? ?1|number one|top[- ]rated|leading|unbeatable|unbeaten|unmatched|"
    r"unrivall?ed|ultimate|most effective|strongest|fastest|world'?s|industry'?s)\b",
    re.I,
)
# A comparison word is only as strong as its group: at least SUPERLATIVE_MIN_N people.
COMPARATIVE = re.compile(
    r"\b(outperform\w*|beats?|better than|works better|more effective|superior|ahead of)\b", re.I
)
SUPERLATIVE_MIN_N = 30
# Clinical substantiation: only when a cited statement itself says it (Willow's never do).
CLINICAL = re.compile(
    r"\b(clinically|clinical|scientifically proven|"
    r"dermatologist[- ](?:approved|recommended|tested)|stud(?:y|ies)|trials?|lab)\b",
    re.I,
)
# What a product is or does as a formulation: never measured by Willow, so it may only appear when a
# cited statement itself says it (a draft that wrote "formulated to balance surface sebum" or
# "high-strength vitamin and mineral formula" described the product, not the measured outcome).
FUNCTION_CLAIM = re.compile(
    r"\b(formulated (?:to|with|for)|specifically formulated|designed to|engineered to|"
    r"balanc(?:es|ing|e) (?:the )?(?:skin|surface|sebum|oil)|regulat(?:es|ing)|"
    r"high[- ]strength|(?:vitamin|mineral|active|powerful|potent) formula|"
    r"repairs?|repairing|boosts? collagen|collagen[- ]boosting|strengthens?|"
    r"nourish(?:es|ing)|restores?|rejuvenat\w*|detox\w*|deeply (?:hydrat|penetrat)\w*|"
    r"clinically|dermatologist[- ]tested)\b",
    re.I,
)
# Too close to a statement: the juror's "near-verbatim copies of the code's statements".
VERBATIM = 0.8


def _drops_comparison(text: str, cited: list[dict[str, Any]]) -> bool:
    """The draft quotes a statement's rate without the comparison group's rate and both group
    sizes: "44% of 50" alone reads as an effect when the comparison group had 39%."""
    said = numbers.in_text(text)
    for c in cited:
        m = COMPARED.search(c["text"]) if c["measured"] else None
        if m and m.group(2) in said and not set(m.groups()) <= said:
            return True
    return False


def _has_comparison(text: str, cited: list[dict[str, Any]]) -> bool:
    """At least one cited statement's rate is given with its comparator (both rates, both n)."""
    said = numbers.in_text(text)
    return any(
        (m := COMPARED.search(c["text"])) and set(m.groups()) <= said
        for c in cited
        if c["measured"]
    )


def _copied(text: str, cited: list[dict[str, Any]]) -> bool:
    def words(t: str) -> list[str]:
        return re.findall(r"[a-z0-9]+", t.lower())

    return any(
        difflib.SequenceMatcher(None, words(text), words(c["text"])).ratio() >= VERBATIM
        for c in cited
    )


def check_draft(
    d: Draft, src: dict[str, dict[str, Any]], limit: int, channel: str = "pdp"
) -> tuple[str | None, list[str]]:
    """(why it fails, None when it passes; what was verified, shown as the draft's "checked" chip).
    Every check runs on the subject and the text together."""
    body = d.text.strip()
    subject = (d.subject or "").strip() if channel == "email" else ""
    text = f"{subject}\n{body}" if subject else body
    cited = [src[s] for s in d.sources if s in src]
    if not body or not cited or len(cited) != len(d.sources):
        return "cites nothing or an unknown statement", []
    if channel == "email" and not subject:
        return "an email without a subject line", []
    if len(body) > limit or len(subject) > SUBJECT_MAX:
        return "too long for the channel", []
    allowed = _allowed([c["text"] for c in cited])
    if not numbers.only_known(text, allowed):
        return "a number that is not in its statements", []
    evidence_text = " ".join(c["text"] for c in cited)
    clinical = {m.lower() for m in CLINICAL.findall(text)}
    if clinical - {m.lower() for m in CLINICAL.findall(evidence_text)}:
        return "a clinical claim the evidence does not make", []
    said_function = {m.lower() for m in FUNCTION_CLAIM.findall(text)}
    if said_function - {m.lower() for m in FUNCTION_CLAIM.findall(evidence_text)}:
        return "a product-function claim the evidence does not make", []
    plain = CLINICAL.sub(" ", text)  # what is left once the evidence-backed clinical words go
    if BANNED.search(plain):
        return "a medical or condition word", []
    if OVERCLAIM.search(plain):
        return "an overclaim", []
    if SUPERLATIVE.search(text):
        return "a superlative the evidence does not support", []
    if COMPARATIVE.search(text) and min(c["n"] for c in cited) < SUPERLATIVE_MIN_N:
        return f"a comparison word on fewer than {SUPERLATIVE_MIN_N} users", []
    if _drops_comparison(text, cited):
        return "a rate without its comparison group's rate and both group sizes", []
    if not _has_comparison(text, cited):
        return "no rate with its comparison group", []
    if _copied(body, cited):
        return "copies an evidence statement instead of writing copy", []
    said = [c for c in cited if not c["measured"]]
    if said and not SAID.search(text):
        return "self-reported result written as a measurement", []
    if said:
        # each sentence is either what people said or a measurement, never both
        heard = _allowed([c["text"] for c in said])
        seen = _allowed([c["text"] for c in cited if c["measured"]])
        for s in re.split(r"(?<=[.!?])\s+|\n", text):
            if SAID.search(s) and not numbers.only_known(s, heard):
                return "mixes what people said with a measurement in one sentence", []
            if not SAID.search(s) and not numbers.only_known(s, seen):
                return "a self-reported number written as a measurement", []
    quoted = sorted({m for m in numbers.NUMBER.findall(text)}, key=lambda x: text.index(x))
    checks = [
        f"Numbers in the evidence ({', '.join(quoted)})" if quoted else "No numbers",
        "Rate with its comparison group",
        "No superlatives beyond the evidence",
        "No medical or condition words",
        "No clinical claim" if not clinical else "Clinical wording from the evidence",
        "Written fresh, not copied",
        f"Fits the channel ({len(body)}/{limit} characters)",
    ]
    if said:
        checks.append("What people said kept apart from measurements")
    return None, checks


def _draft_problem(d: Draft, src: dict[str, dict[str, Any]], limit: int) -> str | None:
    return check_draft(d, src, limit)[0]


# The product's headline result: the overall efficacy statement (retail_intel._evidence's first).
HEADLINE = "efficacy"


def headline_first(
    kept: list[dict[str, Any]], by_id: dict[str, dict[str, Any]], limit: int
) -> list[dict[str, Any]]:
    """At most 3 drafts, the first resting on the headline statement. The drafter sometimes led
    with a weaker goal statement (37% against 11%) over the product's headline (88% against 53%)
    (finals, Nov 29): a draft citing the headline goes first, and when none does, the headline
    statement itself does (claim-ready, checked wording)."""
    cites = [d for d in kept if HEADLINE in d["sources"]]
    if cites:
        return [*cites, *(d for d in kept if HEADLINE not in d["sources"])][:3]
    head = by_id.get(HEADLINE)
    if head is None or len(head["text"]) > max(limit, 320):  # the statements fallback's bound
        return kept[:3]
    first = {"text": head["text"], "subject": None, "sources": [HEADLINE], "checks": []}
    return [first, *kept][:3]


def claims(view: dict[str, Any], channel: str) -> dict[str, Any]:
    """Checked drafts for one channel; the statements themselves when Gemini is unavailable or
    nothing passes. `blocked` (no drafts at all) when the evidence does not support a claim.
    A failing draft is rejected with its reason (returned in `rejected`), the rejections go back
    to Gemini once for replacements, and what still fails is dropped."""
    row = view["product"]
    label, limit = CHANNELS[channel]
    src = sources(view)
    who = cohort_of(view.get("cohort"))
    base = {
        "product_id": row["product_id"],
        "channel": channel,
        "sources": src,
        "caveat": CLAIMS_CAVEAT
        if any(not s["measured"] for s in src)
        else view.get("evidence_caveat") or retail_intel.CAVEAT,
        # what every claim stands on, shown beside it: the cohort, n, window, method
        "observational": True,
        "cohort": who,
        "n": row.get("n"),
        "window": retail_intel.WINDOW,
        "method": retail_intel.METHOD,
        "exportable": who["kind"] == "real",
        "export_note": None if who["kind"] == "real" else EXPORT_REFUSED,
        "rejected": [],
    }
    if row["tier"] not in CLAIMS_TIERS or not any(s["measured"] for s in src):
        need = row.get("to_proven")
        return base | {
            "drafts": [],
            "source": "none",
            "blocked": "Claims need a Proven product: a visible change above people with the "
            "same goals who do not use it, clear of chance."
            + (
                f" About {need} more {'person' if need == 1 else 'people'} at week 8 would "
                "get it there if the rates hold."
                if need
                else ""
            ),
        }
    by_id = {s["id"]: s for s in src}
    payload = {
        "CHANNEL": label,
        "MAX_CHARACTERS": limit,
        "BRAND": row["brand"],
        "PRODUCT": f"{row['brand']} {row['product']}",
        "SOURCES": [{k: s[k] for k in ("id", "text", "measured", "n")} for s in src],
    }
    parts = [json.dumps(payload)]
    kept: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []
    for round_ in (1, 2):
        try:
            out = gemini.generate_json(
                "proof_claims",
                parts,
                Drafts,
                instructions=CLAIMS_INSTRUCTIONS,
                temperature=0.6,
                max_output_tokens=1800,
                keep=lambda o: all(not check_draft(d, by_id, limit, channel)[0] for d in o.drafts),
            )
        except gemini.GeminiError:
            break
        failed = []
        for d in out.drafts:
            why, checks = check_draft(d, by_id, limit, channel)
            if why:
                failed.append({"text": d.text.strip()[:200], "subject": d.subject, "why": why})
            elif d.text.strip() not in {k["text"] for k in kept}:
                kept.append(
                    {
                        "text": d.text.strip(),
                        "subject": ((d.subject or "").strip() or None)
                        if channel == "email"
                        else None,
                        "sources": list(d.sources),
                        "checks": checks,
                    }
                )
        rejected += [f | {"round": round_} for f in failed]
        if not failed or len(kept) >= 3:
            break
        log.warning("proof_claims: drafts rejected %s", [f["why"] for f in failed])
        # once: the rejected drafts and why, for replacements that fix exactly that
        parts = [
            parts[0],
            f"Rejected by the checks: {json.dumps([[f['text'][:100], f['why']] for f in failed])}."
            f" Write {3 - len(kept)} new drafts that fix exactly that.",
        ]
    if kept:
        return base | {
            "drafts": headline_first(kept, by_id, limit),
            "rejected": rejected,
            "source": "gemini",
            "blocked": None,
        }
    # the statements themselves: already claim-ready, checked wording
    fallback = [
        {"text": s["text"], "subject": None, "sources": [s["id"]], "checks": []}
        for s in src
        if s["measured"] and len(s["text"]) <= max(limit, 320)
    ][:3]
    return base | {
        "drafts": fallback,
        "rejected": rejected,
        "source": "statements",
        "blocked": None,
    }


# ── next steps ─────────────────────────────────────────────────────────────────────────────

FIX_FOR_TAG = {
    "heavy": "position it for dry skin or night use, or offer a lighter texture",
    "stings": "say how to start on pack and in the listing (a patch test, then every other day)",
    "drying": "recommend pairing it with a moisturiser",
    "breakouts": "check who reports it by skin type before targeting more widely",
}


def candidates(view: dict[str, Any]) -> list[dict[str, Any]]:
    """Every action the facts support, with its numbers and where in Proof it is done. The
    priority is the order without Gemini."""
    row = view["product"]
    pid = row["product_id"]
    out: list[dict[str, Any]] = []

    def add(id_, priority, title, why, facts, link):
        out.append(
            {
                "id": id_,
                "priority": priority,
                "title": title,
                "why": why,
                "facts": facts,
                "link": link,
            }
        )

    el = view.get("eligibility") or {}
    skin = [c for c in (view.get("segments") or {}).get("skin", []) if not c["suppressed"]]
    lifted = [c for c in skin if c["base_rate"] is not None and c["rate"] > c["base_rate"]]
    if el.get("eligible") and lifted:
        best = max(lifted, key=lambda c: (c["rate"] - c["base_rate"], c["n"]))
        add(
            "promote_segment",
            1,
            f"Promote to {best['label'].lower()} skin",
            f"{round(best['rate'] * 100)}% of {best['n']} users with {best['label'].lower()} "
            f"skin had a visible change, against {round(best['base_rate'] * 100)}% of non-users "
            "with that skin type.",
            {"rate": best["rate"], "n": best["n"], "base_rate": best["base_rate"]},
            {"section": "campaigns", "id": pid, "skin_types": [best["id"]]},
        )
    feel = view.get("feel") or {}
    agree = feel.get("agree")
    if agree and agree["measured_only"] >= 0.25 and agree["measured_only"] > agree["felt_only"]:
        weeks = row.get("weeks")
        add(
            "set_expectations",
            2,
            "Tell buyers when results show",
            f"{round(agree['measured_only'] * 100)}% of {agree['n']} users who answered at week 8 "
            "had a visible change but didn't say it was working: they may stop too early."
            + (f" Changes typically begin around week {weeks:g}." if weeks else ""),
            {"measured_only": agree["measured_only"], "n": agree["n"], "weeks": weeks},
            # where the expectation is written: on pack once claims are allowed, else the feel panel
            {"section": "claims", "id": pid, "channel": "pack"}
            if row["tier"] in CLAIMS_TIERS
            else {"section": "feel", "id": pid},
        )
    bad = [t for t in feel.get("tags") or [] if not t["good"] and t["share"] >= 0.15]
    if bad:
        t = bad[0]
        add(
            "answer_feedback",
            3,
            f"Answer “{t['label']}”",
            f"{round(t['share'] * 100)}% of {feel['n']} users who said how it feels chose "
            f"“{t['label']}”: {FIX_FOR_TAG.get(t['tag'], 'look at who reports it')}.",
            {"share": t["share"], "n": feel["n"]},
            {"section": "feel", "id": pid},
        )
    if row.get("cont8") is not None and row["cont8"] < 0.6 and row.get("n"):
        to = (view.get("switching") or {}).get("to_brands") or []
        where = f" Most who switch go to {to[0]['label']}." if to else ""
        add(
            "keep_users",
            4,
            "Keep users past week 8",
            f"Only {round(row['cont8'] * 100)}% of {row['n']} users were still using it at "
            f"week 8.{where}",
            {"cont8": row["cont8"], "n": row["n"]},
            {"section": "switching", "id": pid},
        )
    if row["tier"] == "promising" and row.get("to_proven"):
        add(
            "reach_proven",
            5,
            "Get it to Proven",
            f"About {row['to_proven']} more measured users at today's rate would make it Proven, "
            "which unlocks promotion.",
            {"to_proven": row["to_proven"]},
            {"section": "pipeline", "id": pid},
        )
    worse = [c for c in skin if c["base_rate"] is not None and c["rate"] < c["base_rate"]]
    if worse:
        w = min(worse, key=lambda c: (c["rate"] - c["base_rate"], -c["n"]))
        add(
            "avoid_segment",
            6,
            f"Don't target {w['label'].lower()} skin",
            f"{round(w['rate'] * 100)}% of {w['n']} users with {w['label'].lower()} skin had a "
            f"visible change, below non-users with that skin type "
            f"({round(w['base_rate'] * 100)}%).",
            {"rate": w["rate"], "n": w["n"], "base_rate": w["base_rate"]},
            {"section": "segments", "id": pid},
        )
    conflicts = view.get("conflicts") or []
    if conflicts and conflicts[0]["share"] >= 0.1:
        c = conflicts[0]
        add(
            "educate_routine",
            7,
            "Explain how to layer it",
            f"{round(c['share'] * 100)}% of its users' routines had “{c['label']}”: "
            f"{c['fix'].lower()}.",
            {"share": c["share"], "n": c["n"]},
            {"section": "conflicts", "id": pid},
        )
    co = view.get("co_used") or []
    if co and co[0]["share"] >= 0.2:
        c = co[0]
        add(
            "bundle",
            8,
            f"Bundle with {c['product']}",
            f"{round(c['share'] * 100)}% of its users also use {c['brand']} {c['product']}.",
            {"share": c["share"], "n": c["n"]},
            {"section": "co_used", "id": pid},
        )
    if row["tier"] in CLAIMS_TIERS and view.get("evidence"):
        add(
            "draft_claims",
            9,
            "Draft claims from the evidence",
            f"{len(view['evidence'])} claim-ready statements, measured in up to {row['n']} users.",
            {"statements": len(view["evidence"]), "n": row["n"]},
            {"section": "claims", "id": pid, "channel": "pdp"},
        )
    return sorted(out, key=lambda a: a["priority"])


class Pick(BaseModel):
    id: str = Field(max_length=40)
    why: str = Field(max_length=300)


class Picks(BaseModel):
    picks: list[Pick] = Field(default_factory=list, max_length=3)


ACTIONS_INSTRUCTIONS = """You advise a skincare brand's team on one product in Proof by Willow.
ACTIONS are things the data supports, each with its facts. Pick the 3 that would create the most
value for this product now (revenue, retention or trust), most valuable first, and for each write
why in one or two plain sentences for a busy brand manager.
- Use only ids from ACTIONS. Quote only numbers in that action's why or facts (a share may be
  written as a whole percent). Never compute new numbers.
- Observational, cosmetic wording: never "clinically", "proven to", "cures", condition names, or
  anything about skin tone or lightness. What users "said" is self-reported, not measured."""


_cache: dict[tuple, tuple[float, dict[str, Any], dict[str, Any]]] = {}
_lock = threading.Lock()
CACHE_S = 600
RETRY_S = 60


def _pick_problem(p: Pick, by_id: dict[str, dict[str, Any]]) -> str | None:
    a = by_id.get(p.id)
    if a is None:
        return "unknown action"
    allowed = numbers.collect(a["why"]) | numbers.collect(a["facts"]) | numbers.percents(a["facts"])
    if not numbers.only_known(p.why, allowed):
        return "a number that is not in the action"
    if OVERCLAIM.search(p.why) or BANNED.search(p.why):
        return "an overclaim or banned word"
    return None


def actions(view: dict[str, Any], key: tuple) -> dict[str, Any]:
    """The three next steps for this product: Gemini's pick and words, checked, or the fixed
    priority. Cached per product and filter (a failed Gemini call is retried after a minute)."""
    with _lock:
        hit = _cache.get(key)
        # the same view object: the Proof rows have not been rebuilt since
        if hit and hit[1] is view and time.time() < hit[0]:
            return hit[2]
    cands = candidates(view)
    by_id = {a["id"]: a for a in cands}
    chosen: list[dict[str, Any]] = []
    source = "rules"
    if len(cands) > 1:
        row = view["product"]
        payload = {
            "PRODUCT": f"{row['brand']} {row['product']} ({row['tier_label']})",
            "ACTIONS": [{k: a[k] for k in ("id", "title", "why", "facts")} for a in cands],
        }
        try:
            out = gemini.generate_json(
                "proof_actions",
                [json.dumps(payload, default=str)],
                Picks,
                instructions=ACTIONS_INSTRUCTIONS,
                temperature=0.2,
                max_output_tokens=1200,
                keep=lambda o: any(not _pick_problem(p, by_id) for p in o.picks),
            )
            seen = set()
            for p in out.picks:
                if p.id in seen or _pick_problem(p, by_id):
                    continue
                seen.add(p.id)
                chosen.append(by_id[p.id] | {"why": p.why.strip()})
            if chosen:
                source = "gemini"
        except gemini.GeminiError:
            chosen = []
    if not chosen:
        chosen = cands[:3]
    result = {
        "product_id": view["product"]["product_id"],
        "actions": [{k: a[k] for k in ("id", "title", "why", "link")} for a in chosen],
        "source": source,
        "considered": len(cands),
    }
    with _lock:
        _cache[key] = (time.time() + (CACHE_S if source == "gemini" else RETRY_S), view, result)
    return result


def perception_rows(cohort_: str, range_: str) -> list[dict[str, Any]]:
    """Self-reported shares for Ask: product, brand, felt (share saying it is working), n. Ask
    still answers without them when the Proof rows are unavailable."""
    try:
        rows = retail_intel.products(cohort_, range_)["products"]
    except Exception:  # BigQuery unavailable: Ask's own aggregates still stand
        log.warning("proof_ai: perception rows unavailable", exc_info=True)
        return []
    return [
        {"product": r["product"], "brand": r["brand"], "felt": r["felt"], "n": r["felt_n"]}
        for r in rows
        if r.get("felt") is not None
    ]


# ── what people say ────────────────────────────────────────────────────────────────────────
# Like a shop's review highlights, but from the aggregates Willow already has (what people said
# about how it feels, the tags they picked, the measured rate by skin type), never from free text:
# Gemini only picks and phrases 2-3 lines, every number checked against the facts it cites.


class SaidLine(BaseModel):
    text: str = Field(max_length=200)
    facts: list[str] = Field(default_factory=list, max_length=3)


class SaidLines(BaseModel):
    lines: list[SaidLine] = Field(default_factory=list, max_length=4)


SAID_INSTRUCTIONS = """You write the short "What people say" highlights for one skincare product,
like a shop's review summary, from FACTS (counts Willow already has: what people using it said and
which words they picked, and what was measured by skin type). Write 2 or 3 lines, most useful to a
shopper first, each under 110 characters, plain and friendly.
- Each line lists in facts the ids it rests on (1 or 2), and ends with its count in brackets,
  written from that fact: "(64% of 120)" or "(77 of 120)".
- Use only numbers in the cited facts, exactly as written there. Never compute a new number.
- A line is either what people said ("say", "said") or what was measured ("measured", "had a
  visible change"), never both; never write a said fact as a measurement.
- "Most" only for a share above 50%. No superlatives ("best", "number one").
- Cosmetic wording only: never clinically, proven, cures, treats, heals, any skin condition or
  disease name, or anything about skin tone or lightness. Never call it a study or trial.
- Include a downside people said when a fact has one (e.g. heavy or sticky): be fair."""
SAID_MAX = 110
MOST = re.compile(r"\b(most|majority|nearly all|almost all)\b", re.I)
MEASURED = re.compile(r"\b(measur\w*|visible change)\b", re.I)
COUNT = re.compile(r"\d+%? (?:of|out of) \d+")
_said_cache: dict[tuple[str, str], tuple[float, dict[str, Any]]] = {}
SAID_CACHE_MAX = 500


def _pct(x: float) -> int:
    return round(x * 100)


def said_facts(view: dict[str, Any]) -> list[dict[str, Any]]:
    """The aggregates a summary may use, each a sentence with its numbers: the verdict shares and
    the tags people picked (self-reported), then the measured rate by skin type."""
    out: list[dict[str, Any]] = []
    feel = view.get("feel")
    if feel and feel.get("n"):
        n = feel["n"]
        out.append(
            {
                "id": "verdict",
                "said": True,
                "share": feel.get("working") or 0,
                "text": f"Asked how it works for them, {_pct(feel.get('working') or 0)}% of {n} "
                f"people using it said it is working, {_pct(feel.get('unsure') or 0)}% said too "
                f"soon to tell and {_pct(feel.get('not_for_me') or 0)}% said not for them.",
            }
        )
        for t in (feel.get("tags") or [])[:6]:
            out.append(
                {
                    "id": f"tag_{t['tag']}",
                    "said": True,
                    "share": t["share"],
                    "text": f"{t['n']} of {n} people ({_pct(t['share'])}%) picked "
                    f'"{t["label"]}" to describe it.',
                }
            )
    row = view["product"]
    if row.get("rate") is not None and row.get("n"):
        out.append(
            {
                "id": "measured",
                "said": False,
                "share": row["rate"],
                "text": f"Measured: {_pct(row['rate'])}% of {row['n']} users had a visible change "
                "held to week 8.",
            }
        )
    for c in (view.get("segments") or {}).get("skin") or []:
        if c.get("suppressed") or c.get("rate") is None or not c.get("n"):
            continue
        out.append(
            {
                "id": f"skin_{c['id']}",
                "said": False,
                "share": c["rate"],
                "text": f"Measured: {_pct(c['rate'])}% of {c['n']} users with "
                f"{c['label'].lower()} skin had a visible change held to week 8.",
            }
        )
    return out


def check_said(line: SaidLine, by_id: dict[str, dict[str, Any]]) -> str | None:
    text = line.text.strip()
    cited = [by_id[f] for f in line.facts if f in by_id]
    if not text or not cited or len(cited) != len(line.facts):
        return "cites nothing or an unknown fact"
    if len(text) > SAID_MAX:
        return "too long"
    if not numbers.only_known(text, _allowed([c["text"] for c in cited])):
        return "a number that is not in its facts"
    if not COUNT.search(text):
        return "no count"
    if OVERCLAIM.search(text) or BANNED.search(text) or SUPERLATIVE.search(text):
        return "an overclaim, superlative or banned word"
    kinds = {c["said"] for c in cited}
    if len(kinds) > 1:
        return "mixes what people said with a measurement"
    if kinds == {True} and (not SAID.search(text) or MEASURED.search(text)):
        return "what people said written as a measurement"
    if kinds == {False} and (SAID.search(text) or not MEASURED.search(text)):
        return "a measurement written as what people said"
    if MOST.search(text) and not any(c["share"] > 0.5 for c in cited):
        return '"most" for a share of half or less'
    return None


def said(view: dict[str, Any]) -> dict[str, Any]:
    """2-3 checked highlights of what people say about one product, or none (the page hides the
    block). Cached per product and data version: the facts themselves, so any new answer or
    filter asks again and an unchanged product never does."""
    row = view["product"]
    facts = said_facts(view)
    base = {
        "product_id": row["product_id"],
        "cohort": cohort_of(view.get("cohort")),
        "n": (view.get("feel") or {}).get("n"),
        "lines": [],
        "source": "none",
    }
    if not any(f["said"] for f in facts):
        return base  # nothing people said: no highlights
    payload = json.dumps(
        {
            "PRODUCT": f"{row['brand']} {row['product']}",
            "FACTS": [{"id": f["id"], "text": f["text"]} for f in facts],
        }
    )
    key = (row["product_id"], hashlib.sha256(payload.encode()).hexdigest()[:16])
    with _lock:
        hit = _said_cache.get(key)
        if hit and time.time() < hit[0]:
            return hit[1]
    by_id = {f["id"]: f for f in facts}
    lines: list[dict[str, Any]] = []
    try:
        out = gemini.generate_json(
            "proof_said",
            [payload],
            SaidLines,
            instructions=SAID_INSTRUCTIONS,
            temperature=0.3,
            max_output_tokens=800,
            keep=lambda o: sum(not check_said(x, by_id) for x in o.lines) >= 2,
        )
        for x in out.lines:
            why = check_said(x, by_id)
            if why:
                log.warning("proof_said: line rejected (%s)", why)
            elif len(lines) < 3:
                kind = "said" if by_id[x.facts[0]]["said"] else "measured"
                lines.append({"text": x.text.strip(), "facts": list(x.facts), "kind": kind})
    except gemini.GeminiError:
        lines = []
    result = base | ({"lines": lines, "source": "gemini"} if lines else {})
    with _lock:
        if len(_said_cache) >= SAID_CACHE_MAX:
            _said_cache.pop(next(iter(_said_cache)))
        # unchanged facts never need asking again; a failure is retried after a minute
        _said_cache[key] = (time.time() + (86_400 if lines else RETRY_S), result)
    return result
