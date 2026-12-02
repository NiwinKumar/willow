import { evidence } from './data'
import { tile } from './parts'

/**
 * The page in five lines, before the detail (Dec 2 juror: the page is long, and the strongest results were buried).
 * Each line is read from evidence.json like the sections below it, and links to the section that shows the work; a
 * line whose data is missing is left out.
 */
type WhyArm = { recall: number; null_any_false_fits: number }
type Loose = {
  why?: { timelines: number; rule: WhyArm; gemini: WhyArm }
  instrument_retest?: { people: number; false_change_pct: number }
  scale?: { people: number; measured?: { line?: { succeeded: number; people: number } } }
}

const p = (x: number) => `${Math.round(x * 100)}%`

export function Summary() {
  const { evals } = evidence
  const { why, instrument_retest: retest, scale } = evidence as Loose
  const line = scale?.measured?.line
  const lines: [string, string][] = []
  if (evals) {
    const h = evals.headline
    lines.push(['checked', `Gemini explains, code measures. ${h.answers} answers checked, ${h.adversarial} of them attacks: ${h.invented_shown} invented numbers reached a person.`])
  }
  if (why)
    lines.push(['why', `“Why did it change?”: Gemini’s proposals found the planted cause in ${p(why.gemini.recall)} of simulated timelines, the plain rule in ${p(why.rule.recall)}, with ${p(why.gemini.null_any_false_fits)} false “fits” when nothing was planted.`])
  if (retest)
    lines.push(['retakes', `Real photos of ${retest.people} people across all ten Monk skin tones, with the retakes simulated (nothing about the skin changed): before the fix, ${retest.false_change_pct}% of readings were false alarms. The section shows what the fix changed and where it still fails.`])
  if (line) lines.push(['scale', `${line.people} people checking in at once: all ${line.succeeded} measured, in a queue, nothing dropped.`])
  lines.push(['simulated', 'Every retail number comes from a simulated cohort, and every screen and export says so.'])
  return (
    <ol aria-label="In five lines" className={`${tile} m-0 flex list-none flex-col gap-1.5 bg-white/80 p-4`}>
      {lines.map(([id, text]) => (
        <li key={id} className="text-[15px] leading-[1.45] text-[#2A2926]">
          <a href={`#${id}`} className="text-inherit no-underline hover:underline">
            {text}
          </a>
        </li>
      ))}
    </ol>
  )
}
