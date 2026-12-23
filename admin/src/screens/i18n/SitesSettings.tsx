// WS-C: the sites that share this project's content (multisite). 0.17: a block of Settings › Websites (an <h2>).
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, MonitorSmartphone, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { qk } from '@/lib/queries'
import { i18nApi } from '@/lib/sites'
import type { Site } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EmptyState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { ReadOnlyNotice, SettingsHeader } from '@/screens/settings/shared'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { SaveBar } from '@/components/app/SaveBar'

const SITE_ID_RE = /^[a-z0-9](?:[a-z0-9]|-(?!-)){0,31}$/
const ALL = '__all'
/** The form edits a site's languages flat; they are stored in `site.i18n` (`languages`, `defaultLanguage`). */
type Draft = Site & { _new?: boolean; locales?: string[]; defaultLocale?: string }

export function SitesSettings() {
  const p = useProject()
  const qc = useQueryClient()
  const init = (): Draft[] => (p.project.settings.sites ?? []).map((s) => ({ ...s, locales: s.i18n?.languages ? [...s.i18n.languages] : undefined, defaultLocale: s.i18n?.defaultLanguage }))
  const [sites, setSites] = useState<Draft[]>(init)
  const [saving, setSaving] = useState(false)
  useEffect(() => setSites(init()), [p.project])
  const ro = !p.can('admin')
  const clean = (list: Draft[]): Site[] => list.map(({ _new: _n, ...s }) => {
    const out: Site = { id: s.id.trim(), name: s.name.trim(), url: s.url.trim() }
    if (s.previewUrl?.trim()) out.previewUrl = s.previewUrl.trim()
    const { languages: _l, defaultLanguage: _d, ...rest } = s.i18n ?? {} // routing and front page overrides are kept as they are (PUT …/sites, the API)
    const i18n = { ...rest, ...(s.locales?.length ? { languages: s.locales } : {}), ...(s.defaultLocale ? { defaultLanguage: s.defaultLocale } : {}) }
    if (Object.keys(i18n).length) out.i18n = i18n
    return out
  })
  const dirty = JSON.stringify(clean(sites)) !== JSON.stringify(clean(init()))
  const errors = sites.map((s, i) => {
    if (!SITE_ID_RE.test(s.id)) return 'Id: lowercase letters, digits and single dashes'
    if (sites.findIndex((x) => x.id === s.id) !== i) return 'Duplicate id'
    if (!s.name.trim()) return 'Name is required'
    if (!/^https?:\/\/[^\s/]+/.test(s.url.trim())) return 'URL must start with http:// or https://'
    if (s.previewUrl && !/^https?:\/\//.test(s.previewUrl.trim())) return 'Preview URL must be absolute'
    return ''
  })
  const update = (i: number, patch: Partial<Draft>) => setSites((list) => list.map((s, j) => (j === i ? { ...s, ...patch } : s)))
  const move = (i: number, d: number) => setSites((list) => { const a = [...list]; const j = i + d; if (j < 0 || j >= a.length) return list; [a[i], a[j]] = [a[j], a[i]]; return a })
  const add = () => setSites((list) => [...list, { id: list.length ? `site-${list.length + 1}` : 'main', name: '', url: 'https://', _new: true }])

  const save = async (force = false) => {
    const firstErr = errors.find(Boolean)
    if (firstErr) return toast.error(firstErr)
    setSaving(true)
    try {
      await i18nApi(p.papi).putSites(clean(sites), force)
      await qc.invalidateQueries({ queryKey: qk.project(p.pid) })
      toast.success('Sites saved')
    } catch (e) {
      if (e instanceof ApiError && e.code === 'site_in_use') {
        const ok = await confirmDialog({ title: 'Remove a site that still has content?', description: <>{e.message}. Those documents keep the old site id and will show a validation error until you move them to another site.</>, confirmLabel: 'Remove anyway', destructive: true })
        if (ok) { setSaving(false); return save(true) }
      } else if (e instanceof ApiError && e.code === 'path_conflict') {
        // TES-677: a site's address and languages decide URLs; two documents would get the same one.
        const ok = await confirmDialog({ title: 'Two documents would share a URL', description: <>{e.message}. Save anyway, or change a slug first.</>, confirmLabel: 'Save anyway', destructive: true })
        if (ok) { setSaving(false); return save(true) }
      } else toastError(e)
    } finally { setSaving(false) }
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); save() }} className="space-y-6">
      <SettingsHeader level={2} title="Sites" description={<>Websites that share this project's content. Types with <code className="text-xs">siteScoped</code> choose their sites per document; query one site with <code className="text-xs">$site in _sites</code>.</>}
        actions={!ro && <Button type="button" size="sm" variant="outline" onClick={add}><Plus />Add site</Button>} />
      <ReadOnlyNotice />
      {sites.length === 0 ? (
        <EmptyState icon={MonitorSmartphone} title="One website" action={!ro && <Button type="button" size="sm" onClick={add}><Plus />Add a site</Button>}>
          Add sites to publish the same content to several websites, each with its own URL, preview and languages.
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {sites.map((s, i) => (
            <li key={i} className={cn('rounded-lg border p-4', errors[i] && 'border-destructive/50')}>
              <fieldset disabled={ro} className="grid gap-3 sm:grid-cols-[8rem_minmax(0,1fr)_auto]">
                <label className="space-y-1.5 text-sm"><span className="text-muted-foreground">Id</span>
                  <Input value={s.id} onChange={(e) => update(i, { id: e.target.value.toLowerCase() })} readOnly={!s._new} className="font-mono" aria-label="Site id" title={s._new ? undefined : 'Ids are stored in documents (_sites) and cannot change'} />
                </label>
                <label className="space-y-1.5 text-sm"><span className="text-muted-foreground">Name</span>
                  <Input value={s.name} onChange={(e) => update(i, { name: e.target.value })} placeholder="Main website" aria-label="Site name" />
                </label>
                <div className="flex items-end justify-end gap-1 max-sm:order-first max-sm:-mb-2">{/* phones: the card's actions top right, not an orphan row below Name */}
                  <Button type="button" variant="ghost" size="icon-sm" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></Button>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label="Move down" disabled={i === sites.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${s.name || s.id}`} onClick={() => setSites((list) => list.filter((_, j) => j !== i))}><Trash2 /></Button>
                </div>
                <label className="space-y-1.5 text-sm sm:col-span-3"><span className="text-muted-foreground">URL</span>
                  <Input value={s.url} onChange={(e) => update(i, { url: e.target.value })} placeholder="https://example.com" className="font-mono text-xs" aria-label="Site URL" />
                </label>
                <label className="space-y-1.5 text-sm sm:col-span-3"><span className="text-muted-foreground">Preview URL</span>
                  <Input value={s.previewUrl ?? ''} onChange={(e) => update(i, { previewUrl: e.target.value })} placeholder="https://example.com/api/draft-mode/enable?redirect=/{lang}{path}" className="font-mono text-xs" aria-label="Preview URL" />
                  <span className="block text-xs text-muted-foreground">Tokens: <code>{'{path} {slug} {lang} {site} {id} {type}'}</code>. The preview secret is never part of the URL.</span>
                </label>
                <div className="space-y-1.5 text-sm sm:col-span-2">
                  <span className="text-muted-foreground">Languages</span>
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label="Languages served by this site">
                    {p.locales.map((l) => {
                      const on = !s.locales?.length || s.locales.includes(l.id)
                      const toggle = () => {
                        const cur = s.locales?.length ? s.locales : p.locales.map((x) => x.id)
                        const next = on ? cur.filter((x) => x !== l.id) : [...cur, l.id]
                        if (!next.length) return
                        const ordered = p.locales.map((x) => x.id).filter((x) => next.includes(x))
                        update(i, { locales: ordered.length === p.locales.length ? undefined : ordered, defaultLocale: s.defaultLocale && !ordered.includes(s.defaultLocale) ? undefined : s.defaultLocale })
                      }
                      return (
                        <button key={l.id} type="button" onClick={toggle} aria-pressed={on} disabled={ro}
                          className={cn('inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
                            on ? 'border-primary/40 bg-primary/10 text-foreground' : 'text-muted-foreground hover:bg-accent')}>
                          <span className="font-mono font-semibold uppercase">{l.id}</span>{l.title}
                        </button>
                      )
                    })}
                    {!s.locales?.length && <Badge variant="outline" className="h-7 font-normal text-muted-foreground">all languages</Badge>}
                  </div>
                </div>
                <label className="space-y-1.5 text-sm"><span className="text-muted-foreground">Default language</span>
                  <Select value={s.defaultLocale ?? ALL} onValueChange={(v) => update(i, { defaultLocale: v === ALL ? undefined : v })} disabled={ro}>
                    <SelectTrigger className="w-full" aria-label="Default language"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL}>Project default ({p.defaultLocale})</SelectItem>
                      {p.locales.filter((l) => !s.locales?.length || s.locales.includes(l.id)).map((l) => <SelectItem key={l.id} value={l.id}>{l.title} ({l.id})</SelectItem>)}
                    </SelectContent>
                  </Select>
                </label>
              </fieldset>
              {errors[i] && <p className="mt-2 text-sm text-destructive">{errors[i]}</p>}
            </li>
          ))}
        </ul>
      )}
      {!ro && (sites.length > 0 || dirty) && <SaveBar dirty={dirty} saving={saving} onReset={() => setSites(init())} label="Save sites" />}
    </form>
  )
}
