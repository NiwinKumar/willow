import { useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'

import { Calendar, KeyRow, type CalendarDay } from '../../components/charts'
import { useShell } from '../../components/shell/ShellContext'
import { Button } from '../../components/ui/Button'
import { EmptyState } from '../../components/ui/EmptyState'
import { Disclaimer } from '../../components/willow/Disclaimer'
import { WillowLoader } from '../../components/willow/WillowLoader'
import { useRoutine } from '../../data/hooks'
import type { Session } from '../../data/types'
import { SITE_ORDER } from '../../data/live'
import { useData } from '../../data/useData'
import { localDay } from '../../lib/api'
import { parseDate } from '../../lib/format'
import { SITE_LABEL } from '../../lib/metrics'
import { DayDetail } from './DayDetail'
import { DAY_BG, DAY_RANK, DAY_WORDS, dayOf, dayStatus, type DayStatus } from './model'
import { Page } from './parts'

// The day colour is the most telling session of the day: a change outranks a baseline, a normal day and so on.
// The key lists the day colours this calendar uses (the baseline and the normal range always).
const KEY_ORDER: DayStatus[] = ['baseline', 'improved', 'otherWay', 'shifted', 'normal', 'notEnough', 'rejected', 'other']

/**
 * Progress: one check-in day at a time, the latest by default (/progress), any other at /progress/:day
 * (YYYY-MM-DD). The day page steps from check-in to check-in with ‹ ›, and its calendar button opens this month
 * grid of every place's check-ins to jump further. Each place keeps its own baseline, so a reading is always read
 * against the baseline of the place it was taken at.
 */
export default function Progress() {
  const { day } = useParams()
  const navigate = useNavigate()
  const data = useData()
  const shell = useShell()
  const routine = useRoutine()
  const today = localDay()

  // Every check-in of every place, oldest first.
  const all = useMemo(() => SITE_ORDER.flatMap((p) => data.series(p)?.sessions ?? []).sort((a, b) => a.created_at.localeCompare(b.created_at)), [data])
  // the forearms are a product test (/test): /progress opens on the latest face or close-up check-in
  const lastDone = [...all].reverse().find((s) => s.status === 'done' && !s.site.startsWith('forearm')) ?? [...all].reverse().find((s) => s.status === 'done') ?? null
  const byDay = useMemo(() => {
    const m = new Map<string, Session[]>()
    for (const s of all) m.set(dayOf(s), [...(m.get(dayOf(s)) ?? []), s])
    return m
  }, [all])
  // /progress opens on the latest analysed check-in (else the latest of any kind, still measuring or failed)
  const shownDay = day ?? (lastDone ? dayOf(lastDone) : (all.length ? dayOf(all[all.length - 1]) : null))
  const months = useMemo(() => [...new Set([...[...byDay.keys()].map((d) => d.slice(0, 7)), today.slice(0, 7)])].sort(), [byDay, today])
  const [monthPick, setMonthPick] = useState<string | null>(null)
  const month = monthPick && months.includes(monthPick) ? monthPick : (shownDay ?? today).slice(0, 7)
  const mi = months.indexOf(month)
  const entries = useMemo(() => routine.data ?? [], [routine.data])
  const routineDays = useMemo(() => {
    const m: Record<string, string[]> = {}
    for (const e of entries) (m[e.started_at.slice(0, 10)] ??= []).push(e.custom_name || e.brand)
    return m
  }, [entries])

  if ((data.status === 'loading' || data.status === 'idle') && !data.all.length) return <WillowLoader inline label="Loading your progress" />
  if (data.status === 'error' && !data.all.length)
    return (
      <Page label="Progress">
        <EmptyState title="Your progress did not load" body="Check your connection, then try again. Nothing was lost." action={<Button onClick={() => void data.refresh()}>Try again</Button>} />
      </Page>
    )
  if (!shownDay)
    return (
      <Page label="Progress">
        <h1 className="m-0 pt-[clamp(8px,2vw,24px)] font-serif text-[clamp(31px,3vw,44px)] leading-[.9] font-normal">Your skin, over time</h1>
        <EmptyState title="No check-ins yet" body="Your first check-in sets your baseline: every later one is compared with it, and each gets a report here." action={<Button variant="ink" onClick={() => shell.openCheckIn()}>Take your first check-in</Button>} />
        <Disclaimer />
      </Page>
    )

  // ---- calendar cells (the day page's calendar button) ----
  const days: Record<string, CalendarDay> = {}
  const used = new Set<DayStatus>()
  for (const [d, list] of byDay) {
    const st = DAY_RANK.find((k) => list.some((x) => dayStatus(x) === k)) ?? 'other'
    used.add(st)
    const started = routineDays[d] ?? []
    const note = list.some((x) => x.note)
    const when = parseDate(d).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
    const where = [...new Set(list.map((x) => SITE_LABEL[x.site].toLowerCase()))].join(', ')
    days[d] = {
      bg: DAY_BG[st],
      dots: [...(started.length ? ['var(--willow-500)'] : []), ...(note ? ['var(--text-primary)'] : [])],
      label: `${when}, ${list.length > 1 ? `${list.length} check-ins` : 'check-in'} of your ${where}, ${DAY_WORDS[st]}${started.length ? `, started ${started.join(' and ')}` : ''}${note ? ', you added a note' : ''}. Open its report`,
      onPick: () => navigate(`/progress/${d}`),
    }
  }
  const routineDots: Record<string, string[]> = Object.fromEntries(Object.keys(routineDays).map((d) => [d, ['var(--willow-500)']]))
  const calendar = (
    <Calendar
      month={month}
      days={days}
      today={today}
      current={shownDay}
      dots={routineDots}
      onToday={() => shell.openCheckIn()}
      canPrev={mi > 0}
      canNext={mi < months.length - 1}
      onPrev={() => mi > 0 && setMonthPick(months[mi - 1])}
      onNext={() => mi < months.length - 1 && setMonthPick(months[mi + 1])}
      legend={
        <>
          {KEY_ORDER.filter((k) => k === 'baseline' || k === 'normal' || used.has(k)).map((k) => (
            <KeyRow key={k} swatch={{ background: DAY_BG[k] }}>
              {DAY_WORDS[k]}
            </KeyRow>
          ))}
          <KeyRow swatch={{ border: '1.5px dashed var(--text-primary)' }}>Today</KeyRow>
          <span className="flex items-center gap-2.5">
            <span aria-hidden className="ml-2 size-1.5 rounded-full bg-willow-500" />
            <span className="ml-2">Started a product</span>
          </span>
          <span className="flex items-center gap-2.5">
            <span aria-hidden className="ml-2 size-1.5 rounded-full bg-ink" />
            <span className="ml-2">You added a note</span>
          </span>
        </>
      }
    />
  )

  return <DayDetail day={shownDay} byDay={byDay} entries={entries} calendar={calendar} latest={!day} />
}
