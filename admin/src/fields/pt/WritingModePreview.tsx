// 0.28 W1: the preview half of writing mode.
//  - Website: with a preview URL and a page for the document, the site in a frame, opened in draft mode
//    the way the Presentation tool does it (a short-lived token in a POST, never in a URL) and refreshed when edits are
//    saved (through the site's visual-editing overlay when it has one, else by reloading the frame).
//  - Text: otherwise (or on request) a plain render of the field with the same article typography as the editor.
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ExternalLink, Loader2, RotateCw } from 'lucide-react'
import { useProject } from '@/lib/project'
import { onLiveEvent } from '@/lib/live'
import { postDraftMode, previewApi, sendToSite, trustedSiteMessage } from '@/lib/presentation'
import { isSiteScoped, previewTargets } from '@/lib/sites'
import { isPrivateDocument } from '@/lib/forms'
import { kindOf, memberTitle, memberTypeName, resolveFields } from '@/lib/schema'
import { display } from '@/lib/preview'
import type { FieldDef, MemberDef, TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import { safeHref } from '@/lib/urls'
import { useForm } from '../context'
import { galleryOf, providerLabel, tableOf, toneOf, videoOf } from './block-preview'
import { HighlightedCode } from './HighlightedCode'
import { useRefUrl } from '@/lib/forms'
import { RefImage } from '@/components/media/RefImage'

/** Refresh the frame at most this often while edits are saved. */
const REFRESH_DEBOUNCE_MS = 300

export function WritingPreview({ typeDef, id, doc, locale, field, value, title }: {
  typeDef: TypeDef; id: string; doc: Record<string, any>; locale: string; field: FieldDef | MemberDef; value: unknown; title: string
}) {
  const p = useProject()
  const lang = String(doc._lang ?? locale)
  const docSites: string[] | undefined = isSiteScoped(typeDef) && Array.isArray(doc._sites) ? doc._sites : undefined
  const canSite = !isPrivateDocument(typeDef, doc) && previewTargets(p.project.settings, docSites, p.site).length > 0
  const siteQ = useQuery({
    queryKey: ['preview', p.pid, p.ds, 'writing', id, lang, p.site ?? ''], enabled: canSite, retry: false, staleTime: 60_000, refetchOnWindowFocus: false,
    queryFn: async () => {
      const api = previewApi(p.pid, p.ds)
      const [cfg, d] = await Promise.all([api.config(), api.doc(id, { lang })])
      const target = d.targets.find((t) => t.site === p.site && t.pageUrl) ?? d.targets.find((t) => t.pageUrl) ?? null
      const token = target?.previewUrl && cfg.token.available ? await api.token().catch(() => null) : null
      return { origins: cfg.origins, target, token, reason: target ? undefined : d.targets.find((t) => t.reason)?.reason }
    },
  })
  const site = siteQ.data?.target ? siteQ.data : null
  const [view, setView] = useState<'site' | 'text'>('site')
  const showSite = !!site && view === 'site'

  return (
    <div className="flex h-full min-h-0 flex-col bg-muted/30" data-testid="writing-preview">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b bg-background px-3 text-xs text-muted-foreground">
        {site ? (
          <ToggleGroup type="single" size="sm" variant="outline" value={view} onValueChange={(v) => v && setView(v as 'site' | 'text')} aria-label="Preview">
            <ToggleGroupItem value="site" className="h-7 px-2.5 text-xs">Website</ToggleGroupItem>
            <ToggleGroupItem value="text" className="h-7 px-2.5 text-xs">Text</ToggleGroupItem>
          </ToggleGroup>
        ) : <span className="truncate">{canSite && siteQ.isLoading ? 'Looking for the page on the website…' : siteQ.data?.reason ? `Text preview · ${siteQ.data.reason}` : 'Text preview'}</span>}
      </div>
      <div className="relative min-h-0 flex-1">
        {canSite && siteQ.isLoading ? <div className="space-y-3 p-6"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" /></div>
          : showSite ? <SiteFrame id={id} origins={site.origins} pageUrl={site.target!.pageUrl!} previewUrl={site.target!.previewUrl} token={site.token?.token ?? null} />
          : <div className="h-full overflow-y-auto bg-background"><ArticlePreview title={title} field={field} blocks={value} /></div>}
      </div>
    </div>
  )
}

function SiteFrame({ id, origins, pageUrl, previewUrl, token }: { id: string; origins: string[]; pageUrl: string; previewUrl: string | null; token: string | null }) {
  const frameName = 'separe-writing-' + useId().replace(/[^a-zA-Z0-9]/g, '')
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [loading, setLoading] = useState(true)
  const connected = useRef<string | null>(null)

  const load = () => {
    const frame = frameRef.current
    if (!frame) return
    setLoading(true)
    connected.current = null
    if (previewUrl && token) postDraftMode(previewUrl, frameName, { secret: token })
    else frame.src = pageUrl
  }
  useEffect(load, [pageUrl, previewUrl, token]) // eslint-disable-line react-hooks/exhaustive-deps

  // The site's overlay says hello: keep its origin for refreshes and turn its click-to-edit outlines off here.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const m = trustedSiteMessage(e, origins, frameRef.current?.contentWindow)
      if (!m || (m.type !== 'ready' && m.type !== 'navigate')) return
      connected.current = e.origin
      setLoading(false)
      if (m.type === 'ready') sendToSite(frameRef.current?.contentWindow, e.origin, 'overlays', { enabled: false })
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [origins])

  // Saved edits of this document refresh the page.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = onLiveEvent((e) => {
      if (e.type === 'change' && !e.documentIds.some((d) => d === id || d === 'drafts.' + id) && e.scope !== 'dataset') return
      clearTimeout(timer)
      timer = setTimeout(() => {
        const frame = frameRef.current
        if (connected.current) sendToSite(frame?.contentWindow, connected.current, 'refresh', { reason: 'edit' })
        else if (frame) frame.src = pageUrl
      }, REFRESH_DEBOUNCE_MS)
    })
    return () => { off(); clearTimeout(timer) }
  }, [id, pageUrl])

  return (
    <>
      <iframe ref={frameRef} name={frameName} title="Website preview" src="about:blank" onLoad={() => setLoading(false)}
        // The site may run scripts, keep its cookies and submit forms; it may not navigate the Studio.
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
        referrerPolicy="no-referrer" className="block size-full border-0 bg-background" />
      <div className="absolute top-2 right-2 flex gap-1">
        <Button variant="secondary" size="icon-sm" className="shadow-sm" aria-label="Reload preview" title="Reload" onClick={load}><RotateCw /></Button>
        <Button variant="secondary" size="icon-sm" className="shadow-sm" aria-label="Open the page in a new tab" title="Open in a new tab"
          onClick={() => (previewUrl && token ? postDraftMode(previewUrl, '_blank', { secret: token }) : window.open(pageUrl, '_blank', 'noopener,noreferrer'))}><ExternalLink /></Button>
      </div>
      {loading && (
        <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center p-3" aria-live="polite">
          <span className="inline-flex items-center gap-2 rounded-full border bg-background/95 px-3 py-1 text-xs text-muted-foreground shadow-sm"><Loader2 className="size-3.5 animate-spin" />Loading preview…</span>
        </div>
      )}
    </>
  )
}

// ---------------------------------------------------------------- the text render

export function ArticlePreview({ title, field, blocks }: { title: string; field: FieldDef | MemberDef; blocks: unknown }) {
  const list = Array.isArray(blocks) ? blocks : []
  return (
    <article className="mx-auto w-full max-w-[70ch] px-5 pt-10 pb-24 sm:px-8" aria-label="Preview">
      {title && <h1 className="pt-title mb-8">{title}</h1>}
      {list.length === 0 ? <p className="text-muted-foreground">Nothing written yet.</p> : <PortableTextView field={field} blocks={list} />}
    </article>
  )
}

/**
 * Portable Text rendered read-only with the article typography: headings, lists, marks and links, and the block objects
 * as the website shows them. Needs a FormCtx (the Trash item page provides a read-only one). `compact`: body text size.
 */
export function PortableTextView({ field, blocks, compact, className }: { field: FieldDef | MemberDef; blocks: unknown; compact?: boolean; className?: string }) {
  const list = Array.isArray(blocks) ? blocks : []
  return (
    <div className={cn('pt-article pt-preview', compact && 'pt-compact', className)}>
      {list.map((b: any, i: number) => b?._type === 'block' ? <TextView key={b._key ?? i} block={b} /> : <ObjectView key={b?._key ?? i} block={b} field={field} />)}
    </div>
  )
}

function TextView({ block }: { block: any }) {
  const style: string = block.style ?? 'normal'
  const level = Math.min(Math.max(Number(block.level) || 1, 1), 3)
  const Tag = (/^h[1-6]$/.test(style) ? style : style === 'blockquote' ? 'blockquote' : 'p') as 'p'
  const defs: any[] = Array.isArray(block.markDefs) ? block.markDefs : []
  const children = (Array.isArray(block.children) ? block.children : []).map((c: any, i: number) => {
    let node: ReactNode = typeof c?.text === 'string' ? c.text : ''
    for (const mark of Array.isArray(c?.marks) ? c.marks : []) {
      if (mark === 'strong') node = <strong className="font-semibold">{node}</strong>
      else if (mark === 'em') node = <em>{node}</em>
      else if (mark === 'underline') node = <u>{node}</u>
      else if (mark === 'strike-through') node = <s>{node}</s>
      else if (mark === 'code') node = <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">{node}</code>
      else {
        const def = defs.find((d) => d?._key === mark)
        if (def?._type === 'link' && typeof def.href === 'string') node = <a href={safeHref(def.href)} target="_blank" rel="noreferrer noopener" className="text-primary underline decoration-primary/40">{node}</a>
      }
    }
    return <Fragment key={c?._key ?? i}>{node}</Fragment>
  })
  return (
    <Tag data-slot="pt-block" data-style={style} data-list-item={block.listItem || undefined} data-level={block.listItem ? level : undefined}
      className={cn('relative', block.listItem && 'pl-7')} style={block.listItem ? { marginLeft: `${(level - 1) * 1.5}rem` } : undefined}>
      {block.listItem && <span className="pt-marker absolute left-0 w-5 text-right text-muted-foreground tabular-nums" data-marker={block.listItem} aria-hidden />}
      {children.length ? children : <br />}
    </Tag>
  )
}

function ObjectView({ block, field }: { block: any; field: FieldDef | MemberDef }) {
  const f = useForm()
  const member = (field.of ?? []).find((m) => memberTypeName(m) === block?._type)
  const name = member ? memberTitle(member, f.schema) : String(block?._type ?? 'Block')
  const imgRef: string | undefined = member && kindOf(member, f.schema) === 'image' && block.asset?._ref ? String(block.asset._ref) : undefined
  const img = useRefUrl(f.pid, f.ds, imgRef, 'w=1400&auto=format') // TES-452: a private document's images are signed URLs
  if (imgRef) {
    return (
      <figure data-slot="pt-block" data-pt-block="object">
        {img ? <img src={img} alt={typeof block.alt === 'string' ? block.alt : ''} className="w-full rounded-lg" loading="lazy" /> : <div aria-hidden className="aspect-video w-full rounded-lg bg-muted" />}
        {typeof block.caption === 'string' && block.caption && <figcaption className="mt-2 text-center text-sm text-muted-foreground">{block.caption}</figcaption>}
      </figure>
    )
  }
  // TES-351: the article blocks render as the website would show them.
  const kind = member ? kindOf(member, f.schema) : ''
  if (kind === 'gallery') return <GalleryView block={block} />
  if (kind === 'code') return <CodeView block={block} />
  if (kind === 'table') return <TableView block={block} />
  if (kind === 'embed') return <EmbedView block={block} />
  if (kind === 'video') return <VideoView block={block} /> // TES-391
  const fields = member ? resolveFields(member, f.schema) : []
  if (kind === 'object' && /divider|separator|^hr$|rule/i.test(String(block?._type)) ) return <hr data-slot="pt-block" data-pt-block="divider" className="my-8 border-border" />
  const tone = kind === 'object' ? toneOf(block, fields.map((fd) => fd.name)) : null
  if (tone) {
    const body = fields.filter((fd) => !['tone', 'variant', 'type', 'kind'].includes(fd.name)).map((fd) => display(block?.[fd.name], f.locale)).filter(Boolean)
    return (
      <aside data-slot="pt-block" data-pt-block="callout" data-tone={tone} className={cn('rounded-lg border-l-4 px-4 py-3 text-[0.95em]',
        tone === 'warning' ? 'border-amber-500 bg-amber-500/10' : tone === 'success' ? 'border-emerald-500 bg-emerald-500/10' : tone === 'danger' ? 'border-red-500 bg-red-500/10' : 'border-sky-500 bg-sky-500/10')}>
        {body.map((t, i) => <p key={i} className={i === 0 && body.length > 1 ? 'font-semibold' : undefined}>{t}</p>)}
      </aside>
    )
  }
  const summary = member ? fields.map((fd) => display(block?.[fd.name], f.locale)).find(Boolean) : ''
  return (
    <div data-slot="pt-block" data-pt-block="object" className="rounded-lg border bg-muted/40 px-4 py-3 text-sm">
      <p className="font-medium">{name}</p>
      {summary && <p className="mt-0.5 line-clamp-3 text-muted-foreground">{summary}</p>}
    </div>
  )
}

function GalleryView({ block }: { block: any }) {
  const f = useForm()
  const { images, display } = galleryOf(block)
  if (!images.length) return null
  return (
    <figure data-slot="pt-block" data-pt-block="gallery" data-display={display} className={cn(display === 'carousel' ? 'flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2' : 'grid grid-cols-2 gap-3 sm:grid-cols-3')}>
      {images.map((img: any, i: number) => (
        <div key={img._key ?? i} className={cn(display === 'carousel' && 'w-4/5 shrink-0 snap-start')}>
          <RefImage pid={f.pid} ds={f.ds} assetRef={img.asset._ref} params="w=720&h=720&fit=crop&auto=format" alt={typeof img.alt === 'string' ? img.alt : ''} loading="lazy" className="aspect-[4/3] w-full rounded-lg object-cover"
            fallback={<div aria-hidden className="aspect-[4/3] w-full rounded-lg bg-muted" />} />
          {typeof img.caption === 'string' && img.caption && <figcaption className="mt-1 text-sm text-muted-foreground">{img.caption}</figcaption>}
        </div>
      ))}
    </figure>
  )
}

function CodeView({ block }: { block: any }) {
  const code = typeof block?.code === 'string' ? block.code.replace(/\s+$/, '') : ''
  const lines = new Set(Array.isArray(block?.highlightedLines) ? block.highlightedLines : [])
  return (
    <figure data-slot="pt-block" data-pt-block="code" className="overflow-hidden rounded-lg border bg-muted/40">
      {(block?.filename || block?.language) && (
        <figcaption className="flex items-center justify-between gap-2 border-b px-3 py-1.5 font-mono text-xs text-muted-foreground">
          <span className="truncate">{block.filename ?? ''}</span>{block.language && <span>{block.language}</span>}
        </figcaption>
      )}
      <pre className="overflow-x-auto py-3 font-mono text-[0.85em] leading-relaxed"><HighlightedCode code={code} language={typeof block?.language === 'string' ? block.language : undefined} highlighted={lines} lineClassName="px-4" /></pre>
    </figure>
  )
}

function TableView({ block }: { block: any }) {
  const { rows, headerRow, caption } = tableOf(block)
  if (!rows.length) return null
  const body = headerRow ? rows.slice(1) : rows
  return (
    <div data-slot="pt-block" data-pt-block="table" className="overflow-x-auto">
      <table className="w-full border-collapse text-[0.9em]">
        {caption && <caption className="mb-2 text-left text-sm text-muted-foreground">{caption}</caption>}
        {headerRow && <thead><tr>{rows[0].map((c, j) => <th key={j} scope="col" className="border-b-2 px-3 py-2 text-left font-semibold">{c}</th>)}</tr></thead>}
        <tbody>{body.map((r, i) => <tr key={i} className="border-b">{r.map((c, j) => <td key={j} className="px-3 py-2 align-top">{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  )
}

function EmbedView({ block }: { block: any }) {
  const url = typeof block?.url === 'string' ? block.url : ''
  if (!url) return null
  const thumbUrl = typeof block.thumbnailUrl === 'string' && /^https:\/\//.test(block.thumbnailUrl) ? block.thumbnailUrl : ''
  return (
    <figure data-slot="pt-block" data-pt-block="embed" className="overflow-hidden rounded-lg border">
      {thumbUrl && <img src={thumbUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="aspect-video w-full object-cover" />}
      <figcaption className="px-4 py-3 text-sm">
        <span className="block text-xs tracking-wide text-muted-foreground uppercase">{providerLabel(block.provider, url)}</span>
        <a href={safeHref(url)} target="_blank" rel="noreferrer noopener" className="font-medium text-primary underline decoration-primary/40">{typeof block.title === 'string' && block.title ? block.title : url}</a>
      </figcaption>
    </figure>
  )
}

/** TES-391: a video block as a website shows it: a player for uploads and video files, the thumbnail and a link for YouTube and Vimeo. */
function VideoView({ block }: { block: any }) {
  const f = useForm()
  const v = videoOf(block)
  const ref: string | undefined = block?.asset?._ref
  // TES-452: posters and uploads of private documents load through signed URLs.
  const posterUrl = useRefUrl(f.pid, f.ds, v.posterRef, 'w=1400&auto=format')
  const upload = useRefUrl(f.pid, f.ds, v.source === 'upload' ? ref : undefined)
  if (!v.source) return null
  const poster = (v.posterRef && posterUrl) || v.thumbnailUrl
  const caption = typeof block?.description === 'string' && block.description.trim() ? block.description : ''
  const url = typeof block?.url === 'string' ? block.url : ''
  if (v.source === 'youtube' || v.source === 'vimeo') {
    return (
      <figure data-slot="pt-block" data-pt-block="video" data-source={v.source} className="overflow-hidden rounded-lg border">
        {poster && <img src={poster} alt={typeof block.alt === 'string' ? block.alt : ''} loading="lazy" referrerPolicy="no-referrer" className="aspect-video w-full object-cover" />}
        <figcaption className="px-4 py-3 text-sm">
          <span className="block text-xs tracking-wide text-muted-foreground uppercase">{v.sourceName}</span>
          <a href={safeHref(url)} target="_blank" rel="noreferrer noopener" className="font-medium text-primary underline decoration-primary/40">{v.title}</a>
        </figcaption>
      </figure>
    )
  }
  const src = v.source === 'upload' ? upload : url
  if (!src) return null
  return (
    <figure data-slot="pt-block" data-pt-block="video" data-source={v.source}>
      <video src={src} poster={poster} controls preload="metadata" playsInline aria-label={typeof block.alt === 'string' ? block.alt : undefined} className="w-full rounded-lg bg-black" />
      {caption && <figcaption className="mt-2 text-center text-sm text-muted-foreground">{caption}</figcaption>}
    </figure>
  )
}
