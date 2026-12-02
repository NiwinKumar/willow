import time
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from app import (
    brand_logos,
    campaigns,
    discover,
    limits,
    proof_ai,
    proof_shopper,
    retail_intel,
    retailer,
    retailer_ask,
)
from app.auth import AuthUser, current_user
from app.routes import reminders_routes
from app.store import Store, get_store

router = APIRouter(prefix="/v1/retailer", tags=["retailer"])


@router.get("/insights")
def insights(
    cohort: retailer.Cohort = Query("mixed", description="simulated | mixed | real"),
    range_: retailer.Range = Query("all", alias="range", description="30d | 90d | all"),
) -> dict[str, Any]:
    """Aggregates only (groups under 10 suppressed), synthetic rows labelled: no sign-in needed.
    Defaults (every row, all time) are what the page showed before the filters existed."""
    try:
        return retailer.insights(cohort, range_)
    except Exception as exc:  # BigQuery unavailable
        raise HTTPException(
            503, {"code": "insights_unavailable", "message": "Insights are unavailable right now."}
        ) from exc


class AskRequest(BaseModel):
    question: str = Field(min_length=3, max_length=300)
    # The filters on screen, so the answer uses the same aggregates the page shows.
    cohort: retailer.Cohort = "mixed"
    range: retailer.Range = "all"


# A checked answer is the same for everyone who asks the same question over the same filters
# (aggregates only, no one's own data), so it is kept for an hour: a repeated question (the
# suggestions, the brand journey) answers at once and costs no Gemini call or daily question.
# Errors and refusals (including "could not put together an answer") are never kept, and fresh
# BigQuery rows (a new data version) start over.
ANSWER_TTL_S = 3600
_answers: dict[tuple[Any, ...], tuple[float, dict[str, Any]]] = {}


def _data_version() -> int | None:
    """The version of the rows the answers are computed from (retailer._rows, cached for minutes;
    None when they cannot be read)."""
    try:
        return retailer._rows()[1]
    except Exception:
        return None


def _answer_key(body: AskRequest, uid: str | None = None) -> tuple[Any, ...]:
    """`uid`: the asker, for a question that may read their own campaigns (retailer_ask.personal):
    that answer is theirs alone, kept under their uid and never served to someone else."""
    q = " ".join(body.question.lower().split())
    key = (q, body.cohort, body.range, _data_version())
    return (*key, uid) if uid and retailer_ask.personal(q) else key


@router.post("/ask")
def ask(
    body: AskRequest, user: AuthUser = Depends(current_user), store: Store = Depends(get_store)
) -> dict[str, Any]:
    """Gemini answers from the same aggregates as /insights; every number is checked."""
    key = _answer_key(body, user.uid)
    hit = _answers.get(key)
    if hit and time.time() - hit[0] < ANSWER_TTL_S:
        return hit[1]
    limits.take(store, user.uid, "retailer_ask")
    try:
        data = _ask_inputs(body.cohort, body.range, store, user.uid)
    except Exception as exc:
        limits.refund(store, user.uid, "retailer_ask")
        raise HTTPException(
            503, {"code": "insights_unavailable", "message": "Insights are unavailable right now."}
        ) from exc
    try:
        answer = retailer_ask.ask(body.question, data)
    except retailer_ask.Unavailable as exc:
        limits.refund(store, user.uid, "retailer_ask")
        raise HTTPException(
            503,
            {
                "code": "assistant_unavailable",
                "message": "The assistant is unavailable right now. Try again in a minute.",
            },
        ) from exc
    if not answer.get("refused"):
        _answers[key] = (time.time(), answer)
    return answer


def _ask_inputs(
    cohort: str,
    range_: str,
    store: Store | None = None,
    uid: str | None = None,
    org_id: str | None = None,
) -> dict[str, Any]:
    """The aggregates, what people said, and `proof`: the Proof pages' own views, read slice by
    slice as a question needs them (retailer_ask.Source). With `store` and `uid`, the asker's
    campaigns too (those of `org_id` inside an organisation), as their Campaigns page shows them.
    """
    data = retailer.insights(cohort, range_)

    def mine() -> list[dict[str, Any]]:
        owned = store.campaigns_of(uid)
        return [
            campaigns.view(store, cid, d)
            for cid, d in owned
            if org_id is None or d.get("org_id") == org_id
        ]

    known = store is not None and uid is not None
    return {
        **data,
        "perception": proof_ai.perception_rows(cohort, range_),
        "proof": retailer_ask.Source(cohort, range_, campaigns=mine if known else None),
    }


def warm_answer(question: str, cohort: str = "mixed", range_: str = "all") -> bool:
    """Answer and keep a suggested question ahead of time (app/warm.py, on instance start), so
    the first person to tap it is not the one who waits for Gemini. True when it is kept."""
    key = _answer_key(AskRequest(question=question, cohort=cohort, range=range_))
    hit = _answers.get(key)
    if hit and time.time() - hit[0] < ANSWER_TTL_S:
        return True
    answer = retailer_ask.ask(question, _ask_inputs(cohort, range_))
    if answer.get("refused"):
        return False
    _answers[key] = (time.time(), answer)
    return True


# ── Willow Proof views (docs/RETAILER_INSIGHTS.md "Willow Proof views") ─────────────────────
# Public like /insights (aggregates only, groups under 10 suppressed in retail_intel), same
# filters, 503 when the rows are unavailable, 404 for an unknown product or brand.

UNAVAILABLE = {"code": "insights_unavailable", "message": "Insights are unavailable right now."}


def _proof(build, *args: Any) -> Any:
    try:
        return build(*args)
    except Exception as exc:  # BigQuery unavailable
        raise HTTPException(503, UNAVAILABLE) from exc


@router.get("/products")
def proof_products(
    cohort: retailer.Cohort = Query("mixed", description="simulated | mixed | real"),
    range_: retailer.Range = Query("all", alias="range", description="30d | 90d | all"),
) -> dict[str, Any]:
    """Every catalog product with its Proof tier, rate, lift and CIs."""
    return _proof(retail_intel.products, cohort, range_)


@router.get("/shopper/tiers")
def proof_shopper_tiers(
    ids: str = Query("", description="comma-separated product ids (at most 120)"),
) -> dict[str, Any]:
    """Proof tier and evidence line of the products a shopper sees (app/proof_shopper.py)."""
    return _proof(proof_shopper.tiers, [i for i in ids.split(",") if i])


@router.get("/shopper/picks")
def proof_shopper_picks(
    goals: str = Query("", description="comma-separated goal ids"),
    exclude: str = Query("", description="comma-separated product ids already in the routine"),
    skin_type: str | None = Query(None),
    limit: int = Query(3, ge=1, le=6),
) -> dict[str, Any]:
    """ "Proven for your goals": ranked by measured outcomes only, never by a campaign."""
    return _proof(
        proof_shopper.picks,
        [g for g in goals.split(",") if g],
        [e for e in exclude.split(",") if e],
        skin_type,
        limit,
    )


@router.get("/products/{product_id}")
def proof_product(
    product_id: str,
    cohort: retailer.Cohort = Query("mixed", description="simulated | mixed | real"),
    range_: retailer.Range = Query("all", alias="range", description="30d | 90d | all"),
) -> dict[str, Any]:
    """One product: curve, segments, competitors, co-use, switching, evidence, eligibility."""
    out = _proof(retail_intel.product, product_id, cohort, range_)
    if out is None:
        raise HTTPException(404, {"code": "unknown_product", "message": "No such product."})
    return out


@router.get("/segments")
def proof_segments(
    cohort: retailer.Cohort = Query("mixed", description="simulated | mixed | real"),
    range_: retailer.Range = Query("all", alias="range", description="30d | 90d | all"),
) -> dict[str, Any]:
    """Skin type x goal: demand, unmet share, best products."""
    return _proof(retail_intel.segments, cohort, range_)


@router.get("/brands")
def proof_brands(
    cohort: retailer.Cohort = Query("mixed", description="simulated | mixed | real"),
    range_: retailer.Range = Query("all", alias="range", description="30d | 90d | all"),
) -> dict[str, Any]:
    """Every catalog brand: users, outcome rate with CI, continuation, share of routines, and its
    logo (app/brand_logos.py; null when none was found)."""
    out = _proof(retail_intel.brands_list, cohort, range_)
    # a copy: the cached view is shared between requests
    rows = [{**r, "logo_url": brand_logos.logo_of(r.get("brand"))} for r in out["brands"]]
    return {**out, "brands": rows}


@router.get("/brands/{brand}")
def proof_brand(
    brand: str,
    cohort: retailer.Cohort = Query("mixed", description="simulated | mixed | real"),
    range_: retailer.Range = Query("all", alias="range", description="30d | 90d | all"),
) -> dict[str, Any]:
    """One brand against the market: goals, share, switching, positioning, skin types."""
    out = _proof(retail_intel.brand, brand, cohort, range_)
    if out is None:
        raise HTTPException(404, {"code": "unknown_brand", "message": "No such brand."})
    return out


@router.get("/brief")
def proof_brief(
    cohort: retailer.Cohort = Query("mixed", description="simulated | mixed | real"),
    range_: retailer.Range = Query("all", alias="range", description="30d | 90d | all"),
    brand: str | None = Query(None, max_length=80, description="a catalog brand (optional)"),
) -> dict[str, Any]:
    """Deterministic insight cards plus a validated Gemini summary (null if unavailable)."""
    out = _proof(retail_intel.brief, cohort, range_, brand or None)
    if out is None:
        raise HTTPException(404, {"code": "unknown_brand", "message": "No such brand."})
    return out


@router.get("/discover")
def proof_discover(
    cohort: retailer.Cohort = Query("mixed", description="simulated | mixed | real"),
    range_: retailer.Range = Query("all", alias="range", description="30d | 90d | all"),
    brand: str | None = Query(None, max_length=80, description="a brand seat: its own products"),
) -> dict[str, Any]:
    """Segment findings Gemini proposed on half the customers and code confirmed on the other
    half (app/discover.py); a brand sees its own products and categories only."""
    out = _proof(discover.discover, cohort, range_, brand or None)
    if out is None:
        raise HTTPException(404, {"code": "unknown_brand", "message": "No such brand."})
    return out


# ── AI in Willow Proof (app/proof_ai.py) ───────────────────────────────────────────────────


def _view(product_id: str, cohort: str, range_: str) -> dict[str, Any]:
    out = _proof(retail_intel.product, product_id, cohort, range_)
    if out is None:
        raise HTTPException(404, {"code": "unknown_product", "message": "No such product."})
    return out


@router.get("/products/{product_id}/actions")
def proof_actions(
    product_id: str,
    cohort: retailer.Cohort = Query("mixed", description="simulated | mixed | real"),
    range_: retailer.Range = Query("all", alias="range", description="30d | 90d | all"),
) -> dict[str, Any]:
    """The three next steps for this product, from the facts on its page (Gemini picks and
    explains; the fixed priority without it)."""
    view = _view(product_id, cohort, range_)
    return proof_ai.actions(view, (product_id, cohort, range_))


@router.get("/products/{product_id}/said")
def proof_said(
    product_id: str,
    cohort: retailer.Cohort = Query("mixed", description="simulated | mixed | real"),
    range_: retailer.Range = Query("all", alias="range", description="30d | 90d | all"),
) -> dict[str, Any]:
    """ "What people say": 2-3 highlights Gemini writes from the product's aggregates (what people
    said, the words they picked, the measured rate by skin type), every number checked; `lines`
    empty when there is nothing to say or Gemini is unavailable (the page hides the block)."""
    return proof_ai.said(_view(product_id, cohort, range_))


class ClaimsRequest(BaseModel):
    channel: proof_ai.Channel = "pdp"
    cohort: retailer.Cohort = "mixed"
    range: retailer.Range = "all"


@router.post("/products/{product_id}/claims")
def proof_claims(
    product_id: str,
    body: ClaimsRequest,
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> dict[str, Any]:
    """Claim drafts for one channel, each citing the evidence statements it rests on and checked
    (numbers, overclaims, self-reported wording). Sign-in and a daily cap: it calls Gemini."""
    view = _view(product_id, body.cohort, body.range)
    limits.take(store, user.uid, "proof_claims")
    out = proof_ai.claims(view, body.channel)
    if out["source"] != "gemini":
        limits.refund(store, user.uid, "proof_claims")
    return out


@router.post("/internal/warm", dependencies=[Depends(reminders_routes._scheduler)])
def proof_warm() -> dict[str, Any]:
    """Cloud Scheduler, just after midnight UTC (job willow-proof-warm, infra/README.md): build
    today's Proof facts, the views Home and the lists open with, and the aggregates, so the first
    visit of the day is served from cache instead of waiting on a rebuild (Nov 28). Same OIDC
    check as the reminder run."""
    started = time.monotonic()
    try:
        retail_intel.rebuild_day("mixed", "all")
        retailer.insights("mixed", "all", fresh=True)
    except Exception as exc:  # BigQuery unavailable: yesterday's cache keeps serving
        raise HTTPException(503, UNAVAILABLE) from exc
    return {"ok": True, "seconds": round(time.monotonic() - started, 1)}
