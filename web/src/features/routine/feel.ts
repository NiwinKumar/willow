import type { FeelAnswer, FeelTag, FeelVerdict, NoteTag } from '../../data/types'
import type { Outcome } from '../../lib/outcome'

/**
 * "How it feels": the person's own verdict on a routine product (api/app/feel.py, same ids and words).
 * Self-reported, so it sits next to the readings and never changes them. Pure, so `npm test` reads it
 * without the app.
 */

export const VERDICTS: { id: FeelVerdict; label: string }[] = [
  { id: 'working', label: "It's working for me" },
  { id: 'unsure', label: 'Too soon to tell' },
  { id: 'not_for_me', label: 'Not for me' },
]
export const VERDICT_LABEL = Object.fromEntries(VERDICTS.map((v) => [v.id, v.label])) as Record<FeelVerdict, string>

/** Look and feel, cosmetic words only; the good ones first. */
export const TAGS: { id: FeelTag; label: string; good: boolean }[] = [
  { id: 'feels_nice', label: 'Nice to use', good: true },
  { id: 'absorbs', label: 'Absorbs well', good: true },
  { id: 'softer', label: 'Skin feels softer', good: true },
  { id: 'looks_better', label: 'Looks better', good: true },
  { id: 'heavy', label: 'Heavy or sticky', good: false },
  { id: 'stings', label: 'Stings or tingles', good: false },
  { id: 'drying', label: 'Dries my skin', good: false },
  { id: 'breakouts', label: 'More breakouts', good: false },
]
export const MAX_TAGS = 4

/** Tags Gemini reads from the person's own note (api/app/note_tags.py), never free-form. */
export const NOTE_TAG_LABEL: Record<NoteTag, string> = {
  stinging: 'Stinging',
  dryness: 'Dryness',
  tightness: 'Tightness',
  breakouts: 'Breakouts',
  oiliness: 'Oiliness',
  redness_flare: 'Redness flare-up',
  pleasant_texture: 'Pleasant texture',
  scent_issue: 'Scent bothers me',
  pilling: 'Pills',
  visible_cast: 'Visible cast',
  transfers: 'Transfers to clothes',
  under_makeup: 'Works under makeup',
}
export const NOTE_MAX = 140

/** "Not now" hides the routine's quick check this long. */
export const SNOOZE_DAYS = 7

export const PRIVACY_LINE = 'Only you see your answer. Brands only see totals from 10 or more people who share anonymous insights.'

const dayNum = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return Date.UTC(y, m - 1, d) / 86_400_000
}
/** Whole calendar days from `a` to `b` (YYYY-MM-DD, or an ISO datetime's date part). */
export const daysBetween = (a: string, b: string) => Math.round(dayNum(b) - dayNum(a))

/** Whole weeks from the start date to `day`, 0 in the first week (as the api counts `week`). */
export function weekOf(startedAt: string, day: string): number {
  return Math.max(0, Math.floor(daysBetween(startedAt, day) / 7))
}

/** Tap a tag: on or off; never more than MAX_TAGS (a fifth tap does nothing). */
export function toggleTag(tags: FeelTag[], tag: FeelTag): FeelTag[] {
  if (tags.includes(tag)) return tags.filter((t) => t !== tag)
  return tags.length >= MAX_TAGS ? tags : [...tags, tag]
}

/** Selected tags in the list's order (good first). */
export const orderTags = (tags: FeelTag[]) => TAGS.filter((t) => tags.includes(t.id)).map((t) => t.id)

/** "You said “Too soon to tell” in week 3." (week 0 reads "in your first week"). */
export function saidLine(answer: Pick<FeelAnswer, 'verdict' | 'week'>): string {
  return `You said “${VERDICT_LABEL[answer.verdict]}” ${answer.week === 0 ? 'in your first week' : `in week ${answer.week}`}.`
}

/**
 * One line setting how it feels next to what the readings did. Never claims the product caused anything;
 * null when there is nothing to compare (the product targets nothing Willow measures, or no photo yet).
 */
export function feelVsReadings(verdict: FeelVerdict, kind: Outcome['kind']): string | null {
  if (kind === 'unmeasured') return null
  if (kind === 'early') return verdict === 'unsure' ? 'Too soon for your readings as well. Keep checking in weekly to see how both settle.' : 'Your readings need more check-ins before they can sit next to how it feels.'
  if (verdict === 'working')
    return kind === 'real' ? 'Your readings moved too, in step with how it feels to you. Timing is an association, not proof of cause.' : 'Readings often trail what you feel. Keep checking in weekly to see if they catch up.'
  if (verdict === 'unsure')
    return kind === 'real' ? 'Your readings show a change even though it feels too soon to tell. Keep checking in to see if it holds.' : 'Your readings are within your normal range too. Most changes take several weeks to show.'
  return kind === 'real' ? 'Your readings show a change, and how it feels to use matters too. Wisp can suggest other ways to use it or alternatives.' : 'Your readings haven’t moved beyond your normal range either.'
}

/** "Not now" holds while today is before the stored day (YYYY-MM-DD). */
export const snoozed = (until: string | null, today: string) => Boolean(until && /^\d{4}-\d{2}-\d{2}$/.test(until) && daysBetween(today, until) > 0)

/**
 * A pair the person noted (research, Nov 29: a sunscreen that pills over one moisturiser and not another): this
 * product's own note naming another, and other products' notes naming this one. Personal notes, never a rule.
 */
export function notedPairs<E extends { id: string; note?: { tags: NoteTag[]; with_entry_id?: string | null; at: string } | null }>(entry: E, entries: E[]): { other: E; tag: 'pilling' | 'under_makeup'; at: string }[] {
  const tagOf = (e: E) => (e.note?.tags.includes('pilling') ? 'pilling' : e.note?.tags.includes('under_makeup') ? 'under_makeup' : null)
  const out: { other: E; tag: 'pilling' | 'under_makeup'; at: string }[] = []
  const mine = entry.note?.with_entry_id ? entries.find((e) => e.id === entry.note?.with_entry_id) : undefined
  const myTag = tagOf(entry)
  if (mine && myTag && entry.note) out.push({ other: mine, tag: myTag, at: entry.note.at })
  for (const e of entries) {
    const t = tagOf(e)
    if (e.id !== entry.id && e.note?.with_entry_id === entry.id && t && e.id !== mine?.id) out.push({ other: e, tag: t, at: e.note.at })
  }
  return out
}
