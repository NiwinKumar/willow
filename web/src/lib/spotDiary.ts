/** The spot diary (api GET /v1/spots/check-ins): which check-ins show, areas, crops and counts. */
import type { SpotCheckIn, SpotCheckInView } from './api'
import type { ViewName } from '../data/types'

/** How many of the latest check-ins the picker shows before "Earlier". */
export const RECENT_CHECK_INS = 5

export const VIEW_ORDER: ViewName[] = ['front', 'left', 'right']
export const VIEW_LABEL: Record<ViewName, string> = { front: 'Front face', left: 'Left cheek', right: 'Right cheek' }

/** Area words (the engine's zones; left and right are the person's own). Under-eye patches are not spot areas. */
export const AREA_LABEL: Record<string, string> = {
  forehead: 'Forehead',
  nose: 'Nose',
  right_cheek: 'Right cheek',
  left_cheek: 'Left cheek',
  around_mouth: 'Around the mouth',
  chin: 'Chin',
  right_jaw: 'Right jawline',
  left_jaw: 'Left jawline',
}

export const dayLabel = (iso: string, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) =>
  new Date(iso).toLocaleDateString('en-GB', opts)

/** The weeks the picker shows: the latest RECENT_CHECK_INS, or all of them. Oldest first. */
export function shownWeeks(weeks: SpotCheckIn[], all: boolean): SpotCheckIn[] {
  return all ? weeks : weeks.slice(-RECENT_CHECK_INS)
}

/** The views a check-in has, in toggle order. */
export function viewsOf(w: SpotCheckIn | undefined): ViewName[] {
  return VIEW_ORDER.filter((v) => w?.views.some((x) => x.view === v))
}

export function viewOf(w: SpotCheckIn | undefined, v: ViewName): SpotCheckInView | undefined {
  return w?.views.find((x) => x.view === v)
}

/** The areas a photo shows (its outlines), in face order; never the under-eye patches. */
export function areasOf(view: SpotCheckInView | undefined): string[] {
  const have = new Set(view?.rois.map((r) => r.name) ?? [])
  return Object.keys(AREA_LABEL).filter((a) => have.has(a))
}

/** "13 blemishes · 2 dark spots": the words for two counts, nothing for a missing one. */
export function countLine(blemishes: number | null | undefined, darkSpots: number | null | undefined): string {
  const one = (n: number, a: string, b: string) => `${n} ${n === 1 ? a : b}`
  return [blemishes != null ? one(blemishes, 'blemish', 'blemishes') : null, darkSpots != null ? one(darkSpots, 'dark spot', 'dark spots') : null].filter(Boolean).join(' · ')
}

export type Box = { x: number; y: number; w: number; h: number }

/** The square around an area's outline on one photo (with a margin), kept inside the photo: the same patch of skin
 * at every check-in, since the outline follows the face. Null when the photo has no such area. */
export function areaBox(view: SpotCheckInView | undefined, area: string, margin = 0.18): Box | null {
  const roi = view?.rois.find((r) => r.name === area)
  if (!view || !roi || roi.polygon.length < 3) return null
  const xs = roi.polygon.map((p) => p[0])
  const ys = roi.polygon.map((p) => p[1])
  const x0 = Math.min(...xs)
  const y0 = Math.min(...ys)
  const side = Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0) * (1 + 2 * margin)
  const cx = (x0 + Math.max(...xs)) / 2
  const cy = (y0 + Math.max(...ys)) / 2
  const W = view.photo.width ?? Infinity
  const H = view.photo.height ?? Infinity
  const s = Math.min(side, W, H)
  return { x: Math.min(Math.max(cx - s / 2, 0), W - s), y: Math.min(Math.max(cy - s / 2, 0), H - s), w: s, h: s }
}

/**
 * The same place of the face on another photo: fitted from the face-mesh landmarks nearest to it (a small affine fit,
 * nearer landmarks weighing more), so a spot is carried with the skin around it, whatever the head's angle, distance
 * or framing that week. Null when either photo has no landmarks.
 */
export function carry(from: [number, number][] | null | undefined, to: [number, number][] | null | undefined, x: number, y: number, k = 10): { x: number; y: number } | null {
  if (!from || !to || from.length !== to.length || from.length < 3) return null
  const near = from
    .map((p, i) => ({ i, d: Math.hypot(p[0] - x, p[1] - y) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, k)
  // weighted least squares for [x' y'] = [x y 1] M: normal equations (3x3), one solve per output coordinate
  const A = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ]
  const bx = [0, 0, 0]
  const by = [0, 0, 0]
  for (const { i, d } of near) {
    const w = 1 / (d * d + 1)
    const r = [from[i][0], from[i][1], 1]
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++) A[a][b] += w * r[a] * r[b]
      bx[a] += w * r[a] * to[i][0]
      by[a] += w * r[a] * to[i][1]
    }
  }
  const mx = solve3(A, bx)
  const my = solve3(A, by)
  if (!mx || !my) return null
  return { x: mx[0] * x + mx[1] * y + mx[2], y: my[0] * x + my[1] * y + my[2] }
}

function solve3(A: number[][], b: number[]): number[] | null {
  const det = (m: number[][]) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
  const D = det(A)
  if (Math.abs(D) < 1e-9) return null
  return [0, 1, 2].map((c) => det(A.map((row, r) => row.map((v, j) => (j === c ? b[r] : v)))) / D)
}

/** The counted mark nearest a photo point within `radius` (plus the mark's own size), or null. */
export function markNear(view: SpotCheckInView, x: number, y: number, radius: number): SpotCheckInView['marks'][number] | null {
  let best: SpotCheckInView['marks'][number] | null = null
  let bestD = Infinity
  for (const m of view.marks) {
    const d = Math.hypot(m.x - x, m.y - y)
    if (d <= radius + m.r && d < bestD) {
      best = m
      bestD = d
    }
  }
  return best
}

/** A square of side `size` around a photo point, kept inside the photo. */
export function boxAround(view: SpotCheckInView, x: number, y: number, size: number): Box {
  const W = view.photo.width ?? Infinity
  const H = view.photo.height ?? Infinity
  return { x: Math.min(Math.max(x - size / 2, 0), W - size), y: Math.min(Math.max(y - size / 2, 0), H - size), w: size, h: size }
}
