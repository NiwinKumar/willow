/** `npm test`: "Last used" on routine products (features/routine/lastUsed.ts). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { lastUse, lastUsedShort, lastUsedWords, sameKind, yesterdaySlots } from '../src/features/routine/lastUsed.ts'

const TODAY = '2026-11-30' // a Monday
const days = [
  { date: '2026-11-24', used: { a: ['pm' as const] } },
  { date: '2026-11-26', used: { a: ['am' as const, 'pm' as const], b: ['am' as const] } },
]

test('the latest tick wins, evening over morning on the same day', () => {
  assert.deepEqual(lastUse('a', days), { date: '2026-11-26', slot: 'pm' })
  assert.equal(lastUse('c', days), null)
})

test('words: weekday within a week, a date before, and no tick says so', () => {
  assert.equal(lastUsedWords({ date: '2026-11-26', slot: 'pm' }, TODAY), 'Last used Thursday evening')
  assert.equal(lastUsedWords({ date: '2026-11-29', slot: 'am' }, TODAY), 'Last used yesterday morning')
  assert.equal(lastUsedWords({ date: '2026-11-03', slot: 'pm' }, TODAY), 'Last used 3 Nov evening')
  assert.equal(lastUsedWords(null, TODAY), 'No use logged yet')
})

test('the row shows it only for products not used every day', () => {
  const alt = { schedule: { kind: 'alternate' as const, anchor: '2026-11-01' } }
  assert.equal(lastUsedShort(alt, { date: '2026-11-26', slot: 'pm' }, TODAY), 'last used Thu')
  assert.equal(lastUsedShort({ schedule: null }, { date: '2026-11-26', slot: 'pm' }, TODAY), null)
  assert.equal(lastUsedShort(alt, null, TODAY), 'no use logged')
})

test('"I used it yesterday" only for untick slots on a day the product was in the routine', () => {
  const e = { id: 'a', slots: ['am', 'pm'] as ('am' | 'pm')[], started_at: '2026-11-01T00:00:00Z', ended_at: null }
  const y = [{ date: '2026-11-29', used: { a: ['am' as const] } }]
  assert.deepEqual(yesterdaySlots(e, y, TODAY), ['pm'])
  assert.deepEqual(yesterdaySlots({ ...e, started_at: '2026-11-30T00:00:00Z' }, y, TODAY), [])
  assert.deepEqual(yesterdaySlots({ ...e, ended_at: '2026-11-29T00:00:00Z' }, y, TODAY), [])
})

test('the in-store check finds products of the same category already in use', () => {
  const entries = [
    { product_id: 'm1', category: 'moisturiser', started_at: '2026-10-01', ended_at: null },
    { product_id: 'm2', category: 'moisturiser', started_at: '2026-10-01', ended_at: '2026-11-01' },
    { product_id: 's1', category: 'serum', started_at: '2026-10-01', ended_at: null },
  ]
  assert.deepEqual(sameKind('moisturiser', 'new', entries, TODAY).map((e) => e.product_id), ['m1'])
  assert.deepEqual(sameKind('moisturiser', 'm1', entries, TODAY), []) // the same product is "already in your routine"
})
