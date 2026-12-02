/**
 * Compare photos with one reading's evidence on both (UX decision: the photos and the verdict on screen together).
 * "Photos only" is the plain split slider; picking a reading puts its line right under the picker (compared value →
 * this value, change, normal range, verdict), then draws what it is made of on each photo (a ring on every blemish or
 * dark spot the engine counted, else the outlined area it is measured in). Marks are static (the split's drag handle
 * sits over them). Every number is the engine's (evidence.ts).
 */
import { CompareSplit } from '../../components/charts'
import { VerdictGlyph } from '../../components/willow/Verdict'
import { baselineFor } from '../../data/live'
import type { MetricId, Session } from '../../data/types'
import { clockOf, fmtDate } from '../../lib/format'
import { METRIC_META } from '../../lib/metrics'
import { changeWay, verdictKind } from '../../lib/verdict'
import { evidenceLine, evidenceMarks, evidenceRef, type EvidenceLine, type EvidenceMarks } from './evidence'
import { frameFor, photoSize, toPct, type Box } from './frame'
import { optionLabel, photoExpired } from './model'
import { FocusLayer, QualityLine } from './PhotoPanel'
import { PhotoFrame } from './PhotoFrame'
import { metricOf } from './readingText'

/** One line under the photos saying what the marks are. */
function caption(id: MetricId, marks: EvidenceMarks): string {
  const label = METRIC_META[id].label
  if (marks.kind === 'rings') {
    if (marks.from === 'candidates') return 'Rings: candidates found on these photos. The reading may count a little differently.'
    return id === 'pigment_spots' ? 'Rings: each dark spot found on these photos. The reading is the share of skin they cover.' : 'Rings: each blemish counted on these photos.'
  }
  if (marks.kind === 'areas') return `${label} is measured in the outlined area.`
  return `${label} is read across the whole photo.`
}

/** The marks of one photo: static rings (not buttons), or the measured area. */
function Marks({ marks, box }: { marks: EvidenceMarks; box: Box }) {
  if (marks.kind === 'areas') return <FocusLayer regions={marks.regions} box={box} />
  if (marks.kind === 'whole') return null
  return (
    <>
      {marks.rings.map((r, i) => {
        const p = toPct(box, r.x, r.y)
        if (p.left < 0 || p.left > 100 || p.top < 0 || p.top > 100) return null
        return <span key={i} aria-hidden className="pointer-events-none absolute z-[2] size-[22px] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 bg-white/35" style={{ left: `${p.left}%`, top: `${p.top}%`, borderColor: r.color }} />
      })}
    </>
  )
}

/** "56 → 30 · change −26 · your normal range ±12" (the arrow read as "to"). */
function LineParts({ line, noRange }: { line: EvidenceLine; noRange?: boolean }) {
  const parts = [
    line.from ? (
      <>
        {line.from} <span aria-hidden>→</span>
        <span className="sr-only"> to </span> {line.to}
      </>
    ) : (
      line.to
    ),
    line.change ? `change ${line.change}` : null,
    line.range ? `your normal range ${line.range}` : noRange ? 'no normal range yet' : null,
  ].filter(Boolean)
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {i ? ' · ' : null}
          {p}
        </span>
      ))}
    </>
  )
}

export function EvidenceCompare({ a, b, sessions, metricId, readings, onMetric }: { a: Session; b: Session; sessions: Session[]; metricId: MetricId | null; readings: MetricId[]; onMetric: (id: MetricId | null) => void }) {
  const id = metricId
  const pair = [a, b]
  // Two check-ins on one day are told apart by their time.
  const label = (s: Session) =>
    optionLabel(s, pair)
      .replace(/ · .*$/, '')
      .toUpperCase()
  const marks = id ? evidenceMarks(a, b, id) : null
  const layer = (s: Session, mk: EvidenceMarks | null) => {
    const box = frameFor(s.site, s.result, photoSize(s))
    return (
      <PhotoFrame session={s} box={box} alt={`Photo from ${fmtDate(s.created_at, { day: 'numeric', month: 'long' })}`} missing={photoExpired(s) ? 'Photo deleted after 30 days' : 'No photo preview'} rounded="rounded-none">
        {mk ? <Marks marks={mk} box={box} /> : null}
      </PhotoFrame>
    )
  }
  const m = id ? metricOf(b, id) : null
  // What the later check-in's reading was compared with (the metric sheet's own rule: counts may compare with a check-in taken the same way).
  const ref = id ? evidenceRef(id, b, sessions) : null
  const line = m ? evidenceLine(m, b, ref) : null
  const refName = ref && (ref === baselineFor(b, sessions) ? 'your baseline' : 'the check-in it was compared with')
  const refDate = ref && (fmtDate(ref.created_at) === fmtDate(b.created_at) ? clockOf(ref.created_at) : fmtDate(ref.created_at))
  return (
    <div className="flex flex-col gap-3">
      <label className="flex min-w-[150px] flex-col gap-1 text-[12px] text-ink-2">
        Reading
        <select value={id ?? ''} onChange={(e) => onMetric((e.target.value || null) as MetricId | null)} className="min-h-11 min-w-0 rounded-[14px] border-0 bg-canvas px-3 text-[16px] text-ink sm:text-[14px]">
          <option value="">Photos only</option>
          {readings.map((r) => (
            <option key={r} value={r}>
              {METRIC_META[r].label}
            </option>
          ))}
        </select>
      </label>
      {/* The verdict first, so it is on screen with both photos (desktop: no scrolling to it). */}
      {id ? (
        <div aria-live="polite">
          {m && line?.verdict ? (
            <div className="flex items-center gap-3.5 rounded-[28px] bg-selected px-5 py-[18px] text-inverse">
              <VerdictGlyph kind={verdictKind(m, b)} way={changeWay(m)} size={20} onDark />
              <span className="flex min-w-0 flex-col gap-[3px]">
                <span className="text-[17px]">{line.verdict}</span>
                <span className="text-[14px] break-words text-white/70 tnum">
                  <LineParts line={line} />
                </span>
              </span>
            </div>
          ) : line?.change ? (
            <p className="m-0 text-[14px] text-ink-2 tnum">
              <LineParts line={line} noRange />
            </p>
          ) : line ? (
            <p className="m-0 text-[14px] text-ink-2 tnum">
              {METRIC_META[id].label}: {line.to}
            </p>
          ) : null}
        </div>
      ) : null}
      <CompareSplit
        className={id ? 'mx-auto w-full max-w-[min(100%,calc((100dvh-452px)*.8))]' : 'mx-auto w-full max-w-[min(100%,calc((100dvh-300px)*.8))]'}
        left={layer(a, marks?.[0] ?? null)}
        right={layer(b, marks?.[1] ?? null)}
        leftLabel={label(a)}
        rightLabel={label(b)}
      />
      {id && marks ? <p className="m-0 text-[13px] leading-[1.45] text-ink-2">{caption(id, marks[1])}</p> : null}
      {line?.verdict && ref && a.id !== ref.id ? (
        <p className="m-0 text-[13px] leading-[1.45] text-ink-2">
          The verdict compares with {refName}, {refDate}, not the earlier photo picked.
        </p>
      ) : null}
      {id ? (
        <div className="flex flex-wrap">
          <QualityLine session={b} />
        </div>
      ) : null}
    </div>
  )
}
