// MCP tools: agents list the templates and what each type uses, preview a card (a document's, or a page's that is no
// document; with an unsaved template or theme), save and delete templates, give cards a new address, switch types and
// install fonts. Writes are dry-runnable; the other options are the settings pages (update_plugin_settings).
import { SeoError } from '../server/error.js'
import { previewCard } from './draw.js'
import { cardNotes } from './notes.js'
import { overview } from './overview.js'
import { deleteTemplate, saveTemplate } from './library.js'
import { planPage } from './pages.js'
import { cardInfo, cardPlan, layoutOf, themeOverride } from './plan.js'
import { regenerate } from './redraw.js'
import { noPrivate, planView } from './routes.js'
import { configure, installFont } from './settings.js'
import { CSS_HOST, FILE_HOST } from './fonts.js'

const S = (description, extra = {}) => ({ type: 'string', description, ...extra })
const props = (p, required = []) => ({ type: 'object', properties: p, required, additionalProperties: false })
const THEME = { type: 'object', description: 'Theme tokens to try without saving: background, text, muted, accent, fallbackBackground (CSS colours), headingFont, bodyFont (Inter, Funnel Display, Source Serif 4, an installed Google font family or a font file id), logo, fallbackImage (image ids)', additionalProperties: true }

const LAYOUT = {
  type: 'object', additionalProperties: true,
  description: 'A template of blocks: { image: { place: "right"|"left"|"behind"|"none", size: "third"|"half" }, ground: "background"|"accent" (the colour behind the text), top: [up to 3 blocks in a row], middle: [up to 6, one under another], bottom: [up to 3] }. Blocks: logo, siteName, eyebrow (small line above the title), title { size: "s"|"m"|"l", lines: 1-5 }, subtitle { lines: 1-4 }, author, date, siteAddress, line, text { text } and field { field, before, after }: a public field of the type, e.g. { "block": "field", "field": "price", "before": "From " }; fields[] of seo_card_templates lists them, private fields are never drawn',
}

// The trifecta mark (src/ai/runtime/taint.ts): the plugin may call out (manifest network.outbound, for Google Fonts),
// so its tools count as egress unless they say `egress: false`. Rendering never goes online, so every tool but
// seo_card_font (which downloads from Google Fonts) says so: a tainted agent run calls them without a person.
export function mcpTools() {
  return [
    {
      name: 'seo_card_templates',
      egress: false,
      title: 'Share card templates and settings',
      description: 'Everything about generated share images (og:image) in this project: the renderer, the templates (built in, from the schema, made here with their `layout`) and what uses each (`usedBy`), `pages` that are no document (archives, app pages: off unless the option cardPages lists them), each document type with whether it gets cards and why (\`covered\`, \`source\` = private, code (options.og), settings or default, and \`reason\` = private_type, off_in_code, on_in_code, turned_off, turned_on, has_url or no_url; private types never get cards) and its template (`problem`: it does not exist), problems in the settings, and the disk cache. Start here. Each type row is short by default; `type` (one type) or detail: true adds `fields` (what a Field block can show) and the GROQ-lite expressions that fill the card (title, subtitle, eyebrow, image, alt) with their source, the theme in effect and the tokens the code locks; detail also lists suggested Google Fonts.',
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
      description: 'Draw the share card of one document (`id`), or of a page that is no document (`pageKey`), and return the picture with its values, sources and URL. perspective "drafts" (default) shows unpublished edits; "published" what websites get. `template`, `layout`, `theme` and `siteName` try another template, a template nobody saved, theme tokens or a site name without saving. `notes`: what the card leaves out (emoji, characters its fonts lack, fields it may not show) and what to do. includeImage: false leaves the picture out. The `url` (published) is the og:image websites use; it changes when the card changes.',
      inputSchema: props({
        id: S('Document id'), pageKey: S('Instead of id: "archive:<type>", "app:</path>" or "start"'), perspective: S('drafts (default) or published', { enum: ['drafts', 'published'] }),
        template: S('A template name to try (seo_card_templates lists them)'), layout: LAYOUT, theme: THEME,
        siteName: S('A site name to try on the card without saving'),
        site: S('Site id (multisite projects)'), lang: S('Language of localized values'),
        includeImage: { type: 'boolean', description: 'false: no picture in the answer' },
      }),
      permission: 'content:read',
      run: async ({ id, pageKey: page, perspective = 'drafts', template, layout, theme, siteName, site, lang, includeImage = true }, ctx) => {
        const tried = { template, layout: layoutOf(layout), site, lang, theme: themeOverride(theme), siteName: typeof siteName === 'string' ? siteName.slice(0, 200) : undefined }
        const plan = page && !id ? planPage(ctx, { page, ...tried }) : cardPlan(ctx, { id, perspective, ...tried })
        noPrivate(plan)
        const out = { ...cardInfo(ctx, plan), perspective, plan: planView(plan), notes: await cardNotes(ctx, plan) }
        if (out.reason === 'private_dataset') out.hint = 'This dataset is private, so page metadata names no picture (a network could not fetch it). The card is drawn here for you only.'
        else if (!plan.covered && plan.page) out.hint = 'This page gets no card yet: add { "page": "…" } to the option cardPages (update_plugin_settings { plugin: "seo", section: "templates" }).'
        else if (!plan.covered) out.hint = 'This type gets no generated card; seo_card_templates says why (turn it on with seo_card_types { "types": { "<type>": true } }). seo_card_preview still renders it so you can try templates.'
        const bytes = await previewCard(ctx, plan)
        out.bytes = bytes.length
        if (includeImage) out.image = { mimeType: plan.format === 'png' ? 'image/png' : 'image/jpeg', base64: Buffer.from(bytes).toString('base64') }
        return out
      },
    },
    {
      name: 'seo_card_template',
      egress: false,
      title: 'Save or delete a share card template',
      description: 'Make, change or delete a template of blocks (admin; the ones of seo_card_templates with source "studio"). Look at it first with seo_card_preview { layout }. Answers the live pages whose card changes (`pages`), what uses the template and `warnings` (a field a type lacks or keeps private). Pass the `revision` you read to be refused when somebody changed it meanwhile. delete: true removes it; what used it goes back to the default template. Use it with update_plugin_settings { plugin: "seo", section: "templates", value: { "template": "<name>" } } or typeTemplates.',
      inputSchema: props({
        name: S('Its name, e.g. "price-tag"; new or existing'), title: S('What people see in the Studio'), description: S('One line'), layout: { type: 'object', additionalProperties: true, description: 'The blocks, in the format of seo_card_preview { layout }' },
        revision: S('From seo_card_templates'), delete: { type: 'boolean' }, dryRun: { type: 'boolean', description: 'Check it and count the pages without saving' },
      }, ['name']),
      permission: 'admin',
      annotations: { destructiveHint: true, idempotentHint: true },
      run: ({ delete: remove, layout, ...args }, ctx) => (remove ? deleteTemplate(ctx, args) : saveTemplate(ctx, { ...args, layout: layout === undefined ? undefined : layoutOf(layout) ?? {} })),
    },
    {
      name: 'seo_card_regenerate',
      egress: false,
      title: 'Give share cards a new address',
      description: 'For when a network still shows an old picture: networks keep a picture by its address, so this gives cards one they never had. Say one of `ids` (documents), `pageKey` (with `site`), `type`, `site` (every page of a website) or `all: true`. dryRun first: it says how many live pages change (`pages`). Websites pick the new address up with the page\'s metadata. Cards refresh by themselves when a document, a template or the settings change, so this is not needed after an edit.',
      inputSchema: props({
        ids: { type: 'array', items: { type: 'string' }, description: 'Document ids, up to 500' }, type: S('A document type'), site: S('Site id'),
        pageKey: S('"archive:<type>", "app:</path>" or "start"'), all: { type: 'boolean' },
        dryRun: { type: 'boolean', description: 'Only count the pages' },
      }),
      permission: 'content:publish',
      annotations: { destructiveHint: false, idempotentHint: false },
      run: ({ pageKey, ...args }, ctx) => regenerate(ctx, { ...args, ...(pageKey ? { page: pageKey } : {}) }),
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
