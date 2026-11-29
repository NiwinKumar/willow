"""One vocabulary: the words Willow uses for the same thing on every screen (the table in
web/src/lib/glossary.ts: change both together).

The model is told these words in its prompts. Because it sometimes writes a synonym anyway,
`normalise` rewrites the mechanical ones in code (a `noise band` is a `normal range`: same meaning,
no retry needed), so a shopper never reads two words for one thing. Numbers are never touched.
"""

from __future__ import annotations

import re

NORMAL_RANGE = "normal range"

# (pattern, replacement). Order matters only where patterns overlap (none do).
_REWRITES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\bnoise[- ]bands\b", re.I), "normal ranges"),
    (re.compile(r"\bnoise[- ](?:band|threshold|floor)\b", re.I), NORMAL_RANGE),
    (re.compile(r"\berror bars?\b", re.I), NORMAL_RANGE),
    (
        re.compile(
            r"\b(?:usual|typical)(?: photo-to-photo)? (?:range|variation)\b"
            r"|\bnormal(?: photo-to-photo)? variation\b|\bphoto-to-photo (?:range|variation)\b",
            re.I,
        ),
        NORMAL_RANGE,
    ),
    (re.compile(r"\bsynthetic (?=cohort|people|users?|data|shoppers)", re.I), "simulated "),
    (re.compile(r"\bstarting point\b", re.I), "baseline"),
    # "session" as a noun in user text; not ids or code (session_id, session-abc, sessionStorage)
    (re.compile(r"(?<![\w/.:-])sessions\b(?![-_/.:]\w)", re.I), "check-ins"),
    (re.compile(r"(?<![\w/.:-])session\b(?![-_/.:]\w)", re.I), "check-in"),
]


def find_banned(text: str) -> list[str]:
    """The banned synonyms still in `text` (empty once it has been through `normalise`)."""
    return [m.group(0) for pattern, _ in _REWRITES if (m := pattern.search(text))]


def _keep_case(found: str, use: str) -> str:
    return use[:1].upper() + use[1:] if found[:1].isupper() else use


def normalise(text: str) -> str:
    """`text` with each banned synonym replaced by the canonical word (first letter's case kept)."""
    for pattern, use in _REWRITES:
        text = pattern.sub(lambda m, use=use: _keep_case(m.group(0), use), text)
    return text
