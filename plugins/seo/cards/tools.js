// MCP tools: agents list the templates and what each type uses, preview a document's card (draft or published, with
// unsaved theme changes), regenerate cached cards, switch types and install fonts. Writes are dry-runnable; the other
// options are the settings pages (update_plugin_settings).
import { SeoError } from '../server/error.js'
import { previewCard } from './draw.js'
import { cardNotes } from './notes.js'
import { overview } from './overview.js'
import { cardInfo, cardPlan, themeOverride } from './plan.js'
import { regenerate } from './redraw.js'
import { noPrivate, planView } from './routes.js'
import { configure, installFont } from './settings.js'
import { CSS_HOST, FILE_HOST } from './fonts.js'

const S = (description, extra = {}) => ({ type: 'string', description, ...extra })
const props = (p, required = []) => ({ type: 'object', properties: p, required, additionalProperties: false })
const THEME = { type: 'object', description: 'Theme tokens to try without saving: background, text, muted, accent, fallbackBackground (CSS colours), headingFont, bodyFont (Inter, Funnel Display, Source Serif 4, an installed Google font family or a font file id), logo, fallbackImage (image ids)', additionalProperties: true }

// The trifecta mark (src/ai/runtime/taint.ts): the plugin may call out (manifest network.outbound, for Google Fonts),
// so its tools count as egress unless they say `egress: false`. Rendering never goes online, so every tool but
// seo_card_font (which downloads from Google Fonts) says so: a tainted agent run calls them without a person.
export function mcpTools() {
  return [
    {
      name: 'seo_card_templates',
      egress: false,
      title: 'Share card templates and settings',
      description: 'Everything about generated share images (og:image) in this project: whether the renderer is installed, the templates (built in and from the schema), each document type with whether it gets cards and why (the applies-to list: \`covered\`, \`source\` = private, code (options.og), settings or default, and \`reason\` = private_type, off_in_code, on_in_code, turned_off, turned_on, has_url or no_url; private types never get cards) and its template (`problem` when it names one that does not exist), problems in the settings, and the disk cache. Start here. Each type row is short by default; `type` (one type) or detail: true adds the GROQ-lite expressions that fill the card (title, subtitle, eyebrow, image, alt) with their source, the theme in effect and the tokens the code locks; detail also lists suggested Google Fonts.',
      inputSchema: props({ type: S('One document type in full'), detail: { type: 'boolean', description: 'Every type in full, and suggested Google Fonts' } }),
      permission: 'content:read',
      run: async ({ type, detail } = {}, ctx) => {
        const o = await overview(ctx)
        if (detail) return o
        // 0.121 (SIZE-8): short rows by default; the full row of one type on request.
        const types = type ? o.types.filter((t) => t.type === type) : o.types.map(({ type: name, title, covered, reason, source, template, problem }) => ({ type: name, title, covered, reason, source, template: template?.name ?? null, ...(problem ? { problem } : {}) }))
        if (type && !types.length) throw new SeoError(404, 'seo_unknown_type', `Unknown document type "${type}"`, `Types: ${o.types.map((t) => t.type).join(', ')}`)
        return { ...o, types, googleFonts: { installed: o.googleFonts?.installed ?? [] } }
      },
    },
    {
      name: 'seo_card_preview',
      egress: false,
      title: 'Preview a share card',
      description: 'Render the share card of one document and return its values, sources and URL. perspective "drafts" (default) shows unpublished edits; "published" what websites get. `template`, `theme` and `siteName` try another template, theme tokens or site name without saving. `notes` say what the card leaves out or replaces: emoji, characters its fonts lack (with the font to install), a missing title. includeImage returns the JPEG as base64 so you can look at it. The `url` (published) is the og:image websites use; it changes when the card changes.',
      inputSchema: props({
        id: S('Document id'), perspective: S('drafts (default) or published', { enum: ['drafts', 'published'] }),
        template: S('A template name to try (seo_card_templates lists them)'), theme: THEME,
        siteName: S('A site name to try on the card without saving'),
        site: S('Site id (multisite projects)'), lang: S('Language of localized values'),
        includeImage: { type: 'boolean', description: 'Also return the image as base64 (about 30–150 KB)' },
      }, ['id']),
      permission: 'content:read',
      run: async ({ id, perspective = 'drafts', template, theme, siteName, site, lang, includeImage }, ctx) => {
        const plan = cardPlan(ctx, { id, perspective, template, site, lang, theme: themeOverride(theme), siteName: typeof siteName === 'string' ? siteName.slice(0, 200) : undefined })
        noPrivate(plan)
        const out = { ...cardInfo(ctx, plan), perspective, plan: planView(plan), notes: await cardNotes(ctx, plan) }
        if (out.reason === 'private_dataset') out.hint = 'This dataset is private, so page metadata names no picture (a network could not fetch it). The card is drawn here for you only.'
        else if (!plan.covered) out.hint = 'This type gets no generated card; seo_card_templates says why (turn it on with seo_card_types { "types": { "<type>": true } }). seo_card_preview still renders it so you can try templates.'
        const bytes = await previewCard(ctx, plan)
        out.bytes = bytes.length
        if (includeImage) out.image = { mimeType: plan.format === 'png' ? 'image/png' : 'image/jpeg', base64: Buffer.from(bytes).toString('base64') }
        return out
      },
    },
    {
      name: 'seo_card_regenerate',
      egress: false,
      title: 'Regenerate share cards',
      description: 'Drop cached share cards and render them again: the published documents in `ids`, the latest published documents of `type` (up to `limit`, default 50), or `all: true` to empty the whole cache (cards then render on their next request). Cards also refresh by themselves when a document, the template or the settings change; use this after replacing an image file or a font. dryRun lists what would happen.',
      inputSchema: props({
        ids: { type: 'array', items: { type: 'string' }, description: 'Document ids' }, type: S('A document type'),
        all: { type: 'boolean', description: 'Empty the whole cache' }, limit: { type: 'integer', minimum: 1, maximum: 500 },
        dryRun: { type: 'boolean', description: 'Only list what would be cleared and rendered' },
      }),
      permission: 'content:publish',
      annotations: { destructiveHint: false, idempotentHint: true },
      run: (args, ctx) => regenerate(ctx, args),
    },
    {
      name: 'seo_card_types',
      egress: false,
      title: 'Switch share cards per type',
      description: 'Which document types get share cards (admin): types is { "post": true, "tag": false, "author": null }, where null goes back to the default (on for public types with a URL). Private types and types whose schema sets options.og are refused (seo_private_type, seo_type_locked). Returns the saved cardTypes and each type with covered, source and reason; dryRun shows them without saving. Templates and the brand (colours, fonts, logo, per site) are settings pages: update_plugin_settings { plugin: "seo", section: "templates" | "brand" }.',
      inputSchema: props({
        types: { type: 'object', additionalProperties: { type: ['boolean', 'null'] }, description: 'Document type name → true (cards on), false (off) or null (the default)' },
        dryRun: { type: 'boolean' },
      }, ['types']),
      permission: 'admin',
      annotations: { destructiveHint: false, idempotentHint: true },
      run: (args, ctx) => configure(ctx, args),
    },
    {
      name: 'seo_card_font',
      title: 'Install a Google font for share cards',
      description: `Download a Google Fonts family (admin) so share cards can use it as headingFont or bodyFont by its name, e.g. "Playfair Display". The server fetches the regular (400) and bold (700) TTF files from ${CSS_HOST} and ${FILE_HOST} (only the family name is sent), stores them as font files in this dataset's media library and records them; cards render offline afterwards. A family without one of the weights uses its nearest weight (the answer says which). use: "heading", "body" or "both" also saves it as that font for every site. dryRun lists the files without downloading. Installing again is harmless. seo_card_templates lists installed and suggested families (googleFonts). Inter, Funnel Display and Source Serif 4 ship with Separe and need no install. Google Fonts are licensed under the SIL Open Font License or Apache 2.0.`,
      inputSchema: props({
        family: S('The family name exactly as on fonts.google.com, e.g. "Playfair Display"'),
        use: S('Also save it as the heading font, the body font or both', { enum: ['heading', 'body', 'both'] }),
        dryRun: { type: 'boolean', description: 'Only list the files it would download' },
      }, ['family']),
      permission: 'admin',
      annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: true },
      run: (args, ctx) => installFont(ctx, args),
    },
  ]
}
