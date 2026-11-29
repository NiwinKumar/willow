from types import SimpleNamespace as NS

from app import advisor, gemini, grounding


def _chunk(uri, domain=None, title=None):
    return NS(web=NS(uri=uri, domain=domain, title=title))


def _meta(chunks, cited=None):
    supports = [NS(grounding_chunk_indices=cited)] if cited is not None else []
    return NS(grounding_chunks=chunks, grounding_supports=supports)


def test_wants_grounding_only_for_ingredient_questions_not_own_data():
    assert grounding.wants_grounding("Is niacinamide safe with retinol?")
    assert grounding.wants_grounding("Can I use glycolic acid while pregnant?")
    assert not grounding.wants_grounding("Did my redness improve since my last check-in?")
    assert not grounding.wants_grounding("Is niacinamide in my results trend?")
    assert not grounding.wants_grounding("Show me a cheap moisturiser")


def test_sources_keep_only_cited_allowlisted_https_one_per_site():
    redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/"
    meta = _meta(
        [
            _chunk(redirect + "a", domain="aad.org"),
            _chunk(redirect + "b", domain="random-blog.com"),
            _chunk(redirect + "c", title="pubmed.ncbi.nlm.nih.gov"),
            _chunk(redirect + "d", domain="www.aad.org"),  # same site as the first
            _chunk("http://nhs.uk/x", domain="nhs.uk"),  # not https
            _chunk(redirect + "f", domain="evilaad.org"),  # suffix lookalike
            _chunk(redirect + "g", domain="mayoclinic.org"),  # in metadata, not cited
        ],
        cited=[0, 1, 2, 3, 4, 5, 9],  # 9 is out of range
    )
    got = grounding.checked_sources(meta)
    assert [s["url"] for s in got] == [redirect + "a", redirect + "c"]


def test_sources_without_supports_use_every_chunk_and_none_means_none():
    assert grounding.checked_sources(None) == []
    meta = _meta([_chunk("https://x.test/a", domain="nih.gov")])
    assert len(grounding.checked_sources(meta)) == 1
    assert grounding.checked_sources(_meta([_chunk("https://x.test/a", domain="blog.com")])) == []


def _fake_grounded(monkeypatch, text, meta):
    res = NS(text=text, candidates=[NS(grounding_metadata=meta)])
    models = NS(generate_content=lambda **kw: res)
    monkeypatch.setattr(gemini, "client", lambda: NS(models=models))


def test_ground_returns_none_without_a_checked_source(monkeypatch):
    _fake_grounded(monkeypatch, "Fine.", _meta([_chunk("https://b.test/a", domain="blog.com")]))
    assert grounding.ground("is retinol safe?") is None


def test_ground_returns_text_and_sources(monkeypatch):
    meta = _meta([_chunk("https://n.test/a", domain="nih.gov")])
    _fake_grounded(monkeypatch, "Ask a doctor.", meta)
    got = grounding.ground("is retinol safe?")
    assert got and got.text == "Ask a doctor." and got.sources[0]["url"] == "https://n.test/a"


def test_ground_failure_never_raises(monkeypatch):
    def boom(**kw):
        raise RuntimeError("down")

    monkeypatch.setattr(gemini, "client", lambda: NS(models=NS(generate_content=boom)))
    assert grounding.ground("is retinol safe?") is None


def test_advisor_turn_carries_sources_and_prompts_with_notes(client, fake, monkeypatch):
    seen = {}
    got = grounding.Grounded(
        "Niacinamide is usually well tolerated.", [{"title": "NIH", "url": "https://n.test/a"}]
    )
    monkeypatch.setattr(grounding, "ground", lambda q: got)
    models = NS(generate_content=lambda **kw: NS(function_calls=None, candidates=[]))
    monkeypatch.setattr(gemini, "client", lambda: NS(models=models))

    def reply(name, contents, *a, **k):
        seen["prompt"] = contents[-1]
        text = "It is usually well tolerated."
        return advisor.Reply.model_validate({"blocks": [{"type": "answer", "text": text}]})

    monkeypatch.setattr(gemini, "generate_json", reply)
    msg = {"messages": [{"role": "user", "text": "Is niacinamide safe?"}]}
    res = client.post("/v1/advisor/chat", json=msg)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["sources"] == [{"title": "NIH", "url": "https://n.test/a"}]
    assert "REFERENCE NOTES" in seen["prompt"]
    assert any("Google Search" in r for r in body["retrieval"])
