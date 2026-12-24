import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Archive, ArchiveRestore, ArrowRightLeft, Loader2, Trash2 } from 'lucide-react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CopyButton } from '@/components/app/common'
import { TimeZoneItems } from '@/components/app/TimeZoneItems' // TES-957
import { changedValues } from '@/lib/changed-values'
import { confirmDialog } from '@/components/app/confirm' // WS-G (TES-209)
import { useAuth } from '@/lib/auth'
import { ReadOnlyNotice, SettingRow, SettingsHeader } from './shared'
import { toastError } from '@/lib/toast'
import { TransferDialog } from '@/components/organizations/TransferDialog'
import { orgAccess, useOrganizations } from '@/lib/organizations'
import { SaveBar } from '@/components/app/SaveBar'
import { TimeAgo } from '@/components/app/TimeAgo'
import { TypedDeleteDialog, useRestoreProject } from '@/components/projects/DeleteProject' // TES-925
import { deletedProjectsKey, type DeletePreview, type DeleteResult } from '@/lib/deleted-projects'
import { plural } from '@/lib/format'
import { shortDate } from '@/lib/time'
import { BrandCard } from '@/components/branding/BrandCard' // TES-830

export function GeneralSettings() {
  const p = useProject()
  const qc = useQueryClient()
  const { refresh: refreshMe } = useAuth()
  const s = p.project.settings
  const init = () => ({ name: p.project.name, defaultDataset: s.defaultDataset, timeZone: s.timeZone || 'UTC' })
  const [f, setF] = useState(init)
  const [saving, setSaving] = useState(false)
  useEffect(() => setF(init()), [p.project])
  const archived = !!p.project.archivedAt // WS-G (TES-209): archived projects are read-only
  const ro = !p.can('admin') || archived
  const dirty = JSON.stringify(f) !== JSON.stringify(init())
  const set = <K extends keyof ReturnType<typeof init>>(k: K, v: ReturnType<typeof init>[K]) => setF((x) => ({ ...x, [k]: v }))
  const save = async () => {
    setSaving(true)
    try {
      const { name, ...settings } = changedValues(f, init())
      if (settings.timeZone === 'UTC') settings.timeZone = null // UTC is what a project without a time zone uses
      await p.papi.patchProject({ ...(name !== undefined ? { name: f.name } : {}), settings })
      await qc.invalidateQueries({ queryKey: qk.project(p.pid) })
      toast.success('Settings saved')
    } catch (e) { toastError(e) } finally { setSaving(false) }
  }

  return (
    <div className="space-y-10">
    <form onSubmit={(e) => { e.preventDefault(); save() }} className="space-y-6">
      <SettingsHeader title="General" description="The project's name, ID, time zone and default dataset. Websites, languages, API access, modules and plugins have their own sections." />
      <ReadOnlyNotice />
      <fieldset disabled={ro} className="divide-y">
        <SettingRow label="Project name" htmlFor="s-name"><Input id="s-name" value={f.name} required onChange={(e) => set('name', e.target.value)} /></SettingRow>
        <SettingRow label="Project ID" description="Used in API URLs and SDK config.">
          <div className="flex items-center gap-2"><code className="flex h-9 flex-1 items-center rounded-md border bg-muted/40 px-3 font-mono text-sm">{p.pid}</code><CopyButton text={p.pid} size="icon-sm" label="Copy project ID" /></div>
        </SettingRow>
        <SettingRow label="Time zone" htmlFor="s-zone" description="The day and the hour the calendar, reminders, digests, forms, formulas and preview pages go by. Lists and editors show times in each person's own zone.">
          <Select value={f.timeZone} onValueChange={(v) => set('timeZone', v)} disabled={ro}>
            <SelectTrigger id="s-zone" className="w-full sm:w-64" data-testid="project-time-zone"><SelectValue /></SelectTrigger>
            <SelectContent className="max-h-72"><TimeZoneItems also={f.timeZone} /></SelectContent>
          </Select>
        </SettingRow>
        <SettingRow label="Default dataset" htmlFor="default-dataset" description="Used by the SDK, llms.txt and this dashboard when no dataset is given.">
          <Select value={f.defaultDataset} onValueChange={(v) => set('defaultDataset', v)} disabled={ro}>
            <SelectTrigger id="default-dataset" className="w-full sm:w-64"><SelectValue /></SelectTrigger>
            <SelectContent>{p.datasets.map((d) => <SelectItem key={d.id} value={d.name}>{d.name} <span className="text-muted-foreground">· {d.visibility}</span></SelectItem>)}</SelectContent>
          </Select>
        </SettingRow>
      </fieldset>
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
 * Delete the project: into the trash, where an administrator of the organization can restore it for the server's number
 * of days (TES-925; 0: for good at once). Project owners and admins, organization administrators and instance admins
 * (everyone with `admin` here); the server refuses agents and tokens. Typing the project ID confirms.
 */
function DeleteSection() {
  const p = useProject()
  const qc = useQueryClient()
  const { refresh } = useAuth()
  const navigate = useNavigate()
  const { run: undo } = useRestoreProject()
  const [open, setOpen] = useState(false)
  // What the delete does on this server; asked again whenever the dialog opens.
  const [ask, setAsk] = useState<DeletePreview | null>(null)
  const [asking, setAsking] = useState(false)
  const start = async () => {
    setAsking(true)
    try { setAsk(await p.papi.send<DeletePreview>('', { method: 'DELETE', query: { dryRun: 'true' } })); setOpen(true) } catch (e) { toastError(e) } finally { setAsking(false) }
  }
  const org = p.project.organization?.name
  const submit = async ({ snapshots }: { snapshots: boolean }) => {
    const r = await p.papi.send<DeleteResult>('', { method: 'DELETE', query: { confirm: p.pid, ...(snapshots ? { snapshots: 'delete' } : {}) } })
    await Promise.all([qc.invalidateQueries({ queryKey: ['projects'] }), qc.invalidateQueries({ queryKey: deletedProjectsKey }), refresh()])
    navigate('/')
    toast.success(`Project “${r.name}” deleted`, {
      duration: 15_000,
      description: !r.trashed ? `It is gone for good.${r.snapshotsWaiting ? ` ${plural(r.snapshotsWaiting, 'snapshot')} could not be deleted yet; the server tries again every hour.` : ''}` : r.canRestore ? `You can restore it until ${shortDate(r.restoreUntil)}.` : `An administrator of ${org ?? 'the organization'} can restore it until ${shortDate(r.restoreUntil)}.`,
      ...(r.canRestore ? { action: { label: 'Undo', onClick: () => void undo(r.organizationId, r.id).catch(toastError) } } : {}),
    })
  }
  return (
    <section aria-labelledby="delete-title" className="p-4 sm:p-5" data-danger-row data-testid="delete-project-section">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1 space-y-1">
          <h3 id="delete-title" className="font-medium">Delete project</h3>
          <p className="text-sm text-muted-foreground">
            Turns off its website and API at once and removes it for everyone, with its content, media, history and settings. To keep it readable, archive it instead.
          </p>
        </div>
        <Button type="button" variant="destructive" disabled={asking} onClick={() => void start()} className="shrink-0" data-testid="delete-project-open">{asking ? <Loader2 className="animate-spin" /> : <Trash2 />}Delete project…</Button>
      </div>
      {ask && (
        <TypedDeleteDialog open={open} onOpenChange={setOpen} testId="delete-project" title={`Delete “${p.project.name}”?`} word={p.pid} what="ID" confirmLabel="Delete project" snapshots={ask.trashed ? undefined : ask.snapshots} onConfirm={submit}
          description={ask.trashed ? <>
            <p>Its website, API, forms and scheduled work stop now. It disappears for everyone in the project.</p>
            <p>{ask.canRestore ? 'You can' : `An administrator of ${org ?? 'the organization'} can`} bring it back exactly as it was for {plural(ask.days, 'day')}. Then it is deleted for good.</p>
          </> : <p>Its content, media, history, tokens, webhooks, settings and memberships are deleted now, and websites that read from it stop getting content. <strong className="font-medium text-foreground">This cannot be undone.</strong></p>} />
      )}
    </section>
  )
}
