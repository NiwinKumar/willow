/** `npm test`: "How much can I tell?" on a product (features/routine/howMuch.ts). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { howMuch } from '../src/features/routine/howMuch.ts'

const ok = (d: string) => ({ created_at: `${d}T10:00:00Z`, status: 'done', measured: true, result: { quality: { passed: true } } })
const niac = { id: 'n', started_at: '2026-09-01', ended_at: null, name: 'Niacinamide' }
const bha = { id: 'b', started_at: '2026-09-10', ended_at: null, name: 'BHA' }
const old = { id: 'o', started_at: '2026-06-01', ended_at: null, name: 'Cleanser' }
const log = [{ date: '2026-09-02', used: { n: ['pm' as const] } }, { date: '2026-09-03', used: { n: ['am' as const, 'pm' as const] } }]

test('photos: a starting point and the count of usable check-ins since', () => {
  const h = howMuch(niac, [niac, bha, old], [ok('2026-08-23'), ok('2026-09-20'), { ...ok('2026-09-27'), result: { quality: { passed: false } } }], log, '2026-08-01', '2026-09-30', (e) => e.name)
  assert.match(h.photos[0], /from before you started it to compare/)
  assert.equal(h.photos[1], 'One usable check-in since you started it.')
})

test('use: marked days out of days since start, and products started nearby', () => {
  const h = howMuch(niac, [niac, bha, old], [], log, '2026-08-01', '2026-09-30', (e) => e.name)
  assert.equal(h.use[0], 'Marked as used on 2 of 30 days since you started it.')
  assert.match(h.use[1], /^BHA also started or stopped within two weeks/)
  assert.match(h.photos[0], /No check-in from before/)
})

test('no nearby change says so', () => {
  const h = howMuch(old, [niac, old], [], [], '2026-08-01', '2026-09-30', (e) => e.name)
  assert.equal(h.use[1], 'No other product started or stopped within two weeks of it.')
  assert.match(h.use[0], /in the last three months/)
})
