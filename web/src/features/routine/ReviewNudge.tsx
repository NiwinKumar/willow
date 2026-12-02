import { X } from 'lucide-react'
import { useId, useState } from 'react'

import { useOwner } from '../../data/hooks'
import type { RoutineEntry } from '../../data/types'
import { localDay } from '../../lib/api'
import { plural } from '../../lib/format'
import { AimPicker, LevelPicker } from './AimPicker'
import { SNOOZE_DAYS, snoozed } from './feel'
import { ProductImage } from './productUi'
import { UNMEASURED, aimWords, nextDue, type Due } from './review'
import { entryName, imageOf } from './routineModel'
import { addDays } from './schedule'
import { useReviewWindows } from './useReviewWindows'
import { failureText, useRoutineWrites } from './writes'

const snoozeKey = (uid: string | null) => `willow.feelNudge.${uid ?? 'anon'}`
function readSnooze(uid: string | null): string | null {
  try {
    return localStorage.getItem(snoozeKey(uid))
  } catch {
    return null
  }
}
function writeSnooze(uid: string | null, until: string) {
  try {
    localStorage.setItem(snoozeKey(uid), until)
  } catch {
    /* private mode: hidden for this visit only */
  }
}

/**
 * The routine's one-product quick check: a product with no reason yet asks what it is for; one that has had long
 * enough opens its review. "Not now" hides it for SNOOZE_DAYS (this device).
 */
export function ReviewNudge({ entries, onReview }: { entries: RoutineEntry[]; onReview: (e: RoutineEntry) => void }) {
  const uid = useOwner()
  const writes = useRoutineWrites()
  const windowOf = useReviewWindows()
  const today = localDay()
  const [hidden, setHidden] = useState(() => snoozed(readSnooze(uid), today))
  // Pinned while the reason is picked and saved, so no other product slides in under the person's finger.
  const [pinned, setPinned] = useState<Due | null>(null)
  const [aims, setAims] = useState<string[]>([])
  const [level, setLevel] = useState<number | null>(null)
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const headingId = useId()
  const shown = pinned ?? nextDue(entries, windowOf, today)

  if (hidden || !shown) return null
  const entry = entries.find((e) => e.id === shown.entry.id) ?? shown.entry
  const name = entryName(entry)
  const asking = shown.kind === 'aims' || (shown.kind === 'stopped' && !shown.entry.aims?.length)
  const dry = aims.find((a) => UNMEASURED.includes(a))
  // how it felt at the start is only worth asking about a product begun about now
  const fresh = shown.weeks === 0 || (shown.weeks === 1 && !entry.ended_at)

  const pick = (next: string[]) => {
    setPinned(shown)
    setAims(next)
  }
  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const done = await writes.setAims(entry, aims)
      if (dry && level && fresh) await writes.review(done, { levels: { [dry]: level } })
      setSaved(true)
    } catch (e) {
      setError(failureText(e, "Couldn't save. Nothing changed; try again."))
    } finally {
      setSaving(false)
    }
  }
  const notNow = () => {
    writeSnooze(uid, addDays(today, SNOOZE_DAYS))
    setHidden(true)
  }
  const window = windowOf({ ...entry, aims: entry.aims?.length ? entry.aims : aims })
  const dueNow = shown.kind === 'stopped' || shown.weeks >= window.firstLook

  return (
    <section aria-labelledby={headingId} className="relative flex flex-col gap-2.5 rounded-[20px] border border-line bg-white/55 py-3 pr-12 pl-3.5 backdrop-blur-sm" style={{ animation: 'wRise .35s both' }}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <ProductImage product={imageOf(entry)} size={32} decorative />
        <h2 id={headingId} className="m-0 min-w-0 flex-1 basis-[220px] text-[14px] leading-[1.35] font-normal" role={saved ? 'status' : undefined}>
          {saved
            ? `Saved: ${name} is for ${aimWords(aims)}.${dueNow ? '' : ` Willow asks how it’s going in week ${window.firstLook}.`}`
            : asking
              ? `What are you using ${name} for?`
              : `${name} · ${plural(shown.weeks, 'week', 'weeks')} for ${aimWords(entry.aims ?? [])}. Is it working?`}
        </h2>
        {!asking || (saved && dueNow) ? (
          <button type="button" onClick={() => onReview(entry)} className="hit44 min-h-10 rounded-pill bg-selected px-4 text-[13.5px] text-inverse transition-[scale] duration-200 ease-standard active:scale-[.97]">
            Review
          </button>
        ) : null}
      </div>
      {asking && !saved ? (
        <>
          <AimPicker suggested={entry.concerns} value={aims} onChange={pick} label="Your reason" />
          {dry && fresh ? <LevelPicker label="How does your skin feel now?" value={level} onChange={setLevel} /> : null}
          {aims.length ? (
            <button type="button" disabled={saving} onClick={() => void save()} className="hit44 min-h-10 self-start rounded-pill bg-selected px-4 text-[13.5px] text-inverse disabled:opacity-60">
              {saving ? 'Saving…' : 'Save'}
            </button>
          ) : null}
        </>
      ) : null}
      <button type="button" onClick={saved ? () => setHidden(true) : notNow} disabled={saving} aria-label={saved ? 'Close' : 'Not now'} title={saved ? 'Close' : 'Not now: hides this for a few days'} className="hit44 absolute top-1.5 right-1.5 grid size-8 place-items-center rounded-full text-ink-2 hover:bg-ink/5">
        <X size={16} strokeWidth={1.6} aria-hidden />
      </button>
      {error ? (
        <p role="alert" className="m-0 text-[13px] text-avoid">
          {error}
        </p>
      ) : null}
    </section>
  )
}
