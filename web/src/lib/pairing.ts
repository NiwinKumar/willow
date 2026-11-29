import type { RoutineCheck, RoutineEntry, RoutineLogDay } from '../data/types'
import { timedConflicts } from '../features/routine/clash.ts'
import type { ProductCheck } from './safety'

/** A product's conflict with others in the same routine or answer (the routine check's rule table). */
export type Pairing = { issue: string; suggestion: string; with: string[] }

/**
 * The check a product's chip shows when the routine check flags it in a pairing: "Check this" with that reason
 * first, never "No flags" beside a warning about the pair. An avoid or not-sold status stays as it is.
 */
export function withPairing(check: ProductCheck | undefined, pairing: Pairing | undefined): ProductCheck | undefined {
  if (!pairing) return check
  const flag = {
    rule: 'routine_pairing',
    level: 'check' as const,
    title: pairing.with.length ? `Check with ${pairing.with.join(' and ')}` : 'Check this pairing',
    detail: [pairing.issue, pairing.suggestion].filter(Boolean).join(' '),
    source: { label: 'Willow’s routine check (rule table)', url: null },
    grade: null,
  }
  const base = check ?? { status: 'check' as const, flags: [], regulatory: null }
  return { ...base, status: base.status === 'avoid' || base.status === 'not_sold' ? base.status : 'check', flags: [flag, ...base.flags] }
}

/**
 * The checks by product id with every flagged pairing of the routine check added (moderate or high, between
 * products still in use: the conflicts its card lists, "info" notes left out), so a product the card warns about
 * never reads "✓ No flags" on its own row. A timing warning counts only when the person's days or ticks put the
 * products together (features/routine/clash.ts). Pure, for `npm test`.
 */
export function withRoutinePairings(checks: Record<string, ProductCheck | undefined>, routineCheck: RoutineCheck | undefined, entries: RoutineEntry[], nameOf: (e: RoutineEntry) => string, ticks: RoutineLogDay[] = [], today: string = new Date().toLocaleDateString('en-CA')): Record<string, ProductCheck | undefined> {
  const live = new Map(entries.filter((e) => !e.ended_at).map((e) => [e.id, e]))
  const out = { ...checks }
  for (const c of timedConflicts(routineCheck, entries, ticks, today)) {
    if (c.severity === 'info' || c.state === 'ask') continue
    const involved = c.products.map((id) => live.get(id)).filter((e): e is RoutineEntry => Boolean(e))
    if (involved.length < 2) continue
    for (const e of involved) {
      if (!e.product_id) continue
      const others = involved.filter((o) => o !== e).map(nameOf)
      out[e.product_id] = withPairing(out[e.product_id], { issue: c.issue, suggestion: c.suggestion, with: others })
    }
  }
  return out
}
