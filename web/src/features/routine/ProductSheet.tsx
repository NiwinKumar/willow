import { AlertCircle, Camera, ExternalLink, FlaskConical, MessageSquareQuote, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { useMaybeShell } from '../../components/shell/ShellContext'
import { Button } from '../../components/ui/Button'
import { Chip } from '../../components/ui/Chip'
import { SegmentedControl } from '../../components/ui/SegmentedControl'
import { ProductImage } from '../../components/willow/ProductImage'
import { imageCredit } from '../../components/willow/productVisual'
import { VerdictGlyph } from '../../components/willow/Verdict'
import { useOwner, useRoutine, useRoutineCheck, useRoutineReader } from '../../data/hooks'
import type { Product, RoutineEntry, RoutineSchedule, StorePrice } from '../../data/types'
import { api, localDay, retailerSaid } from '../../lib/api'
import { CONCERN_LABEL, hasFullFacts, NO_PRICE } from '../../lib/catalog'
import { aNum, fmtDate, fmtPrice, plural } from '../../lib/format'
import { outcomeFor, type Outcome } from '../../lib/outcome'
import { useQuery } from '../../lib/query'
import { COMMISSION_NOTE, useStoreClick, type ClickSurface } from '../../lib/clicks'
import { useChecks, useEvidenceClock } from '../../lib/safety'
import { withRoutinePairings } from '../../lib/pairing'
import { useOutcomes } from '../../lib/useOutcomes'
import { useProductTests, testDay } from './productTests'
import { FinishCard } from './FinishCard'
import { HowMuch } from './HowMuchCard'
import { LastUsedLine } from './LastUsedLine'
import { PairNotes } from './PairNotes'
import { activeLabel, categoryOf, entryName, metaLine, OUTCOME_GLYPH, useOutcomeSessions } from './routineModel'
import { addDays, scheduleWords, usedOn, weekdayOf, WEEKDAYS } from './schedule'
import { RoutineSheet } from './RoutineSheet'
import { StartTest } from './StartTest'
import { FeelCard } from './FeelCard'
import { strongActives, verdictDue } from './actives'
import { CheckForMe, CheckReasons } from './checked'
import { ProvenChip } from './proven'
import { useProofTiers } from './proofTiers'
import { FullFactsComing } from './FullFactsComing'
import { ReactionSheet, type ReactionTarget } from './ReactionSheet'
import { StartSlowCard } from './StartSlowCard'
import { failureText, useRoutineWrites } from './writes'

/** `focus: 'feel'` opens the sheet scrolled to "How does it feel?" (from the routine's quick check). */
export type ProductTarget = { entry: RoutineEntry; focus?: 'feel' } | { product: Product } | { productId: string }

const WHEN = [
  { value: 'am', label: 'Morning' },
  { value: 'pm', label: 'Evening' },
  { value: 'both', label: 'Both' },
] as const
type When = (typeof WHEN)[number]['value']
const toWhen = (s: ('am' | 'pm')[]): When => (s.length === 2 ? 'both' : s[0] === 'pm' ? 'pm' : 'am')
const toSlots = (w: When): ('am' | 'pm')[] => (w === 'both' ? ['am', 'pm'] : [w])

type Often = 'daily' | 'alternate' | 'days'

/** "₹599 · checked 14 Oct": a price read off that store's page on that day (never estimated). */
const storePrice = (p: StorePrice) => `${fmtPrice(p)} · checked ${fmtDate(p.checked)}`

/**
 * "Product information" side sheet (design: Willow App Routine, infoOpen): what the catalog says, what
 * your readings did since you started it, the synthetic cohort, and where to buy. A routine entry also gets
 * its own controls: when you use it, stop using, remove.
 */
export function ProductSheet({ target, onClose, onAdd, surface = 'product_sheet' }: { target: ProductTarget | null; onClose: () => void; onAdd?: (p: Product) => void; /** Where store clicks are counted (the sponsored card opens this sheet too). */ surface?: ClickSurface }) {
  return (
    <RoutineSheet open={target !== null} onClose={onClose} kind="side" title="Product information">
      {target ? <Body target={target} onClose={onClose} onAdd={onAdd} surface={surface} /> : null}
    </RoutineSheet>
  )
}

function Body({ target, onClose, onAdd, surface }: { target: ProductTarget; onClose: () => void; onAdd?: (p: Product) => void; surface: ClickSurface }) {
  const uid = useOwner()
  const shell = useMaybeShell()
  const routine = useRoutine()
  const sessions = useOutcomeSessions()
  const outcomes = useOutcomes()
  const writes = useRoutineWrites()
  const productId = 'entry' in target ? target.entry.product_id : 'product' in target ? target.product.product_id : target.productId
  const { tiers: proofTiersOf } = useProofTiers([productId])
  const { demo } = useRoutineReader()
  const fetched = useQuery(['catalog-product', productId, demo], (t) => (demo ? api.demoCatalogProduct(productId!) : api.catalogProduct(t, productId!)), { enabled: Boolean((uid || demo) && productId) && !('product' in target), public: demo, staleMs: 30 * 60_000 })
  const product: Product | null = 'product' in target ? target.product : (fetched.data ?? null)
  // "What people say" (api proof_ai.said): checked highlights of the cohort's counts; hidden when absent
  const said = useQuery(['proof-said', product?.product_id], () => retailerSaid(product!.product_id), { enabled: Boolean(product), staleMs: 30 * 60_000, public: true })
  const sayLines = said.data?.lines ?? []
  // The routine entry for this product, if it is in use (by id for an entry, by catalog id otherwise).
  const entry = 'entry' in target ? (routine.data?.find((e) => e.id === target.entry.id) ?? target.entry) : (routine.data?.find((e) => e.product_id === productId && !e.ended_at) ?? null)
  const inUse = entry !== null && !entry.ended_at
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [testing, setTesting] = useState(false)
  const [reaction, setReaction] = useState<ReactionTarget | null>(null)
  const clickStore = useStoreClick(surface)
  const checks = useChecks(productId ? [productId] : [])
  const routineCheck = useRoutineCheck(routine.data)
  // in use and flagged in a pairing by the routine check: "Check this" with that reason, as on its row
  const check = productId ? (inUse ? withRoutinePairings(checks.checks, routineCheck.data, routine.data ?? [], entryName) : checks.checks)[productId] : undefined
  const clock = useEvidenceClock()
  const tests = useProductTests()
  const navigate = useNavigate()
  const feelRef = useRef<HTMLElement>(null)
  const toFeel = 'entry' in target && target.focus === 'feel'
  useEffect(() => {
    if (!toFeel) return
    // after the sheet's slide-in, so the scroll lands where the person can see it
    const t = window.setTimeout(() => feelRef.current?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }), 380)
    return () => window.clearTimeout(t)
  }, [toFeel])

  const category = product?.category ?? entry?.category ?? 'other'
  const brand = product?.brand ?? entry?.brand ?? ''
  const name = product?.name ?? (entry ? entryName(entry) : '')
  const concerns = product?.concerns ?? entry?.concerns ?? []
  const actives = product?.key_actives ?? entry?.key_actives ?? []
  const inci = product?.inci ?? entry?.inci ?? []
  const strong = strongActives(actives)
  const due = inUse ? verdictDue({ category, key_actives: actives, started_at: entry.started_at }, clock.data) : null
  const cohort = product ? outcomes?.byProduct[product.product_id] : undefined
  const proof = productId ? proofTiersOf[productId] : undefined
  const outcome: Outcome | null = entry ? outcomeFor(entry, sessions) : null
  const image = { image_url: product?.image_url ?? entry?.image_url ?? null, image_source: product?.image_source ?? entry?.image_source ?? null }
  const credit = imageCredit(image)
  const running = tests.running
  // This product's running forearm test (by routine entry, else by catalog product).
  const ownTest = running && ((entry && running.entry_id === entry.id) || (productId && running.product_id === productId)) ? running : null
  const night = entry ? !entry.slots.includes('am') : true
  const often: Often = entry?.schedule?.kind ?? 'daily'
  const setSchedule = (next: RoutineSchedule | null) => entry && void run('schedule', () => writes.setSchedule(entry, next), "Couldn't change how often you use it. Try again.")
  const pickOften = (o: Often) => {
    if (!entry || o === often) return
    const today = localDay()
    if (o === 'daily') setSchedule(null)
    else if (o === 'alternate') setSchedule({ kind: 'alternate', anchor: today })
    // Chosen days start from today's weekday, so the product is still in use today.
    else setSchedule({ kind: 'days', days: [weekdayOf(today)], anchor: today })
  }
  const toggleDay = (d: number) => {
    if (!entry || entry.schedule?.kind !== 'days') return
    const days = entry.schedule.days ?? []
    const next = days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort()
    if (next.length) setSchedule({ ...entry.schedule, days: next })
  }

  const run = async (key: string, fn: () => Promise<unknown>, fail: string) => {
    setBusy(key)
    setError(null)
    try {
      await fn()
      return true
    } catch (e) {
      setError(failureText(e, fail))
      return false
    } finally {
      setBusy(null)
    }
  }

  if (productId && !product && fetched.status === 'loading')
    return (
      <div aria-busy className="flex flex-col gap-3">
        <span className="skeleton block h-[300px] rounded-[40px]" />
        <span className="skeleton block h-5 w-1/2" />
        <span className="skeleton block h-8 w-3/4" />
      </div>
    )

  return (
    <div className="flex flex-col gap-3 pb-2">
      <div className="relative grid min-h-[300px] place-items-center rounded-[40px] pb-6 squircle" style={{ background: `radial-gradient(60% 60% at 50% 55%, ${categoryOf(category).c[0]}, transparent 72%), var(--bg-sunken)` }}>
        <ProductImage product={{ image_url: image.image_url, category, name }} size={image.image_url ? 160 : 120} breathe={!image.image_url} />
        <span className="absolute inset-x-5 bottom-3.5 text-[12px] text-ink-2">
          {credit ? (
            <a href={image.image_source!} target="_blank" rel="noopener noreferrer" className="hit44 underline-offset-4 hover:underline">
              Image: {credit} <span aria-hidden>↗</span>
              <span className="sr-only"> (opens in new tab)</span>
            </a>
          ) : (
            'No photo for this product · the colour shows the category'
          )}
        </span>
      </div>

      <div className="flex flex-col gap-1.5 px-2 py-1.5">
        <span className="text-[14px] text-ink-2">{metaLine(brand, category, product?.size)}</span>
        <h3 className="text-[26px] leading-[1.1] font-normal tracking-[-0.02em]">{name}</h3>
        {product?.variants?.length ? <span className="text-[13px] text-ink-2">Also sold as: {product.variants.map((v) => v.name).join(' · ')}</span> : null}
        {product?.price ? (
          <span className="text-[16px]">
            {fmtPrice(product.price)} <span className="text-[14px] text-ink-2">· catalog price, checked {fmtDate(product.last_verified, { day: 'numeric', month: 'short', year: 'numeric' })}</span>
          </span>
        ) : product ? (
          <span className="text-[14px] text-ink-2">{NO_PRICE}</span>
        ) : productId ? null : (
          <span className="text-[14px] text-ink-2">Your own product · not in the catalog</span>
        )}
        {due ? (
          <span className="text-[13.5px] text-ink-2" style={{ animation: 'wRise .4s 120ms both' }}>
            Verdict due {fmtDate(localDay(due.due), { day: 'numeric', month: 'long' })} · {due.row.grade === 'C' ? `${aNum(due.weeks)} ${due.weeks}-week window for ${due.active.toLowerCase()}` : `trials of ${due.active.toLowerCase()} usually run ${due.weeks} weeks`}
            {due.row.source?.url ? (
              <>
                {' · '}
                <a href={due.row.source.url} target="_blank" rel="noopener noreferrer" className="hit44 underline underline-offset-2">
                  {due.row.source.label}
                  <span className="sr-only"> (opens in new tab)</span>
                </a>
              </>
            ) : null}
          </span>
        ) : null}
      </div>

      {proof ? (
        // Willow Proof's verdict on it (item 11): the tier and its claim-ready line, before the facts.
        <div className="flex flex-col gap-1.5 px-1">
          <ProvenChip tier={proof} />
          <p className="m-0 text-[13px] leading-[1.5] text-pretty text-ink-2">{proof.evidence}</p>
        </div>
      ) : null}
      {product && !hasFullFacts(product) ? <FullFactsComing product={product} /> : null}
      {check ? <CheckReasons check={check} profileComplete={checks.profileComplete} /> : productId ? <CheckForMe className="px-2" /> : null}

      <div className="flex flex-wrap gap-2 px-1">
        {inUse ? (
          <span className="flex min-h-12 items-center rounded-pill bg-lime px-[18px] text-[14px]">✓ In your routine {entry.started_at.slice(0, 10) > localDay() ? 'from' : 'since'} {fmtDate(entry.started_at)}</span>
        ) : product && onAdd ? (
          <Button variant="ink" onClick={() => onAdd(product)}>
            Add to routine
          </Button>
        ) : null}
        {shell && name ? (
          <Button
            variant="outline"
            onClick={() => {
              shell.openAdvisor(`Tell me about the ${[brand, name].filter(Boolean).join(' ')}`, name)
              onClose()
            }}
          >
            Ask Wisp
          </Button>
        ) : null}
        {productId || inUse ? (
          <Button variant="ghost" icon={AlertCircle} onClick={() => setReaction({ product_id: productId ?? null, entry_id: entry?.id ?? null, name })}>
            I had a reaction
          </Button>
        ) : null}
      </div>

      {strong.length ? (
        <details className="group card bg-sunken px-5 py-1">
          <summary className="flex min-h-12 cursor-pointer items-center justify-between gap-3 text-[14px]">
            <span>How to start it · patch test, go slow, sunscreen</span>
            <span aria-hidden className="text-ink-2 transition-[rotate] duration-300 ease-standard group-open:rotate-180">
              ⌄
            </span>
          </summary>
          <div className="pb-4">
            <StartSlowCard compact name={name} actives={strong} />
          </div>
        </details>
      ) : null}

      {inUse ? (
        <div className="card flex flex-col gap-3 bg-sunken px-5 py-4">
          <span className="text-[14px] text-ink-2">When you use it</span>
          <SegmentedControl
            label="When you use it"
            options={WHEN.map((w) => ({ value: w.value, label: w.label }))}
            value={toWhen(entry.slots)}
            onChange={(w) => void run('slots', () => writes.setSlots(entry, toSlots(w)), "Couldn't change when you use it. Try again.")}
          />
          <span className="text-[14px] text-ink-2">How often</span>
          <SegmentedControl
            label="How often"
            options={[
              { value: 'daily', label: night ? 'Every night' : 'Every day' },
              { value: 'alternate', label: night ? 'Every other night' : 'Every other day' },
              { value: 'days', label: 'Chosen days' },
            ]}
            value={often}
            onChange={pickOften}
          />
          {entry.schedule?.kind === 'days' ? (
            <div role="group" aria-label="Days you use it" className="flex flex-wrap gap-1.5">
              {WEEKDAYS.map((d, i) => (
                <Chip key={d} selected={(entry.schedule?.days ?? []).includes(i)} onToggle={() => toggleDay(i)} disabled={busy === 'schedule'}>
                  {d}
                </Chip>
              ))}
            </div>
          ) : null}
          {entry.schedule?.kind === 'alternate' ? (
            <span className="flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
              {usedOn(entry.schedule) ? (night ? 'Tonight is on.' : 'Today is on.') : night ? 'It rests tonight ☾.' : 'It rests today ☾.'}
              <Button variant="ghost" size="sm" onClick={() => setSchedule({ kind: 'alternate', anchor: usedOn(entry.schedule) ? addDays(localDay(), 1) : localDay() })}>
                {usedOn(entry.schedule) ? (night ? 'Rest it tonight instead' : 'Rest it today instead') : night ? 'Use it tonight instead' : 'Use it today instead'}
              </Button>
            </span>
          ) : entry.schedule?.kind === 'days' ? (
            <span className="text-[13px] text-ink-2">{scheduleWords(entry.schedule, night)}. On other days it shows as resting and isn't counted as missed.</span>
          ) : null}
          <LastUsedLine entry={entry} />
          <PairNotes entry={entry} />
          <HowMuch entry={entry} />
          {entry.recent_use ? (
            <span className="text-[13px] text-ink-2">
              Used on {entry.recent_use.days_used} of {plural(entry.recent_use.of_days, 'day', 'days')} lately (from your ticks).
            </span>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" loading={busy === 'stop'} onClick={() => void run('stop', () => writes.stop(entry).then(onClose), "Couldn't stop it. Try again.")}>
              Stop using
            </Button>
            {confirmRemove ? null : (
              <Button variant="ghost" size="sm" icon={Trash2} onClick={() => setConfirmRemove(true)}>
                Remove (added by mistake)
              </Button>
            )}
          </div>
          {confirmRemove ? (
            <div role="alert" className="flex flex-col gap-2 rounded-md bg-avoid-bg p-3.5 text-[14px] text-avoid">
              <span>This deletes {entryName(entry)} and every day you ticked it. Stop using keeps its history instead.</span>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="ink" loading={busy === 'remove'} onClick={() => void run('remove', () => writes.remove(entry), "Couldn't remove it. Nothing was deleted; try again.").then((ok) => ok && onClose())}>
                  Delete it
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(false)}>
                  Keep it
                </Button>
              </div>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-[13px] text-avoid">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}

      {inUse || productId ? (
        <div className="card flex flex-col gap-3 bg-sunken px-5 py-4">
          {/* Section titles in this sheet are one style (as "How does it feel?"), not mono eyebrows. */}
          <h4 className="text-[17px] font-normal">Try it on one forearm first</h4>
          {ownTest ? (
            <>
              <span className="text-[15px]">
                On your forearm · day {testDay(ownTest).day} of {ownTest.length_days}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => {
                  onClose()
                  navigate('/test')
                }}
              >
                Open the test
              </Button>
            </>
          ) : testing ? (
            <StartTest preset={inUse ? { entry_id: entry.id, name, fixedName: true } : { product_id: productId ?? undefined, name, fixedName: true }} onCancel={() => setTesting(false)} onStarted={onClose} />
          ) : (
            <>
              <span className="text-[14px] leading-[1.5] text-ink-2">
                {running ? `A test of ${running.name} is running; end it before starting another.` : 'See what it does on one forearm square, against an untouched square on the other arm, before it goes on your face.'}
              </span>
              <Button variant="outline" size="sm" icon={FlaskConical} className="self-start" disabled={Boolean(running) || tests.status !== 'ready'} onClick={() => setTesting(true)}>
                Test this product
              </Button>
            </>
          )}
        </div>
      ) : null}

      {concerns.length || actives.length || inci.length ? (
        <div className="card flex flex-col gap-2.5 bg-sunken px-5 py-4">
          {concerns.length ? (
            <>
              <span className="text-[14px] text-ink-2">Concerns</span>
              <span className="flex flex-wrap gap-1.5">
                {concerns.map((c) => (
                  <span key={c} className="rounded-pill bg-canvas px-3 py-1.5 text-[13px]">
                    {(CONCERN_LABEL[c] ?? c).replace(/^./, (x) => x.toUpperCase())}
                  </span>
                ))}
              </span>
            </>
          ) : null}
          {actives.length ? (
            <>
              <span className="text-[14px] text-ink-2">Actives</span>
              <span className="flex flex-wrap gap-1.5">
                {actives.map((a) => (
                  <span key={a.name} className="rounded-pill bg-lime px-3 py-1.5 text-[13px]">
                    {activeLabel(a)}
                  </span>
                ))}
              </span>
            </>
          ) : null}
          {inci.length ? (
            <details className="text-[14px] leading-[1.55]">
              <summary className="flex min-h-10 cursor-pointer items-center">Full ingredient list · {product ? 'from catalog' : 'as saved'}</summary>
              <p className="mt-1.5 text-ink-2">{inci.join(', ')}</p>
            </details>
          ) : null}
        </div>
      ) : null}

      {/* the person's own view, current or stopped; the felt-vs-readings line only beside visible readings */}
      {entry ? <FeelCard ref={feelRef} entry={entry} outcome={inUse ? outcome : null} /> : null}
      {entry ? <FinishCard entry={entry} /> : null}

      {inUse && outcome ? (
        <div className="card flex flex-col gap-1.5 bg-sunken px-5 py-4">
          <h4 className="text-[17px] font-normal">Your readings since you started</h4>
          <span className="flex items-center gap-2 text-[15px]">
            <VerdictGlyph kind={OUTCOME_GLYPH[outcome.kind]} way={outcome.kind === 'real' ? outcome.way : undefined} />
            {outcome.text}
          </span>
          <span className="text-[13px] leading-[1.5] text-ink-2">{outcome.detail}</span>
        </div>
      ) : null}

      {product ? (
        <div className="flex flex-col gap-3 rounded-lg squircle bg-selected px-5 py-4 text-inverse">
          <span className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-[17px] font-normal">Cohort outcomes</h4>
            {/* simulated data is always labelled (DESIGN.md "Synthetic & demo data") */}
            {outcomes?.synthetic ? <span className="rounded-pill bg-[var(--synthetic-bg)] px-2.5 py-0.5 font-mono text-[11px] tracking-[.06em] text-[var(--synthetic-fg)]">SIMULATED DATA</span> : null}
          </span>
          {cohort ? (
            <>
              <span className="flex flex-wrap items-baseline gap-2.5">
                <span className="font-dot text-[56px] leading-none">{Math.round(cohort.rate * 100)}%</span>
                <span className="text-[14px] text-[#BDBAB4]">of {cohort.n} people</span>
              </span>
              <span aria-hidden className="block h-2.5 overflow-hidden rounded-[10px] bg-[#2A2A2A]">
                <span className="block h-full origin-left rounded-[10px] motion-safe:animate-[wFill_.9s_var(--ease-standard)_.2s_both]" style={{ width: `${Math.round(cohort.rate * 100)}%`, background: 'linear-gradient(90deg, var(--aura-violet), var(--aura-pink), var(--aura-coral))' }} />
              </span>
              <span className="text-[14px] leading-[1.5] text-[#E4E1DB]">
                were still improved beyond their normal range at week 8 on what it targets.{cohort.weeks !== null ? ` The improvement typically began around week ${cohort.weeks}.` : ''}
              </span>
            </>
          ) : (
            <span className="text-[15px] leading-[1.5]">{outcomes ? 'No outcome data shown. Fewer than 10 people in the cohort used this, or outcomes aren’t tracked for this category.' : 'Cohort outcomes are not available right now.'}</span>
          )}
        </div>
      ) : null}

      {sayLines.length ? (
        <div className="card flex flex-col gap-2.5 bg-sunken px-5 py-4">
          <span className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-[17px] font-normal">What people say</h4>
            {/* simulated data is always labelled (DESIGN.md "Synthetic & demo data") */}
            {said.data?.cohort.kind !== 'real' ? <span className="rounded-pill bg-[var(--synthetic-bg)] px-2.5 py-0.5 font-mono text-[11px] tracking-[.06em] text-[var(--synthetic-fg)]">SIMULATED DATA</span> : null}
          </span>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {sayLines.map((l) => (
              <li key={l.text} className="flex items-start gap-2.5">
                {l.kind === 'said' ? <MessageSquareQuote size={16} strokeWidth={1.5} aria-hidden className="mt-1 shrink-0 text-ink-2" /> : <Camera size={16} strokeWidth={1.5} aria-hidden className="mt-1 shrink-0 text-ink-2" />}
                <span className="flex flex-col">
                  <span className="text-[15px] leading-[1.5]">{l.text}</span>
                  <span className="text-[12px] text-ink-2">{l.kind === 'said' ? 'Said by people using it' : 'Measured from photos'}</span>
                </span>
              </li>
            ))}
          </ul>
          <span className="text-[12px] leading-[1.5] text-ink-2">Summarised by Gemini from the cohort’s counts; every number is checked against them. Not a medical assessment.</span>
        </div>
      ) : null}

      {product?.stores.length ? (
        <div className="flex flex-col gap-2">
          <span className="px-1.5 text-[14px] text-ink-2">Where to buy</span>
          {product.stores.map((s) => (
            <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer" onClick={() => clickStore(product.product_id, s.store)} onAuxClick={() => clickStore(product.product_id, s.store)} aria-label={`${s.store}${s.price ? `, ${storePrice(s.price)}` : ''}, opens in new tab`} className="card flex min-h-[54px] items-center justify-between gap-3 bg-sunken px-5 text-[15px] no-underline hover:bg-muted">
              <span>{s.store}</span>
              <span className="flex items-center gap-2.5">
                {s.price ? (
                  <span className="flex flex-col items-end leading-tight">
                    <span className="tnum">{fmtPrice(s.price)}</span>
                    <span className="text-[11px] text-ink-2">checked {fmtDate(s.price.checked)}</span>
                  </span>
                ) : null}
                <ExternalLink size={16} strokeWidth={1.5} aria-hidden className="text-ink-2" />
              </span>
            </a>
          ))}
          <span className="px-1.5 text-[12px] text-ink-2">
            {product.stores.some((s) => s.price) ? 'Each price is what that store’s page showed on the day checked; it may have changed.' : product.price ? 'Store links only: the price above is the catalog’s one checked price.' : 'Store links only: no price has been checked yet.'}{' '}
            {COMMISSION_NOTE} Ranking is never sold; a sponsored card is always labelled Sponsored.
          </span>
        </div>
      ) : null}
      <ReactionSheet target={reaction} onClose={() => setReaction(null)} />
    </div>
  )
}
