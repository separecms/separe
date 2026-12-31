// 0.18 (WS-O2): Organization › Members (administrators): the people in the organization and their roles, pending
// invitations (revoke), invite by email with a role, change a role, remove. The server refuses to remove or demote the last
// administrator (409 last_administrator); the page explains that next to the table.
import { useAdminRoleStepUp } from '@/components/identity/StepUp' // TES-596 (third review)
import { TimeAgo } from '@/components/app/TimeAgo'
import { SeeAsMenuItem } from '@/components/app/SeeAs' // TES-493
import { useState } from 'react'
import { Link } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { FolderKanban, Loader2, LogIn, MoreHorizontal, ShieldAlert, ShieldCheck, UserMinus, UserPlus, Users, X } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { ORG_ROLES, ORG_ROLE_INFO, isLastAdminError, orgApi, orgKeys, type OrgInvitation, type OrgMember, type OrgRole } from '@/lib/organizations'
import { useMediaQuery } from '@/lib/hooks'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DataTable, type Column } from '@/components/app/data-table'
import { SelectionBar } from '@/components/app/list-header'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { EmptyState, ErrorState } from '@/components/app/common'
import { handOverDialog, leaveOrganizationRequest } from '@/components/identity/HandOver'
import { SettingsHeader } from '@/screens/settings/shared'
import { toastError } from '@/lib/toast'
import { useOrg } from './context'
import { PersonCell } from '@/components/app/UserAvatar' // TES-824
import { MemberStatusCell, TwoFactorChip, TwoFactorFilter, useTwoFactorFilter } from '@/components/identity/TwoFactorPolicyCard' // TES-835, TES-846
import { confirmRevokeInvitation } from '@/components/identity/InvitationsTable'
import { OrgInviteDialog, SetRoleInProjects } from './OrgBulk' // feat/org-roles

const LAST_ADMIN_TITLE = 'An organization needs at least one administrator'

export function OrgMembers() {
  const { oid, org, canManage, canTakeAway, settingsPath } = useOrg()
  const { me } = useAuth()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: orgKeys.members(oid), queryFn: () => orgApi.members(oid) })
  // TES-416: the organization home's "Invite people" opens this page with ?invite=1.
  const [params, setParams] = useSearchParams()
  const [inviteOpen, setInviteOpenState] = useState(() => params.get('invite') === '1' && canManage)
  const setInviteOpen = (o: boolean) => {
    setInviteOpenState(o)
    if (!o && params.has('invite')) setParams((next) => { next.delete('invite'); return next }, { replace: true })
  }
  const [lastAdmin, setLastAdmin] = useState<{ message: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  // feat/org-roles: select people, then Set role in projects….
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [setRolesOpen, setSetRolesOpen] = useState(false)
  // TES-835: two-factor on or off (in the URL); the list is whole, so it filters here.
  const [tf, setTf] = useTwoFactorFilter()
  const everyone = q.data?.members ?? []
  const members = tf ? everyone.filter((m) => m.twoFactor === (tf === 'on')) : everyone
  const picked = members.filter((m) => selected.has(m.userId))
  const invitations = (q.data?.invitations ?? []).filter((i) => !i.status || i.status === 'pending')
  const admins = everyone.filter((m) => m.role === 'administrator').length
  // One role control per row: in its column from sm up, under the name on phones.
  const phone = useMediaQuery('(max-width: 639px)')
  const role = (m: OrgMember, cls: string) => canManage ? (
    <Select value={m.role} onValueChange={(v) => setRole(m, v as OrgRole)} disabled={busy === m.userId}>
      <SelectTrigger size="sm" className={cls} aria-label={`Role of ${m.name || m.email}`}><SelectValue /></SelectTrigger>
      <SelectContent>{ORG_ROLES.map((r) => <SelectItem key={r} value={r}>{ORG_ROLE_INFO[r].title}</SelectItem>)}</SelectContent>
    </Select>
  ) : <span className={cls}>{ORG_ROLE_INFO[m.role].title}</span>
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: orgKeys.members(oid) }), qc.invalidateQueries({ queryKey: orgKeys.list }), qc.invalidateQueries({ queryKey: orgKeys.usage(oid) }), qc.invalidateQueries({ queryKey: orgKeys.overview(oid) })])
  /** Shows 409 last_administrator next to the table (a toast would vanish before it is read); other errors toast. */
  const fail = (e: unknown) => {
    if (isLastAdminError(e)) { setLastAdmin({ message: describeError(e).title }); return }
    toastError(e)
  }
  const stepUp = useAdminRoleStepUp() // TES-596 (third review): administrator asks "Confirm it's you"
  const setRole = async (m: OrgMember, role: OrgRole) => {
    if (role === m.role) return
    setBusy(m.userId); setLastAdmin(null)
    try {
      const r = await stepUp.run((proof) => orgApi.setRole(oid, m.userId, role, proof))
      if (r !== undefined) toast.success(`${m.name || m.email} is now ${ORG_ROLE_INFO[role].title.toLowerCase()}`)
      await refresh()
    } catch (e) { fail(e) } finally { setBusy(null) }
  }
  const remove = async (m: OrgMember) => {
    const self = m.userId === me?.user.id
    setLastAdmin(null)
    const done = await handOverDialog(leaveOrganizationRequest({ id: oid, name: org.name }, { id: m.userId, name: m.name, email: m.email }, self, (e) => { if (!isLastAdminError(e)) return false; fail(e); return true }))
    if (done) { toast.success(self ? `You left ${org.name}` : 'Member removed', { description: done.note }); await refresh() }
  }
  const revokeInvitation = async (i: OrgInvitation) => {
    if (!(await confirmRevokeInvitation(i.email))) return
    setBusy(i.id)
    try {
      await orgApi.revokeInvitation(oid, i.id)
      qc.setQueryData<Awaited<ReturnType<typeof orgApi.members>>>(orgKeys.members(oid), (d) => d && { ...d, invitations: d.invitations?.filter((x) => x.id !== i.id) })
      toast.success('Invitation revoked')
    } catch (e) { toastError(e) } finally { setBusy(null); void refresh() } // also after a refusal: it may be accepted by now
  }
  return (
    <>
      <SettingsHeader title="Members" description="People in this organization and their organization roles. Project roles are separate: they are set in each project's Settings › Members."
        actions={canManage && <Button onClick={() => setInviteOpen(true)} data-testid="org-invite"><UserPlus />Invite member</Button>} />
      {lastAdmin && (
        <Alert variant="destructive" role="alert" data-testid="last-admin-alert" className="pr-10">
          <ShieldAlert />
          <AlertTitle>{LAST_ADMIN_TITLE}</AlertTitle>
          <AlertDescription>
            {lastAdmin.message.replace(/\.$/, '') !== LAST_ADMIN_TITLE && <p>{lastAdmin.message}</p>}
            <p>Make another member an administrator first, then change this role or remove the person.</p>
          </AlertDescription>
          <Button variant="ghost" size="icon-sm" className="absolute top-2 right-2" aria-label="Dismiss" onClick={() => setLastAdmin(null)}><X /></Button>
        </Alert>
      )}
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? <Skeleton className="h-48 rounded-xl" /> : everyone.length === 0 ? (
        <EmptyState icon={Users} variant="card" title="No members yet" action={canManage && <Button onClick={() => setInviteOpen(true)}><UserPlus />Invite the first member</Button>}>Invite people by email; they choose a password when they accept.</EmptyState>
      ) : (
        <>
        {canManage && (
          <SelectionBar count={picked.length} onClear={() => setSelected(new Set())} testId="org-member-selection">
            <Button size="sm" onClick={() => setSetRolesOpen(true)} data-testid="org-set-role-in-projects"><FolderKanban />Set role in projects…</Button>
          </SelectionBar>
        )}
        {canManage && everyone.some((m) => m.twoFactor !== undefined) && (
          <div className="flex flex-wrap items-center gap-2"><TwoFactorFilter value={tf} onChange={(v) => { setTf(v); setSelected(new Set()) }} />
            {tf && <span className="text-sm text-muted-foreground" data-testid="org-two-factor-count">{members.length} of {everyone.length}</span>}</div>
        )}
        <DataTable label="Members" testId="org-members" rows={members} empty={tf === 'off' ? <EmptyState icon={ShieldCheck} title="Everyone has two-factor authentication on" size="compact" /> : undefined} rowKey={(m) => m.userId} maxHeight={null} hidePager
          selection={canManage ? { selected, onChange: setSelected, label: (m) => `Select ${m.name || m.email}` } : undefined}
          rowProps={(m) => ({ 'data-testid': `org-member-${m.email}` })}
          columns={[
            { id: 'member', header: 'Member', cell: (m) => (
              <PersonCell name={m.name} email={m.email} you={m.userId === me?.user.id}
                badges={<>{m.role === 'administrator' && admins === 1 && <Badge variant="outline" className="h-5 px-1.5 text-[10px] font-normal" title="The only administrator: make someone else an administrator before changing this role">Last administrator</Badge>}</>}
                below={phone ? <><TwoFactorChip member={m} className="mt-1" /><div className="mt-2">{role(m, 'w-40')}</div></> : undefined} />
            ) },
            ...(phone ? [] : [{ id: 'role', header: 'Role', width: '11rem', cell: (m) => role(m, 'w-36') } satisfies Column<OrgMember>]),
            // TES-846: the account's status and the two-factor exception ("2FA: 4 days left"), as in the other members lists.
            ...(phone || !canManage ? [] : [{ id: 'status', header: 'Status', width: '14rem', cell: (m) => <MemberStatusCell member={m} /> } satisfies Column<OrgMember>]),
            { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (m) => canTakeAway && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${m.name || m.email}`} disabled={busy === m.userId}>{busy === m.userId ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}</Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {canManage && m.userId !== me?.user.id && !me?.seeAs && <SeeAsMenuItem target={{ user: { id: m.userId, name: m.name, email: m.email }, organizationId: oid, role: ORG_ROLE_INFO[m.role]?.title }} />}{/* TES-493 */}
                  <DropdownMenuItem asChild><Link to={`${settingsPath('sign-ins')}?user=${encodeURIComponent(m.userId)}`}><LogIn />Sign-ins</Link></DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" onSelect={() => remove(m)}><UserMinus />{m.userId === me?.user.id ? 'Leave organization' : 'Remove from organization'}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) },
          ] satisfies Column<OrgMember>[]} />
        </>
      )}
      {invitations.length > 0 && (
        <section aria-labelledby="org-invitations" className="space-y-3">
          <h2 id="org-invitations" className="text-sm font-semibold">Pending invitations</h2>
          <ul className="divide-y rounded-xl border" data-testid="org-invitations">
            {invitations.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm">
                <span className="min-w-0 flex-1 truncate font-medium">{i.email}</span>
                <Badge variant="secondary">{ORG_ROLE_INFO[i.role]?.title ?? i.role}</Badge>
                {i.createdAt && <span className="text-xs text-muted-foreground">Invited <TimeAgo date={i.createdAt} /></span>}
                {canTakeAway && <Button variant="ghost" size="sm" disabled={busy === i.id} aria-label={`Revoke the invitation for ${i.email}`} onClick={() => void revokeInvitation(i)}>{busy === i.id && <Loader2 className="animate-spin" />}Revoke</Button>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <OrgInviteDialog open={inviteOpen} onOpenChange={setInviteOpen} onDone={refresh} />
      <SetRoleInProjects open={setRolesOpen} onOpenChange={setSetRolesOpen} people={picked} onDone={() => { setSelected(new Set()); refresh() }} />
      {stepUp.dialog}
    </>
  )
}
