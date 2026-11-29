/** `npm test`: the retailer ROI model (features/retail/worth.ts). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Campaign } from '../src/lib/api.ts'
import { defaults, measuredLift, outcome } from '../src/features/retail/worth.ts'

const camp = (n: number, lift: number, lo: number, hi: number) => ({ stats: { incrementality: { exposed: { n, added: 0, rate: 0 }, holdout: { n: 10, added: 0, rate: 0 }, lift, lift_lo: lo, lift_hi: hi } } }) as unknown as Campaign

test('the model multiplies the funnel and the returns saving only counts a difference between the two rates', () => {
  const i = { shoppers: 10_000, reached: 0.2, lift: 0.05, buys: 0.5, aov: 400, returnsUnproven: 0.1, returnsProven: 0.1 }
  const o = outcome(i)
  assert.equal(o.adopters, 100)
  assert.equal(o.purchases, 50)
  assert.equal(o.sales, 20_000)
  assert.equal(o.returnsAvoided, 0) // Proof has not measured fewer returns: no difference, no saving
  assert.equal(outcome({ ...i, returnsProven: 0.05 }).returnsAvoided, 50 * 0.05 * 400)
  assert.equal(o.yearly, o.monthly * 12)
})

test('the lift is the campaigns’ own, weighted by who was exposed, and zero (never invented) without one', () => {
  assert.equal(measuredLift([]), null)
  assert.equal(measuredLift([{ stats: { incrementality: null } } as unknown as Campaign]), null)
  const m = measuredLift([camp(300, 0.06, 0.02, 0.1), camp(100, 0.02, -0.02, 0.06)])
  assert.ok(m && Math.abs(m.base - 0.05) < 1e-9 && m.people === 400)
  assert.equal(defaults(null).base.lift, 0)
  assert.ok(defaults(m).cautious.lift <= defaults(m).base.lift && defaults(m).base.lift <= defaults(m).optimistic.lift)
})
