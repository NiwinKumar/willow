/**
 * The check-in report: what one check-in says, reading by reading, in words (Progress › Overview). Pure (no data
 * layer), so plain-node tests can load it.
 *
 * Every line comes from code and the engine's own verdicts: a reading "changed" only when the engine said it moved
 * beyond the person's normal range since their baseline. On top of that verdict, code adds what the person cannot see
 * from one result: how many check-ins in a row it has held, whether it is back inside the range after being outside it,
 * and how it compares with the check-in just before (beyond the same normal range, or not). Gemini writes none of it.
 */
import type { Metric, MetricId, Session } from '../../data/types.ts'
import { METRIC_META } from '../../lib/metrics.ts'
import { CHANGE_WORDS, changeWay, verdictKind, type ChangeWay, type VerdictKind } from '../../lib/verdict.ts'
import { chartable, lightOf } from './lights.ts'
import { bandOf, metricOf } from './readingText.ts'

export type ReportRow = {
  id: MetricId
  label: string
  kind: VerdictKind
  /** the direction of a change beyond the range (kind 'changed' only) */
  way: ChangeWay | null
  /** the reading went down (−1) or up (+1) since the baseline; 0 or unknown */
  dir: -1 | 0 | 1
  /** check-ins in a row, ending at this one, with this same verdict (1: this one only) */
  streak: number
  /** beyond the range at the check-in before, inside it now */
  back: boolean
  /** against the check-in before: moved beyond the normal range, or stayed inside it; null when not comparable */
  sinceLast: 'moved' | 'same' | null
  /** the direction of that move */
  lastWay: ChangeWay | null
  /** this reading at every check-in from the baseline to this one (null: no reading), for a trend drawn without numbers */
  trend: (number | null)[]
  band: number | null
}

export type Report = {
  /** beyond the normal range since the baseline: improved first, then the other way, then shifted; longest-held first */
  changed: ReportRow[]
  /** back inside the normal range after being beyond it at the check-in before */
  back: ReportRow[]
  /** inside the normal range */
  steady: ReportRow[]
  /** read, but not compared yet (no normal range, or not compared this time) */
  waiting: ReportRow[]
  /** the usable check-in just before this one (same place, light and photo kind) */
  previous: Session | null
  /** usable check-ins from the baseline to this one, both counted */
  checkins: number
}

const WAY_ORDER: ChangeWay[] = ['improved', 'otherWay', 'shifted']
const usable = (s: Session) => Boolean(s.result?.quality.passed)

/** The report of `session` among its place's `sessions`, against `baseline` (the one it was compared with). */
export function checkinReport(session: Session, sessions: Session[], baseline: Session | null): Report {
  const series = chartable(sessions, session.capture_mode, lightOf(session))
    .filter((s) => usable(s) || s.id === session.id)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
  const idx = series.findIndex((s) => s.id === session.id)
  const upTo = idx >= 0 ? series.slice(0, idx + 1) : [session]
  const at = upTo.length - 1
  const b = baseline ? upTo.findIndex((s) => s.id === baseline.id) : -1
  const start = b >= 0 ? b : 0
  const previous = at > start || (at > 0 && b < 0) ? upTo[at - 1] : null

  const rows: ReportRow[] = (session.result?.metrics ?? [])
    .filter((m) => m.value !== null)
    .map((m) => {
      const kind = verdictKind(m, session)
      const way = kind === 'changed' ? changeWay(m) : null
      const same = (pm: Metric | null, ps: Session) => pm !== null && pm.value !== null && verdictKind(pm, ps) === kind && (kind !== 'changed' || changeWay(pm) === way)
      let streak = 1
      // never count the baseline itself: it is compared with nothing
      for (let j = at - 1; j > start; j--) {
        if (!same(metricOf(upTo[j], m.id), upTo[j])) break
        streak++
      }
      const pm = previous ? metricOf(previous, m.id) : null
      const back = kind === 'normal' && previous !== null && pm !== null && pm.value !== null && verdictKind(pm, previous) === 'changed'
      const band = bandOf(baseline, m.id, session)
      const d = pm?.value != null && m.value !== null ? m.value - pm.value : null
      const sinceLast = d === null || band === null ? null : Math.abs(d) > band ? 'moved' : 'same'
      return {
        id: m.id,
        label: METRIC_META[m.id]?.label ?? m.id,
        kind,
        way,
        dir: !m.delta ? 0 : m.delta < 0 ? -1 : 1,
        streak,
        back,
        sinceLast,
        lastWay: sinceLast === 'moved' && d !== null ? changeWay({ id: m.id, delta: d }) : null,
        trend: upTo.slice(start).map((s) => metricOf(s, m.id)?.value ?? null),
        band,
      } satisfies ReportRow
    })

  const changed = rows.filter((r) => r.kind === 'changed').sort((x, y) => WAY_ORDER.indexOf(x.way!) - WAY_ORDER.indexOf(y.way!) || y.streak - x.streak)
  return {
    changed,
    back: rows.filter((r) => r.back),
    steady: rows.filter((r) => r.kind === 'normal' && !r.back),
    waiting: rows.filter((r) => r.kind === 'notEnough' || r.kind === 'notCompared'),
    previous,
    checkins: upTo.length - start,
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** A changed reading in words: what moved since the start (in the metric's own words when it went the way people want). */
export function changedLine(r: ReportRow): string {
  const meta = METRIC_META[r.id]
  if (r.way === 'improved' && meta && r.dir) return `${cap(r.dir < 0 ? meta.decrease : meta.increase)} than at your start, beyond your normal range.`
  if (r.way === 'otherWay') return 'Moved the other way since your start, beyond your normal range.'
  return `${CHANGE_WORDS.shifted.label} since your start, beyond your normal range. No tone is better than another.`
}

/** How it has held, and how it compares with the check-in before (`before`: "4 Oct"). Null when there is nothing to add. */
export function heldLine(r: ReportRow, before: string | null): string | null {
  const step = !before || !r.sinceLast ? null : r.sinceLast === 'same' ? `a small step from ${before}` : r.lastWay === r.way || r.kind !== 'changed' ? `a clear move since ${before}` : `moved back since ${before}`
  if (r.kind === 'changed' && r.streak >= 2) return `Held for ${r.streak} check-ins in a row${step ? `; ${step}` : ''}.`
  if (r.kind === 'changed' && before) return `First time beyond your range${step ? `: ${step}` : ''}.`
  return step ? `${cap(step)}.` : null
}

/** "Dark spots, Redness and 2 more" */
export function namesLine(rows: Pick<ReportRow, 'label'>[], max = 3): string {
  const names = rows.map((r) => r.label)
  if (names.length <= max) return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`
}

/** Gemini's tips for the next check-in (validated: no new numbers); none for a baseline. */
export const nextTips = (s: Session): string[] => (s.is_baseline ? [] : (s.explanation?.next_steps ?? []).slice(0, 3))
