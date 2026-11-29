/**
 * One vocabulary: the words Willow uses for the same thing on every screen, and the synonyms it never uses in
 * user-facing copy. Pure (no React), so `npm test` reads it (tests/glossary.test.ts scans web/src for the banned
 * ones). The api keeps the same table in api/app/glossary.py: change both together.
 *
 * Where a term is allowed to differ: the Evidence and Research pages, the Method page and docs name the statistics
 * ("noise band", MDC95, "synthetic cohort") because their readers came for the method. Everything a shopper reads
 * says the plain word.
 */

/**
 * One number format. Measurements: lib/metrics.ts fmtValue (decimals follow the normal range, a true minus).
 * Counts over 999: lib/format.ts fmtInt (1,692). Rates: whole percents (Proof's `pct`), except a click-through rate,
 * one decimal. A difference of two rates: points, never % ("+17 pts"; Proof's `pts`). Sizes: lib/upload.ts formatBytes.
 */

/** The canonical user-facing terms. */
export const CANON = {
  /** The spread a person's own photos show; a change beyond it counts. Never "noise band" in user copy. */
  normalRange: 'normal range',
  changed: 'changed beyond your normal range',
  same: 'within your normal range',
  /** One session of photos. */
  checkIn: 'check-in',
  /** The first check-in later ones are compared with. Never "starting point". */
  baseline: 'baseline',
  routine: 'routine',
  /** Proof tiers, strongest first. */
  tiers: ['Proven', 'Promising', 'No clear effect'],
  /** People and data that were generated. Never "synthetic" / "fake" / "made-up" outside Evidence. */
  simulated: 'simulated',
} as const

export type Banned = { pattern: RegExp; use: string; stringsOnly?: boolean }

/** Synonyms that must not appear in user-facing strings, each with the word to use instead. */
export const BANNED: Banned[] = [
  { pattern: /\bnoise[- ](?:bands?|thresholds?|floor)\b/i, use: CANON.normalRange },
  { pattern: /\berror bars?\b/i, use: CANON.normalRange },
  { pattern: /\b(?:usual|typical)(?: photo-to-photo)? (?:range|variation)\b/i, use: CANON.normalRange },
  { pattern: /\bnormal(?: photo-to-photo)? variation\b|\bnormal photo-to-photo range\b|\bphoto-to-photo (?:range|variation)\b/i, use: CANON.normalRange },
  { pattern: /\b(?:your own|photo) noise\b/i, use: CANON.normalRange },
  { pattern: /\bsynthetic (?:cohort|people|persons?|users?|data|rows?|shoppers)\b|\b(?:made-up|fake) (?:people|users|data|cohort)\b|\bdemo data\b/i, use: CANON.simulated },
  { pattern: /\bstarting point\b/i, use: CANON.baseline },
  { pattern: /\bcheck-?ups?\b/i, use: CANON.checkIn },
  // "session" as a user-facing noun: only inside string literals / JSX text (variables, types and ids are code).
  { pattern: /\bsessions\b|(?<!\b(?:guest|workspace|voice|sign-in) )\bsession\b/i, use: CANON.checkIn, stringsOnly: true },
  { pattern: /\b(?:unproven|inconclusive)\b/i, use: 'No clear effect' },
]

/** Paths (under web/src) where the method's own names are allowed. */
export const ALLOWED_PATHS = [
  'features/evidence/',
  'features/retail/sections/Research.tsx',
  'features/retail/research.ts',
  'features/website/Method.tsx',
  'lib/glossary.ts',
]

/** The phrases (string literals and JSX text) of one line of source: what a person could read, for `stringsOnly` terms. */
export function literals(line: string): string {
  const out: string[] = []
  for (const m of line.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g))
    out.push((m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, 'x'))
  // JSX text: between > and <, but not generics or comparisons (those hold | ; = ( )).
  for (const m of line.matchAll(/>([^<>{}|;=()?,:][^<>{}|;=()?:]*[A-Za-z][^<>{}|;=()?:]*)</g)) out.push(m[1])
  // only phrases (a lone word is a key, a path or an import: 'session', '/v1/sessions')
  return out.filter((t) => /\S\s+\S/.test(t.trim())).join(' | ')
}

/** The banned synonyms in a string: [matched text, word to use]. `strings` is the readable part of a source
 *  line (see `literals`); copy that is already plain text passes only `text`. */
export function bannedIn(text: string, strings: string = text): [string, string][] {
  const out: [string, string][] = []
  for (const { pattern, use, stringsOnly } of BANNED) {
    const m = pattern.exec(stringsOnly ? strings : text)
    if (m) out.push([m[0], use])
  }
  return out
}
