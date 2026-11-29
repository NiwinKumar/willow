"""The durable engine queue (app/tasks_queue.py): Cloud Tasks mocked at the REST call."""

import base64
import json

import pytest

from app import engine, engine_gate, tasks_queue
from app.settings import get_settings

URL = "https://willow-api.test/v1/internal/analyze-task"
UID = "u_test"


@pytest.fixture
def tasks(monkeypatch):
    """ENGINE_QUEUE=tasks with a full in-memory line; every Cloud Tasks call is recorded."""
    monkeypatch.setenv("ENGINE_QUEUE", "tasks")
    monkeypatch.setenv("TASKS_URL", URL)
    get_settings.cache_clear()
    gate = engine_gate.Gate(slots=1, wait_s=0, expected_s=45)
    gate._running = 1  # the one slot is taken; waiting is off in tasks mode
    monkeypatch.setattr(engine_gate, "current", lambda: gate)
    calls = []

    def call(method, url, body=None):
        calls.append((method, url, body))
        return {"stats": {"tasksCount": "3"}} if method == "GET" else {}

    monkeypatch.setattr(tasks_queue, "_call", call)
    yield calls
    get_settings.cache_clear()


def _ready(client, fake):
    created = client.post(
        "/v1/sessions",
        json={
            "site": "forearm_treated",
            "capture_mode": "calibrated_raw",
            "n_frames": 5,
            "content_types": ["image/x-adobe-dng"] * 5,
        },
    ).json()
    for t in created["upload_urls"]:
        fake.put(t["object_uri"].split("/", 3)[3])
    return created["session_id"]


def _created(calls):
    return [c for c in calls if c[0] == "POST"]


def test_a_full_line_queues_a_task_and_shows_the_place(client, fake, tasks):
    sid = _ready(client, fake)
    res = client.post(f"/v1/sessions/{sid}/analyze")
    assert res.status_code == 409
    detail = res.json()["detail"]
    assert detail["queued"] is True
    assert detail["position"] == 4  # 3 waiting in the queue, then this one
    doc = fake.store.session_get(UID, sid)
    assert doc["stage"] == "queued" and doc["queue"]["position"] == 4
    ((_, url, body),) = _created(tasks)
    assert url.endswith("/queues/engine-analyze/tasks")
    http = body["task"]["httpRequest"]
    assert http["url"] == URL and http["oidcToken"]["audience"] == URL
    assert json.loads(base64.b64decode(http["body"])) == {"uid": UID, "session_id": sid}
    # asking again (the web does) neither queues a second task nor runs the engine here
    again = client.post(f"/v1/sessions/{sid}/analyze")
    assert again.status_code == 409 and len(_created(tasks)) == 1


def test_a_queue_that_cannot_take_the_task_leaves_the_check_in_in_the_instance_line(
    client, fake, tasks, monkeypatch
):
    def broken(method, url, body=None):
        if method == "POST":
            raise RuntimeError("cloud tasks down")
        return {}

    monkeypatch.setattr(tasks_queue, "_call", broken)
    sid = _ready(client, fake)
    res = client.post(f"/v1/sessions/{sid}/analyze")
    # the in-memory line's own answer: in line, the person keeps asking (nothing is lost)
    assert res.status_code == 409
    assert "keeps your place" in res.json()["detail"]["message"]
    doc = fake.store.session_get(UID, sid)
    assert doc["status"] == "uploading" and doc.get("queue") is None
    assert doc.get("queued_by") is None


def test_the_worker_measures_a_queued_check_in_once(client, fake, tasks):
    sid = _ready(client, fake)
    client.post(f"/v1/sessions/{sid}/analyze")  # queued, session is "processing"
    client.app.dependency_overrides[tasks_queue._from_tasks] = lambda: None
    try:
        res = client.post("/v1/internal/analyze-task", json={"uid": UID, "session_id": sid})
        assert res.status_code == 200 and res.json() == {"ok": True}
        doc = fake.store.session_get(UID, sid)
        assert doc["status"] == "done" and doc["queue"] is None and doc["stage"] is None
        again = client.post("/v1/internal/analyze-task", json={"uid": UID, "session_id": sid})
        assert again.json()["note"] == "already measured"  # a task delivered twice
    finally:
        client.app.dependency_overrides.clear()


def test_a_worker_that_finds_the_engine_busy_answers_503_and_keeps_the_place(
    client, fake, tasks, monkeypatch
):
    sid = _ready(client, fake)
    client.post(f"/v1/sessions/{sid}/analyze")

    def busy(request):
        raise engine.EngineError("engine_timeout", "busy", 504, busy=True)

    monkeypatch.setattr(engine, "analyze", busy)
    monkeypatch.setattr(engine_gate, "BUSY_RETRY_S", 0.0)
    monkeypatch.setattr("app.analysis.QUEUED_ENGINE_WAIT_S", 0.0)
    client.app.dependency_overrides[tasks_queue._from_tasks] = lambda: None
    try:
        res = client.post("/v1/internal/analyze-task", json={"uid": UID, "session_id": sid})
    finally:
        client.app.dependency_overrides.clear()
    assert res.status_code == 503  # Cloud Tasks tries again with backoff
    doc = fake.store.session_get(UID, sid)
    assert doc["status"] == "processing" and doc["stage"] == "queued"


def test_the_worker_route_refuses_anyone_but_the_task_queue(client, tasks):
    body = {"uid": UID, "session_id": "s_x"}
    assert client.post("/v1/internal/analyze-task", json=body).status_code == 401
    bad = client.post(
        "/v1/internal/analyze-task", json=body, headers={"Authorization": "Bearer nope"}
    )
    assert bad.status_code == 401  # even with AUTH_MODE=dev: this route has no dev shortcut


def _worker_with_engine_error(client, fake, monkeypatch, retries: str):
    sid = _ready(client, fake)
    client.post(f"/v1/sessions/{sid}/analyze")

    def broken(request):
        raise engine.EngineError("internal", "Server Error")  # Cloud Run's 500 page

    monkeypatch.setattr(engine, "analyze", broken)
    client.app.dependency_overrides[tasks_queue._from_tasks] = lambda: None
    try:
        res = client.post(
            "/v1/internal/analyze-task",
            json={"uid": UID, "session_id": sid},
            headers={"X-CloudTasks-TaskRetryCount": retries},
        )
    finally:
        client.app.dependency_overrides.clear()
    return res, fake.store.session_get(UID, sid)


def test_a_transient_engine_500_is_tried_again_by_the_queue(client, fake, tasks, monkeypatch):
    res, doc = _worker_with_engine_error(client, fake, monkeypatch, "0")
    assert res.status_code == 503 and doc["status"] == "processing"


def test_after_its_retries_a_check_in_fails_and_is_refunded(client, fake, tasks, monkeypatch):
    res, doc = _worker_with_engine_error(client, fake, monkeypatch, "3")
    assert res.status_code == 200 and res.json()["ok"] is False
    assert doc["status"] == "failed"
