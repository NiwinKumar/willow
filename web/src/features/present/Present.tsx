import '../website/website.css'

import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'

import { api } from '../../lib/api'
import { ACTS, CARDS, clock, MORE, PATH, PRESENT_EVENT, presenter, type ActId, type PresentCard } from '../../lib/presenter'
import { useAuth } from '../../lib/useAuth'
import { CHIP_DOT, serviceChips, useDemoStatus } from '../../lib/useDemoStatus'
import { backButton, SoftBackdrop } from '../website/Decor'
import { FreshJudge, useSponsoredCheck } from './fresh'
import { openCard } from './open'

/**
 * /present: the presenter console for the finale's jury round (10 minutes, then 2 of questions), in the judge tour's
 * look (soft canvas, serif headline, gradient cards, glass pills). Six cards are the ten-minute path, in order (fourteen
 * rushed every one: Dec 2 juror); every other flow sits under "More flows" for questions, one key away. Each card says
 * the line to say and opens the real app already set up. "Check before the jury" warms every
 * page and service and says what is not ready in plain words. Linked from the landing hero, under the judge tour link.
 *
 * Four tests (polish-pass): the readiness block tells the presenter whether to start (one glance: dark = ready);
 * the progress pills say which cards this jury has seen; nothing moves while reading except the timer; colours are
 * the judge tour's own card colours, one per act.
 */

const BACKDROP = 'radial-gradient(45% 45% at 88% 8%, rgba(156,211,255,.5), transparent 70%), radial-gradient(42% 44% at 6% 86%, rgba(255,178,122,.45), transparent 70%), var(--bg-canvas)'

// The judge tour's card colours (Judge.tsx LOOK), one per act; the guard keeps its red, the loop its green.
const LOOK: Record<ActId | 'guard' | 'loop', { bg: string; fg: string; dark?: boolean }> = {
  shopper: { bg: 'radial-gradient(90% 80% at 50% 100%, #F2B53A 0%, #F6DE5C 40%, #F5F0DA 85%)', fg: '#2A2410' },
  gemini: { bg: 'radial-gradient(90% 80% at 50% 100%, #3D7BFF 0%, #9CD3FF 45%, #E6EEF6 85%)', fg: '#0A1840' },
  guard: { bg: 'radial-gradient(90% 80% at 50% 100%, #E5484D 0%, #F6A6A0 45%, #F6E6E3 85%)', fg: '#2A0A0C' },
  loop: { bg: 'radial-gradient(90% 80% at 50% 100%, #2F8A6A 0%, #8FC9B0 45%, #E3EFE9 85%)', fg: '#0E2A1E' },
  retail: { bg: 'linear-gradient(180deg, #1A1A22 0%, #07070A 100%)', fg: '#FFFFFF', dark: true },
  trust: { bg: 'radial-gradient(90% 80% at 50% 100%, #FF6A1F 0%, #FFB27A 40%, #F4E5D8 80%)', fg: '#2A1206' },
}
const lookOf = (c: PresentCard) => LOOK[c.id === 'guard' ? 'guard' : c.id === 'loop' ? 'loop' : c.act]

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
  () => import('./Loop'),
  () => import('./Noise'),
  () => import('../../components/shell/AppShell'),
]

type CheckState = 'running' | 'ok' | 'warn' | 'fail'
type Check = { id: string; label: string; state: CheckState; note: string }
const DOT: Record<CheckState, string> = { ok: 'var(--willow-400)', warn: 'var(--aura-apricot)', fail: 'var(--aura-coral)', running: 'rgba(17,17,17,.2)' }
const MEI_SESSION = 's_20261011_8e0b0021'

async function timed<T>(f: () => Promise<T>): Promise<[T, number]> {
  const t = performance.now()
  const v = await f()
  return [v, Math.round(performance.now() - t)]
}

async function micState(): Promise<'granted' | 'prompt' | 'denied' | 'unknown'> {
  try {
    return (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state
  } catch {
    return 'unknown'
  }
}

export default function Present() {
  const navigate = useNavigate()
  const auth = useAuth()
  const status = useDemoStatus()
  const sponsored = useSponsoredCheck()
  const [s, setS] = useState(presenter.state)
  const [now, setNow] = useState(() => Date.now())
  const [checks, setChecks] = useState<Check[]>([])
  // Presenter notes (the rubric line each card earns, what to point at): off by default, since the judge sees this
  // screen too (Dec 2 juror: rubric tags on the cards read as gaming the rubric). Remembered on this device.
  const [notes, setNotes] = useState(() => {
    try {
      return localStorage.getItem('willow.present.notes') === '1'
    } catch {
      return false
    }
  })
  const toggleNotes = () =>
    setNotes((n) => {
      try {
        localStorage.setItem('willow.present.notes', n ? '0' : '1')
      } catch {
        /* private window: not remembered */
      }
      return !n
    })
  // The flows kept for questions: closed by default so the path is all a judge sees; remembered on this device.
  const [more, setMore] = useState(() => {
    try {
      return localStorage.getItem('willow.present.more') === '1'
    } catch {
      return false
    }
  })
  const toggleMore = () =>
    setMore((m) => {
      try {
        localStorage.setItem('willow.present.more', m ? '0' : '1')
      } catch {
        /* private window: not remembered */
      }
      return !m
    })
  const running = useRef(false)

  useEffect(() => {
    document.title = 'Presenter · Willow'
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
    setChecks([
      { id: 'guest', label: 'Guest account and its routine', state: 'running', note: '' },
      { id: 'network', label: 'Network to the api', state: 'running', note: '' },
      { id: 'pages', label: 'Every page’s code', state: 'running', note: '' },
      { id: 'data', label: 'Mei, the trial plan and Proof', state: 'running', note: '' },
      { id: 'sponsored', label: 'Sponsored card (the retail loop)', state: 'running', note: '' },
      { id: 'mic', label: 'Microphone (Talk to Wisp)', state: 'running', note: '' },
    ])
    const guest = (async () => {
      await auth.continueAsGuest()
      const [r, ms] = await timed(async () => api.judgeSetup(await auth.getIdToken()))
      set('guest', { state: 'ok', note: `ready in ${(ms / 1000).toFixed(1)} s${r.routine_added ? `, ${r.routine_added} products added` : ''}` })
    })().catch(() => set('guest', { state: 'fail', note: 'not set up: press Fresh judge, or reload' }))
    const network = timed(() => api.health())
      .then(([, ms]) => set('network', { state: ms < 800 ? 'ok' : 'warn', note: ms < 800 ? `${ms} ms` : `${ms} ms: slow, try the phone hotspot` }))
      .catch(() => set('network', { state: 'fail', note: 'no answer: check the Wi-Fi or use the hotspot' }))
    const pages = timed(() => Promise.all(PAGES.map((p) => p())))
      .then(([, ms]) => set('pages', { state: 'ok', note: `${PAGES.length} pages loaded in ${(ms / 1000).toFixed(1)} s` }))
      .catch(() => set('pages', { state: 'fail', note: 'some did not load: reload this page' }))
    const data = timed(() => Promise.all([api.demoJourney(), api.demoTrialPlan(MEI_SESSION, 'blemishes'), api.retailerInsights({ cohort: 'mixed', range: 'all' })]))
      .then(([, ms]) => set('data', { state: ms < 6000 ? 'ok' : 'warn', note: ms < 6000 ? `warm, ${(ms / 1000).toFixed(1)} s` : `slow (${(ms / 1000).toFixed(1)} s): run the check again` }))
      .catch(() => set('data', { state: 'warn', note: 'not answering yet: run the check again in a minute' }))
    const mic = micState().then((m) =>
      set('mic', m === 'granted' ? { state: 'ok', note: 'allowed' } : m === 'denied' ? { state: 'warn', note: 'blocked: allow it in the browser’s site settings (only Talk to Wisp needs it)' } : { state: 'warn', note: 'not asked yet: press Allow microphone' }),
    )
    await guest
    const sp = sponsored
      .check()
      .then((ok) => set('sponsored', ok ? { state: 'ok', note: 'shows for this account' } : { state: 'warn', note: 'not for this account: press Fresh judge' }))
      .catch(() => set('sponsored', { state: 'warn', note: 'could not check: press Fresh judge' }))
    await Promise.all([network, pages, data, mic, sp])
    running.current = false
  }

  const allowMic = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.getTracks().forEach((t) => t.stop())
      set('mic', { state: 'ok', note: 'allowed' })
    } catch {
      set('mic', { state: 'warn', note: 'not allowed: use the browser’s site settings (only Talk to Wisp needs it)' })
    }
  }

  const services = status.status ? serviceChips(status.status, status.gaveUp).filter((c) => c.key !== 'api') : []
  const c = clock(s.startedAt, now)
  const done = checks.filter((x) => x.state !== 'running')
  const failed = checks.some((x) => x.state === 'fail')
  const ready = checks.length > 0 && done.length === checks.length && checks.every((x) => x.state === 'ok')
  const block = !checks.length
    ? { title: 'Before each jury', body: 'Press Fresh judge, then Check before the jury: about a minute, and every card opens warm.', bg: 'bg-surface text-ink' }
    : done.length < checks.length
      ? { title: 'Checking…', body: `${done.length} of ${checks.length} done`, bg: 'bg-surface text-ink' }
      : ready
        ? { title: 'Ready for the jury', body: 'Press Start the jury (or t) when the judge sits down.', bg: 'bg-selected text-inverse' }
        : failed
          ? { title: 'Not ready yet', body: 'Each line below says what to do.', bg: 'bg-coral text-ink' }
          : { title: 'Ready, with a note', body: 'The amber line says what it affects.', bg: 'bg-surface text-ink' }
  const timerTone = c?.tone === 'soon' ? 'bg-[var(--aura-apricot)] text-ink' : c?.tone === 'qa' ? 'bg-[var(--aura-ice)] text-ink' : c?.tone === 'over' ? 'bg-[var(--aura-coral)] text-ink' : 'bg-selected text-inverse'

  return (
    <div className="relative flex min-h-dvh flex-col gap-[18px] overflow-x-clip p-[clamp(16px,3vw,32px)] pb-24">
      <SoftBackdrop background={BACKDROP} />
      <header className="relative flex flex-wrap items-center justify-between gap-3">
        <Link to="/judge" aria-label="Leave presenter mode, back to the judge tour" className={backButton} onClick={() => presenter.off()}>
          ←
        </Link>
        <div className="glass-pill flex items-center gap-2.5 rounded-pill py-1.5 pl-1.5 pr-4" style={{ background: 'rgba(255,255,255,.55)' }}>
          <span aria-hidden className="hidden gap-1 sm:flex">
            {PATH.map((x) => (
              <span key={x.id} className={`h-2 w-[18px] rounded-[8px] transition-colors duration-[400ms] ${s.at === x.id ? 'bg-[var(--aura-sky)]' : s.seen.includes(x.id) ? 'bg-selected' : 'bg-ink/15'}`} />
            ))}
          </span>
          <span className="text-[14px] tabular-nums">
            {PATH.filter((x) => s.seen.includes(x.id)).length} of {PATH.length} shown
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span role="timer" aria-label={c ? `Time ${c.text}` : 'Timer not started'} className={`min-w-[92px] rounded-pill px-4 py-2.5 text-center font-mono text-[15px] tabular-nums transition-colors duration-300 ${timerTone}`}>
            {c ? c.text : '10:00'}
          </span>
          <button type="button" aria-pressed={notes} onClick={toggleNotes} className="min-h-11 rounded-pill bg-white/70 px-4 text-[14px] text-ink transition-[background-color,scale] duration-200 hover:bg-white active:scale-[.97]">
            {notes ? 'Hide notes' : 'Notes'}
          </button>
          <button type="button" onClick={() => (s.startedAt === null ? presenter.startTimer() : presenter.resetTimer())} className="min-h-11 rounded-pill bg-white/70 px-4 text-[14px] text-ink transition-[background-color,scale] duration-200 hover:bg-white active:scale-[.97]">
            {s.startedAt === null ? 'Start the jury' : 'Reset'}
          </button>
        </div>
      </header>

      <main className="relative mx-auto flex w-full max-w-[1180px] animate-[wRiseLg_.6s_cubic-bezier(.2,.7,.2,1)_both] flex-col gap-[18px]">
        <div className="flex flex-wrap items-end justify-between gap-5 pt-[clamp(8px,3vw,32px)]">
          <h1 className="m-0 font-serif text-[clamp(46px,6.4vw,92px)] font-normal leading-[.92]">Ten minutes with Willow</h1>
          <p className="m-0 max-w-[440px] leading-normal text-[#3E3C38]">
            Six cards, in order. Each opens the live app already set up; on any page, the bar at the bottom right brings you back.
          </p>
        </div>

        <ul aria-label="Keys" className="m-0 flex list-none flex-wrap gap-2 p-0">
          {KEYS.map(([k, what]) => (
            <li key={what} className="flex items-center gap-2 rounded-pill bg-white/55 py-1 pr-3.5 pl-1 text-[13.5px]">
              <Kbd>{k}</Kbd>
              {what}
            </li>
          ))}
        </ul>

        <div className="flex flex-wrap gap-3">
          <section aria-label="Before the jury" className={`flex flex-[1_1_420px] flex-col gap-3 rounded-[30px] px-5 py-[18px] transition-colors duration-[400ms] ${block.bg}`}>
            <div role="status" aria-live="polite" className="flex flex-col gap-[3px]">
              <span className="text-[17px]">{block.title}</span>
              <span className="text-[13px] opacity-85">{block.body}</span>
            </div>
            {checks.length ? (
              <ul className="m-0 grid list-none gap-x-5 gap-y-1.5 p-0 sm:grid-cols-2">
                {checks.map((x) => (
                  <li key={x.id} className="flex items-start gap-2 text-[13px] leading-[1.4]">
                    <span aria-hidden className={`mt-[5px] size-2 shrink-0 rounded-full ${x.state === 'running' ? 'animate-pulse' : ''}`} style={{ background: ready ? 'var(--willow-200)' : DOT[x.state] }} />
                    <span>
                      {x.label}
                      <span className="sr-only">: {x.state === 'running' ? 'checking' : x.state === 'ok' ? 'ready' : 'needs attention'}</span>
                      {x.note ? <span className="opacity-70"> · {x.note}</span> : null}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="flex flex-wrap items-start gap-2">
              <FreshJudge dark={ready} />
              <button type="button" onClick={() => void runCheck()} className={`flex min-h-11 items-center gap-2.5 rounded-pill py-0 pl-[18px] pr-1.5 text-[14px] transition-[scale] duration-200 active:scale-[.97] ${ready ? 'bg-white text-ink' : 'bg-selected text-inverse'}`}>
                Check before the jury
                <span aria-hidden className={`grid size-8 place-items-center rounded-full ${ready ? 'bg-selected text-inverse' : 'bg-white text-ink'}`}>
                  {ready ? '✓' : '→'}
                </span>
              </button>
              <button type="button" onClick={() => void allowMic()} className={`min-h-11 rounded-pill px-4 text-[14px] transition-colors duration-200 ${ready ? 'bg-white/15 text-inverse hover:bg-white/25' : 'bg-white/70 text-ink hover:bg-white'}`}>
                Allow microphone
              </button>
            </div>
          </section>
          <div aria-label="Service status" className="flex flex-[1_1_380px] flex-wrap content-start items-center gap-2 rounded-[30px] px-4 py-3.5" style={{ background: 'rgba(250,250,248,.8)' }}>
            <span className="px-1.5 text-[13px] text-ink-2">Live services</span>
            {status.status ? (
              services.map((x) => (
                <span key={x.key} className="flex items-center gap-2 rounded-pill bg-white px-3 py-2 text-[13px]">
                  <span aria-hidden className="size-2 rounded-full" style={{ background: CHIP_DOT[x.state] }} />
                  {x.label} <span className="font-mono text-[11px] text-ink-2">{x.note}</span>
                </span>
              ))
            ) : (
              <span className="px-1.5 text-[13px] text-ink-2">{status.failed ? 'The status check did not answer.' : 'Checking the services…'}</span>
            )}
          </div>
        </div>

        <section aria-labelledby="path-h" className="flex flex-col gap-3 pt-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1 px-1">
            <h2 id="path-h" className="m-0 font-serif text-[clamp(28px,3vw,40px)] font-normal leading-[1.05]">
              The ten-minute path
            </h2>
            <p className="m-0 text-[14px] text-ink-2">The idea, a real check-in, her result, Gemini held to the readings, then the retailer.</p>
          </div>
          {/* cards grow to fill the last row, as on the judge tour */}
          <ol className="m-0 flex list-none flex-wrap gap-3.5 p-0">
            {PATH.map((card, i) => (
              <CardTile key={card.id} card={card} notes={notes} index={i} delay={i * 60} current={s.at === card.id} shown={s.seen.includes(card.id)} onOpen={() => openCard(card, navigate)} />
            ))}
          </ol>
        </section>

        <section aria-labelledby="more-h" className="flex flex-col gap-3 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 px-1">
            <h2 id="more-h" className="m-0 font-serif text-[clamp(24px,2.4vw,32px)] font-normal leading-[1.05]">
              More flows, for questions
            </h2>
            <button type="button" aria-expanded={more} aria-controls="more-flows" onClick={toggleMore} className="flex min-h-11 items-center gap-2 rounded-pill bg-white/70 px-4 text-[14px] text-ink transition-[background-color,scale] duration-200 hover:bg-white active:scale-[.97]">
              {more ? 'Hide' : `Show ${MORE.length}`}
              <span aria-hidden className={`transition-transform duration-200 ${more ? 'rotate-180' : ''}`}>⌄</span>
            </button>
          </div>
          {more ? (
            <ul id="more-flows" className="m-0 grid animate-[wRise_.35s_var(--ease-standard)_both] list-none gap-2.5 p-0 sm:grid-cols-2 lg:grid-cols-3">
              {MORE.map((card) => (
                <MoreTile key={card.id} card={card} act={ACTS.find((a) => a.id === card.act)!.title} current={s.at === card.id} shown={s.seen.includes(card.id)} onOpen={() => openCard(card, navigate)} />
              ))}
            </ul>
          ) : (
            <p id="more-flows" className="m-0 px-1 text-[13.5px] leading-[1.5] text-ink-2">
              {MORE.map((c) => c.title).join(' · ')}. Their keys work while this is closed.
            </p>
          )}
        </section>

        <section aria-labelledby="plan-b" className="glass mt-3 grid gap-6 rounded-[36px] p-[clamp(20px,3vw,32px)] md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <h2 id="plan-b" className="m-0 font-serif text-[clamp(28px,3vw,40px)] font-normal leading-[1.05]">
            If something goes wrong
          </h2>
          <ul className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2">
            {PLAN_B.map(([t, d]) => (
              <li key={t} className="flex flex-col gap-1">
                <span className="text-[15px]">{t}</span>
                <span className="text-[13px] leading-[1.45] text-ink-2">{d}</span>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  )
}

const PLAN_B: [string, string][] = [
  ['The Wi-Fi drops', 'Switch to the phone hotspot and press Check before the jury again: the network line says when it is back.'],
  ['A page will not load', 'Say so in one line and play the demo video saved on this laptop; keep to the time.'],
  ['The check-in takes a while', 'It is the real engine, about 30 seconds: open “Did it really change?” (3) meanwhile and come back to it.'],
  ['No sponsored card on the retail loop', 'Press Fresh judge: a new account with its own campaign, outside the 20% holdout.'],
]

// The presenter's keys, each said in words beside a readable keycap (a bare ` is too small to see).
const KEYS: [string, string][] = [
  ['1–6', 'open a card on the path'],
  ['`', 'back to this page'],
  [']', 'next card'],
  ['[', 'previous card'],
  ['t', 'start or reset the timer'],
]

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="inline-grid h-8 min-w-8 place-items-center rounded-[10px] border border-[var(--line-strong)] bg-white px-2 font-mono text-[15px] leading-none text-ink shadow-[inset_0_-2px_0_rgba(0,0,0,.08)]">
      {children === '`' ? <span className="translate-y-[3px] text-[20px]">`</span> : children}
    </kbd>
  )
}

function CardTile({ card, notes, index, delay, current, shown, onOpen }: { card: PresentCard; notes: boolean; index: number; delay: number; current: boolean; shown: boolean; onOpen: () => void }) {
  const look = lookOf(card)
  return (
    <li className="flex flex-[1_1_300px]">
      <button
        type="button"
        onClick={onOpen}
        aria-current={current || undefined}
        aria-keyshortcuts={card.key}
        className={`relative flex min-h-[260px] w-full animate-[wRise_.5s_both] flex-col justify-between gap-4 rounded-[40px] p-6 text-left transition-[scale,box-shadow] duration-200 ease-standard active:scale-[.985] ${current ? 'ring-[3px] ring-[var(--aura-sky)] ring-offset-[3px] ring-offset-[var(--bg-canvas)]' : ''}`}
        style={{ background: look.bg, color: look.fg, boxShadow: 'inset 0 0 40px 6px rgba(255,255,255,.3), 0 30px 60px -44px rgba(0,0,0,.5)', animationDelay: `${delay}ms` }}
      >
        <span className="flex items-center justify-between gap-2">
          <span className="font-dot text-[44px] leading-none">{String(index + 1).padStart(2, '0')}</span>
          {notes ? <span className={`rounded-pill px-3 py-1.5 font-mono text-[11px] tracking-[.05em] text-ink ${look.dark ? 'bg-cta' : 'bg-white/60'}`}>{card.scores.toUpperCase()}</span> : card.demo ? <span className={`rounded-pill px-3 py-1.5 font-mono text-[11px] tracking-[.05em] text-ink ${look.dark ? 'bg-cta' : 'bg-white/60'}`}>MEI · SIMULATED</span> : null}
        </span>
        <span className="flex flex-col gap-2">
          <span className="text-[24px] leading-[1.15] tracking-[-0.02em]">{card.title}</span>
          <span className="text-[14px] leading-[1.45] opacity-90">{card.say}</span>
          {notes ? (
            <span className="text-[13px] leading-[1.45] opacity-70">
              Point at: {card.point}
              {card.time ? ` About ${card.time}.` : ''}
            </span>
          ) : null}
        </span>
        <span className="flex items-center justify-between gap-3">
          <span className={`flex min-h-12 items-center gap-2.5 rounded-pill py-0 pl-[18px] pr-2 text-[14px] ${look.dark ? 'bg-white text-ink' : 'bg-selected text-inverse'}`}>
            {shown ? 'Shown · open again' : 'Open'}
            <span aria-hidden className={`grid size-[34px] place-items-center rounded-full ${look.dark ? 'bg-selected text-inverse' : 'bg-white text-ink'}`}>
              {shown ? '✓' : '→'}
            </span>
          </span>
          <kbd aria-hidden className={`grid size-10 place-items-center rounded-[12px] font-mono text-[15px] ${look.dark ? 'bg-white/15 text-white' : 'bg-white/60 text-ink'}`}>
            {card.key}
          </kbd>
        </span>
      </button>
    </li>
  )
}

// A flow kept for questions: one compact row (its key, its name, the line to say), in its act's colour as a dot.
function MoreTile({ card, act, current, shown, onOpen }: { card: PresentCard; act: string; current: boolean; shown: boolean; onOpen: () => void }) {
  const look = lookOf(card)
  return (
    <li className="flex">
      <button type="button" onClick={onOpen} aria-current={current || undefined} aria-keyshortcuts={card.key} className={`flex w-full items-start gap-3 rounded-[24px] bg-white/60 p-3.5 text-left transition-[background-color,scale] duration-200 hover:bg-white active:scale-[.985] ${current ? 'ring-2 ring-[var(--aura-sky)]' : ''}`}>
        <kbd aria-hidden className="grid size-9 shrink-0 place-items-center rounded-[11px] font-mono text-[14px]" style={{ background: look.bg, color: look.fg }}>
          {card.key}
        </kbd>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[15px] leading-[1.25]">
            {card.title}
            {shown ? <span className="text-ink-2"> · shown</span> : null}
          </span>
          <span className="text-[12.5px] leading-[1.4] text-ink-2">{card.say}</span>
          <span className="sr-only">{act}</span>
        </span>
      </button>
    </li>
  )
}
