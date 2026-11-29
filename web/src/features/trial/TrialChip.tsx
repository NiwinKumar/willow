import { Link } from 'react-router-dom'

import { useTrials } from './trialApi'

/** Home's one line for a running split-face trial (no card: Home stays fitted). Nothing when none runs. */
export function TrialChip() {
  const { active } = useTrials()
  if (!active) return null
  const week = Math.max(0, Math.floor(active.analysis.weeks_in))
  const words = active.analysis.due ? 'trial ready to finish' : `trial week ${week} of ${active.weeks}`
  return (
    <Link
      to={`/trial/${active.id}`}
      title={`Split-face trial: ${active.name}`}
      className="flex min-h-8 max-w-[220px] shrink items-center gap-1.5 truncate rounded-pill bg-white/55 px-3 py-1.5 text-[12.5px] text-ink no-underline backdrop-blur-[10px] transition-colors hover:bg-white/80"
    >
      <svg aria-hidden viewBox="0 0 12 12" className="size-3 shrink-0">
        <circle cx="6" cy="6" r="5" fill="none" stroke="currentColor" />
        <path d={active.side === 'right' ? 'M6 1a5 5 0 0 0 0 10z' : 'M6 1a5 5 0 0 1 0 10z'} fill="currentColor" />
      </svg>
      <span className="truncate">Split-face {words}</span>
    </Link>
  )
}
