"""Snap your shelf (GEMINI_SPEC.md section 12): one photo of a person's shelf of product packs.

Gemini lists each pack it can see (brand and name as printed, where it sits in the photo); code
matches each to the catalog (catalog.match, the label scan's matcher) and suggests morning or
evening from the product's category and actives. Nothing is saved: the person ticks what they
use, the web adds those through POST /v1/routine, and the routine check runs on the new routine.

A photo that shows a face or skin is never read: whatever else Gemini wrote, no item comes back
(the chat's photo rule, advisor.PHOTO_REFUSAL).
"""

from typing import Any, Literal

from google.genai import types
from pydantic import BaseModel, Field, field_validator, model_validator

from app import catalog, gemini, routine_check
from app.label_scan import LabelImage, decode_image

MAX_ITEMS = 12

INSTRUCTIONS = f"""List the skincare product packs visible in the photo of a shelf or counter.
- photo_shows: "products" when it shows skincare or cosmetic products in any form (bottles,
  tubes, jars, boxes, or their printed fronts or labels); "face_or_skin" when a face, a person or
  skin is visible anywhere in it; "other" when it shows neither.
- items: one per distinct pack you can see, at most {MAX_ITEMS}, left to right. brand and
  product_name exactly as printed on the pack; null when not legible. Never guess a name from the
  pack's shape or colour.
- box_2d: where the pack is, [ymin, xmin, ymax, xmax], whole numbers from 0 to 1000 of the photo's
  height and width.
- confidence: "high" when brand and name are both clearly legible, "medium" when one is partly
  legible, "low" otherwise.
- Never describe, judge or estimate anything about skin, a face or a person. When photo_shows is
  "face_or_skin", items is empty."""

REFUSAL = (
    "Willow reads product packs only, so this photo was not read. Take the shelf again with no "
    "people in the shot."
)
NOTHING = "No packs could be read. Try again with the labels facing the camera, in good light."


class ShelfItem(BaseModel):
    brand: str | None
    product_name: str | None
    box_2d: list[int] = Field(min_length=4, max_length=4)
    confidence: Literal["low", "medium", "high"]

    @field_validator("box_2d")
    @classmethod
    def _box(cls, v: list[int]) -> list[int]:
        ymin, xmin, ymax, xmax = v
        if not all(0 <= c <= 1000 for c in v) or ymin >= ymax or xmin >= xmax:
            raise ValueError("box_2d must be [ymin, xmin, ymax, xmax] within 0-1000")
        return v


class ShelfScan(BaseModel):
    photo_shows: Literal["products", "face_or_skin", "other"]
    items: list[ShelfItem] = Field(default_factory=list)

    @field_validator("items", mode="before")
    @classmethod
    def _at_most(cls, v: Any) -> Any:
        return v[:MAX_ITEMS] if isinstance(v, list) else v

    @model_validator(mode="after")
    def _no_faces(self) -> "ShelfScan":
        if self.photo_shows == "face_or_skin":
            self.items = []
        return self


class ShelfScanRequest(BaseModel):
    image: LabelImage


class ShelfMatch(BaseModel):
    product_id: str
    brand: str
    name: str
    category: str
    image_url: str | None = None
    score: float


class ShelfFound(BaseModel):
    brand: str | None
    product_name: str | None
    box_2d: list[int]
    confidence: Literal["low", "medium", "high"]
    match: ShelfMatch | None
    # From code rules (suggest_slots), only for a catalog match; the person can change it.
    slots: list[Literal["am", "pm"]] = Field(default_factory=list)
    in_routine: bool = False


class ShelfScanResponse(BaseModel):
    refused: bool = False
    message: str | None = None
    items: list[ShelfFound] = Field(default_factory=list)


# Sun-sensitising or best-at-night actives: evening. L-ascorbic acid: morning.
EVENING = {"retinoid", "aha", "bha", "pha", "bpo"}


def suggest_slots(product: dict[str, Any]) -> list[Literal["am", "pm"]]:
    """Morning, evening or both, from the catalog's category and key actives (never Gemini)."""
    category = product.get("category")
    if routine_check.is_sunscreen({"category": category, "custom_name": product.get("name")}):
        return ["am"]
    classes = routine_check.classes_of(product)
    if classes & EVENING:
        return ["pm"]
    if "laa" in classes:
        return ["am"]
    if category in ("cleanser", "moisturizer", "toner"):
        return ["am", "pm"]
    return ["pm"]


def matched(scan: ShelfScan, owned: set[str]) -> list[ShelfFound]:
    out = []
    for item in scan.items:
        found = catalog.match(item.brand, item.product_name)
        match = slots = None
        if found:
            product, score = found
            match = ShelfMatch(
                product_id=product["product_id"],
                brand=product["brand"],
                name=product["name"],
                category=product["category"],
                image_url=product.get("image_url"),
                score=round(score, 2),
            )
            slots = suggest_slots(product)
        out.append(
            ShelfFound(
                **item.model_dump(),
                match=match,
                slots=slots or [],
                in_routine=bool(match and match.product_id in owned),
            )
        )
    return out


def scan(image: LabelImage, owned: set[str]) -> ShelfScanResponse:
    """`owned`: catalog ids already in the person's routine (marked, never added twice)."""
    parts: list[types.Part | str] = [
        types.Part.from_bytes(data=decode_image(image.data_base64), mime_type=image.mime_type),
        "List the product packs on this shelf.",
    ]
    result = gemini.generate_json(
        "shelf_scan", parts, ShelfScan, instructions=INSTRUCTIONS, max_output_tokens=4096
    )
    if result.photo_shows == "face_or_skin":
        return ShelfScanResponse(refused=True, message=REFUSAL)
    items = matched(result, owned)
    return ShelfScanResponse(items=items, message=None if items else NOTHING)
