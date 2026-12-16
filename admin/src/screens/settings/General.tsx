import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Archive, ArchiveRestore, ArrowRightLeft, ChevronRight, Loader2, Trash2 } from 'lucide-react'
import { Link, useNavigate } from 'react-router'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CopyButton } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm' // WS-G (TES-209)
import { useAuth } from '@/lib/auth'
import { ReadOnlyNotice, SettingRow, SettingsHeader } from './shared'
import { toastError } from '@/lib/toast'
import { TransferDialog } from '@/components/organizations/TransferDialog'
import { orgAccess, useOrganizations } from '@/lib/organizations'
import { SaveBar } from '@/components/app/SaveBar'
import { TimeAgo } from '@/components/app/TimeAgo'
import { BrandCard } from '@/components/branding/BrandCard' // TES-830

export function GeneralSettings() {
  const p = useProject()
  const qc = useQueryClient()
  const { refresh: refreshMe } = useAuth()
  const s = p.project.settings
  const init = () => ({
    name: p.project.name, defaultDataset: s.defaultDataset,
    exposeSchema: !!s.exposeSchema, maxAge: String(s.cache?.maxAge ?? 60), swr: String(s.cache?.staleWhileRevalidate ?? 600),
  })
  const [f, setF] = useState(init)
  const [saving, setSaving] = useState(false)
  useEffect(() => setF(init()), [p.project])
  const [advanced, setAdvanced] = useState(false)
  const archived = !!p.project.archivedAt // WS-G (TES-209): archived projects are read-only
  const ro = !p.can('admin') || archived
  const dirty = JSON.stringify(f) !== JSON.stringify(init())
  const set = <K extends keyof ReturnType<typeof init>>(k: K, v: ReturnType<typeof init>[K]) => setF((x) => ({ ...x, [k]: v }))
  const save = async () => {
    setSaving(true)
    try {
      const settings: Record<string, unknown> = {
        defaultDataset: f.defaultDataset,
        exposeSchema: f.exposeSchema, cache: { maxAge: Math.max(0, Math.round(Number(f.maxAge)) || 0), staleWhileRevalidate: Math.max(0, Math.round(Number(f.swr)) || 0) },
      }
      await p.papi.patchProject({ name: f.name, settings })
      await qc.invalidateQueries({ queryKey: qk.project(p.pid) })
      toast.success('Settings saved')
    } catch (e) { toastError(e) } finally { setSaving(false) }
  }

  return (
    <div className="space-y-10">
    <form onSubmit={(e) => { e.preventDefault(); save() }} className="space-y-6">
      <SettingsHeader title="General" description="The project's name, ID and default dataset. Websites, languages, API access, modules and plugins have their own sections." />
      <ReadOnlyNotice />
      <fieldset disabled={ro} className="divide-y">
        <SettingRow label="Project name" htmlFor="s-name"><Input id="s-name" value={f.name} required onChange={(e) => set('name', e.target.value)} /></SettingRow>
        <SettingRow label="Project ID" description="Used in API URLs and SDK config.">
          <div className="flex items-center gap-2"><code className="flex h-9 flex-1 items-center rounded-md border bg-muted/40 px-3 font-mono text-sm">{p.pid}</code><CopyButton text={p.pid} size="icon-sm" label="Copy project ID" /></div>
        </SettingRow>
        <SettingRow label="Default dataset" description="Used by the SDK, llms.txt and this dashboard when no dataset is given.">
          <Select value={f.defaultDataset} onValueChange={(v) => set('defaultDataset', v)} disabled={ro}>
            <SelectTrigger className="w-full sm:w-64" aria-label="Default dataset"><SelectValue /></SelectTrigger>
            <SelectContent>{p.datasets.map((d) => <SelectItem key={d.id} value={d.name}>{d.name} <span className="text-muted-foreground">· {d.visibility}</span></SelectItem>)}</SelectContent>
          </Select>
        </SettingRow>
      </fieldset>
      {/* 0.17: settings whose defaults suit almost every site (audit #12), collapsed. */}
      <Collapsible open={advanced} onOpenChange={setAdvanced} className="rounded-xl border">
        <CollapsibleTrigger className="group flex w-full items-center gap-2 rounded-xl px-4 py-3 text-left text-sm font-medium outline-none hover:bg-accent/40 focus-visible:ring-3 focus-visible:ring-ring/50" data-testid="general-advanced">
          <ChevronRight className="size-4 transition-transform group-data-[state=open]:rotate-90" />Advanced
          <span className="ml-auto text-xs font-normal text-muted-foreground">The defaults suit most sites</span>
        </CollapsibleTrigger>
        <CollapsibleContent>
      <fieldset disabled={ro} className="divide-y border-t px-4">
        <SettingRow label="Expose schema publicly" description="Serve llms.txt and schema.json without a token. Content still needs the dataset to be public.">
          <Switch checked={f.exposeSchema} onCheckedChange={(v) => set('exposeSchema', v)} aria-label="Expose schema publicly" />
        </SettingRow>
        <SettingRow label="Media" description="Image optimization, photo metadata, upload limits, alt text and PDFs have their own page.">
          <Button type="button" variant="outline" size="sm" asChild><Link to={p.to('settings', 'media')}>Open Settings › Media</Link></Button>
        </SettingRow>
        <SettingRow label="Revision history" description="How long revisions, the Trash and every log are kept has its own page, with the clean-up.">
          <Button type="button" variant="outline" size="sm" asChild><Link to={p.to('settings', 'retention')}>Open Settings › Data retention</Link></Button>
        </SettingRow>
        <SettingRow label="HTTP caching" description="Cache-Control for anonymous reads of public datasets (queries, documents, routes). The browser keeps a response for max-age; a CDN uses the same value unless settings.cache.sMaxAge is set.">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1.5 text-sm"><span className="text-muted-foreground">max-age (seconds)</span><Input type="number" min={0} value={f.maxAge} onChange={(e) => set('maxAge', e.target.value)} /></label>
            <label className="space-y-1.5 text-sm"><span className="text-muted-foreground">stale-while-revalidate (seconds)</span><Input type="number" min={0} value={f.swr} onChange={(e) => set('swr', e.target.value)} /></label>
          </div>
        </SettingRow>
      </fieldset>
        </CollapsibleContent>
      </Collapsible>
      {!ro && <SaveBar dirty={dirty} saving={saving} onReset={() => setF(init())} label="Save settings" />}
    </form>
    {/* TES-830: the project's brand (its organization's fills what it leaves empty). */}
    <BrandCard base={`/v1/projects/${encodeURIComponent(p.pid)}`} brand={p.brand} canEdit={!ro} scope="project" placeholder={p.project.name}
      onSaveName={async (n) => { await p.papi.patchProject({ settings: { brand: { name: n } } }) }}
      onChanged={() => Promise.all([qc.invalidateQueries({ queryKey: qk.project(p.pid) }), refreshMe(), qc.invalidateQueries({ queryKey: ['projects'] })])} />
    {/* TES-730: one Danger zone, as on a dataset's page; it shows only when it has a row. */}
    <section aria-labelledby="danger-zone-title" className="hidden rounded-xl border border-destructive/30 has-[[data-danger-row]]:block" data-testid="danger-zone">
      <h2 id="danger-zone-title" className="border-b border-destructive/20 px-4 py-3 text-sm font-semibold sm:px-5">Danger zone</h2>
      <div className="divide-y">
        <TransferSection />
        {p.can('admin') && <ArchiveSection />}
        {p.can('admin') && <DeleteSection />}
      </div>
    </section>
    </div>
  )
}

/**
 * Move the project to another organization from its own settings (the same dialog as the
 * organization's project list). Shown to the organization's administrators and the superadmin, who may transfer.
 */
function TransferSection() {
  const p = useProject()
  const { orgs, superadmin, supported } = useOrganizations()
  const [open, setOpen] = useState(false)
  const from = p.organization
  const mine = from ? orgs.find((o) => o.id === from.id) : undefined
  if (!supported || !from || !orgAccess(mine?.role, superadmin).admin) return null
  return (
    <section aria-labelledby="transfer-title" className="p-4 sm:p-5" data-danger-row data-testid="transfer-section">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1 space-y-1">
          <h3 id="transfer-title" className="font-medium">Transfer project</h3>
          <p className="text-sm text-muted-foreground">
            The project belongs to <span className="font-medium text-foreground">{from.name}</span>. Move it to another organization with its content, datasets, media, members and project tokens; you preview what changes first.
          </p>
        </div>
        <Button type="button" variant="outline" onClick={() => setOpen(true)} className="shrink-0" data-testid="transfer-open"><ArrowRightLeft />Transfer…</Button>
      </div>
      <TransferDialog project={open ? { id: p.pid, name: p.project.name } : null} from={{ id: from.id, name: from.name }} onClose={() => setOpen(false)} />
    </section>
  )
}

/** WS-G (TES-209): retire a project without deleting it (read-only, hidden from lists), or bring it back. */
function ArchiveSection() {
  const p = useProject()
  const qc = useQueryClient()
  const { refresh } = useAuth()
  const [busy, setBusy] = useState(false)
  const archived = !!p.project.archivedAt
  const run = async () => {
    setBusy(true)
    try {
      if (!archived) {
        // Dry run first: the confirmation lists exactly what the server says will change.
        const plan = await p.papi.send<{ effects?: string[]; tokens: number; webhooks: number }>('/archive', { method: 'POST', body: { dryRun: true } })
        const ok = await confirmDialog({
          title: `Archive “${p.project.name}”?`, confirmLabel: 'Archive project', destructive: true,
          description: (
            <div className="space-y-2 text-sm">
              <ul className="list-disc space-y-1 pl-5">{(plan.effects ?? []).map((e) => <li key={e}>{e}</li>)}</ul>
              <p>{plan.tokens} token{plan.tokens === 1 ? '' : 's'} and {plan.webhooks} webhook{plan.webhooks === 1 ? '' : 's'} stay configured. You can unarchive at any time.</p>
            </div>
          ),
        })
        if (!ok) return
      }
      await p.papi.send('/archive', { method: 'POST', body: { archived: !archived } })
      toast.success(archived ? 'Project unarchived' : 'Project archived')
      await Promise.all([qc.invalidateQueries({ queryKey: qk.project(p.pid) }), qc.invalidateQueries({ queryKey: ['projects'] }), refresh()])
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <section aria-labelledby="archive-title" className="p-4 sm:p-5" data-danger-row>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1 space-y-1">
          <h3 id="archive-title" className="font-medium">{archived ? 'Archived project' : 'Archive project'}</h3>
          <p className="text-sm text-muted-foreground">
            {archived
              ? <>Archived {p.project.archivedBy ? `by ${p.project.archivedBy.label} ` : ''}<TimeAgo date={p.project.archivedAt!} />. Unarchive to make it writable and show it in project lists again.</>
              : 'Retire the project without deleting it: content, schema and settings become read-only and it is hidden from project lists. Queries and the delivery API keep working.'}
          </p>
        </div>
        <Button type="button" variant={archived ? 'default' : 'outline'} disabled={busy} onClick={run} className="shrink-0">
          {busy ? <Loader2 className="animate-spin" /> : archived ? <ArchiveRestore /> : <Archive />}{archived ? 'Unarchive project' : 'Archive project'}
        </Button>
      </div>
    </section>
  )
}

/**
 * Delete the project for good. Project owners and admins, organization administrators and
 * instance admins (everyone with `admin` here); the server refuses agents and tokens. Typing the project ID confirms.
 */
function DeleteSection() {
  const p = useProject()
  const qc = useQueryClient()
  const { refresh } = useAuth()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const close = (o: boolean) => { if (!o) setTyped(''); setOpen(o) }
  const submit = async () => {
    setBusy(true)
    try {
      await p.papi.send('', { method: 'DELETE', query: { confirm: p.pid } })
      toast.success(`Project “${p.project.name}” deleted`)
      setOpen(false)
      await Promise.all([qc.invalidateQueries({ queryKey: ['projects'] }), refresh()])
      navigate('/')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <section aria-labelledby="delete-title" className="p-4 sm:p-5" data-danger-row data-testid="delete-project-section">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1 space-y-1">
          <h3 id="delete-title" className="font-medium">Delete project</h3>
          <p className="text-sm text-muted-foreground">
            Deletes every dataset with its documents, media, history, tokens and webhooks, and removes all members. This cannot be undone. To keep the content, archive the project or export its datasets first.
          </p>
        </div>
        <Button type="button" variant="destructive" onClick={() => setOpen(true)} className="shrink-0" data-testid="delete-project-open"><Trash2 />Delete project…</Button>
      </div>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent className="sm:max-w-md">
          <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); if (typed === p.pid) submit() }}>
            <DialogHeader>
              <DialogTitle className="[overflow-wrap:anywhere]">Delete “{p.project.name}”?</DialogTitle>
              <DialogDescription>All datasets, documents, media, history, tokens, webhooks and memberships of this project are deleted permanently. Websites that read from it stop getting content.</DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="delete-project-confirm">Type the project ID <code className="rounded bg-muted px-1 font-mono">{p.pid}</code> to confirm</Label>
              <Input id="delete-project-confirm" className="font-mono" autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="delete-project-confirm" />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button>
              <Button variant="destructive" disabled={busy || typed !== p.pid} data-testid="delete-project-submit">{busy && <Loader2 className="animate-spin" />}Delete project</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  )
}
