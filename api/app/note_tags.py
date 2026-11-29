"""A one-line note on a routine product, read into fixed tags (Nov 29).

The person writes how a product feels in their own words ("tingles a bit, smells odd"). Gemini
maps it to tags from a fixed list, each with a confidence word; only high and medium are kept.
Gemini never writes text the person sees and never makes up a tag (the schema is the list).
Self-reported, like app/feel.py: never part of a measurement, and not exported to Proof (its
perception rows read the cohort's feel answers from BigQuery, not routine notes). When Gemini
is down, past the daily cap, or answers "none", the note is saved without tags.
"""

import json
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field

from app import gemini, limits
from app.store import Store

NOTE_MAX = 140
TAGS = (
    "stinging",
    "dryness",
    "tightness",
    "breakouts",
    "oiliness",
    "redness_flare",
    "pleasant_texture",
    "scent_issue",
    # wear (research, Nov 29: the same sunscreen behaves differently over another product)
    "pilling",
    "visible_cast",
    "transfers",
    "under_makeup",
    "none",
)
# tags that can name another product of the routine ("pilled over my moisturiser")
PAIR_TAGS = ("pilling", "under_makeup")
Tag = Literal[
    "stinging",
    "dryness",
    "tightness",
    "breakouts",
    "oiliness",
    "redness_flare",
    "pleasant_texture",
    "scent_issue",
    "pilling",
    "visible_cast",
    "transfers",
    "under_makeup",
    "none",
]
MAX_TAGS = 4


class TagRead(BaseModel):
    tag: Tag
    confidence: Literal["high", "medium", "low"]


class NoteRead(BaseModel):
    tags: list[TagRead] = Field(default_factory=list, max_length=8)
    # the id of the OTHER product the note names, from ROUTINE only; null when none is named
    with_id: str | None = None


INSTRUCTIONS = f"""The person wrote a short note about how one skincare product feels to use.
Return every tag from this list that the note clearly says, with your confidence:
{", ".join(TAGS)}.
stinging = stings, tingles, burns; dryness = dry, flaky; tightness = feels tight; breakouts =
new spots or bumps; oiliness = greasy, oily, shiny; redness_flare = goes red, flushed;
pleasant_texture = nice texture, absorbs well, feels lovely; scent_issue = smell or fragrance
bothers them; pilling = pills, balls up, rolls off; visible_cast = white or grey cast, ashy,
looks orange; transfers = rubs off on clothes, collars, pillow, stains; under_makeup = works
or sits well under makeup. "none" only when the note says nothing about how it feels. Never
guess. with_id: when the note says this product pills over, or works with, another product of
the person's ROUTINE (by name, brand or kind, e.g. "my moisturiser"), that product's id from
ROUTINE; otherwise null. Never an id that is not in ROUTINE."""


def tags_of(out: NoteRead) -> list[str]:
    """High and medium confidence tags, in the list's order; "none" only on its own."""
    kept = {t.tag for t in out.tags if t.confidence in ("high", "medium")}
    kept.discard("none")
    return [t for t in TAGS if t in kept][:MAX_TAGS]


def pair_of(out: NoteRead, tags: list[str], routine: list[dict[str, str]]) -> str | None:
    """The companion product's routine entry id: only a pair tag with an id from the routine."""
    ids = {r["id"] for r in routine}
    return out.with_id if out.with_id in ids and set(tags) & set(PAIR_TAGS) else None


def read(
    store: Store, uid: str, text: str, routine: list[dict[str, str]] | None = None
) -> tuple[list[str], str, str | None]:
    """(tags, source, with_entry_id): source "gemini", or "none" when no reading was made.
    `routine`: the person's other products in use ({id, name}) a note may name."""
    routine = routine or []
    text = text.strip()[:NOTE_MAX]
    if not text:
        return [], "none", None
    try:
        limits.take(store, uid, "note_tags")
    except HTTPException:
        return [], "none", None
    try:
        out = gemini.generate_json(
            "note_tags",
            [json.dumps({"NOTE": text, "ROUTINE": routine})],
            NoteRead,
            instructions=INSTRUCTIONS,
            temperature=0.0,
            max_output_tokens=300,
        )
    except gemini.GeminiError:
        limits.refund(store, uid, "note_tags")
        return [], "none", None
    tags = tags_of(out)
    return tags, "gemini", pair_of(out, tags, routine)


def record(
    doc: dict[str, Any], text: str, tags: list[str], source: str, with_id: str | None = None
) -> None:
    """Keep the note on the entry; an empty note clears it."""
    text = text.strip()[:NOTE_MAX]
    if not text:
        doc["note"] = None
        return
    doc["note"] = {
        "text": text,
        "tags": tags,
        "source": source,
        "with_entry_id": with_id,
        "at": datetime.now(UTC).isoformat(),
    }
