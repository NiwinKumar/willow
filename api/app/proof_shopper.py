"""Willow Proof inside the shopper app (Dec 2, item 11).

Two public reads over the evidence shoppers already see (cohort=mixed, range=all, the same
`retail_intel.eligibility_all()` the sponsored card is gated on):

- `tiers(ids)`: the Proof tier and claim-ready evidence line of the products a person is looking at
  (their routine rows, the product sheet, catalog search), so a "Proven" chip can sit on them.
- `picks(goals, exclude, skin_type)`: "Proven for your goals", the Proven products whose evidence
  covers the person's goals (and skin type), ranked by measured outcomes only: how many of their
  goals it covers, then the lower end of its lift, then how many people measured it. A campaign
  never changes this list (the paid card is separate and labelled Sponsored).

Nothing here is personal: the caller sends goals and product ids, and the answer is aggregate
evidence, so the routes need no sign-in (like the other Proof views) and work in the demo journey.
"""

from typing import Any

from app import retail_intel, variants

SHOWN_TIERS = ("proven", "promising")
MAX_IDS = 120
MAX_PICKS = 6


def _shelf() -> dict[str, dict[str, Any]]:
    """{canonical product id: eligibility entry + the product row's numbers} for Proven and
    Promising products. Both views are cached per data version and day in retail_intel."""
    rows = {r["product_id"]: r for r in retail_intel.products().get("products") or []}
    out: dict[str, dict[str, Any]] = {}
    for e in retail_intel.eligibility_all():
        if e.get("tier") not in SHOWN_TIERS:
            continue
        r = rows.get(e["product_id"], {})
        out[e["product_id"]] = {
            **e,
            "image_url": r.get("image_url"),
            "category": r.get("category") or "",
            "n": r.get("n") or 0,
            "lift_lo": r.get("lift_lo"),
        }
    return out


def cohort_label() -> str:
    return retail_intel.cohort_label(retail_intel.products().get("cohort") or {})


def tiers(ids: list[str]) -> dict[str, Any]:
    """{products: {asked id: {tier, n, evidence}}, cohort_label}; ids without a Proven or
    Promising tier are left out. A variant's id answers with its product's evidence."""
    shelf = _shelf()
    out: dict[str, dict[str, Any]] = {}
    for pid in dict.fromkeys(ids[:MAX_IDS]):
        e = shelf.get(variants.canonical_id(pid))
        if e:
            out[pid] = {"tier": e["tier"], "n": e["n"], "evidence": e.get("evidence") or ""}
    return {"products": out, "cohort_label": cohort_label()}


def picks(
    goals: list[str], exclude: list[str], skin_type: str | None = None, limit: int = 3
) -> dict[str, Any]:
    """{picks: [{product_id, product, brand, image_url, category, n, goals, evidence}],
    cohort_label}: Proven products for these goals, none of `exclude` (their routine)."""
    wanted = set(goals)
    if not wanted:
        return {"picks": [], "cohort_label": cohort_label()}
    skip = {variants.canonical_id(p) for p in exclude}
    found = []
    for pid, e in _shelf().items():
        if e["tier"] != "proven" or pid in skip:
            continue
        matched = [g for g in e.get("goals") or [] if g in wanted]
        if not matched:
            continue
        if skin_type and skin_type not in (e.get("skin_types") or []):
            continue
        found.append((len(matched), e.get("lift_lo") or 0.0, e["n"], pid, matched, e))
    found.sort(key=lambda x: (-x[0], -x[1], -x[2], x[3]))
    return {
        "picks": [
            {
                "product_id": pid,
                "product": e["product"],
                "brand": e["brand"],
                "image_url": e["image_url"],
                "category": e["category"],
                "n": e["n"],
                "goals": matched,
                "evidence": e.get("evidence") or "",
            }
            for _, _, _, pid, matched, e in found[: max(1, min(limit, MAX_PICKS))]
        ],
        "cohort_label": cohort_label(),
    }
