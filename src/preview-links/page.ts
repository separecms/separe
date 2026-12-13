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
import { MARK_SVG } from '../../sdk/cli/brand-page.ts'
import { SepareError } from '../lib/errors.ts'
import { baseOf, draftOf } from '../content/types.ts'
import { releases } from '../releases/service.ts'
import { signedAssetUrl } from '../media/private.ts'
import { localeList } from '../content/i18n.ts'
import { PREVIEW_PATH, previewLinks, type PreviewResolution } from './service.ts'
import { dateLocaleOf, readerDate } from '../lib/time-zone.ts'
import { humanize, renderDocument, type PreviewAsset, type RenderEnv } from './render.ts'

export interface PreviewPage { status: 200 | 404 | 410 | 429; html: string }
type Ok = Extract<PreviewResolution, { state: 'ok' }>

const CSS = `
:root{color-scheme:light dark;--bg:#F6F7FB;--card:#FFFFFF;--fg:#0D1026;--muted:#545A70;--line:#E0E3EE;--accent:#2B3FD8;--on-accent:#FFFFFF;--soft:#EEF0FB;--code:#F1F2F8;--warn:#8A5A00;--warn-bg:#FFF6DC}
@media (prefers-color-scheme:dark){:root{--bg:#0C0C0E;--card:#151518;--fg:#EDEDF0;--muted:#A3A3AD;--line:#2A2A30;--accent:#8E9BFF;--on-accent:#0C0C0E;--soft:#1C1D2B;--code:#1D1D22;--warn:#F2C766;--warn-bg:#2A2412}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;overflow-wrap:anywhere}
a{color:var(--accent);text-underline-offset:2px}
a:focus-visible,summary:focus-visible,video:focus-visible,audio:focus-visible{outline:3px solid var(--accent);outline-offset:2px;border-radius:4px}
.skip{position:absolute;left:-9999px}.skip:focus{left:12px;top:12px;z-index:3;background:var(--card);padding:8px 12px;border-radius:8px}
.bar{position:sticky;top:0;z-index:2;background:var(--accent);color:var(--on-accent)}
.bar-in{max-width:46rem;margin:0 auto;padding:10px 20px;display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;font-size:14px;line-height:1.4}
.bar svg{width:22px;height:22px;flex:none}
.bar strong{font-weight:650}
.bar .until{opacity:.9}
main{max-width:46rem;margin:0 auto;padding:28px 20px 56px}
.sheet{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:32px}
.kind{margin:0 0 6px;color:var(--muted);font-size:13px;font-weight:600;letter-spacing:.04em;text-transform:uppercase}
h1{font-size:2rem;line-height:1.2;letter-spacing:-.02em;margin:0 0 12px}
.meta{margin:0 0 20px;color:var(--muted);font-size:14px}
.badge{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:1px 10px;font-size:12.5px;font-weight:600;color:var(--muted);background:var(--card);white-space:nowrap}
.badge[data-tone=draft]{color:var(--warn);background:var(--warn-bg);border-color:transparent}
.badge[data-tone=accent]{color:var(--accent);background:var(--soft);border-color:transparent}
.langs{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 24px;padding:0;list-style:none}
.langs a{display:block;padding:4px 12px;border:1px solid var(--line);border-radius:999px;font-size:14px;text-decoration:none;color:var(--fg)}
.langs a[aria-current=true]{background:var(--accent);border-color:var(--accent);color:var(--on-accent);font-weight:600}
.back{display:inline-block;margin:0 0 16px;font-size:14px}
.field{padding:20px 0 0;margin:20px 0 0;border-top:1px solid var(--line)}
.field:first-of-type{border-top:0;margin-top:0;padding-top:0}
.label{margin:0 0 8px;color:var(--muted);font-size:13px;font-weight:600;letter-spacing:.04em;text-transform:uppercase}
.value{min-width:0}
.note{margin:8px 0 0;color:var(--muted);font-size:13px}
.prose>:first-child{margin-top:0}.prose>:last-child{margin-bottom:0}
.prose h1,.prose h2,.prose h3,.prose h4,.prose h5,.prose h6{line-height:1.3;letter-spacing:-.01em;margin:1.6em 0 .5em;text-transform:none;color:var(--fg)}
.prose h1{font-size:1.6rem}.prose h2{font-size:1.35rem}.prose h3{font-size:1.15rem}.prose h4,.prose h5,.prose h6{font-size:1rem}
.prose p{margin:0 0 1em}
.prose ul,.prose ol{margin:0 0 1em;padding-left:1.5em}
.prose li{margin:.25em 0}
.prose .todo-list{list-style:none;padding-left:.25em}
.prose blockquote{margin:0 0 1em;padding:.25em 0 .25em 1em;border-left:3px solid var(--accent);color:var(--muted)}
.prose code,code{font:.9em/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--code);border-radius:5px;padding:.1em .35em}
.prose pre,pre.json{margin:0 0 1em;padding:14px 16px;background:var(--code);border-radius:10px;overflow-x:auto;font:13.5px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-wrap:normal}
.prose pre code{background:none;padding:0;font-size:inherit}
.pt-code{margin:0 0 1em}.pt-code figcaption{font:13px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--muted);margin:0 0 6px}
.scroll{overflow-x:auto;margin:0 0 1em}
table{border-collapse:collapse;width:100%;font-size:15px;overflow-wrap:normal}
caption{caption-side:bottom;padding-top:8px;color:var(--muted);font-size:13px;text-align:left}
th,td{border:1px solid var(--line);padding:8px 12px;text-align:left;vertical-align:top}
th{background:var(--soft);font-weight:600}
figure,.media{margin:0 0 1em}
img,video{display:block;max-width:100%;height:auto;border-radius:10px}
audio{display:block;width:100%}
figcaption{margin-top:8px;color:var(--muted);font-size:13.5px}
.pt-gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px;margin:0 0 1em}
.pt-gallery figure{margin:0}
.pt-embed{margin:0 0 1em;padding:12px 14px;border:1px solid var(--line);border-radius:10px}
.pt-embed figcaption{margin-top:2px}
.callout{margin:0 0 1em;padding:12px 16px;border-radius:10px;background:var(--soft);border-left:4px solid var(--accent)}
.callout[data-tone=warning]{background:var(--warn-bg);border-left-color:var(--warn)}
details{margin:0 0 1em;border:1px solid var(--line);border-radius:10px;padding:10px 14px}
summary{cursor:pointer;font-weight:600}
summary>*{display:inline;margin:0}
details[open]>summary{margin-bottom:10px}
.columns{display:grid;gap:20px;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));margin:0 0 1em}
.column{min-width:0}
hr,.divider{border:0;border-top:1px solid var(--line);margin:1.5em 0}
.toc{margin:0 0 1em;padding:12px 16px;border:1px solid var(--line);border-radius:10px;font-size:15px}
.toc ol{margin:0;padding-left:1.25em}
.equation{margin:0 0 1em;text-align:center}
.button-block{margin:0 0 1em}
.button{display:inline-block;padding:8px 16px;border-radius:8px;background:var(--accent);color:var(--on-accent);font-weight:600;text-decoration:none}
.button[data-style=outline],.button[data-style=secondary]{background:none;color:var(--accent);border:1px solid var(--accent)}
.mention{font-weight:600}
.file{margin:0 0 .5em}.file-meta,.ref-type{color:var(--muted);font-size:13px;margin-left:8px}
.ref-none,.pt-unknown{display:block;color:var(--muted);font-size:14px;font-style:italic}
.object{margin:0;display:grid;gap:10px}
.object .object{padding-left:14px;border-left:2px solid var(--line)}
.row{display:grid;grid-template-columns:minmax(7rem,12rem) minmax(0,1fr);gap:4px 16px}
dt{color:var(--muted);font-size:14px}
dd{margin:0;min-width:0}
.items{list-style:none;margin:0;padding:0;display:grid;gap:12px}
.items>li{padding:12px 14px;border:1px solid var(--line);border-radius:10px;min-width:0}
.item-kind{margin:0 0 8px;font-size:12.5px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
.tags{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px}
.tags li{padding:2px 10px;border-radius:999px;background:var(--soft);font-size:14px}
.docs{list-style:none;margin:0;padding:0}
.docs li{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px;padding:14px 0;border-top:1px solid var(--line)}
.docs li:first-child{border-top:0}
.docs .name{flex:1 1 14rem;min-width:0;font-weight:600}
.docs .type{color:var(--muted);font-size:14px}
.empty{color:var(--muted)}
.foot{margin:20px 0 0;color:var(--muted);font-size:13px;text-align:center}
.status{max-width:30rem;margin:12vh auto 0;text-align:left}
.status svg{display:block;width:36px;height:36px;color:var(--accent);margin-bottom:16px}
@media (prefers-color-scheme:dark){.status svg{color:#FFFFFF}}
.status h1{font-size:1.25rem;margin:0 0 8px}
.status p{margin:0;color:var(--muted)}
@media (max-width:560px){main{padding:16px 12px 40px}.sheet{padding:20px 16px;border-radius:12px}h1{font-size:1.6rem}.row{grid-template-columns:minmax(0,1fr)}.bar-in{padding:8px 12px}}
@media print{.bar{position:static}.sheet{border:0;padding:0}body{background:#fff}}
`

/** A whole page. `body` is trusted HTML built here; the title is escaped. The stylesheet carries the response's CSP nonce. */
function shell(title: string, body: string, nonce: string, lang = 'en'): string {
  return `<!doctype html>
<html lang="${e(lang)}" dir="ltr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="referrer" content="no-referrer">
<title>${e(title)} · Separe</title>
<style nonce="${e(nonce)}">${CSS}</style>
</head>
<body>
${body}
</body>
</html>`
}

const STATUS = {
  unknown: { status: 404 as const, title: 'This link does not work', text: 'The preview link is incomplete or does not exist. Copy the whole link from the message you got, or ask the person who sent it for a new one.' },
  expired: { status: 410 as const, title: 'This preview link has expired', text: 'Preview links are valid for a limited time. Ask the person who sent it for a new one.' },
  gone: { status: 410 as const, title: 'This preview is no longer available', text: 'The link was turned off, or what it showed no longer exists. Ask the person who sent it for a new one.' },
  limited: { status: 429 as const, title: 'Too many attempts', text: 'Too many links that do not work were opened from this network. Wait a minute, then open the link again.' },
}

/** The page of a link that shows nothing: unknown, expired, no longer available, or too many wrong links from one network. */
export function statusPage(kind: keyof typeof STATUS, nonce: string): PreviewPage {
  const s = STATUS[kind]
  return { status: s.status, html: shell(s.title, `<main id="content"><div class="status">${MARK_SVG}<h1>${e(s.title)}</h1><p>${e(s.text)}</p></div></main>`, nonce) }
}

const banner = (what: string, expiresAt: string, timeZone: string, dateLocale: string) =>
  `<a class="skip" href="#content">Skip to the content</a>
<header class="bar" role="banner"><div class="bar-in">${MARK_SVG}<strong>${e(what)}</strong><span class="until">Read-only. This link is valid until <time datetime="${e(expiresAt)}">${e(readerDate(expiresAt, { locale: dateLocale, timeZone, time: true }))}</time>.</span></div></header>`

const FOOT = '<p class="foot">A private preview shared with you. Please do not pass the link on.</p>'

/**
 * The page of a link that resolved: its document, the list of a release's documents, or one document of the release
 * (`documentId`). A target the link no longer reads answers like a link that is gone.
 */
export function previewPage(app: App, res: Ok, secret: string, o: { documentId?: string; lang?: string; nonce: string; /** The request's Accept-Language (the order of dates). */ acceptLanguage?: string }): PreviewPage {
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
