"""A routine product against the reason the person uses it (app/product_review.py)."""

from datetime import UTC, datetime, timedelta

from app import product_review


def _entry(client, **extra) -> dict:
    started = (datetime.now(UTC).date() - timedelta(days=71)).isoformat()
    r = client.post(
        "/v1/routine",
        json={"custom_name": "Night cream", "source": "manual", "started_at": started, **extra},
    )
    assert r.status_code == 200, r.text
    return r.json()


def test_the_reason_is_kept_on_add_and_can_be_changed(client, fake):
    e = _entry(client, aims=["dryness_barrier", "dryness_barrier"])
    assert e["aims"] == ["dryness_barrier"]
    assert e["aim_answers"] == [] and e["review"] is None

    url = f"/v1/routine/{e['id']}"
    changed = client.patch(url, json={"aims": ["acne_blemishes", "redness_sensitivity"]})
    assert changed.status_code == 200, changed.text
    assert changed.json()["aims"] == ["acne_blemishes", "redness_sensitivity"]
    # another change leaves the reason alone
    assert client.patch(url, json={"slots": ["pm"]}).json()["aims"] == [
        "acne_blemishes",
        "redness_sensitivity",
    ]
    assert client.patch(url, json={"aims": None}).json()["aims"] == []
    three = ["acne_blemishes", "redness_sensitivity", "dullness"]
    assert client.patch(url, json={"aims": three}).status_code == 422
    assert client.patch(url, json={"aims": ["wrinkles"]}).status_code == 422


def test_an_older_entry_has_no_reason_yet(client, fake):
    assert _entry(client)["aims"] == []
    assert client.get("/v1/routine").json()["entries"][0]["aims"] == []


def test_a_review_keeps_the_level_verdict_and_decision(client, fake):
    e = _entry(client, aims=["dryness_barrier"])
    url = f"/v1/routine/{e['id']}/review"
    client.put(f"/v1/routine/{e['id']}/feel", json={"verdict": "unsure", "tags": ["absorbs"]})

    r = client.put(
        url,
        json={"levels": {"dryness_barrier": 2}, "verdict": "working", "decision": "keep"},
    )
    assert r.status_code == 200, r.text
    got = r.json()
    assert [(a["aim"], a["level"], a["week"]) for a in got["aim_answers"]] == [
        ("dryness_barrier", 2, 10)
    ]
    assert got["review"]["decision"] == "keep" and got["review"]["week"] == 10
    assert got["feel"]["verdict"] == "working"
    assert got["feel"]["tags"] == ["absorbs"]  # the tags the person picked stay

    again = client.put(url, json={"levels": {"dryness_barrier": 1}}).json()
    assert [a["level"] for a in again["aim_answers"]] == [1]  # one answer a week
    assert again["review"]["decision"] == "keep"


def test_bad_reviews_are_refused(client, fake):
    e = _entry(client, aims=["acne_blemishes"])
    url = f"/v1/routine/{e['id']}/review"
    assert client.put(url, json={}).status_code == 422
    # a level is only asked about a goal Willow cannot read, and only one the product has
    assert client.put(url, json={"levels": {"acne_blemishes": 2}}).status_code == 422
    assert client.put(url, json={"levels": {"dryness_barrier": 2}}).status_code == 422
    assert client.put(url, json={"decision": "bin_it"}).status_code == 422
    assert client.put(url, json={"verdict": "working", "score": 9}).status_code == 422
    missing = "/v1/routine/r_missing/review"
    assert client.put(missing, json={"verdict": "working"}).status_code == 404


def test_weeks_stop_at_the_stop_day():
    doc = {"started_at": "2026-09-01", "ended_at": "2026-09-16", "aims": ["dryness_barrier"]}
    product_review.record(
        doc, {"dryness_barrier": 3}, "not_for_me", "stop", datetime(2026, 10, 1, tzinfo=UTC)
    )
    assert doc["aim_answers"][0]["week"] == 2 and doc["review"]["week"] == 2
    assert doc["feel"]["week"] == 2
