import { Plus, ShieldCheck } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'

import { api, retailerGet, type Campaign } from '../../../lib/api'
import { setQueryData, useQuery } from '../../../lib/query'
import { type CampaignList, useCampaignList } from '../pipeline'
import { useAuth } from '../../../lib/useAuth'
import { useRetailData } from '../context'
import { findingRef, type Finding } from '../discoverAct'
import { fetchProducts } from '../productData'
import { promoHistory } from '../productModel'
import { answerLine, campaignSummary, createTarget, liftWords, MAX_ACTIVE, notEligibleOrder, orgCampaigns, portfolioOf, runningCount, workspaceCampaigns, workspaceId } from '../promote'
import { useOrg } from '../org'
import { purposeOf, sectionPath, useRetailState } from '../state'
import { ShelfResults } from './market/ShelfResults'
import type { ProductRow, Products } from '../types'
import { Bone, Button, EmptyState, ErrorState, int, PageHeader, pts, SkeletonTable, Tabs, ToolButton } from '../ui'
import { AutoCampaigns } from './promote/AutoCampaigns'
import { CampaignsTable } from './promote/CampaignsTable'
import { CreateCampaign } from './promote/CreateCampaign'
import { EligibleList } from './promote/EligibleList'
import { Portfolio } from './promote/Portfolio'
import { useCampaignPoll } from './promote/useCampaignPoll'
import { useView } from '../useView'

/*
 * Campaigns (docs/RETAILER_INSIGHTS.md "Proof-gated promotion"), the end of the demo story: measure → prove →
 * promote → measure the lift. The campaigns first (status, reach, adds, the lift over a randomised holdout), then
 * the products this workspace can promote; with no campaigns, how proof-gated promotion works in three steps.
 * Eligibility is always the mixed cohort, all time (the evidence shoppers see), whatever the top bar says.
 * Sign-in: a guest account, made on arrival (as Ask does on first question).
 * URL: ?new=<product_id> (or ?new=1, or the older ?product=<id>) opens the create panel (&skins=a,b / &goals=a tick only those;
 * &finding=<cell>&fc=&fr= makes it a holdout test of that Discover finding);
 * ?all=1 lists campaigns from every workspace. A campaign opens on its own page, /retail/campaigns/<id> (CampaignDashboard);
 * the older ?campaign=<id> link redirects there. AutoCampaign (standing rules and their activity) sits under the
 * campaigns (#autocampaign).
 */

/** My campaigns and when the api answered (ms; null after only local edits). */
type Listed = CampaignList

export default function Campaigns() {
  const { user, loading, continueAsGuest } = useAuth()
  const [signin, setSignin] = useState<'idle' | 'failed'>('idle')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (loading || user) return
    let alive = true
    continueAsGuest().catch(() => alive && setSignin('failed'))
    return () => {
      alive = false
    }
  }, [loading, user, attempt]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!user) {
    if (signin === 'failed')
      return (
        <Frame>
          <ErrorState
            title="Couldn’t start a workspace session"
            body="Campaigns belong to a signed-in account (a guest account is enough), and the guest sign-in did not work. Check the connection and retry."
            onRetry={() => {
              setSignin('idle')
              setAttempt((a) => a + 1)
            }}
          />
        </Frame>
      )
    return <Loading label="Starting a guest workspace session" />
  }
  return <Body uid={user.uid} />
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col gap-8">
      <PageHeader title="Campaigns" description="Promote a Proven product to the people its evidence covers." purpose={purposeOf('campaigns')} />
      {children}
    </div>
  )
}

function Loading({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="flex flex-col gap-8">
      <div aria-hidden className="flex items-start justify-between gap-6">
        <div className="flex flex-col gap-2">
          <Bone className="h-8 w-44" />
          <Bone className="h-5 w-[min(520px,70vw)]" />
        </div>
        <Bone className="h-9 w-36" />
      </div>
      <SkeletonTable rows={3} />
      <SkeletonTable rows={5} />
    </div>
  )
}

/** The rule shoppers rely on, said once, quietly. */
function Rules() {
  return (
    <p className="m-0 flex items-start gap-2 border-t border-line bg-pf-bg2 px-5 py-3 text-proof-small text-ink-2">
      <ShieldCheck size={15} strokeWidth={1.7} aria-hidden className="mt-px shrink-0 text-proof-leaf" />
      Money buys reach, never rank or eligibility. Shoppers see sponsored cards only if they switch them on, always labelled Sponsored.
    </p>
  )
}

function Body({ uid }: { uid: string }) {
  const { workspace } = useRetailData()
  const { param, setParam, carry } = useRetailState()
  const { lockedBrand, org } = useOrg()
  const { hash } = useLocation()
  // Sub-views: the campaigns, AutoCampaign (standing rules) and the Shelf check (the retailer's own shelf).
  const shelfOk = !lockedBrand && workspace.kind === 'retailer'
  const tabParam = param('tab') ?? (hash === '#autocampaign' ? 'auto' : null)
  const tab: 'campaigns' | 'auto' | 'shelf' = tabParam === 'auto' ? 'auto' : tabParam === 'shelf' && shelfOk ? 'shelf' : 'campaigns'
  const wsId = workspaceId(workspace)
  const brand = workspace.kind === 'brand' ? workspace.brand : null
  const wsLabel = workspace.kind === 'brand' ? `${workspace.brand ?? workspace.slug} workspace` : 'Retailer · all brands'

  const elig = useQuery(['promo-eligibility', uid], (t) => api.eligibility(t).then((r) => r.products), { enabled: Boolean(uid), staleMs: 5 * 60_000 })
  // Each answer carries the time it arrived; local edits keep that time.
  const camps = useCampaignList()
  const editList = (f: (l: Campaign[]) => Campaign[]) => setQueryData<Listed>(camps.key, (prev) => ({ list: f(prev?.list ?? []), at: prev?.at ?? null }))

  // The same evidence as eligibility (mixed, all time), for packshots, rates and lifts. Optional: without it the
  // lists still work, with category orbs and dashes.
  const [products, setProducts] = useState<Products | null>(null)
  useEffect(() => {
    let alive = true
    fetchProducts({ cohort: 'mixed', range: 'all' }).then(
      (r) => alive && setProducts(r),
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [])
  const rows = useMemo(() => new Map<string, ProductRow>((products?.products ?? []).map((p) => [p.product_id, p])), [products])

  // Live stats: every 30 s while a campaign runs and the tab is visible (promote/useCampaignPoll).
  const refetch = camps.refetch
  useCampaignPoll(camps.data, refetch)

  // A just-launched campaign: its row scrolled to, focused and tinted for a moment.
  const [highlight, setHighlight] = useState<string | null>(null)
  const hlTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(hlTimer.current), [])
  useEffect(() => {
    if (!highlight) return
    const el = document.querySelector<HTMLElement>(`tr.cmp-row-${highlight}`)
    el?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' })
    el?.focus({ preventScroll: true })
  }, [highlight])

  // ?finding=<cell>&fc=&fr= (Discover's "test with a holdout campaign"): the confirmed finding the new campaign tests,
  // read again from Discover under the filter it was shown with (its citation; the api checks it on launch).
  const ref = findingRef(param)
  const found = useView<{ confirmed: Finding[] }>(ref ? `discover|${ref.cohort}|${ref.range}|` : null, () => retailerGet(`/v1/retailer/discover?${new URLSearchParams({ cohort: ref?.cohort ?? 'mixed', range: ref?.range ?? 'all' })}`))
  const finding = ref ? { ref, card: found.data?.confirmed.find((f) => f.cell === ref.cell && f.direction === 'better') ?? null, loading: found.status === 'loading' } : null

  const navigate = useNavigate()
  const all = elig.data ?? []
  // This organisation's campaigns (the scope Home counts too); the running cap below is per person, across seats.
  const everySeat = camps.data?.list ?? []
  const campaigns = orgCampaigns(everySeat, org?.id)
  // A campaign opens on its own page; the older ?campaign=<id> link lands there too.
  const openId = param('campaign')
  if (openId) return <Navigate to={`${sectionPath('campaigns', openId)}${carry}`} replace />

  if (workspace.kind === 'brand' && !brand)
    return (
      <Frame>
        <EmptyState title="Unknown brand" body={`“${workspace.slug}” isn’t a catalog brand, so it has no products to promote. Choose a brand in the workspace menu, or switch to the retailer view.`} action={{ label: 'View as retailer', to: sectionPath('campaigns') }} />
      </Frame>
    )
  if (elig.status === 'error' && !elig.data)
    return (
      <Frame>
        <ErrorState title="Eligibility couldn’t load" body="The evidence that decides which products can be promoted didn’t answer, so nothing is listed. Try again in a minute." onRetry={() => void elig.refetch()} />
      </Frame>
    )
  if (!elig.data) return <Loading label="Loading campaigns" />

  const scope = brand ? all.filter((p) => p.brand === brand) : all
  const eligible = scope.filter((p) => p.eligible).sort((a, b) => (rows.get(b.product_id)?.lift ?? 0) - (rows.get(a.product_id)?.lift ?? 0) || a.product.localeCompare(b.product))
  const notEligible = scope.filter((p) => !p.eligible).sort(notEligibleOrder)

  const running = runningCount(everySeat)
  const mine = workspaceCampaigns(campaigns, wsId)
  // Another workspace's campaigns are never shown to a brand organisation (a competitor's live marketing).
  const showAll = param('all') === '1' && !lockedBrand
  const listed = showAll ? campaigns : mine
  const elsewhere = lockedBrand ? 0 : campaigns.length - mine.length
  // Each product's campaigns in this workspace (samples included): running, paused or promoted before.
  const promo = promoHistory(mine)
  const workspaceOf = (c: Campaign) => (c.workspace === wsId ? null : c.workspace === 'retailer' ? 'retailer workspace' : `${c.workspace} workspace`)

  const target = createTarget(param('new'), param('product'))
  // ?skins=a,b (a next step on the product page): the skin types to tick when the sheet opens.
  const initialSkins = (param('skins') ?? '').split(',').filter(Boolean)
  const initialGoals = (param('goals') ?? '').split(',').filter(Boolean)
  const linkOnly = { skins: null, goals: null, finding: null, fc: null, fr: null }
  const openCreate = (productId?: string) => setParam({ new: productId ?? '1', product: null, campaign: null, ...linkOnly }, { push: true })
  const closeCreate = () => setParam({ new: null, product: null, ...linkOnly })
  const openCampaign = (id: string, confirm?: 'end' | 'delete') => navigate(`${sectionPath('campaigns', id)}${carry}${confirm ? `${carry ? '&' : '?'}confirm=${confirm}` : ''}`)

  const onCreated = (c: Campaign) => {
    editList((l) => [c, ...l.filter((x) => x.id !== c.id)])
    closeCreate()
    if (c.workspace !== wsId && !showAll) setParam({ all: '1' })
    toast(`Campaign launched · ${c.product} · ${c.days} days`)
    // after the panel has closed and returned focus, move to the new row
    window.setTimeout(() => {
      setHighlight(c.id)
      window.clearTimeout(hlTimer.current)
      hlTimer.current = window.setTimeout(() => setHighlight(null), 3200)
    }, 240)
  }
  const showCampaigns = () => {
    closeCreate()
    if (elsewhere > 0 && !showAll) setParam({ all: '1' })
    window.setTimeout(() => document.getElementById('proof-campaigns-h')?.scrollIntoView({ block: 'start' }), 240)
  }
  const onChanged = (c: Campaign) => editList((l) => l.map((x) => (x.id === c.id ? c : x)))
  const onDeleted = (id: string) => {
    editList((l) => l.filter((x) => x.id !== id))
    toast('Campaign deleted')
  }

  const sum = campaignSummary(listed)
  const samples = listed.length > 0 && listed.every((c) => c.sample)
  const description = listed.length ? (
    <>
      {samples ? 'A sample portfolio (simulated, no shopper sees it): ' : null}
      {/* the same words and counts as Home's Campaigns tile and the table's status: active of all listed */}
      <strong>{sum.active} active</strong> of {int(listed.length)} {listed.length === 1 ? 'campaign' : 'campaigns'}
      {sum.reach !== null ? (
        <>
          , <strong>{int(sum.reach)}</strong> {sum.reach === 1 ? 'person' : 'people'} reached so far
        </>
      ) : (
        <>
          , <strong>{int(sum.impressions)}</strong> {sum.impressions === 1 ? 'impression' : 'impressions'} so far
        </>
      )}
      <LiftClause lifts={sum.lifts} />
    </>
  ) : eligible.length ? (
    <>
      Promote a Proven product to the people its evidence covers. <strong>{brand ? `${int(eligible.length)} of your products` : `${int(eligible.length)} ${eligible.length === 1 ? 'product' : 'products'}`}</strong> {eligible.length === 1 ? 'is' : 'are'} ready.
    </>
  ) : (
    answerLine(all, brand)
  )

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title="Campaigns"
        description={description}
        purpose={purposeOf('campaigns')}
        actions={
          <Button kind="primary" onClick={() => openCreate()} disabled={!eligible.length} title={eligible.length ? undefined : 'No product here is Proven yet'}>
            <Plus size={15} strokeWidth={1.8} aria-hidden />
            New campaign
          </Button>
        }
      />

      <Tabs
        label="Campaign views"
        panelId="campaign-view"
        value={tab}
        onChange={(t) => setParam({ tab: t === 'campaigns' && hash !== '#autocampaign' ? null : t })}
        tabs={[
          { id: 'campaigns' as const, label: 'Campaigns', count: listed.length || null },
          { id: 'auto' as const, label: 'AutoCampaign' },
          ...(shelfOk ? [{ id: 'shelf' as const, label: 'Shelf check' }] : []),
        ]}
      />

      <div id="campaign-view" role="tabpanel" key={tab} className="flex flex-col gap-8 animate-[proofPage_.2s_var(--ease-standard)_both]">
      {tab === 'auto' ? (
        <AutoCampaigns uid={uid} workspace={{ id: wsId ?? 'retailer', label: wsLabel }} onCampaignsChanged={() => void refetch()} />
      ) : tab === 'shelf' ? (
        <ShelfResults category="" standalone />
      ) : (
      <>
      {camps.status === 'error' && !camps.data ? (
        <section className="rounded-card border border-line bg-surface">
          <ErrorState compact title="Campaigns couldn’t load" body="No stats are shown rather than old ones." onRetry={() => void camps.refetch()} />
        </section>
      ) : !camps.data ? (
        <div role="status" aria-label="Loading campaigns">
          <SkeletonTable rows={3} />
        </div>
      ) : listed.length ? (
        <>
        <Portfolio p={portfolioOf(listed)} openTo={(id) => `${sectionPath('campaigns', id)}${carry}`} />
        <section aria-labelledby="proof-campaigns-h" className="flex min-w-0 flex-col overflow-hidden rounded-card border border-line bg-surface">
          <CampaignsTable
            campaigns={listed}
            heading={
              <>
                <h2 id="proof-campaigns-h" className="m-0 text-proof-h text-ink">
                  Campaigns
                </h2>
                <span className="text-proof-small text-ink-2 tnum" title="You can run up to three of your own campaigns at once; sample campaigns don’t take a slot.">
                  {running} of {MAX_ACTIVE} of your own running{listed.some((c) => c.sample) ? ' · samples don’t count' : ''}
                </span>
              </>
            }
            toolbar={
              <>
                <Updated at={camps.data.at} />
                {elsewhere > 0 ? (
                  <ToolButton pressed={showAll} onClick={() => setParam({ all: showAll ? null : '1' })}>
                    {showAll ? 'This workspace only' : `+${elsewhere} in other workspaces`}
                  </ToolButton>
                ) : null}
              </>
            }
            highlight={highlight}
            onOpen={openCampaign}
            onConfirm={(id, kind) => openCampaign(id, kind)}
            onChanged={onChanged}
            onDeleted={onDeleted}
            onStale={() => void refetch()}
            workspaceOf={workspaceOf}
          />
          <Rules />
        </section>
        </>
      ) : (
        <HowItWorks />
      )}

      <EligibleList
        title={brand ? 'Your products ready to promote' : 'Ready to promote'}
        eligible={eligible}
        notEligible={notEligible}
        extras={rows}
        promo={promo}
        onPromote={(id) => openCreate(id)}
        onOpenCampaign={(id) => openCampaign(id)}
        carry={carry}
        empty={
          <EmptyState
            compact
            title={brand ? `No ${brand} product is Proven yet` : 'No product is Proven yet'}
            body="A product can be promoted once 30+ people have 8 weeks of readings and its lift over people with the same goals not using it stays above zero across the 95% interval. What each one still needs is listed below."
            action={{ label: 'See products', to: `${sectionPath('products')}${carry}` }}
          />
        }
      />
      </>
      )}
      </div>

      <CreateCampaign
        open={target.open}
        onClose={closeCreate}
        eligible={eligible}
        blocked={notEligible}
        all={all}
        brand={brand}
        rows={rows}
        workspace={{ id: wsId ?? 'retailer', label: wsLabel }}
        initialProduct={target.product}
        initialSkins={initialSkins}
        initialGoals={initialGoals}
        finding={finding}
        running={running}
        onCreated={onCreated}
        onShowCampaigns={showCampaigns}
      />
    </div>
  )
}

/** "; adoption is +6 pts above the randomised holdout." or, before both groups have 10 people, when it shows. */
function LiftClause({ lifts }: { lifts: number[] }) {
  if (!lifts.length) return <>; the lift over the randomised holdout shows once each group has 10 people.</>
  if (lifts.length === 1) {
    const w = liftWords(lifts[0])
    return w.figure ? (
      <>
        ; adoption is <strong>{w.figure}</strong> {w.dir} the randomised holdout.
      </>
    ) : (
      <>; adoption is level with the randomised holdout.</>
    )
  }
  return (
    <>
      ; adoption against the randomised holdout runs from <strong>{pts(Math.min(...lifts)).replace(' pts', '')}</strong> to <strong>{pts(Math.max(...lifts))}</strong> across {lifts.length} measured campaigns.
    </>
  )
}

function Updated({ at }: { at: number | null }) {
  if (!at) return null
  return (
    <span aria-live="polite" className="text-proof-small text-ink-2 tnum" title="Refreshes every 30 s while this tab is open">
      Updated {new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
    </span>
  )
}

const STEPS = [
  { title: 'Evidence decides eligibility', body: 'Only Proven products can be promoted: 30+ people, and a lift over people with the same goals not using it whose 95% interval stays above zero.' },
  { title: 'Reach the people it works for', body: 'Target only the goals and skin types the evidence covers. Shoppers see one card, labelled Sponsored, on their Routine page.' },
  { title: 'Measure the lift you caused', body: 'A random share of matching shoppers never sees the card. The difference in adoption between the groups is the campaign’s lift.' },
]

function HowItWorks() {
  return (
    <section aria-labelledby="proof-how-h" className="flex min-w-0 flex-col overflow-hidden rounded-card border border-line bg-surface">
      <h2 id="proof-how-h" className="m-0 px-5 pb-1 pt-4 text-proof-h text-ink">
        How proof-gated promotion works
      </h2>
      <ol className="m-0 grid list-none gap-6 px-5 pb-5 pt-4 md:grid-cols-3">
        {STEPS.map((s, i) => (
          <li key={s.title} className="flex gap-3">
            <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full bg-proof-leaf-soft text-proof-label font-medium text-proof-leaf tnum">
              {i + 1}
            </span>
            <span className="flex min-w-0 flex-col gap-1">
              <span className="text-proof-body font-medium text-ink">{s.title}</span>
              <span className="text-proof-small text-ink-2">{s.body}</span>
            </span>
          </li>
        ))}
      </ol>
      <Rules />
    </section>
  )
}
