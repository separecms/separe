// L2 (TES-182): embed (oEmbed). Paste a URL → the server resolves it (`POST /v1/projects/:pid/embed/resolve`,
// SSRF-guarded and cached) → a preview card with thumbnail, title and provider; "Play" shows the provider's player.
// The player is our own cross-origin <iframe src> taken from the oEmbed HTML (https only), never the raw HTML.
// TES-388: social posts (X, Instagram, Facebook, TikTok, Threads, Bluesky, LinkedIn, Pinterest, Reddit, Mastodon) show
// their stored snapshot as a card (author, handle, date, text); the Studio never loads a provider's script.
import { useState, type ClipboardEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { ExternalLink, Link2, Loader2, Play, RefreshCw, Trash2, TriangleAlert } from 'lucide-react'
import { describeError } from '@/lib/api'
import { opt } from '@/lib/fieldtypes'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { isHttpUrl as isUrl, safeHref } from '@/lib/urls'
import { embedProviderName, expandProviders, isSocialProvider, SOCIAL_PROVIDERS } from '@separecms/embed'
import { useForm, type WidgetProps } from './context'
import { DATE_LOCALE } from '@/lib/time'

export interface EmbedValue {
  _type: 'embed'; url: string; provider?: string; title?: string; thumbnailUrl?: string; html?: string; width?: number; height?: number; fetchedAt?: string
  /** TES-394: the thumbnail's size as the provider gives it. */
  thumbnailWidth?: number; thumbnailHeight?: number
  /** TES-388: the social snapshot. */
  authorName?: string; authorHandle?: string; authorUrl?: string; text?: string; publishedAt?: string; postId?: string
}

/** Players the Studio may frame (its CSP frame-src lists the same origins: src/server/routes/delivery.ts). */
const PLAYER_HOSTS = new Set(['www.youtube.com', 'www.youtube-nocookie.com', 'player.vimeo.com', 'open.spotify.com', 'w.soundcloud.com', 'www.loom.com'])
/** The player URL from oEmbed HTML (first iframe src on an allowed https host); other embeds show the card only. */
export function playerSrc(html?: string): string | null {
  const m = html ? /<iframe[^>]+src=["']([^"']+)["']/i.exec(html) : null
  if (!m) return null
  try {
    const u = new URL(m[1].replace(/&amp;/g, '&'))
    return u.protocol === 'https:' && PLAYER_HOSTS.has(u.hostname) ? u.toString() : null
  } catch { return null }
}
/** An embed value from the resolve endpoint's answer (TES-351: also used when a pasted link becomes an embed block). */
export function embedValueFrom(url: string, r: any): EmbedValue {
  const e = r?.embed ?? r ?? {}
  const out: EmbedValue = { _type: 'embed', url: e.url ?? url }
  const map: [keyof EmbedValue, unknown][] = [['provider', e.provider ?? e.provider_name ?? e.providerName], ['title', e.title], ['thumbnailUrl', e.thumbnailUrl ?? e.thumbnail_url],
    ['thumbnailWidth', e.thumbnailWidth ?? e.thumbnail_width], ['thumbnailHeight', e.thumbnailHeight ?? e.thumbnail_height],
    // TES-392: a link card the provider refused (`partial`) has no fetchedAt, so the embed refresh (POST /v1/projects/:pid/embeds/refresh) retries it.
    ['html', e.html], ['width', e.width], ['height', e.height], ['fetchedAt', e.fetchedAt ?? (r?.partial ? undefined : new Date().toISOString())],
    ['authorName', e.authorName], ['authorHandle', e.authorHandle], ['authorUrl', e.authorUrl], ['text', e.text], ['publishedAt', e.publishedAt], ['postId', e.postId]]
  for (const [k, v] of map) if (v !== undefined && v !== null && v !== '') (out as any)[k] = v
  return out
}

export function EmbedInput({ field, value, onChange, id, readOnly }: WidgetProps<EmbedValue>) {
  const f = useForm()
  const [text, setText] = useState('')
  const [playing, setPlaying] = useState(false)
  const providers = (opt<string[]>(field, 'providers') ?? []).filter(Boolean)
  const allowed = expandProviders(providers)
  const socialOnly = allowed.length > 0 && allowed.every((p) => SOCIAL_PROVIDERS.includes(p as never))
  const placeholder = !providers.length ? 'Paste a link (YouTube, Instagram, X, Spotify, …)'
    : socialOnly && allowed.length === SOCIAL_PROVIDERS.length ? 'Paste a social post link (Instagram, X, TikTok, …)'
      : `Paste a ${allowed.map((p) => embedProviderName(p)).join(', ')} link…`
  // TES-394: Refresh asks the provider again (not the server's cached answer) and replaces the snapshot, thumbnail and
  // size included. A refused refresh keeps the stored snapshot, as the embed refresh does, and says why.
  const [refused, setRefused] = useState<string | null>(null)
  const resolve = useMutation({
    mutationFn: async (url: string) => {
      const refresh = !!value?.url && url === value.url
      const r = await f.papi.send<any>('/embed/resolve', { method: 'POST', body: { url, ...(providers.length ? { providers } : {}), ...(refresh ? { fresh: true } : {}) } })
      const kept = refresh && r?.partial && (value.title || value.text || value.authorName || value.html || value.thumbnailUrl)
      return { value: kept ? value : embedValueFrom(url, r), warning: kept ? (r.warning?.message as string | undefined) ?? 'The provider refused the request; the stored snapshot is kept' : null }
    },
    onMutate: () => setRefused(null),
    onSuccess: ({ value: v, warning }) => { if (warning) setRefused(warning); else onChange(v); setText(''); setPlaying(false) },
  })
  const go = (raw: string) => { const u = raw.trim(); if (isUrl(u)) resolve.mutate(u) }
  const failure = resolve.error ? describeError(resolve.error) : null
  const err = failure ?? (refused ? { title: refused, description: '' } : null)
  const pending = resolve.isPending

  if (!value?.url || pending) {
    return (
      <div className="space-y-2">
        {!readOnly && (
          <div className="flex gap-2" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); go(text) } }}>
            <div className="relative min-w-0 flex-1">
              <Link2 className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input id={id} type="url" inputMode="url" className="pl-8" placeholder={placeholder}
                value={text} disabled={pending} aria-invalid={!!text && !isUrl(text.trim()) ? true : undefined}
                onChange={(e) => setText(e.target.value)}
                onPaste={(e: ClipboardEvent<HTMLInputElement>) => { const t = e.clipboardData.getData('text/plain').trim(); if (isUrl(t)) { e.preventDefault(); setText(t); go(t) } }} />
            </div>
            <Button type="button" variant="outline" disabled={pending || !isUrl(text.trim())} onClick={() => go(text)}>{pending ? <Loader2 className="animate-spin" /> : null}Embed</Button>
          </div>
        )}
        {readOnly && !value?.url && <p className="text-sm text-muted-foreground">No embed</p>}
        {pending && <div aria-busy className="flex gap-3 rounded-lg border p-3"><Skeleton className="aspect-video w-36 shrink-0 rounded-md" /><div className="flex-1 space-y-2 py-1"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-3 w-1/3" /></div></div>}
        {err && !pending && (
          <div role="alert" className="flex flex-wrap items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
            <span className="min-w-0 flex-1"><span className="font-medium">Couldn’t embed this link.</span> <span className="text-muted-foreground">{err.title}{err.description ? ` — ${err.description}` : ''}</span></span>
            {resolve.variables && <Button type="button" size="xs" variant="ghost" onClick={() => { onChange({ _type: 'embed', url: resolve.variables! }); resolve.reset(); setText('') }}>Keep the link only</Button>}
          </div>
        )}
      </div>
    )
  }

  if (isSocialProvider(value.provider)) {
    return <SocialCard value={value} actions={readOnly ? null : (
      <>
        <Button type="button" size="sm" variant="outline" onClick={() => resolve.mutate(value.url)} disabled={pending}><RefreshCw />Refresh</Button>
        <Button type="button" size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => onChange(undefined)}><Trash2 />Remove</Button>
      </>
    )} error={err && !pending ? `${err.title}${err.description ? ` — ${err.description}` : ''}` : null} />
  }

  const src = playerSrc(value.html)
  const ratio = value.width && value.height ? `${value.width} / ${value.height}` : '16 / 9'
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      {playing && src ? (
        <div className="bg-black" style={{ aspectRatio: ratio }}>
          <iframe src={src} title={value.title ?? 'Embedded content'} className="size-full" loading="lazy" referrerPolicy="strict-origin-when-cross-origin"
            sandbox="allow-scripts allow-same-origin allow-popups allow-presentation" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
        </div>
      ) : null}
      <div className="flex flex-col gap-3 p-3 sm:flex-row">
        {!playing && (
          <button type="button" disabled={!src} onClick={() => setPlaying(true)} aria-label={src ? `Play ${value.title ?? 'embed'}` : undefined}
            className={cn('group/thumb relative aspect-video w-full shrink-0 overflow-hidden rounded-md border bg-muted sm:w-48', src && 'cursor-pointer focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none')}>
            {value.thumbnailUrl ? <img src={value.thumbnailUrl} width={value.thumbnailWidth} height={value.thumbnailHeight} alt="" className="size-full object-cover" loading="lazy" referrerPolicy="no-referrer" data-testid="embed-thumbnail" /> : <Link2 className="absolute inset-0 m-auto size-6 text-muted-foreground" />}
            {src && <span className="absolute inset-0 m-auto flex size-10 items-center justify-center rounded-full bg-black/60 text-white transition-transform group-hover/thumb:scale-110"><Play className="size-4 fill-current" /></span>}
          </button>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            {value.provider && <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">{value.provider}</Badge>}
            {value.fetchedAt && <span className="text-[11px] text-muted-foreground">fetched {new Date(value.fetchedAt).toLocaleDateString(DATE_LOCALE)}</span>}
          </div>
          <p className="line-clamp-2 text-sm font-medium">{value.title ?? value.url}</p>
          <a href={safeHref(value.url)} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><span className="truncate">{value.url}</span><ExternalLink className="size-3 shrink-0" /></a>
          {!readOnly && (
            <div className="mt-auto flex flex-wrap gap-1.5 pt-2">
              {playing && <Button type="button" size="sm" variant="outline" onClick={() => setPlaying(false)}>Hide player</Button>}
              <Button type="button" size="sm" variant="outline" onClick={() => resolve.mutate(value.url)}><RefreshCw />Refresh</Button>
              <Button type="button" size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => { onChange(undefined); setPlaying(false) }}><Trash2 />Remove</Button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/** A post's date for the card ("14 Nov 2026"), or ''. */
const postDate = (iso?: string) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? new Date(t).toLocaleDateString(DATE_LOCALE, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }) : '' }

/**
 * TES-388: a social post as its stored snapshot: provider, author and handle, date, the text excerpt and the thumbnail.
 * The provider's own embed (scripts, tracking) is never loaded in the Studio; "Open" goes to the original.
 */
export function SocialCard({ value, actions, error, compact }: { value: EmbedValue; actions?: React.ReactNode; error?: string | null; compact?: boolean }) {
  const name = embedProviderName(value.provider) || value.provider
  const handle = value.authorHandle?.replace(/^@/, '')
  const thumb = typeof value.thumbnailUrl === 'string' && /^https:\/\//.test(value.thumbnailUrl) ? value.thumbnailUrl : ''
  const date = postDate(value.publishedAt)
  const body = value.text || (value.title && !/ on [A-Z][A-Za-z]+$| post$/.test(value.title) ? value.title : '')
  return (
    <div className={cn('overflow-hidden rounded-lg border bg-card', compact && 'pr-28 max-sm:pr-0')} data-testid="social-embed-card" data-provider={value.provider ?? ''}>
      <div className="flex flex-col gap-3 p-3 sm:flex-row">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">{name}</Badge>
            {value.authorName && <span className="truncate font-medium">{value.authorName}</span>}
            {handle && <span className="truncate text-muted-foreground">@{handle}</span>}
            {date && <time dateTime={value.publishedAt} className="text-xs text-muted-foreground">{date}</time>}
          </div>
          {body ? <p className="line-clamp-4 text-sm whitespace-pre-line">{body}</p> : <p className="text-sm text-muted-foreground">No text in the snapshot</p>}
          <a href={safeHref(value.url)} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><span className="truncate">{value.url}</span><ExternalLink className="size-3 shrink-0" /></a>
          {error && <p role="alert" className="flex items-start gap-1.5 text-xs text-destructive"><TriangleAlert className="mt-0.5 size-3.5 shrink-0" />{error}</p>}
          {actions && <div className="mt-auto flex flex-wrap gap-1.5 pt-2">{actions}</div>}
        </div>
        {thumb && (
          <div className="relative aspect-square w-full shrink-0 overflow-hidden rounded-md border bg-muted sm:w-28">
            <img src={thumb} width={value.thumbnailWidth} height={value.thumbnailHeight} alt="" className="size-full object-cover" loading="lazy" referrerPolicy="no-referrer" data-testid="embed-thumbnail" />
          </div>
        )}
      </div>
    </div>
  )
}
