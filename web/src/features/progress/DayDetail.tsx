import { CalendarDays, ChevronLeft, ChevronRight, Images, StickyNote } from 'lucide-react'
import { cloneElement, isValidElement, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'

import { useShell } from '../../components/shell/ShellContext'
import { Button, ButtonLink } from '../../components/ui/Button'
import { EmptyState } from '../../components/ui/EmptyState'
import { SegmentedControl } from '../../components/ui/SegmentedControl'
import { Sheet } from '../../components/ui/Sheet'
import { Disclaimer } from '../../components/willow/Disclaimer'
import { useOwner } from '../../data/hooks'
import { useCheckin } from '../../data/useCheckin'
import { nextScheduled } from '../../lib/schedule'
import { SITE_ORDER, stalled } from '../../data/live'
import type { Metric, MetricId, RoutineEntry, Session } from '../../data/types'
import { enterDemo, useData } from '../../data/useData'
import { ApiError, api } from '../../lib/api'
import { clockOf, fmtDate, parseDate, plural } from '../../lib/format'
import { METRIC_META, SITE_LABEL } from '../../lib/metrics'
import { useAuth } from '../../lib/useAuth'
import { readableWarnings } from '../../lib/warnings'
import { changeLines } from '../../lib/verdict'
import { BaselineDialog } from './BaselineDialog'
import { EvidenceCompare } from './EvidenceCompare'
import { evidenceReadings, evidenceRef } from './evidence'
import { NextAction, ReadingWords } from './ExplanationCard'
import { NextSteps, ReportCard, Sources, Step } from './CheckinReport'
import { PatternsCard } from './PatternsCard'
import { checkinReport, namesLine } from './report'
import { MadeBy } from './MadeBy'
import { MetricTile, type Trend } from './MetricCard'
import { metricSeries } from './series'
import { MetricSheet } from './MetricSheet'
import { DAY_HERO, DAY_RANK, baselineFor, dayOf, referenceFor, canBeBaseline, lightOf, counts, daySession, dayStatus, metricQuestion, optionLabel, orderMetrics, photoExpired, retryable, sessionState } from './model'
import { Page, StatusCard, TomorrowSheet } from './parts'
import { PhotoPanel } from './PhotoPanel'
import { RejectedPhotos, UnmeasuredPhotos } from './photos'
import { SampleNext } from './SampleNext'
import { useAnyPhotoLoads } from './useImageStatus'
import { NOTE_DOT, productName, rejectNote, routineNotes, sessionNotes } from './timeline'
import { useSessionView } from './useSessionView'
import { ShareButton } from './ShareButton'
import { SpotDiaryBody } from './SpotsPage'
import { resultShare } from '../../lib/share'

const NONE: Session[] = []
const TOMORROW_KEY = 'willow.tomorrowShown'
const isMeasured = (st: string) => st === 'compared' || st === 'baseline' || st === 'former'

/** Why some readings of a place are missing: the engine's notes that name them ("Pores need a closer photo…"), else "Not read this time: Pores." */
function unreadLine(s: Session, unread: Metric[]): string {
  const labels = unread.map((m) => METRIC_META[m.id].label)
  const notes = readableWarnings(s.result).filter((w) => labels.some((l) => w.toLowerCase().startsWith(l.toLowerCase())))
  const left = labels.filter((l) => !notes.some((w) => w.toLowerCase().includes(l.toLowerCase())))
  const lines = [...notes.map((w) => (/[.!?]$/.test(w) ? w : `${w}.`)), ...(left.length ? [`Not read this time: ${left.join(', ')}.`] : [])]
  return lines.join(' ')
}

/**
 * A day's result (design "Day detail"), the one result page, for every place at once: one check-in per place
 * (?session= picks it for its place, else the place's latest analysed one), the insights, the readings grouped by
 * place (tap one for its detail, ?metric= and ?place=), then each place's photo with its spots and areas.
 */
export function DayDetail({ day, byDay, entries, calendar, latest = false }: { day: string; byDay: Map<string, Session[]>; entries: RoutineEntry[]; /** the month grid of every check-in, opened from the header */ calendar: ReactNode; /** /progress without a day: the latest check-in */ latest?: boolean }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const data = useData()
  const shell = useShell()
  const list = byDay.get(day) ?? NONE
  const picked = list.find((s) => s.id === params.get('session')) ?? null
  const qSite = params.get('site')
  const shown = SITE_ORDER.filter((p) => list.some((s) => s.site === p)).map((p) => (picked?.site === p ? picked : daySession(list.filter((s) => s.site === p))))
  const primary = picked ?? shown.find((s) => s.site === qSite) ?? shown[0] ?? null
  const multi = shown.length > 1
  // Each place's check-ins: a baseline and a comparison are always within one place.
  const seriesOf = (s: Session) => data.series(s.site)?.sessions ?? NONE
  const baseOf = (s: Session) => baselineFor(s, seriesOf(s))
  // A reading's check-ins up to this one, for its tile's trend line (against the baseline it was compared with).
  const trendOf = (s: Session, id: MetricId, ref: Session | null): Trend | null => {
    const series = metricSeries(seriesOf(s), s.capture_mode, id, ref ?? baseOf(s), lightOf(s))
    const upTo = series.sessions.findIndex((x) => x.id === s.id)
    if (upTo < 0) return null
    const values = series.points.slice(0, upTo + 1).map((p) => p.value)
    return { values, baseIndex: series.baseIndex !== null && series.baseIndex >= 0 && series.baseIndex <= upTo ? series.baseIndex : null, band: series.band }
  }
  const daysSorted = useMemo(() => [...byDay.keys()].sort(), [byDay])
  const di = daysSorted.indexOf(day)
  const prevDay = di > 0 ? daysSorted[di - 1] : null
  const nextDay = di >= 0 && di < daysSorted.length - 1 ? daysSorted[di + 1] : null
  const [asking, setAsking] = useState<Session | null>(null)
  // The place shown below the day (Face / Cheek close-up): one switch for its insights, photo and readings.
  const [placeId, setPlaceId] = useState<string | null>(null)
  const date = parseDate(day)

  // Still measuring: the DataProvider reads each such session again (backing off) until the api answers; a
  // session stuck for 10 min will not move by waiting, so it stops there (data/live.ts stalled).

  // Metric detail in the URL (?metric= and the place it was read at, ?place=); opening pushes, so Back closes it.
  const metricId = params.get('metric') as MetricId | null
  const qPlace = params.get('place') ?? picked?.site ?? null
  const showMetric = (s: Session, id: MetricId) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p)
        n.set('metric', id)
        n.set('place', s.site)
        return n
      },
      { state: { ...(location.state as object | null), sheet: true } },
    )
  const closeSheet = (key: 'metric' | 'compare') => {
    if ((location.state as { sheet?: boolean } | null)?.sheet) navigate(-1)
    else
      setParams(
        (p) => {
          const n = new URLSearchParams(p)
          n.delete(key)
          n.delete('place')
          return n
        },
        { replace: true, state: location.state },
      )
  }
  const closeMetric = () => closeSheet('metric')
  // Compare photos on a reading in the URL (?compare= and ?place=). Only the metric sheet's "See it on your photos"
  // sets it, replacing that sheet's ?metric= (one history entry, the sheet's own), so closing it returns to the day.
  const compareId = params.get('compare') as MetricId | null
  const compareSite = params.get('place') ?? picked?.site ?? null

  // "Same time next week?" once after a face check-in of the person's own (the check-in flow lands on
  // ?from=check-in). Never after a sample run: those are someone else's photos, with no next check-in.
  const [tomorrow, setTomorrow] = useState(false)
  const fromCheckIn = params.get('from') === 'check-in'
  const face = shown.find((s) => s.site === 'face_full' && !s.sample_id) ?? null
  const schedule = useCheckin()
  const nextCheckIn = useMemo(() => (schedule ? nextScheduled(schedule, new Date(), true) : null), [schedule])
  useEffect(() => {
    if (!fromCheckIn) return
    let seen: string[] = []
    try {
      seen = JSON.parse(sessionStorage.getItem(TOMORROW_KEY) ?? '[]') as string[]
    } catch {
      /* private mode */
    }
    const t = window.setTimeout(() => {
      if (face && sessionState(face) !== 'pending' && !seen.includes(face.id)) {
        setTomorrow(true)
        try {
          sessionStorage.setItem(TOMORROW_KEY, JSON.stringify([...seen.slice(-20), face.id]))
        } catch {
          /* private mode */
        }
      }
      setParams(
        (p) => {
          const n = new URLSearchParams(p)
          n.delete('from')
          return n
        },
        { replace: true, state: location.state },
      )
    }, 1400)
    return () => window.clearTimeout(t)
  }, [fromCheckIn, face, setParams, location.state])
  const go = (d: string) => navigate(`/progress/${d}`, { replace: true })

  const [calOpen, setCalOpen] = useState(false)
  const [now] = useState(Date.now)
  // ← and → step check-in days (not while typing, with a modifier held, or with a sheet open)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || document.querySelector('dialog[open]')) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.closest('[role="radiogroup"],[role="slider"]'))) return
      const to = e.key === 'ArrowLeft' ? prevDay : e.key === 'ArrowRight' ? nextDay : null
      if (!to) return
      // after every other listener: an open spot on the photo steps its own spots (and marks the key handled)
      window.setTimeout(() => {
        if (!e.defaultPrevented) navigate(`/progress/${to}`, { replace: true })
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [prevDay, nextDay, navigate])
  const [calDay, setCalDay] = useState(day)
  if (calDay !== day) {
    setCalDay(day)
    setCalOpen(false)
  }
  // ‹ › step from check-in day to check-in day; the calendar jumps further. The tabs sit beside them.
  const header = (tabs?: ReactNode, sub?: ReactNode) => (
    // phones: the date with ‹ › beside it, the tabs full width below; wide screens: tabs and ‹ › on the right
    <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
      <div className="order-1 flex min-w-0 flex-1 flex-col gap-1">
        <h1 className="m-0 font-serif text-[clamp(28px,2.6vw,38px)] leading-[.95] font-normal tracking-[-0.01em]">
          {date.toLocaleDateString('en-GB', { weekday: 'long' })}, <span className="italic">{date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}</span>
        </h1>
        {sub ? <p className="m-0 text-[13px] leading-[1.35] text-ink-2">{sub}</p> : null}
      </div>
      {tabs ? <div className="order-3 w-full overflow-x-auto no-scrollbar lg:order-2 lg:w-auto">{tabs}</div> : null}
      <div className="order-2 lg:order-3">
        <nav aria-label="Check-in days" className="flex items-center gap-1 rounded-pill bg-white/55 p-1 backdrop-blur-[12px]">
          <button type="button" onClick={() => prevDay && go(prevDay)} disabled={!prevDay} aria-label={prevDay ? `Check-in before: ${fmtDate(prevDay)}` : 'No earlier check-in'} title={prevDay ? `${fmtDate(prevDay)} (←)` : undefined} className="grid size-9 place-items-center rounded-full transition-[background,scale] duration-200 hover:bg-white active:scale-90 disabled:opacity-35 disabled:hover:bg-transparent">
            <ChevronLeft size={17} strokeWidth={1.8} aria-hidden />
          </button>
          <button type="button" onClick={() => setCalOpen(true)} aria-label="Open the calendar" title="Calendar" className="grid size-9 place-items-center rounded-full transition-[background,scale] duration-200 hover:bg-white active:scale-90">
            <CalendarDays size={16} strokeWidth={1.8} aria-hidden />
          </button>
          <button type="button" onClick={() => nextDay && go(nextDay)} disabled={!nextDay} aria-label={nextDay ? `Check-in after: ${fmtDate(nextDay)}` : 'No later check-in'} title={nextDay ? `${fmtDate(nextDay)} (→)` : undefined} className="grid size-9 place-items-center rounded-full transition-[background,scale] duration-200 hover:bg-white active:scale-90 disabled:opacity-35 disabled:hover:bg-transparent">
            <ChevronRight size={17} strokeWidth={1.8} aria-hidden />
          </button>
        </nav>
      </div>
      <Sheet open={calOpen} onClose={() => setCalOpen(false)} title="Your check-ins" variant="modal" size="sm">
        {/* picking a day navigates; the sheet closes with the page change (below) */}
        {calendar}
      </Sheet>
    </header>
  )

  if (!primary)
    return (
      <Page label="Day detail">
        {header()}
        {params.get('session') && data.mode !== 'demo' ? (
          // a shared or bookmarked result link opened outside the account (or the demo) it came from (Dec 2 juror)
          <EmptyState
            title="This check-in isn’t in this account"
            body="Check-ins are private: a result link opens only for the account that took it. Links from the guided tour are Mei’s, a simulated person, and open in her demo journey."
            action={
              <span className="flex flex-wrap gap-2">
                <Button size="sm" onClick={enterDemo}>
                  Open it in Mei’s journey
                </Button>
                <ButtonLink to="/progress" variant="outline" size="sm">
                  Your calendar
                </ButtonLink>
              </span>
            }
          />
        ) : (
          <EmptyState title="No check-in on this day" body="Pick a coloured day in the calendar." action={<ButtonLink to="/progress">Back to the calendar</ButtonLink>} />
        )}
      </Page>
    )

  const placeOf = (s: Session) => SITE_LABEL[s.site]
  const states = shown.map((s) => ({ s, st: sessionState(s) }))
  const status = DAY_RANK.find((k) => shown.some((s) => dayStatus(s) === k)) ?? 'other'
  const [heroBg, heroGlow] = DAY_HERO[status]

  const started = entries.filter((e) => e.started_at.slice(0, 10) === day)
  const notes = [
    ...started.map((e) => ({
      text: `Started ${productName(e)}`,
      dot: NOTE_DOT.routine,
    })),
    ...shown.flatMap((s) =>
      sessionNotes(s)
        .filter((n) => n.kind !== 'note' && n.kind !== 'changes')
        .map((n) => (multi ? { ...n, text: `${placeOf(s)}: ${n.text}` } : n)),
    ),
  ]

  // Every reading of the day in one grid, in goal order; a metric read at two places is named with its place.
  const items = states.filter((x) => isMeasured(x.st)).flatMap((x) => (x.s.result?.metrics ?? []).map((m) => ({ m, s: x.s, st: x.st })))
  const ownerOf = new Map(items.map((i) => [i.m, i]))
  const byGoal = orderMetrics(
    items.map((i) => i.m),
    data.goals,
  ).map((m) => ownerOf.get(m)!)
  // The same metric at two places sits side by side, where it first comes in goal order.
  const firstAt = new Map<MetricId, number>()
  byGoal.forEach((i, k) => {
    if (!firstAt.has(i.m.id)) firstAt.set(i.m.id, k)
  })
  const ordered = [...byGoal].sort((a, b) => firstAt.get(a.m.id)! - firstAt.get(b.m.id)!)
  // On screen the readings are grouped by place (a heading per place when there are several), so "Dark spots"
  // on the face and on the cheek close-up never look like one reading twice. A metric with no reading has no
  // tile: one quiet line under its place says why (the engine's note), or that it was not read.
  const readings = states
    .filter((x) => isMeasured(x.st))
    .map((x) => {
      const own = byGoal.filter((i) => i.s === x.s)
      return { s: x.s, st: x.st, read: own.filter((i) => i.m.value !== null), unread: own.filter((i) => i.m.value === null).map((i) => i.m) }
    })
  const open = ordered.find((i) => i.m.id === metricId && i.s.site === qPlace) ?? ordered.find((i) => i.m.id === metricId) ?? null
  const sheetSession = open?.s ?? primary
  const sheetBase = baseOf(sheetSession)
  const sheetRef = sheetSession.is_baseline ? sheetSession : open ? referenceFor(open.m.id, sheetSession, sheetBase, seriesOf(sheetSession)) : sheetBase
  const sheetRefLabel = sheetRef && sheetRef !== sheetBase && sheetRef !== sheetSession ? `Check-in, ${fmtDate(sheetRef.created_at) === fmtDate(sheetSession.created_at) ? clockOf(sheetRef.created_at) : fmtDate(sheetRef.created_at)}` : 'Baseline'

  const checkIn = () => shell.openCheckIn()
  const measureAgain = (s: Session) => navigate(`/check-in?session=${s.id}`, { state: { background: location } })
  // Under the insights: what to do next. "Check in again" once for the day, not once per place.
  const nextFor = (s: Session, st: string, first: boolean): ReactNode[] => {
    // Sample photos: the next step is the next sample (a comparison), or the person's own check-in.
    if (s.sample_id && (st === 'baseline' || st === 'compared')) return first ? [<SampleNext key="s" session={s} onOwn={checkIn} />] : []
    const again = (text: string) =>
      first ? [
        <NextAction key="c" onClick={checkIn}>
          {text}
        </NextAction>,
      ] : []
    if (st === 'compared') return again('Check in again, same light and distance')
    if (st === 'baseline')
      return [
        ...again((s.result?.frames_used ?? 0) >= 3 ? 'Next check-in: same light and distance' : 'Check in again with more photos'),
        ...(first ? [
          <NextAction key="r" to="/routine">
            Add the products you’re starting
          </NextAction>,
        ] : []),
      ]
    if (st === 'rejected')
      return [
        <NextAction key="c" onClick={checkIn}>
          Retake this check-in
        </NextAction>,
      ]
    if (st === 'unmeasured')
      return [
        <NextAction key="f" onClick={checkIn}>
          Check in instead
        </NextAction>,
      ]
    return []
  }
  const told = states.filter((x) => x.st !== 'pending' && x.st !== 'failed')
  // Tabs: the report (Overview) and one per place with readings, where the numbers are (?tab=<site>). A reading's
  // photo comparison (?compare=) opens its place's tab.
  const placeTabs = states.filter((x) => isMeasured(x.st) || x.st === 'rejected' || x.st === 'unmeasured').map((x) => x.s)
  const qTab = compareId ? compareSite : params.get('tab')
  const tab = placeTabs.find((x) => x.site === qTab)?.site ?? 'overview'
  const setTab = (t: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p)
        if (t === 'overview') n.delete('tab')
        else n.set('tab', t)
        return n
      },
      { replace: true, state: location.state },
    )
  const tabs = placeTabs.length ? <SegmentedControl label="Show" frosted className="[&>button]:px-4 [&>button]:text-[14px]" options={[{ value: 'overview', label: 'Overview' }, ...placeTabs.map((x) => ({ value: x.site as string, label: placeOf(x) }))]} value={tab} onChange={setTab} /> : null
  // The report's place on a day with several: the picked one (a switch in the report), else the first.
  const place = told.find((x) => x.s.id === placeId)?.s.id ?? told.find((x) => x.s.id === primary.id)?.s.id ?? told[0]?.s.id ?? null
  const cur = told.find((x) => x.s.id === place) ?? null
  const curBase = cur ? baseOf(cur.s) : null
  const report = cur ? checkinReport(cur.s, seriesOf(cur.s), cur.s.is_baseline ? cur.s : curBase) : null
  const madeFor = readings.find((x) => x.s.id === place) ?? null
  const reportSwitch = told.length > 1 ? <SegmentedControl label="Report for" size="sm" options={told.map((x) => ({ value: x.s.id, label: placeOf(x.s) }))} value={place ?? told[0].s.id} onChange={setPlaceId} /> : null
  const describe = (s: Session, st: string) => (st === 'compared' ? [...changeLines(s).map((l) => l.text), `${counts(s).normal} within normal range`].join(', ') : st === 'baseline' ? 'it is my baseline' : st === 'rejected' ? 'the photos could not be measured' : 'it was not compared')
  const askDay = () =>
    shell.openAdvisor(
      `Help me read my check-in from ${fmtDate(primary.created_at, { day: 'numeric', month: 'long' })}: ${states.map((x) => (multi ? `${placeOf(x.s).toLowerCase()}: ${describe(x.s, x.st)}` : describe(x.s, x.st))).join('; ')}${started.length ? `. I started ${started.map(productName).join(' and ')} that day` : ''}.`,
      `Check-in · ${fmtDate(primary.created_at)}`,
    )
  // What to do next, from code: what this report found, then the day's own next step.
  const steps: ReactNode[] = []
  if (cur && report && cur.st === 'compared') {
    const other = report.changed.filter((r) => r.way === 'otherWay')
    const better = report.changed.filter((r) => r.way === 'improved')
    for (const r of other.slice(0, 2)) {
      const m = cur.s.result?.metrics.find((x) => x.id === r.id)
      steps.push(
        <Step key={`o${r.id}`} action={m ? <NextAction onClick={() => shell.openAdvisor(metricQuestion(m, cur.s, curBase), `${METRIC_META[r.id].label} · ${fmtDate(cur.s.created_at)}`)}>Ask Wisp</NextAction> : undefined}>
          {r.label} moved the other way. Wisp can go through what changed around it.
        </Step>,
      )
    }
    if (better.length && entries.some((e) => !e.ended_at))
      steps.push(
        <Step key="keep" action={<NextAction to="/routine?tab=verdict">Is it working?</NextAction>}>
          {namesLine(better)} improved. Keep your routine as it is so the next check-in can confirm it.
        </Step>,
      )
  }
  const used = cur?.s.result?.frames_used ?? 0
  if (cur && isMeasured(cur.st) && cur.s.n_frames > used && !cur.s.sample_id) steps.push(<Step key="photos">{used} of {cur.s.n_frames} photos were usable. Same light and distance next time keeps more of them.</Step>)
  const ago = latest && data.mode !== 'demo' ? Math.round((now - new Date(primary.created_at).getTime()) / 86_400_000) : null
  if (ago !== null && ago > 8) steps.push(<Step key="ago">Your last check-in was {ago} days ago. One this week keeps the trend clear.</Step>)
  const dayActions = told.flatMap((x, k) => nextFor(x.s, x.st, k === 0))
  const firstAction = dayActions.findIndex((a) => a !== null)
  steps.push(
    <span key="acts" className="flex w-full flex-wrap gap-2 pt-1">
      {dayActions.map((a, i) => (i === firstAction && isValidElement(a) && a.type === NextAction ? cloneElement(a as ReactElement<{ primary?: boolean }>, { primary: true }) : a))}
      <NextAction onClick={askDay}>Ask Wisp about this day</NextAction>
    </span>,
  )
  // Since the check-in before (or on this day for a first one): routine starts and stops, and what else was different.
  const sinceDay = report?.previous ? dayOf(report.previous) : null
  const routineSince = [
    ...routineNotes(entries).filter((n) => (sinceDay ? n.day > sinceDay : n.day === day) && n.day <= day),
    ...(cur ? sessionNotes(cur.s).filter((n) => n.kind === 'changes') : []),
  ]
  const weeksIn = curBase && cur && !cur.s.is_baseline ? Math.max(1, Math.round((new Date(cur.s.created_at).getTime() - new Date(curBase.created_at).getTime()) / (7 * 86_400_000))) : null
  const sub = [latest ? 'Your latest check-in' : null, shown.map(placeOf).join(' · '), weeksIn ? `${plural(weeksIn, 'week')} since your baseline` : primary.is_baseline ? 'Your baseline' : null].filter(Boolean).join(' · ')

  return (
    <Page label="Day detail">
      <div key={day} className="flex animate-[wInR_.5s_cubic-bezier(.2,.8,.2,1)_both] flex-col gap-4 pt-[clamp(8px,2vw,20px)]">
        {header(tabs, sub)}

        {tab === 'overview' && cur && report ? (
          <div key={`overview.${day}`} className="flex animate-[wRise_.4s_cubic-bezier(.2,.8,.2,1)_both] flex-col gap-3">
            <div className="grid items-stretch gap-3 lg:grid-cols-[minmax(0,1.55fr)_minmax(320px,1fr)]">
              <ReportCard
                session={cur.s}
                report={report}
                measured={isMeasured(cur.st)}
                place={placeOf(cur.s)}
                bg={heroBg}
                glow={heroGlow}
                onOpen={(id) => showMetric(cur.s, id)}
                switcher={reportSwitch}
                tools={
                  <>
                    <ShareButton card={resultShare(cur.s, curBase, data.goals)} />
                    <NotesButton session={cur.s} notes={notes} />
                  </>
                }
              />
              <div className="flex min-w-0 flex-col gap-3">
                <NextSteps session={cur.s} steps={steps} />
                <Sources session={cur.s} baseline={cur.s.is_baseline ? null : curBase} report={report} routine={routineSince} />
              </div>
            </div>
            {/* how this result was made: photos, measured by code, words, checked by code */}
            {madeFor ? <MadeBy key={madeFor.s.id} session={madeFor.s} readings={madeFor.read.length} /> : null}
            <PatternsCard />
          </div>
        ) : null}

        {states.map(({ s, st }) => {
          const where = multi ? placeOf(s) : undefined
          if (st === 'pending' && stalled(s))
            // Home's "didn't finish" links here: waiting longer will not change this one (polling has stopped).
            return (
              <StatusCard
                key={s.id}
                place={where}
                title="This check-in did not finish."
                body={<>{s.status === 'uploading' ? 'The photos never finished uploading, so nothing was measured.' : 'Measuring stopped before a result came back. The photos are saved, so it can be measured again.'}</>}
                action={
                  s.status === 'uploading' ? (
                    <Button variant="ink" size="lg" onClick={checkIn}>
                      Take a new check-in
                    </Button>
                  ) : (
                    <Button variant="ink" size="lg" onClick={() => measureAgain(s)}>
                      Measure again
                    </Button>
                  )
                }
              />
            )
          if (st === 'pending')
            return (
              <StatusCard
                key={s.id}
                busy
                place={where}
                title="This check-in is still being measured."
                body={<>Your photos are uploaded. Results show here as soon as the measurement finishes; this page checks again on its own.</>}
                action={
                  <Button variant="outline" onClick={() => void data.refresh()}>
                    Check now
                  </Button>
                }
              />
            )
          if (st === 'failed')
            return (
              <StatusCard
                key={s.id}
                place={where}
                title="This check-in did not finish measuring."
                body={<>{retryable(s) ? 'The photos are saved, so it can be measured again.' : (s.error?.message ?? 'The photos could not be read.')}</>}
                action={
                  retryable(s) ? (
                    <Button variant="ink" size="lg" onClick={() => measureAgain(s)}>
                      Try again
                    </Button>
                  ) : (
                    <Button variant="ink" size="lg" onClick={checkIn}>
                      Take new photos
                    </Button>
                  )
                }
              />
            )
          return null
        })}

        {states.filter(({ s }) => tab === s.site).map(({ s, st }) => {
          const r = readings.find((x) => x.s === s)
          return (
            <PlaceSection
              key={s.id}
              session={s}
              st={st}
              title={`${placeOf(s)} readings`}
              diary={s.site === 'face_full' && !s.sample_id && isMeasured(st)}
              sessions={seriesOf(s)}
              baseline={baseOf(s)}
              order={ordered.filter((i) => i.s === s).map((i) => i.m.id)}
              live={data.mode === 'live'}
              withTime={list.filter((x) => x.site === s.site).length > 1}
              onCheckIn={checkIn}
              onBaseline={() => setAsking(s)}
              onOpenMetric={(id) => showMetric(s, id)}
              compareWith={compareId && s.site === compareSite ? compareId : null}
              onCompareClose={() => closeSheet('compare')}
              count={r?.read.length ?? 0}
              readings={
                r
                  ? (onFocus) => (
                      <>
                        {r.read.length ? (
                          <div className="@container">
                            <div className={`grid grid-cols-1 gap-3 @min-[420px]:grid-cols-2 ${tileGrid(r.read.length).cols}`}>
                              {r.read.map(({ m }, i) => {
                                // counts of a check-in with (or without) cheek photos compare with one taken the same way
                                const ref = referenceFor(m.id, s, baseOf(s), seriesOf(s))
                                return (
                                  // Pointing at a tile lights the areas it is measured in on the photo beside it.
                                  <div key={`${s.id}:${m.id}`} className={`flex ${i === r.read.length - 1 ? tileGrid(r.read.length).last : ''}`} onMouseEnter={() => onFocus(m.id)} onMouseLeave={() => onFocus(null)} onFocusCapture={() => onFocus(m.id)} onBlurCapture={() => onFocus(null)}>
                                    <MetricTile className="flex-1" metric={m} session={s} trend={trendOf(s, m.id, st === 'compared' ? ref : null)} onOpen={() => showMetric(s, m.id)} delay={i * 40} />
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        ) : null}
                        {r.unread.length ? <p className="m-0 text-[14px] leading-[1.45] text-ink-2">{unreadLine(s, r.unread)}</p> : null}
                      </>
                    )
                  : null
              }
            />
          )
        })}

        <p className="m-0 pt-2 text-caption text-ink-2">Photos delete 30 days after upload; measurements stay in your account until you delete them.</p>
        <Disclaimer />
      </div>
      <BaselineDialog session={asking ?? primary} withTime={list.filter((x) => x.site === (asking ?? primary).site).length > 1} open={asking !== null} onClose={() => setAsking(null)} />
      <MetricSheet
        metric={open?.m ?? null}
        session={sheetSession}
        baseline={sheetRef}
        baselineLabel={sheetRefLabel}
        sessions={seriesOf(sheetSession)}
        onClose={closeMetric}
        // One history entry: the metric param becomes the compare param, so Back from compare lands on the day.
        onCompare={(m) =>
          setParams(
            (p) => {
              const n = new URLSearchParams(p)
              n.delete('metric')
              n.set('compare', m.id)
              n.set('place', sheetSession.site)
              return n
            },
            // the sheet's own history state as is: a sheet opened from a direct link pushed nothing, so close must not go back
            { replace: true, state: location.state },
          )
        }
        onAsk={(m) => {
          // The sheet is a modal <dialog> (top layer): close it, or the advisor opens hidden behind it.
          closeMetric()
          shell.openAdvisor(metricQuestion(m, sheetSession, sheetBase), `${METRIC_META[m.id].label} · ${fmtDate(sheetSession.created_at)}`)
        }}
      />
      <TomorrowSheet open={tomorrow} onClose={() => setTomorrow(false)} next={nextCheckIn} />
    </Page>
  )
}

/**
 * The readings grid never leaves a hole: two columns from 460px (an odd last tile spans both), and from 940px four
 * columns, or three when that fills the rows better (9 readings: 3 × 3); a short last row's final tile stretches to
 * the edge. Literal classes, so Tailwind generates them.
 */
const WIDE: Record<number, string> = { 3: '@min-[940px]:grid-cols-3', 4: '@min-[940px]:grid-cols-4' }
const WIDE_SPAN: Record<number, string> = { 1: '', 2: '@min-[940px]:col-span-2', 3: '@min-[940px]:col-span-3', 4: '@min-[940px]:col-span-4' }
function tileGrid(n: number): { cols: string; last: string } {
  const c = n % 4 === 0 || n % 4 === 3 ? 4 : n % 3 === 0 ? 3 : n % 3 === 2 ? 3 : 4
  const rem = n % c
  const wide = rem ? WIDE_SPAN[c - rem + 1] : '@min-[940px]:col-span-1'
  return { cols: WIDE[c], last: n % 2 === 1 ? `@min-[460px]:col-span-2 ${wide}` : rem ? wide : '' }
}

/** One place's part of the day below the readings: its photo (spots, redness, areas; hold to compare with the
 * baseline) with Compare photos and the baseline button, or why nothing was measured. */
function PlaceSection({ session, st, title, diary = false, count, readings, sessions, baseline, order, live, withTime, onCheckIn, onBaseline, onOpenMetric, compareWith, onCompareClose }: { session: Session; st: string; title: string; /** the face: a Readings / Spot diary switch (?view=spots) */ diary?: boolean; count: number; readings: ((onFocus: (id: MetricId | null) => void) => ReactNode) | null; sessions: Session[]; baseline: Session | null; order: MetricId[]; live: boolean; withTime: boolean; onCheckIn: () => void; onBaseline: () => void; onOpenMetric: (id: MetricId) => void; compareWith: MetricId | null; onCompareClose: () => void }) {
  // The single-session view signs what the list does not: the redness overlay, every frame, the spot crops.
  const view = useSessionView(st !== 'pending' ? session.id : null)
  // The reading tile pointed at: its areas light up on the photo beside it.
  const [focus, setFocus] = useState<MetricId | null>(null)
  const [params, setParams] = useSearchParams()
  const spots = diary && params.get('view') === 'spots'
  const setView = (v: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p)
        if (v === 'spots') n.set('view', 'spots')
        else n.delete('view')
        return n
      },
      { replace: true },
    )
  if (st === 'rejected')
    return (
      <>
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-[36px] bg-surface p-[clamp(22px,3vw,30px)] squircle">
          <span className="flex max-w-[620px] flex-col gap-1.5">
            <span className="text-[20px]">No readings from your {SITE_LABEL[session.site].toLowerCase()}</span>
            <span className="text-[15px] leading-normal text-ink-2">{`${rejectNote(session)}${baseline ? ' Your baseline is unchanged.' : ''}`}</span>
          </span>
          <Button variant="primary" size="lg" onClick={onCheckIn} trailing={<span aria-hidden>→</span>}>
            Take new photos
          </Button>
        </div>
        <RejectedPhotos session={session} frameUrls={view?.session.frame_urls} />
      </>
    )
  if (st === 'unmeasured') return <UnmeasuredPhotos session={session} frameUrls={view?.session.frame_urls} />
  if (!isMeasured(st)) return null
  return (
    <section aria-label={SITE_LABEL[session.site]} data-place={session.site} className="flex animate-[wRise_.4s_cubic-bezier(.2,.8,.2,1)_both] flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {diary ? (
            <>
              <h2 className="sr-only">{spots ? 'Spot diary' : title}</h2>
              <SegmentedControl label="Show on the face" options={[{ value: 'readings', label: 'Readings' }, { value: 'spots', label: 'Spot diary' }]} value={spots ? 'spots' : 'readings'} onChange={setView} />
            </>
          ) : (
            <h2 className="m-0 text-[20px] font-normal">{title}</h2>
          )}
          {count && !spots ? (
            <span className="text-[13px] text-ink-2">
              {count} {count === 1 ? 'reading' : 'readings'}
            </span>
          ) : null}
        </div>
        <div className={`flex flex-wrap gap-2 ${spots ? 'hidden' : ''}`}>
          <CompareButton key={session.id} session={session} sessions={sessions} baseline={baseline} order={order} openWith={compareWith} onClose={onCompareClose} />
          {live ? (
            <Button variant="outline" size="sm" disabled={!canBeBaseline(session)} onClick={onBaseline}>
              {session.is_baseline ? 'This is your baseline' : canBeBaseline(session) ? `Use ${fmtDate(session.created_at)}${withTime ? `, ${clockOf(session.created_at)}` : ''} as baseline` : 'Not eligible as a baseline'}
            </Button>
          ) : null}
        </div>
      </div>
      {/* The photo and the readings side by side on wide screens (the photo stays in view while the readings
          scroll); on phones the readings come first, the photo under them. */}
      {spots ? (
        <div key="spots" className="animate-[wRise_.4s_cubic-bezier(.2,.8,.2,1)_both]">
          <SpotDiaryBody embedded />
        </div>
      ) : (
      <div key="readings" className="grid animate-[wRise_.4s_cubic-bezier(.2,.8,.2,1)_both] grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,.82fr)_minmax(0,1.18fr)]">
        <div className="min-w-0">
          <PhotoPanel session={session} baseline={st === 'compared' ? baseline : null} view={view} order={order} onOpenMetric={onOpenMetric} focusMetric={focus} />
        </div>
        {readings ? (
          <div className="order-first flex min-w-0 flex-col gap-3 lg:order-none">
            {readings(setFocus)}
            {/* the words for these readings, beside them (and filling the column the photo is taller than) */}
            <ReadingWords session={session} shown={order} />
          </div>
        ) : null}
      </div>
      )}
    </section>
  )
}

/**
 * "Compare photos" button and its popup: Earlier / Later photo comparison over this place's check-ins (design split
 * slider), with a reading's evidence on both photos when one is picked (EvidenceCompare). `openWith` opens it on a
 * reading, what it was compared with against this check-in; `onClose` says it closed.
 */
function CompareButton({ session, sessions, baseline, order, openWith = null, onClose }: { session: Session; sessions: Session[]; baseline: Session | null; order: MetricId[]; openWith?: MetricId | null; onClose?: () => void }) {
  const pool = sessions.filter((s) => s.status === 'done' && s.measured !== false)
  const first = baseline && baseline.id !== session.id ? baseline.id : (pool[0]?.id ?? session.id)
  const [a, setA] = useState<string>(first)
  const [b, setB] = useState<string>(session.id)
  const [metricId, setMetricId] = useState<MetricId | null>(null)
  const A = pool.find((s) => s.id === a) ?? session
  const B = pool.find((s) => s.id === b) ?? session
  const readings = evidenceReadings(B, order)
  const shown = metricId && readings.includes(metricId) ? metricId : null
  const select = (lbl: string, value: string, set: (v: string) => void) => (
    <label className="flex min-w-[150px] flex-1 flex-col gap-1 text-[12px] text-ink-2">
      {lbl}
      <select value={value} onChange={(e) => set(e.target.value)} className="min-h-11 rounded-[14px] border-0 bg-canvas px-3 text-[16px] text-ink sm:text-[14px]">
        {pool.map((s) => (
          <option key={s.id} value={s.id}>
            {optionLabel(s, pool)}
          </option>
        ))}
      </select>
    </label>
  )
  // A comparison needs a photo to look at: without any photo that loads (RAW references, photos deleted after 30 days) the button stays disabled.
  const urls = pool.flatMap((s) => (s.preview?.url ? [s.preview.url] : []))
  const hasPhotos = useAnyPhotoLoads(urls) !== 'no'
  const [open, setOpen] = useState(false)
  // Asked to open on a reading: that reading, what it was compared with against this check-in.
  const [asked, setAsked] = useState<MetricId | null>(null)
  if (openWith !== asked) {
    setAsked(openWith)
    if (openWith) {
      // Earlier: what this reading was compared with (as its metric sheet says: counts may compare with a check-in taken the same way)
      const ref = evidenceRef(openWith, session, sessions)
      setMetricId(openWith)
      setA(ref && ref.id !== session.id && pool.some((s) => s.id === ref.id) ? ref.id : first)
      setB(session.id)
      setOpen(true)
    } else {
      // the URL dropped ?compare= (Back): close with it
      setOpen(false)
      setMetricId(null)
    }
  }
  const close = () => {
    setOpen(false)
    setMetricId(null) // the plain button opens on photos only next time
    onClose?.()
  }
  return (
    <>
      <Button variant="glass" size="sm" icon={Images} disabled={!hasPhotos} title={hasPhotos ? undefined : `No photos to compare${pool.some(photoExpired) ? ' (photos are deleted after 30 days)' : ''}`} onClick={() => setOpen(true)}>
        Compare photos
        {hasPhotos ? null : <span className="text-ink-2"> · no photos</span>}
      </Button>
      {/* Opened from a reading (?compare=) it opens even when no photo loads, showing each photo's own fallback. */}
      <Sheet open={open && (hasPhotos || openWith !== null)} onClose={close} title={shown ? `${METRIC_META[shown].label} · same spot, two photos` : 'Compare photos'} variant="modal" size="md">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            {select('Earlier', a, setA)}
            {select('Later', b, setB)}
          </div>
          <EvidenceCompare a={A} b={B} sessions={sessions} metricId={shown} readings={readings} onMetric={setMetricId} />
        </div>
      </Sheet>
    </>
  )
}

/** "Notes" button and its popup: what Willow noted about the day plus the person's own note. */
function NotesButton({ session, notes }: { session: Session; notes: { text: string; dot: string }[] }) {
  const [open, setOpen] = useState(false)
  const count = notes.length + (session.note ? 1 : 0)
  return (
    <>
      <Button variant="glass" size="sm" icon={StickyNote} onClick={() => setOpen(true)}>
        {count ? `Notes · ${count}` : 'Notes'}
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Notes from this day" variant="modal" size="sm">
        <div className="flex flex-col gap-1">
          {notes.map((n) => (
            <div key={n.text} className="flex items-start gap-3 border-b border-ink/7 py-2.5">
              <span aria-hidden className="mt-[5px] size-2.5 shrink-0 rounded-full" style={{ background: n.dot }} />
              <span className="text-[15px] leading-[1.45]">{n.text}</span>
            </div>
          ))}
          <NoteEditor key={session.id} session={session} empty={!notes.length} />
        </div>
      </Sheet>
    </>
  )
}

/** The person's note on this check-in (PATCH /v1/sessions/{id}, up to 280 characters). */
function NoteEditor({ session, empty }: { session: Session; empty: boolean }) {
  const owner = useOwner()
  const data = useData()
  const { getIdToken } = useAuth()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(session.note ?? '')
  const [saving, setSaving] = useState(false)
  const save = async () => {
    setSaving(true)
    try {
      const view = await api.patchSession(await getIdToken(), session.id, {
        note: text.trim() || null,
      })
      data.upsert(view)
      setEditing(false)
      toast('Note saved')
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Could not save the note. Try again.')
    } finally {
      setSaving(false)
    }
  }
  if (editing)
    return (
      <div className="flex flex-col gap-2 pt-2">
        <label className="flex flex-col gap-1.5 text-[13px] text-ink-2">
          Your note
          <textarea value={text} maxLength={280} rows={3} onChange={(e) => setText(e.target.value)} className="rounded-sm bg-sunken p-3 text-[16px] text-ink shadow-[inset_0_0_0_1px_var(--line-subtle)] outline-none" placeholder="New lamp, a late night, started a serum…" />
        </label>
        <span className="text-caption text-ink-2">{280 - text.length} characters left</span>
        <div className="flex gap-2">
          <Button variant="ink" size="sm" loading={saving} onClick={() => void save()}>
            Save note
          </Button>
          <Button variant="ghost" size="sm" disabled={saving} onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </div>
      </div>
    )
  return (
    <>
      {session.note ? (
        <div className="flex items-start gap-3 border-b border-ink/7 py-2.5">
          <span aria-hidden className="mt-[5px] size-2.5 shrink-0 rounded-full" style={{ background: NOTE_DOT.note }} />
          <span className="text-[15px] leading-[1.45]">“{session.note}”</span>
        </div>
      ) : empty ? (
        <span className="text-[15px] text-ink-2">Nothing noted on this day.</span>
      ) : null}
      {owner ? (
        <button
          type="button"
          onClick={() => {
            setText(session.note ?? '')
            setEditing(true)
          }}
          className="mt-1 flex min-h-11 items-center self-start text-[14px] underline"
        >
          {session.note ? 'Edit your note' : 'Add a note'}
        </button>
      ) : null}
    </>
  )
}
