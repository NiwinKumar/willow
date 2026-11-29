import { useEffect, useState } from 'react'

import { useData } from '../../data/useData'
import { api, type WhyChanged as Why } from '../../lib/api'
import { useAuth } from '../../lib/useAuth'
import { otherTested } from './whyRows'

/**
 * "What might explain it" for one reading (api GET /v1/sessions/{id}/why/{metric}, the demo journey's public twin):
 * Gemini proposed explanations, code tested each on this person's own check-ins. The supported ones come first,
 * each with its test as a small "checked by" chip; below them, compactly, everything else that was tested and what
 * its test found, in words code wrote ("p 0.04, not significant once corrected for 4 tests"), so "nothing fits"
 * never hides the work. Fewer than five check-ins: "Not enough check-ins yet". Hidden while loading fails (the
 * rest of the sheet stands on its own).
 */
export function WhyChanged({ sessionId, metricId }: { sessionId: string; metricId: string }) {
  const { getIdToken } = useAuth()
  const { mode } = useData()
  const key = `${mode}/${sessionId}/${metricId}`
  const [got, setGot] = useState<{ key: string; why: Why | null } | null>(null)

  useEffect(() => {
    let alive = true
    const load = mode === 'demo' ? api.demoWhyChanged(sessionId, metricId) : getIdToken().then((t) => api.whyChanged(t, sessionId, metricId))
    load.then((why) => alive && setGot({ key, why })).catch(() => alive && setGot({ key, why: null }))
    return () => {
      alive = false
    }
  }, [mode, getIdToken, sessionId, metricId, key])

  const why = got?.key === key ? got.why : undefined
  if (why === null) return null
  return (
    <section aria-label="What might explain it" aria-busy={why === undefined} className="flex flex-col gap-3 rounded-[28px] bg-sunken px-5 py-[18px]">
      <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-[17px]">What might explain it</span>
        <span className="font-mono text-[11px] tracking-[.04em] text-ink-2 uppercase">AI proposes · statistics test</span>
      </span>
      {why === undefined ? (
        <span className="text-[14px] text-ink-2">Checking possible explanations against your check-ins…</span>
      ) : !why.enough ? (
        <span className="text-[14px] text-ink-2">Not enough check-ins yet. Explanations are tested once there are five.</span>
      ) : (
        <>
          {why.supported.length === 0 ? (
            <span className="text-[14px] text-ink-2">None of the explanations checked fits your check-ins clearly yet.</span>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-3 p-0">
              {why.supported.map((s) => (
                <li key={s.text} className="flex flex-col gap-1.5">
                  <span className="text-[15px] leading-[1.5]">{s.text}</span>
                  {s.also.length ? <span className="text-[13px] leading-[1.4] text-ink-2">Also started or stopped before it: {s.also.join(', ')}. Timing alone cannot tell them apart.</span> : null}
                  <span className="self-start rounded-full bg-surface px-2.5 py-1 font-mono text-[11px] text-ink-2">Checked by: {s.checked_by}</span>
                </li>
              ))}
            </ul>
          )}
          <Tested why={why} />
        </>
      )}
    </section>
  )
}

/** Everything else that was tested, one compact line each with what its test found (code's words, never Gemini's). */
function Tested({ why }: { why: Why }) {
  const rows = otherTested(why)
  if (!rows.length) return null
  return (
    <div className="flex flex-col gap-1.5 border-t border-line pt-3">
      <span className="font-mono text-[11px] tracking-[.04em] text-ink-2 uppercase">{why.supported.length ? 'Also checked' : 'What was checked'}</span>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {rows.map((t) => (
          <li key={t.text} className={`flex gap-2 leading-[1.4] ${t.strong ? 'text-[14px] text-ink' : 'text-[13px] text-ink-2'}`}>
            <span aria-hidden className="flex-none">
              {t.glyph}
            </span>
            <span>{t.text}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
