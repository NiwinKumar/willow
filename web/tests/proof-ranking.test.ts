/** `npm test`: Proof's headline ranking (features/retail/ranking.ts): n ≥ 50 and rates shrunk toward the category. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { proofRows } from '../src/features/retail/home/dashboard.ts'
import { betaPrior, HEADLINE_MIN_N, RANK_NOTE, RANK_NOTE_TITLE, rankKey, shrunkRates } from '../src/features/retail/ranking.ts'

const row = (product_id: string, rate: number, n: number, base_rate: number, category = 'serum') => ({ product_id, rate, n, base_rate, lift: Math.round((rate - base_rate) * 100) / 100, lift_lo: 0.05, tier: 'proven' as const, category })

// the finals case: 100% vs 46% at n=32 led the catalog over larger, steadier products
const SMALL = row('small', 1.0, 32, 0.46)
const BIG = row('big', 0.8, 400, 0.4)
const OTHERS = [row('a', 0.55, 200, 0.4), row('b', 0.5, 150, 0.42), row('c', 0.6, 120, 0.41), row('d', 0.45, 300, 0.4)]

test('a small group’s 100% is pulled toward the category mean more than a large group’s rate', () => {
  const shrunk = shrunkRates([SMALL, BIG, ...OTHERS])
  assert.ok(1.0 - shrunk.get('small')! > 0.8 - shrunk.get('big')!)
  assert.ok(shrunk.get('small')! < 1.0 && shrunk.get('small')! > 0.5)
})

test('the prior’s mean is the category’s pooled rate, and too few products fall back to a fixed strength', () => {
  const p = betaPrior([row('x', 0.5, 100, 0.4), row('y', 0.7, 100, 0.4)])!
  assert.ok(Math.abs(p.mean - 0.6) < 1e-9)
  assert.equal(p.kappa, 30)
  assert.equal(betaPrior([]), null)
})

test('the ranking key no longer lets the small 100% lead, but keeps the order of equal-size products', () => {
  const rows = [SMALL, BIG, ...OTHERS]
  const key = rankKey(rows)
  assert.ok(key(BIG) > key(SMALL), `${key(BIG)} vs ${key(SMALL)}`)
  assert.ok(key(row('c', 0.6, 120, 0.41)) > key(row('b', 0.5, 150, 0.42)))
})

test('the catalog-wide Strongest list needs 50 people; the brand comparison keeps every product', () => {
  const rows = [SMALL, BIG, ...OTHERS]
  const strongest = proofRows(rows, 5, HEADLINE_MIN_N)
  assert.ok(!strongest.rows.some((r) => r.product_id === 'small'))
  assert.equal(strongest.rows[0].product_id, 'big')
  assert.equal(strongest.count, 5)
  assert.equal(proofRows(rows, 10).count, 6)
  // the row keeps its raw rate and n for display
  assert.equal(proofRows(rows, 10).rows.find((r) => r.product_id === 'small')!.rate, 1.0)
})

test('the order can differ from the raw gap (+46 above +48), which is why the list says it is adjusted for sample size', () => {
  const ahead = row('ahead', 0.86, 400, 0.4) // gap +46, large group
  const behind = row('behind', 0.88, 60, 0.4) // gap +48, small group: shrunk toward the category
  const rows = [ahead, behind, ...OTHERS]
  const ranked = proofRows(rows, 10, HEADLINE_MIN_N).rows.map((r) => r.product_id)
  assert.ok(ranked.indexOf('ahead') < ranked.indexOf('behind'))
  assert.ok(behind.lift! > ahead.lift!)
  assert.match(RANK_NOTE, /adjusting for sample size/)
  assert.match(RANK_NOTE_TITLE, /pulled toward/)
})
