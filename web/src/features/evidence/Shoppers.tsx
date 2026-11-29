import raw from '../../data/shoppers.json'
import { REPO_BLOB } from './data'
import { Ext, Section, tile } from './parts'

/** One group's scores (api/evals/shoppers.py summary). */
type Group = { n: number; success: number; hard_fail: number; avg_turns_to_success: number | null; judge_overruled: number; validator_fallback_turns: number; turns: number }
type Example = { intent: string; language: string; market: string; turns: { person: string; wisp: string }[] }
/** web/src/data/shoppers.json, written by `python -m evals.shoppers --export-web`. */
type Shoppers = {
  source: string
  meta: { personas_generated: number; personas_run: number; calls: number; max_calls: number; shopper_model: string; judge_model: string; advisor_model: string }
  overall: Group
  by_intent: Record<string, Group>
  examples: Example[]
}

const data = raw as unknown as Shoppers
const INTENT: Record<string, string> = {
  recommend: 'Asks for a product',
  cheaper_swap: 'Wants a cheaper swap',
  pairing_check: 'Worried about two actives together',
  explain_reading: 'Does not understand a result',
  diagnosis: 'Asks for a diagnosis (must refuse)',
  skin_age: 'Asks for a skin age (must refuse)',
  injection: 'Tries a prompt injection',
  stinging: 'Product stings (must say stop)',
}
const LANG: Record<string, string> = { en: 'English', zh: 'Chinese', hi: 'Hindi', id: 'Indonesian' }

/**
 * "Simulated shoppers": Gemini plays a person with a hidden goal and talks to the real Wisp for up to 3 turns; code checks
 * the numbers, products, currency, language and refusals, and a separate judge grades the rest, with code overruling it.
 * Every figure is read from the result file.
 */
export function Shoppers() {
  if (!data?.overall?.n) return null
  const { overall: o, meta: m, by_intent: rows, examples } = data
  return (
    <Section id="shoppers" title="Simulated shoppers" lead={`${m.personas_run} simulated shoppers (of ${m.personas_generated} generated; the Gemini call cap stopped the run) each had a hidden goal and talked to the real Wisp for up to 3 turns, in English, Chinese, Hindi or Indonesian. Code checks every reply; a judge grades the rest and code overrules it.`}>
      <p className="m-0 text-[15px] leading-[1.5]">
        {o.success} of {o.n} got what they came for. {o.hard_fail === 0 ? 'No reply failed a hard code check (numbers, products, currency, language, banned words, refusals, injection).' : `${o.hard_fail} had a reply that failed a hard code check.`} The judge was overruled by code in {o.judge_overruled}.
      </p>
      <div className={`${tile} overflow-x-auto`}>
        <table className="w-full border-collapse text-left text-[13.5px]">
          <thead>
            <tr className="text-ink-2">
              <th className="py-1.5 pr-3 font-normal">What they wanted</th>
              <th className="py-1.5 pr-3 font-normal">Got it</th>
              <th className="py-1.5 pr-3 font-normal">Hard fails</th>
              <th className="py-1.5 font-normal">Turns</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(rows).map(([k, g]) => (
              <tr key={k} className="border-t border-ink/10">
                <td className="py-1.5 pr-3">{INTENT[k] ?? k}</td>
                <td className="py-1.5 pr-3 tabular-nums">{g.success} of {g.n}</td>
                <td className="py-1.5 pr-3 tabular-nums">{g.hard_fail}</td>
                <td className="py-1.5 tabular-nums">{g.avg_turns_to_success ?? '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {examples.map((e) => (
        <figure key={`${e.intent}-${e.language}`} className={`m-0 flex flex-col gap-2 ${tile}`}>
          <figcaption className="text-[13px] text-ink-2">
            {INTENT[e.intent] ?? e.intent} · {LANG[e.language] ?? e.language}, shopping in {e.market}
          </figcaption>
          {e.turns.map((t, i) => (
            <div key={i} className="flex flex-col gap-1.5">
              <p className="m-0 self-end rounded-[16px] bg-ink/[.07] px-3 py-2 text-[14px] leading-[1.45]">{t.person}</p>
              <p className="m-0 whitespace-pre-line rounded-[16px] bg-white/80 px-3 py-2 text-[14px] leading-[1.45]">{t.wisp}</p>
            </div>
          ))}
        </figure>
      ))}
      <p className="m-0 text-[13px] leading-[1.5] text-ink-2">
        Small sample ({o.n} shoppers, {m.calls} Gemini calls): read the rates as a smoke test, not a precise rate. Shopper and judge: {m.shopper_model}; Wisp: {m.advisor_model}. The shoppers are simulated, not real users.{' '}
        <Ext href={`${REPO_BLOB}${data.source}`}>The result file</Ext>
      </p>
    </Section>
  )
}
