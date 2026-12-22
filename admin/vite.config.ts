import path from 'node:path'
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const API = 'http://localhost:4400'
const proxied = ['/v1', '/p', '/images', '/files', '/thumbs', '/media', '/mcp', '/llms.txt', '/plugins', '/admin/plugins/'] // WS-A: plugin routes + Studio plugin modules

// TES-361: the Studio names itself `separe-studio/<version>` in X-Separe-Client (src/lib/requestTags.ts).
const version = (JSON.parse(readFileSync(path.resolve(import.meta.dirname, 'package.json'), 'utf8')) as { version: string }).version

// The gates' e2e planner (scripts/gates-plan.mjs, scripts/e2e-map.mjs): the e2e fixtures record which functions of
// the Studio each spec runs (browser coverage), and the source maps say which source file each one is. The maps go to
// .tmp/studio-maps/ next to the checkout, never into dist (the build stays as it was: `hidden` adds no comment).
const REPO = path.resolve(import.meta.dirname, '..')
const MAPS = path.join(REPO, '.tmp', 'studio-maps')
const mapsOutside = (): Plugin => ({
  name: 'separe-maps-outside',
  apply: 'build',
  generateBundle(_options, bundle) {
    try { rmSync(MAPS, { recursive: true, force: true }); mkdirSync(MAPS, { recursive: true }) } catch { /* best effort */ }
    for (const [name, file] of Object.entries(bundle)) {
      if (file.type !== 'asset' || !name.endsWith('.map')) continue
      try { writeFileSync(path.join(MAPS, path.basename(name)), file.source) } catch { /* the planner falls back to names */ }
      delete bundle[name]
    }
  },
})

export default defineConfig({
  base: '/admin/',
  define: { __SEPARE_STUDIO_VERSION__: JSON.stringify(version) },
  plugins: [react(), tailwindcss(), mapsOutside()],
  // WS-K: the server's pure permalink engine, bundled as is (one implementation for the server and the Studio preview).
  // L2: pure field helpers shared with the server (conditions, choices, link values), so both sides agree.
  resolve: { alias: { '@separecms/permalinks': path.resolve(import.meta.dirname, '../src/i18n/permalinks.ts'), '@separecms/fields': path.resolve(import.meta.dirname, '../src/schema/fields/shared/index.ts'), '@separecms/media-kinds': path.resolve(import.meta.dirname, '../src/media/kinds.ts') /* WS-P */, '@separecms/automations': path.resolve(import.meta.dirname, '../src/automations/definition/types.ts') /* TES-281: types only */, '@separecms/groq-format': path.resolve(import.meta.dirname, '../src/query/format.ts') /* TES-358 */, '@separecms/embed': path.resolve(import.meta.dirname, '../sdk/embed.js') /* TES-388 */, '@separecms/countries': path.resolve(import.meta.dirname, '../sdk/countries.js') /* TES-445 */, '@separecms/schema-builder': path.resolve(import.meta.dirname, '../src/schema/builder.ts') /* Schema screen: the wizard's generator */, '@separecms/type-editor': path.resolve(import.meta.dirname, '../src/schema/type-editor.ts') /* TES-480: the type builder's model */, '@separecms/groups': path.resolve(import.meta.dirname, '../src/schema/groups.ts') /* TES-858, TES-859: a field's tabs and privacy */, '@separecms/pt-diff': path.resolve(import.meta.dirname, '../src/content/pt-diff.ts') /* TES-482 (N4): the history's rich-text diff */, '@separecms/automation-diff': path.resolve(import.meta.dirname, '../src/automations/definition/diff.ts') /* TES-774: what changed between versions */, '@separecms/automation-values': path.resolve(import.meta.dirname, '../src/automations/definition/values.ts') /* TES-857: placeholders and condition rules */, '@separecms/editor-layout': path.resolve(import.meta.dirname, '../src/editor/layout.ts') /* the article layout and the editor's panels */, '@': path.resolve(import.meta.dirname, './src') } },
  build: {
    outDir: 'dist', emptyOutDir: true, sourcemap: 'hidden', chunkSizeWarningLimit: 900,
    // TES-015: named vendor chunks. Libraries every page needs (React, the router, TanStack Query) change rarely, so they
    // get their own long-cached chunks; libraries only lazy screens use (the Portable Text editor, charts, Mermaid)
    // are grouped so those screens share one chunk. Never group a library used by both the shell and a lazy screen
    // into a lazy group (the shell would then load the whole group): lazy groups capture only the libraries they name
    // (includeDependenciesRecursively: false), shared helpers stay in automatic chunks. Mermaid's diagrams stay separate.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Tiny helpers the shell itself uses (Vite's preload helper for every lazy import, clsx for cn()). Captured
            // first, so a lazy group that depends on them cannot pull them in and drag itself into the initial load.
            { name: 'vendor-shell', test: /(vite[\\/]preload-helper|node_modules[\\/]clsx[\\/])/, priority: 50 },
            { name: 'vendor-react', test: /node_modules[\\/](react|react-dom|scheduler|use-sync-external-store)[\\/]/, priority: 40 },
            { name: 'vendor-router', test: /node_modules[\\/](react-router|cookie|set-cookie-parser)[\\/]/, priority: 40 },
            { name: 'vendor-tanstack', test: /node_modules[\\/]@tanstack[\\/]/, priority: 40 },
            // TES-311: icons and the shadcn/ui primitives are shared by most screens. Left alone, the bundler gave each
            // icon and primitive its own chunk (about 60 requests of 0.2-6 kB on the first Content load, a waterfall on a
            // real network). One chunk each instead: loaded once, cached for every later screen.
            { name: 'vendor-icons', test: /node_modules[\\/]lucide-react[\\/]/, priority: 38 },
            // chart, calendar and resizable stay out: they bring recharts, react-day-picker and the panels library.
            { name: 'ui', test: /admin[\\/]src[\\/]components[\\/]ui[\\/](?!chart|calendar|resizable)|node_modules[\\/](@radix-ui|radix-ui|@floating-ui|cmdk|class-variance-authority|tailwind-merge|sonner)[\\/]/, priority: 37 },
            // d3 and es-toolkit are shared by the charts and Mermaid: their own chunk, so diagrams do not load the charts.
            { name: 'vendor-d3', test: /node_modules[\\/](d3|d3-[^\\/]+|internmap|delaunator|robust-predicates|es-toolkit)[\\/]/, priority: 35 },
            // TES-911: the layout of the relation map (d3-force and the three small parts it needs, two of them shared with
            // React Flow): its own chunk, so the map loads neither the charts' d3 nor React Flow.
            { name: 'vendor-force', test: /node_modules[\\/]d3-(force|quadtree|dispatch|timer)[\\/]/, priority: 37 },
            // TES-281: the automation canvas (React Flow and its store); only the builder's lazy Canvas module imports it.
            { name: 'vendor-flow', test: /node_modules[\\/](@xyflow|zustand|classcat|d3-zoom|d3-drag|d3-transition|d3-ease)[\\/]/, priority: 36, includeDependenciesRecursively: false },
            { name: 'vendor-editor', test: /node_modules[\\/](@portabletext|xstate|@xstate|@sanity[\\/]diff-match-patch)[\\/]/, priority: 30 },
            { name: 'vendor-charts', test: /node_modules[\\/](recharts|victory-vendor|immer|redux|@reduxjs|react-redux|reselect|decimal\.js-light)[\\/]/, priority: 30 },
            { name: 'vendor-mermaid', test: /node_modules[\\/]mermaid[\\/]dist[\\/]mermaid\.core\.mjs$/, priority: 30 },
          ],
        },
      },
    },
  },
  server: { port: 5173, fs: { allow: ['..', realpathSync(path.resolve(import.meta.dirname, 'node_modules'))] /* a worktree's symlinked node_modules (fonts) */ }, proxy: Object.fromEntries(proxied.map((p) => [p, { target: API, changeOrigin: false }])) },
})
