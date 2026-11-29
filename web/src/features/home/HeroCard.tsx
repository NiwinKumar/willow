import { useState, type ReactNode } from 'react'

import { greetingAt } from './derive'
import { useHomeFit } from './fit'
import { ArrowCircle, Glyph } from './parts'

/** A line; a proactive one (api proactive.py) carries its one-tap action and a dismiss. */
export type HeroLine = { g: string; t: string; action?: { label: string; run: () => void }; onDismiss?: () => void }

/**
 * The sunrise greeting card: serif greeting, two or three glyph lines built from real verdicts, and the
 * blurred bloom. The design uses a photo of a flower; it is recreated here with CSS (no images in the repo).
 */
export function HeroCard({ name, lines, onAsk, askLabel = 'Ask about today', next, recap, chip }: { name: string | null; lines: HeroLine[]; onAsk?: () => void; askLabel?: string; next?: string | null; recap?: string | null; /** one small extra pill beside the schedule (a running split-face trial) */ chip?: ReactNode }) {
  // The greeting and date are read once per visit (they do not tick while the page is open).
  const [now] = useState(() => new Date())
  const greet = greetingAt(now.getHours())
  // Home fitted to the screen: the card follows the window's height (padding, gaps and greeting scale with it).
  const fit = useHomeFit()
  return (
    <section
      aria-label="Today"
      className={`clip-card relative isolate flex min-w-0 animate-[wRise_.6s_both] flex-col justify-between overflow-hidden rounded-[36px] squircle text-ink [--clip-r:36px] ${fit ? 'min-h-0 gap-[clamp(8px,2.2vh,28px)]' : 'min-h-[clamp(240px,20vw,260px)] gap-7'}`}
      style={{
        padding: fit ? 'clamp(14px,2.3vh,30px) clamp(20px,2.4vw,30px)' : 'clamp(20px,2.4vw,30px)',
        background: 'linear-gradient(180deg, #F8E2CB 0%, #F4C6B6 38%, #DDBBDD 62%, #9DB4E8 84%, #84A3E0 100%)',
        boxShadow: 'inset 0 0 0 1px rgba(255,255,255,.4), 0 40px 80px -50px rgba(40,50,110,.5)',
      }}
    >
      <Bloom />
      <span aria-hidden className="absolute inset-0 -z-10" style={{ background: 'linear-gradient(90deg, rgba(250,240,232,.42) 0%, rgba(250,240,232,.12) 42%, rgba(250,240,232,0) 64%)' }} />
      <span
        aria-hidden
        className="absolute inset-0 -z-10 opacity-55 mix-blend-overlay"
        style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='g'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.95' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23g)'/%3E%3C/svg%3E\")" }}
      />
      <div className="flex min-h-8 items-center justify-between gap-3">
        {/* The week's recap, written by Gemini from the person's own verdicts (api reminder_text.py) and checked; one calm line. */}
        {recap ? (
          <p
            key={recap}
            title="Written by Gemini from your own results, and checked"
            className="m-0 flex min-w-0 animate-[wWord_1.2s_.5s_both] items-start gap-1.5 text-[12.5px] leading-[1.3] font-light text-ink/80"
          >
            <svg aria-hidden viewBox="0 0 16 16" className="mt-px size-3.5 shrink-0 text-ink/60" fill="currentColor">
              <path d="M6.5 1.5l1.2 3.3 3.3 1.2-3.3 1.2-1.2 3.3-1.2-3.3L2 6l3.3-1.2zM12 9.5l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z" />
            </svg>
            <span className="line-clamp-2">{recap}</span>
            <span className="sr-only">Written by Gemini from your own results, and checked.</span>
          </p>
        ) : (
          <span />
        )}
        {/* The check-in schedule: "Check-in due today", "2 days late", "Next check-in Sat 17 Oct". */}
        {chip || next ? (
          <span className="flex shrink-0 items-center gap-1.5">
            {chip}
            {next ? <span className="shrink-0 rounded-pill bg-white/55 px-3 py-1.5 text-[12.5px] backdrop-blur-[10px]">{next}</span> : null}
          </span>
        ) : null}
      </div>
      <div className={`flex flex-col ${fit ? 'gap-[clamp(8px,1.6vh,16px)]' : 'gap-4'}`}>
        <h1 className={`m-0 font-serif leading-[.9] font-normal tracking-[-0.02em] ${fit ? 'text-[clamp(32px,min(3.8vw,5vh),58px)]' : 'text-[clamp(40px,3.8vw,58px)]'}`}>
          {/* A guest has no name to greet ("Good evening, there" read oddly). */}
          {name ? (
            <>
              {greet},
              <br />
              <span className="italic">{name}</span>
            </>
          ) : (
            `${greet}.`
          )}
        </h1>
        {/* The lines on the left and the ask button in the bottom-right corner, sharing their last baseline;
            on a narrow card the button wraps below them and stays on the right. */}
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          {lines.length ? (
            <div className="flex max-w-[560px] min-w-0 flex-1 basis-[300px] flex-col gap-1">
              {lines.map((l, i) =>
                l.action ? (
                  <ActionLine key={l.t} line={l} delay={200 + i * 140} />
                ) : (
                  <p key={l.t} className="m-0 flex animate-[wWord_.9s_both] items-baseline gap-3 text-[15px] leading-[1.45] font-light tracking-[-0.005em]" style={{ animationDelay: `${200 + i * 140}ms` }}>
                    <Glyph g={l.g} />
                    <span>{l.t}</span>
                  </p>
                ),
              )}
            </div>
          ) : null}
          {onAsk ? (
            <button
              type="button"
              onClick={onAsk}
              className="ml-auto flex min-h-11 shrink-0 items-center gap-2.5 rounded-pill bg-white/62 pr-[5px] pl-3.5 text-[13px] text-ink shadow-[inset_0_0_0_1px_rgba(255,255,255,.7)] backdrop-blur-[16px] transition-[background,translate] duration-300 hover:-translate-y-px hover:bg-white/85"
            >
              {askLabel}
              <ArrowCircle />
            </button>
          ) : null}
        </div>
      </div>
    </section>
  )
}

/**
 * Willow's own suggestion as a greeting line: the sentence, then a small glass pill for its one-tap action and a
 * quiet dismiss. Dismissed, it fades out (200ms) before the line under it takes its place; the next one fades in.
 */
function ActionLine({ line, delay }: { line: HeroLine; delay: number }) {
  const [leaving, setLeaving] = useState(false)
  const dismiss = () => {
    if (leaving) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return line.onDismiss?.()
    setLeaving(true)
    window.setTimeout(() => line.onDismiss?.(), 200)
  }
  return (
    <p
      className="m-0 flex animate-[wWord_.9s_both] flex-wrap items-baseline gap-x-3 gap-y-1 text-[15px] leading-[1.45] font-light tracking-[-0.005em] transition-[opacity,translate] duration-200 ease-out"
      style={{ animationDelay: `${delay}ms`, opacity: leaving ? 0 : undefined, translate: leaving ? '0 -4px' : undefined }}
      title="Suggested by Willow from your own check-ins and routine, and checked"
    >
      <Glyph g={line.g} />
      <span className="min-w-0 flex-1">{line.t}</span>
      <span className="ml-6.5 flex items-center gap-1">
        <button type="button" onClick={line.action!.run} className="min-h-8 rounded-pill bg-white/60 px-3 text-[12.5px] shadow-[inset_0_0_0_1px_rgba(255,255,255,.7)] backdrop-blur-[12px] transition-[background,translate] duration-200 hover:-translate-y-px hover:bg-white/85">
          {line.action!.label}
        </button>
        {line.onDismiss ? (
          <button type="button" onClick={dismiss} aria-label={`Dismiss: ${line.t}`} className="grid size-8 place-items-center rounded-full text-ink/55 transition-colors duration-200 hover:bg-white/50 hover:text-ink">
            <svg aria-hidden viewBox="0 0 16 16" className="size-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        ) : null}
      </span>
    </p>
  )
}

/** A soft blurred bloom on its stem, masked into the right of the card (the design's hero flower, in CSS). */
function Bloom() {
  const petal = (left: string, top: string, w: string, h: string, rotate: number, colour: string, blur = 8) => (
    <span className="absolute rounded-[50%]" style={{ left, top, width: w, height: h, rotate: `${rotate}deg`, background: `radial-gradient(closest-side, ${colour} 0%, ${colour} 45%, transparent 100%)`, filter: `blur(${blur}px)` }} />
  )
  return (
    <span
      aria-hidden
      className="absolute -z-10 aspect-square animate-[wBreathe_14s_ease-in-out_infinite]"
      style={{
        right: '-4%',
        top: '-14%',
        height: '128%',
        filter: 'blur(5px) saturate(1.08)',
        WebkitMaskImage: 'linear-gradient(90deg, transparent 0%, #000 38%)',
        maskImage: 'linear-gradient(90deg, transparent 0%, #000 38%)',
      }}
    >
      {/* stems and leaves (teal into blue) */}
      <span className="absolute rounded-pill" style={{ left: '54.5%', top: '36%', width: '1.6%', height: '66%', rotate: '-3deg', background: 'linear-gradient(180deg, #7DB5B0, #4C86D8)', filter: 'blur(2px)' }} />
      <span className="absolute rounded-pill" style={{ left: '39%', top: '70%', width: '1.4%', height: '32%', rotate: '6deg', background: 'linear-gradient(180deg, #7DB5B0, #4C86D8)', filter: 'blur(2px)' }} />
      {petal('55%', '52%', '7%', '22%', 18, 'rgba(110,170,190,.85)', 4)}
      {petal('42%', '82%', '24%', '20%', 0, 'rgba(76,134,216,.75)', 10)}
      {/* upper bloom: lilac-blue petals, a closed bud, an orange flower beside it */}
      {petal('34%', '10%', '38%', '26%', -8, 'rgba(143,168,240,.95)', 7)}
      {petal('46%', '9%', '24%', '16%', 0, 'rgba(227,181,240,.85)', 7)}
      {petal('49%', '29%', '9%', '12%', 0, 'rgba(110,140,130,.75)', 4)}
      {petal('56%', '18%', '32%', '30%', 10, 'rgba(255,184,150,.95)', 8)}
      {petal('61%', '25%', '18%', '16%', 0, 'rgba(255,107,74,.9)', 6)}
      {/* lower bloom: peach petals around a coral core */}
      {petal('16%', '46%', '40%', '28%', -6, 'rgba(255,184,150,.95)', 8)}
      {petal('20%', '50%', '30%', '20%', 0, 'rgba(255,150,105,.95)', 6)}
      {petal('30%', '55%', '14%', '11%', 0, 'rgba(255,107,74,.95)', 5)}
    </span>
  )
}
