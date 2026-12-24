// Settings → Members (TES-031): members with built-in or custom roles, and the project's invitations. 2026-12-04: a row
// opens the member's page (./MemberPage.tsx; the name is the link, the checkbox and menu stay in the row), and Export
// downloads every member (of the role filter) or the selected ones as CSV or JSON. The Role column is a label: the role
// changes in a dialog (⋯ › Change role…, the member's page) or for the selection (Change role…, with a preview).
import { cn } from '@/lib/utils'
import { TONE_TEXT } from '@/lib/tone'
import { useAdminRoleStepUp } from '@/components/identity/StepUp' // TES-596 (third review)
import { BulkMembersDialog } from '@/components/identity/BulkMembersDialog'
import { InvitationsTable } from '@/components/identity/InvitationsTable'
import { SelectionBar } from '@/components/app/list-header'
import { ChangeRoleDialog, ROLE_DESC, RolePicker, canChangeRole, useRoleOptions, type RoleOptions } from '@/components/identity/ChangeRoleDialog'
import { SeeAsMenuItem } from '@/components/app/SeeAs' // TES-493
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, FileJson, FileSpreadsheet, Filter, Hand, IdCard, Loader2, Mail, MoreHorizontal, ShieldCheck, UserCog, UserMinus, UserPlus, Users } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import type { Role } from '@/lib/types'
import { membersApi, parseEmailList, roleBody, MAX_BULK_INVITES, type BulkInviteResult, type Invitation, type InviteResult, type MemberRow } from '@/lib/identity'
import { EmailListField, InvitePreviewList, RoleOptionItems, RoleSourceBadge, roleTitle, sendable } from '@/components/identity/roles' // feat/org-roles
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { levelBase, twoFactorApi, twoFactorKey } from '@/lib/two-factor'
import { Switch } from '@/components/ui/switch'
import { SectionCard } from '@/components/app/layout'
import { qk } from '@/lib/queries'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { CodeBlock, EmptyState } from '@/components/app/common'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { handOverDialog, memberRemoved, removeMemberRequest } from '@/components/identity/HandOver'
import { handOverApi, type HandOverInput } from '@/lib/handover'
import { ReadOnlyNotice, SettingsHeader } from './shared'
import { toastError } from '@/lib/toast'
import { andList } from '@/lib/format'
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
      {/* TES-885: the people first. What the project asks of them and shows about them is one line; the policy has its tab, the emails a card under the list. */}
      {!ro && <MembersPolicy />}
      <MembersTable />
      {!ro && <MemberEmailsCard />}
    </div>
  )
}

const FACT = 'inline-flex items-center gap-1.5'
const FACT_LINK = 'rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50'

/** For admins, above the list: whether two-factor is required and who sees the emails, each a link to where it changes. */
function MembersPolicy() {
  const p = useProject()
  const q = useQuery({ queryKey: twoFactorKey('project', p.pid), queryFn: () => twoFactorApi.level(levelBase('project', p.pid)) })
  const v = q.data
  const names = v?.policy.roles?.map((id) => roleTitle(v.roleOptions.find((r) => r.id === id)?.name ?? id))
  const policy = !v ? '' : !v.policy.required ? 'not required by this project' : `required for ${!names ? 'everyone' : names.length > 3 ? `${names.length} roles` : andList(names)}${v.counts.coveredOff ? `, ${v.counts.coveredOff} without it` : ''}`
  return (
    <div className="flex min-h-5 flex-wrap items-center gap-x-6 gap-y-1.5 text-sm text-muted-foreground" data-testid="members-policy">
      <span className={FACT}><ShieldCheck className="size-4 shrink-0" aria-hidden />Two-factor
        {q.isLoading ? <Skeleton className="h-4 w-40" /> : <Link to={p.to('settings', 'members', 'two-factor')} className={FACT_LINK} data-testid="members-two-factor">{policy || 'open the policy'}</Link>}</span>
      <span className={FACT}><Mail className="size-4 shrink-0" aria-hidden />Emails
        <Link to="#member-emails" className={FACT_LINK} data-testid="members-emails">shown to {p.project.settings.members?.showEmails === true ? 'every member' : 'admins and editors'}</Link></span>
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
      <TwoFactorPolicyCard level="project" id={p.pid} canManage={!ro} title="Policy" description={null} peopleTo={`${p.to('settings', 'members')}?twoFactor=off`} />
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
        actions={p.can('admin') && <InviteButton />} />
      <ProjectInvitations q={invites} />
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
  const navigate = useNavigate()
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
  const [bulk, setBulk] = useState(false)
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
    const done = await handOverDialog(removeMemberRequest(p.pid, m))
    if (done) { memberRemoved(done, () => navigate(p.to('settings', 'members', 'members', m.id))); reload() }
  }
  const removePicked = async () => {
    const ids = picked.map((m) => m.id), n = ids.length, people = `${n} member${n === 1 ? '' : 's'}`
    const send = (body: { dryRun?: boolean; handOver?: HandOverInput }) => membersApi.bulk(p.pid, { userIds: ids, remove: true, ...body })
    const done = await handOverDialog({
      title: `Remove ${people} from ${p.project.name}?`, description: 'They lose access to this project. Their accounts stay.',
      confirm: { label: 'Remove from project', without: 'Remove without handing over', withHandOver: 'Hand over and remove' },
      view: () => handOverApi.view(p.pid, ids), plan: () => send({ dryRun: true }), check: (input) => handOverApi.handOver(p.pid, ids, input, true),
      run: async (handOver) => [{ people: (await send(handOver ? { handOver } : {})).handedOver ?? [] }],
    })
    if (done) { toast.success(`${people} removed`, { description: done.note }); setSelected(new Set()); reload() }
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
    { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (m) => p.canTakeAway('admin') && m.id !== me?.user.id && (
      <div data-no-row-click onClick={(e) => e.stopPropagation()}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${m.email}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem asChild><Link to={memberTo(m)}><IdCard />{p.moduleOn('profiles') ? 'Open profile' : 'Open member'}</Link></DropdownMenuItem>
          {canChangeRole(p, me, m) && <DropdownMenuItem onSelect={() => setChanging(m)} data-testid="member-change-role"><UserCog />Change role…</DropdownMenuItem>}
          {!ro && !me?.seeAs && m.status === 'active' && !(m.role === 'owner' && !m.roleId && p.role !== 'owner') && <SeeAsMenuItem target={{ user: m, projectId: p.pid, role: m.roleName ?? m.role }} />}
          {!ro && <DropdownMenuItem onSelect={() => resetWelcome(m)} data-testid="member-reset-welcome"><Hand />Show the welcome again</DropdownMenuItem>}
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
      {!ro && (
        <SelectionBar count={picked.length} onClear={() => setSelected(new Set())} testId="member-selection">
          <ExportMenu busy={exporting} label="Export" onPick={(f) => download(f, picked.map((m) => m.id))} testId="members-export-selected" heading={`${picked.length} selected member${picked.length === 1 ? '' : 's'}`} variant="outline" />
          <Button size="sm" onClick={() => setBulk(true)} data-testid="bulk-change-role"><UserCog />Change role…</Button>
          <Button size="sm" variant="destructive" onClick={() => void removePicked()} data-testid="bulk-remove"><UserMinus />Remove from project</Button>
        </SelectionBar>
      )}
      <DataTable label="Members" columns={columns} rows={rows} total={q.data?.total} rowKey={(m) => m.id} state={t} itemLabel="members" maxHeight={null}
        loading={q.isLoading} fetching={q.isFetching && !q.isLoading} error={q.error} onRetry={() => q.refetch()} rowProps={(m) => ({ 'data-testid': 'member-row', 'data-email': m.email })}
        rowHref={memberTo} rowLabel={(m) => `Open ${m.name || m.email}`}
        selection={ro ? undefined : { selected, onChange: setSelected, label: (m) => `Select ${m.name || m.email}`, disabled: (m) => m.id === me?.user.id }}
        empty={filtered ? <EmptyState icon={Filter} title={roleFilter !== 'all' || !profileQ ? 'Nobody matches' : `No ${profileQ} profiles`}>Pick another filter or show all members.</EmptyState> : <EmptyState icon={Users} title="No members">Invite someone to work on this project.</EmptyState>} />
      <BulkRole open={bulk} members={picked} roles={roles} onClose={() => setBulk(false)} onDone={() => { setSelected(new Set()); reload() }} />
      <div className="grid gap-2 rounded-xl border bg-muted/30 p-4 text-sm sm:grid-cols-2">
        {(Object.keys(ROLE_DESC) as Role[]).map((r) => <div key={r}><span className="font-medium capitalize">{r}</span> <span className="text-muted-foreground">— {ROLE_DESC[r]}</span></div>)}
        {roles.all.map((r) => <div key={r.id}><span className="font-medium">{r.name}</span> <span className="text-muted-foreground">— {roles.describe(r.id)}</span></div>)}
      </div>
      <ChangeRoleDialog member={changing} open={!!changing} onOpenChange={(o) => { if (!o) setChanging(null) }} onDone={reload} avatar={changing ? avatars.get(changing.id) : null} />
    </>
  )
}

/**
 * feat/org-roles: a new role for the selected members: pick it, see the dry run (who gets what, what blocks it),
 * confirm. One request (PATCH /v1/projects/:pid/members). Removing them is `removePicked` (TES-985).
 */
function BulkRole({ open, members, roles, onClose, onDone }: { open: boolean; members: MemberRow[]; roles: RoleOptions; onClose: () => void; onDone: () => void }) {
  const p = useProject()
  const [role, setRole] = useState('editor')
  const body = { userIds: members.map((m) => m.id), ...roleBody(role) }
  return (
    <BulkMembersDialog choice={open ? `${role}:${body.userIds.join(',')}` : null} onClose={onClose}
      preview={async () => [await membersApi.bulk(p.pid, { ...body, dryRun: true })]} apply={(proof) => membersApi.bulk(p.pid, { ...body, ...proof })}
      onApplied={(r) => {
        const n = r.counts.change + r.counts.add
        toast.success(`${n} member${n === 1 ? '' : 's'} now ${roles.label(role)}`)
        onDone()
      }}
      title={`Change the role of ${members.length} member${members.length === 1 ? '' : 's'}`} description="Pick the role, then check who gets what. Nothing has changed yet." confirmLabel="Change role">
      <div className="space-y-2">
        <Label htmlFor="bulk-role">New role</Label>
        <RolePicker id="bulk-role" value={role} onChange={setRole} label="New role" roles={roles} />
        {roles.describe(role) && <p className="text-xs text-muted-foreground">{roles.describe(role)}</p>}
      </div>
    </BulkMembersDialog>
  )
}

function ProjectInvitations({ q }: { q: ReturnType<typeof useQuery<Invitation[]>> }) {
  const p = useProject()
  const qc = useQueryClient()
  const stepUp = useAdminRoleStepUp()
  return (
    <>
      {stepUp.dialog}
      <InvitationsTable query={q} onChanged={() => qc.invalidateQueries({ queryKey: ['invitations', p.pid] })}
        resend={!p.can('admin') ? undefined : (i) => stepUp.run((proof) => p.papi.send<InviteResult>(`/invitations/${i.id}/resend`, { method: 'POST', body: proof }))}
        revoke={(i) => p.papi.send(`/invitations/${i.id}`, { method: 'DELETE' })}
        empty={{ title: 'No invitations yet', text: 'People you invite appear here until they accept.' }} />
    </>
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
