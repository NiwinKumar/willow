/** What one reading's evidence looks like on a check-in's photo, and the line that says what it found. Every number is the engine's. */
import { baselineFor, referenceFor } from '../../data/live.ts'
import type { Metric, MetricId, Session } from '../../data/types.ts'
import { NEVER_SHOWN, type SpotLabel } from '../../lib/spotLabels.ts'
import { verdictKind, wordsFor } from '../../lib/verdict.ts'
import { bandOf, bandText, deltaText, metricOf, valueText } from './readingText.ts'
import { regionItems, type RegionItem } from './regions.ts'
import { spotItems } from './spots.ts'
import { candidateView } from './views.ts'

/** The candidate kind a spot-counting reading is made of. */
const SPOT_KIND: Partial<Record<MetricId, 'blemish' | 'spot'>> = { blemishes: 'blemish', pigment_spots: 'spot' }
/** Ring hues, as the photo panel's (spots.ts spotItems). */
const RING: Record<'blemish' | 'spot', string> = { blemish: 'var(--willow-400)', spot: 'var(--aura-apricot)' }

/** One ring at a point of the front photo (engine pixels, the same space as result.image_size and the preview). */
export type Ring = { x: number; y: number; color: string }
/**
 * `marks`: every mark the engine counted (extras.marks, engine 0.4.4+). `candidates`: older results, the at most 40
 * the engine handed out for labelling, shared by blemishes and dark spots, so they need not add up to the reading.
 */
export type EvidenceMarks = { kind: 'rings'; from: 'marks' | 'candidates'; rings: Ring[] } | { kind: 'areas'; regions: RegionItem[] } | { kind: 'whole' }
type Rings = Extract<EvidenceMarks, { kind: 'rings' }>

type Mark = { view?: unknown; x?: unknown; y?: unknown }
const labelOf = (s: Session, id: string) => (s.label_details?.[id]?.label ?? s.labels?.[id]) as SpotLabel | undefined

/**
 * The rings of a spot-counting reading on this check-in's front photo, as the spot diary draws them (api
 * spot_diary.marks_of): the engine's marks when it listed them, less any inside a candidate Gemini labelled a mole;
 * else the visible candidates of that kind. Null when there is nothing to ring (no marks list and no such candidate).
 */
function ringsOf(s: Session, id: MetricId): Rings | null {
  const kind = SPOT_KIND[id]
  if (!kind || !s.result) return null
  const listed = metricOf(s, id)?.extras?.marks
  if (Array.isArray(listed)) {
    // Front marks are on the front reference photo (engine _photo_marks: its frame_index, its pixels), the photo
    // the preview and image_size are of; cheek-photo marks are in their own photo's pixels and are left out.
    const front = (listed as Mark[]).filter((m): m is { x: number; y: number } => (m.view ?? 'front') === 'front' && typeof m.x === 'number' && typeof m.y === 'number')
    const moles = s.result.candidates.filter((c) => candidateView(c) === 'front' && NEVER_SHOWN.some((l) => labelOf(s, c.id) === l))
    const isMole = (m: { x: number; y: number }) => moles.some(({ bbox: [x, y, w, h] }) => x <= m.x && m.x <= x + w && y <= m.y && m.y <= y + h)
    return { kind: 'rings', from: 'marks', rings: front.filter((m) => !isMole(m)).map((m) => ({ x: m.x, y: m.y, color: RING[kind] })) }
  }
  const items = spotItems(s).filter((it) => it.c.kind === kind && !it.hidden && candidateView(it.c) === 'front')
  if (!items.length) return null
  return { kind: 'rings', from: 'candidates', rings: items.map(({ c: { bbox: [x, y, w, h] }, ring }) => ({ x: x + w / 2, y: y + h / 2, color: ring })) }
}

/** The measured areas a reading is read on, else the whole photo. */
function areasOf(s: Session, id: MetricId): EvidenceMarks {
  const regions = regionItems(s, [id]).filter((r) => r.metrics.includes(id))
  return regions.length ? { kind: 'areas', regions } : { kind: 'whole' }
}

/**
 * What to draw on the two photos for a reading: rings on both when both photos ring the same thing (both the
 * engine's counted marks, or both older candidates); otherwise (one side's list missing, or one side with nothing to
 * ring) the outlined area on both, so the two photos never disagree with each other or with the number.
 */
export function evidenceMarks(a: Session, b: Session, id: MetricId): [EvidenceMarks, EvidenceMarks] {
  const ra = ringsOf(a, id)
  const rb = ringsOf(b, id)
  if (ra && rb && ra.from === rb.from) return [ra, rb]
  return [areasOf(a, id), areasOf(b, id)]
}

/** What a reading of `s` was compared with, as its metric sheet says (data/live referenceFor): for blemish and dark
 * spot counts the check-in taken the same way when the api says so, else the baseline. A baseline: nothing. */
export function evidenceRef(id: MetricId, s: Session, sessions: Session[]): Session | null {
  if (s.is_baseline) return null
  return referenceFor(id, s, baselineFor(s, sessions), sessions)
}

export type EvidenceLine = { from: string | null; to: string; change: string | null; range: string | null; verdict: string | null }

/**
 * The reading's line: the compared value, this value, change, normal range, verdict (a verdict only when compared;
 * a change also when there is no normal range yet to judge it with).
 */
export function evidenceLine(m: Metric, s: Session, ref: Session | null): EvidenceLine {
  const was = metricOf(ref, m.id)
  const band = bandOf(ref, m.id, s)
  const kind = verdictKind(m, s)
  const compared = !s.is_baseline && (kind === 'changed' || kind === 'normal')
  return {
    from: was ? valueText(was) : null,
    to: valueText(m),
    change: compared || kind === 'notEnough' ? deltaText(m) : null,
    range: band !== null ? bandText(m, band) : null,
    verdict: compared ? wordsFor(m, s).label : null,
  }
}

/** The readings of a session worth showing evidence for: those in `order` that have a value. */
export function evidenceReadings(s: Session, order: MetricId[]): MetricId[] {
  return order.filter((id) => metricOf(s, id)?.value != null)
}
