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
 * The check-in's headline in Gemini's (or the template's) words, revealed word by word once per browser session
 * (whole under reduced motion). A baseline has nothing to compare yet, so code says once what was set and what
 * happens next. The parent remounts it per session (key).
 */
export function InsightHeadline({ session, measured, className = '' }: { session: Session; measured: boolean; className?: string }) {
  const ex = session.explanation
  const baselineLine = session.is_baseline && measured ? baselineSummary(session) : null
  const text = useMemo(() => {
    if (baselineLine) return baselineLine
    if (!ex) return ''
    // the headline, ending on a full stop; without one, the first reading's line
    const head = (ex.headline || ex.items[0]?.summary || '').trim()
    return head && !/[.!?…]$/.test(head) ? `${head}.` : head
  }, [ex, baselineLine])
  const words = useMemo(() => (text ? text.split(/\s+/) : []), [text])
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
  if (!text)
    return <p className={`m-0 text-[15px] leading-[1.5] text-ink-2 ${className}`}>{measured ? 'No summary was written for this check-in. Each reading below is measured from your photos.' : 'Nothing was measured on this check-in, so there is nothing to report yet.'}</p>
  return (
    <div aria-busy={busy} className={className}>
      {/* Screen readers get the whole text at once; the reveal is visual only. */}
      <p className="sr-only">{text}</p>
      <p aria-hidden className="m-0 text-[clamp(18px,1.55vw,21px)] leading-[1.38] tracking-[-0.01em] [text-wrap:pretty]">
        {words.slice(0, shown).map((w, i) => (
          <span key={i} className={instant ? undefined : 'animate-[wWord_.5s_ease-out_both]'}>
            {w}{' '}
          </span>
        ))}
        {busy ? <span className="inline-block h-[14px] w-[7px] animate-[wBlink_1s_steps(2)_infinite] rounded-[3px] bg-[var(--aura-sky)] align-[-2px]" /> : null}
      </p>
    </div>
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
