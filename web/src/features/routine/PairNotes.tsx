import { useRoutine } from '../../data/hooks'
import type { RoutineEntry } from '../../data/types'
import { fmtDate } from '../../lib/format'
import { notedPairs } from './feel'
import { entryName } from './routineModel'

/** "You noted it pills with X (3 Nov)": the person's own wear notes, recalled on both products' sheets. */
export function PairNotes({ entry }: { entry: RoutineEntry }) {
  const routine = useRoutine()
  const pairs = notedPairs(entry, routine.data ?? [])
  if (!pairs.length) return null
  return (
    <ul aria-label="From your notes" className="m-0 flex list-none flex-col gap-1 p-0 text-[13px] text-ink-2">
      {pairs.map((p) => (
        <li key={p.other.id}>
          {p.tag === 'pilling' ? 'You noted it pills with ' : 'You noted it works with '}
          <span className="text-ink">{entryName(p.other)}</span> ({fmtDate(p.at)}).
        </li>
      ))}
    </ul>
  )
}
