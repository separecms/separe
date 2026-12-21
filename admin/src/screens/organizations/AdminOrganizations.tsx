// 0.18 (WS-O2): Server admin › Organizations, for the superadmin. Every organization with its project and member counts;
// create one (name, slug, first administrator), set quotas, suspend or lift a suspension (confirmed), and delete an
// organization once it has no projects. QuotaDialog is shared with Organization › Usage.
import { useAdminRoleStepUp } from '@/components/identity/StepUp' // TES-596 (third review)
import { useDeferredValue, useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Ban, Building2, Loader2, MoreHorizontal, Play, Plus, Search, Settings2, SlidersHorizontal, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { formatQuotaValue, isSlugTaken, orgApi, orgKeys, orgSettingsPath, orgsUnsupported, type OrgQuotas, type OrgSummary } from '@/lib/organizations'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ToneBadge } from '@/components/app/ToneBadge'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ActionError, EmptyState, ErrorState, PageHeader, Toolbar } from '@/components/app/common'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { deletedProjectsApi } from '@/lib/deleted-projects'
import { plural } from '@/lib/format'
import { SlugField } from '@/components/app/SlugField'
import { slugify } from '@/lib/slug'
import { SearchField } from '@/components/app/SearchField'

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/

export function OrganizationsPanel() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [filter, setFilter] = useState('')
  const fq = useDeferredValue(filter.trim())
  const [createOpen, setCreateOpen] = useState(false)
  const [quotas, setQuotas] = useState<OrgSummary | null>(null)
  // TES-364: server paging and search; page, page size and sort in the URL.
  const t = useTableState({ defaultSort: 'name', defaultOrder: 'asc', resetOn: fq })
  const q = useQuery({ queryKey: [...orgKeys.list, 'page', fq, t.query], placeholderData: (prev) => prev, retry: (n, e) => !orgsUnsupported(e) && n < 2,
    queryFn: () => orgApi.page({ q: fq || undefined, ...t.query }) })
  const supported = !(q.error && orgsUnsupported(q.error))
  const columns: Column<OrgSummary>[] = [
    { id: 'name', header: 'Organization', sortable: true, firstOrder: 'asc', cell: (o) => <>
      <Link to={orgSettingsPath(o.id)} className="font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">{o.name}</Link>
      <div className="font-mono text-xs text-muted-foreground">{o.slug}</div>
      <div className="text-xs text-muted-foreground sm:hidden">{o.projectCount} project{o.projectCount === 1 ? '' : 's'} · {o.memberCount} member{o.memberCount === 1 ? '' : 's'}</div></> },
    { id: 'projects', header: 'Projects', sortable: true, align: 'right', showFrom: 'sm', width: '6rem', className: 'tabular-nums', cell: (o) => o.projectCount },
    { id: 'members', header: 'Members', sortable: true, align: 'right', showFrom: 'sm', width: '6rem', className: 'tabular-nums', cell: (o) => o.memberCount },
    { id: 'status', header: 'Status', width: '7rem', cell: (o) => (o.suspended && <ToneBadge tone="warn" className="gap-1"><Ban className="size-3" />Suspended</ToneBadge>) },
    { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (o) => (
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${o.name}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuItem onSelect={() => navigate(orgSettingsPath(o.id))}><Settings2 />Settings</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setQuotas(o)}><SlidersHorizontal />Quotas…</DropdownMenuItem>
          <DropdownMenuSeparator />
          {o.suspended
            ? <DropdownMenuItem onSelect={() => suspend(o, false)}><Play />Lift suspension…</DropdownMenuItem>
            : <DropdownMenuItem onSelect={() => suspend(o, true)}><Ban />Suspend…</DropdownMenuItem>}
          <DropdownMenuItem variant="destructive" disabled={o.projectCount > 0} onSelect={() => remove(o)} className="items-start">
            <Trash2 className="mt-0.5" /><span><span className="block">Delete…</span>{o.projectCount > 0 && <span className="block text-xs text-muted-foreground">Transfer or delete its projects first</span>}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>) },
  ]
  // TES-624: the organization count decides single-organization mode (GET /v1/auth/me), so a new or deleted one refreshes it.
  const refresh = () => qc.invalidateQueries({ queryKey: ['organization'] }).then(() => Promise.all([qc.invalidateQueries({ queryKey: orgKeys.list }), qc.invalidateQueries({ queryKey: ['me'] })]))
  const suspend = async (o: OrgSummary, on: boolean) => {
    const ok = await confirmDialog(on
      ? { title: `Suspend “${o.name}”?`, destructive: true, confirmLabel: 'Suspend organization', description: `Its ${o.projectCount} project${o.projectCount === 1 ? '' : 's'} become read-only for everyone: reads, queries and the delivery API keep working, every write gets 423 organization_suspended. Members and tokens are kept.` }
      : { title: `Lift the suspension of “${o.name}”?`, confirmLabel: 'Lift suspension', description: 'Its projects become writable again.' })
    if (!ok) return
    try { await orgApi.patch(o.id, { suspended: on }); toast.success(on ? `“${o.name}” is suspended` : `“${o.name}” is active again`); await refresh() } catch (e) { toastError(e) }
  }
  const remove = async (o: OrgSummary) => {
    // TES-925: projects that can still be restored go first, each by a person who types its name.
    let deleted = 0
    try { deleted = (await deletedProjectsApi.list(o.id)).projects.length } catch (e) { toastError(e); return }
    if (deleted) {
      if (await confirmDialog({ title: `“${o.name}” has ${plural(deleted, 'deleted project')}`, confirmLabel: 'Open deleted projects', description: 'They can still be restored. Delete them for good first, then you can delete the organization.' })) navigate(orgSettingsPath(o.id, 'deleted-projects'))
      return
    }
    if (!(await confirmDialog({ title: `Delete “${o.name}”?`, destructive: true, confirmLabel: 'Delete organization', description: 'It has no projects. Its members keep their accounts; its organization tokens stop working. This cannot be undone.' }))) return
    try { await orgApi.remove(o.id); toast.success(`“${o.name}” deleted`); await refresh() } catch (e) { toastError(e) }
  }
  return (
    <>
      <PageHeader title="Organizations" description="Organizations group projects and their people, like almost separate instances on one server. You create them, set their quotas and can suspend them."
        actions={supported && <Button onClick={() => setCreateOpen(true)} data-testid="new-organization"><Plus />New organization</Button>} />
      {((q.data?.total ?? 0) > 5 || !!filter) && (
        <Toolbar label="Filter organizations">
          <SearchField className="w-full sm:w-72" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter by name or slug" aria-label="Filter organizations" />
        </Toolbar>
      )}
      {!supported ? (
        <EmptyState icon={Building2} variant="card" title="Organizations are not available">This server does not support organizations yet. Update it to Separe 0.18 or later.</EmptyState>
      ) : (
        <div data-testid="admin-organizations">
          <DataTable label="Organizations" columns={columns} rows={q.data?.organizations} total={q.data?.total} rowKey={(o) => o.id} state={t} itemLabel="organizations" maxHeight={null}
            loading={q.isLoading} fetching={q.isFetching && !q.isLoading} error={q.error} onRetry={() => q.refetch()} rowProps={(o) => ({ 'data-testid': `admin-org-${o.id}` })}
            empty={fq ? <EmptyState icon={Search} title="No organization matches" action={<Button variant="outline" onClick={() => setFilter('')}>Clear the filter</Button>} />
              : <EmptyState icon={Building2} title="No organizations yet" action={<Button onClick={() => setCreateOpen(true)}><Plus />Create an organization</Button>}>Every project belongs to one organization.</EmptyState>} />
        </div>
      )}
      <CreateOrgDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={refresh} />
      <QuotaDialog oid={quotas?.id ?? null} name={quotas?.name ?? ''} onClose={() => setQuotas(null)} />
    </>
  )
}

function CreateOrgDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: () => void }) {
  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const effSlug = slug || slugify(name, 63)
  const slugOk = !effSlug || SLUG.test(effSlug)
  const close = (o: boolean) => { if (!o) { setName(''); setSlug(''); setEmail(''); setError(null) } onOpenChange(o) }
  const stepUp = useAdminRoleStepUp() // TES-596 (third review): its first administrator asks "Confirm it's you"
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      const r = await stepUp.run((proof) => orgApi.create({ name: name.trim(), ...(effSlug ? { slug: effSlug } : {}), administratorEmail: email.trim(), ...proof }))
      if (!r) return
      toast.success(`“${r.organization.name}” created`)
      onCreated(); close(false)
    } catch (err) { setError(err) } finally { setBusy(false) }
  }
  const taken = isSlugTaken(error)
  const suggestion: string | undefined = taken ? (error as { details?: { suggestion?: string } }).details?.suggestion : undefined
  return (
    <>
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-md">
        <form onSubmit={submit} className="space-y-5">
          <DialogHeader><DialogTitle>New organization</DialogTitle><DialogDescription>Its first administrator manages its members and projects; you set its quotas.</DialogDescription></DialogHeader>
          <div className="space-y-2"><Label htmlFor="org-new-name">Name</Label><Input id="org-new-name" required autoFocus maxLength={120} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Studio" /></div>
          <div className="space-y-2">
            <Label htmlFor="org-new-slug">Slug</Label>
            {/* 2026-12-04: the shared slug input; a new slug is not stored yet, so it is editable and made from the name while empty. */}
            <SlugField id="org-new-slug" value={slug} onChange={(v) => { setSlug(v.toLowerCase()); if (taken) setError(null) }} stored={false} placeholder={slugify(name, 63) || 'acme-studio'}
              generate={() => slugify(name, 63)} sourceLabel="name" maxLength={63} invalid={!slugOk || taken} describedBy="org-new-slug-hint" testId="org-new-slug">
              <p id="org-new-slug-hint" className={slugOk && !taken ? 'text-xs text-muted-foreground' : 'text-xs text-destructive'}>{!slugOk ? 'Lowercase letters, digits and "-", starting with a letter or digit.' : taken ? <>Another organization uses "{effSlug}". {suggestion ? <button type="button" className="underline underline-offset-2" onClick={() => { setSlug(suggestion); setError(null) }}>Use {suggestion}</button> : 'Pick another slug.'}</> : 'Optional; made from the name when empty.'}</p>
            </SlugField>
          </div>
          <div className="space-y-2">
            <Label htmlFor="org-new-admin">First administrator</Label>
            <Input id="org-new-admin" type="email" required autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="owner@example.com" aria-describedby="org-new-admin-hint" />
            <p id="org-new-admin-hint" className="text-xs text-muted-foreground">An existing user becomes its administrator right away; anyone else gets an invitation.</p>
          </div>
          {!!error && !taken && <ActionError error={error} />}
          <DialogFooter><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button><Button disabled={busy || !name.trim() || !email.trim() || !slugOk} data-testid="create-organization">{busy && <Loader2 className="animate-spin" />}Create organization</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    {stepUp.dialog}
    </>
  )
}

const QUOTA_FIELDS: { key: keyof OrgQuotas; label: string; unit?: string; hint: string }[] = [
  { key: 'projects', label: 'Projects', hint: 'Projects the organization may have.' },
  { key: 'members', label: 'Members', hint: 'People in the organization.' },
  { key: 'storageBytes', label: 'Storage', unit: 'GB', hint: 'Assets and backups of all its projects.' },
  { key: 'apiRequestsPerMonth', label: 'API requests per month', hint: 'Requests to all its projects\' APIs.' },
]
const GB = 1_000_000_000

/** Quotas of one organization (superadmin). An empty field means no limit. */
export function QuotaDialog({ oid, name, onClose }: { oid: string | null; name: string; onClose: () => void }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: oid ? orgKeys.usage(oid) : ['organization', 'none'], queryFn: () => orgApi.usage(oid!), enabled: !!oid })
  const [values, setValues] = useState<Record<string, string> | null>(null)
  const [busy, setBusy] = useState(false)
  const initial = useMemo(() => {
    const out: Record<string, string> = {}
    for (const f of QUOTA_FIELDS) { const v = q.data?.quotas[f.key]; out[f.key] = v === null || v === undefined ? '' : String(f.key === 'storageBytes' ? +(v / GB).toFixed(3) : v) }
    return out
  }, [q.data])
  const vals = values ?? initial
  const valid = QUOTA_FIELDS.every((f) => vals[f.key] === '' || (Number.isFinite(+vals[f.key]) && +vals[f.key] >= 0))
  const close = () => { setValues(null); onClose() }
  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!oid || !valid) return
    const quotas: OrgQuotas = {}
    for (const f of QUOTA_FIELDS) { const v = vals[f.key]; quotas[f.key] = v === '' ? null : f.key === 'storageBytes' ? Math.round(+v * GB) : Math.round(+v) }
    setBusy(true)
    try {
      await orgApi.patch(oid, { quotas })
      toast.success(`Quotas of “${name}” saved`)
      await Promise.all([qc.invalidateQueries({ queryKey: ['organization', oid] }), qc.invalidateQueries({ queryKey: orgKeys.list })])
      close()
    } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  return (
    <Dialog open={!!oid} onOpenChange={(o) => { if (!o) close() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-md" data-testid="quota-dialog">
        <form onSubmit={save} className="space-y-5">
          <DialogHeader><DialogTitle>Quotas of {name}</DialogTitle><DialogDescription>Leave a field empty for no limit. The organization sees its quotas and usage under Usage.</DialogDescription></DialogHeader>
          {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? <div className="space-y-4">{QUOTA_FIELDS.map((f) => <Skeleton key={f.key} className="h-14" />)}</div> : (
            <div className="space-y-4">
              {QUOTA_FIELDS.map((f) => {
                const used = q.data?.usage ? (f.key === 'apiRequestsPerMonth' ? q.data.usage.apiRequestsThisMonth : q.data.usage[f.key as 'projects' | 'members' | 'storageBytes']) : undefined
                return (
                  <div key={f.key} className="space-y-1.5">
                    <Label htmlFor={`quota-${f.key}`}>{f.label}{f.unit && <span className="font-normal text-muted-foreground"> ({f.unit})</span>}</Label>
                    <Input id={`quota-${f.key}`} type="number" min={0} step={f.key === 'storageBytes' ? 'any' : 1} inputMode="decimal" placeholder="No limit" value={vals[f.key]} onChange={(e) => setValues({ ...vals, [f.key]: e.target.value })} className="sm:w-48" />
                    <p className="text-xs text-muted-foreground">{f.hint}{used !== undefined && <> Uses {formatQuotaValue(f.key, used)} now.</>}</p>
                  </div>
                )
              })}
            </div>
          )}
          <DialogFooter><Button type="button" variant="outline" onClick={close}>Cancel</Button><Button disabled={busy || !valid || q.isLoading} data-testid="save-quotas">{busy && <Loader2 className="animate-spin" />}Save quotas</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
