import { useMemo, useState } from 'react'

import { useCampaigns } from '../pipeline'
import { purposeOf } from '../state'
import { Badge, Panel, pts } from '../ui'
import { defaults, measuredLift, outcome, SCENARIOS, type Inputs, type Scenario } from '../worth'

/*
 * What Proof is worth to a retailer (/retail/worth, Advanced): a calm calculator for the case for promoting Proven
 * products. Every input is an assumption the retailer edits, in three columns (cautious, base, optimistic), and the
 * output is a range, not a figure. The one number that is not an assumption is the lift: the organisation's own
 * campaign holdouts (Campaigns), when there are any. Proof does not measure sales or returns, so those rows say whose
 * they are. Placeholders are labelled as placeholders; nothing here is a statistic, a forecast or a claim.
 */

type Field = { key: keyof Inputs; label: string; unit: '%' | '#' | 'money'; note: string }
const FIELDS: Field[] = [
  { key: 'shoppers', label: 'Shoppers in the category each month', unit: '#', note: 'Assumption: placeholder 50,000. Use your own traffic.' },
  { key: 'reached', label: 'Share who match a campaign and see the card', unit: '%', note: 'Assumption: placeholder. Campaigns shows your real reach.' },
  { key: 'lift', label: 'Extra share who add the product because of the card', unit: '%', note: 'Measured where you have campaign holdouts (below); otherwise yours to enter.' },
  { key: 'buys', label: 'Share of those who add it who then buy it', unit: '%', note: 'Assumption: placeholder. Proof has no checkout; use your add-to-purchase rate.' },
  { key: 'aov', label: 'Average order value of the product', unit: 'money', note: 'Assumption: placeholder 500, in your currency.' },
  { key: 'returnsUnproven', label: 'Returned or regretted, a product without proof', unit: '%', note: 'Reference: beauty online returns about 5%, 4 to 12% in secondary sources; all retail 15.8% (NRF, 2025). Use yours.' },
  { key: 'returnsProven', label: 'Returned or regretted, a Proven product', unit: '%', note: 'Set equal to the row above: Proof has not measured fewer returns. Change it to test what a difference would be worth.' },
]

const toShown = (f: Field, v: number) => (f.unit === '%' ? Math.round(v * 1000) / 10 : v)
const fromShown = (f: Field, v: number) => (f.unit === '%' ? v / 100 : v)
const money = (v: number) => Math.round(v).toLocaleString('en-GB')

export default function Worth() {
  const campaigns = useCampaigns()
  const lift = useMemo(() => measuredLift(campaigns), [campaigns])
  const [edits, setEdits] = useState<Partial<Record<Scenario, Partial<Inputs>>>>({})
  const base = useMemo(() => defaults(lift), [lift])
  const inputs = (s: Scenario): Inputs => ({ ...base[s], ...edits[s] })
  const out = Object.fromEntries(SCENARIOS.map((s) => [s, outcome(inputs(s))])) as Record<Scenario, ReturnType<typeof outcome>>
  const set = (s: Scenario, f: Field, raw: string) => {
    const n = Number(raw)
    if (raw === '' || !Number.isFinite(n) || n < 0) return
    setEdits((e) => ({ ...e, [s]: { ...e[s], [f.key]: fromShown(f, n) } }))
  }
  return (
    <div className="flex flex-col gap-6">
      <header className="flex max-w-[760px] flex-col gap-1">
        <h1 className="m-0 flex flex-wrap items-center gap-2 text-proof-title text-ink">
          What Proof is worth to a retailer <Badge tone="amber">Your assumptions</Badge>
        </h1>
        <p className="m-0 text-proof-body text-ink-2">A way to test the case for promoting Proven products with your own numbers. Proof measures adds to a routine, continuation and skin outcomes; it does not measure your sales or returns, so those inputs are yours, and the result is a range from your assumptions, not a forecast.</p>
        <p className="m-0 pt-0.5 text-proof-small text-ink-2">{purposeOf('worth')}</p>
      </header>

      <Panel id="worth-out" title="What it could add each month" description="From your assumptions, in your currency" footnote="Annual is twelve times a month. Returns avoided counts only if those buyers would otherwise have bought a product without proof.">
        <dl className="m-0 grid gap-3 px-5 py-4 sm:grid-cols-3">
          {SCENARIOS.map((s) => (
            <div key={s} className="flex flex-col gap-0.5 rounded-card border border-line px-4 py-3">
              <dt className="text-proof-small capitalize text-ink-2">{s}</dt>
              <dd className="m-0 text-[22px] leading-tight text-ink tnum">{money(out[s].monthly)}</dd>
              <dd className="m-0 text-proof-small text-ink-2 tnum">
                {money(out[s].yearly)} a year · {money(out[s].purchases)} extra purchases
              </dd>
            </div>
          ))}
        </dl>
      </Panel>

      <Panel id="worth-in" title="Your assumptions" description="Edit any cell; the three columns give the range" className="overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-left text-proof-body">
          <thead>
            <tr className="text-proof-small text-ink-2">
              <th className="px-5 py-2 font-normal">Input</th>
              {SCENARIOS.map((s) => (
                <th key={s} className="w-28 px-2 py-2 text-right font-normal capitalize">{s}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {FIELDS.map((f) => (
              <tr key={f.key} className="border-t border-line align-top">
                <th scope="row" className="px-5 py-3 font-normal text-ink">
                  {f.label}
                  <span className="block pt-0.5 text-proof-small text-ink-2">{f.note}</span>
                </th>
                {SCENARIOS.map((s) => (
                  <td key={s} className="px-2 py-2">
                    <label className="flex items-center justify-end gap-1">
                      <span className="sr-only">{`${f.label}, ${s}`}</span>
                      <input
                        type="number"
                        min={0}
                        step={f.unit === '%' ? 0.1 : 1}
                        value={toShown(f, inputs(s)[f.key])}
                        onChange={(e) => set(s, f, e.target.value)}
                        className="h-9 w-20 rounded-[8px] border border-line bg-canvas px-2 text-right tnum text-ink"
                      />
                      <span aria-hidden className="w-3 text-proof-small text-ink-2">{f.unit === '%' ? '%' : ''}</span>
                    </label>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>

      <p className="m-0 max-w-[760px] text-proof-small text-ink-2">
        {lift
          ? `The lift row starts from your own holdouts: ${pts(lift.base)} (cautious ${pts(lift.lo)}, optimistic ${pts(lift.hi)}), the ${lift.campaigns} measured campaign${lift.campaigns === 1 ? '' : 's'} combined by audience size (${lift.people.toLocaleString('en-GB')} people exposed). Indicative, not a pooled estimate; each campaign’s own interval is on its page.`
          : 'No campaign of yours has a measured holdout yet, so the lift row starts at 0. Run a campaign with a holdout (Campaigns) and it fills from the result, or enter your own.'}
      </p>
    </div>
  )
}
