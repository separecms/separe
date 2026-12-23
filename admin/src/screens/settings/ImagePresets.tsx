// TES-543: Settings › Media › Image presets: named transforms (settings.media.presets) that image URLs ask for with
// ?preset=<name>, and "presets only" for public requests (settings.media.transforms). See src/media/presets.ts.
import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { studioAssetUrl } from '@/lib/schema'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { mediaApi } from '@/components/media/api'
import { SettingRow } from './shared'
import { toastError } from '@/lib/toast'
import { SaveBar } from '@/components/app/SaveBar'
import { Advanced } from '@/components/app/Advanced'

/** next/image's widths, the server's default (keep in sync with DEFAULT_PRESET_WIDTHS in src/media/presets.ts). */
const DEFAULT_WIDTHS = [16, 32, 48, 64, 96, 128, 256, 384, 640, 750, 828, 1080, 1200, 1920, 2048, 3840]
const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/
const EXAMPLES = [
  { name: 'thumb', params: 'w=200&h=200&fit=crop&auto=format' },
  { name: 'card', params: 'w=800&h=450&fit=crop&auto=format' },
  { name: 'hero', params: 'w=1600&h=900&fit=crop&auto=format' },
]

interface Row { key: number; name: string; params: string }
let nextKey = 1
const rowsOf = (presets: Record<string, string> | undefined): Row[] => Object.entries(presets ?? {}).map(([name, params]) => ({ key: nextKey++, name, params }))
const widthsText = (w: number[] | undefined) => (w?.length ? w.join(', ') : '')

export function ImagePresetsSettings() {
  const p = useProject()
  const qc = useQueryClient()
  const media = p.project.settings.media
  const stored = media?.presets ?? {}
  const [rows, setRows] = useState<Row[]>(() => rowsOf(stored))
  const [only, setOnly] = useState(media?.transforms?.mode === 'presets')
  const [widths, setWidths] = useState(widthsText(media?.transforms?.widths))
  const [saving, setSaving] = useState(false)
  const reset = () => { setRows(rowsOf(media?.presets)); setOnly(media?.transforms?.mode === 'presets'); setWidths(widthsText(media?.transforms?.widths)) }
  useEffect(reset, [p.project]) // eslint-disable-line react-hooks/exhaustive-deps
  const ro = !p.can('admin') || !!p.project.archivedAt
  // The newest image of the dataset, for the preview links of saved presets.
  const sample = useQuery({ queryKey: [...qk.assets(p.pid, p.ds), 'preset-sample'], queryFn: () => mediaApi(p.papi.base, p.ds).list({ kind: 'image', pageSize: 1 }), staleTime: 60_000, enabled: p.can('content:read') })
  const sampleUrl = sample.data?.assets[0]?.url

  const problems = useMemo(() => {
    const out = new Map<number, string>()
    const seen = new Set<string>()
    for (const r of rows) {
      const name = r.name.trim()
      if (!NAME.test(name)) out.set(r.key, 'Use a-z, 0-9, - and _ (up to 40 characters), starting with a letter or digit.')
      else if (seen.has(name)) out.set(r.key, `"${name}" is used twice.`)
      else if (!r.params.trim().replace(/^\?/, '')) out.set(r.key, 'Add image parameters, such as w=800&h=450&fit=crop.')
      seen.add(name)
    }
    return out
  }, [rows])
  const parsedWidths = widths.trim() ? widths.split(/[\s,]+/).filter(Boolean).map(Number) : null
  const widthsBad = !!parsedWidths && (!parsedWidths.length || parsedWidths.some((n) => !Number.isInteger(n) || n < 1 || n > 5000))
  const current = JSON.stringify({ rows: rows.map((r) => [r.name.trim(), r.params.trim().replace(/^\?/, '')]), only, widths: parsedWidths })
  const initial = JSON.stringify({ rows: Object.entries(stored), only: media?.transforms?.mode === 'presets', widths: media?.transforms?.widths?.length ? media.transforms.widths : null })
  const dirty = current !== initial

  const save = async () => {
    setSaving(true)
    try {
      const next: Record<string, string | null> = Object.fromEntries(Object.keys(stored).map((k) => [k, null])) // removed presets (settings deep-merge)
      for (const r of rows) next[r.name.trim()] = r.params.trim().replace(/^\?/, '')
      await p.papi.patchProject({ settings: { media: { presets: next, transforms: { mode: only ? 'presets' : 'any', widths: parsedWidths } } } })
      await qc.invalidateQueries({ queryKey: qk.project(p.pid) })
      toast.success('Image presets saved')
    } catch (e) { toastError(e) } finally { setSaving(false) }
  }
  const update = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  const add = (seed?: { name: string; params: string }) => {
    const used = new Set(rows.map((r) => r.name))
    const suggestion = seed ?? EXAMPLES.find((x) => !used.has(x.name)) ?? { name: '', params: '' }
    setRows((rs) => [...rs, { key: nextKey++, ...suggestion }])
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (!problems.size && !widthsBad) save() }} className="space-y-1" aria-labelledby="media-presets" data-testid="image-presets">
      <h2 id="media-presets" className="text-base font-medium">Image presets</h2>
      <fieldset disabled={ro} className="divide-y">
        <SettingRow label="Presets" description={<>Named sizes that image URLs ask for with <code className="text-xs">?preset=card</code>. Change one here and every page that uses it gets the new size. In code: <code className="text-xs">urlFor(image).preset('card')</code>.</>}>
          <div className="space-y-3">
            {rows.length === 0 && (
              <div className="rounded-lg border border-dashed px-4 py-6 text-center" data-testid="image-presets-empty">
                <p className="text-sm font-medium">No presets yet</p>
                <p className="mt-1 text-xs text-muted-foreground">Image URLs use free parameters such as <code>?w=800&amp;fit=crop</code>.</p>
              </div>
            )}
            {rows.map((r, i) => {
              const savedSame = stored[r.name.trim()] !== undefined && stored[r.name.trim()] === r.params.trim().replace(/^\?/, '')
              const err = problems.get(r.key)
              return (
                <div key={r.key} className="space-y-1.5" data-testid="image-preset-row">
                  <div className="grid gap-2 sm:grid-cols-[9rem_minmax(0,1fr)_auto]">
                    <Input value={r.name} onChange={(e) => update(r.key, { name: e.target.value.toLowerCase() })} placeholder="card" aria-label={`Preset ${i + 1} name`} aria-invalid={!!err} className="font-mono text-xs" />
                    <Input value={r.params} onChange={(e) => update(r.key, { params: e.target.value })} placeholder="w=800&h=450&fit=crop&auto=format" aria-label={`Preset ${i + 1} parameters`} aria-invalid={!!err} className="min-w-0 font-mono text-xs" />
                    <div className="flex items-center gap-1">
                      {savedSame && sampleUrl && !ro && (
                        <Button type="button" size="sm" variant="ghost" asChild><a href={`${studioAssetUrl(sampleUrl)}?preset=${encodeURIComponent(r.name.trim())}`} target="_blank" rel="noreferrer"><ExternalLink />Preview</a></Button>
                      )}
                      {!ro && <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove preset ${r.name || i + 1}`} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}><Trash2 /></Button>}
                    </div>
                  </div>
                  {err && <p className="text-xs text-destructive" role="alert">{err}</p>}
                </div>
              )
            })}
            {!ro && (
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => add()}><Plus />Add preset</Button>
              </div>
            )}
            <p className="text-xs text-muted-foreground">Parameters are the image URL parameters: <code>w</code>, <code>h</code>, <code>fit</code>, <code>crop</code>, <code>fm</code>, <code>q</code>, <code>auto=format</code> and the others. A preset is the whole transform: a field's crop and hotspot are not added.</p>
          </div>
        </SettingRow>
      </fieldset>
      <Advanced testId="image-presets-advanced" title="Presets only" hint="Refuse other sizes of public images" inUse={media?.transforms?.mode === 'presets' || !!media?.transforms?.widths?.length} force={widthsBad} className="mb-4">
      <fieldset disabled={ro} className="-my-4">
        <SettingRow label="Presets only for public images" htmlFor="m-presets-only"
          description="Visitors, the media host and signed URLs may then ask only for a preset, plus a width, so nobody can fill the server's image cache with new sizes. The Studio and API tokens keep every parameter.">
          <div className="space-y-3">
            <label className="flex items-center justify-between gap-4 rounded-lg border px-3 py-2">
              <span className="text-sm">Serve public images through presets only</span>
              <Switch id="m-presets-only" checked={only} onCheckedChange={setOnly} aria-label="Presets only for public images" />
            </label>
            {only && (
              <Alert data-testid="presets-only-warning">
                <AlertTitle>{rows.length ? 'Websites must use presets' : 'Add a preset first'}</AlertTitle>
                <AlertDescription>
                  {rows.length
                    ? <>Public image URLs with other parameters, such as <code>?w=800</code> or a crop from the URL builder, get <code>403 image_presets_only</code>. Switch the website to presets before you save.</>
                    : 'Without presets, public images are only served at their optimized default size and as originals.'}
                </AlertDescription>
              </Alert>
            )}
            <label htmlFor="m-preset-widths" className="block space-y-1.5 text-sm">
              <span className="text-muted-foreground">Widths a preset may ask for</span>
              <Input id="m-preset-widths" value={widths} onChange={(e) => setWidths(e.target.value)} placeholder={DEFAULT_WIDTHS.join(', ')} inputMode="numeric" aria-invalid={widthsBad} className="font-mono text-xs" />
              <span className={widthsBad ? 'block text-xs text-destructive' : 'block text-xs text-muted-foreground'}>
                {widthsBad ? 'Whole numbers from 1 to 5000, separated by commas.' : 'A public ?preset=card&w=… is rounded up to the next of these. Empty: the widths of next/image.'}
              </span>
            </label>
          </div>
        </SettingRow>
      </fieldset>
      </Advanced>
      {!ro && <SaveBar dirty={dirty} saving={saving} disabled={problems.size > 0 || widthsBad} onReset={reset} label="Save presets" status="Unsaved presets" />}
    </form>
  )
}
