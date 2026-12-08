// TES-543 (review): the Studio loads every transformed image from the CMS origin, where the signed-in session keeps
// free parameters. The media host (SEPARE_MEDIA_URL) is anonymous, so a "presets only" project refuses `w`, `fit`,
// `rect`… there. The helpers move an asset URL to the CMS origin, and a source guard keeps new previews on them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { imageVariant, thumb } from '../admin/src/lib/asset-urls.ts'
import { previewImageUrl } from '../admin/src/fields/pt/block-preview.ts'

const CDN = 'https://cdn.example.com/images/p1/production/0b762e3a6f64678a26983ba045e271679b14e55b-1200x800.jpg'
const PATH = '/images/p1/production/0b762e3a6f64678a26983ba045e271679b14e55b-1200x800.jpg'

test('the helpers load transformed images from the CMS origin, keep signatures and leave SVGs alone', () => {
  assert.equal(imageVariant(CDN, 'w=100'), `${PATH}?w=100`)
  assert.equal(imageVariant(`${CDN}?exp=1&sig=abc`, 'w=100'), `${PATH}?exp=1&sig=abc&w=100`)
  assert.equal(imageVariant(PATH, 'w=100'), `${PATH}?w=100`)
  assert.equal(imageVariant('https://cdn.example.com/images/p1/production/abc-10x10.svg', 'w=100'), 'https://cdn.example.com/images/p1/production/abc-10x10.svg')
  assert.equal(imageVariant('', 'w=1'), '')
  assert.equal(thumb(CDN, 40), `${PATH}?w=40&h=40&fit=crop&auto=format`)
  assert.equal(previewImageUrl(CDN, undefined, null, 300), `${PATH}?w=300&auto=format&fit=max`)
  // Not an asset path: unchanged.
  assert.equal(imageVariant('https://example.com/pic.jpg', 'w=1'), 'https://example.com/pic.jpg?w=1')
})

const SRC = join(import.meta.dirname, '..', 'admin', 'src')
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f)
  return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : []
})

/** Files that build transform parameters themselves, each through studioAssetUrl (or a copy of it). */
const HELPERS = new Set([
  'lib/asset-urls.ts', // imageVariant, thumb
  'fields/pt/block-preview.ts', // previewImageUrl (import-free copy of studioAssetUrl)
  'components/media/shared.tsx', // tileThumb, previewUrl
  'components/pagebuilder/model.ts', // previewSrc
  'components/media/AssetUrlsTab.tsx', // the public URL builder people copy for websites (not loaded by the Studio)
  'screens/settings/ImagePresets.tsx', // example presets and help text
])

test('guard: transform parameters are added only through the helpers (sized, imageVariant, thumb, tileThumb, RefImage params, useRefUrl)', () => {
  const bad: string[] = []
  for (const p of files(SRC)) {
    const rel = relative(SRC, p).replaceAll('\\', '/')
    if (HELPERS.has(rel)) continue
    readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
      const code = line.trim()
      if (code.startsWith('*') || code.startsWith('//') || code.startsWith('/*')) return
      if (!/[`'"?&](w|h|fit|rect)=(\$\{|\d)/.test(code)) return
      if (/\b(sized|imageVariant|thumb|tileThumb|useRefUrl)\(|\bparams=["{]/.test(code)) return
      bad.push(`${rel}:${i + 1}: ${code.slice(0, 120)}`)
    })
  }
  assert.deepEqual(bad, [], 'add image parameters with sized()/imageVariant() from lib/schema.ts, so the Studio loads them from its own origin')
})
