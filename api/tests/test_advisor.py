from types import SimpleNamespace

from app import advisor, catalog, gemini

PRODUCT = {
    "product_id": "p1",
    "brand": "B",
    "name": "Sunscreen SPF 50",
    "category": "sunscreen",
    "concerns": ["dark_spots_pigmentation"],
    "key_actives": [],
    "inci": [],
    "price": {"amount": 499, "currency": "INR"},
    "size": "50 g",
    "region": ["IN"],
    "stores": [{"store": "Nykaa", "url": "https://x", "region": "IN"}],
    "source_url": "https://x",
    "last_verified": "2026-10-13",
}


def _fake_model(monkeypatch, tool_calls, reply):
    """First generate_content asks for the given tools, the next one stops; then the reply."""
    state = {"n": 0}

    class Models:
        def generate_content(self, **kw):
            state["n"] += 1
            if state["n"] == 1 and tool_calls:
                calls = [SimpleNamespace(name=n, args=a) for n, a in tool_calls]
                return SimpleNamespace(
                    function_calls=calls, candidates=[SimpleNamespace(content=None)]
                )
            return SimpleNamespace(function_calls=None, candidates=[])

    monkeypatch.setattr(gemini, "client", lambda: SimpleNamespace(models=Models()))
    monkeypatch.setattr(
        advisor.types.Part,
        "from_function_response",
        classmethod(lambda cls, name, response: cls(text=name)),
    )
    monkeypatch.setattr(advisor.types, "Content", lambda role, parts: (role, parts))
    monkeypatch.setattr(
        gemini, "generate_json", lambda *a, **k: advisor.Reply.model_validate(reply)
    )
    monkeypatch.setattr(catalog, "products", lambda: (PRODUCT,))


def test_reply_with_tool_products_is_returned(client, fake, monkeypatch):
    _fake_model(
        monkeypatch,
        [("search_catalog", {"concern": "dark_spots_pigmentation"})],
        {
            "message": "Here is a sunscreen at 499 INR.",
            "product_ids": ["p1"],
            "follow_up_suggestions": ["Is it fragrance free?"],
        },
    )
    res = client.post("/v1/advisor/chat", json={"messages": [{"role": "user", "text": "SPF?"}]})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["product_ids"] == ["p1"] and body["products"][0]["name"] == "Sunscreen SPF 50"
    assert body["retrieval"][0].startswith("Searched the catalog")
    assert body["checks"]["tool_calls"] == 1 and body["checks"]["products_from_tools"] == 1
    assert body["remaining_today"] == 19


def test_invented_products_or_numbers_are_refused(client, fake, monkeypatch):
    _fake_model(
        monkeypatch,
        [],
        {
            "message": "Use X, it cuts redness by 40%.",
            "product_ids": ["made-up"],
            "follow_up_suggestions": [],
        },
    )
    res = client.post("/v1/advisor/chat", json={"messages": [{"role": "user", "text": "Help"}]})
    body = res.json()
    assert body["products"] == [] and body["message"].startswith("I could not put together")


def test_daily_limit(client, fake, monkeypatch):
    _fake_model(monkeypatch, [], {"message": "Hi.", "product_ids": [], "follow_up_suggestions": []})
    for _ in range(advisor.DAILY_LIMIT):
        assert (
            client.post(
                "/v1/advisor/chat", json={"messages": [{"role": "user", "text": "hi"}]}
            ).status_code
            == 200
        )
    over = client.post("/v1/advisor/chat", json={"messages": [{"role": "user", "text": "hi"}]})
    assert over.status_code == 429 and over.json()["detail"]["code"] == "daily_limit"


def test_routine_check_route_uses_saved_entries(client, fake):
    fake.store.routine_set(
        "u_test",
        "r1",
        {
            "custom_name": "Retinol",
            "brand": "B",
            "key_actives": [{"name": "retinol", "pct": None}],
            "inci": [],
            "slots": ["pm"],
            "category": "serum",
        },
    )
    fake.store.routine_set(
        "u_test",
        "r2",
        {
            "custom_name": "BHA",
            "brand": "B",
            "key_actives": [{"name": "salicylic acid", "pct": 2}],
            "inci": [],
            "slots": ["pm"],
            "category": "exfoliant",
        },
    )
    body = client.post("/v1/routine/check").json()
    assert body["conflicts"][0]["source"] == "rule"
    assert body["gaps"][0]["need"] == "Daily sunscreen in the morning"


def test_routine_products_may_be_discussed(client, fake, monkeypatch):
    _fake_model(
        monkeypatch,
        [],
        {
            "message": "Keep these two on separate nights.",
            "product_ids": ["p1"],
            "follow_up_suggestions": [],
        },
    )
    fake.store.routine_set(
        "u_test",
        "r1",
        {
            "product_id": "p1",
            "custom_name": "Sunscreen SPF 50",
            "brand": "B",
            "key_actives": [],
            "slots": ["am"],
        },
    )
    body = client.post(
        "/v1/advisor/chat", json={"messages": [{"role": "user", "text": "Is this OK?"}]}
    ).json()
    assert body["product_ids"] == ["p1"]


def test_product_tools_carry_cohort_outcomes_labelled_synthetic(monkeypatch):
    from app import retailer
    from app.store import MemoryStore

    pid = "minimalist-retinol-0-3-face-serum"
    monkeypatch.setattr(
        retailer,
        "insights",
        lambda: {
            "cohort": {"real": 0},
            "product_outcomes": {pid: {"n": 40, "rate": 0.55, "weeks": 6}},
        },
    )
    out = advisor.run_tool("compare_products", {"product_ids": [pid]}, MemoryStore(), "u")
    assert out["measured_outcomes"]["synthetic_cohort"] is True
    assert out["measured_outcomes"]["by_product"] == {pid: {"n": 40, "rate": 0.55, "weeks": 6}}


def test_context_keeps_the_last_good_reading_and_rounds_like_the_screen(fake):
    import json
    from datetime import UTC, datetime, timedelta

    def doc(passed, value, when):
        return {
            "status": "done",
            "site": "face_full",
            "capture_mode": "uncalibrated",
            "n_frames": 3,
            "measured": True,
            "created_at": when,
            "result_json": json.dumps(
                {
                    "frames_used": 2 if passed else 0,
                    "quality": {"passed": passed},
                    "metrics": [
                        {
                            "id": "blemishes",
                            "label": "Blemishes",
                            "unit": "count",
                            "value": value,
                            "delta": None,
                            "mdc95": None,
                            "verdict": "no_baseline",
                            "confidence": "indicative",
                        }
                    ],
                }
            ),
        }

    now = datetime.now(UTC)
    fake.store.session_set("u_test", "s_good", doc(True, 2.5, now - timedelta(days=1)))
    fake.store.session_set("u_test", "s_blurry", doc(False, None, now))
    latest = advisor.context(fake.store, "u_test")["latest_sessions"]["face_full (uncalibrated)"]
    assert latest["session_id"] == "s_good" and latest["photos_used"] == 2
    assert latest["metrics"][0]["value"] == 3


def test_advisor_context_quotes_the_band_the_verdict_used(fake):
    """Mei's Oct 11 check-in: dark spots moved -0.302 (verdict within_noise) against the
    baseline's band 1.644; the session's own spread, 0.248, is not what the verdict used."""
    import json
    from datetime import UTC, datetime

    from app import numbers

    def session(sid, mdc, delta, verdict):
        return {
            "status": "done",
            "site": "face_full",
            "capture_mode": "uncalibrated",
            "n_frames": 5,
            "measured": True,
            "created_at": datetime.now(UTC),
            "result_json": json.dumps(
                {
                    "frames_used": 5,
                    "quality": {"passed": True},
                    "metrics": [
                        {
                            "id": "pigment_spots",
                            "label": "Dark spots",
                            "unit": "pct_area",
                            "value": 0.521,
                            "delta": delta,
                            "mdc95": mdc,
                            "verdict": verdict,
                            "confidence": "indicative",
                        }
                    ],
                }
            ),
        }

    fake.store.session_set("u_test", "s_base", session("s_base", 1.644, None, "no_baseline"))
    fake.store.session_set("u_test", "s_now", session("s_now", 0.248, -0.302, "within_noise"))
    fake.store.baseline_set(
        "u_test",
        "face_full__uncalibrated",
        {
            "session_id": "s_base",
            "capture_mode": "uncalibrated",
            "frames": 5,
            "has_noise_band": True,
            "metrics": {"pigment_spots": {"mean": 0.823, "mdc95": 1.644, "n_frames": 5}},
        },
    )
    ctx = advisor.context(fake.store, "u_test")
    shown = ctx["latest_sessions"]["face_full (uncalibrated)"]["metrics"][0]
    assert shown["verdict"] == "within_noise"
    # the verdict said in words by code, for Wisp to quote rather than re-judge
    assert ctx["latest_sessions"]["face_full (uncalibrated)"]["in_plain_words"] == {
        "headline": "No clear change since your baseline yet",
        "readings": ["Dark spots: about the same as at your start (indicative)."],
    }
    assert abs(shown["delta"]) <= shown["mdc95"] and shown["mdc95"] == 1.64
    # and the checker agrees "within" is true, "beyond" is false
    pair = numbers.compared(ctx)
    assert not numbers.false_comparison(
        "Dark spots moved 0.3, within the 1.64 your photos vary.", pair
    )
    assert numbers.false_comparison("Dark spots moved 0.3, beyond the 1.64 your photos vary.", pair)


def test_search_step_reads_like_words():
    line = advisor._retrieval_line(
        "search_catalog",
        {
            "concern": "dark_spots_pigmentation",
            "category": "eye_care",
            "max_price": 1000.0,
            "currency": "INR",
        },
        {"products": [1, 2, 3]},
    )
    assert line == "Searched the catalog (dark spots, eye care, under ₹1,000): 3 products found"


def test_demo_journey_chat_is_public_unstored_and_on_a_shared_cap(client, fake, monkeypatch):
    _fake_model(monkeypatch, [], {"message": "Hi.", "product_ids": [], "follow_up_suggestions": []})
    anon = client.__class__(client.app)
    ask = {"messages": [{"role": "user", "text": "How is my skin?"}]}
    body = anon.post("/v1/demo/advisor/chat", json=ask).json()
    assert body["message"] == "Hi." and body["remaining_today"] == 299
    assert anon.post("/v1/demo/advisor/chat/stream", json=ask).status_code == 200
    # answered from the demo account's data, never written to its history or the asker's
    assert anon.get("/v1/demo/advisor/history").json()["messages"] == []
    assert client.get("/v1/advisor/history").json()["messages"] == []


def test_a_reply_written_in_the_persons_language_is_asked_again_in_english(
    client, fake, monkeypatch
):
    # Nov 29 shopper eval: Wisp answered in Chinese itself, so the English validators read
    # Chinese. Only an English reply passes; the route translates it afterwards.
    _fake_model(monkeypatch, [], {})
    prompts = []
    replies = iter(
        [
            {"message": "这款防晒霜适合你，价格是 499 INR。", "follow_up_suggestions": []},
            {
                "message": "This sunscreen suits you, at 499 INR.",
                "follow_up_suggestions": ["Is it fragrance free?", "它没有香精吗？"],
            },
        ]
    )

    def gen(prompt_id, contents, schema, **kw):
        prompts.append(contents[-1])
        return advisor.Reply.model_validate(next(replies))

    monkeypatch.setattr(gemini, "generate_json", gen)
    out = client.post(
        "/v1/advisor/chat",
        json={"messages": [{"role": "user", "text": "Is 499 INR sunscreen OK?"}]},
    ).json()
    assert out["message"] == "This sunscreen suits you, at 499 INR."
    assert out["follow_up_suggestions"] == ["Is it fragrance free?"]  # the Chinese chip dropped
    assert "not English" not in prompts[0] and "Simplified Chinese, not English" in prompts[1]
    assert "Always write in English" in advisor.INSTRUCTIONS


def test_not_in_english_reads_the_reply_not_the_product_names():
    assert advisor.not_in_english(["Use CeraVe PM Facial Moisturizing Lotion at night."]) is None
    assert advisor.not_in_english(["Kamu bisa pakai Somethinc Niacinamide setiap malam"]) == "id"
    assert advisor.not_in_english(["रात में CeraVe लगाएँ"]) == "hi"


def _shopper_in(market):
    from app.store import MemoryStore

    store = MemoryStore()
    store.user_merge("u", {"profile": {"safety": {"adult": True, "market": market}}})
    return store


def test_search_reads_a_budget_in_the_persons_currency_and_ranks_priced_then_proven(monkeypatch):
    """Nov 29 shopper eval: an Indonesian shopper's "affordable" pick had no IDR price while one
    priced product sat past the first 6, and a budget in a currency the tool could not take."""
    from app import plan, regions

    # the model's currency (USD) does not override the person's (INR); a store price counts
    out = advisor.run_tool(
        "search_catalog",
        {"concern": "uneven_tone", "max_price": 500, "currency": "USD"},
        _shopper_in("IN"),
        "u",
    )
    assert out["products"] and out["price_currency"] == "INR"
    assert all(
        p["price"]["currency"] == "INR" and p["price"]["amount"] <= 500 for p in out["products"]
    )
    # within one distance: a checked price in their currency first, then Proven
    near = [p for p in catalog.products() if catalog.is_full(p) and regions.distance(p, "IN") == 0]
    priced = [p for p in near if plan.price_in(p, "INR") is not None][:2]
    unpriced = next(p for p in near if plan.price_in(p, "INR") is None)
    a, b = priced
    tiers = {b["product_id"]: {"tier": "proven"}}
    assert advisor._ranked([unpriced, a, b], "IN", "INR", tiers) == [b, a, unpriced]


def test_search_widens_when_nothing_suggestible_matches_and_says_so():
    out = advisor.run_tool(
        "search_catalog",
        {"category": "exfoliant", "concern": "texture_pores", "query": "BHA PHA"},
        _shopper_in("ID"),
        "u",
    )
    assert out["products"] and "without the query (BHA PHA)" in out["relaxed"]
    assert all("texture pores" in p["concerns"] for p in out["products"])


def test_search_widens_past_a_budget_no_checked_price_meets():
    """Nov 29 eval: no product has a THB price, so "under 800 THB" found nothing and Wisp had
    no pick at all; now it gets the matches and a note that the budget was dropped."""
    out = advisor.run_tool(
        "search_catalog",
        {"concern": "uneven_tone", "max_price": 800, "currency": "THB"},
        _shopper_in("TH"),
        "u",
    )
    assert out["products"] and out["relaxed"].endswith("without the budget (800)")


def test_a_price_with_thousands_separators_is_the_same_number():
    from app import numbers

    allowed = numbers.collect({"price": {"amount": 181000}})
    assert numbers.only_known("It is IDR 181,000 (Rp 181.000) for 100 ml.", allowed | {"100"})
    assert not numbers.only_known("It is IDR 182,000.", allowed)
