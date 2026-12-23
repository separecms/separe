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
const THEME = { type: 'object', description: 'Tokens to try: background, text, muted, accent, fallbackBackground (CSS colours), headingFont, bodyFont (Inter, Funnel Display, Source Serif 4, an installed Google font or a font file id), logo, fallbackImage (image ids)', additionalProperties: true }

const LAYOUT = {
  type: 'object', additionalProperties: true,
  // Short on purpose: the format is in the SEO skill (share images), and seo_card_templates returns every template's layout.
  description: '{ image: { place: "right"|"left"|"behind"|"none", size: "third"|"half" }, ground: "background"|"accent", top, middle, bottom: [blocks] }. Blocks, as { block }: logo, siteName, eyebrow, title, subtitle, author, date, siteAddress, line, text { text }, field { field: "price", before: "€ ", after }',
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
      description: 'Everything about generated share images (og:image) in this project: the renderer, the templates (built in, from the schema, made here with their `layout`) with `usedBy`, `pages` that are no document (off unless in the option cardPages), each document type with whether it gets cards and why (`covered`, `source` = private, code (options.og), settings or default, and `reason`; private types never get cards) and its template (`problem`: it does not exist), problems in the settings, and the disk cache. Start here. `type` (one type) or detail: true adds `fields` (what a field block can show), the GROQ-lite expressions that fill the card with their source, the theme in effect and the tokens the code locks; detail also lists suggested Google Fonts.',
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
      description: 'Draw the share card of one document (`id`) or of a page that is no document (`pageKey`) and return the picture with its values, sources and URL. perspective "drafts" (default) shows unpublished edits; "published" what websites get. `template`, `layout`, `theme` and `siteName` try others without saving. `notes`: what the card leaves out (emoji, characters its fonts lack, private fields) and what to do. The `url` (published) is the og:image websites use; it changes with the card.',
      inputSchema: props({
        id: S('Document id'), pageKey: S('Instead of id: "archive:<type>", "app:</path>" or "start"'), perspective: S('drafts (default) or published', { enum: ['drafts', 'published'] }),
        template: S('A template name to try'), layout: LAYOUT, theme: THEME,
        siteName: S('A site name to try'),
        site: S('Site id'), lang: S('Language of localized values'),
        includeImage: { type: 'boolean', description: 'Default true' },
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
      description: 'Make, change or delete a template of blocks (admin). Look at it first with seo_card_preview { layout }. Answers how many live pages change (`pages`), what uses it and `warnings` (fields a type lacks or keeps private). delete: true: what used it goes back to the default template. Use it with update_plugin_settings { plugin: "seo", section: "templates" } (template, typeTemplates).',
      inputSchema: props({
        name: S('e.g. "price-tag"; new or existing'), title: S('Shown in the Studio'), description: S('One line'), layout: { type: 'object', additionalProperties: true, description: 'As in seo_card_preview' },
        revision: S('From seo_card_templates; refused when somebody changed it since'), delete: { type: 'boolean' }, dryRun: { type: 'boolean', description: 'Check and count, save nothing' },
      }, ['name']),
      permission: 'admin',
      annotations: { destructiveHint: true, idempotentHint: true },
      run: ({ delete: remove, layout, ...args }, ctx) => (remove ? deleteTemplate(ctx, args) : saveTemplate(ctx, { ...args, layout: layout === undefined ? undefined : layoutOf(layout) ?? {} })),
    },
    {
      name: 'seo_card_regenerate',
      egress: false,
      title: 'Give share cards a new address',
      description: 'For when a network still shows an old picture: networks keep a picture by its address, so this gives cards one they never had. Say one of `ids`, `pageKey`, `type`, `site` (every page of a website) or `all`. dryRun first: it says how many live pages change (`pages`). Not needed after an edit: cards follow it.',
      inputSchema: props({
        ids: { type: 'array', items: { type: 'string' }, description: 'Documents, up to 500' }, type: S('A document type'), site: S('Site id'),
        pageKey: S('"archive:<type>", "app:</path>" or "start"'), all: { type: 'boolean' },
        dryRun: { type: 'boolean', description: 'Only count' },
      }),
      permission: 'content:publish',
      annotations: { destructiveHint: false, idempotentHint: false },
      run: ({ pageKey, ...args }, ctx) => regenerate(ctx, { ...args, ...(pageKey ? { page: pageKey } : {}) }),
    },
    {
      name: 'seo_card_types',
      egress: false,
      title: 'Switch share cards per type',
      description: 'Which document types get share cards (admin): types is { "post": true, "tag": false, "author": null }, where null goes back to the default (on for public types with a URL). Private types and types whose schema sets options.og are refused (seo_private_type, seo_type_locked). Returns each type with covered, source and reason. Templates and the look (colours, fonts, logo, per site): update_plugin_settings { plugin: "seo", section: "templates" | "brand" }.',
      inputSchema: props({
        types: { type: 'object', additionalProperties: { type: ['boolean', 'null'] }, description: 'Type name → true, false or null' },
        dryRun: { type: 'boolean' },
      }, ['types']),
      permission: 'admin',
      annotations: { destructiveHint: false, idempotentHint: true },
      run: (args, ctx) => configure(ctx, args),
    },
    {
      name: 'seo_card_font',
      title: 'Install a Google font for share cards',
      description: `Download a Google Fonts family (admin) so share cards can use it as headingFont or bodyFont by its name, e.g. "Playfair Display". The server fetches the regular (400) and bold (700) TTF files from ${CSS_HOST} and ${FILE_HOST} (only the family name is sent) into this dataset's media library. A missing weight uses the nearest one (the answer says which). use also saves it as that font for every site. seo_card_templates lists installed and suggested families (googleFonts). Inter, Funnel Display and Source Serif 4 need no install.`,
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
