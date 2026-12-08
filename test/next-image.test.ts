// TES-150: in the Next example, next/image renders Separe image URLs with the Separe loader (Separe resizes, crops and
// encodes; Next only picks the width).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createImageUrlBuilder, separeImageLoader } from '../sdk/image.js'

const image = { _type: 'image', asset: { _ref: 'image-0123456789abcdef0123456789abcdef01234567-1200x800-jpg' }, hotspot: { x: 0.3, y: 0.4, width: 0.5, height: 0.5 } }

test('Separe CDN URLs go through the Separe loader', () => {
  const url = createImageUrlBuilder({ apiHost: 'https://cms.example.com', projectId: 'p1', dataset: 'production' }).image(image).width(480).height(300).fit('crop').url()
  // TES-707: 960 is rounded up to the ladder's 1080 (h scaled with it).
  assert.match(separeImageLoader({ src: url, width: 960, quality: 70 }), /[?&]w=1080&?.*h=675|h=675.*w=1080/)
})

test('the example component wires it up', () => {
  const root = join(import.meta.dirname, '../examples/next-site')
  const component = readFileSync(join(root, 'components/SepareImage.tsx'), 'utf8')
  assert.match(component, /<Image \{\.\.\.props\} loader=\{separeImageLoader\} \/>/)
})
