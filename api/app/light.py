"""The light a close-up was taken in: the phone's torch or the room (docs/CONTRACT.md 3, 6).

Torch close-ups (behind the TORCH_CLOSEUP setting, off by default) are taken with the phone's
LED on at skin distance, so the room is a small share of the light. Their colours and their light
direction differ from a room-light close-up's, so they keep their own baseline
(baselines.key(..., "torch")) and are never compared with a room-light one.

A torch session carries `torch_gain`: how much brighter the web saw the frame get when the torch
went on (mean linear luminance of the centre, torch on / torch off, measured by the web,
web/src/features/checkin/torch.ts). Below TORCH_MIN_GAIN the torch did not clearly take over (no
LED light reached the skin, or direct sun swamped it): the session fails photo quality as
`torch_weak` and never becomes a baseline.
"""

from typing import Any, Literal

Light = Literal["torch", "room"]

# Interim (Nov 29, research/finals/macro-capture.md, "Physics at skin distance"): the web measures
# the gain where the person starts, a hand's width away, where the LED gives ~1,500-4,000 lux
# against 100-500 lux of room light indoors (a gain of ~4-40 in linear light). 2.0 = the room
# was at most half the light even there; at 2-3 cm the torch dominates far more. Not measured on
# a phone yet: set from the device test (torch on/off in 3 rooms).
TORCH_MIN_GAIN = 2.0

TORCH_WEAK_WARNING = (
    "the phone's light did not clearly brighten the skin, so this close-up was not measured: "
    "move out of direct sun and try again"
)


def light_of(doc: dict[str, Any]) -> str:
    """A session's light; sessions from before the field are room light."""
    return doc.get("light") or "room"


def torch_weak(doc: dict[str, Any]) -> bool:
    gain = doc.get("torch_gain")
    return light_of(doc) == "torch" and (gain is None or gain < TORCH_MIN_GAIN)


def mark_torch_weak(result: dict[str, Any]) -> None:
    """Fail a torch close-up whose torch did not take over: no reading, no verdict, no baseline."""
    quality = result["quality"]
    quality["passed"] = False
    if "torch_weak" not in quality["reasons"]:
        quality["reasons"].append("torch_weak")
    for m in result.get("metrics", []):
        m.update(value=None, within_session_sd=None, mdc95=None, delta=None)
        m.update(verdict="low_quality", direction="none")
    result["candidates"] = []  # spots found under a light we cannot vouch for
    result.setdefault("warnings", []).append(TORCH_WEAK_WARNING)
