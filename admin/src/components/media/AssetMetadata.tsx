// TES-837: a media file's metadata and facts. One form for everything a person edits on a file (alt text per
// language; title, description and tags; credit, source and licence; the default focal point and crop), saved with one
// Save, shown in groups (the detail's side sections). The facts are read-only and compact.
// OO: the form follows changes made elsewhere while it is clean and keeps unsaved edits (with a note) while it is not.
// Plugin side sections join the same Save with their own pending changes (AssetPanelProps.setPending): Save writes the
// form, then each section's changes; Reset and the unsaved-changes guard cover them too.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Copy, Crop, MapPin, Plus, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { imageVariant } from '@/lib/asset-urls'
import { ago, fullDate } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Notice } from '@/components/app/Notice'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { copy } from '@/components/app/common'
import { mediaApi, useInvalidateMedia, type AssetDetail, type LibraryAsset } from './api'
import { HotspotDialog, type CropT, type Hotspot } from './HotspotDialog'
import { KIND_ICONS, KIND_LABELS, TagInput, assetKind, formatDuration } from './shared'
import { errorReason, toastError } from '@/lib/toast'
import type { AssetPanelPending } from '@separecms/studio'
import { formatBytes } from '@/lib/format'
import { SaveBar } from '@/components/app/SaveBar'
import { TimeAgo } from '@/components/app/TimeAgo'

// ------------------------------------------------------------------------------------------------ facts

type Row = [string, ReactNode]

/** The file's facts: kind, type, size, dimensions, duration, pages, colour, EXIF, uploader, dates, ids. */
export function AssetFacts({ detail }: { detail: AssetDetail }) {
  const a = detail.asset
  const m = a.metadata ?? {}
  const kind = assetKind(a)
  const KindIcon = KIND_ICONS[kind]
  const ex = detail.exif
  const rows: Row[] = [
    ['Kind', <span className="inline-flex items-center gap-1.5"><KindIcon className="size-3.5 text-muted-foreground" />{KIND_LABELS[kind]}</span>],
    ['Type', <span className="font-mono text-xs">{a.mimeType}</span>],
    ['Size', <span title={`${a.size.toLocaleString()} bytes`}>{formatBytes(a.size)}</span>],
  ]
  if (m.dimensions) rows.push(['Dimensions', `${m.dimensions.width} × ${m.dimensions.height} px`])
  if (m.duration) rows.push(['Duration', formatDuration(m.duration)])
  if (typeof (m as { codec?: unknown }).codec === 'string') rows.push(['Codec', String((m as { codec: string }).codec).toUpperCase()]) // audio-field: audio and video codecs
  if (m.pages) rows.push(['Pages', String(m.pages)])
  if (m.frames && m.frames > 1) rows.push(['Animated', `${m.frames} frames${m.animationDuration ? `, ${m.animationDuration.toLocaleString('en', { maximumFractionDigits: 2 })} s` : ''}`])
  const dominant = m.palette?.dominant
  if (dominant) rows.push(['Colour', <span className="inline-flex items-center gap-2"><span className="size-3.5 rounded border shadow-xs" style={{ background: dominant.background }} /><span className="font-mono text-xs">{dominant.background}</span></span>])
  if (m.hasAlpha && kind === 'image') rows.push(['Transparency', 'Yes'])
  if (m.pdf?.title) rows.push(['PDF title', m.pdf.title])
  if (m.pdf?.author) rows.push(['Author', m.pdf.author])
  if (m.pdf?.producer) rows.push(['Producer', m.pdf.producer])
  if (m.pdf?.version) rows.push(['PDF version', m.pdf.version])
  if (ex?.make || ex?.model) rows.push(['Camera', [ex.make, ex.model].filter(Boolean).join(' ')])
  if (ex?.lens) rows.push(['Lens', ex.lens])
  const exposure = [ex?.exposureTime, ex?.fNumber && `ƒ/${ex.fNumber}`, ex?.iso && `ISO ${ex.iso}`, ex?.focalLength && `${ex.focalLength} mm`].filter(Boolean).join(' · ')
  if (exposure) rows.push(['Exposure', exposure])
  if (ex?.takenAt) rows.push(['Taken', fullDate(ex.takenAt)])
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
    <div className="@container space-y-3">
      {m.sanitized && (
        <Notice tone="ok" size="sm" icon={ShieldCheck}>
          Made safe on upload: removed {[...m.sanitized.removedElements.map((e) => `<${e}>`), ...m.sanitized.removedAttributes].slice(0, 6).join(', ') || 'nothing visible'}{m.sanitized.externalReferences ? `, ${m.sanitized.externalReferences} external reference(s)` : ''}.
        </Notice>
      )}
      {/* Two columns of label and value from a 32 rem wide area (the page's main column), one in a narrow panel. */}
      <dl className="grid gap-x-8 gap-y-2 text-sm @lg:grid-cols-2" data-testid="asset-facts">
        {rows.map(([k, v]) => <div key={k} className="flex min-w-0 gap-3"><dt className="w-24 shrink-0 text-muted-foreground">{k}</dt><dd className="min-w-0 flex-1">{v}</dd></div>)}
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

// ------------------------------------------------------------------------------------------------ the form

/** The editable metadata of a file, as the form holds it. */
export interface MetaForm {
  title: string; altText: string; altTextI18n: Record<string, string>; description: string; tags: string[]
  creditLine: string; sourceName: string; sourceUrl: string; license: string
  /** TES-230: the default focal point and crop (images); null: none. */
  hotspot: Hotspot | null; crop: CropT | null
}
/** The fields an AI action may fill (TES-837): `altText` covers every language, `source` the source name and URL. */
export type MetaField = 'altText' | 'title' | 'description' | 'tags' | 'creditLine' | 'source' | 'license' | 'hotspot'

type WithFocus = LibraryAsset & { hotspot?: Hotspot; crop?: CropT }
export const formOf = (a: LibraryAsset): MetaForm => ({
  title: a.title ?? '', altText: a.altText ?? '', altTextI18n: { ...(a.altTextI18n ?? {}) }, description: a.description ?? '', tags: a.tags ?? [],
  creditLine: a.creditLine ?? '', sourceName: a.source?.name ?? '', sourceUrl: a.source?.url ?? '', license: a.license ?? '',
  hotspot: (a as WithFocus).hotspot ?? null, crop: (a as WithFocus).crop ?? null,
})
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const noPending = () => {}

export interface AssetMetadataValue {
  asset: LibraryAsset
  form: MetaForm
  set: <K extends keyof MetaForm>(k: K, v: MetaForm[K]) => void
  /** Put values into the form (an accepted AI suggestion); Save writes them. */
  apply: (values: Partial<MetaForm>) => void
  readOnly: boolean
  /** The form or a plugin side section has unsaved changes. */
  dirty: boolean
  saving: boolean
  /** TES-837: the `setPending` of a plugin side section (stable per section; a no-op while read-only). */
  pendingFor: (key: string, title: string) => (pending: AssetPanelPending | null) => void
  save: () => Promise<void>
  reset: () => void
  /** The file changed elsewhere while this form has unsaved edits. */
  changedElsewhere: boolean
  loadLatest: () => void
  /** Images and vectors have alt text. */
  visual: boolean
  /** Raster images have a focal point. */
  focal: boolean
  defaultLocale: { id: string; title: string }
  otherLocales: { id: string; title: string }[]
}
const Ctx = createContext<AssetMetadataValue | null>(null)
export const useAssetMetadata = () => useContext(Ctx)

/** TES-837: what a field's label row shows after its label (the AI ✨ menu of the field). Set by the detail's AI layer. */
export type FieldActions = (field: MetaField, locale?: string) => ReactNode
const FieldActionsCtx = createContext<FieldActions>(() => null)
export const FieldActionsProvider = FieldActionsCtx.Provider

export function AssetMetadataProvider({ asset, readOnly, children }: { asset: LibraryAsset; readOnly: boolean; children: ReactNode }) {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const initial = useMemo(() => formOf(asset), [asset])
  // OO: `base` is the version the form was loaded from.
  const [base, setBase] = useState(initial)
  const [form, setForm] = useState(initial)
  const [saving, setSaving] = useState(false)
  // TES-837: plugin side sections' unsaved changes, by section key.
  const [sections, setSections] = useState<Record<string, { title: string; pending: AssetPanelPending }>>({})
  const setters = useRef(new Map<string, (pending: AssetPanelPending | null) => void>())
  const formDirty = !same(form, base)
  const dirty = formDirty || Object.keys(sections).length > 0
  const changedElsewhere = !same(initial, base)
  useEffect(() => {
    if (changedElsewhere && !formDirty) { setBase(initial); setForm(initial) }
  }, [changedElsewhere, formDirty, initial])
  const pendingFor = useCallback((key: string, title: string) => {
    let set = setters.current.get(key)
    if (!set) {
      set = (pending) => setSections((cur) => {
        if (pending) return { ...cur, [key]: { title, pending } }
        if (!(key in cur)) return cur
        const { [key]: _drop, ...rest } = cur
        return rest
      })
      setters.current.set(key, set)
    }
    return readOnly ? noPending : set
  }, [readOnly])
  const kind = assetKind(asset)
  const visual = kind === 'image' || kind === 'vector'
  const focal = kind === 'image' && asset.extension !== 'svg'
  const def = p.locales.find((l) => l.id === p.defaultLocale) ?? { id: p.defaultLocale, title: p.defaultLocale }
  const otherLocales = p.locales.filter((l) => l.id !== p.defaultLocale)
  /** The form's own fields (only those edited here). */
  const saveForm = async () => {
    // OO: only the fields edited here, so a change made elsewhere to another field is not overwritten.
    const changed = (k: keyof MetaForm) => !same(form[k], base[k])
    const patch: Record<string, unknown> = {}
    for (const k of ['title', 'description', 'tags', 'creditLine', 'license'] as const) if (changed(k)) patch[k] = form[k]
    if (changed('sourceName') || changed('sourceUrl')) patch.source = form.sourceName || form.sourceUrl ? { ...(asset.source ?? {}), name: form.sourceName, url: form.sourceUrl } : null // keeps id, prompt and model
    if (visual && changed('altText')) patch.altText = form.altText
    if (visual && otherLocales.length && changed('altTextI18n')) {
      const mine = Object.entries(form.altTextI18n).filter(([l, t]) => (base.altTextI18n[l] ?? '') !== t)
      patch.altTextI18n = { ...(asset.altTextI18n ?? {}), ...Object.fromEntries(mine) } // per language
    }
    if (focal && (changed('hotspot') || changed('crop'))) { patch.hotspot = form.hotspot; patch.crop = form.hotspot ? form.crop : null }
    const r = await mediaApi(p.papi.base, p.ds).update(asset._id, patch)
    const saved = r?.asset ? formOf(r.asset) : form
    setBase(saved); setForm(saved) // the server's normalized values (trimmed, tags merged)
  }
  // One Save: the form first (a failure stops there), then each plugin section's changes in turn.
  const save = async () => {
    setSaving(true)
    try {
      if (formDirty) await saveForm()
    } catch (e) { toastError(e); setSaving(false); return }
    let failed = 0
    for (const [key, s] of Object.entries(sections)) {
      try {
        await s.pending.save()
        setSections((cur) => { if (cur[key]?.pending !== s.pending) return cur; const { [key]: _drop, ...rest } = cur; return rest }) // newer changes stay pending
      } catch (e) { failed++; toast.error(`“${s.title}” was not saved`, { description: errorReason(e) }) }
    }
    if (!failed) toast.success('File details saved')
    invalidate() // OO: also the image fields showing this file (their queries live under qk.assets)
    setSaving(false)
  }
  const value: AssetMetadataValue = {
    asset, form, readOnly, dirty, saving, save, changedElsewhere, visual, focal, defaultLocale: def, otherLocales, pendingFor,
    set: (k, v) => setForm((f) => ({ ...f, [k]: v })),
    apply: (values) => setForm((f) => ({ ...f, ...values, ...(values.altTextI18n ? { altTextI18n: { ...f.altTextI18n, ...values.altTextI18n } } : {}) })),
    reset: () => {
      setForm(base)
      for (const s of Object.values(sections)) { try { s.pending.reset() } catch { /* a plugin's reset failed: its changes are dropped anyway */ } }
      setSections({})
    },
    loadLatest: () => { setBase(initial); setForm(initial) },
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

function useMeta(): AssetMetadataValue {
  const m = useContext(Ctx)
  if (!m) throw new Error('A metadata group outside AssetMetadataProvider')
  return m
}

/** A label row: the label, then the field's actions (AI). */
function FieldLabel({ htmlFor, field, locale, children }: { htmlFor?: string; field: MetaField; locale?: string; children: ReactNode }) {
  const actions = useContext(FieldActionsCtx)
  return <div className="flex min-h-6 items-center gap-1"><Label htmlFor={htmlFor}>{children}</Label>{actions(field, locale)}</div>
}

/**
 * Alt text in the default language and every other one (images and vectors). The section is titled "Alt text": with
 * several languages each one is a row (its code, its ✨ menu, the text); with one language, one text area.
 */
export function AltTextFields() {
  const m = useMeta()
  const dis = m.readOnly || m.saving
  const actions = useContext(FieldActionsCtx)
  const multi = m.otherLocales.length > 0
  // The language and its ✨ on a line above the text, which gets the panel's full width (as Title and Description do).
  const row = (l: { id: string; title: string }, def: boolean) => (
    <div key={l.id} className="space-y-1">
      <div className="flex items-center gap-1">
        <label htmlFor={def ? 'asset-alt' : `asset-alt-${l.id}`} className="flex items-center gap-1.5 text-xs font-medium" title={def ? `${l.title} (default language)` : l.title}>
          {l.title}<span className="font-mono font-normal text-muted-foreground uppercase">{l.id}</span>{def && <span className="font-normal text-muted-foreground">default</span>}
        </label>
        {actions('altText', l.id)}
      </div>
      {/* Grows with its text, so a long translation is not cut off. */}
      <Textarea id={def ? 'asset-alt' : `asset-alt-${l.id}`} rows={def ? 2 : 1} className="min-h-9" aria-label={`Alt text (${l.title})`} disabled={dis}
        value={def ? m.form.altText : m.form.altTextI18n[l.id] ?? ''}
        placeholder={def ? 'Describe the image for people who cannot see it' : m.form.altText ? `${l.title} (empty: uses the fallback)` : l.title}
        title={!def && m.form.altText ? 'Empty: this language uses its fallback language, then the default alt text' : undefined}
        onChange={(e) => (def ? m.set('altText', e.target.value) : m.set('altTextI18n', { ...m.form.altTextI18n, [l.id]: e.target.value }))} />
    </div>
  )
  return (
    <div className="space-y-2.5" data-testid="asset-alt-fields">
      {multi ? <>{row(m.defaultLocale, true)}{m.otherLocales.map((l) => row(l, false))}</> : (
        <div className="flex items-start gap-1">
          <Textarea id="asset-alt" rows={2} aria-label="Alt text" value={m.form.altText} disabled={dis} onChange={(e) => m.set('altText', e.target.value)} placeholder="Describe the image for people who cannot see it" />
          <span className="pt-1.5">{actions('altText', m.defaultLocale.id)}</span>
        </div>
      )}
      {!m.form.altText && !m.readOnly
        ? <p className="text-xs text-amber-700 dark:text-amber-400" data-testid="asset-alt-missing">Missing alt text: image fields without their own alt text have none.</p>
        : <p className="text-xs text-muted-foreground">Used by every image field that leaves its alt text empty; a field's own alt text overrides it.</p>}
    </div>
  )
}

/** Title, description and tags. */
export function IdentityFields() {
  const m = useMeta()
  const dis = m.readOnly || m.saving
  return (
    <div className="space-y-3">
      <div className="space-y-1.5"><FieldLabel htmlFor="asset-title" field="title">Title</FieldLabel><Input id="asset-title" value={m.form.title} disabled={dis} onChange={(e) => m.set('title', e.target.value)} placeholder={m.asset.originalFilename ?? ''} /></div>
      <div className="space-y-1.5"><FieldLabel htmlFor="asset-desc" field="description">Description</FieldLabel><Textarea id="asset-desc" rows={2} value={m.form.description} disabled={dis} onChange={(e) => m.set('description', e.target.value)} /></div>
      <div className="space-y-1.5"><FieldLabel htmlFor="asset-tags" field="tags">Tags</FieldLabel><TagInput id="asset-tags" value={m.form.tags} disabled={dis} onChange={(tags) => m.set('tags', tags)} /><SuggestedTags /></div>
    </div>
  )
}

/** TES-549: tags AI suggested for a new upload (settings.media.aiTags): add them to the form, or dismiss them. */
function SuggestedTags() {
  const m = useMeta()
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const [busy, setBusy] = useState(false)
  const has = new Set(m.form.tags.map((t) => t.toLowerCase()))
  const tags = (m.asset.suggestedTags ?? []).filter((t) => !has.has(t.toLowerCase()))
  if (!tags.length || m.readOnly) return null
  const dis = m.saving || busy
  const dismiss = async () => {
    setBusy(true)
    try { await mediaApi(p.papi.base, p.ds).dismissTags(m.asset._id, tags); invalidate() } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <div className="space-y-1.5 pt-1" data-testid="asset-suggested-tags">
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        <span className="mr-auto">Suggested by AI</span>
        {tags.length > 1 && <Button type="button" size="xs" variant="ghost" disabled={dis} onClick={() => m.set('tags', [...m.form.tags, ...tags])}>Add all</Button>}
        <Button type="button" size="xs" variant="ghost" disabled={dis} onClick={() => void dismiss()}>Dismiss</Button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {tags.map((t) => <Button key={t} type="button" size="xs" variant="outline" disabled={dis} aria-label={`Add tag ${t}`} onClick={() => m.set('tags', [...m.form.tags, t])}><Plus />{t}</Button>)}
      </div>
    </div>
  )
}

/** Credit, source (name and URL) and licence. */
export function RightsFields() {
  const m = useMeta()
  const dis = m.readOnly || m.saving
  return (
    <div className="space-y-3">
      <div className="space-y-1.5"><FieldLabel htmlFor="asset-credit" field="creditLine">Credit</FieldLabel><Input id="asset-credit" value={m.form.creditLine} disabled={dis} onChange={(e) => m.set('creditLine', e.target.value)} placeholder="Photo: Jane Doe / Agency" /></div>
      <div className="grid gap-3 @sm:grid-cols-2">
        <div className="space-y-1.5"><FieldLabel htmlFor="asset-source" field="source">Source</FieldLabel><Input id="asset-source" value={m.form.sourceName} disabled={dis} onChange={(e) => m.set('sourceName', e.target.value)} placeholder="Unsplash" /></div>
        <div className="space-y-1.5"><Label htmlFor="asset-source-url" className="flex min-h-6 items-center">Source URL</Label><Input id="asset-source-url" type="url" value={m.form.sourceUrl} disabled={dis} onChange={(e) => m.set('sourceUrl', e.target.value)} placeholder="https://…" /></div>
      </div>
      <div className="space-y-1.5"><FieldLabel htmlFor="asset-license" field="license">Licence</FieldLabel><Input id="asset-license" value={m.form.license} disabled={dis} onChange={(e) => m.set('license', e.target.value)} placeholder="CC BY 4.0, editorial use only…" /></div>
    </div>
  )
}

export const hotspotText = (h: Hotspot | null | undefined) => (h ? `Focal point ${Math.round(h.x * 100)}% × ${Math.round(h.y * 100)}%` : 'Centre (no focal point)')

/** TES-230: the image's default focal point and crop, used by image fields that set neither (part of the form). */
export function FocalPointFields() {
  const m = useMeta()
  const actions = useContext(FieldActionsCtx)
  const [open, setOpen] = useState(false)
  const { hotspot, crop } = m.form
  const cropped = !!crop && crop.top + crop.bottom + crop.left + crop.right > 0
  return (
    <div className="space-y-2" data-testid="asset-hotspot">
      <div className="flex items-center gap-3">
        <img src={imageVariant(m.asset.url, `w=160&h=96&fit=crop&auto=format${hotspot ? `&crop=focalpoint&fp-x=${hotspot.x}&fp-y=${hotspot.y}` : ''}`)} alt="" className="h-12 w-20 shrink-0 rounded border bg-muted object-cover" />
        <p className="min-w-0 flex-1 text-sm" data-testid="asset-hotspot-summary">{hotspotText(hotspot)}{cropped ? ' · cropped' : ''}</p>
        {actions('hotspot')}
        {!m.readOnly && <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)} disabled={m.saving}><Crop />{hotspot || cropped ? 'Edit' : 'Set'}</Button>}
      </div>
      <p className="text-xs text-muted-foreground">Used wherever this image appears without its own focal point.</p>
      {open && <HotspotDialog url={m.asset.url} value={{ hotspot: hotspot ?? undefined, crop: crop ?? undefined }} onClose={() => setOpen(false)} title="Default focal point & crop"
        description="Documents that set no focal point of their own use these values when the image is cropped for different layouts. Save the file's details to keep them."
        onSave={(v) => { m.apply({ hotspot: v.hotspot, crop: v.crop ?? null }); setOpen(false) }}
        onClear={hotspot || cropped ? () => { m.apply({ hotspot: null, crop: null }); setOpen(false) } : undefined} clearLabel="Remove default" />}
    </div>
  )
}

/** Unsaved edits while the file changed elsewhere. */
export function ChangedElsewhereNote() {
  const m = useMeta()
  if (!m.changedElsewhere || !m.dirty) return null
  return (
    <Notice size="sm" data-testid="asset-changed-elsewhere" actions={<Button type="button" size="sm" variant="outline" onClick={m.loadLatest}>Discard mine and load</Button>}>
      This file was changed elsewhere. Your unsaved edits are kept; saving them replaces the fields you changed.
    </Notice>
  )
}

/** The one Save of the file's details (⌘S, the unsaved-changes guard). */
export function MetadataSaveBar({ className }: { className?: string }) {
  const m = useMeta()
  if (m.readOnly) return null
  return <SaveBar dirty={m.dirty} saving={m.saving} onSave={() => void m.save()} onReset={m.reset} label="Save changes" testId="asset-save-bar" saveTestId="asset-save" className={className} />
}
