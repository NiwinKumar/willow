import type { RoutineEntry } from '../../data/types'
import type { Finding } from './routineModel'
import { alternatesWith, restsOn } from './schedule'

/**
 * What "Routine tips" would show: only things to do. A reading that moved is not one (it is on Progress, "Is it
 * working?" and the product's review). Routine uses `any` to decide whether the card exists.
 */
export function suggestionsOf(findings: Finding[], entries: RoutineEntry[], usedLastNight: (id: string) => boolean) {
  const tonight = tonightOf(findings, entries, usedLastNight)
  const gaps = findings.filter((f) => f.kind === 'Gap').slice(0, tonight ? 1 : 2)
  return { tonight, gaps, any: gaps.length > 0 || Boolean(tonight) }
}

/**
 * Tonight's pair: two evening products already alternating (done), else the first conflict the check says to
 * alternate. In a new pair the product not used last night goes tonight.
 */
function tonightOf(findings: Finding[], entries: RoutineEntry[], usedLastNight: (id: string) => boolean): { on: RoutineEntry; off: RoutineEntry; done: boolean; finding?: Finding } | null {
  const pm = entries.filter((e) => e.slots.includes('pm') && !e.ended_at)
  for (const a of pm)
    for (const b of pm)
      if (a.id < b.id && alternatesWith(a, b)) {
        const [on, off] = restsOn(a) ? [b, a] : [a, b]
        return { on, off, done: true }
      }
  const f = findings.find((x) => x.kind === 'Conflict' && x.alternate && x.entries.length === 2 && x.entries.every((e) => e.slots.includes('pm')))
  if (!f) return null
  const [a, b] = f.entries
  const [on, off] = usedLastNight(b.id) && !usedLastNight(a.id) ? [a, b] : [b, a]
  return { on, off, done: false, finding: f }
}
