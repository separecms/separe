// TES-248: Settings → Redirects. Managed redirects of the current dataset (exact or regex, 301/302/307/308, site and
// language scope), automatic redirects when published URLs change, loop/chain warnings, CSV import and export.
// The resolver applies them first, and the routing snapshot carries them to the Next proxy.
import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowRight, Download, FileUp, Loader2, MoreHorizontal, Pencil, Plus, Trash2, Waypoints } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { redirectApi, redirectKeys, type ImportReport, type Redirect, type RedirectInput, type RedirectStatus, type RedirectWarning } from '@/lib/dictionary'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DataTable, type Column } from '@/components/app/data-table'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { EmptyState, NoMatches, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { SettingsHeader } from '@/screens/settings/shared'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { SearchField } from '@/components/app/SearchField'

type Filter = 'all' | 'manual' | 'auto'
const STATUS_HINT: Record<RedirectStatus, string> = { 301: 'Moved permanently', 302: 'Found (temporary)', 307: 'Temporary, keeps the method', 308: 'Permanent, keeps the method' }
const ANY = '__any'

export function RedirectsSettings() {
  const p = useProject()
  const qc = useQueryClient()
  const api = redirectApi(p.papi, p.ds)
  const q = useQuery({ queryKey: redirectKeys.list(p.pid, p.ds), queryFn: api.list })
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [editing, setEditing] = useState<Redirect | 'new' | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const canEdit = p.can('content:publish')
  const reload = () => qc.invalidateQueries({ queryKey: redirectKeys.list(p.pid, p.ds) })

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase()
    return (q.data?.redirects ?? []).filter((r) => (filter === 'all' || (filter === 'auto') === r.auto) && (!s || `${r.from} ${r.to} ${r.note}`.toLowerCase().includes(s)))
  }, [q.data, search, filter])
  const warnings = useMemo(() => {
    const m = new Map<string, string[]>()
    const add = (id: string | undefined, msg: string) => { if (!id) return; if (!m.has(id)) m.set(id, []); m.get(id)!.push(msg) }
    for (const c of q.data?.chains ?? []) add(c.id, `Chain of ${c.hops} redirects: ${c.paths.join(' → ')}`)
    for (const s of q.data?.shadowed ?? []) add(s.id, s.message)
    for (const l of q.data?.loops ?? []) for (const id of l.ids) add(id, `Loop: ${l.paths.join(' → ')}`)
    return m
  }, [q.data])

  const toggle = async (r: Redirect) => {
    try { await api.update(r.id, { enabled: !r.enabled }); reload() } catch (e) { toastError(e) }
  }
  const remove = async (r: Redirect) => {
    if (!(await confirmDialog({ title: `Delete the redirect from ${r.from}?`, description: 'The old URL answers 404 again (or follows the moved document, when it was one).', confirmLabel: 'Delete redirect', destructive: true }))) return
    try { await api.remove([r.id]); toast.success('Redirect deleted'); reload() } catch (e) { toastError(e) }
  }

  return (
    <div className="space-y-6">
      <SettingsHeader title="Redirects"
        description={<>Send old URLs of the <span className="font-medium text-foreground">{p.ds}</span> dataset to new ones. The resolver applies them first, and the routing snapshot carries them to the Next proxy. URLs of moved documents also redirect without an entry here.</>}
        actions={<>
          <Button variant="outline" asChild><a href={api.exportUrl()} download><Download />Export</a></Button>
          {canEdit && <Button variant="outline" onClick={() => setImportOpen(true)}><FileUp />Import</Button>}
          {canEdit && <Button onClick={() => setEditing('new')}><Plus />Add redirect</Button>}
        </>} />

      <AutoRedirects settings={q.data?.settings} onSaved={reload} />

      {(q.data?.loops.length ?? 0) > 0 && (
        <Alert variant="destructive"><AlertTriangle /><AlertTitle>Redirect loop</AlertTitle>
          <AlertDescription>{q.data!.loops.map((l) => <div key={l.ids.join()} className="font-mono text-xs">{l.paths.join(' → ')}</div>)}Disable or change one of these redirects.</AlertDescription>
        </Alert>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <SearchField className="min-w-0 flex-1 basis-60" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search paths and notes" aria-label="Search redirects" />
        <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
          <TabsList><TabsTrigger value="all">All</TabsTrigger><TabsTrigger value="manual">Manual</TabsTrigger><TabsTrigger value="auto">Automatic</TabsTrigger></TabsList>
        </Tabs>
      </div>

      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : q.isLoading ? <Skeleton className="h-32 rounded-xl" />
        : !q.data!.redirects.length ? (
          <EmptyState icon={Waypoints} title="No redirects" variant="card"
            action={canEdit && <Button onClick={() => setEditing('new')}><Plus />Add a redirect</Button>}>
            Add one by hand, import a CSV from your old site, or turn on automatic redirects above.
          </EmptyState>
        ) : !rows.length ? <NoMatches variant="card" query={search} filtered={filter !== 'all'} onClear={() => { setSearch(''); setFilter('all') }} />
        : (
          // TES-468: one table at every width; narrower than 36rem the status, scope and switch sit under the paths.
          <DataTable label="Redirects" rows={rows} rowKey={(r) => r.id} maxHeight={null} hidePager rowProps={(r) => ({ className: cn(!r.enabled && 'opacity-60'), 'data-redirect': r.id })}
            columns={[
              { id: 'path', header: 'From → to', className: 'max-w-0', cell: (r) => <>
                <PathPair r={r} />
                <RowNotes r={r} warnings={warnings.get(r.id)} />
                <div className="mt-2 flex flex-wrap items-center gap-2 @xl:hidden"><StatusBadge status={r.status} /><Scope r={r} /><Toggle r={r} canEdit={canEdit} onToggle={toggle} className="ml-auto" /></div>
              </> },
              { id: 'status', header: 'Status', width: '5rem', showFrom: 'xl', cell: (r) => <StatusBadge status={r.status} /> },
              { id: 'scope', header: 'Scope', width: '9rem', showFrom: 'xl', cell: (r) => <Scope r={r} /> },
              { id: 'on', header: 'On', width: '5rem', showFrom: 'xl', cell: (r) => <Toggle r={r} canEdit={canEdit} onToggle={toggle} /> },
              { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', className: 'align-top @xl:align-middle', cell: (r) => <RowMenu r={r} canEdit={canEdit} onEdit={() => setEditing(r)} onDelete={() => remove(r)} /> },
            ] satisfies Column<Redirect>[]} />
        )}

      <RedirectDialog key={editing === 'new' ? 'new' : editing?.id ?? 'none'} redirect={editing} onClose={() => setEditing(null)} onSaved={reload} />
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} onDone={reload} />
    </div>
  )
}

function Toggle({ r, canEdit, onToggle, className }: { r: Redirect; canEdit: boolean; onToggle: (r: Redirect) => void; className?: string }) {
  return <Switch className={className} checked={r.enabled} disabled={!canEdit} onCheckedChange={() => onToggle(r)} aria-label={`${r.enabled ? 'Disable' : 'Enable'} the redirect from ${r.from}`} />
}
function PathPair({ r }: { r: Redirect }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-sm">
      <span className="min-w-0 break-all">{r.from}</span>
      {r.match === 'regex' && <Badge variant="outline" className="h-4 px-1 font-sans text-[10px]">regex</Badge>}
      <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-label="to" />
      <span className="min-w-0 break-all text-muted-foreground">{r.to}</span>
    </div>
  )
}
function RowNotes({ r, warnings }: { r: Redirect; warnings?: string[] }) {
  return <>
    {(r.note || r.auto) && <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">{r.auto && <Badge variant="secondary" className="h-4 px-1 text-[10px]">auto</Badge>}<span className="truncate">{r.note}</span></div>}
    {warnings?.map((w) => <div key={w} className="mt-0.5 flex items-start gap-1 text-xs text-amber-600 dark:text-amber-400"><AlertTriangle className="mt-px size-3 shrink-0" /><span className="break-all">{w}</span></div>)}
  </>
}
const StatusBadge = ({ status }: { status: RedirectStatus }) => <Badge variant={status === 301 || status === 308 ? 'secondary' : 'outline'} title={STATUS_HINT[status]} className="font-mono">{status}</Badge>
function Scope({ r }: { r: Redirect }) {
  if (!r.site && !r.lang) return <span className="text-xs text-muted-foreground">Everywhere</span>
  return <span className="flex flex-wrap gap-1">{r.site && <Badge variant="outline" className="h-5 text-[11px]">{r.site}</Badge>}{r.lang && <Badge variant="outline" className="h-5 font-mono text-[11px] uppercase">{r.lang}</Badge>}</span>
}
function RowMenu({ r, canEdit, onEdit, onDelete }: { r: Redirect; canEdit: boolean; onEdit: () => void; onDelete: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for the redirect from ${r.from}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onEdit}><Pencil />{canEdit ? 'Edit' : 'View'}</DropdownMenuItem>
        {canEdit && <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 />Delete</DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function AutoRedirects({ settings, onSaved }: { settings?: { auto?: boolean; autoStatus?: 301 | 308 }; onSaved: () => void }) {
  const p = useProject()
  const [busy, setBusy] = useState(false)
  const admin = p.can('admin')
  const save = async (next: { auto?: boolean; autoStatus?: 301 | 308 }) => {
    setBusy(true)
    try { await redirectApi(p.papi, p.ds).settings({ ...settings, ...next }); onSaved(); toast.success(next.auto === false ? 'Automatic redirects off' : 'Automatic redirects saved') } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
      <div className="min-w-0 flex-1 basis-64 space-y-0.5">
        <div className="text-sm font-medium">Automatic redirects</div>
        <p className="text-sm text-muted-foreground">When a published URL changes (slug, parent or pattern), add a redirect from the old URL here, so it is visible, editable and reaches the website’s proxy.{!admin && ' Changing this needs the admin role.'}</p>
      </div>
      <div className="flex items-center gap-3">
        <Select value={String(settings?.autoStatus ?? 308)} disabled={!admin || busy || !settings?.auto} onValueChange={(v) => save({ autoStatus: Number(v) as 301 | 308 })}>
          <SelectTrigger className="w-24" aria-label="Status of automatic redirects"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="308">308</SelectItem><SelectItem value="301">301</SelectItem></SelectContent>
        </Select>
        <Switch checked={!!settings?.auto} disabled={!admin || busy} onCheckedChange={(v) => save({ auto: v })} aria-label="Automatic redirects" />
      </div>
    </div>
  )
}

function RedirectDialog({ redirect, onClose, onSaved }: { redirect: Redirect | 'new' | null; onClose: () => void; onSaved: () => void }) {
  const p = useProject()
  const base = redirect && redirect !== 'new' ? redirect : null
  const ro = !p.can('content:publish')
  const [v, setV] = useState<Required<Pick<RedirectInput, 'from' | 'to' | 'match' | 'site' | 'lang' | 'enabled' | 'note'>> & { status: RedirectStatus }>(() => ({
    from: base?.from ?? '', to: base?.to ?? '', status: base?.status ?? 308, match: base?.match ?? 'exact', site: base?.site ?? '', lang: base?.lang ?? '', enabled: base?.enabled ?? true, note: base?.note ?? '',
  }))
  const [busy, setBusy] = useState(false)
  const [warn, setWarn] = useState<RedirectWarning[]>([])
  const set = <K extends keyof typeof v>(k: K, x: (typeof v)[K]) => setV((o) => ({ ...o, [k]: x }))
  const fromErr = !v.from ? '' : v.match === 'exact' ? (!v.from.startsWith('/') || v.from.startsWith('//') ? 'A path starting with /, e.g. /old-page' : '') : !v.from.startsWith('^') ? 'Anchor the pattern with ^, e.g. ^/blog/(\\d+)$' : (() => { try { new RegExp(v.from); return '' } catch (e) { return (e as Error).message } })()
  const toErr = !v.to ? '' : /^https?:\/\//i.test(v.to) || (v.to.startsWith('/') && !v.to.startsWith('//')) ? '' : 'A path starting with / or an absolute http(s) URL'
  const langs = p.project.settings.i18n?.languages ?? p.locales.map((l) => ({ id: l.id, title: l.title }))
  const save = async () => {
    setBusy(true)
    try {
      const api = redirectApi(p.papi, p.ds)
      const r = base ? await api.update(base.id, v) : await api.create(v)
      if (r.warnings.length) { setWarn(r.warnings); toast.warning('Saved with a warning', { description: r.warnings[0].message }) }
      else toast.success(base ? 'Redirect saved' : 'Redirect added')
      onSaved(); onClose()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={!!redirect} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{base ? 'Edit redirect' : 'Add redirect'}</DialogTitle>
          <DialogDescription>{base?.auto ? 'Created automatically when a URL changed; editing makes it a manual redirect.' : 'Live as soon as you save, in the resolver and (after the snapshot refreshes) in the proxy.'}</DialogDescription>
        </DialogHeader>
        <form id="redirect-form" className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!ro && v.from && v.to && !fromErr && !toErr) save() }}>
          <fieldset disabled={ro} className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2"><Label htmlFor="rd-from">From</Label>
                <ToggleGroup type="single" variant="outline" size="sm" value={v.match} onValueChange={(x) => x && set('match', x as 'exact' | 'regex')} aria-label="Match">
                  <ToggleGroupItem value="exact">Exact</ToggleGroupItem><ToggleGroupItem value="regex">Regex</ToggleGroupItem>
                </ToggleGroup>
              </div>
              <Input id="rd-from" autoFocus value={v.from} onChange={(e) => set('from', e.target.value)} placeholder={v.match === 'regex' ? '^/blog/(\\d{4})/(.*)$' : '/old-page'} className="font-mono" aria-invalid={!!fromErr || undefined} />
              {fromErr ? <p className="text-xs text-destructive">{fromErr}</p> : <p className="text-xs text-muted-foreground">{v.match === 'regex' ? 'A regular expression over the path; use $1 or $<name> in the target.' : 'Case, trailing slash and query string do not matter; the query is passed on.'}</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rd-to">To</Label>
              <Input id="rd-to" value={v.to} onChange={(e) => set('to', e.target.value)} placeholder="/new-page or https://…" className="font-mono" aria-invalid={!!toErr || undefined} />
              {toErr && <p className="text-xs text-destructive">{toErr}</p>}
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5"><Label htmlFor="rd-status">Status</Label>
                <Select value={String(v.status)} onValueChange={(x) => set('status', Number(x) as RedirectStatus)}>
                  <SelectTrigger id="rd-status" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>{([308, 301, 307, 302] as RedirectStatus[]).map((s) => <SelectItem key={s} value={String(s)}>{s} · {STATUS_HINT[s]}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5"><Label htmlFor="rd-site">Site</Label>
                <Select value={v.site || ANY} onValueChange={(x) => set('site', x === ANY ? '' : x)} disabled={ro || !p.sites.length}>
                  <SelectTrigger id="rd-site" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value={ANY}>Every site</SelectItem>{p.sites.map((s) => <SelectItem key={s.id} value={s.id}>{s.name || s.id}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5"><Label htmlFor="rd-lang">Language</Label>
                <Select value={v.lang || ANY} onValueChange={(x) => set('lang', x === ANY ? '' : x)}>
                  <SelectTrigger id="rd-lang" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value={ANY}>Every language</SelectItem>{langs.map((l) => <SelectItem key={l.id} value={l.id}>{l.title ?? l.id}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5"><Label htmlFor="rd-note">Note</Label><Input id="rd-note" value={v.note} onChange={(e) => set('note', e.target.value)} placeholder="Why it exists (optional)" /></div>
            <label className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm">Enabled<Switch checked={v.enabled} onCheckedChange={(x) => set('enabled', x)} /></label>
            {warn.map((w) => <p key={w.message} className="flex items-start gap-1 text-xs text-amber-600 dark:text-amber-400"><AlertTriangle className="mt-px size-3 shrink-0" />{w.message}</p>)}
          </fieldset>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{ro ? 'Close' : 'Cancel'}</Button>
          {!ro && <Button type="submit" form="redirect-form" disabled={busy || !v.from || !v.to || !!fromErr || !!toErr}>{busy && <Loader2 className="animate-spin" />}{base ? 'Save' : 'Add redirect'}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ImportDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const p = useProject()
  const [csv, setCsv] = useState('')
  const [mode, setMode] = useState<'merge' | 'replace'>('merge')
  const [report, setReport] = useState<ImportReport | null>(null)
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null)
  const reset = () => { setCsv(''); setReport(null); setMode('merge') }
  const run = async (dryRun: boolean) => {
    setBusy(dryRun ? 'preview' : 'import')
    try {
      const r = await redirectApi(p.papi, p.ds).import({ csv, mode, dryRun })
      setReport(r)
      if (!dryRun) { toast.success(`Imported: ${r.created} added, ${r.updated} updated${r.deleted ? `, ${r.deleted} deleted` : ''}`); onDone(); onOpenChange(false); reset() }
    } catch (e) { setReport(null); toastError(e) } finally { setBusy(null) }
  }
  const readFile = async (f: File | undefined) => { if (f) { setCsv(await f.text()); setReport(null) } }
  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) reset() }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Import redirects</DialogTitle>
          <DialogDescription>CSV with a header row: <code className="text-xs">from,to,status,match,site,lang,note</code> (<code className="text-xs">source</code>/<code className="text-xs">destination</code> work too). All or nothing: any invalid line stops the import.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Textarea value={csv} onChange={(e) => { setCsv(e.target.value); setReport(null) }} rows={7} className="font-mono text-xs" placeholder={'from,to,status\n/old-page,/new-page,301'} aria-label="CSV" />
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="outline" size="sm" asChild><label className="cursor-pointer"><FileUp />Choose a file<input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => readFile(e.target.files?.[0])} /></label></Button>
            <Select value={mode} onValueChange={(x) => { setMode(x as 'merge' | 'replace'); setReport(null) }}>
              <SelectTrigger size="sm" className="w-auto" aria-label="Import mode"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="merge">Merge (update and add)</SelectItem><SelectItem value="replace">Replace manual redirects</SelectItem></SelectContent>
            </Select>
          </div>
          {report && (
            <div role="status" className="rounded-lg border bg-muted/40 p-3 text-sm">
              Preview: <b>{report.created}</b> to add, <b>{report.updated}</b> to update, <b>{report.unchanged}</b> unchanged{mode === 'replace' && <>, <b className={cn(report.deleted && 'text-destructive')}>{report.deleted}</b> to delete</>}.
              {report.warnings.map((w) => <div key={w.message} className="mt-1 flex items-start gap-1 text-xs text-amber-600 dark:text-amber-400"><AlertTriangle className="mt-px size-3 shrink-0" />{w.message}</div>)}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => run(true)} disabled={!csv.trim() || !!busy}>{busy === 'preview' && <Loader2 className="animate-spin" />}Preview</Button>
          <Button onClick={() => run(false)} disabled={!report || !!busy}>{busy === 'import' && <Loader2 className="animate-spin" />}Import</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
