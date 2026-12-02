import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CARDS, clock, DEMO_MS, neighbour, QA_MS } from '../src/lib/presenter.ts'

test('every card has its own key and its own id', () => {
  assert.equal(new Set(CARDS.map((c) => c.key)).size, CARDS.length)
  assert.equal(new Set(CARDS.map((c) => c.id)).size, CARDS.length)
})

test('next and previous stop at the ends', () => {
  assert.equal(neighbour(null, 1)?.id, CARDS[0].id)
  assert.equal(neighbour(CARDS[0].id, -1), null)
  assert.equal(neighbour(CARDS.at(-1)!.id, 1), null)
  assert.equal(neighbour(CARDS[1].id, -1)?.id, CARDS[0].id)
})

test('the timer counts down the demo, then the questions, then how far over', () => {
  const t0 = 1_000_000
  assert.equal(clock(null, t0), null)
  assert.deepEqual(clock(t0, t0 + 18_000), { text: '9:42', tone: 'calm' })
  assert.equal(clock(t0, t0 + DEMO_MS - 90_000)?.tone, 'soon')
  assert.deepEqual(clock(t0, t0 + DEMO_MS + 48_000), { text: 'Q&A 1:12', tone: 'qa' })
  assert.deepEqual(clock(t0, t0 + DEMO_MS + QA_MS + 5_000), { text: '+0:05', tone: 'over' })
})
