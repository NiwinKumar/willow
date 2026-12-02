import { useEffect, useState } from 'react'

import type { Session } from '../../data/types'
import { useData } from '../../data/useData'
import { api, type MetricStory, type StoryArea } from '../../lib/api'
import { METRIC_META, unitOf } from '../../lib/metrics'
import { frameFor, photoSize } from './frame'
import { PhotoFrame } from './PhotoFrame'
import { REGION_NAME } from './regions'
import { useLanguage } from '../../lib/language'
import { useAuth } from '../../lib/useAuth'
import { areaStatus, productLine, productStatus, sentence, spotLine, typicalLine, type Status } from './storyParts'

/**
 * "How it moved" for one metric (api GET /v1/sessions/{id}/story/{metric}): a one- or two-sentence intro (how it
 * compares with the start and where, then with last time; Gemini-written and checked, or the same facts written by
 * code), then rows: areas that moved beyond their own range (the rest folded), the busiest areas for spots, and each
 * routine product since it started, with a small copy of the photo marking the areas that changed. Live accounts
 * only (sample data has no stories); hidden when it fails. On a baseline it is "Your baseline" instead,
 * written by code (nothing has moved yet), with the areas where the reading is highest when the story has them.
 */
export function StoryCard({ session, metricId }: { session: Session; metricId: string }) {
  const { getIdToken } = useAuth()
  const { mode } = useData()
  const lang = useLanguage()
  const key = `${session.id}/${metricId}/${lang}`
  // The answer for one session and metric; anything else (a different key) means still loading.
  const [got, setGot] = useState<{ key: string; story: MetricStory | null } | null>(null)

  useEffect(() => {
    if (mode !== 'live') return
    let alive = true
    getIdToken()
      .then((t) => api.metricStory(t, session.id, metricId))
      .then((story) => alive && setGot({ key, story }))
      .catch(() => alive && setGot({ key, story: null }))
    return () => {
      alive = false
    }
  }, [mode, getIdToken, session.id, metricId, key])

  const story = got?.key === key ? got.story : null
  const m = session.result?.metrics.find((x) => x.id === metricId)
  const unit = m ? unitOf(m) : ''
  const state: 'loading' | 'ready' | 'none' = mode !== 'live' ? 'none' : got?.key !== key ? 'loading' : story ? 'ready' : 'none'
  const areas = story?.areas ?? []
  const label = METRIC_META[metricId as keyof typeof METRIC_META]?.label ?? 'This reading'
  // A baseline has nothing to compare: no "how it moved" (it would only say "this is your first check-in"), but
  // where on the face the reading sits at the start, said by code, and what happens next.
  if (session.is_baseline)
    return (
      <section aria-label="Your baseline" className="flex flex-col gap-3 rounded-[28px] bg-sunken px-5 py-[18px]">
        <div className="flex items-start gap-4">
          <span className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className="text-[17px]">Your baseline</span>
            <p className="m-0 text-[15.5px] leading-[1.5]">
              {`${label} from this check-in is your baseline: every later check-in is compared with it. Your next check-in shows how it moves, area by area.`}
              {highest(areas) ? ` At the start it reads highest on your ${highest(areas)}.` : ''}
            </p>
          </span>
          {areas.length > 1 ? <AreaMap session={session} areas={areas} start /> : null}
        </div>
      </section>
    )
  if (state === 'none') return null
  return (
    <section aria-label="How it moved" aria-busy={state === 'loading'} className="flex flex-col gap-3 rounded-[28px] bg-sunken px-5 py-[18px]">
      <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-[17px]">How it moved</span>
        {story?.source === 'gemini' ? <span className="font-mono text-[11px] tracking-[.04em] text-ink-2 uppercase">AI-written · numbers checked against your measurements</span> : null}
      </span>
      {state === 'loading' ? (
        <span className="text-[14px] text-ink-2">Comparing with your last check-in…</span>
      ) : story ? (
        <>
          <div className="flex items-start gap-4">
            <p className="m-0 min-w-0 flex-1 text-[16px] leading-[1.5]">{story.points.join(' ')}</p>
            {areas.length > 1 ? <AreaMap session={session} areas={areas} /> : null}
          </div>
          <StoryDetails story={story} unit={unit} />
        </>
      ) : null}
    </section>
  )
}

/** The one or two areas where a baseline reads highest, in words ("forehead and nose"), when they stand out. */
function highest(areas: StoryArea[]): string | null {
  if (areas.length < 3) return null
  const sorted = [...areas].sort((a, b) => b.value - a.value)
  const median = sorted[Math.floor(sorted.length / 2)].value
  const top = sorted.filter((a) => a.value > median * 1.25).slice(0, 2)
  return top.length ? top.map((a) => a.label.toLowerCase()).join(' and ') : null
}

/** How an area is drawn: what changed beyond its own range stands out; the rest stays quiet. */
function areaLook(a: StoryArea | undefined, start: boolean, top: Set<string>): { fill: string; stroke: string; dash?: string } {
  if (!a) return { fill: 'transparent', stroke: 'rgba(255,255,255,.35)', dash: '4 4' }
  if (start) return top.has(a.area) ? { fill: 'rgba(220,242,75,.42)', stroke: 'var(--signal-baseline)' } : { fill: 'rgba(255,255,255,.08)', stroke: 'rgba(255,255,255,.7)' }
  if (a.verdict_vs_baseline === 'real_change') {
    if (a.way === 'other_way') return { fill: 'rgba(255,106,0,.18)', stroke: 'var(--signal-change)', dash: '5 3' }
    return { fill: a.way === 'improved' ? 'rgba(255,106,0,.42)' : 'rgba(255,106,0,.28)', stroke: 'var(--signal-change)' }
  }
  if (a.verdict_vs_baseline === 'no_band') return { fill: 'transparent', stroke: 'rgba(255,255,255,.6)', dash: '4 4' }
  return { fill: 'rgba(255,255,255,.08)', stroke: 'rgba(255,255,255,.7)' }
}

/**
 * A small copy of this check-in's photo with the story's areas drawn on it (story area ids are the engine's zone
 * names, the same as the photo's regions): which parts of the face moved, at a glance, beside the words.
 */
function AreaMap({ session, areas, start = false }: { session: Session; areas: StoryArea[]; start?: boolean }) {
  const rois = session.result?.rois ?? []
  if (!session.preview || !rois.some((r) => areas.some((a) => a.area === r.name))) return null
  const box = frameFor(session.site, session.result, photoSize(session))
  const byArea = new Map(areas.map((a) => [a.area, a]))
  const sorted = [...areas].sort((a, b) => b.value - a.value)
  const median = sorted[Math.floor(sorted.length / 2)]?.value ?? 0
  const top = new Set(sorted.filter((a) => a.value > median * 1.25).slice(0, 2).map((a) => a.area))
  const moved = areas.filter((a) => a.verdict_vs_baseline === 'real_change')
  const caption = start ? (top.size ? 'Highest at your start' : 'Measured areas') : moved.length ? `${moved.length} of ${areas.length} areas changed` : `All ${areas.length} areas within range`
  return (
    <figure className="m-0 flex w-[118px] shrink-0 flex-col gap-1.5 max-[420px]:w-[96px]">
      <div className="overflow-hidden rounded-[18px] shadow-[0_10px_24px_-16px_rgba(0,0,0,.5)]">
        <PhotoFrame session={session} box={box} alt="" missing="" rounded="rounded-[18px]">
          <svg aria-hidden viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} preserveAspectRatio="xMidYMid slice" className="absolute inset-0 size-full">
            <rect x={box.x} y={box.y} width={box.w} height={box.h} fill="rgba(18,18,18,.22)" />
            {rois
              .filter((r) => r.polygon.length >= 3 && REGION_NAME[r.name])
              .map((r, i) => {
                const look = areaLook(byArea.get(r.name), start, top)
                return <polygon key={`${r.name}${i}`} points={r.polygon.map((p) => `${p[0]},${p[1]}`).join(' ')} fill={look.fill} stroke={look.stroke} strokeWidth={1.5} strokeDasharray={look.dash} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
              })}
          </svg>
        </PhotoFrame>
      </div>
      <figcaption className="text-center text-[11.5px] leading-[1.3] text-ink-2">{caption}</figcaption>
    </figure>
  )
}

const TONE: Record<Status['tone'], string> = { good: 'text-ink', away: 'text-ink', quiet: 'text-ink-2' }

function StatusText({ s }: { s: Status }) {
  return (
    <span className={`flex shrink-0 items-center gap-1.5 text-[13px] ${TONE[s.tone]}`}>
      <span aria-hidden className={s.tone === 'good' ? 'text-[#FF6A1A]' : ''}>
        {s.glyph}
      </span>
      {s.text}
    </span>
  )
}

/**
 * The story's facts as rows: each area against the same area of your baseline (its own normal range), spots by
 * area since the last check-in, and each routine product since it started. Shown only when the api has them.
 */
function StoryDetails({ story, unit }: { story: MetricStory; unit: string }) {
  const areas = story.areas ?? []
  const [allAreas, setAllAreas] = useState(false)
  // areas that moved beyond their own range first; the rest fold into one line until asked for
  const changed = areas.filter((a) => a.verdict_vs_baseline === 'real_change')
  // every area moved the same way: one line says so instead of identical rows
  const sameWay = changed.length === areas.length && new Set(changed.map((a) => a.way)).size === 1
  const shownAreas = allAreas ? areas : sameWay ? [] : changed
  const foldedAreas = areas.length - shownAreas.length
  const foldText = !foldedAreas
    ? ''
    : sameWay
      ? `${areaStatus(changed[0]).text} in all ${areas.length} areas, each beyond its own range · show them`
      : foldedAreas === areas.length
        ? `All ${areas.length} areas within their normal range · show them`
        : `${foldedAreas} other area${foldedAreas === 1 ? '' : 's'} within their normal range · show`
  const allSpots = story.spots?.areas ?? []
  const [moreSpots, setMoreSpots] = useState(false)
  const spots = moreSpots ? allSpots : allSpots.slice(0, 3) // the api lists the busiest first
  const products = story.products.filter((p) => p.since_start || p.use)
  const block = 'flex flex-col gap-2 border-t border-ink/10 pt-3'
  const head = 'text-[13px] text-ink-2'
  const row = 'flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 text-[15px]'
  const num = (v: number | undefined) => (v === undefined ? '' : `${v}${unit && unit !== '°' ? (unit === '%' ? '%' : ` ${unit}`) : unit}`)
  return (
    <>
      {areas.length > 1 ? (
        <div className={block}>
          <span className={head}>By area · against the same area at your start</span>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {shownAreas.map((a) => (
              <li key={a.area} className={row}>
                <span>
                  <span>{sentence(a.label)}</span>
                  <span className="text-ink-2">
                    {' '}
                    {num(a.value)}
                    {a.baseline_value !== undefined ? ` (start ${num(a.baseline_value)})` : ''}
                  </span>
                </span>
                <StatusText s={areaStatus(a)} />
              </li>
            ))}
          </ul>
          {foldedAreas ? (
            <button type="button" onClick={() => setAllAreas(true)} className="self-start text-[13px] text-ink-2 underline underline-offset-2">
              {foldText}
            </button>
          ) : null}
        </div>
      ) : null}
      {spots.length ? (
        <div className={block}>
          <span className={head}>Spots by area · since your last check-in</span>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {spots.map((r) => (
              <li key={r.area} className="flex flex-col text-[15px]">
                <span className={row}>
                  <span>{sentence(r.label)}</span>
                  <span className="text-[13px] text-ink-2">{spotLine(r)}</span>
                </span>
                {typicalLine(r) ? <span className="text-[13px] text-ink-2">{typicalLine(r)}</span> : null}
              </li>
            ))}
          </ul>
          {allSpots.length > spots.length ? (
            <button type="button" onClick={() => setMoreSpots(true)} className="self-start text-[13px] text-ink-2 underline underline-offset-2">
              {`${allSpots.length - spots.length} more area${allSpots.length - spots.length === 1 ? '' : 's'} · show`}
            </button>
          ) : null}
        </div>
      ) : null}
      {story.this_week?.length || story.patterns?.length ? (
        <div className={block}>
          <span className={head}>What else was going on · lines up with, never a cause</span>
          {story.this_week?.length ? <p className="m-0 text-[15px] leading-[1.5]">Since your last check-in you noted: {story.this_week.join(', ')}.</p> : null}
          {story.patterns?.map((p) => (
            <p key={p} className="m-0 text-[15px] leading-[1.5]">
              {p}
            </p>
          ))}
        </div>
      ) : null}
      {products.length ? (
        <div className={block}>
          <span className={head}>Your routine for this · timing is an association, not proof</span>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {products.map((p) => {
              const st = productStatus(p)
              return (
                <li key={`${p.brand} ${p.name}`} className="flex flex-col gap-0.5">
                  <span className={row}>
                    <span>{`${p.brand} ${p.name}`.trim()}</span>
                    {st ? <StatusText s={st} /> : null}
                  </span>
                  <span className="text-[13px] text-ink-2">{productLine(p)}</span>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </>
  )
}
