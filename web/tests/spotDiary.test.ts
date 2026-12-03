/** `npm test`: the spot diary week by week: which weeks show, areas, crops and counts. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { SpotCheckIn, SpotCheckInView } from '../src/lib/api.ts'
import { areaBox, areasOf, countLine, shownWeeks, viewsOf } from '../src/lib/spotDiary.ts'

const square = (x: number, y: number, s: number): [number, number][] => [
  [x, y],
  [x + s, y],
  [x + s, y + s],
  [x, y + s],
]
const view = (v: SpotCheckInView['view'], rois: SpotCheckInView['rois']): SpotCheckInView => ({
  view: v,
  photo: { url: 'u', width: 1000, height: 1200 },
  rois,
  marks: [],
  blemishes: 3,
  dark_spots: 1,
})
const week = (id: string, views: SpotCheckInView[]): SpotCheckIn => ({
  id,
  created_at: `2026-11-${id.padStart(2, '0')}T10:00:00Z`,
  complete: true,
  blemishes: 10,
  dark_spots: 4,
  by_zone: { right_cheek: { blemishes: 6, dark_spots: 2 }, forehead: { blemishes: 4 } },
  views,
})

test('the picker shows the last five check-ins, or all of them', () => {
  const weeks = Array.from({ length: 8 }, (_, i) => week(String(i + 1), []))
  assert.deepEqual(shownWeeks(weeks, false).map((w) => w.id), ['4', '5', '6', '7', '8'])
  assert.equal(shownWeeks(weeks, true).length, 8)
})

test('views in toggle order, and areas without the under-eye patches', () => {
  const w = week('1', [view('right', []), view('front', [{ name: 'left_under_eye', polygon: square(0, 0, 10) }, { name: 'forehead', polygon: square(0, 0, 10) }])])
  assert.deepEqual(viewsOf(w), ['front', 'right'])
  assert.deepEqual(areasOf(w.views[1]), ['forehead'])
})

test('an area crop is a square around its outline with a margin, kept inside the photo', () => {
  const v = view('right', [{ name: 'right_cheek', polygon: square(400, 500, 200) }])
  const b = areaBox(v, 'right_cheek')!
  assert.equal(b.w, b.h)
  assert.ok(b.x <= 400 && b.y <= 500 && b.x + b.w >= 600 && b.y + b.h >= 700)
  const edge = areaBox(view('right', [{ name: 'right_cheek', polygon: square(0, 0, 300) }]), 'right_cheek')!
  assert.ok(edge.x >= 0 && edge.y >= 0)
  assert.equal(areaBox(v, 'chin'), null)
})

test('count words', () => {
  assert.equal(countLine(1, 0), '1 blemish · 0 dark spots')
  assert.equal(countLine(53, null), '53 blemishes')
})

test('a place is carried to another photo through the face landmarks around it', async () => {
  const { carry, markNear, boxAround } = await import('../src/lib/spotDiary.ts')
  // the same face, next week: 1.25x closer, shifted, and turned a little (a rotation)
  const from: [number, number][] = []
  for (let gx = 0; gx < 6; gx++) for (let gy = 0; gy < 6; gy++) from.push([200 + gx * 60, 200 + gy * 60])
  const a = 0.1
  const move = ([x, y]: [number, number]): [number, number] => [1.25 * (Math.cos(a) * x - Math.sin(a) * y) + 40, 1.25 * (Math.sin(a) * x + Math.cos(a) * y) - 30]
  const to = from.map(move)
  const got = carry(from, to, 333, 287)!
  const want = move([333, 287])
  assert.ok(Math.hypot(got.x - want[0], got.y - want[1]) < 0.01)
  assert.equal(carry(from, null, 1, 1), null)
  const v = view('front', [])
  v.marks = [{ kind: 'blemish', x: want[0] + 3, y: want[1], r: 4, zone: 'forehead' }]
  assert.equal(markNear(v, got.x, got.y, 10)?.kind, 'blemish')
  assert.equal(markNear(v, got.x + 40, got.y, 10), null)
  const b = boxAround(v, 5, 5, 100)
  assert.deepEqual([b.x, b.y], [0, 0]) // kept inside the photo
})
