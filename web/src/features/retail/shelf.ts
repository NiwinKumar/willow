import type { ShelfCategory, ShelfFlag, ShelfKind, ShelfProduct } from '../../lib/api'

/**
 * Willow Proof · Shelf vs results: the pure parts (the template file, badges), so `npm test` can read them
 * without the app. Shapes and rules: api shelf.py.
 */

/** A starter CSV a retailer fills in: every measured product, facings left blank. */
export function templateCsv(categories: ShelfCategory[]): string {
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
  const rows = categories.flatMap((c) => c.products.map((p) => [p.product_id, `${p.brand} ${p.product}`, c.label, ''].map(esc).join(',')))
  return ['product_id,product,category,facings', ...rows].join('\n') + '\n'
}

export const KIND_TONE: Record<ShelfKind, 'red' | 'green' | 'amber'> = {
  taking_space: 'amber',
  under_shelved: 'green',
  stocked_unused: 'amber',
  used_understocked: 'green',
}

/** Gaps under this read as "in step" on the chart (shares are rounded to whole points, so ±1 pt is noise). */
export const IN_STEP = 0.02

export type GapRow = ShelfProduct & { flagged: boolean }

/**
 * The gap chart's rows: flagged products plus every product at least IN_STEP off its shelf (all of them when
 * `all`), sorted from "delivers more than its shelf" down to "takes more shelf than it delivers". `inStep`
 * counts the products left out; `scale` is the bar's full width in share points (never under 5 pts, so a
 * 2-point gap doesn't fill the track).
 */
export function gapRows(products: ShelfProduct[], flagged: Set<string>, all = false): { rows: GapRow[]; inStep: number; scale: number } {
  const sorted = [...products].sort((a, b) => b.gap - a.gap || a.product_id.localeCompare(b.product_id))
  const rows = sorted
    .filter((p) => all || flagged.has(p.product_id) || Math.abs(p.gap) >= IN_STEP - 1e-9)
    .map((p) => ({ ...p, flagged: flagged.has(p.product_id) }))
  const scale = Math.max(0.05, ...rows.map((r) => Math.abs(r.gap)))
  return { rows, inStep: products.length - rows.length, scale }
}

/** Flags for one category first, then the rest (the panel follows the category picked above). */
export function flagsFor(flags: ShelfFlag[], category: string): ShelfFlag[] {
  return [...flags.filter((f) => f.category === category), ...flags.filter((f) => f.category !== category)]
}
