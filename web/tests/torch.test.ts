/** `npm test` (node --test): lit close-ups (features/checkin/torch.ts). A real torch needs a phone; these
 * cover the helpers and the silent fallback with a stand-in camera track. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { meanLinearLuma, peakTracker, ROOM, sessionLight, startTorch, torchFlag, torchGain, TORCH_MIN_GAIN } from '../src/features/checkin/torch.ts'

test('the flag is off unless VITE_TORCH_CLOSEUP is 1 or true', () => {
  assert.equal(torchFlag(undefined), false)
  assert.equal(torchFlag({}), false)
  assert.equal(torchFlag({ VITE_TORCH_CLOSEUP: '0' }), false)
  assert.equal(torchFlag({ VITE_TORCH_CLOSEUP: '1' }), true)
  assert.equal(torchFlag({ VITE_TORCH_CLOSEUP: 'true' }), true)
  assert.equal(torchFlag(), false) // Node: no import.meta.env
})

test('brightness is compared in linear light: mid-grey 128 is about a fifth of white', () => {
  const px = (v: number) => new Uint8ClampedArray([v, v, v, 255, v, v, v, 255])
  assert.ok(Math.abs(meanLinearLuma(px(255)) - 1) < 1e-9)
  assert.ok(Math.abs(meanLinearLuma(px(128)) - 0.216) < 0.002)
  assert.equal(meanLinearLuma(new Uint8ClampedArray(0)), 0)
  // the same frame twice as bright in light is "gain 2", whatever the gamma
  assert.equal(torchGain(0.1, [0.15, 0.2, 0.18]), 2)
  assert.ok(Number.isFinite(torchGain(0, [0.5])))
})

test('a session is lit only when every photo was, with the weakest gain', () => {
  const lit = (gain: number) => ({ light: { light: 'torch' as const, gain } })
  assert.deepEqual(sessionLight([]), ROOM)
  assert.deepEqual(sessionLight([lit(5), lit(3), lit(8)]), { light: 'torch', gain: 3 })
  assert.deepEqual(sessionLight([lit(5), { light: ROOM }]), ROOM)
  assert.deepEqual(sessionLight([lit(5), {}]), ROOM) // a photo from before the torch came on
})

test('auto-shoot waits a second, then fires at the sharpest moment, not on a soft frame', () => {
  const p = peakTracker(1000, 0.9, 60)
  // gliding in: sharpness climbs; nothing fires before a second has been watched
  assert.equal(p.push(0, 100), false)
  assert.equal(p.push(400, 400), false)
  assert.equal(p.push(800, 900), true) // 80% of the window seen, at the peak
  assert.equal(p.push(1000, 500), false) // past focus: well below the peak
  assert.equal(p.push(1200, 880), true) // back within 90% of the peak
  const soft = peakTracker(1000, 0.9, 60)
  for (const t of [0, 400, 800, 1000]) assert.equal(soft.push(t, 20), false) // never sharp enough
})

/** A camera track stand-in: `torch` capability, applyConstraints records what was asked. */
function fakeTrack(opts: { torch?: boolean; fails?: boolean }) {
  const asked: unknown[] = []
  const track = {
    readyState: 'live',
    getCapabilities: () => (opts.torch ? { torch: true } : {}),
    getSettings: () => ({}),
    applyConstraints: async (c: unknown) => {
      if (opts.fails) throw new Error('OverconstrainedError')
      asked.push(c)
    },
  }
  return { track: track as unknown as MediaStreamTrack, asked }
}

test('no torch, or an error turning it on: today’s close-up, nothing asked', async () => {
  const none = fakeTrack({})
  assert.deepEqual(await startTorch(none.track, () => 0.1, 100), ROOM)
  assert.equal(none.asked.length, 0)
  assert.deepEqual(await startTorch(undefined, () => 0.1, 100), ROOM)
  assert.deepEqual(await startTorch(fakeTrack({ torch: true, fails: true }).track, () => 0.1, 100), ROOM)
})

test('the torch said on but the frame did not brighten: torch off again, room light', async () => {
  const t = fakeTrack({ torch: true })
  assert.deepEqual(await startTorch(t.track, () => 0.2, 150), ROOM)
  assert.deepEqual(t.asked, [{ advanced: [{ torch: true }] }, { advanced: [{ torch: false }] }])
})

test('the frame got clearly brighter: a lit close-up with its gain', async () => {
  const t = fakeTrack({ torch: true })
  let on = false
  const origApply = t.track.applyConstraints.bind(t.track)
  t.track.applyConstraints = async (c?: MediaTrackConstraints) => {
    await origApply(c)
    on = true
  }
  const lit = await startTorch(t.track, () => (on ? 0.5 : 0.05), 150)
  assert.equal(lit.light, 'torch')
  assert.ok(lit.gain !== null && lit.gain >= TORCH_MIN_GAIN)
  assert.equal(lit.gain, 10)
})
