#!/usr/bin/env node
// The pictures of the settings form's choices (2026-11-17): a thumbnail of each built-in template, drawn by the real
// renderer with the default theme and sample text, and a specimen of each bundled font. Written to studio/previews/,
// which the Studio serves at /admin/plugins/seo/cards/previews/<file> (the manifest's options.list[].preview).
// Run after changing a template or a bundled font:  node plugins/seo/scripts/build-previews.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { BUILTIN_TEMPLATES } from '../cards/templates.js'
import { sampleCard } from '../cards/service.js'
import { BUNDLED_FONTS, fontsFor, loadSatori } from '../cards/render.js'

const out = new URL('../studio/cards/previews/', import.meta.url)
mkdirSync(out, { recursive: true })
const sharp = createRequire(import.meta.url)('sharp')

for (const name of Object.keys(BUILTIN_TEMPLATES)) {
  const { body } = await sampleCard({ options: { template: name }, ctx: null })
  const small = await sharp(Buffer.from(body)).resize({ width: 480 }).jpeg({ quality: 82, mozjpeg: true }).toBuffer()
  writeFileSync(new URL(`template-${name}.jpg`, out), small)
  console.log(`template-${name}.jpg ${small.length} bytes`)
}

const satori = await loadSatori()
for (const family of Object.keys(BUNDLED_FONTS)) {
  const tree = {
    type: 'div',
    props: {
      style: { display: 'flex', alignItems: 'center', gap: 28, width: 480, height: 160, padding: '0 32px', backgroundColor: '#ffffff', color: '#111827', fontFamily: family },
      children: [
        { type: 'div', props: { style: { fontSize: 84, fontWeight: 700, lineHeight: 1 }, children: 'Aa' } },
        { type: 'div', props: { style: { display: 'flex', flexDirection: 'column', gap: 6 }, children: [
          { type: 'div', props: { style: { fontSize: 30, fontWeight: 700, lineHeight: 1.1 }, children: 'Launch day' } },
          { type: 'div', props: { style: { fontSize: 20, fontWeight: 400, color: '#4b5563', lineHeight: 1.3 }, children: 'The quick brown fox' } },
        ] } },
      ],
    },
  }
  const svg = await satori(tree, { width: 480, height: 160, fonts: fontsFor([family]) })
  const png = await sharp(Buffer.from(svg)).png({ compressionLevel: 9, palette: true }).toBuffer()
  const file = `font-${BUNDLED_FONTS[family]}.png`
  writeFileSync(new URL(file, out), png)
  console.log(`${file} ${png.length} bytes`)
}
