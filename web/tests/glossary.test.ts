import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { ALLOWED_PATHS, bannedIn, literals } from '../src/lib/glossary.ts'

const SRC = new URL('../src/', import.meta.url).pathname

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) yield* files(p)
    else if (/\.tsx?$/.test(name)) yield p
  }
}

/** A line's code and strings, without comments (a `// glossary-ok` line is skipped). */
function visible(line: string): string {
  const t = line.trim()
  if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || line.includes('glossary-ok')) return ''
  return line.replace(/\/\*.*?\*\//g, '').replace(/var\(--[\w-]+\)/g, '').replace(/\s\/\/\s.*$/, '')
}

test('user-facing copy uses the glossary words, not their banned synonyms', () => {
  const found: string[] = []
  for (const file of files(SRC)) {
    const rel = relative(SRC, file)
    if (ALLOWED_PATHS.some((p) => rel.startsWith(p))) continue
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        for (const [said, use] of bannedIn(visible(line), literals(visible(line)))) found.push(`${rel}:${i + 1}  "${said}" -> "${use}"`)
      })
  }
  assert.deepEqual(found, [], `banned words in user copy:\n${found.join('\n')}`)
})

test('the scanner catches each banned synonym and leaves the canonical words alone', () => {
  for (const bad of ['noise band', 'Noise bands', 'the usual range', 'typical variation', 'photo-to-photo range', 'error bars', 'synthetic cohort', 'your starting point', 'beyond photo noise', 'Your first session is complete', 'sessions'])
    assert.ok(bannedIn(bad).length > 0, bad)
  for (const ok of ['your normal range', 'within your normal range', 'check-in', 'baseline', 'simulated people', 'No clear effect', 'has_noise_band', 'sessionStorage', 'session_id'])
    assert.deepEqual(bannedIn(ok), [], ok)
})

test('"session" is caught in strings and JSX text, not in code', () => {
  const src = (line: string) => bannedIn(line, literals(line)).length
  assert.equal(src("const t = 'Your first session is complete'"), 1)
  assert.equal(src('<p>Your sessions are saved</p>'), 1)
  assert.equal(src('const n = sessions.length'), 0)
  assert.equal(src('sessions: Session[]'), 0)
  assert.equal(src("sessionStorage.getItem('willow')"), 0)
})
