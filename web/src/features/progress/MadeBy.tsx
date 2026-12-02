/**
 * "How this result was made": a small provenance strip under the day's Insights, for the place picked.
 *
 * UX decision: it tells the person (and a judge) in four steps that code measured every number from their photos,
 * Gemini only put them into words, and code then checked every number Gemini wrote. The fence around Gemini is shown
 * as the feature, with this check-in's own figures, not a claim. It is deliberately small (one row, quiet type, no
 * card chrome): the readings and insights are the content; this is the footnote that says where they came from.
 * When the words were written by the code template (or it is a baseline), it says "Written by code" and drops the
 * Gemini wording; with no explanation it shows only the photos and the measuring. A missing figure is left out.
 */
import { Link } from 'react-router-dom'

import type { Session } from '../../data/types'
import { madeBy } from './madeByCounts'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

type Step = { label: string; figure: string | null; note: string }

export function MadeBy({ session, readings }: { session: Session; /** readings shown as tiles for this place */ readings: number }) {
  const { photos, words } = madeBy(session, readings)
  const steps: Step[] = [
    { label: 'Your photos', figure: photos === null ? null : plural(photos, 'photo'), note: 'used for this result' },
    { label: 'Measured by code', figure: plural(readings, 'reading'), note: 'classical computer vision, no AI' },
  ]
  if (words?.by === 'gemini') {
    steps.push({ label: 'Explained by Gemini', figure: words.notes === null ? null : plural(words.notes, 'note'), note: 'Gemini never produces a number.' })
    steps.push({ label: 'Checked by code', figure: words.numbers === null ? null : words.numbers ? `${plural(words.numbers, 'number')} quoted` : 'No numbers quoted', note: 'each matched to a measurement' })
  } else if (words) {
    steps.push({ label: 'Written by code', figure: words.notes === null ? null : plural(words.notes, 'note'), note: 'a fixed template, no AI' })
    if (words.numbers !== null) steps.push({ label: 'Numbers from code', figure: words.numbers ? `${plural(words.numbers, 'number')} quoted` : 'No numbers quoted', note: 'copied from the readings' })
  }
  return (
    <div className="@container animate-[wRise_.5s_both] rounded-[22px] bg-surface px-4 py-3 squircle">
      <div className="flex flex-col gap-2 @min-[720px]:flex-row @min-[720px]:items-center @min-[720px]:gap-4">
        <ol aria-label="How this result was made" className={`m-0 grid min-w-0 flex-1 list-none grid-cols-2 gap-x-3 gap-y-2.5 p-0 ${steps.length === 4 ? '@min-[560px]:grid-cols-4' : steps.length === 3 ? '@min-[560px]:grid-cols-3' : ''}`}>
          {steps.map((st, i) => (
            <li key={st.label} className="flex min-w-0 gap-1.5">
              {/* the flow from step to step; the list's order carries it for screen readers */}
              {i ? (
                <span aria-hidden className="text-[12px] leading-[1.35] text-ink-2">
                  →
                </span>
              ) : null}
              <span className="flex min-w-0 flex-col">
                <span className="text-[12.5px] leading-[1.35] text-ink">{st.label}</span>
                {st.figure ? <span className="font-mono text-[12px] leading-[1.35] text-ink tnum">{st.figure}</span> : null}
                <span className="text-[11.5px] leading-[1.35] text-ink-2">{st.note}</span>
              </span>
            </li>
          ))}
        </ol>
        <Link to="/evidence" className="shrink-0 self-start text-[12.5px] text-ink-2 underline underline-offset-4 hover:text-ink @min-[720px]:self-center">
          How we check Gemini
        </Link>
      </div>
    </div>
  )
}
