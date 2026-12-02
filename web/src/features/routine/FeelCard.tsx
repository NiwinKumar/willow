import { useId, useState, type Ref } from 'react'

import { Chip } from '../../components/ui/Chip'
import type { FeelTag, FeelVerdict, RoutineEntry } from '../../data/types'
import type { Outcome } from '../../lib/outcome'
import { MAX_TAGS, NOTE_MAX, NOTE_TAG_LABEL, PRIVACY_LINE, TAGS, VERDICTS, feelVsReadings, orderTags, saidLine, toggleTag } from './feel'
import { failureText, useRoutineWrites } from './writes'

const FAIL = "Couldn't save how it feels. Nothing changed; try again."

/** The three verdicts as one-tap pills (aria-pressed), 44px tall, wrapping on a phone. */
function VerdictButtons({ value, disabled, onPick, label }: { value: FeelVerdict | null; disabled?: boolean; onPick: (v: FeelVerdict) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {VERDICTS.map((v) => {
        const on = v.id === value
        const tone = on ? 'bg-selected text-inverse' : 'bg-surface text-ink shadow-[inset_0_0_0_1px_var(--line-strong)] hover:bg-ink/5'
        return (
          <button key={v.id} type="button" aria-pressed={on} disabled={disabled} onClick={() => !on && onPick(v.id)} className={`min-h-11 rounded-pill px-4 text-[14px] transition-[background,scale] duration-200 active:scale-[.97] disabled:opacity-60 ${tone}`}>
            {v.label}
          </button>
        )
      })}
    </div>
  )
}

/**
 * "How does it feel?" in the product sheet: the person's own verdict, then up to four look-and-feel tags,
 * saved on tap. Self-reported, so it sits next to the readings and is never shown as a score. `outcome`
 * (the readings since start) adds one line setting the two side by side, never as cause.
 */
export function FeelCard({ entry, outcome, ref }: { entry: RoutineEntry; outcome: Outcome | null; ref?: Ref<HTMLElement> }) {
  const writes = useRoutineWrites()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const headingId = useId()
  const feel = entry.feel ?? null
  const tags = feel?.tags ?? []
  const full = tags.length >= MAX_TAGS

  const save = async (verdict: FeelVerdict, next: FeelTag[]) => {
    setSaving(true)
    setError(null)
    try {
      await writes.setFeel(entry, verdict, orderTags(next))
    } catch (e) {
      setError(failureText(e, FAIL))
    } finally {
      setSaving(false)
    }
  }
  const compare = feel && outcome ? feelVsReadings(feel.verdict, outcome.kind) : null

  return (
    <section ref={ref} aria-labelledby={headingId} aria-busy={saving || undefined} className="card flex scroll-mt-4 flex-col gap-3 bg-sunken px-5 py-4">
      <div className="flex flex-col gap-0.5">
        <h4 id={headingId} className="text-[17px] font-normal">
          How does it feel?
        </h4>
        <span className="text-[13px] text-ink-2">Your own view, kept next to your readings, never mixed into them.</span>
      </div>
      <VerdictButtons label="How it’s going for you" value={feel?.verdict ?? null} disabled={saving} onPick={(v) => void save(v, tags)} />
      {feel ? (
        <div className="flex flex-col gap-2" style={{ animation: 'wRise .35s both' }}>
          <span id={`${headingId}-tags`} className="text-[13px] text-ink-2">
            How it looks and feels · pick up to {MAX_TAGS}
          </span>
          <div role="group" aria-labelledby={`${headingId}-tags`} className="flex flex-wrap gap-1.5">
            {TAGS.map((t) => {
              const on = tags.includes(t.id)
              return (
                <Chip key={t.id} selected={on} disabled={saving || (full && !on)} onToggle={() => void save(feel.verdict, toggleTag(tags, t.id))} className="hit44 disabled:opacity-45">
                  {t.label}
                </Chip>
              )
            })}
          </div>
        </div>
      ) : null}
      {feel ? (
        <p className="text-[14px] leading-[1.45]" aria-live="polite">
          {saving ? 'Saving…' : saidLine(feel)}
        </p>
      ) : null}
      {compare ? <p className="text-[13px] leading-[1.5] text-ink-2">{compare}</p> : null}
      {error ? (
        <p role="alert" className="text-[13px] text-avoid">
          {error}
        </p>
      ) : null}
      {/* keyed on the saved note: a new saved note (or another product) starts the field from it */}
      <NoteField key={`${entry.id}:${entry.note?.at ?? ''}`} entry={entry} />
      <p className="text-[12px] leading-[1.45] text-ink-2">{PRIVACY_LINE}</p>
    </section>
  )
}

/**
 * An optional one-line note in the person's own words. Saved on Enter or blur; the api asks Gemini to read it
 * into tags from a fixed list (stinging, dryness...), shown as small chips. No tags when none were read.
 */
function NoteField({ entry }: { entry: RoutineEntry }) {
  const writes = useRoutineWrites()
  const saved = entry.note?.text ?? ''
  const [text, setText] = useState(saved)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const id = useId()
  const save = async () => {
    if (text.trim() === saved || saving) return
    setSaving(true)
    setError(null)
    try {
      await writes.setNote(entry, text)
    } catch (e) {
      setError(failureText(e, "Couldn't save the note. Nothing changed; try again."))
    } finally {
      setSaving(false)
    }
  }
  const tags = entry.note?.tags ?? []
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] text-ink-2">
        A note in your own words · optional
      </label>
      <input
        id={id}
        type="text"
        value={text}
        maxLength={NOTE_MAX}
        placeholder="e.g. tingles a little, smells nice"
        disabled={saving}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void save()
        }}
        className="h-11 rounded-pill bg-surface px-4 text-[16px] text-ink shadow-[inset_0_0_0_1px_var(--line-strong)] outline-none disabled:opacity-60"
      />
      {saving ? (
        <span className="text-[12px] text-ink-2" aria-live="polite">
          Saving…
        </span>
      ) : tags.length ? (
        <ul aria-label="Read from your note" className="m-0 flex list-none flex-wrap gap-1.5 p-0" style={{ animation: 'wRise .35s both' }}>
          {tags.map((t) => (
            <li key={t} className="rounded-pill bg-surface px-2.5 py-0.5 text-[12px] text-ink-2 shadow-[inset_0_0_0_1px_var(--line)]">
              {NOTE_TAG_LABEL[t]}
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="text-[13px] text-avoid">
          {error}
        </p>
      ) : null}
    </div>
  )
}
