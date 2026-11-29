"""AI in Willow Proof (app/proof_ai.py): claim drafts and next steps, checked against the facts."""

from datetime import UTC, datetime

import pytest

from app import gemini, proof_ai, retail_intel, retailer, retailer_ask
from tests.test_retail_intel import TODAY, _facts
from tests.test_retailer_ask import INSIGHTS


def _rows(tier):
    return [r for r in retail_intel.rows(_facts()) if r["tier"] == tier]


def _view(tier="proven"):
    return retail_intel.product_view(_facts(), _rows(tier)[0]["product_id"])


@pytest.fixture
def proof(monkeypatch):
    monkeypatch.setattr(retail_intel, "facts", lambda c="mixed", r="all": (_facts(), 1, TODAY))
    monkeypatch.setattr(proof_ai, "_cache", {})


def test_sources_are_the_evidence_then_one_labelled_self_reported_line():
    view = _view()
    src = proof_ai.sources(view)
    assert [s["id"] for s in src if s["measured"]] == [e["id"] for e in view["evidence"]]
    said = [s for s in src if not s["measured"]]
    assert len(said) == (1 if view["feel"]["working"] >= proof_ai.PERCEPTION_MIN else 0)
    low = {**view, "feel": {**view["feel"], "working": 0.32}}
    assert all(s["measured"] for s in proof_ai.sources(low))  # a minority share is not a claim
    said = [s for s in proof_ai.sources({**view, "feel": {**view["feel"], "working": 0.6}})]
    said = [s for s in said if not s["measured"]]
    assert len(said) == 1 and said[0]["id"] == "perception"
    assert "said" in said[0]["text"] and "self-reported" in said[0]["text"]


def _by_id(working=0.6):
    view = _view()
    feel = {**view["feel"], "working": working}
    return {s["id"]: s for s in proof_ai.sources({**view, "feel": feel})}


def _rate(sid):
    """A statement's n, rate, comparison rate and comparison n, and a draft-ready rate phrase."""
    n, r, b, bn = proof_ai.COMPARED.search(_by_id()[sid]["text"]).groups()
    return (
        n,
        f"{r}% of {n} Willow users saw a visible change by week 8, against {b}% of {bn} "
        "people with the same goals not using it",
    )


def _check(text, sources=("efficacy",), limit=320, channel="pdp", subject=None):
    d = proof_ai.Draft(text=text, sources=list(sources), subject=subject)
    return proof_ai.check_draft(d, _by_id(), limit, channel)


def test_a_draft_passes_only_with_its_rate_its_comparator_and_honest_words():
    n, rate = _rate("efficacy")
    assert int(n) >= proof_ai.SUPERLATIVE_MIN_N
    good = f"Visibly brighter, and it holds: {rate}."
    why, checks = _check(good)
    assert why is None
    assert checks[0].startswith("Numbers in the evidence (") and n in checks[0]
    assert "Rate with its comparison group" in checks

    def problem(text, **k):
        return _check(text, **k)[0]

    # every number in the evidence; a rate always with its comparator
    assert "number" in problem(f"{rate}, in 1000 people.")
    assert "comparison" in problem(f"{rate.split(', against')[0]}.")
    assert "comparison" in problem("Willow users saw a visible change that held to week 8.")
    assert "unknown" in problem(good, sources=("made_up",))
    # no clinical claim the evidence does not make, no medical words, no superlatives
    assert "clinical" in problem(f"Clinically proven: {rate}.")
    assert "clinical" in problem(f"In our study, {rate}.")
    assert "medical" in problem(f"Clears acne: {rate}.")
    assert "overclaim" in problem(f"Works for everyone: {rate}.")
    assert "superlative" in problem(f"Our best serum: {rate}.")
    # a comparison word needs 30+ users behind it
    assert problem(f"Outperforms doing nothing: {rate}.") is None
    small = next(
        s["id"]
        for s in _by_id().values()
        if (m := proof_ai.COMPARED.search(s["text"])) and int(m.group(1)) < 30
    )
    assert "30" in problem(f"Outperforms: {_rate(small)[1]}.", sources=(small,))
    # the statement itself (the juror's "near-verbatim copies") is not copy
    statement = _by_id()["efficacy"]["text"].replace(" Simulated cohort.", "")
    assert "copies" in problem(statement)
    assert "too long" in problem(good, limit=40)
    # email: a subject line, checked with the preview
    assert "subject" in problem(good, channel="email", limit=200)
    assert problem(good, channel="email", limit=200, subject=f"Seen in {n} people") is None
    assert "number" in problem(good, channel="email", limit=200, subject="7 days to glow")


def test_self_reported_lines_stay_what_people_said():
    said = _by_id()["perception"]["text"]
    share, people = said.split(", ")[1].split("% of ")[0], said.split("% of ")[1].split(" ")[0]
    both = ("efficacy", "perception")

    def problem(text, sources=both):
        return _check(text, sources=sources)[0]

    measured = f"{_rate('efficacy')[1]}."
    assert "measurement" in problem(f"{measured} {share}% of {people} found it working.")
    assert problem(f"{measured} And {share}% of {people} said it is working for them.") is None
    mixed = f"{share}% of {people} said it works and {_rate('efficacy')[1]}."
    assert "mixes" in problem(mixed)


def test_claims_reject_with_reasons_retry_once_then_drop(client, fake, proof, monkeypatch):
    pid = _rows("proven")[0]["product_id"]
    src = {s["id"]: s for s in proof_ai.sources(_view())}
    good = proof_ai.Draft(text=f"Visibly brighter: {_rate('efficacy')[1]}.", sources=["efficacy"])
    asked = []

    def reply(*a, **k):
        asked.append(a[1])
        if len(asked) == 1:
            return proof_ai.Drafts(
                drafts=[
                    good,
                    proof_ai.Draft(text="Clinically proven results.", sources=["efficacy"]),
                ]
            )
        return proof_ai.Drafts(
            drafts=[proof_ai.Draft(text="The best serum.", sources=["efficacy"])]
        )

    monkeypatch.setattr(gemini, "generate_json", reply)
    res = client.post(f"/v1/retailer/products/{pid}/claims", json={"channel": "social"})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["source"] == "gemini" and [d["text"] for d in body["drafts"]] == [good.text]
    assert body["drafts"][0]["checks"] and body["drafts"][0]["subject"] is None
    # rejected with the reason, sent back once with it, and the second failure dropped
    assert len(asked) == 2 and "clinical claim" in asked[1][1]
    assert [(r["round"], r["why"]) for r in body["rejected"]] == [
        (1, "a clinical claim the evidence does not make"),
        (2, "a superlative the evidence does not support"),
    ]

    monkeypatch.setattr(gemini, "generate_json", _offline)
    day = datetime.now(UTC).date().isoformat()
    before = fake.store.usage_incr("u_test", day, "proof_claims", 0)
    down = client.post(f"/v1/retailer/products/{pid}/claims", json={"channel": "pack"}).json()
    assert down["source"] == "statements"
    assert all(d["text"] in {s["text"] for s in src.values()} for d in down["drafts"])
    assert fake.store.usage_incr("u_test", day, "proof_claims", 0) == before  # refunded

    unclear = _rows("unclear")[0]["product_id"]
    blocked = client.post(f"/v1/retailer/products/{unclear}/claims", json={}).json()
    assert blocked["drafts"] == [] and blocked["blocked"]
    assert (
        client.post(f"/v1/retailer/products/{pid}/claims", json={"channel": "tv"}).status_code
        == 422
    )
    assert client.post("/v1/retailer/products/nope/claims", json={}).status_code == 404


def test_drafts_lead_with_the_headline_statement():
    """Finals, Nov 29: the drafter led with a goal statement (37% against 11%) over the product's
    headline (88% against 53%). A draft citing the headline goes first; with none, the headline
    statement itself does."""
    head = {"id": "efficacy", "text": "Measured in 120 Willow users: 88% had a visible change."}
    by_id = {"efficacy": head, "efficacy_dark_spots": {"id": "efficacy_dark_spots", "text": "x"}}

    def draft(text, *sources):
        return {"text": text, "subject": None, "sources": list(sources), "checks": ["ok"]}

    goal, overall = draft("goal", "efficacy_dark_spots"), draft("overall", "efficacy")
    assert proof_ai.headline_first([goal, overall], by_id, 280) == [overall, goal]
    only_goal = proof_ai.headline_first([goal, draft("g2", "efficacy_dark_spots")], by_id, 280)
    assert only_goal[0]["text"] == head["text"] and only_goal[0]["sources"] == ["efficacy"]
    assert [d["text"] for d in only_goal[1:]] == ["goal", "g2"]
    many = [draft(f"g{i}", "efficacy_dark_spots") for i in range(4)]
    assert len(proof_ai.headline_first(many, by_id, 280)) == 3
    # no headline among the statements: the drafts as they came
    assert proof_ai.headline_first([goal], {}, 280) == [goal]


def _said_facts():
    by_id = {f["id"]: f for f in proof_ai.said_facts(_view())}
    v = by_id["verdict"]["text"]
    share, n = v.split(", ")[1].split("% of ")[0], v.split("% of ")[1].split(" ")[0]
    tag = next(f for f in by_id.values() if f["id"].startswith("tag_"))
    k = tag["text"].split(" of ")[0]
    m = by_id["measured"]["text"].split(": ")[1].split(" users")[0]  # "73% of 62"
    return by_id, share, n, tag["id"], k, m


def test_said_lines_quote_only_their_facts_with_a_count():
    by_id, share, n, tag, k, m = _said_facts()
    assert float(share) > 50 and int(k) * 2 < int(n)

    def problem(text, facts):
        return proof_ai.check_said(proof_ai.SaidLine(text=text, facts=list(facts)), by_id)

    assert problem(f"Most say it is working for them ({share}% of {n})", ["verdict"]) is None
    assert problem(f"Some say it looks good ({k} of {n})", [tag]) is None
    assert problem(f"Measured: {m} had a visible change by week 8", ["measured"]) is None
    assert "number" in problem(f"Most say it is working (99% of {n})", ["verdict"])
    assert "count" in problem("Most say it is working for them", ["verdict"])
    assert "most" in problem(f"Most say they like it ({k} of {n})", [tag])
    assert "measurement" in problem(f"A visible change measured in {k} of {n}", [tag])
    assert "said" in problem(f"Users say it changed skin ({m})", ["measured"])
    mixed = f"Said working ({share}% of {n}), measured ({m})"
    assert "mixes" in problem(mixed, ["verdict", "measured"])
    assert "unknown" in problem(f"Most say it works ({share}% of {n})", ["nope"])


def test_said_is_cached_per_product_and_data_version(proof, monkeypatch):
    monkeypatch.setattr(proof_ai, "_said_cache", {})
    view = _view()
    _, share, n, tag, k, _ = _said_facts()
    calls = []

    def reply(*a, **kw):
        calls.append(1)
        return proof_ai.SaidLines(
            lines=[
                proof_ai.SaidLine(
                    text=f"Most say it is working ({share}% of {n})", facts=["verdict"]
                ),
                proof_ai.SaidLine(text=f"Some say it looks good ({k} of {n})", facts=[tag]),
                proof_ai.SaidLine(text="Loved by 100% of users", facts=["verdict"]),
            ]
        )

    monkeypatch.setattr(gemini, "generate_json", reply)
    out = proof_ai.said(view)
    assert out["source"] == "gemini" and [x["kind"] for x in out["lines"]] == ["said", "said"]
    assert out["cohort"]["kind"] == "simulated" and str(out["n"]) == n
    assert proof_ai.said(view) is out and len(calls) == 1  # same data: from the cache
    proof_ai.said({**view, "feel": {**view["feel"], "unsure": 0.5}})
    assert len(calls) == 2  # new answers are a new data version
    # Gemini down: no lines (the page hides the block); nothing said: no call at all
    monkeypatch.setattr(gemini, "generate_json", _offline)
    assert proof_ai.said({**view, "feel": {**view["feel"], "unsure": 0.4}})["lines"] == []
    assert proof_ai.said({**view, "feel": None})["source"] == "none"


def test_said_endpoint(client, proof, monkeypatch):
    monkeypatch.setattr(proof_ai, "_said_cache", {})
    monkeypatch.setattr(gemini, "generate_json", _offline)
    pid = _rows("proven")[0]["product_id"]
    res = client.get(f"/v1/retailer/products/{pid}/said")
    assert res.status_code == 200 and res.json()["lines"] == []
    assert client.get("/v1/retailer/products/nope/said").status_code == 404


def _offline(*a, **k):
    raise gemini.GeminiError("offline")


def test_next_steps_come_from_the_facts_with_a_link_each():
    view = _view()
    cands = proof_ai.candidates(view)
    assert cands and [a["priority"] for a in cands] == sorted(a["priority"] for a in cands)
    for a in cands:
        assert a["link"]["section"] and a["link"]["id"] == view["product"]["product_id"]
        assert numbers_only_from(a)
    promote = next(a for a in cands if a["id"] == "promote_segment")
    assert promote["link"]["section"] == "campaigns" and promote["link"]["skin_types"]
    # nothing to promote or claim before a product is measured above non-users
    unclear = retail_intel.product_view(_facts(), _rows("unclear")[0]["product_id"])
    ids = {a["id"] for a in proof_ai.candidates(unclear)}
    assert not ids & {"promote_segment", "draft_claims"}
    assert all(a["link"]["section"] != "claims" for a in proof_ai.candidates(unclear))


def numbers_only_from(action):
    from app import numbers

    allowed = numbers.collect(action["facts"]) | numbers.percents(action["facts"])
    allowed |= numbers.collect(action["title"]) | {"8"}  # "week 8" is the Proof window
    return numbers.only_known(action["why"], allowed)


def test_actions_keep_valid_picks_and_otherwise_use_the_fixed_order(proof, monkeypatch):
    from fastapi.testclient import TestClient

    from app.main import app

    api = TestClient(app)
    view = _view()
    pid = view["product"]["product_id"]
    cands = proof_ai.candidates(view)
    rules = api.get(f"/v1/retailer/products/{pid}/actions").json()
    assert rules["source"] == "rules"
    assert [a["id"] for a in rules["actions"]] == [a["id"] for a in cands[:3]]

    first, second = cands[1], cands[0]
    picks = proof_ai.Picks(
        picks=[
            proof_ai.Pick(id=first["id"], why=f"Act now. {first['why']}"),
            proof_ai.Pick(id="make_it_up", why="Do something."),
            proof_ai.Pick(id=second["id"], why="It lifts results by 99 points."),
        ]
    )
    monkeypatch.setattr(proof_ai, "_cache", {})
    monkeypatch.setattr(gemini, "generate_json", lambda *a, **k: picks)
    got = api.get(f"/v1/retailer/products/{pid}/actions").json()
    assert got["source"] == "gemini"
    assert [a["id"] for a in got["actions"]] == [first["id"]]
    assert got["actions"][0]["link"] == first["link"]
    assert api.get("/v1/retailer/products/nope/actions").status_code == 404


def test_ask_also_gets_what_users_said_labelled_self_reported(client, fake, proof, monkeypatch):
    seen = {}

    def answer(q, data):
        seen.update(data)
        return {"answer": "ok"}

    monkeypatch.setattr(retailer, "insights", lambda *a: INSIGHTS)
    monkeypatch.setattr(retailer_ask, "ask", answer)
    assert (
        client.post("/v1/retailer/ask", json={"question": "what do people say?"}).status_code == 200
    )
    assert seen["perception"] and all(
        0 <= p["felt"] <= 1 and p["n"] >= 10 for p in seen["perception"]
    )
    assert "self-reported" in retailer_ask.INSTRUCTIONS
    # Proof rows unavailable: Ask still answers from its own aggregates
    monkeypatch.setattr(retail_intel, "facts", lambda *a: (_ for _ in ()).throw(RuntimeError()))
    assert proof_ai.perception_rows("mixed", "all") == []


def test_a_draft_may_not_describe_what_the_product_is_or_does():
    _, rate = _rate("efficacy")
    for claim in (
        "Specifically formulated to balance surface sebum",
        "A high-strength vitamin and mineral formula",
        "It regulates oil and repairs the skin barrier",
    ):
        why, _ = _check(f"{claim}: {rate}.")
        assert why == "a product-function claim the evidence does not make", claim
    assert _check(f"Visibly brighter, and it holds: {rate}.")[0] is None
