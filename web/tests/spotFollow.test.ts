/** `npm test`: one mark followed across check-ins: lined up by the marks around it, and drawn turned to match. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { SpotCheckInView } from '../src/lib/api.ts'
import { alignPlace, closeUp, episode, followSpot, pxPerMm, whileThere } from '../src/lib/spotFollow.ts'

type P = [number, number]
// a flat "face": a landmark grid; 168 and 2 (nose bridge and base) 500 px apart, so 10 px/mm
const grid: P[] = []
for (let i = 0; i < 200; i++) grid.push([(i % 20) * 50, Math.floor(i / 20) * 50])
grid[168] = [500, 0]
grid[2] = [500, 500]
const spots: P[] = [[300, 200], [340, 260], [420, 180], [250, 300], [390, 330], [470, 270]]

/** A photo: landmarks moved by `move`; marks moved the same way, plus `off` (what the landmarks miss). */
function photo(move: (p: P) => P, marks: P[] = spots, off: P = [0, 0]): SpotCheckInView {
  return {
    view: 'front',
    photo: { url: 'u', width: 1200, height: 1600 },
    rois: [],
    landmarks: grid.map(move),
    marks: marks.map((p) => {
      const [x, y] = move(p)
      return { kind: 'blemish' as const, x: x + off[0], y: y + off[1], r: 8, zone: 'forehead' }
    }),
    blemishes: marks.length,
    dark_spots: 0,
  }
}
const same = (p: P): P => p

test('the marks around a spot correct where the landmarks put it', () => {
  const a = photo(same)
  assert.equal(pxPerMm(a), 10)
  const b = photo(same, spots, [45, -30]) // 5.4 mm off the landmarks, as a turned head leaves it
  const got = alignPlace(a, b, 300, 200)!
  assert.ok(Math.hypot(got.x - 345, got.y - 170) < 1)
})

test('a spot is followed to its own mark, and a check-in without it says so', () => {
  const a = photo(same)
  const b = photo(same, spots, [45, -30])
  const gone = photo(same, spots.slice(1), [45, -30])
  const got = followSpot([a, gone, b], 0, 302, 201)
  assert.deepEqual([got[0]!.x, got[0]!.y], [300, 200]) // snapped to the picked mark
  assert.equal(got[1]!.mark, null)
  assert.ok(Math.hypot(got[1]!.x - 345, got[1]!.y - 170) < 1) // still the right place
  assert.deepEqual([got[2]!.mark!.x, got[2]!.mark!.y], [345, 170])
  assert.equal(followSpot([a, { ...b, landmarks: null }], 0, 300, 200)[1], null)
})

test('a close-up is turned and sized like the photo the spot was picked on', () => {
  const a = photo(same)
  const turn = ([x, y]: P): P => [1.25 * (Math.cos(0.2) * x - Math.sin(0.2) * y) + 40, 1.25 * (Math.sin(0.2) * x + Math.cos(0.2) * y)]
  const b = photo(turn)
  const [x, y] = turn([300, 200])
  const c = closeUp(a, { x: 300, y: 200 }, b, { x, y })
  assert.ok(Math.abs(c.scale - 1.25) < 1e-6)
  assert.match(c.transform, /^scale\(0\.(8|79999)\d*\) rotate\(-11\.459/)
  assert.deepEqual(c.box, { x: -130, y: -130, w: 260, h: 260 }) // 26 mm of skin
})

test('a spot ends after two misses in a row; a mark found there later is not taken to be it', () => {
  //            0     1     2     3      4     5     6      7      8     9
  const seen = [false, true, true, false, true, true, false, false, true, true]
  assert.deepEqual(episode(seen, 1), { first: 1, last: 5, gone: true })
  assert.deepEqual(episode(seen, 5), { first: 1, last: 5, gone: true })
  assert.deepEqual(episode(seen, 9), { first: 8, last: 9, gone: false })
  assert.deepEqual(episode([true, false], 0), { first: 0, last: 0, gone: false }) // one miss is not gone
  assert.deepEqual(episode([true, null, null, true], 0), { first: 0, last: 3, gone: false }) // unknown is not a miss
})

test('what was recorded while a spot was there, and nothing more', () => {
  const sessions = [
    { id: 'a', changes: { words: ['work stress'], other: null, nothing: false } },
    { id: 'b', changes: { words: ['work stress', 'travelled'], other: null, nothing: false }, note: 'new pillowcase' },
    { id: 'z', changes: { words: ['had a period'], other: null, nothing: false } },
  ]
  const products = [{ name: 'Serum', started_at: '2026-10-05', ended_at: null }, { name: 'Old', started_at: '2026-09-01', ended_at: null }]
  assert.deepEqual(whileThere(sessions, products, ['a', 'b'], '2026-10-01', '2026-10-20'), ['You noted: work stress (2 check-ins), travelled (1 check-in).', 'Your notes: “new pillowcase”', 'Started: Serum.'])
  assert.deepEqual(whileThere([{ id: 'a' }], [], ['a'], '2026-10-01', '2026-10-20'), ['No lifestyle changes or notes were recorded.', 'No products were started or stopped.'])
})
