import { ArrowRight, Pause, Play, Square, Trash2 } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'

import { api, type Campaign } from '../../../lib/api'
import { setQueryData, useQuery } from '../../../lib/query'
import { type CampaignList, useCampaignList } from '../pipeline'
import { useAuth } from '../../../lib/useAuth'
import { ProductImage } from '../../routine/productUi'
import { findingResultLine } from '../discoverAct'
import { boostedAdds, campaignInsight, cumulativeDays, dateRange, durationText, goalLabel, HOLDOUT_MIN, nextMove, ownRecordInsight, runDay, skinLabel, timeLeft } from '../promote'
import { sectionPath, useRetailState } from '../state'
import { fetchProduct } from '../productData'
import type { ProductDetail } from '../types'
import { Badge, Bone, BrandLogo, Button, EmptyState, ErrorState, int, PageHeader, Panel, pct, ProofTierChip, pts, SkeletonKpis, SkeletonPanel, type Kpi } from '../ui'
import { BlobRadial, StreamChart } from '../ui/widgets'
import { ErrorBox, SampleBadge, StatusBadge, type Confirm } from './promote/CampaignCard'
import { ShopperPreview } from './promote/ShopperPreview'
import { useCampaignActions } from './promote/useCampaignActions'
import { useCampaignPoll } from './promote/useCampaignPoll'

/*
 * One campaign's dashboard (/retail/campaigns/:id). Everything on it is what Willow counts for that campaign:
 * who saw the Sponsored card, who clicked, who added the product to their routine, and the lift over the randomised
 * holdout (the adoption the campaign caused). Willow has no checkout, so "bought" is "added to routine"; where it
 * is shown is the placement and audience the campaign was set up with. Delivery is never split by goal or skin type.
 * URL: ?confirm=end|delete asks before ending or deleting (the Campaigns table's menu links here).
 */

type Listed = CampaignList

export default function CampaignDashboard() {
  const { user, loading, continueAsGuest } = useAuth()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (loading || user) return
    let alive = true
    continueAsGuest().catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [loading, user]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!user)
    return failed ? (
      <ErrorState title="Couldn’t start a workspace session" body="Campaigns belong to a signed-in account (a guest account is enough), and the guest sign-in did not work. Check the connection and reload." />
    ) : (
      <Loading />
    )
  return <Body uid={user.uid} />
}

function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading campaign" className="flex flex-col gap-6">
      <div aria-hidden className="flex flex-col gap-2">
        <Bone className="h-4 w-40" />
        <Bone className="h-8 w-[min(420px,70vw)]" />
      </div>
      <SkeletonKpis n={4} />
      <SkeletonPanel />
    </div>
  )
}

const dayLabel = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const count = (v: number, one: string, many = `${one}s`) => `${int(v)} ${v === 1 ? one : many}`

function Body({ uid }: { uid: string }) {
  const { campaignId = '' } = useParams()
  const navigate = useNavigate()
  const { carry, param, setParam } = useRetailState()
  const back = `${sectionPath('campaigns')}${carry}`

  const camps = useCampaignList()
  const elig = useQuery(['promo-eligibility', uid], (t) => api.eligibility(t).then((r) => r.products), { enabled: Boolean(uid), staleMs: 5 * 60_000 })
  // Live numbers: every 30 s while a campaign runs and the tab is visible (promote/useCampaignPoll).
  const refetch = camps.refetch
  useCampaignPoll(camps.data, refetch)

  const c = camps.data?.list.find((x) => x.id === campaignId) ?? null
  useEffect(() => {
    if (c) document.title = `${c.product ?? 'Campaign'} · Campaigns · Proof by Willow`
  }, [c])

  if (camps.status === 'error' && !camps.data) return <ErrorState title="Campaign couldn’t load" body="No numbers are shown rather than old ones. Try again in a minute." onRetry={() => void camps.refetch()} />
  if (!camps.data) return <Loading />
  if (!c)
    return (
      <EmptyState
        title="Campaign not found"
        body="It may have been deleted, or it belongs to another account. Campaigns are private to the account that launched them."
        action={{ label: 'Back to campaigns', to: back }}
      />
    )

  const editList = (f: (l: Campaign[]) => Campaign[]) => setQueryData<Listed>(camps.key, (prev) => ({ list: f(prev?.list ?? []), at: prev?.at ?? null }))
  const confirm = (['end', 'delete'] as const).find((k) => k === param('confirm')) ?? null

  return (
    <Dashboard
      c={c}
      back={back}
      productTo={`${sectionPath('products', c.product_id)}${carry}`}
      againTo={`${sectionPath('campaigns')}${carry}${carry ? '&' : '?'}new=${encodeURIComponent(c.product_id)}${c.skin_types.length ? `&skins=${c.skin_types.map(encodeURIComponent).join(',')}` : ''}`}
      eligibility={elig.data?.find((p) => p.product_id === c.product_id) ?? null}
      at={camps.data.at}
      confirm={confirm}
      setConfirm={(k) => setParam({ confirm: k })}
      onChanged={(n) => editList((l) => l.map((x) => (x.id === n.id ? n : x)))}
      onDeleted={(id) => {
        editList((l) => l.filter((x) => x.id !== id))
        toast('Campaign deleted')
        navigate(back, { replace: true })
      }}
      onStale={() => void refetch()}
    />
  )
}

function Dashboard({ c, back, productTo, againTo, eligibility, at, confirm, setConfirm, onChanged, onDeleted, onStale }: {
  c: Campaign
  back: string
  productTo: string
  /** The create sheet, prefilled with this campaign's product and skin types. */
  againTo: string
  eligibility: Parameters<typeof ShopperPreview>[0]['product'] | null
  at: number | null
  confirm: Confirm | null
  setConfirm: (k: Confirm | null) => void
  onChanged: (c: Campaign) => void
  onDeleted: (id: string) => void
  onStale: () => void
}) {
  const actions = useCampaignActions(c, { onChanged, onDeleted, onStale })
  // The product's own evidence (mixed cohort, all time), for the radial; the page reads fine without it.
  const [detail, setDetail] = useState<ProductDetail | null>(null)
  useEffect(() => {
    let alive = true
    fetchProduct(c.product_id, { cohort: 'mixed', range: 'all' }).then(
      (d) => alive && setDetail(d),
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [c.product_id])
  const s = c.stats
  const inc = s.incrementality
  const holdout = c.holdout_pct ?? 0.2
  const day = runDay(c)
  const name = c.product ?? c.product_id
  const kpis: Kpi[] = [
    { id: 'reach', label: 'People reached', value: s.reach !== undefined ? int(s.reach) : '—', note: s.impressions ? `Saw the card ${count(s.impressions, 'time')} in all` : 'No one yet' },
    { id: 'adds', label: 'Added to routine', value: int(s.adds), note: s.clicks ? `From ${count(s.clicks, 'click')} on the card` : 'From the card' },
    inc ? { id: 'lift', label: 'Lift over holdout', value: pts(inc.lift), note: `${pct(inc.exposed.rate)} vs ${pct(inc.holdout.rate)} added it` } : { id: 'lift', label: 'Lift over holdout', value: '—', note: c.status === 'ended' ? 'Not measured' : `Needs ${HOLDOUT_MIN} people in each group` },
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-proof-small text-ink-2">
          <Link to={back} className="rounded-ctl text-ink-2 no-underline hover:text-ink">
            Campaigns
          </Link>
          <span aria-hidden className="text-ink-3">
            /
          </span>
          <span className="truncate text-ink">{name}</span>
        </nav>
        <PageHeader
          leading={
            <span className="hidden shrink-0 overflow-hidden rounded-card border border-line bg-pf-bg2 p-1 sm:block">
              <ProductImage product={{ image_url: c.image_url, category: c.category ?? '', name }} size={56} />
            </span>
          }
          title={name}
          description={
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
              {c.brand ? (
                <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                  <BrandLogo brand={c.brand} size={18} />
                  {c.brand}
                </span>
              ) : null}
              <StatusBadge status={c.status} />
              {c.sample ? <SampleBadge /> : null}
              {c.run_by ? <span className="text-ink-2">Run by {c.run_by} · read-only</span> : null}
              <span aria-hidden className="text-ink-3">
                ·
              </span>
              {/* Ended: the badge already says so; "Ended 16 Nov · … ended early" said it three times. */}
              {c.status !== 'ended' ? (
                <>
                  <span className="tnum">{day ? `Day ${day.day} of ${day.of} · ${timeLeft(c)}` : timeLeft(c)}</span>
                  <span aria-hidden className="text-ink-3">
                    ·
                  </span>
                </>
              ) : null}
              <span className="tnum">
                {dateRange(c.starts_at, c.ends_at)} · {durationText(c).replace(/^ended early after/, 'stopped after')}
              </span>
            </span>
          }
          actions={
            <>
              <Button to={productTo}>Product evidence</Button>
              {c.run_by ? null : c.status === 'active' ? (
                <Button onClick={() => void actions.setStatus('paused')} disabled={actions.busy !== null}>
                  <Pause size={14} strokeWidth={1.8} aria-hidden />
                  {actions.busy === 'status' ? 'Pausing…' : 'Pause'}
                </Button>
              ) : c.status === 'paused' ? (
                <Button kind="primary" onClick={() => void actions.setStatus('active')} disabled={actions.busy !== null}>
                  <Play size={14} strokeWidth={1.8} aria-hidden />
                  {actions.busy === 'status' ? 'Resuming…' : 'Resume'}
                </Button>
              ) : null}
              {c.status !== 'ended' && !c.run_by ? (
                <Button onClick={() => setConfirm('end')} disabled={actions.busy !== null}>
                  <Square size={13} strokeWidth={1.8} aria-hidden />
                  End…
                </Button>
              ) : null}
              {c.run_by ? null : (
                <Button kind="ghost" onClick={() => setConfirm('delete')} disabled={actions.busy !== null}>
                  <Trash2 size={14} strokeWidth={1.8} aria-hidden />
                  Delete…
                </Button>
              )}
            </>
          }
        />
        {confirm ? <ConfirmBar kind={c.status === 'ended' && confirm === 'end' ? null : confirm} actions={actions} setConfirm={setConfirm} /> : null}
        {actions.error ? <ErrorBox error={actions.error} /> : null}
      </div>

      <Summary c={c} kpis={kpis} label={`Results for ${name}`} next={<NextMove c={c} againTo={againTo} productTo={productTo} onEnd={() => setConfirm('end')} />} />
      {c.source ? <FindingTest source={c.source} inc={inc} /> : null}

      <div className="grid gap-4 lg:grid-cols-12">
        <Story c={c} at={at} className="lg:col-span-8" />
        <Holdout c={c} holdout={holdout} className="lg:col-span-4" />
      </div>

      <div className={`grid gap-4 md:grid-cols-2 ${detail ? 'lg:grid-cols-3' : ''}`}>
        {detail ? <Works d={detail} productTo={productTo} /> : null}
        <Audience c={c} holdout={holdout} />
        {eligibility ? <Preview c={c} eligibility={eligibility} className={detail ? 'md:col-span-2 lg:col-span-1' : ''} /> : null}
      </div>
    </div>
  )
}

/** A campaign that tests a Discover finding: the finding's citation and, in one line, its estimate next to what the holdout measured. */
function FindingTest({ source, inc }: { source: NonNullable<Campaign['source']>; inc: Campaign['stats']['incrementality'] }) {
  return (
    <section aria-label="Testing a Discover finding" className="flex flex-col gap-1 rounded-card border border-proof-leaf-line bg-proof-leaf-soft/40 px-5 py-4 text-proof-small">
      <span className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-ink">Testing a Discover finding</span>
        {source.cohort !== 'real' ? <Badge tone="outline">Finding includes simulated data</Badge> : null}
      </span>
      <span className="text-ink-2 tnum">{source.citation}</span>
      <span className="text-ink tnum">{findingResultLine(source, inc)}</span>
    </section>
  )
}

function ConfirmBar({ kind, actions, setConfirm }: { kind: Confirm | null; actions: ReturnType<typeof useCampaignActions>; setConfirm: (k: Confirm | null) => void }) {
  if (!kind) return null
  const end = kind === 'end'
  return (
    <div role="group" aria-label={end ? 'Confirm end' : 'Confirm delete'} className="flex flex-wrap items-center justify-end gap-x-2 gap-y-2 rounded-card border border-line-strong bg-surface px-4 py-3">
      <span className="mr-auto text-proof-body text-ink">{end ? 'End it now? It stops for good; its results stay.' : 'Delete it and its stats? This can’t be undone.'}</span>
      <Button onClick={() => setConfirm(null)}>{end ? 'Keep running' : 'Keep it'}</Button>
      <Button
        kind="primary"
        disabled={actions.busy !== null}
        onClick={() =>
          end
            ? void actions.setStatus('ended').then((err) => {
                if (!err) setConfirm(null)
              })
            : void actions.remove()
        }
      >
        {end ? (actions.busy === 'status' ? 'Ending…' : 'End campaign') : actions.busy === 'delete' ? 'Deleting…' : 'Delete campaign'}
      </Button>
    </div>
  )
}

/**
 * The step after the verdict (P2B): run a clear winner again (the create sheet with the same product and skin
 * types), end a running card that does worse than its holdout, or look at where the product works. Four tests:
 * (1) the page no longer ends at a verdict; (2) the button says what it does, the line says why; (3) one button
 * under the verdict, nothing while the evidence is still coming; (4) the kit's Button, secondary weight.
 */
function NextMove({ c, againTo, productTo, onEnd }: { c: Campaign; againTo: string; productTo: string; onEnd: () => void }) {
  const m = nextMove(c)
  if (!m) return null
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
      {m.kind === 'end' ? (
        <Button onClick={onEnd}>{m.label}</Button>
      ) : (
        <Button to={m.kind === 'again' ? againTo : `${productTo}${productTo.includes('?') ? '&' : '?'}seg=skin#seg-h`}>
          {m.label} <ArrowRight size={14} strokeWidth={1.7} aria-hidden />
        </Button>
      )}
      <span className="text-proof-small text-ink-2">{m.why}</span>
    </div>
  )
}

const TONE_DOT: Record<ReturnType<typeof campaignInsight>['tone'], string> = { good: 'bg-proof-leaf', neutral: 'bg-[var(--pf-base)]', wait: 'bg-pf-amber' }

/** The answer first, and the three figures that back it, in one band: what the campaign is doing, then reach, adds and lift. */
function Summary({ c, kpis, label, next }: { c: Campaign; kpis: Kpi[]; label: string; next?: ReactNode }) {
  const insight = campaignInsight(c)
  return (
    <section aria-label={label} className="grid overflow-hidden rounded-card border border-line bg-surface lg:grid-cols-12">
      <div className="flex items-start gap-3 p-5 lg:col-span-5">
        <span aria-hidden className={`mt-2 size-2.5 shrink-0 rounded-full ${TONE_DOT[insight.tone]}`} />
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="m-0 text-[18px] font-semibold leading-6 tracking-[-0.02em] text-ink [text-wrap:balance]">{insight.headline}</h2>
          <p className="m-0 text-proof-body text-ink-2">{insight.detail}</p>
          {next}
        </div>
      </div>
      <dl className="m-0 grid grid-cols-1 border-t border-line sm:grid-cols-3 lg:col-span-7 lg:border-l lg:border-t-0">
        {kpis.map((k) => (
          <div key={k.id} className="flex min-w-0 flex-col justify-center gap-1 border-line px-5 py-4 [&:not(:last-child)]:border-b sm:[&:not(:last-child)]:border-b-0 sm:[&:not(:last-child)]:border-r">
            <dt className="truncate text-proof-small text-ink-2">{k.label}</dt>
            <dd className="m-0 text-proof-kpi text-ink tnum">{k.value}</dd>
            <dd className="m-0 text-proof-small text-ink-2 sm:truncate">{k.note}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/** The stream: the card shown, clicked and added building up over the run (a short chart; the answer is in the band above). */
function Story({ c, at, className }: { c: Campaign; at: number | null; className?: string }) {
  const days = cumulativeDays(c.stats.daily)
  return (
    <Panel
      id="cmp-story"
      title="Shown, clicked, added"
      description="Running totals by day; the pills above the stream are the card’s showings so far on that day."
      className={className}
      footnote={`${at ? `Updated ${new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}, refreshes every 30 s. ` : ''}Willow measures adds to a routine, not store sales or channels.`}
    >
      {days.length ? (
        // Drawn near its own 560-unit width: stretched to the panel, its day and count pills grew to 1.4× and read
        // as headings. The legend under it names each band with its total, so the stream decodes at a glance.
        <div className="-mb-1 flex flex-col gap-3">
          <div className="mx-auto w-full max-w-[600px]">
          <StreamChart
            height={190}
            days={days.map((d) => ({ label: dayLabel(d.day), values: d.values }))}
            bands={[
              { id: 'shown', label: 'Times card shown' },
              { id: 'clicked', label: 'Clicked through' },
              { id: 'added', label: 'Added to routine' },
            ]}
            caption={`Running totals of the card shown, clicked and added to a routine, day by day, for ${c.product ?? 'this campaign'}`}
          />
          </div>
          <ul aria-label="Totals so far" className="m-0 flex list-none flex-wrap justify-center gap-x-6 gap-y-1 p-0 text-proof-small text-ink-2">
            {[
              { id: 'shown', label: 'Times card shown', v: c.stats.impressions, o: 0.5 },
              { id: 'clicked', label: 'Clicked through', v: c.stats.clicks, o: 0.78 },
              { id: 'added', label: 'Added to routine', v: c.stats.adds, o: 1 },
            ].map((b) => (
              <li key={b.id} className="inline-flex items-center gap-1.5">
                <span aria-hidden className="size-2.5 rounded-[3px] bg-proof-leaf" style={{ opacity: b.o }} />
                {b.label} <span className="font-medium text-ink tnum">{int(b.v)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="m-0 py-6 text-proof-body text-ink-2">The first day’s numbers appear here once the card has been shown.</p>
      )}
    </Panel>
  )
}

/** 100 people as a strip of dots: the filled ones are the people in that group who added the product. */
function PerHundred({ filled, label, tone, empty = false }: { filled: number; label: string; tone: 'leaf' | 'grey'; empty?: boolean }) {
  return (
    <figure className="m-0 flex min-w-0 flex-col gap-1.5" aria-label={empty ? `${label}: not measured yet` : `${label}: ${filled} in 100 added the product`}>
      <figcaption className="flex items-baseline gap-2">
        <span className="text-[20px] font-semibold leading-6 tracking-[-0.02em] text-ink tnum">{empty ? '—' : filled}</span>
        <span className="text-proof-small text-ink-2">in 100 · {label}</span>
      </figcaption>
      <div aria-hidden className="grid grid-cols-[repeat(25,minmax(0,1fr))] gap-[3px]">
        {Array.from({ length: 100 }, (_, k) => (
          <span key={k} className={`aspect-square rounded-full ${k < filled && !empty ? (tone === 'leaf' ? 'bg-proof-leaf' : 'bg-[var(--pf-base)]') : empty ? 'border border-dashed border-line-strong' : 'bg-sunken ring-1 ring-inset ring-line'}`} />
        ))}
      </div>
    </figure>
  )
}

/** With the card vs without it: per 100 people, the adoption among those who could see the card and the randomised holdout who could not. */
function Holdout({ c, holdout, className }: { c: Campaign; holdout: number; className?: string }) {
  const inc = c.stats.incrementality
  const boost = boostedAdds(inc)
  return (
    <Panel id="cmp-holdout" title="With the card, without it" description="How many of 100 matching people added the product" className={className} footnote={`The ${Math.round(holdout * 100)}% holdout is picked at random and never sees the card, so the gap between the two is what the campaign caused.`}>
      <div className="flex flex-1 flex-col justify-between gap-4">
        <div className="flex flex-col gap-4">
          <PerHundred filled={Math.round((inc?.exposed.rate ?? 0) * 100)} label="Could see the card" tone="leaf" empty={!inc} />
          <PerHundred filled={Math.round((inc?.holdout.rate ?? 0) * 100)} label="Holdout" tone="grey" empty={!inc} />
        </div>
        {inc && boost ? (
          <p className="m-0 text-proof-body text-ink">
            {boost.lo > 0 ? (
              <>
                About <strong className="font-semibold tnum">{count(boost.n, 'extra person', 'extra people')}</strong> added it because of the campaign.
              </>
            ) : (
              <>The gap is {pts(inc.lift)}, but its range reaches zero, so the effect isn’t clear yet.</>
            )}
            <span className="block text-proof-small text-ink-2 tnum">
              95% interval {pts(inc.lift_lo)} to {pts(inc.lift_hi)}
            </span>
          </p>
        ) : (
          <p className="m-0 text-proof-body text-ink-2">{c.status === 'ended' ? `It ended before each group had ${HOLDOUT_MIN} people, so it wasn’t measured.` : `Shows once each group has ${HOLDOUT_MIN} people. No rate is shown before then.`}</p>
        )}
      </div>
    </Panel>
  )
}

/** Who the campaign reaches: the goals and skin types it targets, as chips. */
function Audience({ c, holdout, className }: { c: Campaign; holdout: number; className?: string }) {
  const chip = (t: string) => (
    <span key={t} className="inline-flex h-6 items-center rounded-pill border border-line bg-pf-bg2 px-2.5 text-proof-small text-ink">
      {t}
    </span>
  )
  return (
    <Panel id="cmp-audience" title="Who it reaches" description="One Sponsored card on the shopper’s Routine page" className={className}>
      <div className="flex flex-1 flex-col gap-4">
        <div className="flex flex-col gap-2">
          <span className="text-proof-small text-ink-2">Goals</span>
          <div className="flex flex-wrap gap-1.5">{c.goals.map((g) => chip(goalLabel(g)))}</div>
        </div>
        <div className="flex flex-col gap-2">
          <span className="text-proof-small text-ink-2">Skin types</span>
          <div className="flex flex-wrap gap-1.5">{c.skin_types.length ? c.skin_types.map((t) => chip(skinLabel(t))) : chip('Every type the evidence covers')}</div>
        </div>
        <dl className="m-0 mt-auto grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 border-t border-line pt-4 text-proof-small">
          <dt className="text-ink-2">Placement</dt>
          <dd className="m-0 text-ink">Routine page, under the shopper’s own routine</dd>
          <dt className="text-ink-2">Runs</dt>
          <dd className="m-0 text-ink tnum">
            {dateRange(c.starts_at, c.ends_at)} · {durationText(c)}
          </dd>
          <dt className="text-ink-2">Holdout</dt>
          <dd className="m-0 text-ink">{Math.round(holdout * 100)}% of matching people never see it, so the lift can be measured</dd>
        </dl>
      </div>
    </Panel>
  )
}

/** The card as a shopper sees it. */
function Preview({ c, eligibility, className }: { c: Campaign; eligibility: Parameters<typeof ShopperPreview>[0]['product']; className?: string }) {
  return (
    <Panel id="cmp-preview" title="What shoppers see" description="The Sponsored card, as drawn in the shopper app" className={className}>
      <div className="flex flex-1 items-center">
        <ShopperPreview compact product={eligibility} extra={{ image_url: c.image_url, category: c.category }} goals={c.goals} skinTypes={c.skin_types} />
      </div>
    </Panel>
  )
}

/**
 * Where the product works, as the Retail design's radial: one axis per goal (or skin type), a layer for the people
 * using it and one for non-users with the same goals, both read against the highest rate. Only groups of 10 or
 * more people are drawn; with fewer than three such groups there is no shape to draw and the panel says so.
 */
function Works({ d, productTo }: { d: ProductDetail; productTo: string }) {
  const ok = (g: { rate: number | null; suppressed: boolean }) => !g.suppressed && g.rate !== null
  // the split with the most groups of 10+ people gives the fullest shape (goals win a tie)
  const options = [
    { name: 'goal', segs: d.segments.goal.filter(ok) },
    { name: 'skin type', segs: d.segments.skin.filter(ok) },
    { name: 'skin tone', segs: d.segments.tone.filter(ok) },
  ]
  const by = options.reduce((best, o) => (o.segs.length > best.segs.length ? o : best))
  const segs = by.segs.slice(0, 6)
  const draw = segs.length >= 3
  const peak = Math.max(0.05, ...segs.flatMap((g) => [g.rate ?? 0, g.base_rate ?? 0]))
  const withBase = segs.every((g) => g.base_rate !== null)
  const p = d.product
  const insight = ownRecordInsight(p)
  return (
    <Panel id="cmp-works" title="Where it works" description={`A visible change by week 8, by ${by.name}`} actions={<ProofTierChip tier={p.tier} />}>
      {draw ? (
        <div className="flex flex-1 flex-col gap-3">
          <BlobRadial
            axes={segs.map((g) => g.label)}
            layers={[
              ...(withBase ? [{ id: 'base', label: 'Same goals, not using it', tone: 'grey' as const, values: segs.map((g) => (g.base_rate ?? 0) / peak) }] : []),
              { id: 'users', label: 'People using it', tone: 'leaf' as const, values: segs.map((g) => (g.rate ?? 0) / peak) },
            ]}
            rings={[pct(peak), pct(peak / 2)]}
            centre={String(p.n ?? '')}
            centreCaption="people measured"
            caption={`Share of people with a visible change by week 8, by ${by.name}, for the product and for people with the same goals not using it (changed anyway)`}
            format={(v) => pct(v * peak)}
            compact
          />
          <ul className="m-0 flex list-none flex-wrap justify-center gap-x-5 gap-y-1.5 p-0 text-proof-small text-ink-2">
            <li className="inline-flex items-center gap-2">
              <span aria-hidden className="size-2.5 rounded-full bg-proof-leaf" />
              People using it
            </li>
            {withBase ? (
              <li className="inline-flex items-center gap-2">
                <span aria-hidden className="size-2.5 rounded-full bg-[var(--pf-base)]" />
                Same goals, not using it
              </li>
            ) : null}
          </ul>
          {insight ? <p className="m-0 text-proof-small text-ink-2">{insight}</p> : null}
          <span className="mt-auto">
            <Button to={productTo} size="sm">
              Open product page
            </Button>
          </span>
        </div>
      ) : (
        <p className="m-0 py-6 text-proof-body text-ink-2">No {by.name} has 10 people with a measured outcome yet, so there is no shape to draw. {insight ?? ''}</p>
      )}
    </Panel>
  )
}
