import { forwardRef, useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { ChevronLeft, ChevronRight, List, X } from 'lucide-react'

import { SegmentedControl } from '../../components/ui/SegmentedControl'
import { Sheet } from '../../components/ui/Sheet'
import type { MetricId, Session, ViewName } from '../../data/types'
import type { SessionView } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { METRIC_META } from '../../lib/metrics'
import { MOLE_NOTE } from '../../lib/spotLabels'
import { leftOutPhotos, readableWarnings } from '../../lib/warnings'
import { photoExpired, siteHasSpots } from './model'
import { frameFor, photoSize, toPct, type Box } from './frame'
import { PhotoFrame } from './PhotoFrame'
import { regionItems, type RegionItem } from './regions'
import { spotItems, spotKindName, spotKinds, spotLabelLine, spotMeta, type SpotItem } from './spots'
import { useHoldCompare } from './useHoldCompare'
import { useImageStatus } from './useImageStatus'
import { candidateView, GROUP_LABEL, shownViews, VIEW_LABEL, VIEW_ORDER, viewSession } from './views'

type Overlay = 'spots' | 'redness' | 'areas' | 'none'
const OVERLAY_LABEL: Record<Overlay, string> = { spots: 'Spots', redness: 'Redness', areas: 'Areas', none: 'None' }

const fine = () => typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches

type Props = {
  session: Session
  /** The baseline this check-in is compared with: hold the photo to see it in place. */
  baseline?: Session | null
  /** GET /v1/sessions/{id} for this session (redness overlay, spot crops), when it has loaded. */
  view?: SessionView | null
  /** Metric ids in the order the Result lists them (goal order). */
  order?: MetricId[]
  onOpenMetric?: (id: MetricId) => void
  /** A reading tile the person is pointing at beside the photo: the areas it is measured in light up. */
  focusMetric?: MetricId | null
}

/** Side photos measure only the marks on their cheek and jaw; tone, glow and the rest come from the front photo. */
const SIDE_METRICS: MetricId[] = ['pigment_spots', 'blemishes']

/**
 * The reference photo with what the engine found on it, in one card of a fixed size (the photo never changes height
 * with the view, the overlay or the list): spot candidates as numbered rings, the redness map, the measured regions
 * (tap one for its metrics) or nothing. Tap a ring, or step with ‹ ›, for that spot's close-up on the photo itself.
 * Under the photo the spots in one line by kind (tap a kind to show only those rings) and "All N" for the full list
 * in a drawer. Hold the photo (or B) to see the baseline in place. A check-in with cheek photos has a glass Front
 * face / Left cheek / Right cheek toggle; each photo shows its own spots, redness and areas.
 */
export const PhotoPanel = forwardRef<HTMLElement, Props>(function PhotoPanel({ session, baseline = null, view = null, order = [], onOpenMetric, focusMetric = null }, ref) {
  const [overlayPick, setOverlay] = useState<Overlay | null>(null)
  const [showHidden, setShowHidden] = useState(false)
  const [picked, setPicked] = useState<{ sid: string; n: number } | null>(null)
  const [kindPick, setKind] = useState<{ sid: string; name: string } | null>(null)
  const [region, setRegion] = useState<{ sid: string; key: string } | null>(null)
  const [listOpen, setListOpen] = useState(false)
  const [viewPick, setViewPick] = useState<{ sid: string; v: ViewName } | null>(null)

  // The single-session view belongs to this session only (it may still be the previous one while scrubbing).
  const own = view?.session.id === session.id ? view.session : null
  const signedViews = useMemo(() => own?.views ?? [], [own])
  const views = useMemo(() => shownViews(session.result, signedViews), [session.result, signedViews])
  const multi = views.length > 1
  const allItems = useMemo(() => spotItems(session), [session])
  // Which photo is on the stage: the one picked, else the front.
  const wanted = viewPick?.sid === session.id ? viewPick.v : null
  const rv = multi ? (views.find((v) => v.view === wanted) ?? views[0]) : null
  const active: ViewName = rv?.view ?? 'front'
  const sv = rv ? signedViews.find((v) => v.view === rv.view) : undefined
  const shown = useMemo(() => (rv && sv ? viewSession(session, rv, sv.preview) : session), [session, rv, sv])
  const pickView = (v: ViewName) => setViewPick({ sid: session.id, v })

  const labelsMissing = allItems.length > 0 && !Object.keys(session.label_details ?? {}).length
  const listed = allItems.filter((it) => showHidden || !it.hidden)
  const skin = allItems.filter((it) => !it.hidden)
  const kinds = useMemo(() => spotKinds(listed, labelsMissing), [listed, labelsMissing])
  const kind = kindPick?.sid === session.id && kinds.some((k) => k.name === kindPick.name) ? kindPick.name : null
  const inKind = (it: SpotItem) => !kind || spotKindName(it, labelsMissing) === kind
  // The rings on the photo shown: its own view, the kind picked, hair and artefacts only when asked for.
  const visible = listed.filter((it) => candidateView(it.c) === active && inKind(it))
  // ‹ › steps through every listed spot of the kind picked, across the photos.
  const stepList = listed.filter(inKind)
  const selN = picked?.sid === session.id ? picked.n : null
  const sel = listed.find((it) => it.n === selN) ?? null
  const box = useMemo(() => frameFor(shown.site, shown.result, photoSize(shown), active), [shown, active])
  const regions = useMemo(() => regionItems(shown, order, active === 'front' ? undefined : SIDE_METRICS), [shown, order, active])
  // Picking a spot shows the photo it is on, with the Spots overlay.
  const pick = (it: SpotItem | null) => {
    if (!it) return setPicked(null)
    setPicked({ sid: session.id, n: it.n })
    if (multi && candidateView(it.c) !== active) pickView(candidateView(it.c))
    if (overlayPick && overlayPick !== 'spots') setOverlay('spots')
  }
  const step = (d: 1 | -1) => {
    if (!stepList.length) return
    const i = sel ? stepList.findIndex((it) => it.n === sel.n) : -1
    pick(stepList[(i + d + stepList.length) % stepList.length])
  }
  const spotsHere = siteHasSpots(session.site)
  const expired = !session.preview && photoExpired(session)
  const missing = expired ? 'Photos are deleted 30 days after upload. The measurements stay.' : 'No photo preview for this check-in. The numbers are measured from your photos.'

  const rednessUrl = (sv ? sv.redness_url : own?.overlay_urls?.redness) ?? null
  const crops = own?.crop_urls ?? {}

  // Overlay choices: only what this photo has. "None" whenever there is something to switch off.
  const photoHasSpots = listed.some((it) => candidateView(it.c) === active)
  const choices: Overlay[] = [...(photoHasSpots ? (['spots'] as const) : []), ...(rednessUrl ? (['redness'] as const) : []), ...(regions.length ? (['areas'] as const) : [])]
  const options: Overlay[] = choices.length ? [...choices, 'none'] : []
  const overlay: Overlay = overlayPick && (options.includes(overlayPick) || overlayPick === 'none') ? overlayPick : (choices[0] ?? 'none')
  const redFailed = useImageStatus(overlay === 'redness' ? rednessUrl : null) === 'failed'
  const openRegion = overlay === 'areas' ? (regions.find((r) => region?.sid === session.id && r.key === region.key) ?? null) : null
  // A reading pointed at beside the photo: where it is measured, over whatever overlay is on.
  const focused = focusMetric ? regions.filter((r) => r.metrics.includes(focusMetric)) : []

  // Hold to compare with the baseline photo (its front photo: only on the front view).
  const canCompare = Boolean(active === 'front' && session.preview && baseline && baseline.id !== session.id && baseline.preview && !session.is_baseline)
  const hold = useHoldCompare(canCompare, session.id)
  const baseBox = useMemo(() => (baseline ? frameFor(baseline.site, baseline.result, photoSize(baseline)) : null), [baseline])
  const baseDate = baseline ? fmtDate(baseline.created_at) : ''

  // The close-up sits where it does not cover the spot: over the top of the photo when the spot is low.
  const selPct = sel && candidateView(sel.c) === active ? toPct(box, sel.c.bbox[0] + sel.c.bbox[2] / 2, sel.c.bbox[1] + sel.c.bbox[3] / 2) : null
  const calloutTop = selPct ? (selPct.top > 55 ? (multi ? 'top-[64px]' : 'top-3') : null) : null

  // ← → step through spots while one is open (not while typing or holding a modifier).
  useEffect(() => {
    if (!sel || listOpen) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (e.metaKey || e.ctrlKey || e.altKey || (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) || t?.isContentEditable) return
      if (e.key === 'ArrowRight') step(1)
      else if (e.key === 'ArrowLeft') step(-1)
      else if (e.key === 'Escape') pick(null)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const ring = (it: SpotItem) => {
    const [x, y, w, h] = it.c.bbox
    const p = toPct(box, x + w / 2, y + h / 2)
    if (p.left < 0 || p.left > 100 || p.top < 0 || p.top > 100) return null
    const on = it.n === selN
    return (
      <button
        key={it.n}
        type="button"
        onClick={() => pick(on ? null : it)}
        aria-label={`Spot ${it.n}: ${spotKindName(it, labelsMissing)}`}
        aria-pressed={on}
        // 44px to tap on a touch screen; a mouse gets a tighter target so neighbouring rings stay clickable.
        className="group absolute grid size-7 -translate-x-1/2 -translate-y-1/2 place-items-center pointer-coarse:size-11"
        style={{ left: `${p.left}%`, top: `${p.top}%`, zIndex: on ? 3 : 1 }}
      >
        <span
          className={`grid place-items-center rounded-full border-2 font-semibold text-ink backdrop-blur-[2px] transition-[transform,opacity,width,height] duration-200 group-hover:scale-115 ${on ? 'size-[30px] animate-[wPulse_1.6s_ease-out_infinite] bg-white/80 text-[12px]' : `size-[22px] bg-white/35 text-[10.5px] ${sel ? 'opacity-45' : ''}`}`}
          style={{ borderColor: it.ring }}
        >
          {it.n}
        </span>
      </button>
    )
  }

  return (
    <section ref={ref} aria-label="Reference photo" className="flex scroll-mt-24 flex-col gap-3 rounded-[40px] bg-surface p-3 shadow-[0_30px_70px_-50px_rgba(0,0,0,.35)] squircle">
      {/* The photo's size is set by the room on screen, never by what is drawn on it: a 4:5 frame no taller than the
          viewport allows beside the readings (so the card stays in view while they scroll). */}
      <div className="relative mx-auto w-full lg:w-[min(100%,calc((100dvh-250px)*0.8))]">
        <div className={`relative ${canCompare ? 'touch-pan-y select-none [-webkit-touch-callout:none]' : ''}`} {...(canCompare ? hold.bind : {})}>
          <PhotoFrame session={shown} box={box} alt={`Your ${multi ? `${VIEW_LABEL[active].toLowerCase()} ` : ''}photo from ${fmtDate(session.created_at, { day: 'numeric', month: 'long' })}`} missing={missing}>
            {overlay === 'redness' && rednessUrl ? <RednessLayer url={rednessUrl} box={box} session={shown} /> : null}
            {overlay === 'areas' && !focused.length ? <RegionLayer regions={regions} box={box} open={openRegion?.key ?? null} onPick={(key) => setRegion(openRegion?.key === key ? null : { sid: session.id, key })} /> : null}
            {focused.length ? <FocusLayer regions={focused} box={box} /> : null}
            {overlay === 'spots' && !focused.length ? visible.map(ring) : null}
          </PhotoFrame>
          {hold.armed && baseline && baseBox ? (
            <div aria-hidden={!hold.showBaseline} className={`pointer-events-none absolute inset-0 z-[6] transition-opacity duration-150 ${hold.showBaseline ? 'opacity-100' : 'opacity-0'}`}>
              <PhotoFrame session={baseline} box={baseBox} alt={`Your baseline photo from ${fmtDate(baseline.created_at, { day: 'numeric', month: 'long' })}`} missing="The baseline photo is not available." />
              <span className="absolute top-[18px] left-[18px] rounded-pill bg-lime px-2 py-0.5 font-mono text-[11px] tracking-[.06em] text-ink">BASELINE · {baseDate.toUpperCase()}</span>
            </div>
          ) : null}
        </div>
        {multi ? (
          <div className="absolute top-3.5 left-1/2 z-[7] w-max max-w-[calc(100%-24px)] -translate-x-1/2">
            <SegmentedControl glass size="sm" label="Which photo" options={views.map((v) => ({ value: v.view, label: VIEW_LABEL[v.view] }))} value={active} onChange={pickView} />
          </div>
        ) : null}
        {focusMetric && session.preview ? (
          <span className="pointer-events-none absolute top-3.5 left-3.5 z-[7] flex animate-[wFadeIn_.2s_both] items-center gap-1.5 rounded-pill bg-selected/85 px-3 py-1.5 text-[12px] text-inverse backdrop-blur-[10px]">
            <span aria-hidden className="size-2 rounded-full bg-lime" />
            {focused.length ? `${METRIC_META[focusMetric].label} is measured here` : `${METRIC_META[focusMetric].label}: read across the whole photo`}
          </span>
        ) : null}
        {sel && overlay === 'spots' && !focused.length ? <SpotCallout key={sel.n} it={sel} top={calloutTop} url={crops[sel.c.id] ?? null} labelsMissing={labelsMissing} index={stepList.findIndex((x) => x.n === sel.n)} total={stepList.length} onStep={step} onClose={() => pick(null)} /> : null}
        {openRegion ? <RegionCard region={openRegion} onOpen={onOpenMetric} onClose={() => setRegion(null)} /> : null}
        {session.preview && overlay === 'redness' ? (
          <span className="pointer-events-none absolute bottom-[68px] left-3.5 z-[5] max-w-[calc(100%-28px)] rounded-[16px] bg-white/85 px-3 py-2 text-[12px] leading-[1.35] backdrop-blur-[8px]">
            {redFailed ? 'The redness map could not be loaded. Reload the page to try again.' : 'Marked: where the camera sees more red than your usual skin. Not a medical assessment.'}
          </span>
        ) : null}
        {session.preview && options.length ? <OverlayPicker options={options} value={overlay} onChange={setOverlay} /> : null}
      </div>

      {spotsHere ? (
        <SpotsBar
          total={skin.length}
          kinds={kinds}
          kind={kind}
          none={!allItems.length}
          multi={multi}
          labelsMissing={labelsMissing}
          onKind={(name) => {
            setKind(name === kind ? null : { sid: session.id, name })
            if (name !== kind) setPicked(null)
            if (overlayPick && overlayPick !== 'spots') setOverlay('spots')
          }}
          onList={() => setListOpen(true)}
        />
      ) : null}

      <div className="mx-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-ink/10 pt-2.5 pb-1">
        {canCompare ? (
          <button type="button" aria-pressed={hold.pinned} onClick={hold.toggle} title={fine() ? 'Or hold the photo, or hold B' : 'Or press and hold the photo'} className={`flex min-h-10 items-center gap-2 rounded-pill px-3.5 text-[13px] transition-colors ${hold.pinned ? 'bg-selected text-inverse' : 'bg-sunken text-ink hover:bg-muted'}`}>
            <span aria-hidden className={`size-2.5 rounded-full ${hold.pinned ? 'bg-lime' : 'border-[1.5px] border-ink/40'}`} />
            Show baseline · {baseDate}
          </button>
        ) : (
          <span className="text-[12.5px] text-ink-2">Your photo · {fmtDate(session.created_at)}</span>
        )}
        <QualityLine session={session} />
      </div>
      <span className="sr-only" role="status">
        {hold.comparing ? `Showing your baseline photo from ${fmtDate(baseline!.created_at, { day: 'numeric', month: 'long' })}.` : ''}
      </span>

      {spotsHere ? (
        <Sheet open={listOpen} onClose={() => setListOpen(false)} title={`Detected spots · ${skin.length}`} variant="side" size="md">
          <SpotList
            groups={multi ? VIEW_ORDER.filter((v) => views.some((x) => x.view === v)).map((v) => ({ v, items: listed.filter((it) => candidateView(it.c) === v) })) : [{ v: 'front' as ViewName, items: listed }]}
            multi={multi}
            selN={selN}
            crops={crops}
            labelsMissing={labelsMissing}
            hasHidden={allItems.some((it) => it.hidden)}
            showHidden={showHidden}
            onShowHidden={() => setShowHidden((v) => !v)}
            onPick={(it) => {
              setKind(null)
              pick(it)
              setListOpen(false)
            }}
          />
        </Sheet>
      ) : null}
    </section>
  )
})

/** One line under the photo: the total, the kinds as filter chips (largest first), and the full list. */
function SpotsBar({ total, kinds, kind, none, multi, labelsMissing, onKind, onList }: { total: number; kinds: { name: string; items: SpotItem[] }[]; kind: string | null; none: boolean; multi: boolean; labelsMissing: boolean; onKind: (name: string) => void; onList: () => void }) {
  const [more, setMore] = useState(false)
  const shownKinds = more ? kinds : kinds.slice(0, 3)
  return (
    <div className="flex flex-col gap-2.5 px-2">
      {/* the count and the full list on one line; the kinds as filters under it; the note last, quiet */}
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-baseline gap-2">
          <span className="font-dot text-[24px] leading-none font-extrabold text-ink tnum">{total}</span>
          <span className="text-[14px]">{total === 1 ? 'spot found' : 'spots found'}</span>
          {none ? <span className="text-[13px] text-ink-2">{`None on ${multi ? 'these photos' : 'this photo'}.`}</span> : null}
        </span>
        {!none ? (
          <button type="button" onClick={onList} aria-haspopup="dialog" className="flex min-h-9 shrink-0 items-center gap-1.5 rounded-pill px-3.5 text-[13px] text-ink shadow-[inset_0_0_0_1px_var(--line-strong)] transition-colors hover:bg-ink/5">
            <List size={14} strokeWidth={2} aria-hidden />
            See all {total}
          </button>
        ) : null}
      </div>
      {kinds.length ? (
        <div role="group" aria-label="Show one kind of spot" className="flex flex-wrap items-center gap-1.5">
          {shownKinds.map((k) => {
            const on = kind === k.name
            return (
              <button
                key={k.name}
                type="button"
                aria-pressed={on}
                onClick={() => onKind(k.name)}
                title={on ? 'Show every spot' : `Show only ${k.name.toLowerCase()} on the photo`}
                className={`flex min-h-8 items-center gap-1.5 rounded-pill px-3 text-[12.5px] transition-colors duration-200 ${on ? 'bg-selected text-inverse' : 'bg-sunken text-ink hover:bg-muted'}`}
              >
                <span aria-hidden className="size-2 rounded-full border-[1.5px]" style={{ borderColor: k.items[0].ring }} />
                {k.name}
                <span className={`tnum ${on ? 'text-white/70' : 'text-ink-2'}`}>{k.items.length}</span>
              </button>
            )
          })}
          {kinds.length > 3 ? (
            <button type="button" onClick={() => setMore((m) => !m)} aria-expanded={more} className="min-h-8 rounded-pill px-2.5 text-[12.5px] text-ink-2 underline underline-offset-2">
              {more ? 'Fewer' : `+${kinds.length - 3} more`}
            </button>
          ) : null}
        </div>
      ) : null}
      <p className="m-0 flex gap-1.5 text-[12px] leading-[1.45] text-ink-2">
        <span aria-hidden>ⓘ</span>
        <span>
          {labelsMissing ? 'AI names weren’t available this time.' : 'Names are AI suggestions, not diagnoses.'} Moles aren’t assessed: {MOLE_NOTE.charAt(0).toLowerCase() + MOLE_NOTE.slice(1)}
        </span>
      </p>
    </div>
  )
}

/** One spot opened on the photo: its crop, its name and where it is, with the next and previous spots. */
function SpotCallout({ it, url, top, labelsMissing, index, total, onStep, onClose }: { it: SpotItem; url: string | null; top: string | null; labelsMissing: boolean; index: number; total: number; onStep: (d: 1 | -1) => void; onClose: () => void }) {
  const nav = 'grid size-9 shrink-0 place-items-center rounded-full text-white/85 transition-colors hover:bg-white/12'
  return (
    <div role="group" aria-label={`Spot ${it.n}`} className={`absolute inset-x-3 ${top ?? 'bottom-[64px]'} z-[8] flex animate-[wRise_.3s_both] items-center gap-3 rounded-[22px] bg-[#141414]/88 p-2 pr-1.5 text-inverse shadow-[0_18px_40px_-18px_rgba(0,0,0,.7)] backdrop-blur-[14px]`}>
      <SpotCrop key={it.c.id} url={url} n={it.n} ring={it.ring} size={52} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[14px]">
          <span className="text-white/60 tnum">{it.n} · </span>
          {spotKindName(it, labelsMissing)}
        </span>
        <span className="truncate text-[12px] text-white/70">{spotLabelLine(it, labelsMissing)}</span>
        {it.agree ? (
          <span className="flex items-center gap-1.5 text-[11.5px] text-white/65">
            <span aria-hidden className="flex gap-[3px]">
              {Array.from({ length: it.agree.of }, (_, i) => (
                <span key={i} className={`size-1.5 rounded-full ${i < it.agree!.seen ? 'bg-lime' : 'bg-white/20'}`} />
              ))}
            </span>
            Seen in {it.agree.seen} of {it.agree.of} photos
          </span>
        ) : null}
      </span>
      {total > 1 ? (
        <span className="flex shrink-0 items-center">
          <button type="button" onClick={() => onStep(-1)} aria-label="Previous spot" className={nav}>
            <ChevronLeft size={16} aria-hidden />
          </button>
          <span className="min-w-[44px] text-center font-mono text-[11px] text-white/60 tnum" aria-live="polite">
            {index + 1}/{total}
          </span>
          <button type="button" onClick={() => onStep(1)} aria-label="Next spot" className={nav}>
            <ChevronRight size={16} aria-hidden />
          </button>
        </span>
      ) : null}
      <button type="button" onClick={onClose} aria-label="Close spot" className={nav}>
        <X size={15} aria-hidden />
      </button>
    </div>
  )
}

/** The full list, in a drawer: compact rows grouped by photo, each opening that spot on the photo. */
function SpotList({ groups, multi, selN, crops, labelsMissing, hasHidden, showHidden, onShowHidden, onPick }: { groups: { v: ViewName; items: SpotItem[] }[]; multi: boolean; selN: number | null; crops: Record<string, string>; labelsMissing: boolean; hasHidden: boolean; showHidden: boolean; onShowHidden: () => void; onPick: (it: SpotItem) => void }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-[13.5px] leading-[1.45] text-ink-2">Tap a spot to see it on your photo. Names are AI suggestions about appearance, not diagnoses. Moles are not assessed. {MOLE_NOTE}</p>
      {hasHidden ? (
        <label className="flex min-h-11 cursor-pointer items-center justify-between gap-2.5 rounded-[16px] bg-sunken px-3.5 text-[14px]">
          Show hair and artefacts
          <input type="checkbox" role="switch" checked={showHidden} onChange={onShowHidden} className="size-[20px] accent-[var(--text-primary)]" />
        </label>
      ) : null}
      {groups.map((g) => (
        <div key={g.v} role="group" aria-label={`${GROUP_LABEL[g.v]}: ${g.items.length} ${g.items.length === 1 ? 'spot' : 'spots'}`} className="flex flex-col">
          {multi ? (
            <span aria-hidden className="flex items-baseline justify-between px-1 pt-2 pb-1 text-[12.5px] text-ink-2">
              {GROUP_LABEL[g.v]}
              <span className="font-mono tnum">{g.items.length}</span>
            </span>
          ) : null}
          {!g.items.length ? <span className="px-1 pb-1 text-[13px] text-ink-2">No spots found on this photo.</span> : null}
          <ul className="m-0 flex list-none flex-col p-0">
            {g.items.map((it) => (
              <li key={it.n}>
                <button type="button" aria-pressed={it.n === selN} onClick={() => onPick(it)} className={`flex min-h-12 w-full items-center gap-3 rounded-[14px] px-2 py-1.5 text-left transition-colors ${it.n === selN ? 'bg-sunken' : 'hover:bg-ink/4'}`}>
                  {crops[it.c.id] ? (
                    <SpotCrop url={crops[it.c.id]} n={it.n} ring={it.ring} size={34} />
                  ) : (
                    <span className="grid size-[34px] shrink-0 place-items-center rounded-full border-2 text-[11.5px] tnum" style={{ borderColor: it.ring }}>
                      {it.n}
                    </span>
                  )}
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[14px]">
                      <span className="text-ink-2 tnum">{it.n} · </span>
                      {spotKindName(it, labelsMissing)}
                    </span>
                    <span className="truncate text-[12px] text-ink-2">{spotMeta(it)}</span>
                  </span>
                  <ChevronRight size={14} className="shrink-0 text-ink-2" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}

/** Where a reading is measured, lit while its tile is pointed at (not interactive). */
export function FocusLayer({ regions, box }: { regions: RegionItem[]; box: Box }) {
  return (
    <svg aria-hidden viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} preserveAspectRatio="xMidYMid slice" className="pointer-events-none absolute inset-0 z-[2] size-full animate-[wFadeIn_.2s_both]">
      {regions.map((r) => (
        <g key={r.key}>
          <polygon points={r.points} fill="rgba(220,242,75,.28)" stroke="rgba(18,18,18,.45)" strokeWidth={4} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          <polygon points={r.points} fill="none" stroke="var(--signal-baseline, #DCF24B)" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        </g>
      ))}
    </svg>
  )
}

/** Which photos were used and the engine's notes, as one line (the notes open on request). */
export function QualityLine({ session }: { session: Session }) {
  const r = session.result
  if (!r) return null
  const left = leftOutPhotos(r)
  const notes = readableWarnings(r)
  const all = r.quality.passed && r.frames_used === session.n_frames
  const title = left ? (r.frames_used === 1 ? `Only 1 of ${session.n_frames} photos used` : `${r.frames_used} of ${session.n_frames} photos used`) : all ? (session.n_frames === 1 ? 'Photo usable' : `All ${session.n_frames} photos usable`) : 'Photo quality'
  const extra = [left, ...notes].filter((x): x is string => Boolean(x))
  if (!extra.length)
    return (
      <span className="flex items-center gap-1.5 text-[12.5px] text-ink-2">
        <span aria-hidden className={`size-2 rounded-full ${all ? 'bg-willow-500' : 'bg-ink/30'}`} />
        {title}
      </span>
    )
  return (
    <details className="group text-[12.5px] text-ink-2 open:basis-full">
      <summary className="flex min-h-8 cursor-pointer list-none items-center justify-end gap-1.5 [&::-webkit-details-marker]:hidden">
        <span aria-hidden className={`size-2 rounded-full ${left ? 'bg-[var(--action-primary)]' : all ? 'bg-willow-500' : 'bg-ink/30'}`} />
        {title} · {extra.length === 1 ? '1 note' : `${extra.length} notes`}
        <ChevronRight size={13} aria-hidden className="transition-transform group-open:rotate-90" />
      </summary>
      <ul className="m-0 mt-1 flex list-none flex-col gap-1 rounded-[16px] bg-sunken px-3.5 py-2.5 text-[13px] leading-[1.45] text-ink">
        {extra.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
    </details>
  )
}

/** Spots / Redness / Areas / None, the design's glass radiogroup at the foot of the photo. Arrow keys move. */
function OverlayPicker({ options, value, onChange }: { options: Overlay[]; value: Overlay; onChange: (o: Overlay) => void }) {
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!d) return
    e.preventDefault()
    const el = e.currentTarget
    const next = options[(options.indexOf(value) + d + options.length) % options.length]
    onChange(next)
    requestAnimationFrame(() => el.querySelector<HTMLElement>('[aria-checked="true"]')?.focus())
  }
  return (
    <div role="radiogroup" aria-label="Show on the photo" onKeyDown={move} className="absolute bottom-4 left-1/2 z-[5] flex max-w-[calc(100%-24px)] -translate-x-1/2 gap-[3px] rounded-pill bg-white/75 p-1 backdrop-blur-[16px]">
      {options.map((o) => (
        <button
          key={o}
          type="button"
          role="radio"
          aria-checked={value === o}
          tabIndex={value === o ? 0 : -1}
          onClick={() => onChange(o)}
          className={`min-h-10 rounded-pill px-3.5 text-[13px] whitespace-nowrap transition-colors max-[360px]:px-2.5 ${value === o ? 'bg-selected text-inverse' : 'text-ink'}`}
        >
          {OVERLAY_LABEL[o]}
        </button>
      ))}
    </div>
  )
}

/**
 * The engine's redness map (a PNG with alpha, the same pixel size and orientation as the photo), drawn in the
 * photo's own coordinates through the same frame crop.
 */
function RednessLayer({ url, box, session }: { url: string; box: Box; session: Session }) {
  const size = photoSize(session)
  return (
    <svg aria-hidden viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} preserveAspectRatio="xMidYMid slice" className="pointer-events-none absolute inset-0 size-full animate-[wFadeIn_.3s_both]">
      <image href={url} width={size.width} height={size.height} preserveAspectRatio="xMidYMid slice" />
    </svg>
  )
}

/** The measured regions as outlines; each is a button that opens what was measured there. */
function RegionLayer({ regions, box, open, onPick }: { regions: RegionItem[]; box: Box; open: string | null; onPick: (key: string) => void }) {
  const key = (e: KeyboardEvent<SVGPolygonElement>, k: string) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    onPick(k)
  }
  return (
    <svg viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} preserveAspectRatio="xMidYMid slice" className="absolute inset-0 z-[2] size-full animate-[wFadeIn_.3s_both]" role="group" aria-label="Measured areas">
      {regions.map((r) => {
        const on = r.key === open
        return (
          <g key={r.key}>
            {/* A dark edge under the light one keeps the outline visible on any skin tone and background. */}
            <polygon points={r.points} fill="none" stroke="rgba(18,18,18,.45)" strokeWidth={on ? 4.5 : 3.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" pointerEvents="none" />
            <polygon
              points={r.points}
              role="button"
              tabIndex={0}
              aria-pressed={on}
              aria-label={`${r.label}: ${r.metrics.length ? r.metrics.map((id) => METRIC_META[id].label).join(', ') : 'nothing measured here this time'}`}
              onClick={(e) => {
                e.stopPropagation()
                onPick(r.key)
              }}
              onKeyDown={(e) => key(e, r.key)}
              fill={on ? 'rgba(255,255,255,.34)' : 'rgba(255,255,255,.08)'}
              strokeWidth={on ? 2.5 : 1.5}
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              className="cursor-pointer stroke-white outline-none transition-[fill,stroke] duration-200 hover:fill-white/20 focus-visible:fill-white/25 focus-visible:stroke-[var(--focus-ring)] focus-visible:[stroke-width:3]"
            />
          </g>
        )
      })}
    </svg>
  )
}

/** What was measured in the tapped region, each metric opening its detail. */
function RegionCard({ region, onOpen, onClose }: { region: RegionItem; onOpen?: (id: MetricId) => void; onClose: () => void }) {
  return (
    <div role="group" aria-label={region.label} className="absolute inset-x-3 bottom-[64px] z-[8] flex animate-[wRise_.3s_both] flex-col gap-2 rounded-[22px] bg-white/90 py-2.5 pr-2 pl-4 shadow-[0_18px_40px_-18px_rgba(0,0,0,.45)] backdrop-blur-[14px]">
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[15px]">{region.label}</span>
          <span className="text-[13px] text-ink-2">{region.metrics.length ? 'Measured here' : 'Nothing measured here this time'}</span>
        </span>
        <button type="button" onClick={onClose} aria-label={`Close ${region.label}`} className="grid size-11 shrink-0 place-items-center rounded-full text-[16px] text-ink-2 hover:bg-sunken">
          <span aria-hidden>✕</span>
        </button>
      </div>
      {region.metrics.length ? (
        <div className="flex flex-wrap gap-1.5 pb-1">
          {region.metrics.map((id) => (
            <button key={id} type="button" onClick={() => onOpen?.(id)} className="flex min-h-10 items-center gap-1.5 rounded-pill bg-selected px-3.5 text-[13px] text-inverse">
              {METRIC_META[id].label}
              <span aria-hidden>→</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** The engine's tight crop of a spot (signed by the api), else the design's drawn placeholder. */
function SpotCrop({ url, n, ring, size = 76 }: { url: string | null; n: number; ring: string; size?: number }) {
  const [failed, setFailed] = useState(false)
  const cls = 'shrink-0 rounded-full border-2 shadow-[0_0_0_4px_rgba(255,255,255,.06)]'
  const dim = { width: size, height: size, borderColor: ring }
  if (url && !failed) return <img src={url} alt={`Close-up of spot ${n}`} width={size} height={size} loading="lazy" decoding="async" onError={() => setFailed(true)} className={`${cls} bg-white/10 object-cover`} style={dim} />
  return <span aria-hidden className={cls} style={{ ...dim, background: 'radial-gradient(circle at 50% 50%, #6E4636 0%, #8A5D48 40%, #3A2A24 80%)' }} />
}

