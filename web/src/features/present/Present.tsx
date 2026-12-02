import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { api } from '../../lib/api'
import { CARDS, clock, PRESENT_EVENT, presenter, type PresentCard } from '../../lib/presenter'
import { useAuth } from '../../lib/useAuth'
import { serviceChips, useDemoStatus } from '../../lib/useDemoStatus'
import { FreshJudge, useSponsoredCheck } from './fresh'
import { openCard } from './open'

/**
 * /present: the presenter console for the finale's jury round (10 minutes, then 2 of questions). One card per flow
 * in pitch order, each with the line to say and what to point at; a card opens the real app already set up, and the
 * presenter bar brings you back. "Check before the jury" warms every page and service so no jump waits on a cold
 * start, and says what is not ready in plain words. Not linked from the website: the presenter opens it.
 */

// Every page a card opens, loaded once here so no jump waits for its code (the same chunks App.tsx loads lazily).
const PAGES = [
  () => import('../home/Home'),
  () => import('../progress/Progress'),
  () => import('../routine/Routine'),
  () => import('../website/Welcome'),
  () => import('../website/Judge'),
  () => import('../journey/Journey'),
  () => import('../journey/BrandJourney'),
  () => import('../retail/Retail'),
  () => import('../evidence/Evidence'),
  () => import('../../components/shell/AppShell'),
]

type Check = { id: string; label: string; state: 'idle' | 'running' | 'ok' | 'warn' | 'fail'; note: string }
const MEI_SESSION = 's_20261011_8e0b0021'

async function timed<T>(f: () => Promise<T>): Promise<[T, number]> {
  const t = performance.now()
  const v = await f()
  return [v, Math.round(performance.now() - t)]
}

async function micState(): Promise<'granted' | 'prompt' | 'denied' | 'unknown'> {
  try {
    const p = await navigator.permissions.query({ name: 'microphone' as PermissionName })
    return p.state
  } catch {
    return 'unknown'
  }
}

export default function Present() {
  const navigate = useNavigate()
  const auth = useAuth()
  const { status, gaveUp } = useDemoStatus()
  const sponsored = useSponsoredCheck()
  const [s, setS] = useState(presenter.state)
  const [now, setNow] = useState(() => Date.now())
  const [checks, setChecks] = useState<Check[]>([])
  const running = useRef(false)

  useEffect(() => {
    document.title = 'Presenter console · Willow'
    presenter.on()
    const sync = () => setS(presenter.state())
    window.addEventListener(PRESENT_EVENT, sync)
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => {
      window.removeEventListener(PRESENT_EVENT, sync)
      window.clearInterval(t)
    }
  }, [])

  // keys: a card's key opens it; t starts or resets the timer
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (e.metaKey || e.ctrlKey || e.altKey || (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
      const card = CARDS.find((c) => c.key === e.key.toLowerCase())
      if (card) openCard(card, navigate)
      else if (e.key === 't') (presenter.state().startedAt === null ? presenter.startTimer : presenter.resetTimer)()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate])

  const set = (id: string, patch: Partial<Check>) => setChecks((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c)))

  const runCheck = async () => {
    if (running.current) return
    running.current = true
    const list: Check[] = [
      { id: 'guest', label: 'Guest account and its routine', state: 'running', note: '' },
      { id: 'network', label: 'Network to the api', state: 'running', note: '' },
      { id: 'pages', label: 'Every page’s code loaded', state: 'running', note: '' },
      { id: 'data', label: 'Mei, the trial plan and Proof warmed', state: 'running', note: '' },
      { id: 'sponsored', label: 'Sponsored card will show (card 9)', state: 'running', note: '' },
      { id: 'mic', label: 'Microphone allowed (card 6)', state: 'running', note: '' },
    ]
    setChecks(list)
    const guest = (async () => {
      await auth.continueAsGuest()
      const t = await auth.getIdToken()
      if (!t) throw new Error('no account')
      const [r, ms] = await timed(() => api.judgeSetup(t))
      set('guest', { state: 'ok', note: `ready in ${(ms / 1000).toFixed(1)} s${r.routine_added ? `, ${r.routine_added} products added` : ''}` })
    })().catch(() => set('guest', { state: 'fail', note: 'Could not set up. Reload the console; if it repeats, use the backup video.' }))
    const network = timed(() => api.health())
      .then(([, ms]) => set('network', { state: ms < 800 ? 'ok' : 'warn', note: `${ms} ms round trip${ms >= 800 ? ': slow; try the phone hotspot' : ''}` }))
      .catch(() => set('network', { state: 'fail', note: 'The api did not answer: check the Wi-Fi or switch to the hotspot.' }))
    const pages = timed(() => Promise.all(PAGES.map((p) => p())))
      .then(([, ms]) => set('pages', { state: 'ok', note: `${PAGES.length} pages in ${(ms / 1000).toFixed(1)} s` }))
      .catch(() => set('pages', { state: 'fail', note: 'Some page code did not load: reload the console.' }))
    const data = timed(() =>
      Promise.all([api.demoJourney(), api.demoTrialPlan(MEI_SESSION, 'blemishes'), api.retailerInsights({ cohort: 'mixed', range: 'all' })]),
    )
      .then(([, ms]) => set('data', { state: ms < 6000 ? 'ok' : 'warn', note: `${(ms / 1000).toFixed(1)} s${ms >= 6000 ? ': slow; run the check again' : ''}` }))
      .catch(() => set('data', { state: 'warn', note: 'One of them did not answer yet; run the check again in a minute.' }))
    const mic = micState().then((m) =>
      set('mic', m === 'granted' ? { state: 'ok', note: 'allowed' } : m === 'denied' ? { state: 'fail', note: 'Blocked: allow it in the browser’s site settings.' } : { state: 'warn', note: 'Not asked yet: press "Allow microphone" so no prompt appears mid-demo.' }),
    )
    await guest
    const sp = sponsored
      .check()
      .then((ok) => set('sponsored', ok ? { state: 'ok', note: 'shows for this account' } : { state: 'warn', note: 'Not for this account: press "Fresh judge".' }))
      .catch(() => set('sponsored', { state: 'warn', note: 'Could not check: press "Fresh judge".' }))
    await Promise.all([network, pages, data, mic, sp])
    running.current = false
  }

  const allowMic = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.getTracks().forEach((t) => t.stop())
      set('mic', { state: 'ok', note: 'allowed' })
    } catch {
      set('mic', { state: 'fail', note: 'Not allowed: use the browser’s site settings.' })
    }
  }

  const services = status ? serviceChips(status, gaveUp) : []
  const c = clock(s.startedAt, now)
  const dot = { ok: 'bg-[#7BD88F]', warn: 'bg-[#F2B94B]', fail: 'bg-[#E8735A]', running: 'bg-white/40 animate-pulse', idle: 'bg-white/20' }
  const ready = checks.length > 0 && checks.every((x) => x.state === 'ok')

  return (
    <div className="min-h-dvh bg-[#111113] px-[clamp(16px,3vw,40px)] py-6 text-white">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col">
          <h1 className="m-0 text-[22px] font-medium tracking-[-0.01em]">Presenter console</h1>
          <span className="text-[13px] text-white/55">Press a card’s key to open it · ` comes back · ] next · [ previous · t timer</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`h-10 rounded-full px-4 font-mono text-[18px] leading-10 tabular-nums ${c?.tone === 'soon' ? 'bg-[#F2B94B] text-black' : c?.tone === 'qa' ? 'bg-[#8FB7FF] text-black' : c?.tone === 'over' ? 'bg-[#E8735A]' : 'bg-white/10'}`}>{c ? c.text : '10:00'}</span>
          <button type="button" onClick={() => (s.startedAt === null ? presenter.startTimer() : presenter.resetTimer())} className="h-10 rounded-full bg-white px-4 text-[14px] font-medium text-black active:scale-[.97]">
            {s.startedAt === null ? 'Start 10:00' : 'Reset timer'}
          </button>
          <button type="button" onClick={() => { presenter.off(); navigate('/judge') }} className="h-10 rounded-full px-4 text-[14px] text-white/70 hover:bg-white/10">
            Leave presenter mode
          </button>
        </div>
      </header>

      <section aria-label="Before the jury" className="mt-5 grid gap-3 rounded-[20px] bg-white/[.04] p-4 lg:grid-cols-[1fr_auto]">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-[15px] font-medium">Before each jury</h2>
            {services.map((x) => (
              <span key={x.key} title={x.note} className="inline-flex items-center gap-1.5 rounded-full bg-white/[.06] px-2.5 py-1 text-[12px] text-white/80">
                <span className={`size-2 rounded-full ${x.state === 'ok' ? dot.ok : x.state === 'down' ? dot.fail : dot.warn}`} aria-hidden />
                {x.label} <span className="text-white/45">{x.note}</span>
              </span>
            ))}
          </div>
          {checks.length ? (
            <ul className="m-0 grid list-none gap-1 p-0 text-[13.5px] sm:grid-cols-2">
              {checks.map((x) => (
                <li key={x.id} className="flex items-start gap-2">
                  <span className={`mt-1.5 size-2 shrink-0 rounded-full ${dot[x.state]}`} aria-hidden />
                  <span>
                    {x.label}
                    <span className="sr-only"> ({x.state})</span>
                    {x.note ? <span className="text-white/55"> · {x.note}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-[13.5px] text-white/60">Run it at the table before each jury: it sets up the guest account, warms every page and service, and says what is not ready.</p>
          )}
          {ready ? <p className="m-0 text-[14px] font-medium text-[#7BD88F]">Ready. Start the timer when the judge sits down.</p> : null}
        </div>
        <div className="flex flex-wrap items-start gap-2 lg:flex-col lg:items-stretch">
          <button type="button" onClick={() => void runCheck()} className="h-10 rounded-full bg-[#7BD88F] px-4 text-[14px] font-medium text-black active:scale-[.97]">
            Check before the jury
          </button>
          <button type="button" onClick={() => void allowMic()} className="h-10 rounded-full bg-white/10 px-4 text-[14px] hover:bg-white/15">
            Allow microphone
          </button>
          <FreshJudge onDone={() => undefined} />
        </div>
      </section>

      <ol aria-label="Cards" className="m-0 mt-5 grid list-none gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {CARDS.map((card) => (
          <CardTile key={card.id} card={card} current={s.at === card.id} onOpen={() => openCard(card, navigate)} />
        ))}
      </ol>
      <p className="mt-5 text-[12.5px] text-white/45">If the live demo fails: say so in one line and play the demo video saved on this laptop. Do Not Disturb on; browser zoom 110%.</p>
    </div>
  )
}

function CardTile({ card, current, onOpen }: { card: PresentCard; current: boolean; onOpen: () => void }) {
  return (
    <li>
      <button type="button" onClick={onOpen} className={`flex h-full w-full flex-col gap-2 rounded-[18px] p-4 text-left transition-[background,transform] duration-200 active:scale-[.985] ${current ? 'bg-white text-black' : 'bg-white/[.06] hover:bg-white/[.1]'}`}>
        <span className="flex items-center justify-between gap-2">
          <kbd className={`grid size-7 place-items-center rounded-lg font-mono text-[13px] ${current ? 'bg-black text-white' : 'bg-white/10'}`}>{card.key}</kbd>
          <span className={`text-[11.5px] ${current ? 'text-black/55' : 'text-white/45'}`}>{card.demo ? 'Mei · ' : ''}{card.scores}</span>
        </span>
        <span className="text-[16px] font-medium leading-tight">{card.title}</span>
        <span className={`text-[13px] leading-[1.45] ${current ? 'text-black/75' : 'text-white/75'}`}>{card.say}</span>
        <span className={`text-[12.5px] leading-[1.4] ${current ? 'text-black/55' : 'text-white/50'}`}>Point at: {card.point}</span>
      </button>
    </li>
  )
}
