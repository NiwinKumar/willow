/**
 * A made-up bathroom shelf drawn on a canvas (pack fronts with brand and name only, no people), so anyone without
 * their own shelf to hand can watch Snap your shelf read one. It is a real image to the api; nothing is pre-parsed.
 * Four packs are catalog products (an AHA toner and a retinal, so the routine check has a pairing to flag), one is not.
 */
const PACKS: {
  brand: string
  name: string[]
  w: number
  h: number
  fill: string
  ink: string
}[] = [
  {
    brand: 'CeraVe',
    name: ['Hydrating', 'Cleanser'],
    w: 190,
    h: 430,
    fill: '#f4f7fb',
    ink: '#1f4e8c',
  },
  {
    brand: 'The Ordinary',
    name: ['Glycolic Acid 7%', 'Exfoliating Toner'],
    w: 170,
    h: 470,
    fill: '#f6f4ef',
    ink: '#1d1d1b',
  },
  {
    brand: 'The Ordinary',
    name: ['Retinal 0.2%', 'Emulsion'],
    w: 140,
    h: 330,
    fill: '#ffffff',
    ink: '#1d1d1b',
  },
  {
    brand: 'La Roche-Posay',
    name: ['Anthelios UVMune 400', 'Invisible Fluid', 'SPF50+'],
    w: 150,
    h: 360,
    fill: '#fdfbf3',
    ink: '#0d5ea8',
  },
  {
    brand: 'Lumen Lab',
    name: ['Night Recovery', 'Serum'],
    w: 140,
    h: 300,
    fill: '#ece7f4',
    ink: '#3b2d5c',
  },
]

export async function sampleShelfFile(): Promise<File> {
  const c = document.createElement('canvas')
  c.width = 1400
  c.height = 900
  const g = c.getContext('2d')!
  g.fillStyle = '#e6e0d6' // wall
  g.fillRect(0, 0, c.width, c.height)
  g.fillStyle = '#c9b99f' // shelf
  g.fillRect(0, 760, c.width, 50)
  g.fillStyle = '#b3a283'
  g.fillRect(0, 810, c.width, 14)
  let x = 80
  for (const p of PACKS) {
    const y = 760 - p.h
    g.fillStyle = 'rgba(0,0,0,.12)'
    g.fillRect(x + 8, y + 8, p.w, p.h)
    g.fillStyle = p.fill
    g.fillRect(x, y, p.w, p.h)
    g.fillStyle = p.ink
    g.textAlign = 'center'
    g.font = '700 22px Helvetica, Arial, sans-serif'
    g.fillText(p.brand.toUpperCase(), x + p.w / 2, y + 70, p.w - 16)
    g.font = '18px Helvetica, Arial, sans-serif'
    p.name.forEach((line, i) => g.fillText(line, x + p.w / 2, y + 120 + i * 28, p.w - 16))
    x += p.w + 70
  }
  const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.9))
  return new File([blob], 'sample-shelf.jpg', { type: 'image/jpeg' })
}
