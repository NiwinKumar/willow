/**
 * Snap your shelf, the pure parts (tests/shelf-scan.test.ts): which packs start ticked, what Apply adds, and how a
 * pack's box on the photo becomes a cropped thumbnail. The api reads the photo (shelf_scan.py); nothing here guesses.
 */
import type { ShelfItem } from '../../lib/api'

export type Slot = 'am' | 'pm'
/** Per pack (by its index in the answer): ticked or not, and the slots it will be added with. */
export type Pick = { on: boolean; slots: Slot[] }

/** A pack can be added only when it matched a catalog product that is not in the routine yet (and not twice). */
export function addable(items: ShelfItem[]): boolean[] {
  const seen = new Set<string>()
  return items.map((it) => {
    const id = it.match?.product_id
    if (!id || it.in_routine || seen.has(id)) return false
    seen.add(id)
    return true
  })
}

/** Every addable pack starts ticked with the api's suggested slots (code rules); the rest start off. */
export function initialPicks(items: ShelfItem[]): Pick[] {
  const can = addable(items)
  return items.map((it, i) => ({
    on: can[i],
    slots: it.slots.length ? [...it.slots] : ['pm'],
  }))
}

/** What Apply sends to POST /v1/routine: ticked, addable packs with at least one slot. */
export function toAdd(items: ShelfItem[], picks: Pick[]): { product_id: string; slots: Slot[] }[] {
  const can = addable(items)
  return items.flatMap((it, i) =>
    can[i] && picks[i]?.on && picks[i].slots.length && it.match ? [{ product_id: it.match.product_id, slots: picks[i].slots }] : [],
  )
}

/** Toggle one slot, never leaving none (a product with no slot would never show in the routine). */
export function toggleSlot(slots: Slot[], slot: Slot): Slot[] {
  const next = slots.includes(slot) ? slots.filter((s) => s !== slot) : [...slots, slot]
  return next.length ? (['am', 'pm'] as Slot[]).filter((s) => next.includes(s)) : slots
}

/**
 * CSS for a square thumbnail showing just the pack: the photo as a background, sized and offset so the box fills
 * the frame (box_2d is [ymin, xmin, ymax, xmax] in 0-1000; a little margin keeps the label's edges).
 */
export function cropStyle(box: ShelfItem['box_2d'], margin = 30): { backgroundSize: string; backgroundPosition: string } {
  const [y0, x0, y1, x1] = box.map((v) => Math.min(1000, Math.max(0, v)))
  const top = Math.max(0, y0 - margin)
  const left = Math.max(0, x0 - margin)
  const h = Math.max(1, Math.min(1000, y1 + margin) - top)
  const w = Math.max(1, Math.min(1000, x1 + margin) - left)
  const pos = (start: number, size: number) => (size >= 1000 ? 0 : (start / (1000 - size)) * 100)
  return {
    backgroundSize: `${(1000 / w) * 100}% ${(1000 / h) * 100}%`,
    backgroundPosition: `${pos(left, w).toFixed(2)}% ${pos(top, h).toFixed(2)}%`,
  }
}

/** The confirm list's one-line summary: how many are ready, already in, or not in the catalog. */
export function summary(items: ShelfItem[]): string {
  const can = addable(items).filter(Boolean).length
  const owned = items.filter((it) => it.in_routine).length
  const missing = items.filter((it) => !it.match).length
  const parts = [`${can} to add`]
  if (owned) parts.push(`${owned} already in your routine`)
  if (missing) parts.push(`${missing} not in the catalog`)
  return `Found ${items.length} ${items.length === 1 ? 'pack' : 'packs'}: ${parts.join(', ')}.`
}
