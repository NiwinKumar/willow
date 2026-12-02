/** Spot candidates of one session, named as the design names them, from real engine candidates and Gemini labels. */
import type { Candidate, Session } from '../../data/types.ts'
import { HIDDEN_RINGS, NEVER_SHOWN, SPOT_NAME, type LabelDetail } from '../../lib/spotLabels.ts'
import { candidateView, VIEW_ORDER } from './views.ts'

export type SpotItem = {
  n: number
  c: Candidate
  /** "Dark spot", "Blemish candidate", "Hair or artefact". */
  kind: string
  detail: LabelDetail | null
  hidden: boolean
  ring: string
  /** "Seen in 3 of 4 photos", or null for a one-photo session. */
  agree: { seen: number; of: number } | null
}

/**
 * A mark Gemini labelled a mole is dropped before anything is numbered: it is never ringed, listed, counted or
 * compared (Willow does not assess moles; the panel shows the dermatologist note instead).
 */
export function spotItems(s: Session): SpotItem[] {
  const r = s.result
  if (!r) return []
  const shown = (c: Candidate) => !NEVER_SHOWN.some((l) => s.label_details?.[c.id]?.label === l)
  // "Seen in X of N": N is the photos of the mark's own view (front, or that cheek's). Engines before
  // features.frames_in_view: frames_used, which counts the front photos only, so a cheek mark gets no count.
  const photos = (c: Candidate) => c.features?.frames_in_view ?? (c.features?.view ? 0 : r.frames_used)
  // Numbered in the order the list shows them: front photo, then left cheek, then right cheek.
  const rank = (c: Candidate) => VIEW_ORDER.indexOf(candidateView(c))
  const ordered = r.candidates.filter(shown).sort((a, b) => rank(a) - rank(b))
  return ordered.map((c, i) => {
    const d = s.label_details?.[c.id] ?? null
    const hidden = Boolean(d && HIDDEN_RINGS.includes(d.label))
    const kind = hidden ? 'Hair or artefact' : c.kind === 'spot' ? 'Dark spot' : 'Blemish candidate'
    const f = c.features?.seen_in_fraction
    const of = photos(c)
    return {
      n: i + 1,
      c,
      kind,
      detail: d,
      hidden,
      // Ring hues tell the kinds apart on the photo; the list says the kind in words.
      ring: hidden ? 'var(--signal-noise)' : c.kind === 'spot' ? 'var(--aura-apricot)' : 'var(--willow-400)',
      agree: of >= 2 && f !== undefined ? { seen: Math.round(f * of), of } : null,
    }
  })
}

/** "AI-suggested: freckle · high confidence" for the selected spot. */
export function spotLabelLine(it: SpotItem, labelsMissing: boolean): string {
  if (it.hidden) return 'Excluded from skin findings'
  if (!it.detail) return labelsMissing ? 'AI label unavailable · engine candidate only' : 'No AI label for this one'
  if (it.detail.label === 'uncertain') return 'AI-suggested: unclear what this is'
  return `AI-suggested: ${SPOT_NAME[it.detail.label][0].toLowerCase()} · ${it.detail.confidence} confidence`
}

/** The name a spot is grouped under in the photo's kind chips ("Raised blemish", "Unclear", "Dark spot"). */
export function spotKindName(it: SpotItem, labelsMissing: boolean): string {
  if (it.hidden) return 'Hair or artefact'
  if (it.detail && it.detail.label !== 'uncertain') return SPOT_NAME[it.detail.label][0]
  if (labelsMissing) return it.kind === 'Dark spot' ? 'Dark spot' : 'Blemish candidate'
  return 'Unclear'
}

/** Spots grouped by kind, the largest group first: [{ name, items }]. */
export function spotKinds(items: SpotItem[], labelsMissing: boolean): { name: string; items: SpotItem[] }[] {
  const m = new Map<string, SpotItem[]>()
  for (const it of items) {
    const k = spotKindName(it, labelsMissing)
    m.set(k, [...(m.get(k) ?? []), it])
  }
  return [...m.entries()].map(([name, list]) => ({ name, items: list })).sort((a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name))
}

/** The line under a spot in the full list, without repeating its name: "In 3 of 3 photos · high confidence". */
export function spotMeta(it: SpotItem): string {
  if (it.hidden) return 'Excluded from skin findings'
  const parts = [it.agree ? `In ${it.agree.seen} of ${it.agree.of} photos` : null, it.detail && it.detail.label !== 'uncertain' ? `${it.detail.confidence} confidence` : it.detail ? 'AI unsure what this is' : null]
  return parts.filter(Boolean).join(' · ') || 'Found by image measurement'
}
