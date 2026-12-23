#!/usr/bin/env node
// The pictures of the settings form's choices (2026-11-17): a thumbnail of each built-in template, drawn by the real
// renderer with the default theme and sample text, and a specimen of each bundled font. Written to studio/cards/previews/,
// which the Studio serves at /admin/plugins/seo/cards/previews/<file> (the manifest's options.list[].preview).
// Run after changing a template or a bundled font:  node plugins/seo/scripts/build-previews.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { BUILTIN_TEMPLATES } from '../cards/templates.js'
import { DEFAULT_THEME, onAccent } from '../cards/config.js'
import { loadSatori, renderCard } from '../cards/render.js'
import { BUNDLED_FONTS, fontsFor } from '../cards/typefaces.js'

const out = new URL('../studio/cards/previews/', import.meta.url)
mkdirSync(out, { recursive: true })
const sharp = createRequire(import.meta.url)('sharp')

// A drawn landscape in the accent's colours stands for the photo.
const photo = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c7d2fe"/><stop offset="1" stop-color="#fef3c7"/></linearGradient></defs><rect width="1200" height="630" fill="url(#sky)"/><circle cx="820" cy="210" r="70" fill="#fde68a"/><path d="M0 460 L300 260 L560 430 L820 300 L1200 480 V630 H0Z" fill="#6474d9"/><path d="M0 540 L380 400 L760 540 L1200 420 V630 H0Z" fill="#2b3fd8"/></svg>`)).jpeg({ quality: 92 }).toBuffer()
const values = {
  title: 'How we plan a launch in one week', subtitle: 'A short guide for small teams, from the first draft to the day it goes live.', eyebrow: 'Guide',
  image: `data:image/jpeg;base64,${photo.toString('base64')}`, logo: '', alt: '', date: '1 Jan 2026', 'site.name': 'Your website', 'site.host': 'example.com', 'type.title': 'Guide',
  ...Object.fromEntries(Object.entries(DEFAULT_THEME).map(([k, v]) => [`theme.${k}`, v])), 'theme.onAccent': onAccent(DEFAULT_THEME),
}

for (const [name, def] of Object.entries(BUILTIN_TEMPLATES)) {
  const { bytes } = await renderCard({ template: { name, def }, values, size: { width: 1200, height: 630 }, format: 'png' })
  const small = await sharp(bytes).resize({ width: 480 }).jpeg({ quality: 82, mozjpeg: true }).toBuffer()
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
