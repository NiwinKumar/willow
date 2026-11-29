import type { RoutineEntry, RoutineLogDay } from '../../data/types'

// Plain-day helpers kept here (not from schedule.ts, which pulls the api client) so the node tests can load this file.
const asDate = (day: string) => new Date(`${day}T12:00:00Z`)
const addDays = (day: string, n: number) => new Date(asDate(day).getTime() + n * 86400000).toISOString().slice(0, 10)
const weekdayOf = (day: string) => (asDate(day).getUTCDay() + 6) % 7
const isEveryDay = (s: RoutineEntry['schedule'] | undefined) => !s || s.kind === 'daily'

/**
 * "Last used": the latest day and slot the person ticked a product (research, Nov 29: people forget when they last
 * did a step they only do some nights, and keep calendars or mirror notes for it). A tick is self-reported use; a
 * schedule is a plan, so a planned day with no tick never counts as used, and no tick at all says so.
 */
export const LAST_USED_DAYS = 60 // how far back the routine reads its log for this (the api allows 92)

export type LastUse = { date: string; slot: 'am' | 'pm' }

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const
const SHORT_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/** The latest tick for this product in `days` (evening beats morning on the same day), or null. */
export function lastUse(entryId: string, days: RoutineLogDay[] | undefined): LastUse | null {
  let best: LastUse | null = null
  for (const d of days ?? []) {
    const slots = d.used[entryId] ?? []
    if (!slots.length) continue
    const slot = slots.includes('pm') ? 'pm' : 'am'
    if (!best || d.date > best.date || (d.date === best.date && slot === 'pm')) best = { date: d.date, slot }
  }
  return best
}

function dayWords(date: string, today: string, short: boolean): string {
  if (date === today) return 'today'
  if (date === addDays(today, -1)) return 'yesterday'
  if (date > addDays(today, -7) && date < today) return (short ? SHORT_DAYS : DAY_NAMES)[weekdayOf(date)]
  const [, m, d] = date.split('-').map(Number)
  return `${d} ${MONTHS[m - 1]}`
}

/** "Last used Tuesday evening" / "Last used yesterday morning" / "Last used 3 Nov evening"; "No use logged yet". */
export function lastUsedWords(last: LastUse | null, today: string): string {
  if (!last) return 'No use logged yet'
  return `Last used ${dayWords(last.date, today, false)} ${last.slot === 'pm' ? 'evening' : 'morning'}`
}

/** The routine row's short form, only for products not used every day: "last used Tue", or null. */
export function lastUsedShort(entry: Pick<RoutineEntry, 'schedule'>, last: LastUse | null, today: string): string | null {
  if (isEveryDay(entry.schedule)) return null
  return last ? `last used ${dayWords(last.date, today, true)}` : 'no use logged'
}

/**
 * The slots "I used it yesterday" may tick: the product's own slots that have no tick yesterday, and only when the
 * product was in the routine yesterday (started on or before it, not stopped by it). The api allows changing
 * yesterday (routine_log.PAST_DAYS), so the one-tap correction never reaches further back.
 */
export function yesterdaySlots(entry: Pick<RoutineEntry, 'id' | 'slots' | 'started_at' | 'ended_at'>, days: RoutineLogDay[] | undefined, today: string): ('am' | 'pm')[] {
  const y = addDays(today, -1)
  if (entry.started_at.slice(0, 10) > y) return []
  if (entry.ended_at && entry.ended_at.slice(0, 10) <= y) return []
  const ticked = days?.find((d) => d.date === y)?.used[entry.id] ?? []
  return entry.slots.filter((s) => !ticked.includes(s))
}

/**
 * In the in-store check: products already in the routine of the same catalog category as the one in the person's hand
 * ("You already have a moisturiser in your routine"). Same category only, and never a claim they do the same job:
 * research (Nov 29) found people buy duplicates or open backups because they forget what they own.
 */
export function sameKind<E extends Pick<RoutineEntry, 'product_id' | 'category' | 'ended_at' | 'started_at'>>(category: string, productId: string, entries: E[] | undefined, today: string): E[] {
  return (entries ?? []).filter((e) => e.category === category && e.product_id !== productId && (!e.ended_at || e.ended_at.slice(0, 10) > today) && e.started_at.slice(0, 10) <= today)
}
