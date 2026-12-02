import json
from datetime import UTC, date, datetime

from app import gemini, proactive, watchlist
from app.store import MemoryStore

TODAY = date(2026, 11, 29)
NOW = datetime(2026, 11, 29, 9, tzinfo=UTC)


def entry(name, actives=(), slots=("pm",), category="serum", started="2026-11-20"):
    return {
        "brand": "B",
        "custom_name": name,
        "category": category,
        "key_actives": [{"name": a, "pct": None} for a in actives],
        "inci": [],
        "slots": list(slots),
        "started_at": started,
        "ended_at": None,
        "schedule": {"kind": "daily", "anchor": started},
    }


def session(day, status="done", metrics=(), passed=True):
    result = {"metrics": list(metrics), "quality": {"passed": passed, "reasons": []}}
    return {
        "status": status,
        "site": "face_full",
        "created_at": f"{day}T08:00:00+00:00",
        "result_json": json.dumps(result) if status == "done" else None,
        "measured": True,
    }


def metric(id_, direction, verdict="real_change", delta=-2.0):
    return {"id": id_, "label": id_, "value": 1.0, "delta": delta, "mdc95": 1.0,
            "verdict": verdict, "direction": direction}  # fmt: skip


def person() -> MemoryStore:
    """Retinol and an acid on the same evenings, no morning sunscreen, a check-in yesterday where
    redness fell (wanted) and blemishes rose."""
    s = MemoryStore()
    s.routine_set("u", "r1", entry("Retinol serum", ["retinol"]))
    s.routine_set("u", "r2", entry("Glycolic toner", ["glycolic acid"], category="exfoliant"))
    s.session_set("u", "s1", session("2026-11-01"))
    s.session_set(
        "u",
        "s2",
        session(
            "2026-11-28", metrics=[metric("redness", "decrease"), metric("blemishes", "increase")]
        ),
    )
    return s


def kinds(items):
    return [a["kind"] for a in items]


def test_candidates_come_from_the_persons_own_state():
    c = proactive.candidates(person(), "u", TODAY)
    got = {(x["kind"], x["ref"]) for x in c}
    assert ("fix_conflict", "c1") in got and ("add_missing_step", "am") in got
    assert ("celebrate", "redness") in got and ("explain_change", "blemishes") in got
    assert not any(k == "retake_photo" for k, _ in got)


def test_no_clash_nudge_until_the_person_says_which_days_they_use_each():
    s = person()
    s.routine_set("u", "r2", {**entry("Glycolic toner", ["glycolic acid"]), "schedule": None})
    assert not any(x["kind"] == "fix_conflict" for x in proactive.candidates(s, "u", TODAY))


def test_skin_tone_is_never_a_candidate():
    s = MemoryStore()
    s.session_set("u", "s1", session("2026-11-28", metrics=[metric("tone_ita", "increase")]))
    assert proactive.candidates(s, "u", TODAY) == []


def test_shine_and_glow_are_never_candidates():
    """The app no longer shows them (explain.NOT_SHOWN): no card may point at a reading it hides."""
    s = MemoryStore()
    s.session_set(
        "u",
        "s1",
        session("2026-11-28", metrics=[metric("shine", "increase"), metric("glow", "decrease")]),
    )
    assert proactive.candidates(s, "u", TODAY) == []


def test_a_failed_check_in_asks_for_a_retake_first():
    s = person()
    s.session_set("u", "s3", {"status": "failed", "created_at": "2026-11-29T07:00:00+00:00"})
    out = proactive.compute(s, "u", TODAY, NOW)
    assert out["source"] == "rules" and out["actions"][0]["kind"] == "retake_photo"
    assert out["actions"][0]["to"] == "checkin" and out["actions"][0]["cta"] == "Retake"


def test_validator_keeps_only_listed_actions_with_clean_lines():
    cands = proactive.candidates(person(), "u", TODAY)
    picks = proactive.Picks.model_construct(  # more than 3, to test each check at once
        actions=[
            proactive.Pick(kind="verdict_due", ref="r9", line="Judge it now."),  # not a candidate
            proactive.Pick(kind="fix_conflict", ref="c1", line="Your Retinol serum improved."),
            proactive.Pick(kind="add_missing_step", ref="am", line="Add SPF 50 each morning."),
            proactive.Pick(kind="celebrate", ref="redness", line="Your redness is " + "x" * 100),
            proactive.Pick(kind="explain_change", ref="blemishes", line="Blemishes rose: eczema?"),
            proactive.Pick(kind="fix_conflict", ref="c1", line="Keep r_1 apart."),
            proactive.Pick(kind="celebrate", ref="redness", line="Your redness improved."),
            proactive.Pick(kind="add_missing_step", ref="am", line="A morning sunscreen session."),
        ]
    )
    kept = proactive.validate(picks, cands)
    # the improvement claim only for celebrate; no new number; no condition; no ids; glossary words
    assert [(a["kind"], a["line"]) for a in kept] == [
        ("celebrate", "Your redness improved."),
        ("add_missing_step", "A morning sunscreen check-in."),
    ]


def test_urgent_kinds_lead_whatever_gemini_ordered():
    acts = [{"kind": k, "key": k} for k in ("celebrate", "fix_conflict", "checkin_due")]
    assert kinds(proactive.rank(acts)) == ["fix_conflict", "celebrate", "checkin_due"]


def test_gemini_picks_are_used_cached_and_dismissals_respected(monkeypatch):
    calls = []

    def fake(prompt_id, contents, schema, **kw):
        calls.append(contents[0])
        return proactive.Picks(
            actions=[
                proactive.Pick(kind="celebrate", ref="redness", line="Your redness eased."),
                proactive.Pick(
                    kind="fix_conflict",
                    ref="c1",
                    line="Retinol serum and Glycolic toner share evenings: a fix is ready.",
                ),  # fmt: skip
            ]
        )

    monkeypatch.setattr(gemini, "generate_json", fake)
    s = person()
    out = proactive.compute(s, "u", TODAY, NOW)
    assert out["source"] == "gemini" and kinds(out["actions"]) == ["fix_conflict", "celebrate"]
    assert out["actions"][1]["ask"] == "What helped my redness?"
    proactive.compute(s, "u", TODAY, NOW)
    assert len(calls) == 1  # same state: the kept answer

    proactive.dismiss(s, "u", "celebrate:redness", TODAY)
    out = proactive.compute(s, "u", TODAY, NOW)
    assert kinds(out["actions"]) == ["fix_conflict"]
    # a new state (a routine change) asks again, without the dismissed one in the input
    s.routine_set("u", "r3", entry("Sunscreen SPF 50", category="sunscreen", slots=["am"]))
    proactive.compute(s, "u", TODAY, NOW)
    assert len(calls) == 2 and "celebrate" not in calls[1] and "add_missing_step" not in calls[1]


def test_gemini_failure_falls_back_to_the_rules():
    out = proactive.compute(person(), "u", TODAY, NOW)
    assert out["source"] == "rules" and len(out["actions"]) == 3
    assert kinds(out["actions"]) == ["fix_conflict", "add_missing_step", "explain_change"]
    assert all(len(a["line"]) <= proactive.LINE_MAX for a in out["actions"])


def test_routes(client, fake):
    fake.store.routine_set("u_test", "r1", entry("Retinol serum", ["retinol"]))
    fake.store.routine_set("u_test", "r2", entry("Glycolic toner", ["glycolic acid"]))
    r = client.get("/v1/me/proactive")
    assert r.status_code == 200 and r.json()["read_only"] is False
    key = r.json()["actions"][0]["key"]
    assert client.post("/v1/me/proactive/dismiss", json={"key": key}).status_code == 204
    assert key not in [a["key"] for a in client.get("/v1/me/proactive").json()["actions"]]
    assert client.post("/v1/me/proactive/dismiss", json={"key": "nope:x"}).status_code == 422


def test_overnight_refresh_runs_once_per_local_day():
    s = person()
    s.user_merge("u", {"profile": {"checkin": {"days": [0], "time": "08:00", "tz": "UTC"}}})
    night = datetime(2026, 11, 29, 3, tzinfo=UTC)
    assert proactive.refresh_due(s, night)["refreshed"] == 1
    assert proactive.refresh_due(s, night)["refreshed"] == 0
    assert proactive.refresh_due(s, datetime(2026, 11, 30, 12, tzinfo=UTC))["refreshed"] == 0


# --- Proof's watchlist ------------------------------------------------------------------------


def prod(pid, tier, n=100, eligible=True):
    return {"product_id": pid, "tier": tier, "eligible": eligible, "n": n, "lift": 0.2,
            "lift_lo": 0.1, "goals": ["redness"]}  # fmt: skip


def camp(pid, lift=None, status="active"):
    inc = None
    if lift is not None:
        inc = {"exposed": {"n": 20}, "holdout": {"n": 12}, "lift": lift, "lift_lo": 0.01,
               "lift_hi": 0.2}  # fmt: skip
    return {"product_id": pid, "status": status, "stats": {"incrementality": inc}}


def test_watchlist_candidates_tier_changes_and_matured_results():
    day1 = [prod("p1", "proven"), prod("p2", "promising", n=300), prod("p3", "proven", n=50)]
    owned = [("c1", camp("p3", lift=0.08))]
    c, snap = watchlist.candidates(day1, owned, {}, None, TODAY)
    got = {(x["kind"], x["ref"]) for x in c}
    # first look: no tier baseline yet; p3 has a campaign running, p1 does not
    assert got == {("result_matured", "c1"), ("proven_no_campaign", "p1")}
    day2 = [prod("p1", "proven"), prod("p2", "proven", n=300), prod("p3", "proven", n=50)]
    c, _ = watchlist.candidates(day2, owned, snap, None, date(2026, 11, 30))
    got = {(x["kind"], x["ref"]) for x in c}
    assert ("tier_changed", "p2") in got and ("result_matured", "c1") in got
    # a week after it was first seen, a result is no longer news
    c, _ = watchlist.candidates(day2, owned, snap, None, date(2026, 12, 7))
    assert ("result_matured", "c1") not in {(x["kind"], x["ref"]) for x in c}


def test_watchlist_validator_and_fallback(monkeypatch):
    c, _ = watchlist.candidates([prod("p1", "proven")], [("c1", camp("p1", 0.08, "ended"))],
                                {}, None, TODAY)  # fmt: skip
    picks = watchlist.Picks(
        actions=[
            watchlist.Pick(kind="result_matured", ref="c1", line="The result is in: +8 pts."),
            watchlist.Pick(kind="proven_no_campaign", ref="p1", line="Clinically proven: 99%."),
        ]
    )
    kept = watchlist.validate(picks, c)
    assert [a["kind"] for a in kept] == ["result_matured"]
    fallback = watchlist.rules(c)
    assert [a["kind"] for a in fallback] == ["result_matured", "proven_no_campaign"]
    assert fallback[0]["product"]["id"] == "p1"


def test_first_build_counts_only_results_that_came_in_this_week():
    old = {**camp("p1", 0.08, "ended"), "ends_at": "2026-11-09T00:00:00+00:00"}
    new = {**camp("p2", 0.05, "ended"), "ends_at": "2026-11-26T00:00:00+00:00"}
    sample = {**camp("p3", 0.05, "ended"), "ends_at": "2026-11-28T00:00:00+00:00", "sample": True}
    c, _ = watchlist.candidates([], [("c1", old), ("c2", new), ("c3", sample)], {}, None, TODAY)
    assert [x["ref"] for x in c if x["kind"] == "result_matured"] == ["c2"]


def test_watchlist_answers_are_shared_and_warmed(monkeypatch):
    from app import autopilot

    watchlist.clear()
    calls = []

    def fake(prompt_id, contents, schema, **kw):
        calls.append(prompt_id)
        return watchlist.Picks(actions=[])

    monkeypatch.setattr(gemini, "generate_json", fake)
    monkeypatch.setattr(autopilot, "signals", lambda: {"products": [prod("p1", "proven")]})
    assert watchlist.warm(TODAY) >= 1 and len(calls) == 1  # the retailer orgs share one prompt
    # an account that joins later with the same candidates gets the kept answer at once
    c, _ = watchlist.candidates([prod("p1", "proven")], [], {}, None, TODAY)
    assert watchlist.ask_gemini(c) == [] and len(calls) == 1
    watchlist.clear()
