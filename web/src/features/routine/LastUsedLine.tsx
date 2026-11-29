import { useState } from 'react'
import { toast } from 'sonner'

import { Button } from '../../components/ui/Button'
import { useRoutineLog, useRoutineReader, useSetRoutineUse } from '../../data/hooks'
import type { RoutineEntry } from '../../data/types'
import { localDay } from '../../lib/api'
import { LAST_USED_DAYS, lastUse, lastUsedWords, yesterdaySlots } from './lastUsed'
import { addDays } from './schedule'

/**
 * The product sheet's "Last used Tuesday evening" and, when yesterday has no tick, "I used it yesterday" (one tap, then
 * Undo). Ticks are self-reported use; a blank day stays blank until the person says otherwise. The demo journey shows
 * the line but no button (its account never changes).
 */
export function LastUsedLine({ entry }: { entry: RoutineEntry }) {
  const today = localDay()
  const { demo } = useRoutineReader()
  const history = useRoutineLog(addDays(today, -LAST_USED_DAYS), today)
  const setUse = useSetRoutineUse()
  const [busy, setBusy] = useState(false)
  const slots = demo ? [] : yesterdaySlots(entry, history.data, today)
  const yesterday = addDays(today, -1)

  const mark = async (used: boolean) => {
    setBusy(true)
    try {
      for (const s of slots) await setUse(yesterday, entry.id, s, used)
      await history.refetch()
      if (used) toast('Marked as used yesterday', { action: { label: 'Undo', onClick: () => void mark(false) } })
    } catch {
      toast.error("Couldn't save that. Try again.")
    } finally {
      setBusy(false)
    }
  }

  if (!history.data) return null
  return (
    <span className="flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
      {lastUsedWords(lastUse(entry.id, history.data), today)}.
      {slots.length ? (
        <Button variant="ghost" size="sm" loading={busy} onClick={() => void mark(true)}>
          I used it yesterday
        </Button>
      ) : null}
    </span>
  )
}
