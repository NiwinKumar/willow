from app import proof_shopper


def _entry(pid, tier, goals, skin_types=("oily", "dry")):
    return {
        "product_id": pid,
        "product": pid.title(),
        "brand": "B",
        "tier": tier,
        "goals": list(goals),
        "skin_types": list(skin_types),
        "evidence": f"Measured in Willow users: {pid}.",
    }


def _data(monkeypatch, entries, rows):
    monkeypatch.setattr(proof_shopper.retail_intel, "eligibility_all", lambda: entries)
    monkeypatch.setattr(
        proof_shopper.retail_intel,
        "products",
        lambda: {"products": rows, "cohort": {"real": 0, "synthetic": 10}},
    )
    monkeypatch.setattr(proof_shopper.variants, "canonical_id", lambda p: p.removesuffix("-50ml"))


def _row(pid, n, lift_lo):
    return {"product_id": pid, "n": n, "lift_lo": lift_lo, "image_url": None, "category": "serum"}


def test_picks_rank_by_evidence_only_and_skip_the_routine(monkeypatch):
    _data(
        monkeypatch,
        [
            _entry("a", "proven", ["blemishes"]),
            _entry("b", "proven", ["blemishes", "redness"]),  # covers both goals: first
            _entry("c", "proven", ["blemishes"]),
            _entry("d", "promising", ["blemishes", "redness"]),  # not Proven: never a pick
            _entry("e", "proven", ["blemishes", "redness"]),  # in the routine (as a variant)
            _entry("f", "proven", ["lines"]),  # no goal of theirs
        ],
        [_row("a", 40, 0.05), _row("b", 30, 0.02), _row("c", 90, 0.10), _row("e", 99, 0.3)],
    )
    out = proof_shopper.picks(["blemishes", "redness"], ["e-50ml"], None, 3)
    assert [p["product_id"] for p in out["picks"]] == ["b", "c", "a"]
    assert out["picks"][0]["goals"] == ["blemishes", "redness"]
    assert out["cohort_label"] == "Simulated cohort"


def test_picks_respect_the_skin_type_the_evidence_covers(monkeypatch):
    _data(
        monkeypatch,
        [_entry("a", "proven", ["redness"], ["dry"]), _entry("b", "proven", ["redness"], ["oily"])],
        [_row("a", 40, 0.05), _row("b", 40, 0.05)],
    )
    assert [p["product_id"] for p in proof_shopper.picks(["redness"], [], "oily")["picks"]] == ["b"]
    assert proof_shopper.picks([], [], None)["picks"] == []


def test_tiers_answer_proven_and_promising_by_the_id_asked(monkeypatch):
    _data(
        monkeypatch,
        [_entry("a", "proven", ["redness"]), _entry("b", "unclear", ["redness"])],
        [_row("a", 40, 0.05)],
    )
    out = proof_shopper.tiers(["a-50ml", "b", "zzz"])["products"]
    want = {"tier": "proven", "n": 40, "evidence": "Measured in Willow users: a."}
    assert out == {"a-50ml": want}


def test_routes_are_public(client, monkeypatch):
    _data(monkeypatch, [_entry("a", "proven", ["redness"])], [_row("a", 40, 0.05)])
    r = client.get("/v1/retailer/shopper/picks?goals=redness")
    assert r.status_code == 200 and r.json()["picks"][0]["product_id"] == "a"
    r = client.get("/v1/retailer/shopper/tiers?ids=a")
    assert r.status_code == 200 and r.json()["products"]["a"]["tier"] == "proven"
