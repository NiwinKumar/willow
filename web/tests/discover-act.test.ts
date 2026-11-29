/** `npm test`: Willow Proof · Discover → holdout campaign (features/retail/discoverAct.ts). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { findingRef, findingResultLine, holdoutLink, holdoutTarget, recallText, type Finding } from '../src/features/retail/discoverAct.ts'

const finding = (over: Partial<Finding> = {}): Finding => ({
  cell: 'P3/skin_type=oily',
  direction: 'better',
  subject: { kind: 'product', product_id: 'the-ordinary-niacinamide', product: 'Niacinamide 10%', brand: 'The Ordinary', category: 'serum', trait: null, trait_label: null, goal: null, goal_label: null },
  dim: 'skin_type',
  dim_label: 'Skin type',
  value: 'oily',
  value_label: 'Oily',
  outcome: 'oil and shine',
  diff: 0.124,
  lo: 0.05,
  hi: 0.2,
  p_adj: 0.0042,
  n_in: 140,
  n_rest: 610,
  rate_in: 0.5,
  base_in: 0.3,
  rate_rest: 0.4,
  base_rest: 0.32,
  ...over,
})

test('a skin-type finding pre-fills a campaign to that segment only, carrying the finding and its filter', () => {
  const link = holdoutLink(finding(), '/retail/campaigns', { cohort: 'simulated', range: '90d' }, '?as=brand:the-ordinary')
  assert.equal(link, '/retail/campaigns?as=brand:the-ordinary&new=the-ordinary-niacinamide&skins=oily&finding=P3%2Fskin_type%3Doily&fc=simulated&fr=90d')
  const q = new URLSearchParams(link!.split('?')[1])
  assert.deepEqual(findingRef((k) => q.get(k)), { cell: 'P3/skin_type=oily', cohort: 'simulated', range: '90d' })
})

test('a goal finding targets the goal; segments a campaign cannot express keep the other actions', () => {
  assert.deepEqual(holdoutTarget(finding({ dim: 'goal', value: 'dark_spots' })), { productId: 'the-ordinary-niacinamide', productIds: ['the-ordinary-niacinamide'], skins: [], goals: ['dark_spots'] })
  assert.equal(holdoutTarget(finding({ dim: 'tone', value: 'band3' })), null)
  assert.equal(holdoutTarget(finding({ dim: 'region', value: 'IN' })), null)
  assert.equal(holdoutTarget(finding({ direction: 'worse' })), null)
  // a category or trait finding: the builder's picker, among its products
  const trait = finding({ cell: 'T9/skin_type=dry', value: 'dry', subject: { ...finding().subject, kind: 'trait', product_id: null, product_ids: ['a', 'b'] } })
  assert.deepEqual(holdoutTarget(trait), { productId: null, productIds: ['a', 'b'], skins: ['dry'], goals: [] })
  assert.equal(holdoutLink(trait, '/retail/campaigns', { cohort: 'mixed', range: 'all' }, ''), '/retail/campaigns?new=1&skins=dry&finding=T9%2Fskin_type%3Ddry&fc=mixed&fr=all')
  assert.equal(holdoutTarget(finding({ subject: { ...finding().subject, kind: 'category', product_id: null } })), null)
  assert.equal(findingRef(() => null), null)
})

test('the campaign page names both measures: the Discover estimate and the holdout lift', () => {
  const source = { kind: 'discover' as const, cell: 'P3/skin_type=oily', direction: 'better' as const, dim: 'skin_type' as const, value: 'oily', segment: 'Oily', diff: 0.124, lo: 0.05, hi: 0.2, p_adj: 0.0042, n_in: 140, n_rest: 610, cohort: 'mixed', range: 'all', citation: '' }
  assert.equal(findingResultLine(source, null), 'Discover estimated +12 pts more visible change for oily skin (observational, 70% held out); the randomised holdout result appears once both groups have 10 people.')
  const inc = { exposed: { n: 80, added: 16, rate: 0.2 }, holdout: { n: 20, added: 2, rate: 0.1 }, lift: 0.1, lift_lo: -0.05, lift_hi: 0.25 }
  assert.equal(findingResultLine({ ...source, dim: 'goal', segment: 'Dark spots' }, inc), 'Discover estimated +12 pts more visible change for people with the dark spots goal (observational, 70% held out); this campaign measured +10 pts adoption against its randomised holdout (95% interval −5 pts to +25 pts). Skin-outcome lift for adopters shows at week 8.')
})

test('recall reads as a share of the planted cells, averaged counts rounded with "about"', () => {
  assert.equal(recallText(0.08, 33.333), '8% of about 33 planted cells')
  assert.equal(recallText(0.1, 30), '10% of 30 planted cells')
  assert.equal(recallText(null, 33.333), '—')
})
