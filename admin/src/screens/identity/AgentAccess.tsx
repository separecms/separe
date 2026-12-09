// WS-O (TES-201, TES-203): Account › Connections. TES-446: the place for your account-wide agent connections. One
// connection per Separe server (OAuth from `npx separe mcp configure`, or a personal agent token) reaches every
// organization and project you choose, as you; each organization's administrators can revoke it there.
// /account/connections?agent-token=new opens the create dialog (&role=same preselects "Same as my role": the new-project
// screen links here, an instance admin's token with it lets an agent call create_project).
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Building2, KeyRound, Link2, Loader2, Pencil, Plus, ShieldCheck, Trash2, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { agentAccessApi, accessKeys, describePolicy, type AgentAccess, type AgentPolicy, type CredentialOrg, type PersonalToken, type UserGrant } from '@/lib/agent'
import { ago, fullDate } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CodeBlock, EmptyState, ErrorState, SecretOnce } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { PolicyEditor } from '@/components/agent/PolicyEditor'
import { ConnectAgentSteps } from '@/components/agent/ConnectAgentDialog' // TES-517 (B13)
import { ReachPicker, reachAll, reachInput, reachProjects, reachValid, type Reach } from '@/components/agent/ReachPicker'
import { Section } from './Shell'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'
import { useStepUpRetry } from '@/components/identity/StepUp' // TES-596 (review)
import { ClientLine } from '@/components/client-details/ClientSummary' // TES-700

const PERMS: [string, string][] = [
  ['content:read', 'Read content, drafts, schema'],
  ['content:write', 'Write drafts'],
  ['content:publish', 'Publish, unpublish, delete'],
  ['assets:write', 'Upload and edit media'],
  ['schema:write', 'Change the content model'],
  ['analytics:read', 'Read analytics'], // WS-N
  ['activity:read', 'Read the activity log'], // 0.34 (TES-365)
  ['discussions:read', 'Read discussions'], // TES-585
  ['discussions:write', 'Post in discussions'], // TES-585
  ['preview:share', 'Share preview links'], // TES-561
  ['firewall:write', 'Change the firewall'], // TES-257
  ['automations:read', 'Read automations and runs'], // TES-281
  ['automations:write', 'Build and enable automations'], // TES-281
  ['automations:run', 'Run, retry and cancel automations'], // TES-281
  ['email:read', 'Read the email log and settings'], // WS-N
  ['email:manage', 'Change email settings, send tests, resend'], // WS-N
  ['files:manage', 'Manage files outside the media library'], // TES-587
  ['dictionary:register', 'Add missing UI strings to the dictionary'], // WS-I 0.15
  ['admin', 'Manage projects: settings, members, tokens, webhooks, backups'],
]
const PERM_LABEL = new Map(PERMS)
/** Permissions that change what is live or how the project is run: shown in amber. */
const STRONG = new Set(['content:publish', 'schema:write', 'firewall:write', 'automations:write', 'email:manage', 'files:manage', 'admin'])
/** Plain names of the common "ask first" entries of an agent policy (src/mcp/policy.ts); others show as they are. */
const ASKS: Record<string, string> = { writes: 'anything', publish: 'what is published', 'content.publish': 'what is published', admin: 'project administration', 'admin.members': 'members', 'admin.tokens': 'tokens',
  instance: 'the server and its users', organizations: 'organizations and new projects', schema: 'the content model', 'ops.copy': 'copies to another server', 'ops.backups': 'backups' }
const hostOf = (url: string) => { try { return new URL(url).host } catch { return null } }
/** TES-446: the default for new tokens, like the consent screen: read and drafts (the contributor set). */
const DRAFTS = ['content:read', 'content:write', 'assets:write']

/** The account's agent connections: how to connect, connected apps (OAuth) and personal agent tokens. */
export function AgentAccessSection() {
  const q = useQuery({ queryKey: accessKeys.all, queryFn: agentAccessApi.get })
  const [dialog, setDialog] = useState<{ mode: 'create'; samePerms?: boolean } | { mode: 'edit'; token: PersonalToken } | null>(null)
  const [params, setParams] = useSearchParams()
  useEffect(() => {
    if (params.get('agent-token') !== 'new') return
    setDialog({ mode: 'create', samePerms: params.get('role') === 'same' })
    setParams((p) => { p.delete('agent-token'); p.delete('role'); return p }, { replace: true })
  }, [params])
  return (
    <div className="space-y-6" id="agent-access">
      <ConnectCard />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !q.data ? <div className="space-y-2" aria-busy="true" aria-label="Loading agent access"><Skeleton className="h-24 rounded-xl" /><Skeleton className="h-24 rounded-xl" /></div>
        : <AccessLists data={q.data} onEdit={(token) => setDialog({ mode: 'edit', token })} onCreate={() => setDialog({ mode: 'create' })} />}
      {dialog && q.data && <TokenDialog data={q.data} state={dialog} onClose={() => setDialog(null)} />}
    </div>
  )
}

/** TES-446: the primary path: one account connection per server (OAuth, no secret to copy). */
function ConnectCard() {
  return (
    <Section title="Connect an agent" description="One connection reaches every project you choose, in all your organizations. Your agent signs in with your account; you choose projects and permissions on the consent screen.">
      <div data-testid="account-connect"><ConnectAgentSteps /></div>
    </Section>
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

function AccessLists({ data, onEdit, onCreate }: { data: AgentAccess; onEdit: (t: PersonalToken) => void; onCreate: () => void }) {
  const qc = useQueryClient()
  const pats = data.tokens.filter((t) => t.kind === 'pat')
  const byPersonal = new Map(data.tokens.filter((t) => t.kind === 'oauth').map((t) => [t.id, t]))
  const refresh = () => qc.invalidateQueries({ queryKey: accessKeys.all })
  const revoke = async (t: PersonalToken) => {
    if (!(await confirmDialog({ title: `Revoke “${t.label}”?`, description: 'Agents using this token stop working immediately, in every organization.', confirmLabel: 'Revoke token', destructive: true }))) return
    try { await agentAccessApi.revoke(t.id); toast.success('Token revoked'); refresh() } catch (e) { toastError(e) }
  }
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
          <EmptyState icon={Link2} variant="card" title="No connected apps">Run the command above, or add the MCP URL as a connector. The app appears here after you allow it.</EmptyState>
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
                      <Button size="sm" variant="outline" onClick={() => disconnect(g.id, g.client.name)}><Unplug />Disconnect</Button>
                    </div>
                  </div>
                  <dl className="grid gap-x-6 gap-y-3 p-3 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
                    <dt className="text-muted-foreground">Reaches</dt>
                    <dd className="min-w-0" data-testid="connected-app-reach">{grantScope(g, backing)}</dd>
                    <dt className="text-muted-foreground">May</dt>
                    <dd className="min-w-0">
                      <ul className="flex flex-wrap gap-1.5" data-testid="connected-app-permissions">
                        {g.permissions.map((perm) => (
                          <li key={perm}><Badge variant={STRONG.has(perm) ? 'outline' : 'secondary'} className={cn('h-auto min-h-5 py-0.5 text-[11px] font-normal whitespace-normal', STRONG.has(perm) && 'border-amber-500/50 text-amber-700 dark:text-amber-400')} title={perm}>{PERM_LABEL.get(perm) ?? perm}</Badge></li>
                        ))}
                      </ul>
                      <p className="mt-1.5 text-xs text-muted-foreground">Never more than your own role in each project.</p>
                    </dd>
                    <dt className="text-muted-foreground">Asks you first</dt>
                    <dd className="min-w-0 text-sm" data-testid="connected-app-approvals">{asks && backing
                      ? <>Before changes to {backing.policy.requireApproval.map((e) => ASKS[e] ?? e).join(', ')}. <span className="text-muted-foreground">Those calls wait until you or another administrator approves them: in the project's Tasks, or in the Approvals of the organization or of Server admin when no project is involved.</span></>
                      : <span className="text-muted-foreground">Nothing: it does what the permissions above allow.</span>}</dd>
                  </dl>
                </li>
              )
            })}
          </ul>
        )}
      </Section>
      <Section title="Personal agent tokens" description="A secret for agents that cannot sign in with OAuth. It acts as you, like a connected app. For CI and shared bots use a project token instead (project Settings › API › Tokens, the kind “Agent or robot”)."
        actions={<Button size="sm" variant="outline" onClick={onCreate}><Plus />New agent token</Button>}>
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
                  <div className="text-xs text-muted-foreground">{t.permissions ? t.permissions.join(', ') : 'same permissions as you'}{datasetSummary(t, data)}</div>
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
      {/* TES-597: account recovery ends every connection here. */}
      <p className="text-xs text-muted-foreground" data-testid="agent-access-recovery">
        Changing your password, a password reset and <Link to="/account/sessions" className="underline underline-offset-2 hover:text-foreground">Sign out everywhere</Link> revoke every connected app and agent token here. You get an email for each new one.
      </p>
    </div>
  )
}

/** WS-G (TES-206): " · datasets: Site A: staging; others: production" for the token list. */
function datasetSummary(t: PersonalToken, data: AgentAccess): string {
  const name = (pid: string) => data.projects.find((p) => p.id === pid)?.name ?? pid
  const per = Object.entries(t.projectDatasets ?? {}).map(([pid, ds]) => `${name(pid)}: ${ds.join(', ')}`)
  if (!per.length) return t.datasets ? ` · datasets: ${t.datasets.join(', ')}` : ''
  return ` · datasets: ${per.join('; ')}${t.datasets ? `; others: ${t.datasets.join(', ')}` : ''}`
}

/** A token's reach as the picker's value (parts an organization revoked stay out). */
function reachOf(t: PersonalToken | null): Reach {
  if (!t || t.scope !== 'organizations') return reachAll()
  return { all: false, orgs: Object.fromEntries(t.organizations.filter((o) => o.status !== 'revoked').map((o) => [o.id, o.projects])) }
}

function TokenDialog({ data, state, onClose }: { data: AgentAccess; state: { mode: 'create'; samePerms?: boolean } | { mode: 'edit'; token: PersonalToken }; onClose: () => void }) {
  const qc = useQueryClient()
  const cur = state.mode === 'edit' ? state.token : null
  const oauth = cur?.kind === 'oauth'
  const [label, setLabel] = useState(cur?.label ?? 'Claude Code')
  const [reach, setReach] = useState<Reach>(() => reachOf(cur))
  const [samePerms, setSamePerms] = useState(cur ? !cur.permissions : state.mode === 'create' && !!state.samePerms)
  const [perms, setPerms] = useState<string[]>(cur?.permissions ?? DRAFTS)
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
  const [busy, setBusy] = useState(false)
  const stepUp = useStepUpRetry() // TES-596 (review): an instance-wide credential asks "Confirm it's you"
  const [created, setCreated] = useState<{ secret: string; claudeCode?: string } | null>(null)
  const valid = label.trim() && reachValid(reach) && (samePerms || perms.length) && dsValid
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!valid) return
    setBusy(true)
    try {
      const body = { label: label.trim(), organizations: reachInput(reach), permissions: samePerms ? null : [...new Set(['content:read', ...perms])], datasets: datasetBody(), ...(!cur || readPrivate !== wasPrivate ? { types: readPrivate ? { read: null } : { read: ['*'] } } : {}), policy: policy ?? undefined }
      const ask = { action: 'agent-access' as const, title: cur ? 'Save this instance-wide agent access?' : 'Create this instance-wide agent token?', confirmLabel: cur ? 'Save' : 'Create token',
        description: 'It acts as you, an instance admin, on every project of this server. Every instance admin gets an email notice of a new one.' }
      if (cur) {
        const r = await stepUp.run(ask, (proof) => agentAccessApi.update(cur.id, { ...(oauth ? { policy: policy ?? undefined } : body), ...proof }))
        if (!r) return
        toast.success('Connection saved'); onClose()
      } else {
        const r = await stepUp.run(ask, (proof) => agentAccessApi.create({ ...body, expiresInDays: expiry === 'never' ? null : Number(expiry), ...proof }))
        if (!r) return
        setCreated({ secret: r.secret, claudeCode: r.mcp.claudeCode })
      }
      qc.invalidateQueries({ queryKey: accessKeys.all })
    } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  return (
    <>
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl [&>*]:min-w-0">
        {created ? (
          <div className="space-y-5">
            <DialogHeader><DialogTitle>Agent token created</DialogTitle><DialogDescription>{label}</DialogDescription></DialogHeader>
            <SecretOnce description="It will not be shown again. It works only on the MCP endpoint and acts as you." />
            <CodeBlock label="Secret" code={created.secret} />
            {created.claudeCode && <CodeBlock label="Claude Code" lang="bash" code={created.claudeCode} />}
            <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
          </div>
        ) : (
          <form className="space-y-6" onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>{cur ? (oauth ? `Policy for ${cur.oauth?.client ?? cur.label}` : `Edit “${cur.label}”`) : 'New agent token'}</DialogTitle>
              <DialogDescription>The agent never gets more than you have: in each project it uses your role, narrowed by what you choose here.</DialogDescription>
            </DialogHeader>
            {!oauth && (
              <>
                <div className="space-y-2"><Label htmlFor="pat-label">Name</Label><Input id="pat-label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} placeholder="Claude Code (laptop)" /></div>
                <ReachPicker organizations={data.organizations} projects={data.projects} value={reach} onChange={setReach} idPrefix="pat"
                  allHint={data.instanceScope ? 'Every project on this server, including later ones, and the instance tools (with admin).' : undefined} />
                <fieldset className="space-y-2">
                  <legend className="mb-1 text-sm font-medium">Permissions</legend>
                  <RadioGroup value={samePerms ? 'same' : 'custom'} onValueChange={(v) => setSamePerms(v === 'same')} className="gap-2">
                    <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="custom" />At most these</label>
                    <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="same" />Same as my role in each project</label>
                  </RadioGroup>
                  {!samePerms && (
                    <div className="grid gap-2 rounded-lg border p-3 sm:grid-cols-2">
                      {PERMS.map(([perm, desc]) => (
                        <label key={perm} className="flex items-start gap-2 text-sm">
                          <Checkbox className="mt-0.5" disabled={perm === 'content:read'} checked={perm === 'content:read' || perms.includes(perm)} onCheckedChange={(v) => setPerms((x) => (v === true ? [...x, perm] : x.filter((y) => y !== perm)))} />
                          <span><span className="block font-mono text-xs">{perm}</span><span className="block text-xs text-muted-foreground">{desc}</span></span>
                        </label>
                      ))}
                      <p className="text-xs text-muted-foreground sm:col-span-2">Recommended: read and drafts. People review and publish.</p>
                    </div>
                  )}
                </fieldset>
                <fieldset className="space-y-2" data-testid="pat-datasets">
                  <legend className="mb-1 text-sm font-medium">Datasets</legend>
                  <RadioGroup value={limitDs ? 'some' : 'all'} onValueChange={(v) => setLimitDs(v === 'some')} className="gap-2">
                    <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="all" />Every dataset my role can use</label>
                    <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="some" />Choose datasets per project</label>
                  </RadioGroup>
                  {limitDs && (
                    <div className="space-y-3 rounded-lg border p-3">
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
                      <p className="text-xs text-muted-foreground">A project with every dataset ticked is not limited{reach.all ? ', and neither are projects you join later' : ''}.</p>
                    </div>
                  )}
                </fieldset>
                <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
                  <Label htmlFor="pat-private" className="flex-col items-start gap-0.5">
                    <span>Read private data</span>
                    <span className="font-normal text-muted-foreground">Form submissions and other private types (personal data), where your role can read them. Off: the agent never sees them.</span>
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
              <div><div className="text-sm font-medium">Agent policy</div><p className="text-sm text-muted-foreground">{describePolicy(policy)}</p></div>
              <PolicyEditor value={policy} onChange={setPolicy} idPrefix={cur ? `pat-${cur.id}` : 'pat-new'} />
            </div>
            <DialogFooter className="sticky -bottom-6 -mx-6 -mb-6 border-t bg-popover px-6 py-4">
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <Button disabled={!valid || busy}>{busy && <Loader2 className="animate-spin" />}{cur ? 'Save' : 'Create token'}</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
    {stepUp.dialog}
    </>
  )
}

/** For the Overview: how many agent connections the account has. */
export function useAgentConnectionCount() {
  const q = useQuery({ queryKey: accessKeys.all, queryFn: agentAccessApi.get })
  return q.data ? q.data.grants.length + q.data.tokens.filter((t) => t.kind === 'pat').length : null
}
