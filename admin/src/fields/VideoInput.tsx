// TES-386: the video field. An uploaded video (media library, Range playback) or, with options.external, a YouTube or
// Vimeo link (resolved by the embed resolver), an HLS or Mux stream or a video file URL. The poster is a frame captured
// from the player in the browser (canvas, no server transcoding) or an uploaded image; duration and size come from the
// server's header probe or the browser; WebVTT tracks per language; alt text and playback hints for the frontend.
import { useMemo, useRef, useState, type ClipboardEvent, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Camera, Captions, ExternalLink, Film, ImagePlus, Library, Link2, Loader2, MoreHorizontal, Play, Plus, Trash2, TriangleAlert, Upload } from 'lucide-react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { opt } from '@/lib/fieldtypes'
import { assetUrl, resolveFields } from '@/lib/schema'
import { isPrivateDocument, isPrivateRef, useAssetHref, useRefUrl } from '@/lib/forms'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { AssetPickerDialog } from '@/components/media/AssetPickerDialog'
import { captureFrame } from '@/components/media/thumbs'
import { formatBytes as formatLimit } from '@separecms/fields' // field limits in the server's own wording
import { useForm, type WidgetProps } from './context'
import { FieldList } from './Field'
import { DropTarget, maxSizeOf, tooLarge, useAssetDoc, useUpload } from './assets'
import { embedValueFrom } from './EmbedInput'
import { TranscriptPanel, captionsOf, vttOf } from './TranscriptPanel' // TES-457
import { safeHref } from '@/lib/urls'
import { VIDEO_PROVIDERS, VIDEO_PROVIDER_TITLE, duration, videoProvider, type VideoProvider } from './summaries' // TES-472
import { formatBytes } from '@/lib/format'
export { duration, videoProvider, videoSummary } from './summaries'

type Provider = VideoProvider
const PROVIDERS = VIDEO_PROVIDERS
const PROVIDER_TITLE = VIDEO_PROVIDER_TITLE
const TRACK_KINDS = [['subtitles', 'Subtitles'], ['captions', 'Captions'], ['descriptions', 'Audio descriptions'], ['chapters', 'Chapters']] as const
const HINTS = [
  ['autoplay', 'Autoplay', 'Starts on its own (muted)'], ['muted', 'Muted', 'No sound until the viewer turns it on'], ['loop', 'Loop', 'Starts again at the end'],
  ['controls', 'Controls', 'Play, seek and volume buttons'], ['playsInline', 'Plays inline', 'Not full screen on phones'],
] as const
const DEFAULT_ON = new Set(['controls', 'playsInline'])

/** The player URL for YouTube (privacy-enhanced host) and Vimeo; the Studio CSP frames only these origins. */
function playerUrl(raw: string): string | null {
  try {
    const u = new URL(raw)
    const p = videoProvider(raw)
    if (p === 'youtube') {
      const id = u.hostname.endsWith('youtu.be') ? u.pathname.slice(1) : u.searchParams.get('v') ?? /^\/(?:embed|shorts|live)\/([\w-]+)/.exec(u.pathname)?.[1]
      return id && /^[\w-]{6,20}$/.test(id) ? `https://www.youtube-nocookie.com/embed/${id}?autoplay=1` : null
    }
    if (p === 'vimeo') { const id = /\/(?:video\/)?(\d+)/.exec(u.pathname)?.[1]; return id ? `https://player.vimeo.com/video/${id}?autoplay=1` : null }
  } catch { /* not a URL */ }
  return null
}

/** A value without its source and what was read from it; a frame captured from the old video goes too. */
function withoutSource(v: any): Record<string, any> {
  const { asset: _a, url: _u, provider: _p, embed: _e, duration: _d, width: _w, height: _h, codec: _c, mimeType: _m, ...rest } = v ?? {}
  if (typeof rest.posterTime === 'number') { delete rest.poster; delete rest.posterTime }
  return rest
}

export function allowedSources(field: any): Provider[] {
  const v = opt<unknown>(field, 'external')
  if (v === true) return PROVIDERS
  return Array.isArray(v) ? PROVIDERS.filter((p) => v.includes(p)) : []
}

const languageName = (lang: string, display: string) => { try { return new Intl.DisplayNames([display], { type: 'language' }).of(lang) ?? lang } catch { return lang } }
const LANG_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/
/** `intro.en.vtt` → en; `cs-CZ_subtitles.vtt` → cs-CZ. */
const langFromName = (name: string) => name.replace(/\.vtt$/i, '').split(/[._ ]/).reverse().find((p) => /^[a-z]{2}(-[A-Za-z0-9]{2,4})?$/i.test(p))

export function VideoInput({ field, value, onChange, path, id, readOnly, level }: WidgetProps) {
  const f = useForm()
  const latest = useRef(value)
  latest.current = value
  const patch = (p: Record<string, unknown>) => onChange({ ...(latest.current ?? {}), _type: 'video', ...p })
  const external = allowedSources(field)
  const accept: string = opt(field, 'accept') ?? 'video/*'
  const maxSize = maxSizeOf(field)
  const ref: string | undefined = value?.asset?._ref
  const asset = useAssetDoc(ref)
  const a = asset.data as (NonNullable<typeof asset.data> & { metadata?: Record<string, any> }) | null | undefined
  const signed = useAssetHref(f.papi, f.ds, isPrivateRef(ref) ? a : undefined)
  const src = ref ? (isPrivateRef(ref) ? signed ?? '' : assetUrl(ref, f.pid, f.ds)) : value?.url ?? ''
  const poster = usePosterSrc(value, f)
  const provider: Provider | 'upload' | null = ref ? 'upload' : value?.url ? videoProvider(value.url) : null
  const fileInput = useRef<HTMLInputElement>(null)
  const [picker, setPicker] = useState<'video' | 'poster' | null>(null)
  const [linkOpen, setLinkOpen] = useState(false)
  const player = useRef<HTMLVideoElement>(null)

  /** A library video: its server-read metadata comes along (duration, size, codec). */
  const setVideo = (doc: { _id: string; mimeType?: string; metadata?: Record<string, any> }) => {
    const rest = withoutSource(latest.current)
    const m = doc.metadata ?? {}
    onChange({ ...rest, _type: 'video', asset: { _type: 'reference', _ref: doc._id }, ...(doc.mimeType ? { mimeType: doc.mimeType } : {}),
      ...(typeof m.duration === 'number' ? { duration: m.duration } : {}), ...(m.dimensions?.width ? { width: m.dimensions.width, height: m.dimensions.height } : {}),
      ...(typeof m.codec === 'string' ? { codec: m.codec } : {}) })
    setLinkOpen(false)
  }
  const [busy, upload] = useUpload('files', setVideo, { accept, maxSize })
  const oversize = tooLarge(a?.size, maxSize)
  const sub = resolveFields(field, f.schema)
  // Removing the video keeps the extra fields (and _key inside arrays); nothing else left is an empty field.
  const clear = () => {
    const rest = Object.fromEntries(Object.entries(latest.current ?? {}).filter(([k]) => k === '_key' || sub.some((s) => s.name === k)))
    onChange(Object.keys(rest).some((k) => k !== '_key') || rest._key ? { _type: 'video', ...rest } : undefined)
  }

  // The browser reads what the header probe could not (external sources, older uploads).
  const onMeta = (v: HTMLVideoElement) => {
    const cur = latest.current ?? {}
    const add: Record<string, number> = {}
    if (cur.duration === undefined && Number.isFinite(v.duration) && v.duration > 0) add.duration = Math.round(v.duration * 1000) / 1000
    if (cur.width === undefined && v.videoWidth) { add.width = v.videoWidth; add.height = v.videoHeight }
    if (Object.keys(add).length && !readOnly) patch(add)
  }

  const hasSource = !!(ref || value?.url)
  return (
    <div className="space-y-3" data-testid="video-input">
      <DropTarget onFile={upload} disabled={readOnly}>
        {hasSource ? (
          <div className="overflow-hidden rounded-lg border bg-card">
            <VideoPreview key={src} src={src} provider={provider} value={value} poster={poster} tracks={value?.tracks ?? []} videoRef={player} onMeta={onMeta}
              loading={!!ref && (asset.isLoading || (isPrivateRef(ref) && !signed))} missing={!!ref && !asset.isLoading && !a} />
            <div className="flex flex-col gap-2 p-3">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                {provider && <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">{PROVIDER_TITLE[provider]}</Badge>}
                {[duration(value?.duration), value?.width && value?.height ? `${value.width} × ${value.height}` : '', value?.codec?.toUpperCase(), a?.size ? formatBytes(a.size) : '']
                  .filter(Boolean).map((t) => <span key={t} className="text-xs text-muted-foreground tabular-nums">{t}</span>)}
              </div>
              {ref ? <p className="truncate text-sm font-medium">{a?.originalFilename ?? ref}</p>
                : <a href={safeHref(value.url)} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-1 text-sm hover:underline"><span className="truncate">{value.embed?.title ?? value.url}</span><ExternalLink className="size-3 shrink-0" /></a>}
              {oversize && <p className="text-xs text-destructive" role="alert">{oversize}</p>}
              {!readOnly && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button type="button" size="sm" variant="outline" disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Film />}Replace</Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      <DropdownMenuItem onSelect={() => fileInput.current?.click()}><Upload />Upload video</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setPicker('video')}><Library />Choose from library</DropdownMenuItem>
                      {external.length > 0 && <DropdownMenuItem onSelect={() => setLinkOpen(true)}><Link2 />Paste a link</DropdownMenuItem>}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button type="button" size="icon-sm" variant="ghost" aria-label="More video actions"><MoreHorizontal /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      {ref && !isPrivateRef(ref) && <DropdownMenuItem asChild><Link to={f.to('media', ref)}><Library />Open in media library</Link></DropdownMenuItem>}
                      {src && <DropdownMenuItem asChild><a href={safeHref(value?.url ?? src)} target="_blank" rel="noreferrer"><ExternalLink />Open {ref ? 'original' : 'link'}</a></DropdownMenuItem>}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onSelect={clear}><Trash2 />Remove video</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              )}
              {linkOpen && !readOnly && <LinkEntry id={`${id}-link`} allowed={external} onDone={(v) => { onChange({ ...withoutSource(latest.current), ...v }); setLinkOpen(false) }} onCancel={() => setLinkOpen(false)} />}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed bg-muted/20 px-4 py-8 text-center">
            <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground"><Film className="size-5" /></div>
            <p className="text-sm text-muted-foreground">{readOnly ? 'No video' : `Drag a video here${maxSize ? ` (up to ${formatLimit(maxSize)})` : ''}, or`}</p>
            {!readOnly && (
              <div className="flex flex-wrap justify-center gap-2">
                <Button type="button" size="sm" onClick={() => fileInput.current?.click()} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Upload />}Upload</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setPicker('video')}><Library />Choose from library</Button>
                {external.length > 0 && !linkOpen && <Button type="button" size="sm" variant="outline" onClick={() => setLinkOpen(true)}><Link2 />Paste a link</Button>}
              </div>
            )}
            {linkOpen && !readOnly && <div className="w-full text-left"><LinkEntry id={`${id}-link`} allowed={external} onDone={(v) => { onChange({ ...(latest.current ?? {}), ...v }); setLinkOpen(false) }} onCancel={() => setLinkOpen(false)} /></div>}
          </div>
        )}
      </DropTarget>
      <input ref={fileInput} type="file" accept={accept} hidden aria-hidden tabIndex={-1} onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} />

      {hasSource && (
        <>
          <PosterPanel value={value} patch={patch} onChange={onChange} latest={latest} player={player} provider={provider} readOnly={readOnly} openPicker={() => setPicker('poster')} />
          <Section title="Alt text and description">
            <div className="grid gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-alt`}>Alternative text</Label>
                <Input id={`${id}-alt`} value={value?.alt ?? ''} readOnly={readOnly} placeholder="What the video shows, for screen readers"
                  onChange={(e) => { const { alt: _x, ...rest } = latest.current ?? {}; onChange(e.target.value ? { ...rest, alt: e.target.value } : rest) }} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-description`}>Description</Label>
                <Textarea id={`${id}-description`} rows={2} value={value?.description ?? ''} readOnly={readOnly} placeholder="Optional, e.g. a transcript summary"
                  onChange={(e) => { const { description: _x, ...rest } = latest.current ?? {}; onChange(e.target.value ? { ...rest, description: e.target.value } : rest) }} />
              </div>
            </div>
          </Section>
          {provider !== 'youtube' && provider !== 'vimeo' && <TracksPanel value={value} onChange={onChange} latest={latest} readOnly={readOnly} />}
          {/* TES-457: uploaded videos (not links) can be transcribed; the transcript is the captions of the preview. */}
          {ref && !isPrivateRef(ref) && <TranscriptPanel id={id} path={path} assetRef={ref} kind="video" value={value?.transcript} readOnly={readOnly} player={player}
            onChange={(t) => { const { transcript: _t, ...rest } = latest.current ?? {}; onChange(t ? { ...rest, transcript: t } : rest) }} />}
          <Section title="Playback" note="Hints for the website's player">
            <div className="grid gap-x-4 gap-y-2.5 sm:grid-cols-2">
              {HINTS.map(([k, label, help]) => {
                const on = value?.[k] ?? DEFAULT_ON.has(k)
                return (
                  <div key={k} className="flex items-start gap-2.5">
                    <Switch id={`${id}-${k}`} checked={!!on} disabled={readOnly || (k === 'muted' && value?.autoplay === true)}
                      onCheckedChange={(c) => patch(k === 'autoplay' && c ? { autoplay: true, muted: true } : { [k]: c })} />
                    <div className="grid gap-0.5 leading-none"><Label htmlFor={`${id}-${k}`}>{label}</Label><span className="text-xs text-muted-foreground">{help}</span></div>
                  </div>
                )
              })}
            </div>
          </Section>
        </>
      )}
      {sub.length > 0 && <div className="border-l-2 pl-4"><FieldList fields={sub} value={value} path={path} level={level} onChange={(v) => onChange({ _type: 'video', ...v })} /></div>}
      <AssetPickerDialog private={isPrivateDocument(f.typeDef, f.doc)} open={picker === 'video'} onOpenChange={(o) => setPicker(o ? 'video' : null)} kind="file" accept={accept} maxSize={maxSize} onSelect={(x) => { setVideo(x as any); setPicker(null) }} />
      <AssetPickerDialog private={isPrivateDocument(f.typeDef, f.doc)} open={picker === 'poster'} onOpenChange={(o) => setPicker(o ? 'poster' : null)} kind="image" accept="image/*" onSelect={(x) => { patch({ poster: { _type: 'image', asset: { _type: 'reference', _ref: x._id } }, posterTime: undefined }); setPicker(null) }} />
    </div>
  )
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="space-y-2.5 rounded-lg border p-3">
      <h4 className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">{title}{note && <span className="text-xs font-normal text-muted-foreground">{note}</span>}</h4>
      {children}
    </section>
  )
}

/** The poster's Studio URL: the poster image (TES-452: a signed URL when it is private), else the embed thumbnail. */
function usePosterSrc(value: any, f: { pid: string; ds: string }): string | undefined {
  const url = useRefUrl(f.pid, f.ds, value?.poster?.asset?._ref, 'w=960&auto=format')
  return url || (value?.embed?.thumbnailUrl ?? undefined)
}

function VideoPreview({ src, provider, value, poster, tracks, videoRef, onMeta, loading, missing }: {
  src: string; provider: Provider | 'upload' | null; value: any; poster?: string; tracks: any[]
  videoRef: React.RefObject<HTMLVideoElement | null>; onMeta: (v: HTMLVideoElement) => void; loading: boolean; missing: boolean
}) {
  const f = useForm()
  const [failed, setFailed] = useState(false)
  const [playing, setPlaying] = useState(false)
  const ratio = value?.width && value?.height ? `${value.width} / ${value.height}` : '16 / 9'
  // TES-457: the transcript's lines as a captions track of the preview (a data URL: same-origin for <track>).
  const lines = captionsOf(value?.transcript)
  const transcriptTrack = useMemo(() => (lines ? `data:text/vtt;charset=utf-8,${encodeURIComponent(vttOf(lines))}` : null), [lines])
  if (loading) return <Skeleton className="aspect-video w-full rounded-none" />
  if (missing) return <p role="alert" className="flex aspect-video items-center justify-center bg-muted p-4 text-center text-sm text-destructive">The video file is missing from the media library</p>
  if (provider === 'youtube' || provider === 'vimeo') {
    const player = playerUrl(value.url)
    return playing && player ? (
      <div className="bg-black" style={{ aspectRatio: ratio }}>
        <iframe src={player} title={value.embed?.title ?? 'Video player'} className="size-full" referrerPolicy="strict-origin-when-cross-origin"
          sandbox="allow-scripts allow-same-origin allow-popups allow-presentation" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
      </div>
    ) : (
      <button type="button" disabled={!player} onClick={() => setPlaying(true)} aria-label={`Play ${value.embed?.title ?? 'video'}`}
        className="group/thumb relative block w-full overflow-hidden bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" style={{ aspectRatio: ratio }}>
        {poster ? <img src={poster} alt="" className="size-full object-cover" referrerPolicy="no-referrer" /> : <Film className="absolute inset-0 m-auto size-8 text-muted-foreground" />}
        {player && <span className="absolute inset-0 m-auto flex size-12 items-center justify-center rounded-full bg-black/60 text-white transition-transform group-hover/thumb:scale-110"><Play className="size-5 fill-current" /></span>}
      </button>
    )
  }
  return (
    <div className="relative bg-black" style={{ aspectRatio: ratio }}>
      <video ref={videoRef} src={src} poster={poster} controls preload="metadata" playsInline className="size-full" data-testid="video-player"
        onLoadedMetadata={(e) => { setFailed(false); onMeta(e.currentTarget) }} onError={() => setFailed(true)} aria-label={value?.alt || 'Video preview'}>
        {tracks.filter((t) => t?.asset?._ref).map((t, i) => <TrackEl key={t._key ?? i} track={t} pid={f.pid} ds={f.ds} />)}
        {transcriptTrack && <track kind="captions" src={transcriptTrack} srcLang={value?.transcript?.lang || undefined} label="Transcript" default={!tracks.length} data-testid="video-transcript-track" />}
      </video>
      {failed && (
        <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/80 p-4 text-center text-sm text-white">
          <TriangleAlert className="size-5" />
          <span>This browser cannot play this video{provider === 'hls' || provider === 'mux' ? ' (HLS plays natively in Safari; websites add hls.js for other browsers)' : ''}.</span>
          <span className="text-xs text-white/70">It is saved; the website plays it with its own player.</span>
        </div>
      )}
    </div>
  )
}

/** Paste a YouTube, Vimeo, HLS, Mux or video file link. YouTube and Vimeo go through the embed resolver (title, thumbnail, size). */
export function LinkEntry({ id, allowed, onDone, onCancel }: { id: string; allowed: Provider[]; onDone: (v: Record<string, unknown>) => void; onCancel: () => void }) {
  const f = useForm()
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const resolve = useMutation({
    mutationFn: (url: string) => f.papi.send('/embed/resolve', { method: 'POST', body: { url } }).then((r) => embedValueFrom(url, r)),
  })
  const go = async (raw: string) => {
    const url = raw.trim()
    const p = videoProvider(url)
    if (!p) { setError('Paste an http(s) link'); return }
    if (!allowed.includes(p)) { setError(`${PROVIDER_TITLE[p]} links are not allowed here. Allowed: ${allowed.map((x) => PROVIDER_TITLE[x]).join(', ')}`); return }
    setError(null)
    if (p !== 'youtube' && p !== 'vimeo') { onDone({ _type: 'video', url, provider: p }); return }
    try {
      const embed = await resolve.mutateAsync(url)
      onDone({ _type: 'video', url, provider: p, embed, ...(embed.width && embed.height ? { width: embed.width, height: embed.height } : {}) })
    } catch { /* shown below */ }
  }
  const err = resolve.error ? describeError(resolve.error) : null
  return (
    <div className="space-y-2">
      <div className="flex gap-2" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void go(text) } if (e.key === 'Escape') { e.preventDefault(); onCancel() } }}>
        <div className="relative min-w-0 flex-1">
          <Link2 className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input id={id} type="url" inputMode="url" autoFocus className="pl-8" aria-label="Video link" value={text} disabled={resolve.isPending} aria-invalid={error ? true : undefined}
            placeholder={`Paste a ${allowed.map((x) => PROVIDER_TITLE[x]).join(', ')} link`} onChange={(e) => { setText(e.target.value); setError(null) }}
            onPaste={(e: ClipboardEvent<HTMLInputElement>) => { const t = e.clipboardData.getData('text/plain').trim(); if (videoProvider(t)) { e.preventDefault(); setText(t); void go(t) } }} />
        </div>
        <Button type="button" variant="outline" disabled={resolve.isPending || !text.trim()} onClick={() => go(text)}>{resolve.isPending && <Loader2 className="animate-spin" />}Add</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
      {resolve.isPending && <div aria-busy className="flex gap-3"><Skeleton className="aspect-video w-28 shrink-0 rounded-md" /><div className="flex-1 space-y-2 py-1"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-3 w-1/3" /></div></div>}
      {(error || err) && (
        <div role="alert" className="flex flex-wrap items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
          <span className="min-w-0 flex-1">{error ?? <><span className="font-medium">Couldn’t read this link.</span> <span className="text-muted-foreground">{err!.title}{err!.description ? ` — ${err!.description}` : ''}</span></>}</span>
          {err && resolve.variables && <Button type="button" size="xs" variant="ghost" onClick={() => onDone({ _type: 'video', url: resolve.variables, provider: videoProvider(resolve.variables) })}>Keep the link only</Button>}
        </div>
      )}
    </div>
  )
}

function PosterPanel({ value, patch, onChange, latest, player, provider, readOnly, openPicker }: {
  value: any; patch: (p: Record<string, unknown>) => void; onChange: (v: any) => void; latest: React.RefObject<any>; player: React.RefObject<HTMLVideoElement | null>
  provider: Provider | 'upload' | null; readOnly?: boolean; openPicker: () => void
}) {
  const f = useForm()
  const fileInput = useRef<HTMLInputElement>(null)
  const pendingTime = useRef<number | undefined>(undefined)
  const setPoster = (doc: { _id: string }) => patch({ poster: { _type: 'image', asset: { _type: 'reference', _ref: doc._id } }, posterTime: pendingTime.current })
  const [busy, upload] = useUpload('images', setPoster, { accept: 'image/*' })
  const [capturing, setCapturing] = useState(false)
  const capturable = provider !== 'youtube' && provider !== 'vimeo'
  const capture = async () => {
    const v = player.current
    if (!v || !v.videoWidth) { toast.error('Play or seek the video first', { description: 'The frame is taken from the player above.' }); return }
    setCapturing(true)
    try {
      const blob = await captureFrame(v)
      pendingTime.current = Math.round(v.currentTime * 1000) / 1000
      await upload(new File([blob], `poster-${Math.round(v.currentTime)}s.${blob.type === 'image/png' ? 'png' : 'webp'}`, { type: blob.type }))
    } catch {
      toast.error('This frame cannot be captured', { description: 'The video’s host does not allow it. Upload a poster image instead.' })
    } finally { setCapturing(false); pendingTime.current = undefined }
  }
  const ref = value?.poster?.asset?._ref
  const thumb = usePosterSrc(value, f)
  const removePoster = () => { const { poster: _p, posterTime: _t, ...rest } = latest.current ?? {}; onChange(rest) }
  return (
    <Section title="Poster" note={ref ? (typeof value?.posterTime === 'number' ? `Frame at ${duration(value.posterTime)}` : 'Uploaded image') : value?.embed?.thumbnailUrl ? 'The provider’s thumbnail' : 'Shown before the video plays'}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="flex aspect-video w-full shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted sm:w-40" data-testid="video-poster">
          {thumb ? <img src={thumb} alt="" className="size-full object-cover" referrerPolicy="no-referrer" /> : <ImagePlus className="size-5 text-muted-foreground" />}
        </div>
        {!readOnly && (
          <div className="flex flex-wrap gap-2">
            {capturable && <Button type="button" size="sm" variant="outline" onClick={capture} disabled={busy || capturing}>{capturing ? <Loader2 className="animate-spin" /> : <Camera />}Use current frame</Button>}
            <Button type="button" size="sm" variant="outline" onClick={() => fileInput.current?.click()} disabled={busy}>{busy && !capturing ? <Loader2 className="animate-spin" /> : <Upload />}Upload image</Button>
            <Button type="button" size="sm" variant="outline" onClick={openPicker}><Library />Library</Button>
            {ref && <Button type="button" size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={removePoster}><Trash2 />Remove poster</Button>}
          </div>
        )}
      </div>
      <input ref={fileInput} type="file" accept="image/*" hidden aria-hidden tabIndex={-1} onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} />
    </Section>
  )
}

function TracksPanel({ value, onChange, latest, readOnly }: { value: any; onChange: (v: any) => void; latest: React.RefObject<any>; readOnly?: boolean }) {
  const f = useForm()
  const fileInput = useRef<HTMLInputElement>(null)
  const pendingName = useRef('')
  const tracks: any[] = Array.isArray(value?.tracks) ? value.tracks : []
  const setTracks = (next: any[]) => { const { tracks: _t, ...rest } = latest.current ?? {}; onChange(next.length ? { ...rest, tracks: next } : rest) }
  const update = (i: number, p: Record<string, unknown>) => setTracks(tracks.map((t, j) => (j === i ? { ...t, ...p } : p.default === true ? { ...t, default: undefined } : t)))
  const add = (doc: { _id: string; originalFilename?: string }) => {
    const cur: any[] = latest.current?.tracks ?? []
    const lang = langFromName(doc.originalFilename ?? pendingName.current) ?? (f.doc?._lang || f.locale || f.defaultLocale)
    setTracks([...cur, { _type: 'videoTrack', _key: Math.random().toString(36).slice(2, 10), kind: 'subtitles', lang, asset: { _type: 'reference', _ref: doc._id }, ...(cur.length ? {} : { default: true }) }])
  }
  const [busy, upload] = useUpload('files', add, { accept: '.vtt,text/vtt' })
  const display = f.locale || f.defaultLocale
  return (
    <Section title="Captions and subtitles" note="WebVTT files, one per language">
      {tracks.length === 0 && <p className="text-sm text-muted-foreground">No tracks. Captions make the video accessible and searchable.</p>}
      <ul className="space-y-2">
        {tracks.map((t, i) => (
          <li key={t._key ?? i} className="grid gap-2 rounded-md border bg-muted/20 p-2 sm:grid-cols-[minmax(0,9rem)_5.5rem_minmax(0,1fr)_auto] sm:items-center" data-testid="video-track">
            <Select value={t.kind ?? 'subtitles'} onValueChange={(k) => update(i, { kind: k })} disabled={readOnly}>
              <SelectTrigger size="sm" aria-label="Track kind" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{TRACK_KINDS.map(([k, label]) => <SelectItem key={k} value={k}>{label}</SelectItem>)}</SelectContent>
            </Select>
            <Input aria-label="Language" value={t.lang ?? ''} readOnly={readOnly} className="h-8" placeholder="en" aria-invalid={t.lang && !LANG_RE.test(t.lang) ? true : undefined}
              onChange={(e) => update(i, { lang: e.target.value.trim() })} />
            <Input aria-label="Label" value={t.label ?? ''} readOnly={readOnly} className="h-8" placeholder={t.lang && LANG_RE.test(t.lang) ? languageName(t.lang, display) : 'Label'}
              onChange={(e) => update(i, { label: e.target.value || undefined })} />
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground"><Switch checked={!!t.default} disabled={readOnly} onCheckedChange={(c) => update(i, { default: c || undefined })} aria-label="Default track" />Default</label>
              {!readOnly && <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove ${languageName(t.lang ?? '', display)} track`} onClick={() => setTracks(tracks.filter((_, j) => j !== i))}><Trash2 /></Button>}
            </div>
          </li>
        ))}
      </ul>
      {!readOnly && <Button type="button" size="sm" variant="outline" onClick={() => fileInput.current?.click()} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : tracks.length ? <Plus /> : <Captions />}Add a .vtt file</Button>}
      <input ref={fileInput} type="file" accept=".vtt,text/vtt" hidden aria-hidden tabIndex={-1} data-testid="video-track-file"
        onChange={(e) => { const file = e.target.files?.[0]; pendingName.current = file?.name ?? ''; upload(file); e.target.value = '' }} />
    </Section>
  )
}

/** A caption track of the preview (TES-452: a private document's tracks load through a signed URL). */
function TrackEl({ track, pid, ds }: { track: any; pid: string; ds: string }) {
  const src = useRefUrl(pid, ds, track.asset._ref)
  return src ? <track kind={track.kind} srcLang={track.lang} label={track.label || track.lang} src={src} default={track.default} /> : null
}
