import { useState } from 'react'

/**
 * "Same setup next time" (research, Nov 29: people can't repeat the light and place of their last photos, so they
 * stop trusting before/after). One short sentence per kind of photo, kept on this device only: never a photo of the
 * room, never a location, and nothing sent to Willow.
 */
const MAX = 120
const keyOf = (site: string) => `willow.setupNote.${site}`

export function readSetupNote(site: string): string {
  try {
    return localStorage.getItem(keyOf(site)) ?? ''
  } catch {
    return ''
  }
}

export function SetupNote({ site }: { site: string }) {
  const [saved, setSaved] = useState(() => readSetupNote(site))
  const [text, setText] = useState(saved)
  const [editing, setEditing] = useState(!saved)
  const save = () => {
    const t = text.trim().slice(0, MAX)
    try {
      if (t) localStorage.setItem(keyOf(site), t)
      else localStorage.removeItem(keyOf(site))
    } catch {
      /* private window: nothing kept */
    }
    setSaved(t)
    setEditing(!t)
  }
  if (!editing && saved) {
    return (
      <p className="m-0 mb-3 flex flex-wrap items-baseline gap-x-2 text-[14px] leading-[1.45]">
        <span>Last time: {saved}</span>
        <button type="button" onClick={() => setEditing(true)} className="hit44 text-[13px] text-ink-2 underline underline-offset-4">
          Change
        </button>
      </p>
    )
  }
  return (
    <label className="mb-3 flex flex-col gap-1 text-[13px] text-ink-2">
      Where and how do you take these? A note for next time, kept on this device.
      <input
        value={text}
        maxLength={MAX}
        placeholder="e.g. bathroom, window light, before products"
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') save()
        }}
        className="h-11 rounded-pill bg-surface px-4 text-[16px] text-ink shadow-[inset_0_0_0_1px_var(--line-strong)] outline-none"
      />
    </label>
  )
}
