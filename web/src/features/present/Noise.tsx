import '../website/website.css'

import { useEffect } from 'react'

import { SoftBackdrop } from '../website/Decor'
import { NoiseDemo } from '../website/NoiseDemo'

/**
 * /present/noise (the path's first card): the judge tour's "Same face, two photos" on a page of its own, so the
 * demo opens on the idea with nothing else to read. Two photos of one sitting never measure the same; a score app
 * reports that difference as a change, Willow as the person's normal range. Every number is the engine's.
 */
const BACKDROP = 'radial-gradient(45% 45% at 88% 8%, rgba(246,222,92,.5), transparent 70%), radial-gradient(42% 44% at 6% 86%, rgba(156,211,255,.45), transparent 70%), var(--bg-canvas)'

export default function Noise() {
  useEffect(() => {
    document.title = 'Same face, two photos · Willow'
  }, [])
  return (
    <div className="relative flex min-h-dvh flex-col justify-center overflow-x-clip p-[clamp(16px,3vw,32px)] pb-28">
      <SoftBackdrop background={BACKDROP} />
      <main className="relative mx-auto w-full max-w-[1180px] animate-[wRiseLg_.6s_cubic-bezier(.2,.7,.2,1)_both]">
        <NoiseDemo />
      </main>
    </div>
  )
}
