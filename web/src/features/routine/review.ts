/**
 * A routine product against the reason the person uses it: when to ask, and what to show with the question.
 * The reasons are the catalog's concern ids (api product_review.py). Pure, so `npm test` reads it without the app.
 */
import type { MetricId, RoutineEntry, Session, Site, Unit } from '../../data/types'
import { CONCERN_LABEL, CONCERN_METRICS } from '../../lib/catalog.ts'
import { CHANGE_GROUPS } from '../../lib/changes.ts'
import { daysBetween, weekOf } from './feel.ts'

export const MAX_AIMS = 2
/** Goals no photo reading covers: the person's own answer is the only record (api product_review.UNMEASURED). */
export const UNMEASURED: string[] = ['dryness_barrier']
export const AIMS = Object.keys(CONCERN_LABEL)
export const aimLabel = (aim: string) => CONCERN_LABEL[aim] ?? aim.replace(/_/g, ' ')
export const aimWords = (aims: string[]) => aims.map(aimLabel).join(' and ')
export const readingsFor = (aim: string) => (CONCERN_METRICS[aim] ?? []) as MetricId[]

/** How dry the skin feels, 3 the most (api LEVELS). */
export const LEVELS: { level: 1 | 2 | 3; label: string }[] = [
  { level: 3, label: 'Very dry' },
  { level: 2, label: 'A bit dry' },
  { level: 1, label: 'Not dry' },
]
export const levelLabel = (level: number) => LEVELS.find((l) => l.level === level)?.label ?? ''

export const WORKED = [
  { id: 'working', label: 'Yes' },
  { id: 'unsure', label: 'Not yet' },
  { id: 'not_for_me', label: 'No' },
] as const

/** Cleansers and sunscreens have no reason to ask about: they are the base of a routine. */
const NEVER_ASKED = ['cleanser', 'sunscreen']
/** Whether adding this product needs the reason it is used for: every product but those. */
export const needsAim = (category: string) => !NEVER_ASKED.includes(category)
/** A start level is only asked about a product that began about now: later, nobody remembers it well. */
export const START_RECALL_DAYS = 7

/** Weeks of use before the first light check, and before the full one. */
export type Window = { firstLook: number; full: number }
/** "Give it longer" after the full window asks again this much later. */
export const LONGER_DAYS = 28
/** A product is only asked about after this long; a stopped one within this long of stopping. */
const MIN_DAYS = 7
const STOPPED_DAYS = 14

/**
 * `clock` is the product's evidence clock (its active's trial weeks), when it has one. A goal only the person can
 * judge, such as dryness, shows sooner than a reading does.
 */
export function reviewWindow(aims: string[], clock: { first_look_weeks: number; verdict_weeks: number } | null): Window {
  if (aims.length && aims.every((a) => UNMEASURED.includes(a))) return { firstLook: 2, full: 4 }
  if (clock) return { firstLook: clock.first_look_weeks, full: clock.verdict_weeks }
  return { firstLook: 4, full: 8 }
}

export type DueKind = 'full' | 'stopped' | 'early' | 'aims'

const addDaysTo = (day: string, n: number) => new Date(Date.parse(`${day.slice(0, 10)}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

/** What, if anything, to ask about this product today (YYYY-MM-DD). */
export function dueFor(e: RoutineEntry, window: Window, today: string): DueKind | null {
  const aims = e.aims ?? []
  if (e.ended_at) {
    const since = daysBetween(e.ended_at, today)
    const recent = since >= 0 && since <= STOPPED_DAYS && daysBetween(e.started_at, e.ended_at) >= MIN_DAYS
    return recent && !e.review && !e.feel ? 'stopped' : null
  }
  const days = daysBetween(e.started_at, today)
  if (days < MIN_DAYS) return null
  if (!aims.length) return NEVER_ASKED.includes(e.category) ? null : 'aims'
  const fullDay = addDaysTo(e.started_at, window.full * 7)
  if (days >= window.full * 7) {
    const r = e.review
    if (!r || r.at.slice(0, 10) < fullDay) return 'full'
    return r.decision === 'longer' && daysBetween(r.at, today) >= LONGER_DAYS ? 'full' : null
  }
  if (days < window.firstLook * 7) return null
  const firstDay = addDaysTo(e.started_at, window.firstLook * 7)
  const answered = [e.review?.at, e.feel?.at].some((at) => at && at.slice(0, 10) >= firstDay)
  return answered ? null : 'early'
}

export type Due = { entry: RoutineEntry; kind: DueKind; weeks: number }

const ORDER: DueKind[] = ['full', 'stopped', 'early', 'aims']

/** The one product to ask about: a finished trial first, the reason last; among equals the one started earliest. */
export function nextDue(entries: RoutineEntry[], windowOf: (e: RoutineEntry) => Window, today: string): Due | null {
  const due = entries.flatMap((entry) => {
    const kind = dueFor(entry, windowOf(entry), today)
    return kind ? [{ entry, kind, weeks: weekOf(entry.started_at, entry.ended_at ?? today) }] : []
  })
  return due.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.entry.started_at.localeCompare(b.entry.started_at))[0] ?? null
}

// ---------------------------------------------------------------- what to show with the question

export type ReviewPoint = { id: string; at: string; value: number; before: boolean; noted: string[] }
export type ReviewSeries = { metric: MetricId; site: Site; unit: Unit; points: ReviewPoint[]; band: number | null }

/** The kinds of change noted at a check-in ("Period", "Stress"), in the check-in's own order. */
export function notedAt(s: Session): string[] {
  const tags: string[] = s.changes?.tags ?? []
  return CHANGE_GROUPS.filter((g) => g.chips.some((c) => tags.includes(c.tag) || c.more?.some((m) => tags.includes(m.tag)))).map((g) => g.label)
}

const COUNTS: string[] = ['blemishes', 'pigment_spots']
const withCheeks = (s: Session) => (s.result?.views?.length ?? 0) > 1
const metricOf = (s: Session, id: MetricId) => s.result?.metrics.find((m) => m.id === id)
const usable = (s: Session) => s.status === 'done' && s.measured !== false && Boolean(s.result?.quality.passed)

/**
 * One reading since the product started: the last check-in before the start, then every one after. Only check-ins
 * taken like the latest one (same capture and light; for counts, with or without cheek photos). The face is used
 * when it has the reading, else the close-up with the most check-ins.
 */
export function seriesFor(sessions: Session[], metric: MetricId, startedAt: string): ReviewSeries | null {
  const start = startedAt.slice(0, 10)
  const bySite = new Map<Site, Session[]>()
  for (const s of sessions) if (usable(s) && typeof metricOf(s, metric)?.value === 'number') bySite.set(s.site, [...(bySite.get(s.site) ?? []), s])
  const options = [...bySite.entries()].map(([site, list]) => {
    const sorted = [...list].sort((a, b) => a.created_at.localeCompare(b.created_at))
    const latest = sorted[sorted.length - 1]
    const alike = sorted.filter(
      (s) => s.capture_mode === latest.capture_mode && (s.light ?? 'room') === (latest.light ?? 'room') && (!COUNTS.includes(metric) || withCheeks(s) === withCheeks(latest)),
    )
    const day = (s: Session) => s.created_at.slice(0, 10)
    const after = alike.filter((s) => day(s) >= start)
    const before = alike.filter((s) => day(s) < start).slice(-1)
    return { site, used: after.length ? [...before, ...after] : [], latest }
  })
  const best = options.filter((o) => o.used.length).sort((a, b) => Number(b.site === 'face_full') - Number(a.site === 'face_full') || b.used.length - a.used.length)[0]
  if (!best) return null
  return {
    metric,
    site: best.site,
    unit: metricOf(best.latest, metric)!.unit,
    band: metricOf(best.latest, metric)?.mdc95 ?? null,
    points: best.used.map((s) => ({ id: s.id, at: s.created_at, value: metricOf(s, metric)!.value as number, before: s.created_at.slice(0, 10) < start, noted: notedAt(s) })),
  }
}

/** The first reading of the goal that has check-ins since the start. */
export function seriesForAim(sessions: Session[], aim: string, startedAt: string): ReviewSeries | null {
  for (const metric of readingsFor(aim)) {
    const s = seriesFor(sessions, metric, startedAt)
    if (s) return s
  }
  return null
}

/**
 * The start and the latest reading in one line, and whether the gap is more than the person's normal day-to-day
 * difference. `wanted` is the way people usually want the reading to go (-1 down, 1 up). Never says the product did it.
 */
export function changeLine(series: ReviewSeries, wanted: 1 | -1 | undefined, show: (v: number) => string): string {
  const first = series.points[0]
  const last = series.points[series.points.length - 1]
  const when = first.before ? 'at your last check-in before starting' : 'at your first check-in after starting'
  if (series.points.length < 2) return `${show(first.value)} ${when}. One more check-in and there is something to compare.`
  const gap = last.value - first.value
  const head = `${show(first.value)} ${when}, ${show(last.value)} now.`
  if (series.band === null) return `${head} Willow can’t yet tell whether that is more than your normal range.`
  // a gap of exactly the band is within it, whatever the decimals do in the subtraction
  if (Math.abs(gap) <= series.band + 1e-9) return `${head} That is within your normal range, so not a clear change.`
  const way = wanted === undefined ? '' : Math.sign(gap) === wanted ? ', in the direction people usually want' : ', the other way from what people usually want'
  return `${head} That is more than your normal range${way}.`
}

/**
 * Other products in use for the same reason: a change cannot be split between them. One with no reason said yet
 * counts by what it is made for, except a cleanser or sunscreen (the base of a routine).
 */
export function sharing(entries: RoutineEntry[], entry: RoutineEntry, aim: string): RoutineEntry[] {
  const reasons = (e: RoutineEntry) => (e.aims?.length ? e.aims : NEVER_ASKED.includes(e.category) ? [] : e.concerns)
  return entries.filter((e) => e.id !== entry.id && !e.ended_at && reasons(e).includes(aim))
}

/** The person's earlier answers about a goal Willow can't measure, oldest first. */
export const answersFor = (e: RoutineEntry, aim: string) => (e.aim_answers ?? []).filter((a) => a.aim === aim).sort((a, b) => a.week - b.week)
