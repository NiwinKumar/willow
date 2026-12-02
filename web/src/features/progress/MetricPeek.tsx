import { useNavigate } from 'react-router-dom'

import { useShell } from '../../components/shell/ShellContext'
import type { MetricId, Session } from '../../data/types'
import { useData } from '../../data/useData'
import { fmtDate } from '../../lib/format'
import { METRIC_META } from '../../lib/metrics'
import { MetricSheet } from './MetricSheet'
import { baselineFor, metricQuestion, referenceFor } from './model'

export type Peek = { sessionId: string; metricId: MetricId } | null

/**
 * One reading's detail opened where the person already is (Routine's "See reading", Home's goal and change
 * rows), instead of sending them to the check-in's day page to find it and come back. The same sheet and the
 * same baseline rules as the day page; "Open the full check-in" goes there when they want the rest.
 */
export function MetricPeek({ peek, onClose }: { peek: Peek; onClose: () => void }) {
  const data = useData()
  const shell = useShell()
  const navigate = useNavigate()
  const session: Session | null = peek ? (data.all.find((s) => s.id === peek.sessionId) ?? null) : null
  const metric = session && peek ? (session.result?.metrics.find((m) => m.id === peek.metricId) ?? null) : null
  const sessions = session ? (data.series(session.site)?.sessions ?? []) : []
  const base = session ? baselineFor(session, sessions) : null
  const ref = session && metric ? (session.is_baseline ? session : referenceFor(metric.id, session, base, sessions)) : null
  if (!session) return <MetricSheet metric={null} session={{} as Session} baseline={null} sessions={[]} onClose={onClose} onAsk={() => {}} />
  return (
    <MetricSheet
      metric={metric}
      session={session}
      baseline={ref}
      baselineLabel={ref && ref !== base && ref !== session ? `Check-in, ${fmtDate(ref.created_at)}` : 'Baseline'}
      sessions={sessions}
      onClose={onClose}
      onOpenFull={() => {
        onClose()
        navigate(`/result/${session.id}`)
      }}
      onAsk={(m) => {
        // The sheet is a modal <dialog> (top layer): close it first, or the advisor opens hidden behind it.
        onClose()
        shell.openAdvisor(metricQuestion(m, session, base), `${METRIC_META[m.id].label} · ${fmtDate(session.created_at)}`)
      }}
    />
  )
}
