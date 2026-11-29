"""Score Proof Discover against the simulator's own answer key (app/discover.py).

    cd api && uv run python -m evals.discover_eval --splits 3 --out evals/results/discover.json

Generates the simulated cohort (app/cohort.py, every person, today = --today), builds the same
table the page uses, and for each split (a different hash salt: a different A/B halving of the
same people) runs three proposers through the same confirmation on half B:
- gemini: prompt_id `discover` reads half A's menu and proposes <= 10 cells (one call per split);
- rule: the 10 cells with the largest |z| on half A (the page's fallback);
- exhaustive: every testable cell, BH across all of them (no proposer at all).
Scores per proposer: confirmed findings that are true / false against cohort.latent_effects (skin
type changes a product's effect, tone band and region change nothing), precision, recall of the
planted skin-type effects in the menu, and false findings on tone band or region. Goal and
routine-size findings are counted but unscored (not planted; they can be real through the
routine mix). --gemini-calls caps the real calls (default 3).
"""

import argparse
import json
import time
from datetime import UTC, date, datetime
from pathlib import Path
from statistics import mean
from typing import Any

from app import cohort, discover, retail_intel, retailer


def table(today: date) -> discover.Table:
    raw = retailer.raw_from_tables(cohort.generate(today))
    return discover.table_from_facts(retail_intel.build_facts(raw), raw["first"])


def one_split(
    t: discover.Table, salt: str, use_gemini: bool, reuse: dict[str, Any] | None = None
) -> dict[str, Any]:
    discover.SPLIT_SALT = salt
    t.halves = {uh: discover.half(uh) for uh in t.people}
    a, b = discover.cells(t, "A"), discover.cells(t, "B")
    menu = {c.id for c in a.values() if c.testable}
    lat = discover.latent()
    out: dict[str, Any] = {"salt": salt, "menu_cells": len(menu)}
    proposers: dict[str, list[tuple[str, str]]] = {
        "rule": discover.rule_propose(a),
        "exhaustive": discover.exhaustive(a),
    }
    if reuse is not None:  # Gemini's picks from an earlier run of the same split: no new call
        proposers["gemini"] = [(p["cell"], p["direction"]) for p in reuse["gemini"]["picks"]]
        out["gemini_reused"] = True
    elif use_gemini:
        t0 = time.time()
        picks, problems = discover.gemini_propose(t, a)
        out["gemini_seconds"] = round(time.time() - t0, 1)
        out["gemini_problems"] = problems
        proposers["gemini"] = picks
    for name, picks in proposers.items():
        rows = discover.confirm(picks, b)
        out[name] = discover.score(rows, t, menu, lat)
        if name != "exhaustive":
            out[name]["picks"] = [
                {
                    "cell": r["cell"],
                    "direction": r["direction"],
                    "confirmed": r["confirmed"],
                    "p_adj": r["p_adj"],
                    "truth": discover.truth(t, r["cell"], r["direction"], lat),
                }
                for r in rows
            ]
    return out


def summary(splits: list[dict[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {"splits": len(splits)}
    for name in ("gemini", "rule", "exhaustive"):
        runs = [s[name] for s in splits if name in s]
        if not runs:
            continue

        def avg(k: str, runs: list[dict[str, Any]] = runs) -> float | None:
            xs = [r[k] for r in runs if r[k] is not None]
            return round(mean(xs), 3) if xs else None

        out[name] = {
            "proposed": avg("proposed"),
            "confirmed": avg("confirmed"),
            "true": sum(r["true"] for r in runs),
            "false": sum(r["false"] for r in runs),
            "unscored": sum(r["unscored"] for r in runs),
            "precision": avg("precision"),
            "recall": avg("recall"),
            "planted": avg("planted"),
            "false_tone_region": sum(r["false_tone_region"] for r in runs),
            "false_tone": sum(r["false_tone"] for r in runs),
            "false_region": sum(r["false_region"] for r in runs),
            "proposals_true": sum(r["proposals_true"] for r in runs),
            "proposals_scored": sum(r["proposals_scored"] for r in runs),
        }
        ps = out[name]["proposals_scored"]
        out[name]["proposal_precision"] = round(out[name]["proposals_true"] / ps, 3) if ps else None
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--today", default="2026-11-29")
    ap.add_argument("--splits", type=int, default=3)
    ap.add_argument("--gemini-calls", type=int, default=3)
    ap.add_argument("--out", default=str(discover.EVAL_FILE))
    ap.add_argument("--reuse", help="an earlier result file: rescore its Gemini picks, no calls")
    args = ap.parse_args()
    t0 = time.time()
    t = table(date.fromisoformat(args.today))
    built = round(time.time() - t0, 1)
    old = (
        {s["salt"]: s for s in json.loads(Path(args.reuse).read_text())["splits"]}
        if args.reuse
        else {}
    )
    splits = []
    for i in range(args.splits):
        salt = f"willow-discover-eval-{i}"
        splits.append(one_split(t, salt, i < args.gemini_calls, old.get(salt)))
        print(json.dumps({k: v for k, v in splits[-1].items() if k in ("salt", "menu_cells")}))
    discover.SPLIT_SALT = "willow-discover-1"
    result = {
        "run_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "today": args.today,
        "people": len(t.people),
        "subjects": len(t.subjects),
        "build_seconds": built,
        "summary": summary(splits),
        "splits": splits,
    }
    Path(args.out).write_text(json.dumps(result, indent=1) + "\n")
    print(json.dumps(result["summary"], indent=1))


if __name__ == "__main__":
    main()
