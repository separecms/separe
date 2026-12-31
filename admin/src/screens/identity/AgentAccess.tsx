// WS-O (TES-201, TES-203): Account › Connections. TES-446: the place for your account-wide agent connections. One
// connection per Separe server (OAuth from `npx separe agents mcp`, or a personal agent token) reaches every
// organization and project you choose, as you; each organization's administrators can revoke it there.
// /account/connections?agent-token=new opens the create dialog (&role=same preselects "Same as my role": the new-project
// screen links here, an instance admin's token with it lets an agent call create_project).
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Building2, KeyRound, Link2, Lock, Pencil, Plus, ShieldCheck, Trash2, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { agentAccessApi, type PersonalTokenCreated, accessKeys, describePolicy, type AgentAccess, type AgentPolicy, type CredentialOrg, type PersonalToken, type UserGrant } from '@/lib/agent'
import { ago, fullDate } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { RadioGroup } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EmptyState, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { PolicyEditor } from '@/components/agent/PolicyEditor'
import { ConnectAgentCard, mcpUrl } from '@/components/agent/ConnectAgentDialog' // TES-517 (B13); TES-824: the compact card
import { ChoiceOption, PERMISSION_IDS, PermissionBadges, PermissionList, ReachChooser, reachAll, reachInput, reachProjects, reachValid, type Reach } from '@/components/agent/AccessChooser' // TES-758: the consent screen's choosers
import { Section } from './Shell'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'
import { TokenCreatedView, TokenDialog, useRevokeToken, type StepUpRun } from '@/components/access/TokenParts'
import { ClientLine } from '@/components/client-details/ClientSummary' // TES-700
import { NO_LIMIT, WriteScopeEditor, limitOf, limitProblem, type WriteLimit } from '@/components/access/WriteScopeEditor' // TES-583
import { plainLimit } from '@/lib/identity'
import { AgentCredentialsNotice, useAgentCredentialsBlocked } from '@/components/identity/TwoFactorPolicy' // TES-846

/** Permissions that change what is live or how the project is run: shown in amber (the ones the choosers mark with a word). */
/** Plain names of the common "ask first" entries of an agent policy (src/mcp/policy.ts); others show as they are. */
const hostOf = (url: string) => { try { return new URL(url).host } catch { return null } }
/** TES-446: the default for new tokens, like the consent screen: read and drafts (the contributor set). */
const DRAFTS = ['content:read', 'content:write', 'assets:write']

/** The account's agent connections: how to connect, connected apps (OAuth) and personal agent tokens. */
export function AgentAccessSection() {
  const q = useQuery({ queryKey: accessKeys.all, queryFn: agentAccessApi.get })
  const [dialog, setDialog] = useState<{ mode: 'create'; samePerms?: boolean } | { mode: 'edit'; token: PersonalToken } | null>(null)
  const [params, setParams] = useSearchParams()
  const blocked = !!useAgentCredentialsBlocked() // TES-846: no create dialog while two-factor authentication is required first
  useEffect(() => {
    if (params.get('agent-token') !== 'new') return
    setDialog({ mode: 'create', samePerms: params.get('role') === 'same' })
    setParams((p) => { p.delete('agent-token'); p.delete('role'); return p }, { replace: true })
  }, [params])
  return (
    <div className="space-y-6" id="agent-access">
      <AgentCredentialsNotice />{/* TES-846: a policy asks for two-factor authentication before new tokens and connections */}
      <ConnectCard />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !q.data ? <div className="space-y-2" aria-busy="true" aria-label="Loading agent access"><Skeleton className="h-24 rounded-xl" /><Skeleton className="h-24 rounded-xl" /></div>
        : <AccessLists data={q.data} onEdit={(token) => setDialog({ mode: 'edit', token })} onCreate={() => setDialog({ mode: 'create' })} />}
      {dialog && q.data && !(blocked && dialog.mode === 'create') && <PersonalTokenDialog data={q.data} state={dialog} onClose={() => setDialog(null)} />}
    </div>
  )
}

/** TES-446: the primary path: one account connection per server (OAuth, no secret to copy); TES-824: the card and dialog of Settings › API. */
function ConnectCard() {
  return (
    <ConnectAgentCard testId="account-connect"
      description="One connection reaches every project you choose, in all your organizations. Your agent signs in with your account; you choose projects and permissions on the consent screen. A client without OAuth gets a personal agent token below." />
  )
}

const STATUS: Record<CredentialOrg['status'], { label: string; tone: Tone } | null> = {
  active: null,
  revoked: { label: 'Revoked by the organization', tone: 'bad' },
  disabled: { label: 'Turned off by the organization', tone: 'warn' },
}

/**
 * One line per organization a credential reaches: its projects and the state of its part there. For all organizations
 * (or the instance scope) one summary line, plus only the organizations that limit, revoked or turned it off.
 */
function OrgLines({ token }: { token: PersonalToken }) {
  const wide = token.scope !== 'organizations'
  const shown = wide ? token.organizations.filter((o) => o.status !== 'active' || o.projects || o.permissions) : token.organizations
  return (
    <ul className="min-w-0 space-y-1" data-testid="credential-orgs">
      {token.scope === 'all' && <li className="text-xs text-muted-foreground">All your organizations ({token.organizations.length}), including ones you join later</li>}
      {token.scope === 'instance' && <li className="text-xs text-muted-foreground">The whole server: every project and organization, including later ones, and Server admin</li>}
      {!wide && !shown.length && <li className="text-xs text-muted-foreground">No organization any more</li>}
      {shown.map((o) => {
        const st = STATUS[o.status]
        return (
          <li key={o.id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs" data-testid={`credential-org-${o.id}`}>
            <Building2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="max-w-full min-w-0 truncate font-medium">{o.name}</span>
            <span className="max-w-full min-w-0 truncate text-muted-foreground">{o.projectNames ? o.projectNames.join(', ') : 'all projects'}{o.permissions ? ` · at most ${o.permissions.join(', ')}` : ''}</span>
            {st && <ToneBadge tone={st.tone} className="h-5 text-[10px] font-normal" title={o.revokedAt ? `Since ${fullDate(o.revokedAt)}` : undefined}>{st.label}</ToneBadge>}
          </li>
        )
      })}
    </ul>
  )
}

/** TES-583: what a credential may change, when it has a limit of its own. */
const limitText = (x: { writeScope?: UserGrant['writeScope'] }) => { const t = plainLimit(x.writeScope); return t && `Changes only ${t.replace(/^only /, '')}` }

function AccessLists({ data, onEdit, onCreate }: { data: AgentAccess; onEdit: (t: PersonalToken) => void; onCreate: () => void }) {
  const qc = useQueryClient()
  const blocked = !!useAgentCredentialsBlocked() // TES-846
  const pats = data.tokens.filter((t) => t.kind === 'pat')
  const byPersonal = new Map(data.tokens.filter((t) => t.kind === 'oauth').map((t) => [t.id, t]))
  const [limiting, setLimiting] = useState<UserGrant | null>(null) // TES-583
  const refresh = () => qc.invalidateQueries({ queryKey: accessKeys.all })
  const revoke = useRevokeToken<PersonalToken>({ revoke: (t, derived) => agentAccessApi.revoke(t.id, derived), derived: (t) => agentAccessApi.derived(t.id), effect: 'Agents using this token stop working immediately, in every organization.', keys: [accessKeys.all] })
  const disconnect = async (id: string, name: string) => {
    if (!(await confirmDialog({ title: `Disconnect ${name}?`, description: 'Its access and refresh tokens stop working immediately, in every organization. The app has to be connected again.', confirmLabel: 'Disconnect', destructive: true }))) return
    try { await agentAccessApi.disconnect(id); toast.success(`${name} disconnected`); refresh() } catch (e) { toastError(e) }
  }
  const grantScope = (g: UserGrant, backing?: PersonalToken) => g.scope.kind === 'project'
    ? <p className="flex items-center gap-2 text-xs"><Building2 className="size-3.5 text-muted-foreground" aria-hidden /><span className="min-w-0 truncate font-medium">{data.organizations.find((o) => g.scope.kind === 'project' && o.id === g.scope.organizationId)?.name ?? 'Project'}</span><span className="text-muted-foreground">{g.scope.projectName} only</span></p>
    : backing ? <OrgLines token={backing} /> : null
  return (
    <div className="space-y-6">
      <Section title="Connected apps" description="Agents you connected with OAuth: Claude Code, Cursor, claude.ai and others. Each acts as you, within what you chose when you connected.">
        {!data.grants.length ? (
          <EmptyState icon={Link2} variant="card" title="No connected apps">Connect an agent above, or add the MCP URL as a connector. The app appears here after you allow it.</EmptyState>
        ) : (
          <ul className="space-y-3" data-testid="connected-apps">
            {data.grants.map((g) => {
              const backing = g.personalTokenId ? byPersonal.get(g.personalTokenId) : undefined
              const host = g.client.source === 'metadata' ? hostOf(g.client.id) : null
              const asks = backing?.policy.requireApproval.length ? backing.policySummary : null
              return (
                <li key={g.id} className="overflow-hidden rounded-lg border" data-testid="connected-app">
                  <div className="flex flex-col gap-3 border-b bg-muted/30 p-3 sm:flex-row sm:items-center">
                    {g.client.logoUri ? <img src={g.client.logoUri} alt="" className="size-9 shrink-0 rounded-md border object-cover" /> : <div className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-background"><Bot className="size-4" /></div>}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">{g.client.name}
                        {host ? <Badge variant="outline" className="h-5 gap-1 text-[10px] font-normal" title={`The app is identified by a document at ${host}`}><ShieldCheck className="size-3 text-emerald-600" />{host}</Badge>
                          : <Badge variant="outline" className="h-5 text-[10px] font-normal" title="The app registered itself: its name is not verified">self-registered</Badge>}
                      </div>
                      <p className="text-xs text-muted-foreground">Signs in with OAuth and acts as you · connected <TimeAgo date={g.createdAt} /> · <TimeAgo date={g.lastUsedAt} prefix="last used " fallback="never used" /></p>
                      <ClientLine client={g.lastUsedClient} className="flex" />
                    </div>
                    <div className="flex shrink-0 gap-2">
                      {backing && <Button size="sm" variant="outline" onClick={() => onEdit(backing)} title="What this app asks you about first"><Pencil />Approvals</Button>}
                      <Button size="sm" variant="outline" onClick={() => setLimiting(g)} title="Which documents, fields and languages this app may change" data-testid="connected-app-limit-edit"><Lock />Limit</Button>
                      <Button size="sm" variant="outline" onClick={() => disconnect(g.id, g.client.name)}><Unplug />Disconnect</Button>
                    </div>
                  </div>
                  <dl className="grid gap-x-6 gap-y-3 p-3 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
                    <dt className="text-muted-foreground">Reaches</dt>
                    <dd className="min-w-0" data-testid="connected-app-reach">{grantScope(g, backing)}</dd>
                    <dt className="text-muted-foreground">May</dt>
                    <dd className="min-w-0">
                      <PermissionBadges perms={g.permissions} testId="connected-app-permissions" />
                      <p className="mt-1.5 text-xs text-muted-foreground">Never more than your own role in each project.</p>
                      {limitText(g) && <p className="mt-1.5 text-sm [overflow-wrap:anywhere]" data-testid="connected-app-limit">{limitText(g)}</p>}
                    </dd>
                    <dt className="text-muted-foreground">Asks you first</dt>
                    <dd className="min-w-0 text-sm" data-testid="connected-app-approvals">{asks && backing
                      ? <>{backing.policySummary.replace(/^Asks a person before /, 'Before ')}. <span className="text-muted-foreground">Those calls wait until you or another administrator approves them: in the project's Inbox (All tasks), or in the Approvals of the organization or of Server admin when no project is involved.</span></>
                      : <span className="text-muted-foreground">Nothing: it does what the permissions above allow.</span>}</dd>
                  </dl>
                </li>
              )
            })}
          </ul>
        )}
      </Section>
      <Section title="Personal agent tokens" description="A secret for agents that cannot sign in with OAuth. It acts as you, like a connected app. For CI and shared bots use a project token instead (project Settings › API › Tokens, the kind “Agent or robot”)."
        actions={<Button size="sm" variant="outline" onClick={onCreate} disabled={blocked} title={blocked ? 'Set up two-factor authentication first (above)' : undefined} data-testid="agent-token-new"><Plus />New agent token</Button>}>
        {!pats.length ? (
          <EmptyState icon={KeyRound} variant="card" title="No agent tokens">
            Most agents connect with OAuth above. Create a token only when a client cannot. Tokens work only on <code className="font-mono text-xs">{data.mcpUrl}</code>.
          </EmptyState>
        ) : (
          <ul className="divide-y rounded-lg border" data-testid="personal-tokens">
            {pats.map((t) => (
              <li key={t.id} className="flex flex-col gap-3 p-3 sm:flex-row sm:items-start">
                <div className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted"><KeyRound className="size-4" /></div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-medium">{t.label}<span className="font-mono text-xs font-normal text-muted-foreground">{t.prefix}…</span>
                    {t.expiresAt && <Badge variant="outline" className="h-5 text-[10px] font-normal" title={fullDate(t.expiresAt)}>expires {ago(t.expiresAt)}</Badge>}</div>
                  <OrgLines token={t} />
                  {t.permissions ? <PermissionBadges perms={t.permissions} testId="personal-token-permissions" /> : <div className="text-xs text-muted-foreground">Same permissions as you</div>}
                  {limitText(t) && <div className="text-xs [overflow-wrap:anywhere]" data-testid="personal-token-limit">{limitText(t)}</div>}
                  {datasetSummary(t, data) && <div className="text-xs text-muted-foreground">{datasetSummary(t, data)}</div>}
                  <div className="text-xs text-muted-foreground">{t.policySummary} · <TimeAgo date={t.lastUsedAt} prefix="used " fallback="never used" /></div>
                  <ClientLine client={t.lastUsedClient} className="flex" />
                </div>
                <div className="flex shrink-0 gap-2">
                  <Button size="sm" variant="outline" onClick={() => onEdit(t)}><Pencil />Edit</Button>
                  <Button size="icon-sm" variant="ghost" onClick={() => revoke(t)} aria-label={`Revoke ${t.label}`} title="Revoke"><Trash2 /></Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {limiting && <AppLimitDialog grant={limiting} onClose={() => setLimiting(null)} />}
      {/* TES-597: account recovery ends every connection here. */}
      <p className="text-xs text-muted-foreground" data-testid="agent-access-recovery">
        Changing your password, a password reset and <Link to="/account/sessions" className="underline underline-offset-2 hover:text-foreground">Sign out everywhere</Link> revoke every connected app and agent token here. You get an email for each new one.
      </p>
    </div>
  )
}

/** TES-583: a limit of its own on a connected app, also on one connected to a single project. */
function AppLimitDialog({ grant, onClose }: { grant: UserGrant; onClose: () => void }) {
  const qc = useQueryClient()
  const [limit, setLimit] = useState<WriteLimit>(limitOf(grant.writeScope))
  const submit = async (confirm: StepUpRun) => {
    const r = await confirm({ action: 'agent-access', title: 'Remove the limit of this app?', confirmLabel: 'Remove the limit', description: 'Without the limit it can administer again, as you, so confirm that it is you.' },
      async (proof) => { await agentAccessApi.limitApp(grant.id, limit.scope, proof); return true })
    if (!r) return
    toast.success(limit.scope ? 'Limit saved' : 'No limit on changes'); qc.invalidateQueries({ queryKey: accessKeys.all })
    return true
  }
  return (
    <TokenDialog title={`Limit “${grant.client.name}”`} description="It applies to what the app does from now on. The app stays connected." action="Save" stickyFooter valid={!limit.problem} submit={submit} onClose={onClose}>
      <WriteScopeEditor organization subject="app" value={limit} onChange={setLimit} permissions={[]} idPrefix="app-limit" />
    </TokenDialog>
  )
}

/** WS-G (TES-206): "Datasets: Site A: staging; others: production" for the token list ('' without a dataset limit). */
function datasetSummary(t: PersonalToken, data: AgentAccess): string {
  const name = (pid: string) => data.projects.find((p) => p.id === pid)?.name ?? pid
  const per = Object.entries(t.projectDatasets ?? {}).map(([pid, ds]) => `${name(pid)}: ${ds.join(', ')}`)
  if (!per.length) return t.datasets ? `Datasets: ${t.datasets.join(', ')}` : ''
  return `Datasets: ${per.join('; ')}${t.datasets ? `; others: ${t.datasets.join(', ')}` : ''}`
}

/** A token's reach as the picker's value (parts an organization revoked stay out). */
function reachOf(t: PersonalToken | null): Reach {
  if (!t || t.scope !== 'organizations') return reachAll()
  return { all: false, orgs: Object.fromEntries(t.organizations.filter((o) => o.status !== 'revoked').map((o) => [o.id, o.projects])) }
}

function PersonalTokenDialog({ data, state, onClose }: { data: AgentAccess; state: { mode: 'create'; samePerms?: boolean } | { mode: 'edit'; token: PersonalToken }; onClose: () => void }) {
  const qc = useQueryClient()
  const groups = useQuery({ queryKey: accessKeys.groups, queryFn: agentAccessApi.groups, staleTime: 5 * 60_000 }) // TES-791: the policy in words
  const cur = state.mode === 'edit' ? state.token : null
  const oauth = cur?.kind === 'oauth'
  const chosen = cur && (cur.granted !== undefined ? cur.granted : cur.permissions) // TES-583: what a limit takes away stays chosen
  const [label, setLabel] = useState(cur?.label ?? 'Claude Code')
  const [reach, setReach] = useState<Reach>(() => reachOf(cur))
  const [samePerms, setSamePerms] = useState(cur ? !chosen : state.mode === 'create' && !!state.samePerms)
  const [perms, setPerms] = useState<string[]>(chosen ?? DRAFTS)
  const [limit, setLimit] = useState<WriteLimit>(cur ? limitOf(cur.writeScope) : NO_LIMIT) // TES-583
  const writes = samePerms || perms.some((x) => x === 'content:write' || x === 'content:publish')
  const [expiry, setExpiry] = useState('90')
  const [policy, setPolicy] = useState<AgentPolicy | null>(cur?.policy ?? null)
  // WS-S (TES-217 R-01), C15: private content is read only with types.read null (everything the user reads). The
  // credential spans projects with different schemas, so the Studio offers this one switch; a per-type scope set through
  // the API is kept unless the switch changes.
  const wasPrivate = cur ? cur.types.read === null : false
  const [readPrivate, setReadPrivate] = useState(wasPrivate)
  // WS-G (TES-206): datasets per project. A project with every dataset ticked is not limited (and neither are new projects).
  const [limitDs, setLimitDs] = useState(!!cur?.projectDatasets || !!cur?.datasets)
  const [dsByProject, setDsByProject] = useState<Record<string, string[]>>(() => Object.fromEntries(data.projects.map((p) => {
    const all = p.datasets ?? []
    const chosen = cur?.projectDatasets?.[p.id] ?? (cur?.datasets ? all.filter((d) => cur.datasets!.includes(d)) : all)
    return [p.id, chosen]
  })))
  const scoped = reachProjects(reach, data.projects).filter((p) => !p.archived)
  const dsValid = !limitDs || scoped.every((p) => (dsByProject[p.id] ?? []).length > 0)
  const datasetBody = () => {
    if (!limitDs) return null
    const map = Object.fromEntries(scoped.filter((p) => (dsByProject[p.id] ?? []).length < (p.datasets ?? []).length).map((p) => [p.id, dsByProject[p.id]]))
    return Object.keys(map).length ? map : null
  }
  const valid = !!label.trim() && reachValid(reach) && (samePerms || !!perms.length) && dsValid && !(!oauth && writes && limitProblem(limit, samePerms ? [] : perms))
  const submit = async (confirm: StepUpRun): Promise<PersonalTokenCreated | null | undefined> => {
    const body = { label: label.trim(), organizations: reachInput(reach), permissions: samePerms ? null : [...new Set(['content:read', ...perms])], datasets: datasetBody(), writeScope: writes ? limit.scope : null, ...(!cur || readPrivate !== wasPrivate ? { types: readPrivate ? { read: null } : { read: ['*'] } } : {}), policy: policy ?? undefined }
    const ask = { action: 'agent-access' as const, title: cur ? 'Save this instance-wide agent access?' : 'Create this instance-wide agent token?', confirmLabel: cur ? 'Save' : 'Create token',
      description: 'It acts as you, an instance admin, on every project of this server. Every instance admin gets an email notice of a new one.' }
    const r = cur
      ? await confirm(ask, async (proof) => { await agentAccessApi.update(cur.id, { ...(oauth ? { policy: policy ?? undefined } : body), ...proof }); return null })
      : await confirm(ask, (proof) => agentAccessApi.create({ ...body, expiresInDays: expiry === 'never' ? null : Number(expiry), ...proof }))
    if (r === undefined) return
    if (cur) toast.success('Connection saved')
    qc.invalidateQueries({ queryKey: accessKeys.all })
    return r
  }
  return (
    <TokenDialog title={cur ? (oauth ? `Policy for ${cur.oauth?.client ?? cur.label}` : `Edit “${cur.label}”`) : 'New agent token'}
      description="The agent never gets more than you have: in each project it uses your role, narrowed by what you choose here."
      action={cur ? 'Save' : 'Create token'} stickyFooter valid={valid} submit={submit} onClose={onClose}
      created={cur ? undefined : (r) => r && (
        <TokenCreatedView title="Agent token created" description={label} note="It works only on the MCP endpoint and acts as you."
          secret={r.secret} connect={{ url: mcpUrl(), name: 'separe' }} onDone={onClose} />
      )}>
      {!oauth && (
        <>
          <div className="space-y-2"><Label htmlFor="pat-label">Name</Label><Input id="pat-label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} placeholder="Claude Code (laptop)" /></div>
          <ReachChooser idPrefix="pat" organizations={data.organizations} projects={data.projects} value={reach} onChange={setReach}
            allHint={data.instanceScope ? 'Every project on this server, including later ones, and the instance tools (with admin).' : undefined} />
          <fieldset className="min-w-0" data-testid="pat-permissions">
            <legend className="mb-2.5 text-sm font-semibold">Permissions</legend>
            <p className="-mt-1 mb-2.5 text-sm text-muted-foreground">Recommended: drafts only. The agent writes drafts, and a person reviews and publishes them.</p>
            <div className="overflow-hidden rounded-lg border">
              <RadioGroup value={samePerms ? 'same' : 'custom'} onValueChange={(v) => setSamePerms(v === 'same')} className="gap-0 divide-y">
                <ChoiceOption id="pat-perms-custom" value="custom" title="At most these" hint="The agent never gets more than you have in a project." />
                <ChoiceOption id="pat-perms-same" value="same" title="Same as my role in each project" />
              </RadioGroup>
            </div>
            {!samePerms && (
              <div className="mt-2.5">
                <PermissionList idPrefix="pat" perms={PERMISSION_IDS} checked={perms} onToggle={(perm, on) => setPerms((x) => (on ? [...new Set([...x, perm])] : x.filter((y) => y !== perm)))} />
              </div>
            )}
          </fieldset>
          <fieldset className="min-w-0" data-testid="pat-datasets">
            <legend className="mb-2.5 text-sm font-semibold">Datasets</legend>
            <div className="overflow-hidden rounded-lg border">
            <RadioGroup value={limitDs ? 'some' : 'all'} onValueChange={(v) => setLimitDs(v === 'some')} className="gap-0 divide-y">
              <ChoiceOption id="pat-datasets-all" value="all" title="Every dataset my role can use" />
              <ChoiceOption id="pat-datasets-some" value="some" title="Choose datasets per project" />
            </RadioGroup>
            {limitDs && (
              <div className="space-y-3 border-t bg-muted/20 px-3.5 py-3">
                {!scoped.length && <p className="text-sm text-muted-foreground">Pick at least one project first.</p>}
                {scoped.map((p) => {
                  const chosen = dsByProject[p.id] ?? []
                  return (
                    <div key={p.id} role="group" aria-labelledby={`pat-ds-${p.id}`} className="space-y-1.5">
                      <div id={`pat-ds-${p.id}`} className="flex min-w-0 items-baseline gap-2 text-sm"><span className="truncate font-medium">{p.name}</span><span className="font-mono text-xs text-muted-foreground">{p.id}</span>
                        {!chosen.length && <span className="ml-auto text-xs text-destructive">Pick at least one</span>}</div>
                      <div className="flex flex-wrap gap-x-4 gap-y-2">
                        {(p.datasets ?? []).map((d) => (
                          <label key={d} className="flex items-center gap-2 text-sm">
                            <Checkbox checked={chosen.includes(d)} aria-label={`${p.name}: ${d}`}
                              onCheckedChange={(v) => setDsByProject((x) => ({ ...x, [p.id]: v === true ? [...new Set([...(x[p.id] ?? []), d])] : (x[p.id] ?? []).filter((y) => y !== d) }))} />
                            <span className="font-mono text-xs">{d}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )
                })}
                <p className="text-sm text-muted-foreground">A project with every dataset ticked is not limited{reach.all ? ', and neither are projects you join later' : ''}.</p>
              </div>
            )}
            </div>
          </fieldset>
          {writes && <WriteScopeEditor organization subject="personal" value={limit} onChange={setLimit} permissions={samePerms ? [] : perms} idPrefix="pat-limit" />}
          <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
            <Label htmlFor="pat-private" className="flex-col items-start gap-0.5">
              <span>Read private data</span>
              <span className="leading-normal font-normal text-muted-foreground">Form submissions, other private types (personal data) and private media files, where your role can read them. Off: the agent never sees them.</span>
            </Label>
            <Switch id="pat-private" checked={readPrivate} onCheckedChange={setReadPrivate} />
          </div>
          {!cur && (
            <div className="space-y-2">
              <Label htmlFor="pat-exp">Expires</Label>
              <Select value={expiry} onValueChange={setExpiry}>
                <SelectTrigger id="pat-exp" className="w-48"><SelectValue /></SelectTrigger>
                <SelectContent>{[['30', 'In 30 days'], ['90', 'In 90 days'], ['365', 'In a year'], ['never', 'Never']].map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
        </>
      )}
      <div className="space-y-3 border-t pt-5">
        <div><div className="text-sm font-medium">Agent policy</div><p className="text-sm text-muted-foreground" data-testid="pat-policy-summary">{describePolicy(policy, groups.data?.groups)}</p></div>
        <PolicyEditor value={policy} onChange={setPolicy} idPrefix={cur ? `pat-${cur.id}` : 'pat-new'} />
      </div>
    </TokenDialog>
  )
}

/** For the Overview: how many agent connections the account has. */
export function useAgentConnectionCount() {
  const q = useQuery({ queryKey: accessKeys.all, queryFn: agentAccessApi.get })
  return q.data ? q.data.grants.length + q.data.tokens.filter((t) => t.kind === 'pat').length : null
}
