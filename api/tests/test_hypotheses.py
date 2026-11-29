"""Why did it change? (app/hypotheses.py, app/why_stats.py): the statistics on synthetic series
where an explanation is true or false, the proposal's validator, and the route end to end with
Gemini mocked."""

import json
from datetime import date, datetime, timedelta

from app import gemini, hypotheses, why_stats
from app.hypotheses import Hypothesis, Proposal

UID = "u_test"
D0 = date(2026, 8, 3)


def _pt(i, value, **kw):
    return why_stats.Point(
        sid=f"s{i}", day=D0 + timedelta(days=7 * i), value=value, mdc95=4.0, **kw
    )


def _series(values, **kw):
    return [_pt(i, v, **kw) for i, v in enumerate(values)]


# ---------------------------------------------------------------- the statistics


def test_welch_and_t_p_values_match_the_tables():
    assert abs(why_stats.t_two_sided(2.0, 10) - 0.0734) < 1e-3
    assert abs(why_stats.t_two_sided(2.228, 10) - 0.05) < 1e-3
    t, df, p = why_stats.welch([1, 2, 3], [4, 5, 6.5])
    assert t > 0 and 3 < df < 4 and 0.02 < p < 0.04


def test_a_drop_after_the_start_date_is_supported():
    pts = _series([30, 31, 29, 30, 30, 20, 19, 21, 20])  # drops from week 5
    r = why_stats.timing(pts, D0 + timedelta(days=14), "down")
    assert r["status"] == "supported"
    assert r["shift_day"] == (D0 + timedelta(days=35)).isoformat() and r["onset_days"] == 21
    assert r["p"] < 0.05 and r["effect"] < -4


def test_the_same_drop_is_not_supported_when_it_began_before_the_product():
    pts = _series([30, 31, 29, 30, 30, 20, 19, 21, 20])
    r = why_stats.timing(pts, D0 + timedelta(days=49), "down")  # started after the drop
    assert r["status"] == "not_supported" and r["onset_days"] < 0


def test_the_wrong_direction_noise_and_short_series_are_never_supported():
    pts = _series([30, 31, 29, 30, 30, 20, 19, 21, 20])
    assert why_stats.timing(pts, D0 + timedelta(days=14), "up")["status"] == "not_supported"
    flat = _series([30, 31, 29, 30, 31, 29, 30, 31, 30])  # moves inside the noise band
    assert why_stats.timing(flat, D0 + timedelta(days=14), "down")["status"] == "not_supported"
    short = _series([30, 31, 20, 19])
    r = why_stats.timing(short, D0 + timedelta(days=7), "down")
    assert r["status"] == "not_enough_data"


def test_without_a_check_in_before_the_date_there_is_no_timing():
    pts = _series([30, 31, 29, 30, 30, 20, 19, 21, 20])
    r = why_stats.timing(pts, D0 - timedelta(days=3), "down")
    assert r["status"] == "not_enough_data"


def test_more_use_more_change_is_a_dose_response():
    pts = _series([40, 39, 37, 31, 28, 28, 21])
    counts = [1, 2, 6, 3, 0, 7]  # the bigger drops in the weeks of heavier use
    assert why_stats.usage(pts, counts, "down")["status"] == "supported"
    shuffled = [6, 0, 1, 7, 3, 2]
    assert why_stats.usage(pts, shuffled, "down")["status"] == "not_supported"


def test_photo_conditions_explain_a_reading_that_follows_the_light():
    lights = [60, 62, 64, 66, 68, 70, 72, 74]
    pts = [_pt(i, 10 + 0.5 * light, light=light) for i, light in enumerate(lights)]
    assert why_stats.capture(pts)["status"] == "supported"
    pts = [_pt(i, v, light=60.0 + (i % 2)) for i, v in enumerate([30, 20, 31, 19, 30, 21, 29, 20])]
    assert why_stats.capture(pts)["status"] == "not_supported"


def test_a_change_concentrated_in_one_area():
    vals = [(10, 5), (11, 5), (10, 6), (11, 5), (4, 5), (3, 6), (4, 5), (3, 5)]
    pts = [_pt(i, c + f, zones={"chin": c, "forehead": f}) for i, (c, f) in enumerate(vals)]
    assert why_stats.zone_specific(pts, "chin", "down")["status"] == "supported"
    assert why_stats.zone_specific(pts, "forehead", "down")["status"] == "not_supported"


def test_noted_weeks_against_the_rest_and_seasons_need_a_year():
    vals = [20, 30, 20, 31, 21, 29, 20, 21]
    pts = [_pt(i, v, tags={"period"} if v > 25 else set()) for i, v in enumerate(vals)]
    assert why_stats.tagged(pts, "period", "up")["status"] == "supported"
    assert why_stats.tagged(pts, "sun", "up")["status"] == "not_enough_data"
    assert why_stats.season(_series([1, 2, 3, 4, 5], hour=11))["status"] == "not_enough_data"


# ---------------------------------------------------------------- the validator


def _products():
    return {
        "r_niac": {"name": "Niacinamide", "category": "serum", "started": D0 + timedelta(days=14),
                   "stopped": None, "concerns": [], "zones": []},
    }  # fmt: skip


def test_the_validator_drops_unknown_ids_other_metrics_and_repeats():
    f = {"zones": ["chin"], "tags_noted": []}
    h = [
        Hypothesis(kind="product_started", metric="blemishes", product_id="r_niac",
                   expected_direction="down"),
        Hypothesis(kind="product_started", metric="blemishes", product_id="r_niac",
                   expected_direction="down"),  # a repeat
        Hypothesis(kind="product_started", metric="blemishes", product_id="made-up",
                   expected_direction="down"),
        Hypothesis(kind="product_stopped", metric="blemishes", product_id="r_niac",
                   expected_direction="up"),  # never stopped
        Hypothesis(kind="zone_specific", metric="blemishes", zone="left_ear",
                   expected_direction="down"),
        Hypothesis(kind="note_event", metric="blemishes", tag="moon_phase",
                   expected_direction="up"),
        Hypothesis(kind="capture_conditions", metric="redness", expected_direction="up"),
        Hypothesis(kind="zone_specific", metric="blemishes", zone="chin",
                   expected_direction="down"),
    ]  # fmt: skip
    kept, dropped = hypotheses.valid(h, "blemishes", _products(), f)
    assert [(k.kind, k.product_id or k.zone) for k in kept] == [
        ("product_started", "r_niac"),
        ("zone_specific", "chin"),
    ]
    assert dropped == 6


def test_the_schema_has_no_free_text_so_gemini_cannot_write_a_number_or_a_verdict():
    fields = Hypothesis.model_json_schema()["properties"]
    assert set(fields) == {"kind", "metric", "expected_direction", "product_id", "zone", "tag"}
    assert "enum" in fields["kind"] and "enum" in fields["expected_direction"]


# ---------------------------------------------------------------- end to end


def _session(store, i, value, mode="uncalibrated"):
    day = D0 + timedelta(days=7 * i)
    m = {"id": "blemishes", "label": "Blemishes", "unit": "count", "confidence": "indicative",
         "value": value, "within_session_sd": 1.0, "mdc95": 4.0, "delta": None,
         "verdict": "within_noise", "direction": "none", "extras": {}}  # fmt: skip
    result = {"site": "face_full", "capture_mode": mode, "metrics": [m],
              "quality": {"passed": True, "sharpness": 200.0 + i}}  # fmt: skip
    sid = f"s_{day:%Y%m%d}_{i:08x}"
    store.session_set(UID, sid, {
        "site": "face_full", "capture_mode": mode, "status": "done", "measured": True,
        "created_at": datetime(day.year, day.month, day.day, 11, tzinfo=None).isoformat() + "Z",
        "result_json": json.dumps(result),
    })  # fmt: skip
    return sid


def _routine(store):
    store.routine_set(UID, "r_niac", {
        "custom_name": "Niacinamide Serum", "brand": "Test", "category": "serum",
        "started_at": (D0 + timedelta(days=14)).isoformat(), "ended_at": None,
        "concerns": ["acne_blemishes"], "applied_sites": [],
    })  # fmt: skip


def test_end_to_end_only_supported_explanations_are_shown_and_kept(client, fake, monkeypatch):
    sids = [_session(fake.store, i, v) for i, v in enumerate([30, 31, 29, 30, 30, 20, 19, 21, 20])]
    _routine(fake.store)
    calls = []

    def propose(prompt_id, contents, schema, **kw):
        calls.append(prompt_id)
        assert "INPUT" in json.loads(contents[0])
        return Proposal(hypotheses=[
            Hypothesis(kind="product_started", metric="blemishes", product_id="r_niac",
                       expected_direction="down"),
            Hypothesis(kind="capture_conditions", metric="blemishes", expected_direction="up"),
            Hypothesis(kind="product_started", metric="blemishes", product_id="ghost",
                       expected_direction="down"),
        ])  # fmt: skip

    monkeypatch.setattr(gemini, "generate_json", propose)
    res = client.get(f"/v1/sessions/{sids[-1]}/why/blemishes")
    assert res.status_code == 200, res.text
    out = res.json()
    assert out["source"] == "gemini" and out["dropped"] == 1 and out["proposed"] == 2
    assert [s["kind"] for s in out["supported"]] == ["product_started"]
    text = out["supported"][0]["text"]
    assert "Test Niacinamide Serum" in text and "not proof" in text
    chip = out["supported"][0]["checked_by"]
    assert "Shift-after-date test" in chip and "adjusted p" in chip and "(Holm, 2 tests)" in chip
    # every number in the sentence comes from the test's own numbers
    r = out["supported"][0]["result"]
    assert f"about {round(r['before'])}" in text and f"about {round(r['after'])}" in text
    assert {c["result"]["status"] for c in out["checked"]} <= {
        "supported", "not_supported", "not_enough_data"
    }  # fmt: skip
    # every tested explanation in plain words, the supported one first
    assert [(t["kind"], t["outcome"]) for t in out["tested"]][0] == ("product_started", "supported")
    assert len(out["tested"]) == 2 and out["tested"][1]["kind"] == "capture_conditions"
    assert out["tested"][1]["text"].startswith("Photo light, sharpness or head turn: ")
    # kept on the session: a repeat costs no Gemini call
    assert client.get(f"/v1/sessions/{sids[-1]}/why/blemishes").json() == out
    assert calls == ["why_changed"]


def test_too_few_check_ins_say_so_without_asking_gemini(client, fake, monkeypatch):
    sids = [_session(fake.store, i, v) for i, v in enumerate([30, 20, 19])]
    monkeypatch.setattr(
        gemini, "generate_json", lambda *a, **k: (_ for _ in ()).throw(AssertionError)
    )
    out = client.get(f"/v1/sessions/{sids[-1]}/why/blemishes").json()
    assert out["enough"] is False and out["supported"] == [] and out["n_check_ins"] == 3


def test_gemini_down_falls_back_to_the_rule_and_the_same_tests(client, fake, monkeypatch):
    sids = [_session(fake.store, i, v) for i, v in enumerate([30, 31, 29, 30, 30, 20, 19, 21, 20])]
    _routine(fake.store)

    def down(*a, **k):
        raise gemini.GeminiError("unavailable")

    monkeypatch.setattr(gemini, "generate_json", down)
    out = client.get("/v1/sessions/latest/why/blemishes").json()
    assert out["session_id"] == sids[-1] and out["source"] == "rules"
    assert [s["kind"] for s in out["supported"]] == ["product_started"]


def test_unknown_metric_or_session_is_not_found(client, fake):
    assert client.get("/v1/sessions/s_nope/why/blemishes").status_code == 404
    sid = _session(fake.store, 0, 10)
    assert client.get(f"/v1/sessions/{sid}/why/skin_age").status_code == 404


# ---------------------------------------------------------------- one request's tests together


def _null_request(seed):
    """A series where nothing happened (noise around one level, photo conditions and noted tags
    at random) and five hypotheses about it, as one request would test them."""
    import random

    rng = random.Random(seed)
    n = 10
    pts = [
        why_stats.Point(
            sid=f"s{i}", day=D0 + timedelta(days=7 * i), value=rng.gauss(20, 2), mdc95=0.5,
            light=rng.gauss(70, 3), sharpness=rng.gauss(200, 20), yaw=abs(rng.gauss(0, 4)),
            tags={"stress_work"} if rng.random() < 0.3 else set(),
        )
        for i in range(n)
    ]  # fmt: skip
    products = {
        "r_a": {"name": "A", "category": "serum", "started": D0 + timedelta(days=17),
                "stopped": None, "concerns": [], "actives": [], "zones": []},
        "r_b": {"name": "B", "category": "toner", "started": D0 - timedelta(days=30),
                "stopped": D0 + timedelta(days=31), "concerns": [], "actives": [], "zones": []},
    }  # fmt: skip
    logs = [
        {"date": (D0 + timedelta(days=d)).isoformat(), "used": {"r_a": rng.random() < 0.5}}
        for d in range(1, 7 * n)
    ]
    hyps = [
        Hypothesis(kind="product_started", metric="blemishes", product_id="r_a",
                   expected_direction="down"),
        Hypothesis(kind="product_stopped", metric="blemishes", product_id="r_b",
                   expected_direction="up"),
        Hypothesis(kind="usage_frequency", metric="blemishes", product_id="r_a",
                   expected_direction="down"),
        Hypothesis(kind="capture_conditions", metric="blemishes", expected_direction="up"),
        Hypothesis(kind="note_event", metric="blemishes", tag="stress_work",
                   expected_direction="up"),
    ]  # fmt: skip
    return hyps, pts, products, logs


def test_on_a_null_series_five_hypotheses_give_a_false_fits_at_most_5_percent(monkeypatch):
    monkeypatch.setattr(why_stats, "SAMPLES", 300)  # fewer shuffles per test, same seed
    seeds = range(300)
    corrected = uncorrected = 0
    for seed in seeds:
        hyps, pts, products, logs = _null_request(seed)
        assessed = hypotheses.assess(hyps, pts, products, logs)
        corrected += any(r["status"] == "supported" for _, r in assessed)
        uncorrected += any(  # what each test alone said, before the correction
            r["status"] == "supported" or r.get("reason") == "not significant once corrected"
            for _, r in assessed
        )
    print(
        f"any false fits: {uncorrected / len(seeds):.3f} before, {corrected / len(seeds):.3f} Holm"
    )
    assert corrected / len(seeds) <= 0.05
    assert corrected <= uncorrected


def test_holm_adjusts_together_and_keeps_the_capture_tests_own_bonferroni():
    rs = [
        why_stats.check("supported", "shift_after_date", p=0.01),
        why_stats.check("supported", "capture_covariates", p=0.01, looks=3),
        why_stats.check("supported", "dose_response", p=0.04),
        why_stats.check("not_enough_data", "tagged_vs_rest", n_with=1),
    ]
    out = why_stats.holm(rs)
    assert [r.get("p_adj") for r in out] == [0.03, 0.06, 0.06, None]
    assert [r["status"] for r in out] == [
        "supported", "not_supported", "not_supported", "not_enough_data"
    ]  # fmt: skip
    assert out[0]["family"] == 3


def test_stopping_a_blemish_product_does_not_explain_fewer_blemishes():
    """The Mei case: Gemini proposed "2 weeks after you stopped the BHA" for a blemish drop."""
    products = {
        "r_bha": {"name": "BHA", "category": "exfoliant", "started": D0 - timedelta(days=60),
                  "stopped": D0 + timedelta(days=21), "concerns": ["acne_blemishes"],
                  "actives": ["salicylic acid"], "zones": []},
        "r_c": {"name": "Cleanser", "category": "cleanser", "started": D0 + timedelta(days=14),
                "stopped": None, "concerns": ["dryness_barrier"], "actives": [], "zones": []},
    }  # fmt: skip
    stop_down = Hypothesis(kind="product_stopped", metric="blemishes", product_id="r_bha",
                           expected_direction="down")  # fmt: skip
    stop_up = stop_down.model_copy(update={"expected_direction": "up"})
    start_down = Hypothesis(kind="product_started", metric="blemishes", product_id="r_c",
                            expected_direction="up")  # fmt: skip
    kept, rejected = hypotheses.directions([stop_down, stop_up, start_down], "blemishes", products)
    assert kept == [stop_up, start_down]  # the cleanser is not made for blemishes: no rule
    assert rejected[0]["product_id"] == "r_bha"
    assert rejected[0]["reason"] == "direction_contradicts_product"
    # an active alone is enough: salicylic acid is made for shine too
    assert hypotheses.expected_way("product_started", {"concerns": [], "actives": [
        "salicylic acid"]}, "shine") == "down"  # fmt: skip
    # under-eye is wanted higher: starting a product made for it means up
    eye = {"concerns": ["dark_circles"], "actives": []}
    assert hypotheses.expected_way("product_started", eye, "dark_circles") == "up"
    assert hypotheses.expected_way("product_stopped", eye, "dark_circles") == "down"
    # the rule proposes the BHA's stop the way code expects
    pts = _series([30, 31, 29, 30, 30, 20, 19, 21, 20])
    rule = hypotheses.by_rules("blemishes", products, pts)
    assert ("product_stopped", "r_bha", "up") in [
        (h.kind, h.product_id, h.expected_direction) for h in rule
    ]


# ---------------------------------------------------------------- what was tested, in words

BLEM = {"id": "blemishes", "label": "Blemishes", "verdict": "within_noise", "delta": -1.0}
STARTED = Hypothesis(kind="product_started", metric="blemishes", product_id="r_niac",
                     expected_direction="down")  # fmt: skip
CORRECTED = {"status": "not_supported", "test": "shift_after_date", "effect": -19.4, "band": 4.0,
             "p": 0.0449, "p_adj": 0.18, "family": 4, "shift_day": "2026-08-31",
             "onset_days": 14, "reason": "not significant once corrected"}  # fmt: skip


def test_a_test_that_fails_only_the_correction_says_so_in_plain_words():
    t = hypotheses.tested_line(STARTED, CORRECTED, "Blemishes", 0, _products(), BLEM)
    assert t["outcome"] == "not_significant" and not t["improved_since"]
    assert t["text"] == (
        "Started Niacinamide 17 Aug → blemishes −19 from 31 Aug; "
        "p 0.04, not significant once corrected for 4 tests"
    )
    capture = Hypothesis(kind="capture_conditions", metric="blemishes", expected_direction="up")
    r = {"status": "not_supported", "test": "capture_covariates", "p": 0.31, "looks": 3}
    t = hypotheses.tested_line(capture, r, "Blemishes", 0, _products(), BLEM)
    assert (t["outcome"], t["text"]) == (
        "no_link",
        "Photo light, sharpness or head turn: no clear link (p 0.31)",
    )
    short = {"status": "not_enough_data", "test": "dose_response", "n": 2}
    usage = Hypothesis(kind="usage_frequency", metric="blemishes", product_id="r_niac",
                       expected_direction="down")  # fmt: skip
    t = hypotheses.tested_line(usage, short, "Blemishes", 0, _products(), BLEM)
    assert t["text"] == "How often you used Niacinamide: not enough check-ins to test yet"


def test_a_reading_that_improved_after_a_product_started_is_acknowledged_not_caused():
    """Home says "Blemishes improved since you started it"; the why sheet must not read as a
    contradiction when the stricter timing test cannot single the product out."""
    improved = {**BLEM, "verdict": "real_change", "delta": -7.0}
    t = hypotheses.tested_line(STARTED, CORRECTED, "Blemishes", 0, _products(), improved)
    assert t["improved_since"] and t["outcome"] == "not_significant"
    assert t["text"] == (
        "Blemishes improved after you started Niacinamide (17 Aug); the timing test can't "
        "single it out yet (p 0.04, not significant once corrected for 4 tests)."
    )
    # moved the other way: no "improved"
    other = {**BLEM, "verdict": "real_change", "delta": 7.0}
    t = hypotheses.tested_line(STARTED, CORRECTED, "Blemishes", 0, _products(), other)
    assert not t["improved_since"] and "improved" not in t["text"]


# ---------------------------------------------------------------- the split-face trial offer

NIAC_ID = "the-ordinary-niacinamide-10-zinc-1"  # a leave-on serum for acne_blemishes
CLEANSER_ID = "cerave-acne-foaming-cream-cleanser"  # rinse-off: not one side only


def _with(product_id, **kw):
    return {"r_niac": {**_products()["r_niac"], "product_id": product_id, **kw}}


def test_a_product_statistics_cannot_single_out_gets_a_split_face_trial_offer():
    improved = {**BLEM, "verdict": "real_change", "delta": -7.0}
    t = hypotheses.tested_line(STARTED, CORRECTED, "Blemishes", 0, _with(NIAC_ID), improved)
    assert t["trial"] == {
        "entry_id": "r_niac",
        "metric_id": "blemishes",
        "label": "Blemishes",
        "name": "Niacinamide",
        "reason": "timing test: p 0.04, not significant once corrected for 4 tests",
    }
    # also when the timing test passed alone but not once corrected, without Home's "improved"
    t = hypotheses.tested_line(STARTED, CORRECTED, "Blemishes", 0, _with(NIAC_ID), BLEM)
    assert t["trial"]["metric_id"] == "blemishes"


def test_no_offer_for_a_rinse_off_product_a_stopped_one_or_no_link():
    improved = {**BLEM, "verdict": "real_change", "delta": -7.0}
    line = hypotheses.tested_line
    assert "trial" not in line(STARTED, CORRECTED, "Blemishes", 0, _with(CLEANSER_ID), improved)
    assert "trial" not in line(STARTED, CORRECTED, "Blemishes", 0, _products(), improved)  # custom
    stopped = _with(NIAC_ID, stopped=D0 + timedelta(days=40))
    assert "trial" not in line(STARTED, CORRECTED, "Blemishes", 0, stopped, improved)
    no_link = {"status": "not_supported", "test": "shift_after_date", "p": 0.4}
    assert "trial" not in line(STARTED, no_link, "Blemishes", 0, _with(NIAC_ID), BLEM)
