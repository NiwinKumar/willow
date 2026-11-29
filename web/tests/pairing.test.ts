/** `npm test`: a product the routine check flags in a pairing never reads "No flags" on its own row (lib/pairing.ts). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RoutineCheck, RoutineEntry } from '../src/data/types.ts'
import { withRoutinePairings } from '../src/lib/pairing.ts'
import type { ProductCheck } from '../src/lib/safety.ts'

const entry = (id: string, product_id: string, name: string, ended_at: string | null = null) => ({ id, product_id, custom_name: name, brand: '', ended_at }) as unknown as RoutineEntry
const clear: ProductCheck = { status: 'clear', flags: [], regulatory: null }
const conflict = (severity: RoutineCheck['conflicts'][number]['severity']): RoutineCheck => ({
  conflicts: [{ products: ['e_ret', 'e_aha'], issue: 'Retinoid and an exfoliating acid in the same routine can irritate.', severity, suggestion: 'Alternate nights.', source: 'rule' }],
  duplicates: [],
  gaps: [],
  notes: [],
})
const entries = [entry('e_ret', 'p_ret', 'Retinol 0.5%'), entry('e_aha', 'p_aha', 'Glycolic Toner'), entry('e_spf', 'p_spf', 'Sunscreen')]
const name = (e: RoutineEntry) => e.custom_name

test('a moderate conflict turns both products to "Check this" with the pairing first; the others stay clear', () => {
  const out = withRoutinePairings({ p_ret: clear, p_aha: clear, p_spf: clear }, conflict('caution'), entries, name)
  assert.equal(out.p_ret?.status, 'check')
  assert.equal(out.p_ret?.flags[0].title, 'Check with Glycolic Toner')
  assert.equal(out.p_aha?.flags[0].title, 'Check with Retinol 0.5%')
  assert.match(out.p_aha?.flags[0].detail ?? '', /Alternate nights/)
  assert.equal(out.p_spf?.status, 'clear')
})

test('an info note, a stopped product, or an avoid status are left as they are', () => {
  assert.equal(withRoutinePairings({ p_ret: clear }, conflict('info'), entries, name).p_ret?.status, 'clear')
  const stopped = [entries[0], entry('e_aha', 'p_aha', 'Glycolic Toner', '2026-11-01')]
  assert.equal(withRoutinePairings({ p_ret: clear }, conflict('caution'), stopped, name).p_ret?.status, 'clear')
  const avoid: ProductCheck = { status: 'avoid', flags: [], regulatory: null }
  const out = withRoutinePairings({ p_ret: avoid }, conflict('avoid_same_routine'), entries, name)
  assert.equal(out.p_ret?.status, 'avoid')
  assert.equal(out.p_ret?.flags.length, 1)
})
