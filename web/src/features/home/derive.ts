/**
 * Home's read of the person's real sessions: who they are on Willow today (new, baseline without a normal
 * range, back after a gap, active), what today's check-in is doing, and the sentences built from verdicts.
 * Pure functions over api data; every number and name comes from a session or a routine entry.
 */
import type { Metric, MetricId, RoutineEntry, Session, Site } from '../../data/types'
import { baselineFor, inFlight, isUnmeasured, stalled } from '../../data/live.ts'
import { parseDate } from '../../lib/format.ts'
import { byGoalOrder, METRIC_META, SITE_LABEL } from '../../lib/metrics.ts'
import { CHANGE_WORDS, changeWay, verdictKind, type VerdictKind } from '../../lib/verdict.ts'

/** lib/api localDay (YYYY-MM-DD, local time), repeated so `npm test` can load this file (lib/api reads import.meta.env). */
const localDay = (d: Date = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** Back after this many days without a check-in when no check-in schedule is set (lib/schedule gapDaysFor). */
export const GAP_DAYS = 14
/** A baseline needs this many usable photos for a normal range (api baselines.NOISE_BAND_FRAMES). */
export const BAND_FRAMES = 3

export const dayOf = (iso: string) => localDay(parseDate(iso))
export const today = () => localDay()

export { inFlight, stalled }
/** Analysed, measured, and its photos passed the quality check: its numbers can be read. */
export const usable = (s: Session) => s.status === 'done' && !isUnmeasured(s) && Boolean(s.result?.quality.passed)

export function latest<T>(xs: T[], ok: (x: T) => boolean = () => true): T | null {
  for (let i = xs.length - 1; i >= 0; i--) if (ok(xs[i])) return xs[i]
  return null
}

/** Whole calendar days from a's local day to b's (or today). */
export function daysSince(iso: string, to: Date = new Date()): number {
  const a = parseDate(dayOf(iso))
  const b = parseDate(localDay(to))
  return Math.round((b.getTime() - a.getTime()) / 86_400_000)
}

export type PersonKind = 'new' | 'noBand' | 'gap' | 'active'
export type TodayKind = 'none' | 'measuring' | 'stalled' | 'failed' | 'rejected' | 'done'

/** One place the person tracks and its sessions, oldest first. */
export type Place = { site: Site; sessions: Session[] }

export type HomeRead = {
  /** The place Home speaks about: the first place (in the order given, the face first) that has a baseline. */
  site: Site
  /** That place's sessions, oldest first. */
  series: Session[]
  /** Latest session of that place whose numbers can be read (the one What changed and the hero speak about). */
  lead: Session | null
  /** The baseline the lead session is compared with (or that place's latest baseline). */
  baseline: Session | null
  baselineFrames: number | null
  hasBand: boolean
  person: PersonKind
  /** Today's session Home leads with (a running one, else that place's), and what it is doing. */
  todaySession: Session | null
  todayKind: TodayKind
  /** Latest session of any tracked place, any status (gap rule, "last check-in"). */
  last: Session | null
}

/**
 * Pick the place Home reads: a baseline on ANY tracked place means the person has started (a cheek-only
 * tracker is not "new"); the face leads when it has one, since its readings cover the most. `places` is in
 * preference order (Home passes the face first, then the tracked places).
 */
export function pickPlace(places: Place[]): Place {
  return (
    places.find((p) => p.sessions.some((s) => s.is_baseline)) ??
    places.find((p) => p.sessions.some(usable)) ??
    places.find((p) => p.sessions.length) ??
    places[0] ?? { site: 'face_full', sessions: [] }
  )
}

export function readHome(all: Session[], places: Place[], gapDays: number = GAP_DAYS): HomeRead {
  const { site, sessions: series } = pickPlace(places)
  const lead = latest(series, usable)
  const baseline = lead ? baselineFor(lead, series) : latest(series, (s) => s.is_baseline)
  // The lead's own baseline ref describes the baseline it was compared with (a demoted former baseline has
  // no ref of its own); the baseline's ref describes itself when it is the current one.
  const ref = baseline && lead?.baseline_ref?.session_id === baseline.id ? lead.baseline_ref : baseline?.baseline_ref
  const baselineFrames = baseline ? (ref?.frames ?? baseline.result?.frames_used ?? null) : null
  const hasBand = baseline ? (ref?.has_noise_band ?? (baselineFrames ?? 0) >= BAND_FRAMES) : false
  const last = places
    .map((p) => latest(p.sessions))
    .reduce<Session | null>((a, b) => (b && (!a || Date.parse(b.created_at) > Date.parse(a.created_at)) ? b : a), null)

  const t = today()
  const todays = all.filter((s) => dayOf(s.created_at) === t)
  // A running check-in leads, whatever the site; otherwise today's check-in of the place Home reads, otherwise any.
  const running = latest(todays, (s) => inFlight(s) && !stalled(s))
  const todaySession = running ?? latest(todays, (s) => s.site === site) ?? latest(todays)
  const todayKind: TodayKind = !todaySession
    ? 'none'
    : inFlight(todaySession)
      ? stalled(todaySession)
        ? 'stalled'
        : 'measuring'
      : todaySession.status === 'failed'
        ? 'failed'
        : todaySession.result && !todaySession.result.quality.passed
          ? 'rejected'
          : 'done'

  const person: PersonKind = !baseline ? 'new' : !hasBand ? 'noBand' : last && daysSince(last.created_at) >= gapDays ? 'gap' : 'active'
  return { site, series, lead, baseline, baselineFrames, hasBand, person, todaySession, todayKind, last }
}

/** Metrics in goal order (the person's goal metrics and their groups first), keeping the engine's order
 * otherwise. Skin tone is descriptive only: it never leads its group. */
export function byGoals(metrics: Metric[], goals: string[]): Metric[] {
  const cmp = byGoalOrder(goals)
  return metrics
    .map((m, i) => ({ m, i }))
    .sort((a, b) => cmp(a.m.id, b.m.id) || a.i - b.i)
    .map((x) => x.m)
}

export type VerdictSplit = { changed: Metric[]; normal: Metric[]; kinds: Map<MetricId, VerdictKind> }

export function splitVerdicts(s: Session, goals: string[]): VerdictSplit {
  const kinds = new Map<MetricId, VerdictKind>()
  const metrics = byGoals(s.result?.metrics ?? [], goals)
  for (const m of metrics) kinds.set(m.id, verdictKind(m, s))
  return { changed: metrics.filter((m) => kinds.get(m.id) === 'changed'), normal: metrics.filter((m) => kinds.get(m.id) === 'normal'), kinds }
}

/** "Dark spots", "dark spots and redness", "dark spots, redness and tone evenness" (first word capitalised by callers). */
export function listOf(metrics: Pick<Metric, 'id'>[], max = 3): string {
  const names = metrics.map((m) => lowerFirst(METRIC_META[m.id].label))
  const shown = names.length > max ? [...names.slice(0, max - 1), `${names.length - max + 1} more`] : names
  return shown.length <= 1 ? (shown[0] ?? '') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`
}

/** "Skin tone (ITA°)" -> "skin tone (ITA°)": only the first letter, so units keep their case. */
export const lowerFirst = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s)
export const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)

/** How many measured check-ins in a row (newest first, same capture mode) this metric changed the same way. */
export function runOf(metricId: MetricId, face: Session[], from: Session): number {
  const same = face.filter((s) => usable(s) && s.capture_mode === from.capture_mode && s.created_at <= from.created_at)
  const dir = from.result?.metrics.find((m) => m.id === metricId)?.direction
  let n = 0
  for (let i = same.length - 1; i >= 0; i--) {
    const m = same[i].result?.metrics.find((x) => x.id === metricId)
    if (!m || m.verdict !== 'real_change' || m.direction !== dir) break
    n++
  }
  return n
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']
export const countWord = (n: number) => WORDS[n] ?? String(n)

/** One verdict sentence for a measured session: what improved (or moved the other way), and what stayed within the normal range. */
export function verdictSentence(s: Session, goals: string[]): string | null {
  const { changed, normal, kinds } = splitVerdicts(s, goals)
  const compared = [...kinds.values()].filter((k) => k === 'changed' || k === 'normal').length
  if (compared === 0) return null
  if (changed.length === 0) return compared === kinds.size ? 'Everything measured stayed within your normal range.' : `${cap(listOf(normal))} stayed within your normal range.`
  // Grouped by the way they moved, the good news first: "Redness improved; tone evenness moved the other way".
  const groups = (['improved', 'otherWay', 'shifted'] as const).map((w) => ({ w, ms: changed.filter((m) => changeWay(m) === w) })).filter((g) => g.ms.length)
  const head = cap(groups.map((g) => `${listOf(g.ms)} ${CHANGE_WORDS[g.w].label.toLowerCase()}`).join('; ')) + ', beyond your normal range'
  if (normal.length === 0) return `${head}.`
  return changed.length + normal.length === kinds.size ? `${head}; everything else stayed within it.` : `${head}; ${listOf(normal)} stayed within it.`
}

/** Short product label for an orb: the key active named in the product, else the name up to its strength. */
export function shortName(e: Pick<RoutineEntry, 'custom_name' | 'brand' | 'key_actives' | 'category'>): string {
  let name = e.custom_name.trim()
  if (e.brand && name.toLowerCase().startsWith(e.brand.toLowerCase())) name = name.slice(e.brand.length).trim()
  const lower = name.toLowerCase()
  const active = e.key_actives.find((a) => a.name && lower.includes(a.name.toLowerCase()))
  if (active) return cap(active.name.split(/\s+/).slice(0, 2).join(' '))
  const words: string[] = []
  for (const w of name.split(/\s+/)) {
    if (/[\d%+]/.test(w)) break
    words.push(w)
  }
  // A trailing variant word says nothing about what the product is ("… Centella Cream Unscented").
  while (words.length > 2 && /^(unscented|scented|fragrance-?free|refill|mini|original)$/i.test(words[words.length - 1])) words.pop()
  // A name that starts with its strength ("1% Hyaluronic Sunscreen … & PA++++"): its first plain words.
  const out = (words.length ? words.slice(-2) : name.split(/\s+/).filter((w) => /^[\p{L}'-]+$/u.test(w)).slice(0, 2)).join(' ')
  return out || e.category || 'Product'
}

/**
 * A product's name in a list where two products may share a short name (two niacinamide serums both read
 * "Niacinamide"): the brand first, so every row can be told apart ("The Ordinary Niacinamide").
 */
export function brandedName(e: Pick<RoutineEntry, 'custom_name' | 'brand' | 'key_actives' | 'category'>): string {
  const short = shortName(e)
  const brand = e.brand?.trim()
  return brand && !short.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ${short}` : short
}

/** Short names for these entries, with the brand added only where two of them would otherwise read the same. */
export function distinctNames<T extends Pick<RoutineEntry, 'id' | 'custom_name' | 'brand' | 'key_actives' | 'category'>>(entries: T[]): Map<string, string> {
  const seen = new Map<string, number>()
  for (const e of entries) seen.set(shortName(e).toLowerCase(), (seen.get(shortName(e).toLowerCase()) ?? 0) + 1)
  return new Map(entries.map((e) => [e.id, (seen.get(shortName(e).toLowerCase()) ?? 0) > 1 ? brandedName(e) : shortName(e)]))
}

/** "week 7" of use, counted as everywhere else in Willow (the start's own week is week 1); days under two weeks. */
export function spanOfUse(days: number): string {
  return days < 14 ? `day ${Math.max(1, days)}` : `week ${Math.floor(days / 7) + 1}`
}

/** "a" or "an" before a word ("an azelaic night", "a glycolic night"). */
export const article = (word: string) => (/^[aeiou]/i.test(word.trim()) ? 'an' : 'a')

/** Orb colours by category (the design's palette: cleanser sky, serum leaf, moisturiser pink, treatment ember-free coral, acids violet). */
const ORB: Record<string, [string, string, string]> = {
  clean: ['#9CD3FF', '#3D7BFF', '#1A3E99'],
  niac: ['#B8E986', '#4FB866', '#1F6B3A'],
  moist: ['#FFC2DF', '#F25FA8', '#8E2560'],
  ret: ['#FFB27A', '#FF6B4A', '#9A3218'],
  gly: ['#D8B8FF', '#7A5CFF', '#3B2A99'],
}
const CATEGORY_ORB: Record<string, keyof typeof ORB> = {
  cleanser: 'clean',
  serum: 'niac',
  moisturizer: 'moist',
  eye_care: 'moist',
  treatment: 'ret',
  sunscreen: 'ret',
  toner: 'gly',
  exfoliant: 'gly',
  mask: 'gly',
}
export function orbColours(e: Pick<RoutineEntry, 'category' | 'id' | 'key_actives'>): [string, string, string] {
  // The active decides first (a retinoid serum reads as a retinoid), then the category.
  const actives = e.key_actives.map((a) => a.name.toLowerCase()).join(' ')
  const byActive: keyof typeof ORB | null = /retin|adapalene|tretinoin/.test(actives) ? 'ret' : /glycolic|lactic|salicylic|mandelic|azelaic/.test(actives) ? 'gly' : /niacinamide/.test(actives) ? 'niac' : null
  const k = byActive ?? CATEGORY_ORB[e.category]
  if (k) return ORB[k]
  const keys = Object.keys(ORB) as (keyof typeof ORB)[]
  let h = 0
  for (const c of e.id) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return ORB[keys[h % keys.length]]
}

/** Square colour beside a metric (aura only, never data; ember is reserved for Changed, tone is never a skin swatch). */
export function metricAura(id: MetricId): string {
  const hue: Record<string, [string, string]> = {
    tone_pigment: ['#FFB27A', '#F8D7B8'],
    redness: ['#F25FA8', '#F6D3E3'],
    clarity: ['#4FB866', '#D5EBC6'],
    texture_pores: ['#D8B8FF', '#EDE3FF'],
    lines: ['#7A5CFF', '#E3DCFF'],
    eye_area: ['#9CD3FF', '#E6F3FF'],
    oil_glow: ['#B8E986', '#EEF8DF'],
  }
  const [a, b] = id === 'tone_ita' ? ['#B8B5AE', '#ECEBE7'] : id === 'tone_evenness' ? ['#3D7BFF', '#CFE2F6'] : hue[METRIC_META[id].group]
  return `radial-gradient(90% 75% at 50% 100%, ${a} 0%, ${b} 70%, #F2F1EE 95%)`
}

export const SITE_SHORT = SITE_LABEL

/** "15 Oct", "Today", "Yesterday". */
export function shortDay(iso: string): string {
  const d = daysSince(iso)
  if (d === 0) return 'Today'
  if (d === 1) return 'Yesterday'
  return parseDate(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

export const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

/** A product gets its first read once it has been in use two weeks and has two check-ins since it started (lib/outcome.ts outcomeFor). */
export const FIRST_READ_DAYS = 14
export const FIRST_READ_CHECKINS = 2

/**
 * Measured check-ins since a product started, on the place that has the most of them among `sites` (the
 * places that measure what it targets): the count lib/outcome.ts waits for before a first read. Baselines
 * and photos that failed the quality check do not count; `asOf` ends the count (the demo journey's last day).
 */
export function checkInsSince(startedAt: string, sites: Site[], sessions: Session[], asOf?: number): number {
  const start = parseDate(startedAt).getTime()
  const end = asOf ?? Infinity
  const counts = sites.map((site) => sessions.filter((s) => s.site === site && usable(s) && !s.is_baseline && Date.parse(s.created_at) >= start && Date.parse(s.created_at) <= end).length)
  return counts.length ? Math.max(...counts) : 0
}

/** How far a product is toward its first read: days and check-ins, each capped at what is needed, and the share done (0 to 1, the slower of the two). */
export function firstRead(days: number, checkIns: number): { days: number; checkIns: number; share: number; daysLeft: number } {
  const d = Math.min(Math.max(0, days), FIRST_READ_DAYS)
  const c = Math.min(Math.max(0, checkIns), FIRST_READ_CHECKINS)
  return { days: d, checkIns: c, share: Math.min(d / FIRST_READ_DAYS, c / FIRST_READ_CHECKINS), daysLeft: FIRST_READ_DAYS - d }
}

/** The greeting for a local hour: morning from 5:00, afternoon from 12:00, evening from 18:00 until 5:00
 * (00:40 is still the evening before, never "Good morning"). */
export const greetingAt = (hour: number) => (hour >= 5 && hour < 12 ? 'Good morning' : hour >= 12 && hour < 18 ? 'Good afternoon' : 'Good evening')

/** The weekly recap line to show: trimmed, and nothing when the api sent none (null, empty, not text). */
export function recapLine(recap: unknown): string | null {
  return typeof recap === 'string' && recap.trim() ? recap.trim() : null
}

/**
 * For a person with no check-in of their own yet whose only sessions are judge sample runs: how many sample
 * runs finished (Home then points to Progress instead of saying "No check-ins yet"). Zero otherwise.
 */
export function sampleRunsOnly(person: HomeRead['person'], all: Session[]): number {
  if (person !== 'new') return 0
  return all.filter((s) => s.sample_id && s.status === 'done').length
}
