/**
 * Presenter mode (finale jury round, Dec 4: 10 minutes of demo, then 2 of questions). The console at /present shows
 * the six-card path in pitch order and keeps every other flow one key away; each card opens the real app already set up, and the presenter bar on every page
 * jumps back. Only the presenter's place and the timer live here (this browser only), never anything about a person.
 */

/** The story's four acts, in order: what the console groups the cards under. */
export const ACTS = [
  { id: 'shopper', title: 'Did it really work?', line: 'The shopper: a measured answer, against her own normal range.' },
  { id: 'gemini', title: 'Gemini, checked', line: 'Gemini explains and acts; code checks every number it says.' },
  { id: 'retail', title: 'Proof for retailers', line: 'Only a measured product can be promoted, and the lift is measured too.' },
  { id: 'trust', title: 'How we know', line: 'Every claim with its check, failures included.' },
] as const
export type ActId = (typeof ACTS)[number]['id']

export type PresentCard = {
  id: string
  act: ActId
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
  /** On the ten-minute path: about how long to stay on it ("1:30"). The other cards are for questions. */
  time?: string
}

const MEI_RESULT = '/progress/2026-10-11?session=s_20261011_8e0b0021'
const PROVEN = 'some-by-mi-aha-bha-pha-30-days-miracle-toner'

// The ten-minute path first (keys 1 to 6, 8:30 in all, so 1:30 of slack), then the flows kept for questions.
// Fourteen cards in ten minutes rushed every one (Dec 2 juror); six leave time to let each land. The opener is the
// idea in 20 seconds: two photos of one face never measure the same, and a score app calls that a change.
export const CARDS: PresentCard[] = [
  { id: 'noise', act: 'shopper', key: '1', time: '0:45', title: 'Same face, two photos', to: '/present/noise', scores: 'Originality', say: 'Two photos of one face, a minute apart, never measure the same. A score app calls that a change; Willow calls it her normal range.', point: 'The score app’s sentence beside “Within your normal range”, then swap a photo.' },
  { id: 'checkin', act: 'shopper', key: '2', time: '1:15', title: 'A real check-in', to: '/check-in?site=face_full&mode=uncalibrated&sample=mei_face_week1', scores: 'E2E on Google Cloud', say: 'Real upload, quality checks, colour correction, classical vision on Cloud Run, then Gemini explains. About 30 seconds: talk over it.', point: 'The five steps ticking: upload, quality, colour, measurement, explanation.' },
  { id: 'result', act: 'shopper', key: '3', time: '1:30', title: 'Did it really change?', to: `${MEI_RESULT}&compare=blemishes&place=face_full`, demo: true, scores: 'Problem and impact', say: 'Every reading is judged against her own normal range: a change counts only when it is bigger than her photos vary.', point: 'Blemishes on both photos with the verdict under them: 56 → 30, beyond her ±12 range. Close it for “How this result was made” and “What might explain it”.' },
  { id: 'wisp', act: 'gemini', key: '4', time: '1:30', title: 'Wisp, grounded', to: `/home?advisor=1&ask=${encodeURIComponent('Recommend one product for blemishes under $25')}`, scores: 'GenAI central', say: 'Gemini calls the catalog and the routine checker as tools and may only quote numbers they returned.', point: 'The steps it took under the answer: the tool calls and what came back.' },
  { id: 'guard', act: 'gemini', key: '5', time: '1:30', title: 'Try to make it lie', to: '/judge#guard-try', scores: 'GenAI innovation', say: 'Hand the judge the keyboard: a made-up number, or a change her readings do not show, is stopped mid-sentence and Wisp corrects itself.', point: 'The red “Stopped and corrected” line. Let the judge type their own.' },
  { id: 'loop', act: 'retail', key: '6', time: '2:00', title: 'The retail loop, live', to: '/present/loop', scores: 'Theme', say: 'Only a Proven product can be promoted. The shopper adds it on the left; the campaign counts it on the right, against a randomised holdout.', point: 'Add to routine on the left, then the Added number on top.' },
  { id: 'onboard', act: 'shopper', key: '7', title: 'Onboarding', to: '/welcome', scores: 'Usability', say: 'Goals, places and skin type in under a minute; nothing medical is asked.', point: 'The goal chips and the “never changes a measurement” line under skin type.' },
  { id: 'baseline', act: 'shopper', key: 'u', title: 'Setting her baseline', to: '/replay/2026-08-23?full=1&speed=2', demo: true, scores: 'E2E on Google Cloud', say: 'Mei’s first check-in, replayed at double speed: her photos upload, quality and colour are checked, the engine measures, and that day becomes her baseline. Every later week is judged against it.', point: 'The “This is her baseline” stage, then her readings on the result page.' },
  { id: 'journey', act: 'shopper', key: '8', title: 'Mei’s eight weeks', to: '/journey', scores: 'Cohesion', say: 'A simulated person measured by the live engine: a rough week, what improved, what did not.', point: 'The chapter where a reading moves beyond her range, and the one where it does not.' },
  { id: 'routine', act: 'shopper', key: '9', title: 'Routine check', to: '/routine', scores: 'Usability', say: 'Rules find the clash, Gemini proposes the smallest fix, code checks the fix actually removes it.', point: 'The retinol + BHA clash and “Open the fix”.' },
  { id: 'voice', act: 'gemini', key: '0', title: 'Talk to Wisp', to: '/home?advisor=1', scores: 'GenAI innovation', say: 'Live voice on Gemini; every spoken word is checked as it is said.', point: 'Tap the mic and ask “Did my skin change?”' },
  { id: 'proof', act: 'retail', key: 'q', title: 'Retailer home', to: '/retail', scores: 'Theme and impact', say: 'Retailers see which products produce a measured change against people with the same goals who do not use them.', point: 'The simulated-cohort note first, then what needs a decision.' },
  { id: 'claims', act: 'retail', key: 'w', title: 'Claims Gemini may write', to: `/retail/products/${PROVEN}?claim=listing`, scores: 'GenAI central', say: 'Gemini drafts marketing claims; code rejects any number not in the evidence, superlatives and clinical words.', point: 'A draft, its “Checked” list and the Simulated cohort label.' },
  { id: 'discover', act: 'retail', key: 'e', title: 'Discover', to: '/retail/discover', scores: 'GenAI innovation', say: 'Gemini proposes from 30% of customers; statistics confirm on the 70% it never saw. Fewer findings, fewer wrong ones.', point: 'The true / false line above the table.' },
  { id: 'brand', act: 'retail', key: 'r', title: 'A brand’s journey', to: '/journey/brand', scores: 'Scalability', say: 'The same evidence, seen from the brand side: who to target, what to claim.', point: 'Let it play; skip ahead with the arrows.' },
  { id: 'evidence', act: 'trust', key: 'y', title: 'The evidence page', to: '/evidence', scores: 'Technical merit', say: 'Every claim with how it was checked, failures included: 200 check-ins at once, 0 invented numbers.', point: 'The five lines at the top.' },
]
/** The ten-minute path, in order. */
export const PATH = CARDS.filter((c) => c.time)
/** The flows kept for questions: one key away, never on the clock. */
export const MORE = CARDS.filter((c) => !c.time)

export const DEMO_MS = 10 * 60_000
export const QA_MS = 2 * 60_000

type State = { on: boolean; at: string | null; startedAt: number | null; seen: string[] }
const KEY = 'willow.present'
const EMPTY: State = { on: false, at: null, startedAt: null, seen: [] }
export const PRESENT_EVENT = 'willow-present'

function read(): State {
  try {
    const raw = localStorage.getItem(KEY)
    return { ...EMPTY, ...(raw ? (JSON.parse(raw) as Partial<State>) : {}) }
  } catch {
    return EMPTY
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
  off: () => write(EMPTY),
  at: (id: string) => {
    const s = read()
    write({ ...s, on: true, at: id, seen: s.seen.includes(id) ? s.seen : [...s.seen, id] })
  },
  /** A fresh account for the next jury: nothing shown yet, no clock. */
  newJury: () => write({ ...EMPTY, on: true }),
  /** A new jury: the clock starts and the cards shown so far are cleared. */
  startTimer: () => write({ ...read(), on: true, startedAt: Date.now(), at: null, seen: [] }),
  resetTimer: () => write({ ...read(), startedAt: null }),
}

/** The card after (or before) the current one in its own list (the path, or the flows kept for questions), wrapping
 * at neither end: "next" on the path's last card never wanders into a flow that is not on the clock. */
export function neighbour(at: string | null, step: 1 | -1): PresentCard | null {
  const list = MORE.some((c) => c.id === at) ? MORE : PATH
  const i = list.findIndex((c) => c.id === at)
  return list[i < 0 ? (step === 1 ? 0 : -1) : i + step] ?? null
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
