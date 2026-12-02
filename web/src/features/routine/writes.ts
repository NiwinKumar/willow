import { useCallback } from 'react'
import { toast } from 'sonner'

import { refreshRoutine, useOwner, useRoutine, useRoutineLog, useRoutineReader } from '../../data/hooks'
import type { FeelTag, FeelVerdict, FinishAnswer, ReviewAnswer, RoutineEntry, RoutineFix, RoutineSchedule } from '../../data/types'
import { ApiError, api, localDay, type NewRoutineEntry } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { getQueryData, setQueryData } from '../../lib/query'
import { useAuth } from '../../lib/useAuth'
import { weekOf } from './feel'
import { fixPatches } from './fixes'
import { entryName, slotWords } from './routineModel'
import { alternatePair, scheduleWords } from './schedule'

/** The demo journey's routine is Mei's: changes stay in this tab (her account never changes); adding or removing a product needs your own account. */
export const DEMO_READ_ONLY = "This is Mei's routine in the demo. Adding or removing products works in your own account."
const readOnly = async (): Promise<never> => {
  throw new ApiError(403, DEMO_READ_ONLY, 'demo_read_only')
}
const DEMO_KEY = ['routine', 'demo']
const patchDemo = (id: string, next: Partial<RoutineEntry>) => setQueryData<RoutineEntry[]>(DEMO_KEY, (list) => (list ?? []).map((x) => (x.id === id ? { ...x, ...next } : x)))
const inTab = ' (this demo tab only)'
/** The entry as an answer would leave it (the demo tab keeps it; the api does the same on a real account). */
function reviewed(e: RoutineEntry, answer: ReviewAnswer): Partial<RoutineEntry> {
  const week = weekOf(e.started_at, localDay())
  const at = new Date().toISOString()
  const levels = Object.entries(answer.levels ?? {}).map(([aim, level]) => ({ aim, level, week, at }))
  return {
    aim_answers: [...(e.aim_answers ?? []).filter((a) => !(a.week === week && levels.some((l) => l.aim === a.aim))), ...levels],
    ...(answer.verdict ? { feel: { verdict: answer.verdict, tags: e.feel?.tags ?? [], week, at } } : {}),
    ...(answer.decision ? { review: { decision: answer.decision, verdict: answer.verdict ?? null, week, at } } : {}),
  }
}

const demoWrites = {
  add: readOnly,
  remove: readOnly,
  stop: async (e: RoutineEntry) => {
    patchDemo(e.id, { ended_at: localDay() })
    toast(`Stopped ${entryName(e)}${inTab}. It stays under "Stopped" with its dates.`)
  },
  setSlots: async (e: RoutineEntry, slots: ('am' | 'pm')[]) => {
    patchDemo(e.id, { slots })
    toast(`${entryName(e)}: ${slotWords(slots).toLowerCase()}${inTab}`)
  },
  setSchedule: async (e: RoutineEntry, schedule: RoutineSchedule | null) => {
    patchDemo(e.id, { schedule })
    toast(`${entryName(e)}: ${scheduleWords(schedule, !e.slots.includes('am')).toLowerCase()}${inTab}`)
  },
  alternate: async (tonight: RoutineEntry, rests: RoutineEntry) => {
    const pair = alternatePair(localDay())
    patchDemo(tonight.id, { schedule: pair.tonight })
    patchDemo(rests.id, { schedule: pair.rests })
    toast(`${entryName(tonight)} and ${entryName(rests)} now alternate nights${inTab}. ${entryName(tonight)} is tonight.`)
  },
  setFeel: async (e: RoutineEntry, verdict: FeelVerdict, tags: FeelTag[]) => {
    const feel = { verdict, tags, week: weekOf(e.started_at, localDay()), at: new Date().toISOString() }
    patchDemo(e.id, { feel })
    return { ...e, feel }
  },
  setAims: async (e: RoutineEntry, aims: string[]) => {
    patchDemo(e.id, { aims })
    return { ...e, aims }
  },
  review: async (e: RoutineEntry, answer: ReviewAnswer) => {
    const next = reviewed(e, answer)
    patchDemo(e.id, next)
    return { ...e, ...next }
  },
  applyFix: async (fix: RoutineFix, entries: RoutineEntry[]) => {
    for (const p of fixPatches(fix, entries)) patchDemo(p.entry.id, p.apply)
    toast(`Applied${inTab}: ${fix.reason}`)
  },
  setFinish: async (e: RoutineEntry, answers: Omit<FinishAnswer, 'answered_at'>) => {
    const finish = { ...answers, answered_at: new Date().toISOString() }
    patchDemo(e.id, { finish })
    return { ...e, finish }
  },
  // Mei's account never changes: the note is kept in this tab, untagged (tags are read on your own account)
  setNote: async (e: RoutineEntry, text: string) => {
    const note = text.trim() ? { text: text.trim(), tags: [], source: 'none' as const, at: new Date().toISOString() } : null
    patchDemo(e.id, { note })
    return { ...e, note }
  },
}

/**
 * Every routine write, each followed by refreshRoutine(uid) so Home, Routine, the check and the advisor's
 * context all read the new routine. Errors reach the caller (inline states) or a toast (one-tap actions).
 */
export function useRoutineWrites() {
  const uid = useOwner()
  const { demo } = useRoutineReader()
  const { getIdToken } = useAuth()
  const { refetch: refetchRoutine } = useRoutine()
  const { refetch: refetchLog } = useRoutineLog()
  // refreshRoutine starts the refetch; writes wait for it so the next screen shows the new routine.
  const refresh = useCallback(() => {
    refreshRoutine(uid)
    return Promise.all([refetchRoutine(), refetchLog()])
  }, [uid, refetchRoutine, refetchLog])

  const add = useCallback(
    async (entry: NewRoutineEntry) => {
      const saved = await api.addRoutine(await getIdToken(), entry)
      await refresh()
      toast(`Added to ${slotWords(saved.slots)} · from ${fmtDate(saved.started_at)}`)
      return saved
    },
    [getIdToken, refresh],
  )

  /** Stop using: reversible (ended_at back to null), so the ✕ acts at once and offers Undo. */
  const stop = useCallback(
    async (e: RoutineEntry) => {
      try {
        await api.patchRoutine(await getIdToken(), e.id, { ended_at: localDay() })
      } catch {
        toast(`Couldn't update ${entryName(e)}. Nothing changed; try again.`)
        return
      }
      await refresh()
      toast(`Stopped ${entryName(e)}. It stays under "Stopped" with its dates.`, {
        duration: 6000,
        action: {
          label: 'Undo',
          onClick: async () => {
            try {
              await api.patchRoutine(await getIdToken(), e.id, { ended_at: null })
              await refresh()
            } catch {
              toast(`Couldn't undo. ${entryName(e)} is still marked as stopped.`)
            }
          },
        },
      })
    },
    [getIdToken, refresh],
  )

  /** Added by mistake: a DELETE, which also deletes that product's ticks. Not undoable, so the UI confirms first. */
  const remove = useCallback(
    async (e: RoutineEntry) => {
      await api.deleteRoutine(await getIdToken(), e.id)
      await refresh()
      toast(`Removed ${entryName(e)} from your routine.`)
    },
    [getIdToken, refresh],
  )

  const setSlots = useCallback(
    async (e: RoutineEntry, slots: ('am' | 'pm')[]) => {
      await api.patchRoutine(await getIdToken(), e.id, { slots })
      await refresh()
      toast(`${entryName(e)}: ${slotWords(slots).toLowerCase()}`)
    },
    [getIdToken, refresh],
  )

  /** Every day (null), every other day from an anchor, or chosen weekdays. */
  const setSchedule = useCallback(
    async (e: RoutineEntry, schedule: RoutineSchedule | null) => {
      await api.patchRoutine(await getIdToken(), e.id, { schedule })
      await refresh()
      toast(`${entryName(e)}: ${scheduleWords(schedule, !e.slots.includes('am')).toLowerCase()}`)
    },
    [getIdToken, refresh],
  )

  /** The routine check's "Alternate nights" fix: `tonight` is used today, `rests` tomorrow, then they swap. */
  const alternate = useCallback(
    async (tonight: RoutineEntry, rests: RoutineEntry) => {
      const pair = alternatePair(localDay())
      const token = await getIdToken()
      await api.patchRoutine(token, tonight.id, { schedule: pair.tonight })
      try {
        await api.patchRoutine(token, rests.id, { schedule: pair.rests })
      } catch (e) {
        // Never leave one of the two alternating alone: put the first back as it was.
        await api.patchRoutine(token, tonight.id, { schedule: tonight.schedule ?? null }).catch(() => undefined)
        throw e
      }
      await refresh()
      toast(`${entryName(tonight)} and ${entryName(rests)} now alternate nights. ${entryName(tonight)} is tonight.`)
    },
    [getIdToken, refresh],
  )

  /**
   * How it feels (the person's own verdict and tags). Optimistic: the routine shows the answer at once, the
   * api's entry replaces it, and a failure puts the old routine back and reaches the caller.
   */
  const setFeel = useCallback(
    async (e: RoutineEntry, verdict: FeelVerdict, tags: FeelTag[]) => {
      const key = ['routine', uid]
      const prev = getQueryData<RoutineEntry[]>(key)
      const swap = (next: (x: RoutineEntry) => RoutineEntry) => (list: RoutineEntry[] | undefined) => (list ?? []).map((x) => (x.id === e.id ? next(x) : x))
      setQueryData<RoutineEntry[]>(key, swap((x) => ({ ...x, feel: { verdict, tags, week: weekOf(x.started_at, localDay()), at: new Date().toISOString() } })))
      let saved: RoutineEntry
      try {
        saved = await api.putFeel(await getIdToken(), e.id, { verdict, tags })
      } catch (err) {
        if (prev) setQueryData<RoutineEntry[]>(key, prev)
        throw err
      }
      setQueryData<RoutineEntry[]>(key, swap((x) => ({ ...x, feel: saved.feel ?? null, feel_history: saved.feel_history ?? [], updated_at: saved.updated_at ?? x.updated_at })))
      await refresh()
      return saved
    },
    [uid, getIdToken, refresh],
  )

  /** What the person uses a product for. */
  const setAims = useCallback(
    async (e: RoutineEntry, aims: string[]) => {
      const saved = await api.patchRoutine(await getIdToken(), e.id, { aims })
      await refresh()
      return saved
    },
    [getIdToken, refresh],
  )

  /** The answer about a product and its reason (dryness level, did it work, keep / longer / swap / stop). */
  const review = useCallback(
    async (e: RoutineEntry, answer: ReviewAnswer) => {
      const saved = await api.putReview(await getIdToken(), e.id, answer)
      await refresh()
      return saved
    },
    [getIdToken, refresh],
  )

  /** Finishing answers (private). The api's entry replaces the cached one. */
  const setFinish = useCallback(
    async (e: RoutineEntry, answers: Omit<FinishAnswer, 'answered_at'>) => {
      const saved = await api.putFinish(await getIdToken(), e.id, answers)
      setQueryData<RoutineEntry[]>(['routine', uid], (list) => (list ?? []).map((x) => (x.id === e.id ? { ...x, finish: saved.finish ?? null } : x)))
      return saved
    },
    [uid, getIdToken],
  )

  /** A routine check fix (fixes.ts): each product's PATCH in turn; on a failure the ones already made are put back. */
  const applyFix = useCallback(
    async (fix: RoutineFix, entries: RoutineEntry[]) => {
      const token = await getIdToken()
      const done: ReturnType<typeof fixPatches> = []
      try {
        for (const p of fixPatches(fix, entries)) {
          await api.patchRoutine(token, p.entry.id, p.apply)
          done.push(p)
        }
      } catch (e) {
        await Promise.all(done.map((p) => api.patchRoutine(token, p.entry.id, p.undo).catch(() => undefined)))
        throw e
      }
      await refresh()
      toast(`Applied: ${fix.reason}`)
    },
    [getIdToken, refresh],
  )

  /** The one-line note (Gemini reads it into tags on the api); an empty text clears it. */
  const setNote = useCallback(
    async (e: RoutineEntry, text: string) => {
      const saved = await api.putNote(await getIdToken(), e.id, text)
      setQueryData<RoutineEntry[]>(['routine', uid], (list) => (list ?? []).map((x) => (x.id === e.id ? { ...x, note: saved.note ?? null, updated_at: saved.updated_at ?? x.updated_at } : x)))
      return saved
    },
    [uid, getIdToken],
  )

  return demo ? demoWrites : { add, stop, remove, setSlots, setSchedule, alternate, setFeel, setAims, review, setFinish, applyFix, setNote }
}

/** Honest words for a failed write or read. */
export function failureText(e: unknown, fallback: string): string {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return "You're offline. Nothing was saved; try again when you're connected."
  if (e instanceof ApiError && (e.status === 429 || e.code === 'demo_read_only')) return e.message
  return fallback
}
