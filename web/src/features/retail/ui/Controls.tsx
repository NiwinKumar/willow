import { ChevronDown, Search } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

import { int } from './format'

/**
 * Text tabs with an underline indicator (docs/DESIGN.md Tabs): role tablist/tab, roving tabindex, ←/→/Home/End.
 * `panelId` links each tab to the panel it controls. `count` adds a quiet number after the label.
 */
export function Tabs<T extends string>({ tabs, value, onChange, label, panelId }: { tabs: { id: T; label: ReactNode; count?: number | null }[]; value: T; onChange: (id: T) => void; label: string; panelId?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const move = (e: KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.id === value)
    const j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null
    if (j === null) return
    e.preventDefault()
    const next = tabs[(j + tabs.length) % tabs.length]
    // Every tab is rendered, so focus moves at once (a frame later is skipped in background tabs).
    ref.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus()
    onChange(next.id)
  }
  // Keep the selected tab in view when the row scrolls (phones, deep links to a late tab). Scrolls the row
  // only: scrollIntoView would also move the page to the tab row on load.
  useEffect(() => {
    const row = ref.current
    const tab = row?.querySelector<HTMLElement>(`[data-tab="${value}"]`)
    if (!row || !tab || row.scrollWidth <= row.clientWidth) return
    const left = tab.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft
    if (left < row.scrollLeft) row.scrollLeft = left
    else if (left + tab.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollLeft = left + tab.offsetWidth - row.clientWidth
  }, [value])
  // The underline slides to the chosen tab (measured, so labels of any width work); it appears in place first.
  const bar = useRef<HTMLSpanElement>(null)
  const placed = useRef(false)
  useLayoutEffect(() => {
    const row = ref.current
    const tab = row?.querySelector<HTMLElement>(`[data-tab="${value}"]`)
    const el = bar.current
    if (!row || !tab || !el) return
    const place = () => {
      el.style.transform = `translateX(${tab.offsetLeft}px)`
      el.style.width = `${tab.offsetWidth}px`
    }
    if (!placed.current) {
      el.style.transition = 'none'
      place()
      void el.offsetWidth
      el.style.transition = ''
      placed.current = true
    } else place()
    const ro = new ResizeObserver(place)
    ro.observe(tab)
    return () => ro.disconnect()
  }, [value, tabs.length])
  // A fade at the edge where more tabs are hidden (phones), so a row that scrolls never just looks clipped.
  const [more, setMore] = useState({ left: false, right: false })
  useEffect(() => {
    const row = ref.current
    if (!row) return
    const read = () => {
      const left = row.scrollLeft > 2
      const right = row.scrollLeft + row.clientWidth < row.scrollWidth - 2
      setMore((m) => (m.left === left && m.right === right ? m : { left, right }))
    }
    read()
    row.addEventListener('scroll', read, { passive: true })
    const ro = new ResizeObserver(read)
    ro.observe(row)
    return () => {
      row.removeEventListener('scroll', read)
      ro.disconnect()
    }
  }, [tabs.length])
  return (
    <div className="relative max-w-full">
    <div ref={ref} role="tablist" aria-label={label} onKeyDown={move} className="no-scrollbar relative flex max-w-full gap-6 overflow-x-auto border-b border-line">
      <span ref={bar} aria-hidden className="pointer-events-none absolute bottom-0 left-0 h-0.5 rounded-full bg-ink transition-[transform,width] duration-200 ease-[var(--ease-standard)] motion-reduce:transition-none" />
      {tabs.map((t) => {
        const on = t.id === value
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            data-tab={t.id}
            aria-selected={on}
            aria-controls={panelId}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(t.id)}
            className={`relative flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap border-0 bg-transparent px-0.5 text-proof-body transition-colors duration-150 ${on ? 'text-ink' : 'text-ink-2 hover:text-ink'}`}
          >
            {t.label}
            {t.count !== undefined && t.count !== null ? <span className="rounded-pill bg-sunken px-1.5 text-proof-label text-ink-2 tnum">{int(t.count)}</span> : null}
          </button>
        )
      })}
    </div>
    {more.left ? <span aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-8 bg-gradient-to-r from-surface to-transparent" /> : null}
    {more.right ? <span aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-surface to-transparent" /> : null}
    </div>
  )
}

/**
 * Segmented radio group (Geist Switch): 36 px, arrow keys move, the chosen option raised on a sunken track.
 */
export function Segmented<T extends string>({ label, options, value, onChange, className = '' }: { label: string; options: { value: T; label: string }[]; value: T; onChange: (v: T) => void; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = ref.current
    const el = box?.querySelector<HTMLElement>('[aria-checked="true"]')
    if (!box || !el) return
    if (el.offsetLeft < box.scrollLeft || el.offsetLeft + el.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = el.offsetLeft - 4
  }, [value])
  const move = (e: KeyboardEvent) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!d) return
    e.preventDefault()
    const i = options.findIndex((o) => o.value === value)
    const k = (i + d + options.length) % options.length
    // Focus moves at once (a frame later is skipped in background tabs); the radios render in option order.
    ref.current?.querySelectorAll<HTMLElement>('[role="radio"]')[k]?.focus()
    onChange(options[k].value)
  }
  return (
    <div ref={ref} role="radiogroup" aria-label={label} onKeyDown={move} className={`no-scrollbar flex h-9 max-w-full shrink-0 items-center gap-0.5 overflow-x-auto rounded-ctl border border-line bg-sunken p-[3px] max-sm:h-auto max-sm:flex-wrap max-sm:overflow-visible ${className}`}>
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(o.value)}
            className={`hit44 h-full whitespace-nowrap rounded-[4px] border-0 px-3 text-proof-small max-sm:min-h-10 max-sm:flex-auto transition-colors duration-150 ${on ? 'bg-surface text-ink shadow-[0_0_0_1px_var(--line-subtle),0_1px_2px_rgba(0,0,0,.06)]' : 'bg-transparent text-ink-2 hover:text-ink'}`}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

/** A labelled native select (36 px). Native, so phones get the system picker. */
export function Select<T extends string>({ label, value, options, onChange, hideLabel = false }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; hideLabel?: boolean }) {
  return (
    <label className="inline-flex items-center gap-2 text-proof-small text-ink-2 max-sm:min-w-[150px] max-sm:flex-1">
      <span className={hideLabel ? 'sr-only' : ''}>{label}</span>
      <span className="relative inline-flex max-sm:min-w-0 max-sm:flex-1">
        <select
          value={value}
          onChange={(e) => onChange(e.target.value as T)}
          className="h-9 max-w-[220px] appearance-none truncate max-sm:w-full max-sm:max-w-none rounded-ctl border border-line bg-surface py-0 pl-3 pr-8 text-proof-small text-ink hover:border-line-strong"
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <ChevronDown size={14} strokeWidth={1.6} aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-2" />
      </span>
    </label>
  )
}

/** Toolbar search box (type to filter a table), 36 px, labelled, with the search glyph inside. */
export function SearchField({ label, value, onChange, placeholder, width = 240 }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; width?: number }) {
  return (
    <label className="relative inline-flex items-center max-sm:w-full">
      <span className="sr-only">{label}</span>
      <Search size={15} strokeWidth={1.7} aria-hidden className="pointer-events-none absolute left-3 text-ink-2" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        style={{ width }}
        className="h-9 max-w-full rounded-ctl border border-line bg-surface pl-9 max-sm:!w-full pr-3 text-proof-small text-ink placeholder:text-ink-2 hover:border-line-strong"
      />
    </label>
  )
}
