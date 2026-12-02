/**
 * Whether products the routine check names really meet: by the days the person said they use each, and by what
 * they ticked. A warning about timing is only shown as one when they meet; until the days are said, Willow asks
 * for them. Pure, so `npm test` reads it without the app.
 */
import type { RoutineCheck, RoutineEntry, RoutineLogDay, RoutineSchedule } from '../../data/types'

/** How far back the ticks are read. */
export const TICK_DAYS = 14

type Slot = 'am' | 'pm'
export type Together = 'slot' | 'day'
export type Conflict = RoutineCheck['conflicts'][number]
export type Timed = Conflict & {
  /** 'check': they meet (or it doesn't depend on timing). 'ask': the days aren't said yet. */
  state: 'check' | 'ask'
  /** Days in the ticks read when they were used together. */
  ticked: number
  /** Their days keep them apart, but the ticks show them together. */
  againstPlan?: boolean
}

const DAY = 86_400_000
const dayNum = (d: string) => Math.round(Date.parse(`${d.slice(0, 10)}T00:00:00Z`) / DAY)
export const dayAfter = (d: string, n: number) => new Date((dayNum(d) + n) * DAY).toISOString().slice(0, 10)
/** 0 = Monday .. 6 = Sunday, as the api counts. */
export const weekdayNum = (d: string) => (new Date(dayNum(d) * DAY).getUTCDay() + 6) % 7

/** Is `day` a use day for this schedule? (No schedule: every day.) */
export function usesOn(s: RoutineSchedule | null | undefined, day: string): boolean {
  if (!s || s.kind === 'daily') return true
  if (s.kind === 'alternate') return (((dayNum(day) - dayNum(s.anchor)) % 2) + 2) % 2 === 0
  return (s.days ?? []).includes(weekdayNum(day))
}

/** Has the person said how often they use it? (An empty schedule reads as every day, but nobody said so.) */
export const saidDays = (e: Pick<RoutineEntry, 'schedule'>) => Boolean(e.schedule)

/** The day's uses, by product: which of `ids` were used, and together in what way. */
function meet(used: Record<string, readonly Slot[] | undefined>, ids: string[], together: Together): boolean {
  if (together === 'day') return ids.filter((id) => used[id]?.length).length >= 2
  return (['am', 'pm'] as const).some((s) => ids.filter((id) => used[id]?.includes(s)).length >= 2)
}

export function tickedTogether(days: RoutineLogDay[], ids: string[], together: Together, from = ''): number {
  return days.filter((d) => d.date >= from && meet(d.used, ids, together)).length
}

export type WeekDay = { day: string; /** Slots each product is used in; null: its days aren't said. */ used: Record<string, Slot[] | null> }

/** The next seven days, product by product. */
export function weekAhead(entries: RoutineEntry[], today: string): WeekDay[] {
  return Array.from({ length: 7 }, (_, i) => {
    const day = dayAfter(today, i)
    const used = Object.fromEntries(entries.map((e) => [e.id, !saidDays(e) ? null : e.started_at.slice(0, 10) <= day && usesOn(e.schedule, day) ? e.slots : []]))
    return { day, used }
  })
}

/** The days of the week ahead on which any of these groups of products meet. */
export function meetingDays(week: WeekDay[], groups: string[][], together: Together): string[] {
  return week.filter((w) => groups.some((ids) => meet(Object.fromEntries(ids.map((id) => [id, w.used[id] ?? []])), ids, together))).map((w) => w.day)
}

const live = (entries: RoutineEntry[], ids: string[]) => ids.map((id) => entries.find((e) => e.id === id && !e.ended_at)).filter((e): e is RoutineEntry => Boolean(e))

/**
 * The routine check's conflicts as they stand for this person. A timing finding between products whose days are
 * not all said waits ('ask') unless the ticks, or the days that are said, already put two of them together. A pair
 * the days keep apart comes back when the ticks since those days were set show them together.
 */
export function timedConflicts(check: RoutineCheck | undefined, entries: RoutineEntry[], days: RoutineLogDay[], today: string): Timed[] {
  const out: Timed[] = []
  for (const c of check?.conflicts ?? []) {
    const products = live(entries, c.products)
    const together = c.together
    if (!together || c.severity === 'info' || products.length < 2) {
      out.push({ ...c, state: 'check', ticked: 0 })
      continue
    }
    const ids = products.map((e) => e.id)
    const ticked = tickedTogether(days, ids, together)
    const said = products.filter(saidDays)
    const meets = said.length === products.length || ticked > 0 || (said.length >= 2 && meetingDays(weekAhead(said, today), [said.map((e) => e.id)], together).length > 0)
    out.push({ ...c, state: meets ? 'check' : 'ask', ticked })
  }
  for (const k of check?.kept_apart ?? []) {
    const products = live(entries, k.products)
    if (products.length < 2) continue
    // ticks from before the days were set show the old habit, not a break from the new one
    const from = products.map((e) => e.schedule?.anchor.slice(0, 10) ?? '').sort().at(-1) ?? ''
    const ticked = tickedTogether(days, products.map((e) => e.id), k.together ?? 'slot', from)
    if (ticked) out.push({ ...k, state: 'check', ticked, againstPlan: true })
  }
  return out
}

/** A pairing the person should see on a product's row: between two or more products in use, not an info note. */
export const isPairing = (c: Timed, entries: RoutineEntry[]) => c.severity !== 'info' && live(entries, c.products).length >= 2

/** What each product's row says: check this, or tell Willow your days. */
export function rowStates(timed: Timed[], entries: RoutineEntry[]): Record<string, 'check' | 'ask'> {
  const out: Record<string, 'check' | 'ask'> = {}
  for (const c of timed)
    if (isPairing(c, entries))
      for (const e of live(entries, c.products)) if (out[e.id] !== 'check') out[e.id] = c.state
  return out
}

export type Group = {
  issue: string
  suggestion: string
  source: Conflict['source']
  together?: Together
  state: Timed['state']
  ticked: number
  againstPlan: boolean
  /** Each finding's products; `products` is all of them. */
  sets: string[][]
  products: string[]
}

/** One product's findings, the same warning said once however many partners it has. */
export function groupsFor(timed: Timed[], entries: RoutineEntry[], id: string): Group[] {
  const out = new Map<string, Group>()
  for (const c of timed) {
    if (!isPairing(c, entries) || !c.products.includes(id)) continue
    const ids = live(entries, c.products).map((e) => e.id)
    const key = `${c.issue}|${c.state}|${c.againstPlan ?? false}`
    const g = out.get(key)
    if (g) {
      g.sets.push(ids)
      g.products = [...new Set([...g.products, ...ids])]
      g.ticked = Math.max(g.ticked, c.ticked)
    } else out.set(key, { issue: c.issue, suggestion: c.suggestion, source: c.source, together: c.together, state: c.state, ticked: c.ticked, againstPlan: c.againstPlan ?? false, sets: [ids], products: ids })
  }
  return [...out.values()].sort((a, b) => Number(b.state === 'check') - Number(a.state === 'check'))
}

const WEEKDAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const list = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? ''))
const dayCount = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`

/** Why this one is on the list, from the person's own days and ticks. */
export function whyLines(g: Group, entries: RoutineEntry[], days: RoutineLogDay[], today: string, nameOf: (e: RoutineEntry) => string): string[] {
  const products = live(entries, g.products)
  if (!g.together) return ['This one doesn’t depend on which days you use them.']
  if (g.againstPlan) return [`Your days keep these apart, but you ticked them together on ${dayCount(g.ticked)} since you set them.`]
  const unsaid = products.filter((e) => !saidDays(e)).map(nameOf)
  if (g.state === 'ask') return [`Willow doesn’t know how often you use ${list(unsaid)}, so this isn’t flagged yet.`]
  const out: string[] = []
  const meets = meetingDays(weekAhead(products, today), g.sets, g.together)
  if (meets.length === 7) out.push('Your days put them together every day.')
  else if (meets.length) out.push(`Your days put them together on ${list(meets.map((d) => WEEKDAY[weekdayNum(d)]))} this week.`)
  else if (!unsaid.length && g.together === 'day') out.push('They never share a day, but between them there is no day without an exfoliating product.')
  if (g.ticked) out.push(`You ticked them together on ${dayCount(g.ticked)} of the last ${TICK_DAYS}.`)
  else if (days.some((d) => products.some((e) => d.used[e.id]?.length))) out.push(`Your ticks don’t show them together in the last ${TICK_DAYS} days.`)
  if (unsaid.length) out.push(unsaid.length === products.length ? 'You haven’t said how often you use these yet. Set it below.' : `How often you use ${list(unsaid)} isn’t said yet.`)
  return out
}
