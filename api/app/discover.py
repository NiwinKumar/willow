"""Proof Discover: Gemini proposes segment findings, code confirms them on customers it hasn't seen
(docs/GEMINI_SPEC.md 15, Nov 29).

1. Split. Every eligible person (week-8 reading) goes to half A (explore) or half B (confirm) by a
   hash of their id: the same person is always in the same half, whatever the filter or day.
2. Menu. On half A only, code builds the cells of a fixed grammar: subject (a product, or a
   category for one goal) x segment (skin type, goal, region, skin-tone band, routine size) and
   the cell's interaction: the subject's lift in the segment minus its lift in the rest, where
   lift = users' rate of a lasting improvement on the subject's metrics minus the rate of people
   with the same goals who don't use it (retail_intel's outcome and base). Cells with any of the
   four groups under 10 people are left out.
3. Propose. Gemini (prompt_id `discover`, structured output) reads the menu (subjects described by
   category, concerns and actives, no names) and returns up to MAX_FINDINGS cell ids with a
   direction, nothing else. Ids outside the menu, repeats and extras are dropped (validate). When
   Gemini is down, over the cap or proposes nothing valid, the rule proposes: the top cells by
   |z| on half A.
4. Confirm. Each proposal is tested on half B (one-sided z test of the interaction in the
   proposed direction, 95% interval), Benjamini-Hochberg at Q across the proposals; only
   confirmed findings are shown, in fixed wording.
5. Score. The simulator (cohort.latent_effects) is the answer key: skin type changes a product's
   effect; tone band and region change nothing. evals/discover_eval.py scores Gemini, the rule
   and an exhaustive scan of every cell, and writes evals/results/discover.json (the page
   footer).
"""

import hashlib
import json
import logging
import math
import random
import threading
import time
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field

from app import cohort, gemini, retail_intel, retailer

log = logging.getLogger("willow.discover")

PROMPT_ID = "discover"
VERSION = 1  # a new version recomputes cached results
SPLIT_SALT = "willow-discover-1"
MAX_FINDINGS = 10
Q = 0.05
MIN = retail_intel.MIN  # every group shown or tested has at least this many people
Z = retail_intel.Z
MENU_USERS = 40  # a subject's users in half A to enter the menu
MAX_SUBJECTS = 60  # most-used subjects in the menu (keeps the prompt small)
DAILY_GEMINI = 6  # Gemini calls per day across filters (each is cached per data version)
DIMS = ("skin_type", "goal", "region", "tone", "routine")
DIM_LABEL = {
    "skin_type": "Skin type",
    "goal": "Goal",
    "region": "Region",
    "tone": "Skin-tone band",
    "routine": "Routine size",
}
ROUTINE_LABEL = {"small": "1-2 products", "mid": "3 products", "large": "4+ products"}
REGION_LABEL = {
    "SEA": "Southeast Asia",
    "IN": "India",
    "AU": "Australia",
    "KR": "Korea",
    "JP": "Japan",
    "CN": "Greater China",
    "US": "US",
    "GCC": "Gulf",
    "UK": "UK",
    "EU": "EU",
}
TRUE_RATIO = 0.10  # |multiplier ratio - 1| for a skin-type finding to count as true
PLANTED_RATIO = 0.20  # ... and to be in the recall set (a planted effect worth finding),
PLANTED_GAP = 0.15  # when the effect gap is at least this many MDC95 (a sunscreen's is tiny)
EVAL_FILE = Path(__file__).resolve().parent.parent / "evals" / "results" / "discover.json"

Direction = Literal["better", "worse"]


# ── split ──────────────────────────────────────────────────────────────────────────────────


def half(uh: str) -> str:
    """ "A" (explore) or "B" (confirm), from a hash of the person's id alone."""
    return (
        "A" if int(hashlib.sha256(f"{SPLIT_SALT}:{uh}".encode()).hexdigest()[:8], 16) % 2 else "B"
    )


def routine_band(n: int) -> str:
    return "small" if n <= 2 else "mid" if n == 3 else "large"


# ── the table every step reads ─────────────────────────────────────────────────────────────


@dataclass
class Subject:
    id: str
    kind: Literal["product", "category"]
    category: str
    metrics: list[str]  # outcome: a lasting improvement on any of these
    goals: list[str]  # the base: non-users with any of these goals
    product_id: str | None = None
    name: str | None = None
    brand: str | None = None
    goal: str | None = None  # a category subject's goal
    concerns: list[str] = field(default_factory=list)
    actives: list[str] = field(default_factory=list)
    products: list[str] = field(default_factory=list)  # a category subject's products


@dataclass
class Table:
    """Eligible people with their segment values, each subject's users and the outcome."""

    people: dict[str, dict[str, Any]]  # uh -> {skin_type, tone, region, goals (set), routine}
    subjects: dict[str, Subject]
    users: dict[str, frozenset[str]]
    win: Callable[[str, list[str]], bool]
    halves: dict[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.halves = {uh: half(uh) for uh in self.people}


def values_of(person: dict[str, Any], dim: str) -> list[str]:
    if dim == "goal":
        return sorted(person["goals"])
    v = person.get(dim)
    return [v] if v else []


def table_from_facts(f: retail_intel.Facts) -> Table:
    """Products with enough users, and (category, goal) subjects, from one filter's facts."""
    products, targets, pgoals = retail_intel._catalog()
    people = {
        uh: {
            "skin_type": u.get("skin_type"),
            "tone": u.get("tone"),
            "region": u.get("region"),
            "goals": set(u["goals"]),
            "routine": routine_band(len(f.by_user.get(uh, []))),
        }
        for uh in f.eligible_users
        for u in (f.users[uh],)
    }
    subjects: dict[str, Subject] = {}
    users: dict[str, frozenset[str]] = {}
    ranked = sorted(
        (pid for pid in f.users_of if pid in products and targets.get(pid) and pgoals.get(pid)),
        key=lambda pid: (-sum(1 for uh in f.users_of[pid] if uh in people), pid),
    )
    for pid in ranked:
        us = frozenset(uh for uh in f.users_of[pid] if uh in people)
        if len(us) < 2 * MENU_USERS:
            break
        p = products[pid]
        sid = f"P{len(subjects) + 1}"
        subjects[sid] = Subject(
            id=sid,
            kind="product",
            category=p["category"],
            metrics=targets[pid],
            goals=pgoals[pid],
            product_id=pid,
            name=p["name"],
            brand=p["brand"],
            concerns=cohort.concerns_of(p),
            actives=[a["name"] for a in p.get("key_actives", [])][:6],
        )
        users[sid] = us
    # category for one goal: everyone using any product of the category that targets the goal
    by_cg: dict[tuple[str, str], set[str]] = defaultdict(set)
    prods: dict[tuple[str, str], set[str]] = defaultdict(set)
    for pid, us in f.users_of.items():
        if pid not in products:
            continue
        for g in pgoals.get(pid, []):
            key = (products[pid]["category"], g)
            by_cg[key] |= {uh for uh in us if uh in people}
            prods[key].add(pid)
    for i, (cat, g) in enumerate(sorted(by_cg, key=lambda k: (-len(by_cg[k]), k))):
        if len(by_cg[(cat, g)]) < 2 * MENU_USERS or i >= MAX_SUBJECTS // 2:
            break
        sid = f"C{i + 1}"
        subjects[sid] = Subject(
            id=sid,
            kind="category",
            category=cat,
            metrics=cohort.GOAL_METRICS[g],
            goals=[g],
            goal=g,
            products=sorted(prods[(cat, g)]),
        )
        users[sid] = frozenset(by_cg[(cat, g)])
    keep = [s for s in subjects if s.startswith("P")][
        : MAX_SUBJECTS - sum(1 for s in subjects if s.startswith("C"))
    ] + [s for s in subjects if s.startswith("C")]
    return Table(
        people=people,
        subjects={s: subjects[s] for s in keep},
        users={s: users[s] for s in keep},
        win=lambda uh, ms: f.outcome(uh, ms) is not None,
    )


# ── statistics ─────────────────────────────────────────────────────────────────────────────


@dataclass
class Cell:
    """One subject x segment on one half: (people, with the outcome) for users and base, inside
    the segment and in the rest."""

    subject: str
    dim: str
    value: str
    n_in: int
    k_in: int
    n_rest: int
    k_rest: int
    bn_in: int
    bk_in: int
    bn_rest: int
    bk_rest: int

    @property
    def id(self) -> str:
        return f"{self.subject}/{self.dim}={self.value}"

    @property
    def testable(self) -> bool:
        return min(self.n_in, self.n_rest, self.bn_in, self.bn_rest) >= MIN

    def stats(self) -> tuple[float, float]:
        """(interaction, its standard error): lift in the segment minus lift in the rest. Each
        rate is Agresti-Caffo adjusted ((k + 1) / (n + 2)): a group of 10 with no outcome would
        otherwise have no variance and any difference from it would look certain (it made 4 of
        1,681 null tone and region cells "significant" in the first eval, Nov 29)."""
        groups = [
            (self.k_in, self.n_in),
            (self.bk_in, self.bn_in),
            (self.k_rest, self.n_rest),
            (self.bk_rest, self.bn_rest),
        ]
        r = [(k + 1) / (n + 2) for k, n in groups]
        d = (r[0] - r[1]) - (r[2] - r[3])
        se = math.sqrt(sum(p * (1 - p) / (n + 2) for p, (_, n) in zip(r, groups, strict=True)))
        return d, se


def p_one_sided(d: float, se: float, direction: str) -> float:
    """p that the interaction is not in `direction` (better: > 0), normal approximation."""
    z = (d if direction == "better" else -d) / se if se > 0 else (math.inf if d else 0.0)
    if z == math.inf:
        return 0.0
    return 0.5 * math.erfc(z / math.sqrt(2))


def bh_adjust(ps: list[float]) -> list[float]:
    """Benjamini-Hochberg adjusted p-values, in the input order."""
    m = len(ps)
    order = sorted(range(m), key=lambda i: ps[i])
    out = [1.0] * m
    best = 1.0
    for rank in range(m, 0, -1):
        i = order[rank - 1]
        best = min(best, ps[i] * m / rank)
        out[i] = min(best, 1.0)
    return out


def cells(t: Table, h: str, subjects: list[str] | None = None) -> dict[str, Cell]:
    """Every cell of every subject on half `h` (testable or not), by id."""
    people = [uh for uh, x in t.halves.items() if x == h]
    goal_of: dict[str, list[str]] = defaultdict(list)
    for uh in people:
        for g in t.people[uh]["goals"]:
            goal_of[g].append(uh)
    out: dict[str, Cell] = {}
    for sid in subjects or list(t.subjects):
        s = t.subjects[sid]
        us = t.users[sid]
        base = {uh for g in s.goals for uh in goal_of.get(g, []) if uh not in us}
        mine = [uh for uh in people if uh in us]
        tot = [len(mine), sum(1 for uh in mine if t.win(uh, s.metrics))]
        btot = [len(base), sum(1 for uh in base if t.win(uh, s.metrics))]
        cnt: dict[tuple[str, str], list[int]] = defaultdict(lambda: [0, 0, 0, 0])
        for group, at in ((mine, 0), (base, 2)):
            for uh in group:
                w = t.win(uh, s.metrics)
                for dim in DIMS:
                    for v in values_of(t.people[uh], dim):
                        c = cnt[(dim, v)]
                        c[at] += 1
                        c[at + 1] += w
        for (dim, v), (n, k, bn, bk) in sorted(cnt.items()):
            out[f"{sid}/{dim}={v}"] = Cell(
                sid, dim, v, n, k, tot[0] - n, tot[1] - k, bn, bk, btot[0] - bn, btot[1] - bk
            )
    return out


# ── proposing ──────────────────────────────────────────────────────────────────────────────


class Pick(BaseModel):
    cell: str = Field(max_length=60)
    direction: Direction


class Proposal(BaseModel):
    findings: list[Pick] = Field(default_factory=list, max_length=MAX_FINDINGS + 5)


def validate(p: Proposal, menu: set[str]) -> tuple[list[tuple[str, str]], list[str]]:
    """(kept (cell id, direction), problems): only ids from the menu, once each, at most
    MAX_FINDINGS."""
    kept: list[tuple[str, str]] = []
    problems = []
    for x in p.findings:
        if x.cell not in menu:
            problems.append(f"unknown cell {x.cell[:60]}")
        elif any(c == x.cell for c, _ in kept):
            problems.append(f"repeated cell {x.cell}")
        elif len(kept) >= MAX_FINDINGS:
            problems.append("more than the cap")
        else:
            kept.append((x.cell, x.direction))
    return kept, problems


INSTRUCTIONS = f"""You choose which segment findings a skincare retailer should test. You see HALF
of the customers (the exploration half). Each SUBJECT is a product (category, the concerns it
claims, its key actives) or a product category for one goal. Each CELL compares the subject's lift
inside one customer segment with its lift in everyone else, on this half: lift = the share of
users with a lasting measured improvement minus the share of similar non-users with one; diff =
lift_in - lift_rest. Segments: skin_type, goal, region, tone (skin-tone band), routine (how many
products the person uses).
Every proposal will be tested on the OTHER half, which you never see, with a correction for how
many you propose. Choose up to {MAX_FINDINGS} cells most likely to hold there. Small cells are
noisy: a large diff in a small n is often chance. Use what is known about how product types and
ingredients work on different skin together with the data; prefer cells where a mechanism and the
data agree. Fewer, better proposals beat many. direction: "better" when the subject works better
for the segment (diff > 0 expected), "worse" when it works worse.
Return only cell ids exactly as written in CELLS, with a direction. No text."""


def menu_rows(t: Table, a: dict[str, Cell]) -> dict[str, Any]:
    """What Gemini reads: subjects without names, and the testable cells of half A."""
    subjects = []
    for s in t.subjects.values():
        row: dict[str, Any] = {"id": s.id, "kind": s.kind, "category": s.category}
        if s.kind == "product":
            row |= {"concerns": s.concerns, "actives": s.actives}
        else:
            row["goal"] = s.goal
        row["outcome"] = s.metrics
        subjects.append(row)
    rows = []
    for c in a.values():
        if c.testable:
            d, _ = c.stats()
            lin = c.k_in / c.n_in - c.bk_in / c.bn_in
            rows.append(f"{c.id} n={c.n_in} lift_in={lin:+.2f} diff={d:+.2f}")
    return {"subjects": subjects, "cells": rows}


def gemini_propose(t: Table, a: dict[str, Cell]) -> tuple[list[tuple[str, str]], list[str]]:
    menu = {c.id for c in a.values() if c.testable}
    data = menu_rows(t, a)
    reply = gemini.generate_json(
        PROMPT_ID,
        [
            "SUBJECTS (JSON):\n" + json.dumps(data["subjects"], separators=(",", ":")),
            "CELLS (one per line):\n" + "\n".join(data["cells"]),
        ],
        Proposal,
        instructions=INSTRUCTIONS,
        temperature=0.0,
        max_output_tokens=2048,
        attempts=2,
        timeout_ms=40_000,
    )
    return validate(reply, menu)


def rule_propose(a: dict[str, Cell], k: int = MAX_FINDINGS) -> list[tuple[str, str]]:
    """The fallback and the comparison: the k testable cells with the largest |z| on half A."""
    scored = []
    for c in a.values():
        if c.testable:
            d, se = c.stats()
            if se > 0:
                scored.append((-abs(d / se), c.id, "better" if d > 0 else "worse"))
    return [(cid, direction) for _, cid, direction in sorted(scored)[:k]]


def exhaustive(a: dict[str, Cell]) -> list[tuple[str, str]]:
    """Every testable cell of half A, direction from its sign there."""
    out = []
    for c in a.values():
        if c.testable:
            d, _ = c.stats()
            out.append((c.id, "better" if d > 0 else "worse"))
    return out


# ── confirming ─────────────────────────────────────────────────────────────────────────────


def confirm(proposals: list[tuple[str, str]], b: dict[str, Cell]) -> list[dict[str, Any]]:
    """Each proposal tested on half B; BH at Q across all the proposals (untestable ones count
    with p = 1, so a proposal that can't be tested never makes the others easier to pass)."""
    rows = []
    for cid, direction in proposals:
        c = b.get(cid)
        if c is None or not c.testable:
            rows.append({"cell": cid, "direction": direction, "testable": False, "p": 1.0})
            continue
        d, se = c.stats()
        rows.append(
            {
                "cell": cid,
                "direction": direction,
                "testable": True,
                "diff": round(d, 3),
                "lo": round(d - Z * se, 3),
                "hi": round(d + Z * se, 3),
                "p": p_one_sided(d, se, direction),
                "n_in": c.n_in,
                "n_rest": c.n_rest,
                "rate_in": round(c.k_in / c.n_in, 3),
                "base_in": round(c.bk_in / c.bn_in, 3),
                "rate_rest": round(c.k_rest / c.n_rest, 3),
                "base_rest": round(c.bk_rest / c.bn_rest, 3),
            }
        )
    for r, adj in zip(rows, bh_adjust([r["p"] for r in rows]), strict=True):
        r["p_adj"] = round(adj, 4)
        r["confirmed"] = r["testable"] and adj <= Q
        r["p"] = round(r["p"], 5)
    return rows


# ── ground truth (the simulator's answer key) ──────────────────────────────────────────────


def latent() -> tuple[dict[str, float], dict[tuple[str, str], float]]:
    return cohort.latent_effects(cohort.cohort_products(), random.Random(cohort.SEED))


def skin_ratio(
    t: Table, sid: str, skin: str, lat: tuple[dict[str, float], dict[tuple[str, str], float]]
) -> float | None:
    """How much bigger the subject's true effect is for `skin` than for the other skin types
    (mixed as SKIN_MIX); None when it has no true effect (or isn't simulated)."""
    got = skin_gap(t, sid, skin, lat)
    return got[0] if got else None


def skin_gap(t: Table, sid: str, skin: str, lat) -> tuple[float, float] | None:
    """(ratio as skin_ratio, the subject's mean true effect in MDC95 units) or None."""
    effect, mod = lat
    s = t.subjects[sid]
    pids = [s.product_id] if s.kind == "product" else s.products
    w = {p: effect.get(p, 0.0) for p in pids if effect.get(p, 0.0) > 0}
    if not w:
        return None
    size = sum(w.values()) / len(pids)

    def m(sk: str) -> float:
        return sum(w[p] * mod.get((p, sk), 1.0) for p in w) / sum(w.values())

    others = [(sk, mix) for sk, mix in zip(cohort.SKIN_TYPES, cohort.SKIN_MIX, strict=True)]
    rest = sum(mix * m(sk) for sk, mix in others if sk != skin) / sum(
        mix for sk, mix in others if sk != skin
    )
    return m(skin) / rest, size


def truth(t: Table, cid: str, direction: str, lat) -> bool | None:
    """True / False against the simulator; None (unscored) for goal and routine size, which the
    simulator doesn't plant as product effects but which can differ for real through the routine
    mix."""
    sid, seg = cid.split("/", 1)
    dim, value = seg.split("=", 1)
    if dim in ("tone", "region"):
        return False  # cohort.py: tone band and region have no effect on outcomes
    if dim != "skin_type":
        return None
    r = skin_ratio(t, sid, value, lat)
    if r is None:
        return False
    return (r - 1 >= TRUE_RATIO) if direction == "better" else (1 - r >= TRUE_RATIO)


def planted(t: Table, menu: set[str], lat) -> set[tuple[str, str]]:
    """The recall set: testable skin-type cells whose true multiplier differs by PLANTED_RATIO
    and whose effect gap is at least PLANTED_GAP MDC95 (big enough to show in the outcome)."""
    out = set()
    for cid in menu:
        sid, seg = cid.split("/", 1)
        dim, value = seg.split("=", 1)
        got = skin_gap(t, sid, value, lat) if dim == "skin_type" else None
        if got and abs(got[0] - 1) >= PLANTED_RATIO and abs(got[0] - 1) * got[1] >= PLANTED_GAP:
            out.add((cid, "better" if got[0] > 1 else "worse"))
    return out


def score(rows: list[dict[str, Any]], t: Table, menu: set[str], lat) -> dict[str, Any]:
    conf = [r for r in rows if r["confirmed"]]
    verdicts = [truth(t, r["cell"], r["direction"], lat) for r in conf]
    asked = [v for v in (truth(t, r["cell"], r["direction"], lat) for r in rows) if v is not None]
    scored = [v for v in verdicts if v is not None]
    plant = planted(t, menu, lat)
    hit = {(r["cell"], r["direction"]) for r in conf} & plant
    dims = [r["cell"].split("/", 1)[1].split("=")[0] for r in conf]
    return {
        "proposed": len(rows),
        "confirmed": len(conf),
        "true": sum(1 for v in scored if v),
        "false": sum(1 for v in scored if not v),
        "unscored": len(verdicts) - len(scored),
        "precision": round(sum(scored) / len(scored), 3) if scored else None,
        "recall": round(len(hit) / len(plant), 3) if plant else None,
        "planted": len(plant),
        "found_planted": len(hit),
        "false_tone_region": sum(1 for d in dims if d in ("tone", "region")),
        # how good the proposals were before any test: true share of the scored ones
        "proposals_true": sum(asked),
        "proposals_scored": len(asked),
        "proposal_precision": round(sum(asked) / len(asked), 3) if asked else None,
    }


# ── the page ───────────────────────────────────────────────────────────────────────────────

_GOAL_WORDS = {g: retailer.GOAL_LABEL[g] for g in cohort.GOALS}


def value_label(dim: str, value: str) -> str:
    if dim == "skin_type":
        return retailer.SKIN_LABEL.get(value, value)
    if dim == "goal":
        return _GOAL_WORDS.get(value, value)
    if dim == "region":
        return REGION_LABEL.get(value, value)
    if dim == "tone":
        return retail_intel.TONE_LABEL.get(value, value)
    return ROUTINE_LABEL.get(value, value)


def card(t: Table, r: dict[str, Any]) -> dict[str, Any]:
    sid, seg = r["cell"].split("/", 1)
    dim, value = seg.split("=", 1)
    s = t.subjects[sid]
    words = ", ".join(retail_intel.METRIC_WORDS.get(m, m) for m in s.metrics)
    return {
        **{k: v for k, v in r.items() if k not in ("testable", "confirmed")},
        "subject": {
            "kind": s.kind,
            "product_id": s.product_id,
            "product": s.name,
            "brand": s.brand,
            "category": s.category,
            "goal": s.goal,
            "goal_label": _GOAL_WORDS.get(s.goal or ""),
        },
        "dim": dim,
        "dim_label": DIM_LABEL[dim],
        "value": value,
        "value_label": value_label(dim, value),
        "outcome": words,
        "found_in": "A",
        "confirmed_in": "B",
        "status": "Confirmed on customers it hadn't seen",
    }


@dataclass
class Run:
    table: Table
    proposer: str  # "gemini" | "rule"
    rows: list[dict[str, Any]]
    problems: list[str]
    split: dict[str, int]


def run(t: Table, propose: Literal["gemini", "rule"] = "gemini") -> Run:
    a, b = cells(t, "A"), cells(t, "B")
    proposer, problems = "rule", []
    picks: list[tuple[str, str]] = []
    if propose == "gemini":
        try:
            picks, problems = gemini_propose(t, a)
            proposer = "gemini"
        except Exception as exc:  # down, timeout, bad JSON: the rule proposes
            log.warning("discover proposals unavailable: %s", exc)
        if not picks:
            proposer = "rule"
    if not picks:
        picks = rule_propose(a)
    split = {"A": sum(1 for h in t.halves.values() if h == "A")}
    split["B"] = len(t.halves) - split["A"]
    return Run(t, proposer, confirm(picks, b), problems, split)


def eval_summary() -> dict[str, Any] | None:
    """The answer-key scores from evals/discover_eval.py (None before it has run)."""
    try:
        return json.loads(EVAL_FILE.read_text()).get("summary")
    except (OSError, ValueError):
        return None


METHOD = (
    "Customers are split in two by a hash of their id. Gemini reads only the first half and "
    "proposes up to 10 findings from a fixed list of product x segment cells; it writes no "
    "numbers and no text. Each proposal is then tested on the second half (a one-sided test of "
    "the difference in lift, 95% interval) with a Benjamini-Hochberg correction at 5% across the "
    "proposals. Only findings that hold on the second half are shown."
)


def view(r: Run, brand: str | None = None) -> dict[str, Any]:
    conf = [card(r.table, x) for x in r.rows if x["confirmed"]]
    if brand:  # a brand sees its own products and categories, never another brand's product
        conf = [
            c for c in conf if c["subject"]["kind"] == "category" or c["subject"]["brand"] == brand
        ]
    conf.sort(key=lambda c: (c["p_adj"], c["cell"]))
    return {
        "version": VERSION,
        "proposer": r.proposer,
        "split": r.split,
        "proposed": len(r.rows),
        "tested": sum(1 for x in r.rows if x["testable"]),
        "confirmed": conf,
        "not_confirmed": len(r.rows) - sum(1 for x in r.rows if x["confirmed"]),
        "q": Q,
        "method": METHOD,
        "eval": eval_summary(),
    }


_runs: dict[tuple[Any, ...], Run] = {}
_lock = threading.Lock()
_calls: dict[str, int] = {}  # day -> Gemini calls


def discover(
    cohort_: str = "mixed", range_: str = "all", brand: str | None = None
) -> dict[str, Any] | None:
    """The Discover page for one filter (None when the brand is unknown). One run per filter and
    data version, shared by every seat; Gemini at most DAILY_GEMINI times a day."""
    b = None
    if brand:
        b = retail_intel.find_brand(brand)
        if b is None:
            return None
    f, version, _ = retail_intel.facts(cohort_, range_)
    key = (cohort_, range_, version, VERSION)
    with _lock:
        hit = _runs.get(key)
        if hit is None:
            day = time.strftime("%Y-%m-%d", time.gmtime())
            use = _calls.get(day, 0) < DAILY_GEMINI
            if use:
                _calls[day] = _calls.get(day, 0) + 1
            hit = run(table_from_facts(f), "gemini" if use else "rule")
            for k in [k for k in _runs if k[:2] == key[:2]]:
                del _runs[k]  # an older data version of this filter
            _runs[key] = hit
    return {"filters": f.filters, "cohort": f.cohort, **view(hit, b)}
