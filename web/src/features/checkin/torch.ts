/**
 * Lit close-ups (research/finals/macro-capture.md, phase plan PRs 2-3): on a phone whose back camera
 * reports a torch, a close-up turns the LED on so every close-up has the same light. At 2-3 cm the
 * LED gives ~10^4 lux against 50-500 lux of room light, so the room's colour and direction stop
 * moving the readings. Behind VITE_TORCH_CLOSEUP (off by default) and the api's TORCH_CLOSEUP.
 *
 * Never trust the reported torch state (WebKit's getSettings().torch was stale until Dec 2024):
 * the frame must get brighter. Any failure (no torch, an error, no brightness jump) falls back to
 * today's room-light close-up without a word. The session says light "torch" with the measured
 * gain; the api fails it as `torch_weak` below its own TORCH_MIN_GAIN and keeps torch close-ups in
 * their own baseline.
 *
 * No relative imports: `npm test` runs these helpers in Node.
 */

export type Light = 'torch' | 'room'
export type LightInfo = { light: Light; gain: number | null }

export const ROOM: LightInfo = { light: 'room', gain: null }

/** The one calm line while the torch is on. */
export const TORCH_HINT = 'Light on for a steady reading'

/**
 * Same value as api/app/light.py TORCH_MIN_GAIN (interim, set from the device test): torch on /
 * torch off mean linear luminance of the centre, measured where the person starts (a hand's width).
 */
export const TORCH_MIN_GAIN = 2.0
/** How long to watch for the brightness jump after the torch turns on. */
export const TORCH_WATCH_MS = 700
/** Auto-shoot: the sharpness window (the person glides in; focus peaks for a moment). */
export const PEAK_WINDOW_MS = 1000
/** ...shoot when this frame is within this share of the window's sharpest. */
export const PEAK_NEAR = 0.9
/**
 * ...and at least this sharp (Laplacian variance, 0-255 grey, centre of a 160 x 120 frame).
 * Interim: in-range close-ups read ~700-2200 on this crop, out of focus ~10 (Oct 18 camera test).
 */
export const PEAK_MIN = 60

/** VITE_TORCH_CLOSEUP=1 (or true) turns lit close-ups on. Off when unset, and in Node tests. */
export function torchFlag(env: Record<string, unknown> | undefined = (import.meta as { env?: Record<string, unknown> }).env): boolean {
  const v = String(env?.VITE_TORCH_CLOSEUP ?? '').toLowerCase()
  return v === '1' || v === 'true'
}

const LINEAR = Array.from({ length: 256 }, (_, i) => {
  const c = i / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
})

/** Mean linear (light, not gamma-encoded) luminance of RGBA pixels, 0-1. */
export function meanLinearLuma(rgba: ArrayLike<number>): number {
  const n = Math.floor(rgba.length / 4)
  if (!n) return 0
  let sum = 0
  for (let p = 0; p < n * 4; p += 4) sum += 0.2126 * LINEAR[rgba[p]] + 0.7152 * LINEAR[rgba[p + 1]] + 0.0722 * LINEAR[rgba[p + 2]]
  return sum / n
}

/** How much more light the torch brought: the brightest frame after it went on / the frame before. */
export function torchGain(before: number, after: number[]): number {
  const peak = after.length ? Math.max(...after) : 0
  // a black frame before (lens covered): any light after counts as a big gain, never Infinity
  return Math.round((peak / Math.max(before, 1e-4)) * 100) / 100
}

/** The torch took over: the frame got clearly brighter. */
export function torchTookOver(gain: number): boolean {
  return gain >= TORCH_MIN_GAIN
}

/** A session's light from its photos: torch only when every photo was lit (gain: the weakest). */
export function sessionLight(shots: { light?: LightInfo }[]): LightInfo {
  if (!shots.length || !shots.every((s) => s.light?.light === 'torch')) return ROOM
  const gains = shots.map((s) => s.light?.gain).filter((g): g is number => typeof g === 'number')
  return { light: 'torch', gain: gains.length ? Math.min(...gains) : null }
}

/**
 * Auto-shoot at peak sharpness: feed one Laplacian score per analysed frame; true when the last
 * ~1 s has been watched and this frame is within PEAK_NEAR of that second's sharpest (and sharp).
 */
export function peakTracker(windowMs = PEAK_WINDOW_MS, near = PEAK_NEAR, min = PEAK_MIN) {
  let samples: { t: number; s: number }[] = []
  return {
    push(t: number, score: number): boolean {
      samples.push({ t, s: score })
      samples = samples.filter((x) => t - x.t <= windowMs)
      const span = t - samples[0].t
      const peak = Math.max(...samples.map((x) => x.s))
      return span >= windowMs * 0.8 && score >= min && score >= near * peak
    },
    reset() {
      samples = []
    },
  }
}

type TorchCaps = { torch?: boolean; whiteBalanceMode?: string[] }

/** The back camera says it has a torch (Chrome on Android, Safari 17+ on iPhone). */
export function torchCapable(track: MediaStreamTrack | undefined): boolean {
  if (!track || track.readyState !== 'live' || typeof track.getCapabilities !== 'function') return false
  try {
    return (track.getCapabilities() as TorchCaps).torch === true
  } catch {
    return false
  }
}

async function setTorch(track: MediaStreamTrack, on: boolean): Promise<boolean> {
  try {
    await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] })
    return true
  } catch {
    return false
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Turn the torch on and check the frame got brighter. `luma` reads the live frame's mean linear
 * luminance. Falls back (torch off, ROOM) on any failure; never throws.
 */
export async function startTorch(track: MediaStreamTrack | undefined, luma: () => number | null, watchMs = TORCH_WATCH_MS): Promise<LightInfo> {
  if (!track || !torchCapable(track)) return ROOM
  const before = luma()
  if (before === null || !(await setTorch(track, true))) return ROOM
  const after: number[] = []
  const t0 = Date.now()
  while (Date.now() - t0 < watchMs) {
    await wait(70)
    const l = luma()
    if (l !== null) after.push(l)
  }
  const gain = torchGain(before, after)
  if (!torchTookOver(gain)) {
    await setTorch(track, false)
    return ROOM
  }
  return { light: 'torch', gain }
}

/**
 * Under the torch, hold white balance so a skin-filled frame is not "corrected" toward grey (that
 * damps a real redness change): manual at the current colour temperature where offered (Android;
 * Safari 17.4+), and metering on the centre where pointsOfInterest is accepted. Best effort.
 */
export async function lockWhiteBalance(track: MediaStreamTrack): Promise<void> {
  if (track.readyState !== 'live' || typeof track.getCapabilities !== 'function') return
  const caps = track.getCapabilities() as TorchCaps
  const now = track.getSettings() as { colorTemperature?: number }
  const tries: Record<string, unknown>[] = [{ pointsOfInterest: [{ x: 0.5, y: 0.5 }] }]
  if (caps.whiteBalanceMode?.includes('manual') && now.colorTemperature) tries.unshift({ whiteBalanceMode: 'manual', colorTemperature: now.colorTemperature })
  for (const c of tries) {
    try {
      await track.applyConstraints({ advanced: [c as MediaTrackConstraintSet] })
    } catch {
      // not on this camera
    }
  }
}
