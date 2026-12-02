import '../website/website.css'

import { useEffect, useRef, useState } from 'react'

import { api, type Campaign } from '../../lib/api'
import { useAuth } from '../../lib/useAuth'
import { SoftBackdrop } from '../website/Decor'

/**
 * /present/loop (the path's last card): the retail loop on one screen. Left, the shopper's Routine with the one sponsored card
 * (only a Proven product can be promoted); right, the retailer's dashboard for that campaign. The strip on top reads
 * the campaign's real counts every few seconds, so "Added" moves the moment the shopper adds it. Both sides are the
 * real app in frames (same account, same origin); the presenter bar stays out of them.
 */
const POLL_MS = 3000
const BACKDROP = 'radial-gradient(45% 45% at 12% 10%, rgba(143,201,176,.5), transparent 70%), radial-gradient(40% 45% at 90% 85%, rgba(156,211,255,.45), transparent 70%), var(--bg-canvas)'
// The loop in four steps, as the strip under the title says it (one line each, no numbers).
const STEPS = ['Only a Proven product can be promoted', 'The shopper sees one labelled card', 'They add it to their routine', 'Lift is measured against a random holdout']

export default function Loop() {
  const { getIdToken } = useAuth()
  const [cid, setCid] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  const [c, setC] = useState<Campaign | null>(null)

  useEffect(() => {
    document.title = 'The retail loop · Willow'
    getIdToken()
      .then((t) => api.sponsored(t))
      .then((r) => (r.item ? setCid(r.item.campaign_id) : setMissing(true)))
      .catch(() => setMissing(true))
  }, [getIdToken])

  useEffect(() => {
    if (!cid) return
    let alive = true
    const read = () =>
      getIdToken()
        .then((t) => api.listCampaigns(t, 'willow'))
        .then((r) => alive && setC(r.campaigns.find((x) => x.id === cid) ?? null))
        .catch(() => undefined)
    void read()
    const t = window.setInterval(() => void read(), POLL_MS)
    return () => {
      alive = false
      window.clearInterval(t)
    }
  }, [cid, getIdToken])

  const st = c?.stats
  // the dashboard reads its numbers when it loads: reload it when the counts move, so both sides agree
  const proof = useRef<HTMLIFrameElement>(null)
  const counts = st ? `${st.impressions}-${st.clicks}-${st.adds}` : null
  const last = useRef<string | null>(null)
  useEffect(() => {
    if (counts && last.current && counts !== last.current) proof.current?.contentWindow?.location.reload()
    last.current = counts
  }, [counts])
  const tiles: [string, number | undefined][] = [
    ['Shown', st?.impressions],
    ['Clicked', st?.clicks],
    ['Added', st?.adds],
  ]
  return (
    <div className="relative flex h-dvh flex-col gap-3 overflow-hidden p-[clamp(12px,2vw,24px)] pb-[84px]">
      <SoftBackdrop background={BACKDROP} />
      <header className="relative flex flex-wrap items-end justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-2">
          <h1 className="m-0 font-serif text-[clamp(34px,4vw,56px)] font-normal leading-[.95]">The retail loop, live</h1>
          <ol aria-label="How the loop works" className="m-0 flex list-none flex-wrap items-center gap-1.5 p-0 text-[13px]">
            {STEPS.map((step, i) => (
              <li key={step} className="flex items-center gap-1.5">
                <span className="rounded-pill bg-white/70 px-3 py-1.5">
                  <span className="mr-1.5 font-dot text-ink-2">{i + 1}</span>
                  {step}
                </span>
                {i < STEPS.length - 1 ? <span aria-hidden className="text-ink-2">→</span> : null}
              </li>
            ))}
          </ol>
          <span className="px-1 text-[13px] text-ink-2">
            {c ? `${c.brand} ${c.product} · a randomised ${Math.round((c.holdout_pct ?? 0) * 100)}% of matching shoppers never see the card` : missing ? 'No sponsored card for this account: press Fresh judge on the console.' : 'Finding the campaign…'}
          </span>
        </div>
        <ul aria-label="This campaign, live" aria-live="polite" className="m-0 flex list-none gap-2 p-0">
          {tiles.map(([label, v]) => (
            <li key={label} className="glass flex min-w-[104px] flex-col gap-1 rounded-[24px] px-4 py-3">
              <span className="text-[13px] text-ink-2">{label}</span>
              <span key={v} className="font-dot text-[40px] leading-none tabular-nums animate-[wRise_.35s_var(--ease-standard)_both]">{v ?? '–'}</span>
            </li>
          ))}
        </ul>
      </header>
      <div className="relative grid min-h-0 flex-1 gap-3 lg:grid-cols-2">
        <Pane tag="SHOPPER · WILLOW APP" title="Shopper, Willow app" src="/routine" />
        <Pane tag="RETAILER · PROOF" title="Retailer, Proof" frame={proof} src={cid ? `/retail/campaigns/${encodeURIComponent(cid)}` : '/retail/campaigns'} />
      </div>
    </div>
  )
}

function Pane({ tag, title, src, frame }: { tag: string; title: string; src: string; frame?: React.Ref<HTMLIFrameElement> }) {
  return (
    <section aria-label={title} className="glass flex min-h-[420px] flex-col gap-2 overflow-hidden rounded-[32px] p-2">
      <span className="self-start rounded-pill bg-selected px-3 py-1.5 font-mono text-[11px] tracking-[.05em] text-inverse">{tag}</span>
      <iframe ref={frame} title={title} src={src} className="min-h-0 flex-1 rounded-[24px] border-0 bg-white" />
    </section>
  )
}
