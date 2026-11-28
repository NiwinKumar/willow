"""The white of the eye as a brightness reference for skin tone and glow (app/sclera.py),
relative to the person's own baseline. Synthetic arrays only."""

import math

import numpy as np
import pytest

from app import config, sclera
from app.color import linear_srgb_to_lab
from app.metrics.glow import glow as glow_metric
from app.metrics.tone import tone_ita
from app.pipeline_face import _light_reference, _sclera_band

PPM = 10.0  # px per mm


def _eye_points(open_frac: float = 0.33) -> tuple[np.ndarray, np.ndarray]:
    """478 mesh points with both eyes as ellipses (outline in mesh order, iris at the centre)
    and a linear image: skin, grey eye whites (Y = 0.4), dark irises."""
    pts = np.zeros((478, 2))
    img = np.full((300, 500, 3), (0.30, 0.20, 0.15), np.float32)
    a = 60.0
    b = a * open_frac
    for side, cx in (("right", 150.0), ("left", 350.0)):
        cy = 150.0
        for i, idx in enumerate(sclera.EYE_OUTLINE[side]):
            t = 2 * math.pi * i / 16
            pts[idx] = (cx + a * math.cos(t), cy + b * math.sin(t))
        c, ring = sclera.IRIS[side]
        pts[c] = (cx, cy)
        for j, idx in enumerate(ring):
            t = math.pi / 2 * j
            pts[idx] = (cx + 15 * math.cos(t), cy + 15 * math.sin(t))
        yy, xx = np.mgrid[:300, :500]
        img[((xx - cx) / a) ** 2 + ((yy - cy) / b) ** 2 <= 1] = 0.4
        img[(xx - cx) ** 2 + (yy - cy) ** 2 <= 15**2] = 0.03
    return pts, img


def test_reading_is_the_whites_lightness():
    pts, img = _eye_points()
    expected = 116 * 0.4 ** (1 / 3) - 16
    assert sclera.reading(img, pts, PPM) == pytest.approx(expected, abs=0.2)


def test_closed_eyes_give_no_reading():
    pts, img = _eye_points(open_frac=0.15)
    assert sclera.openness(pts) < config.SCLERA_MIN_OPEN
    assert sclera.reading(img, pts, PPM) is None


def test_a_dimmer_room_is_undone_on_skin_tone_exactly():
    """The same skin and eyes at half the light: k from the two whites brings the skin's ITA
    back to the brighter photo's."""
    pts, img = _eye_points()
    rng = np.random.default_rng(1)
    skin = (np.array([0.45, 0.30, 0.22]) * rng.uniform(0.9, 1.1, (40, 40, 1))).astype(np.float32)
    mask = np.ones((40, 40), bool)
    bright_ita, _ = tone_ita(linear_srgb_to_lab(skin), mask)
    dim_ita, dim = tone_ita(linear_srgb_to_lab(skin * 0.5), mask)
    k = sclera.scale(sclera.reading(img, pts, PPM), sclera.reading(img * 0.5, pts, PPM))
    assert k == pytest.approx(2 ** (1 / 3), rel=0.01)
    assert abs(dim_ita - bright_ita) > 10  # half a room's light moves ITA a lot
    assert sclera.ita(dim["l_star"], dim["b_star"], k) == pytest.approx(bright_ita, abs=0.3)


def test_a_dimmer_room_is_undone_on_glow():
    rng = np.random.default_rng(2)
    skin = (np.array([0.40, 0.28, 0.20]) * rng.uniform(0.95, 1.05, (200, 200, 1))).astype(
        np.float32
    )
    cheeks = np.ones((200, 200), bool)
    bright, _ = glow_metric(linear_srgb_to_lab(skin), skin, cheeks, PPM)
    dim, _ = glow_metric(linear_srgb_to_lab(skin * 0.6), skin * 0.6, cheeks, PPM)
    k = 0.6 ** (-1 / 3)
    assert sclera.glow(dim, k) == pytest.approx(bright, abs=0.05)


def test_a_misread_eye_is_not_a_room():
    assert sclera.scale(80.0, 1.0) is None  # far beyond config.SCLERA_MAX_STOPS
    assert sclera.scale(60.0, 60.0) == 1.0


def test_a_session_needs_half_its_photos_readable():
    assert sclera.session_reading([60.0, None, 62.0]) == 61.0
    assert sclera.session_reading([60.0, None, None]) is None
    assert sclera.session_reading([]) is None


def _frames(*readings):
    return [{"view": "front", "sclera_l": r} for r in readings]


def test_adjusted_only_against_a_baseline_with_a_reading():
    base = {"tone_ita": {"mean": 30.0, "mdc95": 33.93}}
    assert _light_reference(_frames(60.0, 61.0, 62.0), base, {"sclera_l_star": 55.0})["adjusted"]
    assert not _light_reference(_frames(60.0, 61.0), base, None)["adjusted"]
    assert not _light_reference(_frames(None, None, 61.0), base, {"sclera_l_star": 55.0})[
        "adjusted"
    ]
    own = _light_reference(_frames(60.0, 62.0), None, {"sclera_l_star": 55.0})
    assert not own["adjusted"] and own["reference_l_star"] == 61.0  # a baseline: its own white


def test_the_baseline_band_gets_the_sclera_floor_only_from_its_own_spread():
    base = {"mean": 30.0, "mdc95": 33.93, "n_frames": 5, "within_session_sd": 0.5}
    assert _sclera_band(base, "tone_ita")["mdc95"] == config.SCLERA_LIGHT_FLOOR["tone_ita"]
    wide = {**base, "within_session_sd": 10.0}
    assert _sclera_band(wide, "tone_ita")["mdc95"] > config.SCLERA_LIGHT_FLOOR["tone_ita"]
    stored = {"mean": 30.0, "mdc95": 33.93, "n_frames": 5}  # an api that sent no spread
    assert _sclera_band(stored, "tone_ita") == stored
    one = {"mean": 30.0, "mdc95": None, "n_frames": 1, "within_session_sd": None}
    assert _sclera_band(one, "tone_ita") == one
