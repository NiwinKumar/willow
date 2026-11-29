/** `npm test`: the Evidence page's Scale numbers are the recorded burst result, not retyped. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'))

test('evidence.json scale.queue_burst matches api/scripts/loadtest/results/2026-11-29-queue-burst200.json', () => {
  const q = read('../src/data/evidence.json').scale.cloud_run.queue_burst
  const r = read('../../api/scripts/loadtest/results/2026-11-29-queue-burst200.json')
  assert.equal(q.people, r.people)
  assert.equal(q.succeeded, r.measured_total)
  assert.equal(q.failed, r.failed)
  assert.equal(q.queued_closed_and_measured, r.queued_closed_and_measured)
  assert.equal(q.wall_s, r.wall_s)
  assert.equal(q.e2e_s.p95, r.e2e_s.p95)
})
