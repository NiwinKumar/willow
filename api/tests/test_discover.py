"""Proof Discover (app/discover.py): split, BH, validator, a planted effect found and a null one
not, the Gemini fallback and the route."""

import random

from fastapi.testclient import TestClient

from app import discover, gemini, retail_intel
from app.main import app


def test_split_is_deterministic_and_balanced():
    ids = [f"syn_{i:06d}" for i in range(4000)]
    first = [discover.half(uh) for uh in ids]
    assert first == [discover.half(uh) for uh in reversed(ids)][::-1]  # order-free
    assert 0.27 < first.count("A") / len(ids) < 0.33  # 30% explore, 70% confirm


def test_bh_adjusted_p_values():
    adj = discover.bh_adjust([0.01, 0.04, 0.03, 0.2])
    assert [round(x, 4) for x in adj] == [0.04, 0.0533, 0.0533, 0.2]
    assert discover.bh_adjust([]) == []


def test_validator_keeps_menu_ids_once_up_to_the_cap():
    menu = {f"P1/skin_type={s}" for s in ("oily", "dry")} | {f"C{i}/tone=tan" for i in range(20)}
    picks = [
        {"cell": "P1/skin_type=oily", "direction": "better"},
        {"cell": "P1/skin_type=oily", "direction": "worse"},
        {"cell": "P9/skin_type=oily", "direction": "better"},
    ] + [{"cell": f"C{i}/tone=tan", "direction": "better"} for i in range(12)]
    kept, problems = discover.validate(discover.Proposal(findings=picks), menu)
    assert kept[0] == ("P1/skin_type=oily", "better")
    assert len(kept) == discover.MAX_FINDINGS
    assert "repeated cell P1/skin_type=oily" in problems
    assert "unknown cell P9/skin_type=oily" in problems
    assert "more than the cap" in problems


def _planted(n: int = 6000) -> discover.Table:
    """A product that works better on oily skin (planted) and the same for every tone (null)."""
    rng = random.Random(3)
    people, users, wins = {}, set(), set()
    for i in range(n):
        uh = f"u{i:05d}"
        skin = rng.choice(["oily", "dry", "normal"])
        tone = rng.choice(["light", "tan", "dark"])
        people[uh] = {"skin_type": skin, "tone": tone, "goals": {"blemishes"}, "routine": "mid"}
        uses = rng.random() < 0.5
        rate = (0.55 if skin == "oily" else 0.3) if uses else 0.2
        if uses:
            users.add(uh)
        if rng.random() < rate:
            wins.add(uh)
    s = discover.Subject(
        id="P1", kind="product", category="treatment", metrics=["blemishes"], goals=["blemishes"]
    )
    return discover.Table(
        people=people,
        subjects={"P1": s},
        users={"P1": frozenset(users)},
        score=lambda uh, m: float(uh in wins),
    )


def test_planted_segment_confirmed_on_half_b_and_null_one_not():
    t = _planted()
    b = discover.cells(t, "B")
    rows = discover.confirm(
        [("P1/skin_type=oily", "better"), ("P1/tone=dark", "better"), ("P1/tone=tan", "worse")], b
    )
    assert [r["confirmed"] for r in rows] == [True, False, False]
    oily = rows[0]
    assert oily["lo"] > 0 and oily["p_adj"] <= discover.Q and oily["n_in"] >= discover.MIN
    # the rule fallback (Gemini is offline in tests) finds it from half A on its own
    run = discover.run(t, "gemini")
    assert run.proposer == "rule"
    found = {x["cell"] for x in run.rows if x["confirmed"]}
    assert "P1/skin_type=oily" in found  # (dry and normal "worse" are the same effect, seen from
    assert not any("/tone=" in c for c in found)  # the other side; no tone finding)


def test_gemini_proposals_are_validated(monkeypatch):
    t = _planted()
    reply = discover.Proposal(
        findings=[
            discover.Pick(cell="P1/tone=dark", direction="better"),
            discover.Pick(cell="P1/nope=1", direction="better"),
            discover.Pick(cell="P1/skin_type=oily", direction="better"),
        ]
    )
    monkeypatch.setattr(gemini, "generate_json", lambda *a, **k: reply)
    run = discover.run(t, "gemini")
    assert run.proposer == "gemini"
    assert [x["cell"] for x in run.rows] == ["P1/tone=dark", "P1/skin_type=oily"]
    assert run.problems == ["unknown cell P1/nope=1"]
    assert [x["confirmed"] for x in run.rows] == [False, True]


def test_truth_says_tone_and_region_never_matter():
    t = _planted()
    assert discover.truth(t, "P1/tone=dark", "better", ({}, {})) is False
    assert discover.truth(t, "P1/goal=blemishes", "better", ({}, {})) is None


def test_route_and_brand_seat(monkeypatch):
    from app import retailer
    from tests.test_retail_intel import TODAY, _facts, _tables

    monkeypatch.setattr(retail_intel, "facts", lambda c="mixed", r="all": (_facts(), 1, TODAY))
    monkeypatch.setattr(retailer, "_rows", lambda: (retailer.raw_from_tables(_tables()), 1))
    monkeypatch.setattr(discover, "_runs", {})
    client = TestClient(app)
    res = client.get("/v1/retailer/discover?cohort=simulated&range=all")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["proposer"] == "rule" and body["q"] == discover.Q
    assert all(c["confirmed_in"] == "B" for c in body["confirmed"])
    assert client.get("/v1/retailer/discover?brand=Acme").status_code == 404


def test_the_eval_scores_are_read_and_the_image_ships_their_file():
    from pathlib import Path

    from app import discover

    summary = discover.eval_summary()
    assert summary and summary["gemini"]["proposals_scored"] and summary["splits"] >= 1
    # without it the deployed api has no file and the footer says the scores are not there yet
    dockerfile = (Path(__file__).resolve().parent.parent / "Dockerfile").read_text()
    assert "COPY evals/results/discover.json ./evals/results/discover.json" in dockerfile


def test_a_finding_cites_its_own_numbers():
    line = discover.citation("skin_type", "oily", 0.125, 0.0042)
    assert (
        line == "Discover finding: oily skin +13 pts, found on 30%, confirmed on 70% (BH q = 0.004)"
    )
    assert discover.citation("goal", "dark_spots", -0.04, 0.0004).endswith(
        "-4 pts, found on 30%, confirmed on 70% (BH q < 0.001)"
    )


def test_a_brand_seat_sees_only_its_own_products_of_a_category_finding():
    own, other = "the-ordinary-alpha-arbutin-2-ha", "minimalist-alpha-arbutin-2-face-serum"
    subject = discover.Subject(
        id="C1", kind="category", category="serum", metrics=["dark_spots"], goals=["dark_spots"]
    )
    subject.products = [other, own]
    t = discover.Table(people={}, subjects={"C1": subject}, users={}, score=lambda *a: 0.0)
    row = {"cell": "C1/skin_type=dry", "direction": "better", "testable": True, "confirmed": True}
    row |= {"diff": 0.04, "lo": 0.01, "hi": 0.07, "p": 0.01, "p_adj": 0.02, "n_in": 90}
    run = discover.Run(t, "rule", [row], [], {"A": 0, "B": 0})
    assert discover.view(run)["confirmed"][0]["subject"]["product_ids"] == [other, own]
    assert discover.view(run, "The Ordinary")["confirmed"][0]["subject"]["product_ids"] == [own]
