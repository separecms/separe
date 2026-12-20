import { useEffect, useState } from 'react'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ExternalLink, KeyRound, Loader2, Plus, Sparkles, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { typeLabel as schemaTypeLabel } from '@/lib/schema'
import { permissionDescription, permissionLabel } from '@/lib/identity'
import type { Token, TokenCreated, TokenRole } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { RadioGroup } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CodeBlock, EmptyState } from '@/components/app/common'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { confirmDialog } from '@/components/app/confirm'
import { ReadOnlyNotice, SettingsHeader } from './shared'
import { toastError } from '@/lib/toast'
import { useStepUpRetry } from '@/components/identity/StepUp' // TES-596 (review)
import { OriginLine } from '@/components/agent/OriginLine' // WS-G (TES-208)
import { WriteOnlyTypes } from '@/components/forms/WriteOnlyTokenFields' // WS-I
import { TypeScopeEditor, allTypes, describeTypes } from '@/components/access/TypeScopeEditor' // C15
import type { TypeScope } from '@/lib/types'
import { TimeAgo } from '@/components/app/TimeAgo'
import { OptionCard, TokenCreatedView, TokenName } from '@/components/access/TokenParts'
import { ApiAddress } from './ApiAddress' // TES-417
import { agentApi } from '@/lib/agent' // WS-D
import { useAgentList } from '@/lib/ai-agents' // TES-551 (M3): tokens that act as an agent
import { AgentLinkField } from '@/components/agent/AgentLinkField' // TES-551: link a token to an agent
import { ClientLine } from '@/components/client-details/ClientSummary' // TES-700

export const PERMISSIONS: [string, string][] = [
  ['content:read', 'Read any perspective, history, the schema and validation issues. The content, asset and schema permissions include it; analytics, email, automations and the other module permissions do not'], // TES-816
  ['content:write', 'Write drafts (create, edit, discard, restore)'],
  ['content:publish', 'Publish, unpublish and delete documents'],
  ['content:private-fields', 'Read and write private fields (internal notes, budgets) and form submissions: never give it to a website token'], // TES-858, TES-865
  ['assets:write', 'Upload and edit assets'],
  ['schema:write', 'Change the schema'],
  ['analytics:read', 'Read analytics: traffic, latency, queries, request log'], // WS-N
  ['activity:read', 'Read the activity log: who did what, when and how'], // 0.34 (TES-365)
  ['discussions:read', 'Read the project\'s discussions (a token without a person also needs discussions:write)'], // TES-585
  ['discussions:write', 'Start discussions and reply in them, edit its own posts, react'], // TES-585
  ['preview:share', 'Share preview links: a draft or a release as a read-only page for someone without an account (the preview links module)'], // TES-561
  ['ai:use', 'Use the project\'s AI (AI actions over the API or MCP, translation, plugins) while an instance admin allows the project to use the server\'s models; spend counts against its budget'], // 0.37 (TES-372)
  ['firewall:write', 'Change the firewall: mode, rules, presets, bans'], // TES-257
  ['automations:read', 'Read automations, their versions and run history'], // TES-281
  ['automations:write', 'Build, save, enable and disable automations; manage automation secrets'], // TES-281
  ['automations:run', 'Run automations by hand, retry and cancel runs'], // TES-281
  ['email:read', 'Read the email log, email settings (never credentials) and suppressions'], // WS-N
  ['email:manage', 'Change email settings, send test emails, resend emails and manage suppressions'], // WS-N
  ['files:manage', 'Manage files outside the media library (comment attachments, form uploads): list, download, delete, copy to the library'], // TES-587
  ['dictionary:register', 'Only add missing UI strings to the dictionary (for a website in development); reads nothing'], // WS-I 0.15
  ['admin', 'Settings, datasets, members, tokens, webhooks'],
]
const POWERFUL = new Set(['content:publish', 'schema:write', 'firewall:write', 'automations:write', 'email:manage', 'files:manage', 'admin'])

export function TokensSettings() {
  const p = useProject()
  const qc = useQueryClient()
  // TES-364: server paging; page, page size and sort in the URL.
  const t = useTableState({ defaultSort: 'created' })
  const q = useQuery({ queryKey: ['tokens', p.pid, 'page', t.query], placeholderData: (prev) => prev, enabled: p.can('admin'),
    queryFn: () => p.papi.send<{ tokens: Token[]; total: number }>('/tokens', { method: 'GET', query: t.query }) })
  const [open, setOpen] = useState(false)
  const [startKind, setStartKind] = useState<Kind>('api')
  const ro = !p.can('admin')
  // TES-517 (B13): ?new=agent (Connect an agent, the Connections tab) opens the dialog with that kind chosen.
  const [params, setParams] = useSearchParams()
  useEffect(() => {
    const k = params.get('new')
    if (!k) return
    if (!ro) { setStartKind(KINDS.some((x) => x.kind === k) ? k as Kind : 'api'); setOpen(true) }
    setParams((x) => { x.delete('new'); return x }, { replace: true })
  }, [params, ro])
  const openNew = () => { setStartKind('api'); setOpen(true) }
  const agents = useAgentList(p.pid, !!q.data?.tokens.some((x) => x.actsAsAgentId))
  const agentNames = new Map((agents.data?.agents ?? []).map((a) => [a.id, a.name]))
  const typeLabel = (type: string) => schemaTypeLabel(p.schema, type)
  const revoke = async (t: Token) => {
    if (!(await confirmDialog({ title: `Revoke “${t.label}”?`, description: 'Apps and agents using this token stop working immediately.', confirmLabel: 'Revoke token', destructive: true }))) return
    try { await p.papi.send(`/tokens/${t.id}`, { method: 'DELETE' }); toast.success('Token revoked'); qc.invalidateQueries({ queryKey: ['tokens', p.pid] }) } catch (e) { toastError(e) }
  }
  return (
    <div className="space-y-6">
      <SettingsHeader title="API tokens" description="Bearer tokens for websites, scripts, robots and forms. You choose what a token is for when you create it. Secrets are shown once, at creation." actions={!ro && <Button onClick={openNew}><Plus />New token</Button>} />
      <ReadOnlyNotice />
      <ApiAddress />
      {!ro && (
        <DataTable label="API tokens" columns={tokenColumns(revoke, agentNames, typeLabel)} rows={q.data?.tokens} total={q.data?.total} rowKey={(x) => x.id} state={t} itemLabel="tokens" maxHeight={null}
          loading={q.isLoading} fetching={q.isFetching && !q.isLoading} error={q.error} onRetry={() => q.refetch()} rowProps={() => ({ 'data-testid': 'token-row' })}
          empty={<EmptyState icon={KeyRound} title="No tokens yet" action={<Button onClick={openNew}><Plus />Create a token</Button>}>Create a read token for your website, or a token for a robot or a form.</EmptyState>} />
      )}
      <NewTokenDialog key={startKind} startKind={startKind} open={open} onOpenChange={setOpen} onCreated={() => qc.invalidateQueries({ queryKey: ['tokens', p.pid] })} />
    </div>
  )
}

function tokenColumns(revoke: (t: Token) => void, agentNames: Map<string, string> = new Map(), typeLabel: (type: string) => string = (t) => t): Column<Token>[] {
  return [
    { id: 'label', header: 'Token', sortable: true, firstOrder: 'asc', cell: (t) => <TokenName label={t.label} prefix={t.prefix}><OriginLine origin={t.origin ?? null} className="max-w-56" /></TokenName> },
    { id: 'role', header: 'Role', sortable: true, firstOrder: 'asc', cell: (t) => <div className="flex max-w-xs flex-wrap gap-1">{t.role ? <Badge variant={t.role === 'admin' || t.role === 'developer' ? 'outline' : 'secondary'} className={t.role === 'admin' || t.role === 'developer' ? 'border-amber-500/40 text-amber-700 dark:text-amber-400' : ''}>{TOKEN_ROLES.find((r) => r.role === t.role)?.title ?? t.role}</Badge> : null}{t.actsAsAgentId ? <Badge variant="outline" className="font-normal" title="It works as this custom agent: the agent's role, tools, approvals and switch apply (PATCH …/tokens/<id> { agentId })" data-testid="token-agent">acts as {agentNames.get(t.actsAsAgentId) ?? (agentNames.size ? 'a deleted agent' : 'an agent')}</Badge> : null}{t.permissions.includes('content:create') && t.types?.write?.length ? <Badge variant="outline" className="h-auto max-w-full rounded-md text-[11px] font-normal break-words whitespace-normal">Creates: {t.types.write.map(typeLabel).join(', ')}</Badge> : null}{!t.role && t.permissions.map((x) => <Badge key={x} variant={POWERFUL.has(x) ? 'outline' : 'secondary'} title={permissionDescription(x) ?? x} className={POWERFUL.has(x) ? 'border-amber-500/40 text-[11px] font-normal text-amber-700 dark:text-amber-400' : 'text-[11px] font-normal'}>{permissionLabel(x)}</Badge>)}</div> },
    { id: 'types', header: 'Document types', showFrom: 'lg', className: 'max-w-56 text-xs text-muted-foreground', cell: (t) => (t.permissions.includes('admin') ? 'Every type' : t.permissions.includes('content:create') ? 'Creates only' : describeTypes(t.types, true, typeLabel)) },
    { id: 'datasets', header: 'Datasets', showFrom: 'md', cell: (t) => (t.datasets?.length ? t.datasets.join(', ') : <span className="text-muted-foreground">All</span>) },
    // TES-700: the client of the last use (the client details module), under the time.
    { id: 'lastUsed', header: 'Last used', sortable: true, showFrom: 'sm', className: 'text-muted-foreground', cell: (t) => <div className="min-w-0 space-y-0.5"><TimeAgo date={t.lastUsedAt} fallback="Never" />{t.lastUsedAt ? <ClientLine client={t.lastUsedClient} className="flex max-w-56" /> : null}</div> },
    { id: 'created', header: 'Created', sortable: true, showFrom: 'lg', className: 'whitespace-nowrap text-muted-foreground', cell: (t) => <TimeAgo date={t.createdAt} /> },
    { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (t) => <Button variant="ghost" size="icon-sm" aria-label={`Revoke ${t.label}`} onClick={() => revoke(t)}><Trash2 /></Button> },
  ]
}

/** 0.17 (WS-C): token roles, like Sanity robot tokens. Mirrors ROLE_PERMISSIONS in src/auth/permissions.ts. */
export const TOKEN_ROLES: { role: TokenRole; title: string; use: string; permissions: string[] }[] = [
  { role: 'viewer', title: 'Viewer', use: 'Reads content: a website, a preview, a script that exports.', permissions: ['content:read', 'discussions:read'] },
  { role: 'contributor', title: 'Contributor', use: 'Writes drafts and uploads assets, never publishes: AI agents, importers.', permissions: ['content:read', 'content:write', 'assets:write', 'discussions:read', 'discussions:write', 'content:private-fields'] },
  { role: 'editor', title: 'Editor', use: 'Also publishes, unpublishes and deletes documents.', permissions: ['content:read', 'content:write', 'content:publish', 'assets:write', 'automations:read', 'automations:run', 'discussions:read', 'discussions:write', 'preview:share', 'content:private-fields'] },
  { role: 'developer', title: 'Developer', use: 'Also changes the schema and the optional modules: CI deploys, build tools.', permissions: PERMISSIONS.map(([x]) => x).filter((x) => !['admin', 'content:create', 'dictionary:register', 'activity:read', 'files:manage', 'ai:use'].includes(x)) },
  { role: 'admin', title: 'Admin', use: 'Everything, including members, tokens, webhooks and settings.', permissions: ['admin'] },
]
/**
 * TES-517 (B13): what the token is for, chosen in the one create dialog. A website or script gets a role; an agent or
 * robot is the contributor role with a rate limit and the MCP config; the two write-only presets are website form
 * submissions and (TES-318) registering missing UI strings.
 */
type Kind = 'api' | 'agent' | 'forms' | 'strings'
const KINDS: { kind: Kind; title: string; use: string }[] = [
  { kind: 'api', title: 'Website or script', use: 'Reads content, or writes it with the role you pick: a website, a preview, an importer, a deploy.' },
  { kind: 'agent', title: 'Agent or robot', use: 'An MCP client that must not depend on a person: CI, a build, a shared bot. Writes drafts and uploads media, never publishes.' },
  { kind: 'forms', title: 'Form submissions (write-only)', use: 'Creates private submissions of the forms you pick. Reads nothing.' },
  { kind: 'strings', title: 'Register strings only (write-only)', use: 'Adds missing UI strings to the dictionary from a website in development. Never changes existing strings, reads nothing.' },
]
/** New agent tokens start with this rate limit (requests per minute); it is edited under Settings › API › Connections. */
const AGENT_RATE_LIMIT = 120

function NewTokenDialog({ open, onOpenChange, onCreated, startKind }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: () => void; startKind: Kind }) {
  const p = useProject()
  const [label, setLabel] = useState('')
  const [kind, setKind] = useState<Kind>(startKind)
  const [role, setRole] = useState<TokenRole>('viewer')
  const [custom, setCustom] = useState(false) // advanced: a custom permission list instead of the role
  const [perms, setPerms] = useState<string[]>(['content:read'])
  const [createTypes, setCreateTypes] = useState<string[]>([])
  const [restrict, setRestrict] = useState(false)
  const [datasets, setDatasets] = useState<string[]>([])
  const [types, setTypes] = useState<TypeScope>(allTypes(true)) // C15: every type, no private content (WS-S, TES-217 R-01)
  const [agentId, setAgentId] = useState<string | null>(null) // TES-551: the custom agent it acts as
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<TokenCreated | null>(null)
  const toggle = (list: string[], v: string, on: boolean) => (on ? [...new Set([...list, v])] : list.filter((x) => x !== v))
  const close = (o: boolean) => { if (!o) { setCreated(null); setLabel(''); setKind(startKind); setRole('viewer'); setCustom(false); setPerms(['content:read']); setRestrict(false); setDatasets([]); setCreateTypes([]); setTypes(allTypes(true)); setAgentId(null) } onOpenChange(o) }
  const pickRole = (r: TokenRole) => { setRole(r); setPerms(TOKEN_ROLES.find((x) => x.role === r)?.permissions ?? []) }
  const pickKind = (k: Kind) => { setKind(k); if (k !== 'api') setCustom(false); if (k === 'forms' || k === 'strings') setAgentId(null) }
  const isAdmin = kind === 'api' && role === 'admin' && !custom
  const roleInfo = TOKEN_ROLES.find((r) => r.role === role)
  const tokenPerms = kind === 'agent' ? TOKEN_ROLES.find((r) => r.role === 'contributor')?.permissions ?? [] : custom ? perms : roleInfo?.permissions ?? []
  const adminToken = custom ? perms.includes('admin') : isAdmin
  const writes = tokenPerms.some((x) => x === 'content:write' || x === 'content:publish' || x === 'admin')
  const stepUp = useStepUpRetry() // TES-596 (review): an admin token asks "Confirm it's you"
  const submit = async () => {
    setBusy(true)
    try {
      const write = kind === 'forms' ? { permissions: ['content:create'], types: { write: createTypes } }
        : kind === 'strings' ? { permissions: ['dictionary:register'] }
        : { ...(kind === 'agent' ? { role: 'contributor' } : custom ? { permissions: perms } : { role }), ...(adminToken ? {} : { types }) }
      const fallback = kind === 'forms' ? 'Website forms (write-only)' : kind === 'strings' ? 'Register UI strings (development)' : kind === 'agent' ? 'AI agent' : `${roleInfo?.title ?? 'API'} token`
      const body = { label: label.trim() || fallback, ...write, ...(restrict && datasets.length && !isAdmin ? { datasets } : {}), ...(agentId && (kind === 'api' || kind === 'agent') ? { agentId } : {}) }
      const r = await stepUp.run({ action: 'admin-token' as const, title: 'Create an API token with admin?', confirmLabel: 'Create token', description: 'It can administer until it is revoked, so a person confirms it. The administrators get an email notice.' }, (proof) => p.papi.send<TokenCreated>('/tokens', { body: { ...body, ...proof } }))
      if (!r) return
      // WS-D: agent tokens start with a sensible rate limit (editable under Settings › API › Connections).
      if (kind === 'agent') { try { await agentApi(p.papi).setGovernance(r.token.id, { rateLimit: AGENT_RATE_LIMIT }) } catch { /* the token works without it */ } }
      setCreated(r); onCreated()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <>
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        {!created ? (
          <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); submit() }}>
            <DialogHeader><DialogTitle>New API token</DialogTitle><DialogDescription>Pick what it is for. A token can never do more than you can.</DialogDescription></DialogHeader>
            <div className="space-y-2"><Label htmlFor="tok-label">Name</Label><Input id="tok-label" autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder={kind === 'agent' ? 'Claude Code in CI' : kind === 'forms' ? 'Website forms' : kind === 'strings' ? 'UI strings (development)' : 'Next.js site (read)'} /></div>
            <fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">Used by</legend>
              <RadioGroup value={kind} onValueChange={(v) => pickKind(v as Kind)} aria-label="What the token is for" className="gap-2" data-testid="token-kind">
                {KINDS.map((k) => <OptionCard key={k.kind} value={k.kind} id={`tok-kind-${k.kind}`} title={k.title} use={k.use} />)}
              </RadioGroup>
            </fieldset>
            {kind === 'api' && !custom && (
              <div className="space-y-2">
                <Label htmlFor="tok-role">Role</Label>
                <Select value={role} onValueChange={(v) => pickRole(v as TokenRole)}>
                  <SelectTrigger id="tok-role" className="w-full" data-testid="token-role"><SelectValue /></SelectTrigger>
                  <SelectContent>{TOKEN_ROLES.map((r) => <SelectItem key={r.role} value={r.role}>{r.title}</SelectItem>)}</SelectContent>
                </Select>
                <p className="text-sm text-muted-foreground" data-testid="token-role-use">{roleInfo?.use}</p>
              </div>
            )}
            {kind === 'agent' && (
              <>
                <p className="text-sm text-muted-foreground" data-testid="token-agent-note">The Contributor role ({TOKEN_ROLES.find((r) => r.role === 'contributor')!.permissions.join(', ')}) with a limit of {AGENT_RATE_LIMIT} requests a minute. After creating it you get the MCP command and config. A person connects with their own account instead: no token needed.</p>
                <AgentLinkField id="tok-agent" value={agentId} onChange={setAgentId} />
              </>
            )}
            {kind === 'forms' ? <WriteOnlyTypes value={createTypes} onChange={setCreateTypes} /> : kind === 'strings' ? (
              <p className="text-sm text-muted-foreground">Put it in the website's <code>.env.development</code> as <code>SEPARE_DICTIONARY_TOKEN</code> for <code>createMissingKeyReporter</code>, or use it with <code>separe deploy</code> (<code>i18n.extract</code> in <code>separe.config.ts</code>). Keep it out of production builds.</p>
            ) : (
              <>
              {/* 0.37 (TES-374): how a token gets AI. */}
              {kind === 'api' && <p className="flex items-start gap-1.5 text-xs text-muted-foreground" data-testid="token-ai-note"><Sparkles className="mt-px size-3.5 shrink-0" aria-hidden /><span>AI (AI actions, translation, plugins) needs <code className="font-mono">ai:use</code>: tick it under Advanced › Custom permissions, or give the token a role that Settings › AI allows. Only while the project has AI on.</span></p>}
              <Collapsible>
                <CollapsibleTrigger className="group flex w-full items-center justify-between rounded-md py-1 text-sm font-medium"><span>Advanced</span><ChevronDown className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" /></CollapsibleTrigger>
                <CollapsibleContent className="space-y-6 pt-3">
                  {kind === 'api' && <AgentLinkField id="tok-agent" value={agentId} onChange={setAgentId} />}
                  {kind === 'api' && <div className="space-y-3">
                    <label className="flex items-center justify-between gap-4 text-sm"><span><span className="font-medium">Custom permissions</span><span className="block text-muted-foreground">Instead of the role, for special tokens (e.g. dictionary:register).</span></span><Switch checked={custom} onCheckedChange={setCustom} aria-label="Custom permissions" /></label>
                    {custom && (
                      <fieldset className="space-y-2"><legend className="sr-only">Permissions</legend>
                        {PERMISSIONS.map(([perm, desc]) => (
                          <label key={perm} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-foreground/30 has-[[data-state=checked]]:bg-muted/40">
                            <Checkbox checked={perms.includes(perm)} onCheckedChange={(v) => setPerms(toggle(perms, perm, v === true))} className="mt-0.5" />
                            <span className="space-y-0.5"><span className="block font-mono text-xs font-medium">{perm}</span><span className="block text-sm text-muted-foreground">{desc}</span></span>
                          </label>
                        ))}
                      </fieldset>
                    )}
                  </div>}
                  <TypeScopeEditor value={types} onChange={setTypes} credential canWrite={writes} admin={adminToken} idPrefix="tok-types" />
                  {!isAdmin && (
                    <div className="space-y-3">
                      <label className="flex items-center justify-between gap-4 text-sm"><span><span className="font-medium">Restrict to datasets</span><span className="block text-muted-foreground">Otherwise the token works on every dataset.</span></span><Switch checked={restrict} onCheckedChange={setRestrict} aria-label="Restrict to datasets" /></label>
                      {restrict && <div className="flex flex-wrap gap-4">{p.datasets.map((d) => <label key={d.id} className="flex items-center gap-2 text-sm"><Checkbox checked={datasets.includes(d.name)} onCheckedChange={(v) => setDatasets(toggle(datasets, d.name, v === true))} />{d.name}</label>)}</div>}
                    </div>
                  )}
                </CollapsibleContent>
              </Collapsible>
              </>
            )}
            <DialogFooter><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button><Button disabled={busy || (kind === 'forms' ? !createTypes.length : custom && !perms.length)}>{busy && <Loader2 className="animate-spin" />}Create token</Button></DialogFooter>
          </form>
        ) : (
          <TokenCreatedView description={created.token.label} secret={created.secret} onDone={() => close(false)}
            mcp={!created.token.permissions.includes('content:create') && !(created.token.permissions.length === 1 && created.token.permissions[0] === 'dictionary:register') ? created.mcp.claudeCode : null}>
            {kind === 'agent' && (
              <>
                <CodeBlock label="MCP JSON config (.mcp.json, Claude Desktop, Cursor…)" lang="json" code={JSON.stringify(created.mcp.json, null, 2)} />
                <p className="text-sm text-muted-foreground">Agents can read <a className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4" href={`/p/${p.pid}/v1/llms.txt`} target="_blank" rel="noreferrer">llms.txt<ExternalLink className="size-3" /></a> for a guide to this project's schema and API.</p>
              </>
            )}
            {created.token.permissions.includes('content:create') && <CodeBlock label=".env (server only)" lang="env" code={`SEPARE_FORMS_TOKEN=${created.secret}`} />}
            {created.token.permissions.length === 1 && created.token.permissions[0] === 'dictionary:register' && <CodeBlock label=".env.development (never in production)" lang="env" code={`SEPARE_DICTIONARY_TOKEN=${created.secret}`} />}
          </TokenCreatedView>
        )}
      </DialogContent>
    </Dialog>
    {stepUp.dialog}
    </>
  )
}
