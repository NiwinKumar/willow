import { ChevronDown, Download, Sparkles, Trash2, Upload } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'

import { ApiError, deleteShelfStock, retailerShelf, uploadShelfStock, type ShelfCategory, type ShelfView } from '../../../../lib/api'
import { useAuth } from '../../../../lib/useAuth'
import { useRetailData } from '../../context'
import { flagsFor, gapRows, IN_STEP, KIND_TONE, templateCsv } from '../../shelf'
import { sectionPath, useRetailState } from '../../state'
import { Badge, Button, ErrorState, int, Panel, pct, ProductCell, pts, Select, SkeletonPanel, ToolButton } from '../../ui'

/*
 * Shelf vs results (retailer workspace, Market -> Categories; api shelf.py): per category, each measured product's
 * share of use (how much of the category's Willow users use it), or the retailer's own stock when they upload a
 * CSV, against its share of the visible changes. Gemini flags what to act on (api shelf_agent.py, checked); while
 * it works, and when it can't, the fixed flags show and the page asks again. Folded to one line by default.
 */

const POLL_MS = 5000
const POLLS = 24
const OPEN_KEY = 'willow.proof.shelf.open'

function readOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) === '1'
  } catch {
    return false
  }
}
function saveOpen(v: boolean) {
  try {
    localStorage.setItem(OPEN_KEY, v ? '1' : '0')
  } catch {
    /* storage blocked: not remembered */
  }
}

export function ShelfResults({ category: picked, standalone = false }: { category: string; standalone?: boolean }) {
  const { user, loading, continueAsGuest, getIdToken } = useAuth()
  const { filters } = useRetailData()
  const { carry } = useRetailState()
  const [view, setView] = useState<{ key: string; v: ShelfView } | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [open, setOpenState] = useState(() => window.location.hash === '#shelf' || readOpen())
  const [busy, setBusy] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const key = `${filters.cohort}|${filters.range}|${user?.uid ?? ''}`
  const [attempt, setAttempt] = useState(0)

  // The upload belongs to an account: a guest one is made on arrival (as Campaigns does).
  useEffect(() => {
    if (!loading && !user) continueAsGuest().catch(() => setFailed(key))
  }, [loading, user]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!user) return
    let alive = true
    let left = POLLS
    let timer: number | undefined
    const load = (quiet: boolean) =>
      getIdToken()
        .then((t) => retailerShelf(t, filters))
        .then(
          (v) => {
            if (!alive) return
            setView({ key, v })
            setFailed(null)
            if (v.pending && left-- > 0) timer = window.setTimeout(() => void load(true), POLL_MS)
          },
          () => alive && !quiet && setFailed(key),
        )
    void load(false)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [key, attempt]) // eslint-disable-line react-hooks/exhaustive-deps

  const setOpen = (v: boolean) => {
    setOpenState(v)
    saveOpen(v)
  }
  const refresh = () => setAttempt((a) => a + 1)

  const onFile = async (f: File | undefined) => {
    if (!f) return
    if (f.size > 190_000) return toast.error('Keep the file under 190 KB (500 rows).')
    setBusy(true)
    try {
      const out = await uploadShelfStock(await getIdToken(), f.name, await f.text())
      const s = out.stock
      toast(`Stock file read · ${s.matched} products matched${s.unmatched.length ? `, ${s.unmatched.length} not found` : ''}`)
      refresh()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Couldn’t read that file. Try again.')
    } finally {
      setBusy(false)
      if (file.current) file.current.value = ''
    }
  }

  const removeStock = async () => {
    setBusy(true)
    try {
      await deleteShelfStock(await getIdToken())
      toast('Stock file removed · back to share of use')
      refresh()
    } catch {
      toast.error('Couldn’t remove it. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const v = view?.key === key ? view.v : null
  // Standalone (Campaigns → Shelf check): always open, with its own category picker (the one with most flags first).
  const [own, setOwn] = useState('')
  const firstFlagged = v ? ([...v.categories].sort((a, b) => v.flags.filter((f) => f.category === b.category).length - v.flags.filter((f) => f.category === a.category).length)[0]?.category ?? '') : ''
  const category = standalone ? own || firstFlagged : picked
  if (standalone && !open) setOpenState(true)
  if (!v) {
    if (failed === key)
      return (
        <section id="shelf">
          <ErrorState title="Shelf check didn’t load" body="The aggregates it is built from didn’t answer. No flag is shown rather than a guessed one." onRetry={refresh} />
        </section>
      )
    return (
      <div role="status" aria-label="Loading shelf check" aria-busy="true">
        <SkeletonPanel height={120} />
      </div>
    )
  }

  const cat = v.categories.find((c) => c.category === category) ?? null
  const flags = flagsFor(v.flags, category)
  const here = v.flags.filter((f) => f.category === category).length
  const basisWord = v.stock ? 'your stock' : 'share of Willow users'
  const picker = standalone ? (
    <Select label="Category" hideLabel value={category} onChange={setOwn} options={v.categories.map((c) => ({ value: c.category, label: `${c.label} · ${v.flags.filter((f) => f.category === c.category).length} flagged` }))} />
  ) : null

  return (
    <section id="shelf">
      <Panel
        title="Shelf check"
        id="proof-shelf-h"
        meta={
          v.source === 'gemini' ? (
            <Badge tone="outline" title="Gemini chose and explained the flags; every flag's direction and number was checked against the shares.">
              <Sparkles size={12} strokeWidth={1.7} aria-hidden /> Flagged by Gemini
            </Badge>
          ) : v.pending ? (
            <Badge tone="gray" title="Showing the fixed flags until Gemini's are ready.">
              <Sparkles size={12} strokeWidth={1.7} aria-hidden className="animate-pulse" /> Gemini is checking…
            </Badge>
          ) : null
        }
        description={
          open ? (
            // The purpose, always: Gemini's summary is not re-checked against the flags that survive validation.
            'Is each product’s shelf space in line with the results it delivers? Gemini flags what to give more room or less; code checks every flag against the numbers.'
          ) : v.flags.length === 0 && v.pending ? (
            // "0 products to act on" beside "Gemini is checking…" read as a verdict before there was one.
            <>Checking each product’s shelf space against the results it delivers. Shelf = {basisWord}.</>
          ) : v.flags.length === 0 ? (
            <>Nothing to act on: every product’s shelf space is in line with its results. Shelf = {basisWord}.</>
          ) : (
            <>
              <strong>{v.flags.length} {v.flags.length === 1 ? 'product' : 'products'}</strong> to act on
              {here ? `, ${here} in ${cat?.label.toLowerCase() ?? 'this category'}` : ''}. Shelf = {basisWord}.
            </>
          )
        }
        actions={
          standalone ? null : (
            <ToolButton onClick={() => setOpen(!open)} label={open ? 'Hide shelf check' : 'Show shelf check'}>
              <span aria-hidden className="contents">
                <ChevronDown size={14} strokeWidth={1.8} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
                {open ? 'Hide' : 'Show'}
              </span>
            </ToolButton>
          )
        }
        // Without a stock file the strip above already says what "shelf" is; the note would repeat it.
        footnote={open && v.stock ? v.note : undefined}
        flush
      >
        {open ? (
          <div className="flex flex-col">
            <StockBar v={v} cat={cat} busy={busy} onPick={() => file.current?.click()} onRemove={() => void removeStock()} />
            <input ref={file} type="file" accept=".csv,text/csv" className="sr-only" aria-label="Upload a stock or facings CSV" onChange={(e) => void onFile(e.target.files?.[0])} />
            <h3 className="m-0 border-t border-line px-5 pb-1 pt-3.5 text-proof-small font-medium text-ink">
              To act on{flags.length ? ` · ${flags.length}` : ''}
            </h3>
            {flags.length ? (
              <ol className="m-0 list-none p-0 [&>li:first-child]:border-t-0">
                {flags.map((f) => (
                  <li key={`${f.product_id}:${f.kind}`} className="flex flex-col gap-1.5 border-t border-line px-5 py-3.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={KIND_TONE[f.kind]}>{f.label}</Badge>
                      <span className="text-proof-label text-ink-3">{f.category_label}</span>
                    </div>
                    <span className="text-proof-body font-medium text-ink">{f.title}</span>
                    <ProductCell p={{ product: f.product, brand: f.brand, category: f.category, image_url: f.image_url }} to={`${sectionPath('products', f.product_id)}${carry}`} size={28} />
                    <p className="m-0 text-proof-small text-ink-2">{f.reason}</p>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="m-0 px-5 pb-4 pt-1 text-proof-small text-ink-2">Nothing: every product’s shelf space is in line with its results.</p>
            )}
            {cat ? <GapChart cat={cat} flagged={new Set(v.flags.map((f) => f.product_id))} picker={picker} /> : null}
          </div>
        ) : null}
      </Panel>
    </section>
  )
}

function StockBar({ v, cat, busy, onPick, onRemove }: { v: ShelfView; cat: ShelfCategory | null; busy: boolean; onPick: () => void; onRemove: () => void }) {
  const download = () => {
    const url = URL.createObjectURL(new Blob([templateCsv(v.categories)], { type: 'text/csv' }))
    const a = Object.assign(document.createElement('a'), { href: url, download: 'willow-shelf-template.csv' })
    a.click()
    URL.revokeObjectURL(url)
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-pf-bg2 px-5 py-3">
      <span className="text-proof-small text-ink-2">
        {v.stock ? (
          <>
            Using <strong className="font-medium text-ink">{v.stock.filename}</strong> ({int(v.stock.matched)} products{v.stock.unmatched.length ? `, ${v.stock.unmatched.length} not found` : ''})
            {cat?.agreement !== null && cat?.agreement !== undefined ? <> · in {cat.label.toLowerCase()}, your stock and Willow use agree {pct(cat.agreement)}</> : null}.
          </>
        ) : (
          <>Shelf = each product’s share of the category’s Willow users (Willow has no stock data). Upload your facings to use your real shelf.</>
        )}
      </span>
      <span className="flex flex-wrap items-center gap-2">
        <Button size="sm" kind="ghost" onClick={download}>
          <Download size={14} strokeWidth={1.7} aria-hidden /> Template
        </Button>
        <Button size="sm" onClick={onPick} disabled={busy}>
          <Upload size={14} strokeWidth={1.7} aria-hidden /> {v.stock ? 'Replace file' : 'Upload stock CSV'}
        </Button>
        {v.stock ? (
          <Button size="sm" kind="ghost" onClick={onRemove} disabled={busy} label="Remove the stock file">
            <Trash2 size={14} strokeWidth={1.7} aria-hidden />
          </Button>
        ) : null}
      </span>
    </div>
  )
}

/** One category as gap bars: each product's share of the visible changes minus its share of the shelf, in points. */
function GapChart({ cat, flagged, picker }: { cat: ShelfCategory; flagged: Set<string>; picker: ReactNode }) {
  const [all, setAll] = useState(false)
  const { rows, inStep, scale } = gapRows(cat.products, flagged, all)
  const shelfWord = cat.basis === 'stock' ? 'your stock' : 'Willow users'
  const cols = 'grid grid-cols-[minmax(0,1fr)_56px] gap-x-3 sm:grid-cols-[minmax(0,220px)_minmax(0,1fr)_56px]'
  return (
    <div className="flex flex-col gap-3 border-t border-line px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="m-0 text-proof-small font-medium text-ink">{cat.label}: results vs shelf</h3>
          <p className="m-0 text-proof-label text-ink-2">Share of the visible changes minus share of {shelfWord}, per product.</p>
        </div>
        {picker}
      </div>
      {rows.length ? (
        <div className="flex flex-col gap-2.5">
          <div aria-hidden className={`${cols} text-proof-label text-ink-3`}>
            <span className="hidden sm:block" />
            <span className="flex justify-between gap-2">
              <span>← Takes more shelf</span>
              <span>Delivers more →</span>
            </span>
            <span />
          </div>
          <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
            {rows.map((p) => {
              const name = `${p.brand} ${p.product}`
              const w = `${(Math.min(Math.abs(p.gap), scale) / scale) * 50}%`
              const tone = Math.abs(p.gap) < IN_STEP ? 'bg-ink-3/50' : p.gap < 0 ? 'bg-pf-amber' : 'bg-proof-leaf'
              const text = Math.abs(p.gap) < IN_STEP ? 'text-ink-2' : p.gap < 0 ? 'text-pf-amber' : 'text-proof-leaf'
              return (
                <li key={p.product_id} className={`${cols} items-center gap-y-1`} aria-label={`${name}: ${pct(p.shelf_share)} of ${shelfWord}, ${pct(p.results_share)} of the visible changes, ${pts(p.gap)}${p.flagged ? ', flagged' : ''}`}>
                  <span aria-hidden className="col-span-2 flex min-w-0 flex-col sm:col-span-1">
                    <span className={`truncate text-proof-small ${p.flagged ? 'font-medium text-ink' : 'text-ink-2'}`} title={name}>
                      {name}
                    </span>
                    <span className="text-proof-label text-ink-3 tnum">
                      {pct(p.shelf_share)} shelf · {pct(p.results_share)} results{p.flagged ? ' · flagged' : ''}
                    </span>
                  </span>
                  <span aria-hidden className="relative h-2.5">
                    <span className="absolute -inset-y-1 left-1/2 w-px bg-line-strong" />
                    <span className={`absolute inset-y-0 rounded-full transition-[width] duration-300 ${tone} ${p.flagged ? '' : 'opacity-60'}`} style={p.gap < 0 ? { right: '50%', width: w } : { left: '50%', width: w }} />
                  </span>
                  <span aria-hidden className={`text-right text-proof-small tnum ${text}`}>{pts(p.gap)}</span>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
      {inStep > 0 || all ? (
        <div className="flex flex-wrap items-center gap-x-2 text-proof-small text-ink-2">
          {all ? null : (
            <span>
              {rows.length ? `${int(inStep)} more` : `All ${int(inStep)}`} {inStep === 1 ? 'product is' : 'products are'} in step: results within 1 pt of shelf.
            </span>
          )}
          <Button size="sm" kind="ghost" onClick={() => setAll(!all)}>
            {all ? 'Show only the gaps' : `Show all ${int(cat.products.length)}`}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
