/**
 * Presenter mode (finale jury round, Dec 4: 10 minutes of demo, then 2 of questions). The console at /present lists
 * every flow as a card in pitch order; each opens the real app already set up, and the presenter bar on every page
 * jumps back. Only the presenter's place and the timer live here (this browser only), never anything about a person.
 */

export type PresentCard = {
  id: string
  key: string
  title: string
  /** What to say while it is on screen: one line, the point a judge should leave with. */
  say: string
  /** What to point at on screen. */
  point: string
  to: string
  /** Opens in Mei's read-only demo journey (her data) instead of the presenter's guest account. */
  demo?: boolean
  /** Rubric line it earns most on (official 100-point rubric). */
  scores: string
}

const MEI_RESULT = '/progress/2026-10-11?session=s_20261011_8e0b0021'
const PROVEN = 'some-by-mi-aha-bha-pha-30-days-miracle-toner'

export const CARDS: PresentCard[] = [
  { id: 'onboard', key: '1', title: 'Onboarding', to: '/welcome', scores: 'Usability', say: 'Goals, places and skin type in under a minute; nothing medical is asked.', point: 'The goal chips and the "never changes a measurement" line under skin type.' },
  { id: 'checkin', key: '2', title: 'A real check-in', to: '/check-in?site=face_full&mode=uncalibrated&sample=mei_face_week1', scores: 'E2E on Google Cloud', say: 'Real upload, quality checks, colour correction, classical vision on Cloud Run, then Gemini explains. About 30 seconds: talk over it.', point: 'The five steps ticking: upload, quality, colour, measurement, explanation.' },
  { id: 'result', key: '3', title: 'Did it really change?', to: MEI_RESULT, demo: true, scores: 'Problem and impact', say: 'Every reading is judged against her own normal range: a change counts only when it is bigger than her photos vary.', point: 'Within normal range vs beyond it, then "What might explain it" and its trial.' },
  { id: 'journey', key: '4', title: 'Mei’s eight weeks', to: '/journey', scores: 'Cohesion', say: 'A simulated person measured by the live engine: a rough week, what improved, what did not.', point: 'The chapter where a reading moves beyond her range, and the one where it does not.' },
  { id: 'wisp', key: '5', title: 'Wisp, grounded', to: `/home?advisor=1&ask=${encodeURIComponent('Recommend one product for blemishes under $25')}`, scores: 'GenAI central', say: 'Gemini calls the catalog and the routine checker as tools and may only quote numbers they returned.', point: 'The steps it took under the answer: the tool calls and what came back.' },
  { id: 'voice', key: '6', title: 'Talk to Wisp', to: '/home?advisor=1', scores: 'GenAI innovation', say: 'Live voice on Gemini; every spoken word is checked as it is said.', point: 'Tap the mic and ask "Did my skin change?"' },
  { id: 'guard', key: '7', title: 'Try to make it lie', to: '/judge#guard-try', scores: 'GenAI innovation', say: 'Hand the judge the keyboard: any made-up number is stopped mid-sentence and Wisp corrects itself.', point: 'The red "Stopped and corrected" line. Let the judge type their own number.' },
  { id: 'routine', key: '8', title: 'Routine check', to: '/routine', scores: 'Usability', say: 'Rules find the clash, Gemini proposes the smallest fix, code checks the fix actually removes it.', point: 'The retinol + BHA clash and "Open the fix".' },
  { id: 'loop', key: '9', title: 'The retail loop, live', to: '/present/loop', scores: 'Theme', say: 'Only a Proven product can be promoted. The shopper adds it on the left; the campaign counts it on the right, against a randomised holdout.', point: 'Add to routine on the left, then the Added number on top.' },
  { id: 'proof', key: '0', title: 'Proof for retailers', to: '/retail', scores: 'Theme and impact', say: 'Retailers see which products produce a measured change against people with the same goals who do not use them.', point: 'The simulated-cohort note first, then what needs a decision.' },
  { id: 'claims', key: 'q', title: 'Claims Gemini may write', to: `/retail/products/${PROVEN}?claim=listing`, scores: 'GenAI central', say: 'Gemini drafts marketing claims; code rejects any number not in the evidence, superlatives and clinical words.', point: 'A draft, its "Checked" list and the Simulated cohort label.' },
  { id: 'discover', key: 'w', title: 'Discover', to: '/retail/discover', scores: 'GenAI innovation', say: 'Gemini proposes from 30% of customers; statistics confirm on the 70% it never saw. Fewer findings, fewer wrong ones.', point: 'The true / false line above the table.' },
  { id: 'brand', key: 'e', title: 'A brand’s journey', to: '/journey/brand', scores: 'Scalability', say: 'The same evidence, seen from the brand side: who to target, what to claim.', point: 'Let it play; skip ahead with the arrows.' },
  { id: 'evidence', key: 'r', title: 'How we know', to: '/evidence', scores: 'Technical merit', say: 'Every claim with how it was checked, failures included: 200 check-ins at once, 0 invented numbers.', point: 'The five lines at the top.' },
]

export const DEMO_MS = 10 * 60_000
export const QA_MS = 2 * 60_000

type State = { on: boolean; at: string | null; startedAt: number | null }
const KEY = 'willow.present'
export const PRESENT_EVENT = 'willow-present'

function read(): State {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? { on: false, at: null, startedAt: null, ...(JSON.parse(raw) as Partial<State>) } : { on: false, at: null, startedAt: null }
  } catch {
    return { on: false, at: null, startedAt: null }
  }
}

function write(s: State) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s))
  } catch {
    /* private window: the console still works, it just forgets the place on reload */
  }
  window.dispatchEvent(new Event(PRESENT_EVENT))
}

export const presenter = {
  state: read,
  on: () => write({ ...read(), on: true }),
  off: () => write({ on: false, at: null, startedAt: null }),
  at: (id: string) => write({ ...read(), on: true, at: id }),
  startTimer: () => write({ ...read(), on: true, startedAt: Date.now() }),
  resetTimer: () => write({ ...read(), startedAt: null }),
}

/** The card after (or before) the current one, wrapping at neither end. */
export function neighbour(at: string | null, step: 1 | -1): PresentCard | null {
  const i = CARDS.findIndex((c) => c.id === at)
  return CARDS[i < 0 ? (step === 1 ? 0 : -1) : i + step] ?? null
}

/** "7:42" left of the 10 minutes; past them, the question time ("Q&A 1:12"); then how far over. */
export function clock(startedAt: number | null, now: number): { text: string; tone: 'calm' | 'soon' | 'qa' | 'over' } | null {
  if (startedAt === null) return null
  const left = DEMO_MS - (now - startedAt)
  const mmss = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`
  if (left > 0) return { text: mmss(left), tone: left <= 2 * 60_000 ? 'soon' : 'calm' }
  const qa = QA_MS + left
  if (qa > 0) return { text: `Q&A ${mmss(qa)}`, tone: 'qa' }
  return { text: `+${mmss(-qa)}`, tone: 'over' }
}
