import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { CARDS, clock, neighbour, PRESENT_EVENT, presenter } from '../../lib/presenter'
import { openCard } from './open'

/**
 * The presenter's way home from any page (presenter mode only): "Console", the jury timer, and the next card.
 * Keys, outside text fields: ` back to the console, ] next card, [ previous card. Esc is left alone (it closes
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
  const tone = c?.tone === 'soon' ? 'bg-[#F2B94B] text-[#1E1A12]' : c?.tone === 'qa' ? 'bg-[#8FB7FF] text-[#0E1A2E]' : c?.tone === 'over' ? 'bg-[#E8735A] text-white' : 'bg-white/15 text-white'
  return (
    <div role="navigation" aria-label="Presenter" className="fixed bottom-3 left-1/2 z-[2147483000] flex -translate-x-1/2 items-center gap-1 rounded-full bg-[#17171A]/92 p-1 text-[13px] text-white shadow-[0_12px_32px_-12px_rgba(0,0,0,.6)] backdrop-blur-md">
      <button type="button" onClick={() => navigate('/present')} className="h-9 rounded-full bg-white px-3.5 font-medium text-[#17171A] transition-transform active:scale-[.97]" title="Back to the console ( ` )">
        ← Console
      </button>
      {current ? <span className="hidden max-w-[180px] truncate px-2 text-white/70 sm:inline">{current.title}</span> : null}
      {c ? <span className={`h-9 rounded-full px-3 font-mono leading-9 tabular-nums ${tone}`} aria-label={`Time ${c.text}`}>{c.text}</span> : null}
      {next ? (
        <button type="button" onClick={() => openCard(next, navigate)} className="h-9 max-w-[200px] truncate rounded-full px-3 text-white/90 transition-colors hover:bg-white/10" title="Next card ( ] )">
          Next: {next.title} →
        </button>
      ) : null}
    </div>
  )
}
