import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { useShell } from '../../components/shell/ShellContext'
import { Button } from '../../components/ui/Button'
import { Sheet } from '../../components/ui/Sheet'
import { WillowLoader } from '../../components/willow/WillowLoader'
import { useOwner, useRoutine, useSpotCheckIns } from '../../data/hooks'
import type { ViewName } from '../../data/types'
import { useData } from '../../data/useData'
import type { SpotCheckIn, SpotCheckInView } from '../../lib/api'
import { MOLE_NOTE } from '../../lib/spotLabels'
import { AREA_LABEL, VIEW_LABEL, areaBox, countLine, dayLabel, markNear, shownWeeks, viewOf, viewsOf, type Box } from '../../lib/spotDiary'
import { GONE_AFTER, alignPlace, closeUp, episode, followSpot, pxPerMm, whileThere, type Sighting } from '../../lib/spotFollow'
import { entryName } from '../routine/routineModel'
import { Crumb, Page, StatusCard } from './parts'

const RING = { blemish: 'var(--willow-400)', spot: 'var(--aura-apricot)' } as const

/** The mark being followed: the one tapped (photo pixels of that check-in's view). */
type Pick = { id: string; view: ViewName; x: number; y: number }

/**
 * The spot diary (`/spots`, api GET /v1/spots/check-ins): your check-ins, in order. Pick one (or two to compare),
 * look at each photo (front, left cheek, right cheek) with every blemish and dark spot it counted, and tap one to
 * follow that mark across the check-ins. Counts are the check-in's own, as Progress shows them; following a mark
 * adds no "appeared" or "faded" totals. Live accounts only.
 */
export default function SpotsPage() {
  return <SpotDiaryBody />
}

/**
 * The spot diary itself: on its own page (/spots), or as the "Spot diary" mode of Progress › Face (`embedded`: no
 * page, crumb or title, the Face tab's header says where you are).
 */
export function SpotDiaryBody({ embedded = false }: { embedded?: boolean }) {
  const owner = useOwner()
  const shell = useShell()
  const q = useSpotCheckIns()
  const listed = useMemo(() => q.data?.check_ins ?? [], [q.data])
  const [picked, setPicked] = useState<string[]>([])
  const [comparing, setComparing] = useState(true) // opens on the last two check-ins side by side
  const [all, setAll] = useState(false)
  const [view, setView] = useState<ViewName>('front')
  const weeks = useHeldPhotos(listed, view)
  const [spot, setSpot] = useState<Pick | null>(null) // the tapped mark, while its sheet is open
  const [missed, setMissed] = useState(false) // the last tap was not on a ring

  const crumb = <Crumb to="/progress" back="Progress" here="Spot diary" />
  const frame = (children: ReactNode) =>
    embedded ? (
      <div className="flex flex-col gap-4">{children}</div>
    ) : (
      <Page label="Spot diary">
        {crumb}
        {children}
      </Page>
    )
  if (!owner)
    return frame(
      <>
        <StatusCard title="The spot diary shows your own spots." body="It needs your own face check-ins, so it isn't part of the demo. Sign in and check in a few times to see it fill in." />
      </>
    )
  if (q.status === 'loading' && !weeks.length) return <WillowLoader inline label="Loading your check-ins" />
  if (q.status === 'error' && !weeks.length)
    return frame(
      <>
        <StatusCard title="Your spot diary did not load" body="Check your connection, then try again." action={<Button onClick={() => void q.refetch()}>Try again</Button>} />
      </>
    )
  if (!weeks.length)
    return frame(
      <>
        <StatusCard
          title="Your spot diary starts with your first face check-in."
          body="Each check-in shows here with every blemish and dark spot on its photos, so you can compare weeks."
          action={
            <Button variant="ink" onClick={() => shell.openCheckIn()}>
              Take a face check-in
            </Button>
          }
        />
      </>
    )

  // the latest check-in unless the person picked; with compare on, two weeks side by side (older first)
  const ids = weeks.map((w) => w.id)
  const latest = comparing ? ids.slice(-2) : ids.slice(-1)
  const chosen = (picked.length ? picked : latest).filter((id) => ids.includes(id))
  const selected = weeks.filter((w) => chosen.includes(w.id)).slice(0, comparing ? 2 : 1)
  const views = viewsOf(selected[selected.length - 1])
  const v = views.includes(view) ? view : (views[0] ?? 'front')
  const follow = (w: SpotCheckIn, x: number, y: number, reach: number) => {
    const photo = viewOf(w, v)
    const m = photo && markNear(photo, x, y, Math.max(reach, pxPerMm(photo) * 3))
    setMissed(!m)
    if (m) setSpot({ id: w.id, view: v, x: m.x, y: m.y })
  }

  const pick = (id: string) => {
    if (!comparing) return setPicked([id])
    setPicked((cur) => {
      const base = cur.length ? cur : latest
      if (base.includes(id)) return base.length > 1 ? base.filter((x) => x !== id) : base
      const next = [...base.slice(-1), id]
      return next.sort((a, b) => ids.indexOf(a) - ids.indexOf(b))
    })
  }
  const list = shownWeeks(weeks, all)

  return frame(
    <>
      {embedded ? null : <div className="flex flex-col gap-1.5">
        <h1 className="m-0 font-serif text-[clamp(30px,3.4vw,44px)] leading-[1] font-normal tracking-[-0.01em]">Your spot diary</h1>
        <p className="m-0 max-w-[640px] text-[15px] leading-[1.45] text-ink-2">Every blemish and dark spot Willow counted, ringed on your photos.</p>
      </div>}

      <section aria-label="Check-ins" className="flex flex-col gap-3 rounded-[32px] bg-surface/80 p-[clamp(16px,2.4vw,24px)] squircle">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[14px]">{comparing ? (picked.length ? 'Comparing two check-ins.' : 'Your last two check-ins, side by side.') : 'One check-in.'} <span className="text-ink-2">{comparing ? 'Tap any two dates to compare them.' : 'Tap a date to see it.'}</span></span>
          <button
            type="button"
            aria-pressed={comparing}
            onClick={() => {
              setComparing((c) => !c)
              setPicked(comparing ? selected.slice(-1).map((w) => w.id) : [])
            }}
            className={`min-h-10 rounded-pill px-4 text-[13.5px] ${comparing ? 'bg-selected text-inverse' : 'bg-white shadow-[inset_0_0_0_1px_var(--line-subtle)]'}`}
          >
            {comparing ? 'Show one check-in' : 'Compare two check-ins'}
          </button>
        </div>
        <div role="group" aria-label="Check-in dates" className="flex flex-wrap gap-2">
          {weeks.length > list.length ? (
            <button type="button" onClick={() => setAll(true)} className="min-h-11 rounded-pill px-3.5 text-[13.5px] text-ink-2 underline underline-offset-4">
              {weeks.length - list.length} earlier
            </button>
          ) : null}
          {list.map((w) => {
            const on = selected.some((s) => s.id === w.id)
            return (
              <button
                key={w.id}
                type="button"
                aria-pressed={on}
                aria-label={`${dayLabel(w.created_at, { day: 'numeric', month: 'long' })}: ${countLine(w.blemishes, w.dark_spots)}`}
                onClick={() => pick(w.id)}
                className={`flex min-h-11 flex-col items-start justify-center rounded-[18px] px-3.5 py-1.5 text-left ${on ? 'bg-selected text-inverse' : 'bg-white shadow-[inset_0_0_0_1px_var(--line-subtle)]'}`}
              >
                <span className="text-[14px] leading-tight">{dayLabel(w.created_at)}</span>
                <span className={`text-[11.5px] leading-tight ${on ? 'text-inverse/75' : 'text-ink-2'}`}>{countLine(w.blemishes, null)}</span>
              </button>
            )
          })}
        </div>
      </section>

      {views.length > 1 ? (
        <div role="tablist" aria-label="Photo" className="flex flex-wrap gap-2">
          {views.map((name) => (
            <button key={name} role="tab" aria-selected={name === v} type="button" onClick={() => setView(name)} className={`min-h-11 rounded-pill px-4 text-[14px] ${name === v ? 'bg-selected text-inverse' : 'bg-white/80 shadow-[inset_0_0_0_1px_var(--line-subtle)]'}`}>
              {VIEW_LABEL[name]}
            </button>
          ))}
        </div>
      ) : null}

      <p aria-live="polite" className="m-0 text-[14px]">
        {missed ? 'No counted spot just there. Tap on one of the rings.' : 'Tap any ringed blemish or dark spot to track that one across your check-ins.'}
      </p>

      <div className={`grid w-full gap-4 ${selected.length > 1 ? 'max-w-[980px] grid-cols-2' : 'max-w-[520px] grid-cols-1'}`}>
        {selected.map((w) => (
          <CheckInPhoto key={w.id} week={w} view={viewOf(w, v)} viewName={v} compact={selected.length > 1} onPick={(x, y, reach) => follow(w, x, y, reach)} />
        ))}
      </div>
      {selected.length > 1 ? <CompareLine a={selected[0]} b={selected[1]} view={v} /> : null}

      {spot && spot.view === v ? <SpotFollow key={`${spot.id}-${spot.x}-${spot.y}`} weeks={weeks} pick={spot} onClose={() => setSpot(null)} /> : null}

      <p className="max-w-[640px] text-[13px] leading-normal text-ink-2">
        Rings show what the engine counted: <span style={{ color: RING.blemish }}>●</span> blemishes, <span style={{ color: RING.spot }}>●</span> dark spots. Moles are never ringed or counted here. {MOLE_NOTE}
      </p>
    </>
  )
}

/**
 * The check-ins with this view's photos held in memory: each is fetched once as the diary opens, and every ring,
 * close-up and strip draws from that copy, so a tapped spot shows at once. A photo that cannot be fetched keeps its
 * own address.
 */
function useHeldPhotos(weeks: SpotCheckIn[], view: ViewName): SpotCheckIn[] {
  const [held, setHeld] = useState<Record<string, string>>({})
  const asked = useRef(new Set<string>())
  const made = useRef<string[]>([])
  useEffect(() => {
    const urls = asked.current
    const copies = made.current
    return () => {
      copies.splice(0).forEach((u) => URL.revokeObjectURL(u))
      urls.clear()
    }
  }, [])
  useEffect(() => {
    for (const w of [...weeks].reverse()) {
      const url = viewOf(w, view)?.photo.url
      if (!url || asked.current.has(url)) continue
      asked.current.add(url)
      void fetch(url, { cache: 'reload' })
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`photo ${r.status}`))))
        .then(async (blob) => {
          const copy = URL.createObjectURL(blob)
          made.current.push(copy)
          const img = new Image()
          img.src = copy
          await img.decode().catch(() => {})
          setHeld((h) => ({ ...h, [url]: copy }))
        })
        .catch(() => asked.current.delete(url))
    }
  }, [weeks, view])
  return useMemo(() => weeks.map((w) => ({ ...w, views: w.views.map((v) => (held[v.photo.url] ? { ...v, photo: { ...v.photo, url: held[v.photo.url] } } : v)) })), [weeks, held])
}

/** One photo of a check-in with every mark it counted, and its counts; tap a ring to follow that mark. */
function CheckInPhoto({ week, view, viewName, compact, onPick }: { week: SpotCheckIn; view: SpotCheckInView | undefined; viewName: ViewName; compact: boolean; onPick: (x: number, y: number, reach: number) => void }) {
  return (
    <figure className="m-0 flex flex-col gap-2">
      {view ? (
        <MarkedPhoto view={view} label={`${VIEW_LABEL[viewName]}, ${dayLabel(week.created_at, { day: 'numeric', month: 'long' })}. Tap a ring to track it.`} onPick={onPick} />
      ) : (
        <div className="grid aspect-[4/5] place-items-center rounded-[28px] bg-sunken p-6 text-center text-[14px] text-ink-2">No {VIEW_LABEL[viewName].toLowerCase()} photo at this check-in</div>
      )}
      <figcaption className="flex flex-col gap-0.5">
        <span className={compact ? 'text-[15px]' : 'text-[17px]'}>
          {dayLabel(week.created_at, { day: 'numeric', month: 'long' })}
          {view && view.blemishes != null ? <span className="text-ink-2"> · {VIEW_LABEL[viewName].toLowerCase()}: {countLine(view.blemishes, view.dark_spots)}</span> : null}
        </span>
        <span className="text-[13px] text-ink-2">Whole check-in, as in Progress: {countLine(week.blemishes, week.dark_spots)}</span>
        {!week.complete ? <span className="text-[12.5px] leading-snug text-ink-2">Measured before every spot was placed on the photo: only some are ringed. The counts are complete.</span> : null}
      </figcaption>
    </figure>
  )
}

/** "Right cheek: 31 → 16 blemishes", from the two photos' own counts. */
function CompareLine({ a, b, view }: { a: SpotCheckIn; b: SpotCheckIn; view: ViewName }) {
  const va = viewOf(a, view)
  const vb = viewOf(b, view)
  const line = (x: number | null | undefined, y: number | null | undefined, word: string) => (x != null && y != null ? `${x} → ${y} ${word}` : null)
  const photo = [line(va?.blemishes, vb?.blemishes, 'blemishes'), line(va?.dark_spots, vb?.dark_spots, 'dark spots')].filter(Boolean)
  const whole = [line(a.blemishes, b.blemishes, 'blemishes'), line(a.dark_spots, b.dark_spots, 'dark spots')].filter(Boolean)
  if (!photo.length && !whole.length) return null
  return (
    <p className="m-0 rounded-[20px] bg-white/70 px-4 py-3 text-[15px] leading-[1.45]">
      {dayLabel(a.created_at)} → {dayLabel(b.created_at)}
      {photo.length ? `, ${VIEW_LABEL[view].toLowerCase()}: ${photo.join(' · ')}` : ''}
      {whole.length ? `${photo.length ? '. Whole face' : ', whole face'}: ${whole.join(' · ')}` : ''}.
    </p>
  )
}

/** A photo (or the `box` part of it) with its marks ringed, in photo pixels. `bare`: no rings of its own. `target`:
 * a place to circle (the spot being followed); `onPick`: tap anywhere to pick a place (photo pixels). */
function MarkedPhoto({ view, box, label, rounded = 'rounded-[28px]', target, onPick, bare }: { view: SpotCheckInView; box?: Box | null; label: string; rounded?: string; target?: { x: number; y: number; r: number } | null; onPick?: (x: number, y: number, reach: number) => void; bare?: boolean }) {
  const W = view.photo.width ?? 1
  const H = view.photo.height ?? 1
  const b = box ?? { x: 0, y: 0, w: W, h: H }
  const unit = Math.max(b.w, b.h) / 300 // stroke widths that read the same on a whole photo and a crop
  const pick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!onPick) return
    const svg = e.currentTarget
    const m = svg.getScreenCTM()
    if (!m) return
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse())
    onPick(pt.x, pt.y, 22 / m.a) // a fingertip: 22 screen pixels, in photo pixels
  }
  return (
    <div className={`relative overflow-hidden bg-sunken squircle ${rounded} ${box ? 'aspect-square' : 'aspect-[4/5]'}`}>
      <svg viewBox={`${b.x} ${b.y} ${b.w} ${b.h}`} preserveAspectRatio="xMidYMid slice" role={onPick ? 'group' : 'img'} aria-label={label} onClick={pick} className={`absolute inset-0 size-full ${onPick ? 'cursor-crosshair' : ''}`}>
        <image href={view.photo.url} width={W} height={H} preserveAspectRatio="xMidYMid slice" />
        {(bare ? [] : view.marks).map((m, i) => (
          <circle
            key={i}
            cx={m.x}
            cy={m.y}
            r={Math.max(m.r * 1.6, unit * 3)}
            fill={onPick ? 'transparent' : 'none'}
            stroke={RING[m.kind]}
            strokeWidth={unit * 1.1}
            {...(onPick
              ? {
                  role: 'button',
                  tabIndex: 0,
                  'aria-label': `Track this ${KIND_WORD[m.kind].toLowerCase()}${m.zone ? `, ${(AREA_LABEL[m.zone] ?? '').toLowerCase()}` : ''}`,
                  className: 'cursor-pointer outline-none hover:[stroke:#fff] focus-visible:[stroke:#fff]',
                  onClick: (e: React.MouseEvent) => {
                    e.stopPropagation()
                    onPick(m.x, m.y, 0)
                  },
                  onKeyDown: (e: React.KeyboardEvent) => {
                    if (e.key !== 'Enter' && e.key !== ' ') return
                    e.preventDefault()
                    onPick(m.x, m.y, 0)
                  },
                }
              : {})}
          />
        ))}
        {target ? (
          <g>
            <circle cx={target.x} cy={target.y} r={target.r} fill="none" stroke="var(--text-primary)" strokeWidth={unit * 5} opacity={0.35} />
            <circle cx={target.x} cy={target.y} r={target.r} fill="none" stroke="#fff" strokeWidth={unit * 2.6} />
          </g>
        ) : null}
      </svg>
    </div>
  )
}

/** One counted mark as a close-up, drawn turned and scaled like the photo it was picked on. */
function CloseUp({ origin, from, view, at, label, className = '' }: { origin: SpotCheckInView; from: { x: number; y: number }; view: SpotCheckInView; at: Sighting; label: string; className?: string }) {
  const c = closeUp(origin, from, view, at)
  const unit = c.box.w / 300
  const r = at.mark ? Math.min(Math.max((at.mark.r * 1.7) / c.scale, c.box.w * 0.08), c.box.w * 0.2) : c.box.w * 0.12
  return (
    <svg viewBox={`${c.box.x} ${c.box.y} ${c.box.w} ${c.box.h}`} role="img" aria-label={label} className={`block aspect-square w-full overflow-hidden bg-sunken ${className}`}>
      <g transform={c.transform}>
        <image href={view.photo.url} width={view.photo.width ?? 1} height={view.photo.height ?? 1} />
      </g>
      <circle cx={0} cy={0} r={r} fill="none" stroke={at.mark ? RING[at.mark.kind] : '#fff'} strokeWidth={unit * 3} strokeDasharray={at.mark ? undefined : `${unit * 8} ${unit * 7}`} />
    </svg>
  )
}

/** Every layer is drawn and only one shown, so moving the slider swaps photo and ring together, at once. */
function Layers({ index, children, className = '' }: { index: number; children: ReactNode[]; className?: string }) {
  return (
    <div className={`grid overflow-hidden squircle ${className}`}>
      {children.map((child, k) => (
        <div key={k} aria-hidden={k !== index} className={`[grid-area:1/1] ${k === index ? '' : 'invisible'}`}>
          {child}
        </div>
      ))}
    </div>
  )
}

const KIND_WORD = { blemish: 'Blemish', spot: 'Dark spot' } as const
/** A check-in's label for the followed spot: what was counted, else (`quiet`) how a check-in without it reads. */
const seenWords = (s: Sighting | null, quiet = 'Less visible') => (s?.mark ? KIND_WORD[s.mark.kind] : quiet)

/**
 * One blemish or dark spot, for as long as it was there: when it started, when it was last detected, its close-up
 * at each check-in of that stretch (with one before and the ones that show it gone), and what the person recorded
 * meanwhile. The place is found with lib/spotFollow; the stretch ends once it is missed GONE_AFTER times in a row.
 */
function SpotFollow({ weeks, pick, onClose }: { weeks: SpotCheckIn[]; pick: Pick; onClose: () => void }) {
  const { rows, start, end, gone, origin, anchor, zone, kind } = useMemo(() => {
    const all = weeks.flatMap((w) => {
      const view = viewOf(w, pick.view)
      return view ? [{ w, view }] : []
    })
    const from = Math.max(0, all.findIndex((r) => r.w.id === pick.id))
    const found = followSpot(all.map((r) => r.view), from, pick.x, pick.y)
    const kept = all.flatMap((r, k) => (found[k] ? [{ ...r, s: found[k]!, tapped: k === from }] : []))
    const tapped = kept.findIndex((r) => r.tapped)
    const life = episode(kept.map((r) => (r.s.mark ? true : r.w.complete ? false : null)), tapped)
    const here = found[from]!
    const place = { x: here.x, y: here.y }
    // one check-in before it started, and enough after its last day to see that it has gone
    const lo = Math.max(0, life.first - 1)
    const shown = kept.slice(lo, life.last + 1 + GONE_AFTER).map((r, k) => {
      const inside = k + lo >= life.first && k + lo <= life.last
      // outside its stretch nothing is taken to be it: the photo is shown at the same place, unmatched
      return inside ? r : { ...r, s: { ...(alignPlace(all[from].view, r.view, place.x, place.y) ?? r.s), mark: null } }
    })
    return { rows: shown, start: life.first - lo, end: life.last - lo, gone: life.gone, origin: all[from].view, anchor: place, zone: here.mark?.zone ?? null, kind: here.mark?.kind ?? 'blemish' }
  }, [weeks, pick])
  const { all: sessions } = useData()
  const routine = useRoutine()
  const [at, setAt] = useState(() => {
    const tapped = rows.findIndex((r) => r.w.id === pick.id)
    return tapped === start ? end : tapped // beside its start: the check-in tapped, or the last that had it
  })
  const i = Math.min(Math.max(at, 0), rows.length - 1)
  const row = rows[i]
  const strip = useRef<HTMLOListElement>(null)
  useEffect(() => {
    const list = strip.current
    const item = list?.children[i] as HTMLElement | undefined
    if (!list || !item) return
    const by = item.getBoundingClientRect().left - list.getBoundingClientRect().left - (list.clientWidth - item.clientWidth) / 2
    list.scrollTo({ left: list.scrollLeft + by })
  }, [i])
  if (!row) return null
  const long = (w: SpotCheckIn) => dayLabel(w.created_at, { day: 'numeric', month: 'long' })
  const stretch = rows.slice(start, end + 1)
  const counted = stretch.filter((r) => r.s.mark).length
  const words = (k: number) => seenWords(rows[k].s, k < start ? 'Not there yet' : 'Less visible')
  const where = zone ? (AREA_LABEL[zone] ?? '').toLowerCase() : VIEW_LABEL[pick.view].toLowerCase()
  const title = `${KIND_WORD[kind]}, ${where}`
  const began = long(rows[start].w)
  const ended = long(rows[end].w)
  const fromFirst = rows[start].w.id === weeks.find((w) => viewOf(w, pick.view))?.id
  const after = gone ? `Less visible after ${ended}.` : end === rows.length - 1 ? 'Still showing at your latest check-in.' : `Less visible since ${ended}. One check-in isn’t enough to tell yet.`
  const notes = whileThere(sessions, (routine.data ?? []).map((e) => ({ name: entryName(e), started_at: e.started_at, ended_at: e.ended_at })), stretch.map((r) => r.w.id), rows[start].w.created_at.slice(0, 10), rows[end].w.created_at.slice(0, 10))
  const crop = (k: number, className?: string) => <CloseUp origin={origin} from={anchor} view={rows[k].view} at={rows[k].s} label={`This spot on ${long(rows[k].w)}: ${words(k).toLowerCase()}`} className={className} />
  const area = (r: (typeof rows)[number]) => (zone ? areaBox(r.view, zone, 0.12) : null)
  return (
    <Sheet open onClose={onClose} title={title} size="lg">
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-0.5">
        <span className="text-[17px]">
          Started {began}. {after}
        </span>
        <span className="text-[13px] text-ink-2">
          Picked up at {counted} of the {stretch.length} {stretch.length === 1 ? 'check-in' : 'check-ins'} in that time.{fromFirst ? ' It was already there at your first check-in, so it may have started earlier.' : ''}
        </span>
      </div>
      <div className="grid max-w-[760px] grid-cols-2 gap-3 sm:grid-cols-3">
        <figure className="col-span-2 m-0 flex w-full max-w-[280px] flex-col gap-1.5 justify-self-center sm:col-span-1 sm:max-w-none">
          <Layers index={i} className="rounded-[24px]">
            {rows.map((r) => (
              <MarkedPhoto key={r.w.id} view={r.view} box={area(r)} label={`Where the spot is on ${long(r.w)}`} rounded="rounded-[24px]" target={{ x: r.s.x, y: r.s.y, r: pxPerMm(r.view) * 4.5 }} bare />
            ))}
          </Layers>
          <figcaption className="text-[14px] leading-tight">
            Where it is
            <span className="block text-[13px] text-ink-2">{long(row.w)}</span>
          </figcaption>
        </figure>
        <figure className="m-0 flex flex-col gap-1.5">
          <div className="overflow-hidden rounded-[24px] squircle">{crop(start)}</div>
          <figcaption className="text-[14px] leading-tight">
            Started {began}
            <span className="block text-[13px] text-ink-2">{words(start)}</span>
          </figcaption>
        </figure>
        <figure className="m-0 flex flex-col gap-1.5">
          <Layers index={i} className="rounded-[24px]">{rows.map((r, k) => <div key={r.w.id}>{crop(k)}</div>)}</Layers>
          <figcaption aria-live="polite" className="text-[14px] leading-tight">
            {long(row.w)}
            <span className="block text-[13px] text-ink-2">{words(i)}</span>
          </figcaption>
        </figure>
      </div>
      <label className="flex max-w-[760px] flex-col gap-1.5 text-[13px] text-ink-2">
        Move through your check-ins
        <input type="range" min={0} max={rows.length - 1} step={1} value={i} onChange={(e) => setAt(Number(e.target.value))} aria-valuetext={long(row.w)} className="w-full accent-[var(--text-primary)]" />
      </label>
      <ol ref={strip} aria-label="This spot from start to end" className="m-0 flex list-none gap-2 overflow-x-auto p-0 pb-1">
        {rows.map((r, k) => (
          <li key={r.w.id} className="w-[104px] shrink-0">
            <button type="button" onClick={() => setAt(k)} aria-pressed={k === i} className={`flex w-full flex-col gap-1 rounded-[18px] p-1 text-left ${k === i ? 'bg-selected text-inverse' : ''}`}>
              {crop(k, 'rounded-[14px]')}
              <span className="px-1 text-[12px] leading-tight">{dayLabel(r.w.created_at)}</span>
              <span className={`flex items-center gap-1 px-1 text-[11px] leading-tight ${k === i ? 'text-inverse/75' : 'text-ink-2'}`}>
                <span aria-hidden style={{ color: r.s.mark ? RING[r.s.mark.kind] : 'currentColor' }}>{r.s.mark ? '●' : '○'}</span>
                {words(k)}
              </span>
            </button>
          </li>
        ))}
      </ol>
      <p className="m-0 text-[12.5px] leading-snug text-ink-2">In a crowded patch Willow can land on a neighbouring spot, so trust your eyes on the close-ups.</p>
      <div className="flex flex-col gap-1 border-t border-ink/10 pt-4">
        <h3 className="m-0 text-[17px] font-normal">While it was there</h3>
        {notes.map((line) => (
          <p key={line} className="m-0 text-[14px] leading-snug">{line}</p>
        ))}
        <p className="m-0 text-[12.5px] leading-snug text-ink-2">From your own records between {began} and {ended}. Happening at the same time isn’t proof of a cause.</p>
      </div>
    </div>
    </Sheet>
  )
}
