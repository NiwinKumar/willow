"""The white of the eye as a brightness reference for lightness readings (docs/METRICS.md,
"Sclera brightness reference"; research/finals/engine-upgrades.md #2).

Relative to the person's own baseline only: a later check-in's skin tone (ITA) and glow are read
as if its light were as bright as the baseline's, by the ratio of the two sessions' sclera
brightness. Never against a fixed target (that moved ITA by 30 degrees and broke agreement with
the expert Monk labels, research #2), never for colour (a dim, warm room gives the small, shaded
sclera a noisy chroma: real-light redness, evenness and under-eye got worse) and never for shine
(a gain invents clipped highlights). When either session has no readable sclera nothing is
adjusted and the room-light floor stays (config.ROOM_LIGHT_FLOOR).

Why a ratio is enough: scaling linear RGB by g scales X, Y, Z by g, so for skin (L* > 8, the
cube-root part of CIELAB) every pixel's L* + 16, a* and b* scale by k = g^(1/3), and medians
with them. k comes from the two sessions' sclera luminance: (Y_ref / Y_now)^(1/3).
"""

import math

import cv2
import numpy as np

from app import config
from app.color import linear_srgb_to_lab

# MediaPipe face mesh: each eye's outline, its iris centre and ring, its inner corner
EYE_OUTLINE = {
    "right": [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
    "left": [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466],
}
IRIS = {"right": (468, [469, 470, 471, 472]), "left": (473, [474, 475, 476, 477])}
INNER_CORNER = {"right": 133, "left": 362}
# lid gap (upper, lower) and eye width (outer, inner) points, per eye
OPENING = {"right": ((159, 145), (33, 133)), "left": ((386, 374), (263, 362))}


def openness(points: np.ndarray) -> float:
    """The less open eye's lid gap as a share of its width."""

    def one(side: str) -> float:
        (up, low), (a, b) = OPENING[side]
        width = float(np.hypot(*(points[a] - points[b])))
        return float(np.hypot(*(points[up] - points[low]))) / width if width else 0.0

    return min(one("right"), one("left"))


def _mask(shape: tuple[int, int], points: np.ndarray, px_per_mm: float, x0: int, y0: int):
    """Both eyes' sclera in a crop at (x0, y0): the outline pulled in from the lids, minus the
    iris disc (grown to drop the limbus ring) and the pink inner corner."""
    out = np.zeros(shape, np.uint8)
    r = max(1, round(config.SCLERA_LID_MM * px_per_mm))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
    off = np.array([x0, y0], float)
    for side, idx in EYE_OUTLINE.items():
        m = np.zeros(shape, np.uint8)
        cv2.fillPoly(m, [np.round(points[idx] - off).astype(np.int32)], 1)
        m = cv2.erode(m, kernel)
        c, ring = IRIS[side]
        cx, cy = points[c] - off
        rad = float(np.mean(np.hypot(*(points[ring] - points[c]).T))) * config.SCLERA_IRIS_GROW
        cv2.circle(m, (round(cx), round(cy)), round(rad), 0, -1)
        ix, iy = points[INNER_CORNER[side]] - off
        cv2.circle(m, (round(ix), round(iy)), round(config.SCLERA_CORNER_MM * px_per_mm), 0, -1)
        out |= m
    return out.astype(bool)


def reading(linear: np.ndarray, points: np.ndarray, px_per_mm: float) -> float | None:
    """The sclera's L* in one front photo, or None when it is not readable: eyes too closed,
    too little clean white (lashes, lid shadow, vessels and clipped pixels left out)."""
    if points.shape[0] < 478 or openness(points) < config.SCLERA_MIN_OPEN:
        return None
    idx = [i for ids in EYE_OUTLINE.values() for i in ids]
    h, w = linear.shape[:2]
    x0, y0 = np.floor(points[idx].min(axis=0)).astype(int) - 2
    x1, y1 = np.ceil(points[idx].max(axis=0)).astype(int) + 3
    x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, w), min(y1, h)
    if x1 - x0 < 4 or y1 - y0 < 4:
        return None
    crop = linear[y0:y1, x0:x1]
    px = crop[_mask(crop.shape[:2], points, px_per_mm, x0, y0)].reshape(-1, 3)
    px = px[px.max(axis=1) < config.SCLERA_CLIP]
    if len(px) < config.SCLERA_MIN_PX:
        return None
    lab = linear_srgb_to_lab(px.astype(np.float32))
    light, chroma = lab[:, 0], np.hypot(lab[:, 1], lab[:, 2])
    keep = light >= np.percentile(light, config.SCLERA_DROP_DARK_PCT)
    keep &= chroma <= np.percentile(chroma[keep], 100 - config.SCLERA_DROP_SATURATED_PCT)
    # what is left (60% x 80% of the white) must still cover half of the minimum
    if keep.sum() < max(config.SCLERA_MIN_PX, config.SCLERA_MIN_MM2 * px_per_mm**2) / 2:
        return None
    y = float(np.median(px[keep] @ np.array([0.2126, 0.7152, 0.0722], np.float32)))
    l_star = 116.0 * y ** (1 / 3) - 16.0 if y > 0.008856 else 903.3 * y
    return l_star if math.isfinite(l_star) and l_star > 0 else None


def session_reading(readings: list[float | None]) -> float | None:
    """A session's sclera L*: the median of its readable photos, when at least
    config.SCLERA_MIN_SHARE of them are readable."""
    ok = [r for r in readings if r is not None]
    if not ok or len(ok) < config.SCLERA_MIN_SHARE * len(readings):
        return None
    return float(np.median(ok))


def scale(reference_l: float, now_l: float) -> float | None:
    """k = g^(1/3), where g brings this session's sclera to the reference's brightness; None
    beyond config.SCLERA_MAX_STOPS (a misread eye, not a room)."""
    k = (_luminance(reference_l) / _luminance(now_l)) ** (1 / 3)
    return k if abs(3 * math.log2(k)) <= config.SCLERA_MAX_STOPS else None


def _luminance(l_value: float) -> float:
    """CIE Y (white = 1) of an L*."""
    return ((l_value + 16.0) / 116.0) ** 3 if l_value > 8.0 else l_value / 903.3


def l_star(value: float, k: float) -> float:
    return k * (value + 16.0) - 16.0


def ita(l_value: float, b_value: float, k: float) -> float:
    """ITA (tone.ita_degrees) of the skin's median L* and b* in the reference light."""
    return math.degrees(math.atan2(l_star(l_value, k) - 50.0, k * b_value))


def glow(value: float, k: float) -> float:
    """glow = L* + C* - w * texture (metrics/glow.py): L* + 16, C* and the L* texture all
    scale by k, the shine highlights left out are those of the photo as taken."""
    return k * value + 16.0 * (k - 1.0)


def glow_extras(extras: dict, k: float) -> dict:
    out = dict(extras)
    if "l_star" in out:
        out["l_star"] = l_star(out["l_star"], k)
    for key in ("chroma", "fine_texture"):
        if key in out:
            out[key] = k * out[key]
    return out
