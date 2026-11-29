/** `npm test`: torch and room-light close-ups are separate series (features/progress/model.ts). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { chartable, currentBaseline, lightOf } from '../src/features/progress/lights.ts'
import type { Session } from '../src/data/types.ts'

const s = (id: string, light?: 'torch' | 'room', is_baseline = false) =>
  ({ id, site: 'cheek_macro', capture_mode: 'uncalibrated', light, status: 'done', measured: true, is_baseline, result: { quality: { passed: true }, metrics: [] } }) as unknown as Session

const all = [s('room1', undefined, true), s('t1', 'torch', true), s('t2', 'torch'), s('room2', 'room')]

test('a session without a light is room light', () => {
  assert.equal(lightOf(all[0]), 'room')
  assert.equal(lightOf(all[1]), 'torch')
})

test('chartable keeps torch and room close-ups apart', () => {
  assert.deepEqual(chartable(all, 'uncalibrated').map((x) => x.id), ['room1', 'room2'])
  assert.deepEqual(chartable(all, 'uncalibrated', 'torch').map((x) => x.id), ['t1', 't2'])
})

test('each light has its own baseline', () => {
  assert.equal(currentBaseline(all, 'uncalibrated')?.id, 'room1')
  assert.equal(currentBaseline(all, 'uncalibrated', 'torch')?.id, 't1')
  assert.equal(currentBaseline([s('t1', 'torch', true)], 'uncalibrated'), null)
})
