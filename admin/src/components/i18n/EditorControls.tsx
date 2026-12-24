// WS-C editor header/footer controls: sites picker (_sites), language badge + Translations menu, per-site preview.
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Braces, ChevronDown, Eye, Globe, Languages, Loader2, MonitorPlay, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import type { TypeDef } from '@/lib/types'
import { describeError } from '@/lib/api'
import { qk } from '@/lib/queries'
import { previewApi, postDraftMode, type DocPreviewTarget } from '@/lib/presentation' // TES-009
import { i18nApi, i18nKeys, isDocI18n, isPerSite, isSiteScoped, previewTargets, siteLocales, type TranslationCell } from '@/lib/sites'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { isPrivateDocument, isPrivateType } from '@/lib/forms' // WS-I; TES-455
import { translatePage } from '@/components/tree/translate' // TES-412
import { toastError } from '@/lib/toast'

const STATE_STYLE: Record<string, { dot: string; label: string }> = {
  source: { dot: 'bg-foreground', label: 'Source' },
  'up-to-date': { dot: 'bg-emerald-500', label: 'Up to date' },
  outdated: { dot: 'bg-amber-500', label: 'Outdated: the source changed since' },
  missing: { dot: 'border border-muted-foreground/60 bg-transparent', label: 'Missing' },
}
export const stateDot = (state: string) => STATE_STYLE[state]?.dot ?? 'bg-muted-foreground'
export const stateLabel = (state: string) => STATE_STYLE[state]?.label ?? state

type Props = { typeDef: TypeDef; id: string; doc: Record<string, any>; canWrite: boolean; onField: (name: string, v: unknown) => void }

/** Names of the types with a URL: a permalink pattern of the project or of one of its sites (the SEO plugin's rule). */
function routedTypes(settings: unknown): Set<string> {
  const out = new Set<string>()
  const add = (pl: unknown) => { if (pl && typeof pl === 'object') for (const [k, v] of Object.entries(pl)) if (v) out.add(k) }
  const st = settings as { i18n?: { permalinks?: unknown }; sites?: { i18n?: { permalinks?: unknown } }[] } | null | undefined
  add(st?.i18n?.permalinks)
  for (const site of Array.isArray(st?.sites) ? st.sites : []) add(site?.i18n?.permalinks)
  return out
}
/**
 * TES-826: the sites picker (the globe) is for website content. Not for a private type (form submissions, the team's
 * handbook) and, in a project that gives its types URLs (Settings › Languages & URLs), not for a type without one.
 */
export const websiteType = (typeDef: TypeDef, settings: unknown) => {
  if (isPrivateType(typeDef)) return false
  const routed = routedTypes(settings)
  return routed.size === 0 || routed.has(typeDef.name)
}
/** The editor header shows the sites picker for this type (site-scoped, not per site, website content, and the project has sites). */
export const hasSitesPicker = (typeDef: TypeDef, sites: unknown[], settings: unknown) => isSiteScoped(typeDef) && !isPerSite(typeDef) && sites.length > 0 && websiteType(typeDef, settings)
/** Which sites show the document, as the picker names them ("All sites", "No site", or their names). */
export function sitesLabel(doc: Record<string, any>, sites: { id: string; name: string }[]): string {
  const value: string[] = Array.isArray(doc._sites) ? doc._sites : []
  return value.length === 0 ? 'No site' : value.length === sites.length && value.every((v) => sites.some((s) => s.id === v)) ? 'All sites' : value.map((s) => sites.find((x) => x.id === s)?.name ?? s).join(', ')
}

/**
 * The sites picker and the language menu. TES-792: the editor shows them apart (`parts`): the language
 * stays a button, the sites picker opens from the Document panels menu (`sites`: its open state; the trigger stays as
 * the popover's anchor).
 */
export function DocumentSiteLangControls({ parts = 'all', sites, ...props }: Props & { parts?: 'all' | 'lang' | 'sites'; sites?: { open: boolean; onOpenChange: (o: boolean) => void } }) {
  const p = useProject()
  return <>
    {parts !== 'lang' && hasSitesPicker(props.typeDef, p.sites, p.project.settings) && <SitesPicker {...props} open={sites?.open} onOpenChange={sites?.onOpenChange} />}
    {parts !== 'sites' && isDocI18n(props.typeDef) && <TranslationsMenu {...props} />}
  </>
}

/** `_sites` editor: which sites show this document. At least one stays selected (unpublish to take it offline). */
function SitesPicker({ doc, canWrite, onField, open, onOpenChange }: Props & { open?: boolean; onOpenChange?: (o: boolean) => void }) {
  const p = useProject()
  if (!p.sites.length) return null
  const value: string[] = Array.isArray(doc._sites) ? doc._sites : []
  const unknown = value.filter((s) => !p.sites.some((x) => x.id === s))
  const toggle = (site: string, on: boolean) => {
    const next = on ? [...value, site] : value.filter((s) => s !== site)
    if (!next.length) return toast.warning('A document needs at least one site', { description: 'Unpublish it to take it off every site.' })
    onField('_sites', p.sites.map((s) => s.id).filter((s) => next.includes(s)).concat(unknown.filter((s) => next.includes(s))))
  }
  const label = value.length === 0 ? 'No site' : value.length === p.sites.length ? 'All sites' : value.map((s) => p.sites.find((x) => x.id === s)?.name ?? s).join(', ')
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tooltip><TooltipTrigger asChild><PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className={cn('max-w-44 gap-1.5 px-2', (value.length === 0 || unknown.length) && 'text-destructive')} aria-label={`Sites: ${label}`}>
          <Globe /><span className="hidden truncate @4xl/editor-header:inline">{label}</span>{/* TES-335: icon only in a narrow editor (the tooltip and label name it) */}
        </Button>
      </PopoverTrigger></TooltipTrigger><TooltipContent>Sites this document appears on: {label}</TooltipContent></Tooltip>
      <PopoverContent align="end" className="w-72 p-0">
        <div className="border-b px-3 py-2.5"><p className="text-sm font-medium">Sites</p><p className="text-xs text-muted-foreground">Published content shows on the selected sites.</p></div>
        <ul className="space-y-0.5 p-1.5">
          {p.sites.map((s) => (
            <li key={s.id}>
              <label className="flex cursor-pointer items-center gap-2.5 rounded-md p-2 hover:bg-accent">
                <Checkbox checked={value.includes(s.id)} disabled={!canWrite} onCheckedChange={(v) => toggle(s.id, v === true)} aria-label={s.name} />
                <span className="min-w-0 flex-1"><span className="block truncate text-sm">{s.name}</span><span className="block truncate text-xs text-muted-foreground">{s.url.replace(/^https?:\/\//, '')}</span></span>
              </label>
            </li>
          ))}
          {unknown.map((s) => <li key={s} className="px-2 py-1 text-xs text-destructive">Unknown site “{s}” (removed from settings)</li>)}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

/** Language badge + menu listing every locale: open an existing translation or create a linked draft. */
function TranslationsMenu({ typeDef, id, doc }: Props) {
  const p = useProject()
  // A translation is a document of its own: who may make one is not decided by the document that is open (TES-583).
  const canMake = (l: string) => p.can('content:write') && p.canCreateType(typeDef.name) && p.canWriteLocale(l)
  const qc = useQueryClient()
  const navigate = useNavigate()
  const api = i18nApi(p.papi)
  const [busy, setBusy] = useState<string | null>(null)
  const q = useQuery({ queryKey: i18nKeys.group(p.pid, p.ds, id), queryFn: () => api.group(p.ds, id), retry: false })
  const lang = String(doc._lang ?? p.defaultLocale)
  const group = q.data?.group
  // Offer the locales of the document's sites (if they restrict their languages), else all project locales.
  const docSites = Array.isArray(doc._sites) ? p.sites.filter((s) => doc._sites.includes(s.id)) : []
  const offered = docSites.length && docSites.every((s) => s.i18n?.languages?.length) ? p.locales.filter((l) => docSites.some((s) => siteLocales(p.locales, s).some((x) => x.id === l.id))) : p.locales
  const cells = offered.map((l) => ({ locale: l, cell: (group?.translations[l.id] ?? null) as TranslationCell | null }))
  const outdated = group?.outdated.length ?? 0
  const create = async (target: string, copyTranslatable: boolean) => {
    setBusy(target)
    try {
      // TES-412: a page of a translatable tree asks what to do when its parent is not translated yet.
      const r = await translatePage(p, typeDef, id, target, { copyTranslatable })
      if (!r) return
      if (typeDef.tree) qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds, typeDef.name] })
      const newId = (r.results.find((x) => x.operation === 'create')?.id ?? '').replace(/^drafts\./, '')
      qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds, typeDef.name] })
      qc.invalidateQueries({ queryKey: ['translations', p.pid, p.ds] })
      qc.invalidateQueries({ queryKey: qk.overview(p.pid, p.ds) })
      toast.success(`${p.locales.find((l) => l.id === target)?.title ?? target} translation created`, { description: copyTranslatable ? 'Started from the source text.' : 'Text fields are empty; images, references and dates were copied.' })
      if (newId) navigate(p.to('content', typeDef.name, newId))
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  return (
    <DropdownMenu>
      <Tooltip><TooltipTrigger asChild><DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5 px-2" aria-label={`Language ${lang}. Translations`}>
          <Languages /><span className="font-mono text-xs font-semibold uppercase">{lang}</span>
          {group && <span className="hidden text-xs text-muted-foreground tabular-nums @4xl/editor-header:inline">{Object.values(group.translations).filter(Boolean).length}/{offered.length}</span>}
          {outdated > 0 && <span className="size-1.5 rounded-full bg-amber-500" aria-label={`${outdated} outdated`} />}
          <ChevronDown className="size-3.5 opacity-50" />
        </Button>
      </DropdownMenuTrigger></TooltipTrigger><TooltipContent>{doc._translationOf ? `Translation of ${doc._translationOf}` : 'Source document'} · Translations</TooltipContent></Tooltip>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel className="flex items-center justify-between text-xs text-muted-foreground">Translations{q.isLoading && <Loader2 className="size-3 animate-spin" />}</DropdownMenuLabel>
        {q.error ? <p className="px-2 py-1.5 text-xs text-destructive">{describeError(q.error).title}</p> : cells.map(({ locale, cell }) => {
          const state = cell?.state ?? 'missing'
          const current = cell?.id === id || (!cell && locale.id === lang)
          return cell ? (
            <DropdownMenuItem key={locale.id} disabled={current} onSelect={() => navigate(p.to('content', typeDef.name, cell.id))}>
              <span className={cn('size-2 shrink-0 rounded-full', stateDot(state))} />
              <span className="w-7 font-mono text-xs font-semibold uppercase">{locale.id}</span>
              <span className="min-w-0 flex-1 truncate">{cell.title || locale.title}</span>
              <span className="text-[10px] text-muted-foreground">{current ? 'this' : state === 'outdated' ? 'outdated' : cell.status}</span>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem key={locale.id} disabled={!canMake(locale.id) || !!busy} onSelect={(e) => { e.preventDefault(); create(locale.id, false) }}>
              <span className={cn('size-2 shrink-0 rounded-full', stateDot('missing'))} />
              <span className="w-7 font-mono text-xs font-semibold uppercase">{locale.id}</span>
              <span className="flex-1 text-muted-foreground">{locale.title}</span>
              {busy === locale.id ? <Loader2 className="animate-spin" /> : canMake(locale.id) && <span className="flex items-center gap-1 text-xs"><Plus className="size-3" />Create</span>}
            </DropdownMenuItem>
          )
        })}
        {cells.some((c) => !c.cell && canMake(c.locale.id)) && <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Start from the source text instead</DropdownMenuLabel>
          <div className="flex flex-wrap gap-1 px-2 pb-2">
            {cells.filter((c) => !c.cell && canMake(c.locale.id)).map((c) => (
              <Button key={c.locale.id} size="xs" variant="outline" disabled={!!busy} className="font-mono uppercase" onClick={() => create(c.locale.id, true)}>{c.locale.id}</Button>
            ))}
          </div>
        </>}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild><Link to={p.to('translations', 'status', typeDef.name)}><Languages />Translation status of all {typeDef.title ?? typeDef.name}</Link></DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * Preview on the document's sites. TES-009: "Presentation" opens the site next to the editor; "Open on …" opens the
 * page in a new tab in draft mode by posting a short-lived token to the site's draft-mode route (never a secret in a URL).
 */
export function PreviewButton({ typeDef, id, doc, locale, onInspect }: { typeDef: TypeDef; id: string; doc: Record<string, any>; locale: string; /** Opens Inspect (the raw JSON), also in the document menu and on ⌘⌥I. */ onInspect?: () => void }) {
  const p = useProject()
  const [menuOpen, setMenuOpen] = useState(false)
  const lang = String(doc._lang ?? locale)
  // Fetched when the menu opens, so a click can open the tab synchronously (popup blockers).
  const ready = useQuery({
    queryKey: ['preview', p.pid, p.ds, 'open', id, lang], enabled: menuOpen, staleTime: 60_000, retry: false,
    queryFn: async () => {
      const api = previewApi(p.pid, p.ds)
      const [targets, token] = await Promise.all([api.doc(id, { lang }), api.token().catch(() => null)])
      return { targets: targets.targets, token }
    },
  })
  const docSites: string[] | undefined = isSiteScoped(typeDef) && Array.isArray(doc._sites) ? doc._sites : undefined
  const targets = previewTargets(p.project.settings, docSites, p.site)
  // TES-163: private documents (form submissions; TES-455: private documents of any type) never reach the website.
  if (!targets.length || isPrivateDocument(typeDef, doc)) return null
  // Projects that configure URLs (Settings → Languages & URLs) only preview types that have a URL pattern;
  // guessing "/<slug>" for the rest (authors, settings) opens pages the site does not have.
  const permalinks = p.project.settings.i18n?.permalinks
  if (permalinks && Object.keys(permalinks).length && !permalinks[typeDef.name]) {
    return (
      <Tooltip><TooltipTrigger asChild><span tabIndex={0}><Button variant="ghost" size="sm" disabled aria-label="Preview"><Eye /><span className="hidden @2xl/editor-footer:inline">Preview</span></Button></span></TooltipTrigger>
        <TooltipContent className="max-w-64">{typeDef.title ?? typeDef.name} has no URL on the website. Add a URL pattern in Settings › Languages &amp; URLs to preview it.</TooltipContent></Tooltip>
    )
  }
  const site = p.site && targets.some((t) => t.site === p.site) ? p.site : targets[0].site
  const presentation = p.to('presentation') + '?' + new URLSearchParams({ id, type: typeDef.name, ...(site ? { site } : {}) })
  const openOn = (t: DocPreviewTarget) => {
    const token = ready.data?.token
    if (t.previewUrl && token) postDraftMode(t.previewUrl, '_blank', { secret: token.token })
    else if (t.pageUrl) {
      window.open(t.pageUrl, '_blank', 'noopener,noreferrer')
      if (!token) toast.info('No preview secret is set, so the site shows the published page')
    } else toast.error(t.reason ?? 'This document has no page on the site')
  }
  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" aria-label="Preview"><Eye /><span className="hidden @2xl/editor-footer:inline">Preview</span><ChevronDown className="size-3.5 opacity-50" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="min-w-56">
        <DropdownMenuItem asChild><Link to={presentation}><MonitorPlay />Presentation<span className="ml-auto text-xs text-muted-foreground">side by side</span></Link></DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs text-muted-foreground">Open in a new tab</DropdownMenuLabel>
        {ready.isLoading && <div className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />Finding the page…</div>}
        {ready.error && <div className="px-2 py-1.5 text-sm text-destructive">{describeError(ready.error).title}</div>}
        {ready.data?.targets.map((t) => (
          <DropdownMenuItem key={t.site || 'default'} disabled={!t.pageUrl} onSelect={() => openOn(t)} title={t.reason}>
            <Globe />{t.site ? t.label : 'Website'}{!t.pageUrl && <span className="ml-auto text-xs text-muted-foreground">no page</span>}
          </DropdownMenuItem>
        ))}
        {onInspect && <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onInspect} data-testid="preview-inspect"><Braces />Raw data (JSON)<DropdownMenuShortcut>⌘⌥I</DropdownMenuShortcut></DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
