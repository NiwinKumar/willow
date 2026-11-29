"""Next best actions (app/proactive.py) and Proof's watchlist (app/watchlist.py).

Included through the reminders router (app/routes/reminders_routes.py), whose scheduler run also
refreshes both overnight, so main.py is unchanged.
"""

from datetime import UTC, date, datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field

from app import campaigns, demo, proactive, watchlist
from app.auth import AuthUser, current_user
from app.settings import get_settings
from app.store import Store, get_store

router = APIRouter(tags=["proactive"])

DEMO_KEEP_S = 3600


def _today(raw: str | None) -> date:
    """The person's own day (it can be a day off UTC); UTC's when absent or unreadable."""
    utc = datetime.now(UTC).date()
    try:
        day = date.fromisoformat(raw) if raw else utc
    except ValueError:
        return utc
    return day if abs((day - utc).days) <= 1 else utc


@router.get("/me/proactive")
def my_actions(
    today: str | None = Query(default=None, description="the person's local day, YYYY-MM-DD"),
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> dict[str, Any]:
    """Up to 3 next best actions, each with its line, one-tap action and Wisp question."""
    out = proactive.compute(store, user.uid, _today(today), datetime.now(UTC))
    return {**out, "read_only": False}


class DismissBody(BaseModel):
    key: str = Field(min_length=3, max_length=96, pattern=r"^[a-z_]+:[A-Za-z0-9_-]+$")


@router.post("/me/proactive/dismiss", status_code=204)
def dismiss_action(
    body: DismissBody,
    today: str | None = Query(default=None),
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> Response:
    """Hide this action for proactive.DISMISS_DAYS days."""
    if body.key.split(":", 1)[0] not in proactive.PRIORITY:
        raise HTTPException(422, {"code": "bad_request", "message": "Unknown action."})
    proactive.dismiss(store, user.uid, body.key, _today(today))
    return Response(status_code=204)


@router.get("/demo/proactive")
def demo_actions(store: Store = Depends(get_store)) -> dict[str, Any]:
    """The demo journey's actions, read-only, as of her last check-in (a finished recording).
    One computation an hour shared by every judge; nothing is stored on her account."""
    uid = get_settings().demo_user_id

    def run() -> dict[str, Any]:
        days = [proactive._day(d.get("created_at")) for _, d in store.sessions_list(uid)]
        as_of = max((d for d in days if d), default=datetime.now(UTC).date())
        return proactive.compute(store, uid, as_of, datetime.now(UTC), save=False)

    out = demo._cached(f"proactive:{uid}", DEMO_KEEP_S, run)
    return {**out, "read_only": True}


@router.get("/proof/watchlist")
def proof_watchlist(
    brand: str | None = Query(default=None, max_length=80),
    user: AuthUser = Depends(current_user),
    store: Store = Depends(get_store),
) -> dict[str, Any]:
    """Proof's overnight watchlist for this account (a brand's products, or the whole range)."""
    try:
        return watchlist.compute(store, user.uid, brand or None, datetime.now(UTC))
    except campaigns.Unavailable as exc:
        raise HTTPException(
            503, {"code": "unavailable", "message": "Proof's data isn't ready yet."}
        ) from exc
