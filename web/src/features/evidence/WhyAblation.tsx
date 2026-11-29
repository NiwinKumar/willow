import raw from '../../data/evidence.json'
import { REPO_BLOB } from './data'
import { Ext, Section, tile } from './parts'

/** One proposer's scores (api/evals/why_ablation.py summary). */
type Arm = { planted: number; recall: number; recall_uncorrected: number; truth_proposed: number; null: number; null_any_false_fits: number; null_any_false_fits_uncorrected: number; any_false_fits_planted: number; rank_1: number; mean_rank: number | null; tests_per_request: number }
/** `why` in web/src/data/evidence.json, written by api/scripts/evidence_export.py from the latest why-ablation result. */
type Why = { source: string; generated_at: string; timelines: number; model: string | null; rule: Arm; gemini?: Arm; gemini_only_found?: number; rule_only_found?: number; gemini_only_proposed?: number; rule_only_proposed?: number; gemini_fell_back?: number }

const why = (raw as { why?: Why }).why
const pct = (x: number) => `${Math.round(x * 100)}%`

/**
 * "Gemini proposes, statistics decide": planted-cause timelines explained twice, by the fixed rule and by Gemini, through
 * the same tests and the same Holm correction. Every number is read from the result file; the verdict line follows them.
 */
export function WhyAblation() {
  if (!why?.gemini) return null
  const { rule, gemini: g } = why
  const rows: [string, (a: Arm) => string][] = [
    ['Planted cause among the proposals', (a) => pct(a.truth_proposed)],
    ['Planted cause found ("fits")', (a) => pct(a.recall)],
    ['Found, without the correction', (a) => pct(a.recall_uncorrected)],
    ['Found and ranked first', (a) => `${a.rank_1} of ${a.planted}`],
    ['Any false "fits", nothing planted', (a) => pct(a.null_any_false_fits)],
    ['Same, without the correction', (a) => pct(a.null_any_false_fits_uncorrected)],
    ['Tests per question', (a) => a.tests_per_request.toFixed(1)],
  ]
  const gain = Math.round((g.recall - rule.recall) * 100)
  const verdict =
    gain > 0
      ? `Gemini finds the planted cause in ${gain} more of every 100 planted timelines than the rule, under the same false-alarm control. The correction's price is recall on short series.`
      : gain < 0
        ? `Here the rule finds the planted cause more often than Gemini (${-gain} in 100); Gemini does not earn its place on recall.`
        : 'Here Gemini finds the planted cause no more often than the rule: it adds nothing measurable on recall.'
  return (
    <Section id="why" title="Gemini proposes, statistics decide" lead={`What Gemini adds to "Why did it change?", measured on ${why.timelines} simulated timelines, each with one planted cause or none. Both proposers go through the same tests, corrected together (Holm) so more proposals mean a stricter bar.`}>
      <div className={`${tile} overflow-x-auto`}>
        <table className="w-full border-collapse text-left text-[13.5px]">
          <thead>
            <tr className="text-ink-2">
              <th className="py-1.5 pr-3 font-normal">{why.rule.planted} planted, {why.rule.null} with nothing</th>
              <th className="py-1.5 pr-3 font-normal">Rule</th>
              <th className="py-1.5 font-normal">Gemini</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, f]) => (
              <tr key={label} className="border-t border-ink/10">
                <td className="py-1.5 pr-3">{label}</td>
                <td className="py-1.5 pr-3 tabular-nums">{f(rule)}</td>
                <td className="py-1.5 tabular-nums">{f(g)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="m-0 text-[15px] leading-[1.5]">{verdict}</p>
      <p className="m-0 text-[13px] leading-[1.5] text-ink-2">
        Found by Gemini only: {why.gemini_only_found ?? 0}; by the rule only: {why.rule_only_found ?? 0}. Simulated people with noise from the real retest, not real users. Model {why.model}.{' '}
        <Ext href={`${REPO_BLOB}${why.source}`}>The result file</Ext>
      </p>
    </Section>
  )
}
