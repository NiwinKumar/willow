import type { Campaign } from '../../lib/api'

/*
 * Discover → campaign: a confirmed finding (Gemini found it on 30%, it held on 70%) becomes a campaign with a
 * randomised holdout that measures it causally. The link pre-fills the campaign builder (Promote.tsx ?new=);
 * the api reads the finding's numbers itself (api/app/campaigns.py finding_source) and the campaign page
 * compares its measured lift with the Discover estimate.
 */

export type Finding = {
  cell: string
  direction: 'better' | 'worse'
  subject: { kind: 'product' | 'category' | 'trait'; product_id: string | null; product: string | null; brand: string | null; category: string; trait: string | null; trait_label: string | null; goal: string | null; goal_label: string | null; product_ids?: string[] }
  dim: string
  dim_label: string
  value: string
  value_label: string
  outcome: string
  diff: number
  lo: number
  hi: number
  p_adj: number
  n_in: number
  n_rest: number
  rate_in: number
  base_in: number
  rate_rest: number
  base_rest: number
  /** "Discover finding: oily skin +12 pts, found on 30%, confirmed on 70% (BH q = 0.004)" (api discover.citation). Missing from older api builds. */
  citation?: string
}

/** The Discover filter a finding was shown under (the api looks the finding up again under it). */
export type FindingRef = { cell: string; cohort: string; range: string }

/**
 * The audience a holdout test of this finding targets: a skin type or a goal (the segments a campaign can express),
 * where the product (or a category's or trait's products: any one of `productIds` can carry the test) does better.
 * `productId` is the one to pre-select (null: the builder's picker). Null for anything else (region, skin-tone band,
 * routine size, a "less change" finding): those keep the other Act-on-it links.
 */
export function holdoutTarget(f: Pick<Finding, 'direction' | 'dim' | 'value' | 'subject'>): { productId: string | null; productIds: string[]; skins: string[]; goals: string[] } | null {
  const pid = f.subject.product_id
  const productIds = pid ? [pid] : (f.subject.product_ids ?? [])
  if (!productIds.length || f.direction !== 'better') return null
  if (f.dim === 'skin_type') return { productId: pid, productIds, skins: [f.value], goals: [] }
  if (f.dim === 'goal') return { productId: pid, productIds, skins: [], goals: [f.value] }
  return null
}

/** The campaign builder link: `base` (the campaigns section path) + the workspace carry + the pre-fill. */
export function holdoutLink(f: Finding, base: string, filters: { cohort: string; range: string }, carry: string): string | null {
  const t = holdoutTarget(f)
  if (!t) return null
  const q = new URLSearchParams({ new: t.productId ?? '1' })
  if (t.skins.length) q.set('skins', t.skins.join(','))
  if (t.goals.length) q.set('goals', t.goals.join(','))
  q.set('finding', f.cell)
  q.set('fc', filters.cohort)
  q.set('fr', filters.range)
  return `${base}${carry}${carry ? '&' : '?'}${q.toString()}`
}

/** The finding a builder link carries (null without one). */
export function findingRef(param: (k: string) => string | null): FindingRef | null {
  const cell = param('finding')
  return cell ? { cell, cohort: param('fc') || 'mixed', range: param('fr') || 'all' } : null
}

const pts = (v: number) => {
  const p = Math.round(v * 100)
  return `${p > 0 ? '+' : p < 0 ? '−' : '±'}${Math.abs(p)} pts`
}

/**
 * One line on a Discover-sourced campaign's page: the Discover estimate next to what the holdout measured. They are
 * different measures (more visible skin change for the segment, observational; adoption caused by the card,
 * randomised), so the line names both instead of calling one a confirmation of the other.
 */
export function findingResultLine(source: NonNullable<Campaign['source']>, inc: Campaign['stats']['incrementality']): string {
  const who = source.dim === 'goal' ? `people with the ${source.segment.toLowerCase()} goal` : `${source.segment.toLowerCase()} skin`
  const est = `Discover estimated ${pts(source.diff)} more visible change for ${who} (observational, 70% held out)`
  if (!inc) return `${est}; the randomised holdout result appears once both groups have 10 people.`
  return `${est}; this campaign measured ${pts(inc.lift)} adoption against its randomised holdout (95% interval ${pts(inc.lift_lo)} to ${pts(inc.lift_hi)}). Skin-outcome lift for adopters shows at week 8.`
}

/** Recall in the eval footer: the planted count is averaged over splits, so "8% of about 33 planted cells". */
export function recallText(recall: number | null, planted: number | null): string {
  if (recall === null) return '—'
  const n = planted ?? 0
  const whole = Number.isInteger(n)
  return `${Math.round(recall * 100)}% of ${whole ? '' : 'about '}${Math.round(n)} planted ${Math.round(n) === 1 ? 'cell' : 'cells'}`
}
