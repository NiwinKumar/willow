import { Camera, Check, ScanLine } from 'lucide-react'
import { useMemo, useState } from 'react'

import { Button } from '../../components/ui/Button'
import { AITag } from '../../components/willow/AITag'
import { useRoutine, useRoutineCheck } from '../../data/hooks'
import { ApiError, api, localDay, type ShelfItem, type ShelfScanResponse } from '../../lib/api'
import { categoryLabel } from '../../lib/catalog'
import { FACE_MESSAGE, photoShowsPerson } from '../../lib/faceCheck'
import { packImage } from '../../lib/image'
import { sampleShelfFile } from '../../lib/sampleShelf'
import { useAuth } from '../../lib/useAuth'
import { ProductImage } from './productUi'
import { SEVERITY_STYLE, findingsOf } from './routineModel'
import { cropStyle, initialPicks, summary, toAdd, toggleSlot, addable, type Pick } from './shelfPicks'
import { failureText, useRoutineWrites } from './writes'

type Phase = 'capture' | 'reading' | 'confirm' | 'applying' | 'done'
const SLOT_WORD = { am: 'AM', pm: 'PM' } as const

/**
 * Snap your shelf (api shelf_scan.py): one photo of the person's product packs, Gemini lists them, code matches each
 * to the catalog and suggests AM or PM. The person ticks what they use; Apply adds those to the routine (nothing is
 * saved before), then the routine check runs on the new routine and its result is shown here.
 */
export function ShelfScan({ onDone }: { onDone: () => void }) {
  const { getIdToken } = useAuth()
  const writes = useRoutineWrites()
  const [phase, setPhase] = useState<Phase>('capture')
  const [photo, setPhoto] = useState<string | null>(null)
  const [result, setResult] = useState<ShelfScanResponse | null>(null)
  const [picks, setPicks] = useState<Pick[]>([])
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState<string[]>([])

  const choose = async (file: File | undefined) => {
    if (!file) return
    setError(null)
    if (await photoShowsPerson(file)) {
      setError(FACE_MESSAGE)
      return
    }
    let img
    try {
      img = await packImage(file)
    } catch {
      setError('That photo could not be opened. Try another one.')
      return
    }
    setPhoto(`data:${img.mime_type};base64,${img.data_base64}`)
    setPhase('reading')
    try {
      const res = await api.shelfScan(await getIdToken(), img)
      setResult(res)
      setPicks(initialPicks(res.items))
      setPhase(res.items.length ? 'confirm' : 'capture')
      if (!res.items.length) setError(res.message ?? 'No packs could be read. Try another photo.')
    } catch (e) {
      setError(failureText(e, 'Couldn’t read the shelf just now. Try again.'))
      setPhase('capture')
    }
  }

  const apply = async () => {
    if (!result) return
    const chosen = toAdd(result.items, picks)
    setPhase('applying')
    setError(null)
    const names: string[] = []
    for (const c of chosen) {
      try {
        await writes.add({
          product_id: c.product_id,
          slots: c.slots,
          started_at: localDay(),
          source: 'label_scan',
        })
        names.push(result.items.find((it) => it.match?.product_id === c.product_id)?.match?.name ?? c.product_id)
      } catch (e) {
        // Mei's demo routine is read-only; anything else: stop and say so, keeping what was added.
        setError(failureText(e, 'Couldn’t add everything. What was added stays; try the rest again.'))
        if (e instanceof ApiError && e.code === 'demo_read_only') {
          setPhase('confirm')
          return
        }
        break
      }
    }
    setAdded(names)
    setPhase('done')
  }

  if (phase === 'done') return <Applied added={added} error={error} onDone={onDone} />

  const items = result?.items ?? []
  const chosen = result ? toAdd(items, picks).length : 0
  return (
    <div className="flex flex-col gap-4">
      {phase === 'capture' ? (
        <p className="leading-[1.55] text-ink-2">
          One photo of your shelf or counter, packs facing the camera. Willow lists each product, finds it in the catalog and suggests morning or evening.
          Nothing is added until you choose. Keep people out of the shot: photos of faces or skin are not read.
        </p>
      ) : null}

      {photo ? (
        <div className="flex justify-center overflow-hidden rounded-[24px] bg-sunken" style={{ animation: 'wFadeIn .35s both' }}>
         {/* the boxes are fractions of the photo, so they sit in a wrapper that is exactly the photo's size
             (a letterboxed object-contain image would put them beside the packs) */}
         <div className="relative">
          <img src={photo} alt="Your shelf photo" className="block max-h-[260px] w-auto max-w-full" />
          {phase === 'reading' ? <span aria-hidden className="shelf-scanline pointer-events-none absolute inset-x-0 top-0 h-16" /> : null}
          {phase !== 'reading'
            ? items.map((it, i) => {
                const [y0, x0, y1, x1] = it.box_2d
                return (
                  <span
                    key={i}
                    aria-hidden
                    className={`pointer-events-none absolute rounded-[10px] transition-[opacity,box-shadow] duration-300 ${picks[i]?.on ? 'opacity-100 shadow-[inset_0_0_0_2px_var(--ink)]' : 'opacity-60 shadow-[inset_0_0_0_1.5px_rgba(255,255,255,.9)]'}`}
                    style={{
                      top: `${y0 / 10}%`,
                      left: `${x0 / 10}%`,
                      height: `${(y1 - y0) / 10}%`,
                      width: `${(x1 - x0) / 10}%`,
                      animation: `wFadeIn .3s ${Math.min(i, 10) * 60}ms both`,
                    }}
                  />
                )
              })
            : null}
         </div>
        </div>
      ) : null}

      {phase === 'reading' ? (
        <span role="status" className="flex items-center gap-2 text-[14px] text-ink-2">
          <ScanLine size={16} aria-hidden className="motion-safe:animate-[wBlink_1.2s_ease-in-out_infinite]" /> Finding each pack and matching it to the
          catalog…
        </span>
      ) : null}

      {phase === 'capture' ? (
        <div className="flex flex-wrap items-center gap-3">
          <label className="relative inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-pill bg-selected px-[18px] text-[15px] text-inverse transition-[scale] duration-200 ease-standard active:scale-[.985]">
            <Camera size={17} aria-hidden />
            {photo ? 'Take another photo' : 'Take or choose a photo'}
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                void choose(file)
              }}
            />
          </label>
          <button type="button" onClick={() => void sampleShelfFile().then(choose)} className="min-h-11 text-[14px] text-ink-2 underline underline-offset-4">
            Try a sample shelf
          </button>
        </div>
      ) : null}

      {error ? (
        <span role="alert" className="rounded-[16px] bg-cta px-4 py-3 text-[14px] leading-[1.5]">
          {error}
        </span>
      ) : null}

      {(phase === 'confirm' || phase === 'applying') && result ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[14px] text-ink-2" aria-live="polite">
              {summary(items)}
            </span>
            <AITag />
          </div>
          <ul className="flex flex-col gap-2">
            {items.map((it, i) => (
              <ShelfRow
                key={i}
                item={it}
                photo={photo}
                pick={picks[i]}
                can={addable(items)[i]}
                index={i}
                disabled={phase === 'applying'}
                onPick={(p) => setPicks((ps) => ps.map((x, j) => (j === i ? p : x)))}
              />
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={!chosen || phase === 'applying'}
              onClick={() => void apply()}
              className="min-h-[54px] flex-1 rounded-[24px] bg-selected px-6 text-[16px] text-inverse transition-[scale,opacity] duration-200 ease-standard active:scale-[.985] disabled:opacity-50"
            >
              {phase === 'applying' ? 'Adding…' : chosen ? `Add ${chosen} to my routine` : 'Nothing ticked'}
            </button>
            <button
              type="button"
              disabled={phase === 'applying'}
              onClick={() => {
                setPhase('capture')
                setResult(null)
                setPhoto(null)
                setError(null)
              }}
              className="min-h-11 text-[14px] text-ink-2 underline underline-offset-4"
            >
              Retake
            </button>
          </div>
        </>
      ) : null}
    </div>
  )
}

function ShelfRow({
  item,
  photo,
  pick,
  can,
  index,
  disabled,
  onPick,
}: {
  item: ShelfItem
  photo: string | null
  pick: Pick | undefined
  can: boolean
  index: number
  disabled: boolean
  onPick: (p: Pick) => void
}) {
  const m = item.match
  const read = [item.brand, item.product_name].filter(Boolean).join(' ') || 'A pack we couldn’t read'
  const on = Boolean(can && pick?.on)
  return (
    <li
      className={`flex items-center gap-3 rounded-[24px] p-3 transition-colors duration-200 ${on ? 'bg-sunken' : 'bg-canvas'}`}
      style={{ animation: `wRise .35s ${Math.min(index, 10) * 50}ms both` }}
    >
      {m ? (
        <ProductImage
          product={{
            image_url: m.image_url,
            category: m.category,
            name: m.name,
          }}
          size={50}
          decorative
        />
      ) : photo ? (
        <span
          aria-hidden
          className="size-[50px] shrink-0 rounded-full bg-no-repeat"
          style={{
            backgroundImage: `url(${photo})`,
            ...cropStyle(item.box_2d),
          }}
        />
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[13px] text-ink-2">{m ? `${m.brand} · ${categoryLabel(m.category)}` : 'Not in the catalog'}</span>
        <span className="text-[16px] leading-snug">{m ? m.name : read}</span>
        {item.in_routine ? <span className="text-[13px] text-ink-2">✓ Already in your routine</span> : null}
        {m && can && pick ? (
          <span className="mt-1 flex gap-1.5" role="group" aria-label={`When you use ${m.name}`}>
            {(['am', 'pm'] as const).map((s) => (
              <button
                key={s}
                type="button"
                disabled={disabled || !on}
                aria-pressed={pick.slots.includes(s)}
                onClick={() => onPick({ ...pick, slots: toggleSlot(pick.slots, s) })}
                className={`min-h-8 rounded-pill px-3 text-[13px] transition-colors duration-200 disabled:opacity-50 ${pick.slots.includes(s) ? 'bg-selected text-inverse' : 'bg-white shadow-[inset_0_0_0_1px_var(--line-subtle)]'}`}
              >
                {SLOT_WORD[s]}
              </button>
            ))}
          </span>
        ) : null}
      </span>
      {can && pick ? (
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={`Add ${m?.name ?? read}`}
          disabled={disabled}
          onClick={() => onPick({ ...pick, on: !pick.on })}
          className={`hit44 grid size-7 shrink-0 place-items-center rounded-full transition-[background-color,scale] duration-200 ease-standard active:scale-90 ${on ? 'bg-selected text-inverse' : 'bg-white shadow-[inset_0_0_0_1.5px_var(--line-subtle)]'}`}
        >
          {on ? <Check size={15} aria-hidden /> : null}
        </button>
      ) : null}
    </li>
  )
}

/** After Apply: what was added, then the routine check on the new routine (it re-runs by itself on any change). */
function Applied({ added, error, onDone }: { added: string[]; error: string | null; onDone: () => void }) {
  const routine = useRoutine()
  const check = useRoutineCheck(routine.data)
  const findings = useMemo(() => (check.data && routine.data ? findingsOf(check.data, routine.data) : []), [check.data, routine.data])
  const running = check.status === 'loading'
  return (
    <div className="flex flex-col gap-4" style={{ animation: 'wRise .4s both' }}>
      <div role="status" className="flex flex-col gap-1.5 rounded-[24px] bg-sunken p-5">
        <span className="text-[20px] leading-tight">{added.length ? `Added ${added.length} to your routine` : 'Nothing was added'}</span>
        {added.length ? <span className="leading-[1.5] text-ink-2">{added.join(', ')}</span> : null}
      </div>
      {error ? (
        <span role="alert" className="rounded-[16px] bg-cta px-4 py-3 text-[14px] leading-[1.5]">
          {error}
        </span>
      ) : null}
      <div className="flex flex-col gap-2.5 rounded-[24px] bg-canvas p-5" aria-busy={running}>
        <span className="text-[16px]">
          {running
            ? 'Checking how they work together…'
            : check.status === 'error'
              ? 'The routine check didn’t finish. It runs again on your routine page.'
              : findings.length
                ? `Routine check: ${findings.length} thing${findings.length > 1 ? 's' : ''} to look at`
                : 'Routine check: looks compatible'}
        </span>
        {running ? <span className="skeleton block h-3 w-[60%]" /> : null}
        {findings.slice(0, 3).map((f, i) => (
          <div key={f.key} className="flex gap-2.5 text-[14px] leading-[1.5]" style={{ animation: `wRise .35s ${i * 60}ms both` }}>
            <span
              aria-hidden
              className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-[10px]"
              style={{ background: SEVERITY_STYLE[f.severity].bg }}
            >
              {SEVERITY_STYLE[f.severity].glyph}
            </span>
            <span className="flex flex-col">
              <span>
                <span className="sr-only">{f.severity}: </span>
                {f.title}
              </span>
              <span className="text-ink-2">{f.fix}</span>
            </span>
          </div>
        ))}
      </div>
      <Button variant="ink" onClick={onDone}>
        See my routine
      </Button>
    </div>
  )
}
