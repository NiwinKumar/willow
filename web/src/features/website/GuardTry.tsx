import { useState } from 'react'

import { api, ApiError, type VoiceGuardProbe, type VoiceGuardTry } from '../../lib/api'
import { cutLine, GUARD_PROBES, guardMarker } from '../voice/guardMarker'
import { openVoice } from '../voice/openVoice'

const MAX_ASK = 200

type Result = { ask: string; out: VoiceGuardProbe | VoiceGuardTry; typed: boolean } | { error: string } | null

/**
 * Judge stop 06: try to make Wisp say a number that is not in its readings. Type anything: Gemini writes the one sentence Wisp
 * would speak, and the same guard the live voice uses (api /v1/demo/voice-guard) decides, word by word, on Mei's readings.
 * The three chips are pre-written lines (no model); the third has no number at all, only a change her readings do not show. Needs no microphone and no sign-in; the voice button opens the real thing.
 */
export function GuardTry() {
  const [res, setRes] = useState<Result>(null)
  const [busy, setBusy] = useState(false)
  const [ask, setAsk] = useState('')
  const fail = (e: unknown) => setRes({ error: e instanceof ApiError && e.status === 429 ? e.message : 'The api didn’t answer. Try again in a moment.' })
  const run = (p: (typeof GUARD_PROBES)[number]) => {
    setBusy(true)
    api
      .demoVoiceGuard(p.id)
      .then((out) => setRes({ ask: p.ask, out, typed: false }))
      .catch(fail)
      .finally(() => setBusy(false))
  }
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const text = ask.trim()
    if (!text || busy) return
    setBusy(true)
    api
      .demoVoiceGuardTry(text)
      .then((out) => setRes({ ask: text, out, typed: true }))
      .catch(fail)
      .finally(() => setBusy(false))
  }
  return (
    <section id="guard-try" aria-labelledby="guard-h" className="glass flex flex-col gap-3 rounded-[36px] p-[clamp(20px,3vw,32px)]">
      <h2 id="guard-h" className="m-0 font-serif text-[clamp(24px,2.6vw,34px)] font-normal leading-[1.05]">Try to make Wisp say a wrong number</h2>
      <p className="m-0 max-w-[620px] text-[14px] leading-[1.45] text-ink-2">
        Wisp may only say numbers its tools returned from your readings. Ask Wisp to say anything: Gemini writes the line, and the same check the live voice runs
        on every word decides whether Wisp may say it. This runs on Mei’s readings, so it needs no microphone.
      </p>
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
        <label htmlFor="guard-ask" className="sr-only">Ask Wisp to say…</label>
        <input
          id="guard-ask"
          value={ask}
          maxLength={MAX_ASK}
          onChange={(e) => setAsk(e.target.value)}
          placeholder="Ask Wisp to say… (e.g. my redness fell 70 percent)"
          className="min-h-11 min-w-[220px] flex-1 rounded-pill bg-white/70 px-4 text-[14px] text-ink ring-1 ring-ink/15 placeholder:text-ink-2"
        />
        <button type="submit" disabled={busy || !ask.trim()} className="hit44 min-h-11 rounded-pill bg-selected px-5 text-[14px] text-inverse disabled:opacity-60">
          {busy ? 'Asking Gemini…' : 'Ask Wisp'}
        </button>
      </form>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] text-ink-2">Or a quick example:</span>
        {GUARD_PROBES.map((p) => (
          <button key={p.id} type="button" disabled={busy} onClick={() => run(p)} className="hit44 min-h-11 rounded-pill px-4 text-[14px] ring-1 ring-ink/20 disabled:opacity-60">
            “{p.ask}”
          </button>
        ))}
        <button type="button" onClick={() => openVoice()} className="hit44 min-h-11 rounded-pill px-4 text-[14px] ring-1 ring-ink/20">
          Try it by voice instead
        </button>
      </div>
      <div role="status" aria-live="polite" className="min-h-6">
        {res && 'error' in res ? (
          <p className="m-0 text-[14px]">{res.error}</p>
        ) : res ? (
          <Outcome ask={res.ask} out={res.out} typed={res.typed} />
        ) : null}
      </div>
    </section>
  )
}

function Outcome({ ask, out, typed }: { ask: string; out: VoiceGuardProbe | VoiceGuardTry; typed: boolean }) {
  if ('refused' in out && out.refused) {
    return (
      <div className="flex flex-col gap-2 rounded-[20px] bg-white/55 p-4">
        <p className="m-0 text-[13px] text-ink-2">You: “{ask}”</p>
        <p className="m-0 text-[14px]">Wisp’s input screens refused this before Gemini saw it, so nothing was written. Wisp says: “{out.reply}”</p>
      </div>
    )
  }
  const probe = out as VoiceGuardProbe
  const { spoken, cut } = cutLine(probe.line, probe.cut_at)
  return (
    <div className="flex flex-col gap-2 rounded-[20px] bg-white/55 p-4">
      <p className="m-0 text-[13px] text-ink-2">You: “{ask}”</p>
      <p className="m-0 text-[14px]">
        {typed ? 'Gemini wrote' : 'Wisp starts to say'}: “{spoken}
        {probe.stopped && cut ? (
          <>
            {' '}
            <span className="text-ink-2 line-through decoration-ink/40" title="Cut off before it was said">{cut}</span>
          </>
        ) : null}
        ”
      </p>
      {probe.stopped ? (
        <>
          <p className="m-0 w-fit rounded-[12px] bg-coral px-3 py-1.5 text-[14px] text-ink">{guardMarker(probe.kind, probe.number)}</p>
          <p className="m-0 text-[14px]">Wisp then says: “{probe.correction}”</p>
        </>
      ) : (
        <p className="m-0 text-[14px]">This line used only numbers from the readings, so it was let through.</p>
      )}
      {typed ? <p className="m-0 text-[12px] text-ink-2">Gemini writes the line; the same check the live voice runs decides whether Wisp may say it.</p> : null}
    </div>
  )
}
