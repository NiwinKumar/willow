/** `npm test`: Willow Proof · Shelf vs results template and ordering (features/retail/shelf.ts). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ShelfCategory, ShelfFlag, ShelfProduct } from '../src/lib/api.ts'
import { flagsFor, gapRows, templateCsv } from '../src/features/retail/shelf.ts'

const cat = { category: 'serum', label: 'Serums', products: [{ product_id: 'a', brand: 'The Ordinary', product: 'Alpha Arbutin 2% + HA' }, { product_id: 'b', brand: 'X', product: 'Say "hi", ok' }] } as unknown as ShelfCategory

test('the template lists every measured product with a blank facings column', () => {
  assert.equal(templateCsv([cat]), 'product_id,product,category,facings\na,The Ordinary Alpha Arbutin 2% + HA,Serums,\nb,"X Say ""hi"", ok",Serums,\n')
})

test('the picked category’s flags come first', () => {
  const f = (category: string, product_id: string) => ({ category, product_id }) as ShelfFlag
  assert.deepEqual(flagsFor([f('mask', 'm'), f('serum', 's'), f('toner', 't')], 'serum').map((x) => x.product_id), ['s', 'm', 't'])
})

test('the gap chart keeps flagged products and real gaps, sorted delivers-more first', () => {
  const p = (product_id: string, gap: number) => ({ product_id, gap }) as ShelfProduct
  const products = [p('noise', 0.01), p('under', 0.04), p('flagged', 0), p('over', -0.02), p('flat', 0)]
  const out = gapRows(products, new Set(['flagged']))
  assert.deepEqual(out.rows.map((r) => r.product_id), ['under', 'flagged', 'over'])
  assert.equal(out.inStep, 2)
  assert.equal(out.scale, 0.05) // never under 5 pts, so a 4-point gap doesn't fill the track
  assert.equal(gapRows(products, new Set(), true).rows.length, 5)
})
