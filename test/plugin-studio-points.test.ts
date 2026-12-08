// 0.30 (TES-327): the Studio extension points for the media library and the editor are part of the plugin API
// (manifest extension points, typings, the @separecms/studio shim), and the first-party plugins use them instead of the
// old image-field wrapper. The UI itself is covered by e2e/tests/plugin-studio-points.spec.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EXTENSION_POINTS, checkManifest } from '../src/plugins/manifest.ts'

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const POINTS = ['mediaActions', 'assetPanels', 'assetSources', 'documentBadges', 'documentViews']

test('the 0.30 Studio slots are extension points with typings', () => {
  for (const p of POINTS) assert.ok((EXTENSION_POINTS as readonly string[]).includes(`studio.${p}`), p)
  const dts = read('sdk/studio.d.ts')
  for (const s of ['mediaActions?: MediaAction[]', 'assetPanels?: AssetPanel[]', 'assetSources?: AssetSource[]', 'documentBadges?: DocumentBadge[]', 'documentViews?: DocumentView[]',
    'export interface MediaActionContext', 'export interface AssetSourceProps', 'useBadge(props: DocumentBadgeProps)', 'export const Progress: C']) assert.ok(dts.includes(s), s)
  const admin = read('admin/src/components/plugins/types.ts')
  for (const p of POINTS) assert.ok(admin.includes(`${p}?:`), `admin types: ${p}`)
})

test('@separecms/studio exports the shadcn Dialog, DropdownMenu and Progress components', () => {
  const shim = read('admin/public/plugin-shims/studio.js')
  const exported = new Set(shim.slice(shim.indexOf('export const {') + 14, shim.indexOf('} = M')).split(',').map((s) => s.trim()).filter(Boolean))
  for (const n of ['Dialog', 'DialogContent', 'DialogHeader', 'DialogTitle', 'DialogDescription', 'DialogFooter', 'DialogClose', 'DialogTrigger',
    'DropdownMenu', 'DropdownMenuTrigger', 'DropdownMenuContent', 'DropdownMenuItem', 'DropdownMenuCheckboxItem', 'DropdownMenuSeparator', 'Progress']) assert.ok(exported.has(n), n)
})

test('AI Assets and SEO use the new points; the image field wrapper is gone', () => {
  const ai = read('plugins/ai-assets/studio/index.js')
  assert.ok(!/fieldTypes\s*:/.test(ai), 'no fieldTypes.image wrapper')
  for (const k of ['assetSources:', 'mediaActions:', 'assetPanels:']) assert.ok(ai.includes(k), k)
  assert.ok(!ai.includes("from 'react-dom'"), 'no hand-made modal (createPortal)')
  const aiManifest = JSON.parse(read('plugins/ai-assets/manifest.json'))
  assert.ok(!aiManifest.extensionPoints.includes('studio.fieldTypes'))
  assert.deepEqual(aiManifest.provides.studio.mediaActions, ['generate', 'alt-text', 'focal-points', 'tags'])
  assert.deepEqual(checkManifest(aiManifest).errors, [])
  const seo = read('plugins/seo/studio/index.js')
  assert.ok(seo.includes('documentViews:'), 'documentViews')
  assert.ok(seo.includes('useBadge: useSeoBadge'), 'the SEO score is the SEO analysis tab badge (0.43)')
  assert.ok(!seo.includes('documentBadges:'), 'no header badge: the editor header stays uncluttered (0.43)')
  const seoManifest = JSON.parse(read('plugins/seo/manifest.json'))
  assert.ok(seoManifest.extensionPoints.includes('studio.documentViews'))
  assert.deepEqual(checkManifest(seoManifest).errors, [])
})
