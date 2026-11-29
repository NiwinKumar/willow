"""Proof's watchlist (Nov 29): the proactive pattern of app/proactive.py for a brand or retailer.

Code lists what changed or waits (CANDIDATES): a Proven product with no campaign running from this
account, a campaign whose holdout comparison has just matured (first seen in the last week), and a
product whose tier changed since the day before. Gemini (prompt_id `proactive_watchlist`,
structured output, no tools) picks 0-3 and writes one line each (at most 100 characters); code keeps
a pick only when its (kind, ref) is a candidate and the line passes the number, wording and
glossary checks. Without Gemini the top candidates by fixed priority appear with fixed lines.

Kept on users/{uid}.watchlist[scope] (scope: a brand's name, or `retailer`): the tier snapshot
(the day's baseline and the latest), when each campaign result was first seen, and the answer with
its fingerprint and expiry. Proof Home shows the items as decision cards in Needs you.
"""

from __future__ import annotations

import copy
import hashlib
import json
import logging
import re
import threading
import time
from datetime import date, datetime, timedelta
from typing import Any, Literal

from pydantic import BaseModel, Field

from app import autopilot, campaigns, catalog, gemini, glossary, numbers
from app.explain import BANNED
from app.proactive import ID_LIKE, LINE_MAX, _aware, key_of
from app.proof_ai import OVERCLAIM
from app.store import Doc, Store

log = logging.getLogger("willow.watchlist")

PROMPT_ID = "proactive_watchlist"
Kind = Literal["result_matured", "tier_changed", "proven_no_campaign"]
PRIORITY = {"result_matured": 90, "tier_changed": 80, "proven_no_campaign": 70}
MAX_ITEMS = 3
PER_KIND = 4  # candidates per kind given to Gemini (the most people first)
NEW_FOR_DAYS = 7
KEEP_H = 20
RETRY_H = 1
WARM_BRAND = "The Ordinary"  # the finals' demo brand (its org is one of the catalog's)
TIER_WORD = {
    "proven": "Proven",
    "promising": "Promising",
    "unclear": "Unclear",
    "too_few": "Too few",
}

INSTRUCTIONS = """You are the watchlist inside Proof by Willow, a retail analytics product for
skincare. Code has listed what changed or waits for this brand or retailer (CANDIDATES), each with
its kind, ref and facts. Pick the 0-3 most worth their attention today, most useful first, and write
one line for each.

Rules:
- Only kinds and refs exactly as listed. Picking none is fine.
- "line": one plain sentence of at most 100 characters naming the product. Numbers only as they
  appear in the facts. Observational, cosmetic wording: never "clinically", "proven to", "cures",
  condition names, skin tone or lightness. British spelling."""


class Pick(BaseModel):
    kind: Kind
    ref: str = Field(max_length=64)
    line: str = Field(max_length=200)


class Picks(BaseModel):
    actions: list[Pick] = Field(default_factory=list, max_length=MAX_ITEMS)


def _name(pid: str) -> tuple[str, str]:
    p = catalog.by_id(pid) or {}
    return p.get("name") or pid, p.get("brand") or ""


def _pts(x: float | None) -> str:
    return "n/a" if x is None else f"{round(x * 100):+d} pts"


def candidates(
    products: list[dict], owned: list[tuple[str, Doc]], kept: Doc, brand: str | None, today: date
) -> tuple[list[dict], dict[str, Any]]:
    """(candidates, the snapshot to keep). `products`: autopilot signals' products; `owned`: this
    account's campaigns as (id, view); `kept`: the scope's stored watchlist."""
    scope = [p for p in products if not brand or _name(p["product_id"])[1] == brand]
    tiers = {
        p["product_id"]: p.get("tier") for p in scope if p.get("tier") not in (None, "too_few")
    }
    new_day = kept.get("day") != today.isoformat()
    # JSON strings: a Firestore merge would keep a product that left a map (a merge never deletes)
    raw = kept.get("tiers_now") if new_day else kept.get("tiers_base")
    base = json.loads(raw) if raw else None
    first_seen = dict(kept.get("results_first_seen") or {})
    out: list[dict] = []

    for cid, c in owned:
        inc = (c.get("stats") or {}).get("incrementality")
        # a sample campaign's result is simulated history for the demo pages, never news
        if c.get("sample") or not inc or inc.get("lift") is None:
            continue
        seen = first_seen.setdefault(cid, today.isoformat())
        if (today - result_day(c, seen)).days < NEW_FOR_DAYS:
            name, _ = _name(c["product_id"])
            out.append(
                {
                    "kind": "result_matured",
                    "ref": cid,
                    "product_id": c["product_id"],
                    "name": name,
                    "people": inc["exposed"]["n"] + inc["holdout"]["n"],
                    "facts": f"campaign for {name}: holdout result in, lift "
                    f"{_pts(inc['lift'])} (95% interval {_pts(inc['lift_lo'])} to "
                    f"{_pts(inc['lift_hi'])})",
                }
            )

    if base is not None:
        changed = [
            p
            for p in scope
            if (base.get(p["product_id"]) or "too_few") != (p.get("tier") or "too_few")
        ]
        changed.sort(key=lambda p: -(p.get("n") or 0))
        for p in changed[:PER_KIND]:
            name, _ = _name(p["product_id"])
            was = TIER_WORD.get(base.get(p["product_id"]) or "too_few", "Too few")
            now = TIER_WORD.get(p.get("tier") or "too_few", "Too few")
            out.append(
                {
                    "kind": "tier_changed",
                    "ref": p["product_id"],
                    "product_id": p["product_id"],
                    "name": name,
                    "people": p.get("n") or 0,
                    "facts": f"{name} moved from {was} to {now}, n={p.get('n')}",
                }
            )

    running = {c["product_id"] for _, c in owned if c.get("status") in ("active", "paused")}
    proven = [p for p in scope if autopilot._proven(p) and p["product_id"] not in running]
    proven.sort(key=lambda p: -(p.get("n") or 0))
    for p in proven[:PER_KIND]:
        name, _ = _name(p["product_id"])
        out.append(
            {
                "kind": "proven_no_campaign",
                "ref": p["product_id"],
                "product_id": p["product_id"],
                "name": name,
                "people": p.get("n") or 0,
                "facts": f"{name} is Proven (lift {_pts(p.get('lift'))}, n={p.get('n')}) "
                f"and has no campaign running",
            }
        )

    snapshot = {
        "day": today.isoformat(),
        "brand": brand,
        "tiers_base": json.dumps(base if base is not None else tiers, sort_keys=True),
        "tiers_now": json.dumps(tiers, sort_keys=True),
        "results_first_seen": first_seen,
    }
    return out, snapshot


def result_day(c: dict, first_seen: str) -> date:
    """When a campaign's result came in: an ended campaign's is final on its end day (so a first
    build never reports results that ended long ago as new); a running one's when first seen."""
    seen = date.fromisoformat(first_seen)
    end = _aware(c.get("ends_at")) if c.get("status") == "ended" else None
    return min(end.date(), seen) if end else seen


def rule_line(c: dict) -> str:
    name = c["name"] if len(c["name"]) <= 48 else "A product"
    return {
        "result_matured": f"The campaign result for {name} is in: see the lift over the holdout.",
        "tier_changed": f"{name} changed tier since yesterday: check its evidence.",
        "proven_no_campaign": f"{name} is Proven and has no campaign running.",
    }[c["kind"]]


def prompt_of(cands: list[dict]) -> str:
    rows = [{"kind": c["kind"], "ref": c["ref"], "facts": c["facts"]} for c in cands]
    return f"CANDIDATES:\n{json.dumps(rows, indent=1)}"


def check_line(line: str, allowed: set[str], names: list[str]) -> str | None:
    line = glossary.normalise(" ".join(line.split()))
    if not line or len(line) > LINE_MAX or glossary.find_banned(line):
        return None
    if not numbers.only_known(line, allowed) or ID_LIKE.search(line):
        return None
    named = {w.lower() for n in names for w in re.findall(r"[A-Za-z]+", n)}
    words = re.sub(r"[A-Za-z]+", lambda m: "" if m[0].lower() in named else m[0], line)
    if BANNED.search(words) or OVERCLAIM.search(words):
        return None
    return line


def validate(out: Picks, cands: list[dict]) -> list[dict]:
    by_key = {key_of(c["kind"], c["ref"]): c for c in cands}
    allowed = numbers.in_text(prompt_of(cands))
    names = [c["name"] for c in cands]
    kept: list[dict] = []
    for p in out.actions:
        k = key_of(p.kind, p.ref)
        if k not in by_key or any(a["key"] == k for a in kept):
            continue
        line = check_line(p.line, allowed, names)
        if line:
            kept.append(_item(by_key[k], line))
    return kept


def _item(c: dict, line: str) -> dict:
    name, brand = _name(c["product_id"])
    p = catalog.by_id(c["product_id"]) or {}
    return {
        "key": key_of(c["kind"], c["ref"]),
        "kind": c["kind"],
        "ref": c["ref"],
        "line": line,
        "people": c["people"],
        "product": {
            "id": c["product_id"],
            "name": name,
            "brand": brand,
            "image_url": p.get("image_url"),
            "category": p.get("category") or "",
        },
    }


def rules(cands: list[dict]) -> list[dict]:
    ranked = sorted(cands, key=lambda c: (-PRIORITY[c["kind"]], -c["people"]))
    return [_item(c, rule_line(c)) for c in ranked[:MAX_ITEMS]]


# Answers by prompt, shared by every account in this instance: members of the same demo org get the
# same candidates (warm() builds them at startup), so Proof Home never waits for Gemini for them.
_answers: dict[str, tuple[float, list[dict]]] = {}
_lock = threading.Lock()


def clear() -> None:
    with _lock:
        _answers.clear()


def ask_gemini(cands: list[dict]) -> list[dict] | None:
    key = hashlib.sha256(prompt_of(cands).encode()).hexdigest()
    with _lock:
        hit = _answers.get(key)
    if hit and time.time() - hit[0] < KEEP_H * 3600:
        return copy.deepcopy(hit[1])
    out = _ask(cands)
    if out is not None:
        with _lock:
            if len(_answers) > 500:
                _answers.clear()
            _answers[key] = (time.time(), copy.deepcopy(out))
    return out


def _ask(cands: list[dict]) -> list[dict] | None:
    try:
        out = gemini.generate_json(
            PROMPT_ID,
            [prompt_of(cands)],
            Picks,
            instructions=INSTRUCTIONS,
            temperature=0.2,
            max_output_tokens=1024,
            timeout_ms=9000,
        )
    except gemini.GeminiError:
        return None
    return validate(out, cands)


def scope_of(brand: str | None) -> str:
    return re.sub(r"[^a-z0-9]+", "-", brand.lower()).strip("-") if brand else "retailer"


def compute(
    store: Store, uid: str, brand: str | None, now: datetime, *, user: Doc | None = None
) -> dict[str, Any]:
    """The watchlist for this account and scope: kept while nothing changed, else recomputed."""
    user = user if user is not None else (store.user_get(uid) or {})
    today = now.date()
    all_kept = dict(user.get("watchlist") or {})
    scope = scope_of(brand)
    kept = all_kept.get(scope) or {}
    products = autopilot.signals()["products"]  # raises campaigns.Unavailable
    owned = [(cid, campaigns.view(store, cid, d)) for cid, d in store.campaigns_of(uid)]
    cands, snapshot = candidates(products, owned, kept, brand, today)
    fp = hashlib.sha256(
        json.dumps([cands, today.isoformat()], sort_keys=True, default=str).encode()
    ).hexdigest()[:16]
    expires = _aware(kept.get("expires_at"))
    if kept.get("fingerprint") == fp and expires and expires > now:
        return {
            "items": kept["items"],
            "source": kept["source"],
            "computed_at": kept["computed_at"],
        }
    picked = None
    if cands and store.usage_incr(uid, today.isoformat(), PROMPT_ID) <= 6:
        picked = ask_gemini(cands)
    source = "gemini" if picked is not None else "rules"
    items = picked if picked is not None else rules(cands)
    items.sort(key=lambda a: a["kind"] != "result_matured")  # a matured result always leads
    hours = KEEP_H if source == "gemini" or not cands else RETRY_H
    all_kept[scope] = {
        **snapshot,
        "fingerprint": fp,
        "source": source,
        "items": items,
        "computed_at": now.isoformat(),
        "expires_at": (now + timedelta(hours=hours)).isoformat(),
    }
    store.user_merge(uid, {"watchlist": all_kept})
    return {"items": items, "source": source, "computed_at": now.isoformat()}


def refresh_due(store: Store, now: datetime) -> int:
    """Overnight (UTC 02:00-04:59, from the reminders run): every scope an account has opened,
    once a day, so tier changes and matured results are waiting in the morning."""
    if now.hour not in range(2, 5):
        return 0
    done = 0
    for uid, doc in store.users_list():
        for scope, kept in (doc.get("watchlist") or {}).items():
            if kept.get("day") == now.date().isoformat():
                continue
            brand = None if scope == "retailer" else kept.get("brand")
            if scope != "retailer" and not brand:
                continue
            try:
                compute(store, uid, brand, now, user=store.user_get(uid) or doc)
                done += 1
            except Exception:
                log.exception("watchlist refresh failed")
    return done


def warm(today: date | None = None) -> int:
    """Startup (app/warm.py): each demo instance's retailer org and its named brand orgs (not the
    one-per-catalog-brand orgs), as a member who just joined sees them (the org's sample campaigns
    seeded into a scratch store), so their watchlist answer is cached before anyone opens Proof.
    Returns the Gemini answers made."""
    from app import dev_seed, proof_orgs
    from app.store import MemoryStore

    today = today or campaigns.now().date()
    products = autopilot.signals()["products"]
    made = 0
    for inst in proof_orgs._seed()["instances"].values():
        if not inst["demo"]:
            continue
        for org in inst["orgs"]:
            derived = org["kind"] == "brand" and org["id"].startswith(f"{inst['id']}-")
            if derived and org["brands"] != [WARM_BRAND]:
                continue
            scratch = MemoryStore()
            try:
                dev_seed.seed_demo_campaigns(scratch, "warm", org["id"])
            except Exception:
                log.warning("watchlist warm: no samples for %s", org["id"])
            owned = [
                (cid, campaigns.view(scratch, cid, d)) for cid, d in scratch.campaigns_of("warm")
            ]
            brand = org["brands"][0] if org["kind"] == "brand" else None
            cands, _ = candidates(products, owned, {}, brand, today)
            if cands and ask_gemini(cands) is not None:
                made += 1
    return made
