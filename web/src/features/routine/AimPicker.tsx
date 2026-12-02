import { useState } from 'react'

import { Chip } from '../../components/ui/Chip'
import { AIMS, LEVELS, MAX_AIMS, aimLabel } from './review'

/**
 * "What are you using it for?": at most two reasons. The product's own concerns come first; the rest sit behind
 * "Something else". Controlled, so the add sheet, the routine's quick check and the review all use it.
 */
export function AimPicker({ suggested, value, onChange, label = 'What are you using it for?', hint = `Pick up to ${MAX_AIMS}.` }: { suggested: string[]; value: string[]; onChange: (aims: string[]) => void; label?: string; hint?: string }) {
  const [all, setAll] = useState(false)
  const first = AIMS.filter((a) => suggested.includes(a) || value.includes(a))
  const shown = all || !first.length ? AIMS : first
  const toggle = (aim: string) => {
    if (value.includes(aim)) onChange(value.filter((a) => a !== aim))
    // a third pick replaces the older of the two, so a tap always does something
    else onChange([...value, aim].slice(-MAX_AIMS))
  }
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[14px] text-ink-2">
        {label} <span className="text-[12.5px]">{hint}</span>
      </span>
      <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
        {shown.map((a) => (
          <Chip key={a} selected={value.includes(a)} onToggle={() => toggle(a)}>
            {aimLabel(a)}
          </Chip>
        ))}
        {shown.length < AIMS.length ? (
          <button type="button" onClick={() => setAll(true)} className="hit44 min-h-10 px-2 text-[13px] text-ink-2 underline underline-offset-4">
            Something else
          </button>
        ) : null}
      </div>
    </div>
  )
}

/** How dry the skin feels, for a goal Willow can't measure. */
export function LevelPicker({ label, value, onChange }: { label: string; value: number | null; onChange: (level: number) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[14px] text-ink-2">{label}</span>
      <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
        {LEVELS.map((l) => (
          <Chip key={l.level} selected={value === l.level} onToggle={() => onChange(l.level)}>
            {l.label}
          </Chip>
        ))}
      </div>
    </div>
  )
}
