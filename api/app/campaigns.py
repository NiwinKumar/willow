"""Proof-gated promotion (docs/RETAILER_INSIGHTS.md "Proof-gated promotion").

A brand or retailer can pay to show a product in the consumer app's Routine page, but only a
product whose measured outcomes clear Willow's evidence bar (Proof tier `proven`), only for goals
that evidence covers, and a brand workspace only for its own brand. Money buys reach (a labelled
"Sponsored" card), never rank or eligibility: organic suggestions never read campaign data.

Eligibility comes from `app.retail_intel` (always cohort=mixed, range=all: the evidence consumers
see). The import is lazy and goes through `eligibility_of` / `eligibility_all`, the seam the tests
replace; without retail_intel the retailer endpoints answer 503 and nobody sees a sponsored card.
"""

import hashlib
import math
import secrets
from datetime import UTC, date, datetime, timedelta
from typing import Any

from fastapi import HTTPException

from app import catalog, cohort, proof_orgs, regions
from app.retailer import GOAL_LABEL, SKIN_LABEL
from app.store import Doc, Store, iso

MAX_ACTIVE = 3  # running (active, in date) campaigns per owner
# The holdout comparison (people with person-level outcomes, exposed vs holdout) waits for this many
# people in each group, as every other retail aggregate (retailer.MIN_GROUP). Delivery counts are
# ad events with no person attribute and no segment split: shown as counted.
MIN_GROUP = 10
COHORT_LABEL = "Willow cohort, includes simulated data"
DISCLOSURE = (
    "Brands pay to show a product here; only products that meet Willow's evidence bar can be "
    "shown, and payment never changes your recommendations. Ranking of your own recommendations "
    "is computed from measured outcomes only."
)
# Randomised holdout: this share of the people a campaign matches never see its card, so adoption
# among those who could see it (exposed) is compared with adoption among those who could not.
HOLDOUT_PCT = 0.2
INCREMENTALITY_NOTE = (
    "Adoption lift vs a randomised holdout. Skin-outcome lift for adopters appears once they "
    "reach week 8."
)


class Unavailable(Exception):
    """The evidence (retail_intel / BigQuery) cannot be read right now."""


def _intel():
    try:
        from app import retail_intel  # slice A; imported lazily so this module stands alone
    except ImportError as exc:
        raise Unavailable("retail_intel missing") from exc
    return retail_intel


def eligibility_of(product_id: str) -> dict[str, Any] | None:
    """{product_id, product, brand, tier, eligible, reasons, goals, skin_types, evidence}."""
    intel = _intel()
    try:
        return intel.product_eligibility(product_id)
    except Exception as exc:  # BigQuery unavailable
        raise Unavailable(str(exc)) from exc


def eligibility_all() -> list[dict[str, Any]]:
    intel = _intel()
    try:
        return list(intel.eligibility_all())
    except Exception as exc:
        raise Unavailable(str(exc)) from exc


# -- a campaign that tests a Discover finding (app/discover.py) ----------------------------------

# The Discover segments a campaign audience can express: a skin type (skin_types) or a goal (goals).
# Region, skin-tone band and routine size have no audience field (a campaign never targets by tone).
AUDIENCE_OF = {"skin_type": "skin_types", "goal": "goals"}


def discover_finding(cohort_: str, range_: str, cell: str) -> dict[str, Any] | None:
    """The confirmed 'better' Discover card for this cell under that filter now (None: not, or no
    longer, confirmed). The seam the tests replace; imported lazily as retail_intel is."""
    try:
        from app import discover

        view = discover.discover(cohort_, range_)
    except Exception as exc:  # BigQuery or the facts unavailable
        raise Unavailable(str(exc)) from exc
    return next(
        (
            c
            for c in (view or {}).get("confirmed") or []
            if c["cell"] == cell and c["direction"] == "better"
        ),
        None,
    )


def finding_source(
    card: dict[str, Any],
    product_id: str,
    goals: list[str],
    skin_types: list[str],
    cohort_: str,
    range_: str,
) -> Doc:
    """What the campaign stores about the finding it tests (its numbers and citation are the
    card's, never the client's). ValueError(why) when the campaign is not a test of it: a product
    outside the finding (its product, or one of its category's or trait's products), a segment
    no audience field expresses, or an audience wider than the segment."""
    subject = card["subject"]
    if product_id not in {subject.get("product_id"), *(subject.get("product_ids") or [])}:
        raise ValueError("The finding is about another product.")
    field = AUDIENCE_OF.get(card["dim"])
    if field is None:
        raise ValueError("A campaign can target a skin type or a goal, not this segment.")
    chosen = skin_types if field == "skin_types" else goals
    if chosen != [card["value"]]:
        raise ValueError(
            f"To test the finding, the audience must be only {card['value_label'].lower()}."
        )
    return {
        "kind": "discover",
        "cell": card["cell"],
        "direction": card["direction"],
        "dim": card["dim"],
        "value": card["value"],
        "segment": card["value_label"],
        "diff": card["diff"],
        "lo": card["lo"],
        "hi": card["hi"],
        "p_adj": card["p_adj"],
        "n_in": card["n_in"],
        "n_rest": card["n_rest"],
        "cohort": cohort_,
        "range": range_,
        "citation": card["citation"],
    }


def unavailable() -> HTTPException:
    return HTTPException(
        503, {"code": "insights_unavailable", "message": "Insights are unavailable right now."}
    )


def now() -> datetime:
    return datetime.now(UTC)


def today() -> date:
    return now().date()


def _aware(v: Any) -> datetime | None:
    if isinstance(v, datetime):
        return v if v.tzinfo else v.replace(tzinfo=UTC)
    if isinstance(v, str):
        return _aware(datetime.fromisoformat(v.replace("Z", "+00:00")))
    return None


def status_of(doc: Doc, at: datetime | None = None) -> str:
    """Stored active|paused; `ended` once ends_at has passed (or the owner ended it early, which
    moves ends_at to that moment), whatever was stored."""
    end = _aware(doc.get("ends_at"))
    if end is not None and (at or now()) >= end:
        return "ended"
    return doc.get("status") or "paused"


def running(doc: Doc, at: datetime | None = None) -> bool:
    at = at or now()
    start = _aware(doc.get("starts_at"))
    return status_of(doc, at) == "active" and (start is None or start <= at)


# -- retailer side -----------------------------------------------------------------------------


def workspaces() -> set[str]:
    return {"retailer", *(p["brand"] for p in catalog.products())}


def check(
    product: dict[str, Any], workspace: str, goals: list[str], skin_types: list[str]
) -> list[str]:
    """Why this product cannot be promoted with these goals and skin types from this workspace
    ([] = it can). Skin types must be among the eligible ones; [] means all of those."""
    elig = eligibility_of(product["product_id"])
    reasons: list[str] = []
    if not catalog.is_full(product):
        # a sponsored card is a suggestion, and a suggestion has to be checked
        reasons.append("Only products with their full ingredient list in Willow can be promoted.")
    if not elig or not elig.get("eligible") or elig.get("tier") != "proven":
        reasons.append("Only products rated Proven can be promoted.")
        reasons += [r for r in (elig or {}).get("reasons") or [] if r not in reasons]
    else:
        outside = [g for g in goals if g not in set(elig.get("goals") or [])]
        if outside:
            labels = ", ".join(GOAL_LABEL.get(g, g) for g in outside)
            reasons.append(f"The evidence does not cover these goals: {labels}.")
        allowed = set(elig.get("skin_types") or [])
        if not allowed:
            reasons.append("No skin type has enough evidence for this product yet.")
        elif off := [t for t in skin_types if t not in allowed]:
            labels = ", ".join(SKIN_LABEL.get(t, t).lower() for t in off)
            reasons.append(f"The evidence does not cover these skin types: {labels}.")
    if workspace != "retailer" and workspace != product["brand"]:
        reasons.append("A brand workspace can only promote its own brand's products.")
    return reasons


def authorize(
    store: Store, uid: str, product: dict[str, Any], workspace: str, org_id: str | None = None
) -> proof_orgs.Member:
    """Who may create a campaign (Proof by Willow organisations, app/proof_orgs.py): a member
    with the analyst role or higher of the retailer org, or of the brand org that owns the
    product's brand. `org_id` picks the membership; without it, the one that fits the workspace
    (a brand workspace prefers its brand org), a real membership before a demo one. 403 for
    anyone without such a membership, anonymous guests included."""
    rows = [
        m
        for d in proof_orgs.memberships(store, uid)
        if (m := proof_orgs.membership(store, uid, d["org_id"])) and m.at_least("analyst")
    ]
    if org_id is not None:
        rows = [m for m in rows if m.org_id == org_id]
    if not rows:
        raise proof_orgs.forbidden(
            "Creating a campaign needs the analyst role in an organisation. Choose one with "
            "Try as first."
        )
    mine = [m for m in rows if proof_orgs.owns_brand(m.org, product["brand"])]
    if not mine:
        raise proof_orgs.forbidden(
            "A brand organisation can only promote its own brand's products."
        )

    def fit(m: proof_orgs.Member) -> tuple[int, int]:
        wants_brand = workspace != "retailer"
        return (int((m.org["kind"] == "brand") != wants_brand), int(m.demo))

    return min(mine, key=fit)


def is_demo(doc: Doc) -> bool:
    """A campaign made under a demo membership. One made before organisations existed (no
    `demo` field) came through the open door and counts as demo too: never shown to real users."""
    return bool(doc.get("demo", True))


def is_sample(doc: Doc) -> bool:
    """A sample campaign (app/dev_seed.py): simulated history for the demo pages. Display only:
    never served, never counted against MAX_ACTIVE, never blocks a product (live_on)."""
    return bool(doc.get("sample"))


def active_count(store: Store, uid: str, exclude: str | None = None) -> int:
    at = now()
    return sum(
        1
        for cid, d in store.campaigns_of(uid)
        if cid != exclude and not is_sample(d) and status_of(d, at) == "active"
    )


def live_on(
    store: Store,
    uid: str,
    product_id: str,
    instance: str | None = None,
    exclude: str | None = None,
) -> bool:
    """Whether this product already has a live campaign (active, running or scheduled) in the same
    place: this owner's, or (`instance`) a real one of their Proof instance's team. Two at once
    would share shoppers, so neither holdout comparison would be clean. Demo campaigns of other
    guests never count: each guest sees only their own."""
    at = now()
    return any(
        cid != exclude
        and d.get("product_id") == product_id
        and not is_sample(d)
        and status_of(d, at) == "active"
        and (
            d.get("owner_uid") == uid
            or (instance is not None and not is_demo(d) and d.get("instance") == instance)
        )
        for cid, d in store.campaigns_active()
    )


def retailer_runs(store: Store, uid: str, member: proof_orgs.Member) -> list[tuple[str, Doc]]:
    """For a brand seat: the campaigns its instance's retailer ran on the brand's products, shown
    read-only ("Run by <retailer>"). Without them the brand seat said a product "has never had a
    campaign" while the retailer seat showed a finished one on it (finals, Nov 29). The retailer
    seat's campaigns this person made themselves (demo and sample ones included: one person tries
    both seats), and real ones of the instance's retailer team. Real campaigns of other people
    are read from the running ones only (no store query by instance yet)."""
    if member.org["kind"] != "brand":
        return []
    retailer = proof_orgs.retailer_of(member.instance)
    if retailer is None:
        return []
    found = {cid: d for cid, d in store.campaigns_of(uid) if d.get("org_id") == retailer["id"]}
    for cid, d in store.campaigns_active():
        if not is_demo(d) and d.get("org_id") == retailer["id"]:
            found.setdefault(cid, d)
    return [
        (cid, d)
        for cid, d in found.items()
        if proof_orgs.owns_brand(
            member.org, (catalog.by_id(d["product_id"]) or {}).get("brand", "")
        )
    ]


def already_running() -> HTTPException:
    return HTTPException(
        409,
        {
            "code": "already_running",
            "message": (
                "This product already has a running campaign; end it or wait for its result."
            ),
        },
    )


def too_many() -> HTTPException:
    return HTTPException(
        429,
        {
            "code": "too_many_active",
            "message": f"{MAX_ACTIVE} campaigns are already running. Pause or end one first.",
        },
    )


def create(
    store: Store,
    uid: str,
    product: dict[str, Any],
    workspace: str,
    goals: list[str],
    skin_types: list[str],
    days: int,
    holdout_pct: float | None = None,
    *,
    member: proof_orgs.Member | None = None,
    source: Doc | None = None,
) -> tuple[str, Doc]:
    """`member`: the membership it was created under (authorize). Without one (an AutoCampaign
    rule starting it) the campaign is demo unless its owner has a real membership. `source`: the
    Discover finding it tests (finding_source), else None."""
    at = now()
    demo = member.demo if member else not proof_orgs.has_real_membership(store, uid)
    doc: Doc = {
        "owner_uid": uid,
        "workspace": workspace,
        "org_id": member.org_id if member else None,
        "instance": member.instance if member else None,
        "demo": demo,
        "product_id": product["product_id"],
        "goals": goals,
        "skin_types": skin_types,
        "placement": "routine",
        "status": "active",
        "days": days,
        "holdout_pct": HOLDOUT_PCT if holdout_pct is None else holdout_pct,
        "source": source,
        "starts_at": at,
        "ends_at": at + timedelta(days=days),
        "created_at": at,
        "updated_at": at,
    }
    cid = f"c_{secrets.token_hex(6)}"
    store.campaign_set(cid, doc)
    return cid, doc


def stats(store: Store, cid: str, doc: Doc) -> dict[str, Any]:
    """Totals and one row per day from the start to today (or the end). Delivery counts (each
    person counts once a day for each kind) carry no person attribute and are never split by goal
    or skin type, so they are shown as counted, as standard ad reporting. `reach` is unique people:
    members whose first impression of this campaign was recorded (one per person, ever). Only the
    holdout comparison waits for 10 people per group."""
    rows = {day: d for day, d in store.campaign_days(cid)}
    start = (_aware(doc.get("starts_at")) or now()).date()
    end = (_aware(doc.get("ends_at")) or now()).date()
    last = min(today(), end - timedelta(days=1) if end > start else start)
    daily, totals = [], dict.fromkeys(("impressions", "clicks", "adds"), 0)
    day = start
    while day <= last:
        d = rows.get(day.isoformat(), {})
        row = {"day": day.isoformat()}
        for k in totals:
            n = int(d.get(k) or 0)
            totals[k] += n
            row[k] = n
        daily.append(row)
        day += timedelta(days=1)
    # days outside the window (clock edges) still count in the totals
    for key, d in rows.items():
        if not (start.isoformat() <= key <= last.isoformat()):
            for k in totals:
                totals[k] += int(d.get(k) or 0)
    imp = totals["impressions"]
    tally = doc.get("tally") if is_sample(doc) else None
    if tally:  # a sample campaign (app/dev_seed.py) stores its group counts, not its people
        reach = int(tally["reach"])
        inc = incrementality_of(
            {g: (int(tally[g]["n"]), int(tally[g]["added"])) for g in ("exposed", "holdout")}
        )
    else:
        members = store.campaign_members(cid)
        reach = sum(1 for m in members if m.get("seen"))
        inc = incrementality(members)
    return {
        "reach": reach,
        "impressions": imp,
        "clicks": totals["clicks"],
        "adds": totals["adds"],
        "ctr": round(totals["clicks"] / imp, 3) if imp else None,
        "daily": daily,
        "incrementality": inc,
        "incrementality_note": INCREMENTALITY_NOTE,
    }


def _rate(added: int, n: int) -> float:
    return round(added / n, 2)


def incrementality(members: list[Doc]) -> dict[str, Any] | None:
    """Adoption among people the campaign matched who could see its card (exposed) vs the
    randomised holdout who could not; null until both groups have 10 people. Within groups of 10 or
    more, the count and rate are shown as every retail rate is (a rate of n >= 10). Lift CI: the
    difference of two proportions +- 1.96 * sqrt(p1(1-p1)/n1 + p2(1-p2)/n2), to 2 dp."""
    groups = {g: [m for m in members if m.get("group") == g] for g in ("exposed", "holdout")}
    return incrementality_of(
        {g: (len(ms), sum(1 for m in ms if m.get("added"))) for g, ms in groups.items()}
    )


def incrementality_of(counts: dict[str, tuple[int, int]]) -> dict[str, Any] | None:
    """incrementality() from {group: (people, added)} counts."""
    if any(n < MIN_GROUP for n, _ in counts.values()):
        return None
    out: dict[str, Any] = {}
    p: dict[str, float] = {}
    for g, (n, added) in counts.items():
        p[g] = added / n
        out[g] = {"n": n, "added": added, "rate": _rate(added, n)}
    n1, n2 = counts["exposed"][0], counts["holdout"][0]
    diff = p["exposed"] - p["holdout"]
    half = 1.96 * math.sqrt(
        p["exposed"] * (1 - p["exposed"]) / n1 + p["holdout"] * (1 - p["holdout"]) / n2
    )
    return out | {
        "lift": round(diff, 2),
        "lift_lo": round(diff - half, 2),
        "lift_hi": round(diff + half, 2),
    }


def view(store: Store, cid: str, doc: Doc, run_by: str | None = None) -> dict[str, Any]:
    product = catalog.by_id(doc["product_id"]) or {}
    return {
        "id": cid,
        # another organisation's campaign on this seat's products (retailer_runs): its name, and
        # the seat can only read it
        "run_by": run_by,
        "workspace": doc["workspace"],
        "org_id": doc.get("org_id"),
        "demo": is_demo(doc),
        "sample": is_sample(doc),
        "product_id": doc["product_id"],
        "goals": list(doc.get("goals") or []),
        "skin_types": list(doc.get("skin_types") or []),
        "placement": doc.get("placement", "routine"),
        "holdout_pct": doc.get("holdout_pct", HOLDOUT_PCT),
        # the Discover finding this campaign tests (finding_source), null for any other campaign
        "source": doc.get("source"),
        "status": status_of(doc),
        "days": doc.get("days"),
        "starts_at": iso(doc.get("starts_at")),
        "ends_at": iso(doc.get("ends_at")),
        "created_at": iso(doc.get("created_at")),
        # started by an AutoCampaign rule (app/autopilot.py): its id and name, else null
        "rule": {"id": doc["rule_id"], "name": doc.get("rule_name") or ""}
        if doc.get("rule_id")
        else None,
        "product": product.get("name"),
        "brand": product.get("brand"),
        "category": product.get("category"),
        "image_url": product.get("image_url"),
        "stats": stats(store, cid, doc),
    }


def end(store: Store, cid: str, doc: Doc) -> Doc:
    """End a campaign early: it stops at once and for good (it cannot be resumed). ends_at moves
    to now, so its stats and holdout comparison cover exactly the days it ran."""
    at = now()
    fields = {"status": "ended", "ends_at": at, "ended_early": True, "updated_at": at}
    store.campaign_update(cid, fields)
    return doc | fields


def delete_owned(store: Store, uid: str) -> None:
    """DELETE /v1/me: the person's campaigns, AutoCampaign rules and their activity go with the
    account."""
    for cid, _ in store.campaigns_of(uid):
        store.campaign_delete(cid)
    for rid, _ in store.rules_of(uid):
        store.rule_delete(rid)
    for aid, _ in store.activities_of(uid):
        store.activity_delete(aid)


# -- consumer side -----------------------------------------------------------------------------


def seen_id(uid: str, day: str) -> str:
    """The per-person, per-day dedupe key: a one-way hash, never the uid itself."""
    return hashlib.sha256(f"{uid}:{day}".encode()).hexdigest()[:32]


def rotation(uid: str, day: str, candidates: list[tuple[str, Doc]]) -> list[tuple[str, Doc]]:
    """Deterministic rotation: the candidates in id order, starting at hash(uid + day), so the
    same person sees the same campaign all day and the next day may see another."""
    if not candidates:
        return []
    ordered = sorted(candidates, key=lambda c: c[0])
    h = int(hashlib.sha256(f"{uid}{day}".encode()).hexdigest(), 16) % len(ordered)
    return ordered[h:] + ordered[:h]


def pick(uid: str, day: str, candidates: list[tuple[str, Doc]]) -> tuple[str, Doc] | None:
    return next(iter(rotation(uid, day, candidates)), None)


def member_id(uid: str) -> str:
    """Membership key: a one-way hash of the uid (the member doc never holds the uid)."""
    return hashlib.sha256(uid.encode()).hexdigest()[:32]


def group_of(cid: str, uid: str, holdout_pct: float) -> str:
    """Stable random assignment: hash(campaign_id + uid) as a fraction of 1 below the holdout
    share -> holdout. The same person is in the same group of a campaign forever."""
    u = int(hashlib.sha256(f"{cid}{uid}".encode()).hexdigest()[:13], 16) / 16**13
    return "holdout" if u < holdout_pct else "exposed"


def join(store: Store, cid: str, doc: Doc, uid: str, day: str) -> str:
    """Record this person's group once (create-if-absent); returns the group on record."""
    pct = doc.get("holdout_pct", HOLDOUT_PCT)
    member = {"group": group_of(cid, uid, pct), "first_day": day, "added": False}
    return store.campaign_member_join(cid, member_id(uid), member)["group"]


def attribute_add(store: Store, uid: str, product_id: str) -> None:
    """A product went into this person's routine by any path: every running campaign for it
    where they are a member (exposed or holdout) records the adoption once."""
    mid = member_id(uid)
    at = now()
    for cid, d in store.campaigns_active():
        if d.get("product_id") != product_id or is_sample(d) or not running(d, at):
            continue
        m = store.campaign_member_get(cid, mid)
        if m is not None and not m.get("added"):
            store.campaign_member_update(
                cid, mid, {"added": True, "added_day": at.date().isoformat()}
            )


def sponsored_opt_in(profile: dict[str, Any]) -> bool:
    """Sponsored cards are on only when the person switched them on (sponsored_opt_in_at, set by
    PUT /v1/me/profile with hide_sponsored false). A stored hide_sponsored false alone does not
    count: profile saves before the opt-in (Nov 2026) wrote false for everyone."""
    return bool(profile.get("sponsored_opt_in_at")) and profile.get("hide_sponsored") is False


def sponsored(store: Store, uid: str, guest: bool = False) -> dict[str, Any] | None:
    """The one sponsored card for this person today, or None (not turned on: sponsored cards are
    opt-in, on only with `sponsored_opt_in_at`, set when the person chose it; no goals, nothing that
    matches, or the evidence unavailable: no card rather than an unproven one). Demo campaigns
    (is_demo) reach guests only (`guest`: an anonymous account), never a real signed-in user."""
    profile = (store.user_get(uid) or {}).get("profile") or {}
    if not sponsored_opt_in(profile):
        return None
    goals = set(cohort.goals_of(profile.get("goals")))
    if not goals:
        return None
    skin = profile.get("skin_type")
    owned = {d.get("product_id") for _, d in store.routine_list(uid) if d.get("product_id")}
    at = now()
    matches = [
        (cid, d)
        for cid, d in store.campaigns_active()
        if running(d, at)
        and (guest or not is_demo(d))
        and not is_sample(d)
        and d.get("placement", "routine") == "routine"
        and d.get("product_id") not in owned
        and goals & set(d.get("goals") or [])
    ]
    evidence: dict[str, dict[str, Any]] = {}
    eligible = []
    for cid, d in matches:
        pid = d["product_id"]
        if pid not in evidence:
            try:
                evidence[pid] = eligibility_of(pid) or {}
            except Unavailable:
                return None
        e = evidence[pid]
        # skin types: the campaign's, or every skin type the evidence covers ([]); never "all"
        targets = d.get("skin_types") or e.get("skin_types") or []
        if (
            e.get("eligible")
            and e.get("tier") == "proven"
            and skin in targets
            and (p := catalog.by_id(pid))
            and catalog.is_full(p)
        ):
            eligible.append((cid, d))
    # A guest who launched a demo campaign themselves (the presenter's account at the finale) is
    # shown their own first: a preview of what they launched, so the card and the Proof dashboard
    # are the same campaign.
    if guest:
        eligible = [c for c in eligible if c[1].get("owner_uid") == uid] or eligible
    day = at.date().isoformat()
    # The first campaign in today's rotation whose randomised group for this person is
    # `exposed`; a holdout member gets no card for that campaign (the next one is tried).
    # Several eligible: those for products nearest to where the person shops are tried first
    # (app/regions.py), each distance in its own rotation.
    market = (profile.get("safety") or {}).get("market")
    near: dict[int, list[tuple[str, Doc]]] = {}
    for c in eligible:
        product = catalog.by_id(c[1]["product_id"]) or {}
        near.setdefault(regions.distance(product, market), []).append(c)
    tried = [c for d in sorted(near) for c in rotation(uid, day, near[d])]
    chosen = next((c for c in tried if join(store, *c, uid, day) == "exposed"), None)
    if chosen is None:
        return None
    cid, d = chosen
    product = catalog.by_id(d["product_id"]) or {}
    return {
        "campaign_id": cid,
        "product_id": d["product_id"],
        "product": product.get("name"),
        "brand": product.get("brand"),
        "image_url": product.get("image_url"),
        "category": product.get("category"),
        "evidence": evidence[d["product_id"]].get("evidence") or "",
        "cohort_label": COHORT_LABEL,
        "label": "Sponsored",
        # "Why am I seeing this?": what matched, from the person's own profile
        "matched": {
            "goals": sorted(goals & set(d.get("goals") or [])),
            "skin_type": skin,
        },
        "disclosure": DISCLOSURE,
    }


def record(store: Store, uid: str, cid: str, kind: str) -> bool:
    """Count one event. Each person counts once per day for each kind, and a click or an add only
    after that person was shown the card that day; an add only once the product is in their
    routine. Returns whether it counted."""
    doc = store.campaign_get(cid)
    if doc is None:
        raise HTTPException(404, {"code": "not_found", "message": "campaign not found"})
    if kind == "add":
        owned = {d.get("product_id") for _, d in store.routine_list(uid)}
        if doc["product_id"] not in owned:
            return False
    day = today().isoformat()
    counted = store.campaign_event(cid, day, seen_id(uid, day), kind)
    if counted and kind == "impression":
        # reach: the person's first impression of this campaign marks their membership once
        # (joined here if the card reached them without GET /v1/sponsored, so reach <= people)
        join(store, cid, doc, uid, day)
        mid = member_id(uid)
        member = store.campaign_member_get(cid, mid) or {}
        if not member.get("seen"):
            store.campaign_member_update(cid, mid, {"seen": True, "seen_day": day})
    return counted
