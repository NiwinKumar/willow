import type { RoutineEntry, RoutineLogDay } from '../../data/types'

/**
 * "How much can I tell?" on a product (research, Nov 29: people judge a product from photos, use and other changes
 * all at once). Plain statements from data Willow already has, kept in two groups: how comparable the photos are,
 * and how much is known about use. No certainty score and no causal claim: a reliable reading still can't say a
 * product caused a change when other products started around it.
 */
export const OVERLAP_DAYS = 14

type SessionLike = { session_id?: string; created_at: string; status: string; measured?: boolean | null; result?: { quality: { passed: boolean } } | null }
type EntryLike = Pick<RoutineEntry, 'id' | 'started_at' | 'ended_at'>

const day = (iso: string) => iso.slice(0, 10)
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000)

export type HowMuch = { photos: string[]; use: string[] }

export function howMuch<E extends EntryLike>(entry: E, entries: E[], sessions: SessionLike[], log: RoutineLogDay[] | undefined, logFrom: string, today: string, nameOf: (e: E) => string): HowMuch {
  const start = day(entry.started_at)
  const end = entry.ended_at ? day(entry.ended_at) : today
  const usable = sessions.filter((s) => s.status === 'done' && s.measured !== false && s.result?.quality.passed).sort((a, b) => a.created_at.localeCompare(b.created_at))
  const before = usable.filter((s) => day(s.created_at) <= start)
  const after = usable.filter((s) => day(s.created_at) > start && day(s.created_at) <= end)
  const photos: string[] = []
  photos.push(before.length ? `There is a check-in from before you started it to compare with.` : `No check-in from before you started it, so there is no starting point to compare with.`)
  photos.push(after.length === 0 ? 'No usable check-in since you started it yet.' : after.length === 1 ? 'One usable check-in since you started it.' : `${after.length} usable check-ins since you started it.`)

  const use: string[] = []
  const from = start > logFrom ? start : logFrom
  const span = Math.max(daysBetween(from, end) + 1, 0)
  const ticked = new Set((log ?? []).filter((d) => d.date >= from && d.date <= end && d.used[entry.id]?.length).map((d) => d.date))
  if (span > 0) use.push(`Marked as used on ${ticked.size} of ${span} days${from > start ? ' in the last three months' : ' since you started it'}.`)
  const near = entries.filter((e) => e.id !== entry.id && [e.started_at, e.ended_at].some((d) => d && Math.abs(daysBetween(start, day(d))) <= OVERLAP_DAYS))
  if (near.length) {
    const names = near.map(nameOf)
    use.push(`${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`} also started or stopped within two weeks of it, so a change can’t be pinned on this one alone.`)
  } else use.push('No other product started or stopped within two weeks of it.')
  return { photos, use }
}
