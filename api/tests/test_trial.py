"""Split-face trial (app/trial.py, app/routes/trial_routes.py): the analysis on synthetic zone
series, the protocol validator, and the routes."""

import json
import random
from datetime import UTC, date, datetime, timedelta

from app import gemini, routine_log, trial

UID = "u_test"
START = date(2026, 9, 7)
NIACINAMIDE = "the-ordinary-niacinamide-10-zinc-1"  # concerns include acne_blemishes


def _doc(day: date, right: float, left: float, sd: float = 0.25, n: int = 5, mode="uncalibrated"):
    zones = {
        "right_cheek": {"value": right, "within_session_sd": sd, "mdc95": None, "n": n},
        "left_cheek": {"value": left, "within_session_sd": sd, "mdc95": None, "n": n},
    }
    result = {
        "quality": {"passed": True},
        "metrics": [{"id": "redness", "value": (right + left) / 2, "extras": {"by_zone": zones}}],
    }
    return {
        "site": "face_full",
        "status": "done",
        "measured": True,
        "capture_mode": mode,
        "created_at": datetime(day.year, day.month, day.day, 12, tzinfo=UTC),
        "result_json": json.dumps(result),
    }


def _series(effect: float, light: float = 0.0, weeks: int = 6, seed: int = 3):
    """Weekly check-ins from the start: the right (trial) side moves by `effect` a* a week; every
    week a room-light shift of up to `light` moves both sides together."""
    rng = random.Random(seed)
    rows = []
    for k in range(weeks + 1):
        shift = rng.uniform(-light, light) if k else 0.0
        right = 12.0 + shift + effect * k + rng.gauss(0, 0.1)
        left = 11.5 + shift + rng.gauss(0, 0.1)
        rows.append((f"s{k}", _doc(START + timedelta(weeks=k), right, left)))
    return rows


def _trial(side="right", ended=None):
    return {
        "side": side,
        "started_at": START.isoformat(),
        "ended_at": ended,
        "weeks": 6,
        "readings": ["redness"],
    }


def _redness(out):
    return next(r for r in out["readings"] if r["id"] == "redness")


def test_true_effect_on_the_trial_side_is_found():
    r = _redness(trial.analyze(_trial(), _series(effect=-0.5)))
    assert r["verdict"] == "changed_more"
    assert r["direction"] == "lower" and r["way"] == "improved"
    last = r["points"][-1]
    assert abs(last["difference"]) > last["band"]
    assert "beyond the noise" in r["words"]


def test_no_effect_is_no_difference():
    assert _redness(trial.analyze(_trial(), _series(effect=0.0)))["verdict"] == "no_difference"


def test_light_shift_on_both_sides_cancels():
    """A room-light swing far bigger than the band moves both sides: each side's own change is
    beyond its band, the difference between them is not."""
    r = _redness(trial.analyze(_trial(), _series(effect=0.0, light=4.0)))
    assert r["verdict"] == "no_difference"
    assert any(abs(p["treated_change"]) > p["treated_band"] for p in r["points"])
    assert all(abs(p["difference"]) <= p["band"] for p in r["points"])


def test_the_other_side_is_the_control():
    # the effect is on the right cheek, but this trial's treated side is the left
    r = _redness(trial.analyze(_trial(side="left"), _series(effect=-0.5)))
    assert r["treated_zone"] == "left_cheek" and r["verdict"] == "changed_more"
    assert r["direction"] == "higher" and r["way"] == "other_way"


def test_not_enough_checkins_and_no_baseline():
    rows = _series(effect=-0.5, weeks=2)
    out = trial.analyze(_trial(), rows)
    assert out["checkins"] == 2 and _redness(out)["verdict"] == "not_enough"
    late = [(s, d) for s, d in rows if s != "s0"]  # first check-in a week after the start
    out = trial.analyze(_trial(), late)
    assert out["baseline"] is None and _redness(out)["verdict"] == "not_enough"


def test_band_combines_four_readings_with_t():
    rows = _series(effect=0.0, weeks=1)
    p = _redness(trial.analyze(_trial(), rows))["points"][0]
    # four readings of SD 0.25 from 5 photos: t(0.975, 4) * sqrt(4 * 0.25^2)
    assert abs(p["band"] - 2.776 * 0.5) < 1e-3


def test_fewer_than_three_photos_gives_no_point():
    rows = [("s0", _doc(START, 12, 11)), ("s1", _doc(START + timedelta(7), 10, 11, n=2))]
    assert _redness(trial.analyze(_trial(), rows))["points"] == []


def test_other_capture_mode_and_after_end_are_left_out():
    rows = _series(effect=-0.5, weeks=4)
    rows.append(("raw", _doc(START + timedelta(days=30), 5.0, 11.5, mode="raw")))
    out = trial.analyze(_trial(ended=(START + timedelta(weeks=3)).isoformat()), rows)
    assert out["checkins"] == 3


def test_example_is_labelled_simulated():
    ex = trial.example()
    assert ex["simulated"] is True
    assert ex["analysis"]["readings"][0]["verdict"] == "changed_more"


# --- protocol validator ----------------------------------------------------------------------


def _plan(**kw):
    base = {
        "steps": ["Apply it on the trial side only, in the evening."],
        "keep_same": ["Cleanser and sunscreen on the whole face"],
        "watch": ["redness"],
        "weeks": 6,
        "invalid_if": ["Using it on both sides"],
    }
    return trial.PlanOut(**{**base, **kw})


def test_validator():
    facts = {"min_weeks": 4, "max_weeks": 8}
    ok = (["redness", "blemishes"], (4, 8), facts)
    assert trial.check_plan(_plan(), *ok) is None
    assert "watch" in trial.check_plan(_plan(watch=["shine"]), *ok)
    assert "weeks" in trial.check_plan(_plan(weeks=12), *ok)
    assert "left or right" in trial.check_plan(_plan(steps=["Apply on the left cheek"]), *ok)
    assert "words" in trial.check_plan(_plan(steps=["This will treat acne"]), *ok)
    assert "words" in trial.check_plan(_plan(steps=["Your skin will look better"]), *ok)
    assert "number" in trial.check_plan(_plan(steps=["Use 3 drops"]), *ok)


def test_window_and_readings_from_the_catalog():
    from app import catalog

    p = catalog.by_id(NIACINAMIDE)
    assert trial.window(p) == (4, 8)  # niacinamide's evidence clock
    assert trial.readings_for(p) == ["blemishes", "redness"]
    assert trial.new_actives(p, [{"key_actives": [{"name": "Niacinamide"}]}]) == ["zinc pca"]


# --- routes ----------------------------------------------------------------------------------


def _entry(client, product_id=NIACINAMIDE):
    return client.post("/v1/routine", json={"product_id": product_id, "slots": ["pm"]}).json()


def test_start_read_end(client, fake):
    entry = _entry(client)
    res = client.post("/v1/trials", json={"entry_id": entry["id"]})
    assert res.status_code == 200, res.text
    t = res.json()
    assert t["id"].startswith("tr_") and t["side"] in ("right", "left")
    assert t["status"] == "active" and t["protocol"]["source"] == "template"  # Gemini offline
    assert t["weeks"] == 8 and t["readings"] == ["blemishes", "redness"]
    assert "niacinamide" in t["protocol"]["patch_test"]
    assert t["analysis"]["baseline"] is None
    # one at a time
    assert client.post("/v1/trials", json={"entry_id": entry["id"]}).status_code == 409
    assert client.get(f"/v1/trials/{t['id']}").json()["id"] == t["id"]
    assert [x["id"] for x in client.get("/v1/trials").json()["trials"]] == [t["id"]]
    ended = client.post(f"/v1/trials/{t['id']}/end").json()
    assert ended["status"] == "ended" and ended["ended_at"] == routine_log.today().isoformat()
    assert client.post("/v1/trials", json={"entry_id": entry["id"]}).status_code == 200


def test_start_refusals(client, fake):
    assert client.post("/v1/trials", json={"entry_id": "r_nope"}).status_code == 404
    custom = client.post("/v1/routine", json={"custom_name": "Home balm", "slots": ["pm"]}).json()
    assert client.post("/v1/trials", json={"entry_id": custom["id"]}).status_code == 422
    assert client.get("/v1/trials/tr_00000000").status_code == 404


def test_gemini_protocol_is_used_when_valid_and_side_stays_codes(client, fake, monkeypatch):
    calls = []

    def answer(prompt_id, contents, schema, **kw):
        calls.append(prompt_id)
        return _plan(watch=["redness"], weeks=5, steps=["Apply it on the trial side at night."])

    monkeypatch.setattr(gemini, "generate_json", answer)
    t = client.post("/v1/trials", json={"entry_id": _entry(client)["id"]}).json()
    assert calls == ["trial_plan"]
    assert t["protocol"]["source"] == "gemini" and t["weeks"] == 5 and t["readings"] == ["redness"]


def test_rejected_gemini_protocol_falls_back(client, fake, monkeypatch):
    calls = []

    def answer(prompt_id, contents, schema, **kw):
        calls.append(prompt_id)
        return _plan(steps=["Apply it on the right cheek"], weeks=20)

    monkeypatch.setattr(gemini, "generate_json", answer)
    t = client.post("/v1/trials", json={"entry_id": _entry(client)["id"]}).json()
    assert len(calls) == 2 and t["protocol"]["source"] == "template"


def test_the_worked_example_is_public_for_demo_mode(client):
    res = client.get("/v1/demo/trial-example", headers={"X-Dev-Uid": ""})
    assert res.status_code == 200
    assert res.json()["simulated"] is True


# --- from the why sheet ----------------------------------------------------------------------

OFFER = {"entry_id": None, "metric_id": "blemishes", "label": "Blemishes", "name": "Niacinamide",
         "reason": "timing test: p 0.04, not significant once corrected for 4 tests"}  # fmt: skip


def test_validator_with_a_why_trial():
    facts = {"min_weeks": 4, "max_weeks": 8, "why_trial": {
        "reading_id": "blemishes", "label": "Blemishes", "reason": OFFER["reason"]}}  # fmt: skip
    ok = (["redness", "blemishes"], (4, 8), facts)
    why = ("Blemishes moved after you started it, but the timing test can't single it out "
           "(p 0.04, not significant once corrected for 4 tests).")  # fmt: skip
    assert trial.check_plan(_plan(watch=["blemishes"], why=why), *ok) is None
    assert "why" in trial.check_plan(_plan(watch=["blemishes"]), *ok)
    assert "reading_id" in trial.check_plan(_plan(watch=["redness"], why=why), *ok)
    causal = "The niacinamide caused the change; a trial will prove it."
    assert "causal" in trial.check_plan(_plan(watch=["blemishes"], why=causal), *ok)
    assert "number" in trial.check_plan(_plan(watch=["blemishes"], why="p 0.01 says so."), *ok)


def _kept_why(fake, entry_id, sid="s_why"):
    offer = {**OFFER, "entry_id": entry_id}
    tested = [{"kind": "product_started", "text": "...", "trial": offer}]
    fake.store.session_set(
        UID, sid, {"site": "face_full", "why": {"blemishes": {"out": {"tested": tested}}}}
    )
    return sid


def test_a_trial_from_the_why_sheet_says_why_with_the_servers_reason(client, fake, monkeypatch):
    entry = _entry(client)
    sid = _kept_why(fake, entry["id"])
    seen = []

    def answer(prompt_id, contents, schema, **kw):
        seen.append(contents[0])
        return _plan(watch=["redness"])  # leaves out the reading asked about: rejected twice

    monkeypatch.setattr(gemini, "generate_json", answer)
    body = {"entry_id": entry["id"], "why": {"session_id": sid, "metric_id": "blemishes"}}
    t = client.post("/v1/trials", json=body).json()
    facts = json.loads(seen[0].split("INPUT:\n", 1)[1])
    assert facts["why_trial"] == {"reading_id": "blemishes", "label": "Blemishes",
                                  "reason": OFFER["reason"]}  # fmt: skip
    assert t["protocol"]["source"] == "template" and t["readings"][0] == "blemishes"
    assert OFFER["reason"] in t["protocol"]["why"] and "caus" not in t["protocol"]["why"]
    assert t["from_why"] == {"session_id": sid, "metric_id": "blemishes"}


def test_a_why_reference_without_a_matching_offer_is_an_ordinary_trial(client, fake):
    entry = _entry(client)
    _kept_why(fake, "r_other")
    body = {"entry_id": entry["id"], "why": {"session_id": "s_why", "metric_id": "blemishes"}}
    t = client.post("/v1/trials", json=body).json()
    assert t["protocol"]["why"] is None and t["from_why"] is None


# --- the demo journey's plan (Mei, read-only) ------------------------------------------------

DEMO = "demo_willow"
WHY = ("Blemishes moved after you started it, but the timing test can't single it out "
       "(timing test: p 0.04, not significant once corrected for 4 tests).")  # fmt: skip


def _demo_why(fake, with_offer=True):
    from app import demo

    demo.clear_cache()
    offer = {**OFFER, "entry_id": "r_mei_niacinamide"}
    line = {"kind": "product_started", "text": "..."}
    tested = [{**line, "trial": offer} if with_offer else line]
    entry = {"product_id": NIACINAMIDE, "name": "Niacinamide 10% + Zinc 1%",
             "started_at": "2026-08-24", "slots": ["pm"]}  # fmt: skip
    fake.store.routine_set(DEMO, "r_mei_niacinamide", entry)
    fake.store.session_set(DEMO, "s_oct", {
        "site": "face_full", "created_at": datetime(2026, 10, 11, 11, tzinfo=UTC),
        "why": {"blemishes": {"key": "k1", "out": {"tested": tested}}}})  # fmt: skip


def test_the_demo_plan_is_built_from_meis_why_answer_and_kept(client, fake, monkeypatch):
    from app import demo

    _demo_why(fake)
    calls = []

    def answer(prompt_id, contents, schema, **kw):
        calls.append(prompt_id)
        return _plan(watch=["blemishes"], weeks=8, why=WHY)

    monkeypatch.setattr(gemini, "generate_json", answer)
    url = "/v1/demo/trial-plan?session_id=s_oct&metric_id=blemishes"
    res = client.get(url, headers={"X-Dev-Uid": ""})
    assert res.status_code == 200, res.text
    p = res.json()
    assert p["demo"] is True and "Mei's plan" in p["note"]
    assert p["protocol"]["source"] == "gemini" and p["protocol"]["why"] == WHY
    assert OFFER["reason"] in p["protocol"]["why"] and p["readings"] == ["blemishes"]
    assert p["started_at"] == "2026-10-11" and "48 days" in p["protocol"]["caveats"][0]
    # kept on the check-in: a fresh instance (memory cleared) asks Gemini nothing
    demo.clear_cache()
    again = client.get(url, headers={"X-Dev-Uid": ""}).json()
    assert calls == ["trial_plan"] and again == p


def test_the_demo_plan_without_an_offer_is_a_plain_404(client, fake):
    _demo_why(fake, with_offer=False)
    res = client.get("/v1/demo/trial-plan?session_id=s_oct&metric_id=blemishes")
    assert res.status_code == 404
    assert res.json()["detail"]["message"] == "Mei's why answer has no split-face trial to show."
    missing = client.get("/v1/demo/trial-plan?session_id=s_nope&metric_id=blemishes")
    assert missing.status_code == 404
