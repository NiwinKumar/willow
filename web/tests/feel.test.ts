/** `npm test`: "How it feels": words matching the api, the quick check's snooze, and the felt-vs-readings line. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { MAX_TAGS, TAGS, VERDICTS, feelVsReadings, notedPairs, saidLine, snoozed, toggleTag, weekOf } from '../src/features/routine/feel.ts'

const TODAY = '2026-10-17'
test('verdict and tag ids and words match api/app/feel.py, good tags first', () => {
  assert.deepEqual(
    VERDICTS.map((v) => [v.id, v.label]),
    [
      ['working', "It's working for me"],
      ['unsure', 'Too soon to tell'],
      ['not_for_me', 'Not for me'],
    ],
  )
  assert.deepEqual(
    TAGS.map((t) => [t.id, t.label, t.good]),
    [
      ['feels_nice', 'Nice to use', true],
      ['absorbs', 'Absorbs well', true],
      ['softer', 'Skin feels softer', true],
      ['looks_better', 'Looks better', true],
      ['heavy', 'Heavy or sticky', false],
      ['stings', 'Stings or tingles', false],
      ['drying', 'Dries my skin', false],
      ['breakouts', 'More breakouts', false],
    ],
  )
  assert.equal(MAX_TAGS, 4)
})

test('weeks count like the api: whole weeks from the start, 0 in the first week', () => {
  assert.equal(weekOf('2026-10-17', TODAY), 0)
  assert.equal(weekOf('2026-10-11', TODAY), 0)
  assert.equal(weekOf('2026-10-10', TODAY), 1)
  assert.equal(weekOf('2026-09-19', TODAY), 4)
  assert.equal(weekOf('2026-10-20', TODAY), 0)
})

test('tags toggle and stop at four', () => {
  assert.deepEqual(toggleTag([], 'absorbs'), ['absorbs'])
  assert.deepEqual(toggleTag(['absorbs', 'heavy'], 'absorbs'), ['heavy'])
  const four = ['feels_nice', 'absorbs', 'softer', 'heavy'] as const
  assert.deepEqual(toggleTag([...four], 'stings'), [...four])
  assert.deepEqual(toggleTag([...four], 'heavy'), ['feels_nice', 'absorbs', 'softer'])
})

test('"You said" names the week, and the first week in words', () => {
  assert.equal(saidLine({ verdict: 'unsure', week: 0 }), 'You said “Too soon to tell” in your first week.')
  assert.equal(saidLine({ verdict: 'working', week: 3 }), 'You said “It\'s working for me” in week 3.')
})

test('"Not now" holds until the stored day', () => {
  assert.equal(snoozed(null, TODAY), false)
  assert.equal(snoozed('2026-10-24', TODAY), true)
  assert.equal(snoozed('2026-10-17', TODAY), false)
  assert.equal(snoozed('garbage', TODAY), false)
})

test('felt vs readings: one line, never a cause, nothing to compare when unmeasured', () => {
  assert.equal(feelVsReadings('working', 'none'), 'Readings often trail what you feel. Keep checking in weekly to see if they catch up.')
  assert.equal(feelVsReadings('working', 'unmeasured'), null)
  assert.equal(feelVsReadings('not_for_me', 'unmeasured'), null)
  for (const v of ['working', 'unsure', 'not_for_me'] as const)
    for (const k of ['real', 'none', 'early'] as const) {
      const line = feelVsReadings(v, k)!
      assert.ok(line.length > 0)
      assert.doesNotMatch(line, /\d/, 'no numbers of its own')
      assert.doesNotMatch(line, /\b(caused|because of|thanks to|works)\b/i, `${v}/${k}: never claims cause`)
    }
})

test('a noted pair shows on both products, and only with a pair tag', () => {
  const at = '2026-11-03T10:00:00Z'
  const sun = { id: 's', note: { tags: ['pilling' as const], with_entry_id: 'm', at } }
  const moist = { id: 'm', note: null }
  const serum = { id: 'x', note: { tags: ['dryness' as const], with_entry_id: 'm', at } }
  const all = [sun, moist, serum]
  assert.deepEqual(notedPairs(sun, all).map((p) => [p.other.id, p.tag]), [['m', 'pilling']])
  assert.deepEqual(notedPairs(moist, all).map((p) => [p.other.id, p.tag]), [['s', 'pilling']])
  assert.deepEqual(notedPairs(serum, all), [])
})
