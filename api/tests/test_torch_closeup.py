import pytest

from app import engine, light
from app.settings import get_settings


def _create(client, site="cheek_macro", n=3, **extra):
    return client.post(
        "/v1/sessions",
        json={
            "site": site,
            "capture_mode": "uncalibrated",
            "n_frames": n,
            "content_types": ["image/jpeg"] * n,
            **extra,
        },
    )


def _analyze(client, fake, created):
    for target in created["upload_urls"]:
        fake.put(target["object_uri"].split("/", 3)[3], content_type="image/jpeg")
    res = client.post(f"/v1/sessions/{created['session_id']}/analyze")
    assert res.status_code == 200, res.text
    return res.json()


@pytest.fixture
def torch_on(monkeypatch):
    monkeypatch.setattr(get_settings(), "torch_closeup", True)


@pytest.fixture
def sent(monkeypatch):
    """Every AnalyzeRequest the api sends, answered by the fixture engine."""
    requests = []

    def analyze(request):
        requests.append(request)
        return engine.fixture_result(request)

    monkeypatch.setattr(engine, "analyze", analyze)
    return requests


def test_torch_sessions_are_refused_while_the_flag_is_off(client, fake):
    res = _create(client, light="torch", torch_gain=6.0)
    assert res.status_code == 422
    assert res.json()["detail"]["code"] == "torch_off"


def test_the_torch_is_for_close_ups_only(client, fake, torch_on):
    assert _create(client, site="face_full", n=1, light="torch", torch_gain=6.0).status_code == 422
    assert _create(client, torch_gain=6.0).status_code == 422  # a gain without the torch


def test_torch_close_ups_keep_their_own_baseline_and_tell_the_engine(client, fake, torch_on, sent):
    room = _create(client).json()
    _analyze(client, fake, room)
    torch = _create(client, light="torch", torch_gain=6.0).json()
    view = _analyze(client, fake, torch)

    # never compared with the room-light close-up: it starts its own baseline
    assert view["session"]["is_baseline"] is True
    assert {m["verdict"] for m in view["result"]["metrics"]} == {"no_baseline"}
    assert (
        fake.store.baseline_get("u_test", "cheek_macro__uncalibrated")["session_id"]
        == (room["session_id"])
    )
    torch_base = fake.store.baseline_get("u_test", "cheek_macro__uncalibrated__torch")
    assert torch_base["session_id"] == torch["session_id"] and torch_base["light"] == "torch"
    # room requests are unchanged; the torch one asks for the torch floor
    assert "light" not in sent[0]["options"]
    assert sent[1]["options"]["light"] == "torch"
    assert "light" not in fake.docs[("u_test", room["session_id"])]

    later = _create(client, light="torch", torch_gain=4.0).json()
    view = _analyze(client, fake, later)
    assert sent[2]["baseline"]["redness"]["session_id"] == torch["session_id"]
    assert view["session"]["is_baseline"] is False


def test_a_torch_that_did_not_take_over_fails_as_torch_weak(client, fake, torch_on, sent):
    weak = _create(client, light="torch", torch_gain=light.TORCH_MIN_GAIN - 0.5).json()
    view = _analyze(client, fake, weak)
    assert view["result"]["quality"]["passed"] is False
    assert "torch_weak" in view["result"]["quality"]["reasons"]
    assert {m["verdict"] for m in view["result"]["metrics"]} == {"low_quality"}
    assert fake.store.baseline_get("u_test", "cheek_macro__uncalibrated__torch") is None


def _room_then_two_torch(client, fake, sent):
    room = _create(client).json()
    _analyze(client, fake, room)
    torch = _create(client, light="torch", torch_gain=6.0).json()
    _analyze(client, fake, torch)
    later = _create(client, light="torch", torch_gain=4.0).json()
    view = _analyze(client, fake, later)
    return room, torch, later, view


def test_timeline_and_session_view_label_the_light(client, fake, torch_on, sent):
    room, torch, later, view = _room_then_two_torch(client, fake, sent)
    assert view["session"]["light"] == "torch"
    assert _analyze_view(client, room)["session"]["light"] == "room"
    tl = client.get("/v1/timeline", params={"site": "cheek_macro"}).json()
    assert tl["baseline_session_ids"]["uncalibrated"] == room["session_id"]
    assert tl["torch_baseline_session_ids"] == {
        "calibrated_raw": None,
        "uncalibrated": torch["session_id"],
    }
    lights = {p["session_id"]: p["light"] for p in tl["metrics"]["redness"]}
    assert lights == {
        room["session_id"]: "room",
        torch["session_id"]: "torch",
        later["session_id"]: "torch",
    }


def _analyze_view(client, created):
    return client.get(f"/v1/sessions/{created['session_id']}").json()


def test_wisp_keeps_torch_readings_and_bands_apart_from_room_ones(
    client, fake, torch_on, sent, monkeypatch
):
    from app import advisor, baselines

    room, _, later, _ = _room_then_two_torch(client, fake, sent)
    latest = advisor.context(fake.store, "u_test")["latest_sessions"]
    assert latest["cheek_macro (uncalibrated)"]["session_id"] == room["session_id"]
    torch_entry = latest["cheek_macro (uncalibrated, torch)"]
    assert torch_entry["session_id"] == later["session_id"] and torch_entry["light"] == "torch"

    # the standard explanation of a torch session quotes the torch baseline's bands
    for doc in fake.docs.values():
        doc.pop("explanation_source", None)
    asked = []
    real = baselines.get
    monkeypatch.setattr(baselines, "get", lambda *a, **k: asked.append(a[-1]) or real(*a, **k))
    assert advisor.standard_explanation(fake.store, "u_test")["session_id"] == later["session_id"]
    assert asked == ["torch"]
