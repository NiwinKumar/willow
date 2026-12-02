import { DotNumber } from '../../components/willow/DotNumber'
import { VerdictGlyph } from '../../components/willow/Verdict'
import type { Metric, Session } from '../../data/types'
import { METRIC_META, fmtReading, fmtSigned, unitOf } from '../../lib/metrics'
import { changeWay, verdictKind, wordsFor } from '../../lib/verdict'
import { EMPTY_CARD, METRIC_LOOK } from './metricLook'
import { verdictHeadline } from './headline'
import { valueText } from './model'

/** The verdict pill the cards draw: black with the ember ◆ for Improved / Shifted, frosted otherwise. Glyph + words. */
function Pill({ metric, session, size = 'md' }: { metric: Metric; session: Session; size?: 'md' | 'sm' }) {
  const kind = verdictKind(metric, session)
  const way = changeWay(metric)
  const changed = kind === 'changed' && way !== 'otherWay'
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-pill whitespace-nowrap ${size === 'md' ? 'px-3 py-[7px] text-[12px]' : 'px-[11px] py-1.5 text-[12px]'} ${changed ? 'bg-selected text-inverse' : 'bg-white/65'}`}>
      <VerdictGlyph kind={kind} way={way} onDark={changed} />
      {wordsFor(metric, session).label}
    </span>
  )
}

/** A reading's history up to this check-in, for the tile's trend line. */
export type Trend = { values: (number | null)[]; baseIndex: number | null; band: number | null }

/**
 * Day-detail tile, compact: the reading, its change since the baseline, the verdict in a pill and a small trend line
 * (each check-in up to this one; the dashed line is the baseline, the soft band the normal range, the last dot this
 * check-in, ember when it is beyond the range). What happened reads at a glance; the numbers behind it are in the
 * detail the tile opens.
 */
export function MetricTile({ metric: m, session, trend, place, onOpen, delay = 0, className = '' }: { metric: Metric; session: Session; trend: Trend | null; place?: string; onOpen?: () => void; delay?: number; className?: string }) {
  const look = METRIC_LOOK[m.id]
  const none = m.value === null
  const unit = unitOf(m).trim()
  const compared = !session.is_baseline && m.delta !== null
  const said = verdictHeadline(m, session)
  const change = !none && compared ? `${fmtSigned(m.delta, m)}${unit === '°' ? '°' : ''}` : null
  const label = METRIC_META[m.id].label
  const plain = none ? 'No reading on this day' : session.is_baseline ? 'Later check-ins are compared with this' : !compared ? 'Not compared with a baseline' : null
  return (
    <div
      className={`group relative flex animate-[wRise_.45s_both] flex-col gap-2.5 rounded-[26px] px-4 pt-3.5 pb-3 text-left shadow-[inset_0_0_30px_rgba(255,255,255,.3),0_24px_50px_-42px_rgba(0,0,0,.5)] squircle ${className} ${onOpen ? 'transition-transform duration-300 ease-standard hover:-translate-y-0.5 has-[>button:active]:scale-[.98]' : ''}`}
      style={{ background: none ? EMPTY_CARD.bg : look.bg, color: none ? EMPTY_CARD.fg : look.fg, animationDelay: `${delay}ms` }}
    >
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          aria-label={`${label}${place ? `, ${place}` : ''}: ${said ? said.headline : none ? 'not measured' : valueText(m)}${change ? `, change ${change}` : ''}${plain && !said ? `. ${plain}` : ''}. Open detail`}
          className="absolute inset-0 rounded-[inherit] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
        />
      ) : null}
      <div className="pointer-events-none relative flex items-center justify-between gap-2">
        <span className="truncate text-[15px]">
          {label}
          {place ? <span className="opacity-70"> · {place}</span> : null}
        </span>
        <Pill metric={m} session={session} size="sm" />
      </div>
      <div className="pointer-events-none relative flex items-end justify-between gap-3">
        <span className="flex min-w-0 flex-col gap-1">
          <span className="flex items-baseline gap-1">
            <DotNumber text={none ? '—' : fmtReading(m.value, m)} className="text-[26px] leading-[.9] font-extrabold tnum" />
            {!none && unit ? <span className="text-[13px]">{unit}</span> : null}
            {change ? <span className="ml-1 text-[13.5px] tnum opacity-80">{change}</span> : null}
          </span>
          <span className="truncate text-[12.5px] leading-[1.3] opacity-85">{said ? said.headline : plain}</span>
        </span>
        {trend && !none ? <Sparkline trend={trend} beyond={m.verdict === 'real_change'} /> : null}
      </div>
    </div>
  )
}

/** The tile's trend line: every check-in up to this one against the baseline and its normal range. */
function Sparkline({ trend, beyond }: { trend: Trend; beyond: boolean }) {
  const W = 92
  const H = 34
  const pad = 4
  const pts = trend.values.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => p.v !== null)
  if (pts.length < 2) return null
  const base = trend.baseIndex !== null ? trend.values[trend.baseIndex] : null
  const lo = Math.min(...pts.map((p) => p.v), ...(base !== null && trend.band !== null ? [base - trend.band] : []))
  const hi = Math.max(...pts.map((p) => p.v), ...(base !== null && trend.band !== null ? [base + trend.band] : []))
  const span = hi - lo || 1
  const x = (i: number) => pad + (i / Math.max(1, trend.values.length - 1)) * (W - pad * 2)
  const y = (v: number) => H - pad - ((v - lo) / span) * (H - pad * 2)
  const last = pts[pts.length - 1]
  return (
    <svg aria-hidden width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="shrink-0 overflow-visible">
      {base !== null && trend.band !== null ? <rect x={0} width={W} y={y(base + trend.band)} height={Math.max(1, y(base - trend.band) - y(base + trend.band))} rx={4} fill="currentColor" opacity={0.1} /> : null}
      {base !== null ? <line x1={0} x2={W} y1={y(base)} y2={y(base)} stroke="currentColor" strokeOpacity={0.45} strokeDasharray="3 3" strokeWidth={1} /> : null}
      <polyline points={pts.map((p) => `${x(p.i)},${y(p.v)}`).join(' ')} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
      {trend.baseIndex !== null && base !== null ? <circle cx={x(trend.baseIndex)} cy={y(base)} r={3} fill="var(--signal-baseline)" stroke="currentColor" strokeWidth={1} /> : null}
      <circle cx={x(last.i)} cy={y(last.v)} r={4} fill={beyond ? 'var(--signal-change)' : 'currentColor'} stroke="#fff" strokeWidth={1.5} />
    </svg>
  )
}
