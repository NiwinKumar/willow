"""Product variants: one product sold as several catalog records ("Niacinamide 10% + Zinc 1%",
"... Serum", "... Serum for Oily Skin", "... Supersize Serum"). `seed/product_variants.json`
(reviewed by hand, proposed by scripts/propose_variants.py) names each group's canonical product
and its variants. At catalog load the canonical record lists its `variants`, each variant says
`variant_of`, search and brand lists show the canonical product only, and cohort outcomes are
pooled onto it (retailer.select). A product's id never changes; a variant id still resolves.

`confirm` is the code's rule for a merge, used by the script and by a test over the whole file:
the embedding only proposes. Same brand (after BRAND_ALIASES), same category, names equal once
the size / pack / skin-type suffix and a trailing category word are removed, and no key active
differing (an index record lists none, so it cannot differ).
"""

import json
import re
from functools import cache
from pathlib import Path
from typing import Any

VARIANTS_PATH = Path(__file__).resolve().parent.parent / "seed" / "product_variants.json"

# What a variant adds to the name, at its end, repeated until nothing is left to strip.
_SKIN = r"(?:all|oily|dry|combination|sensitive|normal|acne prone|dehydrated|mature)"
_NOISE = re.compile(
    rf"\s(?:for (?:{_SKIN})(?: and {_SKIN})* skin(?: types?)?"
    r"|supersize|super size|jumbo|mini|travel size|travel|refill|value size|family size"
    r"|\d+ pack|pack of \d+|\d+(?:\.\d+)? ?(?:ml|g|oz|fl oz)"
    r"|serum|cleanser|toner|moisturi[sz]er|sunscreen)$"
)
MIN_BASE_WORDS = 2


def base(p: dict[str, Any]) -> str:
    """The name without the variant words at its end ("niacinamide 10% zinc 1%")."""
    from app.catalog import fold

    out = fold(str(p.get("name") or "").replace("\u2122", ""))  # fold would read ™ as "tm"
    while (cut := _NOISE.sub("", out)) != out:
        out = cut
    return out


def _actives(p: dict[str, Any]) -> dict[str, float | None]:
    from app.catalog import fold

    return {fold(a["name"]): a.get("pct") for a in p.get("key_actives") or []}


def confirm(a: dict[str, Any], b: dict[str, Any]) -> str | None:
    """None when the two records are not variants of one product, else why they are."""
    from app.catalog import brand_name, fold

    if a["product_id"] == b["product_id"]:
        return None
    if fold(brand_name(a["brand"])) != fold(brand_name(b["brand"])):
        return None
    if a["category"] != b["category"]:
        return None
    ba, bb = base(a), base(b)
    if ba != bb or len(ba.split()) < MIN_BASE_WORDS:
        return None
    xa, xb = _actives(a), _actives(b)
    if xa and xb:  # an index record lists no actives: nothing to contradict
        if set(xa) != set(xb):
            return None
        if any(xa[k] is not None and xb[k] is not None and xa[k] != xb[k] for k in xa):
            return None
    return f"same brand, category, name '{ba}' and actives {sorted(xa or xb) or 'none listed'}"


@cache
def _file() -> dict[str, list[str]]:
    """canonical id -> its variants' ids, from the reviewed file."""
    if not VARIANTS_PATH.exists():
        return {}
    groups = json.loads(VARIANTS_PATH.read_text())["groups"]
    return {g["canonical"]: list(g["variants"]) for g in groups}


@cache
def canonical_of() -> dict[str, str]:
    """variant id -> canonical id."""
    return {v: c for c, vs in _file().items() for v in vs}


def canonical_id(product_id: str) -> str:
    return canonical_of().get(product_id, product_id)


def annotate(products: tuple[dict[str, Any], ...]) -> tuple[dict[str, Any], ...]:
    """The catalog with `variants` on each canonical record and `variant_of` on each variant
    (only for ids the catalog has)."""
    by_id = {p["product_id"]: p for p in products}
    out = {pid: dict(p) for pid, p in by_id.items()}
    for canon, ids in _file().items():
        if canon not in out:
            continue
        mine = [i for i in ids if i in out and i != canon]
        for i in mine:
            out[i]["variant_of"] = canon
        out[canon]["variants"] = [
            {k: by_id[i].get(k) for k in ("product_id", "name", "size", "price")} for i in mine
        ]
    return tuple(out[p["product_id"]] for p in products)
