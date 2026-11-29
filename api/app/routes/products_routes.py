import json
import logging
import queue
import re
import secrets
import threading
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app import (
    advisor,
    armor,
    brand_logos,
    campaigns,
    catalog,
    feel,
    gemini,
    label_scan,
    limits,
    product_review,
    regulatory,
    routine_check,
    routine_log,
    safety,
    shelf_scan,
    translate,
)
from app.auth import AuthUser, current_user
from app.schedule import Schedule
from app.store import Store, get_store, iso

router = APIRouter(prefix="/v1", tags=["catalog", "label-scan", "routine"])
log = logging.getLogger("willow.api.products")

Concern = Literal[
    "acne_blemishes",
    "dark_spots_pigmentation",
    "uneven_tone",
    "redness_sensitivity",
    "texture_pores",
    "oiliness_shine",
    "fine_lines",
    "dark_circles",
    "dryness_barrier",
    "dullness",
]


@router.get("/catalog/search")
def catalog_search(
    q: str | None = Query(default=None, max_length=100),
    concern: list[Concern] = Query(default=[], max_length=10),
    category: str | None = None,
    max_price: float | None = Query(default=None, ge=0),
    currency: str | None = Query(default=None, max_length=3),
    limit: int = Query(default=8, ge=1, le=200),
    market: regulatory.Market | None = None,
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> dict[str, Any]:
    """`concern` may repeat: products made for every one given. `total` counts every match.
    With a safety profile, each product carries `check` (app/safety.py). Nearest products first
    (app/regions.py) for the person's saved market, else `market` (the web's guess from the
    browser); `market` in the answer is the one used."""
    profile = safety.profile_of(store.user_get(user.uid))
    market = (profile or {}).get("market") or market
    every = catalog.search_all(q, concern, category, max_price, currency, market=market)
    found, total = every[:limit], len(every)
    if profile:
        found = [{**p, "check": safety.check(p, profile)} for p in found]
    return {
        "products": found,
        "total": total,
        "catalog_size": len(catalog.products()),
        "market": market,
    }


# Declared before /catalog/{product_id}, which would otherwise take "brand-logos" as an id.
@router.get("/catalog/brand-logos")
def catalog_brand_logos() -> dict[str, Any]:
    """Each catalog brand's own logo, linked from its site (app/brand_logos.py); public. A brand
    missing from `logos` has none: show its initials."""
    return {"logos": brand_logos.logos()}


@router.get("/catalog/{product_id}")
def catalog_product(product_id: str, user: AuthUser = Depends(current_user)) -> dict[str, Any]:
    product = catalog.by_id(product_id)
    if product is None:
        raise HTTPException(404, {"code": "not_found", "message": "product not found"})
    return product


@router.post("/label-scan", response_model=label_scan.LabelScanResponse)
def post_label_scan(
    body: label_scan.LabelScanRequest,
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> label_scan.LabelScanResponse:
    """Read a product label. Nothing is saved: the person confirms, then POSTs /v1/routine."""
    limits.take(store, user.uid, "label_scan")
    try:
        read = label_scan.scan(body.images)
    except label_scan.BadImage as exc:
        limits.refund(store, user.uid, "label_scan")
        raise HTTPException(
            422, {"code": "bad_image", "message": "That photo could not be read. Try another."}
        ) from exc
    except gemini.GeminiError as exc:
        # Our side failed: the person keeps the scan.
        limits.refund(store, user.uid, "label_scan")
        raise HTTPException(
            502, {"code": "label_scan_failed", "message": "Could not read the label. Try again."}
        ) from exc
    if read.scan.unreadable:
        # Glare, blur, no label or a cut-off list with nothing read: the photo needs retaking, and
        # a retake should not cost another scan. `scan.failure` says which, for the retry advice.
        limits.refund(store, user.uid, "label_scan")
    return read


@router.post("/shelf-scan", response_model=shelf_scan.ShelfScanResponse)
def post_shelf_scan(
    body: shelf_scan.ShelfScanRequest,
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> shelf_scan.ShelfScanResponse:
    """Snap your shelf: the packs in one photo, matched to the catalog. Nothing is saved: the
    person ticks what they use, then the web POSTs /v1/routine for each."""
    limits.take(store, user.uid, "shelf_scan")
    owned = {
        e["product_id"]
        for _, e in store.routine_list(user.uid)
        if e.get("product_id") and not e.get("ended_at")
    }
    try:
        read = shelf_scan.scan(body.image, owned)
    except label_scan.BadImage as exc:
        limits.refund(store, user.uid, "shelf_scan")
        raise HTTPException(
            422, {"code": "bad_image", "message": "That photo could not be read. Try another."}
        ) from exc
    except gemini.GeminiError as exc:
        limits.refund(store, user.uid, "shelf_scan")
        raise HTTPException(
            502, {"code": "shelf_scan_failed", "message": "Could not read the shelf. Try again."}
        ) from exc
    if not read.refused and not read.items:
        # Nothing on it could be read: a retake should not cost another photo.
        limits.refund(store, user.uid, "shelf_scan")
    return read


MAX_START_AHEAD = timedelta(weeks=16)  # a routine entry's latest start date, from today


class KeyActive(BaseModel):
    name: str = Field(max_length=80)
    pct: float | None = Field(default=None, ge=0, le=100)


class RoutineEntryIn(BaseModel):
    product_id: str | None = None
    custom_name: str = Field(default="", max_length=120)
    brand: str = Field(default="", max_length=80)
    category: str = Field(default="other", max_length=40)
    inci: list[str] = Field(default_factory=list, max_length=120)
    key_actives: list[KeyActive] = Field(default_factory=list, max_length=20)
    concerns: list[Concern] = Field(default_factory=list)
    # what the person uses it for (app/product_review.py); [] until they say
    aims: list[Concern] = Field(default_factory=list, max_length=product_review.MAX_AIMS)
    slots: list[Literal["am", "pm"]] = Field(default_factory=list)
    applied_sites: list[str] = Field(default_factory=list)
    started_at: date | None = None
    source: Literal["catalog", "label_scan", "manual"] = "manual"
    # null: every day (app/schedule.py)
    schedule: Schedule | None = None

    @field_validator("started_at")
    @classmethod
    def _not_too_far_ahead(cls, v: date | None) -> date | None:
        # A plan can schedule a product to start later (week 2, 4, 8...), up to MAX_START_AHEAD.
        # One day of slack: the person's "today" can be ahead of UTC.
        if v is not None and v > datetime.now(UTC).date() + MAX_START_AHEAD + timedelta(days=1):
            raise ValueError("the start date can be at most 16 weeks ahead")
        return v


class RoutineEntryPatch(BaseModel):
    ended_at: date | None = None
    slots: list[Literal["am", "pm"]] | None = None
    # null: back to every day
    schedule: Schedule | None = None
    aims: list[Concern] | None = Field(default=None, max_length=product_review.MAX_AIMS)


def _entry_view(entry_id: str, doc: dict[str, Any]) -> dict[str, Any]:
    view = {"id": entry_id, **{k: iso(v) if isinstance(v, datetime) else v for k, v in doc.items()}}
    view.setdefault("schedule", None)
    view.setdefault("feel", None)
    view.setdefault("feel_history", [])
    view["aims"] = view.get("aims") or []
    view.setdefault("aim_answers", [])
    view.setdefault("review", None)
    view.setdefault("finish", None)
    view.setdefault("updated_at", view.get("created_at"))
    # a guest's starter routine (app/demo.py): the app offers "Replace with my own"
    view["sample"] = bool(doc.get("sample"))
    # The catalog packshot, linked where the brand already publishes it (never copied), so the
    # routine shows product photos without a second request per product.
    product = catalog.by_id(doc["product_id"]) if doc.get("product_id") else None
    view["image_url"] = product.get("image_url") if product else None
    view["image_source"] = product.get("image_source") if product else None
    return view


@router.get("/routine")
def routine_list(
    today: str | None = Query(default=None, description="the person's own day, YYYY-MM-DD"),
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> dict[str, Any]:
    return routine_entries(store, user.uid, today)


def routine_entries(store: Store, uid: str, today: str | None) -> dict[str, Any]:
    """A person's routine with each product's recent use (also the demo journey's, read-only)."""
    entries = sorted(store.routine_list(uid), key=lambda e: e[1].get("started_at") or "")
    # each product's recent use, from the person's ticks (Home's "routine today"), counted up to
    # the person's own day (the app sends it; a day either side of UTC)
    now = routine_log.local_today(today)
    first = now - timedelta(days=routine_log.RECENT_DAYS)
    logs = store.routine_logs(uid, first.isoformat(), now.isoformat()) if entries else []
    since = (store.user_get(uid) or {}).get("routine_log_since") if entries else None
    return {
        "entries": [
            {
                **_entry_view(eid, d),
                "recent_use": routine_log.recent_use(d, eid, logs, now, since),
            }
            for eid, d in entries
        ]
    }


@router.get("/routine/log")
def routine_log_list(
    first: str | None = Query(default=None, alias="from"),
    last: str | None = Query(default=None, alias="to"),
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> dict[str, Any]:
    return routine_log_days(store, user.uid, first, last)


def routine_log_days(store: Store, uid: str, first: str | None, last: str | None) -> dict[str, Any]:
    """Ticked routine use per day, oldest first (default: the last 14 days). Days with no ticks
    are left out."""
    utc_today = routine_log.today()
    # default: the last 14 days, plus tomorrow's UTC date for anyone whose day is already there
    end = routine_log.parse_day(last, "to") if last else utc_today + timedelta(days=1)
    start = (
        routine_log.parse_day(first, "from")
        if first
        else utc_today - timedelta(days=routine_log.RECENT_DAYS)  # covers a day behind UTC
    )
    if start > end or (end - start).days >= routine_log.MAX_RANGE_DAYS:
        raise HTTPException(
            422,
            {
                "code": "bad_request",
                "message": f"from must be before to, at most {routine_log.MAX_RANGE_DAYS} days",
            },
        )
    docs = store.routine_logs(uid, start.isoformat(), end.isoformat())
    days = [v for v in (routine_log.day_view(d) for d in docs) if v["used"]]
    return {"from": start.isoformat(), "to": end.isoformat(), "days": days}


def _mark(store: Store, uid: str, day: str, entry_id: str, slot: str, used: bool) -> dict:
    _check_entry_id(entry_id)
    if used:
        checked = routine_log.check_tick(day, store.routine_get(uid, entry_id), slot)
        # the day the person started ticking: recent use counts from here (a later gap in
        # ticking stays a gap, never "used every day")
        since = (store.user_get(uid) or {}).get("routine_log_since")
        if not since or checked.isoformat() < since:
            store.user_merge(uid, {"routine_log_since": checked.isoformat()})
    else:
        checked = routine_log.check_untick(day, slot)
        [doc] = store.routine_logs(uid, checked.isoformat(), checked.isoformat()) or [
            {"date": checked.isoformat(), "used": {}}
        ]
        if slot not in ((doc.get("used") or {}).get(entry_id) or []):
            return routine_log.day_view(doc)  # nothing to remove: no write
    return routine_log.day_view(
        store.routine_log_mark(uid, checked.isoformat(), entry_id, slot, used)
    )


@router.put("/routine/log/{day}/{entry_id}/{slot}")
def routine_log_tick(
    day: str,
    entry_id: str,
    slot: str,
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> dict[str, Any]:
    """Mark a routine product used on a day (am or pm). Idempotent; answers the day's ticks."""
    return _mark(store, user.uid, day, entry_id, slot, True)


@router.delete("/routine/log/{day}/{entry_id}/{slot}")
def routine_log_untick(
    day: str,
    entry_id: str,
    slot: str,
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> dict[str, Any]:
    """Undo a tick. Idempotent; answers the day's ticks."""
    return _mark(store, user.uid, day, entry_id, slot, False)


@router.post("/routine")
def routine_add(
    body: RoutineEntryIn,
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> dict[str, Any]:
    entry_id, doc = add_routine_entry(store, user.uid, body)
    return _entry_view(entry_id, doc)


def add_routine_entry(
    store: Store,
    uid: str,
    body: RoutineEntryIn,
    entry_id: str | None = None,
    *,
    sample: bool = False,
) -> tuple[str, dict[str, Any]]:
    """`sample`: an entry Willow added for a guest, not one the person chose."""
    doc = body.model_dump(mode="json")
    doc["aims"] = list(dict.fromkeys(doc["aims"]))
    if body.product_id:
        product = catalog.by_id(body.product_id)
        if product is None:
            raise HTTPException(404, {"code": "not_found", "message": "product not found"})
        # Catalog facts win over anything typed or scanned for a catalog product.
        doc.update(
            custom_name=product["name"],
            brand=product["brand"],
            category=product["category"],
            inci=product["inci"],
            key_actives=product["key_actives"],
            concerns=product["concerns"],
        )
    elif not body.custom_name.strip():
        raise HTTPException(422, {"code": "bad_request", "message": "custom_name is required"})
    doc["started_at"] = doc["started_at"] or datetime.now(UTC).date().isoformat()
    doc["ended_at"] = None
    doc["created_at"] = datetime.now(UTC)
    doc["updated_at"] = doc["created_at"]
    if sample:
        doc["sample"] = True
    entry_id = entry_id or f"r_{secrets.token_hex(4)}"
    store.routine_set(uid, entry_id, doc)
    # A sample entry is Willow's, not an adoption: no campaign counts it (and skipping it saves
    # the judge setup a query over every active campaign per entry)
    if body.product_id and not sample:
        attribute_add(store, uid, body.product_id)
    return entry_id, doc


def attribute_add(store: Store, uid: str, product_id: str) -> None:
    """Campaign holdout attribution (app/campaigns.py); never blocks the routine write."""
    try:
        campaigns.attribute_add(store, uid, product_id)
    except Exception:
        log.exception("campaign attribution failed for %s", product_id)


@router.patch("/routine/{entry_id}")
def routine_patch(
    entry_id: str,
    body: RoutineEntryPatch,
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> dict[str, Any]:
    """Stop a product (ended_at), move it between AM and PM, or change its schedule (every day,
    every other day from an anchor, chosen weekdays). History is kept for the charts."""
    _check_entry_id(entry_id)
    doc = store.routine_get(user.uid, entry_id)
    if doc is None:
        raise HTTPException(404, {"code": "not_found", "message": "routine entry not found"})
    changed = body.model_dump(mode="json", exclude_unset=True)
    if "aims" in changed:
        changed["aims"] = list(dict.fromkeys(changed["aims"] or []))
    doc.update(changed)
    doc["updated_at"] = datetime.now(UTC)
    store.routine_set(user.uid, entry_id, doc)
    return _entry_view(entry_id, doc)


class FeelIn(BaseModel):
    verdict: feel.Verdict
    tags: list[feel.Tag] = Field(default_factory=list, max_length=feel.MAX_TAGS)


@router.put("/routine/{entry_id}/feel")
def routine_feel(
    entry_id: str,
    body: FeelIn,
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> dict[str, Any]:
    """The person's own verdict on a product (current or stopped) and how it feels; one answer
    a week is kept. Self-reported: never part of a measurement (app/feel.py)."""
    _check_entry_id(entry_id)
    doc = store.routine_get(user.uid, entry_id)
    if doc is None:
        raise HTTPException(404, {"code": "not_found", "message": "routine entry not found"})
    feel.record(doc, body.verdict, list(body.tags))
    doc["updated_at"] = datetime.now(UTC)
    store.routine_set(user.uid, entry_id, doc)
    return _entry_view(entry_id, doc)


class ReviewIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # only for the entry's goals that no reading covers: 3 a lot, 1 not at all
    levels: dict[Concern, Literal[1, 2, 3]] = Field(default_factory=dict)
    verdict: feel.Verdict | None = None
    decision: product_review.Decision | None = None


@router.put("/routine/{entry_id}/review")
def routine_review(
    entry_id: str,
    body: ReviewIn,
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> dict[str, Any]:
    """The person's answer about a product and the reason they use it. Self-reported: never part
    of a measurement (app/product_review.py)."""
    _check_entry_id(entry_id)
    doc = store.routine_get(user.uid, entry_id)
    if doc is None:
        raise HTTPException(404, {"code": "not_found", "message": "routine entry not found"})
    if not (body.levels or body.verdict or body.decision):
        raise HTTPException(422, {"code": "bad_request", "message": "nothing to save"})
    asked = set(doc.get("aims") or []) & set(product_review.UNMEASURED)
    if set(body.levels) - asked:
        raise HTTPException(
            422,
            {"code": "bad_request", "message": "levels are for this product's dryness goal only"},
        )
    product_review.record(doc, dict(body.levels), body.verdict, body.decision)
    doc["updated_at"] = datetime.now(UTC)
    store.routine_set(user.uid, entry_id, doc)
    return _entry_view(entry_id, doc)


class FinishIn(BaseModel):
    """Three optional questions when a product is stopped or finished (research, Nov 29: people
    decide whether to buy again from memory). Each is skippable; "would skip" is a fine answer.
    A reaction is not recorded here: the app links to the reaction sheet instead."""

    model_config = ConfigDict(extra="forbid")
    worked: Literal["yes", "partly", "no", "not_sure"] | None = None
    liked: Literal["yes", "ok", "no"] | None = None
    buy_again: Literal["yes", "not_sure", "skip"] | None = None
    reasons: list[Literal["price", "finish", "packaging", "ran_out"]] = Field(
        default_factory=list, max_length=4
    )


@router.put("/routine/{entry_id}/finish")
def routine_finish(
    entry_id: str,
    body: FinishIn,
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> dict[str, Any]:
    """The person's private answers on finishing a product; all empty clears them. Self-reported:
    never part of a measurement, never in the BigQuery export."""
    _check_entry_id(entry_id)
    doc = store.routine_get(user.uid, entry_id)
    if doc is None:
        raise HTTPException(404, {"code": "not_found", "message": "routine entry not found"})
    answers = body.model_dump(exclude_none=True)
    answers["reasons"] = list(dict.fromkeys(body.reasons))
    empty = not any(answers.get(k) for k in ("worked", "liked", "buy_again", "reasons"))
    doc["finish"] = None if empty else {**answers, "answered_at": iso(datetime.now(UTC))}
    doc["updated_at"] = datetime.now(UTC)
    store.routine_set(user.uid, entry_id, doc)
    return _entry_view(entry_id, doc)


ENTRY_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def _check_entry_id(entry_id: str) -> None:
    """Never put arbitrary text into a Firestore path."""
    if not ENTRY_ID.match(entry_id):
        raise HTTPException(404, {"code": "not_found", "message": "routine entry not found"})


@router.delete("/routine/{entry_id}", status_code=204)
def routine_delete(
    entry_id: str,
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> Response:
    """Remove an entry added by mistake. To stop using a product, PATCH ended_at instead."""
    _check_entry_id(entry_id)
    store.routine_delete(user.uid, entry_id)
    # a removed product's ticks go too (they would outlive the remove, and a reused id would
    # inherit them): the whole log, since ticks age past the window they were written in
    tomorrow = routine_log.today() + timedelta(days=1)
    logs = store.routine_logs(user.uid, "0000-01-01", tomorrow.isoformat())
    days = [d["date"] for d in logs if entry_id in (d.get("used") or {})]
    store.routine_log_forget(user.uid, entry_id, days)
    return Response(status_code=204)


@router.post("/routine/check")
def routine_check_route(
    user: AuthUser = Depends(current_user), store: Store = Depends(get_store)
) -> dict[str, Any]:
    """Rule table first (always), then Gemini additions marked source=model. Past the daily cap
    the rule table still answers, without the AI additions. A routine of fewer than two products
    asks no Gemini and uses none of the cap; the same routine checked within the hour answers
    from the kept check (no new call, no use); a Gemini failure gives the use back."""
    entries = [{"id": eid, **e} for eid, e in store.routine_list(user.uid)]
    profile = safety.profile_of(store.user_get(user.uid))
    if not routine_check.needs_model(entries):
        return routine_check.check(entries, use_model=False, profile=profile)
    kept = routine_check.answered(entries, profile)
    if kept is not None:
        return kept
    try:
        limits.take(store, user.uid, "routine_check")
    except HTTPException:
        return routine_check.check(entries, use_model=False, profile=profile)
    result, complete = routine_check.run(entries, profile=profile)
    if not complete:
        limits.refund(store, user.uid, "routine_check")
    return result


class ChatMessage(BaseModel):
    role: Literal["user", "willow"]
    text: str = Field(min_length=1, max_length=1000)


class ChatImage(BaseModel):
    """A product or label photo attached to the question (the web sends JPEG, ≤8 MB base64)."""

    mime_type: Literal["image/jpeg", "image/png", "image/webp"]
    data_base64: str = Field(min_length=1, max_length=8_000_000)


class ChatRequest(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1, max_length=20)
    # Up to 3 photos, sent with the last (user) message only; never stored.
    images: list[ChatImage] = Field(default_factory=list, max_length=3)


def _chat_start(
    body: ChatRequest, uid: str, store: Store, action: str = "advisor"
) -> tuple[list[tuple[bytes, str]], int]:
    """Checks that need no Gemini, then counts the question: (decoded photos, count today)."""
    if body.messages[-1].role != "user":
        raise HTTPException(422, {"code": "bad_request", "message": "last message must be yours"})
    try:
        images = [(label_scan.decode_image(i.data_base64), i.mime_type) for i in body.images]
    except label_scan.BadImage as exc:
        raise HTTPException(422, {"code": "bad_image", "message": str(exc)}) from exc
    return images, limits.take(store, uid, action)


def _chat_answer(
    body: ChatRequest,
    uid: str,
    store: Store,
    images: list[tuple[bytes, str]],
    used: int,
    on_stage: advisor.Stage | None = None,
    *,
    action: str = "advisor",
    keep: bool = True,
    lang: str = "en",
) -> dict[str, Any]:
    """One answer from `uid`'s own data. `action` is the cap it counted on; `keep` stores the turn
    in the person's history (the demo journey's chat is never stored). `lang` is the app's
    language (X-Willow-Lang); Wisp answers in the language the question is written in, and the
    app's only where the question can't tell ("ok", a product name, a photo alone)."""
    asked_at = datetime.now(UTC)
    lang = translate.detect(body.messages[-1].text, fallback=lang)
    # Model Armor screens the question before Gemini sees it (app/armor.py; off unless configured)
    if armor.blocked(body.messages[-1].text):
        limits.refund(store, uid, action)
        refused = {
            "message": armor.REFUSAL,
            "blocks": [{"type": "answer", "text": armor.REFUSAL}],
            "product_ids": [],
            "products": [],
            "follow_up_suggestions": [],
            "retrieval": ["Screened by Model Armor: not a question Wisp answers"],
            "checks": {"screened": "model_armor"},
        }
        return {
            **translate.wisp_reply(refused, lang),
            "remaining_today": max(0, limits.cap(action)[0] - used + 1),
        }
    try:
        reply = advisor.chat(
            [m.model_dump() for m in body.messages], store, uid, images=images, on_stage=on_stage
        )
    except Exception as exc:  # Vertex unavailable, quota, safety block
        limits.refund(store, uid, action)
        try:
            standard = advisor.standard_explanation(store, uid)
        except Exception:
            standard = None
        raise HTTPException(
            502,
            {
                "code": "advisor_unavailable",
                "message": "The advisor is unavailable right now.",
                # the latest session's pre-written explanation (no Gemini), for the fallback card
                "standard": standard,
            },
        ) from exc
    # validated in English first; then in the person's language, numbers unchanged (translate.py)
    reply = translate.wisp_reply(reply, lang)
    if keep:
        try:
            advisor.remember(store, uid, body.messages[-1].text, len(images), reply, asked_at)
        except Exception:  # the answer matters more than its copy in the history
            log.exception("advisor history not saved")
    return {**reply, "remaining_today": max(0, limits.cap(action)[0] - used)}


@router.post("/advisor/chat")
def advisor_chat(
    body: ChatRequest,
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
    lang: str = Depends(translate.lang_header),
) -> dict[str, Any]:
    images, used = _chat_start(body, user.uid, store)
    return _chat_answer(body, user.uid, store, images, used, lang=lang)


STREAM_PING_S = 10.0


def _sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


@router.post("/advisor/chat/stream")
def advisor_chat_stream(
    body: ChatRequest,
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
    lang: str = Depends(translate.lang_header),
) -> StreamingResponse:
    """The same turn as /advisor/chat, as Server-Sent Events: reading_context, asking_gemini
    (step tools, then step reply with what the tools found), checking_numbers, then done
    {reply} or error {status, code, message, standard?}. Each event is sent when that step
    really starts; the reply is only sent once validated (no partial text). Errors found before
    any work (422, 429) are plain HTTP errors, as on /advisor/chat."""
    images, used = _chat_start(body, user.uid, store)
    return chat_stream(body, user.uid, store, images, used, lang=lang)


def chat_stream(
    body: ChatRequest,
    uid: str,
    store: Store,
    images: list[tuple[bytes, str]],
    used: int,
    *,
    action: str = "advisor",
    keep: bool = True,
    lang: str = "en",
) -> StreamingResponse:
    events: queue.Queue[tuple[str, dict[str, Any]]] = queue.Queue()

    def work() -> None:
        try:
            reply = _chat_answer(
                body,
                uid,
                store,
                images,
                used,
                on_stage=lambda e, d: events.put((e, d)),
                action=action,
                keep=keep,
                lang=lang,
            )
            events.put(("done", {"reply": reply}))
        except HTTPException as exc:
            detail = exc.detail if isinstance(exc.detail, dict) else {"message": str(exc.detail)}
            events.put(("error", {"status": exc.status_code, **detail}))
        except Exception:
            log.exception("advisor stream failed")
            events.put(("error", {"status": 500, "code": "internal", "message": "Try again."}))

    # The turn runs on even if the person closes the panel: it counted, and history keeps it.
    threading.Thread(target=work, daemon=True).start()

    def stream():
        while True:
            try:
                event, data = events.get(timeout=STREAM_PING_S)
            except queue.Empty:
                yield ": still working\n\n"  # keeps proxies from closing a quiet connection
                continue
            yield _sse(event, data)
            if event in ("done", "error"):
                return

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/advisor/history")
def advisor_history(
    user: AuthUser = Depends(current_user), store: Store = Depends(get_store)
) -> dict[str, Any]:
    """The person's stored chat, oldest first (newest 200 turns kept)."""
    return {"messages": advisor.history(store, user.uid), "keep": advisor.HISTORY_KEEP}


@router.delete("/advisor/history", status_code=204)
def advisor_history_clear(
    user: AuthUser = Depends(current_user), store: Store = Depends(get_store)
) -> Response:
    """New chat: forget the stored conversation."""
    store.advisor_clear(user.uid)
    return Response(status_code=204)


@router.get("/me/usage")
def my_usage(
    user: AuthUser = Depends(current_user), store: Store = Depends(get_store)
) -> dict[str, Any]:
    """Today's counts for the paid actions; caps reset at UTC midnight (resets_at)."""
    return limits.usage(store, user.uid)
