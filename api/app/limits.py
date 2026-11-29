"""Daily usage caps (docs/GEMINI_SPEC.md "Cost and quota guardrails").

Each paid action counts per person and across everyone. Guest accounts are free to create, so
the per-person cap alone would not bound cost; the global cap does. Counters live in Firestore
under users/{uid}/usage/{day} (the global one under the pseudo-user "_global").

Caps can be raised for an event without a code change (infra/README.md "Finale caps"):
DEMO_WISP_DAILY_CAP sets the shared demo Wisp count, and DAILY_CAP_<ACTION> ("40" or "40/5000")
sets an action's per-person cap and, after a slash, everyone's. Read on every call, so a new
Cloud Run revision with the variable set is all it takes; a value that is not a positive whole
number is ignored (the cap in CAPS stands).
"""

import logging
import os
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException

from app.store import Store

log = logging.getLogger("willow.limits")

GLOBAL_UID = "_global"

# action: (per person, everyone)
CAPS: dict[str, tuple[int, int]] = {
    "advisor": (20, 3000),
    # Wisp on the public demo journey: every judge asks as the demo account, so one shared count.
    "demo_advisor": (300, 3000),
    "retailer_ask": (20, 1500),
    "proof_claims": (30, 1500),  # Willow Proof claim drafts (app/proof_ai.py)
    "label_scan": (30, 1500),
    "shelf_scan": (10, 800),  # Snap your shelf: one photo, many packs (app/shelf_scan.py)
    "analyze": (60, 2000),
    "metric_story": (60, 3000),  # one Gemini call per new story; past it, the facts version
    "sample_runs": (12, 600),
    "routine_check": (100, 5000),  # re-run on every routine change; past it, rules only
    "routine_fix": (50, 5000),  # proposals for a flagged pair (app/routine_fix.py); past it, none
    "note_tags": (30, 3000),  # a routine note read into tags (app/note_tags.py); past it, untagged
    "trial_plan": (10, 2000),  # a split-face trial protocol (app/trial.py); past it, the template
    # Proof-gated promotion (app/campaigns.py): Firestore writes, not paid calls; bounded anyway.
    "campaign_create": (20, 2000),
    "shelf_upload": (20, 2000),  # Shelf vs results stock files (app/shelf.py)
    "sponsored_event": (60, 100000),  # a person counts once a day per campaign and kind
    "product_request": (10, 2000),  # requests for products the catalog lacks (Firestore + photo)
    # Talking to Wisp (app/live.py): one count per voice session, each up to live.MAX_S long
    "voice_live": (20, 1500),
    "demo_voice_live": (200, 1500),  # the public demo journey: one shared count, like its Wisp
    "changes_read": (
        30,
        3000,
    ),  # "Anything else?" read into tags (app/changes_ai.py); past it, words
    # Why did it change? (app/hypotheses.py): one proposal per check-in and reading, then kept;
    # past it, the rule proposes and the same statistics run
    "why_changed": (30, 3000),
    "demo_why_changed": (200, 2000),  # the public demo journey: one shared count
    # Judge stop 06, free text (app/guard_try.py): one Gemini call per try, counted per caller
    # address (a hash, key "ip:...") and for everyone, a day at a time.
    "demo_guard_try": (10, 400),
}

# {n} is the per-person cap in force (an override included).
MESSAGES = {
    "advisor": "That is {n} questions for today.",
    "demo_advisor": "The demo's questions for today are used up. Your own account has its own.",
    "retailer_ask": "That is {n} questions for today.",
    "campaign_create": "That is {n} new campaigns for today.",
    "proof_claims": "That is {n} sets of claim drafts for today.",
    "product_request": "That is {n} product requests for today.",
    "shelf_scan": "That is {n} shelf photos for today. You can still add products by search.",
    "voice_live": "That is {n} voice chats for today. You can still type to Wisp.",
    "demo_guard_try": "That is {n} tries for today. The two example lines still work.",
    "demo_voice_live": "The demo's voice chats for today are used up. You can still type to Wisp.",
}

DEMO_WISP_ENV = "DEMO_WISP_DAILY_CAP"


def _positive(raw: str) -> int | None:
    raw = raw.strip()
    return int(raw) if raw.isdigit() and int(raw) > 0 else None


def cap(action: str) -> tuple[int, int]:
    """(per person, everyone) for today: CAPS, unless the environment sets it. An override that
    names no everyone cap lifts everyone's to at least the new per-person cap, so raising one
    person's (the shared demo count) is not cut short by the old total."""
    per_person, everyone = CAPS[action]
    env = DEMO_WISP_ENV if action == "demo_advisor" else f"DAILY_CAP_{action.upper()}"
    raw = os.environ.get(env, "")
    if not raw:
        return per_person, everyone
    head, slash, tail = raw.partition("/")
    p, e = _positive(head), _positive(tail) if slash else None
    if p is None or (slash and e is None):
        log.warning("ignoring cap override %s=%r", env, raw)
        return per_person, everyone
    return p, e or max(everyone, p)


def take(store: Store, uid: str, action: str) -> int:
    """Count one use; raise 429 when either cap is passed. Returns this person's count today."""
    per_person, everyone = cap(action)
    day = datetime.now(UTC).date().isoformat()
    used = store.usage_incr(uid, day, action)
    if used > per_person:
        raise HTTPException(
            429,
            {
                "code": "daily_limit",
                "message": MESSAGES.get(action, "That is enough for today.").format(n=per_person),
            },
        )
    if store.usage_incr(GLOBAL_UID, day, action) > everyone:
        # Everyone's cap: this attempt did not happen, so the person's own count goes back.
        store.usage_incr(uid, day, action, -1)
        store.usage_incr(GLOBAL_UID, day, action, -1)
        raise HTTPException(
            429,
            {"code": "busy", "message": "Willow is very busy today. Please try again tomorrow."},
        )
    return used


def refund(store: Store, uid: str, action: str) -> None:
    """Give a use back when the action failed on our side (engine down, Gemini unavailable)."""
    day = datetime.now(UTC).date().isoformat()
    store.usage_incr(uid, day, action, -1)
    store.usage_incr(GLOBAL_UID, day, action, -1)


# What GET /v1/me/usage reports (the paid actions a person sees a count for).
SHOWN = ("advisor", "routine_check", "label_scan", "retailer_ask")


def usage(store: Store, uid: str, now: datetime | None = None) -> dict[str, dict[str, object]]:
    """Today's (UTC) count per shown action, read without counting anything. An attempt refused
    past the cap stays counted, so `used` is clamped to the cap."""
    now = now or datetime.now(UTC)
    day = now.date()
    counts = store.usage_get(uid, day.isoformat())
    resets = datetime(day.year, day.month, day.day, tzinfo=UTC) + timedelta(days=1)
    out: dict[str, dict[str, object]] = {}
    for action in SHOWN:
        per_person = cap(action)[0]
        raw = max(0, int(counts.get(action) or 0))
        out[action] = {
            "used": min(raw, per_person),
            "cap": per_person,
            "remaining": max(0, per_person - raw),
            "resets_at": resets.isoformat().replace("+00:00", "Z"),
        }
    return out
