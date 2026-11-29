"""Product variants (app/variants.py, seed/product_variants.json): one canonical product with its
variants listed, search and cohort tables showing the canonical one only, outcomes pooled."""

import json
from datetime import date

from app import catalog, retailer, variants
from tests.test_retailer import TODAY, _raw_of, _use, _user

CANON = "the-ordinary-niacinamide-10-zinc-1"
SUPERSIZE = "the-ordinary-niacinamide-10-zinc-1-supersize-serum"
OILY = "the-ordinary-niacinamide-10-zinc-1-serum-for-oily-skin"


def test_the_ordinary_niacinamide_is_one_product_with_three_variants():
    canon = catalog.by_id(CANON)
    assert [v["product_id"] for v in canon["variants"]] == sorted(
        [
            "the-ordinary-niacinamide-10-zinc-1-serum",
            SUPERSIZE,
            OILY,
        ]
    )
    # a variant keeps its own id and record, and says whose variant it is
    assert catalog.by_id(SUPERSIZE)["variant_of"] == CANON
    assert variants.canonical_id(SUPERSIZE) == CANON
    assert variants.canonical_id(CANON) == CANON


def test_search_lists_the_canonical_product_only_and_still_finds_it_by_a_variants_name():
    ids = [p["product_id"] for p in catalog.search_all("the ordinary niacinamide zinc")]
    assert CANON in ids and not {SUPERSIZE, OILY} & set(ids)
    assert CANON in [p["product_id"] for p in catalog.search_all("niacinamide supersize")]
    assert not any(p.get("variant_of") for p in catalog.canonical_products())


def test_every_group_in_the_reviewed_file_passes_the_rules():
    groups = json.loads(variants.VARIANTS_PATH.read_text())["groups"]
    seen = []
    for g in groups:
        canon = catalog.by_id(g["canonical"])
        assert canon is not None and g["variants"]
        for vid in g["variants"]:
            assert variants.confirm(canon, catalog.by_id(vid)), (g["canonical"], vid)
        seen += [g["canonical"], *g["variants"]]
    assert len(seen) == len(set(seen)), "a product is in one group only"


def test_the_rules_keep_apart_what_is_not_the_same_product():
    by = {p["product_id"]: p for p in catalog.products()}

    def clone(pid, **kw):
        return {**by[pid], "product_id": pid + "-x", **kw}

    assert variants.confirm(by[CANON], clone(CANON, name="Niacinamide 10% + Zinc 1% 60ml"))
    # another strength, another brand, another category, another active: not variants
    assert not variants.confirm(by[CANON], clone(CANON, name="Niacinamide 5% + Zinc 1%"))
    assert not variants.confirm(by[CANON], clone(CANON, brand="Someone Else"))
    assert not variants.confirm(by[CANON], clone(CANON, category="cleanser"))
    assert not variants.confirm(by[CANON], clone(CANON, key_actives=[{"name": "retinol"}]))
    # a one-word base is too little to merge on
    assert not variants.confirm(clone(CANON, name="Serum"), clone(CANON, name="Mini Serum"))


def test_cohort_outcomes_of_the_variants_are_pooled_with_rates_from_counts():
    metric = retailer.product_targets(catalog.by_id(CANON))[0]
    users = [_user(i) for i in range(24)]
    # 10 people on the canonical product (5 improved), 10 on the supersize variant (2 improved)
    routine = [_use(i, CANON) for i in range(10)] + [_use(i, SUPERSIZE) for i in range(10, 20)]
    won = [*range(5), 10, 11]
    first = [{"user_hash": f"u{i:02d}", "metric_id": metric, "improved_weeks": [8]} for i in won]
    raw = retailer.select(_raw_of(users, first=first, routine=routine), "mixed", "all", TODAY)
    assert {r["product_id"] for r in raw["routine"]} == {CANON}
    rows = retailer.aggregate(raw)["products"]
    row = next(r for r in rows if r["product_id"] == CANON)
    assert (row["n"], row["rate"]) == (20, 0.35)  # 7 of 20, not the mean of 0.5 and 0.2
    assert not any(r["product_id"] == SUPERSIZE for r in rows)


def test_a_person_on_two_variants_counts_once():
    users = [_user(i) for i in range(12)]
    routine = [_use(i, CANON) for i in range(12)] + [_use(0, OILY)]
    raw = retailer.select(_raw_of(users, routine=routine), "mixed", "all", date(2026, 10, 15))
    from app import retail_intel

    f = retail_intel.build_facts(raw)
    assert f.users_of[CANON].count("u00") == 1 and len(f.users_of[CANON]) == 12
