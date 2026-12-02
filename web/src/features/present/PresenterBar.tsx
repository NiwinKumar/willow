import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { CARDS, clock, neighbour, PRESENT_EVENT, presenter } from '../../lib/presenter'
import { openCard } from './open'

/**
 * The presenter's way home from any page (presenter mode only): "Console", the jury timer, and the next card.
 * Fixed ink-and-white colours, not theme tokens: Proof's dark theme flips ink and selected, and the bar must read the
 * same on every page. Keys, outside text fields: ` back to the console, ] next card, [ previous card. Esc is left alone (it closes
 * Wisp and sheets). Never inside the console's own frames (the loop view), and never on the console itself.
 */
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

  if (!shown) return null
  const c = clock(s.startedAt, now)
  const current = CARDS.find((x) => x.id === s.at)
  const tone = c?.tone === 'soon' ? 'bg-[var(--aura-apricot)] text-[#17171A]' : c?.tone === 'qa' ? 'bg-[var(--aura-ice)] text-[#17171A]' : c?.tone === 'over' ? 'bg-[var(--aura-coral)] text-[#17171A]' : 'bg-white/12 text-white'
  const index = current ? CARDS.indexOf(current) + 1 : null
  return (
    <nav aria-label="Presenter" className="fixed bottom-4 left-1/2 z-[2147483000] flex max-w-[calc(100vw-24px)] -translate-x-1/2 animate-[wRise_.35s_var(--ease-standard)_both] items-center gap-1 rounded-pill bg-[#17171A] p-1.5 text-[14px] text-white shadow-[0_24px_48px_-20px_rgba(0,0,0,.55)] ring-1 ring-white/20">
      <button type="button" onClick={() => navigate('/present')} title="Back to the console ( ` )" className="flex min-h-11 items-center gap-2 rounded-pill bg-white py-0 pl-1.5 pr-4 text-[#17171A] transition-[scale] duration-200 active:scale-[.97]">
        <span aria-hidden className="grid size-8 place-items-center rounded-full bg-[#17171A] text-white">←</span>
        Console
      </button>
      {current ? (
        <span className="hidden min-w-0 items-center gap-2 px-2.5 sm:flex">
          <span aria-hidden className="font-dot text-[20px] leading-none opacity-80">{String(index).padStart(2, '0')}</span>
          <span className="max-w-[200px] truncate">{current.title}</span>
        </span>
      ) : null}
      {c ? (
        <span role="timer" aria-label={`Time ${c.text}`} className={`min-w-[78px] rounded-pill px-3.5 py-2.5 text-center font-mono text-[14px] tabular-nums transition-colors duration-300 ${tone}`}>
          {c.text}
        </span>
      ) : null}
      {next ? (
        <button type="button" onClick={() => openCard(next, navigate)} title="Next card ( ] )" className="flex min-h-11 max-w-[240px] items-center gap-2 rounded-pill py-0 pl-3.5 pr-1.5 text-white transition-colors duration-200 hover:bg-white/10">
          <span className="truncate">
            <span className="opacity-60">Next · </span>
            {next.title}
          </span>
          <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-white/15">→</span>
        </button>
      ) : null}
    </nav>
  )
}
