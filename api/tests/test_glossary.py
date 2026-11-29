"""One vocabulary: a synonym the model writes for a Willow word is rewritten before it is read."""

from app import advisor_blocks, explain, glossary, metric_story, numbers


def test_normalise_rewrites_each_synonym_and_keeps_case():
    for said in (
        "noise band",
        "usual range",
        "typical variation",
        "normal photo-to-photo variation",
        "error bars",
    ):
        assert glossary.normalise(f"within your {said} of 0.3") == "within your normal range of 0.3"
    assert glossary.normalise("Noise bands are small.") == "Normal ranges are small."
    assert (
        glossary.normalise("Synthetic people, not real shoppers")
        == "Simulated people, not real shoppers"
    )
    assert glossary.normalise("your starting point") == "your baseline"
    assert glossary.find_banned("beyond your normal range of 0.3, a simulated cohort") == []


def test_explanation_from_gemini_comes_out_in_willow_words():
    exp = explain._Explanation(
        headline="Within your usual range",
        items=[
            explain._Item(
                metric_id="redness", summary="Redness is inside the typical variation of 0.3."
            )
        ],
        next_steps=["Keep the noise band in mind"],
        disclaimer="Cosmetic only",
    )
    assert exp.headline == "Within your normal range"
    assert exp.items[0].summary == "Redness is inside the normal range of 0.3."
    assert exp.next_steps == ["Keep the normal range in mind"]


def test_wisp_blocks_and_metric_story_come_out_in_willow_words():
    block = advisor_blocks.Block(
        type="bullets", items=["Beyond your usual range", "A synthetic cohort"]
    )
    assert block.items == ["Beyond your normal range", "A simulated cohort"]
    answer = advisor_blocks.Block(type="answer", text="Changed beyond your noise band.")
    assert answer.text == "Changed beyond your normal range."
    story = metric_story.StoryGemini(points=["Inside your typical variation."])
    assert story.points == ["Inside your normal range."]


def test_a_rewritten_comparison_still_checks_against_the_numbers():
    """The comparison checker reads 'normal range', so a rewrite keeps a false claim catchable."""

    metrics = [{"id": "redness", "label": "redness", "delta": -0.3, "mdc95": 0.25}]
    false = glossary.normalise("Redness moved by -0.3, within your usual range of 0.25.")
    assert numbers.false_comparison(false, metrics)
    true = glossary.normalise("Redness moved by -0.3, beyond your usual range of 0.25.")
    assert numbers.false_comparison(true, metrics) is None
