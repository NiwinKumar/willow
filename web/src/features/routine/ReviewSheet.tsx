import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { FluidTrend } from '../../components/charts/TrendChart'
import { Chip } from '../../components/ui/Chip'
import type { FeelVerdict, ReviewDecision, RoutineEntry, Session } from '../../data/types'
import { useData } from '../../data/useData'
import { api, localDay, type ChangePatterns } from '../../lib/api'
import { fmtDate, plural } from '../../lib/format'
import { METRIC_META, fmtValue, unitOf } from '../../lib/metrics'
import { useAuth } from '../../lib/useAuth'
import { WANTED } from '../../lib/verdict'
import { AimPicker, LevelPicker } from './AimPicker'
import { PRIVACY_LINE, weekOf } from './feel'
import { ProductImage } from './productUi'
import { UNMEASURED, WORKED, aimLabel, aimWords, answersFor, changeLine, levelLabel, seriesForAim, sharing, type ReviewSeries } from './review'
import { compactName, entryName, imageOf, useOutcomeSessions } from './routineModel'
import { RoutineSheet } from './RoutineSheet'
import { useReviewWindows } from './useReviewWindows'
import { failureText, useRoutineWrites } from './writes'

type Props = { entry: RoutineEntry | null; entries: RoutineEntry[]; onClose: () => void; onSwap: (e: RoutineEntry) => void }

/**
 * A product against the reason the person uses it: what was measured since they started (with what they noted at
 * each check-in), or their own answers for a goal Willow can't measure; then "did it work?" and what to do next.
 * Everything shown happened together; nothing here says the product caused it.
 */
export function ReviewSheet({ entry, entries, onClose, onSwap }: Props) {
  // the sheet follows the routine, so an answer or a new reason shows at once
  const current = entry ? (entries.find((e) => e.id === entry.id) ?? entry) : null
  return (
    <RoutineSheet open={current !== null} onClose={onClose} kind="side" title="Product review">
      {current ? <Review key={current.id} entry={current} entries={entries} onClose={onClose} onSwap={onSwap} /> : null}
    </RoutineSheet>
  )
}

function usePatterns(): ChangePatterns['patterns'] {
  const { getIdToken } = useAuth()
  const { mode } = useData()
  const [got, setGot] = useState<ChangePatterns['patterns']>([])
  useEffect(() => {
    if (mode !== 'live') return
    let alive = true
    getIdToken()
      .then((t) => api.patterns(t))
      .then((p) => alive && setGot(p.patterns))
      .catch(() => alive && setGot([]))
    return () => {
      alive = false
    }
  }, [mode, getIdToken])
  return got
}

function Review({ entry, entries, onClose, onSwap }: Omit<Props, 'entry'> & { entry: RoutineEntry }) {
  const writes = useRoutineWrites()
  const sessions = useOutcomeSessions()
  const patterns = usePatterns()
  const windowOf = useReviewWindows()
  const aims = entry.aims ?? []
  const [editing, setEditing] = useState(!aims.length)
  const [picked, setPicked] = useState<string[]>(aims)
  const [levels, setLevels] = useState<Record<string, number>>({})
  const [worked, setWorked] = useState<FeelVerdict | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const today = localDay()
  const weeks = weekOf(entry.started_at, entry.ended_at ?? today)
  const window = windowOf(entry)
  const stopped = Boolean(entry.ended_at)
  const unmeasured = aims.filter((a) => UNMEASURED.includes(a))
  const answered = worked !== null && unmeasured.every((a) => levels[a])

  const attempt = async (fn: () => Promise<unknown>) => {
    setSaving(true)
    setError(null)
    try {
      await fn()
      return true
    } catch (e) {
      setError(failureText(e, "Couldn't save. Nothing changed; try again."))
      return false
    } finally {
      setSaving(false)
    }
  }

  const saveAims = async () => {
    if (await attempt(() => writes.setAims(entry, picked))) setEditing(false)
  }

  const decide = async (decision: ReviewDecision) => {
    if (!worked) return
    if (!(await attempt(() => writes.review(entry, { levels, verdict: worked, decision })))) return
    onClose()
    if (decision === 'stop') await writes.stop(entry)
    else if (decision === 'swap') onSwap(entry)
    else if (decision === 'longer') toast(weeks >= window.full ? 'Saved. Willow asks again in 4 weeks.' : `Saved. Willow asks again in week ${window.full}.`)
    else toast(`Saved. ${compactName(entry)} stays in your routine.`)
  }
  const saveOnly = async () => {
    if (worked && (await attempt(() => writes.review(entry, { levels, verdict: worked })))) {
      toast('Saved.')
      onClose()
    }
  }

  const use = entry.recent_use
  const choice = 'min-h-11 rounded-pill px-4 text-[14px] transition-[scale,opacity] duration-200 ease-standard active:scale-[.97] disabled:opacity-40'

  return (
    <div className="flex flex-col gap-3 pb-2">
      <header className="flex items-center gap-3.5 pt-2 pr-16 pl-1">
        <ProductImage product={imageOf(entry)} size={52} decorative />
        <span className="flex min-w-0 flex-col gap-0.5">
          <h3 className="m-0 text-[20px] leading-[1.2] font-normal">{entryName(entry)}</h3>
          <span className="text-[13px] leading-[1.4] text-ink-2">
            {plural(weeks, 'week', 'weeks')}
            {stopped ? ' of use' : ''}
            {aims.length ? ` · for ${aimWords(aims)}` : ''}
            {use ? ` · used ${use.days_used} of the last ${use.of_days} days` : ''}
          </span>
        </span>
      </header>

      {editing ? (
        <section className="card flex flex-col gap-3 p-4">
          {/* products added before the reason was asked, or basics where it is optional: say why it is asked here */}
          {aims.length ? null : <p className="m-0 text-[13.5px] leading-[1.5] text-ink-2">No reason is saved for this product yet. Pick it once and Willow remembers it.</p>}
          <AimPicker suggested={entry.concerns} value={picked} onChange={setPicked} />
          <button type="button" disabled={!picked.length || saving} onClick={() => void saveAims()} className={`${choice} self-start bg-selected text-inverse`}>
            Save
          </button>
        </section>
      ) : (
        <>
          {aims.map((aim) =>
            UNMEASURED.includes(aim) ? (
              <OwnAnswers key={aim} entry={entry} aim={aim} value={levels[aim] ?? null} onChange={(level) => setLevels((l) => ({ ...l, [aim]: level }))} />
            ) : (
              <Readings key={aim} entry={entry} aim={aim} sessions={sessions} patterns={patterns} />
            ),
          )}
          {aims.map((aim) => {
            const others = sharing(entries, entry, aim)
            return others.length ? (
              <p key={aim} className="m-0 px-1 text-[13px] leading-[1.45] text-ink-2">
                Also in your routine for {aimLabel(aim)}: {others.map(compactName).join(', ')}. A change can’t be split between them.
              </p>
            ) : null
          })}

          <section className="card flex flex-col gap-3 p-4">
            <div className="flex flex-col gap-1.5">
              <span className="text-[16px]">Do you feel it worked?</span>
              <div role="group" aria-label="Do you feel it worked?" className="flex flex-wrap gap-1.5">
                {WORKED.map((w) => (
                  <Chip key={w.id} selected={worked === w.id} onToggle={() => setWorked(w.id)}>
                    {w.label}
                  </Chip>
                ))}
              </div>
            </div>
            {stopped ? (
              <button type="button" disabled={!answered || saving} onClick={() => void saveOnly()} className={`${choice} self-start bg-selected text-inverse`}>
                Save
              </button>
            ) : (
              <div className="flex flex-col gap-1.5">
                <span className="text-[14px] text-ink-2">What next?</span>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" disabled={!answered || saving} onClick={() => void decide('keep')} className={`${choice} bg-selected text-inverse`}>
                    Keep
                  </button>
                  <button type="button" disabled={!answered || saving} onClick={() => void decide('longer')} className={`${choice} shadow-[inset_0_0_0_1px_var(--line-strong)]`}>
                    Give it longer
                  </button>
                  {entry.product_id ? (
                    <button type="button" disabled={!answered || saving} onClick={() => void decide('swap')} className={`${choice} shadow-[inset_0_0_0_1px_var(--line-strong)]`}>
                      See a swap
                    </button>
                  ) : null}
                  <button type="button" disabled={!answered || saving} onClick={() => void decide('stop')} className={`${choice} shadow-[inset_0_0_0_1px_var(--line-strong)]`}>
                    Stop
                  </button>
                </div>
                {!answered ? <span className="text-[12.5px] text-ink-2">Answer above first.</span> : null}
              </div>
            )}
          </section>

          <button type="button" onClick={() => setEditing(true)} className="hit44 min-h-10 self-start px-1 text-[13px] text-ink-2 underline underline-offset-4">
            Change what it’s for
          </button>
        </>
      )}

      {error ? (
        <p role="alert" className="m-0 rounded-[18px] bg-avoid-bg px-4 py-3 text-[14px] text-avoid">
          {error}
        </p>
      ) : null}
      <p className="m-0 px-1 text-[12px] leading-[1.45] text-ink-2">{PRIVACY_LINE} What happened together is not proof the product caused it.</p>
    </div>
  )
}

/** A goal Willow can't measure: the person's earlier answers, then how it feels now. */
function OwnAnswers({ entry, aim, value, onChange }: { entry: RoutineEntry; aim: string; value: number | null; onChange: (level: number) => void }) {
  const before = answersFor(entry, aim)
  return (
    <section aria-label={aimLabel(aim)} className="card flex flex-col gap-3 p-4">
      <div className="flex flex-col gap-0.5">
        <span className="text-[16px] first-letter:uppercase">{aimLabel(aim)}</span>
        <span className="text-[13px] leading-[1.45] text-ink-2">Photos can’t measure this, so your answer is the record.</span>
      </div>
      {before.length ? (
        <ul className="m-0 flex list-none flex-col p-0">
          {before.map((a) => (
            <li key={`${a.week}-${a.at}`} className="flex justify-between gap-3 border-t border-line py-2 text-[14px] first:border-t-0">
              <span className="text-ink-2">{a.week === 0 ? 'When you started' : `Week ${a.week}`}</span>
              <span>{levelLabel(a.level)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <LevelPicker label="How does your skin feel now?" value={value} onChange={onChange} />
    </section>
  )
}

/** A goal Willow reads: the reading at each check-in since the start, with what was noted at each. */
function Readings({ entry, aim, sessions, patterns }: { entry: RoutineEntry; aim: string; sessions: Session[]; patterns: ChangePatterns['patterns'] }) {
  const series = seriesForAim(sessions, aim, entry.started_at)
  if (!series)
    return (
      <section aria-label={aimLabel(aim)} className="card flex flex-col gap-1 p-4">
        <span className="text-[16px] first-letter:uppercase">{aimLabel(aim)}</span>
        <span className="text-[13.5px] leading-[1.5] text-ink-2">
          No check-in since you started has a reading for this yet.{aim === 'texture_pores' ? ' Pores and texture are read from a close-up.' : ''}
        </span>
      </section>
    )
  return <Series series={series} patterns={patterns.filter((p) => p.metric_id === series.metric)} />
}

function Series({ series, patterns }: { series: ReviewSeries; patterns: ChangePatterns['patterns'] }) {
  const meta = METRIC_META[series.metric]
  // the latest reading's band and unit say how every number is written
  const suffix = unitOf({ id: series.metric, unit: series.unit })
  const show = (v: number) => fmtValue(v, { mdc95: series.band, unit: series.unit })
  const points = series.points.map((p) => ({ t: Date.parse(p.at), v: p.value }))
  return (
    <section aria-label={meta.label} className="card flex flex-col gap-3 p-4">
      <div className="flex flex-col gap-1">
        <span className="text-[16px]">
          {meta.label}
          {series.site === 'face_full' ? '' : ' · close-up'}
        </span>
        <span className="text-[14px] leading-[1.5]">{changeLine(series, WANTED[series.metric], show)}</span>
      </div>
      {points.length > 1 ? (
        <div className="text-ink">
          <FluidTrend points={points} baseline={series.points[0].value} band={series.band} height={80} label={`${meta.label} at each check-in`} />
          <span className="text-[12px] text-ink-2">Dashed line: where you started. Shaded: your normal range around it.</span>
        </div>
      ) : null}
      <ul className="m-0 flex list-none flex-col p-0">
        {series.points.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line py-2 text-[14px] first:border-t-0">
            <span className="w-[64px] shrink-0 text-ink-2">{fmtDate(p.at, { day: 'numeric', month: 'short' })}</span>
            <span className="w-[72px] shrink-0 tabular-nums">
              {show(p.value)}
              {suffix}
            </span>
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
              {p.before ? <span className="text-[12.5px] text-ink-2">Before you started</span> : null}
              {p.noted.map((n) => (
                <Chip key={n} tone="tag">
                  {n}
                </Chip>
              ))}
            </span>
          </li>
        ))}
      </ul>
      {patterns.length ? (
        <div className="flex flex-col gap-1 rounded-[18px] bg-sunken px-4 py-3 text-[13.5px] leading-[1.5]">
          <span className="text-[12px] text-ink-2">Across all your check-ins</span>
          {patterns.map((p) => (
            <span key={p.group}>{p.text}</span>
          ))}
        </div>
      ) : null}
    </section>
  )
}
