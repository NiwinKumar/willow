import base64

import pytest
from pydantic import ValidationError

from app import catalog, gemini, limits, shelf_scan

CATALOG = (
    {
        "product_id": "the-ordinary-glycolic-acid-7-exfoliating-toner",
        "brand": "The Ordinary",
        "name": "Glycolic Acid 7% Exfoliating Toner",
        "category": "toner",
        "concerns": ["texture_pores"],
        "key_actives": [{"name": "glycolic acid", "pct": 7}],
        "inci": ["Aqua", "Glycolic Acid"],
        "image_url": "https://theordinary.com/toner.png",
    },
    {
        "product_id": "cerave-hydrating-cleanser",
        "brand": "CeraVe",
        "name": "Hydrating Cleanser",
        "category": "cleanser",
        "concerns": ["dryness_barrier"],
        "key_actives": [{"name": "ceramide np", "pct": None}],
        "inci": ["Aqua", "Glycerin", "Ceramide NP"],
    },
)

IMAGE = {"image": {"mime_type": "image/png", "data_base64": base64.b64encode(b"png").decode()}}


@pytest.fixture(autouse=True)
def small_catalog(monkeypatch):
    monkeypatch.setattr(catalog, "products", lambda: CATALOG)


def _item(brand, name, box=(100, 50, 900, 300)):
    return {"brand": brand, "product_name": name, "box_2d": list(box), "confidence": "high"}


def _gemini(monkeypatch, photo_shows="products", items=()):
    seen = {}

    def fake(prompt_id, contents, schema, **kw):
        seen["prompt_id"] = prompt_id
        return schema.model_validate({"photo_shows": photo_shows, "items": list(items)})

    monkeypatch.setattr(gemini, "generate_json", fake)
    return seen


def test_schema_rejects_a_box_outside_the_photo_and_caps_the_items():
    with pytest.raises(ValidationError):
        shelf_scan.ShelfItem.model_validate(_item("A", "B", (0, 0, 1200, 10)))
    with pytest.raises(ValidationError):
        shelf_scan.ShelfItem.model_validate(_item("A", "B", (500, 0, 400, 10)))  # ymin > ymax
    many = shelf_scan.ShelfScan.model_validate(
        {"photo_shows": "products", "items": [_item("A", "B")] * 20}
    )
    assert len(many.items) == shelf_scan.MAX_ITEMS


def test_packs_are_matched_to_the_catalog_with_slots_and_the_rest_not_in_catalog(
    client, fake, monkeypatch
):
    client.post("/v1/routine", json={"product_id": "cerave-hydrating-cleanser", "slots": ["am"]})
    seen = _gemini(
        monkeypatch,
        items=[
            _item("The Ordinary", "Glycolic Acid 7% Toning Solution"),
            _item("CeraVe", "Hydrating Cleanser"),
            _item("Lumen Lab", "Night Recovery Serum"),
        ],
    )
    res = client.post("/v1/shelf-scan", json=IMAGE)
    assert res.status_code == 200, res.text
    toner, cleanser, unknown = res.json()["items"]
    assert seen == {"prompt_id": "shelf_scan"}
    assert toner["match"]["product_id"] == "the-ordinary-glycolic-acid-7-exfoliating-toner"
    assert toner["slots"] == ["pm"] and not toner["in_routine"]  # an AHA: evening
    assert cleanser["slots"] == ["am", "pm"] and cleanser["in_routine"]
    assert unknown["match"] is None and unknown["slots"] == []
    assert len(client.get("/v1/routine").json()["entries"]) == 1  # nothing was saved


def test_a_face_in_the_photo_is_refused_with_nothing_read(client, fake, monkeypatch):
    _gemini(monkeypatch, photo_shows="face_or_skin", items=[_item("CeraVe", "Hydrating Cleanser")])
    body = client.post("/v1/shelf-scan", json=IMAGE).json()
    assert body["refused"] is True and body["items"] == []
    assert body["message"] == shelf_scan.REFUSAL


def test_daily_cap_and_refunds(client, fake, monkeypatch):
    _gemini(monkeypatch, photo_shows="other")  # nothing read: the use is given back
    for _ in range(limits.CAPS["shelf_scan"][0] + 2):
        assert client.post("/v1/shelf-scan", json=IMAGE).status_code == 200
    _gemini(monkeypatch, items=[_item("CeraVe", "Hydrating Cleanser")])
    per_person = limits.CAPS["shelf_scan"][0]
    codes = [client.post("/v1/shelf-scan", json=IMAGE).status_code for _ in range(per_person + 1)]
    assert codes == [200] * per_person + [429]
