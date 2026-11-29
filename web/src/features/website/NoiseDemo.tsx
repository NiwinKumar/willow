import { useEffect, useMemo, useRef, useState } from 'react'

import { SegmentedControl } from '../../components/ui/SegmentedControl'
import { api, ApiError, putSigned } from '../../lib/api'
import { useAuth } from '../../lib/useAuth'
import { METRIC_META } from '../../lib/metrics'
import type { Metric } from '../../data/types'
import { selfieType, TRY_PHOTOS, tryComparison, tryMetrics } from './noiseTry'
import { compare, NOISE_METRICS, NOISE_SOURCE, PHOTOS, type NoiseMetric, type Photo } from './noiseReadings'

/*
 * "Same face, two photos" (judge tour): the contrast with score apps, shown on real measurements.
 * - What the judge came for: to see why a single photo-to-photo difference is not a change.
 * - Seen first: the two sentences side by side, the score app's "9 fewer blemishes" against Willow's "Within your
 *   normal range", with the band drawn under it.
 * - Controls: which two of the five photos (a pill that glides; choosing the photo already in the other slot swaps
 *   them) and which measure. Every number is the engine's (noiseReadings.ts); nothing here is Gemini's.
 * - Motion: the difference marker glides along the band (transform only), the readings and the score app's sentence
 *   cross-fade on a change while Willow's answer stays still (that steadiness is the point), the band's edges stay put (the scale is the band's), so nothing reflows while it moves.
 * Four tests: (1) it shows the noise a score app reports as change, on the person's own numbers; (2) "A score app"
 * and "Willow" are labelled in words, the band is labelled with its size; (3) it sits below the stops, nothing in
 * the way; (4) the tour's own glass card, serif heading, pills and tokens.
 */

const pairLabel = (p: Photo) => `Photo ${p}`

export function NoiseDemo() {
  const [a, setA] = useState<Photo>(1)
  const [b, setB] = useState<Photo>(2)
  const [metric, setMetric] = useState<NoiseMetric>('blemishes')
  const c = compare(metric, a, b)
  const label = METRIC_META[metric].label
  const pick = (slot: 'a' | 'b', p: Photo) => {
    // the same photo twice says nothing: the other slot takes this one's old photo instead
    if (slot === 'a') {
      if (p === b) setB(a)
      setA(p)
    } else {
      if (p === a) setA(b)
      setB(p)
    }
  }
  const photoOptions = PHOTOS.map((p) => ({ value: String(p), label: String(p) }))
  return (
    <section aria-labelledby="noise-h" className="glass mt-2 grid gap-6 rounded-[36px] p-[clamp(20px,3vw,32px)] md:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] md:gap-8">
      <div className="flex min-w-0 flex-col gap-4">
        <h2 id="noise-h" className="m-0 font-serif text-[clamp(28px,3vw,40px)] font-normal leading-[1.05]">
          Same face, two photos.
        </h2>
        <p className="m-0 text-[14px] leading-[1.5] text-ink-2 [text-wrap:pretty]">
          Mei’s five week-one photos were taken in one sitting, so nothing about her skin changed between them. The engine measured each one on its own. Any difference between two of them is the photo, not the skin.
        </p>
        <div className="flex flex-col gap-3">
          <PhotoPicker label="First" value={a} options={photoOptions} onChange={(p) => pick('a', p)} />
          <PhotoPicker label="Second" value={b} options={photoOptions} onChange={(p) => pick('b', p)} />
        </div>
        <p className="m-0 text-[12px] leading-[1.45] text-ink-2">
          Mei is simulated: generated photos, real measurements by the engine (per-photo values from engine {NOISE_SOURCE.values}, unchanged since; normal ranges as of engine {NOISE_SOURCE.bands}). Gemini never produces these numbers.
        </p>
      </div>

      <div className="flex min-w-0 flex-col gap-4 rounded-[28px] bg-white/70 p-[clamp(16px,2.4vw,24px)]">
        <div role="radiogroup" aria-label="Measure" className="flex flex-wrap gap-1.5">
          {NOISE_METRICS.map((m) => {
            const on = m === metric
            return (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setMetric(m)}
                className={`hit44 min-h-9 rounded-pill px-3.5 text-[13px] transition-[background-color,color,scale] duration-200 ease-standard active:scale-[.97] ${on ? 'bg-selected text-inverse' : 'bg-canvas text-ink hover:bg-white'}`}
              >
                {METRIC_META[m].label}
              </button>
            )
          })}
        </div>

        <dl className="m-0 grid grid-cols-2 gap-2">
          {[
            [pairLabel(a), c.a],
            [pairLabel(b), c.b],
          ].map(([k, v], i) => (
            <div key={i} className="flex flex-col gap-0.5 rounded-[18px] bg-canvas px-3.5 py-2.5">
              <dt className="text-[12px] text-ink-2">
                {k} · {label.toLowerCase()}
              </dt>
              <dd key={`${metric}-${v}`} className="m-0 text-[22px] leading-tight tracking-[-0.01em] tnum animate-[wFadeIn_.32s_var(--ease-standard)_both]">
                {v}
              </dd>
            </div>
          ))}
        </dl>

        <div className="grid grid-cols-2 gap-2 sm:gap-3">
          <div className="flex flex-col gap-1 rounded-[18px] border border-dashed border-ink/20 px-3.5 py-3">
            <span className="text-[12px] text-ink-2">A score app would say</span>
            <span key={`${metric}-${a}-${b}`} className="min-h-[2.5em] text-[15px] leading-[1.25] text-ink sm:text-[17px] animate-[wRise_.4s_var(--ease-standard)_both]">
              {c.scoreApp}
            </span>
          </div>
          <div className="flex flex-col gap-1 rounded-[18px] bg-selected px-3.5 py-3 text-inverse">
            <span className="text-[12px] opacity-80">Willow says</span>
            <span key={String(c.inside)} className="min-h-[2.5em] text-[15px] leading-[1.25] sm:text-[17px] animate-[wRise_.4s_var(--ease-standard)_both]">
              {c.willow}
            </span>
          </div>
        </div>

        <Band position={c.position} bandShare={c.bandShare} band={c.band} diff={c.diff} inside={c.inside} label={label} />

        <p className="m-0 text-[13px] leading-[1.5] text-ink-2 [text-wrap:pretty]">
          {c.fromRoom
            ? `Her photos of one sitting vary by up to ${c.spread} on ${label.toLowerCase()} (95%); a new room’s light can move it further, so her normal range is ${c.band}.`
            : `Her photos of one sitting vary by up to ${c.band} on ${label.toLowerCase()} (95%).`}{' '}
          Every pair of the five, on every measure here, stays inside that range, which is why Willow compares each check-in with her own normal range, never with one earlier photo.
        </p>
      </div>
      <TryOnYourself />
    </section>
  )
}

type TryStep = 'idle' | 'measuring' | 'wait' | 'comparing' | 'done'

/**
 * "Try it on yourself": three of the judge's own selfies give their normal range, one more taken a moment later is
 * compared with it, both through the live engine as a guest session (api demo.py create_try_session). Never sent to
 * Gemini; the photos are kept like any check-in photo (30 days, or "delete my data"). Where the engine finds no face,
 * it says so and the demo above still stands.
 */
function TryOnYourself() {
  const { user, getIdToken } = useAuth()
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState<TryStep>('idle')
  const [error, setError] = useState<string | null>(null)
  const [base, setBase] = useState<(File | null)[]>([null, null, null])
  const [later, setLater] = useState<File | null>(null)
  const [metrics, setMetrics] = useState<{ base: Metric[]; later: Metric[] } | null>(null)
  const [metric, setMetric] = useState<NoiseMetric>('blemishes')

  const run = async (part: 'baseline' | 'later', files: File[]) => {
    const types = files.map(selfieType)
    if (types.some((t) => t === null)) throw new Error('Use JPEG or HEIC photos (a selfie from your camera or gallery).')
    const token = await getIdToken()
    const made = await api.noiseTry(token, part, types as string[])
    await Promise.all(made.upload_urls.map((t) => putSigned(t, files[t.index - 1], () => undefined)))
    const view = await api.analyze(token, made.session_id)
    if (view.session.status === 'failed' || !view.result) throw new Error('Willow could not measure those photos. Try again with your face in the light.')
    return view
  }
  const fail = (e: unknown) => {
    setError(e instanceof ApiError || e instanceof Error ? e.message : 'Something went wrong. Try again.')
  }
  const measureBase = async () => {
    setError(null)
    setStep('measuring')
    try {
      const v = await run('baseline', base as File[])
      const ok = v.result?.metrics ?? []
      if (!ok.some((m) => m.mdc95 != null)) throw new Error('Not enough usable photos for a normal range: face the light, hold still, and try again.')
      setMetrics({ base: ok, later: [] })
      setStep('wait')
    } catch (e) {
      fail(e)
      setStep('idle')
    }
  }
  const measureLater = async () => {
    if (!later || !metrics) return
    setError(null)
    setStep('comparing')
    try {
      const v = await run('later', [later])
      const l = v.result?.metrics ?? []
      const shown = tryMetrics(metrics.base, l)
      if (!shown.length) throw new Error('That photo could not be compared. Try another.')
      setMetrics({ base: metrics.base, later: l })
      setMetric(shown.includes('blemishes') ? 'blemishes' : shown[0])
      setStep('done')
    } catch (e) {
      fail(e)
      setStep('wait')
    }
  }
  const reset = () => {
    setBase([null, null, null])
    setLater(null)
    setMetrics(null)
    setError(null)
    setStep('idle')
  }

  if (!open) {
    return (
      <div className="flex flex-col items-start gap-1.5 md:col-span-2">
        <button type="button" onClick={() => setOpen(true)} className="hit44 min-h-11 rounded-pill bg-selected px-5 text-[14px] text-inverse transition-[scale] duration-200 ease-standard active:scale-[.97]">
          Try it on yourself
        </button>
        <span className="text-[12px] text-ink-2">Four selfies, measured by the same engine. Never sent to Gemini.</span>
      </div>
    )
  }
  const busy = step === 'measuring' || step === 'comparing'
  const c = metrics && step === 'done' ? tryComparison(metrics.base, metrics.later, metric) : null
  return (
    <div aria-live="polite" className="flex min-w-0 flex-col gap-4 rounded-[28px] bg-white/70 p-[clamp(16px,2.4vw,24px)] md:col-span-2">
      <h3 className="m-0 font-serif text-[clamp(22px,2.2vw,28px)] font-normal leading-[1.1]">On your own face</h3>
      <p className="m-0 max-w-[62ch] text-[13px] leading-[1.5] text-ink-2 [text-wrap:pretty]">
        Take three selfies in a row so Willow can measure how much your photos vary, then one more a moment later. Your photos go through the same upload, quality checks and engine as a check-in. They are never sent to Gemini, and are kept like any check-in photo: deleted after 30 days, or when you delete your data.
      </p>
      {step === 'idle' || step === 'measuring' ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            {base.map((f, i) => (
              <SelfieSlot key={i} label={`Selfie ${i + 1}`} file={f} disabled={busy} onFile={(file) => setBase((b) => b.map((x, j) => (j === i ? file : x)))} />
            ))}
          </div>
          <button type="button" disabled={busy || base.some((f) => !f) || !user} onClick={measureBase} className="hit44 min-h-11 self-start rounded-pill bg-selected px-5 text-[14px] text-inverse disabled:opacity-50">
            {busy ? 'Measuring…' : `Measure my normal range (${TRY_PHOTOS.baseline} selfies)`}
          </button>
        </div>
      ) : null}
      {step === 'wait' || step === 'comparing' ? (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-[14px]">Your normal range is measured. Now one more selfie, taken the same way.</p>
          <SelfieSlot label="One more selfie" file={later} disabled={busy} onFile={setLater} />
          <button type="button" disabled={busy || !later} onClick={measureLater} className="hit44 min-h-11 self-start rounded-pill bg-selected px-5 text-[14px] text-inverse disabled:opacity-50">
            {busy ? 'Comparing…' : 'Compare it'}
          </button>
        </div>
      ) : null}
      {error ? <p role="alert" className="m-0 text-[13px] text-ink">{error}</p> : null}
      {step === 'done' && metrics ? (
        <div className="flex flex-col gap-4">
          <div role="radiogroup" aria-label="Measure" className="flex flex-wrap gap-1.5">
            {tryMetrics(metrics.base, metrics.later).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={m === metric} onClick={() => setMetric(m)} className={`hit44 min-h-9 rounded-pill px-3.5 text-[13px] transition-[background-color,color,scale] duration-200 ease-standard active:scale-[.97] ${m === metric ? 'bg-selected text-inverse' : 'bg-canvas text-ink hover:bg-white'}`}>
                {METRIC_META[m].label}
              </button>
            ))}
          </div>
          {c ? (
            <>
              <div className="grid grid-cols-2 gap-2 sm:gap-3">
                <div className="flex flex-col gap-1 rounded-[18px] border border-dashed border-ink/20 px-3.5 py-3">
                  <span className="text-[12px] text-ink-2">A score app would say</span>
                  <span key={metric} className="min-h-[2.5em] text-[15px] leading-[1.25] text-ink sm:text-[17px] animate-[wRise_.4s_var(--ease-standard)_both]">{c.scoreApp}</span>
                </div>
                <div className="flex flex-col gap-1 rounded-[18px] bg-selected px-3.5 py-3 text-inverse">
                  <span className="text-[12px] opacity-80">Willow says</span>
                  <span key={`${metric}-${c.inside}`} className="min-h-[2.5em] text-[15px] leading-[1.25] sm:text-[17px] animate-[wRise_.4s_var(--ease-standard)_both]">
                    {c.inside ? `Within your normal range ${c.band}` : `Outside your normal range ${c.band}`}
                  </span>
                </div>
              </div>
              <Band position={c.position} bandShare={c.bandShare} band={c.band} diff={c.diff} inside={c.inside} label={METRIC_META[metric].label} />
              <p className="m-0 text-[12px] leading-[1.45] text-ink-2">Your three selfies measured {c.a}; the one after measured {c.b}. Numbers are the engine’s, from your photos only.</p>
            </>
          ) : null}
          <button type="button" onClick={reset} className="hit44 min-h-11 self-start rounded-pill bg-canvas px-5 text-[14px] text-ink">Start over</button>
        </div>
      ) : null}
    </div>
  )
}

/** One selfie: the camera on a phone (the front one), the gallery elsewhere; shows what was chosen. */
function SelfieSlot({ label, file, disabled, onFile }: { label: string; file: File | null; disabled: boolean; onFile: (f: File | null) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const url = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])
  return (
    <>
      <input ref={input} type="file" accept="image/jpeg,image/heic,image/heif" capture="user" hidden onChange={(e) => onFile(e.target.files?.[0] ?? null)} />
      <button type="button" disabled={disabled} onClick={() => input.current?.click()} aria-label={file ? `${label}: change` : `${label}: take or choose`} className="hit44 grid size-24 place-items-center overflow-hidden rounded-[18px] border border-dashed border-ink/25 bg-canvas text-[12px] text-ink-2 disabled:opacity-60">
        {url ? <img src={url} alt="" className="size-full object-cover" /> : label}
      </button>
    </>
  )
}

function PhotoPicker({ label, value, options, onChange }: { label: string; value: Photo; options: { value: string; label: string }[]; onChange: (p: Photo) => void }) {
  return (
    <div className="flex items-center gap-3">
      <span aria-hidden className="w-[52px] shrink-0 text-[14px]">{label}</span>
      <SegmentedControl label={`${label} photo`} size="sm" options={options} value={String(value)} onChange={(v) => onChange(Number(v) as Photo)} className="min-w-0 flex-1 md:max-w-[260px]" />
    </div>
  )
}

/**
 * The difference on a track scaled to 1.4 bands: the shaded middle is the normal range (its edges never move for a
 * metric, so only the marker travels), the marker sits at the difference and glides when the pair or measure changes.
 */
function Band({ position, bandShare, band, diff, inside, label }: { position: number; bandShare: number; band: string; diff: string; inside: boolean; label: string }) {
  return (
    <figure className="m-0 flex flex-col gap-1.5" aria-label={`${label}: the two photos differ by ${diff}; the normal range is ${band}; ${inside ? 'inside' : 'outside'} it`}>
      <div aria-hidden className="relative h-11">
        <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-ink/15" />
        <div
          className="absolute inset-y-1.5 left-1/2 w-full origin-center rounded-pill bg-willow-400/25 transition-transform duration-500 ease-standard"
          style={{ transform: `translateX(-50%) scaleX(${bandShare})` }}
        />
        <div className="absolute inset-y-1 left-1/2 w-px bg-ink/30" />
        {/* the marker's box is the track's width, so translateX in % of it is a position on the track */}
        <div className="absolute inset-0 transition-transform duration-[560ms] ease-standard will-change-transform" style={{ transform: `translateX(${position * 50}%)` }}>
          <span className="absolute top-1/2 left-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-ink shadow-[0_2px_8px_rgba(0,0,0,.25)]" />
        </div>
      </div>
      <figcaption className="flex justify-between gap-2 font-mono text-[11px] text-ink-2 tnum">
        <span>normal range {band}</span>
        <span>difference {diff}</span>
      </figcaption>
    </figure>
  )
}
