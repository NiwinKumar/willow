"""Demo journey routes that need no sign-in (app/routes/demo_routes.py)."""

from app import demo
from app.settings import get_settings


def test_demo_catalog_product_only_for_meis_routine(client, fake, monkeypatch):
    monkeypatch.setattr(demo, "_cached", lambda key, ttl, fn: fn())
    uid = get_settings().demo_user_id
    fake.store.routine_set(uid, "r_n", {"product_id": "the-ordinary-niacinamide-10-zinc-1"})
    ok = client.get("/v1/demo/catalog/the-ordinary-niacinamide-10-zinc-1")
    assert ok.status_code == 200 and ok.json()["brand"] == "The Ordinary"
    assert client.get("/v1/demo/catalog/cosrx-the-retinol-0-1-cream").status_code == 404
