// Account (TES-033, TES-034): profile, email change, password, two-factor authentication, active sessions.
// TES-446: a personal dashboard with a section menu, like organization settings: /account/<section>
// (overview, profile, security, sessions, notifications, ai, chat, connections); /account opens the Overview (TES-624: Profile
// while the server has one organization, which has no Overview). A grouped nav from md up, a section
// picker on phones.
// TES-513: every section is a card with one job and its own Save in the card's footer (off until
// something changed); Profile is "Name and email", then the profile editor that Server admin › Users › a user › Profile uses.
// TES-825: with the profiles module on, name, email and the profile are one card with one Save.
import { useEffect, useMemo, useState, type FormEvent, type ReactElement } from 'react'
import { Link, Navigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Building2, CalendarDays, Check, ChevronRight, CircleAlert, CircleCheck, Clock, KeyRound, Link2, Pencil, ShieldAlert, Smartphone, FolderKanban, Loader2, Lock, LogOut, Mail, MonitorSmartphone, ShieldCheck, ShieldOff, UserRound, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { accountApi, revokedText, type AccountInfo } from '@/lib/identity'
import { nameDraft, namesBody, sameDraft, type NameDraft } from '@/lib/names'
import { NameFields, nameErrorOf } from '@/components/identity/NameFields'
import { TimeAgo } from '@/components/app/TimeAgo'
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
import { Notice } from '@/components/app/Notice'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ErrorState } from '@/components/app/common'
import { PageHeader, type Crumb } from '@/components/app/layout'
import { CollapsibleSidebar, SidebarHeading, SidebarNav, type SidebarGroup } from '@/components/app/SidebarLayout'
import { confirmDialog } from '@/components/app/confirm'
import { OwnSingleSignOn } from '@/components/identity/OwnSingleSignOn' // TES-582
import { ClosedInSession, SignInAnotherWay } from '@/components/identity/SsoNotice'
import { RecoveryCodes, TwoFactorSetupDialog } from '@/components/identity/TwoFactorSetup' // TES-835
import { InstanceShell, Section } from './Shell'
import { forgetStepUp, stepUpKey, useStepUp, useStepUpFields } from '@/components/identity/StepUp' // TES-537, TES-693

import { AgentAccessSection, useAgentConnectionCount } from './AgentAccess' // WS-O, TES-446
import { DefinedDigestsSection, NotificationsSection } from './AccountNotifications' // TES-530; TES-819: defined digests
import { AiSection } from './AccountAi' // TES-551 (M4)
import { ChatAccountsSection } from './AccountChat' // TES-833
import { CHAT_LINKS_KEY, chatLinksApi } from '@/lib/chat'
import { toastError } from '@/lib/toast'
import { useInstanceModuleOn } from '@/lib/modules'
import { accountProfileKey, audienceText, profilesApi, type AccountProfile } from '@/lib/profiles'
import { AUDIENCE_ICON, AccountProfileForm, mainAudience } from '@/components/profiles/AccountProfileForm' // TES-483
import { SaveBar } from '@/components/app/SaveBar'
import { TONE_CLASS, TONE_TEXT, ToneBadge } from '@/components/app/ToneBadge'
import { Progress } from '@/components/ui/progress'
import { ACCOUNT, accountEnv, accountPath, type AccountEnv, type AccountSectionId } from '@/lib/account-nav'
import { grouped, resolve, visible } from '@/lib/nav-tree'
import { cn } from '@/lib/utils'
import { UserAvatar } from '@/components/app/UserAvatar'

const KEY = ['account']

export function AccountPage() {
  const { section: param } = useParams()
  const { supported, current: org } = useCurrentOrg()
  const { me, status } = useAuth()
  const only = me?.sso?.only // TES-1008: a session of single sign-on: the pages about the whole person are closed
  const signIn = status?.signIn ?? { password: true, magicLink: false }
  const q = useQuery({ queryKey: KEY, queryFn: accountApi.get })
  // TES-624: while the server has one organization there is no Overview (it summed up organizations): Account opens on Profile.
  const single = useSingleOrganization().single
  // TES-833: Chat accounts while chat apps can answer on the server (the notifications and ai modules), or while the person still has a linked account to remove.
  const notificationsOn = useInstanceModuleOn('notifications'), aiOn = useInstanceModuleOn('ai')
  const chatOn = notificationsOn === false || aiOn === false ? false : notificationsOn && aiOn
  const chatLinks = useQuery({ queryKey: CHAT_LINKS_KEY, queryFn: chatLinksApi.list, enabled: chatOn === false && !only })
  const showChat = chatOn !== false || (chatLinks.data?.links.length ?? 0) > 0
  const env = accountEnv({ single, chat: showChat, limited: !!only })
  const own = resolve(ACCOUNT, param ? [param] : [], env)
  // A page that only this session does not open says so; it is in no menu and no search.
  const full = own.kind !== 'page' && only ? resolve(ACCOUNT, param ? [param] : [], { ...env, limited: false }) : own
  const closed = own.kind !== 'page' && full.kind === 'page'
  const at = closed ? full : own
  if (at.kind !== 'page') return <Navigate to={['/account', ...(at.kind === 'to' ? at.to : [])].join('/')} replace />
  const current = at.node
  const back = supported && org ? { to: orgHomePath(org.id), label: org.name } : { to: '/projects', label: 'Projects' }
  const body = (): ReactElement => {
    if (closed && only) return <ClosedInSession label={current.label} organization={only.name} />
    if (current.id === 'connections') return <AgentAccessSection />
    if (current.id === 'notifications') return <div className="space-y-6"><NotificationsSection />{!only && <DefinedDigestsSection />}</div>
    if (current.id === 'ai') return <AiSection />
    if (current.id === 'chat') return <ChatAccountsSection moduleOn={chatOn !== false} />
    if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
    if (!q.data) return <div className="space-y-4" aria-busy="true" aria-label="Loading your account">{[0, 1].map((i) => <Skeleton key={i} className="h-36 rounded-xl" />)}</div>
    const info = q.data
    switch (current.id) {
      case 'profile': return <ProfileSection info={info} />
      case 'security': {
        if (!info.hasPassword && !signIn.magicLink) return <><Section title="Sign-in" description="You sign in without a password on this server (single sign-on): there is nothing to change here." /><OwnSingleSignOn /></>
        return <>
          <SecurityStatus info={info} />
          {info.closed?.password && signIn.password && only && (
            <Section title="Password" description={`You signed in with the single sign-on of ${only.name}. Your password opens your whole account, so it is changed after a sign-in of your own.`} actions={<SignInAnotherWay />}>
              <p className="text-sm text-muted-foreground" data-testid="account-password-closed">{info.hasPassword ? 'Your account has a password.' : 'Your account has no password.'}</p>
            </Section>
          )}
          {info.hasPassword && signIn.password && !info.closed?.password && <PasswordForm />}
          {(!info.hasPassword || !signIn.password) && !(info.closed?.password && signIn.password) && (
            <Section title="Password" description={signIn.password ? 'You sign in with a link sent to your email address. You can still choose a password.' : 'This server signs people in with a link sent by email.'}>
              <p className="text-sm text-muted-foreground" data-testid="account-password-note">{!signIn.password
                ? (info.hasPassword ? 'Password sign-in is off on this server. Your password is kept: it works again when an administrator turns password sign-in back on, and it confirms sensitive changes meanwhile.' : 'Your account has no password, and none is needed.')
                : 'Your account has no password. You confirm sensitive changes, like turning on two-factor authentication, with a link sent by email.'}</p>
              {signIn.password && !info.hasPassword && <PasswordForm first />}
            </Section>
          )}
          <TwoFactorSection info={info} />
          <OwnSingleSignOn />
        </>
      }
      case 'sessions': return <><SessionsSection info={info} limited={!!only} />{!only && <SignInsSection />}</>
      default: return <Overview info={info} />
    }
  }
  const nav = (collapsed: boolean, onNavigate?: () => void) => <AccountNavList env={env} current={current.id} collapsed={collapsed} onNavigate={onNavigate} />
  return (
    <InstanceShell sheetNav={(close) => nav(false, close)} trail={ACCOUNT_TRAIL}
      sidebar={(
        <CollapsibleSidebar storageKey="accountNav.collapsed" testId="account-sidebar"
          heading={(collapsed) => <SidebarHeading icon={UserRound} title="Account" subtitle="Your profile, security and connections" hint="Account: your profile, security and connections" back={{ ...back, testId: 'account-back' }} collapsed={collapsed} testId="account-heading" />}>
          {(collapsed) => nav(collapsed)}
        </CollapsibleSidebar>
      )}>
      <div className="space-y-6" data-testid="account-page" data-section={current.id} key={current.id}>
        <PageHeader title={current.label} description={`${current.hint}.`} />
        {body()}
      </div>
    </InstanceShell>
  )
}

/** 2026-12-21: Account has the breadcrumb of every level (TES-880), as Server admin has. */
const ACCOUNT_TRAIL: Crumb[] = [{ label: 'Account', to: '/account', testId: 'crumb-account' }]

/** The account's sections in the shared sidebar (and in the navigation sheet below lg), like Server admin. */
function AccountNavList({ env, current, collapsed = false, onNavigate }: { env: AccountEnv; current: AccountSectionId; collapsed?: boolean; onNavigate?: () => void }) {
  const groups: SidebarGroup[] = grouped(ACCOUNT, visible(ACCOUNT, env)).map((g) => ({
    id: g.id, label: g.label,
    items: g.items.map((s) => ({ id: s.id, label: s.label, icon: s.icon, to: accountPath(s.id), active: s.id === current, current: s.id === current ? 'page' as const : undefined, title: s.hint, testId: `account-section-${s.id}` })),
  }))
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

/** The host of a link without "www.", for a link that has no label. */
const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url } }

/**
 * 2026-12-20: the top of the Overview: you as others see you. The picture, name, pronouns, job title, bio and links of the
 * profile (with the profiles module), who sees it, the sign-in email and dates, and Edit profile.
 */
function ProfileCard({ info, profile }: { info: AccountInfo; profile?: AccountProfile }) {
  const u = info.user
  const p = profile?.profile
  const vis = profile?.edit?.visibility
  const audience = vis ? mainAudience(vis) : null
  const AudienceIcon = audience ? AUDIENCE_ICON[audience] : null
  const links = p?.links?.filter((l) => l.url) ?? []
  const empty = !!profile && !p?.title && !p?.bio && !links.length
  return (
    <section aria-label="You" className="min-w-0 rounded-xl border bg-card" data-testid="account-identity">
      <div className="flex min-w-0 flex-wrap items-start gap-x-5 gap-y-4 p-5 sm:p-6">
        <UserAvatar name={u.name} email={u.email} src={p?.avatar?.url} className="size-20 shrink-0 ring-1 ring-border" fallbackClassName="text-xl" />
        <div className="min-w-0 flex-1 basis-64 space-y-1.5">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
            <h2 className="truncate text-xl font-semibold tracking-tight" data-testid="account-identity-name">{u.name || u.email}</h2>
            {p?.pronouns && <span className="text-sm text-muted-foreground">{p.pronouns}</span>}
            {u.isInstanceAdmin && <Badge variant="outline" className="self-center">Instance admin</Badge>}
          </div>
          {p?.title && <p className="text-sm font-medium" data-testid="account-identity-title">{p.title}</p>}
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="flex min-w-0 items-center gap-1.5"><Mail className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{u.email}</span></span>
            <span className="flex items-center gap-1.5"><CalendarDays className="size-3.5 shrink-0" aria-hidden />Member since {fullDate(u.createdAt)}</span>
            {u.lastLoginAt && <span className="flex items-center gap-1.5"><Clock className="size-3.5 shrink-0" aria-hidden />Last sign-in <TimeAgo date={u.lastLoginAt} /></span>}
          </div>
        </div>
        <Button variant="outline" size="sm" asChild><Link to={accountPath('profile')} data-testid="account-edit-profile"><Pencil />Edit profile</Link></Button>
      </div>
      {profile && (
        <div className="space-y-4 border-t px-5 py-4 sm:px-6" data-testid="account-identity-profile">
          {empty ? (
            <p className="text-sm text-muted-foreground">Add a job title, a few words about your work and your links, so people know who you are. <Link to={accountPath('profile')} className="font-medium text-foreground underline-offset-4 hover:underline">Complete your profile</Link></p>
          ) : (
            <>
              {p?.bio && <p className="line-clamp-4 max-w-3xl text-sm whitespace-pre-line text-muted-foreground" data-testid="account-identity-bio">{p.bio}</p>}
              {links.length > 0 && (
                <ul className="flex flex-wrap gap-2" aria-label="Links" data-testid="account-identity-links">
                  {links.map((l, i) => (
                    <li key={i} className="min-w-0">
                      <a href={l.url} target="_blank" rel="noreferrer noopener" className="inline-flex max-w-64 items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
                        <Link2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /><span className="truncate">{l.label || hostOf(l.url)}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          {audience && AudienceIcon && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="account-identity-audience">
              <AudienceIcon className="size-3.5 shrink-0" aria-hidden />Your profile is seen by: <span className="font-medium text-foreground">{audienceText(true)[audience].label}</span>
            </p>
          )}
        </div>
      )}
    </section>
  )
}

/** TES-446: the personal dashboard: who you are, where you work, and the state of your security and agent connections. */
function Overview({ info }: { info: AccountInfo }) {
  const { me } = useAuth()
  const orgs = useOrganizations()
  const agents = useAgentConnectionCount()
  const projects = (me?.projects ?? []).filter((p) => !p.archivedAt)
  const u = info.user
  const profilesOn = useProfilesOn()
  const profile = useQuery({ queryKey: accountProfileKey('me'), queryFn: () => profilesApi.account('me'), enabled: !!profilesOn })
  const others = info.sessions.filter((s) => !s.current).length
  return (
    <>
      <ProfileCard info={info} profile={profilesOn ? profile.data : undefined} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Tile to={accountPath('security')} icon={info.twoFactor.enabled ? ShieldCheck : ShieldOff} label="Two-factor authentication" testId="account-tile-2fa"
          value={info.twoFactor.enabled ? 'On' : info.hasPassword ? 'Off' : 'Not used'} detail={info.twoFactor.enabled ? `${info.twoFactor.recoveryCodesLeft} recovery codes left` : info.hasPassword ? 'Turn it on to protect your account' : undefined} />
        <Tile to={accountPath('sessions')} icon={MonitorSmartphone} label="Active sessions" testId="account-tile-sessions"
          value={`${info.sessions.length} session${info.sessions.length === 1 ? '' : 's'}`} detail={u.lastLoginAt ? `Last sign-in ${ago(u.lastLoginAt)}` : others ? `${others} other device(s)` : 'Only this device'} />
        <Tile to={accountPath('connections')} icon={Bot} label="Connections" testId="account-tile-connections"
          value={agents === null ? '…' : `${agents} connection${agents === 1 ? '' : 's'}`} detail="Apps and tokens that act as you" />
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
  const names = (
    <div data-testid="account-name-form">
      <NameFields id="acc-name" value={draft} onChange={setDraft} suggested={start.suggested && !info.user.names} error={nameError}
        suggestAction={!dirty && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { void save() }} data-testid="name-confirm-split">Save as parts</Button>} />
    </div>
  )
  // The sign-in address reads as a value, not an input: a muted box with a lock, and Change for an instance admin.
  const email = (
    <div className="space-y-2">
      <div className="text-sm leading-none font-medium">Sign-in email</div>
      <div className="flex h-9 min-w-0 items-center gap-2 rounded-md border bg-muted/40 pr-1 pl-3">
        <Mail className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-sm" data-testid="account-email" title={info.user.email}>{info.user.email}</span>
        {info.user.isInstanceAdmin ? <Button type="button" variant="ghost" size="sm" className="h-7" onClick={() => setEmailOpen(true)}>Change email</Button>
          : <Lock className="mr-2 size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
      </div>
      {info.user.isInstanceAdmin ? <p className="text-xs text-muted-foreground">You sign in with it and get security notices at it. It is never part of your profile.</p>
        : <p className="text-xs text-muted-foreground" data-testid="email-change-admin-only">You sign in with it; it is never part of your profile. To change it, ask an instance admin.</p>}
      {info.user.isInstanceAdmin && <EmailDialog open={emailOpen} onOpenChange={setEmailOpen} current={info.user.email} />}
    </div>
  )
  const node = <div className="max-w-2xl space-y-5">{names}{email}</div>
  return { names, email, node, dirty, busy, reset, save }
}

/** Is the profiles module on? A session of single sign-on may not read the server's modules: there the person's own profile answers. */
function useProfilesOn(): boolean | undefined {
  const on = useInstanceModuleOn('profiles')
  const only = !!useAuth().me?.sso?.only
  const own = useQuery({ queryKey: accountProfileKey('me'), queryFn: () => profilesApi.account('me'), enabled: only, retry: false })
  return only ? (own.isPending ? undefined : own.isSuccess) : on
}

/** Account › Profile: one card with one Save (TES-825). The profile editor when the profiles module is on, else name and email. */
function ProfileSection({ info }: { info: AccountInfo }) {
  const on = useProfilesOn()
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
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const short = pw.length > 0 && pw.length < 10
  const mismatch = pw2.length > 0 && pw !== pw2
  const ready = pw.length >= 10 && pw === pw2
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = e.currentTarget
    if (pw !== pw2) { toast.error('Passwords do not match'); return }
    const password = pw
    stepUp.ask({ action: 'password', title: first ? 'Set your password?' : 'Change your password?', description: first ? 'You can sign in with it or with a link.' : revoking ? 'Your other sessions are signed out, and your agent tokens and connected apps are revoked.' : 'Your other sessions are signed out.', confirmLabel: first ? 'Set password' : 'Change password',
      run: async (proof) => {
        const r = await accountApi.update({ password, ...proof, ...(offer ? { revokeAgentAccess: revokeAgents } : {}) })
        const revoked = revokedText(r)
        form.reset(); setPw(''); setPw2(''); toast.success(first ? 'Password set' : 'Password changed', { description: first ? 'You can sign in with it or with a link.' : `Your other sessions were signed out${revoked ? `; ${revoked}` : ''}.` })
        void qc.invalidateQueries({ queryKey: KEY })
        void qc.invalidateQueries({ queryKey: accessKeys.all })
      } })
  }
  const fields = (
    <div className="max-w-2xl space-y-5">
      <input type="text" name="username" autoComplete="username" hidden readOnly />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="min-w-0 space-y-2">
          <Label htmlFor="pw-new">{first ? 'Password' : 'New password'}</Label>
          <Input id="pw-new" name="password" type="password" required minLength={10} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} aria-invalid={short || undefined} aria-describedby="pw-new-hint" />
          <p id="pw-new-hint" className={cn('text-xs', short ? TONE_TEXT.warn : 'text-muted-foreground')} aria-live="polite">{short ? `${10 - pw.length} more character${10 - pw.length === 1 ? '' : 's'} needed.` : 'At least 10 characters.'}</p>
        </div>
        <div className="min-w-0 space-y-2">
          <Label htmlFor="pw-rep">Repeat {first ? 'password' : 'new password'}</Label>
          <Input id="pw-rep" name="password2" type="password" required minLength={10} autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} aria-invalid={mismatch || undefined} aria-describedby="pw-rep-hint" />
          <p id="pw-rep-hint" className={cn('flex items-center gap-1 text-xs', mismatch ? 'text-destructive' : ready ? TONE_TEXT.ok : 'text-muted-foreground')} aria-live="polite" data-testid="account-password-match">
            {mismatch ? 'The passwords do not match.' : ready ? <><Check className="size-3.5" aria-hidden />The passwords match.</> : 'Type it again to be sure.'}
          </p>
        </div>
      </div>
      {offer && (
        <div className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3" data-testid="account-password-revoke-agents">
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
        <form onSubmit={submit} className="mt-4 space-y-4" data-testid="account-set-password-form">{fields}<Button size="sm" disabled={!ready}>Set password</Button></form>
      ) : (
        <form onSubmit={submit} data-testid="account-password-form">
          <Section title={<span className="flex items-center gap-2"><KeyRound className="size-4 text-muted-foreground" aria-hidden />Password</span>} description="Changing your password signs out your other sessions and, unless you untick it, revokes your agent tokens and connected apps."
            footer={<Button size="sm" disabled={!ready}>Change password</Button>}>{fields}</Section>
        </form>
      )}
      {stepUp.dialog}
    </>
  )
}

/** 2026-12-20: the top of Account › Security: how well the account is protected, and the facts behind it. */
function SecurityStatus({ info }: { info: AccountInfo }) {
  const tf = info.twoFactor
  const strong = tf.enabled
  const Icon = strong ? ShieldCheck : ShieldAlert
  const checks: { label: string; value: string; tone: 'ok' | 'warn' | 'muted'; to?: string }[] = [
    { label: 'Sign-in', value: info.hasPassword ? 'Password' : 'Link by email', tone: 'ok' },
    { label: 'Two-factor authentication', value: tf.enabled ? 'On' : 'Off', tone: tf.enabled ? 'ok' : 'warn' },
    ...(tf.enabled ? [{ label: 'Recovery codes', value: `${tf.recoveryCodesLeft} of 10 left`, tone: tf.recoveryCodesLeft > 3 ? 'ok' as const : 'warn' as const }] : []),
    { label: 'Active sessions', value: `${info.sessions.length} session${info.sessions.length === 1 ? '' : 's'}`, tone: 'muted', to: accountPath('sessions') },
  ]
  return (
    <section aria-labelledby="security-status-title" className="min-w-0 rounded-xl border bg-card p-5 sm:p-6" data-testid="account-security-status" data-protected={strong}>
      <div className="flex min-w-0 items-start gap-4">
        <span className={cn('flex size-11 shrink-0 items-center justify-center rounded-full border', TONE_CLASS[strong ? 'ok' : 'warn'])}><Icon className="size-5" aria-hidden /></span>
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id="security-status-title" className="text-base font-semibold">{strong ? 'Your account is protected by two-factor authentication' : 'Your account is protected by your password only'}</h2>
          <p className="text-sm text-muted-foreground">{strong ? 'Signing in needs your password or a sign-in link, and then a code from your authenticator app.'
            : 'Anyone who learns your password can sign in. A code from an authenticator app stops them: set it up below.'}</p>
        </div>
      </div>
      <dl className={cn('mt-5 grid gap-px overflow-hidden rounded-lg border bg-border', checks.length === 4 ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-3')}>
        {checks.map((c) => {
          const Mark = c.tone === 'ok' ? CircleCheck : c.tone === 'warn' ? CircleAlert : MonitorSmartphone
          const value = <span className="flex min-w-0 items-center gap-1.5"><Mark className={cn('size-4 shrink-0', TONE_TEXT[c.tone])} aria-hidden /><span className="truncate">{c.value}</span></span>
          return (
            <div key={c.label} className="min-w-0 bg-card px-4 py-3">
              <dt className="text-xs text-muted-foreground">{c.label}</dt>
              <dd className="mt-1 text-sm font-medium">{c.to ? <Link to={c.to} className="rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">{value}</Link> : value}</dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}

const SETUP_STEPS = ['Install an authenticator app on your phone, or use your password manager', 'Scan the QR code and enter the code it shows', 'Keep the recovery codes somewhere safe']

function TwoFactorSection({ info }: { info: AccountInfo }) {
  const [dialog, setDialog] = useState<'enable' | 'disable' | 'regen' | null>(null)
  const tf = info.twoFactor
  const low = tf.enabled && tf.recoveryCodesLeft <= 3
  return (
    <>
    <Section title={<span className="flex items-center gap-2"><Smartphone className="size-4 text-muted-foreground" aria-hidden />Two-factor authentication <ToneBadge tone={tf.enabled ? 'ok' : 'warn'}>{tf.enabled ? 'On' : 'Off'}</ToneBadge></span>}
      description="After your password or a sign-in link, enter a code from an authenticator app (1Password, Google Authenticator, Authy…)."
      actions={tf.enabled ? <><Button variant="outline" size="sm" onClick={() => setDialog('regen')}>Make new codes</Button><Button variant="outline" size="sm" onClick={() => setDialog('disable')}><ShieldOff />Turn off</Button></>
        : info.closed?.twoFactorSetup ? <SignInAnotherWay /> : <Button size="sm" onClick={() => setDialog('enable')}><ShieldCheck />Set up</Button>}>
      {tf.enabled ? (
        <div className="grid max-w-2xl gap-4 sm:grid-cols-2" data-testid="account-2fa-on">
          <div className="space-y-1">
            <div className="text-xs text-muted-foreground">On since</div>
            <div className="text-sm font-medium">{fullDate(tf.enabledAt)}</div>
          </div>
          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2 text-xs"><span className="text-muted-foreground">Recovery codes</span><span className={cn('font-medium tabular-nums', low && TONE_TEXT.warn)}>{tf.recoveryCodesLeft} of 10 left</span></div>
            <Progress value={tf.recoveryCodesLeft * 10} aria-label="Recovery codes left" className={cn('h-1.5', low && '[&>[data-slot=progress-indicator]]:bg-amber-500')} />
            <p className="text-xs text-muted-foreground">Each one signs you in once if you lose your authenticator.</p>
          </div>
        </div>
      ) : (
        <div className="space-y-4" data-testid="account-2fa-off">
          <p className="text-sm text-muted-foreground">{info.closed?.twoFactorSetup ? 'Off. It protects your whole account, not only this organization, so set it up after a sign-in of your own.' : 'Off: your account is protected by your password only. Setting it up takes a minute and signs out your other sessions.'}</p>
          <ol className="grid gap-3 sm:grid-cols-3">
            {SETUP_STEPS.map((step, i) => (
              <li key={i} className="flex min-w-0 items-start gap-3 rounded-lg border bg-muted/30 p-3">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full border bg-background text-xs font-semibold tabular-nums" aria-hidden>{i + 1}</span>
                <span className="min-w-0 text-sm">{step}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {/* TES-835 (4): 3 or fewer recovery codes left. */}
      {low && (
        <Notice icon={ShieldCheck} className="mt-4" title={tf.recoveryCodesLeft ? `Only ${tf.recoveryCodesLeft} recovery code${tf.recoveryCodesLeft === 1 ? '' : 's'} left` : 'No recovery codes left'} data-testid="recovery-codes-low"
          actions={<Button size="sm" variant="outline" onClick={() => setDialog('regen')}>Make new codes</Button>}>
          Make new codes so you can still sign in if you lose your authenticator. The old ones stop working.
        </Notice>
      )}
    </Section>
    <TwoFactorSetupDialog open={dialog === 'enable'} onOpenChange={(o) => setDialog(o ? 'enable' : null)} />
    <FactorDialog mode={dialog === 'disable' ? 'disable' : 'regen'} open={dialog === 'disable' || dialog === 'regen'} onOpenChange={(o) => { if (!o) setDialog(null) }} />
    </>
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
              <DialogTitle>{mode === 'disable' ? 'Turn off two-factor authentication?' : 'Make new recovery codes'}</DialogTitle>
              <DialogDescription>{mode === 'disable' ? 'Signing in will need only your password or a sign-in link.' : 'This replaces all existing recovery codes.'}</DialogDescription>
            </DialogHeader>
            <div className="space-y-2"><Label htmlFor="fd-code">{mode === 'disable' ? 'Authenticator or recovery code' : 'Authenticator code'}</Label><Input id="fd-code" name="code" required autoComplete="one-time-code" className="font-mono" /></div>
            <DialogFooter><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button><Button variant={mode === 'disable' ? 'destructive' : 'default'} disabled={busy}>{busy && <Loader2 className="animate-spin" />}{mode === 'disable' ? 'Turn off' : 'Make new codes'}</Button></DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

function SessionsSection({ info, limited }: { info: AccountInfo; /** this session may sign out only itself */ limited: boolean }) {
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
    <Section title="Active sessions" description={`Browsers and devices signed in to your account.${limited ? '' : ' Sign out everywhere also revokes your agent tokens and connected apps.'}`}
      actions={!limited && (others.length > 0 || !!agents) && <Button variant="outline" size="sm" onClick={revokeAll} data-testid="account-sign-out-everywhere"><LogOut />Sign out everywhere</Button>}>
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

