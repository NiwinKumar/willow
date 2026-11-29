/**
 * Shared reads for the app's screens. Sessions come from the DataProvider (useData); everything else the
 * signed-in person owns is read here through the shared cache (lib/query.ts), so Home, Routine and the
 * advisor never ask twice or disagree. Demo mode has no spots or account (these stay idle); its routine, ticks
 * and routine check are the demo journey's, read-only, and ticks a judge makes stay in this tab.
 */
import { useCallback } from 'react'

import { api, localDay } from '../lib/api'
import { clearQueries, getQueryData, invalidate, setQueryData, useQuery } from '../lib/query'
import { useAuth } from '../lib/useAuth'
import type { RoutineCheck, RoutineEntry, RoutineLogDay } from './types'
import { useData } from './useData'

/** The signed-in person's uid when their own data can be read (live mode, signed in), else null. */
export function useOwner(): string | null {
  const { user } = useAuth()
  const data = useData()
  return data.mode === 'live' && user ? user.uid : null
}

/** Whose routine the screens read: the signed-in person's own (key = uid), the demo journey's (key 'demo'), or none. */
export function useRoutineReader(): { key: string | null; demo: boolean } {
  const uid = useOwner()
  const data = useData()
  return data.mode === 'demo' ? { key: 'demo', demo: true } : { key: uid, demo: false }
}

/** The person's product requests (products they asked Willow to add to the catalog), newest first. */
export function useProductRequests() {
  const uid = useOwner()
  return useQuery(['product-requests', uid], (t) => api.productRequests(t).then((r) => r.requests), { enabled: Boolean(uid) })
}

export function useRoutine() {
  const { key, demo } = useRoutineReader()
  // The demo journey's and the sample routine's products were set up by Willow: an empty schedule there is every day,
  // not a question for the person (features/routine/clash.ts).
  const filled = (e: RoutineEntry) => (!e.schedule && (demo || (e as RoutineEntry & { sample?: boolean }).sample) ? { ...e, schedule: { kind: 'daily' as const, anchor: e.started_at } } : e)
  return useQuery(['routine', key], (t) => (demo ? api.demoRoutine() : api.routine(t)).then((r) => r.entries.map(filled)), { enabled: Boolean(key), public: demo })
}

/** Products in use today, for a slot. "Stop using" sets ended_at to today, so a product stopped today is gone. */
export function activeIn(entries: RoutineEntry[] | undefined, slot: 'am' | 'pm'): RoutineEntry[] {
  const today = localDay()
  return (entries ?? []).filter((e) => e.slots.includes(slot) && (!e.ended_at || e.ended_at.slice(0, 10) > today) && e.started_at.slice(0, 10) <= today)
}

/** Routine ticks for a range of the person's own days (default: today only). */
export function useRoutineLog(from: string = localDay(), to: string = from) {
  const { key, demo } = useRoutineReader()
  // Demo: read once and kept (staleMs Infinity), so the ticks a judge makes in this tab are not read over.
  return useQuery(['routine-log', key, from, to], (t) => (demo ? api.demoRoutineLog({ from, to }) : api.routineLog(t, { from, to })).then((r) => r.days), {
    enabled: Boolean(key),
    public: demo,
    staleMs: demo ? Infinity : undefined,
  })
}

/**
 * Tick or untick one product for a day and slot. Optimistic; the api's answer for that day wins. In the demo
 * journey a tick stays in this tab only: nothing is sent, so the demo account never changes.
 */
export function useSetRoutineUse() {
  const { key: uid, demo } = useRoutineReader()
  const { getIdToken } = useAuth()
  return useCallback(
    async (day: string, entryId: string, slot: 'am' | 'pm', used: boolean) => {
      const key = ['routine-log', uid, day, day]
      const prev = getQueryData<RoutineLogDay[]>(key)
      const patch = (days: RoutineLogDay[] | undefined): RoutineLogDay[] => {
        const d = days?.find((x) => x.date === day) ?? { date: day, used: {} }
        const slots = new Set(d.used[entryId] ?? [])
        if (used) slots.add(slot)
        else slots.delete(slot)
        const next = { date: day, used: { ...d.used, [entryId]: (['am', 'pm'] as const).filter((s) => slots.has(s)) } }
        if (!next.used[entryId].length) delete next.used[entryId]
        return [...(days ?? []).filter((x) => x.date !== day), next]
      }
      setQueryData<RoutineLogDay[]>(key, patch)
      if (demo) return
      try {
        const answer = await api.setRoutineUse(await getIdToken(), day, entryId, slot, used)
        setQueryData<RoutineLogDay[]>(key, (days) => [...(days ?? []).filter((x) => x.date !== day), answer])
        // recent use ("used on N of 14 days") changes with every tick
        invalidate(['routine', uid])
        invalidate(['routine-log', uid])
      } catch (e) {
        setQueryData<RoutineLogDay[]>(key, prev ?? [])
        throw e
      }
    },
    [uid, demo, getIdToken],
  )
}

/**
 * The routine check (conflicts, duplicates, gaps). It counts against a daily cap, so it is keyed by the
 * routine itself: one check per routine version, shared by Home and Routine.
 */
export function useRoutineCheck(entries: RoutineEntry[] | undefined) {
  const { key: uid, demo } = useRoutineReader()
  const version = (entries ?? [])
    .filter((e) => !e.ended_at)
    .map((e) => `${e.id}:${e.slots.join('')}${e.schedule && e.schedule.kind !== 'daily' ? `:${e.schedule.kind}:${e.schedule.anchor}:${(e.schedule.days ?? []).join('')}` : ''}`)
    .sort()
    .join(',')
  // Kept for this tab too, so a reload doesn't spend another check on the same routine (cleared on sign-out).
  const saved = `willow.check.${uid}.${version}`
  const query = useQuery(
    ['routine-check', uid, version],
    async (t) => {
      try {
        const hit = sessionStorage.getItem(saved)
        if (hit) return JSON.parse(hit) as RoutineCheck
      } catch {
        /* private mode */
      }
      const check = demo ? await api.demoRoutineCheck() : await api.routineCheck(t)
      try {
        sessionStorage.setItem(saved, JSON.stringify(check))
      } catch {
        /* private mode or full */
      }
      return check
    },
    { enabled: Boolean(uid) && entries !== undefined && version.length > 0, staleMs: Infinity, public: demo },
  )
  const { refetch } = query
  /** "Run again": a fresh check, not the one kept for this tab. */
  const rerun = useCallback(() => {
    try {
      sessionStorage.removeItem(saved)
    } catch {
      /* private mode */
    }
    return refetch()
  }, [saved, refetch])
  return { ...query, rerun }
}

export function useSpots() {
  const uid = useOwner()
  // signed crop URLs last about an hour
  return useQuery(['spots', uid], (t) => api.spots(t), { enabled: Boolean(uid), staleMs: 10 * 60_000 })
}

/** The spot diary, check-in by check-in (api GET /v1/spots/check-ins). Signed photo links last about an hour. */
export function useSpotCheckIns() {
  const uid = useOwner()
  return useQuery(['spot-check-ins', uid], (t) => api.spotCheckIns(t), { enabled: Boolean(uid), staleMs: 10 * 60_000 })
}

/** The account as the api knows it (consent on record). */
export function useMe() {
  const uid = useOwner()
  return useQuery(['me', uid], (t) => api.me(t), { enabled: Boolean(uid), staleMs: 5 * 60_000 })
}

/** After a routine write: refresh the routine, its check and recent use. */
export function refreshRoutine(uid: string | null) {
  invalidate(['routine', uid])
  invalidate(['routine-log', uid])
}

export { clearQueries }
