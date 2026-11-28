"""The baseline's sclera brightness reaches the engine (AnalyzeRequest baseline_reference,
engine 0.5.0): stored from the baseline's result, sent with its photos' spread."""

from app import baselines


def _result(light_reference=None):
    r = {
        "engine_version": "0.5.0",
        "frames_used": 5,
        "metrics": [
            {"id": "tone_ita", "value": 30.0, "mdc95": 33.93, "within_session_sd": 0.6,
             "verdict": "no_baseline"},
            {"id": "glow", "value": 60.0, "mdc95": 15.21, "within_session_sd": None,
             "verdict": "no_baseline"},
        ],
    }  # fmt: skip
    if light_reference is not None:
        r["light_reference"] = light_reference
    return r


DOC = {"site": "face_full", "capture_mode": "uncalibrated", "created_at": None}


def test_a_baseline_keeps_its_sclera_and_spread_and_sends_them():
    lr = {"sclera_l_star": 66.1, "reference_l_star": 64.0, "adjusted": True, "frames": 5,
          "sclera_frames": 4}  # fmt: skip
    doc = baselines.build("s1", DOC, _result(lr))
    assert doc["sclera_l_star"] == 64.0  # the brightness its numbers are expressed in
    sent = baselines.for_request(doc)
    assert sent["tone_ita"]["within_session_sd"] == 0.6
    assert "within_session_sd" not in sent["glow"]  # none: the schema's optional field left out
    assert baselines.reference_for_request(doc) == {"sclera_l_star": 64.0, "session_id": "s1"}


def test_no_sclera_no_reference():
    doc = baselines.build("s1", DOC, _result())
    assert "sclera_l_star" not in doc
    assert baselines.reference_for_request(doc) is None
    assert baselines.reference_for_request(None) is None
