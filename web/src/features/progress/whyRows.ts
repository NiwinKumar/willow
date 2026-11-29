import type { WhyChanged } from '../../lib/api'

type Tested = NonNullable<WhyChanged['tested']>[number]

/** Supported: the ember ◆; passed alone but not once corrected: a half ring; no link: a ring; not enough data: dotted. */
const GLYPH: Record<Tested['outcome'], string> = { supported: '◆', not_significant: '◐', no_link: '○', not_enough_data: '◌' }

/**
 * The tested explanations that did not pass, in the api's order (a product this reading improved after first, then
 * the closest calls), each with its glyph; the supported ones are listed above them in full. Pure, for `npm test`.
 */
export function otherTested(why: WhyChanged): { text: string; glyph: string; strong: boolean }[] {
  return (why.tested ?? []).filter((t) => t.outcome !== 'supported').map((t) => ({ text: t.text, glyph: t.improved_since ? '◆' : GLYPH[t.outcome], strong: t.improved_since }))
}
