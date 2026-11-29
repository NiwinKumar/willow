import type { Campaign, PromoEligibility, SponsoredItem } from '../../lib/api'
import { GOALS } from '../../lib/metrics.ts'
import { SKIN_LABEL, whyLines } from '../routine/sponsored.ts'

/**
 * Willow Proof · Campaigns (formerly Promote): the pure parts (words, dates, errors, the holdout interval), so `npm test` can read
 * them without the app. Rules and shapes: docs/RETAILER_INSIGHTS.md "Proof-gated promotion", api campaigns.py.
 */

/** The api's running cap per owner (campaigns.MAX_ACTIVE). */
export const MAX_ACTIVE = 3
export const DAYS = [7, 14, 30] as const
export type Days = (typeof DAYS)[number]
/** Holdout shares the api accepts (0.1-0.5, here in 5-point steps); 20% is the api default. */
export const HOLDOUT_RANGE = { min: 0.1, max: 0.5, step: 0.05 } as const
export const DEFAULT_HOLDOUT = 0.2
/** The consumer card's cohort label and disclosure, word for word (api campaigns.COHORT_LABEL / DISCLOSURE). */
export const COHORT_LABEL = 'Willow cohort, includes simulated data'
export const DISCLOSURE =
  "Brands pay to show a product here; only products that meet Willow's evidence bar can be shown, and payment never changes your recommendations. Ranking of your own recommendations is computed from measured outcomes only."
/** Both groups need this many people before the holdout comparison shows (api campaigns.MIN_GROUP). */
export const HOLDOUT_MIN = 10

export const goalLabel = (id: string) => GOALS.find((g) => g.id === id)?.label ?? id
export const skinLabel = (id: string) => SKIN_LABEL[id] ?? id

/** "A", "A and B", "A, B and C". */
export function listText(items: string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * The section's one-line answer: how many products can be promoted, and (brand view) how many are this brand's.
 * The bar is said in full (Proven, and a goal of its own above the comparison group), because it can be one or two
 * fewer than the count of Proven products shown on Home and Products.
 */
const BAR = 'can be promoted (Proven, with a goal of their own to target)'
export function answerLine(all: Pick<PromoEligibility, 'eligible' | 'brand'>[], brand: string | null): string {
  const eligible = all.filter((p) => p.eligible)
  const e = eligible.length
  if (brand === null) {
    if (!e) return `None of the ${plural(all.length, 'product')} clears the evidence bar yet, so nothing can be promoted.`
    return `${e} of ${plural(all.length, 'product')} ${BAR}.`
  }
  const mine = eligible.filter((p) => p.brand === brand).length
  if (!e) return 'No product clears the evidence bar yet, so nothing can be promoted.'
  const head = `${plural(e, 'product')} ${BAR}`
  if (!mine) return `${head}; none of them are ${brand}’s yet.`
  return `${head}; ${mine === e ? (e === 1 ? 'it is' : 'all of them are') : `${mine} of them ${mine === 1 ? 'is' : 'are'}`} yours.`
}

/** The skin types a campaign reaches: its own, or every skin type the evidence covers ([] = all eligible). */
export function skinText(skinTypes: string[], eligible?: string[]): string {
  if (skinTypes.length) return listText(skinTypes.map(skinLabel))
  return eligible && eligible.length ? `All eligible skin types (${eligible.map((s) => skinLabel(s).toLowerCase()).join(', ')})` : 'All eligible skin types'
}

const DAY_MS = 86_400_000
const dayFmt = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

/** "16 Oct – 30 Oct" (UTC: campaign days are UTC days in the api). */
export const dateRange = (startsAt: string, endsAt: string) => `${dayFmt(startsAt)} – ${dayFmt(endsAt)}`

/** "12 days left", "Last day", "Ended 30 Oct". */
export function timeLeft(c: Pick<Campaign, 'status' | 'ends_at'>, now: Date = new Date()): string {
  const left = new Date(c.ends_at).getTime() - now.getTime()
  if (c.status === 'ended' || left <= 0) return `Ended ${dayFmt(c.ends_at)}`
  const days = Math.ceil(left / DAY_MS)
  return days <= 1 ? 'Last day' : `${days} days left`
}

/** Click-through rate with one decimal (3.3%); null (no impressions yet) → "—". */
export function ctrText(ctr: number | null | undefined): string {
  if (ctr === null || ctr === undefined) return '—'
  return `${(Math.round(ctr * 1000) / 10).toFixed(1)}%`
}

/** Wilson 95% interval of k of n (as the api's rate intervals, retailer._wilson), to 2 dp. */
export function wilson(k: number, n: number): [number, number] | null {
  if (n <= 0 || k < 0 || k > n) return null
  const z = 1.96
  const p = k / n
  const d = 1 + (z * z) / n
  const c = (p + (z * z) / (2 * n)) / d
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d
  const r = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 100) / 100
  return [r(c - h), r(c + h)]
}

/**
 * The campaigns every Proof surface counts and lists: the ones made under the organisation in use. A person who
 * tried several seats owns each seat's campaigns (samples included); counting them all gave Home, the Campaigns
 * header and its tab three different totals. No organisation (legacy mode) or an api build without `org_id`: all.
 */
export function orgCampaigns<T extends Pick<Campaign, 'org_id' | 'run_by'>>(list: T[], orgId: string | null | undefined): T[] {
  // run_by: the retailer's campaign on this brand's product, which the brand seat reads (never "never had a campaign")
  return orgId ? list.filter((c) => c.org_id === undefined || c.org_id === orgId || Boolean(c.run_by)) : list
}

/** Of those, the ones in the workspace being viewed ('retailer' or the brand's name): what Home and Campaigns total. */
export function workspaceCampaigns<T extends Pick<Campaign, 'workspace'>>(list: T[], wsId: string | null): T[] {
  return list.filter((c) => c.workspace === wsId)
}

/** Running campaigns count against the cap (ended, paused, sample and another organisation's ones don't, as campaigns.active_count). */
export const runningCount = (cs: Pick<Campaign, 'status' | 'sample' | 'run_by'>[]) => cs.filter((c) => c.status === 'active' && !c.sample && !c.run_by).length

/** The api's workspace value for "Viewing as": 'retailer' or the brand's catalog name (null: unknown brand). */
export function workspaceId(ws: { kind: 'retailer' } | { kind: 'brand'; brand: string | null }): string | null {
  return ws.kind === 'retailer' ? 'retailer' : ws.brand
}

/** Not-eligible products in a useful order: closest to Proven first, then no clear effect, then too few. */
const TIER_RANK: Record<PromoEligibility['tier'], number> = { proven: 0, promising: 1, unclear: 2, too_few: 3 }
export function notEligibleOrder(a: PromoEligibility, b: PromoEligibility): number {
  return TIER_RANK[a.tier] - TIER_RANK[b.tier] || a.brand.localeCompare(b.brand) || a.product.localeCompare(b.product)
}

/** A promote/resume failure in words, with the api's reasons when it sent them. */
export type PromoError = { kind: 'not_eligible' | 'too_many' | 'already_running' | 'ended' | 'unavailable' | 'auth' | 'rate' | 'other'; title: string; message: string; reasons: string[] }
export function promoError(e: unknown): PromoError {
  const err = e as { status?: number; code?: string | null; message?: string; detail?: Record<string, unknown> | null } | null
  const status = err?.status
  const reasons = Array.isArray(err?.detail?.reasons) ? (err!.detail!.reasons as unknown[]).filter((r): r is string => typeof r === 'string') : []
  if (status === 422 && err?.code === 'not_eligible') return { kind: 'not_eligible', title: 'This campaign can’t run with these settings', message: err.message || 'The evidence does not cover it.', reasons }
  if (status === 429 && err?.code === 'too_many_active') return { kind: 'too_many', title: `${MAX_ACTIVE} campaigns are already running`, message: 'Pause or delete one of your running campaigns, then try again.', reasons }
  if (status === 429) return { kind: 'rate', title: 'Daily limit reached', message: err?.message || 'Too many changes today. Try again tomorrow.', reasons }
  if (status === 409 && err?.code === 'already_running') return { kind: 'already_running', title: 'This product already has a running campaign', message: 'End it or wait for its result; two at once would share shoppers, so neither result would be clean.', reasons }
  if (status === 409) return { kind: 'ended', title: 'This campaign has ended', message: 'An ended campaign can’t be resumed. Create a new one for the same product.', reasons }
  if (status === 503) return { kind: 'unavailable', title: 'The evidence can’t be read right now', message: 'Eligibility is checked against the evidence on every change, so nothing was changed. Try again in a minute.', reasons }
  // Promoting needs an analyst (or admin) membership in the retailer or the product's brand organisation.
  if (status === 403 && err?.code === 'not_a_member') return { kind: 'auth', title: 'Your organisation can’t promote this', message: err.message || 'Creating a campaign needs an analyst or admin membership in the retailer or in the brand that owns the product. Switch organisation from the account menu.', reasons }
  if (status === 403 && err?.message && err.message !== 'Forbidden') return { kind: 'auth', title: 'Not allowed', message: err.message, reasons }
  if (status === 401 || status === 403) return { kind: 'auth', title: 'Not signed in', message: 'Promoting needs a guest sign-in, which did not work. Reload the page and try again.', reasons }
  if (typeof status === 'number') return { kind: 'other', title: 'That didn’t work', message: err?.message || 'The api refused the change. Try again.', reasons }
  return { kind: 'other', title: 'Couldn’t reach Willow', message: 'Check the connection and try again. Nothing was changed.', reasons }
}

/** The card a shopper would see for this product (the evidence line the api serves, word for word). */
export function previewItem(e: Pick<PromoEligibility, 'product_id' | 'product' | 'brand' | 'evidence'>, extra?: { image_url?: string | null; category?: string | null }): Omit<SponsoredItem, 'campaign_id' | 'matched'> & { matched: SponsoredItem['matched'] } {
  return {
    product_id: e.product_id,
    product: e.product,
    brand: e.brand,
    image_url: extra?.image_url ?? null,
    category: extra?.category ?? '',
    evidence: e.evidence,
    cohort_label: COHORT_LABEL,
    label: 'Sponsored',
    matched: { goals: [], skin_type: null },
    disclosure: DISCLOSURE,
  }
}

/**
 * "Why am I seeing this?" for an example shopper this campaign would reach: the first targeted goal and the first
 * targeted (or eligible) skin type. A real shopper sees their own goals that overlap.
 */
export function exampleWhy(goals: string[], skinTypes: string[], eligibleSkins: string[]) {
  const skin = (skinTypes[0] ?? eligibleSkins[0] ?? null) as SponsoredItem['matched']['skin_type']
  return whyLines({ matched: { goals: goals.slice(0, 1), skin_type: skin }, disclosure: DISCLOSURE }, goalLabel)
}

/** Daily bars: each day's share of the busiest day (0-1), for the sparkline. */
export function barHeights(values: number[]): number[] {
  const max = Math.max(0, ...values)
  return values.map((v) => (max ? v / max : 0))
}

/** "Dark spots, Lines · Oily, Combination"; no skin types = every skin type the evidence covers. */
export function audienceText(goals: string[], skinTypes: string[]): string {
  return `${goals.map(goalLabel).join(', ')} · ${skinTypes.length ? skinTypes.map(skinLabel).join(', ') : 'all eligible skin types'}`
}

/**
 * The create panel's target from the URL: `?new=<product_id>` (the product page's Promote), `?new=1` (blank), or
 * the older `?product=<id>`.
 */
export function createTarget(newParam: string | null, productParam: string | null): { open: boolean; product: string | null } {
  const fromNew = newParam && newParam !== '1' ? newParam : null
  return { open: Boolean(newParam || productParam), product: fromNew ?? (productParam || null) }
}

/**
 * Why this workspace can't promote a product, in words ([] = it can): the api's reasons when it isn't Proven,
 * the brand rule when it's another brand's, or "not in the catalog" when eligibility doesn't know it.
 */
export function blockedReasons(p: Pick<PromoEligibility, 'eligible' | 'brand' | 'reasons'> | undefined, brand: string | null): string[] {
  if (!p) return ['This product isn’t in the catalog.']
  if (!p.eligible) return p.reasons.length ? p.reasons : ['It isn’t Proven yet.']
  if (brand !== null && p.brand !== brand) return [`A brand workspace promotes its own products; this one is ${p.brand}’s.`]
  return []
}

/**
 * Matching profiles in the cohort, from the skin type × goal people counts: at least the largest single goal
 * (summed over the chosen skin types, which don't overlap), at most every goal added up (people with two goals
 * count twice), capped by the people with those skin types. Suppressed groups (null) add nothing. null: no data.
 */
export function reachRange(cells: { skin: string; goal: string; users: number | null }[], goals: string[], skins: string[], skinTotals?: { id: string; users: number | null }[]): { lo: number; hi: number } | null {
  if (!goals.length || !skins.length) return null
  const per = goals.map((g) => cells.filter((c) => c.goal === g && skins.includes(c.skin)).reduce((sum, c) => sum + (c.users ?? 0), 0))
  const lo = Math.max(...per)
  let hi = per.reduce((a, b) => a + b, 0)
  const cap = skinTotals?.filter((s) => skins.includes(s.id)).reduce((sum, s) => sum + (s.users ?? 0), 0)
  if (cap) hi = Math.min(hi, Math.max(cap, lo))
  return hi ? { lo, hi } : null
}

/** A campaign's reach in people (older api builds sent impressions only: null). */
export const reachOf = (c: Pick<Campaign, 'stats'>): number | null => c.stats.reach ?? null

/** Totals for the page's one-line answer: running campaigns, people reached (each campaign's unique people, summed: a person two campaigns reached counts in both), impressions, and each measured holdout lift. */
export function campaignSummary(cs: Pick<Campaign, 'status' | 'stats'>[]): { active: number; reach: number | null; impressions: number; lifts: number[] } {
  const reaches = cs.map(reachOf)
  return {
    active: cs.filter((c) => c.status === 'active').length,
    reach: reaches.every((r) => r !== null) ? reaches.reduce((sum: number, r) => sum + (r ?? 0), 0) : null,
    impressions: cs.reduce((sum, c) => sum + c.stats.impressions, 0),
    lifts: cs.flatMap((c) => (c.stats.incrementality ? [c.stats.incrementality.lift] : [])),
  }
}

/** A holdout lift for the answer line: "6 pts" + "above" / "below" / "level with" (the page bolds the figure). */
export function liftWords(lift: number): { figure: string; dir: 'above' | 'below' | 'level with' } {
  const p = Math.round(lift * 100)
  return { figure: p > 0 ? `+${p} pts` : p < 0 ? `${-p} pts` : '', dir: p > 0 ? 'above' : p < 0 ? 'below' : 'level with' }
}

/** The planned length ("14 days"), or how long it ran when it was ended early ("ended early after 1 day of 14"). */
export function durationText(c: Pick<Campaign, 'days' | 'starts_at' | 'ends_at' | 'status'>): string {
  const planned = c.days ?? null
  const start = c.starts_at ? Date.parse(c.starts_at) : NaN
  const end = c.ends_at ? Date.parse(c.ends_at) : NaN
  const ran = Number.isFinite(start) && Number.isFinite(end) ? Math.max(1, Math.ceil((end - start) / 86_400_000)) : null
  if (c.status === 'ended' && planned !== null && ran !== null && ran < planned) return `ended early after ${ran} ${ran === 1 ? 'day' : 'days'} of ${planned}`
  return planned !== null ? `${planned} days` : ''
}

/** "Day 3 of 14" while it runs (UTC days, as the api counts them); null before it starts or once it has ended. */
export function runDay(c: Pick<Campaign, 'status' | 'days' | 'starts_at' | 'ends_at'>, now: Date = new Date()): { day: number; of: number } | null {
  const start = Date.parse(c.starts_at)
  if (c.status === 'ended' || !Number.isFinite(start) || now.getTime() >= Date.parse(c.ends_at) || now.getTime() < start) return null
  const of = c.days ?? Math.max(1, Math.round((Date.parse(c.ends_at) - start) / DAY_MS))
  return { day: Math.min(of, Math.floor((now.getTime() - start) / DAY_MS) + 1), of }
}

/** The delivery funnel, in what the api counts: shown, clicked, added to a routine. Clicks and adds are read against impressions (each is once per person per day). */
export function funnelSteps(s: Pick<Campaign['stats'], 'impressions' | 'clicks' | 'adds'>): { id: 'impressions' | 'clicks' | 'adds'; label: string; value: number; share: number | null }[] {
  const of = s.impressions
  return [
    { id: 'impressions', label: 'Times card shown', value: s.impressions, share: of ? 1 : null },
    { id: 'clicks', label: 'Clicked through', value: s.clicks, share: of ? s.clicks / of : null },
    { id: 'adds', label: 'Added to routine', value: s.adds, share: of ? s.adds / of : null },
  ]
}

/**
 * The extra people who added the product because the campaign showed them the card: the lift times the people who could see it,
 * with the same 95% interval. It is an estimate from the holdout comparison, so null until that comparison exists.
 */
export function boostedAdds(inc: Campaign['stats']['incrementality']): { n: number; lo: number; hi: number } | null {
  if (!inc) return null
  const n = inc.exposed.n
  return { n: Math.round(inc.lift * n), lo: Math.round(inc.lift_lo * n), hi: Math.round(inc.lift_hi * n) }
}

/** Share of impressions as a short percentage ("3.3%", "<0.1%"); null → "—". */
export function shareText(v: number | null): string {
  if (v === null) return '—'
  if (v > 0 && v < 0.001) return '<0.1%'
  return `${(Math.round(v * 1000) / 10).toFixed(1)}%`
}

/** Running totals by day (shown, clicked, added), for the stream: each day holds everything counted up to its end. */
export function cumulativeDays(daily: Campaign['stats']['daily']): { day: string; values: [number, number, number] }[] {
  let a = 0
  let b = 0
  let c = 0
  return daily.map((d) => {
    a += d.impressions
    b += d.clicks
    c += d.adds
    return { day: d.day, values: [a, b, c] }
  })
}

/**
 * The page's one-sentence answer: what the campaign is doing, in words. The figures it quotes are the api's counts; the
 * verdict on the holdout comparison is only made once both groups have 10 people, and only "clear" when the lift's 95%
 * interval stays above zero.
 */
export function campaignInsight(c: Pick<Campaign, 'status' | 'stats'>): { tone: 'good' | 'neutral' | 'wait'; headline: string; detail: string } {
  const s = c.stats
  const inc = s.incrementality
  if (s.impressions === 0)
    return {
      tone: 'wait',
      headline: c.status === 'ended' ? 'It ended before anyone saw the card.' : c.status === 'paused' ? 'Paused, so no one sees the card.' : 'Waiting for the first shopper.',
      detail: c.status === 'active' ? 'The first impression lands when a matching shopper opens their Routine page.' : 'Nothing was shown, so there is nothing to measure.',
    }
  const people = s.reach ?? s.impressions
  const who = `${people.toLocaleString('en-GB')} ${people === 1 ? 'person has' : 'people have'} seen the card`
  const acts = [s.clicks ? `${s.clicks.toLocaleString('en-GB')} clicked through` : '', s.adds ? `${s.adds.toLocaleString('en-GB')} added it to their routine` : ''].filter(Boolean)
  const delivery = `${who}${acts.length ? `; ${acts.join(' and ')}` : ''}.`
  if (!inc)
    return {
      tone: 'wait',
      headline: s.adds ? 'People are adding it, but it is too early to say the card caused that.' : 'The card is being seen, and nobody has added the product yet.',
      detail: `${delivery} The real test is the holdout: it unlocks once ${HOLDOUT_MIN} people are in each group.`,
    }
  const per100 = `${Math.round(inc.exposed.rate * 100)} in 100 people who could see the card added the product, against ${Math.round(inc.holdout.rate * 100)} in 100 who could not.`
  // An ended campaign's verdict is final: past tense, and "no clear effect" instead of "too early".
  const done = c.status === 'ended'
  if (inc.lift_lo > 0) return { tone: 'good', headline: done ? 'The card made people add this product.' : 'The card is making people add this product.', detail: per100 }
  if (inc.lift_hi < 0) return { tone: 'neutral', headline: 'People who saw the card were less likely to add the product.', detail: per100 }
  return done ? { tone: 'neutral', headline: 'The card made no clear difference.', detail: `${per100} The gap is within chance.` } : { tone: 'wait', headline: 'Too early to say whether the card changes anything.', detail: `${per100} The gap could still be chance.` }
}

/** The product's own record in a sentence (before any promotion): users' share with a visible change vs non-users with the same goals. */
export function ownRecordInsight(row: { rate: number | null; base_rate: number | null; n: number | null }): string | null {
  if (row.rate === null || row.base_rate === null || row.n === null) return null
  const a = Math.round(row.rate * 100)
  const b = Math.round(row.base_rate * 100)
  return `${a} in 100 of its users had a visible change by week 8, against ${b} in 100 people with the same goals who don’t use it. The campaign promotes something that works on its own.`
}

/** The portfolio at a glance (Campaigns, P2B): the delivery funnel summed over campaigns, and the holdout results. */
export type Portfolio = {
  /** People shown the card, each once per campaign (campaignSummary's reach: the figure Home and the header give); null on an api build without it. */
  reach: number | null
  /** Times the card was shown (a person counts once a day), so it is larger than reach. */
  impressions: number
  clicks: number
  adds: number
  /** clicks / impressions; null at 0 impressions. */
  ctr: number | null
  /** adds / clicks; null at 0 clicks. */
  addRate: number | null
  /** Campaigns with a holdout result (both groups 10+). */
  measured: number
  /** Of those, the ones whose lift interval sits above zero. */
  clear: number
  /** Running campaigns still waiting for 10 per group. */
  collecting: number
  /** The largest measured lift and its product. */
  best: { product: string; lift: number; id: string } | null
}

export function portfolioOf(cs: Pick<Campaign, 'id' | 'status' | 'stats' | 'product' | 'product_id'>[]): Portfolio {
  const sum = (k: 'impressions' | 'clicks' | 'adds') => cs.reduce((s, c) => s + (c.stats[k] ?? 0), 0)
  const impressions = sum('impressions')
  const clicks = sum('clicks')
  const adds = sum('adds')
  const measured = cs.filter((c) => c.stats.incrementality)
  const top = [...measured].sort((a, b) => b.stats.incrementality!.lift - a.stats.incrementality!.lift)[0]
  return {
    reach: campaignSummary(cs).reach,
    impressions,
    clicks,
    adds,
    ctr: impressions ? clicks / impressions : null,
    addRate: clicks ? adds / clicks : null,
    measured: measured.length,
    clear: measured.filter((c) => c.stats.incrementality!.lift_lo > 0).length,
    collecting: cs.filter((c) => c.status === 'active' && !c.stats.incrementality).length,
    best: top ? { product: top.product ?? top.product_id, lift: top.stats.incrementality!.lift, id: top.id } : null,
  }
}

/**
 * What to do after a campaign's result (P2B; the campaign page used to end at the verdict): run it again when an
 * ended campaign clearly lifted adoption; end a running one whose card is clearly doing worse than its holdout;
 * look at where the product works when an ended one could not show a lift. Null while the evidence is still coming.
 */
export function nextMove(c: Pick<Campaign, 'status' | 'stats'>): { kind: 'again' | 'end' | 'evidence'; label: string; why: string } | null {
  const inc = c.stats.incrementality
  if (c.status === 'ended') {
    if (inc && inc.lift_lo > 0) return { kind: 'again', label: 'Run it again', why: 'It clearly lifted adoption; the same audience is a safe start.' }
    return { kind: 'evidence', label: 'See where it works', why: inc ? 'No clear lift this time: pick the skin types where the product works best.' : 'It ended before the holdout could be measured.' }
  }
  if (inc && inc.lift_hi < 0) return { kind: 'end', label: 'End it now', why: 'People who saw the card added it less than the holdout did.' }
  return null
}
