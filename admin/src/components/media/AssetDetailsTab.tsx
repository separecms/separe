// WS-P: the Details tab: facts (kind, type, size, dimensions, duration, pages, colours, EXIF, uploader, dates, ids)
// and the metadata form (title, alt text per locale, description, tags, credit, source, licence).
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ChevronDown, Copy, MapPin, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ago, fullDate, DATE_LOCALE } from '@/lib/time'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { copy } from '@/components/app/common'
import { mediaApi, useInvalidateMedia, type AssetDetail, type LibraryAsset } from './api'
import { KIND_ICONS, KIND_LABELS, TagInput, assetKind, formatDuration } from './shared'
import { toastError } from '@/lib/toast'
import { formatBytes } from '@/lib/format'
import { SaveBar } from '@/components/app/SaveBar'
import { TimeAgo } from '@/components/app/TimeAgo'

type Row = [string, ReactNode]

export function AssetFacts({ detail }: { detail: AssetDetail }) {
  const a = detail.asset
  const m = a.metadata ?? {}
  const kind = assetKind(a)
  const KindIcon = KIND_ICONS[kind]
  const ex = detail.exif
  const rows: Row[] = [
    ['Kind', <span className="inline-flex items-center gap-1.5"><KindIcon className="size-3.5 text-muted-foreground" />{KIND_LABELS[kind]}</span>],
    ['Type', <span className="font-mono text-xs">{a.mimeType}</span>],
    ['Size', `${formatBytes(a.size)}${a.size >= 1024 ? ` (${a.size.toLocaleString()} bytes)` : ''}`],
  ]
  if (m.dimensions) rows.push(['Dimensions', `${m.dimensions.width} × ${m.dimensions.height} px`])
  if (m.duration) rows.push(['Duration', formatDuration(m.duration)])
  if (typeof (m as { codec?: unknown }).codec === 'string') rows.push(['Codec', String((m as { codec: string }).codec).toUpperCase()]) // audio-field: audio and video codecs
  if (m.pages) rows.push(['Pages', String(m.pages)])
  if (m.frames && m.frames > 1) rows.push(['Animated', `${m.frames} frames${m.animationDuration ? `, duration ${m.animationDuration.toLocaleString('en', { maximumFractionDigits: 2 })} s` : ''}`])
  const dominant = m.palette?.dominant
  if (dominant) rows.push(['Colour', <span className="inline-flex items-center gap-2"><span className="size-4 rounded border shadow-xs" style={{ background: dominant.background }} /><span className="font-mono text-xs">{dominant.background}</span></span>])
  if (m.hasAlpha && kind === 'image') rows.push(['Transparency', 'Yes'])
  if (m.pdf?.title) rows.push(['PDF title', m.pdf.title])
  if (m.pdf?.author) rows.push(['Author', m.pdf.author])
  if (m.pdf?.producer) rows.push(['Producer', m.pdf.producer])
  if (m.pdf?.version) rows.push(['PDF version', m.pdf.version])
  if (ex?.make || ex?.model) rows.push(['Camera', [ex.make, ex.model].filter(Boolean).join(' ')])
  if (ex?.lens) rows.push(['Lens', ex.lens])
  const exposure = [ex?.exposureTime, ex?.fNumber && `ƒ/${ex.fNumber}`, ex?.iso && `ISO ${ex.iso}`, ex?.focalLength && `${ex.focalLength} mm`].filter(Boolean).join(' · ')
  if (exposure) rows.push(['Exposure', exposure])
  if (ex?.takenAt) rows.push(['Taken', new Date(ex.takenAt).toLocaleString(DATE_LOCALE, { dateStyle: 'medium', timeStyle: 'short' })])
  if (ex?.gps) rows.push(['Location', <a className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline" target="_blank" rel="noreferrer noopener"
    href={`https://www.openstreetmap.org/?mlat=${ex.gps.lat}&mlon=${ex.gps.lng}#map=15/${ex.gps.lat}/${ex.gps.lng}`}><MapPin className="size-3.5" />{ex.gps.lat.toFixed(5)}, {ex.gps.lng.toFixed(5)}</a>])
  else if (detail.exifLocationHidden) rows.push(['Location', <span className="text-muted-foreground">Recorded (visible to editors)</span>])
  rows.push(['Uploaded by', a.uploadedBy ? `${a.uploadedBy.name}${a.uploadedBy.kind === 'token' ? ' (API token)' : ''}` : <span className="text-muted-foreground">Unknown</span>])
  rows.push(['Uploaded', <span title={fullDate(a._createdAt)}>{fullDate(a._createdAt)} · {ago(a._createdAt)}</span>])
  if (a._updatedAt && a._updatedAt !== a._createdAt) rows.push(['Updated', <TimeAgo date={a._updatedAt} />])
  if (a.originalFilename) rows.push(['File name', <span className="break-all">{a.originalFilename}</span>])
  rows.push(['ID', <CopyValue value={a._id} />])
  rows.push(['SHA-1', <CopyValue value={a.sha1hash} />])
  return (
    <div className="space-y-3">
      {m.sanitized && (
        <p className="flex gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2.5 text-xs text-emerald-800 dark:text-emerald-300">
          <ShieldCheck className="mt-px size-4 shrink-0" />
          <span>Made safe on upload: removed {[...m.sanitized.removedElements.map((e) => `<${e}>`), ...m.sanitized.removedAttributes].slice(0, 6).join(', ') || 'nothing visible'}{m.sanitized.externalReferences ? `, ${m.sanitized.externalReferences} external reference(s)` : ''}.</span>
        </p>
      )}
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm" data-testid="asset-facts">
        {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0">{v}</dd></div>)}
      </dl>
    </div>
  )
}

function CopyValue({ value }: { value: string }) {
  return (
    <button type="button" onClick={() => copy(value, 'Copied')} className="group/copy inline-flex max-w-full items-start gap-1 text-left font-mono text-xs break-all hover:text-foreground" title="Copy">
      <span>{value}</span><Copy className="mt-0.5 size-3 shrink-0 opacity-0 transition-opacity group-hover/copy:opacity-60" />
    </button>
  )
}

interface Form { title: string; altText: string; altTextI18n: Record<string, string>; description: string; tags: string[]; creditLine: string; sourceName: string; sourceUrl: string; license: string }
const formOf = (a: LibraryAsset): Form => ({
  title: a.title ?? '', altText: a.altText ?? '', altTextI18n: { ...(a.altTextI18n ?? {}) }, description: a.description ?? '', tags: a.tags ?? [],
  creditLine: a.creditLine ?? '', sourceName: a.source?.name ?? '', sourceUrl: a.source?.url ?? '', license: a.license ?? '',
})

export function AssetMetadataForm({ asset, readOnly }: { asset: LibraryAsset; readOnly?: boolean }) {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const initial = useMemo(() => formOf(asset), [asset])
  // OO: `base` is the version the form was loaded from. When the asset changes elsewhere (another tab, user, agent or
  // the API; the live stream refetches it), a clean form follows it; a form with unsaved edits keeps them and says so.
  const [base, setBase] = useState(initial)
  const [form, setForm] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [moreOpen, setMoreOpen] = useState(!!(initial.creditLine || initial.sourceName || initial.sourceUrl || initial.license))
  const same = (a: Form, b: Form) => JSON.stringify(a) === JSON.stringify(b)
  const dirty = !same(form, base)
  const changedElsewhere = !same(initial, base)
  useEffect(() => {
    if (changedElsewhere && !dirty) { setBase(initial); setForm(initial) }
  }, [changedElsewhere, dirty, initial])
  const loadLatest = () => { setBase(initial); setForm(initial) }
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }))
  const visual = ['image', 'vector'].includes(assetKind(asset))
  const otherLocales = p.locales.filter((l) => l.id !== p.defaultLocale)
  const dis = readOnly || saving
  const save = async () => {
    setSaving(true)
    // OO: only the fields edited here, so a change made elsewhere to another field is not overwritten.
    const changed = (k: keyof Form) => JSON.stringify(form[k]) !== JSON.stringify(base[k])
    const patch: Record<string, unknown> = {}
    for (const k of ['title', 'description', 'tags', 'creditLine', 'license'] as const) if (changed(k)) patch[k] = form[k]
    if (changed('sourceName') || changed('sourceUrl')) patch.source = form.sourceName || form.sourceUrl ? { ...(asset.source ?? {}), name: form.sourceName, url: form.sourceUrl } : null // keeps id, prompt and model
    if (visual && changed('altText')) patch.altText = form.altText
    if (visual && otherLocales.length && changed('altTextI18n')) {
      const mine = Object.entries(form.altTextI18n).filter(([l, t]) => (base.altTextI18n[l] ?? '') !== t)
      patch.altTextI18n = { ...(asset.altTextI18n ?? {}), ...Object.fromEntries(mine) } // per language
    }
    try {
      const r = await mediaApi(p.papi.base, p.ds).update(asset._id, patch)
      const saved = r?.asset ? formOf(r.asset) : form
      setBase(saved); setForm(saved) // the server's normalized values (trimmed, tags merged)
      toast.success('Asset saved')
      invalidate()
    } catch (e) { toastError(e) } finally { setSaving(false) }
  }
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save() }} aria-label="Asset metadata">
      {visual && (
        <div className="space-y-2">
          <Label htmlFor="asset-alt">Alt text{otherLocales.length ? <span className="font-normal text-muted-foreground"> · {p.locales.find((l) => l.id === p.defaultLocale)?.title ?? p.defaultLocale}</span> : null}</Label>
          <Textarea id="asset-alt" rows={2} value={form.altText} disabled={dis} onChange={(e) => set('altText', e.target.value)} placeholder="Describe the image for people who cannot see it" />
          {otherLocales.map((l) => (
            <div key={l.id} className="flex items-start gap-2">
              <span className="w-10 shrink-0 pt-2 font-mono text-xs text-muted-foreground uppercase">{l.id}</span>
              {/* Grows with its text like the default's field, so a long translation is not cut off. */}
              <Textarea rows={1} className="min-h-9" aria-label={`Alt text (${l.title})`} value={form.altTextI18n[l.id] ?? ''} disabled={dis}
                placeholder={form.altText ? `${l.title} (empty: uses the fallback)` : l.title} title={form.altText ? 'Empty: this language uses its fallback language, then the default alt text' : undefined}
                onChange={(e) => set('altTextI18n', { ...form.altTextI18n, [l.id]: e.target.value })} />
            </div>
          ))}
          <p className="text-xs text-muted-foreground">The default for every image field that leaves its alt text empty, in each language; a field's own alt text overrides it.</p>
          {!form.altText && !readOnly && <p className="text-xs text-amber-700 dark:text-amber-400">Missing alt text: image fields without their own alt text have none.</p>}
        </div>
      )}
      <div className="space-y-2"><Label htmlFor="asset-title">Title</Label><Input id="asset-title" value={form.title} disabled={dis} onChange={(e) => set('title', e.target.value)} placeholder={asset.originalFilename ?? ''} /></div>
      <div className="space-y-2"><Label htmlFor="asset-desc">Description</Label><Textarea id="asset-desc" rows={3} value={form.description} disabled={dis} onChange={(e) => set('description', e.target.value)} /></div>
      <div className="space-y-2"><Label htmlFor="asset-tags">Tags</Label><TagInput id="asset-tags" value={form.tags} disabled={dis} onChange={(tags) => set('tags', tags)} /></div>
      <Collapsible open={moreOpen} onOpenChange={setMoreOpen}>
        <CollapsibleTrigger asChild>
          <button type="button" className="flex w-full items-center justify-between rounded-md py-1 text-sm font-medium hover:text-foreground/80">
            Credit, source and licence<ChevronDown className={cn('size-4 text-muted-foreground transition-transform', moreOpen && 'rotate-180')} />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-4 pt-3">
          <div className="space-y-2"><Label htmlFor="asset-credit">Credit</Label><Input id="asset-credit" value={form.creditLine} disabled={dis} onChange={(e) => set('creditLine', e.target.value)} placeholder="Photo: Jane Doe / Agency" /></div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2"><Label htmlFor="asset-source">Source</Label><Input id="asset-source" value={form.sourceName} disabled={dis} onChange={(e) => set('sourceName', e.target.value)} placeholder="Unsplash" /></div>
            <div className="space-y-2"><Label htmlFor="asset-source-url">Source URL</Label><Input id="asset-source-url" type="url" value={form.sourceUrl} disabled={dis} onChange={(e) => set('sourceUrl', e.target.value)} placeholder="https://…" /></div>
          </div>
          <div className="space-y-2"><Label htmlFor="asset-license">Licence</Label><Input id="asset-license" value={form.license} disabled={dis} onChange={(e) => set('license', e.target.value)} placeholder="CC BY 4.0, editorial use only…" /></div>
        </CollapsibleContent>
      </Collapsible>
      {changedElsewhere && dirty && (
        <div role="status" data-testid="asset-changed-elsewhere" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          <span className="flex-1">This asset was changed elsewhere. Your unsaved edits are kept; saving them replaces the fields you changed.</span>
          <Button type="button" size="sm" variant="outline" onClick={loadLatest}>Discard mine and load</Button>
        </div>
      )}
      {!readOnly && <SaveBar dirty={dirty} saving={saving} onReset={() => setForm(base)} label="Save changes" className="border-t-0 bg-gradient-to-t from-(--asset-panel,var(--background)) via-(--asset-panel,var(--background)) to-transparent pt-3 pb-1 backdrop-blur-none" />}
    </form>
  )
}
