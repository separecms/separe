// 0.30 (TES-327): the Studio extension points for the media library and the editor are part of the plugin API
// (manifest extension points, typings, the @separecms/studio shim), and the first-party plugins use them instead of the
// old image-field wrapper. The UI itself is covered by e2e/tests/plugin-studio-points.spec.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EXTENSION_POINTS, checkManifest } from '../src/plugins/manifest.ts'
import type { StudioPluginDefinition } from '../sdk/studio.d.ts'

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

// The contract has one definition, sdk/studio.d.ts: the Studio imports its types (`@separecms/studio`), and
// components/plugins/sdk.ts `satisfies` it, so the Studio's typecheck fails when they differ. Here the server's list of
// extension points must name exactly the slots of StudioPluginDefinition; `npm run typecheck` fails when one is missing.
type Slot = Exclude<keyof StudioPluginDefinition, 'name' | 'apiVersion' | 'settings'>
type StudioPoint = Extract<(typeof EXTENSION_POINTS)[number], `studio.${string}`>
type Same<A, B> = [Exclude<A, B>, Exclude<B, A>] extends [never, never] ? true : false
const samePoints: Same<StudioPoint, `studio.${Slot}`> = true

test('every Studio slot of the plugin contract is an extension point', () => {
  assert.ok(samePoints)
  assert.ok(EXTENSION_POINTS.includes('studio.assetAiActions'))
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

test('TES-803: a document panel may give its own count (useBadge), used by the fixture', () => {
  // Optional: a panel without it keeps working (the first-party panels have none).
  assert.ok(!read('plugins/seo-insights/studio/index.js').includes('useBadge'))
  // The Document panels menu shows it beside the panel's item, inside a silent plugin boundary.
  const slots = read('admin/src/components/plugins/EditorSlots.tsx')
  assert.match(slots, /x\.useBadge && badgeProps && \(\s*<PluginBoundary [^>]*silent>\s*<PanelCount/)
  assert.match(read('admin/src/screens/editor/Editor.tsx'), /<PluginPanelItems [^>]*badgeProps=\{\{ id, type: typeDef\.name, typeDef, document: doc, locale: effLocale \}\}/)
  assert.match(read('e2e/support/plugins/studio-points-example/studio/index.js'), /documentPanels: \[\{ name: 'words'[^\n]*useBadge:/)
  assert.match(read('docs/reference/plugin-api/studio.md'), /documentPanels: \[\{ name, title, icon\?, types\?, component, useBadge\? \}\]/)
})

test('TES-837: AI Assets registers its asset AI actions', () => {
  // AI Assets registers its alt text, tags and focal point there (results come back for review; nothing is saved).
  const ai = read('plugins/ai-assets/studio/index.js')
  assert.ok(ai.includes('assetAiActions:'))
  const manifest = JSON.parse(read('plugins/ai-assets/manifest.json'))
  assert.ok(manifest.extensionPoints.includes('studio.assetAiActions'))
  assert.deepEqual(manifest.provides.studio.assetAiActions, ['alt-text', 'tags', 'focal-point'])
  assert.deepEqual(checkManifest(manifest).errors, [])
  assert.match(read('docs/reference/plugin-api/studio.md'), /assetAiActions: \[\{ name, title, fills/)
})
