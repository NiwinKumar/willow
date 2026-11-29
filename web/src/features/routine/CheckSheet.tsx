import { useState } from 'react'

import { Button } from '../../components/ui/Button'
import type { RoutineCheck, RoutineEntry, RoutineLogDay, Session } from '../../data/types'
import { localDay } from '../../lib/api'
import { fmtDate, plural } from '../../lib/format'
import { METRIC_META, fmtValue, unitOf } from '../../lib/metrics'
import { WANTED } from '../../lib/verdict'
import { TICK_DAYS, groupsFor, meetingDays, saidDays, timedConflicts, weekAhead, whyLines, type Group } from './clash'
import { TAGS, weekOf } from './feel'
import { OftenPicker } from './OftenPicker'
import { ProductImage } from './productUi'
import { changeLine, seriesForAim } from './review'
import { compactName, entryName, imageOf, slotWords, useOutcomeSessions } from './routineModel'
import { RoutineSheet } from './RoutineSheet'
import { scheduleWords, weekdayOf, WEEKDAYS } from './schedule'
import { failureText, useRoutineWrites } from './writes'

type Props = {
  entry: RoutineEntry | null
  entries: RoutineEntry[]
  /** Undefined while the routine is being checked again after a change. */
  check: RoutineCheck | undefined
  ticks: RoutineLogDay[]
  onClose: () => void
  onReaction: (e: RoutineEntry) => void
}

/**
 * "Check this" in context: which products the warning is about, when this person's days (and ticks) put them
 * together, how long each has been in use, how they said it feels and what their readings did since. The days
 * can be changed here, and the warning follows.
 */
export function CheckSheet({ entry, entries, check, ticks, onClose, onReaction }: Props) {
  const current = entry ? (entries.find((e) => e.id === entry.id) ?? entry) : null
  return (
    <RoutineSheet open={current !== null} onClose={onClose} kind="side" title="Check your routine">
      {current ? <Body key={current.id} entry={current} entries={entries} check={check} ticks={ticks} onReaction={onReaction} /> : null}
    </RoutineSheet>
  )
}

function Body({ entry, entries, check, ticks, onReaction }: { entry: RoutineEntry } & Omit<Props, 'entry' | 'onClose'>) {
  const writes = useRoutineWrites()
  const sessions = useOutcomeSessions()
  const today = localDay()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const groups = check ? groupsFor(timedConflicts(check, entries, ticks, today), entries, entry.id) : []
  // the products stay listed after a change clears the warning, so the change can be undone
  const found = groups.flatMap((g) => g.products)
  const [first, setFirst] = useState<string[]>([])
  const fresh = found.filter((id) => !first.includes(id))
  if (fresh.length) setFirst([...first, ...fresh])
  const ids = [...new Set([entry.id, ...first, ...found])]
  const products = ids.map((id) => entries.find((e) => e.id === id && !e.ended_at)).filter((e): e is RoutineEntry => Boolean(e))

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(failureText(e, "Couldn't save that change. Nothing changed; try again."))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex flex-col gap-3 pb-2">
      <div className="flex items-center gap-3 pt-2 pr-16 pl-1">
        <ProductImage product={imageOf(entry)} size={48} decorative />
        <h3 className="m-0 min-w-0 text-[20px] leading-tight font-normal">{entryName(entry)}</h3>
      </div>

      <div aria-live="polite" className="flex flex-col gap-3">
        {!check ? (
          <p className="card m-0 bg-sunken p-4 text-[14px] text-ink-2">Checking your routine again…</p>
        ) : groups.length === 0 ? (
          <p className="card m-0 p-4 text-[14px] leading-[1.5]">
            <span aria-hidden>✓ </span>Nothing to check for this one: on the days you’ve set, it doesn’t meet anything the routine check warns about.
          </p>
        ) : (
          groups.map((g) => <Warning key={`${g.issue}${g.state}${g.againstPlan}`} group={g} entry={entry} entries={entries} ticks={ticks} today={today} busy={busy} onAlternate={(other) => void run('alternate', () => writes.alternate(entry, other))} />)
        )}
      </div>

      {/* a week of question marks says nothing: it starts once a product has its days */}
      {products.length > 1 && products.some(saidDays) ? <Week products={products} groups={groups} today={today} /> : null}

      <section aria-label="Your days" className="card flex flex-col gap-1 bg-sunken p-4">
        <span className="text-[16px]">How often you use {products.length > 1 ? 'each' : 'it'}</span>
        <ul className="m-0 flex list-none flex-col p-0">
          {products.map((e) => (
            <Days key={e.id} entry={e} ticks={ticks} busy={busy === e.id} onChange={(s) => void run(e.id, () => writes.setSchedule(e, s))} />
          ))}
        </ul>
      </section>

      {error ? (
        <p role="alert" className="m-0 rounded-[18px] bg-avoid-bg px-4 py-3 text-[14px] text-avoid">
          {error}
        </p>
      ) : null}

      {products.length > 1 ? <Progress products={products} sessions={sessions} /> : null}

      <div className="flex flex-col items-start gap-1.5 px-1">
        <Button variant="outline" size="sm" onClick={() => onReaction(entry)}>
          I had a reaction
        </Button>
        <span className="text-[12.5px] leading-[1.45] text-ink-2">Warnings come from Willow’s ingredient rules{groups.some((g) => g.source === 'model') ? ' and, where marked, Gemini' : ''}. Feeling fine doesn’t rule out irritation.</span>
      </div>
    </div>
  )
}

function Warning({ group, entry, entries, ticks, today, busy, onAlternate }: { group: Group; entry: RoutineEntry; entries: RoutineEntry[]; ticks: RoutineLogDay[]; today: string; busy: string | null; onAlternate: (other: RoutineEntry) => void }) {
  const others = group.products.filter((id) => id !== entry.id).map((id) => entries.find((e) => e.id === id)!)
  const check = group.state === 'check'
  const pair = check && !group.againstPlan && group.together === 'slot' && others.length === 1 && entry.slots.includes('pm') && others[0].slots.includes('pm') && /alternat/i.test(group.suggestion)
  return (
    <section className="flex flex-col gap-2 rounded-[22px] p-4" style={{ background: check ? 'var(--state-caution-bg)' : 'var(--bg-sunken)' }}>
      <span className="text-[13px]" style={{ color: check ? 'var(--state-caution-fg)' : 'var(--text-secondary)' }}>
        <span aria-hidden>{check ? '! ' : '? '}</span>
        {check ? 'Check this' : 'Tell Willow your days'} · with {others.map(compactName).join(', ')}
        {group.source === 'model' ? ' · AI suggestion' : ''}
      </span>
      <span className="text-[15px] leading-[1.45]">{group.issue}</span>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13.5px] leading-[1.45]">
        {whyLines(group, entries, ticks, today, compactName).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {check ? <span className="text-[13.5px] leading-[1.45] text-ink-2">{group.suggestion}</span> : null}
      {pair ? (
        <Button variant="ink" size="sm" className="self-start" loading={busy === 'alternate'} onClick={() => onAlternate(others[0])}>
          Alternate these two
        </Button>
      ) : null}
    </section>
  )
}

/** The next seven days: when each product is used (M morning, E evening), the days they meet outlined. */
function Week({ products, groups, today }: { products: RoutineEntry[]; groups: Group[]; today: string }) {
  const week = weekAhead(products, today)
  const meets = new Set(groups.flatMap((g) => (g.together && g.state === 'check' ? meetingDays(week, g.sets, g.together) : [])))
  return (
    <section aria-label="Your next seven days" className="card flex flex-col gap-2 p-4">
      <span className="text-[16px]">Your next 7 days</span>
      <table className="w-full table-fixed border-separate border-spacing-x-0.5 border-spacing-y-1 text-[12px]">
        <thead>
          <tr>
            <th scope="col" className="w-[34%]">
              <span className="sr-only">Product</span>
            </th>
            {week.map((w) => (
              <th key={w.day} scope="col" className={`rounded-[8px] py-1 font-normal ${meets.has(w.day) ? 'bg-[var(--state-caution-bg)] text-[var(--state-caution-fg)]' : 'text-ink-2'}`}>
                {WEEKDAYS[weekdayOf(w.day)].slice(0, 2)}
                {meets.has(w.day) ? <span aria-hidden> !</span> : null}
                {meets.has(w.day) ? <span className="sr-only"> (used together)</span> : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {products.map((e) => (
            <tr key={e.id}>
              <th scope="row" title={entryName(e)} className="truncate pr-1 text-left font-normal">
                {compactName(e)}
              </th>
              {week.map((w) => {
                const used = w.used[e.id]
                const mark = used === null ? '?' : used.map((s) => (s === 'am' ? 'M' : 'E')).join('')
                const words = used === null ? 'days not said' : used.length ? used.map((s) => (s === 'am' ? 'morning' : 'evening')).join(' and ') : 'rests'
                return (
                  <td key={w.day} className={`h-7 rounded-[8px] text-center ${used?.length ? 'bg-ink/[.08]' : 'text-ink-2'}`}>
                    <span aria-hidden>{mark || '·'}</span>
                    <span className="sr-only">{words}</span>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <span className="text-[12px] text-ink-2">M morning · E evening · ? days not said</span>
    </section>
  )
}

/** One product in context: how long, when, how often it was ticked, how it feels; its days to set or change. */
function Days({ entry, ticks, busy, onChange }: { entry: RoutineEntry; ticks: RoutineLogDay[]; busy: boolean; onChange: (s: NonNullable<RoutineEntry['schedule']>) => void }) {
  // open until the days are said; a product that has them folds away behind "Change"
  const [open, setOpen] = useState(!entry.schedule)
  const today = localDay()
  const night = !entry.slots.includes('am')
  const weeks = weekOf(entry.started_at, today)
  const used = ticks.filter((d) => d.used[entry.id]?.length).length
  const felt = TAGS.filter((t) => entry.feel?.tags.includes(t.id)).map((t) => t.label)
  return (
    <li className="flex flex-col gap-2 border-t border-line py-3 first:border-t-0">
      <div className="flex items-start gap-2.5">
        <ProductImage product={imageOf(entry)} size={32} decorative />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-[14px] leading-snug">{entryName(entry)}</span>
          <span className="text-[12.5px] leading-[1.45] text-ink-2">
            {entry.started_at.slice(0, 10) > today ? `Starts ${fmtDate(entry.started_at)}` : weeks ? plural(weeks, 'week', 'weeks') : 'Under a week'} · {slotWords(entry.slots)} · {entry.schedule ? scheduleWords(entry.schedule, night) : 'Days not said'}
          </span>
          <span className="text-[12.5px] leading-[1.45] text-ink-2">
            {used ? `Ticked on ${plural(used, 'day', 'days')} of the last ${TICK_DAYS}. ` : ''}
            {felt.length ? `You said: ${felt.join(', ').toLowerCase()}.` : 'You haven’t said how it feels.'}
          </span>
        </div>
        {entry.schedule ? (
          <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="hit44 min-h-8 text-[13px] text-ink-2 underline underline-offset-4">
            {open ? 'Done' : 'Change'}
          </button>
        ) : null}
      </div>
      {open ? <OftenPicker value={entry.schedule ?? null} onChange={(s) => s && onChange(s)} night={night} startedAt={entry.started_at} disabled={busy} label={`How often do you use ${compactName(entry)}?`} /> : null}
    </li>
  )
}

/** Redness since all of these have been in the routine together: what happened, never what caused it. */
function Progress({ products, sessions }: { products: RoutineEntry[]; sessions: Session[] }) {
  const since = products.map((e) => e.started_at.slice(0, 10)).sort().at(-1)!
  const series = seriesForAim(sessions, 'redness_sensitivity', since)
  return (
    <section aria-label="Your progress" className="card flex flex-col gap-1.5 p-4">
      <span className="text-[16px]">Since {fmtDate(since)}, when the last of these started</span>
      {series ? (
        <span className="text-[14px] leading-[1.5]">
          {METRIC_META[series.metric].label}: {changeLine(series, WANTED[series.metric], (v) => `${fmtValue(v, { mdc95: series.band, unit: series.unit })}${unitOf({ id: series.metric, unit: series.unit })}`)}
        </span>
      ) : (
        <span className="text-[14px] leading-[1.5] text-ink-2">No check-in with a redness reading since then.</span>
      )}
      {series ? <span className="text-[12.5px] leading-[1.45] text-ink-2">This happened over the same time. It doesn’t show that any of these caused it.</span> : null}
    </section>
  )
}
