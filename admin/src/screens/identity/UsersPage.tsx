// Instance user administration (TES-036): search, status filters, invite/create, a row menu with the account actions
// (reset link, promote, sign out everywhere, reset 2FA, disable/enable, delete), instance invitations.
// A row opens the user's own page, /instance/users/<id> (./UserDetailPage; it replaced the detail sheet). The search and
// the filters live in the URL with the paging, so the page's back link returns to the same list and a filtered list can be
// shared. TES-505: filters by project and organization (`?project=<id>,<id>&organization=<id>`), an Organizations column.
import { cn } from '@/lib/utils'
import { TONE_TEXT } from '@/lib/tone'
import { useDeferredValue, useEffect, useState, type FormEvent } from 'react'
import { useParams, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, Check, ChevronsUpDown, FolderKanban, FolderPlus, KeyRound, Loader2, LogOut, Mail, MoreHorizontal, RotateCw, ShieldCheck, ShieldOff, Trash2, UserPlus, Users, X, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { membersApi, roleBody, type Invitation, type InviteResult, type MemberPlan, type UserRow } from '@/lib/identity'
import { BulkPreviewDialog } from '@/components/identity/roles' // feat/org-roles
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { ago, fullDate } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { CodeBlock, EmptyState, ErrorState, PageHeader } from '@/components/app/common'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { confirmDialog } from '@/components/app/confirm'
import { InvitationStatusBadge } from '@/components/identity/badges'
import { ResetLinkDialog, RoleItems, UserDetailPage, useUserActions } from './UserDetailPage'
import { IdsFilter, OrganizationsCell, RoleCell, readIds, writeIds } from './UserFilters'
import { useOrganizations } from '@/lib/organizations'
import { toastError } from '@/lib/toast'
import { useAdminRoleStepUp, useStepUpRetry } from '@/components/identity/StepUp' // TES-596
import { useProjectRoles } from '@/lib/queries'
import { TimeAgo } from '@/components/app/TimeAgo'
import { PersonCell } from '@/components/app/UserAvatar' // TES-824
import { SearchField } from '@/components/app/SearchField'
import { MemberStatusCell, TwoFactorFilter } from '@/components/identity/TwoFactorPolicyCard' // TES-835, TES-846

const STATUSES = ['all', 'active', 'disabled', 'invited', 'admins']

/** Server admin › Users (0.17: a section of the Server admin area): the list at /instance/users, a user at /instance/users/<id>. */
export function UsersPanel() {
  const { uid } = useParams()
  return uid ? <UserDetailPage key={uid} uid={uid} /> : <UsersList />
}

function UsersList() {
  const { me } = useAuth()
  const [params, setParams] = useSearchParams()
  // From the address bar, not the render's params: the router commits a location change in a transition, and a change
  // made before it lands (typing right after Clear) would otherwise bring the old filters back.
  const patchParams = (patch: Record<string, string | null>) => setParams(() => {
    const n = new URLSearchParams(window.location.search)
    for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k) }
    return n
  }, { replace: true })
  const setParam = (k: string, v: string | null) => patchParams({ [k]: v })
  const [tab, setTab] = useState<'users' | 'invitations'>('users')
  const [search, setSearchState] = useState(params.get('q') ?? '')
  const status = STATUSES.includes(params.get('status') ?? '') ? params.get('status')! : 'all'
  const setSearch = (v: string) => { setSearchState(v); setParam('q', v || null) }
  const setStatus = (v: string) => setParam('status', v === 'all' ? null : v)
  // TES-505: members of any of these projects / organizations (both: members of both).
  const projectIds = readIds(params.get('project'))
  const orgIds = readIds(params.get('organization'))
  const setProjects = (ids: string[]) => setParam('project', writeIds(ids))
  const setOrgs = (ids: string[]) => setParam('organization', writeIds(ids))
  const orgs = useOrganizations()
  const projects = useQuery({ queryKey: ['projects', 'all', 'archived'], staleTime: 30_000,
    queryFn: () => api<{ projects: { id: string; name: string; archivedAt?: string | null; organization?: { name: string } | null }[] }>('/v1/projects', { query: { archived: 'include' } }).then((r) => r.projects) })
  const projectOptions = projects.data?.map((p) => ({ id: p.id, name: p.name, hint: [p.organization?.name, p.archivedAt ? 'archived' : null].filter(Boolean).join(' · ') || undefined }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const orgOptions = orgs.orgs.map((o) => ({ id: o.id, name: o.name, hint: o.suspended ? 'suspended' : undefined })).sort((a, b) => a.name.localeCompare(b.name))
  const q = useDeferredValue(search)
  // TES-835: two-factor on or off (?twoFactor=on|off).
  const tf = params.get('twoFactor') === 'on' || params.get('twoFactor') === 'off' ? params.get('twoFactor') as 'on' | 'off' : undefined
  const setTf = (v: 'on' | 'off' | undefined) => patchParams({ twoFactor: v ?? null, page: null })
  const filtered = !!q || status !== 'all' || projectIds.length > 0 || orgIds.length > 0 || !!tf
  const clearFilters = () => { setSearchState(''); patchParams({ q: null, status: null, project: null, organization: null, twoFactor: null, page: null }) }
  const [inviteOpen, setInviteOpen] = useState(false)
  // TES-364: server paging; page, page size and sort live in the URL.
  const t = useTableState({ defaultSort: 'name', defaultOrder: 'asc', resetOn: [q, status, projectIds, orgIds, tf] })
  const users = useQuery({ queryKey: ['users', q, status, projectIds, orgIds, tf, t.query], placeholderData: (prev) => prev,
    queryFn: () => api<{ users: UserRow[]; total: number }>('/v1/instance/users', { query: { q, status: status === 'all' ? undefined : status === 'admins' ? undefined : status, admins: status === 'admins' ? 1 : undefined,
      projectId: writeIds(projectIds) ?? undefined, organizationId: writeIds(orgIds) ?? undefined, twoFactor: tf, ...t.query } }) })
  const columns: Column<UserRow>[] = [
    { id: 'name', header: 'User', sortable: true, firstOrder: 'asc', primary: true, cell: (u) => (
      <PersonCell name={u.name} email={u.email} you={u.id === me?.user.id} badges={u.twoFactor ? <ShieldCheck className={cn('size-3.5 shrink-0', TONE_TEXT.ok)} aria-label="Two-factor on" /> : undefined} />) },
    // TES-846: the account's status and the two-factor exception ("2FA: 4 days left") side by side.
    { id: 'status', header: 'Status', sortable: true, firstOrder: 'asc', showFrom: 'sm', cell: (u) => <MemberStatusCell member={u} /> },
    // TES-791: the highest role at a glance; its tooltip lists every role.
    { id: 'role', header: 'Role', showFrom: 'md', title: 'The highest role the person holds', cell: (u) => <RoleCell user={u} /> },
    { id: 'projects', header: 'Projects', sortable: true, align: 'right', showFrom: 'md', className: 'text-muted-foreground tabular-nums', cell: (u) => u.projectCount },
    // TES-505: narrow tables drop Last sign-in first, then Organizations, then Projects (no horizontal scrolling).
    ...(orgs.supported ? [{ id: 'organizations', header: 'Organizations', sortable: true, align: 'right', showFrom: 'lg', title: 'Organizations the person belongs to', cell: (u) => <OrganizationsCell user={u} /> } satisfies Column<UserRow>] : []),
    { id: 'lastLogin', header: 'Last sign-in', sortable: true, showFrom: orgs.supported ? 'xl' : 'md', className: 'text-muted-foreground', cell: (u) => <TimeAgo date={u.lastLoginAt} fallback="Never" /> },
    { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (u) => <div data-no-row-click><UserMenu user={u} self={u.id === me?.user.id} /></div> },
  ]
  // feat/org-roles: select users, then Add to project with role… (one request, previewed first).
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [addOpen, setAddOpen] = useState(false)
  const picked = (users.data?.users ?? []).filter((u) => selected.has(u.id))
  const qc = useQueryClient()
  const invites = useQuery({ queryKey: ['instance-invitations'], queryFn: () => api<{ invitations: Invitation[] }>('/v1/instance/invitations').then((r) => r.invitations) })
  const pending = invites.data?.filter((i) => i.status === 'pending').length ?? 0
  return (
    <>
      <PageHeader title="Users" description="Everyone with an account on this server. Open a user to edit their profile, project and organization roles, and see their sign-ins."
        actions={<Button onClick={() => setInviteOpen(true)}><UserPlus />Add user</Button>} />
      <div className="flex flex-wrap items-center gap-3">
        <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
          <TabsList><TabsTrigger value="users"><Users />Users{users.data && <span className="text-muted-foreground tabular-nums">{users.data.total}</span>}</TabsTrigger>
            <TabsTrigger value="invitations"><Mail />Invitations{pending > 0 && <Badge variant="secondary" className="h-4 px-1 text-[10px]">{pending}</Badge>}</TabsTrigger></TabsList>
        </Tabs>
        {tab === 'users' && (
          <div className="flex w-full min-w-0 flex-wrap items-center gap-2 lg:ml-auto lg:w-auto lg:justify-end" role="group" aria-label="Filter users" data-testid="user-filters">
            <SearchField className="w-full sm:w-64" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or email" aria-label="Search users" />
            <Select value={status} onValueChange={setStatus}><SelectTrigger className="w-36" aria-label="Filter"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All users</SelectItem><SelectItem value="active">Active</SelectItem><SelectItem value="disabled">Disabled</SelectItem><SelectItem value="invited">Invited</SelectItem><SelectItem value="admins">Instance admins</SelectItem></SelectContent></Select>
            <IdsFilter label="Project" plural="projects" icon={FolderKanban} options={projectOptions} loading={projects.isLoading} value={projectIds} onChange={setProjects} testId="filter-project" />
            {orgs.supported && <IdsFilter label="Organization" plural="organizations" icon={Building2} options={orgOptions} loading={orgs.isLoading} value={orgIds} onChange={setOrgs} testId="filter-organization" />}
            <TwoFactorFilter value={tf} onChange={setTf} />
            {filtered && <Button variant="ghost" onClick={clearFilters} data-testid="clear-user-filters"><X />Clear</Button>}
          </div>
        )}
      </div>
      {tab === 'users' && selected.size > 0 && (
        <div role="region" aria-label="Selection" className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm" data-testid="user-selection">
          <span className="font-medium">{selected.size} selected</span>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
            <Button size="sm" onClick={() => setAddOpen(true)} data-testid="bulk-add-to-project"><FolderPlus />Add to project with role…</Button>
          </div>
        </div>
      )}
      {tab === 'users' ? (
        <DataTable label="Users" selection={{ selected, onChange: setSelected, label: (u) => `Select ${u.name || u.email}` }} columns={columns} rows={users.data?.users} total={users.data?.total} rowKey={(u) => u.id} state={t}
          loading={users.isLoading} fetching={users.isFetching && !users.isLoading} error={users.error} onRetry={() => users.refetch()}
          rowHref={(u) => `/instance/users/${u.id}${location.search}`} rowLabel={(u) => u.name || u.email} itemLabel="users" maxHeight={null}
          rowProps={(u) => ({ 'data-testid': 'user-row', 'data-email': u.email })}
          empty={<EmptyState icon={Users} title={filtered ? 'No users match' : 'No users'}
            action={filtered ? <Button variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button> : undefined}>
            {filtered ? `No account matches ${[q && 'the search', status !== 'all' && 'the status', projectIds.length && (projectIds.length > 1 ? 'the projects' : 'the project'), orgIds.length && (orgIds.length > 1 ? 'the organizations' : 'the organization'), tf && 'the two-factor filter'].filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' and $1')}.` : undefined}
          </EmptyState>} />
      ) : <InstanceInvitations q={invites} />}
      <InviteUserDialog open={inviteOpen} onOpenChange={setInviteOpen} />
      <AddToProjectBulk open={addOpen} onOpenChange={setAddOpen} userIds={[...selected]} count={selected.size} names={picked.map((u) => u.name || u.email)}
        projects={projects.data?.filter((x) => !x.archivedAt) ?? []} onDone={() => { setSelected(new Set()); qc.invalidateQueries({ queryKey: ['users'] }) }} />
    </>
  )
}

function UserMenu({ user, self }: { user: UserRow; self: boolean }) {
  const a = useUserActions(user)
  if (self) return null
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${user.email}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem onSelect={() => a.resetLink(false)}><KeyRound />Create reset link</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => a.resetLink(true)}><Mail />Email reset link</DropdownMenuItem>
          <DropdownMenuItem onSelect={a.toggleAdmin}><ShieldCheck />{user.isInstanceAdmin ? 'Remove instance admin' : 'Make instance admin'}</DropdownMenuItem>
          <DropdownMenuItem onSelect={a.signOut}><LogOut />Sign out everywhere</DropdownMenuItem>
          {user.twoFactor && <DropdownMenuItem onSelect={a.reset2fa}><ShieldOff />Reset two-factor</DropdownMenuItem>}
          <DropdownMenuItem onSelect={a.toggleDisabled}><XCircle />{user.status === 'disabled' ? 'Enable' : 'Disable'}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => a.remove()}><Trash2 />Delete user</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ResetLinkDialog link={a.link} email={user.email} onClose={() => a.setLink(null)} />
      {a.stepUpDialog}
    </>
  )
}

function InstanceInvitations({ q }: { q: ReturnType<typeof useQuery<Invitation[]>> }) {
  const qc = useQueryClient()
  const [link, setLink] = useState<string | null>(null)
  const reload = () => qc.invalidateQueries({ queryKey: ['instance-invitations'] })
  const stepUp = useStepUpRetry() // TES-596: a new link of an instance admin invitation
  const resend = async (i: Invitation) => { try {
    const r = await stepUp.run({ action: 'instance-admin', title: `Resend the invitation for ${i.email}?`, description: 'It makes them an instance admin. The new link replaces the old one.', confirmLabel: 'Resend' },
      (proof) => api<InviteResult>(`/v1/instance/invitations/${i.id}/resend`, { method: 'POST', body: proof }))
    if (!r) return
    toast.success(r.emailSent ? `Invitation re-sent to ${i.email}` : 'New invite link created'); if (r.inviteUrl) setLink(r.inviteUrl); reload() } catch (e) { toastError(e) } }
  const revoke = async (i: Invitation) => {
    if (!(await confirmDialog({ title: `Revoke the invitation for ${i.email}?`, description: 'The invite link stops working.', confirmLabel: 'Revoke', destructive: true }))) return
    try { await api(`/v1/instance/invitations/${i.id}`, { method: 'DELETE' }); toast.success('Invitation revoked'); reload() } catch (e) { toastError(e) }
  }
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  return (
    <div className="space-y-4">
      {stepUp.dialog}
      {link && <div className="space-y-2 rounded-xl border bg-card p-4"><div className="text-sm font-medium">New invite link</div><CodeBlock code={link} /><Button size="sm" variant="ghost" onClick={() => setLink(null)}>Dismiss</Button></div>}
      <DataTable label="Invitations" rows={q.data} rowKey={(i) => i.id} loading={q.isLoading} maxHeight={null} hidePager
        empty={<EmptyState icon={Mail} title="No invitations">Users you invite without a password appear here until they accept.</EmptyState>}
        columns={[
          { id: 'email', header: 'Email', cell: (i) => <><div className="font-medium [overflow-wrap:anywhere]">{i.email}</div><div className="text-xs text-muted-foreground">{i.roleLabel}{i.invitedByName && ` · by ${i.invitedByName}`}</div></> },
          { id: 'status', header: 'Status', cell: (i) => <InvitationStatusBadge status={i.status} /> },
          { id: 'invited', header: 'Invited', showFrom: '2xl', className: 'text-muted-foreground', cell: (i) => <TimeAgo date={i.createdAt} /> },
          { id: 'expires', header: 'Expires', showFrom: '2xl', className: 'text-muted-foreground', cell: (i) => <span title={fullDate(i.expiresAt)}>{i.status === 'pending' ? ago(i.expiresAt) : '—'}</span> },
          { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (i) => (i.status === 'pending' || i.status === 'expired') && (
            <DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${i.email}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end"><DropdownMenuItem onSelect={() => resend(i)}><RotateCw />Resend</DropdownMenuItem>{i.status === 'pending' && <DropdownMenuItem variant="destructive" onSelect={() => revoke(i)}><XCircle />Revoke</DropdownMenuItem>}</DropdownMenuContent></DropdownMenu>
          ) },
        ] satisfies Column<Invitation>[]} />
    </div>
  )
}

function InviteUserDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const [withPassword, setWithPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ email: string; inviteUrl?: string; emailSent?: boolean; created?: boolean } | null>(null)
  const close = (o: boolean) => { if (!o) { setResult(null); setWithPassword(false) } onOpenChange(o) }
  const stepUp = useStepUpRetry() // TES-596: a new instance admin asks "Confirm it's you"
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const fd = new FormData(e.currentTarget)
    const body = { email: fd.get('email'), name: fd.get('name') || undefined, isInstanceAdmin: fd.get('admin') === 'on', password: withPassword ? fd.get('password') : undefined }
    setBusy(true)
    try {
      const r = await stepUp.run({ action: 'instance-admin', title: `Make ${String(body.email)} an instance admin?`, description: 'Instance admins are owners of every project and manage all users. Every instance admin gets an email notice.', confirmLabel: withPassword ? 'Create user' : 'Send invitation' },
        (proof) => api<{ user?: { email: string }; invitation?: Invitation; inviteUrl?: string; emailSent?: boolean }>('/v1/instance/users', { body: { ...body, ...proof } }))
      if (!r) return
      setResult({ email: String(body.email), inviteUrl: r.inviteUrl, emailSent: r.emailSent, created: !!r.user })
      qc.invalidateQueries({ queryKey: ['users'] }); qc.invalidateQueries({ queryKey: ['instance-invitations'] })
    } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  return (
    <>
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        {result ? (
          <div className="space-y-5">
            <DialogHeader><DialogTitle>{result.created ? 'User created' : 'Invitation sent'}</DialogTitle>
              <DialogDescription>{result.created ? `${result.email} can sign in now.` : result.emailSent && !result.inviteUrl ? `We emailed an invitation to ${result.email}.` : `Send this link to ${result.email}. It works once and expires in 7 days.`}</DialogDescription></DialogHeader>
            {result.inviteUrl && <CodeBlock code={result.inviteUrl} />}
            <DialogFooter><Button onClick={() => close(false)}>Done</Button></DialogFooter>
          </div>
        ) : (
          <form className="space-y-5" onSubmit={submit}>
            <DialogHeader><DialogTitle>Add a user</DialogTitle><DialogDescription>Invite someone by email, or create the account with a password yourself. Then add them to projects from their details here.</DialogDescription></DialogHeader>
            <div className="space-y-2"><Label htmlFor="nu-email">Email</Label><Input id="nu-email" name="email" type="email" required autoFocus placeholder="colleague@example.com" /></div>
            <div className="space-y-2"><Label htmlFor="nu-name">Name <span className="font-normal text-muted-foreground">(optional)</span></Label><Input id="nu-name" name="name" /></div>
            <label className="flex items-center justify-between gap-4 text-sm"><span><span className="font-medium">Set a password now</span><span className="block text-muted-foreground">Otherwise they choose one from the invitation.</span></span><Switch checked={withPassword} onCheckedChange={setWithPassword} /></label>
            {withPassword && <div className="space-y-2"><Label htmlFor="nu-pw">Password</Label><Input id="nu-pw" name="password" type="password" required minLength={10} autoComplete="new-password" /></div>}
            <Label className="flex items-center gap-2 font-normal"><Checkbox name="admin" />Instance admin (owner of every project)</Label>
            <DialogFooter><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button><Button disabled={busy}>{busy && <Loader2 className="animate-spin" />}{withPassword ? 'Create user' : 'Send invitation'}</Button></DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
    {stepUp.dialog}
    </>
  )
}

/**
 * feat/org-roles: Admin › Users › Add to project with role…: the selected users get one role in one project (built-in,
 * the project's own roles or its organization's). The dry run says who joins, who changes and what blocks it; one
 * request applies it (PATCH /v1/projects/:pid/members). Users who have not activated their account are skipped.
 */
function AddToProjectBulk({ open, onOpenChange, userIds, count, names, projects, onDone }: {
  open: boolean; onOpenChange: (o: boolean) => void; userIds: string[]; count: number; names: string[]
  projects: { id: string; name: string; organization?: { name: string } | null }[]; onDone: () => void
}) {
  const [pid, setPid] = useState('')
  const [role, setRole] = useState('editor')
  const [pickOpen, setPickOpen] = useState(false)
  const [plan, setPlan] = useState<MemberPlan | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const roles = useProjectRoles(pid || undefined)
  const chosen = projects.find((x) => x.id === pid)
  const preview = async () => {
    if (!pid) return
    setLoading(true); setError(null)
    try { setPlan(await membersApi.bulk(pid, { userIds, ...roleBody(role), dryRun: true })) } catch (e) { setError(e) } finally { setLoading(false) }
  }
  const key = open && pid ? `${pid}:${role}:${userIds.join(',')}` : null
  useEffect(() => { setPlan(null); if (key) void preview() }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const close = (o: boolean) => { if (!o) { setPid(''); setRole('editor'); setPlan(null); setError(null) } onOpenChange(o) }
  const stepUp = useAdminRoleStepUp() // TES-596 (third review)
  const apply = async () => {
    setBusy(true)
    try {
      const r = await stepUp.run((proof) => membersApi.bulk(pid, { userIds, ...roleBody(role), ...proof }))
      if (!r) return
      toast.success(`${r.counts.add} added to ${chosen?.name ?? 'the project'}${r.counts.change ? `, ${r.counts.change} changed` : ''}`, r.counts.skip ? { description: `${r.counts.skip} skipped: they have not activated their account (invite them from the project).` } : undefined)
      onDone(); close(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const label = roles.data ? [...roles.data.roles, ...(roles.data.organizationRoles ?? [])].find((r) => r.id === role)?.name ?? role.charAt(0).toUpperCase() + role.slice(1) : role
  return (
    <>
    {stepUp.dialog}
    <BulkPreviewDialog open={open} onOpenChange={close} plans={pid ? (plan ? [plan] : null) : []} loading={loading} error={error} onRetry={preview} busy={busy} onConfirm={apply}
      title={`Add ${count} user${count === 1 ? '' : 's'} to a project`}
      description={<>{names.slice(0, 3).join(', ')}{names.length > 3 ? ` and ${names.length - 3} more` : ''}. Choose the project and the role; the preview shows who joins and who changes.</>}
      confirmLabel="Add to project">
      <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="bulk-project">Project</Label>
          <Popover open={pickOpen} onOpenChange={setPickOpen}>
            <PopoverTrigger asChild>
              <Button id="bulk-project" type="button" variant="outline" role="combobox" aria-expanded={pickOpen} className="w-full justify-between font-normal">
                <span className="truncate">{chosen?.name ?? 'Choose a project'}</span><ChevronsUpDown className="opacity-50" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start">
              <Command>
                <CommandInput placeholder="Search projects" />
                <CommandList>
                  <CommandEmpty>No project found.</CommandEmpty>
                  <CommandGroup>
                    {projects.map((x) => (
                      <CommandItem key={x.id} value={`${x.name} ${x.id}`} onSelect={() => { setPid(x.id); setRole('editor'); setPickOpen(false) }}>
                        <Check className={pid === x.id ? 'opacity-100' : 'opacity-0'} /><span className="truncate">{x.name}</span>
                        {x.organization?.name && <span className="ml-auto truncate text-xs text-muted-foreground">{x.organization.name}</span>}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
        </div>
        <div className="space-y-2">
          <Label htmlFor="bulk-project-role">Role</Label>
          <Select value={role} onValueChange={setRole} disabled={!pid}>
            <SelectTrigger id="bulk-project-role" className="w-full"><SelectValue>{label}</SelectValue></SelectTrigger>
            <SelectContent><RoleItems roles={roles.data} /></SelectContent>
          </Select>
        </div>
        {!pid && <p className="text-sm text-muted-foreground">Choose a project to see the preview.</p>}
      </div>
    </BulkPreviewDialog>
    </>
  )
}
