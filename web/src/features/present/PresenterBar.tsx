import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { CARDS, clock, neighbour, PATH, PRESENT_EVENT, presenter } from '../../lib/presenter'
import { openCard } from './open'

/**
 * The presenter's way home from any page (presenter mode only): "Console", the jury timer, and the next card.
 * Fixed ink-and-white colours, not theme tokens: Proof's dark theme flips ink and selected, and the bar must read the
 * same on every page. Keys, outside text fields: ` back to the console, ] next card, [ previous card. Esc is left alone (it closes
 * Wisp and sheets). Never inside the console's own frames (the loop view), and never on the console itself.
 */
// the bar needs about this much of the page left of Wisp's panel to stand beside it
const BESIDE_MIN = 280

export function PresenterBar() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [s, setS] = useState(presenter.state)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const sync = () => setS(presenter.state())
    window.addEventListener(PRESENT_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(PRESENT_EVENT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])
  useEffect(() => {
    if (!s.on || s.startedAt === null) return
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [s.on, s.startedAt])
  const framed = typeof window !== 'undefined' && window.self !== window.top
  const shown = s.on && !framed && pathname !== '/present'
  // Wisp's panel opens over the bar's corner (Dec 2: the bar sat on Wisp's send button). While it is open the bar
  // stands just left of it; when Wisp fills the screen (a phone, or Expand) the bar steps aside, and Esc brings it back.
  const [wisp, setWisp] = useState<number | 'covered' | null>(null)
  useEffect(() => {
    if (!shown) return
    const read = () => {
      const panel = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Wisp"]:not([aria-hidden="true"])')
      if (!panel) return setWisp(null)
      const left = panel.getBoundingClientRect().left
      setWisp(left >= BESIDE_MIN ? Math.round(window.innerWidth - left + 12) : 'covered')
    }
    read()
    const t = window.setInterval(read, 300)
    return () => window.clearInterval(t)
  }, [shown])
  const next = neighbour(s.at, 1)

  useEffect(() => {
    if (!shown) return
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (e.metaKey || e.ctrlKey || e.altKey || (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) return
      if (e.key === '`') navigate('/present')
      else if (e.key === ']' || e.key === '[') {
        const c = neighbour(presenter.state().at, e.key === ']' ? 1 : -1)
        if (c) openCard(c, navigate)
      } else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shown, navigate])

  // the journeys play by themselves with their own controls: the bar would sit on them (Dec 2 juror: it took a
  // click meant for "Weeks 6 and 7 in the app"); the keys still work there
  if (!shown || pathname.startsWith('/journey') || wisp === 'covered') return null
  const c = clock(s.startedAt, now)
  const current = CARDS.find((x) => x.id === s.at)
  const tone = c?.tone === 'soon' ? 'bg-[var(--aura-apricot)] text-[#17171A]' : c?.tone === 'qa' ? 'bg-[var(--aura-ice)] text-[#17171A]' : c?.tone === 'over' ? 'bg-[var(--aura-coral)] text-[#17171A]' : 'bg-white/12 text-white'
  // its place on the path (01 to 06); a flow kept for questions shows its key instead
  const place = current ? (current.time ? String(PATH.indexOf(current) + 1).padStart(2, '0') : current.key.toUpperCase()) : null
  return (
    // bottom right, beside Wisp's button (right 24px, bottom 20px, 64px) and centred on it; at rest one round back
    // button and the timer; "Console", the card names and Next show on hover or keyboard focus
    <nav aria-label="Presenter" style={wisp === null ? undefined : { right: wisp }} className="group fixed right-[100px] bottom-7 z-[2147483000] flex max-w-[calc(100vw-32px)] transition-[right] duration-300 ease-standard motion-reduce:transition-none animate-[wRise_.35s_var(--ease-standard)_both] items-center gap-1 rounded-pill bg-[#17171A]/95 p-1 text-[13px] text-white shadow-[0_24px_48px_-20px_rgba(0,0,0,.55)] ring-1 ring-white/20 backdrop-blur-md">
      <button type="button" onClick={() => navigate('/present')} title="Back to the console ( ` )" aria-label="Back to the console" className="flex h-10 items-center gap-1.5 rounded-pill bg-white py-0 pl-1 pr-1 text-[#17171A] transition-[scale] duration-200 active:scale-[.97] group-hover:pr-3.5 group-focus-within:pr-3.5">
        <span aria-hidden className="grid size-8 place-items-center rounded-full bg-[#17171A] text-white">←</span>
        {/* the word only on hover or keyboard focus: at rest the bar is one round button (and the timer), so it
            covers as little of a page as Wisp's own button does (Dec 2 juror: the pill sat on page buttons) */}
        <span className="hidden group-hover:inline group-focus-within:inline">Console</span>
      </button>
      {current ? (
        <span className="hidden min-w-0 items-center gap-2 pl-2 pr-1 md:group-hover:flex md:group-focus-within:flex">
          <span aria-hidden className="font-dot text-[17px] leading-none text-white/70">{place}</span>
          <span className="max-w-[150px] truncate">{current.title}</span>
        </span>
      ) : null}
      {c ? (
        <span role="timer" aria-label={`Time ${c.text}`} className={`h-10 min-w-[68px] rounded-pill px-3 text-center font-mono text-[13px] leading-10 tabular-nums transition-colors duration-300 ${tone}`}>
          {c.text}
        </span>
      ) : null}
      {next ? (
        <button type="button" onClick={() => openCard(next, navigate)} title={`Next: ${next.title} ( ] )`} aria-label={`Next card: ${next.title}`} className="hidden h-10 items-center gap-2 rounded-pill py-0 pl-3 pr-1 text-white transition-colors duration-200 group-hover:flex group-focus-within:flex hover:bg-white/10">
          <span className="max-w-[150px] truncate text-white/80">Next · {next.title}</span>
          <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-white/15">→</span>
        </button>
      ) : null}
    </nav>
  )
}
