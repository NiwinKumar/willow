import { useState } from 'react'
import { Link } from 'react-router-dom'

import { Button } from '../../components/ui/Button'
import { Sheet } from '../../components/ui/Sheet'
import { proofPicks, type ProofPick, type ProofTier } from '../../lib/api'
import { GOALS } from '../../lib/metrics'
import { useQuery } from '../../lib/query'
import { ProductImage } from './productUi'
import { sponsoredWhy, whyLines } from './sponsored'
import { SponsoredCardView, WhySeeing } from './SponsoredCard'

/**
 * Willow Proof inside the shopper app (item 11, api app/proof_shopper.py). Four tests for what this adds:
 * 1. It tells the person which products measurably worked for people with their goals, and how strongly (the
 *    claim-ready evidence line with its n), where they choose products.
 * 2. "Proven · 125 people" reads at a glance; the full line is one tap away (product sheet, chip title).
 * 3. Small chips on rows and one compact card beside the routine: nothing covers the routine itself.
 * 4. The same chip look as the plan builder's Proven chip; the sample sponsored card is the real card component.
 */

const goalLabel = (id: string) => GOALS.find((g) => g.id === id)?.label ?? id

/** "Proven · 125 people" (or Promising): the product's Proof tier, its evidence line on hover and for screen readers. */
export function ProvenChip({ tier, className = '' }: { tier: ProofTier | null | undefined; className?: string }) {
  if (!tier) return null
  const proven = tier.tier === 'proven'
  return (
    <span
      title={tier.evidence}
      aria-label={`${proven ? 'Willow Proven' : 'Promising'}: ${tier.evidence}`}
      className={`inline-flex min-h-[22px] shrink-0 items-center gap-1.5 self-start rounded-pill px-2.5 py-[3px] text-[12px] leading-none whitespace-nowrap animate-[wFadeIn_.3s_both] ${proven ? 'bg-[var(--willow-900)] text-inverse' : 'bg-sunken text-ink'} ${className}`}
    >
      <span aria-hidden className={`size-1.5 rounded-full ${proven ? 'bg-lime' : 'border border-ink/40'}`} />
      {proven ? 'Proven' : 'Promising'} · {tier.n} people
    </span>
  )
}

/** Picks for this person's goals, none already in their routine. The demo asks one more for its sample ad. */
function usePicks(goals: string[], exclude: string[], skinType: string | null, limit: number) {
  const key = [...goals].sort().join(',')
  const ex = [...exclude].sort().join(',')
  return useQuery(['proof-picks', key, ex, skinType ?? '', limit], () => proofPicks({ goals, exclude, skinType, limit }), { enabled: goals.length > 0, public: true, staleMs: 10 * 60_000 })
}

/**
 * "Proven for your goals": up to three Proven products for the person's goals that are not in their routine,
 * ranked by measured outcomes only (no campaign changes it). Tap one for the product sheet. Hidden without goals
 * or picks; a quiet skeleton while the evidence loads.
 */
export function ProvenForYou({ goals, exclude, skinType, onView }: { goals: string[]; exclude: string[]; skinType: string | null; onView: (productId: string) => void }) {
  const q = usePicks(goals, exclude, skinType, 3)
  const picks = q.data?.picks ?? []
  if (!goals.length || (q.status !== 'loading' && !picks.length)) return null
  return (
    <section aria-labelledby="proven-h" className="card flex flex-col gap-1 p-4">
      <div className="flex flex-col gap-0.5 pb-2">
        <h2 id="proven-h" className="text-[18px] font-normal tracking-[-0.01em]">
          Proven for your goals
        </h2>
        <span className="text-[12px] text-ink-2">From Willow Proof · not paid for</span>
      </div>
      {q.status === 'loading' && !picks.length ? (
        <ul aria-hidden className="m-0 flex list-none flex-col gap-3 p-0">
          {[0, 1, 2].map((i) => (
            <li key={i} className="flex items-center gap-3">
              <span className="skeleton size-10 shrink-0 rounded-full" />
              <span className="skeleton h-9 flex-1 rounded-[10px]" />
            </li>
          ))}
        </ul>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {picks.map((p, i) => (
            <PickRow key={p.product_id} pick={p} delay={i * 50} onView={() => onView(p.product_id)} />
          ))}
        </ul>
      )}
      <p className="m-0 mt-auto pt-2 text-[11.5px] leading-[1.45] text-ink-2">
        Ranked by how many people with your goals saw a visible change, never by payment. {q.data?.cohort_label ?? ''}.
      </p>
    </section>
  )
}

function PickRow({ pick: p, delay, onView }: { pick: ProofPick; delay: number; onView: () => void }) {
  return (
    <li className="border-t border-line first:border-t-0" style={{ animation: `wRise .4s ${delay}ms both` }}>
      <button type="button" onClick={onView} aria-label={`${p.product} by ${p.brand}. ${p.evidence} Open product`} className="flex w-full items-center gap-3 rounded-[14px] py-2.5 text-left transition-colors hover:bg-ink/[.03] active:scale-[.99]">
        <ProductImage product={{ image_url: p.image_url, category: p.category, name: p.product }} size={40} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-2 text-[14px] leading-[1.3]">{p.product}</span>
          <span className="truncate text-[12px] text-ink-2">
            {p.brand} · for {p.goals.map((g) => goalLabel(g).toLowerCase()).join(' and ')}
          </span>
        </span>
        <span className="shrink-0 rounded-pill bg-[var(--willow-900)] px-2.5 py-[4px] text-[11.5px] leading-none text-inverse">{p.n} people</span>
      </button>
    </li>
  )
}

/** The api's disclosure (app/campaigns.py DISCLOSURE), for the demo's sample card. */
const DISCLOSURE =
  "Brands pay to show a product here; only products that meet Willow's evidence bar can be shown, and payment never changes your recommendations. Ranking of your own recommendations is computed from measured outcomes only."

/**
 * The demo journey's Sponsored card: the real card component with a Proven product for Mei's goals (one the
 * "Proven for your goals" list does not show), marked as a sample. No brand paid and no event is recorded; "See the
 * campaign in Proof" opens the brand side, so the loop from proof to placement shows in one click.
 */
export function SampleSponsored({ goals, exclude, onView }: { goals: string[]; exclude: string[]; onView: (productId: string) => void }) {
  const q = usePicks(goals, exclude, null, 4)
  const [why, setWhy] = useState(false)
  const [hidden, setHidden] = useState(false)
  const pick = q.data?.picks[3] ?? null
  if (!pick || hidden) return null
  const item = { product: pick.product, brand: pick.brand, image_url: pick.image_url, category: pick.category, evidence: pick.evidence, cohort_label: q.data?.cohort_label ?? '', matched: { goals: pick.goals, skin_type: null }, disclosure: DISCLOSURE }
  return (
    <SponsoredCardView item={item} why={sponsoredWhy(item, goalLabel)} onWhy={() => setWhy(true)} onView={() => onView(pick.product_id)} onHide={() => setHidden(true)} headingId="sample-sponsored-h">
      <p className="m-0 -mt-1 text-[12px] leading-[1.45] text-ink-2">
        Sample in the demo: no brand paid for this. <Link to="/retail/campaigns" className="underline underline-offset-2">See how a brand runs it in Proof →</Link>
      </p>
      <Sheet open={why} onClose={() => setWhy(false)} title="Why am I seeing this?" variant="modal" size="sm">
        <div className="flex flex-col gap-3 text-[15px] leading-[1.5]">
          <WhySeeing brand={item.brand} lines={whyLines(item, goalLabel)} />
          <p className="m-0 text-[13px] text-ink-2">This one is a sample in Mei’s demo; in the live app only a brand’s running campaign shows here.</p>
          <div className="flex flex-wrap gap-2 pt-1">
            <Button variant="ink" size="sm" onClick={() => setWhy(false)}>
              Got it
            </Button>
          </div>
        </div>
      </Sheet>
    </SponsoredCardView>
  )
}

