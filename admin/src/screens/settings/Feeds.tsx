// TES-557, TES-891: Settings › Feeds (the feeds module), everything a project publishes as a feed, in two tabs: Website
// feeds and Custom feeds (CustomFeeds.tsx). RSS, Atom and JSON Feed of the website: which types have a feed
// (opt-in; the schema's options.feed: false and private types show their switch disabled with the reason), each
// feed's items, full text and title, the site-wide feed, term and author feeds, every feed's URL and, under Advanced
// (TES-963), where feeds are served, per-site overrides and the WebSub hub. Server: GET/PATCH /v1/projects/:pid/feeds
// (src/server/routes/feeds.ts); agents: get_settings / update_settings { section: "feeds" }.
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, ExternalLink, Loader2, Rss, SlidersHorizontal } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CopyButton, EmptyState, ErrorState, SectionCard } from '@/components/app/common'
import { ReadOnlyNotice, SettingsHeader } from './shared'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { CustomFeeds } from './CustomFeeds'
import { SaveBar } from '@/components/app/SaveBar'
import { Advanced } from '@/components/app/Advanced'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { andList } from '@/lib/format'

type Format = 'rss' | 'atom' | 'json'
type Served = 'website' | 'separe'
const FORMAT_LABEL: Record<Format, string> = { rss: 'RSS 2.0', atom: 'Atom 1.0', json: 'JSON Feed 1.1' }
interface TypeSettings { enabled?: boolean; limit?: number; fullContent?: boolean; title?: string; description?: string }
interface Settings {
  formats?: Format[]; limit?: number; fullContent?: boolean; title?: string; description?: string; siteFeed?: boolean; terms?: boolean; authors?: boolean
  hub?: string; servedFrom?: Served; types?: Record<string, TypeSettings>; sites?: SiteSettings[]
}
interface SiteSettings { site: string; enabled?: boolean; servedFrom?: Served; title?: string; description?: string; types?: Record<string, { enabled?: boolean }> }
interface TypeState {
  type: string; title: string; enabled: boolean; source: 'default' | 'schema' | 'settings' | 'site'; unavailable?: 'private' | 'locked' | 'no_urls'; reason?: string
  limit: number; fullContent: boolean; feedTitle?: string; schema: false | Record<string, unknown> | null
}
interface FeedUrl { url: string; website: string | null; separe: string; type: string }
interface ListedFeed { key: string; scope: 'site' | 'type' | 'term' | 'author'; lang: string; tag: string; type?: string; title: string; urls: Partial<Record<Format, FeedUrl>> }
interface SiteView { site: string; name: string; url: string | null; enabled: boolean; servedFrom: Served; feeds: ListedFeed[]; counts: Record<'site' | 'type' | 'term' | 'author', number> }
interface FeedsView {
  dataset: string; settings: Settings; formats: Format[]; limits: { default: number; max: number }
  effective: { formats: Format[]; limit: number; fullContent: boolean; siteFeed: boolean; terms: boolean; authors: boolean; hub: string | null; servedFrom: Served }
  types: TypeState[]; sites: SiteView[]; websub: { hub: string | null; sent: number; failed: number; lastAt: string | null; lastError: string | null }
}

const feedsKey = (pid: string) => ['feeds', pid] as const
const SOURCE: Record<TypeState['source'], string> = { default: '', schema: 'On in the schema', settings: '', site: 'Per site' }

const PAGE_TEXT = {
  website: 'RSS, Atom and JSON feeds of the website\'s content, for feed readers, aggregators and newsletters. A type has a feed only when you switch it on.',
  custom: 'One type as XML, JSON or CSV with the elements or columns you name.',
}

export function FeedsSettings({ page }: { page: keyof typeof PAGE_TEXT }) {
  const p = useProject()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: feedsKey(p.pid), queryFn: () => p.papi.get<FeedsView>('/feeds') })
  const [busy, setBusy] = useState<string | null>(null)
  const admin = p.can('admin') && !p.project.archivedAt
  const header = <SettingsHeader title="Feeds" description={PAGE_TEXT[page]} />
  if (q.error) return <div className="space-y-6">{header}<ErrorState error={q.error} onRetry={() => q.refetch()} /></div>
  const v = q.data
  if (!v) return <div className="space-y-6">{header}<div className="space-y-3" aria-busy="true" aria-label="Loading feed settings"><Skeleton className="h-56" /><Skeleton className="h-40" /><Skeleton className="h-32" /></div></div>

  const save = async (what: string, body: Record<string, unknown>, done: string) => {
    setBusy(what)
    try {
      const r = await p.papi.send<FeedsView>('/feeds', { method: 'PATCH', body })
      qc.setQueryData(feedsKey(p.pid), r)
      toast.success(done)
      return true
    } catch (e) { toastError(e); return false } finally { setBusy(null) }
  }
  const disabled = !admin || !!busy
  const anyOn = v.types.some((t) => t.enabled)
  // A type that cannot have a feed is folded away, unless someone switched it on: that has no effect until it is fixed.
  const isFolded = (t: TypeState) => !!t.unavailable && !v.settings.types?.[t.type]?.enabled
  const shown = v.types.filter((t) => !isFolded(t))
  const folded = v.types.filter(isFolded)
  const siteRules = v.settings.sites?.length ?? 0
  return (
    <div className="space-y-6" data-testid="feeds-settings">
      {header}
      <ReadOnlyNotice />
      {v.sites.some((s) => !s.url) && (
        <Alert data-testid="feed-no-url"><AlertTitle>A site has no URL</AlertTitle>
          <AlertDescription>Feeds need absolute links. Add the site's address in <Link to={p.to('settings', 'websites')} className="underline underline-offset-4">Settings › Websites</Link>.</AlertDescription></Alert>
      )}
      {page === 'custom' && <CustomFeeds />}
      {page === 'website' && <>
        <SectionCard id="feed-types" title="Feeds per type" description="Each switched-on type has its own feed under its archive path (for example /blog/feed.xml), and its items are in the site-wide feed." bodyClassName="p-0 sm:p-0">
          {v.types.length === 0 ? <div className="p-4"><EmptyState icon={Rss} title="No document types yet">Add a document type with a permalink, then switch its feed on here.</EmptyState></div> : (
            <ul className="divide-y" data-testid="feed-types">
              {shown.map((t) => <TypeRow key={t.type} t={t} max={v.limits.max} disabled={disabled} busy={busy === `type:${t.type}`} save={save} />)}
              {folded.length > 0 && <UnavailableTypes types={folded} />}
            </ul>
          )}
        </SectionCard>
        <SiteFeedCard v={v} disabled={disabled} busy={busy} save={save} />
        <SectionCard id="feed-urls" title="Feed URLs" description="Where readers find each feed. Term and author feeds live under their pages (for example /topics/design/feed.xml).">
          {!anyOn ? <EmptyState size="compact" icon={Rss} title="No feeds yet">Switch a type on above to get its feed and the site-wide feed.</EmptyState> : (
            <div className="space-y-6" data-testid="feed-urls">
              {v.sites.map((s) => <SiteUrls key={s.site || '-'} s={s} multi={v.sites.length > 1} />)}
            </div>
          )}
        </SectionCard>
        <Advanced card title="Advanced" hint="Where feeds are served, settings per site, WebSub" testId="feeds-advanced"
          inUse={v.effective.servedFrom !== 'website' || siteRules > 0 || !!v.settings.hub}>
          <ServedBlock v={v} disabled={disabled} save={save} />
          <HubBlock v={v} disabled={disabled} busy={busy === 'hub'} save={save} />
        </Advanced>
      </>}
    </div>
  )
}

/** The types that cannot have a feed, in one line; the names and reasons on demand. */
function UnavailableTypes({ types }: { types: TypeState[] }) {
  const [open, setOpen] = useState(false)
  return (
    <li>
      <Collapsible open={open} onOpenChange={setOpen} data-testid="feed-types-unavailable">
        <CollapsibleTrigger className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm text-muted-foreground outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset sm:px-5">
          <ChevronRight className={cn('size-4 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />
          {types.length} {types.length === 1 ? 'type' : 'types'} cannot have a feed
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="space-y-2 px-4 pb-3 pl-10 sm:px-5 sm:pl-11">
            {types.map((t) => (
              <li key={t.type} data-type={t.type} className="text-xs text-muted-foreground">
                <span className="text-sm text-foreground">{t.title}</span> <code className="font-mono">{t.type}</code>
                <p data-testid="feed-type-reason">{t.reason}</p>
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

/** One titled block of the Advanced section. */
function Block({ id, title, description, children }: { id: string; title: string; description: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="min-w-0 space-y-4">
      <div className="space-y-1"><h3 id={id} className="text-sm font-medium">{title}</h3><p className="text-sm text-muted-foreground">{description}</p></div>
      {children}
    </section>
  )
}

type Save = (what: string, body: Record<string, unknown>, done: string) => Promise<boolean>

function TypeRow({ t, max, disabled, busy, save }: { t: TypeState; max: number; disabled: boolean; busy: boolean; save: Save }) {
  const [limit, setLimit] = useState(String(t.limit))
  const [title, setTitle] = useState(t.feedTitle ?? '')
  useEffect(() => { setLimit(String(t.limit)); setTitle(t.feedTitle ?? '') }, [t.limit, t.feedTitle])
  const n = Number(limit)
  const limitOk = Number.isInteger(n) && n >= 1 && n <= max
  const patch = (x: TypeSettings, done: string) => save(`type:${t.type}`, { types: { [t.type]: x } }, done)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!limitOk) return
    void patch({ limit: n, title: title.trim() || null } as TypeSettings, `${t.title}: feed saved`)
  }
  const id = `feed-${t.type}`
  return (
    <li className="space-y-3 px-4 py-3 sm:px-5" data-type={t.type}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Label htmlFor={id} className="text-sm font-medium">{t.title}</Label>
            <code className="font-mono text-xs text-muted-foreground">{t.type}</code>
            {SOURCE[t.source] && t.enabled && <Badge variant="secondary">{SOURCE[t.source]}</Badge>}
            {busy && <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-label="Saving" />}
          </div>
          {t.unavailable && <p id={`${id}-reason`} className="text-xs text-muted-foreground" data-testid="feed-type-reason">{t.reason}</p>}
        </div>
        <Switch id={id} checked={t.enabled} disabled={disabled || !!t.unavailable} aria-describedby={t.unavailable ? `${id}-reason` : undefined}
          onCheckedChange={(x) => void patch({ enabled: x }, x ? `${t.title} has a feed` : `${t.title} has no feed`)} data-testid={`feed-type-${t.type}`} />
      </div>
      {t.enabled && (
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-[7rem_minmax(0,1fr)_auto] sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-limit`} className="text-xs">Items</Label>
            <Input id={`${id}-limit`} type="number" min={1} max={max} value={limit} disabled={disabled} onChange={(e) => setLimit(e.target.value)} aria-invalid={!limitOk || undefined} data-testid={`feed-limit-${t.type}`} />
          </div>
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor={`${id}-title`} className="text-xs">Feed title</Label>
            <Input id={`${id}-title`} value={title} maxLength={200} placeholder={`${t.title} (and the site's name)`} disabled={disabled} onChange={(e) => setTitle(e.target.value)} data-testid={`feed-title-${t.type}`} />
          </div>
          <Button type="submit" variant="outline" size="sm" disabled={disabled || !limitOk || (n === t.limit && title.trim() === (t.feedTitle ?? ''))} data-testid={`feed-save-${t.type}`}>Save</Button>
          <div className="flex items-center gap-2 sm:col-span-3">
            <Switch id={`${id}-full`} checked={t.fullContent} disabled={disabled} onCheckedChange={(x) => void patch({ fullContent: x }, x ? `${t.title}: full text in the feed` : `${t.title}: summaries in the feed`)} data-testid={`feed-full-${t.type}`} />
            <Label htmlFor={`${id}-full`} className="text-sm font-normal">Full text <span className="text-muted-foreground">(otherwise the summary)</span></Label>
          </div>
        </form>
      )}
    </li>
  )
}

function SiteFeedCard({ v, disabled, busy, save }: { v: FeedsView; disabled: boolean; busy: string | null; save: Save }) {
  const s = v.settings
  const e = v.effective
  const [title, setTitle] = useState(s.title ?? '')
  const [description, setDescription] = useState(s.description ?? '')
  const [limit, setLimit] = useState(String(e.limit))
  useEffect(() => { setTitle(s.title ?? ''); setDescription(s.description ?? ''); setLimit(String(e.limit)) }, [s.title, s.description, e.limit])
  const n = Number(limit)
  const limitOk = Number.isInteger(n) && n >= 1 && n <= v.limits.max
  const changed = title.trim() !== (s.title ?? '') || description.trim() !== (s.description ?? '') || n !== e.limit
  const submit = (ev: FormEvent) => { ev.preventDefault(); if (limitOk) void save('site', { title: title.trim() || null, description: description.trim() || null, limit: n }, 'Feed settings saved') }
  const toggle = (key: 'siteFeed' | 'terms' | 'authors' | 'fullContent', x: boolean, done: string) => void save(key, { [key]: x }, done)
  // TES-963: every feed is served in all formats; a project that stored fewer sees which, and can go back to all.
  const fewer = e.formats.length < v.formats.length
  return (
    <SectionCard id="feed-site" title="Site-wide feed and defaults" description="The feed of every switched-on type at /feed.xml, and the defaults of every feed.">
      <div className="space-y-5">
        <ToggleRow id="feed-sitefeed" label="Site-wide feed" help="/feed.xml, /feed.atom and /feed.json with the newest items of every switched-on type." checked={e.siteFeed} disabled={disabled} onChange={(x) => toggle('siteFeed', x, x ? 'The site-wide feed is on' : 'The site-wide feed is off')} />
        <ToggleRow id="feed-terms" label="A feed per term" help="Every taxonomy term page gets a feed of the items tagged with it (a parent term includes its children)." checked={e.terms} disabled={disabled} onChange={(x) => toggle('terms', x, x ? 'Term feeds are on' : 'Term feeds are off')} />
        <ToggleRow id="feed-authors" label="A feed per author" help="Every author page gets a feed of that author's items." checked={e.authors} disabled={disabled} onChange={(x) => toggle('authors', x, x ? 'Author feeds are on' : 'Author feeds are off')} />
        <ToggleRow id="feed-full" label="Full text by default" help="Items carry the whole text as HTML. A type's own switch above wins." checked={e.fullContent} disabled={disabled} onChange={(x) => toggle('fullContent', x, x ? 'Feeds carry the full text' : 'Feeds carry summaries')} />
        {fewer && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2" data-testid="feed-formats">
            <div className="min-w-0 space-y-1"><p className="text-sm font-medium">Formats</p>
              <p className="text-xs text-muted-foreground">Only {andList(e.formats.map((f) => FORMAT_LABEL[f]))} {e.formats.length === 1 ? 'is' : 'are'} served. Readers pick the format they know, so serving all of them costs nothing.</p></div>
            <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => void save('formats', { formats: null }, 'Every feed is served in all formats')} data-testid="feed-formats-all">{busy === 'formats' && <Loader2 className="animate-spin" />}Serve all formats</Button>
          </div>
        )}
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="feed-site-title">Title</Label>
            <Input id="feed-site-title" value={title} maxLength={200} placeholder={v.sites[0]?.name ?? 'The site\'s name'} disabled={disabled} onChange={(ev) => setTitle(ev.target.value)} data-testid="feed-site-title" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="feed-site-limit">Items per feed</Label>
            <Input id="feed-site-limit" type="number" min={1} max={v.limits.max} value={limit} disabled={disabled} onChange={(ev) => setLimit(ev.target.value)} aria-invalid={!limitOk || undefined} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="feed-site-description">Description</Label>
            <Input id="feed-site-description" value={description} maxLength={1000} placeholder="What the feed is about" disabled={disabled} onChange={(ev) => setDescription(ev.target.value)} />
          </div>
          <div className="flex sm:col-span-2"><SaveBar variant="inline" dirty={changed} saving={busy === 'site'} disabled={disabled || !limitOk} shortcut={false} saveTestId="feed-site-save"
            onReset={() => { setTitle(s.title ?? ''); setDescription(s.description ?? ''); setLimit(String(e.limit)) }} /></div>
        </form>
      </div>
    </SectionCard>
  )
}

function ToggleRow({ id, label, help, checked, disabled, onChange }: { id: string; label: string; help: string; checked: boolean; disabled: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 space-y-1"><Label htmlFor={id}>{label}</Label><p className="text-xs text-muted-foreground">{help}</p></div>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} data-testid={id} />
    </div>
  )
}

function ServedBlock({ v, disabled, save }: { v: FeedsView; disabled: boolean; save: Save }) {
  const served = v.effective.servedFrom
  const sites = v.settings.sites ?? []
  const [editing, setEditing] = useState<string | null>(null)
  const setSite = (site: string, patch: Partial<Record<keyof Omit<SiteSettings, 'site'>, unknown>>, done = 'Saved') => {
    const cur = sites.find((s) => s.site === site) ?? { site }
    const next = Object.fromEntries(Object.entries({ ...cur, ...patch }).filter(([, x]) => x !== null && x !== undefined && x !== '')) as unknown as SiteSettings
    const list = [...sites.filter((s) => s.site !== site), ...(Object.keys(next).length > 1 ? [next] : [])]
    return save(`site:${site}`, { sites: list.length ? list : null }, done)
  }
  const edited = v.sites.find((s) => s.site === editing)
  return (
    <Block id="feed-served-title" title="Where feeds are served" description="Self links and WebSub topics use this address, for custom feeds too. Item links always point at the website.">
      <div className="space-y-5">
        <RadioGroup value={served} disabled={disabled} aria-label="Where feeds are served" data-testid="feed-served"
          onValueChange={(x) => void save('served', { servedFrom: x }, x === 'separe' ? 'Feeds are served by Separe' : 'Feeds are served by the website')}>
          {([['website', 'The website', 'The website serves /feed.xml with the SDK helper or a rewrite to Separe. Recommended.'], ['separe', 'Separe', 'Readers use Separe\'s feed URLs directly; the website only links to them.']] as const).map(([id, label, help]) => (
            <div key={id} className="flex items-start gap-2.5">
              <RadioGroupItem id={`feed-served-${id}`} value={id} className="mt-0.5" />
              <Label htmlFor={`feed-served-${id}`} className="block font-normal leading-snug"><span className="font-medium">{label}</span><span className="block text-xs text-muted-foreground">{help}</span></Label>
            </div>
          ))}
        </RadioGroup>
        {v.sites.length > 1 && (
          <div className="space-y-2">
            <div className="text-sm font-medium">Per site</div>
            <ul className="divide-y rounded-md border" data-testid="feed-sites">
              {v.sites.map((s) => {
                const own = sites.find((x) => x.site === s.site)
                return (
                  <li key={s.site} className="flex flex-wrap items-center gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1"><div className="truncate text-sm font-medium">{s.name}</div><div className="truncate text-xs text-muted-foreground">{s.url ?? 'No URL'}</div></div>
                    <Select value={own?.servedFrom ?? 'inherit'} disabled={disabled} onValueChange={(x) => void setSite(s.site, { servedFrom: x === 'inherit' ? null : x as Served })}>
                      <SelectTrigger className="w-40" aria-label={`Where ${s.name}'s feeds are served`}><SelectValue /></SelectTrigger>
                      <SelectContent><SelectItem value="inherit">As above</SelectItem><SelectItem value="website">The website</SelectItem><SelectItem value="separe">Separe</SelectItem></SelectContent>
                    </Select>
                    <div className="flex items-center gap-2">
                      <Switch id={`feed-site-on-${s.site}`} checked={s.enabled} disabled={disabled} onCheckedChange={(x) => void setSite(s.site, { enabled: x ? null : false })} />
                      <Label htmlFor={`feed-site-on-${s.site}`} className="text-sm font-normal">Feeds</Label>
                    </div>
                    <Button type="button" variant="ghost" size="sm" disabled={disabled || !s.enabled} onClick={() => setEditing(s.site)} aria-label={`Customize ${s.name}'s feeds`} data-testid={`feed-site-edit-${s.site}`}>
                      <SlidersHorizontal />Customize{own && (own.title || own.description || Object.keys(own.types ?? {}).length) ? <Badge variant="secondary" className="ml-1">Own</Badge> : null}
                    </Button>
                  </li>
                )
              })}
            </ul>
          </div>
        )}
      </div>
      {edited && <SiteFeedDialog key={edited.site} site={edited} own={sites.find((x) => x.site === edited.site)} types={v.types} disabled={disabled}
        onClose={() => setEditing(null)} onSave={async (patch) => { if (await setSite(edited.site, patch, `${edited.name}: feeds saved`)) setEditing(null) }} />}
    </Block>
  )
}

type TypeChoice = 'inherit' | 'on' | 'off'

/** A site's own feed title, description and type switches (`settings.feeds.sites[]`); empty fields inherit the project's. */
function SiteFeedDialog({ site, own, types, disabled, onClose, onSave }: {
  site: SiteView; own: SiteSettings | undefined; types: TypeState[]; disabled: boolean
  onClose: () => void; onSave: (patch: { title: string | null; description: string | null; types: Record<string, { enabled: boolean }> | null }) => Promise<void>
}) {
  const [title, setTitle] = useState(own?.title ?? '')
  const [description, setDescription] = useState(own?.description ?? '')
  const [choice, setChoice] = useState<Record<string, TypeChoice>>(() => Object.fromEntries(types.map((t) => {
    const e = own?.types?.[t.type]?.enabled
    return [t.type, e === undefined ? 'inherit' : e ? 'on' : 'off']
  })))
  const [saving, setSaving] = useState(false)
  const submit = async (ev: FormEvent) => {
    ev.preventDefault()
    setSaving(true)
    // Keep the site's other per-type values (limit, title: API and MCP); only `enabled` is set here.
    const next: Record<string, Record<string, unknown>> = {}
    for (const [type, cur] of Object.entries(own?.types ?? {})) { const { enabled: _e, ...rest } = cur as Record<string, unknown>; if (Object.keys(rest).length) next[type] = rest }
    for (const [type, c] of Object.entries(choice)) if (c !== 'inherit') next[type] = { ...next[type], enabled: c === 'on' }
    try { await onSave({ title: title.trim() || null, description: description.trim() || null, types: Object.keys(next).length ? next as Record<string, { enabled: boolean }> : null }) } finally { setSaving(false) }
  }
  const id = `feed-site-${site.site}`
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose() }}>
      <DialogContent className="sm:max-w-lg" data-testid="feed-site-dialog">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Feeds of {site.name}</DialogTitle>
            <DialogDescription>Empty fields and types set to "As above" follow the project's settings.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-title`}>Title</Label>
            <Input id={`${id}-title`} value={title} maxLength={200} placeholder={site.name} disabled={disabled} onChange={(e) => setTitle(e.target.value)} data-testid="feed-site-dialog-title" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-description`}>Description</Label>
            <Input id={`${id}-description`} value={description} maxLength={1000} placeholder="What this site's feeds are about" disabled={disabled} onChange={(e) => setDescription(e.target.value)} />
          </div>
          {types.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Types on this site</legend>
              <ul className="max-h-72 divide-y overflow-y-auto rounded-md border" data-testid="feed-site-types">
                {types.map((t) => (
                  <li key={t.type} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm">{t.title}</div>
                      {t.unavailable && <p id={`${id}-${t.type}-reason`} className="text-xs text-muted-foreground">{t.reason}</p>}
                    </div>
                    <Select value={t.unavailable ? 'off' : choice[t.type]} disabled={disabled || !!t.unavailable} onValueChange={(x) => setChoice((c) => ({ ...c, [t.type]: x as TypeChoice }))}>
                      <SelectTrigger className="w-40" aria-label={`${t.title} on ${site.name}`} aria-describedby={t.unavailable ? `${id}-${t.type}-reason` : undefined} data-testid={`feed-site-type-${t.type}`}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="inherit">As above ({t.enabled ? 'on' : 'off'})</SelectItem>
                        <SelectItem value="on">On</SelectItem>
                        <SelectItem value="off">Off</SelectItem>
                      </SelectContent>
                    </Select>
                  </li>
                ))}
              </ul>
            </fieldset>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button type="submit" disabled={disabled || saving} data-testid="feed-site-dialog-save">{saving && <Loader2 className="animate-spin" />}Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function HubBlock({ v, disabled, busy, save }: { v: FeedsView; disabled: boolean; busy: boolean; save: Save }) {
  const [hub, setHub] = useState(v.settings.hub ?? '')
  useEffect(() => { setHub(v.settings.hub ?? '') }, [v.settings.hub])
  const value = hub.trim()
  const ok = !value || /^https?:\/\/\S+$/i.test(value)
  const submit = (e: FormEvent) => { e.preventDefault(); if (ok) void save('hub', { hub: value || null }, value ? 'WebSub hub saved: publishes ping it' : 'WebSub is off') }
  const w = v.websub
  return (
    <Block id="feed-websub-title" title="WebSub" description="Tell a hub about every publish, so readers that subscribe there get new items at once instead of polling.">
      <form onSubmit={submit} className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="feed-hub">Hub URL</Label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input id="feed-hub" type="url" value={hub} placeholder="https://pubsubhubbub.appspot.com/" disabled={disabled} onChange={(e) => setHub(e.target.value)} aria-invalid={!ok || undefined} className="min-w-0" data-testid="feed-hub" />
            <Button type="submit" variant="outline" size="sm" disabled={disabled || !ok || value === (v.settings.hub ?? '')} data-testid="feed-hub-save">{busy && <Loader2 className="animate-spin" />}Save</Button>
          </div>
          <p className="text-xs text-muted-foreground">Empty: no WebSub. The hub must be a public address.</p>
        </div>
        {w.hub && (
          <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]" data-testid="feed-websub-stats">
            <dt className="text-muted-foreground">Pings sent</dt><dd className="tabular-nums">{w.sent}</dd>
            <dt className="text-muted-foreground">Failed</dt><dd className="tabular-nums">{w.failed}{w.lastError ? <span className="text-muted-foreground"> · last: {w.lastError}</span> : null}</dd>
          </dl>
        )}
      </form>
    </Block>
  )
}

function SiteUrls({ s, multi }: { s: SiteView; multi: boolean }) {
  return (
    <div className="space-y-2">
      {multi && <h3 className="text-sm font-medium">{s.name}</h3>}
      {!s.enabled ? <p className="text-sm text-muted-foreground">Feeds are off for this site.</p> : (
        <ul className="divide-y rounded-md border">
          {s.feeds.map((f) => (
            <li key={f.key} className="space-y-1.5 px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-2"><span className="text-sm font-medium">{f.title}</span><Badge variant="outline">{f.tag}</Badge></div>
              {(Object.entries(f.urls) as [Format, FeedUrl][]).map(([fmt, u]) => (
                <div key={fmt} className="flex items-center gap-2">
                  <span className="w-12 shrink-0 text-xs text-muted-foreground">{fmt === 'rss' ? 'RSS' : fmt === 'atom' ? 'Atom' : 'JSON'}</span>
                  <code className="min-w-0 flex-1 break-all font-mono text-xs" data-testid="feed-url">{u.url}</code>
                  <CopyButton text={u.url} size="icon-sm" variant="ghost" label={`Copy the ${FORMAT_LABEL[fmt]} URL of ${f.title}`} />
                  <Button variant="ghost" size="icon-sm" asChild><a href={u.separe} target="_blank" rel="noreferrer" aria-label={`Open the ${FORMAT_LABEL[fmt]} feed of ${f.title}`}><ExternalLink /></a></Button>
                </div>
              ))}
            </li>
          ))}
          {(s.counts.term > 0 || s.counts.author > 0) && <li className="px-3 py-2 text-xs text-muted-foreground">And {[s.counts.term ? `${s.counts.term} term feeds` : '', s.counts.author ? `${s.counts.author} author feeds` : ''].filter(Boolean).join(' and ')} under their pages.</li>}
        </ul>
      )}
    </div>
  )
}
