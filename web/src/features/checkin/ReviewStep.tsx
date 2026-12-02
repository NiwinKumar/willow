import { useState } from 'react'
import { RotateCcw } from 'lucide-react'

import { Sheet } from '../../components/ui/Sheet'
import { pad2 } from './model'
import { SerifTitle } from './parts'

/**
 * Step "review" (CAP 06b): the photos just taken, each retakeable. Retake removes that photo and
 * reopens the camera for one more (the others stay). A photo that looks soft next to the others is
 * marked "Looks soft" (useSoft; advisory only). Tap a photo to see it large before deciding. The
 * engine checks quality after upload.
 *
 * Each tile's height comes from the image box itself (width + aspect ratio on the <img>, never a
 * percentage height inside an aspect-ratio box), and tiles sit at the top of their grid row: a
 * camera frame of any size cannot stretch a tile past the upload button.
 */
export function ReviewStep({ shots, n, soft, onRetake, onUpload }: { shots: { url: string }[]; n: number; soft: Set<string>; onRetake: (i: number) => void; onUpload: () => void }) {
  const [open, setOpen] = useState<number | null>(null)
  const softCount = shots.filter((s) => soft.has(s.url)).length
  const big = open !== null ? shots[open] : null
  const retake = (i: number) => {
    setOpen(null)
    onRetake(i)
  }
  return (
    <div className="relative mx-auto flex min-h-full max-w-[980px] animate-rise flex-col gap-[18px] px-[clamp(16px,4vw,40px)] pt-[clamp(12px,3vw,32px)]">
      <div className="flex flex-col gap-2">
        <SerifTitle id="ck-title" size="md">
          Check your photos
        </SerifTitle>
        <p className="m-0 max-w-[620px] leading-normal text-[#3E3C38]">Tap a photo to see it large. Retake any that look blurry, too bright or covered by hair; Willow checks again after upload and leaves out any it can’t use.</p>
        <p className="m-0 flex items-center gap-2 text-[13px] text-ink-2" aria-live="polite">
          <span className="tnum">
            {shots.length} of {n} photos
          </span>
          {softCount ? (
            <>
              <span aria-hidden>·</span>
              <span className="flex items-center gap-1.5">
                <span aria-hidden className="size-2 rounded-full bg-[#E8A317]" />
                {softCount === 1 ? '1 looks soft' : `${softCount} look soft`}
              </span>
            </>
          ) : null}
        </p>
      </div>

      <ul className="m-0 grid list-none grid-cols-2 items-start gap-3 p-0 min-[560px]:grid-cols-3 min-[820px]:grid-cols-5">
        {shots.map((s, i) => {
          const isSoft = soft.has(s.url)
          return (
            <li key={s.url} className="group relative min-w-0 animate-rise" style={{ animationDelay: `${i * 50}ms` }}>
              <button
                type="button"
                onClick={() => setOpen(i)}
                aria-label={`Photo ${i + 1}${isSoft ? ', looks soft' : ''}. Open it large`}
                className={`block w-full overflow-hidden rounded-[22px] bg-muted shadow-[0_18px_40px_-28px_rgba(0,0,0,.55)] transition-[transform,box-shadow] duration-300 ease-[cubic-bezier(.2,.8,.2,1)] hover:-translate-y-0.5 hover:shadow-[0_26px_50px_-28px_rgba(0,0,0,.6)] active:scale-[.98] ${isSoft ? 'outline-2 outline-offset-2 outline-[#E8A317] outline-solid' : ''}`}
              >
                <img src={s.url} alt="" draggable={false} className="block aspect-[3/4] w-full object-cover" />
              </button>
              <span aria-hidden className="pointer-events-none absolute top-2.5 left-3 font-dot text-[15px] text-white [text-shadow:0_1px_6px_rgba(0,0,0,.55)]">
                {pad2(i + 1)}
              </span>
              {isSoft ? (
                <span aria-hidden className="pointer-events-none absolute top-2 right-2 flex items-center gap-1 rounded-pill bg-[#FFF3D6]/95 px-2 py-1 text-[11px] text-ink backdrop-blur-[6px]">
                  <span className="size-1.5 rounded-full bg-[#E8A317]" />
                  Looks soft
                </span>
              ) : null}
              <button
                type="button"
                onClick={() => onRetake(i)}
                aria-label={`Retake photo ${i + 1}`}
                className="absolute right-2 bottom-2 flex min-h-9 items-center gap-1.5 rounded-pill bg-white/85 px-3 text-[12.5px] text-ink shadow-[0_4px_14px_-6px_rgba(0,0,0,.4)] backdrop-blur-[10px] transition-[background,transform] duration-200 hover:bg-white active:scale-95"
              >
                <RotateCcw size={13} strokeWidth={2} aria-hidden />
                Retake
              </button>
            </li>
          )
        })}
      </ul>

      {/* Pinned to the foot of the scroller: the next step is always in reach, however many rows of photos. */}
      <div className="sticky bottom-0 z-10 mt-auto pt-4 pb-[max(20px,env(safe-area-inset-bottom))]">
        <button type="button" onClick={onUpload} disabled={shots.length === 0} className="min-h-[60px] w-full rounded-[24px] bg-selected text-[17px] text-inverse shadow-[0_20px_40px_-20px_rgba(0,0,0,.6)] transition-[background,transform] duration-200 hover:bg-[#2a2a2a] active:scale-[.99] disabled:opacity-50">
          Upload {shots.length} {shots.length === 1 ? 'photo' : 'photos'} and analyse
        </button>
      </div>

      <Sheet open={big !== null} onClose={() => setOpen(null)} title={open !== null ? `Photo ${open + 1}` : 'Photo'} variant="modal" size="md">
        {big && open !== null ? (
          <div className="flex flex-col gap-3">
            <img src={big.url} alt={`Photo ${open + 1}, large`} className="block max-h-[62dvh] w-full rounded-[20px] bg-muted object-contain" />
            {soft.has(big.url) ? <p className="m-0 text-[14px] leading-normal text-ink-2">This one looks softer than the others. If the skin isn’t sharp, retake it; small blur costs detail on spots and texture.</p> : null}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => retake(open)} className="flex min-h-11 items-center gap-2 rounded-pill bg-selected px-5 text-[14px] text-inverse">
                <RotateCcw size={14} strokeWidth={2} aria-hidden />
                Retake this photo
              </button>
              <button type="button" onClick={() => setOpen(null)} className="min-h-11 rounded-pill px-5 text-[14px] text-ink shadow-[inset_0_0_0_1px_var(--line-strong)]">
                Keep it
              </button>
            </div>
          </div>
        ) : null}
      </Sheet>
    </div>
  )
}
