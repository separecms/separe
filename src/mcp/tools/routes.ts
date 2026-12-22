// WS-K MCP tools: languages & URL settings, the route resolver and per-document URLs (published, or the preview targets).
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { resolve, docUrls } from '../../i18n/resolver.ts'
import { patternFor } from '../../i18n/permalinks.ts'
import { visibleIndex } from '../../i18n/routeIndex.ts'
import type { Ctx } from '../../content/service.ts'
import { documentPreview, previewToken } from '../../preview/service.ts' // 0.121 (DUP-8): get_document_urls { preview }

const { obj, dataset } = toolHelpers

registerToolProvider(({ app, project }): Tool[] => {
  const i18n = project.settings.i18n!
  const langs = i18n.languages.map((l) => l.id)
  const indexFor = (ctx: Ctx) => {
    app.routes.ensureSynced(ctx.project, ctx.ds)
    return visibleIndex(app.routes.index(ctx.project, ctx.ds), ctx.access, { ds: ctx.ds, perspective: 'published' })
  }
  const site = { type: 'string', description: 'Site id (default: the first site)' }
  return [
    {
      name: 'resolve_route', toolset: 'content', group: 'content.read', title: 'Resolve a URL path',
      annotations: { title: 'Resolve a URL path', ...ANN.read },
      description: 'What is at this URL? Returns { status: 200, kind (document | archive | root | app), lang, type, id, canonical, alternates, switcher }, { status: 301-308, redirect, reason } ' +
        '(a managed redirect, a non-canonical form or an old URL), ' +
        `or { status: 404, lang }. Languages: ${langs.join(', ')}. Pass host for language domains.`,
      inputSchema: obj({ path: { type: 'string', description: 'e.g. /sk/clanky/ahoj (with strategy "query": /blog/ahoj?lang=sk)' }, host: { type: 'string', description: 'Request host, e.g. example.sk' }, site, dataset }, ['path']),
      run: (a, ctx) => resolve(indexFor(ctx), { path: a.path, host: a.host, site: a.site }, app.routes.previous(ctx.project, ctx.ds), app.redirects.lookup(ctx.project.id, ctx.ds.id)),
    },
    {
      name: 'get_document_urls', toolset: 'content', group: 'content.read', title: 'Get a document\'s URLs',
      covers: ['POST /p/:pid/:ver/routes/:dataset/urls'],
      annotations: { title: 'Get a document\'s URLs', ...ANN.read },
      description: 'The published URL of a document in every language (any member id of a translation group works). Use it to write correct internal links; ' +
        'in GROQ, separe::url(ref, $lang) returns the same path. Empty when the type has no permalink or the document is not published. ' +
        'preview: true answers where the document (drafts included) shows on each site instead: targets [{ site, lang, path, pageUrl, previewUrl }], previewUrl being the site\'s draft-mode route for that page; ' +
        'includeToken: true adds draftMode { token, expiresAt, method: "POST", field: "secret" } (POST the token as the form field secret to previewUrl; it expires within minutes, never put it in a URL you share). check_preview tests the draft-mode routes; decode_stega reads rendered draft pages.',
      inputSchema: obj({ id: { type: 'string' }, site, preview: { type: 'boolean', description: 'Where the document shows on each site, drafts included (preview targets)' },
        lang: { type: 'string', description: 'preview: the language (default: the document\'s)' }, includeToken: { type: 'boolean', description: 'preview: also a short-lived draft-mode token' }, dataset }, ['id']),
      run: (a, ctx) => {
        // 0.121 (DUP-8): one tool for a document's URLs; the preview targets were get_preview_urls.
        if (a.preview === true || a.includeToken === true) {
          const r = documentPreview(app, ctx, a.id, { site: a.site, lang: a.lang })
          return a.includeToken === true ? { ...r, draftMode: previewToken(ctx) } : r
        }
        const r = docUrls(indexFor(ctx), a.id, a.site)
        const p = r.type ? i18n.permalinks[r.type] : undefined
        return { ...r, ...(p ? { patterns: Object.fromEntries(langs.map((l) => [l, patternFor(p, l)])) } : {}) }
      },
    },
  ]
})
