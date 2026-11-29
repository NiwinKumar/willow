"""Finishing a product: three optional private answers (PUT /v1/routine/{id}/finish)."""

from datetime import UTC, datetime, timedelta

from tests.test_feel import _entry


def test_finish_answers_are_saved_optional_and_cleared_when_empty(client, fake):
    e = _entry(client, (datetime.now(UTC).date() - timedelta(days=30)).isoformat())
    assert e["finish"] is None
    today = datetime.now(UTC).date().isoformat()
    # stopping works exactly as before, with no answers
    stopped = client.patch(f"/v1/routine/{e['id']}", json={"ended_at": today}).json()
    assert stopped["finish"] is None and stopped["ended_at"]
    body = {"buy_again": "skip", "reasons": ["price", "price", "finish"]}
    saved = client.put(f"/v1/routine/{e['id']}/finish", json=body).json()
    assert saved["finish"]["buy_again"] == "skip" and saved["finish"]["reasons"] == [
        "price",
        "finish",
    ]
    assert "worked" not in saved["finish"] and saved["finish"]["answered_at"]
    assert client.put(f"/v1/routine/{e['id']}/finish", json={}).json()["finish"] is None


def test_finish_rejects_unknown_answers_and_fields(client, fake):
    e = _entry(client, (datetime.now(UTC).date() - timedelta(days=3)).isoformat())
    assert (
        client.put(f"/v1/routine/{e['id']}/finish", json={"buy_again": "maybe"}).status_code == 422
    )
    assert client.put(f"/v1/routine/{e['id']}/finish", json={"reaction": "yes"}).status_code == 422
    assert client.put("/v1/routine/nope/finish", json={}).status_code == 404
