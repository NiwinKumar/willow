import type { Metric } from '../../data/types'
import { describe, NOISE_METRICS, type NoiseMetric } from './noiseReadings.ts'

/**
 * "Try it on yourself" (NoiseDemo.tsx): a judge's own selfies through the live engine, never Gemini (api demo.py
 * create_try_session). Three photos give the normal range, one later photo is compared with it; the engine reports the
 * session mean and its band, so the comparison is the later reading against the three photos' mean.
 */
export const TRY_PHOTOS = { baseline: 3, later: 1 } as const

/** Content type the api takes for a selfie file, or null (the browser sometimes leaves a HEIC's type empty). */
export function selfieType(file: { type: string; name: string }): 'image/jpeg' | 'image/heic' | null {
  const t = file.type.toLowerCase()
  if (t === 'image/jpeg') return 'image/jpeg'
  if (t === 'image/heic' || t === 'image/heif') return 'image/heic'
  if (!t && /\.(heic|heif)$/i.test(file.name)) return 'image/heic'
  if (!t && /\.jpe?g$/i.test(file.name)) return 'image/jpeg'
  return null
}

const find = (metrics: Metric[], id: NoiseMetric) => metrics.find((m) => m.id === id)

/**
 * One metric of the later photo against the three-photo baseline, from the engine's own numbers. Null when the engine
 * gave no value for it, or no normal range (fewer than 3 usable photos): nothing to claim then.
 */
export function tryComparison(baseline: Metric[], later: Metric[], id: NoiseMetric) {
  const b = find(baseline, id)
  const l = find(later, id)
  if (!b || !l || b.value == null || l.value == null || b.mdc95 == null || b.mdc95 <= 0 || l.verdict === 'low_quality') return null
  const c = describe(id, b.unit, b.value, l.value, b.mdc95)
  // the engine's own verdict (its band can be wider than the three photos' spread) decides the sentence when it gave one
  if (l.verdict !== 'within_noise' && l.verdict !== 'real_change') return c
  const inside = l.verdict === 'within_noise'
  return { ...c, inside, willow: inside ? 'Within your normal range' : 'Outside your normal range' }
}

/** The metrics the demo can show for this try, in the demo's order. */
export const tryMetrics = (baseline: Metric[], later: Metric[]) => NOISE_METRICS.filter((id) => tryComparison(baseline, later, id))
