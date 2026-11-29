import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "cost_report", Path(__file__).resolve().parent.parent / "scripts" / "cost_report.py"
)
cost_report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cost_report)

OLD = {
    "generated_at": "2026-11-28T09:00:00+00:00",
    "window_days": 30,
    "rows": [
        {"unit": "Wisp answer", "usd": 0.0047, "parts": []},
        {"unit": "Proof Ask answer", "usd": 0.1446, "note": "before slicing", "parts": []},
    ],
}
NEW = {
    "generated_at": "2026-11-29T09:00:00+00:00",
    "window_days": 1,
    "rows": [{"unit": "Wisp answer", "usd": 0.005, "parts": []}],
}


def test_measured_row_replaced_unseen_row_kept_with_its_own_window():
    rows = {r["unit"]: r for r in cost_report.merge_cost(OLD, NEW)["rows"]}
    assert rows["Wisp answer"]["usd"] == 0.005
    assert rows["Wisp answer"]["window_days"] == 1
    ask = rows["Proof Ask answer"]  # no calls in the 1-day window: not dropped
    assert ask["usd"] == 0.1446
    assert ask["window_days"] == 30 and ask["measured_at"] == OLD["generated_at"]


def test_hand_written_note_survives_a_remeasure_unless_the_new_row_has_one():
    new = {**NEW, "rows": [{"unit": "Proof Ask answer", "usd": 0.01, "parts": []}]}
    merged = cost_report.merge_cost(OLD, new)
    ask = next(r for r in merged["rows"] if r["unit"] == "Proof Ask answer")
    assert ask["usd"] == 0.01 and ask["note"] == "before slicing"


def test_new_unit_is_appended_and_empty_file_works():
    new = {**NEW, "rows": [{"unit": "Brand new", "usd": 1, "parts": []}]}
    merged = cost_report.merge_cost(OLD, new)
    assert [r["unit"] for r in merged["rows"]] == ["Wisp answer", "Proof Ask answer", "Brand new"]
    assert [r["unit"] for r in cost_report.merge_cost(None, NEW)["rows"]] == ["Wisp answer"]
