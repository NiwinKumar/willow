import { useRoutine, useRoutineLog } from '../../data/hooks'
import type { RoutineEntry } from '../../data/types'
import { localDay } from '../../lib/api'
import { howMuch } from './howMuch'
import { entryName, useOutcomeSessions } from './routineModel'
import { addDays } from './schedule'

const LOG_DAYS = 92 // the api's longest log read

/** The product sheet's "How much can I tell?": photos and use, as plain statements (howMuch.ts). */
export function HowMuch({ entry }: { entry: RoutineEntry }) {
  const today = localDay()
  const from = addDays(today, -(LOG_DAYS - 1))
  const routine = useRoutine()
  const sessions = useOutcomeSessions()
  const log = useRoutineLog(from, today)
  if (!log.data) return null
  const h = howMuch(entry, routine.data ?? [], sessions, log.data, from, today, entryName)
  return (
    <details className="group text-[13px] text-ink-2">
      <summary className="hit44 cursor-pointer list-none text-[14px] text-ink underline underline-offset-4">How much can I tell?</summary>
      <div className="mt-2 flex flex-col gap-2">
        <div>
          <span className="text-ink">Photos</span>
          <ul className="m-0 mt-0.5 flex list-disc flex-col gap-0.5 pl-5">
            {h.photos.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
        <div>
          <span className="text-ink">Use</span>
          <ul className="m-0 mt-0.5 flex list-disc flex-col gap-0.5 pl-5">
            {h.use.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
        <span>A blank day means nothing was marked, not that it wasn’t used.</span>
      </div>
    </details>
  )
}
