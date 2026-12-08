// WS-P: the URLs tab: optimized (QQ), original and download URLs, a transform builder for raster images (size, fit, format,
// quality) with presets, (TES-543) the project's named presets, and ready snippets (Markdown, HTML, field value JSON).
import { useState } from 'react'
import { Check, Copy, ExternalLink } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { copy } from '@/components/app/common'
import type { AssetDetail } from './api'
import { assetKind, isAnimatedAsset } from './shared'
import { withQuery } from '@/lib/schema'
import { useProject } from '@/lib/project'

function UrlRow({ label, url, testId }: { label: string; url: string; testId?: string }) {
  const [done, setDone] = useState(false)
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <div className="flex gap-1.5">
        <Input readOnly value={url} className="h-8 font-mono text-xs" onFocus={(e) => e.currentTarget.select()} aria-label={label} data-testid={testId} />
        <Button type="button" size="icon-sm" variant="outline" aria-label={`Copy ${label}`} onClick={() => { copy(url, `${label} copied`); setDone(true); setTimeout(() => setDone(false), 1200) }}>{done ? <Check /> : <Copy />}</Button>
        <Button type="button" size="icon-sm" variant="ghost" aria-label={`Open ${label}`} asChild><a href={url} target="_blank" rel="noreferrer"><ExternalLink /></a></Button>
      </div>
    </div>
  )
}

const PRESET_LABELS: Record<string, string> = { thumbnail: 'Thumbnail 400²', medium: 'Medium 1200', large: 'Large 2400', social: 'Social 1200×630', webp: 'WebP original' }

export function AssetUrlsTab({ detail }: { detail: AssetDetail }) {
  const presetsOnly = useProject().project.settings.media?.transforms?.mode === 'presets' // TES-543
  const a = detail.asset
  const kind = assetKind(a)
  // Animated images are served as uploaded at every URL (transforms keep one frame), so they get no transform builder.
  const animated = isAnimatedAsset(a)
  const raster = kind === 'image' && !animated
  const dims = a.metadata?.dimensions
  const [w, setW] = useState('1200')
  const [h, setH] = useState('')
  const [fit, setFit] = useState('clip')
  const [fm, setFm] = useState('auto')
  const [q, setQ] = useState('75')
  const qs = new URLSearchParams()
  if (w) qs.set('w', w)
  if (h) qs.set('h', h)
  if (fit !== 'clip' && h && w) qs.set('fit', fit)
  if (fm === 'auto') qs.set('auto', 'format'); else if (fm !== 'original') qs.set('fm', fm)
  if (q && q !== '75' && fm !== 'png') qs.set('q', q)
  const built = withQuery(a.url, qs.toString()) // TES-022: keeps the signature of a private dataset's asset
  const named = detail.urls.namedPresets ?? [] // TES-543: the project's presets (?preset=<name>)
  const alt = a.altText ?? ''
  const name = a.title || a.originalFilename || 'file'
  const snippets: [string, string][] = kind === 'image' || kind === 'vector'
    ? [['Markdown', `![${alt}](${raster ? built : a.url})`], ['HTML', `<img src="${raster ? built : a.url}" alt="${alt.replace(/"/g, '&quot;')}"${dims ? ` width="${dims.width}" height="${dims.height}"` : ''} loading="lazy">`],
        ['Field value', JSON.stringify({ _type: 'image', asset: { _type: 'reference', _ref: a._id } })]]
    : kind === 'video' ? [['HTML', `<video src="${a.url}" controls preload="metadata"${a.metadata?.thumbnail ? ` poster="${a.metadata.thumbnail.url}"` : ''}></video>`], ['Field value', JSON.stringify({ _type: 'file', asset: { _type: 'reference', _ref: a._id } })]]
    : kind === 'audio' ? [['HTML', `<audio src="${a.url}" controls preload="metadata"></audio>`], ['Audio field value', JSON.stringify({ _type: 'audio', asset: { _type: 'reference', _ref: a._id }, mimeType: a.mimeType, ...(typeof a.metadata?.duration === 'number' ? { duration: a.metadata.duration } : {}) })], ['File field value', JSON.stringify({ _type: 'file', asset: { _type: 'reference', _ref: a._id } })]]
    : [['Markdown', `[${name}](${detail.urls.download})`], ['HTML', `<a href="${detail.urls.download}" download>${name}</a>`], ['Field value', JSON.stringify({ _type: 'file', asset: { _type: 'reference', _ref: a._id } })]]
  return (
    <div className="space-y-6">
      <section className="space-y-3">
        {detail.urls.optimized && <UrlRow label="Optimized (what websites get)" url={detail.urls.optimized} testId="asset-url-optimized" />}
        <UrlRow label="Original" url={detail.urls.original} testId="asset-url-original" />
        {detail.urls.download !== detail.urls.original && <UrlRow label="Download" url={detail.urls.download} />}
        {animated && <p className="rounded-md bg-muted/60 px-2.5 py-2 text-xs text-muted-foreground" data-testid="asset-url-animated-note">Animated images are served as uploaded; size parameters do not apply. Only <code>fm=jpg</code> or <code>fm=png</code> gives a still of the first frame, for example as a poster.</p>}
      </section>
      {raster && !!named.length && (
        <section className="space-y-3" data-testid="asset-url-presets">
          <h3 className="text-sm font-medium">Image presets</h3>
          {named.map((k) => <UrlRow key={k} label={`Preset ${k}`} url={detail.urls.presets![k]} />)}
        </section>
      )}
      {raster && (
        <section className="space-y-3 rounded-lg border p-3">
          <h3 className="text-sm font-medium">Transformed URL</h3>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(detail.urls.presets ?? {}).filter(([k]) => !named.includes(k)).map(([k, url]) => (
              <Button key={k} type="button" size="xs" variant="outline" onClick={() => copy(url, `${PRESET_LABELS[k] ?? k} URL copied`)}><Copy />{PRESET_LABELS[k] ?? k}</Button>
            ))}
          </div>
          {/* Two columns in the 420 px side panel (lg and up), so the Fit select is not cut. */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="tf-w" className="text-xs">Width</Label><Input id="tf-w" inputMode="numeric" value={w} onChange={(e) => setW(e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder={dims ? String(dims.width) : 'auto'} className="h-8" /></div>
            <div className="space-y-1.5"><Label htmlFor="tf-h" className="text-xs">Height</Label><Input id="tf-h" inputMode="numeric" value={h} onChange={(e) => setH(e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder="auto" className="h-8" /></div>
            <div className="space-y-1.5">
              <Label className="text-xs">Fit</Label>
              <Select value={fit} onValueChange={setFit} disabled={!w || !h}>
                <SelectTrigger size="sm" className="w-full" aria-label="Fit"><SelectValue /></SelectTrigger>
                <SelectContent>{[['clip', 'Fit inside'], ['max', 'Fit inside, never enlarge'], ['crop', 'Crop to fill'], ['min', 'Crop, never enlarge'], ['fill', 'Pad'], ['fillmax', 'Pad, never enlarge'], ['scale', 'Stretch']].map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5"><Label htmlFor="tf-q" className="text-xs">Quality</Label><Input id="tf-q" inputMode="numeric" value={q} onChange={(e) => setQ(e.target.value.replace(/\D/g, '').slice(0, 3))} className="h-8" disabled={fm === 'png'} /></div>
          </div>
          <ToggleGroup type="single" spacing={2} variant="outline" size="sm" value={fm} onValueChange={(v) => v && setFm(v)} aria-label="Format" className="flex-wrap">
            {[['auto', 'Auto'], ['webp', 'WebP'], ['avif', 'AVIF'], ['jpg', 'JPEG'], ['png', 'PNG'], ['original', 'Original']].map(([v, l]) => <ToggleGroupItem key={v} value={v} className="px-2.5 text-xs">{l}</ToggleGroupItem>)}
          </ToggleGroup>
          <UrlRow label="Transformed" url={built} testId="asset-url-built" />
          {presetsOnly && <p className="text-xs text-muted-foreground" data-testid="asset-url-presets-only">This project serves public images through presets only: websites get <code>403</code> for this URL. Use an image preset there.</p>}
        </section>
      )}
      <section className="space-y-3">
        <h3 className="text-sm font-medium">Snippets</h3>
        {snippets.map(([label, code]) => (
          <div key={label} className="group/snip relative">
            <p className="mb-1 text-xs text-muted-foreground">{label}</p>
            <pre className={cn('overflow-x-auto rounded-md border bg-muted/40 p-2.5 pr-10 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all')}>{code}</pre>
            <Button type="button" size="icon-xs" variant="ghost" className="absolute top-6 right-1.5" aria-label={`Copy ${label}`} onClick={() => copy(code, `${label} copied`)}><Copy /></Button>
          </div>
        ))}
      </section>
    </div>
  )
}
