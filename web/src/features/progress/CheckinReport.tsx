import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'

import { AITag } from '../../components/willow/AITag'
import { VerdictGlyph } from '../../components/willow/Verdict'
import type { MetricId, Session } from '../../data/types'
import { fmtDate, plural } from '../../lib/format'
import { CHANGE_WORDS } from '../../lib/verdict'
import { InsightHeadline } from './ExplanationCard'
import { METRIC_LOOK } from './metricLook'
import { dayOf } from './model'
import { changedLine, heldLine, nextTips, type Report, type ReportRow } from './report'

/**
 * Progress › Overview: the check-in report. Words first, no numbers up front (they are one tap away, in the place's
 * tab): the headline, then what changed since the start and how it has held, what is back inside the normal range,
 * what held steady, and what is not compared yet. Every line but the headline is code's (report.ts); the headline is
 * Gemini's or the template's, validated as everywhere.
 *
 * UX decisions: one card says what this check-in means; the card beside it says what to do about it and where the
 * result comes from, so the person never has to wonder whether it is today's photos, which baseline, or an AI guess.
 * A changed reading shows its trend as a line with no axis or figures (the shape is the point); tapping the row opens
 * the reading's detail with the numbers.
 */
export function ReportCard({ session, report, measured, place, bg, glow, switcher, tools, onOpen }: { session: Session; report: Report; measured: boolean; place: string; bg: string; glow: string; /** several places this day: which one the report is for, beside the title */ switcher?: ReactNode; tools?: ReactNode; onOpen: (id: MetricId) => void }) {
  const before = report.previous ? fmtDate(report.previous.created_at) : null
  const told = [...report.changed, ...report.back]
  const ai = session.explanation_source === 'gemini' && measured && !session.is_baseline
  return (
    <section
      aria-labelledby="report-h"
      className="relative flex min-w-0 flex-col gap-4 overflow-hidden rounded-[36px] p-[clamp(18px,2.2vw,26px)] text-ink squircle"
      style={{ background: bg, boxShadow: `inset 0 0 0 1px rgba(255,255,255,.5), inset 0 0 90px rgba(255,255,255,.35), 0 40px 80px -50px ${glow}` }}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
          <h2 id="report-h" className="m-0 text-[14px] font-normal text-ink/80">
            {switcher ? 'Check-in report' : `Check-in report · ${place}`}
          </h2>
          {switcher}
        </div>
        {tools ? <div className="flex flex-wrap gap-2">{tools}</div> : null}
      </div>
      {/* the AI tag labels the one line Gemini wrote; everything under it is code's */}
      <div className="flex items-start gap-3">
        <InsightHeadline key={session.id} session={session} measured={measured} className="min-w-0 flex-1" />
        {ai ? <AITag className="mt-1 shrink-0" /> : null}
      </div>

      {told.length ? (
        <div className="flex flex-col gap-2">
          <h3 className="m-0 text-[13px] font-normal text-ink/70">{report.changed.length ? 'What moved beyond your normal range' : 'Back inside your normal range'}</h3>
          <ul className="m-0 grid list-none gap-2 p-0 @container">
            {told.map((r, i) => (
              <ChangedRow key={r.id} row={r} before={before} delay={i * 50} onOpen={() => onOpen(r.id)} />
            ))}
          </ul>
        </div>
      ) : null}

      {report.steady.length || report.waiting.length ? (
        <div className="flex flex-col gap-1.5 border-t border-ink/10 pt-3 text-[14px] leading-[1.45]">
          {report.steady.length ? (
            <>
              <p className="m-0 flex gap-2 [text-wrap:pretty]">
                <VerdictGlyph kind="normal" />
                <span>
                  <span className="font-medium">{report.steady.length === 1 ? report.steady[0].label : `${report.steady.length} readings`}</span> held steady{report.changed.length ? '' : ' since your start'}: no change bigger than your own photos vary.
                </span>
              </p>
              <ReadingChips rows={report.steady} words="within your normal range" onOpen={onOpen} />
            </>
          ) : null}
          {report.waiting.length ? (
            <>
              <p className={`m-0 flex gap-2 text-ink-2 [text-wrap:pretty] ${report.steady.length ? 'pt-1.5' : ''}`}>
                <VerdictGlyph kind="notEnough" />
                <span>
                  {report.waiting.length === 1 ? report.waiting[0].label : `${report.waiting.length} readings`}: not compared yet{session.baseline_ref && !session.baseline_ref.has_noise_band ? ', your baseline needs 3 or more usable photos for a normal range' : ''}. Their shape so far:
                </span>
              </p>
              <ReadingChips rows={report.waiting} words="not compared yet" onOpen={onOpen} delay={report.steady.length * 35} />
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

/** Readings as small chips, each with its shape since the start (inside the shaded normal range when there is one); tap for the numbers. */
function ReadingChips({ rows, words, onOpen, delay = 0 }: { rows: ReportRow[]; words: string; onOpen: (id: MetricId) => void; delay?: number }) {
  return (
    <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
      {rows.map((r, i) => (
        <li key={r.id} className="animate-[wRise_.4s_both]" style={{ animationDelay: `${120 + delay + i * 35}ms` }}>
          <button type="button" onClick={() => onOpen(r.id)} aria-label={`${r.label}: ${words}. Open detail`} className="flex min-h-9 items-center gap-2 rounded-pill bg-white/55 py-1 pr-2 pl-3 text-[13px] transition-[background,translate] duration-200 hover:-translate-y-px hover:bg-white/85 active:scale-[.97]">
            <span aria-hidden className="size-2 rounded-full" style={{ background: METRIC_LOOK[r.id]?.bg ?? 'var(--line-strong)' }} />
            {r.label}
            <TrendLine row={r} w={44} h={18} />
          </button>
        </li>
      ))}
    </ul>
  )
}

function ChangedRow({ row: r, before, delay, onOpen }: { row: ReportRow; before: string | null; delay: number; onOpen: () => void }) {
  const look = METRIC_LOOK[r.id]
  const held = heldLine(r, before)
  const title = r.back ? 'Back within your normal range' : CHANGE_WORDS[r.way ?? 'shifted'].label
  return (
    <li className="animate-[wRise_.45s_both]" style={{ animationDelay: `${delay}ms` }}>
      <button
        type="button"
        onClick={onOpen}
        className="grid w-full grid-cols-1 items-center gap-x-4 gap-y-2 rounded-[22px] min-[480px]:grid-cols-[minmax(0,1fr)_auto] bg-white/60 px-4 py-3 text-left shadow-[0_18px_40px_-34px_rgba(0,0,0,.45)] transition-[background,translate] duration-300 ease-standard hover:-translate-y-0.5 hover:bg-white/80 active:scale-[.99]"
      >
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: look?.bg ?? 'var(--line-strong)' }} />
            <span className="text-[15px]">{r.label}</span>
            <span className="flex items-center gap-1 text-[12.5px] text-ink-2">
              {r.back ? <VerdictGlyph kind="normal" /> : <VerdictGlyph kind="changed" way={r.way ?? undefined} />}
              {title}
            </span>
          </span>
          <span className="text-[14px] leading-[1.4] [text-wrap:pretty]">{r.back ? `Beyond it ${before ? `on ${before}` : 'at the check-in before'}, inside it again now.` : changedLine(r)}</span>
          {held && !r.back ? <span className="text-[12.5px] leading-[1.35] text-ink-2">{held}</span> : null}
        </span>
        <TrendLine row={r} />
      </button>
    </li>
  )
}

/** The reading from the baseline to this check-in, as a shape only: the baseline (lime) and its normal range (shaded). */
function TrendLine({ row, w: W = 120, h: H = 44 }: { row: ReportRow; w?: number; h?: number }) {
  const pad = H < 30 ? 3 : 5
  const small = H < 30
  const pts = row.trend.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => p.v !== null)
  if (pts.length < 2) return <span aria-hidden style={{ width: W }} />
  const base = row.trend[0]
  const band = row.band
  const vals = pts.map((p) => p.v)
  const lo = Math.min(...vals, ...(base !== null && band !== null ? [base - band] : []))
  const hi = Math.max(...vals, ...(base !== null && band !== null ? [base + band] : []))
  const span = hi - lo || 1
  const x = (i: number) => pad + (i / Math.max(1, row.trend.length - 1)) * (W - pad * 2)
  const y = (v: number) => H - pad - ((v - lo) / span) * (H - pad * 2)
  const last = pts[pts.length - 1]
  return (
    <svg aria-hidden viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="shrink-0 overflow-visible">
      {base !== null && band !== null ? <rect x={0} width={W} y={y(base + band)} height={Math.max(1, y(base - band) - y(base + band))} rx={6} fill="currentColor" opacity={0.08} /> : null}
      <polyline points={pts.map((p) => `${x(p.i)},${y(p.v)}`).join(' ')} fill="none" stroke="currentColor" strokeWidth={small ? 1.4 : 1.8} strokeLinejoin="round" strokeLinecap="round" className="[stroke-dasharray:400] [stroke-dashoffset:400] motion-safe:animate-[wDrawPath_.9s_.2s_ease-out_forwards] motion-reduce:[stroke-dashoffset:0]" />
      {base !== null && !small ? <circle cx={x(0)} cy={y(base)} r={3.5} fill="var(--signal-baseline)" stroke="currentColor" strokeWidth={1} /> : null}
      <circle cx={x(last.i)} cy={y(last.v)} r={small ? 2.5 : 4} fill={row.kind === 'changed' ? 'var(--signal-change)' : 'currentColor'} stroke="#fff" strokeWidth={small ? 1 : 1.5} />
    </svg>
  )
}

/** What to do about this check-in: code's steps first (the main one in ink), then Gemini's tips for the next photos. */
export function NextSteps({ session, steps }: { session: Session; steps: ReactNode[] }) {
  const tips = nextTips(session)
  if (!steps.length && !tips.length) return null
  return (
    <section aria-labelledby="next-h" className="flex flex-col gap-3 rounded-[28px] bg-surface p-[clamp(16px,1.8vw,20px)] shadow-[0_30px_70px_-50px_rgba(0,0,0,.35)] squircle">
      <h2 id="next-h" className="m-0 text-[16px] font-normal">
        What to do next
      </h2>
      {steps.length ? <ul className="m-0 flex list-none flex-col gap-2 p-0">{steps.map((s, i) => <li key={i} className="flex animate-[wRise_.4s_both]" style={{ animationDelay: `${i * 40}ms` }}>{s}</li>)}</ul> : null}
      {tips.length ? (
        <div className="flex flex-col gap-1.5 border-t border-ink/8 pt-2.5">
          <span className="flex items-center gap-2 text-[12.5px] text-ink-2">
            For your next photos {session.explanation_source === 'gemini' ? <AITag className="shrink-0" /> : null}
          </span>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px] leading-[1.45] text-ink-2">
            {tips.map((t) => (
              <li key={t} className="flex gap-2">
                <span aria-hidden>·</span>
                {t}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}

/** One step: what it is about and its action. */
export function Step({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <span className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-[18px] bg-sunken px-3.5 py-2.5">
      <span className="min-w-0 flex-[1_1_180px] text-[13.5px] leading-[1.4] [text-wrap:pretty]">{children}</span>
      {action}
    </span>
  )
}

/**
 * Where this result comes from: the photos, the check-ins it is compared with (the baseline and the one before), and
 * what changed in the routine and notes since the one before. The person can open either check-in.
 */
export function Sources({ session, baseline, report, routine }: { session: Session; baseline: Session | null; report: Report; routine: { text: string; dot: string }[] }) {
  const used = session.result?.frames_used ?? 0
  const rows: { k: string; v: ReactNode }[] = [
    { k: 'Photos', v: `${used} of ${plural(session.n_frames, 'photo')} usable · ${new Date(session.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` },
  ]
  if (baseline && baseline.id !== session.id)
    rows.push({
      k: 'Compared with',
      v: (
        <>
          <Link to={`/progress/${dayOf(baseline)}?session=${baseline.id}`} className="text-ink underline underline-offset-4 hover:text-ink-2">
            Your baseline, {fmtDate(baseline.created_at)}
          </Link>
          <span className="text-ink-2"> · {plural(report.checkins - 1, 'check-in')} since</span>
        </>
      ),
    })
  else if (session.is_baseline) rows.push({ k: 'Compared with', v: 'Nothing yet: this is your baseline' })
  if (report.previous && report.previous.id !== baseline?.id)
    rows.push({
      k: 'Check-in before',
      v: (
        <Link to={`/progress/${dayOf(report.previous)}?session=${report.previous.id}`} className="text-ink underline underline-offset-4">
          {fmtDate(report.previous.created_at)}
        </Link>
      ),
    })
  return (
    <section aria-labelledby="src-h" className="flex flex-col gap-2.5 rounded-[28px] bg-surface/70 p-[clamp(16px,1.8vw,20px)] squircle">
      <h2 id="src-h" className="m-0 text-[16px] font-normal">
        Where this comes from
      </h2>
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px] leading-[1.4]">
        {rows.map((r) => (
          <div key={r.k} className="contents">
            <dt className="text-ink-2">{r.k}</dt>
            <dd className="m-0 tnum">{r.v}</dd>
          </div>
        ))}
      </dl>
      {routine.length ? (
        <div className="flex flex-col gap-1 border-t border-ink/8 pt-2">
          <span className="text-[12.5px] text-ink-2">{report.previous ? `Since ${fmtDate(report.previous.created_at)}` : 'On this day'}</span>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {routine.slice(0, 4).map((n) => (
              <li key={n.text} className="flex items-start gap-2 text-[13px] leading-[1.4]">
                <span aria-hidden className="mt-[5px] size-2 shrink-0 rounded-full" style={{ background: n.dot }} />
                {n.text}
              </li>
            ))}
            {routine.length > 4 ? <li className="text-[12.5px] text-ink-2">and {routine.length - 4} more</li> : null}
          </ul>
        </div>
      ) : null}
    </section>
  )
}
