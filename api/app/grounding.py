"""Grounded ingredient answers for Wisp (Gemini Search grounding on Vertex).

An ingredient or safety question that is not about the person's own readings ("is niacinamide
safe with retinol?", "what does bakuchiol do?") gets one separate grounded call: Google Search
grounding does not share a request with Wisp's function tools, so it runs before them and only
for this sub-question. What it returns is reference notes for the final reply (which still
passes every number and wording check; numbers in the notes are never added to what the reply
may quote) plus up to 3 source links, each kept only when it is in the grounding metadata and its
site is on ALLOWED_DOMAINS (dermatology associations, NIH and PubMed, regulators, hospitals).
"""

import logging
import re
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlparse

from google.genai import types

from app import gemini

log = logging.getLogger("willow.grounding")

MAX_SOURCES = 3

# A site matches when its host is the domain or a subdomain of it.
ALLOWED_DOMAINS = (
    # dermatology associations
    "aad.org",
    "skinsociety.org",
    "bad.org.uk",
    "dermnetnz.org",
    "dermatology.org.au",
    "iadvl.org",
    "eadv.org",
    # NIH, PubMed and other government health sites
    "nih.gov",
    "ncbi.nlm.nih.gov",
    "pubmed.ncbi.nlm.nih.gov",
    "medlineplus.gov",
    "nhs.uk",
    # regulators
    "fda.gov",
    "ec.europa.eu",
    "cosmeticsinfo.org",
    "cdsco.gov.in",
    "tga.gov.au",
    "gov.uk",
    # major hospitals
    "mayoclinic.org",
    "clevelandclinic.org",
    "hopkinsmedicine.org",
    "health.harvard.edu",
    "ucsfhealth.org",
)

# an ingredient or safety question: what it is, whether it is safe, how it mixes
INGREDIENT_ASK = re.compile(
    r"\b(ingredients?|inci|is (?:it |this |that )?safe|safe (?:to|for|with|in|during)|"
    r"side effects?|irritat\w*|allerg\w*|pregnan\w*|breastfeeding|nursing|"
    r"(?:can|should|could) i (?:use|mix|layer|combine)|mix(?:ed|ing)? with|"
    r"niacinamide|retinol|retinal|bakuchiol|salicylic|glycolic|lactic|azelaic|tranexamic|"
    r"hyaluronic|vitamin c|ascorbic|benzoyl|peptides?|ceramides?|squalane|fragrance|"
    r"parabens?|sulfates?|oxybenzone|zinc oxide|titanium dioxide)\b",
    re.I,
)
# about the person's own measurements and check-ins: answered from their data, never searched
OWN_DATA_ASK = re.compile(
    r"\b(my|our) (?:check-?ins?|readings?|results?|scores?|baselines?|measure\w*|photos?|"
    r"sessions?|progress|trend|spots?|texture|redness|hydration|pores?)\b"
    r"|\b(?:last|latest|this week'?s) (?:check-?in|session|reading)\b"
    r"|\bhow (?:is|has) my skin\b|\bwhat changed\b",
    re.I,
)

INSTRUCTIONS = (
    "You answer one ingredient or safety question for a skincare app, from what reputable "
    "sources say, in 3 to 5 short plain sentences. Cosmetic guidance only: never diagnose, "
    "never name a disease the person has, never promise a result, never claim a product is "
    "clinically proven. Do not give any numbers, percentages, concentrations or counts unless "
    "the source states them in a sentence you quote, and then name the source. If the sources "
    "disagree or the evidence is thin, say so. If it could involve a medicine or a medical "
    "condition, say to ask a doctor or pharmacist."
)


# Search is the model's choice and it skips it for well-known facts (Nov 29: 2 of 3 trial
# questions came back unsearched), so every question is asked with this prefix.
SEARCH_FIRST = (
    "Search the web for what dermatology associations, NIH or PubMed, regulators or major "
    "hospitals say, then answer this question: "
)


@dataclass
class Grounded:
    text: str
    sources: list[dict[str, str]]  # [{"title", "url"}], checked


def wants_grounding(question: str) -> bool:
    """An ingredient or safety question that is not about the person's own readings."""
    return bool(INGREDIENT_ASK.search(question)) and not OWN_DATA_ASK.search(question)


def allowed_domain(host: str) -> str | None:
    """The allowlist entry a site falls under, if any."""
    host = host.lower().strip(".")
    return next((d for d in ALLOWED_DOMAINS if host == d or host.endswith("." + d)), None)


def _chunk_host(web: Any) -> str:
    """The site of a grounding chunk. Vertex links are redirects (vertexaisearch.cloud.google
    .com), so the site is `domain`, else the `title` (which Vertex sets to the domain), else
    the link's own host when it is not a redirect."""
    domain = (getattr(web, "domain", None) or "").strip()
    if domain:
        return domain
    title = (getattr(web, "title", None) or "").strip()
    if re.fullmatch(r"[A-Za-z0-9.-]+\.[A-Za-z]{2,}", title):
        return title
    host = urlparse(getattr(web, "uri", None) or "").hostname or ""
    return "" if host.endswith("vertexaisearch.cloud.google.com") else host


def checked_sources(metadata: Any) -> list[dict[str, str]]:
    """Up to MAX_SOURCES links from the grounding metadata: only chunks the answer cites (the
    supports name them; every chunk when none do), only allowlisted sites, one per site. A link
    that is not in the metadata can never appear: the list is built from it alone."""
    if metadata is None:
        return []
    chunks = list(getattr(metadata, "grounding_chunks", None) or [])
    cited: list[int] = []
    for s in getattr(metadata, "grounding_supports", None) or []:
        cited += list(getattr(s, "grounding_chunk_indices", None) or [])
    order = list(dict.fromkeys(cited)) or list(range(len(chunks)))
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for i in order:
        if not 0 <= i < len(chunks):
            continue
        web = getattr(chunks[i], "web", None)
        url = getattr(web, "uri", None) if web else None
        if not url or urlparse(url).scheme != "https":
            continue
        host = _chunk_host(web).lower()
        site = allowed_domain(host) if host else None
        if not site or site in seen:
            continue
        seen.add(site)
        out.append({"title": (getattr(web, "title", None) or host)[:80], "url": url})
        if len(out) == MAX_SOURCES:
            break
    return out


def ground(question: str) -> Grounded | None:
    """One grounded call for the ingredient question; None when it fails or finds nothing
    usable (the turn then goes on without it)."""
    config = types.GenerateContentConfig(
        system_instruction=INSTRUCTIONS,
        temperature=0.2,
        max_output_tokens=1024,
        tools=[types.Tool(google_search=types.GoogleSearch())],
    )
    try:
        res = gemini.with_retry(
            "advisor_grounding",
            lambda model: gemini.client().models.generate_content(
                model=model,
                contents=SEARCH_FIRST + question,
                config=gemini.config_for(model, config),
            ),
        )
    except Exception as exc:  # grounding is an extra: its failure never fails the turn
        log.warning("grounding failed: %s: %s", type(exc).__name__, str(exc)[:200])
        return None
    cand = (res.candidates or [None])[0]
    text = (getattr(res, "text", None) or "").strip()
    sources = checked_sources(getattr(cand, "grounding_metadata", None)) if cand else []
    if not text or not sources:
        return None  # an answer without a checked source is not shown as grounded
    return Grounded(text=text, sources=sources)


NOTES_HEADER = (
    "REFERENCE NOTES (from reputable web sources, for the ingredient part of the question only; "
    "paraphrase, never quote a number from them, never present them as the person's own data):"
)
