import { retailerGet } from '../../../lib/api'
import { useRetailData } from '../context'
import { holdoutLink, recallText, type Finding } from '../discoverAct'
import { useCompetitorNames } from '../orgData'
import { sectionPath } from '../state'
import { Badge, Button, EmptyState, ErrorState, int, PageHeader, Panel, pct, pts, SkeletonHeader, SkeletonPanel } from '../ui'
import { useView } from '../useView'

/*
 * Discover (/retail/discover, Advanced): segment findings Gemini proposed from half the customers and code confirmed
 * on the other half (api/app/discover.py, GET /v1/retailer/discover). Gemini picks ids from a fixed menu; every
 * number and every word on a card is code's. A brand seat gets its own products and categories only.
 */

type Score = { proposed: number | null; confirmed: number | null; true: number; false: number; precision: number | null; recall: number | null; planted: number | null; false_tone_region: number; false_tone: number; false_region: number; proposals_true: number; proposals_scored: number; proposal_precision: number | null }
type DiscoverView = {
  proposer: 'gemini' | 'rule'
  split: { A: number; B: number }
  proposed: number
  tested: number
  confirmed: Finding[]
  not_confirmed: number
  q: number
  method: string
  eval: { splits: number; gemini?: Score; rule?: Score; exhaustive?: Score } | null
}

const CATEGORY: Record<string, string> = { serum: 'Serums', treatment: 'Treatments', moisturizer: 'Moisturisers', cleanser: 'Cleansers', sunscreen: 'Sunscreens', toner: 'Toners', exfoliant: 'Exfoliants', mask: 'Masks', eye_care: 'Eye care' }

function subjectName(f: Finding, name: (brand: string) => string, own: string | null): string {
  const s = f.subject
  const goal = (s.goal_label ?? s.goal ?? '').toLowerCase()
  if (s.kind === 'category') return `${CATEGORY[s.category] ?? s.category} for ${goal}`
  if (s.kind === 'trait') return `${(s.trait_label ?? s.trait ?? '').replace(/^./, (c) => c.toUpperCase())} for ${goal}`
  if (s.brand && s.brand !== own && name(s.brand) !== s.brand) return `${name(s.brand)}'s ${s.category}`
  return `${s.brand ? `${s.brand} ` : ''}${s.product ?? ''}`
}

function segmentWords(f: Finding): string {
  if (f.dim === 'skin_type') return `${f.value_label.toLowerCase()} skin`
  if (f.dim === 'goal') return `people with the ${f.value_label.toLowerCase()} goal`
  if (f.dim === 'routine') return `routines of ${f.value_label}`
  if (f.dim === 'region') return `people in ${f.value_label}`
  return `the ${f.value_label.toLowerCase()} skin-tone band`
}

function ActOn({ f, brandSeat, carry, filters }: { f: Finding; brandSeat: boolean; carry: string; filters: { cohort: string; range: string } }) {
  const pid = f.subject.product_id
  const join = (to: string) => `${to}${carry}${carry ? '&' : '?'}`
  // a skin-type or goal finding: test it causally, a campaign to that segment only with a randomised holdout
  const test = holdoutLink(f, sectionPath('campaigns'), filters, carry)
  if (test)
    return (
      <span className="flex flex-wrap items-center gap-2">
        {brandSeat && pid ? (
          <Button size="sm" kind="ghost" to={`${join(sectionPath('products', pid))}claim=listing`}>
            Draft a claim
          </Button>
        ) : null}
        <Button size="sm" to={test}>
          Act on it: test with a holdout campaign
        </Button>
      </span>
    )
  if (pid && f.direction === 'better' && brandSeat) return <Button size="sm" to={`${join(sectionPath('products', pid))}claim=listing`}>Act on it: draft a claim</Button>
  if (pid && f.direction === 'better') return <Button size="sm" to={`${join(sectionPath('campaigns'))}new=${encodeURIComponent(pid)}${f.dim === 'skin_type' ? `&skins=${f.value}` : ''}`}>Act on it: target a campaign</Button>
  if (pid) return <Button size="sm" to={`${join(sectionPath('products', pid))}seg=${f.dim === 'goal' ? 'goal' : f.dim === 'tone' ? 'tone' : 'skin'}`}>Act on it: check the product</Button>
  return <Button size="sm" to={`${sectionPath('customers')}${carry}`}>Act on it: see who is under-served</Button>
}

function FindingCard({ f, name, own, brandSeat, carry, filters }: { f: Finding; name: (b: string) => string; own: string | null; brandSeat: boolean; carry: string; filters: { cohort: string; range: string } }) {
  return (
    <li className="flex flex-col gap-3 rounded-card border border-line bg-surface px-5 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="green">Confirmed on customers it hadn't seen</Badge>
        <Badge tone="outline">Found in the 30% · confirmed in the held-out 70%</Badge>
      </div>
      <h3 className="m-0 text-proof-body font-medium text-ink">
        {subjectName(f, name, own)}: {f.direction === 'better' ? 'more' : 'less'} measured change for {segmentWords(f)} than for everyone else
      </h3>
      <p className="m-0 text-proof-small text-ink-2">
        Share of the 8 weekly readings with a visible improvement in {f.outcome}. In this segment {pct(f.rate_in).replace('+', '')} for users against {pct(f.base_in).replace('+', '')} for similar non-users (n = {int(f.n_in)}); everyone else {pct(f.rate_rest).replace('+', '')} against {pct(f.base_rest).replace('+', '')} (n = {int(f.n_rest)}).
      </p>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 text-proof-small text-ink tnum">
          Difference in lift {pts(f.diff)} (95% interval {pts(f.lo)} to {pts(f.hi)}) · adjusted p {f.p_adj < 0.001 ? '< 0.001' : f.p_adj.toFixed(3)}
        </p>
        <ActOn f={f} brandSeat={brandSeat} carry={carry} filters={filters} />
      </div>
    </li>
  )
}

function share(s: Score | undefined): string {
  return s && s.proposals_scored ? `${s.proposals_true} of ${s.proposals_scored}` : '—'
}

function EvalFooter({ e }: { e: DiscoverView['eval'] }) {
  if (!e?.gemini || !e.rule || !e.exhaustive) return <p className="m-0 text-proof-small text-ink-2">Answer-key scores appear after the evaluation has run.</p>
  const rows: [string, Score][] = [
    ['Gemini proposes', e.gemini],
    ['Largest differences in half A', e.rule],
    ['Every cell, no proposer', e.exhaustive],
  ]
  return (
    <div className="flex flex-col gap-2 text-proof-small text-ink-2">
      {/* the trade in one line before the table: Gemini is here for precision, not recall */}
      <p className="m-0 text-proof-body text-ink">
        Confirmed findings from Gemini's proposals: {e.gemini.true} true, {e.gemini.false} false. Testing every cell: {e.exhaustive.true} true, {e.exhaustive.false} false.
        {e.gemini.false < e.exhaustive.false ? ' Gemini finds fewer, and fewer that are wrong: a team acting on a finding wastes less money on a false one.' : ''}
      </p>
      <p className="m-0">
        Scored against the simulator's answer key ({e.splits} different splits of the simulated cohort): skin type changes how well a product works; skin-tone band changes nothing; region changes only which products people use. Gemini proposes at most 10 of the planted cells, so its recall is capped.
      </p>
      <table className="w-full text-left tnum">
        <thead>
          <tr className="text-ink">
            <th className="py-1 pr-3 font-medium">Proposer</th>
            <th className="py-1 pr-3 font-medium">True proposals</th>
            <th className="py-1 pr-3 font-medium">Confirmed (true / false)</th>
            <th className="py-1 pr-3 font-medium">Recall</th>
            <th className="py-1 font-medium">Skin-tone / region findings</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, s]) => (
            <tr key={label} className="border-t border-line">
              <td className="py-1 pr-3">{label}</td>
              <td className="py-1 pr-3">{share(s)}</td>
              <td className="py-1 pr-3">{`${s.true} / ${s.false}`}</td>
              <td className="py-1 pr-3">{recallText(s.recall, s.planted)}</td>
              <td className="py-1">{`${s.false_tone ?? 0} / ${s.false_region ?? 0}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function Discover() {
  const { filters, workspace } = useRetailData()
  const { name, own } = useCompetitorNames()
  const brand = workspace.kind === 'brand' ? workspace.brand : null
  const key = `discover|${filters.cohort}|${filters.range}|${brand ?? ''}`
  const v = useView<DiscoverView>(key, () => retailerGet<DiscoverView>(`/v1/retailer/discover?${new URLSearchParams({ cohort: filters.cohort, range: filters.range, ...(brand ? { brand } : {}) })}`))
  const carry = workspace.kind === 'brand' ? `?as=brand:${workspace.slug}` : ''
  const header = (
    <PageHeader
      title={
        <span className="inline-flex flex-wrap items-center gap-2">
          Discover <Badge tone="outline">Gemini proposes, statistics confirm</Badge>
        </span>
      }
      description="Findings about which customers a product shows more or less measured change for. Gemini reads 30% of the customers and proposes what to test; each proposal is then tested on the other 70%, which it never saw. Only findings that hold there are shown."
    />
  )
  if (v.status === 'loading')
    return (
      <div className="flex flex-col gap-6">
        <SkeletonHeader />
        <SkeletonPanel />
      </div>
    )
  if (v.status === 'failed')
    return (
      <div className="flex flex-col gap-6">
        {header}
        <ErrorState title="Discover could not load" body="The findings are unavailable right now." onRetry={v.retry} />
      </div>
    )
  const d = v.data
  return (
    <div className="flex flex-col gap-6">
      {header}
      <p className="m-0 text-proof-small text-ink-2 tnum">
        {int(d.split.A)} customers explored, {int(d.split.B)} held out · {d.proposed} proposals by {d.proposer === 'gemini' ? 'Gemini' : 'the fallback rule (Gemini unavailable)'} · {d.confirmed.length} confirmed, {d.not_confirmed} not
      </p>
      {d.confirmed.length ? (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {d.confirmed.map((f) => (
            <FindingCard key={f.cell + f.direction} f={f} name={name} own={own} brandSeat={brand !== null} carry={carry} filters={filters} />
          ))}
        </ul>
      ) : (
        <EmptyState
          title={brand !== null ? 'No customer group stands out for your products yet' : 'Nothing confirmed on the held-out 70%'}
          body={`None of the ${d.proposed} proposals held on customers the proposer had not seen, so none is shown. That is the test working: a difference that appears in one share only is treated as chance.${brand !== null ? ' Each product’s page still shows how it does by skin type and goal.' : ''}`}
        />
      )}
      <Panel title="How this is checked" footnote={d.method}>
        <div className="px-5 py-4">
          <EvalFooter e={d.eval} />
        </div>
      </Panel>
    </div>
  )
}
