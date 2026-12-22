// The demo's instance config: SEO insights and (in a checkout of the repository) the Blocks kit example next to the
// built-in plugins. Try it:
//   SEPARE_CONFIG=plugins/separe.config.mjs npm run demo    (the demo turns Blocks kit on in the Demo site and uses it)
//   SEPARE_CONFIG=plugins/separe.config.mjs npm start
// then enable and configure them per project under Settings › Modules & plugins.
// The built-in SEO plugin (plugins/seo) loads without an entry; it is listed here only to show instance options.
import { existsSync } from 'node:fs'
import { defineConfig } from 'separe/schema'
import seoInsights from './seo-insights/index.js'
// The example plugin of docs/extending/custom-blocks-and-sections.md. It imports `separe/schema` too: inside this
// repository that resolves to the root package (`separe`, sdk/schema.js), so it loads from examples/ as it is. The npm
// package @separecms/server and the Docker image ship no examples/: there the config loads without it.
const blocksKitFile = new URL('../examples/plugins/blocks-kit/index.js', import.meta.url)
const blocksKit = existsSync(blocksKitFile) ? (await import(blocksKitFile.href)).default : null

export default defineConfig({
  plugins: [
    // Built in and on by default. The options are every project's defaults: a project changes them in its own Settings ›
    // Modules & plugins › SEO › Configure (site names and titles live in each site's settings).
    { use: 'builtin:seo', options: { robots: { disallow: ['/api/'] }, scoreThreshold: 40 } },
    // Search Console data and link suggestions. An instance admin pastes a service account key in Server admin › Modules & plugins ›
    // SEO insights › Configure; for a demo without Google, start the server with SEPARE_SEO_INSIGHTS_MOCK=1 and use the key
    // "mock" (docs/guides/seo-insights.md).
    seoInsights,
    // A call-to-action block and a pricing table section (examples/plugins/blocks-kit). Off in new projects; the seed
    // turns it on in the Demo site, puts its types in the post body and the page builder, and uses both
    // (Connect an AI agent, Services › Content strategy). examples/next-site renders them with the plugin's components.
    ...(blocksKit ? [{ use: blocksKit, enabled: false }] : []),
    // Built-in plugins (SEO, AI visibility) load without an entry. List one only to give every project another default,
    // e.g. { use: 'builtin:seo', options: { aiTraining: 'disallow' } } (docs/guides/geo.md).
  ],
})
