/**
 * Split-face trials (api app/routes/trial_routes.py, docs/CONTRACT.md "Split-face trials"): one product on one
 * side of the face, the other side as the comparison. The api works every verdict out from the person's
 * ordinary face check-ins; this module only reads and writes.
 */
import { useCallback } from 'react'

import { useOwner } from '../../data/hooks'
import { useData } from '../../data/useData'
import { api, request, type WhyTrialOffer } from '../../lib/api'
import { invalidate, setQueryData, useQuery } from '../../lib/query'
import { useAuth } from '../../lib/useAuth'

export type TrialSide = 'right' | 'left'
export type TrialVerdict = 'changed_more' | 'no_difference' | 'not_enough'

export type TrialPoint = {
  session_id: string
  day: string
  week: number
  treated_change: number
  treated_band: number
  control_change: number
  control_band: number
  difference: number
  band: number
}

export type TrialReading = {
  id: string
  label: string
  verdict: TrialVerdict
  words: string
  direction?: 'higher' | 'lower'
  way?: 'improved' | 'other_way'
  treated_zone?: string
  control_zone?: string
  points: TrialPoint[]
}

export type TrialAnalysis = {
  weeks_in: number
  due: boolean
  min_checkins: number
  caveat: string
  baseline: { session_id: string; day: string } | null
  checkins: number
  readings: TrialReading[]
}

export type Trial = {
  id: string
  entry_id?: string
  product_id?: string
  name: string
  brand?: string | null
  side: TrialSide
  started_at: string
  ended_at: string | null
  weeks: number
  readings: string[]
  status: 'active' | 'ended'
  protocol?: {
    steps: string[]
    keep_same: string[]
    invalid_if: string[]
    rules: string[]
    patch_test: string | null
    caveats: string[]
    /** Why this trial, when it came from the why sheet: Gemini's sentence (checked) or code's. */
    why?: string | null
    source: 'gemini' | 'template'
  }
  /** The check-in and reading of the why sheet this trial came from. */
  from_why?: { session_id: string; metric_id: string } | null
  /** The worked example only: simulated numbers, never a measurement. */
  simulated?: boolean
  analysis: TrialAnalysis
}

const key = (uid: string | null) => ['trials', uid]

export function useTrials() {
  const uid = useOwner()
  const q = useQuery(key(uid), (t) => request<{ trials: Trial[] }>(t, '/v1/trials').then((r) => r.trials), { enabled: Boolean(uid), staleMs: 5 * 60_000 })
  return { ...q, active: q.data?.find((t) => t.status === 'active') ?? null }
}

export function useTrial(id: string | null) {
  const uid = useOwner()
  // Demo mode has no account: only the worked example exists there, read from the public demo route.
  const demo = useData().mode === 'demo' && id === 'example'
  const path = id === 'example' ? '/v1/trials/example' : `/v1/trials/${id}`
  return useQuery(['trial', demo ? 'demo' : uid, id], (t) => (demo ? (api.demoTrialExample() as Promise<Trial>) : request<Trial>(t, path)), {
    enabled: demo || Boolean(uid && id),
    staleMs: 60_000,
    public: demo,
  })
}

/** Mei's plan on the demo journey (api GET /v1/demo/trial-plan): the why sheet's offer with its protocol, read-only
 * (no analysis: nothing is started). */
export type DemoTrialPlan = Omit<Trial, 'analysis' | 'status' | 'ended_at'> & { demo: true; note: string; offer: WhyTrialOffer }

export function useDemoTrialPlan(sessionId: string | null, metricId: string | null) {
  return useQuery(['trial-plan', 'demo', sessionId, metricId], () => api.demoTrialPlan(sessionId!, metricId!) as Promise<DemoTrialPlan>, {
    enabled: Boolean(sessionId && metricId),
    staleMs: 10 * 60_000,
    public: true,
  })
}

export function useTrialWrites() {
  const uid = useOwner()
  const { getIdToken } = useAuth()
  const put = useCallback(
    (t: Trial) => {
      setQueryData(['trial', uid, t.id], t)
      invalidate(key(uid))
    },
    [uid],
  )
  const start = useCallback(
    async (entryId: string, startedAt: string, why?: { session_id: string; metric_id: string } | null) => {
      const body = { entry_id: entryId, started_at: startedAt, ...(why ? { why } : {}) }
      const t = await request<Trial>(await getIdToken(), '/v1/trials', { method: 'POST', body: JSON.stringify(body) })
      put(t)
      return t
    },
    [getIdToken, put],
  )
  const end = useCallback(
    async (id: string) => {
      const t = await request<Trial>(await getIdToken(), `/v1/trials/${id}/end`, { method: 'POST' })
      put(t)
      return t
    },
    [getIdToken, put],
  )
  return { start, end }
}

export const sideWords = (s: TrialSide) => (s === 'right' ? 'your right cheek' : 'your left cheek')
export const otherSide = (s: TrialSide): TrialSide => (s === 'right' ? 'left' : 'right')
