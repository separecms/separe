// e2e fixture (0.30, e2e/tests/plugin-studio-points.spec.ts): a small plugin that uses every Studio extension point
// added in 0.30 (mediaActions, assetPanels, assetSources, documentBadges, documentViews) and the new @separecms/studio
// exports (Dialog*, DropdownMenu*, Progress). It has no server code; the Studio part is studio/index.js.
// A plain object (e2e/ has its own package.json, so `separe/schema` and its definePlugin do not resolve from here).

export default {
  name: 'studio-points-example',
  version: '1.0.0',
  title: 'Studio points (example)',
  description: 'Example media actions, asset panels, an asset source, document badges and a document view.',
  icon: new URL('./icon.svg', import.meta.url), // the plugin's own icon (docs/reference/plugin-catalog.md#icons)
  studio: { entry: new URL('./studio/index.js', import.meta.url) },
}
