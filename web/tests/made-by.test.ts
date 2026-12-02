/** `npm test`: the "How this result was made" strip's figures come from the session, never invented (features/progress/madeByCounts). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Session } from '../src/data/types.ts'
import { madeBy } from '../src/features/progress/madeByCounts.ts'

const result = { frames_used: 5 } as Session['result']
const explanation = {
  headline: 'Calmer cheeks',
  items: [
    { metric_id: 'redness', summary: 'Redness eased from 13.1 to 12.2.', quoted_numbers: ['13.1', '12.2'] },
    { metric_id: 'tone_ita', summary: 'Skin tone held.', quoted_numbers: [] },
  ],
  next_steps: [],
  disclaimer: '',
} as unknown as Session['explanation']

test('Gemini words: notes and the numbers code checked; a template is code; no explanation drops the words', () => {
  const s = { result, explanation, explanation_source: 'gemini', is_baseline: false } as const
  assert.deepEqual(madeBy(s, 9), { photos: 5, readings: 9, words: { by: 'gemini', notes: 2, numbers: 2 } })
  assert.equal(madeBy({ ...s, explanation_source: 'template' }, 9).words?.by, 'code')
  assert.equal(madeBy({ ...s, explanation: null }, 9).words, null)
  // a baseline's line is written by code, with no figures of its own
  assert.deepEqual(madeBy({ ...s, is_baseline: true }, 9).words, { by: 'code', notes: null, numbers: null })
})
