// Server admin › Users › <user> (/instance/users/:uid): one user on a page of its own, replacing the narrow detail sheet.
// TES-513: the page was one long column; it is a compact header (picture, name,
// status, key facts, the actions in a menu) over tabs, the active one in the URL (?tab=):
//   Overview  name and email, the account facts, where the user is a member
//   Profile   what the person shares about themselves (the profiles module)
//   Access    instance admin, project roles, organization roles
//   Security  password (reset link, set one), two-factor (reset), AI preferences (an audited read with a reason, TES-551)
//   Sessions  active sessions and the sign-in history
//   Danger zone  disable or enable, delete
// Your own account keeps the self-destructive actions off, with the reason (TES-377).
// API: GET/PATCH/DELETE /v1/instance/users/:id, …/sessions, …/sign-ins, …/reset-link, …/2fa; project and organization members.
import { nameDraft, namesBody, sameDraft, type NameDraft } from '@/lib/names'
import { NameFields, nameErrorOf } from '@/components/identity/NameFields'
import { openSeeAs } from '@/lib/seeAs' // TES-493
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, Check, ChevronDown, ChevronsUpDown, Clock, Eye, FolderKanban, KeyRound, Loader2, LogOut, Mail, Plus, ShieldCheck, ShieldOff, Trash2, UserRound, UserX, X, XCircle, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { api, ApiError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { revokedText, roleBody, type OrganizationRole, type RecoveryAnswer, type ProjectRolesResponse, type SessionInfo, type UserDetail } from '@/lib/identity'
import { RoleOptionItems, RoleSourceBadge } from '@/components/identity/roles' // feat/org-roles
import { orgHomePath } from '@/lib/organizations'
import { fullDate } from '@/lib/time'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { BackLink, DetailHeader } from '@/components/app/detail-page'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CodeBlock, EmptyState, ErrorState, SectionCard } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { SessionList, SignInHistory } from '@/components/identity/sign-ins' // TES-377
import { UserAiPreferencesCard } from '@/components/ai/PreferenceReads' // TES-551: the audited read
import { useAdminRoleStepUp, useStepUpRetry } from '@/components/identity/StepUp' // TES-537, TES-596
import { toastError } from '@/lib/toast'
import { useInstanceModuleOn } from '@/lib/modules'
import { AccountProfileForm } from '@/components/profiles/AccountProfileForm' // TES-483
import { accountProfileKey, profilesApi } from '@/lib/profiles'
import { useProjectRoles, useProjects } from '@/lib/queries'
import { SaveBar } from '@/components/app/SaveBar'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ACCOUNT_STATUS, StatusChip, ToneBadge } from '@/components/app/ToneBadge'
import { UserAvatar, YouMarker } from '@/components/app/UserAvatar'


/** TES-824: a chip only when the account is not active. */
export function UserStatus({ status }: { status: string }) {
  return <StatusChip status={status} map={ACCOUNT_STATUS} />
}

/** Actions shared by the users table's row menu and the user page. */
export function useUserActions(u: { id: string; email: string; isInstanceAdmin: boolean; status: string }) {
  const qc = useQueryClient()
  const reload = () => { qc.invalidateQueries({ queryKey: ['users'] }); qc.invalidateQueries({ queryKey: ['user', u.id] }) }
  const [link, setLink] = useState<{ url: string; emailSent: boolean } | null>(null)
  const stepUp = useStepUpRetry() // TES-537: an instance admin's reset link asks "Confirm it's you"
  // TES-596 (review): a change the server wants confirmed (re-enabling an instance admin) asks "Confirm it's you".
  const patch = async (body: Record<string, unknown>, msg: string) => {
    try {
      const r = await stepUp.run({ action: 'instance-admin', title: `Change ${u.email}?`, description: u.isInstanceAdmin ? 'This account is an instance admin.' : 'This changes how the account signs in.', confirmLabel: 'Confirm' },
        (proof) => api(`/v1/instance/users/${u.id}`, { method: 'PATCH', body: { ...body, ...proof } }))
      if (r === undefined) return
      toast.success(msg); reload()
    } catch (e) { toastError(e) }
  }
  // TES-596: giving instance admin rights asks "Confirm it's you" (the server answers reauth_required).
  const promote = async () => {
    try {
      const r = await stepUp.run({ action: 'instance-admin', title: `Make ${u.email} an instance admin?`, description: 'Instance admins are owners of every project and manage all users. Every instance admin gets an email notice.', confirmLabel: 'Make admin' },
        (proof) => api(`/v1/instance/users/${u.id}`, { method: 'PATCH', body: { isInstanceAdmin: true, ...proof } }))
      if (r === undefined) return
      toast.success(`${u.email} is now an instance admin`); reload()
    } catch (e) { toastError(e) }
  }
  return {
    link, setLink, stepUpDialog: stepUp.dialog,
    toggleAdmin: async () => {
      if (!u.isInstanceAdmin) {
        if (!(await confirmDialog({ title: `Make ${u.email} an instance admin?`, description: 'Instance admins are owners of every project and manage all users.', confirmLabel: 'Make admin' }))) return
        return promote()
      }
      patch({ isInstanceAdmin: false }, 'Admin rights removed')
    },
    toggleDisabled: async () => {
      if (u.status !== 'disabled' && !(await confirmDialog({ title: `Disable ${u.email}?`, description: 'They are signed out everywhere and cannot sign in until enabled. API tokens they created keep working.', confirmLabel: 'Disable user', destructive: true }))) return
      patch({ status: u.status === 'disabled' ? 'active' : 'disabled' }, u.status === 'disabled' ? 'User enabled' : 'User disabled')
    },
    resetLink: async (send: boolean) => {
      try {
        const r = await stepUp.run({ action: 'password', title: `A reset link for ${u.email}?`, description: 'Whoever opens it sets this instance admin\'s password.', confirmLabel: 'Create link' },
          (proof) => api<{ url: string; emailSent: boolean }>(`/v1/instance/users/${u.id}/reset-link`, { body: { send, ...proof } }))
        if (!r) return
        setLink(r); if (send) toast[r.emailSent ? 'success' : 'error'](r.emailSent ? `Reset link sent to ${u.email}` : 'Email could not be sent; copy the link instead') } catch (e) { toastError(e) }
    },
    signOut: async () => {
      try {
        const r = await api<{ revoked: number } & RecoveryAnswer>(`/v1/instance/users/${u.id}/sessions/revoke`, { method: 'POST' })
        const revoked = revokedText(r) // TES-597
        toast.success(`${r.revoked} session${r.revoked === 1 ? '' : 's'} signed out`, revoked ? { description: `${revoked[0].toUpperCase()}${revoked.slice(1)}.` } : undefined)
        reload()
      } catch (e) { toastError(e) }
    },
    reset2fa: async () => {
      if (!(await confirmDialog({ title: `Reset two-factor for ${u.email}?`, description: 'Use this when they lost their device and recovery codes. They sign in with their password only until they set it up again.', confirmLabel: 'Reset 2FA', destructive: true }))) return
      try {
        // TES-596: an instance admin's second factor asks "Confirm it's you".
        const r = await stepUp.run({ action: 'instance-admin', title: `Reset two-factor for ${u.email}?`, description: 'They are signed out everywhere and sign in with their password only until they set it up again.', confirmLabel: 'Reset 2FA', destructive: true },
          (proof) => api(`/v1/instance/users/${u.id}/2fa`, { method: 'DELETE', body: proof }))
        if (r === undefined) return
        toast.success('Two-factor authentication reset'); reload()
      } catch (e) { toastError(e) }
    },
    remove: async (after?: () => void) => {
      if (!(await confirmDialog({ title: `Delete ${u.email}?`, description: 'The account and all its project memberships are removed. This cannot be undone.', confirmLabel: 'Delete user', destructive: true }))) return
      try { await api(`/v1/instance/users/${u.id}`, { method: 'DELETE' }) } catch (e) {
        if (!(e instanceof ApiError && e.code === 'sole_owner')) { toastError(e); return }
        const names = (e.details?.projects ?? []).map((p: { name: string }) => p.name).join(', ')
        if (!(await confirmDialog({ title: 'Delete the only owner?', description: `${u.email} is the only owner of ${names}. Instance admins keep access, but those projects will have no owner.`, confirmLabel: 'Delete anyway', destructive: true }))) return
        try { await api(`/v1/instance/users/${u.id}`, { method: 'DELETE', query: { force: 'true' } }) } catch (e2) { toastError(e2); return }
      }
      toast.success('User deleted'); reload(); after?.()
    },
  }
}

export function ResetLinkDialog({ link, email, onClose }: { link: { url: string; emailSent: boolean } | null; email: string; onClose: () => void }) {
  return (
    <Dialog open={!!link} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Password reset link</DialogTitle><DialogDescription>{link?.emailSent ? `Sent to ${email}. ` : ''}Share it only with {email}. It works once and expires in 24 hours.</DialogDescription></DialogHeader>
        {link && <CodeBlock code={link.url} />}
        <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The back link to the users list, keeping its search, filter and page (they live in the URL). */
function useUsersListPath() {
  const { search } = useLocation()
  const p = new URLSearchParams(search)
  p.delete('tab') // this page's own parameter
  const q = p.toString()
  return `/instance/users${q ? `?${q}` : ''}`
}
function BackToUsers() {
  return <BackLink to={useUsersListPath()} testId="user-back">Users</BackLink>
}

/** Server admin › Users › <user>. Loading, not found and error states; the page itself once the user is loaded. */
export function UserDetailPage({ uid }: { uid: string }) {
  const { me } = useAuth()
  const q = useQuery({ queryKey: ['user', uid], queryFn: () => api<UserDetail>(`/v1/instance/users/${uid}`) })
  if (q.error) {
    const missing = q.error instanceof ApiError && q.error.status === 404
    return (
      <div className="space-y-6" data-testid="user-page" data-state={missing ? 'not-found' : 'error'}>
        <BackToUsers />
        {missing ? (
          <EmptyState variant="card" icon={UserX} title="User not found" action={<Button variant="outline" asChild><Link to="/instance/users">Back to Users</Link></Button>}>
            No account has this ID. It may have been deleted.
          </EmptyState>
        ) : <><h1 className="text-xl font-semibold tracking-tight">User</h1><ErrorState error={q.error} onRetry={() => q.refetch()} /></>}
      </div>
    )
  }
  if (!q.data) {
    return (
      <div className="space-y-6" aria-busy="true" aria-label="Loading the user" data-testid="user-page" data-state="loading">
        <Skeleton className="h-4 w-16" />
        <div className="flex items-center gap-4"><Skeleton className="size-12 rounded-full" /><div className="space-y-2"><Skeleton className="h-6 w-56" /><Skeleton className="h-4 w-72" /></div></div>
        <div className="grid gap-6 xl:grid-cols-2"><Skeleton className="h-56 rounded-xl" /><Skeleton className="h-56 rounded-xl" /></div>
        <Skeleton className="h-40 rounded-xl" />
        <Skeleton className="h-40 rounded-xl" />
      </div>
    )
  }
  return <UserDetailBody key={q.data.user.id} d={q.data} self={q.data.user.id === me?.user.id} />
}

/** TES-513: the tabs of the user page. The active one is in the URL (`?tab=`; Overview has none). */
const USER_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'profile', label: 'Profile' },
  { id: 'access', label: 'Access' },
  { id: 'security', label: 'Security' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'danger', label: 'Danger zone' },
] as const
type UserTab = (typeof USER_TABS)[number]['id']
/** A tab whose form keeps what was typed while another tab is open. */
const KEPT = 'space-y-6 data-[state=inactive]:hidden'

function UserDetailBody({ d, self }: { d: UserDetail; self: boolean }) {
  const a = useUserActions(d.user)
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [params, setParams] = useSearchParams()
  const profilesOn = useInstanceModuleOn('profiles') // TES-483
  const u = d.user
  const tabs = USER_TABS.filter((t) => t.id !== 'profile' || profilesOn)
  const tab: UserTab = tabs.find((t) => t.id === params.get('tab'))?.id ?? 'overview'
  const open = (t: string) => setParams((p) => { const n = new URLSearchParams(p); if (t === 'overview') n.delete('tab'); else n.set('tab', t); return n }, { replace: true })
  const [pwOpen, setPwOpen] = useState(false)
  // The picture of the profile (the profiles module), shared with the Profile tab's form.
  const profile = useQuery({ queryKey: accountProfileKey(u.id), queryFn: () => profilesApi.account(u.id), enabled: !!profilesOn })
  const avatar = profile.data?.edit?.avatar?.url ?? profile.data?.profile.avatar?.url
  const signOutAll = async () => {
    if (!(await confirmDialog({ title: 'Sign out everywhere?', description: 'Every browser and device of this user has to sign in again, and their personal agent tokens and connected apps are revoked.', confirmLabel: 'Sign out everywhere', destructive: true }))) return
    await a.signOut(); qc.invalidateQueries({ queryKey: ['user-sessions', u.id] })
  }
  const seeAs = () => openSeeAs({ user: u, role: u.isInstanceAdmin ? 'Instance admin' : null })
  const back = useUsersListPath()
  return (
    <div className="space-y-6" data-testid="user-page" data-state="ready" data-user={u.id}>
      <DetailHeader back={<BackToUsers />}
        leading={<UserAvatar name={u.name} email={u.email} src={avatar} className="size-14" fallbackClassName="text-lg" />}
        title={u.name || u.email}
        badges={<>{self && <YouMarker />}<UserStatus status={u.status} />{u.isInstanceAdmin && <Badge variant="secondary"><ShieldCheck />Instance admin</Badge>}</>}
        subtitle={<>
          {u.name && <p>{u.email}</p>}
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs" data-testid="user-key-facts">
            <li className="inline-flex items-center gap-1.5">{d.twoFactor ? <ShieldCheck className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden /> : <ShieldOff className="size-3.5" aria-hidden />}Two-factor {d.twoFactor ? 'on' : 'off'}</li>
            <li className="inline-flex items-center gap-1.5"><Clock className="size-3.5" aria-hidden />{u.lastLoginAt ? <TimeAgo date={u.lastLoginAt} prefix="Last sign-in " /> : 'Never signed in'}</li>
            <li className="inline-flex items-center gap-1.5"><FolderKanban className="size-3.5" aria-hidden />{d.projects.length} project{d.projects.length === 1 ? '' : 's'}</li>
          </ul>
        </>}
        actions={self ? <Button variant="outline" size="sm" asChild><Link to="/account"><UserRound />Your account</Link></Button> : (
          <>
            {u.status === 'active' && <Button variant="outline" size="sm" onClick={seeAs} data-testid="see-as-user" title={`Use the Studio as ${u.name || u.email} sees it`}><Eye />See as this user</Button>}
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="outline" size="sm" data-testid="user-actions-menu">Actions<ChevronDown /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuLabel>Sign-in</DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => a.resetLink(true)}><Mail />Email reset link</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => a.resetLink(false)}><KeyRound />Create reset link</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setPwOpen(true)}><KeyRound />Set password…</DropdownMenuItem>
                <DropdownMenuItem onSelect={signOutAll} disabled={d.sessions === 0 && !((d.agentAccess?.tokens ?? 0) + (d.agentAccess?.apps ?? 0))}><LogOut />Sign out everywhere</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Access</DropdownMenuLabel>
                <DropdownMenuItem onSelect={a.toggleAdmin}><ShieldCheck />{u.isInstanceAdmin ? 'Remove instance admin' : 'Make instance admin'}</DropdownMenuItem>
                <DropdownMenuSeparator />
                {d.twoFactor && <DropdownMenuItem onSelect={a.reset2fa}><ShieldOff />Reset two-factor</DropdownMenuItem>}
                <DropdownMenuItem onSelect={a.toggleDisabled}><XCircle />{u.status === 'disabled' ? 'Enable account' : 'Disable account'}</DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={() => a.remove(() => navigate(back))}><Trash2 />Delete user</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )} />

      <Tabs value={tab} onValueChange={open} className="gap-6" data-testid="user-tabs">
        <TabsList aria-label="User">
          {tabs.map((t) => <TabsTrigger key={t.id} value={t.id} data-testid={`user-tab-${t.id}`} className={cn(t.id === 'danger' && 'data-active:text-destructive')}>{t.label}</TabsTrigger>)}
        </TabsList>

        <TabsContent value="overview" forceMount className={KEPT}>
          <div className="grid items-start gap-6 xl:grid-cols-2">
            <ProfileCard d={d} self={self} />
            <AccountFacts d={d} />
          </div>
          <Memberships d={d} onManage={() => open('access')} />
        </TabsContent>

        {/* TES-483: what the person shares about themselves (the profiles module); an instance admin may edit it. */}
        {profilesOn && (
          <TabsContent value="profile" forceMount className={KEPT} data-testid="user-profile-details">
            <AccountProfileForm uid={u.id} self={self} accountName={u.name} onSaved={() => qc.invalidateQueries({ queryKey: ['user', u.id] })} />
          </TabsContent>
        )}

        <TabsContent value="access" className="space-y-6">
          <InstanceAdminCard d={d} self={self} a={a} />
          <UserProjects d={d} />
          <UserOrganizations d={d} />
        </TabsContent>

        <TabsContent value="security" className="space-y-6">
          <PasswordCard d={d} self={self} a={a} onSetPassword={() => setPwOpen(true)} />
          <TwoFactorCard d={d} self={self} a={a} />
          <UserAiPreferencesCard uid={u.id} email={u.email} self={self} />
        </TabsContent>

        <TabsContent value="sessions" className="space-y-6">
          <UserSessions uid={u.id} self={self} onSignOutAll={signOutAll} />
          <div data-testid="user-sign-ins">
            <SectionCard title="Sign-in history" description="Sign-ins and failed attempts, newest first.">
              <SignInHistory path={`/v1/instance/users/${u.id}/sign-ins`} activityHref={`/instance/activity?target=${encodeURIComponent(u.id)}&range=90d`} />
            </SectionCard>
          </div>
        </TabsContent>

        <TabsContent value="danger" className="space-y-6">
          <DangerZone d={d} self={self} a={a} onDeleted={() => navigate(back)} />
        </TabsContent>
      </Tabs>

      {!self && <SetPasswordDialog user={u} open={pwOpen} onOpenChange={setPwOpen} />}
      <ResetLinkDialog link={a.link} email={u.email} onClose={() => a.setLink(null)} />
      {a.stepUpDialog}
    </div>
  )
}

/** Where the user is a member and as what, at a glance; the Access tab changes it. */
function Memberships({ d, onManage }: { d: UserDetail; onManage: () => void }) {
  const rows = [
    ...d.organizations.map((o) => ({ key: `o-${o.id}`, icon: Building2, name: o.name, to: orgHomePath(o.id), kind: 'Organization', role: roleLabel(o.role) })),
    ...d.projects.map((p) => ({ key: `p-${p.id}`, icon: FolderKanban, name: p.name, to: `/p/${p.id}`, kind: 'Project', role: p.roleName ?? roleLabel(p.role) })),
  ]
  return (
    <div className="min-w-0" data-testid="user-memberships">
      <SectionCard title="Member of" description="Organizations and projects, with the role in each." bodyClassName={rows.length ? 'p-0 sm:p-0' : undefined}
        actions={<Button variant="outline" size="sm" onClick={onManage}>Manage access</Button>}>
        {rows.length === 0 ? <p className="text-sm text-muted-foreground">Not a member of any project or organization{d.user.isInstanceAdmin ? ' (instance admins can open every project)' : ''}.</p> : (
          <ul className="divide-y">
            {rows.map((r) => (
              <li key={r.key} className="flex min-w-0 items-center gap-3 px-4 py-2.5 sm:px-5">
                <r.icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <Link to={r.to} className="min-w-0 flex-1 truncate rounded-sm text-sm font-medium outline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring">{r.name}</Link>
                <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{r.kind}</span>
                <Badge variant="outline" className="shrink-0">{r.role}</Badge>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  )
}

/** Name and email (an email change is immediate and the old address gets a notice); a new password for others. */
function ProfileCard({ d, self }: { d: UserDetail; self: boolean }) {
  const qc = useQueryClient()
  const { refresh } = useAuth()
  const u = d.user
  // 2026-12-04: the name in parts (a single name gets a suggested split, stored only when saved).
  const start = useMemo(() => nameDraft(u.name, u.names), [u.name, u.names])
  const [draft, setDraft] = useState<NameDraft>(start.draft)
  useEffect(() => setDraft(start.draft), [start])
  const [nameError, setNameError] = useState<{ field: string; message: string } | null>(null)
  const confirmSplit = useRef(false) // Save as parts: store the suggested split as it is
  const stepUp = useStepUpRetry() // TES-537: another instance admin's address
  const [email, setEmail] = useState(u.email)
  const [busy, setBusy] = useState(false)
  const nameDirty = !sameDraft(draft, start.draft)
  const dirty = nameDirty || email.trim().toLowerCase() !== u.email
  const save = async (e: FormEvent) => {
    e.preventDefault()
    const next = email.trim().toLowerCase()
    if (next !== u.email && !(await confirmDialog({ title: `Change the email address to ${next}?`,
      description: `${self ? 'You' : 'They'} sign in with the new address from now on. It changes at once, without a confirmation link; ${u.email} gets a notice.`, confirmLabel: 'Change email' }))) return
    setBusy(true)
    try {
      const r = await stepUp.run({ action: 'email', title: `Change the address of ${u.email}?`, description: 'Sign-in and reset links go to the new address from now on.', confirmLabel: 'Change email' },
        (proof) => api(`/v1/instance/users/${u.id}`, { method: 'PATCH', body: { ...(nameDirty || confirmSplit.current ? { names: namesBody(draft) } : {}), email: next, ...proof } }))
      if (r === undefined) return
      setNameError(null)
      toast.success('User updated')
      qc.invalidateQueries({ queryKey: ['users'] }); qc.invalidateQueries({ queryKey: ['user', u.id] })
      if (self) refresh()
    } catch (err) { const ne = nameErrorOf(err); if (ne) setNameError(ne); else toastError(err) } finally { setBusy(false); confirmSplit.current = false }
  }
  return (
    <div className="min-w-0" data-testid="user-profile">
      <SectionCard title="Name and email" description={self ? 'The name the Studio shows for you and the address you sign in with.' : 'The name the Studio shows for them and the address they sign in with.'}>
        <form className="space-y-4" onSubmit={save}>
          <NameFields id="ue-name" value={draft} onChange={setDraft} suggested={start.suggested && !u.names} error={nameError}
            suggestAction={!dirty && <Button type="submit" variant="outline" size="sm" disabled={busy} onClick={() => { confirmSplit.current = true }} data-testid="name-confirm-split">Save as parts</Button>} />
          <div className="space-y-1.5"><Label htmlFor="ue-email">Email</Label><Input id="ue-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" readOnly={self} aria-describedby={self ? 'ue-email-own' : undefined} />
            {self && <p id="ue-email-own" className="text-xs text-muted-foreground">Change your own address in <Link to="/account/profile" className="underline underline-offset-2">Account › Profile</Link>: a link to the new address confirms it.</p>}</div>
          <SaveBar variant="inline" className="pt-1" dirty={dirty} saving={busy} disabled={!email.trim()} onReset={() => { setDraft(start.draft); setEmail(u.email); setNameError(null) }} resetLabel="Discard" />
        </form>
      </SectionCard>
      {stepUp.dialog}
    </div>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">{label}</dt><dd className="mt-1 text-sm [overflow-wrap:anywhere]">{children}</dd></div>
}

/** Status, instance admin, two-factor, password, sessions, last sign-in and creation date. */
function AccountFacts({ d }: { d: UserDetail }) {
  const u = d.user
  return (
    <div className="min-w-0" data-testid="user-facts">
      <SectionCard title="Account" description="Status and security at a glance.">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
          <Fact label="Status">{u.status === 'active' ? 'Active' : <UserStatus status={u.status} />}</Fact>
          <Fact label="Instance admin">{u.isInstanceAdmin ? 'Yes' : 'No'}</Fact>
          <Fact label="Two-factor">{d.twoFactor ? <span className="text-emerald-700 dark:text-emerald-400">On</span> : 'Off'}</Fact>
          <Fact label="Password">{d.hasPassword ? 'Set' : 'Not set'}</Fact>
          <Fact label="Active sessions"><span className="tabular-nums">{d.sessions}</span></Fact>
          <Fact label="Last sign-in">{u.lastLoginAt ? <TimeAgo date={u.lastLoginAt} /> : 'Never'}</Fact>
          <Fact label="Created">{fullDate(u.createdAt)}</Fact>
        </dl>
      </SectionCard>
    </div>
  )
}

function SetPasswordDialog({ user, open, onOpenChange }: { user: UserDetail['user']; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const stepUp = useStepUpRetry() // TES-537: an instance admin's password
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const fd = new FormData(e.currentTarget)
    const password = String(fd.get('password') ?? '')
    if (password !== String(fd.get('confirm') ?? '')) { toast.error('The passwords do not match'); return }
    setBusy(true)
    try {
      const r = await stepUp.run({ action: 'password', title: `Set the password of ${user.email}?`, description: 'They are signed out everywhere, and their personal agent tokens and connected apps are revoked.', confirmLabel: 'Set password' },
        (proof) => api<RecoveryAnswer>(`/v1/instance/users/${user.id}`, { method: 'PATCH', body: { password, ...proof } }))
      if (r === undefined) return
      const revoked = revokedText(r) // TES-597
      toast.success(`New password set for ${user.email}`, { description: `They were signed out everywhere${revoked ? `, ${revoked}` : ''}, and got an email notice.` })
      qc.invalidateQueries({ queryKey: ['user', user.id] }); qc.invalidateQueries({ queryKey: ['user-sessions', user.id] })
      onOpenChange(false)
    } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form className="space-y-5" onSubmit={submit}>
          <DialogHeader><DialogTitle>Set a password for {user.name || user.email}</DialogTitle>
            <DialogDescription>At least 10 characters. They are signed out everywhere and get an email notice. Share the password over a secure channel, or send a reset link instead.</DialogDescription></DialogHeader>
          <div className="space-y-2"><Label htmlFor="ue-pw">New password</Label><Input id="ue-pw" name="password" type="password" required minLength={10} autoComplete="new-password" autoFocus /></div>
          <div className="space-y-2"><Label htmlFor="ue-pw2">Repeat it</Label><Input id="ue-pw2" name="confirm" type="password" required minLength={10} autoComplete="new-password" /></div>
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={busy}>{busy && <Loader2 className="animate-spin" />}Set password</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    {stepUp.dialog}
    </>
  )
}

const roleLabel = (r: string) => r.charAt(0).toUpperCase() + r.slice(1)

/** The roles of one project as Select items (value: a built-in name or a custom role id, rol_… or orl_…). */
export function RoleItems({ roles, current }: { roles?: ProjectRolesResponse; current?: { value: string; label: string } }) {
  const builtin = roles?.builtin.map((b) => b.name) ?? ['owner', 'admin', 'developer', 'editor', 'contributor', 'viewer']
  return <RoleOptionItems builtin={builtin} project={roles?.roles} organization={roles?.organizationRoles} current={current} titleCase />
}

/** One membership row: the name (full, wrapping) with a second line, then the role and Remove; stacked on phones. */
function MembershipRow({ name, sub, controls, ...rest }: { name: ReactNode; sub?: ReactNode; controls: ReactNode } & Record<`data-${string}`, string>) {
  return (
    <li {...rest} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4 sm:px-5">
      <div className="min-w-0 flex-1"><div className="text-sm font-medium [overflow-wrap:anywhere]">{name}</div>{sub && <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{sub}</div>}</div>
      <div className="flex items-center gap-2 sm:shrink-0">{controls}</div>
    </li>
  )
}

function UserProjects({ d }: { d: UserDetail }) {
  const qc = useQueryClient()
  const [addOpen, setAddOpen] = useState(false)
  const reload = () => { qc.invalidateQueries({ queryKey: ['user', d.user.id] }); qc.invalidateQueries({ queryKey: ['users'] }) }
  const remove = async (p: UserDetail['projects'][number]) => {
    if (!(await confirmDialog({ title: `Remove ${d.user.email} from ${p.name}?`, description: 'Their account stays; they lose access to this project. Content they wrote stays.', confirmLabel: 'Remove', destructive: true }))) return
    try { await api(`/v1/projects/${p.id}/members/${d.user.id}`, { method: 'DELETE' }); toast.success(`Removed from ${p.name}`); reload() } catch (e) { toastError(e) }
  }
  return (
    <div className="min-w-0" data-testid="user-projects">
      <SectionCard title="Projects" description="The user's role in each project." bodyClassName="p-0 sm:p-0"
        actions={<Button variant="outline" size="sm" onClick={() => setAddOpen(true)}><Plus />Add to project</Button>}>
        {d.projects.length === 0 ? <p className="px-4 py-4 text-sm text-muted-foreground sm:px-5">Not a member of any project{d.user.isInstanceAdmin ? ' (instance admins can open every project)' : ''}.</p> : (
          <ul className="divide-y">
            {d.projects.map((p) => (
              <MembershipRow key={p.id} data-testid="user-project" data-project={p.name}
                name={<Link to={`/p/${p.id}`} className="rounded-sm outline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring">{p.name}</Link>}
                sub={<><span className="font-mono">{p.id}</span> · <TimeAgo date={p.joinedAt} prefix="joined " />{p.roleSource === 'organization' && <> · <RoleSourceBadge source="organization" className="align-middle" /></>}</>}
                controls={<><ProjectRoleSelect uid={d.user.id} p={p} onChanged={reload} />
                  <Button variant="ghost" size="icon-sm" aria-label={`Remove from ${p.name}`} title={`Remove from ${p.name}`} onClick={() => remove(p)}><X /></Button></>} />
            ))}
          </ul>
        )}
      </SectionCard>
      <AddToProjectDialog d={d} open={addOpen} onOpenChange={setAddOpen} onAdded={reload} />
    </div>
  )
}

function ProjectRoleSelect({ uid, p, onChanged }: { uid: string; p: UserDetail['projects'][number]; onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const roles = useProjectRoles(p.id, open)
  const value = p.roleId ?? p.role
  const stepUp = useAdminRoleStepUp() // TES-596 (third review): owner and admin ask "Confirm it's you"
  const change = async (v: string) => {
    if (v === value) return
    setBusy(true)
    try {
      const r = await stepUp.run((proof) => api(`/v1/projects/${p.id}/members/${uid}`, { method: 'PATCH', body: { ...roleBody(v), ...proof } }))
      if (r !== undefined) { toast.success(`Role in ${p.name} changed`); onChanged() }
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <>
    <Select value={value} onValueChange={change} open={open} onOpenChange={setOpen} disabled={busy}>
      <SelectTrigger size="sm" className="w-40 flex-1 sm:flex-none" aria-label={`Role in ${p.name}`}><SelectValue>{p.roleName ?? roleLabel(p.role)}</SelectValue></SelectTrigger>
      <SelectContent align="end"><RoleItems roles={roles.data} current={{ value, label: p.roleName ?? roleLabel(p.role) }} /></SelectContent>
    </Select>
    {stepUp.dialog}
    </>
  )
}

function AddToProjectDialog({ d, open, onOpenChange, onAdded }: { d: UserDetail; open: boolean; onOpenChange: (o: boolean) => void; onAdded: () => void }) {
  const projects = useProjects(open)
  const [pid, setPid] = useState<string>('')
  const [role, setRole] = useState('editor')
  const [pickOpen, setPickOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const roles = useProjectRoles(pid || undefined)
  const available = (projects.data ?? []).filter((p) => !d.projects.some((m) => m.id === p.id))
  const chosen = available.find((p) => p.id === pid)
  const close = (o: boolean) => { if (!o) { setPid(''); setRole('editor') } onOpenChange(o) }
  const stepUp = useAdminRoleStepUp() // TES-596 (third review)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!pid) return
    setBusy(true)
    try {
      const r = await stepUp.run((proof) => api<{ member: unknown; invitation?: unknown }>(`/v1/projects/${pid}/members`, { body: { email: d.user.email, ...roleBody(role), ...proof } }))
      if (!r) return
      toast.success(r.member ? `Added to ${chosen?.name ?? 'the project'}` : `Invitation to ${chosen?.name ?? 'the project'} sent`, r.member ? undefined : { description: 'They join when they accept it (they have not set a password yet).' })
      onAdded(); close(false)
    } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  return (
    <>
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        <form className="space-y-5" onSubmit={submit}>
          <DialogHeader><DialogTitle>Add {d.user.name || d.user.email} to a project</DialogTitle><DialogDescription>Choose the project and the role they get there.</DialogDescription></DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="ue-project">Project</Label>
            {projects.error ? <ErrorState error={projects.error} onRetry={() => projects.refetch()} /> : (
              <Popover open={pickOpen} onOpenChange={setPickOpen}>
                <PopoverTrigger asChild>
                  <Button id="ue-project" type="button" variant="outline" role="combobox" aria-expanded={pickOpen} className="w-full justify-between font-normal" disabled={projects.isLoading}>
                    <span className="truncate">{projects.isLoading ? 'Loading projects…' : chosen?.name ?? (available.length ? 'Choose a project' : 'Already in every project')}</span><ChevronsUpDown className="opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start">
                  <Command>
                    <CommandInput placeholder="Search projects" />
                    <CommandList>
                      <CommandEmpty>No project found.</CommandEmpty>
                      <CommandGroup>
                        {available.map((p) => (
                          <CommandItem key={p.id} value={`${p.name} ${p.id}`} onSelect={() => { setPid(p.id); setRole('editor'); setPickOpen(false) }}>
                            <Check className={pid === p.id ? 'opacity-100' : 'opacity-0'} /><span className="truncate">{p.name}</span>
                            {p.organization?.name && <span className="ml-auto truncate text-xs text-muted-foreground">{p.organization.name}</span>}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="ue-role">Role</Label>
            <Select value={role} onValueChange={setRole} disabled={!pid}>
              <SelectTrigger id="ue-role" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent><RoleItems roles={roles.data} /></SelectContent>
            </Select>
          </div>
          <DialogFooter><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button><Button disabled={!pid || busy}>{busy && <Loader2 className="animate-spin" />}Add to project</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    {stepUp.dialog}
    </>
  )
}

const ORG_ROLES: OrganizationRole[] = ['administrator', 'developer', 'member']

function UserOrganizations({ d }: { d: UserDetail }) {
  const qc = useQueryClient()
  const [addOpen, setAddOpen] = useState(false)
  const orgs = useQuery({ queryKey: ['organizations', 'all'], queryFn: () => api<{ organizations: { id: string; name: string }[] }>('/v1/organizations').then((r) => r.organizations) })
  const reload = () => { qc.invalidateQueries({ queryKey: ['user', d.user.id] }); qc.invalidateQueries({ queryKey: ['users'] }) }
  const stepUp = useAdminRoleStepUp() // TES-596 (third review): administrator asks "Confirm it's you"
  const change = async (o: UserDetail['organizations'][number], role: string) => {
    if (role === o.role) return
    try {
      const r = await stepUp.run((proof) => api(`/v1/organizations/${o.id}/members/${d.user.id}`, { method: 'PATCH', body: { role, ...proof } }))
      if (r !== undefined) { toast.success(`Role in ${o.name} changed`); reload() }
    } catch (e) { toastError(e) }
  }
  const remove = async (o: UserDetail['organizations'][number]) => {
    if (!(await confirmDialog({ title: `Remove ${d.user.email} from ${o.name}?`, description: 'They also lose their memberships of the organization\'s projects. Their account stays.', confirmLabel: 'Remove', destructive: true }))) return
    try { await api(`/v1/organizations/${o.id}/members/${d.user.id}`, { method: 'DELETE' }); toast.success(`Removed from ${o.name}`); reload() } catch (e) { toastError(e) }
  }
  const available = (orgs.data ?? []).filter((o) => !d.organizations.some((m) => m.id === o.id))
  return (
    <div className="min-w-0" data-testid="user-organizations">
      <SectionCard title="Organizations" description="Organization roles apply to every project of the organization." bodyClassName="p-0 sm:p-0"
        actions={available.length > 0 && <Button variant="outline" size="sm" onClick={() => setAddOpen(true)}><Plus />Add to organization</Button>}>
        {d.organizations.length === 0 ? <p className="px-4 py-4 text-sm text-muted-foreground sm:px-5">Not a member of any organization.</p> : (
          <ul className="divide-y">
            {d.organizations.map((o) => (
              <MembershipRow key={o.id} data-testid="user-organization" data-organization={o.name}
                name={<Link to={orgHomePath(o.id)} className="rounded-sm outline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring">{o.name}</Link>}
                sub={<span className="font-mono">{o.slug}</span>}
                controls={<>
                  <Select value={o.role} onValueChange={(v) => change(o, v)}>
                    <SelectTrigger size="sm" className="w-40 flex-1 sm:flex-none" aria-label={`Role in ${o.name}`}><SelectValue /></SelectTrigger>
                    <SelectContent align="end">{ORG_ROLES.map((r) => <SelectItem key={r} value={r}>{roleLabel(r)}</SelectItem>)}</SelectContent>
                  </Select>
                  <Button variant="ghost" size="icon-sm" aria-label={`Remove from ${o.name}`} title={`Remove from ${o.name}`} onClick={() => remove(o)}><X /></Button>
                </>} />
            ))}
          </ul>
        )}
      </SectionCard>
      <AddToOrganizationDialog d={d} orgs={available} open={addOpen} onOpenChange={setAddOpen} onAdded={reload} />
      {stepUp.dialog}
    </div>
  )
}

function AddToOrganizationDialog({ d, orgs, open, onOpenChange, onAdded }: { d: UserDetail; orgs: { id: string; name: string }[]; open: boolean; onOpenChange: (o: boolean) => void; onAdded: () => void }) {
  const [oid, setOid] = useState('')
  const [role, setRole] = useState<OrganizationRole>('member')
  const [busy, setBusy] = useState(false)
  const close = (o: boolean) => { if (!o) { setOid(''); setRole('member') } onOpenChange(o) }
  const stepUp = useAdminRoleStepUp() // TES-596 (third review)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!oid) return
    setBusy(true)
    try {
      const r = await stepUp.run((proof) => api<{ member: unknown }>(`/v1/organizations/${oid}/members`, { body: { email: d.user.email, role, ...proof } }))
      if (!r) return
      const name = orgs.find((o) => o.id === oid)?.name ?? 'the organization'
      toast.success(r.member ? `Added to ${name}` : `Invitation to ${name} sent`)
      onAdded(); close(false)
    } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  return (
    <>
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        <form className="space-y-5" onSubmit={submit}>
          <DialogHeader><DialogTitle>Add {d.user.name || d.user.email} to an organization</DialogTitle><DialogDescription>Administrators manage the organization; developers create projects; members see the projects they are added to.</DialogDescription></DialogHeader>
          <div className="space-y-2"><Label htmlFor="ue-org">Organization</Label>
            <Select value={oid} onValueChange={setOid}><SelectTrigger id="ue-org" className="w-full"><SelectValue placeholder="Choose an organization" /></SelectTrigger>
              <SelectContent>{orgs.map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent></Select></div>
          <div className="space-y-2"><Label htmlFor="ue-org-role">Role</Label>
            <Select value={role} onValueChange={(v) => setRole(v as OrganizationRole)}><SelectTrigger id="ue-org-role" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{ORG_ROLES.map((r) => <SelectItem key={r} value={r}>{roleLabel(r)}</SelectItem>)}</SelectContent></Select></div>
          <DialogFooter><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button><Button disabled={!oid || busy}>{busy && <Loader2 className="animate-spin" />}Add</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    {stepUp.dialog}
    </>
  )
}

function UserSessions({ uid, self, onSignOutAll }: { uid: string; self: boolean; onSignOutAll: () => Promise<void> }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['user-sessions', uid], queryFn: () => api<{ sessions: SessionInfo[] }>(`/v1/instance/users/${uid}/sessions`).then((r) => r.sessions) })
  const reload = () => { qc.invalidateQueries({ queryKey: ['user-sessions', uid] }); qc.invalidateQueries({ queryKey: ['user', uid] }) }
  const revoke = async (s: SessionInfo) => {
    try { await api(`/v1/instance/users/${uid}/sessions/${s.id}`, { method: 'DELETE' }); toast.success('Session signed out'); reload() } catch (e) { toastError(e) }
  }
  return (
    <div className="min-w-0" data-testid="user-sessions">
      <SectionCard title="Active sessions" description="Signed-in browsers and devices." bodyClassName="py-1 sm:py-1"
        actions={!self && !!q.data?.length && <Button variant="outline" size="sm" onClick={onSignOutAll}><LogOut />Sign out everywhere</Button>}>
        {q.isLoading ? <div className="py-3"><Skeleton className="h-14" /></div> : q.error ? <div className="py-3"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>
          : <SessionList sessions={q.data ?? []} onRevoke={revoke} />}
      </SectionCard>
    </div>
  )
}

type Actions = ReturnType<typeof useUserActions>

/** One action: what it does on the left, the button on the right (under the text on phones). */
function ActionRow({ icon: Icon, title, children, control, destructive }: { icon: LucideIcon; title: ReactNode; children: ReactNode; control?: ReactNode; destructive?: boolean }) {
  return (
    <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
      <div className="flex min-w-0 gap-3">
        <Icon className={cn('mt-0.5 size-4 shrink-0 text-muted-foreground', destructive && 'text-destructive')} aria-hidden />
        <div className="min-w-0 space-y-1"><div className="flex flex-wrap items-center gap-2 text-sm font-medium">{title}</div><p className="text-sm text-muted-foreground">{children}</p></div>
      </div>
      {control && <div className="flex shrink-0 flex-wrap gap-2 pl-7 sm:pl-0">{control}</div>}
    </div>
  )
}

const SELF_NOTE = 'user-self-note'
const accountLink = (label: string) => <Link to="/account/security" className="font-medium text-foreground underline underline-offset-2">{label}</Link>
const OnOff = ({ on, yes = 'On', no = 'Off' }: { on: boolean; yes?: string; no?: string }) =>
  <ToneBadge tone={on ? 'ok' : 'none'}>{on ? yes : no}</ToneBadge>

/** Access: instance admin rights, above the project and organization roles. */
function InstanceAdminCard({ d, self, a }: { d: UserDetail; self: boolean; a: Actions }) {
  const u = d.user
  return (
    <div className="min-w-0" data-testid="user-instance-admin">
      <SectionCard title="Instance" description="Rights on this server, above every project and organization." bodyClassName="p-0 sm:p-0">
        <ActionRow icon={ShieldCheck} title={<>Instance admin<OnOff on={u.isInstanceAdmin} yes="Yes" no="No" /></>}
          control={<Button variant="outline" size="sm" onClick={a.toggleAdmin} disabled={self && u.isInstanceAdmin}>{u.isInstanceAdmin ? 'Remove instance admin' : 'Make instance admin'}</Button>}>
          {u.isInstanceAdmin ? 'Owner of every project; manages all users and this server.' : 'Instance admins are owners of every project and manage all users and this server.'}
          {self && u.isInstanceAdmin && ' You cannot remove your own rights: ask another instance admin.'}
        </ActionRow>
      </SectionCard>
    </div>
  )
}

/** Security: the password (set one, or send a reset link). */
function PasswordCard({ d, self, a, onSetPassword }: { d: UserDetail; self: boolean; a: Actions; onSetPassword: () => void }) {
  return (
    <div className="min-w-0" data-testid="user-password">
      <SectionCard title={<span className="flex flex-wrap items-center gap-2">Password<OnOff on={d.hasPassword} yes="Set" no="Not set" /></span>}
        description={d.hasPassword ? 'They sign in with their email address and this password.' : 'No password: they sign in with a link sent by email or single sign-on, or have not accepted their invitation yet.'} bodyClassName="p-0 sm:p-0">
        {self ? <p className="px-4 py-4 text-sm text-muted-foreground sm:px-5">This is your own account. Change your password in {accountLink('Account › Security')}.</p> : (
          <div className="divide-y">
            <ActionRow icon={Mail} title="Password reset link" control={<>
              <Button variant="outline" size="sm" onClick={() => a.resetLink(true)}><Mail />Email reset link</Button>
              <Button variant="outline" size="sm" onClick={() => a.resetLink(false)}><KeyRound />Create reset link</Button>
            </>}>
              A one-time link to choose a new password. It expires in 24 hours. Email it, or create it and share it yourself.
            </ActionRow>
            <ActionRow icon={KeyRound} title="Set a password" control={<Button variant="outline" size="sm" onClick={onSetPassword}><KeyRound />Set password…</Button>}>
              Choose the password yourself. They are signed out everywhere and get an email notice. Prefer a reset link when you can.
            </ActionRow>
          </div>
        )}
      </SectionCard>
    </div>
  )
}

/** Security: two-factor authentication. Only the person turns it on; an admin can reset it. */
function TwoFactorCard({ d, self, a }: { d: UserDetail; self: boolean; a: Actions }) {
  return (
    <div className="min-w-0" data-testid="user-two-factor">
      <SectionCard title={<span className="flex flex-wrap items-center gap-2">Two-factor authentication<OnOff on={d.twoFactor} /></span>}
        description="A code from an authenticator app, after the password." bodyClassName="p-0 sm:p-0">
        {self ? <p className="px-4 py-4 text-sm text-muted-foreground sm:px-5">Set up or turn off your own two-factor authentication in {accountLink('Account › Security')}.</p>
          : d.twoFactor ? (
            <ActionRow icon={ShieldOff} title="Reset two-factor" destructive control={<Button variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={a.reset2fa}>Reset two-factor</Button>}>
              For a user who lost their device and recovery codes. They sign in with their password only until they set it up again.
            </ActionRow>
          ) : <p className="px-4 py-4 text-sm text-muted-foreground sm:px-5">Not set up. Only the person can turn it on, in their Account › Security.</p>}
      </SectionCard>
    </div>
  )
}

/** The destructive actions, apart from the rest: disable or enable, delete. */
function DangerZone({ d, self, a, onDeleted }: { d: UserDetail; self: boolean; a: Actions; onDeleted: () => void }) {
  const u = d.user
  const disabled = u.status === 'disabled'
  const describedBy = self ? SELF_NOTE : undefined
  return (
    <div className="min-w-0" data-testid="user-danger-zone">
      <SectionCard title="Danger zone" description="Actions that lock the person out or remove the account." className="border-destructive/30" bodyClassName="p-0 sm:p-0">
        {self && (
          <p id={SELF_NOTE} className="border-b bg-muted/40 px-4 py-3 text-sm text-muted-foreground sm:px-5" data-testid="self-protection">
            This is your own account. You cannot remove your own instance admin rights, disable or delete yourself here: ask another instance admin.
            Change your password, two-factor authentication and sessions in {accountLink('Account')}.
          </p>
        )}
        <div className="divide-y">
          <ActionRow icon={XCircle} title={disabled ? 'Enable account' : 'Disable account'} destructive={!disabled}
            control={<Button variant="outline" size="sm" className={cn(!disabled && 'text-destructive hover:text-destructive')} onClick={a.toggleDisabled} disabled={self} aria-describedby={describedBy}>{disabled ? 'Enable account' : 'Disable account'}</Button>}>
            {disabled ? 'They can sign in again.' : 'Signs them out everywhere and blocks sign-in until enabled. Their personal agent tokens stop working; project API tokens they created keep working.'}
          </ActionRow>
          <ActionRow icon={Trash2} title="Delete user" destructive
            control={<Button variant="destructive" size="sm" onClick={() => a.remove(onDeleted)} disabled={self} aria-describedby={describedBy}><Trash2 />Delete user</Button>}>
            Removes the account and its memberships. Content they wrote stays. This cannot be undone.
          </ActionRow>
        </div>
      </SectionCard>
    </div>
  )
}
