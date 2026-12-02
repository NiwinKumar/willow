/** Readings as words: value, change and normal range with their units. Pure (no data layer), so plain-node tests can load it. */
import type { Metric, MetricId, Session } from '../../data/types.ts'
import { fmtReading, fmtSigned, fmtValue, unitOf } from '../../lib/metrics.ts'

/** The band a verdict was judged with: the baseline's, or for skin tone and glow read against the white of the eye
 * (engine 0.5.0) the band the engine used for this check-in (result.light_reference.bands). */
export function bandOf(baseline: Session | null, id: MetricId, session?: Session | null): number | null {
  return session?.result?.light_reference?.bands?.[id] ?? baseline?.result?.metrics.find((m) => m.id === id)?.mdc95 ?? null
}

export const metricOf = (s: Session | null | undefined, id: MetricId): Metric | null => s?.result?.metrics.find((m) => m.id === id) ?? null

/** Value with its unit, as written on cards ("3.1 %", "21.4°"). */
export function valueText(m: Metric, v: number | null = m.value): string {
  if (v === null) return '–'
  const u = unitOf(m)
  return `${fmtReading(v, m)}${u === '°' ? '°' : u ? ` ${u.trim()}` : ''}`
}

export function deltaText(m: Metric, d: number | null = m.delta): string {
  if (d === null) return '–'
  const u = unitOf(m)
  return `${fmtSigned(d, m)}${u === '°' ? '°' : u === '%' ? ' pts' : u ? ` ${u.trim()}` : ''}`
}

/**
 * The baseline's band, rounded like this session's own numbers (lib/metrics decimalsFor on its own mdc95):
 * the explanation quotes it that way too (api explain.decimals), so card and text never disagree.
 */
export function bandText(m: Metric, band: number): string {
  const u = unitOf(m)
  return `±${fmtValue(band, m)}${u === '°' ? '°' : u === '%' ? ' pts' : u ? ` ${u.trim()}` : ''}`
}
