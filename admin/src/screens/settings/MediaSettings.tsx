// QQ: Settings › Media, the one place for media settings (settings.media; src/media/settings.ts): image optimization
// (delivery and upload), photo metadata and credit, upload limits, the alt text policy and inline PDFs; (TES-543) image presets.
// TES-961: the switches are in view, the numbers under Advanced; embeds and maps are the second tab (settings/media/embeds).
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import type { MediaSettings as Media } from '@/lib/types'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ReadOnlyNotice, SettingRow, SettingsHeader } from './shared'
import { toastError } from '@/lib/toast'
import { MapSettingsSection } from './MapSettings' // TES-517 (A3): Maps is a part of Media
import { SocialEmbedSettings } from './SocialEmbedSettings' // TES-388
import { ImagePresetsSettings } from './ImagePresets' // TES-543
import { SaveBar } from '@/components/app/SaveBar'
import { Advanced } from '@/components/app/Advanced'
import { changedValues } from '@/lib/changed-values'

/** Defaults (keep in sync with src/media/settings.ts). */
const DEFAULTS = { deliveryMax: 2560, quality: 80, uploadMax: 4096, warmMax: 3840, aiTagMax: 8, aiTagsPerDay: 200 }

/** TES-982: the state a new file starts with. A private folder keeps its files private with either. */
const NEW_FILES = {
  public: { label: 'Public', note: 'Everyone with the address opens them, and public queries list them. An upload can still be private.' },
  private: { label: 'Private', note: 'Only members and tokens with the grant open them, until someone who may publish makes them public.' },
} as const
const METADATA = {
  strip: { label: 'Remove all', note: 'GPS location, camera serial numbers, names and editing history are removed. Orientation and colour profiles stay.' },
  keepCredit: { label: 'Keep credit and copyright', note: 'The creator and copyright tags stay in the file; location, serial numbers and the rest are removed.' },
  keep: { label: 'Keep everything', note: 'Files are stored byte for byte, including the GPS location of photos.' },
} as const
const AI_TAGS = {
  off: { label: 'Off', note: 'New images are not sent to AI. Editors can still ask for tags on an image.' },
  suggest: { label: 'Suggest', note: 'The tags wait on the image until an editor adds or dismisses them.' },
  apply: { label: 'Add at once', note: 'The tags are added to the image without a review.' },
} as const
const ALT = {
  optional: { label: 'Optional', note: 'Images without alt text are not flagged.' },
  warn: { label: 'Warn', note: 'Documents show a warning for images without alt text; publishing still works.' },
  required: { label: 'Required to publish', note: 'A document with an image without alt text (on the field or from the asset, in the document\'s language) cannot be published.' },
} as const

function formOf(m: Media | undefined) {
  return {
    optimize: m?.delivery?.optimize !== false, deliveryMax: String(m?.delivery?.maxDimension ?? DEFAULTS.deliveryMax), quality: String(m?.delivery?.quality ?? DEFAULTS.quality),
    resize: m?.upload?.resize !== false, uploadMax: String(m?.upload?.maxDimension ?? DEFAULTS.uploadMax),
    warm: m?.warm?.enabled !== false, warmMax: String(m?.warm?.maxWidth ?? DEFAULTS.warmMax), // TES-707
    warmQualities: (m?.warm?.qualities ?? []).join(', '), warmShapes: (m?.warm?.aspectRatios ?? []).join(', '),
    newFiles: (m?.newFiles ?? 'public') as keyof typeof NEW_FILES,
    metadata: (m?.metadata ?? 'strip') as keyof typeof METADATA, creditFromMetadata: m?.creditFromMetadata !== false,
    maxImageMb: m?.maxImageMb ? String(m.maxImageMb) : '', maxFileMb: m?.maxFileMb ? String(m.maxFileMb) : '',
    altText: (m?.altText ?? 'warn') as keyof typeof ALT, inlinePdf: !!m?.inlinePdf,
    aiTags: (m?.aiTags?.onUpload ?? 'off') as keyof typeof AI_TAGS, aiTagMax: String(m?.aiTags?.max ?? DEFAULTS.aiTagMax), aiTagsPerDay: String(m?.aiTags?.perDay ?? DEFAULTS.aiTagsPerDay),
  }
}
type Form = ReturnType<typeof formOf>
const int = (s: string, fallback: number) => { const n = Math.round(Number(s)); return Number.isFinite(n) && s.trim() !== '' ? n : fallback }
/** "90, 60" → ["90", "60"] (the server validates the values and says what is wrong). */
const list = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean)

/** The form as settings.media. */
function toSettings(f: Form): Record<string, unknown> {
  return {
    delivery: { optimize: f.optimize, maxDimension: int(f.deliveryMax, DEFAULTS.deliveryMax), quality: int(f.quality, DEFAULTS.quality) },
    upload: { resize: f.resize, maxDimension: int(f.uploadMax, DEFAULTS.uploadMax) },
    warm: { enabled: f.warm, maxWidth: int(f.warmMax, DEFAULTS.warmMax), // Empty lists clear the setting (null), so the stored value stays the plain default.
      qualities: list(f.warmQualities).length ? list(f.warmQualities).map(Number) : null, aspectRatios: list(f.warmShapes).length ? list(f.warmShapes) : null },
    newFiles: f.newFiles, metadata: f.metadata, creditFromMetadata: f.creditFromMetadata, altText: f.altText, inlinePdf: f.inlinePdf,
    aiTags: { onUpload: f.aiTags, max: int(f.aiTagMax, DEFAULTS.aiTagMax), perDay: int(f.aiTagsPerDay, DEFAULTS.aiTagsPerDay) },
    // An empty limit clears the project's own limit (the server limit applies).
    maxImageMb: f.maxImageMb.trim() ? int(f.maxImageMb, 0) : null, maxFileMb: f.maxFileMb.trim() ? int(f.maxFileMb, 0) : null,
  }
}
/** The values under Advanced; `ai`: the two of the AI tags, which have no effect while the AI module is off. */
const ADVANCED = ['deliveryMax', 'quality', 'uploadMax', 'warmMax', 'warmQualities', 'warmShapes', 'maxImageMb', 'maxFileMb', 'inlinePdf'] as const
const usesAdvanced = (f: Form, ai: boolean) => { const d = formOf(undefined); return [...ADVANCED, ...(ai ? ['aiTagMax', 'aiTagsPerDay'] as const : [])].some((k) => f[k] !== d[k]) }

export function MediaSettingsPage() {
  const p = useProject()
  const qc = useQueryClient()
  const media = p.project.settings.media
  const [f, setF] = useState<Form>(() => formOf(media))
  const [saving, setSaving] = useState(false)
  useEffect(() => setF(formOf(media)), [p.project])
  const ro = !p.can('admin') || !!p.project.archivedAt
  const dirty = JSON.stringify(f) !== JSON.stringify(formOf(media))
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }))
  const limits = p.mediaLimits
  const ai = p.moduleOn('ai') || f.aiTags !== 'off'
  const save = async () => {
    setSaving(true)
    try {
      await p.papi.patchProject({ settings: { media: changedValues(toSettings(f), toSettings(formOf(media))) } })
      await qc.invalidateQueries({ queryKey: qk.project(p.pid) })
      toast.success('Media settings saved')
    } catch (e) { toastError(e) } finally { setSaving(false) }
  }
  const num = (id: string, label: string, k: 'deliveryMax' | 'quality' | 'uploadMax' | 'warmMax' | 'aiTagMax' | 'aiTagsPerDay' | 'maxImageMb' | 'maxFileMb', opts: { min: number; max: number; unit?: string; placeholder?: string; disabled?: boolean; note?: string }) => (
    <label htmlFor={id} className="min-w-0 space-y-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <div className="flex items-center gap-2">
        <Input id={id} type="number" inputMode="numeric" min={opts.min} max={opts.max} value={f[k]} placeholder={opts.placeholder} disabled={opts.disabled}
          onChange={(e) => set(k, e.target.value)} className="min-w-0" />
        {opts.unit && <span className="shrink-0 text-muted-foreground">{opts.unit}</span>}
      </div>
      {opts.note && <span className="block text-xs text-muted-foreground">{opts.note}</span>}
    </label>
  )

  return (
    <div className="space-y-10">
    <form onSubmit={(e) => { e.preventDefault(); save() }} className="space-y-6" data-testid="media-settings">
      <SettingsHeader title="Media" description="How uploaded images and files are stored and delivered. The defaults suit most sites, also without a CDN." />
      <ReadOnlyNotice />
      <section aria-labelledby="media-optimization" className="space-y-1">
        <h2 id="media-optimization" className="text-base font-medium">Image optimization</h2>
        <fieldset disabled={ro} className="divide-y">
          <SettingRow label="Optimize images for websites" htmlFor="m-optimize"
            description={<>A plain image URL serves a smaller AVIF or WebP version, at most {f.deliveryMax || DEFAULTS.deliveryMax} px long and never enlarged. URLs with size or format parameters work as before; add <code className="text-xs">?original=1</code> for the uploaded file.</>}>
            <Switch id="m-optimize" checked={f.optimize} onCheckedChange={(v) => set('optimize', v)} aria-label="Optimize images for websites" />
          </SettingRow>
          <SettingRow label="Resize large uploads" htmlFor="m-resize"
            description={`Images with a side over ${f.uploadMax || DEFAULTS.uploadMax} px are stored downscaled in their own format (JPEG and WebP at high quality, PNG lossless). Smaller images are stored untouched; animated GIFs and SVGs never change.`}>
            <Switch id="m-resize" checked={f.resize} onCheckedChange={(v) => set('resize', v)} aria-label="Resize large uploads" />
          </SettingRow>
          <SettingRow label="Make sizes before the first visitor" htmlFor="m-warm"
            description="When an image is uploaded, a page that uses it is published, or content is imported, restored or promoted, the server makes the sizes websites ask for (AVIF and WebP) in the background, behind visitors. Pages then never wait for a new size.">
            <Switch id="m-warm" checked={f.warm} onCheckedChange={(v) => set('warm', v)} aria-label="Make sizes before the first visitor" />
          </SettingRow>
        </fieldset>
      </section>
      <section aria-labelledby="media-metadata" className="space-y-1">
        <h2 id="media-metadata" className="text-base font-medium">Uploads</h2>
        <fieldset disabled={ro} className="divide-y">
          <SettingRow label="New files are" htmlFor="m-new-files" description="What an upload starts as. Files already in the library keep their state.">
            <div className="space-y-2">
              <Select value={f.newFiles} onValueChange={(v) => set('newFiles', v as Form['newFiles'])} disabled={ro}>
                <SelectTrigger id="m-new-files" className="w-full sm:w-72" aria-label="New files are"><SelectValue /></SelectTrigger>
                <SelectContent>{(Object.keys(NEW_FILES) as Form['newFiles'][]).map((k) => <SelectItem key={k} value={k}>{NEW_FILES[k].label}</SelectItem>)}</SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{NEW_FILES[f.newFiles].note}</p>
            </div>
          </SettingRow>
          <SettingRow label="Photo metadata" htmlFor="m-metadata"
            description="Whoever opens a file gets its metadata, so with a public file the GPS location of a photo would be public too.">
            <div className="space-y-2">
              <Select value={f.metadata} onValueChange={(v) => set('metadata', v as Form['metadata'])} disabled={ro}>
                <SelectTrigger id="m-metadata" className="w-full sm:w-72" aria-label="Photo metadata"><SelectValue /></SelectTrigger>
                <SelectContent>{(Object.keys(METADATA) as Form['metadata'][]).map((k) => <SelectItem key={k} value={k}>{METADATA[k].label}</SelectItem>)}</SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{METADATA[f.metadata].note}</p>
            </div>
          </SettingRow>
          <SettingRow label="Fill credit from the file" htmlFor="m-credit"
            description="Pre-fill an image's credit line, license and description from its creator, copyright and caption tags when they are empty. Alt text is never taken from the file.">
            <Switch id="m-credit" checked={f.creditFromMetadata} onCheckedChange={(v) => set('creditFromMetadata', v)} aria-label="Fill credit from the file" />
          </SettingRow>
          <SettingRow label="Alt text" htmlFor="m-alt" description="Alt text describes an image for people who cannot see it and for search engines.">
            <div className="space-y-2">
              <Select value={f.altText} onValueChange={(v) => set('altText', v as Form['altText'])} disabled={ro}>
                <SelectTrigger id="m-alt" className="w-full sm:w-72" aria-label="Alt text policy"><SelectValue /></SelectTrigger>
                <SelectContent>{(Object.keys(ALT) as Form['altText'][]).map((k) => <SelectItem key={k} value={k}>{ALT[k].label}</SelectItem>)}</SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{ALT[f.altText].note}</p>
            </div>
          </SettingRow>
          {ai && (
            <SettingRow label="AI tags for new images" htmlFor="m-ai-tags" description="AI names what each new image shows, in the project's default language, so editors find it. It runs in the background as the person who uploaded, within the project's AI budget. People are never identified.">
                <div className="space-y-2">
                  <Select value={f.aiTags} onValueChange={(v) => set('aiTags', v as Form['aiTags'])} disabled={ro}>
                    <SelectTrigger data-testid="media-ai-tags" id="m-ai-tags" className="w-full sm:w-72" aria-label="AI tags for new images"><SelectValue /></SelectTrigger>
                    <SelectContent>{(Object.keys(AI_TAGS) as Form['aiTags'][]).map((k) => <SelectItem key={k} value={k}>{AI_TAGS[k].label}</SelectItem>)}</SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">{AI_TAGS[f.aiTags].note}</p>
                </div>
            </SettingRow>
          )}
        </fieldset>
      </section>
      <Advanced testId="media-advanced" hint="Sizes, qualities, limits and PDFs" inUse={usesAdvanced(formOf(media), ai)}>
        <fieldset disabled={ro} className="-my-4 divide-y">
          <SettingRow label="Optimized images" description="The size and the quality a plain image URL is served at.">
            <div className="grid gap-3 sm:grid-cols-2">
              {num('m-delivery-max', 'Longest side', 'deliveryMax', { min: 256, max: 8192, unit: 'px', disabled: !f.optimize, note: 'Default 2560' })}
              {num('m-quality', 'Quality', 'quality', { min: 1, max: 100, disabled: !f.optimize, note: '1–100, default 80' })}
            </div>
          </SettingRow>
          <SettingRow label="Resized uploads" description="Larger images are stored downscaled to this.">
            <div className="grid gap-3 sm:grid-cols-2">
              {num('m-upload-max', 'Longest side of an upload', 'uploadMax', { min: 1024, max: 10000, unit: 'px', disabled: !f.resize, note: 'Default 4096' })}
            </div>
          </SettingRow>
          <SettingRow label="Sizes made ahead" description="What the server makes of an image before the first visitor asks.">
            <div className="grid gap-3 sm:grid-cols-2">
              {num('m-warm-max', 'Widest size', 'warmMax', { min: 256, max: 5000, unit: 'px', disabled: !f.warm, note: 'Default 3840' })}
              <label htmlFor="m-warm-qualities" className="min-w-0 space-y-1.5 text-sm">
                <span className="text-muted-foreground">Other qualities</span>
                <Input id="m-warm-qualities" value={f.warmQualities} placeholder="90" disabled={!f.warm} onChange={(e) => set('warmQualities', e.target.value)} className="min-w-0" />
                <span className="block text-xs text-muted-foreground">Besides 75, the values your site asks for, such as Next.js images.qualities. Up to 4.</span>
              </label>
              <label htmlFor="m-warm-shapes" className="min-w-0 space-y-1.5 text-sm">
                <span className="text-muted-foreground">Cropped shapes</span>
                <Input id="m-warm-shapes" value={f.warmShapes} placeholder="16:9, 3:2" disabled={!f.warm} onChange={(e) => set('warmShapes', e.target.value)} className="min-w-0" />
                <span className="block text-xs text-muted-foreground">Aspect ratios your site crops to with width, height and fit crop. Each one adds a set of sizes to every image. Up to 4.</span>
              </label>
            </div>
          </SettingRow>
          {ai && (
            <SettingRow label="AI tags" description="How many tags an image gets, and how many new images a day are sent to AI.">
              <div className="grid gap-3 sm:grid-cols-2">
                {num('m-ai-tag-max', 'Tags per image', 'aiTagMax', { min: 1, max: 15, note: 'Also when an editor asks for tags. Default 8' })}
                {num('m-ai-tags-day', 'New images per day', 'aiTagsPerDay', { min: 0, max: 100000, disabled: f.aiTags === 'off', note: 'More wait for the next day. 0: no limit. Default 200' })}
              </div>
            </SettingRow>
          )}
          <SettingRow label="Upload size limits" description="Leave empty to use the server's limit. A project limit can only be lower than the server's.">
            <div className="grid gap-3 sm:grid-cols-2">
              {num('m-max-image', 'Images', 'maxImageMb', { min: 1, max: limits?.maxImageMb ?? 10000, unit: 'MB', placeholder: limits ? String(limits.maxImageMb) : 'Server limit', note: limits ? `Server limit: ${limits.maxImageMb} MB` : undefined })}
              {num('m-max-file', 'Other files', 'maxFileMb', { min: 1, max: limits?.maxFileMb ?? 100000, unit: 'MB', placeholder: limits ? String(limits.maxFileMb) : 'Server limit', note: limits ? `Server limit: ${limits.maxFileMb} MB` : undefined })}
            </div>
          </SettingRow>
          <SettingRow label="Show PDFs in the browser" htmlFor="m-pdf" description="Off (recommended): PDF links from your websites download the file; the Studio always shows a preview. On: PDFs open inline on this server's domain.">
            <Switch id="m-pdf" checked={f.inlinePdf} onCheckedChange={(v) => set('inlinePdf', v)} aria-label="Show PDFs in the browser" />
          </SettingRow>
        </fieldset>
      </Advanced>
      {!ro && <SaveBar dirty={dirty} saving={saving} onReset={() => setF(formOf(media))} label="Save settings" />}
    </form>
    <ImagePresetsSettings />
    </div>
  )
}

/** Settings › Media › Embeds and maps (TES-961): the token of social embeds and the style of map fields. */
export function EmbedsMapsSettings() {
  return (
    <div className="space-y-10">
      <div className="space-y-6">
        <SettingsHeader title="Embeds and maps" description="Social posts in embed fields, and how map fields look in the Studio." />
        <ReadOnlyNotice />
      </div>
      <SocialEmbedSettings />
      <MapSettingsSection />
    </div>
  )
}
