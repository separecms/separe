// Account (TES-033, TES-034): profile, email change, password, two-factor authentication, active sessions.
// TES-446: a personal dashboard with a section menu, like organization settings: /account/<section>
// (overview, profile, security, sessions, notifications, ai, connections); /account opens the Overview (TES-624: Profile
// while the server has one organization, which has no Overview). A grouped nav from md up, a section
// picker on phones.
// TES-513: every section is a card with one job and its own Save in the card's footer (off until
// something changed); Profile is "Name and email", then the profile editor that Server admin › Users › a user › Profile uses.
// TES-825: with the profiles module on, name, email and the profile are one card with one Save.
import { useEffect, useMemo, useState, type FormEvent, type ReactElement } from 'react'
import { Link, Navigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, Bot, Building2, ChevronRight, Download, FolderKanban, LayoutDashboard, Loader2, LogOut, MonitorSmartphone, ShieldCheck, ShieldOff, Sparkles, UserRound, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { accountApi, revokedText, type AccountInfo } from '@/lib/identity'
import { nameDraft, namesBody, sameDraft, type NameDraft } from '@/lib/names'
import { NameFields, nameErrorOf } from '@/components/identity/NameFields'
import { accessKeys } from '@/lib/agent' // TES-597
import { useCurrentOrg, useOrganizations, useSingleOrganization, orgHomePath } from '@/lib/organizations'
import { SessionList, SignInHistory } from '@/components/identity/sign-ins' // TES-377
import { ago, fullDate } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CopyButton, ErrorState } from '@/components/app/common'
import { PageHeader } from '@/components/app/layout'
import { CollapsibleSidebar, SidebarCrumb, SidebarHeading, SidebarNav, type SidebarGroup } from '@/components/app/SidebarLayout'
import { confirmDialog } from '@/components/app/confirm'
import { QrCode } from '@/components/identity/QrCode'
import { InstanceShell, Section } from './Shell'
import { forgetStepUp, stepUpKey, useStepUp, useStepUpFields } from '@/components/identity/StepUp' // TES-537, TES-693

import { AgentAccessSection, useAgentConnectionCount } from './AgentAccess' // WS-O, TES-446
import { NotificationsSection } from './AccountNotifications' // TES-530
import { AiSection } from './AccountAi' // TES-551 (M4)
import { toastError } from '@/lib/toast'
import { saveBlob } from '@/lib/download'
import { useInstanceModuleOn } from '@/lib/modules'
import { accountProfileKey, profilesApi } from '@/lib/profiles'
import { AccountProfileForm } from '@/components/profiles/AccountProfileForm' // TES-483
import { SaveBar } from '@/components/app/SaveBar'
import { ToneBadge } from '@/components/app/ToneBadge'
import { UserAvatar } from '@/components/app/UserAvatar'

const KEY = ['account']

export type AccountSectionId = 'overview' | 'profile' | 'security' | 'sessions' | 'notifications' | 'ai' | 'connections'
interface AccountSection { id: AccountSectionId; label: string; icon: LucideIcon; hint: string }
export const ACCOUNT_SECTIONS: AccountSection[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, hint: 'You, your organizations and projects, and your security at a glance' },
  { id: 'profile', label: 'Profile', icon: UserRound, hint: 'Your name and email, and what other people see about you' },
  { id: 'security', label: 'Security', icon: ShieldCheck, hint: 'Password and two-factor authentication' },
  { id: 'sessions', label: 'Sessions', icon: MonitorSmartphone, hint: 'Active sessions and sign-in history' },
  { id: 'notifications', label: 'Notifications', icon: Bell, hint: 'The emails Separe sends you about your work' }, // TES-530
  { id: 'ai', label: 'AI', icon: Sparkles, hint: 'How every AI you use works for you, and what it asks to remember' }, // TES-551 (M4)
  { id: 'connections', label: 'Connections', icon: Bot, hint: 'Apps and agent tokens connected with your account, across organizations' }, // TES-628
]
export const accountPath = (section?: AccountSectionId) => `/account${section && section !== 'overview' ? `/${section}` : ''}`

export function AccountPage() {
  const { section: param } = useParams()
  const { supported, current: org } = useCurrentOrg()
  const { status } = useAuth()
  const signIn = status?.signIn ?? { password: true, magicLink: false }
  const q = useQuery({ queryKey: KEY, queryFn: accountApi.get })
  // TES-624: while the server has one organization there is no Overview (it summed up organizations): Account opens on Profile.
  const single = useSingleOrganization().single
  const sections = single ? ACCOUNT_SECTIONS.filter((s) => s.id !== 'overview') : ACCOUNT_SECTIONS
  const section = param ?? (single ? 'profile' : 'overview')
  const current = sections.find((s) => s.id === section)
  if (!param && single) return <Navigate to={accountPath('profile')} replace />
  if (!current) return <Navigate to="/account" replace />
  const back = supported && org ? { to: orgHomePath(org.id), label: org.name } : { to: '/projects', label: 'Projects' }
  const body = (): ReactElement => {
    if (current.id === 'connections') return <AgentAccessSection />
    if (current.id === 'notifications') return <NotificationsSection />
    if (current.id === 'ai') return <AiSection />
    if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
    if (!q.data) return <div className="space-y-4" aria-busy="true" aria-label="Loading your account">{[0, 1].map((i) => <Skeleton key={i} className="h-36 rounded-xl" />)}</div>
    const info = q.data
    switch (current.id) {
      case 'profile': return <ProfileSection info={info} />
      case 'security': {
        if (!info.hasPassword && !signIn.magicLink) return <Section title="Sign-in" description="You sign in without a password on this server (single sign-on): there is nothing to change here." />
        return <>
          {info.hasPassword && signIn.password && <PasswordForm />}
          {(!info.hasPassword || !signIn.password) && (
            <Section title="Password" description={signIn.password ? 'You sign in with a link sent to your email address. You can still choose a password.' : 'This server signs people in with a link sent by email.'}>
              <p className="text-sm text-muted-foreground" data-testid="account-password-note">{!signIn.password
                ? (info.hasPassword ? 'Password sign-in is off on this server. Your password is kept: it works again when an administrator turns password sign-in back on, and it confirms sensitive changes meanwhile.' : 'Your account has no password, and none is needed.')
                : 'Your account has no password. You confirm sensitive changes, like turning on two-factor authentication, with a link sent by email.'}</p>
              {signIn.password && !info.hasPassword && <PasswordForm first />}
            </Section>
          )}
          <TwoFactorSection info={info} />
        </>
      }
      case 'sessions': return <><SessionsSection info={info} /><SignInsSection /></>
      default: return <Overview info={info} />
    }
  }
  const nav = (collapsed: boolean, onNavigate?: () => void) => <AccountNavList sections={sections} current={current.id} collapsed={collapsed} onNavigate={onNavigate} />
  return (
    <InstanceShell sheetNav={(close) => nav(false, close)}
      sidebar={(
        <CollapsibleSidebar storageKey="accountNav.collapsed" testId="account-sidebar"
          heading={(collapsed) => <SidebarHeading icon={UserRound} title="Account" subtitle="Your profile, security and connections" hint="Account: your profile, security and connections" back={{ ...back, testId: 'account-back' }} collapsed={collapsed} testId="account-heading" />}>
          {(collapsed) => nav(collapsed)}
        </CollapsibleSidebar>
      )}>
      <SidebarCrumb icon={UserRound} title="Account" back={back} testId="account-crumb" />
      <div className="space-y-6" data-testid="account-page" data-section={current.id} key={current.id}>
        <PageHeader title={current.label} description={`${current.hint}.`} />
        {body()}
      </div>
    </InstanceShell>
  )
}

const GROUPS: { id: string; label: string; ids: AccountSectionId[] }[] = [
  { id: 'you', label: 'You', ids: ['overview', 'profile', 'notifications'] },
  { id: 'security', label: 'Security', ids: ['security', 'sessions'] },
  { id: 'agents', label: 'AI and agents', ids: ['ai', 'connections'] },
]

/** The account's sections in the shared sidebar (and in the navigation sheet below lg), like Server admin. */
function AccountNavList({ sections, current, collapsed = false, onNavigate }: { sections: AccountSection[]; current: AccountSectionId; collapsed?: boolean; onNavigate?: () => void }) {
  const groups: SidebarGroup[] = GROUPS.map((g) => ({
    id: g.id, label: g.label,
    items: sections.filter((s) => g.ids.includes(s.id)).map((s) => ({ id: s.id, label: s.label, icon: s.icon, to: accountPath(s.id), active: s.id === current, current: s.id === current ? 'page' as const : undefined, title: s.hint, testId: `account-section-${s.id}` })),
  })).filter((g) => g.items.length)
  return <SidebarNav label="Account" testId="account-nav" groups={groups} collapsed={collapsed} onNavigate={onNavigate} />
}

/** One status tile of the overview: a label, a value and a link to its section. */
function Tile({ to, icon: Icon, label, value, detail, testId }: { to: string; icon: LucideIcon; label: string; value: React.ReactNode; detail?: React.ReactNode; testId: string }) {
  return (
    <Link to={to} data-testid={testId} className="group flex min-w-0 items-start gap-3 rounded-xl border bg-card p-4 transition-colors hover:bg-accent/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-muted-foreground"><Icon className="size-4" aria-hidden /></span>
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="block text-xs text-muted-foreground">{label}</span>
        <span className="block truncate text-sm font-medium">{value}</span>
        {detail && <span className="block truncate text-xs text-muted-foreground">{detail}</span>}
      </span>
      <ChevronRight className="mt-2 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden />
    </Link>
  )
}

/** TES-446: the personal dashboard: who you are, where you work, and the state of your security and agent connections. */
function Overview({ info }: { info: AccountInfo }) {
  const { me } = useAuth()
  const orgs = useOrganizations()
  const agents = useAgentConnectionCount()
  const projects = (me?.projects ?? []).filter((p) => !p.archivedAt)
  const u = info.user
  const profilesOn = useInstanceModuleOn('profiles')
  const profile = useQuery({ queryKey: accountProfileKey('me'), queryFn: () => profilesApi.account('me'), enabled: !!profilesOn })
  const avatar = profile.data?.edit?.avatar?.url
  const others = info.sessions.filter((s) => !s.current).length
  return (
    <>
      <section aria-label="You" className="flex min-w-0 flex-wrap items-center gap-4 rounded-xl border bg-card p-4 sm:p-5" data-testid="account-identity">
        <UserAvatar name={u.name} email={u.email} src={avatar} className="size-12 shrink-0" fallbackClassName="text-base" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2"><span className="truncate text-base font-semibold">{u.name || u.email}</span>{u.isInstanceAdmin && <Badge variant="outline">Instance admin</Badge>}</div>
          <div className="truncate text-sm text-muted-foreground">{u.email}</div>
        </div>
        <Button variant="outline" size="sm" asChild><Link to={accountPath('profile')}>Edit profile</Link></Button>
      </section>
      <div className="grid gap-3 sm:grid-cols-2">
        <Tile to={accountPath('security')} icon={info.twoFactor.enabled ? ShieldCheck : ShieldOff} label="Two-factor authentication" testId="account-tile-2fa"
          value={info.twoFactor.enabled ? 'On' : info.hasPassword ? 'Off' : 'Not used'} detail={info.twoFactor.enabled ? `${info.twoFactor.recoveryCodesLeft} recovery codes left` : info.hasPassword ? 'Turn it on to protect your account' : undefined} />
        <Tile to={accountPath('sessions')} icon={MonitorSmartphone} label="Active sessions" testId="account-tile-sessions"
          value={`${info.sessions.length} session${info.sessions.length === 1 ? '' : 's'}`} detail={u.lastLoginAt ? `Last sign-in ${ago(u.lastLoginAt)}` : others ? `${others} other device(s)` : 'Only this device'} />
        <Tile to={accountPath('connections')} icon={Bot} label="Connections" testId="account-tile-connections"
          value={agents === null ? '…' : `${agents} connection${agents === 1 ? '' : 's'}`} detail="Apps and tokens that act as you" />
        <Tile to={accountPath('profile')} icon={UserRound} label="Member since" testId="account-tile-profile" value={fullDate(u.createdAt)} detail="Name, email and profile" />
      </div>
      {orgs.supported && (
        <Section title="Organizations" description="Where you work and your role there.">
          {!orgs.orgs.length ? <p className="text-sm text-muted-foreground">You are not in an organization yet.</p> : (
            <ul className="-my-1 divide-y" data-testid="account-orgs">
              {orgs.orgs.map((o) => (
                <li key={o.id} className="flex min-w-0 items-center gap-3 py-2">
                  <Building2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <Link to={orgHomePath(o.id)} className="min-w-0 flex-1 truncate text-sm font-medium hover:underline">{o.name}</Link>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{o.projectCount} project{o.projectCount === 1 ? '' : 's'}</span>
                  {o.role && <Badge variant="outline" className="shrink-0 capitalize">{o.role}</Badge>}
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}
      <Section title="Projects" description="The projects you can open and your role in each.">
        {!projects.length ? <p className="text-sm text-muted-foreground">You are not a member of any project yet.</p> : (
          <ul className="-my-1 divide-y" data-testid="account-projects">
            {projects.slice(0, 20).map((p) => (
              <li key={p.id} className="flex min-w-0 items-center gap-3 py-2">
                <FolderKanban className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <Link to={`/p/${encodeURIComponent(p.id)}/${encodeURIComponent(p.settings?.defaultDataset ?? 'production')}`} className="min-w-0 flex-1 truncate text-sm font-medium hover:underline">{p.name}</Link>
                {p.organization?.name && <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">{p.organization.name}</span>}
                {(p.customRole?.name ?? p.role) && <Badge variant="outline" className="shrink-0 capitalize">{p.customRole?.name ?? p.role}</Badge>}
              </li>
            ))}
            {projects.length > 20 && <li className="py-2 text-sm"><Link to="/projects" className="text-muted-foreground hover:underline">All {projects.length} projects</Link></li>}
          </ul>
        )}
      </Section>
    </>
  )
}

/** The account's name (what the Studio calls you) and the sign-in address. */
/**
 * The account's name (in parts) and email: their state, Save and Discard. TES-825: with the profiles module on, the
 * profile form takes them in (one card, one Save); without it, ProfileSection shows them in a card of their own.
 */
function useNameAndEmail(info: AccountInfo) {
  const { refresh } = useAuth()
  const qc = useQueryClient()
  // 2026-12-04: the name in parts; an account with a single name gets a suggested split it confirms by saving.
  const start = useMemo(() => nameDraft(info.user.name, info.user.names), [info.user.name, info.user.names])
  const [draft, setDraft] = useState<NameDraft>(start.draft)
  useEffect(() => setDraft(start.draft), [start])
  const [nameError, setNameError] = useState<{ field: string; message: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [emailOpen, setEmailOpen] = useState(false)
  const dirty = !sameDraft(draft, start.draft)
  const reset = () => { setDraft(start.draft); setNameError(null) }
  /** Saves the name; false when the server refused it (the message shows at the field or in a toast). */
  const save = async (quiet = false): Promise<boolean> => {
    setBusy(true); setNameError(null)
    try { await accountApi.update({ names: namesBody(draft) }); if (!quiet) toast.success('Name saved'); refresh(); qc.invalidateQueries({ queryKey: KEY }); return true } catch (err) {
      const ne = nameErrorOf(err); if (ne) setNameError(ne); else toastError(err)
      return false
    } finally { setBusy(false) }
  }
  const node = (
    <div className="space-y-5" data-testid="account-name-form">
      <NameFields id="acc-name" value={draft} onChange={setDraft} suggested={start.suggested && !info.user.names} error={nameError} className="sm:max-w-2xl"
        suggestAction={!dirty && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { void save() }} data-testid="name-confirm-split">Save as parts</Button>} />
      <div className="space-y-2">
        <div className="text-sm leading-none font-medium">Email</div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="min-w-0 text-sm [overflow-wrap:anywhere]" data-testid="account-email">{info.user.email}</span>
          {info.user.isInstanceAdmin && <Button type="button" variant="outline" size="sm" onClick={() => setEmailOpen(true)}>Change email</Button>}
        </div>
        {info.user.isInstanceAdmin ? <p className="text-xs text-muted-foreground">You sign in with it and get security notices at it. It is never part of your profile.</p>
          : <p className="text-xs text-muted-foreground" data-testid="email-change-admin-only">You sign in with it; it is never part of your profile. To change it, ask an instance admin.</p>}
      </div>
      {info.user.isInstanceAdmin && <EmailDialog open={emailOpen} onOpenChange={setEmailOpen} current={info.user.email} />}
    </div>
  )
  return { node, dirty, busy, reset, save }
}

/** Account › Profile: one card with one Save (TES-825). The profile editor when the profiles module is on, else name and email. */
function ProfileSection({ info }: { info: AccountInfo }) {
  const on = useInstanceModuleOn('profiles')
  const { refresh } = useAuth()
  const name = useNameAndEmail(info)
  if (on === undefined) return <Skeleton className="h-72 rounded-xl" aria-busy="true" aria-label="Loading your profile" />
  if (on) return <AccountProfileForm uid="me" self accountName={info.user.name} onSaved={refresh} account={name} />
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); void name.save() }}>
      <Section title="Name and email" description="The name the Studio shows for you and the address you sign in with."
        footer={<SaveBar variant="inline" dirty={name.dirty} saving={name.busy} onReset={name.reset} resetLabel="Discard" />}>
        {name.node}
      </Section>
    </form>
  )
}

function EmailDialog({ open, onOpenChange, current }: { open: boolean; onOpenChange: (o: boolean) => void; current: string }) {
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const close = (o: boolean) => { if (!o) { setSentTo(null); setEmail('') } onOpenChange(o) }
  const stepUp = useStepUpFields(open && !sentTo, 'email', { disabled: busy, idPrefix: 'ce' }) // TES-537
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setBusy(true)
    try { await accountApi.changeEmail(email, stepUp.proof); setSentTo(email) } catch (err) { stepUp.reset(); toastError(err) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        {sentTo ? (
          <div className="space-y-6">
            <DialogHeader><DialogTitle>Confirm your new address</DialogTitle><DialogDescription>We sent a confirmation link to {sentTo}. Your email changes once you open it (within 24 hours). {current} got a notice too.</DialogDescription></DialogHeader>
            <DialogFooter><Button onClick={() => close(false)}>Done</Button></DialogFooter>
          </div>
        ) : (
          <form className="space-y-5" onSubmit={submit}>
            <DialogHeader><DialogTitle>Change email</DialogTitle><DialogDescription>You sign in with this address and receive security notices at it.</DialogDescription></DialogHeader>
            <div className="space-y-2"><Label htmlFor="ce-email">New email</Label><Input id="ce-email" name="email" type="email" required autoFocus autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
            <div className="space-y-2"><p className="text-sm font-medium">Confirm it's you</p>{stepUp.fields}</div>
            <DialogFooter><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button><Button disabled={busy || !email || !stepUp.ready}>{busy && <Loader2 className="animate-spin" />}Send confirmation</Button></DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

/**
 * TES-537: a new password (or a first one, for an account that signs in with links). The step-up dialog confirms it is
 * the person (the current password, a code, a link) before it is saved.
 */
function PasswordForm({ first }: { first?: boolean }) {
  const qc = useQueryClient()
  const stepUp = useStepUp()
  // TES-597: a changed password revokes your agent tokens and connected apps too, unless you untick it (a first password keeps them).
  const agents = useAgentConnectionCount()
  const [revokeAgents, setRevokeAgents] = useState(true)
  const offer = !first && !!agents
  const revoking = offer && revokeAgents
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = e.currentTarget
    const fd = new FormData(form)
    if (fd.get('password') !== fd.get('password2')) { toast.error('Passwords do not match'); return }
    const password = String(fd.get('password'))
    stepUp.ask({ action: 'password', title: first ? 'Set your password?' : 'Change your password?', description: first ? 'You can sign in with it or with a link.' : revoking ? 'Your other sessions are signed out, and your agent tokens and connected apps are revoked.' : 'Your other sessions are signed out.', confirmLabel: first ? 'Set password' : 'Change password',
      run: async (proof) => {
        const r = await accountApi.update({ password, ...proof, ...(offer ? { revokeAgentAccess: revokeAgents } : {}) })
        const revoked = revokedText(r)
        form.reset(); toast.success(first ? 'Password set' : 'Password changed', { description: first ? 'You can sign in with it or with a link.' : `Your other sessions were signed out${revoked ? `; ${revoked}` : ''}.` })
        void qc.invalidateQueries({ queryKey: KEY })
        void qc.invalidateQueries({ queryKey: accessKeys.all })
      } })
  }
  const fields = (
    <div className="space-y-4 sm:max-w-sm">
      <input type="text" name="username" autoComplete="username" hidden readOnly />
      <div className="space-y-2"><Label htmlFor="pw-new">New password</Label><Input id="pw-new" name="password" type="password" required minLength={10} autoComplete="new-password" /><p className="text-xs text-muted-foreground">At least 10 characters.</p></div>
      <div className="space-y-2"><Label htmlFor="pw-rep">Repeat {first ? 'password' : 'new password'}</Label><Input id="pw-rep" name="password2" type="password" required minLength={10} autoComplete="new-password" /></div>
      {offer && (
        <div className="flex items-start gap-2" data-testid="account-password-revoke-agents">
          <Checkbox id="pw-agents" className="mt-0.5" checked={revokeAgents} onCheckedChange={(v) => setRevokeAgents(v === true)} />
          <div className="space-y-0.5">
            <Label htmlFor="pw-agents" className="font-normal">Also revoke my agent tokens and connected apps ({agents})</Label>
            <p className="text-xs text-muted-foreground">Recommended if someone else may have used your account. Agents connect again in Connections.</p>
          </div>
        </div>
      )}
      {first && !!agents && ( // TES-597 (review): a first password is no recovery: say what it leaves alone
        <p className="text-xs text-muted-foreground" data-testid="account-set-password-keeps-agents">
          Your agent tokens and connected apps ({agents}) are kept. To revoke them, use Sign out everywhere in <Link to="/account/sessions" className="underline underline-offset-2 hover:text-foreground">Sessions</Link>.
        </p>
      )}
    </div>
  )
  return (
    <>
      {first ? (
        <form onSubmit={submit} className="mt-4 space-y-4" data-testid="account-set-password-form">{fields}<Button size="sm">Set password</Button></form>
      ) : (
        <form onSubmit={submit} data-testid="account-password-form">
          <Section title="Password" description="Changing your password signs out your other sessions and, unless you untick it, revokes your agent tokens and connected apps." footer={<Button size="sm">Change password</Button>}>{fields}</Section>
        </form>
      )}
      {stepUp.dialog}
    </>
  )
}

function RecoveryCodes({ codes }: { codes: string[] }) {
  const text = codes.join('\n')
  const download = () => saveBlob(`Separe recovery codes (each works once)\n\n${text}\n`, 'separe-recovery-codes.txt')
  return (
    <div className="space-y-3">
      <Alert className="border-amber-500/40 bg-amber-500/5"><ShieldCheck className="text-amber-600" /><AlertTitle>Save your recovery codes</AlertTitle><AlertDescription>Each code signs you in once if you lose your device. They are shown only now.</AlertDescription></Alert>
      <ol className="grid grid-cols-2 gap-x-6 gap-y-1.5 rounded-lg border bg-muted/40 p-4 font-mono text-sm">{codes.map((c) => <li key={c}>{c}</li>)}</ol>
      <div className="flex gap-2"><CopyButton text={text} label="Copy codes" /><Button type="button" variant="outline" size="sm" onClick={download}><Download />Download</Button></div>
    </div>
  )
}

function TwoFactorSection({ info }: { info: AccountInfo }) {
  const [dialog, setDialog] = useState<'enable' | 'disable' | 'regen' | null>(null)
  const tf = info.twoFactor
  return (
    <>
    <Section title={<span className="flex items-center gap-2">Two-factor authentication <ToneBadge tone={tf.enabled ? 'ok' : 'none'}>{tf.enabled ? 'On' : 'Off'}</ToneBadge></span>}
      description="After your password or a sign-in link, enter a code from an authenticator app (1Password, Google Authenticator, Authy…)."
      actions={tf.enabled ? <><Button variant="outline" size="sm" onClick={() => setDialog('regen')}>New recovery codes</Button><Button variant="outline" size="sm" onClick={() => setDialog('disable')}><ShieldOff />Turn off</Button></>
        : <Button size="sm" onClick={() => setDialog('enable')}><ShieldCheck />Set up</Button>}>
      {tf.enabled ? <p className="text-sm text-muted-foreground">On since {fullDate(tf.enabledAt)}. {tf.recoveryCodesLeft} of 10 recovery codes left{tf.recoveryCodesLeft <= 3 && <span className="font-medium text-amber-600">: generate new ones soon</span>}.</p>
        : <p className="text-sm text-muted-foreground">Off: your account is protected by your password only. Setting it up takes a minute and signs out your other sessions.</p>}
    </Section>
    <EnableDialog open={dialog === 'enable'} onOpenChange={(o) => setDialog(o ? 'enable' : null)} />
    <FactorDialog mode={dialog === 'disable' ? 'disable' : 'regen'} open={dialog === 'disable' || dialog === 'regen'} onOpenChange={(o) => { if (!o) setDialog(null) }} />
    </>
  )
}

function EnableDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const { refresh } = useAuth()
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null)
  const [codes, setCodes] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const close = (o: boolean) => {
    if (!o) { if (codes) { qc.invalidateQueries({ queryKey: KEY }); refresh() } setSetup(null); setCodes(null) }
    onOpenChange(o)
  }
  const begin = async () => {
    setBusy(true)
    try { setSetup(await accountApi.setup2fa(stepUp.proof)) } catch (err) { stepUp.reset(); toastError(err) } finally { setBusy(false) }
  }
  const start = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); void begin() }
  // TES-537: "Confirm it's you" before the secret is shown; a confirmation link continues by itself.
  const stepUp = useStepUpFields(open && !setup && !codes, 'two-factor', { disabled: busy, idPrefix: 'tf', onConfirmed: () => void begin(), noRecent: true })
  const verify = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setBusy(true)
    try { const r = await accountApi.enable2fa(String(new FormData(e.currentTarget).get('code')).replace(/\s/g, '')); setCodes(r.recoveryCodes); toast.success('Two-factor authentication is on') } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  const grouped = setup?.secret.match(/.{1,4}/g)?.join(' ') ?? ''
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-md">
        {codes ? (
          <div className="space-y-5">
            <DialogHeader><DialogTitle>Two-factor authentication is on</DialogTitle><DialogDescription>Your other sessions were signed out.</DialogDescription></DialogHeader>
            <RecoveryCodes codes={codes} />
            <DialogFooter><Button onClick={() => close(false)}>I saved my codes</Button></DialogFooter>
          </div>
        ) : setup ? (
          <form className="space-y-5" onSubmit={verify}>
            <DialogHeader><DialogTitle>Scan with your authenticator</DialogTitle><DialogDescription>Scan the code, then enter the 6-digit code the app shows.</DialogDescription></DialogHeader>
            <div className="flex justify-center"><QrCode value={setup.otpauthUrl} label="Authenticator setup QR code" /></div>
            <div className="space-y-1.5 text-center"><div className="text-xs text-muted-foreground">Can't scan? Enter this key manually</div><div className="flex items-center justify-center gap-2"><code className="rounded bg-muted px-2 py-1 font-mono text-sm tracking-wider">{grouped}</code><CopyButton text={setup.secret} size="icon-sm" variant="ghost" label="Copy key" /></div></div>
            <div className="space-y-2"><Label htmlFor="tf-code">Code from the app</Label><Input id="tf-code" name="code" required autoFocus inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} placeholder="123 456" className="text-center font-mono text-lg tracking-[0.3em]" /></div>
            <DialogFooter><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button><Button disabled={busy}>{busy && <Loader2 className="animate-spin" />}Verify and turn on</Button></DialogFooter>
          </form>
        ) : (
          <form className="space-y-5" onSubmit={start}>
            <DialogHeader><DialogTitle>Set up two-factor authentication</DialogTitle><DialogDescription>Confirm it's you to continue.</DialogDescription></DialogHeader>
            {stepUp.fields}
            <DialogFooter><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button><Button disabled={busy || !stepUp.ready}>{busy && <Loader2 className="animate-spin" />}Continue</Button></DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

function FactorDialog({ mode, open, onOpenChange }: { mode: 'disable' | 'regen'; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const { refresh } = useAuth()
  const [codes, setCodes] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const close = (o: boolean) => { if (!o) { setCodes(null); qc.invalidateQueries({ queryKey: KEY }) } onOpenChange(o) }
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const fd = new FormData(e.currentTarget)
    const code = String(fd.get('code')).trim()
    setBusy(true)
    try { // TES-537: the code itself confirms it is the person
      if (mode === 'disable') { await accountApi.disable2fa(code); toast.success('Two-factor authentication is off'); refresh(); close(false) }
      else setCodes((await accountApi.regenerateCodes(code.replace(/\s/g, ''))).recoveryCodes)
    } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        {codes ? (
          <div className="space-y-5">
            <DialogHeader><DialogTitle>New recovery codes</DialogTitle><DialogDescription>Your old codes no longer work.</DialogDescription></DialogHeader>
            <RecoveryCodes codes={codes} />
            <DialogFooter><Button onClick={() => close(false)}>Done</Button></DialogFooter>
          </div>
        ) : (
          <form className="space-y-5" onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>{mode === 'disable' ? 'Turn off two-factor authentication?' : 'Generate new recovery codes'}</DialogTitle>
              <DialogDescription>{mode === 'disable' ? 'Signing in will need only your password or a sign-in link.' : 'This replaces all existing recovery codes.'}</DialogDescription>
            </DialogHeader>
            <div className="space-y-2"><Label htmlFor="fd-code">{mode === 'disable' ? 'Authenticator or recovery code' : 'Authenticator code'}</Label><Input id="fd-code" name="code" required autoComplete="one-time-code" className="font-mono" /></div>
            <DialogFooter><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button><Button variant={mode === 'disable' ? 'destructive' : 'default'} disabled={busy}>{busy && <Loader2 className="animate-spin" />}{mode === 'disable' ? 'Turn off' : 'Generate'}</Button></DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

function SessionsSection({ info }: { info: AccountInfo }) {
  const qc = useQueryClient()
  const reload = () => { void qc.invalidateQueries({ queryKey: KEY }); void qc.invalidateQueries({ queryKey: accessKeys.all }) }
  const others = info.sessions.filter((s) => !s.current)
  const agents = useAgentConnectionCount() // TES-597: signing out everywhere revokes them too
  const revoke = async (id: string) => { try { await accountApi.revokeSession(id); toast.success('Session signed out'); reload() } catch (e) { toastError(e) } }
  // TES-693: end this session's "Don't ask again" now.
  const askAgain = async () => { try { await forgetStepUp(); void qc.invalidateQueries({ queryKey: stepUpKey }); toast.success('Sensitive changes ask for your confirmation again'); reload() } catch (e) { toastError(e) } }
  const revokeAll = async () => {
    if (!(await confirmDialog({ title: 'Sign out everywhere?', description: `Every other browser and device has to sign in again, and your agent tokens and connected apps${agents ? ` (${agents})` : ''} are revoked: agents connect again in Connections. This session stays signed in.`, confirmLabel: 'Sign out everywhere', destructive: true }))) return
    try {
      const r = await accountApi.revokeOthers()
      const revoked = revokedText(r)
      toast.success(`${r.revoked} session${r.revoked === 1 ? '' : 's'} signed out`, revoked ? { description: `${revoked[0].toUpperCase()}${revoked.slice(1)}.` } : undefined)
      reload()
    } catch (e) { toastError(e) }
  }
  return (
    <Section title="Active sessions" description="Browsers and devices signed in to your account. Sign out everywhere also revokes your agent tokens and connected apps."
      actions={(others.length > 0 || !!agents) && <Button variant="outline" size="sm" onClick={revokeAll} data-testid="account-sign-out-everywhere"><LogOut />Sign out everywhere</Button>}>
      <div className="-my-2"><SessionList sessions={info.sessions} onRevoke={(s) => revoke(s.id)} onAskAgain={askAgain} /></div>
    </Section>
  )
}

/** TES-377: your recent sign-ins and failed attempts. */
function SignInsSection() {
  return (
    <Section title="Sign-in history" description="Recent sign-ins and failed attempts on your account. Something you do not recognise? Change your password and turn on two-factor authentication.">
      <SignInHistory path="/v1/auth/sign-ins" />
    </Section>
  )
}

