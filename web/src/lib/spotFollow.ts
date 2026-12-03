/**
 * One counted mark followed across check-ins. A place is first carried from photo to photo through the face landmarks
 * (spotDiary.carry), which lands a few millimetres off when the head is turned differently. The marks around it then
 * correct that: the shift that puts most neighbouring marks back on a counted mark is applied to the place too.
 * On one account's 11 check-ins (Dec 4) this raised marks found again within 2 mm on the next check-in from 23% to
 * about 45%, against about 10% by chance.
 */
import type { SpotCheckInView } from './api'
import { carry, markNear, type Box } from './spotDiary.ts'

export type Mark = SpotCheckInView['marks'][number]
type Point = { x: number; y: number }

/** The nose bridge to the nose base, mm: only used to give distances and crops a size on any photo. */
const NOSE_MM = 50
const NECK = 168
const BASE = 2

export function pxPerMm(view: SpotCheckInView): number {
  const l = view.landmarks
  if (l && l.length > NECK) return Math.hypot(l[NECK][0] - l[BASE][0], l[NECK][1] - l[BASE][1]) / NOSE_MM
  return (view.photo.width ?? 1200) / 180
}

const AROUND_MM = 30 // neighbouring marks that vote
const SEARCH_MM = 9 // how far off the landmarks may be
const SOFT_MM = 1.8 // how close a neighbour must land to count as lined up
const MIN_VOTES = 2.5 // below this the neighbours say nothing: the landmarks stand
const KEEP_MM = 3
/** Check-ins in a row without the mark before it counts as gone (api/app/tracks.py TRACK_GONE_AFTER). */
export const GONE_AFTER = 2
/** A counted mark this close to the lined-up place is the same place. */
export const SAME_MM = 2.5

const nearest = (marks: Mark[], p: Point): { m: Mark; d: number } | null => {
  let best: { m: Mark; d: number } | null = null
  for (const m of marks) {
    const d = Math.hypot(m.x - p.x, m.y - p.y)
    if (!best || d < best.d) best = { m, d }
  }
  return best
}

/** Where a place on one photo is on another of the same view; null when either has no landmarks. */
export function alignPlace(from: SpotCheckInView, to: SpotCheckInView, x: number, y: number): Point | null {
  const start = carry(from.landmarks, to.landmarks, x, y)
  if (!start) return null
  const ppm = pxPerMm(to)
  const ppmFrom = pxPerMm(from)
  const around = from.marks
    .filter((m) => {
      const d = Math.hypot(m.x - x, m.y - y) / ppmFrom
      return d > 1 && d <= AROUND_MM // the followed mark itself has no vote
    })
    .map((m) => carry(from.landmarks, to.landmarks, m.x, m.y))
    .filter((p): p is Point => p !== null)
  if (!around.length || !to.marks.length) return start
  const shifts: Point[] = [{ x: 0, y: 0 }]
  for (const p of around)
    for (const m of to.marks) if (Math.hypot(m.x - p.x, m.y - p.y) <= SEARCH_MM * ppm) shifts.push({ x: m.x - p.x, y: m.y - p.y })
  let best: Point | null = null
  let bestScore = 0
  for (const o of shifts) {
    let score = (-0.15 * Math.hypot(o.x, o.y)) / (SEARCH_MM * ppm)
    for (const p of around) {
      const n = nearest(to.marks, { x: p.x + o.x, y: p.y + o.y })!
      score += Math.exp(-((n.d / (SOFT_MM * ppm)) ** 2))
    }
    if (score > bestScore) {
      best = o
      bestScore = score
    }
  }
  if (!best || bestScore < MIN_VOTES) return start
  const left: Point[] = []
  for (const p of around) {
    const q = { x: p.x + best.x, y: p.y + best.y }
    const n = nearest(to.marks, q)!
    if (n.d < KEEP_MM * ppm) left.push({ x: n.m.x - q.x, y: n.m.y - q.y })
  }
  const mid = (v: number[]) => {
    const s = [...v].sort((a, b) => a - b)
    return (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2
  }
  const fine = left.length >= 2 ? { x: mid(left.map((p) => p.x)), y: mid(left.map((p) => p.y)) } : { x: 0, y: 0 }
  return { x: start.x + best.x + fine.x, y: start.y + best.y + fine.y }
}

/** The followed place on one check-in's photo, and the mark counted there (null: none was). */
export type Sighting = { x: number; y: number; mark: Mark | null }

/**
 * Follow the place picked on `views[from]` through every other photo (same view, oldest first), check-in by check-in,
 * each from the last one that had it. A mark counts as the same only if following it back lands on the mark it came
 * from, so tapping the spot on another date finds the same stretch (on one account's check-ins, Dec 4: the same
 * start and end 95% of the time, against 46% matching straight from the tapped photo). After GONE_AFTER misses in a
 * row it is no longer looked for. Null for a photo that cannot be lined up.
 */
export function followSpot(views: SpotCheckInView[], from: number, x: number, y: number): (Sighting | null)[] {
  const out: (Sighting | null)[] = views.map(() => null)
  const origin = views[from]
  const here = markNear(origin, x, y, SAME_MM * pxPerMm(origin))
  const anchor = here ? { x: here.x, y: here.y } : { x, y }
  out[from] = { ...anchor, mark: here }
  const found = (a: SpotCheckInView, p: Point, b: SpotCheckInView): { p: Point; mark: Mark | null } | null => {
    const q = alignPlace(a, b, p.x, p.y)
    if (!q) return null
    const n = nearest(b.marks, q)
    return n && n.d <= SAME_MM * pxPerMm(b) ? { p: { x: n.m.x, y: n.m.y }, mark: n.m } : { p: q, mark: null }
  }
  for (const step of [1, -1]) {
    let last = { view: origin, at: anchor, marked: !!here }
    let misses = 0
    for (let k = from + step; k >= 0 && k < views.length; k += step) {
      const there = found(last.view, last.at, views[k])
      if (!there) continue
      let mark = misses < GONE_AFTER ? there.mark : null
      if (mark && last.marked) {
        const back = found(views[k], there.p, last.view)
        if (!back?.mark || back.p.x !== last.at.x || back.p.y !== last.at.y) mark = null
      }
      out[k] = { ...(mark ? there.p : (alignPlace(last.view, views[k], last.at.x, last.at.y) ?? there.p)), mark }
      if (mark) {
        last = { view: views[k], at: there.p, marked: true }
        misses = 0
      } else misses++
    }
  }
  return out
}

/** Side of a spot close-up, mm of skin. */
export const CLOSE_UP_MM = 26

/**
 * How to draw a photo so a followed place looks as it did on the picked photo: the place in the middle, turned and
 * scaled to match (a similarity fitted on the face landmarks around it). `transform` is for an SVG group inside
 * `box`, which is centred on 0,0 and in the picked photo's pixels.
 */
export function closeUp(origin: SpotCheckInView, from: Point, to: SpotCheckInView, at: Point, sideMm = CLOSE_UP_MM): { box: Box; transform: string; scale: number } {
  const side = sideMm * pxPerMm(origin)
  const box = { x: -side / 2, y: -side / 2, w: side, h: side }
  let scale = pxPerMm(to) / pxPerMm(origin)
  let turn = 0
  const a = origin.landmarks
  const b = to.landmarks
  if (to !== origin && a && b && a.length === b.length && a.length >= 3) {
    const near = a
      .map((p, i) => ({ i, d: Math.hypot(p[0] - from.x, p[1] - from.y) }))
      .sort((p, q) => p.d - q.d)
      .slice(0, 40)
    const mean = (l: [number, number][], j: 0 | 1) => near.reduce((s, n) => s + l[n.i][j], 0) / near.length
    const [ax, ay, bx, by] = [mean(a, 0), mean(a, 1), mean(b, 0), mean(b, 1)]
    let dot = 0
    let cross = 0
    let size = 0
    for (const { i } of near) {
      const [px, py, qx, qy] = [a[i][0] - ax, a[i][1] - ay, b[i][0] - bx, b[i][1] - by]
      dot += px * qx + py * qy
      cross += px * qy - py * qx
      size += px * px + py * py
    }
    if (size > 0 && (dot || cross)) {
      scale = Math.hypot(dot, cross) / size
      turn = (Math.atan2(cross, dot) * 180) / Math.PI
    }
  }
  return { box, scale, transform: `scale(${1 / scale}) rotate(${-turn}) translate(${-at.x} ${-at.y})` }
}

/**
 * The one stretch a followed mark was there, around the check-in it was tapped on: from the first to the last
 * check-in that counted it, bridging a single miss. After GONE_AFTER misses in a row it is gone, and a mark found
 * near the same place later is not taken to be it. `counted`: oldest first, true where it was counted, false where
 * it was not, null where that check-in cannot say (only some of its marks are listed).
 */
export function episode(counted: (boolean | null)[], picked: number): { first: number; last: number; gone: boolean } {
  const reach = (step: 1 | -1) => {
    let end = picked
    let misses = 0
    for (let k = picked + step; k >= 0 && k < counted.length && misses < GONE_AFTER; k += step) {
      if (counted[k]) {
        end = k
        misses = 0
      } else if (counted[k] === false) misses++
    }
    return end
  }
  const last = reach(1)
  return { first: reach(-1), last, gone: counted.slice(last + 1).filter((c) => c === false).length >= GONE_AFTER }
}

type Recorded = { id: string; changes?: { words: string[]; other: string | null; nothing: boolean } | null; note?: string }
type Product = { name: string; started_at: string; ended_at?: string | null }

/**
 * What the person recorded while a mark was there: what they said was different at those check-ins, their notes,
 * and products started or stopped between its first and last day. Only their own records; nothing is inferred.
 */
export function whileThere(sessions: Recorded[], products: Product[], ids: string[], firstDay: string, lastDay: string): string[] {
  const mine = sessions.filter((s) => ids.includes(s.id))
  const said = new Map<string, number>()
  for (const s of mine) for (const w of [...(s.changes?.words ?? []), ...(s.changes?.other ? [s.changes.other] : [])]) said.set(w, (said.get(w) ?? 0) + 1)
  const lines: string[] = []
  if (said.size) lines.push(`You noted: ${[...said].sort((a, b) => b[1] - a[1]).map(([w, n]) => `${w} (${n} ${n === 1 ? 'check-in' : 'check-ins'})`).join(', ')}.`)
  const notes = mine.map((s) => s.note?.trim()).filter((n): n is string => !!n)
  if (notes.length) lines.push(`Your notes: ${notes.map((n) => `“${n}”`).join(' ')}`)
  const within = (d: string | null | undefined) => !!d && d.slice(0, 10) > firstDay && d.slice(0, 10) <= lastDay
  const started = products.filter((p) => within(p.started_at)).map((p) => p.name)
  const stopped = products.filter((p) => within(p.ended_at)).map((p) => p.name)
  if (started.length) lines.push(`Started: ${started.join(', ')}.`)
  if (stopped.length) lines.push(`Stopped: ${stopped.join(', ')}.`)
  if (!said.size && !notes.length) lines.unshift(mine.some((s) => s.changes?.nothing) ? 'You said nothing was different when asked.' : 'No lifestyle changes or notes were recorded.')
  if (!started.length && !stopped.length) lines.push('No products were started or stopped.')
  return lines
}
