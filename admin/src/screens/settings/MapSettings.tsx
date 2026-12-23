// TES-385: Settings › Media › Embeds and maps, the map style of map fields (settings.map; src/maps/settings.ts). Default OpenFreeMap (vector
// tiles from OpenStreetMap data, no key); OpenFreeMap's other styles; or any MapLibre style URL (MapTiler, Stadia, a
// self-hosted one) with `{key}` filled from the API key. A new style host is added to the Studio's CSP on save, so the
// page loads again when the hosts change.
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { documentCspProject } from '@/lib/csp'
import { DEFAULT_MAP_STYLE, resolveMapStyle, type MapSettings } from '@/lib/geometry'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { SettingRow } from './shared'
import { toastError } from '@/lib/toast'
import { SaveBar } from '@/components/app/SaveBar'

const GeopointMap = lazy(() => import('@/fields/GeopointMap'))

const PRESETS = {
  liberty: { label: 'OpenFreeMap Liberty (default)', url: '' },
  bright: { label: 'OpenFreeMap Bright', url: 'https://tiles.openfreemap.org/styles/bright' },
  positron: { label: 'OpenFreeMap Positron (light grey)', url: 'https://tiles.openfreemap.org/styles/positron' },
  custom: { label: 'Custom style URL', url: '' },
} as const
type Preset = keyof typeof PRESETS

function formOf(m: MapSettings | null | undefined) {
  const style = m?.style ?? ''
  const preset: Preset = !style ? 'liberty' : style === PRESETS.bright.url ? 'bright' : style === PRESETS.positron.url ? 'positron' : 'custom'
  return { preset, style: preset === 'custom' ? style : '', apiKey: m?.apiKey ?? '', attribution: m?.attribution ?? '', origins: (m?.origins ?? []).join('\n') }
}
type Form = ReturnType<typeof formOf>

function toSettings(f: Form): Record<string, unknown> {
  const style = f.preset === 'custom' ? f.style.trim() : PRESETS[f.preset].url
  const origins = f.origins.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
  const custom = f.preset === 'custom'
  return { style: style || null, apiKey: (custom && f.apiKey.trim()) || null, attribution: f.attribution.trim() || null, origins: custom && origins.length ? origins : null }
}
const originOf = (u: string | undefined) => { try { return u ? new URL(u.replaceAll('{key}', 'k')).origin : '' } catch { return '' } }
const hostsOf = (m: MapSettings | null | undefined) => [originOf(m?.style), ...(m?.origins ?? [])].filter(Boolean).sort().join(' ')

/** Settings › Media › Embeds and maps › Maps: the map style of map fields. */
export function MapSettingsSection() {
  const p = useProject()
  const qc = useQueryClient()
  const map = p.project.settings.map
  const [f, setF] = useState<Form>(() => formOf(map))
  const [saving, setSaving] = useState(false)
  useEffect(() => setF(formOf(map)), [p.project])
  const ro = !p.can('admin') || !!p.project.archivedAt
  const dirty = JSON.stringify(f) !== JSON.stringify(formOf(map))
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }))
  const draft = toSettings(f)
  // The preview follows the form after a pause in typing (each style URL loads a new map).
  const [shown, setShown] = useState(() => ({ style: draft.style as string | null, apiKey: draft.apiKey as string | null, attribution: draft.attribution as string | null }))
  useEffect(() => {
    const t = setTimeout(() => setShown({ style: draft.style as string | null, apiKey: draft.apiKey as string | null, attribution: draft.attribution as string | null }), 600)
    return () => clearTimeout(t)
  }, [draft.style, draft.apiKey, draft.attribution])
  const preview = useMemo(() => resolveMapStyle({ style: shown.style ?? undefined, apiKey: shown.apiKey ?? undefined, attribution: shown.attribution ?? undefined }), [shown])
  const customInvalid = f.preset === 'custom' && !/^https:\/\/\S+$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/\S*$/.test(f.style.trim())
  const newHost = hostsOf(map) !== hostsOf({ style: (draft.style as string) ?? undefined, origins: (draft.origins as string[]) ?? undefined })

  const save = async () => {
    setSaving(true)
    try {
      await p.papi.patchProject({ settings: { map: toSettings(f) } })
      await qc.invalidateQueries({ queryKey: qk.project(p.pid) })
      // The Studio's CSP lists the style hosts of this project: load the page again so the new ones are allowed.
      if (newHost && documentCspProject() !== undefined) {
        toast.success('Map settings saved', { description: 'Reloading so the Studio can load the new map style…' })
        setTimeout(() => window.location.reload(), 900)
      } else toast.success('Map settings saved')
    } catch (e) { toastError(e) } finally { setSaving(false) }
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (!customInvalid) save() }} id="maps" className="scroll-mt-6 space-y-1" aria-labelledby="media-maps" data-testid="map-settings">
      <h2 id="media-maps" className="text-base font-medium">Maps</h2>
      <fieldset disabled={ro} className="divide-y">
        <SettingRow label="Map style" htmlFor="map-preset" description={<>Vector maps from OpenStreetMap data, served by <a className="underline underline-offset-2" href="https://openfreemap.org" target="_blank" rel="noreferrer">OpenFreeMap</a> without a key. Or use any MapLibre style, such as MapTiler or Stadia Maps.</>}>
          <div className="space-y-3">
            <Select value={f.preset} onValueChange={(v) => set('preset', v as Preset)} disabled={ro}>
              <SelectTrigger id="map-preset" className="w-full sm:w-80" aria-label="Map style"><SelectValue /></SelectTrigger>
              <SelectContent>{(Object.keys(PRESETS) as Preset[]).map((k) => <SelectItem key={k} value={k}>{PRESETS[k].label}</SelectItem>)}</SelectContent>
            </Select>
            {f.preset === 'custom' && (
              <div className="space-y-1.5 text-sm">
                <label htmlFor="map-style" className="text-muted-foreground">Style URL</label>
                <Input id="map-style" value={f.style} onChange={(e) => set('style', e.target.value)} placeholder="https://api.maptiler.com/maps/streets-v2/style.json?key={key}" className="font-mono text-xs" aria-invalid={!!f.style && customInvalid} aria-describedby="map-style-help" />
                <p id="map-style-help" className="text-xs text-muted-foreground">An https URL of a MapLibre style JSON. <code className="text-xs">{'{key}'}</code> is replaced with the API key.</p>
              </div>
            )}
          </div>
        </SettingRow>
        {f.preset === 'custom' && (
          <>
            <SettingRow label="API key" htmlFor="map-key" description="For providers that need one. Browsers see this key, so restrict it to your Studio's address in the provider's dashboard.">
              <Input id="map-key" value={f.apiKey} onChange={(e) => set('apiKey', e.target.value)} autoComplete="off" spellCheck={false} className="font-mono text-xs" placeholder="Optional" />
            </SettingRow>
            <SettingRow label="More hosts" htmlFor="map-origins" description="Only when the style loads tiles, fonts or icons from another host than the style URL. One https origin per line.">
              <Textarea id="map-origins" rows={2} value={f.origins} onChange={(e) => set('origins', e.target.value)} className="font-mono text-xs" placeholder="https://tiles.example.com" />
            </SettingRow>
          </>
        )}
        {/* TES-961: a built-in style brings its own credits; a text stored with one stays in view, because the map shows it. */}
        {(f.preset === 'custom' || !!f.attribution || !!map?.attribution) && <SettingRow label="Extra attribution" htmlFor="map-attribution" description="Shown in the map's credits next to the style's own (OpenStreetMap and the tile provider are credited automatically).">
          <Input id="map-attribution" value={f.attribution} onChange={(e) => set('attribution', e.target.value)} placeholder="Optional" />
        </SettingRow>}
        <SettingRow label="Preview" description={newHost && dirty ? 'A new style host is allowed after you save.' : 'Drag and zoom to check labels and detail.'}>
          <div className="relative isolate h-56 overflow-hidden rounded-lg border bg-muted/40" data-testid="map-preview">
            <Suspense fallback={<Skeleton className="size-full rounded-none" />}>
              <GeopointMap style={preview} kind="Point" positions={[]} center={[17.1077, 48.1486]} zoom={11} readOnly label="Map style preview" />
            </Suspense>
          </div>
          <p className="mt-2 truncate text-xs text-muted-foreground">Style: <span className="font-mono">{(draft.style as string) || DEFAULT_MAP_STYLE}</span></p>
        </SettingRow>
      </fieldset>
      {!ro && <SaveBar dirty={dirty} saving={saving} disabled={customInvalid} onReset={() => setF(formOf(map))} label="Save map settings" />}
    </form>
  )
}
