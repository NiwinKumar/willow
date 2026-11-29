/** `npm test`: the demo journey hides check-ins whose photos failed quality, and keeps the rest. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { measuredViews } from '../src/data/measured.ts'
import type { SessionView } from '../src/lib/api.ts'

const view = (id: string, status: string, passed?: boolean) => ({ session: { id, status }, result: passed === undefined ? null : { quality: { passed } } }) as unknown as SessionView

test('failed-quality and unfinished places are hidden from the demo; measured ones stay', () => {
  const ids = measuredViews([view('ok', 'done', true), view('no_face', 'done', false), view('busy', 'processing'), view('legacy', 'done')]).map((v) => v.session.id)
  assert.deepEqual(ids, ['ok', 'legacy'])
})
