// TES-561: the public page of a preview link (GET /preview/<token>[/<document>]): a locked, read-only page in the
// Cobalt Room brand (brand/README.md), light and dark, system fonts, no script and no request to anywhere but this
// server's own assets. The route (src/server/routes/preview-links.ts) adds the headers: no-store, noindex, no referrer
// and a Content-Security-Policy that allows only this page's stylesheet (by nonce) and this server's media.
//
// What it shows comes from the link's own access (src/preview-links/service.ts): the target document (its draft when
// there is one), or the documents of a release as the release leaves them. Referenced documents appear by title,
// assets by a URL made for this page (signed for an hour when the dataset or the file is private).
import type { App } from '../server/context.ts'
import type { Doc } from '../query/index.ts'
import { escapeHtml as e } from '../lib/text.ts'
import { SepareError } from '../lib/errors.ts'
import { baseOf, draftOf } from '../content/types.ts'
import { releases } from '../releases/service.ts'
import { signedAssetUrl } from '../media/private.ts'
import { localeList } from '../content/i18n.ts'
import { PREVIEW_PATH, previewLinks, type PreviewResolution } from './service.ts'
import { dateLocaleOf } from '../lib/time-zone.ts'
import { humanize, renderDocument, type PreviewAsset, type RenderEnv } from './render.ts'
import { FOOT, banner, shell, statusPage, type PreviewPage } from './shell.ts'
import { filesPage } from './files-page.ts' // TES-979

type Ok = Extract<PreviewResolution, { state: 'ok' }>

/**
 * The page of a link that resolved: its document, the list of a release's documents, one document of the release
 * (`documentId`), or its files (./files-page.ts). A target the link no longer reads answers like a link that is gone.
 */
export function previewPage(app: App, res: Ok, secret: string, o: { documentId?: string; lang?: string; nonce: string; /** The request's Accept-Language (the order of dates). */ acceptLanguage?: string }): PreviewPage {
  if (res.link.kind === 'files') return filesPage(app, res, secret, { file: o.documentId, nonce: o.nonce, acceptLanguage: o.acceptLanguage })
  const { ctx, link } = res
  const { project, ds } = ctx
  const raw = app.store.load(ds)
  const schema = app.schemas.get(project.id)
  const languages = localeList(project.settings)
  const defaultLang = project.settings.i18n.defaultLanguage
  const lang = o.lang && languages.some((l) => l.id === o.lang) ? o.lang : defaultLang
  const timeZone = project.settings.timeZone || 'UTC'
  const dateLocale = dateLocaleOf(o.acceptLanguage)
  const base = `${PREVIEW_PATH}${secret}`
  const svc = previewLinks(app)
  const reads = (d: Doc | undefined, as: 'target' | 'reference' | 'asset'): d is Doc => svc.linkReads(ctx, d, as)

  const assets = new Map<string, PreviewAsset | null>()
  const asset = (id: string): PreviewAsset | null => {
    if (assets.has(id)) return assets.get(id)!
    let out: PreviewAsset | null = null
    const d = /^(private-)?(image|file)-[a-f0-9]{40}-/.test(id) ? raw.get(id) : undefined
    if (reads(d, 'asset')) {
      let url: string | null = null
      if (d.private === true || ds.visibility === 'private') { try { url = signedAssetUrl(app, ctx, id, 3600).url } catch (err) { if (!(err instanceof SepareError)) throw err } }
      else if (typeof d.url === 'string') url = d.url
      if (url) {
        const mimeType = typeof d.mimeType === 'string' ? d.mimeType : ''
        const dim = /-(\d+)x(\d+)-[a-z0-9]{1,8}$/.exec(id)
        const kind = d._type === 'separe.imageAsset' ? 'image' : mimeType.startsWith('video/') ? 'video' : mimeType.startsWith('audio/') ? 'audio' : 'file'
        out = { url, kind, mimeType, name: (typeof d.title === 'string' && d.title) || (typeof d.originalFilename === 'string' && d.originalFilename) || 'Download',
          size: typeof d.size === 'number' ? d.size : null, width: dim ? Number(dim[1]) : null, height: dim ? Number(dim[2]) : null }
      }
    }
    assets.set(id, out)
    return out
  }

  const env = (lookup: RenderEnv['lookup'], hrefOf?: RenderEnv['hrefOf']): RenderEnv => ({ schema, lang, defaultLang, languages, timeZone, dateLocale, lookup, asset, hrefOf })
  const langSwitch = (path: string, localized: boolean) => (localized && languages.length > 1
    ? `<nav aria-label="Language"><ul class="langs">${languages.map((l) => `<li><a href="${e(path)}?lang=${encodeURIComponent(l.id)}" hreflang="${e(l.id)}"${l.id === lang ? ' aria-current="true"' : ''}>${e(l.title)}</a></li>`).join('')}</ul></nav>` : '')
  const sheet = (r: { title: string; typeTitle: string; html: string; localized: boolean }, path: string, badge: string, before = '') =>
    `<main id="content">${before}<article class="sheet"><p class="kind">${e(r.typeTitle)}</p><h1>${e(r.title)}</h1><p class="meta">${badge}</p>${langSwitch(path, r.localized)}${r.html || '<p class="empty">This document has no content yet.</p>'}</article>${FOOT}</main>`

  if (link.kind === 'document') {
    const id = baseOf(link.targetId)
    const draft = raw.get(draftOf(id)), published = raw.get(id)
    const versions = [draft, published].filter((d): d is Doc => !!d)
    if (o.documentId || !versions.length || !versions.every((d) => reads(d, 'target'))) return statusPage(o.documentId ? 'unknown' : 'gone', o.nonce)
    // A referenced document shows by its published title when it has one: the draft of another document is not shared.
    const lookup = (rid: string) => { const vs = [raw.get(rid), raw.get(draftOf(rid))].filter((d): d is Doc => !!d); return vs.length && vs.every((d) => reads(d, 'reference')) ? vs[0] : undefined }
    const r = renderDocument(versions[0], schema.get(versions[0]._type), env(lookup))
    const badge = !published ? '<span class="badge" data-tone="draft">Draft, not published yet</span>' : draft ? '<span class="badge" data-tone="draft">Unpublished changes</span>' : '<span class="badge">Published, no changes waiting</span>'
    return { status: 200, html: shell(r.title, `${banner('Draft preview', link.expiresAt, timeZone, dateLocale)}${sheet(r, base, badge)}`, o.nonce, lang) }
  }

  // A release: its documents as the release leaves them (the release over what is published).
  let rel: ReturnType<ReturnType<typeof releases>['get']>
  let view: ReturnType<App['content']['viewFor']>
  try { rel = releases(app).get(ctx, link.targetId); view = app.content.viewFor(ctx, `release:${rel.id}`) } catch (err) { if (err instanceof SepareError) return statusPage('gone', o.nonce); throw err }
  // A published release is live and an archived one is abandoned: neither is a preview any more.
  if (rel.state === 'published' || rel.state === 'archived') return statusPage('gone', o.nonce)
  const top = banner('Release preview', link.expiresAt, timeZone, dateLocale)
  // The documents of the release the link shows: those of a private type are left out.
  const docs = rel.documents.filter((d) => d.action === 'unpublish' ? reads(raw.get(d.id), 'target') : reads(view.byId(d.id), 'target'))
  if (!o.documentId) {
    const rows = docs.map((d) => {
      const type = schema.get(d.type)
      const typeTitle = type?.title?.trim() || humanize(d.type)
      const name = e(d.title || 'Untitled')
      const state = d.action === 'unpublish' ? '<span class="badge">Will be taken offline</span>' : d.status === 'new' ? '<span class="badge" data-tone="accent">New</span>' : '<span class="badge" data-tone="draft">Changed</span>'
      return `<li><span class="name">${d.action === 'unpublish' ? name : `<a href="${e(`${base}/${encodeURIComponent(d.id)}`)}">${name}</a>`}</span><span class="type">${e(typeTitle)}</span>${state}</li>`
    })
    const body = `<main id="content"><article class="sheet"><p class="kind">Release</p><h1>${e(rel.title || 'Untitled release')}</h1>${rel.description ? `<p class="meta">${e(rel.description)}</p>` : ''}
<section class="field"><h2 class="label">${rows.length === 1 ? '1 document' : `${rows.length} documents`}</h2>${rows.length ? `<ul class="docs">${rows.join('')}</ul>` : '<p class="empty">This release has no documents yet.</p>'}</section></article>${FOOT}</main>`
    return { status: 200, html: shell(rel.title || 'Release', `${top}${body}`, o.nonce) }
  }
  const entry = docs.find((d) => d.id === baseOf(o.documentId!) && d.action !== 'unpublish')
  const doc = entry ? view.byId(entry.id) : undefined
  if (!entry || !doc) return statusPage('unknown', o.nonce)
  const inRelease = new Set(docs.filter((d) => d.action !== 'unpublish').map((d) => d.id))
  const r = renderDocument(doc, schema.get(doc._type), env((rid) => { const d = view.byId(rid); return reads(d, 'reference') ? d : undefined }, (rid) => (inRelease.has(rid) && rid !== entry.id ? `${base}/${encodeURIComponent(rid)}` : null)))
  const badge = entry.status === 'new' ? '<span class="badge" data-tone="accent">New in this release</span>' : '<span class="badge" data-tone="draft">Changed in this release</span>'
  const back = `<a class="back" href="${e(base)}">← All documents of ${e(rel.title || 'the release')}</a>`
  return { status: 200, html: shell(r.title, `${top}${sheet(r, `${base}/${encodeURIComponent(entry.id)}`, badge, back)}`, o.nonce, lang) }
}
