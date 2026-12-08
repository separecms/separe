import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Copy, Database, DatabaseBackup, Download, FolderOpen, Info, Loader2, MoreHorizontal, Plus, Snowflake, Star, Trash2, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { activeFreeze, datasetsApi, freezeText } from '@/lib/datasets'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DataTable, type Column } from '@/components/app/data-table'
import { EmptyState } from '@/components/app/common'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { Dataset } from '@/lib/types'
import { ReadOnlyNotice, SettingsHeader } from './shared'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/

export function DatasetsSettings() {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const ro = !p.can('admin')
  const api = useMemo(() => datasetsApi(p.papi), [p.papi])
  const [createOpen, setCreateOpen] = useState(false)
  const [copyFrom, setCopyFrom] = useState<Dataset | null>(null)
  const [deleting, setDeleting] = useState<Dataset | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: qk.project(p.pid) })
  const setVisibility = async (d: Dataset, visibility: 'public' | 'private') => {
    try { await api.update(d.name, { visibility }); await refresh(); toast.success(`${d.name} is now ${visibility}`) } catch (e) { toastError(e) }
  }
  const setDefault = async (d: Dataset) => {
    try { await api.update(d.name, { default: true }); await refresh(); toast.success(`${d.name} is now the default dataset`) } catch (e) { toastError(e) }
  }
  const backup = async (d: Dataset) => {
    const t = toast.loading(`Backing up ${d.name}…`)
    try { const r = await api.backup(d.name); toast.success(`Backup of ${d.name} created`, { id: t, description: `Snapshot ${r.snapshot.id} in Backups` }) } catch (e) { toast.dismiss(t); toastError(e) }
  }
  const defaultDs = p.project.settings.defaultDataset
  const detail = (d: Dataset) => p.to('settings', 'data', 'datasets', d.name)
  return (
    <div className="space-y-6">
      <SettingsHeader title="Datasets" description="Datasets share the project schema. Public datasets serve published documents without a token; private ones always need a token. Open a dataset for its statistics, API endpoints, access and operations."
        actions={!ro && <Button onClick={() => setCreateOpen(true)}><Plus />New dataset</Button>} />
      <ReadOnlyNotice />
      <DataTable label="Datasets" rows={p.datasets} rowKey={(d) => d.id} maxHeight={null} hidePager
        rowProps={(d) => ({ 'data-testid': `dataset-row-${d.name}` })}
        empty={<EmptyState icon={Database} title="No datasets">Create a dataset to hold documents and assets.</EmptyState>}
        columns={[
          { id: 'name', header: 'Name', cell: (d) => (
            <div className="flex min-w-0 flex-wrap items-center gap-2"><Database className="size-4 shrink-0 text-muted-foreground" aria-hidden /><Link to={detail(d)} className="font-medium [overflow-wrap:anywhere] hover:underline" data-testid={`dataset-link-${d.name}`}>{d.name}</Link>
              {d.name === defaultDs && <Badge variant="secondary">default</Badge>}{d.name === p.ds && <Badge variant="outline">current</Badge>}
              {activeFreeze(d.frozen) && <Badge variant="outline" className="gap-1" title={`Read-only: frozen ${freezeText(activeFreeze(d.frozen)!)}`} data-testid={`dataset-frozen-${d.name}`}><Snowflake className="size-3" aria-hidden />read-only</Badge>}</div>
          ) },
          { id: 'public', header: 'Public', cell: (d) => <div className="flex items-center gap-2"><Switch checked={d.visibility === 'public'} disabled={ro} onCheckedChange={(v) => setVisibility(d, v ? 'public' : 'private')} aria-label={`${d.name} public`} /><span className="text-sm text-muted-foreground">{d.visibility}</span></div> },
          { id: 'created', header: 'Created', showFrom: 'lg', className: 'text-muted-foreground', cell: (d) => <TimeAgo date={d.createdAt} /> },
          { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (d) => (
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${d.name}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64 max-w-[calc(100vw-2rem)]" data-testid="dataset-menu">
                <DropdownMenuItem asChild><Link to={detail(d)}><Info /><span className="truncate">Details and stats</span></Link></DropdownMenuItem>
                <DropdownMenuItem asChild><Link to={`/p/${p.pid}/${encodeURIComponent(d.name)}`}><FolderOpen /><span className="truncate">Open content</span></Link></DropdownMenuItem>
                <DropdownMenuItem asChild><Link to={`${p.to('settings', 'data', 'transfer')}?dataset=${encodeURIComponent(d.name)}`}><Download /><span className="truncate">Export…</span></Link></DropdownMenuItem>
                {!ro && <>
                  <DropdownMenuSeparator />
                  <MenuItemWithReason icon={Star} label="Set as default" reason={d.name === defaultDs ? 'This is the default dataset' : undefined} onSelect={() => setDefault(d)} />
                  <DropdownMenuItem onSelect={() => setCopyFrom(d)}><Copy /><span className="truncate">Copy to new dataset…</span></DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => backup(d)}><DatabaseBackup /><span className="truncate">Back up now</span></DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <MenuItemWithReason icon={Trash2} label="Delete dataset…" destructive reason={d.name === defaultDs ? 'The default dataset can’t be deleted' : undefined} onSelect={() => setDeleting(d)} />
                </>}
              </DropdownMenuContent>
            </DropdownMenu>
          ) },
        ] satisfies Column<Dataset>[]} />
      <CreateDatasetDialog open={createOpen} onOpenChange={setCreateOpen} onDone={refresh} />
      <CopyDatasetDialog from={copyFrom} onOpenChange={(o) => !o && setCopyFrom(null)} onDone={refresh} />
      <DeleteDatasetDialog dataset={deleting} onOpenChange={(o) => !o && setDeleting(null)} onDone={async () => { await refresh(); if (deleting?.name === p.ds) navigate(`/p/${p.pid}/${defaultDs}/settings/data`) }} />
    </div>
  )
}

/** A menu item that may be unavailable: disabled, with the reason on a second line (a disabled item gets no tooltip). */
export function MenuItemWithReason({ icon: Icon, label, reason, destructive, onSelect }: { icon: LucideIcon; label: string; reason?: string; destructive?: boolean; onSelect: () => void }) {
  return (
    <DropdownMenuItem variant={destructive ? 'destructive' : 'default'} disabled={!!reason} onSelect={onSelect} className="items-start">
      <Icon className="mt-0.5" />
      <span className="flex min-w-0 flex-col"><span className="truncate">{label}</span>{reason && <span className="text-xs font-normal text-muted-foreground">{reason}</span>}</span>
    </DropdownMenuItem>
  )
}

function CreateDatasetDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const p = useProject()
  const [name, setName] = useState('')
  const [visibility, setVisibility] = useState<'public' | 'private'>('private')
  const [busy, setBusy] = useState(false)
  const err = name && !NAME_RE.test(name) ? 'Lowercase letters, digits, “-” and “_”.' : p.datasets.some((d) => d.name === name) ? 'A dataset with this name exists.' : ''
  const submit = async () => {
    setBusy(true)
    try { await p.papi.send('/datasets', { method: 'POST', body: { name, visibility } }); toast.success(`Dataset “${name}” created`); onDone(); setName(''); onOpenChange(false) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); if (!err) submit() }}>
          <DialogHeader><DialogTitle>New dataset</DialogTitle><DialogDescription>An empty dataset that uses the same schema.</DialogDescription></DialogHeader>
          <div className="space-y-2"><Label htmlFor="ds-name">Name</Label><Input id="ds-name" className="font-mono" autoFocus required value={name} onChange={(e) => setName(e.target.value)} placeholder="staging" aria-invalid={!!err} />{err && <p className="text-sm text-destructive">{err}</p>}</div>
          <div className="space-y-2"><Label>Visibility</Label>
            <Select value={visibility} onValueChange={(v) => setVisibility(v as 'public' | 'private')}><SelectTrigger className="w-full" aria-label="Visibility"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="private">Private: a token is required</SelectItem><SelectItem value="public">Public: anyone can read published content</SelectItem></SelectContent></Select></div>
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={busy || !name || !!err}>{busy && <Loader2 className="animate-spin" />}Create dataset</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function CopyDatasetDialog({ from, onOpenChange, onDone }: { from: Dataset | null; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const p = useProject()
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const err = to && !NAME_RE.test(to) ? 'Lowercase letters, digits, “-” and “_”.' : p.datasets.some((d) => d.name === to) ? 'A dataset with this name exists.' : ''
  const submit = async () => {
    if (!from) return
    setBusy(true)
    try { await p.papi.send(`/datasets/${encodeURIComponent(from.name)}/copy`, { body: { to } }); toast.success(`Copied ${from.name} → ${to}`); onDone(); setTo(''); onOpenChange(false) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={!!from} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); if (!err) submit() }}>
          <DialogHeader><DialogTitle>Copy “{from?.name}”</DialogTitle><DialogDescription>Copies every document and asset into a new dataset.</DialogDescription></DialogHeader>
          <div className="space-y-2"><Label htmlFor="ds-copy">New dataset name</Label><Input id="ds-copy" className="font-mono" autoFocus required value={to} onChange={(e) => setTo(e.target.value)} aria-invalid={!!err} />{err && <p className="text-sm text-destructive">{err}</p>}</div>
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={busy || !to || !!err}>{busy && <Loader2 className="animate-spin" />}Copy dataset</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function DeleteDatasetDialog({ dataset, onOpenChange, onDone }: { dataset: Dataset | null; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const p = useProject()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (!dataset) return
    setBusy(true)
    try { await p.papi.send(`/datasets/${encodeURIComponent(dataset.name)}`, { method: 'DELETE', query: { confirm: dataset.name } }); toast.success(`Dataset “${dataset.name}” deleted`); onDone(); setTyped(''); onOpenChange(false) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={!!dataset} onOpenChange={(o) => { if (!o) setTyped(''); onOpenChange(o) }}>
      <DialogContent className="sm:max-w-md">
        <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); if (typed === dataset?.name) submit() }}>
          <DialogHeader><DialogTitle>Delete dataset “{dataset?.name}”?</DialogTitle>
            <DialogDescription>All documents, assets and webhooks in this dataset are deleted permanently. This cannot be undone.</DialogDescription></DialogHeader>
          <div className="space-y-2"><Label htmlFor="ds-confirm">Type <code className="rounded bg-muted px-1 font-mono">{dataset?.name}</code> to confirm</Label>
            <Input id="ds-confirm" className="font-mono" autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} /></div>
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="destructive" disabled={busy || typed !== dataset?.name}>{busy && <Loader2 className="animate-spin" />}Delete dataset</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
