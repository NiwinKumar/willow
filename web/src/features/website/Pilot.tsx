import './website.css'

import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'

import { api } from '../../lib/api'
import { backButton, SoftBackdrop } from './Decor'

/**
 * /pilot: the page sent to people who agree to try Willow for real (Dec 2 juror: every retailer number rests on a
 * simulated cohort). Three steps, each one line, then Start. It says plainly what joining shares (numbers under a
 * one-way code, never photos or a name) and that real-only numbers appear only from 10 people, the same rule as
 * everywhere in Proof. The count is the api's own (people who opted in, as of the last cohort refresh).
 *
 * Four tests: (1) it tells a friend exactly what to do and what they give; (2) three numbered steps and one button;
 * (3) nothing moves while reading; (4) the website's canvas, serif headline, glass cards and pills.
 */
const BACKDROP = 'radial-gradient(45% 45% at 88% 8%, rgba(143,201,176,.5), transparent 70%), radial-gradient(42% 44% at 6% 86%, rgba(255,178,122,.45), transparent 70%), var(--bg-canvas)'
const LINK = 'meetwillow.web.app/pilot'
const SMALLEST_GROUP = 10

const STEPS: [string, string][] = [
  ['Open this page on your phone', 'The camera on a phone is all Willow needs. No app to install.'],
  ['Switch sharing on', 'On the first screen, turn on “Share aggregate results with brands and retailers”. Numbers only, under a one-way code: never photos, never your name.'],
  ['Take one check-in', 'Five photos of your face by a window, about two minutes. Add the products you use, so a later check-in can say what changed.'],
]

export default function Pilot() {
  const [real, setReal] = useState<number | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    document.title = 'Join the pilot · Willow'
    let alive = true
    api
      .retailerInsights({ cohort: 'mixed', range: 'all' })
      .then((r) => alive && setReal(r.cohort.real))
      .catch(() => undefined) // the page reads the same without the count
    return () => {
      alive = false
    }
  }, [])

  const share = async () => {
    const url = `https://${LINK}`
    try {
      if (navigator.share) await navigator.share({ title: 'Willow pilot', text: 'Two minutes, one check-in.', url })
      else {
        await navigator.clipboard.writeText(url)
        setCopied(true)
        window.setTimeout(() => setCopied(false), 2000)
      }
    } catch {
      /* closed the share sheet, or no clipboard: the link is written on the page */
    }
  }

  const left = real === null ? null : Math.max(SMALLEST_GROUP - real, 0)
  return (
    <div className="relative flex min-h-dvh flex-col gap-[18px] overflow-x-clip p-[clamp(16px,3vw,32px)]">
      <SoftBackdrop background={BACKDROP} />
      <header className="relative">
        <Link to="/" aria-label="Back to Willow" className={backButton}>
          ←
        </Link>
      </header>
      <main className="relative mx-auto flex w-full max-w-[880px] animate-[wRiseLg_.6s_cubic-bezier(.2,.7,.2,1)_both] flex-col gap-6 pb-10">
        <div className="flex flex-col gap-3 pt-[clamp(8px,3vw,32px)]">
          <h1 className="m-0 font-serif text-[clamp(44px,7vw,84px)] font-normal leading-[.94]">Two minutes. One check-in.</h1>
          <p className="m-0 max-w-[620px] leading-normal text-[#3E3C38] [text-wrap:pretty]">
            Willow measures whether a skincare product changed your skin, against your own normal range. Its retailer view runs on a simulated cohort today, labelled as simulated everywhere. This pilot adds real people.
          </p>
          {real !== null ? (
            <p role="status" className="m-0 flex w-fit flex-wrap items-center gap-x-2 gap-y-0.5 rounded-[20px] bg-white/60 px-4 py-2 text-[14px]">
              <span className="font-mono tabular-nums">{real}</span>
              {real === 1 ? 'real person has' : 'real people have'} joined
              <span className="text-ink-2">{left ? `${left} more for the first real-only numbers` : 'real-only numbers are on'} (groups under {SMALLEST_GROUP} are always hidden)</span>
            </p>
          ) : null}
        </div>

        <ol aria-label="How to join" className="m-0 grid list-none gap-3 p-0 md:grid-cols-3">
          {STEPS.map(([title, body], i) => (
            <li key={title} className="glass flex flex-col gap-2 rounded-[30px] p-5">
              <span aria-hidden className="font-dot text-[34px] leading-none text-ink-2">{String(i + 1).padStart(2, '0')}</span>
              <span className="text-[18px] leading-[1.2] tracking-[-0.01em]">{title}</span>
              <span className="text-[13.5px] leading-[1.5] text-ink-2">{body}</span>
              {i === 0 ? (
                <button type="button" onClick={() => void share()} className="mt-1 flex min-h-11 w-fit items-center gap-2 rounded-pill bg-white/70 px-4 text-[13.5px] text-ink transition-[background-color,scale] duration-200 hover:bg-white active:scale-[.97]">
                  <span className="font-mono text-[12.5px]">{LINK}</span>
                  <span aria-live="polite" className="text-ink-2">{copied ? 'Copied' : 'Share'}</span>
                </button>
              ) : null}
            </li>
          ))}
        </ol>

        <div className="flex flex-wrap items-center gap-3">
          <Link to="/welcome" className="flex min-h-12 items-center gap-2.5 rounded-pill bg-selected py-0 pl-5 pr-2 text-[15px] text-inverse no-underline transition-[scale] duration-200 active:scale-[.97]">
            Start
            <span aria-hidden className="grid size-9 place-items-center rounded-full bg-white text-ink">→</span>
          </Link>
          <Link to="/terms" className="min-h-11 content-center px-2 text-[14px] text-ink-2 underline underline-offset-4">
            What is shared, and how to switch it off
          </Link>
        </div>
        <p className="m-0 text-[12.5px] leading-[1.5] text-ink-2">Willow describes how skin looks. It is not a medical assessment; see a dermatologist for anything that worries you.</p>
      </main>
    </div>
  )
}
