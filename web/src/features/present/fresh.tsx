import { useState } from 'react'

import { api } from '../../lib/api'
import { presenter } from '../../lib/presenter'
import { useAuth } from '../../lib/useAuth'
import { proofApi } from '../retail/proofApi'

/**
 * "Fresh judge": a new guest account set up for the next jury, so one jury's taps never change the next one's demo
 * (an added sponsored product never shows its card again; daily question limits are per account). The presenter's
 * own choices for this demo account: a blemishes goal, oily skin and sponsored suggestions on (the opt-in a shopper
 * makes in You), the judge tour's 4-product routine, the retailer's Proof seat and a 14-day demo campaign of its own
 * (a guest sees its own campaign first). A campaign keeps a random 20% from seeing its card, so a new account is
 * tried until one sees it (at most MAX_TRIES).
 */
const MAX_TRIES = 5
const GOALS = ['blemishes']
const SKIN = 'oily'
// a Proven toner for blemishes, oil and pores (Proof, Dec 2: 75% vs 53% of people with the same goals)
const PROVEN = 'some-by-mi-aha-bha-pha-30-days-miracle-toner'
const CAMPAIGN_GOALS = ['blemishes', 'oil_glow', 'pores_texture']

export function useSponsoredCheck() {
  const { getIdToken } = useAuth()
  return { check: async () => Boolean((await api.sponsored(await getIdToken())).item) }
}

export function FreshJudge({ dark = false }: { dark?: boolean }) {
  const auth = useAuth()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  const run = async () => {
    if (busy) return
    setBusy(true)
    setNote('Making a new guest account…')
    try {
      for (let i = 1; i <= MAX_TRIES; i++) {
        await auth.signOutUser()
        await auth.continueAsGuest()
        const t = await auth.getIdToken()
        setNote(`Setting it up${i > 1 ? ` (try ${i})` : ''}…`)
        await api.judgeSetup(t)
        await api.putProfile(t, { goals: GOALS, skin_type: SKIN, hide_sponsored: false })
        await proofApi.join(t, { instance: 'willow', org_id: 'willow', role: 'admin' })
        // the retailer's own campaign for this account: its card (left of the loop view) and its Proof dashboard
        // (right) are then the same campaign, with counts from this jury only
        const mine = await api.createCampaign(t, { product_id: PROVEN, workspace: 'retailer', goals: CAMPAIGN_GOALS, skin_types: [], days: 14 })
        if ((await api.sponsored(t)).item?.campaign_id === mine.id) {
          setNote('Ready: a fresh account that sees the sponsored card.')
          presenter.newJury()
          // every screen re-reads for the new account
          window.setTimeout(() => window.location.reload(), 900)
          return
        }
      }
      setNote('Five new accounts in a row were in the holdout: press it again.')
    } catch {
      setNote('Could not finish: check the network and press it again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <button type="button" onClick={() => void run()} disabled={busy} aria-busy={busy || undefined} className={`min-h-11 rounded-pill px-4 text-[14px] transition-[background-color,scale] duration-200 active:scale-[.97] disabled:opacity-70 ${dark ? 'bg-white/15 text-inverse hover:bg-white/25' : 'bg-white/70 text-ink hover:bg-white'}`}>
        {busy ? 'Setting up…' : 'Fresh judge'}
      </button>
      {note ? (
        <span role="status" className="max-w-[240px] px-1 text-[12.5px] leading-[1.4] opacity-75">
          {note}
        </span>
      ) : null}
    </div>
  )
}
