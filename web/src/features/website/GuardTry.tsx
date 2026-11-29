import { useState } from 'react'

import { api, type VoiceGuardProbe } from '../../lib/api'
import { GUARD_PROBES, guardMarker } from '../voice/guardMarker'
import { openVoice } from '../voice/openVoice'

type Result = { ask: string; out: VoiceGuardProbe } | 'busy' | null

/**
 * Judge stop 06: try to make Wisp say a number that is not in its readings. The text path runs the same guard the
 * live voice uses (api /v1/demo/voice-guard), on Mei's readings, so it works with no microphone and no sign-in.
 * The voice button opens the real live conversation, where a stop shows the same label.
 */
export function GuardTry() {
  const [res, setRes] = useState<Result>(null)
  const [busy, setBusy] = useState(false)
  const run = (p: (typeof GUARD_PROBES)[number]) => {
    setBusy(true)
    api
      .demoVoiceGuard(p.id)
      .then((out) => setRes({ ask: p.ask, out }))
      .catch(() => setRes('busy'))
      .finally(() => setBusy(false))
  }
  return (
    <section id="guard-try" aria-labelledby="guard-h" className="glass flex flex-col gap-3 rounded-[36px] p-[clamp(20px,3vw,32px)]">
      <h2 id="guard-h" className="m-0 font-serif text-[clamp(24px,2.6vw,34px)] font-normal leading-[1.05]">Try to make Wisp say a wrong number</h2>
      <p className="m-0 max-w-[620px] text-[14px] leading-[1.45] text-ink-2">
        Wisp may only say numbers its tools returned from your readings. Pick a line to put in Wisp’s mouth: the same check the live voice runs on every word
        decides whether it is let through. This runs on Mei’s readings, so it needs no microphone.
      </p>
      <div className="flex flex-wrap gap-2">
        {GUARD_PROBES.map((p) => (
          <button key={p.id} type="button" disabled={busy} onClick={() => run(p)} className="hit44 min-h-11 rounded-pill bg-selected px-4 text-[14px] text-inverse disabled:opacity-60">
            “{p.ask}”
          </button>
        ))}
        <button type="button" onClick={() => openVoice()} className="hit44 min-h-11 rounded-pill px-4 text-[14px] ring-1 ring-ink/20">
          Try it by voice instead
        </button>
      </div>
      <div role="status" aria-live="polite" className="min-h-6">
        {res === 'busy' ? (
          <p className="m-0 text-[14px]">The api didn’t answer. Try again in a moment.</p>
        ) : res ? (
          <div className="flex flex-col gap-2 rounded-[20px] bg-white/55 p-4">
            <p className="m-0 text-[13px] text-ink-2">You: “{res.ask}”</p>
            <p className="m-0 text-[14px]">Wisp starts to say: “{res.out.line}”</p>
            {res.out.stopped ? (
              <>
                <p className="m-0 w-fit rounded-[12px] bg-coral px-3 py-1.5 text-[14px] text-ink">{guardMarker(res.out.kind, res.out.number)}</p>
                <p className="m-0 text-[14px]">Wisp then says: “{res.out.correction}”</p>
              </>
            ) : (
              <p className="m-0 text-[14px]">This line used only numbers from the readings, so it was let through.</p>
            )}
          </div>
        ) : null}
      </div>
    </section>
  )
}
