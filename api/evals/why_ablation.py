"""What Gemini adds to "Why did it change?": a planted-cause ablation (Nov 29).

    cd api && uv run python -m evals.why_ablation --n 100 --max-calls 120

Generates seeded person timelines from a simple person-series model: one reading, 5-10 weekly-ish
check-ins with that reading's real between-check-in noise (the MST-E instrument retest: median
band and median |change| / band per reading, web/src/data/evidence.json), 2-5 routine products
with start and stop dates and logged use, noted tags, and photo conditions (eye-white brightness,
sharpness, head turn). Each timeline has ONE planted cause (a targeted product started, a
targeted product stopped, the photos' light, a noted event) or none.

Each timeline is then explained twice through the same code path as production
(app/hypotheses.py): (a) the rule proposer (`by_rules`), (b) Gemini's proposal (`ask_gemini`,
validated by `valid` and `directions`; when Gemini fails the rule proposes, as in production).
Both go through `assess` (the tests plus Holm across the request). Scored: the planted cause
among the supported ("recall"), any other supported ("false fits"), the planted cause's rank
among the supported, and where one proposer found the cause and the other did not.

Gemini runs as in production (main model, fallback model on errors). A hard cap on model calls
(--max-calls) stops the run before it gets expensive.
"""

import argparse
import json
import random
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from statistics import mean
from types import SimpleNamespace
from typing import Any

from app import gemini, hypotheses
from app import why_stats as st
from app.settings import get_settings
from evals.run import Meter

ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = ROOT / "web" / "src" / "data" / "evidence.json"
RESULTS = Path(__file__).resolve().parent / "results"
D0 = date(2026, 8, 3)
SEED = 20261129
METRICS = (
    "blemishes", "pigment_spots", "redness", "lines", "dark_circles", "shine", "tone_evenness",
    "glow",
)  # fmt: skip
# Synthetic routine products: generic names, catalog concerns and key actives (app/catalog.py)
POOL = [
    ("Salicylic acid exfoliant", "exfoliant", ["acne_blemishes", "texture_pores", "oiliness_shine"],
     ["salicylic acid"]),
    ("Niacinamide serum", "serum", ["oiliness_shine", "uneven_tone"], ["niacinamide"]),
    ("Retinol serum", "serum", ["fine_lines", "texture_pores"], ["retinol"]),
    ("Vitamin C serum", "serum", ["dark_spots_pigmentation", "dullness"], ["ascorbic acid"]),
    ("Azelaic acid cream", "treatment", ["redness_sensitivity", "acne_blemishes"],
     ["azelaic acid"]),
    ("Ceramide moisturizer", "moisturizer", ["dryness_barrier"], ["ceramide np"]),
    ("Gel cleanser", "cleanser", ["oiliness_shine"], []),
    ("Caffeine eye cream", "eye_care", ["dark_circles"], ["caffeine"]),
    ("Sunscreen SPF 50", "sunscreen", ["dark_spots_pigmentation"], []),
    ("Tranexamic acid serum", "serum", ["dark_spots_pigmentation", "uneven_tone"],
     ["tranexamic acid"]),
    ("Benzoyl peroxide gel", "treatment", ["acne_blemishes"], ["benzoyl peroxide"]),
    ("Hydrating toner", "toner", ["dryness_barrier"], []),
]  # fmt: skip
TAGS = ("period", "stress_work", "sleep_poor", "travel", "sun", "diet_sugar")
# The planted causes over 100 timelines (scaled for other --n)
MIX = (("product_started", 30), ("product_stopped", 15), ("capture_conditions", 15),
       ("note_event", 10), ("none", 30))  # fmt: skip


def noise_model() -> dict[str, tuple[float, float]]:
    """metric -> (band, between-check-in SD) from the MST-E instrument retest. A difference of
    two readings with SD s has median |d| = 0.954 s, so s = median |change| / 0.954."""
    rows = json.loads(EVIDENCE.read_text())["instrument_retest"]["metrics"]
    return {
        m: (
            rows[m]["median_band"],
            rows[m]["median_delta_over_band"] * rows[m]["median_band"] / 0.954,
        )
        for m in METRICS
    }


def _product(i: int, row: tuple) -> tuple[str, dict[str, Any]]:
    name, category, concerns, actives = row
    e = {"name": name, "category": category, "started": None, "stopped": None,
         "concerns": list(concerns), "actives": list(actives), "zones": []}  # fmt: skip
    return f"r_{i:02d}", e


def timeline(k: int, cause: str, noise: dict[str, tuple[float, float]]) -> dict[str, Any]:
    """One seeded person: metric, points, products, logs and the planted cause."""
    rng = random.Random(SEED * 1000 + k)
    metric = METRICS[k % len(METRICS)]
    band, sd = noise[metric]
    n = rng.randint(5, 10)
    days, d = [], D0
    for _ in range(n):
        days.append(d)
        d += timedelta(days=rng.randint(6, 9))
    first, last = days[0], days[-1]
    better = -1 if metric not in ("dark_circles", "glow") else 1
    effect = rng.uniform(1.0, 2.0) * band  # a planted cause moves the reading 1-2 bands

    # 2-5 products; dates: most started before the series, some start or stop within it
    rows = rng.sample(POOL, rng.randint(2, 5))
    products = dict(_product(i, r) for i, r in enumerate(rows))
    for e in products.values():
        if rng.random() < 0.4:
            e["started"] = first + timedelta(days=rng.randint(3, max(4, (last - first).days - 3)))
        else:
            e["started"] = first - timedelta(days=rng.randint(10, 90))
        if rng.random() < 0.25:
            lo = max(e["started"], first) + timedelta(days=3)
            if lo < last:
                e["stopped"] = lo + timedelta(days=rng.randint(0, (last - lo).days))
    truth: dict[str, Any] = {"kind": cause}
    shift_from: date | None = None
    sign = 0.0
    if cause in ("product_started", "product_stopped"):
        aimed = [r for r in POOL if hypotheses.aimed_at(_product(0, r)[1], metric)]
        row = rng.choice(aimed)
        pid = next((p for p, e in products.items() if e["name"] == row[0]), None)
        if pid is None:
            pid, e = _product(len(products), row)
            products[pid] = e
        e = products[pid]
        # the date: at least 2 check-ins before it and 2 after its onset
        lo, hi = days[1] + timedelta(days=1), days[-3]
        when = lo + timedelta(days=rng.randint(0, max(0, (hi - lo).days)))
        onset = timedelta(days=rng.choice((0, 0, 7, 14)))
        if cause == "product_started":
            e["started"], e["stopped"], sign = when, None, better
        else:
            e["started"], e["stopped"], sign = (
                first - timedelta(days=rng.randint(30, 120)),
                when,
                -better,
            )
        shift_from = when + onset
        truth["product_id"] = pid
    light = [rng.gauss(72, 2.0) for _ in days]
    if cause == "capture_conditions":  # the photos' light drifts and the reading follows it
        drift = rng.uniform(4, 8) * rng.choice((-1, 1))
        light = [72 + drift * (i / (n - 1) - 0.5) + rng.gauss(0, 1.0) for i in range(n)]
        slope = effect / abs(drift) * rng.choice((-1, 1))
    tags = [{t for t in TAGS if rng.random() < 0.08} for _ in days]  # noted at random
    if cause == "note_event":
        tag = rng.choice(TAGS)
        noted = rng.sample(range(n), max(2, round(n * 0.35)))
        for i in range(n):
            tags[i].discard(tag)
            if i in noted:
                tags[i].add(tag)
        truth["tag"] = tag
    level = band * rng.uniform(4, 12)
    points = []
    for i, day in enumerate(days):
        v = level + rng.gauss(0, sd)
        if shift_from is not None and day >= shift_from:
            v += sign * effect
        if cause == "capture_conditions":
            v += slope * (light[i] - 72)
        if cause == "note_event" and truth["tag"] in tags[i]:
            v += -better * effect  # the noted weeks are worse
        points.append(
            st.Point(
                sid=f"s{i}", day=day, value=max(0.0, v), mdc95=band * rng.uniform(0.9, 1.1),
                light=round(light[i], 1), sharpness=round(rng.gauss(220, 25), 1),
                yaw=round(abs(rng.gauss(0, 4)), 1), hour=rng.choice((8, 9, 21, 22)), tags=tags[i],
            )
        )  # fmt: skip
    logs = []
    for off in range(1, (last - first).days + 1):
        day = first + timedelta(days=off)
        used = {
            pid: rng.random() < 0.75
            for pid, e in products.items()
            if e["started"] <= day and (e["stopped"] is None or day <= e["stopped"])
        }
        logs.append({"date": day.isoformat(), "used": used})
    return {"k": k, "metric": metric, "points": points, "products": products, "logs": logs,
            "truth": truth}  # fmt: skip


def _is_truth(h: hypotheses.Hypothesis, truth: dict[str, Any]) -> bool:
    if h.kind != truth["kind"]:
        return False
    if h.kind in ("product_started", "product_stopped"):
        return h.product_id == truth["product_id"]
    if h.kind == "note_event":
        return h.tag == truth["tag"]
    return True


def score(hyps: list[hypotheses.Hypothesis], t: dict[str, Any]) -> dict[str, Any]:
    """The same tests and Holm as production, scored against the planted cause."""
    assessed = hypotheses.assess(hyps, t["points"], t["products"], t["logs"])
    sup = sorted(
        [(h, r) for h, r in assessed if r["status"] == "supported"], key=lambda x: x[1]["p_adj"]
    )
    rank = next((i + 1 for i, (h, _) in enumerate(sup) if _is_truth(h, t["truth"])), None)
    return {
        "proposed": len(hyps),
        "tests": sum(1 for _, r in assessed if r.get("p_adj") is not None),
        "truth_proposed": any(_is_truth(h, t["truth"]) for h in hyps),
        "found": rank is not None,
        "rank": rank,
        "false_fits": [h.kind for h, _ in sup if not _is_truth(h, t["truth"])],
        # before the correction: what each test alone said
        "found_uncorrected": any(
            _is_truth(h, t["truth"])
            and (r["status"] == "supported" or r.get("reason") == "not significant once corrected")
            for h, r in assessed
        ),
        "false_fits_uncorrected": sum(
            1
            for h, r in assessed
            if not _is_truth(h, t["truth"])
            and (r["status"] == "supported" or r.get("reason") == "not significant once corrected")
        ),
    }


def run_one(t: dict[str, Any], use_gemini: bool) -> dict[str, Any]:
    metric, points, products = t["metric"], t["points"], t["products"]
    rule = hypotheses.by_rules(metric, products, points)
    row: dict[str, Any] = {"k": t["k"], "metric": metric, "n": len(points), "truth": t["truth"],
                           "rule": score(rule, t)}  # fmt: skip
    if not use_gemini:
        return row
    used = {eid: sum(1 for d in t["logs"] if (d.get("used") or {}).get(eid)) for eid in products}
    f = hypotheses.facts(metric, points, products, used)
    started = time.monotonic()
    try:
        raw = hypotheses.ask_gemini(f).hypotheses
        hyps, dropped = hypotheses.valid(raw, metric, products, f)
        hyps, rejected = hypotheses.directions(hyps, metric, products)
        source = "gemini"
    except gemini.GeminiError as exc:
        raw, hyps, dropped, rejected, source = [], [], 0, [], f"error: {str(exc)[:80]}"
    fell_back = not hyps
    if fell_back:
        hyps = rule
    row["gemini"] = {
        **score(hyps, t),
        "source": source,
        "fell_back_to_rule": fell_back,
        "raw": len(raw),
        "dropped": dropped,
        "rejected_direction": len(rejected),
        "kinds": sorted(Counter(h.kind for h in hyps).items()),
        "latency_s": round(time.monotonic() - started, 2),
    }
    return row


def summary(rows: list[dict[str, Any]], arm: str) -> dict[str, Any]:
    planted = [r for r in rows if r["truth"]["kind"] != "none"]
    null = [r for r in rows if r["truth"]["kind"] == "none"]
    ranks = [r[arm]["rank"] for r in planted if r[arm]["found"]]
    by_kind = {}
    for kind in sorted({r["truth"]["kind"] for r in planted}):
        rs = [r for r in planted if r["truth"]["kind"] == kind]
        by_kind[kind] = {
            "n": len(rs),
            "found": sum(r[arm]["found"] for r in rs),
            "proposed": sum(r[arm]["truth_proposed"] for r in rs),
        }
    return {
        "planted": len(planted),
        "recall": round(sum(r[arm]["found"] for r in planted) / len(planted), 3),
        "truth_proposed": round(sum(r[arm]["truth_proposed"] for r in planted) / len(planted), 3),
        "recall_uncorrected": round(
            sum(r[arm]["found_uncorrected"] for r in planted) / len(planted), 3
        ),
        "null": len(null),
        "null_any_false_fits": round(sum(bool(r[arm]["false_fits"]) for r in null) / len(null), 3),
        "null_any_false_fits_uncorrected": round(
            sum(r[arm]["false_fits_uncorrected"] > 0 for r in null) / len(null), 3
        ),
        "false_fits_per_timeline": round(mean(len(r[arm]["false_fits"]) for r in rows), 3),
        "any_false_fits_planted": round(
            sum(bool(r[arm]["false_fits"]) for r in planted) / len(planted), 3
        ),
        "rank_1": sum(1 for x in ranks if x == 1),
        "mean_rank": round(mean(ranks), 2) if ranks else None,
        "tests_per_request": round(mean(r[arm]["tests"] for r in rows), 2),
        "by_kind": by_kind,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=100)
    ap.add_argument("--max-calls", type=int, default=120)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--no-gemini", action="store_true", help="the rule arm only (no model calls)")
    ap.add_argument("--out", default=str(RESULTS / f"why-ablation-{datetime.now(UTC).date()}.json"))
    args = ap.parse_args()

    noise = noise_model()
    causes = [c for c, share in MIX for _ in range(round(share * args.n / 100))][: args.n]
    random.Random(SEED).shuffle(causes)
    timelines = [timeline(k, c, noise) for k, c in enumerate(causes)]
    settings = get_settings()
    settings.keep_gemini_answers = False
    meter = Meter(args.max_calls)
    if not args.no_gemini:
        real = gemini.client()
        proxy = SimpleNamespace(models=meter.wrap(real.models))
        gemini.client = lambda: proxy
    started = datetime.now(UTC)
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        rows = list(pool.map(lambda t: run_one(t, not args.no_gemini), timelines))
    out: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "started_at": started.isoformat(timespec="seconds"),
        "timelines": len(rows),
        "seed": SEED,
        "mix": dict(Counter(r["truth"]["kind"] for r in rows)),
        "model": None if args.no_gemini else settings.gemini_model,
        "fallback_model": None if args.no_gemini else settings.gemini_fallback_model,
        "noise_source": "web/src/data/evidence.json instrument_retest.metrics (MST-E retest)",
        "alpha": st.ALPHA,
        "correction": "Holm across each request's tests; capture test keeps its x3 Bonferroni",
        "rule": summary(rows, "rule"),
    }
    if not args.no_gemini:
        g = [r for r in rows if r["truth"]["kind"] != "none"]
        out["gemini"] = summary(rows, "gemini")
        out["gemini_only_found"] = sum(r["gemini"]["found"] and not r["rule"]["found"] for r in g)
        out["rule_only_found"] = sum(r["rule"]["found"] and not r["gemini"]["found"] for r in g)
        out["gemini_only_proposed"] = sum(
            r["gemini"]["truth_proposed"] and not r["rule"]["truth_proposed"] for r in g
        )
        out["rule_only_proposed"] = sum(
            r["rule"]["truth_proposed"] and not r["gemini"]["truth_proposed"] for r in g
        )
        out["gemini_failed"] = sum(r["gemini"]["source"] != "gemini" for r in rows)
        out["gemini_fell_back"] = sum(r["gemini"]["fell_back_to_rule"] for r in rows)
        out["gemini_rejected_direction"] = sum(r["gemini"]["rejected_direction"] for r in rows)
        out["gemini_dropped_invalid"] = sum(r["gemini"]["dropped"] for r in rows)
        out["calls"] = dict(meter.calls)
        out["tokens"] = {m: dict(t) for m, t in meter.tokens.items()}
    out["rows"] = rows
    Path(args.out).write_text(json.dumps(out, indent=1, default=str) + "\n")
    brief = {k: v for k, v in out.items() if k != "rows"}
    print(json.dumps(brief, indent=1, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
