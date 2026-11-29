import type { RoutineEntry } from '../../data/types'
import { useEvidenceClock } from '../../lib/safety'
import { verdictDue } from './actives'
import { reviewWindow, type Window } from './review'

/** The weeks a product is judged over: its active's trial length when the evidence clock has one. */
export function useReviewWindows(): (e: RoutineEntry) => Window {
  const clock = useEvidenceClock()
  return (e) => reviewWindow(e.aims ?? [], verdictDue(e, clock.data)?.row ?? null)
}
