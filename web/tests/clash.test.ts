/** `npm test`: a timing warning is only shown when the person's days or ticks put the products together (clash.ts). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RoutineCheck, RoutineEntry, RoutineSchedule } from '../src/data/types.ts'
import { groupsFor, rowStates, timedConflicts, usesOn, whyLines } from '../src/features/routine/clash.ts'

const TODAY = '2026-11-30' // a Monday
const daily: RoutineSchedule = { kind: 'daily', anchor: '2026-11-01' }
const entry = (id: string, schedule: RoutineSchedule | null = null, slots: ('am' | 'pm')[] = ['pm']) =>
  ({ id, custom_name: id, brand: '', ended_at: null, started_at: '2026-10-01', slots, schedule }) as unknown as RoutineEntry
const name = (e: RoutineEntry) => e.custom_name

const pair = (a: string, b: string) => ({ products: [a, b], issue: 'A retinoid and an acid can irritate.', severity: 'caution' as const, suggestion: 'Alternate nights.', source: 'rule' as const, together: 'slot' as const })
const check = (conflicts: RoutineCheck['conflicts'], kept_apart: RoutineCheck['conflicts'] = []): RoutineCheck => ({ conflicts, kept_apart, duplicates: [], gaps: [], notes: [] })
const tick = (date: string, used: Record<string, ('am' | 'pm')[]>) => ({ date, used })

test('usesOn: every day, every other day from the anchor, chosen weekdays', () => {
  assert.equal(usesOn(null, TODAY), true)
  assert.equal(usesOn({ kind: 'alternate', anchor: '2026-11-29' }, TODAY), false)
  assert.equal(usesOn({ kind: 'alternate', anchor: '2026-11-28' }, TODAY), true)
  assert.equal(usesOn({ kind: 'days', days: [0], anchor: TODAY }, TODAY), true)
  assert.equal(usesOn({ kind: 'days', days: [3], anchor: TODAY }, TODAY), false)
})

test('until both products have their days, the warning waits and asks for them', () => {
  const entries = [entry('ret'), entry('aha', daily)]
  const [c] = timedConflicts(check([pair('ret', 'aha')]), entries, [], TODAY)
  assert.equal(c.state, 'ask')
  assert.deepEqual(rowStates([c], entries), { ret: 'ask', aha: 'ask' })
  const [g] = groupsFor([c], entries, 'ret')
  assert.match(whyLines(g, entries, [], TODAY, name)[0], /how often you use ret/)
})

test('ticked together in the same slot: flagged even with no days said; different slots are not', () => {
  const entries = [entry('ret'), entry('aha')]
  assert.equal(timedConflicts(check([pair('ret', 'aha')]), entries, [tick('2026-11-29', { ret: ['pm'], aha: ['pm'] })], TODAY)[0].state, 'check')
  assert.equal(timedConflicts(check([pair('ret', 'aha')]), entries, [tick('2026-11-29', { ret: ['pm'], aha: ['am'] })], TODAY)[0].state, 'ask')
})

test('days said: flagged, with the days they meet', () => {
  const entries = [entry('ret', { kind: 'days', days: [0, 3], anchor: TODAY }), entry('aha', daily)]
  const timed = timedConflicts(check([pair('ret', 'aha')]), entries, [], TODAY)
  assert.equal(timed[0].state, 'check')
  assert.equal(whyLines(groupsFor(timed, entries, 'ret')[0], entries, [], TODAY, name)[0], 'Your days put them together on Mon and Thu this week.')
})

test('kept apart by their days: silent, unless ticked together since those days were set', () => {
  const entries = [entry('ret', { kind: 'alternate', anchor: '2026-11-20' }), entry('aha', { kind: 'alternate', anchor: '2026-11-21' })]
  const kept = check([], [pair('ret', 'aha')])
  const before = tick('2026-11-19', { ret: ['pm'], aha: ['pm'] })
  assert.deepEqual(timedConflicts(kept, entries, [before], TODAY), [])
  const timed = timedConflicts(kept, entries, [before, tick('2026-11-24', { ret: ['pm'], aha: ['pm'] })], TODAY)
  assert.equal(timed[0].againstPlan, true)
  assert.equal(timed[0].ticked, 1)
  assert.match(whyLines(groupsFor(timed, entries, 'ret')[0], entries, [], TODAY, name)[0], /ticked them together on 1 day since/)
})

test('one warning with several partners is said once', () => {
  const entries = [entry('ret', daily), entry('a', daily), entry('b', daily)]
  const timed = timedConflicts(check([pair('ret', 'a'), pair('ret', 'b')]), entries, [], TODAY)
  const groups = groupsFor(timed, entries, 'ret')
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0].products, ['ret', 'a', 'b'])
})

test('a finding that does not depend on timing is flagged whatever the days', () => {
  const profile = { ...pair('ret', 'aha'), together: undefined }
  assert.equal(timedConflicts(check([profile]), [entry('ret'), entry('aha')], [], TODAY)[0].state, 'check')
})
