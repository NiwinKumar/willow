/** `npm test`: the evidence view's logic: which marks to draw for a reading, and its verdict line (features/progress/evidence). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Session } from '../src/data/types.ts'
import { evidenceLine, evidenceMarks, evidenceReadings, evidenceRef } from '../src/features/progress/evidence.ts'

const metric = (id: string, value: number | null, delta: number | null, verdict: string, mdc95: number | null = null, extras?: Record<string, unknown>) => ({
  id, group: 'x', label: id, value, unit: 'count', confidence: 'high', within_session_sd: null, mdc95, delta, verdict, direction: 'lower_better', ...(extras ? { extras } : {}),
})
const cand = (id: string, kind: string, view?: number, bbox = [1, 1, 5, 5]) => ({ id, kind, bbox, features: view === undefined ? {} : { view } })
const mark = (x: number, y: number, view = 'front') => ({ view, frame_index: 0, x, y, r: 4, zone: 'forehead' })
const poly = [[0, 0], [10, 0], [10, 10]]

const session = (over: Record<string, unknown>, metrics: unknown[], extra: Record<string, unknown> = {}) =>
  ({ site: 'face_full', is_baseline: false, label_details: {}, result: { metrics, candidates: [], rois: [], frames_used: 3, ...extra }, ...over }) as unknown as Session

const baseline = session({ id: 'b', is_baseline: true }, [metric('blemishes', 56, null, 'no_baseline', 12)])
const current = session(
  { id: 'c', baseline_ref: { session_id: 'b', frames: 3, has_noise_band: true } },
  [metric('blemishes', 30, -26, 'real_change'), metric('glow', 5, 0, 'within_noise'), metric('tone_ita', 40, 1, 'within_noise'), metric('redness', null, null, 'low_quality')],
  {
    candidates: [cand('a', 'blemish'), cand('b', 'blemish'), cand('c', 'spot'), cand('d', 'blemish'), cand('e', 'blemish', 2)],
    rois: [{ name: 'right_cheek', polygon: poly }],
  },
)
// one blemish is labelled a hair: its ring is hidden
;(current as unknown as { label_details: unknown }).label_details = { d: { label: 'hair_or_artifact', confidence: 'high' } }

// engine 0.4.4+: every counted mark on blemishes / pigment_spots extras.marks; candidates are capped and may hold no spots
const withMarks = (blem: unknown[] | undefined, spots: unknown[] | undefined, candidates: unknown[] = [], over: Record<string, unknown> = {}) =>
  session(over, [metric('blemishes', 3, -1, 'within_noise', null, blem && { marks: blem }), metric('pigment_spots', 1.2, 0, 'within_noise', null, spots && { marks: spots })], {
    candidates,
    rois: [{ name: 'right_cheek', polygon: poly }],
  })

test('marks (old engine, no extras.marks on either side): rings on the visible front-view candidates of that kind', () => {
  const [m] = evidenceMarks(current, current, 'blemishes')
  assert.equal(m.kind, 'rings')
  assert.equal(m.kind === 'rings' && m.from, 'candidates')
  assert.deepEqual(m.kind === 'rings' && m.rings.map((r) => [r.x, r.y]), [[3.5, 3.5], [3.5, 3.5]]) // a, b: not the spot, the hair or the cheek one
  const [p] = evidenceMarks(current, current, 'pigment_spots')
  assert.equal(p.kind === 'rings' && p.rings.length, 1)
})

test("marks: the engine's own marks are drawn, not the capped candidates; front photo only", () => {
  const s = withMarks([mark(10, 10), mark(20, 20), mark(5, 5, 'right')], [mark(30, 30)], [cand('a', 'blemish')])
  const [a, b] = evidenceMarks(s, s, 'blemishes')
  assert.equal(a.kind === 'rings' && a.from, 'marks')
  assert.deepEqual(a.kind === 'rings' && a.rings.map((r) => [r.x, r.y]), [[10, 10], [20, 20]])
  assert.deepEqual(b, a)
  const [p] = evidenceMarks(s, s, 'pigment_spots')
  assert.deepEqual(p.kind === 'rings' && p.rings.map((r) => [r.x, r.y]), [[30, 30]])
})

test('marks: a mark inside a candidate Gemini labelled a mole is never drawn; a hair-labelled one stays (as the spot diary)', () => {
  const s = withMarks([mark(10, 10), mark(50, 50), mark(80, 80)], [], [cand('m', 'blemish', 0, [45, 45, 10, 10]), cand('h', 'blemish', 0, [75, 75, 10, 10])], {
    label_details: { m: { label: 'mole', confidence: 'high' }, h: { label: 'hair_or_artifact', confidence: 'high' } },
  })
  const [a] = evidenceMarks(s, s, 'blemishes')
  assert.deepEqual(a.kind === 'rings' && a.rings.map((r) => [r.x, r.y]), [[10, 10], [80, 80]])
})

test('marks: one side without a marks list (older engine) or without rings: the outlined area on both photos', () => {
  const fresh = withMarks([mark(10, 10)], [mark(30, 30)])
  const old = withMarks(undefined, undefined, [cand('a', 'blemish')]) // a blemish candidate, no spot candidate
  const [a, b] = evidenceMarks(old, fresh, 'pigment_spots')
  assert.equal(a.kind, 'areas')
  assert.equal(b.kind, 'areas')
  // rings on both but meaning different things (candidates vs counted marks): areas too
  const [c, d] = evidenceMarks(old, fresh, 'blemishes')
  assert.deepEqual([c.kind, d.kind], ['areas', 'areas'])
})

test('marks: an area metric gets the regions it is read on; no outline means the whole photo; no rings falls to areas', () => {
  const [a] = evidenceMarks(current, current, 'tone_ita')
  assert.equal(a.kind, 'areas')
  assert.equal(a.kind === 'areas' && a.regions[0].name, 'Right cheek')
  assert.equal(evidenceMarks(current, current, 'glow')[0].kind, 'areas')
  const bare = session({}, [metric('glow', 5, 0, 'within_noise')])
  assert.deepEqual(evidenceMarks(bare, bare, 'glow')[0], { kind: 'whole' })
  const none = session({}, [metric('blemishes', 0, 0, 'within_noise')], { rois: [{ name: 'right_cheek', polygon: poly }] })
  assert.equal(evidenceMarks(none, none, 'blemishes')[0].kind, 'areas')
})

test('reference: counts compare with the check-in taken the same way (counts_ref) as the metric sheet does; other readings with the baseline', () => {
  const same = session({ id: 'w', capture_mode: 'face', light: 'room' }, [])
  const later = session({ id: 'l', capture_mode: 'face', light: 'room', baseline_ref: { session_id: 'b', frames: 3, has_noise_band: true }, counts_ref: { session_id: 'w' } }, [])
  const all = [baseline, same, later]
  assert.equal(evidenceRef('blemishes', later, all)?.id, 'w')
  assert.equal(evidenceRef('pigment_spots', later, all)?.id, 'w')
  assert.equal(evidenceRef('tone_ita', later, all)?.id, 'b')
  assert.equal(evidenceRef('blemishes', baseline, all), null) // a baseline is compared with nothing
})

test('line: a changed reading says from, to, change, range and verdict, all from the engine', () => {
  const m = current.result!.metrics[0]
  assert.deepEqual(evidenceLine(m, current, baseline), {
    from: '56', to: '30', change: '−26', range: '±12', verdict: 'Improved',
  })
})

test('line: a baseline, or a reading that was not compared, has no change or verdict', () => {
  const b = baseline.result!.metrics[0]
  assert.deepEqual(evidenceLine(b, baseline, null), { from: null, to: '56', change: null, range: null, verdict: null })
  const r = current.result!.metrics[3]
  const line = evidenceLine(r, current, baseline)
  assert.equal(line.change, null)
  assert.equal(line.verdict, null)
})

test('line: a change with no normal range yet keeps the change, with no verdict', () => {
  const s = session({}, [metric('blemishes', 30, -26, 'no_baseline')])
  const l = evidenceLine(s.result!.metrics[0], s, session({ is_baseline: true }, [metric('blemishes', 56, null, 'no_baseline')]))
  assert.deepEqual(l, { from: '56', to: '30', change: '−26', range: null, verdict: null })
})

test('line: inside the normal range keeps the change and says so', () => {
  const l = evidenceLine(current.result!.metrics[1], session({}, [metric('glow', 5, 0, 'within_noise')]), session({ is_baseline: true }, [metric('glow', 5, null, 'no_baseline', 3)]))
  assert.equal(l.verdict, 'Within normal range')
  assert.equal(l.range, '±3')
  assert.notEqual(l.change, null)
})

test('readings: the ids in order that have a value', () => {
  assert.deepEqual(evidenceReadings(current, ['redness', 'blemishes', 'lines' as never, 'glow']), ['blemishes', 'glow'])
})
