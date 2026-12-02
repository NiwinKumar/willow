import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'

import { AITag } from '../../components/willow/AITag'
import type { Session } from '../../data/types'
import { METRIC_META } from '../../lib/metrics'
import { METRIC_LOOK } from './metricLook'

const SEEN_KEY = 'willow.explained'

function seen(id: string): boolean {
  try {
    return (JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? '[]') as string[]).includes(id)
  } catch {
    return false
  }
}
function markSeen(id: string) {
  try {
    const list = JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? '[]') as string[]
    if (!list.includes(id)) sessionStorage.setItem(SEEN_KEY, JSON.stringify([...list.slice(-40), id]))
  } catch {
    /* private mode: it simply reveals again */
  }
}

const reduced = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Insights: the check-in's headline in Gemini's (or the template's) words, revealed word by word once per browser
 * session (whole under reduced motion), then its next steps, then the day's actions. The reading-by-reading lines sit
 * beside the photo and the readings they describe (ReadingWords), so this card says the main thing in full, never cut
 * behind "Read more" (Dec 2 review: text insights first).
 */
export function InsightsCard({ session, measured, actions, place, switcher }: { session: Session; measured: boolean; actions: ReactNode; place?: string; /** Several places checked in on this day: one card, a switch between their insights. */ switcher?: ReactNode }) {
  const ex = session.explanation
  // A baseline has nothing to compare yet: the AI text only repeats "this is your first check" per reading.
  // Said once, by code, with what was set and what happens next.
  const baselineLine = session.is_baseline && measured ? baselineSummary(session) : null
  const text = useMemo(() => {
    if (baselineLine) return baselineLine
    if (!ex) return ''
    // the headline, ending on a full stop; without one, the first reading's line
    const head = (ex.headline || ex.items[0]?.summary || '').trim()
    return head && !/[.!?…]$/.test(head) ? `${head}.` : head
  }, [ex, baselineLine])
  const words = useMemo(() => (text ? text.split(/\s+/) : []), [text])
  // Reveal once per session per browser session; the parent remounts this card per session (key).
  const [instant] = useState(() => !text || seen(session.id) || reduced())
  const [count, setCount] = useState(0)
  const shown = instant ? words.length : count
  useEffect(() => {
    if (instant) return
    const t0 = Date.now()
    const timer = window.setInterval(() => {
      const n = Math.floor((Date.now() - t0) / 34)
      setCount(Math.min(n, words.length))
      if (n >= words.length) {
        window.clearInterval(timer)
        markSeen(session.id)
      }
    }, 34)
    return () => window.clearInterval(timer)
  }, [instant, words.length, session.id])

  const busy = shown < words.length
  const hasActions = Array.isArray(actions) ? actions.length > 0 : Boolean(actions)
  return (
    <section aria-label="Insights" className="flex flex-col gap-2.5 rounded-[28px] bg-surface p-4 shadow-[0_30px_70px_-50px_rgba(0,0,0,.35)] squircle">
      <div className="flex items-center gap-2.5">
        <span aria-hidden className="size-7 shrink-0 animate-[wBreathe_5s_ease-in-out_infinite] rounded-full shadow-[0_0_14px_rgba(61,123,255,.4)]" style={{ background: 'radial-gradient(circle at 40% 35%, var(--aura-ice), var(--aura-sky) 55%, #1B1F7A)' }} />
        <h2 className="m-0 flex-1 text-[16px] font-normal">{place && !switcher ? `Insights · ${place}` : 'Insights'}</h2>
        {session.explanation_source === 'gemini' && measured && !baselineLine ? <AITag className="shrink-0 whitespace-nowrap" /> : null}
      </div>
      {switcher ? <div className="-mt-0.5">{switcher}</div> : null}
      {text ? (
        <div aria-busy={busy}>
          {/* Screen readers get the whole text at once; the reveal is visual only. */}
          <p className="sr-only">{text}</p>
          <p aria-hidden className="m-0 text-[17px] leading-[1.45] tracking-[-0.005em] [text-wrap:pretty]">
            {words.slice(0, shown).map((w, i) => (
              <span key={i} className={instant ? undefined : 'animate-[wWord_.5s_ease-out_both]'}>
                {w}{' '}
              </span>
            ))}
            {busy ? <span className="inline-block h-[14px] w-[7px] animate-[wBlink_1s_steps(2)_infinite] rounded-[3px] bg-[var(--aura-sky)] align-[-2px]" /> : null}
          </p>
        </div>
      ) : (
        <p className="m-0 text-[14.5px] leading-[1.55] text-ink-2">{measured ? 'No insights were written for this check-in. The numbers below are measured from your photos.' : 'Nothing was measured on this check-in, so there are no insights yet.'}</p>
      )}
      {ex?.next_steps.length && !baselineLine ? (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-[13px] leading-[1.45] text-ink-2">
          {ex.next_steps.slice(0, 3).map((s) => (
            <li key={s} className="flex gap-2">
              <span aria-hidden>·</span>
              {s}
            </li>
          ))}
        </ul>
      ) : null}
      {hasActions ? <div className="mt-auto flex flex-wrap justify-end gap-2 pt-1">{actions}</div> : null}
    </section>
  )
}

/** One next step: a small outline button (or the ink one for the main step) with an arrow. */
export function NextAction({ children, onClick, to, primary }: { children: ReactNode; onClick?: () => void; to?: string; primary?: boolean }) {
  const cls = `inline-flex min-h-9 items-center gap-1.5 rounded-pill px-3.5 text-[13px] leading-[1.2] no-underline transition-colors ${primary ? 'bg-selected text-inverse hover:bg-[#2a2a2a]' : 'text-ink shadow-[inset_0_0_0_1px_var(--line-strong)] hover:bg-ink/5'}`
  if (to)
    return (
      <Link to={to} className={cls}>
        {children}
        <span aria-hidden>→</span>
      </Link>
    )
  return (
    <button type="button" onClick={onClick} className={cls}>
      {children}
      <span aria-hidden>→</span>
    </button>
  )
}

/** "Your baseline is set from 5 photos: 9 readings, each with its own normal range. …" */
function baselineSummary(s: Session): string {
  const r = s.result
  if (!r) return ''
  const read = r.metrics.filter((m) => m.value !== null).length
  const photos = r.frames_used
  const range = photos >= 3 ? 'each with its own normal range' : 'without a normal range yet (that needs 3 or more usable photos)'
  return `Your baseline is set from ${photos} ${photos === 1 ? 'photo' : 'photos'}: ${read} ${read === 1 ? 'reading' : 'readings'}, ${range}. Every later check-in is compared with it, so take the next one in the same light and at the same distance.`
}

/**
 * The check-in in words, reading by reading, beside the photo and the tiles it describes: each line under its
 * reading's name, with the reading's own hue as its marker. Nothing for a baseline (nothing compared yet) or when no
 * words were written.
 */
export function ReadingWords({ session, shown }: { session: Session; /** the readings shown as tiles: only their words */ shown?: string[] }) {
  const items = session.is_baseline ? [] : (session.explanation?.items ?? []).filter((it) => !shown || shown.includes(it.metric_id))
  if (!items.length) return null
  return (
    <section aria-labelledby={`words-${session.id}`} className="flex flex-col gap-3 rounded-[28px] bg-surface p-4 shadow-[0_30px_70px_-50px_rgba(0,0,0,.35)] squircle">
      <div className="flex items-center justify-between gap-2">
        <h3 id={`words-${session.id}`} className="m-0 text-[15px] font-normal">
          Reading by reading
        </h3>
        {session.explanation_source === 'gemini' ? <AITag className="shrink-0" /> : null}
      </div>
      <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
        {items.map((it, i) => (
          <li key={it.metric_id} className="flex animate-[wRise_.4s_both] gap-3" style={{ animationDelay: `${i * 40}ms` }}>
            <span aria-hidden className="mt-1 size-3 shrink-0 rounded-full" style={{ background: METRIC_LOOK[it.metric_id]?.bg ?? 'var(--line-strong)' }} />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[12.5px] text-ink-2">{METRIC_META[it.metric_id]?.label ?? it.metric_id}</span>
              <span className="text-[14px] leading-[1.45] [text-wrap:pretty]">{it.summary}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
