import { useMemo } from 'react'

import { useRoutineLog } from '../../data/hooks'
import type { RoutineLogDay } from '../../data/types'
import { localDay } from '../../lib/api'
import { TICK_DAYS, dayAfter } from './clash'

/** The last two weeks of routine ticks, today's as they are now (a tick updates today's own read at once). */
export function useRecentTicks(): RoutineLogDay[] {
  const today = localDay()
  const past = useRoutineLog(dayAfter(today, 1 - TICK_DAYS), dayAfter(today, -1))
  const now = useRoutineLog()
  return useMemo(() => [...(past.data ?? []), ...(now.data ?? []).filter((d) => d.date === today)], [past.data, now.data, today])
}
