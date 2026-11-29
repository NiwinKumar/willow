import { useCallback, useMemo, useState } from 'react'

import { useData } from '../data/useData'
import { api, localDay, type ProactiveAction, type ProactiveOut } from './api'
import { setQueryData, useQuery } from './query'
import { useAuth } from './useAuth'

/**
 * Next best actions (api proactive.py): Willow's own suggestions, picked by Gemini from what applies to the
 * person now and checked by code. Home shows the first as the greeting's second line; Wisp offers their questions
 * first. Read-only on the demo journey (a dismiss there lasts the visit). Any failure: no actions, nothing shown.
 */
export function useProactive(): { actions: ProactiveAction[]; readOnly: boolean; dismiss: (key: string) => void } {
  const data = useData()
  const demo = data.mode === 'demo'
  const { user, getIdToken } = useAuth()
  const parts = useMemo(() => ['proactive', demo ? 'demo' : (user?.uid ?? null), localDay()], [demo, user?.uid])
  const q = useQuery<ProactiveOut>(parts, (t) => (demo ? api.demoProactive() : api.proactive(t)), { enabled: demo || Boolean(user), staleMs: 30_000, public: demo })
  const [hidden, setHidden] = useState<string[]>([])
  const dismiss = useCallback(
    (key: string) => {
      setHidden((h) => [...h, key])
      if (demo) return
      setQueryData<ProactiveOut>(parts, (prev) => (prev ? { ...prev, actions: prev.actions.filter((a) => a.key !== key) } : prev!))
      void getIdToken()
        .then((t) => api.dismissProactive(t, key))
        .catch(() => {})
    },
    [demo, parts, getIdToken],
  )
  const actions = useMemo(() => (q.data?.actions ?? []).filter((a) => !hidden.includes(a.key)), [q.data, hidden])
  return { actions, readOnly: demo, dismiss }
}
