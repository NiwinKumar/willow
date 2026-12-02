import { useState } from 'react'

import { api } from '../../lib/api'
import { useAuth } from '../../lib/useAuth'
import { proofApi } from '../retail/proofApi'

/**
 * "Fresh judge": a new guest account set up for the next jury, so one jury's taps never change the next one's demo
 * (an added sponsored product never shows its card again; daily question limits are per account). The presenter's
 * own choices for this demo account: a blemishes goal, oily skin and sponsored suggestions on (the opt-in a shopper
 * makes in You), the judge tour's 4-product routine, and the retailer's Proof seat for the loop view. A campaign
 * keeps a random 20% from seeing its card, so a new account is tried until one sees it (at most MAX_TRIES).
 */
const MAX_TRIES = 5
const GOALS = ['blemishes']
const SKIN = 'oily'

export function useSponsoredCheck() {
  const { getIdToken } = useAuth()
  return { check: async () => Boolean((await api.sponsored(await getIdToken())).item) }
}

export function FreshJudge({ onDone }: { onDone: () => void }) {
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
        await proofApi.join(t, { instance: 'willow', org_id: 'willow', role: 'admin' }).catch(() => undefined)
        if ((await api.sponsored(t)).item) {
          setNote('Ready: a fresh account that sees the sponsored card.')
          // every screen re-reads for the new account
          window.setTimeout(() => window.location.reload(), 600)
          onDone()
          return
        }
      }
      setNote('Set up, but no live campaign matches it: start one in Proof (Campaigns, New campaign) for blemishes.')
    } catch {
      setNote('Could not finish: check the network and press it again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <button type="button" onClick={() => void run()} disabled={busy} className="h-10 rounded-full bg-white/10 px-4 text-[14px] hover:bg-white/15 disabled:opacity-60">
        {busy ? 'Setting up…' : 'Fresh judge'}
      </button>
      {note ? <span role="status" className="max-w-[260px] text-[12.5px] text-white/60">{note}</span> : null}
    </div>
  )
}
