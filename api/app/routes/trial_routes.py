"""Split-face trials (docs/CONTRACT.md "Split-face trials", app/trial.py).

users/{uid}/trials/{trial_id}:
  {id, entry_id, product_id, name, brand, side: right|left, started_at (YYYY-MM-DD), weeks,
   readings: [reading id], protocol: {steps, keep_same, invalid_if, rules, patch_test | null,
   caveats, why | null, source: gemini|template}, from_why: {session_id, metric_id} | null,
   status: active|ended, ended_at | null, created_at, updated_at}

The trial is the plan; the measurements stay ordinary face check-ins, and every read works the
analysis out from them again (nothing measured is stored on the trial).
"""

from datetime import UTC, date, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator

from app import catalog, limits, trial
from app.auth import AuthUser, current_user
from app.store import Store, get_store, iso

router = APIRouter(prefix="/v1", tags=["trials"])


class WhyRef(BaseModel):
    """The why sheet's offer this trial comes from: the check-in and the reading. The reason is
    read back from the check-in's kept answer (trial.why_context), never taken from the client."""

    session_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    metric_id: str = Field(pattern=r"^[a-z_]{2,32}$")


class TrialIn(BaseModel):
    entry_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    why: WhyRef | None = None
    # the person's own day (it can be ahead of UTC); null: today in UTC
    started_at: date | None = None

    @field_validator("started_at")
    @classmethod
    def _not_future(cls, v: date | None) -> date | None:
        if v is not None and v > datetime.now(UTC).date() + timedelta(days=1):
            raise ValueError("the date cannot be in the future")
        return v


def _out(doc: dict[str, Any]) -> dict[str, Any]:
    return {
        **doc,
        "created_at": iso(doc.get("created_at")),
        "updated_at": iso(doc.get("updated_at")),
    }


def _err(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status, {"code": code, "message": message})


def _protocol(
    store: Store,
    uid: str,
    product: dict,
    others: list[dict],
    allowed: list[str],
    context: dict | None,
):
    """Gemini's protocol within the daily cap; past it (or when Gemini fails) the template."""
    try:
        limits.take(store, uid, "trial_plan")
    except HTTPException:
        lead = trial.lead_with(allowed, context)
        return trial.template(product["name"], lead, trial.window(product), context)
    out = trial.write_plan(product, others, allowed, context)
    if out["source"] == "template":
        limits.refund(store, uid, "trial_plan")
    return out


def protocol_doc(
    plan: dict[str, Any], product: dict, others: list[dict], entry: dict, start: date
) -> dict[str, Any]:
    """The stored protocol: the plan's words plus code's fixed rules, patch test and caveats."""
    caveats = []
    used = (start - date.fromisoformat(str(entry.get("started_at") or start)[:10])).days
    if used >= 7:
        caveats.append(trial.ALREADY_USING.format(days=used))
    fresh = trial.new_actives(product, others)
    return {
        "steps": plan["steps"],
        "keep_same": plan["keep_same"],
        "invalid_if": plan["invalid_if"],
        "rules": trial.FIXED_RULES,
        "patch_test": trial.PATCH_NOTE.format(actives=", ".join(fresh)) if fresh else None,
        "caveats": caveats,
        "why": plan.get("why"),
        "source": plan["source"],
    }


@router.get("/trials")
def list_trials(
    user: AuthUser = Depends(current_user), store: Store = Depends(get_store)
) -> dict[str, Any]:
    """Every trial, the running one first, each with its analysis."""
    sessions = store.sessions_list(user.uid)
    rows = [d for _, d in store.trials_list(user.uid)]
    rows.sort(key=lambda d: d["started_at"], reverse=True)
    rows.sort(key=lambda d: d["status"] != "active")
    return {"trials": [{**_out(d), "analysis": trial.analyze(d, sessions)} for d in rows]}


@router.get("/trials/example")
def example_trial(user: AuthUser = Depends(current_user)) -> dict[str, Any]:
    """A worked example from simulated numbers, labelled `simulated: true` (never measured)."""
    return trial.example()


@router.post("/trials")
def start_trial(
    body: TrialIn, user: AuthUser = Depends(current_user), store: Store = Depends(get_store)
) -> dict[str, Any]:
    entry = store.routine_get(user.uid, body.entry_id)
    if entry is None or entry.get("ended_at"):
        raise _err(404, "not_found", "That product is not in your routine.")
    product = catalog.by_id(entry.get("product_id") or "")
    if product is None:
        raise _err(422, "not_testable", "Only products from Willow's catalog can be tested.")
    allowed = trial.readings_for(product)
    if not allowed:
        raise _err(
            422,
            "not_testable",
            "What this product is for is not something Willow reads on each side of the face.",
        )
    trials = store.trials_list(user.uid)
    if any(d["status"] == "active" for _, d in trials):
        raise _err(409, "trial_running", "A trial is already running. End it to start another.")
    if len(trials) >= trial.MAX_TRIALS:
        raise _err(409, "too_many", f"That is {trial.MAX_TRIALS} trials, the most Willow keeps.")
    others = [
        {**d, "name": d.get("custom_name") or d.get("name")}
        for eid, d in store.routine_list(user.uid)
        if eid != body.entry_id and not d.get("ended_at")
    ]
    context = None
    if body.why:
        doc = store.session_get(user.uid, body.why.session_id)
        context = trial.why_context(doc, body.why.metric_id, body.entry_id)
        if context and not trial.testable(product, context["metric_id"]):
            context = None
    plan = _protocol(store, user.uid, product, others, allowed, context)
    start = body.started_at or datetime.now(UTC).date()
    now = datetime.now(UTC)
    tid = trial.new_id()
    doc = {
        "id": tid,
        "entry_id": body.entry_id,
        "product_id": product["product_id"],
        "name": product["name"],
        "brand": product.get("brand"),
        "side": trial.pick_side(),
        "started_at": start.isoformat(),
        "weeks": plan["weeks"],
        "readings": plan["watch"],
        "protocol": protocol_doc(plan, product, others, entry, start),
        "from_why": (
            {"session_id": body.why.session_id, "metric_id": context["metric_id"]}
            if body.why and context
            else None
        ),
        "status": "active",
        "ended_at": None,
        "created_at": now,
        "updated_at": now,
    }
    store.trial_set(user.uid, tid, doc)
    return {**_out(doc), "analysis": trial.analyze(doc, store.sessions_list(user.uid))}


@router.get("/trials/{trial_id}")
def get_trial(
    trial_id: str, user: AuthUser = Depends(current_user), store: Store = Depends(get_store)
) -> dict[str, Any]:
    doc = store.trial_get(user.uid, trial_id)
    if doc is None:
        raise _err(404, "not_found", "trial not found")
    return {**_out(doc), "analysis": trial.analyze(doc, store.sessions_list(user.uid))}


@router.post("/trials/{trial_id}/end")
def end_trial(
    trial_id: str, user: AuthUser = Depends(current_user), store: Store = Depends(get_store)
) -> dict[str, Any]:
    """End a running trial today (ending an ended one changes nothing)."""
    doc = store.trial_get(user.uid, trial_id)
    if doc is None:
        raise _err(404, "not_found", "trial not found")
    if doc["status"] == "active":
        now = datetime.now(UTC)
        ended = max(now.date().isoformat(), doc["started_at"])
        doc.update(status="ended", ended_at=ended, updated_at=now)
        store.trial_set(user.uid, trial_id, doc)
    return {**_out(doc), "analysis": trial.analyze(doc, store.sessions_list(user.uid))}
