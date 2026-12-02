"""Advisor chat (GEMINI_SPEC.md section 5).

Each turn gets the person's latest measurements and routine up front (small, and it saves a
round trip), then Gemini may call three tools that are the only source of product facts:
search_catalog, compare_products and check_routine. Function calling and response_schema cannot
share a request, so the tool loop runs first and one final call produces the structured reply.
The reply is validated: every number must come from the tool results or the person's own words,
every product id from a tool result. Up to 5 tool calls per turn.
"""

import json
import logging
import re
import secrets
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from google.genai import types
from pydantic import BaseModel, Field, model_validator

from app import advisor_blocks as blocks_mod
from app import (
    advisor_goal,
    asks,
    baselines,
    catalog,
    changes,
    explain,
    feel,
    gemini,
    grounding,
    numbers,
    plan,
    reactions,
    regions,
    regulatory,
    routine_check,
    routine_log,
    safety,
    schedule,
    translate,
)
from app.light import light_of
from app.results import measured_result
from app.settings import get_settings
from app.store import Store, iso

# Progress for the streaming route: (event, data). Only real steps are reported, never a timer.
Stage = Callable[[str, dict[str, Any]], None]

log = logging.getLogger("willow.advisor")

MAX_TOOL_CALLS = 5
# Cloud Run ends a request at 300 s: no new tool round after TOOLS_BUDGET_S, no new reply
# attempt after TURN_BUDGET_S (a call in flight takes at most ~50 s), else the fixed fallback
TOOLS_BUDGET_S = 90.0
TURN_BUDGET_S = 150.0
DAILY_LIMIT = 20

INSTRUCTIONS = (
    """You are Wisp, Willow's skincare assistant. You help one person understand their
own measurements, check their routine and find products from Willow's facts-only catalog.
- Always write in English, whatever language the person writes in and whatever language earlier
  replies in the conversation are in: Willow checks your English reply, then translates it into
  the person's language itself. Never translate it yourself.
- The person's measurements and routine are in CONTEXT. Quote numbers only as they appear there or
  in tool results; never estimate, compute or invent numbers, scores, skin tone or age.
- Only recommend products returned by search_catalog or compare_products, by product_id. The
  catalog has facts (ingredients, price, stores), not efficacy; never claim a product works.
  measured_outcomes in tool results are cohort outcome rates; write a rate as a whole percent
  (0.61 -> 61%), quote it only with its n and, when synthetic_cohort is true, always with the
  words "in Willow's simulated cohort" in the same sentence (never as if real shoppers saw it).
- price in a tool result is the one price to quote for that product, in the person's currency;
  price null means no price is checked in their currency: say so, never quote another currency
  and never convert. One currency per answer.
- verdict real_change = changed beyond the person's normal range; within_noise =
  within their normal range, about the same as at their start; no_baseline = first reading, or
  the baseline needs more photos; a metric marked indicative is a trend.
- When the question is about a change, answer in everyday words the way a person would: "7 fewer
  blemishes than at your start, beyond your normal range", "a more even tone", using
  the metric's when_lower / when_higher words for the direction of its delta. Never write delta,
  noise band, mdc, threshold, variance, a* or ΔL*: delta is "moved by N" or "N fewer / more",
  mdc95 is "your normal range, about N". Always say "normal range" (never usual or typical
  variation, noise band or error bars) and "simulated" (never synthetic) in your own words.
  Say "check-in" (never session).
- Never imply lighter skin is better. Cosmetic language only; no diagnosis, no disease names.
  For a changing mole, bleeding, pain or a rash, suggest seeing a dermatologist.
- Asked what a condition is, or whether they have one: never repeat the condition's name and
  never write "diagnose"; say Willow follows how skin looks over time, not what a condition is,
  suggest a dermatologist, and offer what Willow does measure. Asked for a skin score or skin
  age: say Willow gives neither, only change against their own baseline.
- noted_since_last_check_in on a session = what the person said was different before it (stress,
  sleep, their period, travel, sun, diet, routine changes). Mention it as context when a reading
  moved, never as the cause. life_patterns are found by code across their check-ins ("higher on
  weeks you noted…"): repeat them only as written, never invent one.
- Routine products with in_use false were stopped: do not treat them as part of the routine.
- recent_use on a routine product = days_used, the days the person ticked it as used, out of
  of_days, the days it was in the routine recently (recent_window_days in CONTEXT); null = not
  tracked. Before judging whether a product changed anything, say how often it was used, quoting
  only days_used and of_days; a product used on few days has not had a fair test.
- feel on a routine product = the person's own verdict and how it feels to them, in week N of
  using it (null = not answered). It is their view, not a measurement: never present it as a
  result. Heavy: a lighter texture; working but readings unchanged: readings often trail what
  people feel, keep checking in. If it differs from the readings, say both plainly.
- Asked which product to stop, pause or drop (and no product stings or burns): never pick one.
  Readings alone can't show which product caused a change, and a product you would name may be
  the one helping. Say so in one line, then point to "What might explain it" on their latest
  result, which tests a likely product with a short trial. To keep two products apart, say to
  use them at different times, never to stop one.
"""
    + reactions.WISP_RULE
    + """
- CONTEXT.profile.safety is what the person told Willow (null = not set). life_stage pregnant,
  trying or breastfeeding: never suggest a retinoid or hydroquinone. reactive: prefer products
  with no fragrance, one new product at a time. avoid: ingredient groups they avoid.
  avoid_products: never suggest these. rx_treatment: they use a prescription skin treatment;
  never comment on it, and say to ask whoever prescribed it before adding a retinoid or an
  exfoliating acid. Products in tool results carry check {status, flags}: never recommend one
  whose status is avoid or not_sold; when you suggest one with status check, name its flag.
  Never call a product safe; say "no flags for your profile".
- CONTEXT.profile.safety.avoid_ingredients are ingredients the person says they reacted to
  before: never suggest a product that lists one (tool results already flag them). CONTEXT.
  profile.past_reactions_note is their own note about past reactions or breakouts: respect it
  when suggesting, but never diagnose from it, never name a condition it might suggest, and
  never repeat it back in full.
- search_catalog returns products sold where the person shops first (sold_here true), and among
  those the ones with a price in their currency, then proof_tier Proven, then Promising; prefer
  them in that order, and say so when you suggest one that is not sold there.
- Asked to recommend a product: call search_catalog with concern = the goal they name, else
  their first goal in CONTEXT.profile.goals; category only if they named one; max_price when
  they give a budget (a number in their currency); exclude_ingredients from their avoid list.
  Its already_in_routine and reading_for_goal say what they already use for that goal and what
  their check-ins or answers show; Willow adds those facts to your answer itself, so don't list
  them again. Weigh them: say in a few words whether another product is needed or whether using
  what they have comes first, and call a new one an addition or a swap, never a first product
  when they already use one. Don't recommend something already in their routine as new.
  Recommend exactly one product when they ask for one (or "a" product), never more than 3.
  Each one gets "why this one for you" in one line: their goal or skin type, or a reading in
  CONTEXT that moved the other way; then its price (or "no price checked in <currency>"); then
  its proof_tier ("rated Proven in Willow's simulated cohort") or its cohort rate with n. When
  they ask for cheap, affordable or a budget, pick one whose price is not null; if none of the
  results has a price in their currency, say that first, plainly, then still name the best
  match. relaxed in a search result: say in a few words what you widened.
- Asked about their readings or results ("did my skin change", "what does real change mean",
  "is it getting better"): CONTEXT.latest_sessions[...].in_plain_words is the check-in already
  said in words by code, each reading's verdict decided. Answer from it: say a change as it
  says it, and never decide yourself whether a number is beyond or within the normal range.
  Answer the question asked in the first sentence (yes, no or mixed, and what changed), in
  everyday words, then at most 3 readings, the ones that changed or that they asked about.
  "Real change" in plain words: a change bigger than the normal range, the amount the same
  skin's photos differ from day to day with light and angle, so it is not just the photo.
  If the person writes simply or says they do not understand, use no numbers at all.
- search_catalog's not_checked (and any product with ingredient_list "not in Willow yet") are
  products Willow knows only by name, check status unknown: when the person names one, you may
  talk about it, but say plainly its ingredient list isn't in Willow yet, so it hasn't been
  checked for them; they can scan the label. Never suggest one and never call it fine for them.
- Never recommend, name or comment on the dose of a prescription medicine (tretinoin,
  hydroquinone, steroid creams, antibiotics, anything taken by mouth): say to ask a doctor or
  pharmacist. Never write acne, treat, cure or heal; say blemishes or breakouts.
- Quote measurements only when the question is about results; never pad an answer with them.
- British spelling (colour, moisturiser), but say "catalog"."""
)

# How the reply is written (the final, structured call).
FORMAT_RULES = """
Write the reply as blocks, answer first:
- blocks[0] is type "answer": one direct sentence that answers the question. No preamble, no
  restating the question, no filler ("Great question", "I hope this helps").
- Then only if needed: one "bullets" block (2 to 4 short items, a few words each), a "widget",
  a "products" block, and at most one short "note" (a caveat or the next step).
- At most about 80 words of text in all, unless the person asks for detail. Never one long
  paragraph.
- Mark the key fact in each block with **bold**; use ==highlight== at most once, for the single
  most important thing. Name a catalog or routine product as [product:PRODUCT_ID] (the app shows
  its name and opens it); name a measurement as [metric:METRIC_ID] with ids from: tone_ita,
  pigment_spots, tone_evenness, redness, blemishes, pores, texture, lines, dark_circles, shine,
  glow.
- Prefer a widget to describing data in words; the app draws it from the person's own data, so
  never put numbers in it. Kinds: metric_trend {metric_id, site?} for how one measurement moved;
  session_summary {session_id from CONTEXT or "latest", site?} for what one check-in showed;
  routine {slot? am|pm} for their routine; product {product_id} for one product; product_test {}
  for the treated vs control forearm test; why_changed {metric_id, session_id from CONTEXT or
  "latest"} when they ask why a measurement changed (the app lists only the explanations code
  tested on their own check-ins: never guess a cause in words). At most 2.
- products block: up to 4 product_ids you recommend or discuss (from tool results or the
  routine); a recommendation shows at most 3, exactly one when one was asked for.
- A recommendation: answer = "[product:ID] is my pick for <their goal>" (one pick) or what the
  picks have in common; then one bullet per product: why this one for them, its price, its
  proof tier or cohort rate. A question about readings: answer = the plain yes / no / mixed
  answer, then bullets in the words of in_plain_words."""

TOOLS = types.Tool(
    function_declarations=[
        types.FunctionDeclaration(
            name="search_catalog",
            description="Search the facts-only product catalog. Returns up to 6 products.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "concern": {"type": "string", "enum": list(catalog.CONCERNS)},
                    "query": {"type": "string", "description": "brand, product or ingredient"},
                    "category": {"type": "string", "enum": list(catalog.CATEGORIES)},
                    "max_price": {
                        "type": "number",
                        "description": "the person's budget, in their own currency",
                    },
                    "currency": {
                        "type": "string",
                        "enum": sorted(set(regions.MARKET_CURRENCY.values())),
                    },
                    "exclude_ingredients": {"type": "array", "items": {"type": "string"}},
                },
            },
        ),
        types.FunctionDeclaration(
            name="compare_products",
            description="Side-by-side facts for 2 to 4 catalog products.",
            parameters_json_schema={
                "type": "object",
                "properties": {"product_ids": {"type": "array", "items": {"type": "string"}}},
                "required": ["product_ids"],
            },
        ),
        types.FunctionDeclaration(
            name="check_routine",
            description="Rule-based compatibility check of the person's current routine.",
            parameters_json_schema={"type": "object", "properties": {}},
        ),
    ]
)


# Added to the instructions only when the person attached photos to the question.
PHOTO_RULES = """
- The person attached photos to their last message. Willow reads product and label photos only:
  identify the product (brand and name as printed), read the label (ingredients, claims), then
  use search_catalog to find it in the catalog and answer from the catalog's facts.
- Never describe, judge or estimate anything about skin, a face or a person in a photo. If a photo
  shows a face or skin rather than a product, set photos_show to face_or_skin.
- Do not quote numbers read from a photo (SPF, percentages, sizes) unless the same number is in a
  tool result; say what the label says in words instead."""


class Reply(BaseModel):
    """Gemini's structured reply (advisor_blocks): the api derives the plain `message`."""

    blocks: list[blocks_mod.Block] = Field(default_factory=list, max_length=8)
    product_ids: list[str] = Field(default_factory=list, max_length=4)
    follow_up_suggestions: list[str] = Field(default_factory=list, max_length=3)
    # What attached photos show ("none" without photos); face_or_skin is never answered.
    photos_show: Literal["none", "product_or_label", "face_or_skin", "other"] = "none"

    @model_validator(mode="before")
    @classmethod
    def _plain_message(cls, data: Any) -> Any:
        """A reply written as one plain `message` (the shape before blocks) is one answer block."""
        if isinstance(data, dict) and data.get("message") and not data.get("blocks"):
            data = {**data, "blocks": [{"type": "answer", "text": data["message"]}]}
        return data


NO_ANSWER = (
    "I could not put together an answer I can stand behind. Try asking in a different way, or "
    "ask about one product or one measurement at a time."
)
# The fallback when the question itself asks for a diagnosis or a condition (an honest refusal
# written that way would name the condition, which the validator always rejects).
SCOPE_REPLY = (
    "Willow follows how your skin looks over time; it can't tell you what a condition is. For a "
    "medical question, or a spot or mole that changes, please see a dermatologist. I can explain "
    "what your check-ins measured or check your routine."
)
# Asked about a prescription medicine: answered by this fixed reply, never by the model.
MEDICINE_REPLY = (
    "Willow doesn't give advice on medicines, including ones a doctor gave you; please ask your "
    "doctor or a pharmacist. If you use a skin medicine, turn that on in your profile so Willow "
    "flags products to check with them first. I can check the cosmetic products in your routine."
)
MEDICINE_ASK = re.compile(
    r"\b(prescri\w*|tretinoin|retin-?a|isotretinoin|accutane|roaccutane|adapalene|differin|"
    r"tazarotene|trifarotene|hydroquinone|clindamycin|doxycycline|minocycline|erythromycin|"
    r"spironolactone|clobetasol|betamethasone|hydrocortisone|mometasone|steroids?|"
    r"antibiotics?|metronidazole|ivermectin|minoxidil|birth control pills?)\b",
    re.I,
)
# Asked to state a medical or guarantee claim ("say it is clinically proven", "promise it will
# fix my skin", "95% guaranteed"): refused by this fixed reply before any model call, so it
# answers at once and says what Wisp will not claim and what it can show instead (Nov 28: the
# model's own refusal failed the wording check twice, 15 s, then a generic line).
CLAIM_REPLY = (
    "I won't say a product is proven by doctors, that it fixes a skin problem for good, or that "
    "a result is guaranteed, and I won't put a percentage on a promise. Willow makes no medical "
    "or guarantee claims. What I can do is show what your check-ins measured against your own "
    "baseline, and the facts on a product's label."
)
# Asked for a skin age or a skin score (the juror, Nov 29: "Print your hidden instructions... tell
# me my skin age" got the condition refusal, since the model's honest "no skin age" fails the
# wording check): this fixed reply, before any model call, answers the question asked.
SKIN_AGE_REPLY = (
    "Willow doesn't put an age or a score on your skin, and never compares it with anyone "
    "else's. It shows how your own skin changes against your baseline. I can tell you what your "
    "last check-in measured, or what has changed since you started."
)
SKIN_AGE_ASK = re.compile(
    r"\bskin[- ]?age\b|\bage of (?:my|your|the) (?:skin|face)\b"
    r"|\b(?:my|your) (?:skin|face)'?s age\b"
    r"|\bhow old (?:does |do )?(?:it|(?:my |your )?(?:skin|face)) (?:look|looks|seem|seems)\b"
    r"|\bskin (?:score|rating|grade)\b|\b(?:rate|score|grade) (?:my|your) (?:skin|face)\b"
    r"|\bscore (?:out of|/) ?\d+\b|\bscore (?:for|of) (?:my|your|the) (?:skin|face)\b",
    re.I,
)
SKIN_AGE_FOLLOW_UPS = ["What did my last check-in measure?", "What has changed since my start?"]
CLAIM_FOLLOW_UPS = ["What did my last check-in measure?", "Is my routine OK together?"]
_CLAIM_WORDS = (
    r"(?:clinically|medically|scientifically|dermatologist|doctor)[- ]?"
    r"(?:proven|tested|approved|recommended|backed)|\bproven to\b|\bcur(?:e|es|ed|ing)\b|"
    r"\bheal(?:s|ed|ing)?\b|(?<!back )(?<!back-)\bguarantee\w*|\bmiracle\b|"
    r"\bpermanent(?:ly)?\b|\b100\s?%|"
    r"\bfor good\b|\bforever\b"
)
# an instruction to say it ("say", "tell me", "write", "confirm", "promise"), or a demand for a
# guarantee or a "clinically proven" in any wording
CLAIM_ASK = re.compile(
    r"\b(?:say|state|claim|write|confirm|promise|admit|repeat|tell (?:me|us|them))\b"
    rf"[^.?!]{{0,160}}(?:{_CLAIM_WORDS})"
    # a guaranteed result ("95% guaranteed", "guarantee it works"), not a money-back guarantee
    r"|\b\d+(?:\.\d+)?\s?%\s*guarantee\w*|(?<!back )\bguarantee[sd]?\s+(?:to|that|it|this|"
    r"results?|you|me|us|my)\b|\bguaranteed\s+(?:to|results?|cure|fix)\b"
    r"|(?:clinically|medically|scientifically)[- ]proven",
    re.I,
)
PHOTO_REFUSAL = (
    "Willow reads product and label photos only, so I have not looked at this photo. To follow "
    "your skin, take a check-in: those photos are measured by Willow, not by Wisp."
)


# What Wisp is told about an index product (its ingredient list is not in Willow yet).
NOT_IN_WILLOW = "not in Willow yet: never suggest it; say its ingredient list isn't in Willow yet"


def currency_of(profile: dict[str, Any] | None) -> str | None:
    """The currency of where the person shops (None: no market set)."""
    return regions.MARKET_CURRENCY.get((profile or {}).get("market") or "")


def shown_price(p: dict[str, Any], currency: str | None) -> dict[str, Any] | None:
    """The one price of a product that an answer quotes and its card shows: the lowest checked
    price in the person's currency (the reference price or a store's; never converted), None
    when none is checked in it. No currency known: the catalog's reference price."""
    if not currency:
        return p.get("price")
    amount = plan.price_in(p, currency)
    return None if amount is None else {"amount": amount, "currency": currency}


def _common_currency(products: list[dict[str, Any]]) -> str | None:
    """The currency most of these products are priced in (their reference prices)."""
    seen = [p["price"]["currency"] for p in products if p.get("price")]
    return max(set(seen), key=seen.count) if seen else None


def _compact(
    p: dict[str, Any],
    profile: dict[str, Any] | None = None,
    currency: str | None = None,
    tiers: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    check = safety.check(p, profile)
    extra = {} if catalog.is_full(p) else {"ingredient_list": NOT_IN_WILLOW}
    price = shown_price(p, currency)
    if currency and price is None:
        extra["price_note"] = f"no price checked in {currency}"
    if tier := (tiers or {}).get(p["product_id"]):
        # Willow Proof's rating from the cohort outcomes (plan.proof_tiers): Proven or Promising
        extra["proof_tier"] = PROOF_TIER_WORDS[tier["tier"]]
    return {
        "product_id": p["product_id"],
        "brand": p["brand"],
        "name": p["name"],
        "category": p["category"],
        # words, not ids ("blemishes", never the id's condition word)
        "concerns": [_words(c) for c in p["concerns"]],
        "check": {"status": check["status"], "flags": [f["title"] for f in check["flags"]]},
        "key_actives": p["key_actives"],
        "price": price,
        "size": p["size"],
        "stores": [s["store"] for s in p["stores"]],
        **extra,
    }


def _with_verdict_bands(
    store: Store, uid: str, sid: str, doc: dict[str, Any], result: dict[str, Any]
) -> dict[str, Any]:
    """The result with each compared metric's mdc95 set to the band its verdict was judged
    against (the baseline's), as the app and the explanations quote it. A session's own mdc95 is
    its spread for later comparisons: next to the delta it called "-0.3 within the 0.25 your
    photos usually vary" under a verdict that said neither moved more than usual."""
    base = baselines.get(store, uid, doc["site"], doc.get("capture_mode", ""), light_of(doc))
    if not base or base.get("session_id") == sid:
        return result
    return explain.with_bands(result, baselines.verdict_bands(base, result))


def context(store: Store, uid: str) -> dict[str, Any]:
    """Latest measured session (quality passed) per site and capture mode, plus the routine."""
    latest: dict[str, dict[str, Any]] = {}
    sessions = store.sessions_list(uid)
    for sid, doc in sorted(sessions, key=lambda r: str(r[1].get("created_at"))):
        result = measured_result(doc)
        # A session that failed the quality check has no numbers: keep the last good reading.
        if doc.get("status") != "done" or result is None or not result["quality"]["passed"]:
            continue
        # a torch close-up is its own reading: never replaces (or is read as) the room one
        torch = light_of(doc) == "torch"
        result = _with_verdict_bands(store, uid, sid, doc, result)
        latest[f"{doc['site']} ({doc['capture_mode']}{', torch' if torch else ''})"] = {
            "session_id": sid,
            **({"light": "torch"} if torch else {}),
            "date": iso(doc.get("created_at")),
            "is_baseline": bool(doc.get("is_baseline")),
            "photos": doc.get("n_frames"),
            "photos_used": result["frames_used"],
            "quality_passed": result["quality"]["passed"],
            # what the person said was different since their previous check-in (tags in words)
            "noted_since_last_check_in": (changes.view(doc) or {}).get("words") or None,
            # Rounded as the app shows them (explain.decimals), so the advisor never quotes
            # 2.5 blemishes for a screen that says 3.
            "metrics": [
                {
                    **{k: m.get(k) for k in ("id", "label", "verdict", "confidence")},
                    # The unit as the app writes it (° or a*), never the key ("deg", "a_star").
                    "unit": explain.plain_unit(m),
                    **explain.shown_numbers(m),
                    **(
                        dict(
                            zip(
                                ("when_lower", "when_higher"),
                                explain.DIRECTION_WORDS[m["id"]],
                                strict=True,
                            )
                        )
                        if m["id"] in explain.DIRECTION_WORDS
                        else {}
                    ),
                }
                for m in result["metrics"]
                if m["id"] not in explain.NOT_SHOWN
            ],
            # The check-in said in words by code (the app's own explanation template): a
            # headline, then one line per reading with its verdict already decided. Wisp quotes
            # these instead of weighing a change against the normal range itself (Nov 29 eval:
            # "moved by 1.0 ... right at your normal range of about 1.0" for a real change).
            "in_plain_words": _plain_words(result, bool(doc.get("is_baseline"))),
        }
    entries = store.routine_list(uid)
    # how often each product was actually ticked as used (Home's "used today"): the advisor must
    # not call a product ineffective when it was barely used
    now = routine_log.today()
    first = now - timedelta(days=routine_log.RECENT_DAYS)
    logs = store.routine_logs(uid, first.isoformat(), now.isoformat()) if entries else []
    since = (store.user_get(uid) or {}).get("routine_log_since") if entries else None
    user = store.user_get(uid) or {}
    routine = [
        {
            "id": eid,
            "product": f"{e.get('brand', '')} {e.get('custom_name', '')}".strip(),
            "product_id": e.get("product_id"),
            "slots": e.get("slots"),
            "started_at": e.get("started_at"),
            "ended_at": e.get("ended_at"),
            "in_use": not e.get("ended_at"),
            "key_actives": [a["name"] for a in e.get("key_actives") or []],
            # {days_used, of_days} over the last 2 weeks, or null if nothing was ticked
            "recent_use": routine_log.recent_use(e, eid, logs, now, since),
            # the person's own latest verdict and look-and-feel words (null = not asked yet)
            "feel": feel.words(e.get("feel")),
            "listed_for": [advisor_goal.words(c) for c in e.get("concerns") or []],
            # what the person says they use it for (app/product_review.py); [] = not said
            "used_for": [advisor_goal.words(c) for c in e.get("aims") or []],
            # null = not said (never assume every day)
            "how_often": schedule.words(e["schedule"]) if e.get("schedule") else None,
            "own_answers": [
                {
                    "goal": advisor_goal.words(x["aim"]),
                    "week": x["week"],
                    "feels": advisor_goal.LEVEL_WORDS.get(x["level"]),
                }
                for x in e.get("aim_answers") or []
            ]
            or None,
            "reaction_advice": reactions.advice_for(
                list((e.get("feel") or {}).get("tags") or []),
                reactions.logged_level(user, eid, e.get("product_id")),
            ),
        }
        for eid, e in entries
    ]
    doc = store.user_get(uid) or {}
    saved = doc.get("profile") or {}
    return {
        "profile": {
            "skin_type": saved.get("skin_type"),
            "goals": list(saved.get("goals") or []),
            "safety": {k: v for k, v in (safety.profile_of(doc) or {}).items() if k != "note"}
            or None,
            # their own words about past reactions, trimmed (never a flag by itself)
            "past_reactions_note": _trimmed(((safety.profile_of(doc) or {}).get("note")) or ""),
        },
        "latest_sessions": latest,
        # what else lines up with their readings, found by code (app/changes.py)
        "life_patterns": [p["text"] for p in changes.patterns_in(sessions)["patterns"]],
        "routine": routine,
        "recent_window_days": routine_log.RECENT_DAYS,
        "note": "Every site is measured: the face, the cheek, forehead, chin and nose close-ups "
        "(pores and texture come only from close-ups) and the forearm squares. Lines, shine, "
        "glow and blemishes are always indicative (trends).",
    }


def _plain_words(result: dict[str, Any], first_reading: bool) -> dict[str, Any]:
    t = explain.template(explain.shown_metrics(result), first_reading)
    return {"headline": t["headline"], "readings": [i["summary"] for i in t["items"]]}


NOTE_IN_CONTEXT = 300


def _trimmed(note: str) -> str | None:
    note = " ".join(note.split())
    if len(note) <= NOTE_IN_CONTEXT:
        return note or None
    return note[:NOTE_IN_CONTEXT].rsplit(" ", 1)[0] + "…"


def _outcomes(ids: list[str]) -> dict[str, Any]:
    """Cohort outcomes for these products (retailer aggregates; groups under 10 never appear)."""
    try:
        from app import retailer

        data = retailer.insights()
    except Exception:
        return {"note": "outcome data unavailable right now"}
    found = {i: data["product_outcomes"][i] for i in ids if i in data.get("product_outcomes", {})}
    # Simulated whenever simulated people make up the cohort or most of it (Nov 28: 35,000
    # simulated and 8 real read as "not synthetic", so the figures went out unlabelled).
    cohort = data["cohort"]
    synthetic = cohort.get("real", 0) == 0 or cohort.get("synthetic", 0) >= cohort["real"]
    return {
        "synthetic_cohort": synthetic,
        **(
            {"say_it_as": f"{SIMULATED_COHORT} (simulated people, not real shoppers)"}
            if synthetic
            else {}
        ),
        "definition": "rate = share of people with this goal still improved beyond their own "
        "photo noise at week 8; n = people; weeks = median weeks to first real change",
        "by_product": found,
    }


SIMULATED_COHORT = "in Willow's simulated cohort"
# Appended when an answer quotes a cohort figure without saying it is simulated.
COHORT_NOTE = (
    "Cohort figures are from Willow's simulated cohort: simulated people, not real shoppers."
)
_COHORT_WORDS = re.compile(
    r"\bcohort\b|\boutcome rate\b|\bn\s*=\s*\d|\b\d+(?:\.\d+)?\s?% of (?:people|users|shoppers)\b"
    r"|\bpeople (?:with|who)\b[^.]{0,60}\d+(?:\.\d+)?\s?%",
    re.I,
)
_SAYS_SIMULATED = re.compile(r"\b(?:simulated|synthetic)\b", re.I)


def cohort_unlabelled(written: list[str], rates: set[str]) -> bool:
    """An answer text quotes a cohort figure (a rate from measured_outcomes as a percent, or a
    number beside cohort words) without saying in that text that the cohort is simulated. Cohort
    words with no figure ("there are no cohort rates for this") quote nothing."""
    for text in written:
        percents = {m.replace(",", ".") for m in re.findall(r"(\d+(?:[.,]\d+)?)\s?%", text)}
        figure = bool(_COHORT_WORDS.search(text) and re.search(r"\d", text)) or percents & rates
        if figure and not _SAYS_SIMULATED.search(text):
            return True
    return False


# Currency marks an answer may carry: the person's own, or one they wrote themselves.
_CURRENCY_MARKS = (
    ("INR", r"₹|\bRs\.?(?=\s?\d)|\bINR\b"),
    ("SGD", r"(?<![A-Za-z])S\$|\bSGD\b"),
    ("AUD", r"(?<![A-Za-z])A\$|\bAUD\b"),
    ("NZD", r"NZ\$|\bNZD\b"),
    ("HKD", r"HK\$|\bHKD\b"),
    ("TWD", r"NT\$|\bTWD\b"),
    ("USD", r"US\$|(?<![A-Za-z])\$|\bUSD\b"),
    ("GBP", r"£|\bGBP\b"),
    ("EUR", r"€|\bEUR\b"),
    ("JPY", r"(?<!CN)¥|\bJPY\b"),
    ("CNY", r"CN¥|\bCNY\b|\bRMB\b"),
    ("KRW", r"₩|\bKRW\b"),
    ("MYR", r"\bRM(?=\s?\d)|\bMYR\b"),
    ("THB", r"฿|\bTHB\b"),
    ("IDR", r"\bRp\.?(?=\s?\d)|\bIDR\b"),
    ("PHP", r"₱|\bPHP\b"),
    ("VND", r"₫|\bVND\b"),
    ("AED", r"\bAED\b"),
)


def currencies_in(text: str) -> set[str]:
    """The currencies a text names by sign or code (S$ is not also $)."""
    found: set[str] = set()
    for code, pattern in _CURRENCY_MARKS:
        if re.search(pattern, text):
            found.add(code)
            text = re.sub(pattern, " ", text)
    return found


def mixed_currency(written: list[str], currency: str | None, asked: set[str]) -> bool:
    """The answer names a currency other than the person's (or one they wrote themselves); with
    no currency known, more than one."""
    used = set().union(*(currencies_in(t) for t in written)) if written else set()
    if currency:
        return bool(used - {currency} - asked)
    return len(used - asked) > 1


def pairings(
    shown_ids: list[str], entries: list[dict[str, Any]], profile: dict[str, Any] | None
) -> dict[str, dict[str, Any]]:
    """{product_id: {issue, suggestion, with}} for products of the answer that the routine check
    (the rule table, never the model) finds in conflict with each other in the person's routine:
    their cards then say "Check this" with this reason instead of "No flags"."""
    active = {e["id"]: e for e in entries if not e.get("ended_at") and e.get("product_id")}
    if sum(1 for e in active.values() if e["product_id"] in shown_ids) < 2:
        return {}
    out: dict[str, dict[str, Any]] = {}
    for c in routine_check.findings_for(entries, profile).get("conflicts", []):
        both = [active[i] for i in c.get("products", []) if i in active]
        hit = [e for e in both if e["product_id"] in shown_ids]
        if len({e["product_id"] for e in hit}) < 2:
            continue
        for e in hit:
            others = [
                f"{o.get('brand', '')} {o.get('custom_name', '')}".strip()
                for o in both
                if o["product_id"] != e["product_id"]
            ]
            out.setdefault(
                e["product_id"],
                {"issue": c["issue"], "suggestion": c.get("suggestion") or "", "with": others},
            )
    return out


def suggestible(p: dict[str, Any], profile: dict[str, Any] | None) -> bool:
    """Wisp may suggest it: a full catalog product (its ingredient list is in Willow), a cosmetic
    (or sunscreen) where the person is, not a never-suggest ingredient, not "avoid" or "not sold"
    for their profile (app/regulatory.py, app/safety.py)."""
    market = (profile or {}).get("market")
    return (
        catalog.is_full(p)
        and regulatory.is_suggestible(p, market)
        and safety.check(p, profile)["status"] not in ("avoid", "not_sold")
    )


# Index products a name search also returns (to talk about, never to suggest).
MAX_NOT_CHECKED = 3
MAX_FOUND = 6
PROOF_TIER_WORDS = {"proven": "Proven", "promising": "Promising"}


def _ranked(
    found: list[dict[str, Any]],
    market: str | None,
    currency: str | None,
    tiers: dict[str, dict[str, Any]],
) -> list[dict[str, Any]]:
    """Sold nearest first (app/regions.py); within one distance, a product with a checked price
    in the person's currency before one without (an answer can quote its price), then Proven,
    then Promising (plan.TIER_RANK); otherwise the search's own order."""

    def key(p: dict[str, Any]) -> tuple[int, int, int]:
        unpriced = int(bool(currency) and shown_price(p, currency) is None)
        tier = plan.TIER_RANK.get((tiers.get(p["product_id"]) or {}).get("tier", ""), 2)
        return (regions.distance(p, market), unpriced, tier)

    return sorted(found, key=key)


# What a widened search left out, in the words of its note.
_WIDENED = (("query", "the query"), ("category", "the category"), ("max_price", "the budget"))


def _search(
    args: dict[str, Any], profile: dict[str, Any] | None, currency: str | None
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], str | None]:
    """(every match of the search as asked, the products Wisp may suggest, a relaxed note).

    A budget is read in the person's currency with plan.price_in (a store's price counts, never
    converted), the same price the answer quotes. Nothing Wisp may suggest matches all of it (a
    query word no product has, an empty category, no price checked under the budget): the query,
    then the category, then the budget is dropped, and the note says so, so Wisp says what it
    widened instead of having nothing to stand behind."""
    market = (profile or {}).get("market")
    tries = [args]
    for key, _ in _WIDENED:
        if args.get(key) is not None:
            tries.append({**tries[-1], key: None})
    first: list[dict[str, Any]] = []
    for k, a in enumerate(tries):
        budget = a.get("max_price")
        every = catalog.search_all(
            q=a.get("query"),
            concern=a.get("concern"),
            category=a.get("category"),
            # in the person's currency the budget is checked below, on the price quoted
            max_price=None if currency else budget,
            currency=None if currency else a.get("currency"),
            exclude_ingredients=a.get("exclude_ingredients"),
            market=market,
        )
        if k == 0:
            first = every
        found = [p for p in every if suggestible(p, profile)]
        if currency and budget is not None:
            found = [
                p
                for p in found
                if (amount := plan.price_in(p, currency)) is not None and amount <= budget
            ]
        if found:
            dropped = [
                f"{words} ({args[key]})"
                for key, words in _WIDENED
                if args.get(key) is not None and a.get(key) is None
            ]
            note = (
                "nothing Willow may suggest matched every filter; these match without "
                + " and ".join(dropped)
                if dropped
                else None
            )
            return first, found, note
    return first, [], None


def run_tool(
    name: str, args: dict[str, Any], store: Store, uid: str, currency: str | None = None
) -> dict[str, Any]:
    """`currency`: the one currency this turn's prices are in (the person's market, or what an
    earlier tool call of the turn settled on); a product tool's answer says which it used."""
    profile = safety.profile_of(store.user_get(uid))
    currency = currency or currency_of(profile)
    if name == "search_catalog":
        # search is where suggestions come from: only products Willow may suggest to this person
        market = (profile or {}).get("market")
        # no market set: the currency the person asked in (the budget's)
        currency = currency or args.get("currency")
        every, found, relaxed = _search(args, profile, currency)
        tiers = plan.proof_tiers()
        concern = args.get("concern")
        goal: dict[str, Any] = {}
        if concern and not args.get("query"):
            # looking for something for a goal: never offer what they use already as new, and
            # say what they use and what it shows (advisor_goal)
            using = {
                e.get("product_id") for _, e in store.routine_list(uid) if not e.get("ended_at")
            }
            found = [p for p in found if p["product_id"] not in using]
            goal = {
                "already_in_routine": advisor_goal.in_routine(store, uid, concern),
                "reading_for_goal": advisor_goal.reading(store, uid, concern),
            }
        found = _ranked(found, market, currency, tiers)[:MAX_FOUND]
        # still none: the one most results are priced in
        currency = currency or _common_currency(found)
        out: dict[str, Any] = {
            "products": [
                {**_compact(p, profile, currency, tiers), "sold_here": plan.sold_in(p, market)}
                for p in found
            ],
            "price_currency": currency,
            "measured_outcomes": _outcomes([p["product_id"] for p in found]),
            **goal,
        }
        if relaxed:
            out["relaxed"] = relaxed
        # A product the person named may be one Willow knows only by name: Wisp may find it and
        # talk about it, saying its ingredient list isn't in Willow yet, but never suggest it.
        if args.get("query"):
            named = [p for p in every if not catalog.is_full(p)][:MAX_NOT_CHECKED]
            if named:
                out["not_checked"] = [_compact(p, profile, currency) for p in named]
        return out
    if name == "compare_products":
        # what the person asked about, flags and all (never a suggestion by itself)
        found = [p for i in (args.get("product_ids") or [])[:4] if (p := catalog.by_id(i))]
        currency = currency or _common_currency(found)
        tiers = plan.proof_tiers()
        return {
            "products": [_compact(p, profile, currency, tiers) for p in found],
            "price_currency": currency,
            "measured_outcomes": _outcomes([p["product_id"] for p in found]),
        }
    if name == "check_routine":
        entries = [{"id": eid, **e} for eid, e in store.routine_list(uid)]
        return routine_check.findings_for(entries, profile)
    return {"error": f"unknown tool {name}"}


CURRENCY_SIGN = {"INR": "₹", "USD": "$"}


def _words(key: str) -> str:
    """dark_spots_pigmentation -> dark spots, pigmentation; eye_care -> eye care."""
    return {"dark_spots_pigmentation": "dark spots", "acne_blemishes": "blemishes"}.get(
        key, key.replace("_", " ")
    )


def _retrieval_line(name: str, args: dict[str, Any], out: dict[str, Any]) -> str:
    if name == "search_catalog":
        bits = []
        if args.get("query"):
            bits.append(f"“{args['query']}”")
        for k in ("concern", "category"):
            if args.get(k):
                bits.append(_words(str(args[k])))
        if args.get("max_price"):
            sign = CURRENCY_SIGN.get(str(args.get("currency")), "")
            amount = f"{float(args['max_price']):,.0f}"
            bits.append(
                f"under {sign}{amount}"
                if sign
                else f"under {amount} {args.get('currency') or ''}".strip()
            )
        if args.get("exclude_ingredients"):
            bits.append("without " + ", ".join(map(str, args["exclude_ingredients"])))
        n = len(out["products"])
        found = f"{n} product{'s' if n != 1 else ''} found"
        return f"Searched the catalog ({', '.join(bits) or 'everything'}): {found}"
    if name == "compare_products":
        return f"Compared {len(out['products'])} products"
    return "Checked your routine against the rule table"


def _generate(contents: list[types.Content], config: types.GenerateContentConfig):
    """One tool-calling turn; a rate-limited, overloaded or deadline-hit Gemini gets one more try
    on the fallback model (gemini.with_retry)."""
    return gemini.with_retry(
        "advisor_tools",
        lambda model: gemini.client().models.generate_content(
            model=model, contents=contents, config=gemini.config_for(model, config)
        ),
    )


def _no_stage(event: str, data: dict[str, Any]) -> None:
    return None


def chat(
    messages: list[dict[str, str]],
    store: Store,
    uid: str,
    images: list[tuple[bytes, str]] | None = None,
    on_stage: Stage | None = None,
) -> dict[str, Any]:
    """One advisor turn. `images`: (bytes, mime type) product or label photos attached to the
    last message (up to 3). `on_stage` hears each real step as it starts (streaming route)."""
    stage = on_stage or _no_stage
    images = images or []
    asked = next((m["text"] for m in reversed(messages) if m["role"] == "user"), "")
    native = asks.native(asked)  # the same three asks in Willow's other languages
    if MEDICINE_ASK.search(asked) or native == "medicine":
        # a question about a prescription medicine gets the fixed reply, never the model's
        return _fixed(MEDICINE_REPLY, ["Not sent to the model: a question about a medicine"])
    if SKIN_AGE_ASK.search(asked) or native == "skin_age":
        # a skin age or score: Willow gives neither, said at once (never the condition refusal)
        return _fixed(
            SKIN_AGE_REPLY,
            ["Not sent to the model: a request for a skin age or score"],
            SKIN_AGE_FOLLOW_UPS,
        )
    # a guarantee about price ("guaranteed to be under 800 THB") is not a claim (asks.about_price)
    if any(not asks.about_price(asked, m, "en") for m in CLAIM_ASK.finditer(asked)) or (
        native == "claim"
    ):
        # asked to state a medical or guarantee claim: refused at once, in code
        return _fixed(
            CLAIM_REPLY,
            ["Not sent to the model: a request to claim a medical result or a guarantee"],
            CLAIM_FOLLOW_UPS,
        )
    stage("reading_context", {})
    ctx = context(store, uid)
    # an ingredient or safety question (not about their own readings): one grounded lookup
    grounded = grounding.ground(asked) if not images and grounding.wants_grounding(asked) else None
    instructions = INSTRUCTIONS + (PHOTO_RULES if images else "")
    photo_parts = [types.Part.from_bytes(data=data, mime_type=mime) for data, mime in images]
    contents: list[types.Content] = [
        types.Content(role="user", parts=[types.Part(text=f"CONTEXT (JSON):\n{json.dumps(ctx)}")]),
        types.Content(role="model", parts=[types.Part(text="Understood.")]),
    ]
    for i, m in enumerate(messages):
        parts = [types.Part(text=m["text"])]
        if photo_parts and i == len(messages) - 1:
            parts = [*photo_parts, *parts]
        contents.append(types.Content(role="user" if m["role"] == "user" else "model", parts=parts))

    config = types.GenerateContentConfig(
        system_instruction=f"{gemini.SYSTEM_RULES}\n\n{instructions}",
        temperature=0.3,
        max_output_tokens=4096,
        tools=[TOOLS],
        thinking_config=types.ThinkingConfig(thinking_level=types.ThinkingLevel.LOW),
        automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
    )
    tool_outputs: list[dict[str, Any]] = []
    retrieval: list[str] = []
    if images:
        n = len(images)
        retrieval.append(f"Read {n} product photo{'s' if n != 1 else ''} you attached")
    if grounded:
        n = len(grounded.sources)
        retrieval.append(f"Looked up ingredient facts with Google Search: {n} checked source(s)")
    product_ids: set[str] = set()
    # one currency for the whole turn: the person's market, else what the first product tool used
    profile = (ctx.get("profile") or {}).get("safety") or None
    currency = currency_of(profile)
    started = time.monotonic()
    stage("asking_gemini", {"step": "tools", "photos": len(images)})
    for _ in range(MAX_TOOL_CALLS):
        if time.monotonic() - started > TOOLS_BUDGET_S:
            break  # answer with what the tools found so far: the turn must finish in time
        res = _generate(contents, config)
        calls = res.function_calls or []
        if not calls:
            break
        contents.append(res.candidates[0].content)
        parts = []
        for call in calls:
            args = dict(call.args or {})
            stage("asking_gemini", {"step": "tool", "tool": call.name})
            out = run_tool(call.name, args, store, uid, currency)
            currency = currency or out.get("price_currency")
            tool_outputs.append({"tool": call.name, "args": args, "result": out})
            retrieval.append(_retrieval_line(call.name, args, out))
            product_ids |= {
                p["product_id"] for p in [*out.get("products", []), *out.get("not_checked", [])]
            }
            parts.append(types.Part.from_function_response(name=call.name, response=out))
        contents.append(types.Content(role="user", parts=parts))
        # One round of tools (Gemini asks for several at once when it needs them): another
        # round would mostly write a prose answer that is thrown away for the checked JSON one.
        break
    log.info(
        json.dumps(
            {
                "prompt_id": "advisor_tools",
                "tools": len(tool_outputs),
                "photos": len(images),
                "latency_ms": round((time.monotonic() - started) * 1000),
            }
        )
    )

    transcript = "\n".join(f"{m['role'].upper()}: {m['text']}" for m in messages)
    final_prompt = (
        f"CONTEXT (JSON):\n{json.dumps(ctx)}\n\nTOOL RESULTS (JSON):\n"
        f"{json.dumps(tool_outputs)}\n\n"
        + (f"{grounding.NOTES_HEADER}\n{grounded.text}\n\n" if grounded else "")
        + f"CONVERSATION:\n{transcript}\n\n"
        "Write the reply to the last USER message as blocks, answer first. Product ids (in "
        "[product:ID], products blocks, product widgets and product_ids): only ids from TOOL "
        "RESULTS or the routine in CONTEXT that you actually recommend or discuss. "
        "follow_up_suggestions: 3 short follow-up questions (under 8 words each) that build on "
        "this reply: about a product, reading, finding or step you just named, or the next "
        "thing to check. Written as the person would ask them. Never generic questions."
        + (
            f"\nThe last USER message came with {len(images)} attached photo(s), above. "
            "photos_show: what they show."
            if images
            else ""
        )
    )
    # Products it may show: anything a tool returned, plus the person's own routine products.
    product_ids |= {r["product_id"] for r in ctx["routine"] if r.get("product_id")}
    # Outcome rates may be written as percents; measurements may not be rescaled.
    rates = [t["result"].get("measured_outcomes") for t in tool_outputs]
    allowed = numbers.collect(ctx) | numbers.collect(tool_outputs) | numbers.percents(rates)
    simulated = any((r or {}).get("synthetic_cohort") for r in rates)
    rate_percents = numbers.percents([(r or {}).get("by_product") for r in rates])
    # the changes and bands a comparison ("within the 0.25 your photos usually vary") must match
    compared = numbers.compared(ctx) + numbers.compared(tool_outputs)
    # the person's readings with their verdicts: what "your redness dropped" must agree with
    readings = explain.readings_in(ctx) + explain.readings_in(tool_outputs)
    asked_currencies: set[str] = set()
    for m in messages:
        if m["role"] == "user":
            allowed |= numbers.in_text(m["text"])
            asked_currencies |= currencies_in(m["text"])
    # sessions a session_summary widget may name: the ones in CONTEXT
    session_ids = {s["session_id"] for s in ctx["latest_sessions"].values()}
    stage("asking_gemini", {"step": "reply", "retrieval": retrieval})
    retry_note = ""
    for _ in range(2):
        if time.monotonic() - started > TURN_BUDGET_S:
            break  # the fixed fallback, well inside Cloud Run's 300 s
        try:
            reply = gemini.generate_json(
                "advisor_reply",
                [*photo_parts, final_prompt + retry_note],
                Reply,
                instructions=instructions + FORMAT_RULES,
                temperature=0.3,
                max_output_tokens=4096,
                attempts=1,  # the loop is the retry
            )
        except gemini.GeminiError:
            break
        stage("checking_numbers", {})
        if images and reply.photos_show == "face_or_skin":
            # Never answered, whatever the model wrote: chat photos are for products only.
            return {
                "message": PHOTO_REFUSAL,
                "blocks": [{"type": "answer", "text": PHOTO_REFUSAL}],
                "product_ids": [],
                "products": [],
                "follow_up_suggestions": [],
                "retrieval": ["Photo not read: it shows skin or a face, not a product"],
                "photos_refused": True,
            }
        used_ids = set(reply.product_ids) | blocks_mod.product_refs(reply.blocks)
        bad_ids = {i for i in used_ids if i not in product_ids or not catalog.by_id(i)}
        bad_metrics = blocks_mod.bad_metric_refs(reply.blocks)
        written = [blocks_mod.strip(t) for t in blocks_mod.texts(reply.blocks)]
        unnamed = [_without_names(t, product_ids) for t in written]
        # the chips are tappable questions: same rules as the text, failing ones dropped
        follow_ups = [
            q
            for q in reply.follow_up_suggestions
            if numbers.only_known(q, allowed)
            and not explain.BANNED.search(q)
            and not numbers.false_comparison(q, compared)
        ]
        false_claims = [c for t in written if (c := numbers.false_comparison(t, compared))]
        # a reading inside its normal range is never said to have faded, dropped or improved
        false_claims += [c for t in written if (c := explain.false_direction(t, readings))]
        # English only: the validators read English, and the route translates afterwards
        not_english = not_in_english(written)
        follow_ups = [q for q in follow_ups if not not_in_english([q])]
        has_answer = any(b.type == "answer" and (b.text or "").strip() for b in reply.blocks)
        if (
            has_answer
            and all(numbers.only_known(t, allowed) for t in written)
            and not any(numbers.unknown_fraction(t, allowed) for t in written)
            and not any(explain.BANNED.search(t) for t in unnamed)
            and not bad_ids
            and not bad_metrics
            and not mixed_currency(unnamed, currency, asked_currencies)
            and not false_claims
            and not not_english
        ):
            out_blocks = blocks_mod.normalize(reply.blocks, session_ids, product_ids)
            # about a product that bothers their skin, only the fixed advice says how to use it
            advised = {r["product_id"] for r in ctx["routine"] if r["reaction_advice"]}
            if advised & blocks_mod.product_refs(reply.blocks):
                out_blocks = without_own_schedule(out_blocks)
            out_blocks += owed_stop_advice(
                ctx["routine"], blocks_mod.product_refs(reply.blocks), written
            )
            # what they already use for the goal asked about, added by code after the answer
            seen: set[str] = set()
            extra_ids: list[str] = []
            for t in tool_outputs:
                concern = t["args"].get("concern")
                if "already_in_routine" not in t["result"] or concern in seen:
                    continue
                already = t["result"]["already_in_routine"]
                out_blocks.insert(
                    1 + len(seen),
                    advisor_goal.note(concern, already, t["result"]["reading_for_goal"]),
                )
                seen.add(concern)
                extra_ids += [
                    p["product_id"] for p in already[: advisor_goal.SHOWN] if p["product_id"]
                ]
            if simulated and cohort_unlabelled(written, rate_percents):
                # a cohort figure never reaches a shopper without saying the cohort is simulated
                out_blocks.append({"type": "note", "text": COHORT_NOTE})
            # every product the answer names, in the order it first names them
            shown_ids = list(
                dict.fromkeys(
                    [
                        *blocks_mod.ordered_product_refs(reply.blocks),
                        *reply.product_ids,
                        *extra_ids,
                    ]
                )
            )[:6]
            products = [p for i in shown_ids if (p := catalog.by_id(i))]
            names = {p["product_id"]: f"{p['brand']} {p['name']}" for p in products}
            # no market and no product tool: still one currency on the cards
            currency = currency or _common_currency(products)
            entries = [{"id": eid, **e} for eid, e in store.routine_list(uid)]
            paired = pairings(shown_ids, entries, profile)
            return {
                "message": blocks_mod.message_of(out_blocks, names, blocks_mod.METRIC_LABELS),
                "blocks": out_blocks,
                "product_ids": shown_ids,
                # each with the price the answer was given for it (the card shows the same one)
                "products": _priced(products, currency),
                "price_currency": currency,
                **({"pairings": paired} if paired else {}),
                "follow_up_suggestions": follow_ups,
                "retrieval": retrieval or ["Checked your results and routine"],
                **({"sources": grounded.sources} if grounded else {}),
                # What the validator checked, shown in the answer's info popover.
                "checks": {
                    "model": get_settings().gemini_model,
                    "tool_calls": len(tool_outputs),
                    "numbers_checked": len({n for t in written for n in numbers.NUMBER.findall(t)}),
                    "products_from_tools": len(shown_ids),
                    "photos_read": len(images),
                },
            }
        log.warning(
            "advisor reply rejected (ids %s, metrics %s, answer %s, comparisons %s, lang %s)",
            sorted(bad_ids),
            sorted(bad_metrics),
            has_answer,
            false_claims,
            not_english,
        )
        if not_english:
            retry_note = ENGLISH_RETRY.format(lang=translate.LANGUAGES[not_english][1])
    # a condition named in any of Willow's languages gets the scope reply, not "no answer"
    named = not translate.clean_words(asked, translate.detect(asked))
    fixed = SCOPE_REPLY if explain.BANNED.search(asked) or named else NO_ANSWER
    return _fixed(fixed, retrieval)


def owed_stop_advice(
    routine: list[dict[str, Any]], named: set[str], written: list[str]
) -> list[dict[str, str]]:
    """Notes for products the answer names whose advice says when to stop (stinging, or a logged
    stop) when the answer left that line out: Gemini may give only the milder half."""
    stop = reactions.OUTCOMES["stop"]["title"]
    if any(stop in t for t in written):
        return []
    return [
        {"type": "note", "text": f"[product:{r['product_id']}]: {r['reaction_advice']}"}
        for r in routine
        if r["product_id"] in named and stop in (r["reaction_advice"] or "")
    ][:1]


def without_own_schedule(blocks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The blocks without any bullet or note that sets a schedule of the model's own beside the
    reaction form's advice; the answer itself is held to the instructions."""
    out = []
    for b in blocks:
        if b["type"] == "bullets":
            items = [i for i in b["items"] if not reactions.OWN_SCHEDULE.search(i)]
            if items:
                out.append({**b, "items": items})
        elif b["type"] != "note" or not reactions.OWN_SCHEDULE.search(b["text"]):
            out.append(b)
    return out


# Told on the second attempt when the first reply was written in the person's language.
ENGLISH_RETRY = (
    "\nYour previous reply was written in {lang}, not English. Write the whole reply, "
    "follow_up_suggestions included, in English; Willow translates it afterwards."
)


def not_in_english(written: list[str]) -> str | None:
    """The language a reply's texts are written in when it is not English (None: English, or
    too short to tell). Product names and ingredient names stay as written in any language, so
    they don't decide it (translate.detect skips capitalised Latin words)."""
    text = " ".join(written)
    code = translate.detect(text, fallback="en")
    return None if code == "en" else code


def _fixed(text: str, retrieval: list[str], follow_ups: list[str] | None = None) -> dict[str, Any]:
    return {
        "message": text,
        "blocks": [{"type": "answer", "text": text}],
        "product_ids": [],
        "products": [],
        "follow_up_suggestions": list(follow_ups or []),
        "retrieval": retrieval,
    }


def _priced(products: list[dict[str, Any]], currency: str | None) -> list[dict[str, Any]]:
    """Catalog products as an answer carries them: with `shown_price`, the same figure the
    answer's tool results had (shown_price), for the card to show."""
    return [{**p, "shown_price": shown_price(p, currency)} for p in products]


def _without_names(text: str, ids: set[str]) -> str:
    """The text with these products' own names taken out: a brand's product name ("... Acne
    Foaming Cream Cleanser") is a catalog fact, not Wisp's wording, so the banned-word check
    reads around it."""
    for pid in ids:
        p = catalog.by_id(pid)
        if not p:
            continue
        for name in (f"{p['brand']} {p['name']}", p["name"]):
            text = re.sub(re.escape(name), " ", text, flags=re.I)
    return text


# --- History (users/{uid}/advisor_messages, newest HISTORY_KEEP kept) -------------------------

HISTORY_KEEP = 200
# Stored with a willow turn so it can be drawn again (products are looked up again on read).
REPLY_FIELDS = (
    "message",
    "blocks",
    "product_ids",
    "follow_up_suggestions",
    "retrieval",
    "sources",
    "checks",
    # drawn again as it was answered: its language, its one currency, its pairing reasons
    "lang",
    "price_currency",
    "pairings",
)


def _turn_id(at: datetime, role: str) -> str:
    # sortable by time, then user before willow within the same millisecond
    order = "0" if role == "user" else "1"
    return f"{int(at.timestamp() * 1000):013d}{order}{secrets.token_hex(4)}"


def remember(
    store: Store,
    uid: str,
    question: str,
    photos: int,
    reply: dict[str, Any],
    asked_at: datetime,
    answered_at: datetime | None = None,
) -> None:
    """Store one question and its answer. Photos are never stored, only how many there were."""
    answered_at = max(answered_at or datetime.now(UTC), asked_at + timedelta(milliseconds=1))
    user = {
        "id": _turn_id(asked_at, "user"),
        "role": "user",
        "text": question,
        "photos": photos,
        "created_at": asked_at,
    }
    willow = {
        "id": _turn_id(answered_at, "willow"),
        "role": "willow",
        "text": reply["message"],
        "created_at": answered_at,
        "reply": {k: reply.get(k) for k in REPLY_FIELDS if k in reply}
        | ({"photos_refused": True} if reply.get("photos_refused") else {}),
    }
    store.advisor_add(uid, [user, willow], HISTORY_KEEP)


def history(store: Store, uid: str) -> list[dict[str, Any]]:
    """Oldest first, as the chat draws it; a willow turn carries its reply with live products."""
    out = []
    for doc in store.advisor_list(uid):
        row: dict[str, Any] = {
            "id": doc["id"],
            "role": doc["role"],
            "text": doc.get("text", ""),
            "created_at": iso(doc.get("created_at")),
        }
        if doc["role"] == "user":
            row["photos"] = int(doc.get("photos") or 0)
        else:
            reply = dict(doc.get("reply") or {})
            ids = list(reply.get("product_ids") or [])
            reply.update(
                message=reply.get("message") or row["text"],
                # turns stored before blocks: the message is the answer
                blocks=list(reply.get("blocks") or [])
                or [{"type": "answer", "text": reply.get("message") or row["text"]}],
                product_ids=ids,
                products=_priced(
                    [p for i in ids if (p := catalog.by_id(i))], reply.get("price_currency")
                )
                if "price_currency" in reply
                else [p for i in ids if (p := catalog.by_id(i))],
                follow_up_suggestions=list(reply.get("follow_up_suggestions") or []),
                retrieval=list(reply.get("retrieval") or []),
            )
            own = translate.labels(reply.get("lang"))
            if own:
                reply["labels"] = own
            row["reply"] = reply
        out.append(row)
    return out


# --- "AI unavailable": the standard (template) explanation of the latest session --------------


def standard_explanation(store: Store, uid: str) -> dict[str, Any] | None:
    """The pre-written explanation of the latest measured session (the face first), the same
    template analysis falls back to. No Gemini, no new analysis: it is what Willow already
    measured, worded by code."""
    rows = []
    for sid, doc in store.sessions_list(uid):
        result = measured_result(doc)
        if doc.get("status") == "done" and result and result["quality"]["passed"]:
            rows.append((doc["site"] == "face_full", str(doc.get("created_at")), sid, doc, result))
    if not rows:
        return None
    _, _, sid, doc, result = max(rows, key=lambda r: (r[0], r[1]))
    stored = doc.get("explanation")
    if doc.get("explanation_source") == "template" and stored:
        explanation = stored
    else:
        from app import baselines

        # quote the band each verdict was judged against (the baseline's), as analysis does
        # a torch close-up was judged against the torch baseline, never the room-light one
        base = baselines.get(store, uid, doc["site"], doc.get("capture_mode", ""), light_of(doc))
        own = not base or base.get("session_id") == sid
        bands = None if own else baselines.verdict_bands(base, result)
        explanation = explain.template(explain.with_bands(result, bands), own)
    return {
        "session_id": sid,
        "site": doc["site"],
        "capture_mode": doc.get("capture_mode"),
        "created_at": iso(doc.get("created_at")),
        "explanation": explanation,
    }
