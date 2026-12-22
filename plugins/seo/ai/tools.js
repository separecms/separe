// MCP tools: the agent path for everything the plugin does. Most are read-only (content:read): agents apply the
// suggested fixes with the core edit tools, which keep validation, history and dry runs. Managing llms.txt has its own
// write tool, seo_llms_txt_update (admin; dryRun shows the change of the generated files first). One document leaves
// llms.txt with geo.exclude, set with the core edit tools.
// Expected failures are GeoErrors (PluginErrors): the runtime returns them as `isError` results with code and hint.
import { SeoError } from '../server/error.js'
import { auditDocument, auditSite, pageJsonLdFor, pageMarkdown, robots, seoPublisher } from './engine.js'
import { buildFull, buildLlms, testSection } from './llms.js'
import { getConfig, restoreConfig, updateConfig } from './manage.js'
import { checkSite } from './sitecheck.js'
import { hitsReport } from './hits.js'

const site = { type: 'string', description: 'Site id (multisite projects); default: the first site' }
const lang = { type: 'string', description: 'Language id, e.g. "en"; default: the site default' }
const firewall = {
  type: 'object', additionalProperties: true,
  description: 'Optional: the project\'s firewall settings ({ mode, presets, rules }, from the project settings) to check them against the robots policy',
}
const page = { id: { type: 'string', description: 'Document id' }, path: { type: 'string', description: 'Public path of the page, e.g. /blog/hello' }, site, lang }

// The trifecta mark (src/ai/runtime/taint.ts): the plugin may call out (manifest network.outbound, for the site check),
// so its tools count as egress unless they say `egress: false`. The tools that only read stored content, options and
// counts say so; seo_llms_txt_check fetches the website, and seo_llms_txt_update changes a public file (text from
// a run could reach anyone who reads llms.txt), so both keep the default and wait for a person in a tainted run.
const wrap = (fn) => (args, ctx) => fn(args ?? {}, ctx)
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }

/** `tc`: the listing context (the caller's permissions). Read tools run read-only (TES-532), so `canEdit` comes from it. */
export function tools(tc) {
  const admin = Array.isArray(tc?.permissions) && tc.permissions.includes('admin')
  return [
    {
      name: 'seo_ai_audit',
      egress: false,
      title: 'AI visibility: citation readiness audit',
      description: 'Check whether a page can be quoted and credited by AI answer engines: answer-first summary (TL;DR), dates and freshness, a named author with profile links, outbound sources, sourced statistics, question headings or a FAQ, lists, a public URL, a Markdown version, noindex and robots/firewall access. With "id": one document (drafts by default) with fixes and a suggestedPatch for a missing summary. Without "id": every routed page of the site (up to 500) scored, one page of them worst first (page, pageSize, total, pages; routed: every page with a URL). Apply fixes with the core edit tools (dry run first).',
      inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Document id; omit for a site-wide audit' }, site, lang, type: { type: 'string', description: 'Site audit: only this document type' },
        page: { type: 'integer', minimum: 1, description: 'Site audit: default 1' }, pageSize: { type: 'integer', minimum: 1, maximum: 100, description: 'Site audit: default 20' }, perspective: { type: 'string', enum: ['drafts', 'published'] }, firewall }, additionalProperties: false },
      permission: 'content:read',
      run: wrap((a, ctx) => {
        if (a.id) return auditDocument(ctx, a, a.firewall)
        // 0.121 (CON-3): one page of the audited pages, worst first.
        const { documents, total: routed, ...r } = auditSite(ctx, { ...a, limit: 500 }, a.firewall)
        const size = Math.min(100, Math.max(1, Number(a.pageSize) || 20))
        const p = Math.max(1, Number(a.page) || 1)
        return { ...r, routed, documents: documents.slice((p - 1) * size, p * size), page: p, pageSize: size, total: documents.length, pages: Math.max(1, Math.ceil(documents.length / size)) }
      }),
    },
    {
      name: 'seo_llms_txt',
      egress: false,
      title: 'Read the site llms.txt',
      description: 'The website\'s llms.txt (llmstxt.org: H1 site name, > summary, text blocks, sections of "- [Title](url.md): description", ## Optional), not the CMS agent guide. ' +
        'view "file" (default): the file rendered from published content and the saved configuration, each section\'s count (detail: true adds every entry with its id, pin and override), the documents left out and why (no_url, noindex, excluded: geo.exclude) and the issues (no summary, empty sections, relative or duplicate URLs, unknown placeholders, section filter errors); full: true also renders llms-full.txt (size against the cap, the pages in or out; its text with fullText: true). ' +
        'view "config": the configuration (`config`: llmsMode generated | blocks | custom, blocks, entries, variants, per-site llmsSiteName / summary / notes / customMarkdown, llmsFull, fullMaxKb, …), what is in effect for the site and language, the block types (geoSection, geoLinks, geoText, geoCitation, geoUsage, geoOrganization, geoContact, geoMeta), the placeholders of a custom file, the saved configurations (history ids to restore) and canEdit. ' +
        'view "section": what the generated `section` would list before you save it (matches, listed within its limit, left out and why, the first titles). ' +
        'Change it with seo_llms_txt_update; leave one document out by setting geo.exclude: true on it with the core edit tools (then publish).',
      inputSchema: {
        type: 'object', additionalProperties: false,
        properties: {
          view: { type: 'string', enum: ['file', 'config', 'section'], description: 'file (default), config or section' },
          site, lang,
          full: { type: 'boolean', description: 'view file: also render llms-full.txt (pages and sizes)' },
          fullText: { type: 'boolean', description: 'view file: with full, the llms-full.txt text too' },
          detail: { type: 'boolean', description: 'view file: every entry of every section' },
          section: { type: 'object', additionalProperties: true, description: 'view section: { types?: ["post"], filter?: "featured == true", order?: "publishedAt desc", limit?: 20 }' },
        },
      },
      permission: 'content:read',
      run: wrap(async (a, ctx) => {
        if (a.view === 'config') return { ...(await getConfig(ctx, a)), canEdit: admin }
        if (a.view === 'section') {
          if (!a.section || typeof a.section !== 'object') throw new SeoError(400, 'bad_request', 'view "section" needs a section', 'e.g. { "view": "section", "section": { "types": ["post"], "limit": 20 } }')
          return testSection(ctx, a, a.section)
        }
        const r = await buildLlms(ctx, a, { force: true })
        const out = {
          site: r.site, lang: r.lang, mode: r.mode, defaults: r.defaults, enabled: ctx.options?.llmsTxt !== false, text: r.text, bytes: r.bytes,
          sections: r.sections.map((s) => ({ key: s.key, kind: s.kind, title: s.title, optional: s.optional, count: s.count, ...(s.matched !== undefined ? { matched: s.matched, overLimit: s.overLimit } : {}), ...(s.error ? { error: s.error } : {}), ...(a.detail ? { items: s.items } : {}) })),
          excluded: r.excluded, issues: r.issues,
        }
        if (a.full) {
          const f = await buildFull(ctx, a, { force: true })
          out.full = { enabled: ctx.options?.llmsFull === true, bytes: f.bytes, maxBytes: f.maxBytes, included: f.included, omitted: f.omitted, sections: f.sections, pages: f.pages, ...(a.fullText ? { text: f.text } : {}) }
        }
        return out
      }),
    },
    {
      name: 'seo_llms_txt_update',
      title: 'Change the llms.txt configuration',
      description: 'Change the site llms.txt and llms-full.txt. Pass any of: options (llms option keys to replace, e.g. { "llmsMode": "blocks", "blocks": [{ "_type": "geoSection", "_key": "posts", "title": "Posts", "types": ["post"], "order": "publishedAt desc", "limit": 50 }, { "_type": "geoLinks", "_key": "docs", "title": "Docs", "items": [{ "title": "API", "url": "https://example.com/api" }] }, { "_type": "geoCitation", "name": "Cactus Shop" }], "entries": [{ "id": "post-1", "pin": true, "title": "Better title" }], "llmsFull": true, "fullMaxKb": 512 }; null clears a key; sites entries merge per site), header ({ site?, lang?, title?, summary?, notes? } of one site and language), custom ({ site?, lang?, markdown }: the fully custom file with placeholders {{title}} {{summary}} {{notes}} {{header}} {{sections}} {{section:<key>}} {{block:<key>}} {{updated}} {{lang}} {{url}}), or restore (a history id from seo_llms_txt view "config"). dryRun: true (do this first) saves nothing and returns the generated llms.txt before and after, a line diff, the llms-full.txt page and size change and every problem. Saving needs the admin permission and records the configuration in the history (the last 20 can be restored). Leave one document out with geo.exclude: true on it (core edit tools).',
      inputSchema: {
        type: 'object', additionalProperties: false,
        properties: {
          options: { type: 'object', additionalProperties: true, description: 'llms option keys to replace (null clears one); sites: [{ site, llmsSiteName?, summary?, notes?, customMarkdown? }] merge per site' },
          header: { type: 'object', additionalProperties: false, properties: { site, lang, title: { type: 'string', description: 'The H1 (empty: the site name)' }, summary: { type: 'string' }, notes: { type: 'string' } } },
          custom: { type: 'object', additionalProperties: false, properties: { site, lang, markdown: { type: 'string' } }, required: ['markdown'] },
          restore: { type: 'string', description: 'History id: restore that saved configuration' },
          note: { type: 'string', description: 'What changed, shown in the history' },
          dryRun: { type: 'boolean', description: 'Preview the change without saving (default false)' },
          site, lang,
        },
      },
      permission: 'admin',
      annotations: WRITE,
      run: wrap((a, ctx) => (a.restore ? restoreConfig(ctx, a.restore, { dryRun: a.dryRun === true }, a) : updateConfig(ctx, a, { site: a.site, lang: a.lang }))),
    },
    {
      name: 'seo_llms_txt_check',
      title: 'Check the website\'s llms.txt',
      description: 'Fetch <site URL>/llms.txt (file: "full": /llms-full.txt) from the website, server-side with an 8 s timeout, and compare it with the file the plugin generates: status match | stale (an older cached copy) | differs (another file answers) | missing (404) | redirect | error | unreachable | timeout | blocked (a private address) | off, with the HTTP status, content type, cache headers, a line diff (- served, + generated) and what to fix. Only the project\'s own site URLs (Settings › Websites) are fetched.',
      inputSchema: { type: 'object', properties: { site, lang, file: { type: 'string', enum: ['llms', 'full'], description: 'llms (default) or full' } }, additionalProperties: false },
      permission: 'content:read',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      run: wrap((a, ctx) => checkSite(ctx, a)),
    },
    {
      name: 'seo_ai_page',
      egress: false,
      title: 'Markdown or JSON-LD of a page',
      description: 'What agents and answer engines get for one published page (by id or path). format "markdown" (default): the Markdown version served at <page>.md, with YAML front matter (title, url, lang, dates, author, summary) and the body from Portable Text, FAQ and how-to blocks included. ' +
        'format "jsonld": the structured data, an Article (headline, dates, author Person with sameAs, publisher: the site identity) plus FAQPage and HowTo from geoFaq / geoHowTo blocks; seo_meta returns it merged with the page\'s other metadata. Pages without a public URL have neither.',
      inputSchema: { type: 'object', properties: { ...page, format: { type: 'string', enum: ['markdown', 'jsonld'], description: 'markdown (default) or jsonld' } }, additionalProperties: false },
      permission: 'content:read',
      run: wrap(async (a, ctx) => (a.format === 'jsonld' ? pageJsonLdFor(ctx, { ...a, publisher: seoPublisher(ctx, a) }) : pageMarkdown(ctx, a))),
    },
    {
      name: 'seo_robots',
      egress: false,
      title: 'AI crawler robots rules',
      description: 'The robots.txt rules for AI crawlers, split into training crawlers (GPTBot, ClaudeBot, Google-Extended, CCBot, …), search and citation crawlers (OAI-SearchBot, Claude-SearchBot, PerplexityBot, …) and user fetches (ChatGPT-User, Claude-User, …, always allowed). Returns the Next.js robots JSON, the robots.txt text, firewallPresets (the firewall presets that enforce the same policy: "ai-training" when training is disallowed, "ai-search" when search is disallowed; the same bots as robots.txt), firewallRules (log rules that count the allowed groups) and conflicts with the firewall settings you pass (firewall_blocks_search when the "ai-search" preset is on while search is allowed; "ai-training" alone is no conflict). Change the policy with the plugin options "aiTraining" and "aiSearch".',
      inputSchema: { type: 'object', properties: { site, firewall }, additionalProperties: false },
      permission: 'content:read',
      run: wrap((a, ctx) => robots(ctx, a, a.firewall)),
    },
    {
      name: 'seo_crawler_hits',
      egress: false,
      title: 'AI crawler hits',
      description: 'How often AI crawlers fetched the site\'s llms.txt, Markdown pages and (when the website reports them) HTML pages over the last N days: per group (byGroup: training, search, user), per bot (with its firewall category: ai-training, ai-search, ai-data-provider, …) and per day. Counted by the plugin from what the website forwards; the CMS analytics module only sees requests to the CMS itself.',
      inputSchema: { type: 'object', properties: { days: { type: 'number', description: '1–90, default 30' } }, additionalProperties: false },
      permission: 'content:read',
      run: wrap((a, ctx) => hitsReport(ctx, a.days)),
    },
  ]
}
