// WS-K: Settings → Languages & URLs. Languages, fallbacks, URL structure and permalinks, with a sticky live URL preview
// computed by the server's own permalink engine and a debounced dry run for conflicts and "N URLs will change".
// Replaces the WS-C Languages tab (its coverage report stays at the bottom).
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Globe2, Home, Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError, api } from '@/lib/api'
import { qk } from '@/lib/queries'
import { i18nApi, i18nKeys } from '@/lib/sites'
import { display, titleSelectExpr } from '@/lib/preview'
import {
  placePath, routingApi, routingConfig, routingKeys, useI18nView,
  type I18nSettings, type I18nView, type Routing, type Strategy, type UrlImpact,
} from '@/lib/routing'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { LanguageTable } from '@/components/routing/LanguageTable'
import { PermalinksEditor, type SitemapNote } from '@/components/routing/PermalinksEditor'
import { PathnamesEditor } from '@/components/routing/PathnamesEditor' // TES-248
import { UrlPreview, draftSettings } from '@/components/routing/UrlPreview'
import { ReadOnlyNotice, SettingsHeader } from '@/screens/settings/shared'
import { toastError } from '@/lib/toast'
import { Coverage } from './LanguagesSettings'
import { cn } from '@/lib/utils'
import { SaveBar } from '@/components/app/SaveBar'
import { Advanced } from '@/components/app/Advanced'
import { usePluginsContext } from '@/components/plugins/context'

type Issue = { path: string; message: string }

export function LanguagesUrlsSettings() {
  const p = useProject()
  const q = useI18nView(p.papi, p.pid)
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return (
    <div className="@container space-y-6">
      <Skeleton className="h-14 w-2/3" />
      <div className="grid gap-8 @5xl:grid-cols-[minmax(0,1fr)_340px]"><div className="space-y-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-40" />)}</div><Skeleton className="h-72" /></div>
    </div>
  )
  return <Editor view={q.data} />
}

function Editor({ view }: { view: I18nView }) {
  const p = useProject()
  const qc = useQueryClient()
  const ro = !p.can('admin')
  const [draft, setDraft] = useState<I18nSettings>(() => structuredClone(view.i18n))
  // TES-964: sitemap rules of the SEO settings that become this page's switch on the next save.
  const [moved, setMoved] = useState<string[]>([])
  const reset = () => { setDraft(structuredClone(view.i18n)); setMoved([]) }
  useEffect(reset, [view])
  const changed = JSON.stringify(draft) !== JSON.stringify(view.i18n)
  const dirty = changed || moved.length > 0
  const seo = useSeoSitemap()
  const moveSitemap = (type: string) => {
    setMoved((m) => [...m, type])
    setDraft((d) => ({ ...d, permalinks: { ...d.permalinks, [type]: { ...d.permalinks[type], sitemap: { ...d.permalinks[type].sitemap, include: false } } } }))
  }
  const [site, setSite] = useState<string | undefined>(p.site ?? p.sites[0]?.id)
  const [saving, setSaving] = useState(false)

  // Debounced dry run: validation issues (422 details) and URL impact.
  const [dry, setDry] = useState<{ impact?: UrlImpact; issues: Issue[]; checking: boolean }>({ issues: [], checking: false })
  const seq = useRef(0)
  useEffect(() => {
    if (!dirty || ro) { setDry({ issues: [], checking: false }); return }
    const n = ++seq.current
    setDry((d) => ({ ...d, checking: true }))
    const t = setTimeout(async () => {
      try {
        const r = await routingApi(p.papi).save({ i18n: draft, dryRun: true })
        if (n === seq.current) setDry({ impact: r.urlImpact, issues: [], checking: false })
      } catch (e) {
        if (n !== seq.current) return
        if (e instanceof ApiError && e.code === 'invalid_settings' && Array.isArray(e.details)) setDry({ issues: e.details, checking: false })
        else if (e instanceof ApiError && e.code === 'locale_in_use') setDry({ issues: [], checking: false })
        else setDry({ issues: [], checking: false })
      }
    }, 450)
    return () => clearTimeout(t)
  }, [draft, dirty])
  const issueAt = (path: string) => dry.issues.filter((i) => i.path === path || i.path.startsWith(path + '.') || i.path.startsWith(path + '[')).map((i) => i.message)

  // Documents per language (WS-C coverage), so removing a language with content asks for confirmation.
  const coverage = useQuery({ queryKey: i18nKeys.coverage(p.pid, p.ds), queryFn: () => i18nApi(p.papi).coverage(p.ds), staleTime: 60_000 })
  const usage = Object.fromEntries((coverage.data?.locales ?? []).map((l) => [l.id, l.usage.documents]))

  const set = (patch: Partial<I18nSettings>) => setDraft((d) => ({ ...d, ...patch }))
  const setRouting = (patch: Partial<Routing>) => setDraft((d) => ({ ...d, routing: { ...d.routing, ...patch } }))

  const save = async (force = false): Promise<void> => {
    setSaving(true)
    try {
      const r = await routingApi(p.papi).save({ i18n: draft, force })
      // First the switch here, then the old rule goes: in between, the type stays out of the sitemap.
      if (moved.length) await seo.removeExcludes(moved).catch(toastError)
      await Promise.all([qc.invalidateQueries({ queryKey: routingKeys.view(p.pid) }), qc.invalidateQueries({ queryKey: qk.project(p.pid) })])
      qc.invalidateQueries({ queryKey: ['coverage', p.pid] })
      const urls = r.urlImpact.changed + r.urlImpact.removed
      toast.success('Languages & URLs saved', { description: urls ? `${urls} URL${urls === 1 ? '' : 's'} changed — the old ones redirect (308).` : undefined })
    } catch (e) {
      if (e instanceof ApiError && e.code === 'path_conflict') {
        const list = (e.details?.conflicts ?? []) as UrlImpact['conflicts']
        const ok = await confirmDialog({
          title: `${list.length} URL conflict${list.length === 1 ? '' : 's'}`, confirmLabel: 'Save anyway', destructive: true,
          description: <div className="space-y-2"><p>These documents would share a URL. The older document keeps it; the newer one has no URL until you change its slug.</p>
            <ul className="space-y-1 font-mono text-xs">{list.slice(0, 6).map((c) => <li key={c.path + c.id}>{c.path} · {c.id} vs {c.conflictsWith.id}</li>)}</ul></div>,
        })
        if (ok) return save(true)
      } else if (e instanceof ApiError && e.code === 'locale_in_use') {
        const ok = await confirmDialog({ title: 'Remove languages that have content?', description: e.message, confirmLabel: 'Remove anyway', destructive: true })
        if (ok) return save(true)
      } else toastError(e)
    } finally { setSaving(false) }
  }

  const enabled = draft.languages.filter((l) => l.enabled)
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (!ro) save() }} className="@container space-y-8">
      <SettingsHeader title="Languages & URLs" description="The languages of this project and what their URLs look like: language prefixes or domains, translated slugs and bases, hierarchical paths. The website asks Separe what is at a URL, so it never builds them by hand." />
      <ReadOnlyNotice />
      <div className="grid gap-8 @5xl:grid-cols-[minmax(0,1fr)_340px]">{/* WS-D 0.12: by the column's width, not the viewport's */}
        <fieldset disabled={ro} className="min-w-0 space-y-10">
          <Section title="Languages" description="Drag to reorder. The default language is required content and the last fallback. Turning a language off hides it from URLs, sitemaps and switchers; editors can still work on it.">
            <LanguageTable languages={draft.languages} defaultLanguage={draft.defaultLanguage} readOnly={ro} usage={usage} issueAt={issueAt}
              onChange={(languages) => setDraft((d) => pruneLanguages({ ...d, languages }))} onDefault={(id) => set({ defaultLanguage: id })} />
            {issueAt('i18n.defaultLanguage').map((m) => <p key={m} className="text-xs text-destructive">{m}</p>)}
          </Section>

          <Section title="Fallbacks" description={<>When content is missing in a language, show it from these languages first, then the default. Used by <code className="text-xs">separe::locale()</code> and by untranslated pages set to fall back.</>}>
            <Fallbacks draft={draft} onChange={(fallbacks) => set({ fallbacks })} readOnly={ro} />
            {issueAt('i18n.fallbacks').map((m) => <p key={m} className="text-xs text-destructive">{m}</p>)}
          </Section>

          <Section title="URL structure" description="How the language shows in the URL. The language prefix is never part of a permalink pattern, so switching strategies needs no other changes.">
            <StrategyCards draft={draft} view={view} site={site} onChange={(strategy) => setRouting({ strategy })} />
            <div className="grid gap-4 sm:grid-cols-2">
              <Option label="Untranslated content" hint="A fallback page's canonical link points to the source language. Per-type overrides in Permalinks.">
                <Select value={draft.routing.untranslated ?? 'hide'} onValueChange={(v) => setRouting({ untranslated: v as Routing['untranslated'] })} disabled={ro}>
                  <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="hide">Hide · 404 in that language</SelectItem>
                    <SelectItem value="fallback">Fall back · show the fallback language</SelectItem>
                  </SelectContent>
                </Select>
              </Option>
              {draft.routing.strategy === 'query' && ( // TES-248
                <Option label="Query parameter" hint={<>The default language has none; the others get <code className="text-xs">?{draft.routing.queryParam || 'lang'}=sk</code>.</>}>
                  <Input value={draft.routing.queryParam ?? ''} placeholder="lang" className="font-mono" aria-label="Query parameter" aria-invalid={issueAt('i18n.routing.queryParam').length > 0 || undefined}
                    onChange={(e) => setRouting({ queryParam: e.target.value.trim() || undefined })} />
                </Option>
              )}
              {draft.routing.strategy === 'prefix' && (
                <Option label="Detect language on /" hint="Cookie, then Accept-Language. Only the bare root redirects; crawlable URLs never do.">
                  <div className="flex h-9 items-center"><Switch checked={!!draft.routing.detectLanguage} disabled={ro} onCheckedChange={(v) => setRouting({ detectLanguage: v })} aria-label="Detect language on the root URL" /></div>
                </Option>
              )}
              {draft.routing.xDefault === 'none' && (
                <Option label="x-default is off" hint="Pages name no address for visitors whose language you do not serve. Usually it is the default language.">
                  <div className="flex h-9 items-center"><Button type="button" variant="outline" size="sm" disabled={ro} onClick={() => setRouting({ xDefault: 'default-language' })} data-testid="x-default-reset">Use the default language</Button></div>
                </Option>
              )}
            </div>
            <Domains draft={draft} readOnly={ro} issueAt={issueAt} onChange={(domains) => setRouting({ domains: Object.keys(domains).length ? domains : undefined })} />
            <Advanced hint="Trailing slash" inUse={ro || draft.routing.trailingSlash === 'always'} testId="url-advanced">
              <Option label="Trailing slash" hint="Other forms redirect (308) to this one.">
                <Select value={draft.routing.trailingSlash} onValueChange={(v) => setRouting({ trailingSlash: v as Routing['trailingSlash'] })} disabled={ro}>
                  <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="never">Never · /blog/hello</SelectItem><SelectItem value="always">Always · /blog/hello/</SelectItem></SelectContent>
                </Select>
              </Option>
            </Advanced>
            {issueAt('i18n.routing').filter((m) => !/domain/i.test(m)).map((m) => <p key={m} className="text-xs text-destructive">{m}</p>)}
          </Section>

          <Section title="Permalinks" description={<>A type with a permalink is routed. Tokens: <code className="text-xs">{'{slug}'}</code>, <code className="text-xs">{'{path}'}</code> (parent chain), <code className="text-xs">{'{_id}'}</code>, <code className="text-xs">{'{yyyy}'}</code> <code className="text-xs">{'{mm}'}</code> <code className="text-xs">{'{dd}'}</code> (a date field), <code className="text-xs">{'{category}'}</code> (the primary category). URLs are unique per site: publishing a document whose URL is taken fails with a conflict.</>}>
            <FrontPage value={draft.frontPage} types={Object.keys(draft.permalinks)} onChange={(frontPage) => set({ frontPage })} readOnly={ro} />
            <PermalinksEditor types={view.types} permalinks={draft.permalinks} languages={enabled} readOnly={ro} issueAt={issueAt} onChange={(permalinks) => set({ permalinks })}
              sitemapNote={(type) => (moved.includes(type) ? null : seo.note(type))} onMoveSitemap={moveSitemap} />
            {issueAt('i18n.permalinks').length > 0 && Object.keys(draft.permalinks).length === 0 && <p className="text-xs text-destructive">{issueAt('i18n.permalinks').join(' · ')}</p>}
          </Section>

          <Section title="App routes" description={<>Pages your website implements itself (a contact form, search) with a translated path per language, like next-intl <code className="text-xs">pathnames</code>. The proxy rewrites <code className="text-xs">/sk/kontakt</code> to your <code className="text-xs">/contact</code> route, and <code className="text-xs">localePath()</code> links to it. Use <code className="text-xs">{'{param}'}</code> segments for dynamic parts.</>}>
            <PathnamesEditor value={draft.pathnames ?? {}} languages={enabled} readOnly={ro} issueAt={issueAt} onChange={(pathnames) => set({ pathnames: Object.keys(pathnames).length ? pathnames : undefined })} />
          </Section>
        </fieldset>
        <aside className="min-w-0 @5xl:sticky @5xl:top-4 @5xl:self-start">
          <UrlPreview draft={draft} view={view} site={site} onSite={setSite} impact={dirty ? dry.impact : undefined} checking={dry.checking} issues={dry.issues.length} />
          <p className="mt-2 px-1 text-[11px] text-muted-foreground">Computed in the browser by the same engine the server resolves URLs with. Hover a cell for the full URL.</p>
        </aside>
      </div>
      {!ro && (
        <SaveBar dirty={dirty} saving={saving} disabled={dry.issues.length > 0} onReset={reset}
          status={dry.issues.length ? <span className="text-destructive">{dry.issues.length} problem{dry.issues.length === 1 ? '' : 's'} to fix</span> : undefined} />
      )}
      <Coverage />
    </form>
  )
}

type SitemapRule = { type?: string; exclude?: boolean }
type SeoOptions = { sitemap?: { types?: SitemapRule[] }; news?: { types?: string[] }; sites?: { site: string; sitemap?: { types?: SitemapRule[] }; news?: { types?: string[] } }[] }

/**
 * TES-964: the switch of a type's sitemap entry is on this page. The SEO plugin also reads rules of its own
 * (`sitemap.types[].exclude`, per site too) and the schema's `options.seo.sitemap`: they keep working, so the page says so.
 */
function useSeoSitemap() {
  const p = useProject()
  const qc = useQueryClient()
  const plugin = usePluginsContext().server.find((s) => s.name === 'seo')
  const on = !!plugin?.enabled && plugin.parts?.find((x) => x.name === 'search')?.enabled !== false
  const o = (on ? plugin?.options ?? {} : {}) as SeoOptions
  const ruleOf = (s: { types?: SitemapRule[] } | undefined, type: string) => (Array.isArray(s?.types) ? s.types.find((r) => r?.type === type) : undefined)
  const note = (type: string): SitemapNote | null => {
    if (!on) return null
    const code = (p.schema.types.find((t) => t.name === type)?.options as { seo?: { sitemap?: unknown } | false } | undefined)?.seo
    if (code && code.sitemap === false) return { by: 'schema' }
    const siteRules = (o.sites ?? []).filter((s) => ruleOf(s.sitemap, type)?.exclude !== undefined)
    const href = p.to('settings', 'plugin-settings', 'seo', 'crawling')
    if (ruleOf(o.sitemap, type)?.exclude) {
      // Not movable: a site lists the type again, or Google News lists it (the switch here would also take it out there).
      const news = [o.news, ...(o.sites ?? []).map((s) => s.news)].some((n) => n?.types?.includes(type))
      return { by: 'seo', canMove: !siteRules.length && !news, href }
    }
    const out = siteRules.filter((s) => ruleOf(s.sitemap, type)?.exclude === true).map((s) => p.sites.find((x) => x.id === s.site)?.name ?? s.site)
    return out.length ? { by: 'sites', sites: out, href } : null
  }
  const removeExcludes = async (types: string[]) => {
    const rules = (o.sitemap?.types ?? []).map((r) => { if (!r.type || !types.includes(r.type)) return r; const { exclude: _e, ...rest } = r; return rest }).filter((r) => Object.keys(r).length > 1)
    const { types: _t, ...rest } = o.sitemap ?? {}
    const sitemap = { ...rest, ...(rules.length ? { types: rules } : {}) }
    await api(`/v1/projects/${p.pid}/plugins/seo/settings/crawling`, { method: 'PUT', body: { values: { sitemap: Object.keys(sitemap).length ? sitemap : null } } })
    await Promise.all([qc.invalidateQueries({ queryKey: ['plugins', p.pid] }), qc.invalidateQueries({ queryKey: ['plugin-settings'] })])
  }
  return { note, removeExcludes }
}

/** Removed languages also leave the fallbacks, domains and per-language patterns (the server does the same). */
function pruneLanguages(d: I18nSettings): I18nSettings {
  const ids = new Set(d.languages.map((l) => l.id))
  const fallbacks = Object.fromEntries(Object.entries(d.fallbacks ?? {}).filter(([k]) => ids.has(k)).map(([k, v]) => [k, v.filter((x) => ids.has(x))]).filter(([, v]) => (v as string[]).length))
  const domains = Object.fromEntries(Object.entries(d.routing.domains ?? {}).filter(([k]) => ids.has(k)))
  const permalinks = Object.fromEntries(Object.entries(d.permalinks).map(([t, p]) => [t, p.localized ? { ...p, localized: Object.fromEntries(Object.entries(p.localized).filter(([k]) => ids.has(k))) } : p]))
  return { ...d, ...(Object.keys(fallbacks).length || d.fallbacks ? { fallbacks } : {}), routing: { ...d.routing, domains: Object.keys(domains).length ? domains : undefined }, permalinks,
    defaultLanguage: ids.has(d.defaultLanguage) ? d.defaultLanguage : d.languages[0]?.id ?? d.defaultLanguage }
}

function Section({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  const id = `sec-${title.toLowerCase().replace(/\W+/g, '-')}` // an anchor too: settings search opens "Permalinks" here (lib/nav.ts)
  return (
    <section className="space-y-4" aria-labelledby={id}>
      <div className="space-y-1"><h2 id={id} className="text-base font-semibold">{title}</h2>{description && <p className="text-sm text-muted-foreground">{description}</p>}</div>
      {children}
    </section>
  )
}

function Option({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <div className="min-w-0 space-y-1.5"><p className="text-sm font-medium">{label}</p>{children}{hint && <p className="text-xs text-muted-foreground">{hint}</p>}</div>
}

const STRATEGIES: { id: Strategy; title: string; text: string }[] = [
  { id: 'prefix-except-default', title: 'Prefix other languages', text: 'The default language has clean URLs; the others get their prefix.' },
  { id: 'prefix', title: 'Prefix every language', text: 'Every URL starts with its language. The root redirects to a language.' },
  { id: 'none', title: 'No prefix', text: 'Paths must be unique across languages (translated slugs or bases), or use a domain per language.' },
  { id: 'query', title: '?lang= parameter', text: 'The same path in every language; the others add ?lang=de. Simple for apps; prefixes are better for search engines.' }, // TES-248
]

function StrategyCards({ draft, view, site, onChange }: { draft: I18nSettings; view: I18nView; site?: string; onChange: (s: Strategy) => void }) {
  const p = useProject()
  // One-line example per strategy: the first routed type's base in the first two languages.
  const example = useMemo(() => {
    const [type, link] = Object.entries(draft.permalinks)[0] ?? []
    return (s: Strategy) => {
      const cfg = routingConfig(draftSettings({ ...draft, routing: { ...draft.routing, strategy: s } }, p.project.settings.sites, p.project.settings.preview), site)
      return cfg.languages.slice(0, 2).map((l) => {
        const pattern = link ? (link.localized?.[l.id] || link.pattern) : '/about'
        const inner = type ? pattern.replace(/\{(slug|path)\}/g, l.isDefault ? 'hello' : 'ahoj').replace('{_id}', 'id').replace('{yyyy}', '2026').replace('{mm}', '03').replace('{dd}', '09').replace('{category}', 'news') : pattern
        const placed = placePath(cfg, l, inner === '/' ? '' : inner)
        return (placed.origin ? new URL(placed.origin).host : '') + placed.path
      })
    }
  }, [draft, view, site])
  return (
    <RadioGroup value={draft.routing.strategy} onValueChange={(v) => onChange(v as Strategy)} className="grid gap-2 sm:grid-cols-2 2xl:grid-cols-4" aria-label="URL strategy">
      {STRATEGIES.map((s) => (
        <label key={s.id} className={cn('flex cursor-pointer flex-col gap-2 rounded-lg border p-3 transition-colors hover:bg-accent/40 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50',
          draft.routing.strategy === s.id && 'border-primary bg-primary/5')}>
          <span className="flex items-center gap-2 text-sm font-medium"><RadioGroupItem value={s.id} />{s.title}</span>
          <span className="text-xs text-muted-foreground">{s.text}</span>
          <span className="space-y-0.5">{example(s.id).map((x, i) => <code key={i} className="block truncate font-mono text-[11px]">{x}</code>)}</span>
        </label>
      ))}
    </RadioGroup>
  )
}

function Fallbacks({ draft, onChange, readOnly }: { draft: I18nSettings; onChange: (f: Record<string, string[]>) => void; readOnly: boolean }) {
  const f = draft.fallbacks ?? {}
  const ids = draft.languages.map((l) => l.id)
  const setChain = (lang: string, chain: string[]) => { const next = { ...f }; if (chain.length) next[lang] = chain; else delete next[lang]; onChange(next) }
  const others = draft.languages.filter((l) => l.id !== draft.defaultLanguage)
  if (!others.length) return <p className="text-sm text-muted-foreground">Add a second language to configure fallbacks.</p>
  return (
    <ul className="space-y-2 rounded-lg border p-3">
      {others.map((l) => {
        const chain = f[l.id] ?? []
        const options = ids.filter((x) => x !== l.id && !chain.includes(x) && x !== draft.defaultLanguage)
        return (
          <li key={l.id} className="flex flex-wrap items-center gap-1.5 text-sm">
            <span className="w-28 truncate"><span className="font-mono text-xs font-semibold uppercase">{l.id}</span> <span className="text-muted-foreground">{l.nativeName}</span></span>
            {chain.map((c, j) => (
              <span key={c} className="inline-flex items-center gap-1">
                <ChevronRight className="size-3.5 text-muted-foreground" />
                <span className="inline-flex h-6 items-center gap-1 rounded-md border bg-muted/40 pr-0.5 pl-1.5 font-mono text-xs uppercase">{c}
                  {!readOnly && <button type="button" className="rounded p-0.5 hover:bg-accent" aria-label={`Remove ${c} from ${l.id} fallbacks`} onClick={() => setChain(l.id, chain.filter((_, k) => k !== j))}><X className="size-3" /></button>}
                </span>
              </span>
            ))}
            {options.length > 0 && !readOnly && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="xs" aria-label={`Add a fallback for ${l.id}`}><Plus />{chain.length ? '' : 'fallback'}</Button></DropdownMenuTrigger>
                <DropdownMenuContent>{options.map((o) => <DropdownMenuItem key={o} onSelect={() => setChain(l.id, [...chain, o])}><span className="font-mono text-xs uppercase">{o}</span>{draft.languages.find((x) => x.id === o)?.title}</DropdownMenuItem>)}</DropdownMenuContent>
              </DropdownMenu>
            )}
            <ChevronRight className="size-3.5 text-muted-foreground" /><span className="font-mono text-xs text-muted-foreground uppercase">{draft.defaultLanguage}</span>
          </li>
        )
      })}
    </ul>
  )
}

function Domains({ draft, readOnly, issueAt, onChange }: { draft: I18nSettings; readOnly: boolean; issueAt: (p: string) => string[]; onChange: (d: Record<string, string>) => void }) {
  const domains = draft.routing.domains ?? {}
  const [open, setOpen] = useState(Object.keys(domains).length > 0)
  const set = (lang: string, v: string) => { const next = { ...domains }; if (v.trim()) next[lang] = v.trim(); else delete next[lang]; onChange(next) }
  return (
    <div className="rounded-lg border">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm font-medium hover:bg-accent/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
        <ChevronRight className={cn('size-4 transition-transform', open && 'rotate-90')} /><Globe2 className="size-4 text-muted-foreground" />Language domains
        <span className="ml-auto text-xs font-normal text-muted-foreground">{Object.keys(domains).length ? `${Object.keys(domains).length} set` : 'optional'}</span>
      </button>
      {open && (
        <div className="space-y-2 border-t px-3 py-3">
          <p className="text-xs text-muted-foreground">A language on its own domain (or subdomain) has no prefix there. The others use the strategy on the site URL.</p>
          {draft.languages.filter((l) => l.enabled).map((l) => {
            const err = issueAt(`i18n.routing.domains.${l.id}`)
            return (
              <div key={l.id} className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2">
                <label htmlFor={`dom-${l.id}`} className="truncate text-sm"><span className="font-mono text-xs font-semibold uppercase">{l.id}</span> <span className="text-muted-foreground">{l.nativeName}</span></label>
                <div>
                  <Input id={`dom-${l.id}`} value={domains[l.id] ?? ''} readOnly={readOnly} placeholder={l.id === draft.defaultLanguage ? 'Site URL' : `https://${l.prefix ?? l.id}.example.com`} className="h-8 font-mono text-xs"
                    aria-invalid={err.length > 0 || undefined} onChange={(e) => set(l.id, e.target.value)} />
                  {err.map((m) => <p key={m} className="mt-1 text-xs text-destructive">{m}</p>)}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** The document served at every language root. */
function FrontPage({ value, types, onChange, readOnly }: { value?: string; types: string[]; onChange: (id: string | undefined) => void; readOnly: boolean }) {
  const p = useProject()
  const [open, setOpen] = useState(false)
  const defs = p.schema.types.filter((t) => types.includes(t.name))
  const q = useQuery({
    queryKey: ['i18n-front', p.pid, p.ds, types.join()], enabled: types.length > 0, staleTime: 60_000,
    queryFn: () => p.papi.query<{ _id: string; _type: string; title?: unknown }[]>(p.ds, `*[_type in $types && !defined(_translationOf)] | order(_updatedAt desc)[0...200]{ _id, _type, "title": ${titleSelectExpr(defs)} }`, { types, lang: p.defaultLocale }, 'published'),
  })
  const current = q.data?.find((d) => d._id === value)
  const label = (d: { _id: string; title?: unknown }) => display(d.title, p.defaultLocale) || d._id
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2.5">
      <Home className="size-4 text-muted-foreground" />
      <div className="min-w-0 flex-1"><p className="text-sm font-medium">Front page</p><p className="text-xs text-muted-foreground">Served at each language root (<code>/</code>, <code>/de</code>); its own slug never appears in a URL.</p></div>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="sm" disabled={readOnly || !types.length} className="max-w-56 justify-between">
            <span className="truncate">{current ? label(current) : value ? value : 'None'}</span><ChevronRight className="rotate-90" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-72 p-0">
          <Command>
            <CommandInput placeholder="Search published documents…" />
            <CommandList className="max-h-64">
              <CommandEmpty>{q.isLoading ? 'Loading…' : 'Nothing found.'}</CommandEmpty>
              <CommandGroup>
                <CommandItem value="__none none" onSelect={() => { onChange(undefined); setOpen(false) }}><span className="text-muted-foreground">None</span></CommandItem>
                {q.data?.map((d) => (
                  <CommandItem key={d._id} value={`${label(d)} ${d._id}`} onSelect={() => { onChange(d._id); setOpen(false) }}>
                    <span className="min-w-0 flex-1 truncate">{label(d)}</span><code className="font-mono text-[10px] text-muted-foreground">{d._type}</code>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  )
}
