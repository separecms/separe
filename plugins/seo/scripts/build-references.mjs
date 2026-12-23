#!/usr/bin/env node
// The references of the picture tests (test/plugin-seo-card-pictures.test.ts): each built-in template with a photo,
// without one, with the longest title, on a dark background and with a light accent, and the layouts of blocks. Names as
// arguments draw only those. Run it only after a change of a
// template or of the renderer that is meant to be seen, look at the pictures in the diff, and bump RENDER_VERSION
// (cards/config.js):  node plugins/seo/scripts/build-references.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { asReference, shareCardCases } from '../../../test/share-card-cases.ts'
import { onAccent } from '../cards/config.js'
import { renderCard } from '../cards/render.js'
import { BUILTIN_TEMPLATES } from '../cards/templates.js'

const out = new URL('../../../test/fixtures/share-cards/', import.meta.url)
mkdirSync(out, { recursive: true })
const only = process.argv.slice(2)
for (const c of await shareCardCases()) {
  if (only.length && !only.some((n) => c.name.startsWith(n))) continue
  const { bytes } = await renderCard({ template: { name: c.template, def: c.def ?? BUILTIN_TEMPLATES[c.template] }, values: { ...c.values, 'theme.onAccent': onAccent(c.theme) }, size: { width: 1200, height: 630 }, format: 'png' })
  writeFileSync(new URL(`${c.name}.jpg`, out), await asReference(bytes))
  console.log(`${c.name}.jpg`)
}
