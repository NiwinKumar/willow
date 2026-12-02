"""Wisp knows what the person already does about a goal, and gives the reaction form's advice."""

from app import advisor, advisor_goal, catalog, live, reactions
from tests.test_advisor import PRODUCT, _fake_model

OWN = {
    **PRODUCT,
    "product_id": "own",
    "name": "Night Cream",
    "category": "moisturizer",
    "concerns": ["dryness_barrier"],
}
NEW = {**OWN, "product_id": "new", "name": "Other Cream"}
ASK = {"messages": [{"role": "user", "text": "What would help my dry skin?"}]}


def _entry(product, **extra):
    return {
        "product_id": product["product_id"],
        "brand": "B",
        "custom_name": product["name"],
        "category": product["category"],
        "concerns": product["concerns"],
        "key_actives": [],
        "inci": [],
        "slots": ["pm"],
        "started_at": "2026-10-01",
        "ended_at": None,
        **extra,
    }


def test_a_suggestion_for_a_goal_names_what_the_routine_already_has(client, fake, monkeypatch):
    _fake_model(
        monkeypatch,
        [("search_catalog", {"concern": "dryness_barrier"})],
        {"blocks": [{"type": "answer", "text": "[product:new] is an addition to try."}]},
    )
    monkeypatch.setattr(catalog, "products", lambda: (OWN, NEW))
    fake.store.routine_set(
        "u_test",
        "r1",
        _entry(
            OWN,
            aims=["dryness_barrier"],
            aim_answers=[{"aim": "dryness_barrier", "level": 2, "week": 4, "at": "2026-11-01"}],
            feel={"verdict": "working", "tags": ["softer"], "week": 4},
        ),
    )
    body = client.post("/v1/advisor/chat", json=ASK).json()
    note = body["blocks"][1]["text"]
    assert note.startswith("**Already in your routine for dryness:** [product:own]")
    assert "skin feels softer" in note
    assert "Photos can’t measure dryness. Your latest answer: a bit dry." in note
    assert set(body["product_ids"]) == {"new", "own"}


def test_the_search_never_offers_what_is_already_in_use_as_new(fake, monkeypatch):
    monkeypatch.setattr(catalog, "products", lambda: (OWN, NEW))
    fake.store.routine_set("u_test", "r1", _entry(OWN))
    out = advisor.run_tool("search_catalog", {"concern": "dryness_barrier"}, fake.store, "u_test")
    assert [p["product_id"] for p in out["products"]] == ["new"]
    assert [p["product_id"] for p in out["already_in_routine"]] == ["own"]
    # naming a product still finds it, in the routine or not
    named = advisor.run_tool("search_catalog", {"query": "night cream"}, fake.store, "u_test")
    assert "own" in [p["product_id"] for p in named["products"]]
    assert "already_in_routine" not in named


def test_a_cleanser_or_a_stopped_product_is_not_counted_for_a_goal(fake):
    fake.store.routine_set("u_test", "r1", _entry({**OWN, "category": "cleanser"}))
    fake.store.routine_set("u_test", "r2", _entry(NEW, ended_at="2026-11-01"))
    assert advisor_goal.in_routine(fake.store, "u_test", "dryness_barrier") == []


def test_wisp_gives_the_reaction_forms_advice_typed_and_spoken():
    mild, stop = (reactions.OUTCOMES[k]["title"] for k in ("mild", "stop"))
    for instructions in (advisor.INSTRUCTIONS, live.INSTRUCTIONS):
        assert mild in instructions and stop in instructions
        assert "never suggest using it" not in instructions
    assert reactions.advice_for(["drying"], None) == mild
    both = reactions.advice_for(["stings"], None)
    assert mild in both and stop in both
    assert reactions.advice_for(["drying"], "stop") == stop  # a logged reaction knows more
    assert reactions.advice_for(["softer"], None) is None


def test_the_routine_context_carries_the_advice_the_goal_and_the_days(fake):
    fake.store.routine_set(
        "u_test",
        "r1",
        _entry(OWN, aims=["dryness_barrier"], feel={"verdict": "unsure", "tags": ["drying"]}),
    )
    [item] = advisor.context(fake.store, "u_test")["routine"]
    assert item["used_for"] == ["dryness"] and item["listed_for"] == ["dryness"]
    assert item["how_often"] is None  # never said, so never "every day"
    assert item["reaction_advice"] == reactions.OUTCOMES["mild"]["title"]


def test_a_schedule_of_the_models_own_is_left_out_beside_the_fixed_advice():
    mild = reactions.OUTCOMES["mild"]["title"]
    blocks = [
        {"type": "answer", "text": mild},
        {"type": "bullets", "items": ["Drop down to once a week.", "Keep up your moisturiser."]},
        {"type": "note", "text": "Try it every third night."},
    ]
    assert advisor.without_own_schedule(blocks) == [
        {"type": "answer", "text": mild},
        {"type": "bullets", "items": ["Keep up your moisturiser."]},
    ]
    assert not reactions.OWN_SCHEDULE.search(mild)
    assert reactions.OWN_SCHEDULE.search("use it two nights a week")


def test_the_when_to_stop_line_is_added_when_an_answer_leaves_it_out():
    mild, stop = (reactions.OUTCOMES[k]["title"] for k in ("mild", "stop"))
    routine = [
        {"product_id": "sting", "reaction_advice": reactions.advice_for(["stings"], None)},
        {"product_id": "dry", "reaction_advice": reactions.advice_for(["drying"], None)},
    ]
    [note] = advisor.owed_stop_advice(routine, {"sting", "dry"}, [mild])
    assert note["text"].startswith("[product:sting]: ") and stop in note["text"]
    assert advisor.owed_stop_advice(routine, {"sting"}, [f"{mild} {stop}"]) == []
    assert advisor.owed_stop_advice(routine, {"dry"}, [mild]) == []  # dryness alone: mild
