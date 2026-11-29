"""Propose product variant groups for seed/product_variants.json (app/variants.py).

    cd api && uv run python scripts/propose_variants.py            # embeds, prints, writes the seed
    cd api && uv run python scripts/propose_variants.py --dry-run  # print only

Gemini text embeddings (gemini-embedding-2, as scripts/embed_catalog.py) of "brand, name,
category" PROPOSE pairs inside one brand whose cosine is at least MIN_COSINE; the code then
CONFIRMS each pair with app.variants.confirm (same brand after alias, same category, same name
without its size / pack / skin-type suffix, same key actives). Only proposed AND confirmed pairs
are merged. Groups are the connected pairs; the canonical product is the full record with the
shortest name. Read the printed groups and the rejected pairs, then commit the file: it is the
reviewed merge map. Embeddings are cached in --cache so a re-run costs nothing.
"""

import argparse
import json
import math
import sys
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from embed_catalog import embed  # noqa: E402

from app import catalog, variants  # noqa: E402

MIN_COSINE = 0.9


def text_of(p: dict) -> str:
    return f"{p['brand']} {p['name']} ({p['category'].replace('_', ' ')})"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--cache", type=Path, default=None, help="JSON file of embeddings to reuse")
    ap.add_argument("--workers", type=int, default=8)
    args = ap.parse_args()

    by_brand: dict[str, list[dict]] = defaultdict(list)
    for p in catalog.products():
        by_brand[catalog.fold(p["brand"])].append(p)
    pool = [p for ps in by_brand.values() if len(ps) > 1 for p in ps]
    cache = json.loads(args.cache.read_text()) if args.cache and args.cache.exists() else {}
    todo = [p for p in pool if cache.get(p["product_id"], {}).get("t") != text_of(p)]
    print(f"{len(pool)} products in brands with 2+, {len(todo)} to embed", flush=True)
    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        for p, v in zip(todo, ex.map(lambda p: embed(text_of(p)), todo), strict=True):
            cache[p["product_id"]] = {"t": text_of(p), "v": v}
    if args.cache:
        args.cache.write_text(json.dumps(cache))

    parent: dict[str, str] = {}

    def find(x: str) -> str:
        while parent.setdefault(x, x) != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    proposed = confirmed = 0
    rejected: list[tuple[float, str, str]] = []
    cos: dict[tuple[str, str], float] = {}
    for ps in by_brand.values():
        for i, a in enumerate(ps):
            for b in ps[i + 1 :]:
                va, vb = cache[a["product_id"]]["v"], cache[b["product_id"]]["v"]
                score = sum(x * y for x, y in zip(va, vb, strict=True))
                if score < MIN_COSINE:
                    continue
                proposed += 1
                if variants.confirm(a, b):
                    confirmed += 1
                    parent[find(a["product_id"])] = find(b["product_id"])
                    cos[(a["product_id"], b["product_id"])] = score
                else:
                    rejected.append((score, text_of(a), text_of(b)))
    by_id = {p["product_id"]: p for p in catalog.products()}
    groups: dict[str, list[str]] = defaultdict(list)
    for pid in list(parent):
        groups[find(pid)].append(pid)
    out = []
    for ids in groups.values():
        ps = sorted(
            (by_id[i] for i in ids),
            key=lambda p: (not catalog.is_full(p), len(p["name"]), p["product_id"]),
        )
        canon, rest = ps[0], ps[1:]
        low = min((s for (a, b), s in cos.items() if a in ids and b in ids), default=math.nan)
        out.append(
            {
                "brand": canon["brand"],
                "canonical": canon["product_id"],
                "variants": sorted(p["product_id"] for p in rest),
                "names": [canon["name"], *(p["name"] for p in rest)],
                "min_cosine": round(low, 3),
            }
        )
    out.sort(key=lambda g: (g["brand"], g["canonical"]))
    print(f"proposed {proposed} pairs, confirmed {confirmed}, {len(out)} groups")
    for g in out:
        print(f"  {g['brand']}: {g['names']}  (cos>={g['min_cosine']})")
    print(f"\nrejected by the rules ({len(rejected)}), highest cosine first:")
    for s, a, b in sorted(rejected, reverse=True)[:60]:
        print(f"  {s:.3f}  {a}  ~  {b}")
    if not args.dry_run:
        doc = {
            "built_at": datetime.now(UTC).date().isoformat(),
            "note": "reviewed by hand; proposed by scripts/propose_variants.py (embedding) and "
            "confirmed by app/variants.confirm",
            "groups": out,
        }
        variants.VARIANTS_PATH.write_text(json.dumps(doc, indent=1, ensure_ascii=False) + "\n")
        print(f"wrote {len(out)} groups to {variants.VARIANTS_PATH}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
