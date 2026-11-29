import type { TrialPoint, TrialSide } from './trialApi'

const W = 560
const H = 180
const PAD = { l: 36, r: 12, t: 12, b: 26 }

/**
 * Each side's change since the trial's starting check-in, week by week, with that side's own band (shaded).
 * The trial side is solid, the other side dashed, so the two read apart without colour.
 */
export function TrialChart({ points, label, side }: { points: TrialPoint[]; label: string; side: TrialSide }) {
  const all = [0, ...points.flatMap((p) => [p.treated_change + p.treated_band, p.treated_change - p.treated_band, p.control_change + p.control_band, p.control_change - p.control_band])]
  const lo = Math.min(...all)
  const hi = Math.max(...all)
  const span = hi - lo || 1
  const maxWeek = Math.max(1, ...points.map((p) => p.week))
  const x = (w: number) => PAD.l + (w / maxWeek) * (W - PAD.l - PAD.r)
  const y = (v: number) => PAD.t + ((hi - v) / span) * (H - PAD.t - PAD.b)
  const line = (k: 'treated_change' | 'control_change') => [`M${x(0)},${y(0)}`, ...points.map((p) => `L${x(p.week)},${y(p[k])}`)].join(' ')
  const band = (k: 'treated' | 'control') => {
    const up = points.map((p) => `${x(p.week)},${y(p[`${k}_change`] + p[`${k}_band`])}`)
    const down = [...points].reverse().map((p) => `${x(p.week)},${y(p[`${k}_change`] - p[`${k}_band`])}`)
    return `M${x(0)},${y(0)} L${up.join(' L')} L${down.join(' L')} Z`
  }
  const last = points[points.length - 1]
  return (
    <figure className="m-0 flex flex-col gap-1.5">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`${label}: change since the start on the trial side (${side}) and the other side, by week. Latest: trial side ${last.treated_change.toFixed(2)}, other side ${last.control_change.toFixed(2)}.`}>
        <line x1={PAD.l} x2={W - PAD.r} y1={y(0)} y2={y(0)} stroke="currentColor" strokeOpacity=".25" />
        <text x={PAD.l - 6} y={y(0) + 4} textAnchor="end" fontSize="11" fill="currentColor" opacity=".6">
          0
        </text>
        <path d={band('control')} fill="#9DB4E8" fillOpacity=".22" />
        <path d={band('treated')} fill="#F4A98F" fillOpacity=".28" />
        <path d={line('control_change')} fill="none" stroke="#5B79C2" strokeWidth="1.8" strokeDasharray="5 4" />
        <path d={line('treated_change')} fill="none" stroke="#C0603F" strokeWidth="2.2" />
        {points.map((p) => (
          <g key={p.session_id}>
            <circle cx={x(p.week)} cy={y(p.control_change)} r="3" fill="#5B79C2" />
            <circle cx={x(p.week)} cy={y(p.treated_change)} r="3.5" fill="#C0603F" />
            <text x={x(p.week)} y={H - 8} textAnchor="middle" fontSize="11" fill="currentColor" opacity=".6">
              w{Math.round(p.week)}
            </text>
          </g>
        ))}
      </svg>
      <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-2">
        <span>
          <span aria-hidden className="mr-1.5 inline-block h-0.5 w-4 bg-[#C0603F] align-middle" />
          Trial side, change since the start
        </span>
        <span>
          <span aria-hidden className="mr-1.5 inline-block w-4 border-t-2 border-dashed border-[#5B79C2] align-middle" />
          Other side
        </span>
        <span>Shaded: each side’s normal range</span>
      </figcaption>
    </figure>
  )
}
