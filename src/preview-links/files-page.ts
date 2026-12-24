// The page of a preview link that shares files (GET /preview/<token>[/<n>]): every file with its preview, name, type and
// size, or one file large. It names nothing else: no title, folder, tag or use of a file, no other file, no project. A
// file is known here by its number in the link, never by its id. No script; previews load as they are scrolled to, so a
// hundred files open as fast as one.
import type { App } from '../server/context.ts'
import type { Doc } from '../query/index.ts'
import { escapeHtml as e } from '../lib/text.ts'
import { dateLocaleOf } from '../lib/time-zone.ts'
import { PREVIEW_PATH, previewLinks, sharedFileName, type PreviewResolution, type SharedFile } from './service.ts'
import { ZIP_LIMITS, hasPoster, previewOf, sizeOf, zipBytes } from './files.ts'
import { fileSize } from './render.ts'
import { banner, shell, statusPage, type PreviewPage } from './shell.ts'

const CSS = `
.wide-bar{display:contents}
main.wide,.wide-bar .bar-in{max-width:76rem}
.head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px 24px;margin:0 0 24px}
.head h1{margin:0;font-size:1.6rem}
.head .meta{margin:4px 0 0}
.actions{display:flex;flex-wrap:wrap;gap:8px}
.files{list-style:none;margin:0;padding:0;display:grid;gap:16px;grid-template-columns:repeat(auto-fill,minmax(min(100%,210px),1fr))}
.files li{min-width:0;display:flex;flex-direction:column;background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.open{display:flex;flex:1;flex-direction:column;color:inherit;text-decoration:none}
.open:hover .fname{text-decoration:underline}
.open:focus-visible{outline-offset:-3px;border-radius:12px}
.pic{display:flex;align-items:center;justify-content:center;aspect-ratio:4/3;background:var(--soft);overflow:hidden}
.pic img{width:100%;height:100%;object-fit:contain;border-radius:0}
.ext{color:var(--muted);font-size:1.25rem;font-weight:650;letter-spacing:.02em}
.fname{padding:12px 14px 0;font-size:15px;font-weight:600;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.line{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 14px 12px;font-size:13.5px;color:var(--muted)}
.view{display:flex;align-items:center;justify-content:center;min-height:16rem;background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.view img,.view video{max-height:76vh;width:auto;border-radius:0}
.view audio{margin:0 24px}
.view .none{padding:48px 24px;text-align:center;color:var(--muted)}
.view .none p{margin:8px 0 0}
.steps{display:flex;justify-content:space-between;gap:16px;margin:16px 0 0;font-size:15px}
`
const FOOT = '<p class="foot">Shared with you by link. Please do not pass it on.</p>'
type Ok = Extract<PreviewResolution, { state: 'ok' }>

const extension = (d: Doc): string => String(d.extension || 'file').toUpperCase()
const facts = (d: Doc): string => [extension(d), fileSize(sizeOf(d))].filter(Boolean).join(' · ')

export function filesPage(app: App, res: Ok, secret: string, o: { file?: string; nonce: string; acceptLanguage?: string }): PreviewPage {
  const { ctx, link } = res
  const files = previewLinks(app).sharedFiles(ctx, res.row)
  if (!files.length) return statusPage('gone', o.nonce)
  const base = `${PREVIEW_PATH}${secret}`
  const src = (f: SharedFile, q = '') => e(`${base}/file/${f.n}${q}`)
  const page = (title: string, body: string): PreviewPage => ({ status: 200, html: shell(title,
    `<div class="wide-bar">${banner('Shared files', link.expiresAt, ctx.project.settings.timeZone || 'UTC', dateLocaleOf(o.acceptLanguage), link.allowDownload ? '' : 'View only.')}</div><main id="content" class="wide">${body}${FOOT}</main>`, o.nonce, 'en', CSS) })
  const download = (f: SharedFile, button: boolean) => (link.allowDownload ? `<a${button ? ' class="button"' : ''} href="${src(f, '?dl=1')}" download aria-label="Download ${e(sharedFileName(f.doc))}">Download</a>` : '')

  const one = o.file === undefined ? (files.length === 1 ? files[0] : undefined) : files.find((f) => String(f.n) === o.file)
  if (o.file !== undefined && !one) return statusPage('unknown', o.nonce)
  if (one) {
    const i = files.indexOf(one), name = sharedFileName(one.doc)
    const step = (f: SharedFile | undefined, text: string, rel: string) => (f ? `<a rel="${rel}" href="${e(`${base}/${f.n}`)}">${text}</a>` : '<span></span>')
    return page(name, `${files.length > 1 ? `<a class="back" href="${e(base)}">← All ${files.length} files</a>` : ''}
<div class="head"><div><h1>${e(name)}</h1><p class="meta">${e(facts(one.doc))}</p></div><div class="actions">${previewOf(one.doc) === 'pdf' ? `<a class="button"${link.allowDownload ? ' data-style="outline"' : ''} href="${src(one)}">Open the PDF</a>` : ''}${download(one, true)}</div></div>
<div class="view">${view(one, src, link.allowDownload)}</div>${files.length > 1 ? `<nav class="steps" aria-label="Files">${step(files[i - 1], '← Previous', 'prev')}${step(files[i + 1], 'Next →', 'next')}</nav>` : ''}`)
  }
  const total = zipBytes(files)
  const all = !link.allowDownload ? '' : total > ZIP_LIMITS.bytes ? '<p class="note">Too large for one archive: download the files one by one.</p>' : `<a class="button" href="${e(`${base}/file/all.zip`)}" download>Download all</a>`
  const title = `${files.length} files`
  return page(title, `<div class="head"><div><h1>${title}</h1><p class="meta">${e(fileSize(total))}</p></div><div class="actions">${all}</div></div>
<ul class="files">${files.map((f) => `<li><a class="open" href="${e(`${base}/${f.n}`)}"><span class="pic">${thumb(f, src)}</span><span class="fname">${e(sharedFileName(f.doc))}</span></a><span class="line"><span>${e(facts(f.doc))}</span>${download(f, false)}</span></li>`).join('')}</ul>`)
}

type Src = (f: SharedFile, q?: string) => string
/** The name stands right below, so the picture itself is silent for a screen reader. */
function thumb(f: SharedFile, src: Src): string {
  const p = previewOf(f.doc)
  return p === 'rendered' || p === 'image' || hasPoster(f.doc) ? `<img src="${src(f, '?size=thumb')}" alt="" loading="lazy" decoding="async">` : `<span class="ext">${e(extension(f.doc))}</span>`
}

function view(f: SharedFile, src: Src, allowDownload: boolean): string {
  const d = f.doc, p = previewOf(d), name = e(sharedFileName(d))
  const dim = (d.metadata as { dimensions?: { width?: unknown; height?: unknown } } | undefined)?.dimensions
  const poster = hasPoster(d) ? src(f, '?size=thumb') : ''
  if (p === 'rendered' || p === 'image') {
    const box = typeof dim?.width === 'number' && typeof dim.height === 'number' ? ` width="${dim.width}" height="${dim.height}"` : ''
    return `<img src="${src(f, '?size=large')}" alt="${typeof d.altText === 'string' && d.altText.trim() ? e(d.altText) : name}"${box}>`
  }
  if (p === 'video') return `<video controls preload="metadata" src="${src(f)}"${poster ? ` poster="${poster}"` : ''} aria-label="${name}"></video>`
  if (p === 'audio') return `<audio controls preload="metadata" src="${src(f)}" aria-label="${name}"></audio>`
  if (poster) return `<img src="${poster}" alt="First page of ${name}">`
  return `<div class="none"><span class="ext">${e(extension(d))}</span><p>${p === 'pdf' ? 'Open the PDF to read it.' : allowDownload ? 'This type of file has no preview. Download it to open it.' : 'This type of file has no preview, and downloads are turned off for this link.'}</p></div>`
}
