/** Torch and room-light close-ups are separate series: each has its own baseline (api app/light.py). */
import type { CaptureMode, Session } from '../../data/types'

export type Light = 'torch' | 'room'

/** Sessions with numbers worth charting: analysed and measured (quality-failed ones stay as gaps). */
export function chartable(sessions: Session[], mode: CaptureMode, light: Light = 'room'): Session[] {
  return sessions.filter((s) => s.capture_mode === mode && lightOf(s) === light && s.status === 'done' && s.measured !== false && s.result)
}

/** The light a session was taken in; sessions from before the field are room light. */
export const lightOf = (s: Pick<Session, 'light'>): Light => s.light ?? 'room'

/** The current baseline of a site and mode. */
export function currentBaseline(sessions: Session[], mode: CaptureMode, light: Light = 'room'): Session | null {
  // the person's own baseline; a sample run's baseline (someone else's photos) only when there is no other
  const own = (s: Session) => s.is_baseline && s.capture_mode === mode && lightOf(s) === light
  return sessions.find((s) => own(s) && !s.sample_id) ?? sessions.find(own) ?? null
}
