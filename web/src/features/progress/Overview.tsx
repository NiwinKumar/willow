import { useState } from 'react'

import { SegmentedControl } from '../../components/ui/SegmentedControl'
import type { MetricId, Session, Site } from '../../data/types'
import { fmtDate, plural } from '../../lib/format'
import { METRIC_META, SITE_LABEL } from '../../lib/metrics'
import { METRIC_LOOK } from './metricLook'
import type { Light } from './model'
import type { MetricSeries, readOf } from './series'

/**
 * The top of /progress: what the person came to know, in words first, then every reading's trend at once.
 *
 * UX decisions: the summary answers "is anything changing?" in one sentence a person can repeat, from code (never
 * Gemini): which readings moved beyond their own normal range since the baseline, in the metric's own words ("fewer
 * blemishes"), and how many held steady. Four plain facts sit beside it (check-ins, weeks, beyond the range, last
 * check-in). Below, one tile per reading for the chosen place: the difference from the baseline, the two readings it
 * is between, and the trend with the normal range shaded, so a trend is seen without opening anything. A tile opens
 * that reading in the large chart.
 *
 * Four tests: every line states something about the person's own readings (1); plain words, no jargon, the range
 * shown as a shaded band and named (2); nothing moves except on arrival (3); the metric hues are the reading cards'
 * own (METRIC_LOOK), and "beyond" uses the app's one change colour (4).
 */

export type Row = {
  key: string
  site: Site
  light: Light
  metric: MetricId
  label: string
  series: MetricSeries
  read: ReturnType<typeof readOf>
}

const words = (r: Row) => {
  const meta = METRIC_META[r.metric]
  if (!r.read) return null
  return r.read.d < 0 ? meta.decrease : meta.increase
}

const listOf = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)

const daysBetween = (a: string, b: string) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86_400_000)

/** The summary card: one sentence on what changed, one on how regularly, and four facts. */
export function ProgressSummary({ rows, all, today, demo, onCheckIn }: { rows: Row[]; all: Session[]; today: string; demo: boolean; onCheckIn: () => void }) {
  const usable = all.filter((s) => s.status === 'done' && s.result?.quality.passed)
  // compared: a later reading and a normal range to judge it by; the rest are said apart
  const compared = rows.filter((r) => r.read && r.series.band !== null)
  const beyond = compared.filter((r) => r.read?.beyond)
  const steady = compared.filter((r) => !r.read?.beyond)
  const unranged = rows.filter((r) => r.read && r.series.band === null)
  const first = usable[0]?.created_at
  const last = usable.at(-1)?.created_at
  const weeks = first && last ? Math.max(1, Math.round(daysBetween(first, last) / 7)) : 0
  // Mei's demo journey is read-only and in the past: no "days ago" nudge there
  const ago = last && !demo ? daysBetween(last.slice(0, 10), today) : null
  const since = compared[0]?.read?.since

  const headline = !usable.length
    ? 'No check-ins yet. Your first one sets your baseline: every later one is compared with it.'
    : !compared.length
      ? 'Your baseline is set. From your next check-in, each reading is compared with it, and a change counts only when it is bigger than your own photos vary.'
      : beyond.length
        ? `${beyond.length} of ${compared.length} readings moved beyond your normal range since your baseline${since ? ` on ${since}` : ''}: ${listOf(beyond.slice(0, 3).map((r) => `${words(r)} (${r.read!.from} → ${r.read!.to})`))}${beyond.length > 3 ? ` and ${plural(beyond.length - 3, 'more')}` : ''}.`
        : `All ${compared.length} readings are within your normal range since your baseline${since ? ` on ${since}` : ''}: nothing has changed by more than your own photos vary.`
  const second = !usable.length
    ? null
    : `${plural(usable.length, 'usable check-in')} over ${plural(weeks, 'week')}${steady.length && beyond.length ? `; the other ${plural(steady.length, 'reading')} held steady` : ''}${unranged.length ? `; ${plural(unranged.length, 'reading')} ${unranged.length === 1 ? 'has' : 'have'} no normal range yet` : ''}. ${ago === null ? '' : ago <= 0 ? 'Your last one was today.' : ago === 1 ? 'Your last one was yesterday.' : `Your last one was ${ago} days ago${ago > 8 ? ': a check-in this week keeps the trend clear' : ''}.`}`
  const facts: [string, string][] = [
    ['Check-ins', String(usable.length)],
    ['Weeks tracked', usable.length ? String(weeks) : '–'],
    ['Beyond your range', compared.length ? `${beyond.length} of ${compared.length}` : '–'],
    ['Last check-in', last ? fmtDate(last) : '–'],
  ]
  return (
    <section aria-labelledby="summary-h" className="grid gap-5 rounded-[clamp(32px,4.5vw,44px)] bg-surface p-[clamp(22px,3vw,32px)] shadow-[0_30px_70px_-50px_rgba(0,0,0,.35)] squircle lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <div className="flex flex-col gap-3">
        <h2 id="summary-h" className="m-0 text-[15px] font-normal text-ink-2">
          Where you are
        </h2>
        <p className="m-0 max-w-[62ch] text-[clamp(19px,1.7vw,23px)] leading-[1.35] tracking-[-0.01em] [text-wrap:pretty]">{headline}</p>
        {second ? <p className="m-0 max-w-[62ch] text-[15px] leading-[1.5] text-ink-2 [text-wrap:pretty]">{second}</p> : null}
        <p className="m-0 text-[13px] leading-[1.45] text-ink-2">Your normal range is how much your own photos of unchanged skin vary; a change inside it could be the photo.</p>
        {ago !== null && ago > 8 ? (
          <button type="button" onClick={onCheckIn} className="mt-1 flex min-h-11 items-center gap-2.5 self-start rounded-pill bg-selected py-0 pl-[18px] pr-1.5 text-[14px] text-inverse transition-[scale] duration-200 active:scale-[.97]">
            Check in now
            <span aria-hidden className="grid size-8 place-items-center rounded-full bg-white text-ink">
              →
            </span>
          </button>
        ) : null}
      </div>
      <dl className="m-0 grid grid-cols-2 gap-2.5 self-start">
        {facts.map(([k, v]) => (
          <div key={k} className="flex flex-col gap-1 rounded-[22px] bg-sunken px-4 py-3.5">
            <dt className="text-[13px] text-ink-2">{k}</dt>
            <dd className="m-0 text-[26px] leading-none font-light tracking-[-0.02em] tnum">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/** Every reading of one place over time, as tiles; a tile opens that reading in the large chart below. */
export function TrendGrid({ rows, selected, onPick }: { rows: Row[]; selected: string | null; onPick: (r: Row) => void }) {
  const places = [...new Map(rows.map((r) => [`${r.site}.${r.light}`, r])).values()]
  const [pick, setPick] = useState<string | null>(null)
  const place = places.find((p) => `${p.site}.${p.light}` === pick) ?? places[0]
  if (!place) return null
  const shown = rows.filter((r) => r.site === place.site && r.light === place.light)
  const placeName = (r: Row) => `${SITE_LABEL[r.site]}${r.light === 'torch' ? ' · phone light' : ''}`
  return (
    <section aria-labelledby="trends-h" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        <h2 id="trends-h" className="m-0 font-serif text-[clamp(26px,2.6vw,34px)] font-normal leading-[1.05]">
          Every reading over time
        </h2>
        {places.length > 1 ? (
          <SegmentedControl label="Place" size="sm" options={places.map((p) => ({ value: `${p.site}.${p.light}`, label: placeName(p) }))} value={`${place.site}.${place.light}`} onChange={setPick} />
        ) : null}
      </div>
      {/* tiles grow to fill the last row: no empty slot at the end of the grid */}
      <ul className="m-0 flex list-none flex-wrap gap-3 p-0">
        {shown.map((r, i) => (
          <li key={r.key} className="flex min-w-0 flex-[1_1_240px]">
            <TrendTile row={r} delay={i * 40} current={selected === r.key} onOpen={() => onPick(r)} />
          </li>
        ))}
      </ul>
    </section>
  )
}

function TrendTile({ row, delay, current, onOpen }: { row: Row; delay: number; current: boolean; onOpen: () => void }) {
  const look = METRIC_LOOK[row.metric]
  const r = row.read
  const verdict = !r ? (row.series.points.filter((p) => p.value !== null).length < 2 ? 'Needs a second check-in' : 'No baseline reading') : row.series.band === null ? 'Normal range not set yet' : r.beyond ? `Beyond your normal range: ${words(row)}` : 'Within your normal range'
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={current || undefined}
      aria-label={`${row.label}: ${r ? `${r.delta}, ${r.from} to ${r.to} since ${r.since}. ${verdict}` : verdict}. Show in the large chart`}
      className={`flex w-full animate-[wRise_.45s_both] flex-col gap-2 rounded-[28px] px-4 pt-3.5 pb-3 text-left shadow-[inset_0_0_30px_rgba(255,255,255,.3),0_24px_50px_-42px_rgba(0,0,0,.5)] transition-[translate,box-shadow] duration-300 ease-standard hover:-translate-y-0.5 active:scale-[.985] squircle ${current ? 'ring-2 ring-ink ring-offset-2 ring-offset-[var(--bg-canvas)]' : ''}`}
      style={{ background: look.bg, color: look.fg, animationDelay: `${delay}ms` }}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="truncate text-[15px]">{METRIC_META[row.metric].label}</span>
        {r?.beyond ? (
          <span className="flex shrink-0 items-center gap-1.5 rounded-pill bg-[var(--signal-change-soft)] px-2.5 py-1 text-[12px] text-[var(--signal-change-ink)]">
            <span aria-hidden className="size-1.5 rounded-full bg-[var(--signal-change)]" />
            Changed
          </span>
        ) : r ? (
          <span className="shrink-0 rounded-pill bg-white/60 px-2.5 py-1 text-[12px]">Steady</span>
        ) : null}
      </span>
      <span className="flex min-w-0 flex-col gap-1">
        <span className="whitespace-nowrap text-[28px] leading-none font-light tracking-[-0.02em] tnum">{r ? r.delta : '–'}</span>
        <span className="truncate text-[13px] tnum opacity-80">{r ? `${r.from} → ${r.to}` : ' '}</span>
      </span>
      <MiniTrend series={row.series} beyond={Boolean(r?.beyond)} />
      <span className="text-[12.5px] leading-[1.35] opacity-85 [text-wrap:pretty]">{r ? `${verdict} · since ${r.since}` : verdict}</span>
    </button>
  )
}

/** The trend, full tile width: every check-in, the baseline (dashed) and its normal range (shaded). */
function MiniTrend({ series, beyond }: { series: MetricSeries; beyond: boolean }) {
  const W = 240
  const H = 56
  const pad = 5
  const values = series.points.map((p) => p.value)
  const pts = values.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => p.v !== null)
  if (pts.length < 2) return <span aria-hidden className="block h-14" />
  const base = series.baseIndex !== null ? values[series.baseIndex] : null
  const band = series.band
  const lo = Math.min(...pts.map((p) => p.v), ...(base !== null && band !== null ? [base - band] : []))
  const hi = Math.max(...pts.map((p) => p.v), ...(base !== null && band !== null ? [base + band] : []))
  const span = hi - lo || 1
  const x = (i: number) => pad + (i / Math.max(1, values.length - 1)) * (W - pad * 2)
  const y = (v: number) => H - pad - ((v - lo) / span) * (H - pad * 2)
  const last = pts[pts.length - 1]
  return (
    <svg aria-hidden viewBox={`0 0 ${W} ${H}`} className="h-auto w-full overflow-visible">
      {base !== null && band !== null ? <rect x={0} width={W} y={y(base + band)} height={Math.max(1, y(base - band) - y(base + band))} rx={6} fill="currentColor" opacity={0.1} /> : null}
      {base !== null ? <line x1={0} x2={W} y1={y(base)} y2={y(base)} stroke="currentColor" strokeOpacity={0.4} strokeDasharray="3 4" strokeWidth={1} /> : null}
      <polyline points={pts.map((p) => `${x(p.i)},${y(p.v)}`).join(' ')} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      {series.baseIndex !== null && base !== null ? <circle cx={x(series.baseIndex)} cy={y(base)} r={3.5} fill="var(--signal-baseline)" stroke="currentColor" strokeWidth={1} /> : null}
      <circle cx={x(last.i)} cy={y(last.v)} r={4.5} fill={beyond ? 'var(--signal-change)' : 'currentColor'} stroke="#fff" strokeWidth={1.5} />
    </svg>
  )
}
