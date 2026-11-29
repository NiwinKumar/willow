import { useState } from 'react'

import { Chip } from '../../components/ui/Chip'
import type { RoutineSchedule } from '../../data/types'
import { localDay } from '../../lib/api'
import { addDays, usedOn, WEEKDAYS } from './schedule'

type Often = RoutineSchedule['kind']

/**
 * "How often do you use it?": every day, every other day (and whether the next use is today or tomorrow), or chosen
 * weekdays. Nothing is picked until the person picks it. `onChange(null)`: chosen days with no day yet.
 */
export function OftenPicker({ value, onChange, night, startedAt, disabled = false, label = 'How often do you use it?' }: { value: RoutineSchedule | null; onChange: (s: RoutineSchedule | null) => void; /** Evening only: "night" words. */ night: boolean; /** A product that starts later alternates from that day. */ startedAt?: string; disabled?: boolean; label?: string }) {
  const [choosing, setChoosing] = useState(false)
  const today = localDay()
  const later = startedAt && startedAt.slice(0, 10) > today ? startedAt.slice(0, 10) : null
  const kind: Often | null = choosing ? 'days' : (value?.kind ?? null)
  const days = value?.kind === 'days' ? (value.days ?? []) : []
  const pick = (k: Often) => {
    if (k === kind) return
    setChoosing(k === 'days')
    onChange(k === 'daily' ? { kind: 'daily', anchor: today } : k === 'alternate' ? { kind: 'alternate', anchor: later ?? today } : null)
  }
  const toggle = (d: number) => {
    const next = days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort()
    setChoosing(!next.length)
    onChange(next.length ? { kind: 'days', days: next, anchor: today } : null)
  }
  const options: { id: Often; label: string }[] = [
    { id: 'daily', label: night ? 'Every night' : 'Every day' },
    { id: 'alternate', label: night ? 'Every other night' : 'Every other day' },
    { id: 'days', label: 'Chosen days' },
  ]
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[14px] text-ink-2">{label}</span>
      <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <Chip key={o.id} selected={kind === o.id} onToggle={() => pick(o.id)} disabled={disabled}>
            {o.label}
          </Chip>
        ))}
      </div>
      {kind === 'days' ? (
        <div role="group" aria-label="Days you use it" className="flex flex-wrap items-center gap-1.5">
          {WEEKDAYS.map((d, i) => (
            <Chip key={d} selected={days.includes(i)} onToggle={() => toggle(i)} disabled={disabled}>
              {d}
            </Chip>
          ))}
          {days.length ? null : <span className="text-[13px] text-ink-2">Pick at least one day.</span>}
        </div>
      ) : null}
      {kind === 'alternate' && !later ? (
        <div role="group" aria-label="Next use" className="flex flex-wrap items-center gap-1.5">
          <span className="text-[13px] text-ink-2">Next use</span>
          <Chip selected={usedOn(value, today)} onToggle={() => onChange({ kind: 'alternate', anchor: today })} disabled={disabled}>
            {night ? 'Tonight' : 'Today'}
          </Chip>
          <Chip selected={!usedOn(value, today)} onToggle={() => onChange({ kind: 'alternate', anchor: addDays(today, 1) })} disabled={disabled}>
            {night ? 'Tomorrow night' : 'Tomorrow'}
          </Chip>
        </div>
      ) : null}
    </div>
  )
}
