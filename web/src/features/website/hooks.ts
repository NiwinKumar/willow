import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { pickDemo } from '../../data/demoSource'
import type { SessionView } from '../../lib/api'
import { authErrorText } from '../../lib/authErrors'
import { daysBetween, plural } from '../../lib/format'
import { SITE_LABEL } from '../../lib/metrics'
import { useAuth } from '../../lib/useAuth'
import { destinationAfterSignIn } from './entry'

const GOOGLE_FAILED = 'Google sign-in didn’t finish. Try again, or continue as a guest. Guest check-ins stay on this browser.'

/** Google and guest buttons: pending state, one error slot, then on to consent or straight in (see entry.ts). */
export function useEntryActions(next: string | null = null) {
  const { signInWithGoogle, continueAsGuest, getIdToken } = useAuth()
  const navigate = useNavigate()
  const [pending, setPending] = useState<null | 'google' | 'guest'>(null)
  const [error, setError] = useState<string | null>(null)

  const run = async (kind: 'google' | 'guest') => {
    if (pending) return
    setPending(kind)
    setError(null)
    try {
      await (kind === 'google' ? signInWithGoogle() : continueAsGuest())
    } catch (e) {
      setPending(null)
      if (kind === 'guest') return setError('Could not start a guest session. Check your connection and try again.')
      const code = (e as { code?: string })?.code
      const text = authErrorText(e)
      // A closed popup is not an error.
      if (text !== null) setError(code === 'auth/popup-blocked' || code === 'auth/network-request-failed' ? text : GOOGLE_FAILED)
      return
    }
    navigate(await destinationAfterSignIn(getIdToken, next))
  }
  return { pending, error, google: () => void run('google'), guest: () => void run('guest') }
}

export type Journey = { state: 'loading' } | { state: 'unavailable'; reason: 'empty' | 'error' } | { state: 'ready'; views: SessionView[]; checkIns: number; days: number; places: string }

/** The team's measured demo journey (GET /v1/demo/journey, shared with demo mode): is there one, and how long is it? */
export function useJourney(): Journey {
  const [journey, setJourney] = useState<Journey>({ state: 'loading' })
  useEffect(() => {
    let alive = true
    void pickDemo().then((p) => {
      if (!alive) return
      if (p.source !== 'real' || !p.views.length) return setJourney({ state: 'unavailable', reason: p.source === 'unavailable' ? p.reason : 'empty' })
      const dates = p.views.map((v) => v.session.created_at).sort()
      const sites = [...new Set(p.views.map((v) => v.session.site))]
      setJourney({
        state: 'ready',
        views: p.views,
        checkIns: p.views.length,
        days: Math.max(1, daysBetween(dates[0], dates[dates.length - 1])),
        places: sites.map((s) => SITE_LABEL[s]).join(' · '),
      })
    })
    return () => {
      alive = false
    }
  }, [])
  return journey
}

/** Why the journey can't be opened, in the words the landing and the judge tour share. */
export function journeyUnavailableLine(j: Extract<Journey, { state: 'unavailable' }>): string {
  return j.reason === 'empty' ? 'Not available right now: the demo journey has no measured check-ins yet.' : 'Not available right now: the journey could not be read. Try again in a moment.'
}

/**
 * "16 check-ins across 8 weeks · Face · Cheek close-up". Weeks are counted as everywhere else (week 1 is the
 * baseline's week, lib/share.ts), so Mei's 49 days read as her eight weeks, never as seven. A journey under a
 * week says its days.
 */
export function journeyLine(j: Extract<Journey, { state: 'ready' }>): string {
  const span = j.days >= 7 ? plural(Math.floor(j.days / 7) + 1, 'week', 'weeks') : plural(j.days, 'day', 'days')
  return `${plural(j.checkIns, 'check-in', 'check-ins')} across ${span} · ${j.places}`
}
