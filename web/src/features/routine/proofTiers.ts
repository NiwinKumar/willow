import { useMemo } from 'react'

import { proofTiers } from '../../lib/api'
import { useQuery } from '../../lib/query'

/** Proof tiers of the products on screen (one request for the set; public, so the demo journey has them too). */
export function useProofTiers(ids: (string | null | undefined)[]) {
  const list = useMemo(() => [...new Set(ids.filter((x): x is string => Boolean(x)))].sort(), [ids])
  const q = useQuery(['proof-tiers', ...list], () => proofTiers(list), { enabled: list.length > 0, public: true, staleMs: 10 * 60_000 })
  return { tiers: q.data?.products ?? {}, cohort: q.data?.cohort_label ?? null }
}
