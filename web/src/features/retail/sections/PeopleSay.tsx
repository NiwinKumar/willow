import { Camera, MessageSquareQuote } from 'lucide-react'

import { retailerSaid, type RetailerSaid } from '../../../lib/api'
import type { Filters } from '../types'
import { useView } from '../useView'
import { Panel } from '../ui'

/*
 * "What people say" on the Proof product page (GET /v1/retailer/products/{id}/said): 2-3 highlights Gemini wrote
 * from the counts this page already has (what people said, the words they picked, the measured rate by skin
 * type), each number checked against those counts by the api. Nothing to say, loading or unavailable: hidden.
 */
export function PeopleSay({ productId, filters }: { productId: string; filters: Filters }) {
  const v = useView<RetailerSaid>(`said|${productId}|${filters.cohort}|${filters.range}`, () => retailerSaid(productId, filters))
  if (v.status !== 'ready' || !v.data.lines.length) return null
  const d = v.data
  return (
    <Panel
      title="What people say"
      id="said-h"
      description="A summary of the counts below, written by Gemini; every number in it is checked against them."
      footnote={`${d.cohort.label}. What people said is self-reported; measured lines are from photos.`}
    >
      <SaidLines d={d} />
    </Panel>
  )
}

/** The lines, each marked said or measured in words as well as by its icon. */
function SaidLines({ d }: { d: RetailerSaid }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
      {d.lines.map((l) => (
        <li key={l.text} className="flex items-start gap-2.5 motion-safe:animate-[proofPage_.24s_var(--ease-standard)_both]">
          {l.kind === 'said' ? <MessageSquareQuote size={16} strokeWidth={1.6} aria-hidden className="mt-0.5 shrink-0 text-ink-2" /> : <Camera size={16} strokeWidth={1.6} aria-hidden className="mt-0.5 shrink-0 text-ink-2" />}
          <span className="flex min-w-0 flex-col">
            <span className="text-proof-body text-ink [text-wrap:pretty]">{l.text}</span>
            <span className="text-proof-label text-ink-2">{l.kind === 'said' ? 'Said by people using it' : 'Measured from photos'}</span>
          </span>
        </li>
      ))}
    </ul>
  )
}
