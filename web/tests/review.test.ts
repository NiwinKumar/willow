/** `npm test`: a routine product reviewed against its reason: when it asks, and what it shows. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RoutineEntry, Session } from '../src/data/types.ts'
import { changeLine, dueFor, needsAim, nextDue, notedAt, reviewWindow, seriesFor, seriesForAim, sharing, type Window } from '../src/features/routine/review.ts'

const TODAY = '2026-11-29'
const entry = (id: string, started_at: string, extra: Partial<RoutineEntry> = {}): RoutineEntry => ({
  id,
  product_id: null,
  custom_name: id,
  brand: '',
  category: 'serum',
  key_actives: [],
  inci: [],
  started_at,
  ended_at: null,
  slots: ['pm'],
  concerns: [],
  source: 'manual',
  aims: ['acne_blemishes'],
  ...extra,
})
const WINDOW: Window = { firstLook: 4, full: 8 }
const reviewed = (at: string, decision: 'keep' | 'longer' = 'keep') => ({ review: { decision, verdict: 'working' as const, week: 8, at: `${at}T09:00:00+00:00` } })

test('the window follows the active; a goal only the person can judge is asked sooner', () => {
  const retinol = { first_look_weeks: 12, verdict_weeks: 24 }
  assert.deepEqual(reviewWindow(['acne_blemishes'], retinol), { firstLook: 12, full: 24 })
  assert.deepEqual(reviewWindow(['acne_blemishes'], null), { firstLook: 4, full: 8 })
  assert.deepEqual(reviewWindow(['dryness_barrier'], retinol), { firstLook: 2, full: 4 })
  assert.deepEqual(reviewWindow(['dryness_barrier', 'dullness'], null), { firstLook: 4, full: 8 })
})

test('no reason yet: ask for it after a week, never for a cleanser or sunscreen', () => {
  assert.equal(dueFor(entry('a', '2026-11-23', { aims: [] }), WINDOW, TODAY), null, '6 days')
  assert.equal(dueFor(entry('a', '2026-11-22', { aims: [] }), WINDOW, TODAY), 'aims')
  assert.equal(dueFor(entry('a', '2026-09-01', { aims: [], category: 'sunscreen' }), WINDOW, TODAY), null)
  assert.equal(dueFor(entry('a', '2026-09-01', { aims: [], category: 'moisturizer' }), WINDOW, TODAY), 'aims')
})

test('one early look, then the full one; not every two weeks', () => {
  assert.equal(dueFor(entry('a', '2026-11-02'), WINDOW, TODAY), null, 'week 3')
  assert.equal(dueFor(entry('a', '2026-11-01'), WINDOW, TODAY), 'early', 'week 4')
  assert.equal(dueFor(entry('a', '2026-10-11', reviewed('2026-11-09')), WINDOW, TODAY), null, 'looked once already')
  assert.equal(dueFor(entry('a', '2026-10-04', reviewed('2026-11-02')), WINDOW, TODAY), 'full', 'week 8, the look was earlier')
  assert.equal(dueFor(entry('a', '2026-09-01', reviewed('2026-11-01')), WINDOW, TODAY), null, 'kept after the full window')
})

test('"give it longer" asks again four weeks later', () => {
  assert.equal(dueFor(entry('a', '2026-08-01', reviewed('2026-11-02', 'longer')), WINDOW, TODAY), null, '27 days')
  assert.equal(dueFor(entry('a', '2026-08-01', reviewed('2026-11-01', 'longer')), WINDOW, TODAY), 'full', '28 days')
})

test('a stopped product is asked about once', () => {
  assert.equal(dueFor(entry('s', '2026-10-01', { ended_at: '2026-11-20' }), WINDOW, TODAY), 'stopped')
  assert.equal(dueFor(entry('s', '2026-10-01', { ended_at: '2026-11-14' }), WINDOW, TODAY), null, '15 days ago')
  assert.equal(dueFor(entry('s', '2026-10-01', { ended_at: '2026-11-20', ...reviewed('2026-11-20') }), WINDOW, TODAY), null)
})

test('one product at a time: a finished trial first, the reason last', () => {
  const list = [entry('why', '2026-08-01', { aims: [] }), entry('early', '2026-10-25'), entry('full', '2026-09-20')]
  assert.equal(nextDue(list, () => WINDOW, TODAY)?.entry.id, 'full')
  assert.equal(nextDue(list.slice(0, 2), () => WINDOW, TODAY)?.entry.id, 'early')
  assert.equal(nextDue([], () => WINDOW, TODAY), null)
})

const session = (id: string, day: string, blemishes: number, extra: { tags?: string[]; cheeks?: boolean; passed?: boolean } = {}) =>
  ({
    id,
    site: 'face_full',
    capture_mode: 'uncalibrated',
    created_at: `${day}T08:00:00Z`,
    status: 'done',
    changes: extra.tags ? { tags: extra.tags, words: [], other: null, nothing: false, answered_at: null } : null,
    result: {
      quality: { passed: extra.passed ?? true },
      views: extra.cheeks === false ? [{}] : [{}, {}],
      metrics: [{ id: 'blemishes', value: blemishes, mdc95: 2, unit: 'count' }],
    },
  }) as unknown as Session

test('readings: the last check-in before the start, then every one after, with what was noted', () => {
  const got = seriesFor(
    [session('old', '2026-09-01', 20), session('before', '2026-09-20', 9), session('one', '2026-10-05', 8, { tags: ['stress_work', 'period'] }), session('two', '2026-11-20', 5)],
    'blemishes',
    '2026-10-01',
  )!
  assert.deepEqual(
    got.points.map((p) => [p.id, p.value, p.before]),
    [
      ['before', 9, true],
      ['one', 8, false],
      ['two', 5, false],
    ],
  )
  assert.deepEqual(got.points[1].noted, ['Period', 'Stress'])
  assert.equal(got.band, 2)
})

test('readings compare only check-ins taken the same way, and need one since the start', () => {
  const mixed = [session('front', '2026-10-05', 3, { cheeks: false }), session('bad', '2026-10-12', 30, { passed: false }), session('all', '2026-11-20', 5)]
  assert.deepEqual(seriesFor(mixed, 'blemishes', '2026-10-01')!.points.map((p) => p.id), ['all'])
  assert.equal(seriesFor([session('before', '2026-09-20', 9)], 'blemishes', '2026-10-01'), null)
  assert.equal(seriesForAim([session('a', '2026-10-05', 9)], 'dryness_barrier', '2026-10-01'), null)
  assert.equal(seriesForAim([session('a', '2026-10-05', 9)], 'acne_blemishes', '2026-10-01')!.metric, 'blemishes')
  assert.deepEqual(notedAt(session('x', '2026-10-05', 1, { tags: ['travel_humid'] })), ['Travel'])
})

test('the change line says whether it is beyond the normal range, and never names a cause', () => {
  const s = (a: number, b: number) => ({
    metric: 'blemishes' as const,
    site: 'face_full' as const,
    unit: 'count' as const,
    band: 2,
    points: [
      { id: 'a', at: '2026-09-20', value: a, before: true, noted: [] },
      { id: 'b', at: '2026-11-20', value: b, before: false, noted: [] },
    ],
  })
  assert.equal(changeLine(s(9, 5), -1, String), '9 at your last check-in before starting, 5 now. That is more than your normal range, in the direction people usually want.')
  assert.match(changeLine(s(5, 9), -1, String), /the other way from what people usually want/)
  assert.match(changeLine(s(9, 7), -1, String), /within your normal range, so not a clear change/)
  // exactly the band apart is within it, though the subtraction leaves 0.9000000000000004
  assert.match(changeLine({ ...s(12.8, 11.9), band: 0.9 }, -1, String), /within your normal range/)
  for (const line of [changeLine(s(9, 5), -1, String), changeLine(s(5, 9), -1, String)]) assert.doesNotMatch(line, /caused|because|thanks to|worse|better/i)
})

test('products used for the same reason are named, stopped ones are not', () => {
  const a = entry('a', '2026-10-01')
  const others = [entry('b', '2026-10-01'), entry('c', '2026-10-01', { aims: [], concerns: ['acne_blemishes'] }), entry('d', '2026-10-01', { aims: ['dullness'] }), entry('e', '2026-10-01', { ended_at: '2026-11-01' }), entry('f', '2026-10-01', { aims: [], concerns: ['acne_blemishes'], category: 'cleanser' })]
  assert.deepEqual(sharing([a, ...others], a, 'acne_blemishes').map((x) => x.id), ['b', 'c'])
})

test('adding a product needs its reason, except a cleanser or sunscreen', () => {
  assert.equal(needsAim('serum'), true)
  assert.equal(needsAim('device'), true)
  assert.equal(needsAim('cleanser'), false)
  assert.equal(needsAim('sunscreen'), false)
})
