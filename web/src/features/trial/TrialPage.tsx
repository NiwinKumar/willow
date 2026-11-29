import { useState } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'

import { useShell } from '../../components/shell/ShellContext'
import { Button } from '../../components/ui/Button'
import { EmptyState } from '../../components/ui/EmptyState'
import { Disclaimer } from '../../components/willow/Disclaimer'
import { VerdictGlyph } from '../../components/willow/Verdict'
import { WillowLoader } from '../../components/willow/WillowLoader'
import { localDay, type WhyTrialOffer } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { Crumb, Page } from '../progress/parts'
import { TrialChart } from './TrialChart'
import { otherSide, sideWords, useDemoTrialPlan, useTrial, useTrialWrites, type Trial, type TrialReading } from './trialApi'

/** /trial/new?entry=… (start; from the why sheet also &why=<check-in>&metric=<reading>), /trial/example (simulated,
 * labelled), /trial/demo?why=…&metric=… (Mei's plan from her why answer, demo mode, read-only), /trial/:id (a running
 * or ended trial). */
export default function TrialPage() {
  const { id = '' } = useParams()
  const [params] = useSearchParams()
  const sid = params.get('why')
  const metric = params.get('metric')
  if (id === 'demo') return <DemoPlan sessionId={sid} metricId={metric} />
  if (id === 'new') return <StartTrial entryId={params.get('entry')} why={sid && metric ? { session_id: sid, metric_id: metric } : null} />
  return <TrialView id={id} />
}

function StartTrial({ entryId, why }: { entryId: string | null; why: { session_id: string; metric_id: string } | null }) {
  const navigate = useNavigate()
  const writes = useTrialWrites()
  const [busy, setBusy] = useState(false)
  // the why sheet's words, for this page only (the api reads the reason back from the check-in itself)
  const offer = (useLocation().state as { why?: WhyTrialOffer } | null)?.why ?? null
  const start = async () => {
    if (!entryId) return
    setBusy(true)
    try {
      const t = await writes.start(entryId, localDay(), why)
      navigate(`/trial/${t.id}`, { replace: true })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'The trial did not start.')
      setBusy(false)
    }
  }
  return (
    <Page label="Split-face trial">
      <Crumb to="/routine" back="Routine" here="Split-face trial" />
      <section className="card flex max-w-[640px] flex-col gap-4 p-6">
        <h1 className="m-0 font-serif text-[34px] leading-[1.05] font-normal">Did it actually work?</h1>
        <p className="m-0 text-[15px] leading-[1.5] text-ink-2">
          Use this product on one side of your face only, for a few weeks. Willow compares that side with the other one at every check-in. Light, season and sleep reach both sides alike, so what is left is the product, on your skin.
        </p>
        {why && offer && offer.entry_id === entryId ? (
          <p className="m-0 rounded-[14px] bg-sunken p-3 text-[14px] leading-[1.45]">
            <span className="text-ink-2">Why this trial: </span>
            {offer.label} moved after you started {offer.name}, but your check-ins alone can't single it out ({offer.reason}). A split-face trial can tell whether it is {offer.name}, on your skin.
          </p>
        ) : null}
        <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-[14px] leading-[1.45]">
          <li>Willow picks the side at random, so neither side is favoured.</li>
          <li>You get a short protocol: what to apply where, and what to keep the same.</li>
          <li>Your normal face check-ins are the measurements. No extra photos.</li>
        </ul>
        <p className="m-0 text-[13px] text-ink-2">Take a face check-in today, before the first application: it is the trial's baseline.</p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void start()} disabled={busy || !entryId}>
            {busy ? 'Writing your protocol…' : 'Start the trial'}
          </Button>
          <Button variant="ghost" onClick={() => navigate('/trial/example')}>
            See an example
          </Button>
        </div>
      </section>
    </Page>
  )
}

/** Demo mode: the plan the why sheet's offer leads to, built by the api from Mei's own why answer (Gemini's protocol,
 * checked, with its reason). Nothing starts here; a judge starts a trial in an account of their own. */
function DemoPlan({ sessionId, metricId }: { sessionId: string | null; metricId: string | null }) {
  const navigate = useNavigate()
  const q = useDemoTrialPlan(sessionId, metricId)
  const p = q.data
  if (sessionId && metricId && (q.status === 'loading' || (q.status === 'idle' && !p))) return <WillowLoader inline label="Loading Mei's plan" />
  if (!p) return <EmptyState title="No trial plan to show" body="Mei's why answer for this reading has no split-face trial to show." />
  return (
    <Page label="Split-face trial">
      <Crumb to="/routine" back="Routine" here="Split-face trial" />
      <p role="note" className="m-0 self-start rounded-pill bg-sunken px-3.5 py-1.5 text-[13px]">
        {p.note}
      </p>
      <header className="flex flex-col gap-1">
        <h1 className="m-0 font-serif text-[34px] leading-[1.05] font-normal">{p.brand ? `${p.brand} ${p.name}` : p.name}</h1>
        <p className="m-0 text-[14px] text-ink-2">
          A plan from the check-in of {fmtDate(p.started_at)} · {p.weeks} weeks · nothing measured yet
        </p>
      </header>
      <div className="grid gap-3.5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        <ProtocolCard trial={p} />
        <section aria-label="What the trial would show" className="card flex flex-col gap-3 self-start p-5 text-[14px] leading-[1.5]">
          <h2 className="m-0 text-h3 font-normal">What the trial would show</h2>
          <p className="m-0">
            Every face check-in after the start compares the trial side with the other side on {p.offer.label.toLowerCase()}. Light, season and sleep reach both sides alike, so what is left is the product, on her skin.
          </p>
          <div>
            <Button variant="ghost" onClick={() => navigate('/trial/example')}>
              See a worked example
            </Button>
          </div>
        </section>
      </div>
      <Disclaimer />
    </Page>
  )
}

function TrialView({ id }: { id: string }) {
  const q = useTrial(id)
  const shell = useShell()
  const writes = useTrialWrites()
  const [ending, setEnding] = useState(false)
  const t = q.data
  if (q.status === 'loading' || (q.status === 'idle' && !t)) return <WillowLoader inline label="Loading your trial" />
  if (!t) return <EmptyState title="Trial not found" body="It may have been removed." />
  const end = async () => {
    setEnding(true)
    try {
      await writes.end(t.id)
    } catch {
      toast.error('The trial did not end. Try again.')
    }
    setEnding(false)
  }
  const a = t.analysis
  const running = t.status === 'active'
  return (
    <Page label="Split-face trial">
      <Crumb to="/routine" back="Routine" here="Split-face trial" />
      {t.simulated ? (
        <p role="note" className="m-0 self-start rounded-pill bg-sunken px-3.5 py-1.5 text-[13px]">
          Example built from simulated numbers. Not a measurement of anyone.
        </p>
      ) : null}
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 font-serif text-[34px] leading-[1.05] font-normal">{t.name}</h1>
          <p className="m-0 text-[14px] text-ink-2">
            On {sideWords(t.side)}, the other side as the comparison · started {fmtDate(t.started_at)} · {running ? `week ${Math.max(0, Math.floor(a.weeks_in))} of ${t.weeks}` : `ended ${t.ended_at ? fmtDate(t.ended_at) : ''}`}
          </p>
        </div>
        {running && !t.simulated ? (
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => shell.openCheckIn()}>
              Check in
            </Button>
            <Button variant="ghost" size="sm" disabled={ending} onClick={() => void end()}>
              {a.due ? 'Finish the trial' : 'End early'}
            </Button>
          </div>
        ) : null}
      </header>
      <div className="grid gap-3.5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        {t.protocol ? <ProtocolCard trial={t} /> : null}
        <section aria-label="Results by reading" className="flex flex-col gap-3.5">
          {!a.baseline ? (
            <div className="card p-5 text-[14px] leading-[1.5]">
              No baseline check-in yet. Take a face check-in before your first application (or within 2 days of the start); later check-ins are compared with it.
            </div>
          ) : (
            <p className="m-0 text-[13px] text-ink-2">
              Compared with your check-in of {fmtDate(a.baseline.day)} · {a.checkins} check-in{a.checkins === 1 ? '' : 's'} since · a verdict needs {a.min_checkins}
            </p>
          )}
          {a.readings.map((r) => (
            <ReadingCard key={r.id} r={r} side={t.side} final={!running || a.due} />
          ))}
          <p className="m-0 text-[12.5px] text-ink-2">{a.caveat}</p>
        </section>
      </div>
      <Disclaimer />
    </Page>
  )
}

function ProtocolCard({ trial }: { trial: Pick<Trial, 'protocol' | 'side' | 'weeks'> }) {
  const p = trial.protocol!
  const list = (title: string, items: string[]) =>
    items.length ? (
      <div className="flex flex-col gap-1.5">
        <h3 className="m-0 text-[13px] font-normal text-ink-2">{title}</h3>
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-[14px] leading-[1.45]">
          {items.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      </div>
    ) : null
  return (
    <section aria-label="Your protocol" className="card flex flex-col gap-4 p-5">
      <div className="flex items-center gap-3">
        <SideFace side={trial.side} />
        <div className="flex flex-col">
          <h2 className="m-0 text-h3 font-normal">Trial side: {sideWords(trial.side).replace('your ', '')}</h2>
          <span className="text-[13px] text-ink-2">
            Picked at random by Willow · {trial.weeks} weeks · the {otherSide(trial.side)} side is the comparison
          </span>
        </div>
      </div>
      {p.patch_test ? <p className="m-0 rounded-[14px] bg-sunken p-3 text-[13.5px] leading-[1.45]">{p.patch_test}</p> : null}
      {p.why ? (
        <p className="m-0 text-[14px] leading-[1.45]">
          <span className="text-ink-2">Why this trial: </span>
          {p.why}
        </p>
      ) : null}
      {p.caveats.map((c) => (
        <p key={c} className="m-0 text-[13.5px] leading-[1.45] text-ink-2">
          {c}
        </p>
      ))}
      {list('Steps', p.steps)}
      {list('Keep the same on both sides', p.keep_same)}
      {list('Every week', p.rules)}
      {list('The result is unreliable if', p.invalid_if)}
      <p className="m-0 text-[12px] text-ink-2">{p.source === 'gemini' ? 'Steps written by Gemini from the product and your routine, then checked. Side, readings and length set by Willow.' : 'Willow’s standard protocol.'}</p>
    </section>
  )
}

const GLYPH = { changed_more: 'changed', no_difference: 'normal', not_enough: 'notEnough' } as const

function ReadingCard({ r, side, final }: { r: TrialReading; side: Trial['side']; final: boolean }) {
  const lead = r.verdict === 'not_enough' ? '' : final ? 'Result: ' : 'So far: '
  return (
    <section aria-label={r.label} className="card flex flex-col gap-3 p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="m-0 text-h3 font-normal">{r.label}</h2>
        <span className="flex items-center gap-1.5 text-[13px]">
          <VerdictGlyph kind={GLYPH[r.verdict]} way={r.way === 'other_way' ? 'otherWay' : r.way === 'improved' ? 'improved' : undefined} />
          {r.verdict === 'changed_more' ? 'Trial side moved more' : r.verdict === 'no_difference' ? 'No difference beyond the noise' : 'Not enough check-ins yet'}
        </span>
      </div>
      {r.points.length ? <TrialChart points={r.points} label={r.label} side={side} /> : null}
      <p className="m-0 text-[14px] leading-[1.45]">
        {lead}
        {r.words}
      </p>
    </section>
  )
}

/** A face outline with the trial side shaded (the person's right is on the viewer's left, as in a photo of them). */
function SideFace({ side }: { side: Trial['side'] }) {
  const viewerLeft = side === 'right'
  return (
    <svg viewBox="0 0 40 48" className="size-11 shrink-0" role="img" aria-label={`Trial side: ${side}`}>
      <defs>
        <clipPath id="trial-face">
          <ellipse cx="20" cy="24" rx="15" ry="20" />
        </clipPath>
      </defs>
      <rect x={viewerLeft ? 5 : 20} y="4" width="15" height="40" clipPath="url(#trial-face)" fill="var(--color-cta, #f4c6b6)" />
      <ellipse cx="20" cy="24" rx="15" ry="20" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <line x1="20" y1="6" x2="20" y2="42" stroke="currentColor" strokeWidth=".8" strokeDasharray="2 2" />
    </svg>
  )
}
