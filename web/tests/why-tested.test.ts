/** `npm test`: "What might explain it" shows what was tested even when nothing passes (features/progress/whyRows.ts). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { WhyChanged } from '../src/lib/api.ts'
import { otherTested, trialHref } from '../src/features/progress/whyRows.ts'

const base: WhyChanged = { metric_id: 'blemishes', session_id: 's1', n_check_ins: 9, enough: true, source: 'gemini', supported: [] }

test('nothing supported still lists every test with its result, the product it improved after marked', () => {
  const why: WhyChanged = {
    ...base,
    tested: [
      { kind: 'product_started', outcome: 'not_significant', improved_since: true, text: "Blemishes improved after you started X (27 Sep); the timing test can't single it out yet (p 0.04, not significant once corrected for 4 tests)." },
      { kind: 'capture_conditions', outcome: 'no_link', improved_since: false, text: 'Photo light, sharpness or head turn: no clear link (p 0.31)' },
      { kind: 'usage_frequency', outcome: 'not_enough_data', improved_since: false, text: 'How often you used X: not enough check-ins to test yet' },
    ],
  }
  assert.deepEqual(
    otherTested(why).map((r) => [r.glyph, r.strong]),
    [
      ['◆', true],
      ['○', false],
      ['◌', false],
    ],
  )
})

test('a supported one is listed above in full, so never twice; an older answer without `tested` lists nothing', () => {
  const why: WhyChanged = { ...base, tested: [{ kind: 'zone_specific', outcome: 'supported', improved_since: false, text: 'Change mostly on your chin: fits' }] }
  assert.deepEqual(otherTested(why), [])
  assert.deepEqual(otherTested(base), [])
})

const offer = { entry_id: 'r_niac', metric_id: 'blemishes', label: 'Blemishes', name: 'The Ordinary Niacinamide', reason: 'timing test: p 0.04, not significant once corrected for 4 tests' }

test('a split-face trial is offered only on a product hypothesis that did not survive and that the api found eligible', () => {
  const why: WhyChanged = {
    ...base,
    tested: [
      { kind: 'product_started', outcome: 'supported', improved_since: false, text: 'Started Y; fits', trial: offer },
      { kind: 'product_started', outcome: 'not_significant', improved_since: true, text: "Blemishes improved after you started The Ordinary Niacinamide (27 Sep); the timing test can't single it out yet (p 0.04, …).", trial: offer },
      { kind: 'product_started', outcome: 'not_significant', improved_since: false, text: 'Started a cleanser 1 Oct; p 0.04, …' },
      { kind: 'usage_frequency', outcome: 'not_significant', improved_since: false, text: 'How often you used X: p 0.04, …', trial: offer },
    ],
  }
  assert.deepEqual(
    otherTested(why).map((r) => r.trial),
    [offer, null, null],
  )
})

test("the action opens the pre-filled start page, or in demo mode Mei's plan for the same check-in and reading", () => {
  assert.equal(trialHref(offer, 's_1', false), '/trial/new?entry=r_niac&why=s_1&metric=blemishes')
  assert.equal(trialHref(offer, 's_1', true), '/trial/demo?why=s_1&metric=blemishes')
})
