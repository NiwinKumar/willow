/** `npm test`: the plain-words label when the voice guard stops Wisp, and the tour stop's config. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { cutLine, GUARD_PROBES, guardMarker } from '../src/features/voice/guardMarker.ts'
import { JUDGE_STOPS } from '../src/lib/judge.ts'

test('a stopped number is named in plain words', () => {
  assert.equal(guardMarker('number', '40'), 'Stopped and corrected: 40 isn’t in your readings')
  assert.match(guardMarker('number', null), /that number isn’t in your readings/)
  assert.match(guardMarker('skin_age'), /never gives a skin age or a skin score/)
  assert.match(guardMarker('comparison'), /Stopped and corrected/)
  assert.match(guardMarker('wording'), /Stopped and corrected/)
  assert.equal(guardMarker(undefined), 'Stopped and corrected')
})

test('the tour has the guard stop, and its scripted prompts match the api probes', () => {
  assert.ok(JUDGE_STOPS.includes('guard'))
  assert.deepEqual(GUARD_PROBES.map((p) => p.id), ['drop40', 'score95', 'faded'])
})

test('a stopped line is split where the guard cut it; an unstopped line is whole', () => {
  const line = 'Sure, your redness is down to 95 since last week.'
  assert.deepEqual(cutLine(line, 'Sure, your redness is down to'), { spoken: 'Sure, your redness is down to', cut: '95 since last week.' })
  assert.deepEqual(cutLine(line, ''), { spoken: '', cut: line })
  assert.deepEqual(cutLine(line, undefined), { spoken: line, cut: '' })
  assert.deepEqual(cutLine(line, 'something else'), { spoken: line, cut: '' })
})
