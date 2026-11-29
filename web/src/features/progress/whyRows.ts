import type { WhyChanged, WhyTrialOffer } from '../../lib/api'

type Tested = NonNullable<WhyChanged['tested']>[number]

/** Supported: the ember ◆; passed alone but not once corrected: a half ring; no link: a ring; not enough data: dotted. */
const GLYPH: Record<Tested['outcome'], string> = { supported: '◆', not_significant: '◐', no_link: '○', not_enough_data: '◌' }

/**
 * The tested explanations that did not pass, in the api's order (a product this reading improved after first, then
 * the closest calls), each with its glyph; the supported ones are listed above them in full. `trial`: the api's
 * split-face offer, kept only on a product the person started (the api decides eligibility). Pure, for `npm test`.
 */
export function otherTested(why: WhyChanged): { text: string; glyph: string; strong: boolean; trial: WhyTrialOffer | null }[] {
  return (why.tested ?? [])
    .filter((t) => t.outcome !== 'supported')
    .map((t) => ({ text: t.text, glyph: t.improved_since ? '◆' : GLYPH[t.outcome], strong: t.improved_since, trial: t.kind === 'product_started' && t.trial ? t.trial : null }))
}

/** Where "Test it with a split-face trial" goes: the start page with the check-in and reading it came from (the api
 * reads the reason back from the check-in), or, in demo mode (no account to start one), Mei's read-only plan for
 * the same check-in and reading. */
export function trialHref(offer: WhyTrialOffer, sessionId: string, demo: boolean): string {
  if (demo) return `/trial/demo?${new URLSearchParams({ why: sessionId, metric: offer.metric_id })}`
  const q = new URLSearchParams({ entry: offer.entry_id, why: sessionId, metric: offer.metric_id })
  return `/trial/new?${q}`
}
