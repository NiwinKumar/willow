import { useEffect, useState } from 'react'

import { useData } from '../../data/useData'
import { api, type WhyChanged as Why } from '../../lib/api'
import { useAuth } from '../../lib/useAuth'

/**
 * "What might explain it" for one reading (api GET /v1/sessions/{id}/why/{metric}, the demo journey's public twin):
 * Gemini proposed explanations, code tested each on this person's own check-ins, and only the supported ones are
 * listed, each with its test as a small "checked by" chip. Fewer than five check-ins: "Not enough check-ins yet".
 * Hidden while loading fails (the rest of the sheet stands on its own).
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
      ) : why.supported.length === 0 ? (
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
    </section>
  )
}
