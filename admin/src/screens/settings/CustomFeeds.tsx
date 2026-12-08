// 0.100 (TES-656): Settings › Feeds › Custom feeds. One document type exported as XML, JSON or CSV with the elements or
// columns the project names, each mapped to a field path (docs/guides/custom-feeds.md). Feeds of the schema
// (options.customFeeds) show their fields read-only ("set in code"); their title, items, formats and switch can change
// here. Feeds of the settings are created, edited and deleted here, with a live preview of the first items (the feeds
// route's dry run). Server: GET/PATCH /v1/projects/:pid/feeds (`custom`, `sites[].custom`, the view's `customFeeds`);
// agents: get_settings / update_settings { section: "feeds" }.
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Check, ChevronsUpDown, ExternalLink, FileSpreadsheet, Loader2, Pencil, Plus, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { useDebounced } from '@/lib/hooks'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { CodeBlock, CopyButton, EmptyState, ErrorState, SectionCard } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'

type Format = 'xml' | 'json' | 'csv'
const FORMATS: Format[] = ['xml', 'json', 'csv']
const FORMAT_LABEL: Record<Format, string> = { xml: 'XML', json: 'JSON', csv: 'CSV' }
const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
type Kind = 'value' | 'number' | 'boolean' | 'image' | 'file' | 'blocks' | 'reference' | 'object' | 'builtin'
interface Field { name: string; path?: string; value?: string; html?: boolean }
interface FeedUrl { url: string; website: string | null; separe: string; type: string }
interface ListedCustom { key: string; lang: string; tag: string; urls: Partial<Record<Format, FeedUrl>> }
interface CustomFeed {
  name: string; type: string; typeTitle: string; source: 'schema' | 'settings'; enabled: boolean; enabledBy: string; unavailable?: string; reason?: string
  title: string; description?: string; limit: number; formats: Format[]; xml: { root: string; item: string; namespaces: Record<string, string>; attributes: Record<string, string> }
  csv: { delimiter: string; listSeparator: string; bom: boolean }; fields: Field[]; problems: { field: string; message: string }[]
  sites: { site: string; name: string; enabled: boolean; feeds: ListedCustom[] }[]
}
interface PathOption { path: string; label: string; kind: Kind; multi: boolean }
interface CustomView { formats: Format[]; limits: { default: number; max: number }; feeds: CustomFeed[]; types: { type: string; title: string; unavailable?: string; reason?: string; paths: PathOption[] }[] }
type SiteSettings = { site: string; custom?: Record<string, { enabled?: boolean }> } & Record<string, unknown>
interface FeedsView { settings: { custom?: Record<string, unknown>; sites?: SiteSettings[] }; customFeeds: CustomView }
interface Preview { name: string; total: number; shown: number; bodies: Partial<Record<Format, string>>; problems: { field: string; message: string }[] }

const feedsKey = (pid: string) => ['feeds', pid] as const

/** Settings › Feeds › Custom feeds (mounted by Feeds.tsx; shares its query). */
export function CustomFeeds() {
  const p = useProject()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: feedsKey(p.pid), queryFn: () => p.papi.get<FeedsView>('/feeds') })
  const [editing, setEditing] = useState<CustomFeed | 'new' | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const admin = p.can('admin') && !p.project.archivedAt
  const card = (body: React.ReactNode, actions?: React.ReactNode) => (
    <SectionCard id="feed-custom" title="Custom feeds" actions={actions} bodyClassName="p-0 sm:p-0"
      description="Export one type as XML, JSON or CSV with the elements or columns you name: partner feeds, data exports, catalogues and spreadsheets.">
      {body}
    </SectionCard>
  )
  if (q.error) return card(<div className="p-4"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>)
  const v = q.data?.customFeeds
  if (!v) return card(<div className="space-y-2 p-4" aria-busy="true" aria-label="Loading custom feeds"><Skeleton className="h-14" /><Skeleton className="h-14" /></div>)

  const save = async (what: string, body: Record<string, unknown>, done: string): Promise<boolean> => {
    setBusy(what)
    try {
      const r = await p.papi.send<FeedsView>('/feeds', { method: 'PATCH', body })
      qc.setQueryData(feedsKey(p.pid), r)
      toast.success(done)
      return true
    } catch (e) { toastError(e); return false } finally { setBusy(null) }
  }
  const remove = async (f: CustomFeed) => {
    if (!(await confirmDialog({ title: `Delete the custom feed “${f.title}”?`, description: `Its URLs (/feeds/${f.name}.${f.formats[0]} and the others) stop answering.`, confirmLabel: 'Delete feed', destructive: true }))) return
    const sites = (q.data!.settings.sites ?? []).map((s) => withSiteCustom(s, f.name, null))
    void save(`feed:${f.name}`, { custom: { [f.name]: null }, ...(sites.length ? { sites } : {}) }, `${f.title} deleted`)
  }
  const disabled = !admin || !!busy
  const newButton = admin ? <Button size="sm" variant="outline" onClick={() => setEditing('new')} disabled={!!busy} data-testid="custom-feed-new"><Plus />New custom feed</Button> : undefined
  return (<>
    {card(v.feeds.length === 0
      ? <div className="p-4"><EmptyState size="compact" icon={FileSpreadsheet} title="No custom feeds yet" data-testid="custom-feeds-empty">
          {admin ? 'Pick a type and the fields to export. Readers get /feeds/<name>.xml, .json or .csv.' : 'An admin can create one here.'}
        </EmptyState></div>
      : <ul className="divide-y" data-testid="custom-feeds">{v.feeds.map((f) => (
          <FeedRow key={f.name} f={f} disabled={disabled} busy={busy === `feed:${f.name}`} admin={admin}
            onToggle={(x) => void save(`feed:${f.name}`, { custom: { [f.name]: { enabled: x } } }, x ? `${f.title} is on` : `${f.title} is off`)}
            onEdit={() => setEditing(f)} onDelete={() => void remove(f)} />
        ))}</ul>, newButton)}
    <FeedDialog open={editing !== null} feed={editing === 'new' ? null : editing} view={v} sites={q.data!.settings.sites ?? []} admin={admin}
      onOpenChange={(o) => { if (!o) setEditing(null) }} save={save} busy={!!busy} />
  </>)
}

/** A site entry with `custom[name]` set (or removed with null); entries left with only `site` are dropped by the caller. */
function withSiteCustom(s: SiteSettings, name: string, value: { enabled: boolean } | null): SiteSettings {
  const custom = { ...(s.custom ?? {}) }
  if (value) custom[name] = value
  else delete custom[name]
  const { custom: _old, ...rest } = s
  return { ...rest, ...(Object.keys(custom).length ? { custom } : {}) } as SiteSettings
}

function FeedRow({ f, disabled, busy, admin, onToggle, onEdit, onDelete }: { f: CustomFeed; disabled: boolean; busy: boolean; admin: boolean; onToggle: (on: boolean) => void; onEdit: () => void; onDelete: () => void }) {
  const id = `custom-feed-${f.name}`
  const multi = f.sites.length > 1
  return (
    <li className="space-y-3 px-4 py-3 sm:px-5" data-feed={f.name}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Label htmlFor={id} className="text-sm font-medium [overflow-wrap:anywhere]">{f.title}</Label>
            {f.title !== f.name && <code className="font-mono text-xs text-muted-foreground">{f.name}</code>}
            {f.source === 'schema' && <Badge variant="secondary">Set in code</Badge>}
            {busy && <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-label="Saving" />}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>{f.typeTitle}, {f.fields.length} {f.fields.length === 1 ? 'field' : 'fields'}, up to {f.limit.toLocaleString()} items</span>
            {f.formats.map((x) => <Badge key={x} variant="outline" className="font-mono">{x}</Badge>)}
          </div>
          {f.unavailable && <p id={`${id}-reason`} className="text-xs text-muted-foreground" data-testid="custom-feed-reason">{f.reason}</p>}
        </div>
        <Switch id={id} checked={f.enabled} disabled={disabled || !!f.unavailable} aria-describedby={f.unavailable ? `${id}-reason` : undefined} onCheckedChange={onToggle} data-testid={`custom-feed-switch-${f.name}`} />
      </div>
      {f.problems.length > 0 && (
        <Alert variant="destructive" data-testid="custom-feed-problems"><AlertTitle>Fields the schema no longer has</AlertTitle>
          <AlertDescription><ul className="list-disc pl-4">{f.problems.map((x) => <li key={x.field}>{x.message}</li>)}</ul><p className="mt-1">Their values are empty until you edit the feed.</p></AlertDescription></Alert>
      )}
      {f.enabled && f.sites.some((s) => s.feeds.length) && (
        <div className="space-y-2">
          {f.sites.filter((s) => s.feeds.length).map((s) => (
            <div key={s.site || '-'} className="space-y-1">
              {multi && <div className="text-xs font-medium">{s.name}</div>}
              <ul className="divide-y rounded-md border">{s.feeds.map((x) => (
                <li key={x.key} className="space-y-1 px-3 py-2">
                  <Badge variant="outline">{x.tag}</Badge>
                  {(Object.entries(x.urls) as [Format, FeedUrl][]).map(([fmt, u]) => (
                    <div key={fmt} className="flex items-center gap-2">
                      <span className="w-10 shrink-0 text-xs text-muted-foreground">{FORMAT_LABEL[fmt]}</span>
                      <code className="min-w-0 flex-1 break-all font-mono text-xs" data-testid="custom-feed-url">{u.url}</code>
                      <CopyButton text={u.url} size="icon-sm" variant="ghost" label={`Copy the ${FORMAT_LABEL[fmt]} URL of ${f.title} (${x.tag})`} />
                      <Button variant="ghost" size="icon-sm" asChild><a href={u.separe} target="_blank" rel="noreferrer" aria-label={`Open the ${FORMAT_LABEL[fmt]} file of ${f.title} (${x.tag})`}><ExternalLink /></a></Button>
                    </div>
                  ))}
                </li>
              ))}</ul>
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={onEdit} disabled={disabled && admin} data-testid={`custom-feed-edit-${f.name}`}><Pencil />{admin ? 'Edit' : 'View'}</Button>
        {admin && f.source === 'settings' && <Button size="sm" variant="ghost" onClick={onDelete} disabled={disabled} data-testid={`custom-feed-delete-${f.name}`}><Trash2 />Delete</Button>}
      </div>
    </li>
  )
}

// ------------------------------------------------------------------------------------------------ the dialog

interface Form { name: string; type: string; title: string; limit: string; formats: Format[]; root: string; item: string; delimiter: string; listSeparator: string; fields: (Field & { mode: 'path' | 'value'; key: number })[]; sites: Record<string, boolean> }
let keys = 0
const row = (f: Field) => ({ ...f, mode: (typeof f.value === 'string' ? 'value' : 'path') as 'path' | 'value', key: ++keys })

function FeedDialog({ open, feed, view, sites, admin, onOpenChange, save, busy }: {
  open: boolean; feed: CustomFeed | null; view: CustomView; sites: SiteSettings[]; admin: boolean; busy: boolean
  onOpenChange: (o: boolean) => void; save: (what: string, body: Record<string, unknown>, done: string) => Promise<boolean>
}) {
  const p = useProject()
  const inCode = feed?.source === 'schema'
  const readOnly = !admin
  const init = (): Form => {
    const firstType = view.types.find((t) => !t.unavailable)?.type ?? ''
    return feed
      ? { name: feed.name, type: feed.type, title: feed.title === feed.name ? '' : feed.title, limit: String(feed.limit), formats: [...feed.formats], root: feed.xml.root, item: feed.xml.item,
          delimiter: feed.csv.delimiter, listSeparator: feed.csv.listSeparator, fields: feed.fields.map(row), sites: Object.fromEntries(feed.sites.map((s) => [s.site, s.enabled])) }
      : { name: '', type: firstType, title: '', limit: String(view.limits.default), formats: ['xml', 'json', 'csv'], root: 'items', item: 'item', delimiter: ',', listSeparator: '|',
          fields: [row({ name: 'id', path: '_id' }), row({ name: 'title', path: '' }), row({ name: 'url', path: '_url' })], sites: {} }
  }
  const [f, setF] = useState<Form>(init)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) { setWasOpen(open); if (open) setF(init()) }
  const type = view.types.find((t) => t.type === f.type)
  const paths = type?.paths ?? []
  const n = Number(f.limit)
  const limitOk = Number.isInteger(n) && n >= 1 && n <= view.limits.max
  const nameTaken = !feed && view.feeds.some((x) => x.name === f.name)
  const nameErr = !feed && f.name && !NAME_RE.test(f.name) ? 'Lowercase letters, digits and hyphens (it is the file name)' : nameTaken ? 'A custom feed has this name already' : ''
  const fieldsOk = f.fields.length > 0 && f.fields.every((x) => x.name.trim() && (x.mode === 'value' || (x.path ?? '').trim()))
  const ready = !readOnly && limitOk && f.formats.length > 0 && (inCode || (!!f.name && !nameErr && !!f.type && fieldsOk))
  const multiSite = (feed?.sites.length ?? 0) > 1

  /** The settings entry this form describes. */
  const body = useMemo(() => {
    const own = { title: f.title.trim() || null, limit: n, formats: f.formats }
    if (inCode && feed) {
      // A feed of the schema: only what differs from its values now (the rest stays the schema's).
      const was = { title: feed.title === feed.name ? '' : feed.title, limit: feed.limit, formats: feed.formats }
      return {
        ...((own.title ?? '') !== was.title ? { title: own.title } : {}),
        ...(own.limit !== was.limit ? { limit: own.limit } : {}),
        ...(own.formats.join() !== was.formats.join() ? { formats: own.formats } : {}),
      }
    }
    return {
      ...own, type: f.type,
      fields: f.fields.map((x) => (x.mode === 'value' ? { name: x.name.trim(), value: x.value ?? '' } : { name: x.name.trim(), path: (x.path ?? '').trim(), ...(x.html ? { html: true } : {}) })),
      xml: { root: f.root.trim() || 'items', item: f.item.trim() || 'item' }, csv: { delimiter: f.delimiter, listSeparator: f.listSeparator || '|' },
    }
  }, [f, n, inCode])

  // The live preview: the feeds route's dry run with this definition (admins only; nothing is saved).
  const previewOn = open && admin && ready
  const debounced = useDebounced(previewOn ? JSON.stringify(body) : '', 600)
  const previewName = feed?.name ?? (f.name || 'preview')
  const pq = useQuery({
    queryKey: ['feeds', p.pid, 'custom-preview', previewName, debounced],
    enabled: !!debounced,
    retry: false,
    queryFn: async () => (await p.papi.send<{ customPreview: Preview[] }>('/feeds', { method: 'PATCH', body: { custom: { [previewName]: JSON.parse(debounced) }, dryRun: true } })).customPreview[0] ?? null,
  })

  const set = (patch: Partial<Form>) => setF((x) => ({ ...x, ...patch }))
  const setField = (i: number, patch: Partial<Form['fields'][number]>) => setF((x) => ({ ...x, fields: x.fields.map((y, j) => (j === i ? { ...y, ...patch } : y)) }))
  const move = (i: number, d: -1 | 1) => setF((x) => { const fs = [...x.fields]; const [m] = fs.splice(i, 1); fs.splice(i + d, 0, m); return { ...x, fields: fs } })
  const toggleFormat = (fmt: Format, on: boolean) => set({ formats: FORMATS.filter((x) => (x === fmt ? on : f.formats.includes(x))) })

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!ready) return
    const name = feed?.name ?? f.name
    // Per site: only sites switched off are stored (on is the default).
    const siteList = multiSite ? (() => {
      const known = new Map(sites.map((s) => [s.site, s]))
      for (const s of feed!.sites) known.set(s.site, withSiteCustom(known.get(s.site) ?? { site: s.site }, name, f.sites[s.site] === false ? { enabled: false } : null))
      return [...known.values()].filter((s) => Object.keys(s).length > 1)
    })() : null
    const ok = await save(`feed:${name}`, { custom: { [name]: body }, ...(siteList ? { sites: siteList.length ? siteList : null } : {}) }, feed ? `${f.title.trim() || name} saved` : `${f.title.trim() || name} created`)
    if (ok) onOpenChange(false)
  }

  const fieldIssue = (i: number) => pq.error instanceof ApiError && pq.error.details?.field?.startsWith(`custom.${previewName}.fields[${i}]`) ? pq.error.message : ''
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-3xl" data-testid="custom-feed-dialog">
        <form className="min-w-0 space-y-5" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{feed ? (readOnly ? feed.title : `Edit ${feed.title}`) : 'New custom feed'}</DialogTitle>
            <DialogDescription>{inCode ? <>Defined in the schema (<code className="font-mono">options.customFeeds</code> of {feed!.typeTitle}): its fields are set in code. The title, items, formats and sites can change here.</> : 'One type, exported with the elements or columns you name. Each takes its value from a field of the type.'}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="cf-name">Name</Label>
              <Input id="cf-name" value={f.name} disabled={!!feed || readOnly} autoFocus={!feed} placeholder="products" className="font-mono" onChange={(e) => set({ name: e.target.value })} aria-invalid={!!nameErr || undefined} aria-describedby="cf-name-help" data-testid="custom-feed-name" />
              <p id="cf-name-help" className={cn('text-xs', nameErr ? 'text-destructive' : 'text-muted-foreground')}>{nameErr || `The file name: /feeds/${f.name || '<name>'}.${f.formats[0] ?? 'xml'}`}</p>
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="cf-type">Type</Label>
              <Select value={f.type} disabled={!!feed || readOnly} onValueChange={(x) => set({ type: x, fields: f.fields.map((y) => (y.mode === 'path' && y.path?.startsWith('_') ? y : { ...y, path: y.mode === 'path' ? '' : y.path })) })}>
                <SelectTrigger id="cf-type" className="w-full" data-testid="custom-feed-type"><SelectValue placeholder="Pick a type" /></SelectTrigger>
                <SelectContent>{view.types.map((t) => (
                  <SelectItem key={t.type} value={t.type} disabled={!!t.unavailable}>{t.title}{t.unavailable && <span className="text-xs text-muted-foreground"> — {t.reason}</span>}</SelectItem>
                ))}</SelectContent>
              </Select>
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="cf-title">Title <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Input id="cf-title" value={f.title} maxLength={200} disabled={readOnly} placeholder={f.name || 'Product catalogue'} onChange={(e) => set({ title: e.target.value })} data-testid="custom-feed-title" />
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="cf-limit">Items</Label>
              <Input id="cf-limit" type="number" min={1} max={view.limits.max} value={f.limit} disabled={readOnly} onChange={(e) => set({ limit: e.target.value })} aria-invalid={!limitOk || undefined} aria-describedby="cf-limit-help" data-testid="custom-feed-limit" />
              <p id="cf-limit-help" className="text-xs text-muted-foreground">Newest published first, up to {view.limits.max.toLocaleString()}.</p>
            </div>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Formats</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2" data-testid="custom-feed-formats">
              {FORMATS.map((x) => (
                <div key={x} className="flex items-center gap-2">
                  <Checkbox id={`cf-format-${x}`} checked={f.formats.includes(x)} disabled={readOnly || (f.formats.length === 1 && f.formats.includes(x))} onCheckedChange={(c) => toggleFormat(x, c === true)} />
                  <Label htmlFor={`cf-format-${x}`} className="font-normal">{FORMAT_LABEL[x]}</Label>
                </div>
              ))}
            </div>
          </fieldset>
          {!inCode && (f.formats.includes('xml') || f.formats.includes('csv')) && (
            <div className="grid gap-4 sm:grid-cols-2">
              {f.formats.includes('xml') && <>
                <div className="min-w-0 space-y-1.5"><Label htmlFor="cf-root">XML root element</Label><Input id="cf-root" value={f.root} disabled={readOnly} className="font-mono" onChange={(e) => set({ root: e.target.value })} data-testid="custom-feed-root" /></div>
                <div className="min-w-0 space-y-1.5"><Label htmlFor="cf-item">XML item element</Label><Input id="cf-item" value={f.item} disabled={readOnly} className="font-mono" onChange={(e) => set({ item: e.target.value })} data-testid="custom-feed-item" /></div>
              </>}
              {f.formats.includes('csv') && <>
                <div className="min-w-0 space-y-1.5"><Label htmlFor="cf-delimiter">CSV delimiter</Label>
                  <Select value={f.delimiter} disabled={readOnly} onValueChange={(x) => set({ delimiter: x })}>
                    <SelectTrigger id="cf-delimiter" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value=",">Comma (,)</SelectItem><SelectItem value=";">Semicolon (;)</SelectItem><SelectItem value={'\t'}>Tab</SelectItem></SelectContent>
                  </Select></div>
                <div className="min-w-0 space-y-1.5"><Label htmlFor="cf-list">List separator</Label><Input id="cf-list" value={f.listSeparator} maxLength={5} disabled={readOnly} className="font-mono" onChange={(e) => set({ listSeparator: e.target.value })} aria-describedby="cf-list-help" />
                  <p id="cf-list-help" className="text-xs text-muted-foreground">Joins the values of a list in one cell.</p></div>
              </>}
            </div>
          )}

          <fieldset className="min-w-0 space-y-2">
            <legend className="text-sm font-medium">Fields</legend>
            <p className="text-xs text-muted-foreground">{inCode ? 'Set in code.' : <>The name is the element, key or column. In XML and JSON <code className="font-mono">a/b</code> nests; in XML <code className="font-mono">@id</code> is an attribute. A path ending in <code className="font-mono">[]</code> gives every member of a list.</>}</p>
            {inCode ? (
              <ul className="divide-y rounded-md border" data-testid="custom-feed-fields-readonly">
                {f.fields.map((x) => <li key={x.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm"><code className="font-mono">{x.name}</code><span className="text-muted-foreground" aria-hidden>←</span><code className="min-w-0 break-all font-mono text-xs text-muted-foreground">{x.mode === 'value' ? `"${x.value}"` : x.path}{x.html ? ' (HTML)' : ''}</code></li>)}
              </ul>
            ) : (
              <ol className="space-y-2" data-testid="custom-feed-fields">
                {f.fields.map((x, i) => {
                  const kind = paths.find((o) => o.path === x.path)?.kind
                  const issue = fieldIssue(i)
                  return (
                    <li key={x.key} className="min-w-0 space-y-2 rounded-md border p-2 sm:p-2.5" data-field={i}>
                      <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_7.5rem_minmax(0,1.4fr)_auto] sm:items-center">
                        <Input value={x.name} disabled={readOnly} placeholder="Name" className="font-mono" aria-label={`Name of field ${i + 1}`} onChange={(e) => setField(i, { name: e.target.value })} data-testid={`custom-field-name-${i}`} />
                        <Select value={x.mode} disabled={readOnly} onValueChange={(m) => setField(i, { mode: m as 'path' | 'value', ...(m === 'value' ? { value: x.value ?? '' } : { path: x.path ?? '' }) })}>
                          <SelectTrigger className="w-full" aria-label={`Source of field ${i + 1}`}><SelectValue /></SelectTrigger>
                          <SelectContent><SelectItem value="path">Field</SelectItem><SelectItem value="value">Fixed text</SelectItem></SelectContent>
                        </Select>
                        {x.mode === 'value'
                          ? <Input value={x.value ?? ''} disabled={readOnly} placeholder="Text" aria-label={`Text of field ${i + 1}`} onChange={(e) => setField(i, { value: e.target.value })} />
                          : <PathPicker value={x.path ?? ''} options={paths} disabled={readOnly} label={`Path of field ${i + 1}`} onChange={(path) => setField(i, { path, html: false, ...(!x.name.trim() || x.name === suggestName(x.path ?? '') ? { name: suggestName(path) } : {}) })} testId={`custom-field-path-${i}`} />}
                        <div className="flex items-center justify-end gap-1">
                          <Button type="button" variant="ghost" size="icon-sm" disabled={readOnly || i === 0} onClick={() => move(i, -1)} aria-label={`Move field ${i + 1} up`}><ArrowUp /></Button>
                          <Button type="button" variant="ghost" size="icon-sm" disabled={readOnly || i === f.fields.length - 1} onClick={() => move(i, 1)} aria-label={`Move field ${i + 1} down`}><ArrowDown /></Button>
                          <Button type="button" variant="ghost" size="icon-sm" disabled={readOnly || f.fields.length === 1} onClick={() => set({ fields: f.fields.filter((_, j) => j !== i) })} aria-label={`Remove field ${i + 1}`}><X /></Button>
                        </div>
                      </div>
                      {kind === 'blocks' && (
                        <div className="flex items-center gap-2 pl-0.5"><Checkbox id={`cf-html-${x.key}`} checked={!!x.html} disabled={readOnly} onCheckedChange={(c) => setField(i, { html: c === true })} /><Label htmlFor={`cf-html-${x.key}`} className="text-xs font-normal">As HTML <span className="text-muted-foreground">(otherwise plain text)</span></Label></div>
                      )}
                      {issue && <p className="text-xs text-destructive" role="alert">{issue}</p>}
                    </li>
                  )
                })}
              </ol>
            )}
            {!inCode && !readOnly && <Button type="button" variant="outline" size="sm" disabled={f.fields.length >= 100} onClick={() => set({ fields: [...f.fields, row({ name: '', path: '' })] })} data-testid="custom-field-add"><Plus />Add field</Button>}
          </fieldset>

          {multiSite && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Sites</legend>
              <ul className="divide-y rounded-md border">{feed!.sites.map((s) => (
                <li key={s.site} className="flex items-center justify-between gap-3 px-3 py-2">
                  <Label htmlFor={`cf-site-${s.site}`} className="min-w-0 truncate font-normal">{s.name}</Label>
                  <Switch id={`cf-site-${s.site}`} checked={f.sites[s.site] !== false} disabled={readOnly} onCheckedChange={(c) => set({ sites: { ...f.sites, [s.site]: c } })} />
                </li>
              ))}</ul>
            </fieldset>
          )}

          {admin && (
            <section className="min-w-0 space-y-2" aria-labelledby="cf-preview-title" data-testid="custom-feed-preview">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="cf-preview-title" className="text-sm font-medium">Preview</h3>
                {pq.data && <span className="text-xs text-muted-foreground" data-testid="custom-feed-preview-count">The first {pq.data.shown} of {pq.data.total.toLocaleString()} items</span>}
              </div>
              {!ready ? <p className="text-sm text-muted-foreground">Name the feed and fill in every field to see its first items.</p>
                : pq.error ? <Alert variant="destructive" data-testid="custom-feed-preview-error"><AlertTitle>{(pq.error as Error).message}</AlertTitle>{pq.error instanceof ApiError && pq.error.hint && <AlertDescription className="break-words">{pq.error.hint}</AlertDescription>}</Alert>
                : !pq.data ? <div aria-busy="true" aria-label="Loading the preview"><Skeleton className="h-32" /></div>
                : pq.data.total === 0 ? <EmptyState size="compact" title="No items yet">Publish a document of this type to see it here.</EmptyState>
                : (
                  <Tabs defaultValue={f.formats[0]} className="min-w-0">
                    <TabsList>{f.formats.map((x) => <TabsTrigger key={x} value={x}>{FORMAT_LABEL[x]}</TabsTrigger>)}</TabsList>
                    {f.formats.map((x) => <TabsContent key={x} value={x} className="min-w-0"><CodeBlock code={pq.data!.bodies[x] ?? ''} lang={x === 'csv' ? undefined : x} label={`${f.name || 'preview'}.${x}`} testId={`custom-feed-preview-${x}`} /></TabsContent>)}
                  </Tabs>
                )}
            </section>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{readOnly ? 'Close' : 'Cancel'}</Button>
            {!readOnly && <Button disabled={busy || !ready} data-testid="custom-feed-save">{busy && <Loader2 className="animate-spin" />}{feed ? 'Save' : 'Create feed'}</Button>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** A name from a path: `price.amount` → amount, `author->name` → name, `gallery[]` → gallery, `_url` → url. */
function suggestName(path: string): string {
  const last = path.split(/->|\./).filter(Boolean).pop() ?? ''
  return last.replace(/\[\]$/, '').replace(/^_/, '')
}

const KIND_LABEL: Partial<Record<Kind, string>> = { image: 'image URL', file: 'file URL', blocks: 'text', reference: 'title', builtin: 'built-in', number: 'number', boolean: 'yes/no', object: 'object' }

/** A field path: one of the type's paths (searchable), or any path typed in (the server checks it). */
function PathPicker({ value, options, disabled, label, onChange, testId }: { value: string; options: PathOption[]; disabled?: boolean; label: string; onChange: (path: string) => void; testId?: string }) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  useEffect(() => { if (!open) setSearch('') }, [open])
  const term = search.trim()
  const shown = (term ? options.filter((o) => o.path.toLowerCase().includes(term.toLowerCase()) || o.label.toLowerCase().includes(term.toLowerCase())) : options).slice(0, 80)
  const pick = (path: string) => { onChange(path); setOpen(false) }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" role="combobox" aria-expanded={open} aria-label={label} disabled={disabled} className="w-full min-w-0 justify-between font-mono text-xs font-normal" data-testid={testId}>
          <span className={cn('truncate', !value && 'font-sans text-muted-foreground')}>{value || 'Pick a field'}</span><ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-[min(20rem,calc(100vw-2rem))] p-0" align="start">
        <Command shouldFilter={false} loop>
          <CommandInput value={search} onValueChange={setSearch} placeholder="Search or type a path…" />
          <CommandList className="max-h-72">
            {!shown.length && !term && <CommandEmpty>No fields.</CommandEmpty>}
            {term && !options.some((o) => o.path === term) && (
              <CommandGroup><CommandItem value={`__typed__${term}`} onSelect={() => pick(term)}>Use <code className="font-mono text-xs">{term}</code></CommandItem></CommandGroup>
            )}
            {shown.length > 0 && <CommandGroup>{shown.map((o) => (
              <CommandItem key={o.path} value={o.path} onSelect={() => pick(o.path)} className="flex items-start gap-2">
                <Check className={cn('mt-0.5 shrink-0', o.path === value ? 'opacity-100' : 'opacity-0')} />
                <span className="min-w-0 flex-1"><span className="block truncate">{o.label}</span><span className="block truncate font-mono text-xs text-muted-foreground">{o.path}{KIND_LABEL[o.kind] ? `, ${KIND_LABEL[o.kind]}` : ''}{o.multi ? ', list' : ''}</span></span>
              </CommandItem>
            ))}</CommandGroup>}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
