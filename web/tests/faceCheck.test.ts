/** `npm test`: when a detected face counts as "a photo of a person" (pure rule, no detector). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { looksLikePerson } from '../src/lib/faceCheck.ts'

test('a confident, sizeable face blocks the photo', () => {
  assert.equal(looksLikePerson([{ width: 300, height: 320, score: 0.95 }], 1200, 900), true)
})

test('a low-confidence hit or a tiny printed face on a pack does not', () => {
  assert.equal(looksLikePerson([{ width: 300, height: 300, score: 0.5 }], 1200, 900), false)
  assert.equal(looksLikePerson([{ width: 40, height: 40, score: 0.95 }], 1200, 900), false)
})

test('no faces, or a zero-size photo, does not block', () => {
  assert.equal(looksLikePerson([], 1200, 900), false)
  assert.equal(looksLikePerson([{ width: 300, height: 300, score: 1 }], 0, 0), false)
})
