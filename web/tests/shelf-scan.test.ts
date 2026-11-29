/** `npm test`: Snap your shelf's pure helpers (features/routine/shelfPicks.ts). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { addable, cropStyle, initialPicks, summary, toAdd, toggleSlot } from '../src/features/routine/shelfPicks.ts'
import type { ShelfItem } from '../src/lib/api.ts'

const item = (id: string | null, over: Partial<ShelfItem> = {}): ShelfItem => ({
  brand: 'B',
  product_name: 'N',
  box_2d: [100, 100, 900, 300],
  confidence: 'high',
  match: id
    ? {
        product_id: id,
        brand: 'B',
        name: id,
        category: 'serum',
        image_url: null,
        score: 0.9,
      }
    : null,
  slots: id ? ['pm'] : [],
  in_routine: false,
  ...over,
})

test('only new catalog matches can be added, each once', () => {
  const items = [item('a'), item(null), item('b', { in_routine: true }), item('a')]
  assert.deepEqual(addable(items), [true, false, false, false])
  assert.equal(summary(items), 'Found 4 packs: 1 to add, 1 already in your routine, 1 not in the catalog.')
})

test('Apply sends ticked packs with their slots, and a pack never loses its last slot', () => {
  const items = [item('a'), item('c', { slots: ['am', 'pm'] }), item(null)]
  const picks = initialPicks(items)
  assert.deepEqual(
    picks.map((p) => p.on),
    [true, true, false],
  )
  picks[0] = { ...picks[0], on: false }
  picks[1] = { ...picks[1], slots: toggleSlot(picks[1].slots, 'pm') }
  assert.deepEqual(toAdd(items, picks), [{ product_id: 'c', slots: ['am'] }])
  assert.deepEqual(toggleSlot(['am'], 'am'), ['am'])
  assert.deepEqual(toggleSlot(['pm'], 'am'), ['am', 'pm'])
})

test('a crop fills the frame with the box', () => {
  assert.deepEqual(cropStyle([0, 0, 1000, 1000]), {
    backgroundSize: '100% 100%',
    backgroundPosition: '0.00% 0.00%',
  })
  // a box in the right half, full height: twice as wide as the frame, pushed to the right edge
  assert.deepEqual(cropStyle([0, 500, 1000, 1000], 0), {
    backgroundSize: '200% 100%',
    backgroundPosition: '100.00% 0.00%',
  })
})
