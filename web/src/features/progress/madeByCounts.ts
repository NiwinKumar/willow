import type { Session } from '../../data/types'

/** The figures behind "How this result was made" (MadeBy.tsx); null = the data does not say, so no figure is shown. */
export type MadeBySteps = {
  /** result.frames_used */
  photos: number | null
  /** the readings shown as tiles for this place */
  readings: number
  /** null: no words to account for (no explanation). */
  words: {
    /** 'gemini' only when the api says so (explanation_source); a template, or no source, is code. */
    by: 'gemini' | 'code'
    /** explanation.items: one note per reading (null on a baseline: its line is written by code, not the items). */
    notes: number | null
    /** sum of explanation.items[].quoted_numbers (null on a baseline). */
    numbers: number | null
  } | null
}

export function madeBy(s: Pick<Session, 'result' | 'explanation' | 'explanation_source' | 'is_baseline'>, readings: number): MadeBySteps {
  const photos = typeof s.result?.frames_used === 'number' ? s.result.frames_used : null
  // A baseline's Insights line is written by code from the photos and readings (ExplanationCard's baselineSummary).
  if (s.is_baseline) return { photos, readings, words: { by: 'code', notes: null, numbers: null } }
  const ex = s.explanation
  if (!ex || !Array.isArray(ex.items)) return { photos, readings, words: null }
  const numbers = ex.items.every((it) => Array.isArray(it.quoted_numbers)) ? ex.items.reduce((n, it) => n + it.quoted_numbers.length, 0) : null
  return { photos, readings, words: { by: s.explanation_source === 'gemini' ? 'gemini' : 'code', notes: ex.items.length, numbers } }
}
