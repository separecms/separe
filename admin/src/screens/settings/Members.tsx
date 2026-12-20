// Settings → Members (TES-031): members with built-in or custom roles, and the project's invitations. 2026-12-04: a row
// opens the member's page (./MemberPage.tsx; the name is the link, the checkbox and menu stay in the row), and Export
// downloads every member (of the role filter) or the selected ones as CSV or JSON. The Role column is a label: the role
// changes in a dialog (⋯ › Change role…, the member's page) or for the selection (Change role…, with a preview).
import { cn } from '@/lib/utils'
import { TONE_TEXT } from '@/lib/tone'
import { useAdminRoleStepUp } from '@/components/identity/StepUp' // TES-596 (third review)
import { ChangeRoleDialog, ROLE_DESC, RolePicker, canChangeRole, useRoleOptions, type RoleOptions } from '@/components/identity/ChangeRoleDialog'
import { SeeAsMenuItem } from '@/components/app/SeeAs' // TES-493
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, FileJson, FileSpreadsheet, Filter, Hand, IdCard, Loader2, Mail, MoreHorizontal, RotateCw, ShieldCheck, UserCog, UserMinus, UserPlus, Users, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import type { Role } from '@/lib/types'
import { membersApi, parseEmailList, roleBody, MAX_BULK_INVITES, type BulkInviteResult, type Invitation, type InviteResult, type MemberPlan, type MemberRow } from '@/lib/identity'
import { BulkPreviewDialog, EmailListField, InvitePreviewList, RoleOptionItems, RoleSourceBadge, roleTitle, sendable } from '@/components/identity/roles' // feat/org-roles
import { ago, fullDate } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { SectionCard } from '@/components/app/layout'
import { qk } from '@/lib/queries'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { CodeBlock, EmptyState, ErrorState } from '@/components/app/common'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { confirmDialog } from '@/components/app/confirm'
import { InvitationStatusBadge } from '@/components/identity/badges'
import { ReadOnlyNotice, SettingsHeader } from './shared'
import { toastError } from '@/lib/toast'
import { profilesApi, projectProfilesKey } from '@/lib/profiles'
import { TimeAgo } from '@/components/app/TimeAgo'
import { PersonCell } from '@/components/app/UserAvatar' // TES-824
import { ProfileVisibilityBadge } from '@/components/profiles/ProfileVisibility'
import { welcomeApi } from '@/lib/welcome-state' // TES-778
import { MemberStatusCell, TwoFactorFilter, TwoFactorPolicyCard, useTwoFactorFilter } from '@/components/identity/TwoFactorPolicyCard' // TES-835, TES-846

/** The role select of a form (the invite dialog): names only. Changing a member's role uses ChangeRoleDialog. */
function RoleSelect({ value, onChange, label, className, roles, id }: { value: string; onChange: (v: string) => void; label: string; className?: string; roles: RoleOptions; id?: string }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} size="sm" className={className} aria-label={label}><SelectValue>{<span className="truncate">{roles.label(value)}</span>}</SelectValue></SelectTrigger>
      <SelectContent><RoleOptionItems builtin={roles.builtin} project={roles.custom} organization={roles.organization} current={{ value, label: roles.label(value) }} /></SelectContent>
    </Select>
  )
}

/** Settings › Members › Members: the people of the project. TES-825: invitations are the next tab, not a tab inside. */
export function MembersSettings() {
  const p = useProject()
  const ro = !p.can('admin')
  return (
    <div className="space-y-6">
      <SettingsHeader plain title="Members" description={<>People with access to this project and their roles. Define project-specific roles under <Link to={p.to('settings', 'members', 'roles')} className="underline underline-offset-4">Roles</Link>.</>}
        actions={!ro && <InviteButton />} />
      <ReadOnlyNotice />
      {!ro && <MemberEmailsCard />}
      <MembersTable />
    </div>
  )
}

/**
 * Settings › Members › Two-factor (admins; TES-835): the project's two-factor policy. TES-881: a tab next to Roles, as
 * Two-factor is next to Members and Roles in Organization settings. The people without it are the Members table's
 * "Two-factor: off" filter.
 */
export function TwoFactorSettings() {
  const p = useProject()
  const ro = !p.can('admin')
  return (
    <div className="space-y-4" data-testid="project-two-factor">
      <SettingsHeader plain title="Two-factor authentication" description={`Who in ${p.project.name} must sign in with an authenticator app. A server or organization policy can ask for more; the strictest one applies.`} />
      <TwoFactorPolicyCard level="project" id={p.pid} canManage={!ro} title="Policy" description={null} showPeople={false} />
    </div>
  )
}

/** TES-865: who sees the members' emails. Admins and who may publish always do; the switch shows them to every member. */
function MemberEmailsCard() {
  const p = useProject()
  const qc = useQueryClient()
  const on = p.project.settings.members?.showEmails === true
  const [busy, setBusy] = useState(false)
  const set = async (v: boolean) => {
    setBusy(true)
    try {
      await p.papi.patchProject({ settings: { members: v ? { showEmails: true } : null } })
      await qc.invalidateQueries({ queryKey: qk.project(p.pid) })
      await qc.invalidateQueries({ queryKey: ['members', p.pid] })
      toast.success(v ? 'Every member sees the emails' : 'Emails are for admins and editors')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <SectionCard title="Member emails" id="member-emails" description="Admins, editors and other roles that may publish always see the members' emails. Viewers and contributors see names only. Agents get them only with the admin role.">
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor="member-emails-switch" className="font-normal">Show emails to every member</Label>
        <Switch id="member-emails-switch" checked={on} onCheckedChange={set} disabled={busy} data-testid="member-emails-switch" />
      </div>
    </SectionCard>
  )
}

/** Settings › Members › Invitations (admins): pending and past invitations. */
export function InvitationsSettings() {
  const p = useProject()
  const invites = useQuery({ queryKey: ['invitations', p.pid], queryFn: () => p.papi.get<{ invitations: Invitation[] }>('/invitations').then((r) => r.invitations) })
  const pending = invites.data?.filter((i) => i.status === 'pending').length ?? 0
  return (
    <div className="space-y-6">
      <SettingsHeader plain title="Invitations" description={<>People invited to this project who have not joined yet, and earlier invitations.{pending > 0 && <> {pending} pending.</>}</>}
        actions={<InviteButton />} />
      <InvitationsTable q={invites} />
    </div>
  )
}

/** Invite member…: after sending, the Invitations tab shows what went out. */
function InviteButton() {
  const p = useProject()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button onClick={() => setOpen(true)} data-testid="invite-members"><UserPlus />Invite member</Button>
      <InviteDialog open={open} onOpenChange={setOpen} onDone={(invited) => { if (invited) navigate(p.to('settings', 'members', 'invitations')) }} />
    </>
  )
}

function MembersTable() {
  const p = useProject()
  const { me } = useAuth()
  const qc = useQueryClient()
  const ro = !p.can('admin')
  const roles = useRoleOptions()
  // feat/org-roles: select members (checkboxes, select all on the page), filter by role, change or remove in bulk.
  // TES-555: the role filter is the server's (GET /members?role=), so it covers every member, not only the loaded page.
  const [roleFilter, setRoleFilter] = useState('all')
  // 2026-12-04: whether the profile is public on the websites (GET /members?profile=), while the profiles module is on.
  const profilesOn = p.moduleOn('profiles')
  const [profileFilter, setProfileFilter] = useState<'all' | 'public' | 'private'>('all')
  const profileQ = profilesOn && profileFilter !== 'all' ? profileFilter : undefined
  // TES-364: server paging; page, page size and sort in the URL.
  // TES-835: two-factor on or off (admins; in the URL).
  const [tfFilter, setTfFilter] = useTwoFactorFilter()
  const tfQ = ro ? undefined : tfFilter
  const t = useTableState({ defaultSort: 'name', defaultOrder: 'asc', resetOn: [roleFilter, profileQ, tfQ] })
  const query = { ...t.query, ...(roleFilter === 'all' ? {} : { role: roleFilter }), ...(profileQ ? { profile: profileQ } : {}), ...(tfQ ? { twoFactor: tfQ } : {}) }
  const filtered = roleFilter !== 'all' || !!profileQ || !!tfQ // TES-846: the export follows every filter (role, profile, two-factor)
  const q = useQuery({ queryKey: ['members', p.pid, 'page', query], placeholderData: (prev) => prev,
    queryFn: () => p.papi.send<{ members: MemberRow[]; total: number }>('/members', { method: 'GET', query }) })
  const reload = () => qc.invalidateQueries({ queryKey: ['members', p.pid] })
  const [changing, setChanging] = useState<MemberRow | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulk, setBulk] = useState<'role' | 'remove' | null>(null)
  const memberTo = (m: MemberRow) => p.to('settings', 'members', 'members', m.id)
  // The pictures of the profiles module, when it is on (one request for the list; the table works without them).
  const profilesQ = useQuery({ queryKey: projectProfilesKey(p.pid), queryFn: () => profilesApi.list(p.pid), enabled: profilesOn, staleTime: 60_000 })
  const avatars = new Map((profilesQ.data?.profiles ?? []).filter((x) => x.avatar?.url).map((x) => [x._id, x.avatar!.url]))
  const [exporting, setExporting] = useState(false)
  const download = async (format: 'csv' | 'json', ids?: string[]) => {
    setExporting(true)
    try {
      const n = await membersApi.download(p.pid, { format, ids, role: ids?.length || roleFilter === 'all' ? undefined : roleFilter, profile: ids?.length ? undefined : profileQ, twoFactor: ids?.length ? undefined : tfQ })
      toast.success(`Exported ${n} member${n === 1 ? '' : 's'} as ${format.toUpperCase()}`)
    } catch (e) { toastError(e) } finally { setExporting(false) }
  }
  const rows = q.data?.members
  const picked = (q.data?.members ?? []).filter((m) => selected.has(m.id))
  const remove = async (m: MemberRow) => {
    if (!(await confirmDialog({ title: `Remove ${m.email}?`, description: 'They lose access to this project. Their user account stays.', confirmLabel: 'Remove member', destructive: true }))) return
    try { await p.papi.send(`/members/${m.id}`, { method: 'DELETE' }); toast.success('Member removed'); reload() } catch (e) { toastError(e) }
  }
  // TES-778: the member sees the welcome and the tour again at their next visit (DELETE …/members/:uid/onboarding).
  const resetWelcome = async (m: MemberRow) => {
    try { await welcomeApi.resetMember(p.pid, m.id); toast.success(`${m.name || m.email} sees the welcome again`, { description: 'At their next visit, on any device.' }) } catch (e) { toastError(e) }
  }
  const columns: Column<MemberRow>[] = [
    // TES-472: in a narrow table the name and email give way (truncated) and Status and Joined come later. The column
    // takes the width the others leave (width 100%, max-width 0: the table never grows for a long name), so a name is
    // cut only when the row has no room for it.
    { id: 'name', header: 'Member', sortable: true, firstOrder: 'asc', className: 'w-full max-w-0', cell: (m) => (
      <PersonCell name={m.name} email={m.email} src={avatars.get(m.id)} you={m.id === me?.user.id} nameTestId="member-name"
        badges={m.twoFactor ? <ShieldCheck className={cn('size-3.5 shrink-0', TONE_TEXT.ok)} aria-label="Two-factor on" /> : undefined} />) },
    { id: 'role', header: 'Role', sortable: true, firstOrder: 'asc', cell: (m) => (
      // A label: the role changes in a dialog (⋯ › Change role…, the member's page, the selection bar).
      <div className="flex max-w-20 flex-wrap items-center gap-1.5 sm:max-w-56" data-testid="member-role" /* a long role name is cut here, not the member's name: 80 px on a phone fits the built-in role names and leaves a 16-character name whole */>
        <Badge variant="secondary" className="max-w-full" title={m.roleName ?? roleTitle(m.role)}><span className="truncate">{m.roleName ?? roleTitle(m.role)}</span></Badge>
        {m.roleSource === 'organization' && <RoleSourceBadge source="organization" className="hidden @2xl:inline-flex" />}
      </div>) },
    // 2026-12-04: the profile's public flag (the member page's "Public profile"); hidden in a narrow table like Status.
    ...(profilesOn ? [{ id: 'profile', header: 'Profile', sortable: true, firstOrder: 'desc', showFrom: 'xl', cell: (m) => (
      <ProfileVisibilityBadge isPublic={!!m.profilePublic} testId="member-profile" />) } satisfies Column<MemberRow>] : []),
    // TES-743: account details (status, second factor, sign-ins) are for admins; the list leaves them out for others.
    // TES-846: with the two-factor exception ("2FA: 4 days left") next to the account's status.
    ...(ro ? [] : [{ id: 'status', header: 'Status', showFrom: 'lg', cell: (m) => <MemberStatusCell member={m} /> } satisfies Column<MemberRow>]),
    { id: 'joined', header: 'Joined', sortable: true, showFrom: '3xl', className: 'whitespace-nowrap text-muted-foreground', cell: (m) => <TimeAgo date={m.joinedAt} /> },
    // TES-493: one menu per row, so the role select and the actions fit at 375 px. "See as this user" is for admins: not
    // as an owner unless they are one, not as an account that is not active, never while already seeing as someone.
    { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (m) => !ro && m.id !== me?.user.id && (
      <div data-no-row-click onClick={(e) => e.stopPropagation()}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${m.email}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem asChild><Link to={memberTo(m)}><IdCard />{p.moduleOn('profiles') ? 'Open profile' : 'Open member'}</Link></DropdownMenuItem>
          {canChangeRole(p, me, m) && <DropdownMenuItem onSelect={() => setChanging(m)} data-testid="member-change-role"><UserCog />Change role…</DropdownMenuItem>}
          {!me?.seeAs && m.status === 'active' && !(m.role === 'owner' && !m.roleId && p.role !== 'owner') && <SeeAsMenuItem target={{ user: m, projectId: p.pid, role: m.roleName ?? m.role }} />}
          <DropdownMenuItem onSelect={() => resetWelcome(m)} data-testid="member-reset-welcome"><Hand />Show the welcome again</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => remove(m)}><UserMinus />Remove from project</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      </div>) },
  ]
  // Every role of the project, not only the ones on this page (owner too: anyone may filter by it).
  const filterOptions = [...new Set<string>(['owner', ...roles.builtin, ...roles.all.map((r) => r.id)])]
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Select value={roleFilter} onValueChange={(v) => { setRoleFilter(v); setSelected(new Set()) }}>
          <SelectTrigger size="sm" className="w-48" aria-label="Filter by role" data-testid="member-role-filter"><Filter className="text-muted-foreground" /><SelectValue>{roleFilter === 'all' ? 'All roles' : roles.label(roleFilter)}</SelectValue></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All roles</SelectItem>
            {filterOptions.map((v) => <SelectItem key={v} value={v}>{roles.label(v)}</SelectItem>)}
          </SelectContent>
        </Select>
        {profilesOn && (
          <Select value={profileFilter} onValueChange={(v) => { setProfileFilter(v as typeof profileFilter); setSelected(new Set()) }}>
            <SelectTrigger size="sm" className="w-40" aria-label="Filter by profile" data-testid="member-profile-filter"><SelectValue>{profileFilter === 'all' ? 'All profiles' : profileFilter === 'public' ? 'Public profiles' : 'Team-only profiles'}</SelectValue></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All profiles</SelectItem>
              <SelectItem value="public">Public profiles</SelectItem>
              <SelectItem value="private">Team-only profiles</SelectItem>
            </SelectContent>
          </Select>
        )}
        {!ro && <TwoFactorFilter value={tfFilter} onChange={(v) => { setTfFilter(v); setSelected(new Set()) }} />}
        {filtered && <Button size="sm" variant="ghost" onClick={() => { setRoleFilter('all'); setProfileFilter('all'); setTfFilter(undefined) }}>Show all</Button>}
        <ExportMenu className="ml-auto" busy={exporting} label={filtered ? 'Export these' : 'Export'} onPick={(f) => download(f)} testId="members-export"
          heading={!filtered ? 'Every member' : [roleFilter !== 'all' && `the role ${roles.label(roleFilter)}`, profileQ && `a ${profileQ} profile`, tfQ && `two-factor ${tfQ}`].filter(Boolean).join(' and ').replace(/^/, 'Members with ')} />
      </div>
      {!ro && picked.length > 0 && (
        <div role="region" aria-label="Selection" className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm" data-testid="member-selection">
          <span className="font-medium">{picked.length} selected</span>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
            <ExportMenu busy={exporting} label="Export" onPick={(f) => download(f, picked.map((m) => m.id))} testId="members-export-selected" heading={`${picked.length} selected member${picked.length === 1 ? '' : 's'}`} variant="outline" />
            <Button size="sm" onClick={() => setBulk('role')} data-testid="bulk-change-role"><UserCog />Change role…</Button>
            <Button size="sm" variant="destructive" onClick={() => setBulk('remove')} data-testid="bulk-remove"><UserMinus />Remove from project</Button>
          </div>
        </div>
      )}
      <DataTable label="Members" columns={columns} rows={rows} total={q.data?.total} rowKey={(m) => m.id} state={t} itemLabel="members" maxHeight={null}
        loading={q.isLoading} fetching={q.isFetching && !q.isLoading} error={q.error} onRetry={() => q.refetch()} rowProps={(m) => ({ 'data-testid': 'member-row', 'data-email': m.email })}
        rowHref={memberTo} rowLabel={(m) => `Open ${m.name || m.email}`}
        selection={ro ? undefined : { selected, onChange: setSelected, label: (m) => `Select ${m.name || m.email}`, disabled: (m) => m.id === me?.user.id }}
        empty={filtered ? <EmptyState icon={Filter} title={roleFilter !== 'all' || !profileQ ? 'Nobody matches' : `No ${profileQ} profiles`}>Pick another filter or show all members.</EmptyState> : <EmptyState icon={Users} title="No members">Invite someone to work on this project.</EmptyState>} />
      <BulkMembers mode={bulk} members={picked} roles={roles} onClose={() => setBulk(null)} onDone={() => { setSelected(new Set()); reload() }} />
      <div className="grid gap-2 rounded-xl border bg-muted/30 p-4 text-sm sm:grid-cols-2">
        {(Object.keys(ROLE_DESC) as Role[]).map((r) => <div key={r}><span className="font-medium capitalize">{r}</span> <span className="text-muted-foreground">— {ROLE_DESC[r]}</span></div>)}
        {roles.all.map((r) => <div key={r.id}><span className="font-medium">{r.name}</span> <span className="text-muted-foreground">— {roles.describe(r.id)}</span></div>)}
      </div>
      <ChangeRoleDialog member={changing} open={!!changing} onOpenChange={(o) => { if (!o) setChanging(null) }} onDone={reload} avatar={changing ? avatars.get(changing.id) : null} />
    </>
  )
}

/**
 * feat/org-roles: the bulk change of the selected members. "role": pick a role, see the dry run (who gets what, what
 * blocks it), confirm; "remove": the dry run of the removal, confirm. One request (PATCH /v1/projects/:pid/members).
 */
function BulkMembers({ mode, members, roles, onClose, onDone }: { mode: 'role' | 'remove' | null; members: MemberRow[]; roles: RoleOptions; onClose: () => void; onDone: () => void }) {
  const p = useProject()
  const [role, setRole] = useState('editor')
  const [plan, setPlan] = useState<MemberPlan | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const stepUp = useAdminRoleStepUp()
  const body = (dryRun: boolean) => ({ userIds: members.map((m) => m.id), dryRun, ...(mode === 'remove' ? { remove: true as const } : roleBody(role)) })
  const preview = async (dry = body(true)) => {
    setLoading(true); setError(null)
    try { setPlan(await membersApi.bulk(p.pid, dry)) } catch (e) { setError(e) } finally { setLoading(false) }
  }
  const k = mode ? `${mode}:${role}:${members.map((m) => m.id).join(',')}` : null
  useEffect(() => { setPlan(null); if (k) void preview() }, [k]) // eslint-disable-line react-hooks/exhaustive-deps
  const apply = async () => {
    setBusy(true)
    try {
      const r = await stepUp.run((proof) => membersApi.bulk(p.pid, { ...body(false), ...proof }))
      if (!r) return
      const n = r.counts.change + r.counts.add + r.counts.remove
      toast.success(mode === 'remove' ? `${n} member${n === 1 ? '' : 's'} removed` : `${n} member${n === 1 ? '' : 's'} now ${roles.label(role)}`)
      onDone(); onClose()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <>
    {stepUp.dialog}
    <BulkPreviewDialog open={!!mode} onOpenChange={(o) => { if (!o) onClose() }} plans={plan ? [plan] : null} loading={loading} error={error} onRetry={() => preview()} busy={busy} onConfirm={apply}
      title={mode === 'remove' ? `Remove ${members.length} member${members.length === 1 ? '' : 's'} from ${p.project.name}?` : `Change the role of ${members.length} member${members.length === 1 ? '' : 's'}`}
      description={mode === 'remove' ? 'They lose access to this project. Their accounts stay. Nothing has changed yet.' : 'Pick the role, then check who gets what. Nothing has changed yet.'}
      confirmLabel={mode === 'remove' ? 'Remove from project' : 'Change role'} destructive={mode === 'remove'}>
      {mode === 'role' && (
        <div className="space-y-2">
          <Label htmlFor="bulk-role">New role</Label>
          <RolePicker id="bulk-role" value={role} onChange={setRole} label="New role" roles={roles} />
          {roles.describe(role) && <p className="text-xs text-muted-foreground">{roles.describe(role)}</p>}
        </div>
      )}
    </BulkPreviewDialog>
    </>
  )
}

function InvitationsTable({ q }: { q: ReturnType<typeof useQuery<Invitation[]>> }) {
  const p = useProject()
  const qc = useQueryClient()
  const [link, setLink] = useState<{ email: string; url: string } | null>(null)
  const reload = () => qc.invalidateQueries({ queryKey: ['invitations', p.pid] })
  const stepUp = useAdminRoleStepUp()
  const resend = async (i: Invitation) => {
    try {
      const r = await stepUp.run((proof) => p.papi.send<InviteResult>(`/invitations/${i.id}/resend`, { method: 'POST', body: proof }))
      if (!r) return
      if (r.inviteUrl) setLink({ email: i.email, url: r.inviteUrl })
      toast.success(r.emailSent && !r.inviteUrl ? `Invitation re-sent to ${i.email}` : 'New invite link created', { description: 'The previous link no longer works.' })
      reload()
    } catch (e) { toastError(e) }
  }
  const revoke = async (i: Invitation) => {
    if (!(await confirmDialog({ title: `Revoke the invitation for ${i.email}?`, description: 'The invite link stops working immediately.', confirmLabel: 'Revoke invitation', destructive: true }))) return
    try { await p.papi.send(`/invitations/${i.id}`, { method: 'DELETE' }); toast.success('Invitation revoked'); reload() } catch (e) { toastError(e) }
  }
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  return (
    <div className="space-y-4">
      {stepUp.dialog}
      {link && <div className="space-y-2 rounded-xl border bg-card p-4"><div className="text-sm font-medium">Invite link for {link.email}</div><CodeBlock code={link.url} /><Button size="sm" variant="ghost" onClick={() => setLink(null)}>Dismiss</Button></div>}
      <DataTable label="Invitations" rows={q.data} rowKey={(i) => i.id} loading={q.isLoading} maxHeight={null} hidePager
        empty={<EmptyState icon={Mail} title="No invitations yet">People you invite appear here until they accept.</EmptyState>}
        columns={[
          { id: 'email', header: 'Email', cell: (i) => <><div className="font-medium [overflow-wrap:anywhere]">{i.email}</div>{i.invitedByName && <div className="text-xs text-muted-foreground">by {i.invitedByName}</div>}</> },
          { id: 'role', header: 'Role', cell: (i) => <span className="capitalize">{i.roleLabel}</span> },
          { id: 'status', header: 'Status', cell: (i) => <InvitationStatusBadge status={i.status} /> },
          { id: 'sent', header: 'Sent', showFrom: '2xl', className: 'text-muted-foreground', cell: (i) => <span title={fullDate(i.lastSentAt ?? i.createdAt)}>{ago(i.lastSentAt ?? i.createdAt)}{i.sendCount > 1 && <span className="text-xs"> · {i.sendCount}×</span>}</span> },
          { id: 'expires', header: 'Expires', showFrom: '3xl', className: 'text-muted-foreground', cell: (i) => <span title={fullDate(i.expiresAt)}>{i.status === 'pending' ? ago(i.expiresAt) : '—'}</span> },
          { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (i) => (i.status === 'pending' || i.status === 'expired') && (
            <DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${i.email}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => resend(i)}><RotateCw />Resend</DropdownMenuItem>
                {i.status === 'pending' && <DropdownMenuItem variant="destructive" onSelect={() => revoke(i)}><XCircle />Revoke</DropdownMenuItem>}
              </DropdownMenuContent></DropdownMenu>
          ) },
        ] satisfies Column<Invitation>[]} />
    </div>
  )
}

function InviteDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: (invited: boolean) => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const roles = useRoleOptions()
  const [emails, setEmails] = useState('')
  const [role, setRole] = useState('editor')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ email: string; added: boolean; inviteUrl?: string; emailSent?: boolean; emailError?: string } | null>(null)
  // feat/org-roles: several addresses: a dry run per address first, then one request.
  const [preview, setPreview] = useState<BulkInviteResult | null>(null)
  const [sent, setSent] = useState<BulkInviteResult | null>(null)
  const list = parseEmailList(emails)
  const close = (o: boolean) => { if (!o) { if (result || sent) onDone(!result?.added); setResult(null); setPreview(null); setSent(null); setEmails('') } onOpenChange(o) }
  const refresh = () => { qc.invalidateQueries({ queryKey: ['members', p.pid] }); qc.invalidateQueries({ queryKey: ['invitations', p.pid] }) }
  const stepUp = useAdminRoleStepUp()
  const submit = async () => {
    if (list.length > MAX_BULK_INVITES) { toast.error(`At most ${MAX_BULK_INVITES} addresses per invitation`); return }
    setBusy(true)
    try {
      if (list.length === 1) {
        const r = await stepUp.run((proof) => p.papi.send<{ member: MemberRow | null } & Partial<InviteResult>>('/members', { body: { email: list[0], ...roleBody(role), ...proof } }))
        if (!r) return
        setResult({ email: list[0], added: !!r.member, inviteUrl: r.inviteUrl, emailSent: r.emailSent, emailError: r.emailError })
        refresh()
      } else setPreview(await membersApi.bulkInvite(p.pid, { emails: list, ...roleBody(role), dryRun: true }))
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const send = async () => {
    setBusy(true)
    try {
      const r = await stepUp.run((proof) => membersApi.bulkInvite(p.pid, { emails: list, ...roleBody(role), ...proof }))
      if (!r) return
      setSent(r); setPreview(null); refresh()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const desc = (v: string) => (ROLE_DESC as Record<string, string>)[v] ?? roles.find(v)?.description
  const links = (sent?.results ?? []).filter((l) => l.inviteUrl)
  return (
    <>
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg" data-testid="invite-dialog">
        {sent ? (
          <div className="space-y-5">
            <DialogHeader><DialogTitle>{sent.summary.sent ? `${sent.summary.sent} invitation${sent.summary.sent === 1 ? '' : 's'} sent` : 'No invitations sent'}</DialogTitle>
              <DialogDescription>{links.length ? 'Email delivery is not configured on this server, or some emails failed: send these links yourself. Each works once and expires in 7 days.' : 'You can resend or revoke them under Invitations.'}</DialogDescription></DialogHeader>
            <InvitePreviewList lines={sent.results} done />
            {links.map((l) => <div key={l.email} className="space-y-1"><div className="text-xs font-medium">{l.email}</div><CodeBlock code={l.inviteUrl!} /></div>)}
            <DialogFooter><Button onClick={() => close(false)}>Done</Button></DialogFooter>
          </div>
        ) : preview ? (
          <div className="space-y-5">
            <DialogHeader><DialogTitle>Invite {sendable(preview.results)} of {preview.results.length} address{preview.results.length === 1 ? '' : 'es'} as {roles.label(role)}</DialogTitle>
              <DialogDescription>Only new addresses get an invitation. Members, pending invitations and invalid addresses are left out.</DialogDescription></DialogHeader>
            <InvitePreviewList lines={preview.results} />
            <DialogFooter><Button type="button" variant="outline" onClick={() => setPreview(null)}>Back</Button><Button onClick={send} disabled={busy || !sendable(preview.results)} data-testid="invite-send">{busy && <Loader2 className="animate-spin" />}Send {sendable(preview.results)} invitation{sendable(preview.results) === 1 ? '' : 's'}</Button></DialogFooter>
          </div>
        ) : !result ? (
          <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); submit() }}>
            <DialogHeader><DialogTitle>Invite a member</DialogTitle><DialogDescription>One address: someone with an account is added right away. Several: paste a list, check the preview, and invite them in one go.</DialogDescription></DialogHeader>
            <EmailListField id="inv-email" value={emails} onChange={setEmails} autoFocus />
            <div className="space-y-2"><Label htmlFor="inv-role">Role</Label><RoleSelect id="inv-role" value={role} onChange={setRole} label="Role" className="w-full" roles={roles} />
              {desc(role) && <p className="text-xs text-muted-foreground">{desc(role)}</p>}</div>
            <DialogFooter><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button><Button disabled={busy || !list.length || list.length > MAX_BULK_INVITES} data-testid="invite-submit">{busy && <Loader2 className="animate-spin" />}{list.length > 1 ? `Preview ${list.length} invitations` : 'Invite'}</Button></DialogFooter>
          </form>
        ) : (
          <div className="space-y-6">
            <DialogHeader>
              <DialogTitle>{result.added ? 'Member added' : result.inviteUrl ? 'Share the invite link' : 'Invitation sent'}</DialogTitle>
              <DialogDescription>
                {result.added ? <>{result.email} already had an account and can open this project now.</>
                  : result.inviteUrl ? <>{result.emailError ? `The email could not be sent (${result.emailError}). ` : 'This server does not send email yet, so no invitation went out. '}Send this link to {result.email}. It works once and expires in 7 days.</>
                  : <>We emailed an invitation to {result.email}. You can resend or revoke it under Invitations.</>}
              </DialogDescription>
            </DialogHeader>
            {result.inviteUrl && <CodeBlock code={result.inviteUrl} />}
            <DialogFooter><Button onClick={() => close(false)}>Done</Button></DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
    {stepUp.dialog}
    </>
  )
}

/** Export as CSV (a spreadsheet) or JSON: a small menu, so the button never wraps its label. */
function ExportMenu({ onPick, busy, label, heading, testId, className, variant = 'outline' }: { onPick: (f: 'csv' | 'json') => void; busy: boolean; label: string; heading: string; testId: string; className?: string; variant?: 'outline' | 'ghost' }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant={variant} className={className} disabled={busy} data-testid={testId}>{busy ? <Loader2 className="animate-spin" /> : <Download />}{label}</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{heading}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => onPick('csv')} data-testid={`${testId}-csv`}><FileSpreadsheet />CSV for a spreadsheet</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onPick('json')} data-testid={`${testId}-json`}><FileJson />JSON</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
