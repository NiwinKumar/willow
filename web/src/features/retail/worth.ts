import type { Campaign } from '../../lib/api'

/**
 * "What Proof is worth to a retailer" (sections/Worth.tsx): a model whose every input is an assumption the retailer
 * edits, except the lift, which comes from this organisation's own campaign holdouts when there are any. Proof
 * measures adds to a routine and continuation; it does not measure sales or returns (research/finals/06-b2b-proof-patterns.md
 * 3.4), so those inputs are the retailer's own and nothing here is a Proof claim.
 */
export type Scenario = 'cautious' | 'base' | 'optimistic'
export const SCENARIOS: Scenario[] = ['cautious', 'base', 'optimistic']
export type Inputs = {
  /** People who shop the category in a month. */
  shoppers: number
  /** Share of them who match a Proven product's campaign and see the card (0..1). */
  reached: number
  /** Extra share who add the product because of the card, from a holdout (0..1). */
  lift: number
  /** Share of those who add it who then buy it (0..1). */
  buys: number
  /** Average order value of the product, in the retailer's currency. */
  aov: number
  /** Share of purchases returned or regretted: a product without proof, and a Proven one (0..1). */
  returnsUnproven: number
  returnsProven: number
}
export type Outcome = { adopters: number; purchases: number; sales: number; returnsAvoided: number; monthly: number; yearly: number }

export function outcome(i: Inputs): Outcome {
  const adopters = i.shoppers * i.reached * i.lift
  const purchases = adopters * i.buys
  const sales = purchases * i.aov
  // only if those buyers would otherwise have bought a product without proof
  const returnsAvoided = purchases * (i.returnsUnproven - i.returnsProven) * i.aov
  const monthly = sales + returnsAvoided
  return { adopters, purchases, sales, returnsAvoided, monthly, yearly: monthly * 12 }
}

/**
 * The lift the organisation's campaigns measured against their randomised holdouts: each campaign's lift (and 95%
 * interval) weighted by how many people were exposed. Indicative, not a pooled estimate; null with no measured
 * campaign.
 */
export function measuredLift(campaigns: Campaign[]): { base: number; lo: number; hi: number; campaigns: number; people: number } | null {
  const rows = campaigns.flatMap((c) => (c.stats.incrementality ? [c.stats.incrementality] : []))
  const people = rows.reduce((s, r) => s + r.exposed.n, 0)
  if (!rows.length || people <= 0) return null
  const w = (pick: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + pick(r) * r.exposed.n, 0) / people
  return { base: w((r) => r.lift), lo: w((r) => r.lift_lo), hi: w((r) => r.lift_hi), campaigns: rows.length, people }
}

/** Placeholders, not statistics: the retailer replaces them. The lift defaults to the measured one, else 0. */
export function defaults(lift: ReturnType<typeof measuredLift>): Record<Scenario, Inputs> {
  const at = (s: Scenario, [a, b, c]: [number, number, number]) => (s === 'cautious' ? a : s === 'base' ? b : c)
  const out = {} as Record<Scenario, Inputs>
  for (const s of SCENARIOS)
    out[s] = {
      shoppers: 50_000,
      reached: at(s, [0.1, 0.2, 0.3]),
      lift: lift ? Math.max(0, at(s, [lift.lo, lift.base, lift.hi])) : 0,
      buys: at(s, [0.1, 0.2, 0.3]),
      aov: 500,
      // no difference assumed between them: Proof has not measured fewer returns
      returnsUnproven: 0.05,
      returnsProven: 0.05,
    }
  return out
}
