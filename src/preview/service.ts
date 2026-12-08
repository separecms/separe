// TES-009: preview targets of a document (shared by the HTTP API, the Studio's Presentation tool and the MCP tool).
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import { SepareError, documentNotFound } from '../lib/errors.ts'
import { limitsTypes } from '../auth/permissions.ts'
import { privacyOf, isPrivateDoc, fullyPrivateTypes } from '../content/visibility.ts'
import { docUrls } from '../i18n/resolver.ts'
import { fillPreviewUrl, previewOrigins, previewTargetConfigs, PREVIEW_TOKEN_TTL, signPreviewToken, type PreviewTargetConfig } from './preview.ts'

interface DocumentPreviewTarget {
  site: string
  label: string
  lang: string
  /** The document's path on this site (drafts perspective), or null when it has no page there. */
  path: string | null
  /** The page on the website (draft mode must be on to see unpublished changes). */
  pageUrl: string | null
  /** The draft-mode enable URL for this page (preview URL template filled in). POST the draft-mode token to it as `secret`. */
  previewUrl: string | null
  /** Why there is no path, when there is none. */
  reason?: string
}

/** What the Presentation tool and agents need to know about a project's preview setup. */
export function previewConfig(ctx: Ctx, publicUrl: string) {
  const s = ctx.project.settings
  // WS-Y (Y-18): the Studio's own origin is never a preview origin. The frame gets allow-scripts + allow-same-origin,
  // which on the Studio's origin would let the framed page script the Studio (a project admin sets these URLs).
  let self = ''
  try { self = new URL(publicUrl).origin } catch { /* no public URL */ }
  return {
    origins: previewOrigins(s).filter((o) => o !== self),
    targets: previewTargetConfigs(s).filter((t) => t.origin !== self),
    token: { available: !!s.preview?.secret, ttl: PREVIEW_TOKEN_TTL },
    studioUrl: `${publicUrl}/admin`,
  }
}

const slugOf = (doc: Record<string, any>, lang: string): string | undefined => {
  const v = doc.slug
  if (typeof v?.current === 'string') return v.current
  if (typeof v?.[lang]?.current === 'string') return v[lang].current
  return undefined
}

/** Preview targets of a document: its page on every site it appears on, in `lang` (default: its language). */
export function documentPreview(app: App, ctx: Ctx, rawId: string, opts: { site?: string; lang?: string } = {}) {
  const id = rawId.replace(/^drafts\./, '')
  app.content.assertReadable(ctx, id)
  const doc = app.content.viewFor(ctx, 'drafts').byId(id) as Record<string, any> | undefined
  if (!doc) throw documentNotFound(id)
  if (isPrivateDoc(doc as never, privacyOf(app.schemas.get(ctx.project.id)))) {
    if (fullyPrivateTypes(app.schemas.get(ctx.project.id)).has(doc._type)) throw new SepareError(400, 'preview_unavailable', `${doc._type} is a private type: it never appears on the website`, { hint: 'Only public document types have a preview' })
    // TES-455: a private document of a type with per-document visibility.
    throw new SepareError(400, 'preview_unavailable', `${id} is private: it never appears on the website`, { hint: 'Make the document public first (the document menu, or the visibility action: run_document_actions { "actionType": "separe.action.document.visibility" })' })
  }
  const s = ctx.project.settings
  let configs: PreviewTargetConfig[] = previewTargetConfigs(s)
  if (opts.site !== undefined) {
    configs = configs.filter((t) => t.site === opts.site)
    if (!configs.length) throw new SepareError(404, 'not_found', `Unknown site "${opts.site}" or it has no URL`, { hint: 'Sites and their URLs are in settings.sites' })
  } else if (Array.isArray(doc._sites) && configs.some((t) => t.site)) {
    const on = configs.filter((t) => !t.site || doc._sites.includes(t.site))
    if (on.length) configs = on
  }
  const lang = opts.lang ?? (typeof doc._lang === 'string' ? doc._lang : s.i18n.defaultLanguage)
  const routed = app.routes.routed(ctx.project)
  const typeRouted = !!s.i18n?.permalinks?.[doc._type]
  const index = typeRouted ? app.routes.index(ctx.project, ctx.ds, 'drafts') : null
  const targets: DocumentPreviewTarget[] = configs.map((t) => {
    const slug = slugOf(doc, lang)
    let path: string | null = null
    let pageUrl: string | null = null
    let reason: string | undefined
    if (index) {
      const urls = docUrls(index, id, t.site || null).urls
      const hit = urls[lang] ?? Object.values(urls)[0]
      if (hit) { path = hit.path; pageUrl = /^https?:\/\//.test(hit.url) ? hit.url : t.origin + hit.path }
      else reason = 'The document has no URL on this site (check its slug, language and sites)'
    } else if (routed) {
      reason = `${doc._type} has no URL pattern (Settings › Languages & URLs)`
    } else {
      path = slug ? `/${slug}` : '/'
      pageUrl = t.origin + path
    }
    return {
      site: t.site, label: t.label, lang, path, pageUrl,
      previewUrl: t.url && path ? fillPreviewUrl(t.url, { path, slug, lang, site: t.site, id, type: doc._type }) : null,
      ...(reason ? { reason } : {}),
    }
  })
  return { id, type: doc._type as string, targets }
}

/** A short-lived draft-mode token for the website (409 when the project has no preview secret). */
export function previewToken(ctx: Ctx) {
  // WS-Y (Y-15): draft mode shows the website with the site's own (unscoped) read token: every draft and release the
  // site renders. Principals limited to some document types must not get it; they preview inside the Studio instead.
  if (limitsTypes(ctx.access)) {
    throw new SepareError(403, 'preview_not_allowed', 'Draft mode on the website shows drafts of every document type; your role or token is limited to some types', {
      hint: 'Ask a project admin for a role without a type scope, or review the documents in the Studio',
    })
  }
  const secret = ctx.project.settings.preview?.secret
  if (!secret) {
    throw new SepareError(409, 'preview_secret_missing', 'This project has no preview secret, so draft mode cannot be enabled on the website', {
      hint: 'Set settings.preview.secret (Settings › Websites › Draft preview) and give the same secret to the website\'s draft-mode route',
    })
  }
  const { token, expiresAt } = signPreviewToken(secret, { projectId: ctx.project.id, dataset: ctx.ds.name })
  return { token, expiresAt, ttl: PREVIEW_TOKEN_TTL, method: 'POST' as const, field: 'secret' }
}
