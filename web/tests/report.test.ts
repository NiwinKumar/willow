/** `npm test`: the check-in report's model (features/progress/report): verdicts held over check-ins, back in range, against the check-in before. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Session } from '../src/data/types.ts'
import { changedLine, checkinReport, heldLine } from '../src/features/progress/report.ts'

const metric = (id: string, value: number | null, delta: number | null, verdict: string, mdc95: number | null = null) => ({
  id, group: 'x', label: id, value, unit: 'count', confidence: 'high', within_session_sd: null, mdc95, delta, verdict, direction: 'lower_better',
})
const at = (day: number, metrics: unknown[], over: Record<string, unknown> = {}) =>
  ({
    id: `d${day}`, site: 'face_full', capture_mode: 'uncalibrated', status: 'done', is_baseline: false, created_at: `2026-10-${String(day).padStart(2, '0')}T09:00:00Z`,
    result: { quality: { passed: true }, metrics, frames_used: 3 }, ...over,
  }) as unknown as Session

// blemishes: baseline 56 (band 12), then 50 (inside), 40 (beyond, fewer), 30 (beyond, fewer); redness steady, then back
const base = at(1, [metric('blemishes', 56, null, 'no_baseline', 12), metric('redness', 15, null, 'no_baseline', 2)], { is_baseline: true })
const s2 = at(8, [metric('blemishes', 50, -6, 'within_noise'), metric('redness', 19, 4, 'real_change')])
const s3 = at(15, [metric('blemishes', 40, -16, 'real_change'), metric('redness', 15.5, 0.5, 'within_noise')])
const s4 = at(22, [metric('blemishes', 30, -26, 'real_change'), metric('redness', 15.2, 0.2, 'within_noise')])
const all = [s4, base, s2, s3] // any order: the report sorts by time

test('a change held over check-ins counts them, without the baseline', () => {
  const r = checkinReport(s4, all, base)
  assert.equal(r.checkins, 4)
  assert.equal(r.previous?.id, 'd15')
  const blem = r.changed.find((x) => x.id === 'blemishes')!
  assert.equal(blem.way, 'improved')
  assert.equal(blem.streak, 2)
  assert.equal(blem.sinceLast, 'same') // 40 → 30 is inside the band of 12
  assert.deepEqual(blem.trend, [56, 50, 40, 30])
  assert.equal(changedLine(blem), 'Fewer blemishes than at your start, beyond your normal range.')
  assert.equal(heldLine(blem, '15 Oct'), 'Held for 2 check-ins in a row; a small step from 15 Oct.')
})

test('a reading back inside the range after being beyond it is told apart from steady ones', () => {
  const r = checkinReport(s3, all, base)
  assert.deepEqual(r.back.map((x) => x.id), ['redness'])
  assert.equal(r.steady.length, 0)
  const blem = r.changed[0]
  assert.equal(blem.streak, 1)
  assert.equal(heldLine(blem, '8 Oct'), 'First time beyond your range: a small step from 8 Oct.')
})

test('against the check-in before, a move beyond the normal range has a direction', () => {
  const r = checkinReport(s3, all, base)
  const red = r.back[0]
  assert.equal(red.sinceLast, 'moved') // 19 → 15.5 is beyond the band of 2
  assert.equal(red.lastWay, 'improved')
})

test('the baseline has nothing before it and no changes', () => {
  const r = checkinReport(base, all, base)
  assert.equal(r.previous, null)
  assert.equal(r.changed.length, 0)
  assert.equal(r.checkins, 1)
})
