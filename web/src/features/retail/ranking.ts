/**
 * How Proof's headline lists ("Strongest in the catalog", the spotlight, "Strongest products") rank products.
 * A finals judge read "100% vs 46%" at n=32 at the top of the catalog, above products measured in hundreds: a raw
 * rate rewards the smallest groups, where 100% is easy. Two rules (display only; the api's figures are unchanged):
 *
 *  1. A headline list shows only products measured in at least HEADLINE_MIN_N people.
 *  2. The order uses each rate shrunk toward its category's mean (empirical Bayes: a beta prior fitted to the
 *     category's rates by the method of moments), so a small group's extreme rate counts for less than a large
 *     group's. The row still shows the raw rate with its n, as before.
 */

/** The quiet note under a headline list's header, and its tooltip: the list is ranked by shrunk rates, the rows show raw gaps. */
export const RANK_NOTE = 'Ranked after adjusting for sample size'
export const RANK_NOTE_TITLE = 'Products measured in fewer people are pulled toward their category’s average, so a small group’s gap counts for less; the gaps shown are the raw figures, so the order can differ slightly.'

/** People a product needs at week 8 before it can lead a headline list. */
export const HEADLINE_MIN_N = 50

/**
 * Prior strength, in people. FALLBACK when a category is too small to fit one. KAPPA_MIN is a floor: simulated
 * categories spread so widely that the fitted prior is weak, and a 100% of 32 still led; a prior worth at least 30
 * people (the size Proof already asks of a comparison word) keeps it from leading on group size alone.
 */
const FALLBACK_KAPPA = 30
const KAPPA_MIN = 30
const KAPPA_MAX = 500

type Rated = { rate: number | null; n: number | null; category?: string | null }

/** Beta prior (mean, strength in people) fitted to rates by the method of moments, net of binomial noise. */
export function betaPrior(rows: Rated[]): { mean: number; kappa: number } | null {
  const ok = rows.filter((r): r is Rated & { rate: number; n: number } => r.rate !== null && r.n !== null && r.n > 0)
  if (!ok.length) return null
  const people = ok.reduce((s, r) => s + r.n, 0)
  const mean = ok.reduce((s, r) => s + r.rate * r.n, 0) / people
  const spread = mean * (1 - mean)
  if (ok.length < 3 || spread <= 0) return { mean, kappa: FALLBACK_KAPPA }
  const avg = ok.reduce((s, r) => s + r.rate, 0) / ok.length
  const observed = ok.reduce((s, r) => s + (r.rate - avg) ** 2, 0) / (ok.length - 1)
  // what binomial sampling alone would spread the rates by, at these group sizes
  const noise = spread * (ok.reduce((s, r) => s + 1 / r.n, 0) / ok.length)
  const between = observed - noise
  if (between <= 0) return { mean, kappa: KAPPA_MAX }
  return { mean, kappa: Math.min(KAPPA_MAX, Math.max(KAPPA_MIN, spread / between - 1)) }
}

/** Each product's rate shrunk toward its category's prior (the whole list's when the category has one product). */
export function shrunkRates<R extends Rated & { product_id: string }>(rows: R[]): Map<string, number> {
  const all = betaPrior(rows)
  const byCat = new Map<string, R[]>()
  for (const r of rows) byCat.set(r.category ?? '', [...(byCat.get(r.category ?? '') ?? []), r])
  const out = new Map<string, number>()
  for (const group of byCat.values()) {
    const prior = (group.length >= 3 ? betaPrior(group) : null) ?? all
    for (const r of group) {
      if (r.rate === null || r.n === null || !prior) continue
      out.set(r.product_id, (r.rate * r.n + prior.mean * prior.kappa) / (r.n + prior.kappa))
    }
  }
  return out
}

/**
 * The ranking key: the lift with the rate replaced by its shrunk rate (lift − rate + shrunk), so a product's own
 * comparison group still counts. Rows without a lift sort last.
 */
export function rankKey<R extends Rated & { product_id: string; lift: number | null }>(rows: R[]): (r: R) => number {
  const shrunk = shrunkRates(rows)
  return (r) => (r.lift === null || r.rate === null ? -Infinity : r.lift - r.rate + (shrunk.get(r.product_id) ?? r.rate))
}

/** Measured in enough people to lead a headline list. */
export const headlineReady = (r: { n: number | null }, minN = HEADLINE_MIN_N) => (r.n ?? 0) >= minN
