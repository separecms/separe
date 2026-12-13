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

test('TES-803: a document panel may give its own count (useBadge), typed in both places and used by the fixture', () => {
  const panel = (src: string) => { const at = src.indexOf('export interface DocumentPanel {'); return src.slice(at, src.indexOf('\n}', at)) }
  for (const f of ['sdk/studio.d.ts', 'admin/src/components/plugins/types.ts']) assert.match(panel(read(f)), /useBadge\?\(props: DocumentBadgeProps\): DocumentBadgeDescription \| null/, f)
  // Optional: a panel without it keeps working (the first-party panels have none).
  assert.ok(!read('plugins/seo-insights/studio/index.js').includes('useBadge'))
  // The Calm Document panels menu shows it beside the panel's item, inside a silent plugin boundary; Classic passes no props.
  const slots = read('admin/src/components/plugins/EditorSlots.tsx')
  assert.match(slots, /x\.useBadge && badgeProps && \(\s*<PluginBoundary [^>]*silent>\s*<PanelCount/)
  assert.match(read('admin/src/screens/editor/Editor.tsx'), /<PluginPanelItems [^>]*badgeProps=\{\{ id, type: typeDef\.name, typeDef, document: doc, locale: effLocale \}\}/)
  const classic = slots.slice(slots.indexOf('export function PluginPanelButtons'), slots.indexOf('export function PluginPanelItems'))
  assert.ok(classic.includes('<PluginPanelMenuItems') && !classic.includes('badgeProps'), 'Classic header buttons and the SEO menu show no count')
  assert.match(read('e2e/support/plugins/studio-points-example/studio/index.js'), /documentPanels: \[\{ name: 'words'[^\n]*useBadge:/)
  assert.match(read('docs/reference/plugin-api/studio.md'), /documentPanels: \[\{ name, title, icon\?, types\?, component, useBadge\? \}\]/)
})

test('TES-837: asset panels have a placement and an order; asset AI actions are an extension point with typings', () => {
  assert.ok((EXTENSION_POINTS as readonly string[]).includes('studio.assetAiActions'))
  for (const f of ['sdk/studio.d.ts', 'admin/src/components/plugins/types.ts']) {
    const src = read(f)
    assert.ok(src.includes('assetAiActions?: AssetAiAction[]'), `${f}: assetAiActions`)
    assert.match(src, /placement\?: 'tab' \| 'side'/, `${f}: AssetPanel.placement`)
    for (const s of ['export interface AssetAiAction', 'export interface AssetAiTarget', 'export interface AssetAiProposal']) assert.ok(src.includes(s), `${f}: ${s}`)
  }
  // AI Assets registers its alt text, tags and focal point there (results come back for review; nothing is saved).
  const ai = read('plugins/ai-assets/studio/index.js')
  assert.ok(ai.includes('assetAiActions:'))
  const manifest = JSON.parse(read('plugins/ai-assets/manifest.json'))
  assert.ok(manifest.extensionPoints.includes('studio.assetAiActions'))
  assert.deepEqual(manifest.provides.studio.assetAiActions, ['alt-text', 'tags', 'focal-point'])
  assert.deepEqual(checkManifest(manifest).errors, [])
  assert.match(read('docs/reference/plugin-api/studio.md'), /assetAiActions: \[\{ name, title, fills/)
})
