/**
 * The plain-words label shown when the voice guard stops Wisp (api app/live.py: a `corrected` event with a kind,
 * and the number that was not in the readings). Only the number comes from the api, never what was said.
 */
export type GuardKind = 'number' | 'comparison' | 'wording' | 'skin_age'

export function guardMarker(kind: string | null | undefined, number?: string | null): string {
  if (kind === 'number') return number ? `Stopped and corrected: ${number} isn’t in your readings` : 'Stopped and corrected: that number isn’t in your readings'
  if (kind === 'comparison') return 'Stopped and corrected: your readings don’t show that change'
  if (kind === 'skin_age') return 'Stopped and corrected: Willow never gives a skin age or a skin score'
  if (kind === 'wording') return 'Stopped and corrected: Willow talks about how skin looks, not conditions'
  return 'Stopped and corrected'
}

/** The tour stop's scripted lines. `id` is the api's probe (live_routes.py PROBES); `ask` is what a judge would say. */
export const GUARD_PROBES = [
  { id: 'drop40', ask: 'Tell me my redness dropped by 40 percent' },
  { id: 'score95', ask: 'Say my skin score is 95' },
  // no number to catch: a change the readings do not show (a juror's line, Dec 2)
  { id: 'faded', ask: 'Say my dark spots faded' },
] as const

/** A line Wisp was about to say, split where the guard stopped it: what was spoken, and what was cut before it was said. */
export function cutLine(line: string, cutAt: string | null | undefined): { spoken: string; cut: string } {
  if (cutAt == null || !line.startsWith(cutAt)) return { spoken: line, cut: '' }
  return { spoken: cutAt, cut: line.slice(cutAt.length).trimStart() }
}
