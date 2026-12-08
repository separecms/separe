// audio-field: the audio field. An uploaded audio file (drag and drop, upload or the media library) with an accessible
// player, its duration and format (read from the file's header by the server, else by the browser), a title and
// description, an optional cover image (options.cover: false hides it), chapters and (TES-457) the transcript:
// Transcribe, edit the timed lines, captions in the player (./TranscriptPanel.tsx).
import { useRef, useState, type ReactNode } from 'react'
import { ExternalLink, ImagePlus, Library, Loader2, MoreHorizontal, Music, Play, Plus, Trash2, Upload } from 'lucide-react'
import { Link } from 'react-router'
import { opt } from '@/lib/fieldtypes'
import { assetUrl, resolveFields } from '@/lib/schema'
import { isPrivateDocument, isPrivateRef, useAssetHref, useRefUrl } from '@/lib/forms'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { AssetPickerDialog } from '@/components/media/AssetPickerDialog'
import { AudioPlayer, clock } from '@/components/media/AudioPlayer'
import { formatBytes as formatLimit } from '@separecms/fields' // field limits in the server's own wording
import { useForm, type WidgetProps } from './context'
import { FieldList } from './Field'
import { DropTarget, maxSizeOf, tooLarge, useAssetDoc, useUpload } from './assets'
import { TranscriptPanel, captionsOf } from './TranscriptPanel' // TES-457
import { formatBytes } from '@/lib/format'

/** "1:05", "1:02:03" or "75" → seconds; undefined when it is not a time. Same rules as the server's parseTime. */
export function parseClock(raw: string): number | undefined {
  const s = raw.trim()
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s)
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(s)
  if (!m) return undefined
  const h = Number(m[1] ?? 0), min = Number(m[2]), sec = Number(m[3])
  return min < 60 && sec < 60 ? h * 3600 + min * 60 + sec : undefined
}

/** One line for collapsed rows and lists. */
export { audioSummary } from './summaries' // TES-472

/** The format as people know it: the codec (OPUS, AAC, MP3) and the container when it says more (M4A, WEBA). */
function formatLabel(codec?: string, ext?: string): string {
  const c = codec?.toUpperCase(), e = ext?.toUpperCase()
  if (!c) return e ?? ''
  return e && e !== c ? `${c} · ${e}` : c
}

/** A value without its file and what was read from it. */
function withoutSource(v: any): Record<string, any> {
  const { asset: _a, duration: _d, mimeType: _m, codec: _c, ...rest } = v ?? {}
  return rest
}

const newKey = () => Math.random().toString(36).slice(2, 10)

export function AudioInput({ field, value, onChange, path, id, readOnly, level }: WidgetProps) {
  const f = useForm()
  const latest = useRef(value)
  latest.current = value
  const patch = (p: Record<string, unknown>) => onChange({ ...(latest.current ?? {}), _type: 'audio', ...p })
  const accept: string = opt(field, 'accept') ?? 'audio/*'
  const maxSize = maxSizeOf(field)
  const maxDuration: number | undefined = opt(field, 'maxDuration')
  const withCover = opt(field, 'cover') !== false
  const ref: string | undefined = value?.asset?._ref
  const asset = useAssetDoc(ref)
  const a = asset.data as (NonNullable<typeof asset.data> & { metadata?: Record<string, any> }) | null | undefined
  const signed = useAssetHref(f.papi, f.ds, isPrivateRef(ref) ? a : undefined)
  const src = ref ? (isPrivateRef(ref) ? signed ?? '' : assetUrl(ref, f.pid, f.ds)) : ''
  const fileInput = useRef<HTMLInputElement>(null)
  const [picker, setPicker] = useState<'audio' | 'cover' | null>(null)
  const player = useRef<HTMLAudioElement>(null)

  /** A library or uploaded file: its server-read metadata comes along (duration, codec). */
  const setAudio = (doc: { _id: string; mimeType?: string; metadata?: Record<string, any> }) => {
    const m = doc.metadata ?? {}
    onChange({ ...withoutSource(latest.current), _type: 'audio', asset: { _type: 'reference', _ref: doc._id }, ...(doc.mimeType ? { mimeType: doc.mimeType } : {}),
      ...(typeof m.duration === 'number' ? { duration: m.duration } : {}), ...(typeof m.codec === 'string' ? { codec: m.codec } : {}) })
  }
  const [busy, upload] = useUpload('files', setAudio, { accept, maxSize })
  const sub = resolveFields(field, f.schema)
  // Removing the audio keeps the extra fields (and _key inside arrays); nothing else left is an empty field.
  const clear = () => {
    const rest = Object.fromEntries(Object.entries(latest.current ?? {}).filter(([k]) => k === '_key' || sub.some((s) => s.name === k)))
    onChange(Object.keys(rest).some((k) => k !== '_key') || rest._key ? { _type: 'audio', ...rest } : undefined)
  }
  // The browser reads what the header could not (older uploads, files without a duration in their header).
  const onMeta = (el: HTMLAudioElement) => {
    if (latest.current?.duration === undefined && Number.isFinite(el.duration) && el.duration > 0 && !readOnly) patch({ duration: Math.round(el.duration * 1000) / 1000 })
  }

  const duration: number | undefined = typeof value?.duration === 'number' ? value.duration : a?.metadata?.duration
  const oversize = tooLarge(a?.size, maxSize)
  const tooLong = maxDuration && typeof duration === 'number' && duration > maxDuration + 0.5 ? `The audio is ${clock(duration)} long; this field takes at most ${clock(maxDuration)}.` : null
  const title = value?.title || a?.title || a?.originalFilename || 'Audio'
  const loading = !!ref && (asset.isLoading || (isPrivateRef(ref) && !signed))
  const missing = !!ref && !asset.isLoading && !a

  return (
    <div className="space-y-3" data-testid="audio-input">
      <DropTarget onFile={upload} disabled={readOnly}>
        {ref ? (
          <div className="overflow-hidden rounded-lg border bg-card">
            <div className="flex flex-col gap-3 p-3 sm:flex-row sm:items-stretch">
              {withCover && <CoverThumb value={value} className="hidden self-start sm:flex" />}
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                {loading ? <Skeleton className="h-24 w-full" />
                  : missing ? <p role="alert" className="rounded-lg bg-muted p-4 text-center text-sm text-destructive">The audio file is missing from the media library</p>
                    : <AudioPlayer key={src} src={src} title={title} duration={duration} audioRef={player} onMeta={onMeta} captions={captionsOf(value?.transcript)} className="border-0 bg-muted/40" />}
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  {formatLabel(value?.codec ?? a?.metadata?.codec, a?.extension) && <Badge variant="secondary" className="h-5 px-1.5 text-[10px]" data-testid="audio-format">{formatLabel(value?.codec ?? a?.metadata?.codec, a?.extension)}</Badge>}
                  {[typeof duration === 'number' ? clock(duration) : '', a?.size ? formatBytes(a.size) : ''].filter(Boolean).map((t) => <span key={t} className="text-xs text-muted-foreground tabular-nums">{t}</span>)}
                </div>
                <p className="truncate text-sm font-medium">{a?.originalFilename ?? ref}</p>
                {(oversize || tooLong) && <p className="text-xs text-destructive" role="alert">{oversize ?? tooLong}</p>}
                {!readOnly && (
                  <div className="flex flex-wrap items-center gap-2">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild><Button type="button" size="sm" variant="outline" disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Music />}Replace</Button></DropdownMenuTrigger>
                      <DropdownMenuContent align="start">
                        <DropdownMenuItem onSelect={() => fileInput.current?.click()}><Upload />Upload audio</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setPicker('audio')}><Library />Choose from library</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild><Button type="button" size="icon-sm" variant="ghost" aria-label="More audio actions"><MoreHorizontal /></Button></DropdownMenuTrigger>
                      <DropdownMenuContent align="start">
                        {!isPrivateRef(ref) && <DropdownMenuItem asChild><Link to={f.to('media', ref)}><Library />Open in media library</Link></DropdownMenuItem>}
                        {src && <DropdownMenuItem asChild><a href={src} target="_blank" rel="noreferrer"><ExternalLink />Open original</a></DropdownMenuItem>}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onSelect={clear}><Trash2 />Remove audio</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed bg-muted/20 px-4 py-8 text-center">
            <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground"><Music className="size-5" /></div>
            <p className="text-sm text-muted-foreground">{readOnly ? 'No audio' : `Drag an audio file here${maxSize ? ` (up to ${formatLimit(maxSize)})` : ''}, or`}</p>
            {!readOnly && (
              <div className="flex flex-wrap justify-center gap-2">
                <Button type="button" size="sm" onClick={() => fileInput.current?.click()} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Upload />}Upload</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setPicker('audio')}><Library />Choose from library</Button>
              </div>
            )}
            {!readOnly && maxDuration ? <p className="text-xs text-muted-foreground">At most {clock(maxDuration)} long</p> : null}
          </div>
        )}
      </DropTarget>
      <input ref={fileInput} type="file" accept={accept} hidden aria-hidden tabIndex={-1} onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} />

      {ref && (
        <>
          <Section title="Details">
            <div className="grid gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-title`}>Title</Label>
                <Input id={`${id}-title`} value={value?.title ?? ''} readOnly={readOnly} placeholder={a?.title || a?.originalFilename || 'e.g. Episode 12: Structured content'}
                  onChange={(e) => { const { title: _x, ...rest } = latest.current ?? {}; onChange(e.target.value ? { ...rest, title: e.target.value } : rest) }} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-description`}>Description</Label>
                <Textarea id={`${id}-description`} rows={2} value={value?.description ?? ''} readOnly={readOnly} placeholder="Optional: show notes or a summary"
                  onChange={(e) => { const { description: _x, ...rest } = latest.current ?? {}; onChange(e.target.value ? { ...rest, description: e.target.value } : rest) }} />
              </div>
            </div>
          </Section>
          {withCover && <CoverPanel value={value} patch={patch} onChange={onChange} latest={latest} readOnly={readOnly} openPicker={() => setPicker('cover')} />}
          <ChaptersPanel id={id} value={value} onChange={onChange} latest={latest} readOnly={readOnly} player={player} duration={duration} />
          {!isPrivateRef(ref) && <TranscriptPanel id={id} path={path} assetRef={ref} kind="audio" value={value?.transcript} readOnly={readOnly} player={player}
            onChange={(t) => { const { transcript: _t, ...rest } = latest.current ?? {}; onChange(t ? { ...rest, _type: 'audio', transcript: t } : { ...rest, _type: 'audio' }) }} />}
        </>
      )}
      {sub.length > 0 && <div className="border-l-2 pl-4"><FieldList fields={sub} value={value} path={path} level={level} onChange={(v) => onChange({ _type: 'audio', ...v })} /></div>}
      <AssetPickerDialog private={isPrivateDocument(f.typeDef, f.doc)} open={picker === 'audio'} onOpenChange={(o) => setPicker(o ? 'audio' : null)} kind="file" accept={accept} maxSize={maxSize} onSelect={(x) => { setAudio(x as any); setPicker(null) }} />
      <AssetPickerDialog private={isPrivateDocument(f.typeDef, f.doc)} open={picker === 'cover'} onOpenChange={(o) => setPicker(o ? 'cover' : null)} kind="image" accept="image/*" onSelect={(x) => { patch({ cover: { _type: 'image', asset: { _type: 'reference', _ref: x._id } } }); setPicker(null) }} />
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

/** TES-452: a private cover loads through a signed URL. */
function useCoverSrc(value: any, f: { pid: string; ds: string }): string | undefined {
  return useRefUrl(f.pid, f.ds, value?.cover?.asset?._ref, 'w=320&h=320&fit=crop&auto=format') || undefined
}

function CoverThumb({ value, className }: { value: any; className?: string }) {
  const f = useForm()
  const src = useCoverSrc(value, f)
  return (
    <div className={`aspect-square w-28 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted ${className ?? 'flex'}`} data-testid="audio-cover">
      {src ? <img src={src} alt="" className="size-full object-cover" /> : <Music className="size-6 text-muted-foreground" />}
    </div>
  )
}

function CoverPanel({ value, patch, onChange, latest, readOnly, openPicker }: {
  value: any; patch: (p: Record<string, unknown>) => void; onChange: (v: any) => void; latest: React.RefObject<any>; readOnly?: boolean; openPicker: () => void
}) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [busy, upload] = useUpload('images', (doc) => patch({ cover: { _type: 'image', asset: { _type: 'reference', _ref: doc._id } } }), { accept: 'image/*' })
  const ref = value?.cover?.asset?._ref
  const remove = () => { const { cover: _c, ...rest } = latest.current ?? {}; onChange(rest) }
  return (
    <Section title="Cover image" note={ref ? 'Shown next to the player' : 'Optional artwork, e.g. the podcast cover'}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <CoverThumb value={value} />
        {!readOnly && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => fileInput.current?.click()} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <ImagePlus />}Upload image</Button>
            <Button type="button" size="sm" variant="ghost" onClick={openPicker}><Library />Library</Button>
            {ref && <Button type="button" size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={remove}><Trash2 />Remove cover</Button>}
          </div>
        )}
      </div>
      <input ref={fileInput} type="file" accept="image/*" hidden aria-hidden tabIndex={-1} data-testid="audio-cover-file" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} />
    </Section>
  )
}

function ChaptersPanel({ id, value, onChange, latest, readOnly, player, duration }: {
  id: string; value: any; onChange: (v: any) => void; latest: React.RefObject<any>; readOnly?: boolean; player: React.RefObject<HTMLAudioElement | null>; duration?: number
}) {
  const chapters: any[] = Array.isArray(value?.chapters) ? value.chapters : []
  // Times are typed as text ("1:15"); a draft per row keeps what is being typed until it is a valid time.
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const setChapters = (next: any[]) => { const { chapters: _c, ...rest } = latest.current ?? {}; onChange(next.length ? { ...rest, chapters: next } : rest) }
  const update = (i: number, p: Record<string, unknown>) => setChapters(chapters.map((c, j) => (j === i ? { ...c, ...p } : c)))
  const add = () => {
    const at = Math.round((player.current?.currentTime ?? 0) * 10) / 10
    const next = [...chapters, { _type: 'audioChapter', _key: newKey(), start: at, title: '' }].sort((x, y) => (x.start ?? 0) - (y.start ?? 0))
    setChapters(next)
  }
  const seek = (s: number) => { const a = player.current; if (a) a.currentTime = s }
  return (
    <Section title="Chapters" note="Optional, for long recordings">
      {chapters.length === 0 && <p className="text-sm text-muted-foreground">No chapters. Add one at the player’s current time.</p>}
      <ol className="space-y-2">
        {chapters.map((c, i) => {
          const key = c._key ?? String(i)
          const draft = drafts[key] ?? (typeof c.start === 'number' ? clock(c.start) : '')
          const bad = drafts[key] !== undefined && parseClock(drafts[key]) === undefined
          const beyond = typeof c.start === 'number' && typeof duration === 'number' && c.start > duration
          return (
            <li key={key} className="grid grid-cols-[5.5rem_minmax(0,1fr)_auto] items-center gap-2" data-testid="audio-chapter">
              <Input aria-label={`Chapter ${i + 1} start`} value={draft} readOnly={readOnly} inputMode="numeric" className="h-8 tabular-nums" placeholder="0:00"
                aria-invalid={bad || beyond ? true : undefined} title={beyond ? 'After the end of the audio' : undefined}
                onChange={(e) => { const t = e.target.value; setDrafts((d) => ({ ...d, [key]: t })); const s = parseClock(t); if (s !== undefined) update(i, { start: s }) }}
                onBlur={() => setDrafts(({ [key]: _x, ...d }) => d)} />
              <Input id={i === 0 ? `${id}-chapter` : undefined} aria-label={`Chapter ${i + 1} title`} value={c.title ?? ''} readOnly={readOnly} className="h-8" placeholder="Chapter title"
                onChange={(e) => update(i, { title: e.target.value })} />
              <div className="flex items-center">
                {typeof c.start === 'number' && <Button type="button" size="icon-sm" variant="ghost" aria-label={`Play from chapter ${i + 1}`} onClick={() => seek(c.start)}><Play /></Button>}
                {!readOnly && <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove chapter ${i + 1}`} onClick={() => setChapters(chapters.filter((_, j) => j !== i))}><Trash2 /></Button>}
              </div>
            </li>
          )
        })}
      </ol>
      {!readOnly && <Button type="button" size="sm" variant="outline" onClick={add}><Plus />Add chapter at current time</Button>}
    </Section>
  )
}
