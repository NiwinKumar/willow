import { useId, useState } from 'react'

import { Chip } from '../../components/ui/Chip'
import type { FinishAnswer, RoutineEntry } from '../../data/types'
import { failureText, useRoutineWrites } from './writes'

/**
 * Finishing a product (research, Nov 29: at an empty bottle people decide from memory, and "would skip" or using
 * what they own is often the right call). Three optional, private questions; each tap saves. Open on a stopped
 * product; on one still in use it waits behind one line until the person is running out.
 */
type Answers = Omit<FinishAnswer, 'answered_at'>

const QUESTIONS = [
  { key: 'worked', label: 'Did it do what you wanted?', options: [['yes', 'Yes'], ['partly', 'Partly'], ['no', 'No'], ['not_sure', 'Not sure']] },
  { key: 'liked', label: 'Did you like using it?', options: [['yes', 'Yes'], ['ok', 'It was OK'], ['no', 'No']] },
  { key: 'buy_again', label: 'Would you buy it again?', options: [['yes', 'Yes'], ['not_sure', 'Not sure'], ['skip', 'I’d skip it']] },
] as const
const REASONS = [['price', 'Price'], ['finish', 'Finish or feel'], ['packaging', 'Packaging'], ['ran_out', 'Hard to find']] as const

export function FinishCard({ entry }: { entry: RoutineEntry }) {
  const writes = useRoutineWrites()
  const headingId = useId()
  const stopped = Boolean(entry.ended_at)
  const [open, setOpen] = useState(stopped || Boolean(entry.finish))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const current: Answers = { worked: entry.finish?.worked, liked: entry.finish?.liked, buy_again: entry.finish?.buy_again, reasons: entry.finish?.reasons ?? [] }

  const save = async (next: Answers) => {
    setSaving(true)
    setError(null)
    try {
      await writes.setFinish(entry, next)
    } catch (e) {
      setError(failureText(e, 'Couldn’t save that. Try again.'))
    } finally {
      setSaving(false)
    }
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="hit44 self-start text-left text-[14px] text-ink-2 underline underline-offset-4">
        Running out? Three quick questions for next time
      </button>
    )
  }
  return (
    <section aria-labelledby={headingId} aria-busy={saving || undefined} className="card flex flex-col gap-3 bg-sunken px-5 py-4">
      <div className="flex flex-col gap-0.5">
        <h4 id={headingId} className="text-[17px] font-normal">
          {stopped ? 'Now you’ve finished it' : 'When you finish it'}
        </h4>
        <span className="text-[13px] text-ink-2">Private, all optional. It’s here the next time you think about buying it.</span>
      </div>
      {QUESTIONS.map((q) => (
        <div key={q.key} role="group" aria-label={q.label} className="flex flex-col gap-1.5">
          <span className="text-[14px]">{q.label}</span>
          <div className="flex flex-wrap gap-1.5">
            {q.options.map(([value, label]) => (
              <Chip key={value} selected={current[q.key] === value} disabled={saving} onToggle={() => void save({ ...current, [q.key]: current[q.key] === value ? undefined : value })}>
                {label}
              </Chip>
            ))}
          </div>
        </div>
      ))}
      <div role="group" aria-label="Anything that mattered" className="flex flex-col gap-1.5">
        <span className="text-[14px]">Anything that mattered?</span>
        <div className="flex flex-wrap gap-1.5">
          {REASONS.map(([value, label]) => (
            <Chip key={value} selected={current.reasons.includes(value)} disabled={saving} onToggle={() => void save({ ...current, reasons: current.reasons.includes(value) ? current.reasons.filter((r) => r !== value) : [...current.reasons, value] })}>
              {label}
            </Chip>
          ))}
        </div>
      </div>
      {error ? <span role="alert" className="text-[13px] text-[var(--state-caution-fg)]">{error}</span> : null}
    </section>
  )
}
