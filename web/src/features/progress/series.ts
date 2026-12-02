/** One metric over the sessions of a site and mode, ready for TimelineChart. */
import type { TimelinePoint } from '../../components/charts'
import type { CaptureMode, MetricId, Session } from '../../data/types'
import { fmtDate } from '../../lib/format'
import { fmtValue, fmtReading } from '../../lib/metrics'
import { bandOf, chartable, currentBaseline, metricOf, shortWhen, type Light } from './model'

export type MetricSeries = { sessions: Session[]; points: TimelinePoint[]; baseIndex: number | null; band: number | null; format: (v: number) => string }

export function metricSeries(all: Session[], mode: CaptureMode, id: MetricId, baseline?: Session | null, light: Light = 'room'): MetricSeries {
  const sessions = chartable(all, mode, light).filter((s) => !s.result?.quality.passed || s.result.metrics.some((m) => m.id === id))
  const base = baseline ?? currentBaseline(all, mode, light)
  const baseIndex = base ? sessions.findIndex((s) => s.id === base.id) : -1
  const band = bandOf(base, id)
  const points = sessions.map((s) => {
    const m = metricOf(s, id)
    const why = !s.result?.quality.passed ? 'not usable' : m?.verdict === 'low_quality' ? 'quality too low' : m?.value === null ? 'not measured' : null
    return {
      value: m?.value ?? null,
      // Each point reads as its own result card does (its own precision); the axis uses `format`.
      text: m && m.value !== null ? fmtReading(m.value, m) : undefined,
      label: shortWhen(s, sessions).toUpperCase(),
      why,
      name: new Date(s.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
    }
  })
  const sample = metricOf(base, id) ?? sessions.map((s) => metricOf(s, id)).find(Boolean) ?? null
  const format = (v: number) => (sample ? fmtValue(v, { unit: sample.unit, mdc95: band ?? sample.mdc95 }) : v.toFixed(1))
  return { sessions, points, baseIndex: baseIndex >= 0 ? baseIndex : null, band, format }
}

/**
 * A series' answer in words: how far the latest reading is from the baseline, and whether that is beyond the normal
 * range (the chart headline on /progress, and each trend tile). Neutral: a difference, never better or worse.
 */
export function readOf(series: MetricSeries, unit: string) {
  const { points, baseIndex, band, format, sessions } = series
  if (baseIndex === null) return null
  const baseV = points[baseIndex]?.value
  let li = points.length - 1
  while (li > baseIndex && points[li].value === null) li--
  const lastV = points[li]?.value
  if (baseV == null || lastV == null || li <= baseIndex) return null
  const d = lastV - baseV
  const dUnit = unit === '%' ? ' pts' : unit === '°' ? '°' : unit ? ` ${unit}` : ''
  const shown = format(Math.abs(d))
  const sign = Number(shown) === 0 ? '' : d < 0 ? '−' : '+'
  const u = unit === '°' ? '°' : unit ? ` ${unit}` : ''
  return {
    d,
    delta: `${sign}${shown}${dUnit}`,
    from: points[baseIndex].text ?? format(baseV),
    to: `${points[li].text ?? format(lastV)}${u}`,
    since: fmtDate(sessions[baseIndex].created_at),
    beyond: band !== null && Math.abs(d) > band,
    anyBeyond: band !== null && points.some((p) => p.value !== null && Math.abs(p.value - baseV) > band),
    band: band !== null ? `±${format(band)}${dUnit}` : null,
  }
}
