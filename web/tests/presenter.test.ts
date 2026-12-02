import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CARDS, clock, DEMO_MS, MORE, neighbour, PATH, QA_MS } from '../src/lib/presenter.ts'

test('every card has its own key and its own id', () => {
  assert.equal(new Set(CARDS.map((c) => c.key)).size, CARDS.length)
  assert.equal(new Set(CARDS.map((c) => c.id)).size, CARDS.length)
})

test('next and previous stop at the ends of the path, and of the flows kept for questions', () => {
  assert.equal(neighbour(null, 1)?.id, PATH[0].id)
  assert.equal(neighbour(PATH[0].id, -1), null)
  assert.equal(neighbour(PATH.at(-1)!.id, 1), null)
  assert.equal(neighbour(PATH[1].id, -1)?.id, PATH[0].id)
  assert.equal(neighbour(MORE[0].id, -1), null)
  assert.equal(neighbour(MORE[0].id, 1)?.id, MORE[1].id)
})

test('the path is six cards on keys 1 to 6 and fits the ten minutes with slack', () => {
  assert.deepEqual(PATH.map((c) => c.key), ['1', '2', '3', '4', '5', '6'])
  const seconds = PATH.reduce((n, c) => n + Number(c.time!.split(':')[0]) * 60 + Number(c.time!.split(':')[1]), 0)
  assert.ok(seconds <= DEMO_MS / 1000 - 60, `${seconds} s leaves under a minute of slack`)
  assert.equal(PATH.length + MORE.length, CARDS.length)
})

test('the timer counts down the demo, then the questions, then how far over', () => {
  const t0 = 1_000_000
  assert.equal(clock(null, t0), null)
  assert.deepEqual(clock(t0, t0 + 18_000), { text: '9:42', tone: 'calm' })
  assert.equal(clock(t0, t0 + DEMO_MS - 90_000)?.tone, 'soon')
  assert.deepEqual(clock(t0, t0 + DEMO_MS + 48_000), { text: 'Q&A 1:12', tone: 'qa' })
  assert.deepEqual(clock(t0, t0 + DEMO_MS + QA_MS + 5_000), { text: '+0:05', tone: 'over' })
})
