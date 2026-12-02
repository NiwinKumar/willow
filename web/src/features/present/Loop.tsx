import { useEffect, useRef, useState } from 'react'

import { api, type Campaign } from '../../lib/api'
import { useAuth } from '../../lib/useAuth'

/**
 * /present/loop (card 9): the retail loop on one screen. Left, the shopper's Routine with the one sponsored card
 * (only a Proven product can be promoted); right, the retailer's dashboard for that campaign. The strip on top reads
 * the campaign's real counts every few seconds, so "Added" moves the moment the shopper adds it. Both sides are the
 * real app in frames (same account, same origin); the presenter bar stays out of them.
 */
const POLL_MS = 3000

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
    ['Added to routine', st?.adds],
  ]
  return (
    <div className="flex h-dvh flex-col bg-[#111113] text-white">
      <header className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
        <div className="flex flex-col">
          <h1 className="m-0 text-[17px] font-medium">The retail loop, live</h1>
          <span className="text-[13px] text-white/55">
            {c ? `${c.brand} ${c.product} · ${Math.round((c.holdout_pct ?? 0) * 100)}% randomised holdout never sees the card` : missing ? 'No sponsored card for this account: press Fresh judge on the console.' : 'Finding the campaign…'}
          </span>
        </div>
        <ul aria-label="Campaign counts" aria-live="polite" className="m-0 flex list-none gap-2 p-0">
          {tiles.map(([label, v]) => (
            <li key={label} className="flex min-w-[96px] flex-col rounded-[14px] bg-white/[.06] px-3.5 py-2">
              <span className="text-[12px] text-white/55">{label}</span>
              <span key={v} className="font-mono text-[26px] leading-8 tabular-nums animate-[wRise_.35s_var(--ease-standard)_both]">{v ?? '–'}</span>
            </li>
          ))}
        </ul>
      </header>
      <div className="grid min-h-0 flex-1 gap-2 px-2 pb-16 lg:grid-cols-2">
        <Pane title="Shopper · Willow app" src="/routine" />
        <Pane title="Retailer · Proof" frame={proof} src={cid ? `/retail/campaigns/${encodeURIComponent(cid)}` : '/retail/campaigns'} />
      </div>
    </div>
  )
}

function Pane({ title, src, frame }: { title: string; src: string; frame?: React.Ref<HTMLIFrameElement> }) {
  return (
    <section aria-label={title} className="flex min-h-[420px] flex-col overflow-hidden rounded-[16px] bg-white/[.04]">
      <span className="px-3 py-1.5 text-[12px] text-white/55">{title}</span>
      <iframe ref={frame} title={title} src={src} className="min-h-0 flex-1 rounded-b-[16px] border-0 bg-white" />
    </section>
  )
}
