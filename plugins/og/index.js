// Share images (og): a built-in Separe plugin, off in every project until turned on. Generated share cards (og:image)
// for documents, from templates that are data (separe/og), rendered with Satori to SVG and with sharp to JPEG.
//
//   type options   options.og on document types (the schema: template, expressions, theme, prefer), checked at deploy
//   options        the Studio settings: which types get cards (appliesTo), default template, template per type, theme per site
//   routes         /plugins/og/:pid/{card/:dataset/:id.jpg, info, preview, templates, regenerate, fonts/google}
//   MCP tools      og_templates, og_preview, og_regenerate, og_configure (types), og_install_font
//   hooks          onPublish warms the cards of published documents
//   Studio         a "Share images" tool page (settings with a live preview) and a "Share image" document view
//
// The SEO plugin (plugins/seo) asks /info for the card of a page and puts it after the document's own seo.ogImage.
// Satori is this plugin's dependency (package.json), imported on the first render. Docs: docs/guides/share-images.md.
import { readFileSync } from 'node:fs'
import { NAME, checkTypeOption } from './server/config.js'
import { routes } from './server/routes.js'
import { mcpTools } from './server/tools.js'
import { warm } from './server/service.js'
import { appliesToIssues } from './studio/applies.js'

export const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))

export default {
  apiVersion: manifest.compatibility.pluginApi,
  name: NAME,
  version: manifest.version,
  title: manifest.title,
  description: manifest.description,
  options: manifest.options,
  /** options.og on document types: checked when the schema is saved or deployed (422 invalid_schema with paths). */
  typeOptions: { og: checkTypeOption },
  /** 0.121: types newly listed in appliesTo are checked on every write path (unknown, private, decided by the schema). */
  checkOptions: (e) => appliesToIssues(e),
  routes,
  mcpTools,
  hooks: {
    /** Render the cards of newly published documents, so the first share does not wait for a render. */
    async onPublish({ ctx, documents }) { await warm(ctx, documents) },
  },
  studio: { entry: new URL('./studio/index.js', import.meta.url) },
  skills: new URL('./skills/', import.meta.url),
}
