// Settings → Agents sections (TES-051/052): AI assist status, connected OAuth apps, per-token limits and type scopes (C15).
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Gauge, Link2, Sparkles, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { Link } from 'react-router'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { agentApi, agentKeys, useAgentStatus, describePolicy, type AgentPolicy, type GovernedToken } from '@/lib/agent'
import { PolicyEditor } from './PolicyEditor' // WS-O
import { OriginLine } from './OriginLine' // WS-G (TES-208)
import { PermissionBadges } from './AccessChooser' // TES-791
import { TypeScopeEditor, allTypes, describeTypes } from '@/components/access/TypeScopeEditor' // C15 (WS-S, TES-217 R-01)
import { WriteScopeEditor, limitOf, limitProblem, type WriteLimit } from '@/components/access/WriteScopeEditor' // TES-583
import type { TypeScope } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { DataTable, type Column } from '@/components/app/data-table'
import { EmptyState, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { cn } from '@/lib/utils'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { RateLimitField, TokenDialog, useRateLimit, type StepUpRun } from '@/components/access/TokenParts'
import { useAgentList } from '@/lib/ai-agents'
import { AgentLinkField } from './AgentLinkField' // TES-551: the custom agent a token acts as


export function AiAssistStatus() {
  const p = useProject()
  const s = useAgentStatus(p.papi, p.pid)
  const superadmin = !!useAuth().me?.user.isInstanceAdmin
  if (s.isLoading) return <Skeleton className="h-9 w-64" />
  // 0.54: the AI module is off (instance, organization or project): say so instead of "not configured".
  if (!p.moduleOn('ai')) return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="ai-module-off"><Sparkles className="size-4" />The AI module is off, so there is no ✨ AI assist. Agents that connect over MCP keep working.</p>
  )
  if (!s.data?.enabled) return (
    <div className="space-y-2 text-sm" data-testid="ai-assist-not-configured">
      <p className="flex items-center gap-2 text-muted-foreground"><Sparkles className="size-4" />Not configured on this server.</p>
      {/* 0.22 (TES-339): the server's LLM is set up in Server admin › AI (Anthropic, OpenAI, OpenRouter or a custom endpoint). */}
      {superadmin
        ? <p className="text-muted-foreground">Choose a provider and a model in <Link to="/instance/ai" className="font-medium text-foreground underline underline-offset-4">Server admin › AI</Link>: Anthropic, OpenAI, OpenRouter or a local model. It applies at once, without a restart.</p>
        : <p className="text-muted-foreground">An instance admin sets up the server's AI provider in Server admin › AI. No restart is needed.</p>}
    </div>
  )
  // TES-551 (W-G2): the actions agent is off for the project.
  if (s.data.actionsAgent?.enabled === false) return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="ai-assist-actions-off"><Sparkles className="size-4" />AI actions are off for this project{p.can('admin') ? <>: turn them on in <Link to={p.to('settings', 'ai', 'agents')} className="font-medium text-foreground underline underline-offset-4">Settings › AI › Agents</Link>.</> : '. A project admin turns them on in Settings › AI › Agents.'}</p>
  )
  return (
    <div className="space-y-1 text-sm">
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"><Sparkles className="size-4 text-brand" /><span className="font-medium">Enabled</span><Badge variant="secondary" className="max-w-full truncate font-mono text-[11px] font-normal" title={s.data.model ?? undefined}>{s.data.model}</Badge><span className="text-muted-foreground">via {s.data.provider}</span></p>
      <p className="text-muted-foreground">Editors see a ✨ menu on fields and documents. Agents use the <code className="font-mono text-xs">run_agent_action</code> MCP tool. Results always go to drafts. Limit: {s.data.limits.actionsPerMinute || 'no'} actions per minute per user or token.</p>
    </div>
  )
}

export function ConnectedApps() {
  const p = useProject()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: agentKeys.grants(p.pid), queryFn: () => agentApi(p.papi).grants(), enabled: p.canTakeAway('admin') })
  if (!p.canTakeAway('admin')) return <p className="text-sm text-muted-foreground">Only project admins can see connected apps.</p>
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (q.isLoading) return <Skeleton className="h-20 rounded-lg" />
  if (!q.data!.length) return <EmptyState icon={Link2} title="No connected apps" variant="card" size="compact">Apps connected with OAuth (claude.ai connectors, Claude Desktop) appear here.</EmptyState>
  const revoke = async (id: string, name: string) => {
    if (!(await confirmDialog({ title: `Disconnect ${name}?`, description: 'Its access and refresh tokens stop working immediately. The app has to be connected again.', confirmLabel: 'Disconnect', destructive: true }))) return
    try { await agentApi(p.papi).revokeGrant(id); toast.success(`${name} disconnected`); qc.invalidateQueries({ queryKey: agentKeys.grants(p.pid) }); qc.invalidateQueries({ queryKey: agentKeys.tokens(p.pid) }); qc.invalidateQueries({ queryKey: ['tokens', p.pid] }) } catch (e) { toastError(e) }
  }
  return (
    <ul className="divide-y rounded-lg border">
      {q.data!.map((g) => (
        <li key={g.id} className="flex flex-wrap items-center gap-3 p-3">
          {g.client.logoUri ? <img src={g.client.logoUri} alt="" className="size-8 rounded-md border object-cover" /> : <div className="flex size-8 items-center justify-center rounded-md border bg-muted"><Bot className="size-4" /></div>}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-sm font-medium">{g.client.name}{g.client.source === 'metadata' && <Badge variant="outline" className="h-5 text-[10px] font-normal">verified id</Badge>}</div>
            <div className="text-xs text-muted-foreground">by {g.user.name || g.user.email}{g.datasets ? ` · datasets: ${g.datasets.join(', ')}` : ''} · <TimeAgo date={g.lastUsedAt} prefix="used " fallback="never used" /></div>
            <PermissionBadges perms={g.permissions} className="mt-1" />
          </div>
          <Button variant="outline" size="sm" onClick={() => revoke(g.id, g.client.name)}><Unplug />Disconnect</Button>
        </li>
      ))}
    </ul>
  )
}

export function TokenLimits() {
  const p = useProject()
  const q = useQuery({ queryKey: agentKeys.tokens(p.pid), queryFn: () => agentApi(p.papi).tokens(), enabled: p.can('admin') })
  const [edit, setEdit] = useState<GovernedToken | null>(null)
  const agents = useAgentList(p.pid, !!q.data?.tokens.some((t) => t.actsAsAgentId))
  const agentName = (id: string) => agents.data?.agents.find((a) => a.id === id)?.name ?? (agents.data ? 'a deleted agent' : 'an agent')
  if (!p.can('admin')) return <p className="text-sm text-muted-foreground">Only project admins can change token limits.</p>
  return (
    <>
      <DataTable label="Token limits" rows={q.data?.tokens} rowKey={(t) => t.id} loading={q.isLoading} error={q.error} onRetry={() => q.refetch()} maxHeight={null} hidePager
        empty={<EmptyState icon={Gauge} title="No tokens yet" size="compact">Tokens you create under Settings › API appear here with their limits.</EmptyState>}
        columns={[
          { id: 'token', header: 'Token', cell: (t) => <><div className="font-medium">{t.label}</div><div className="text-xs text-muted-foreground">{t.oauth ? `OAuth · ${t.oauth.user}` : <span className="font-mono">{t.prefix}…</span>}</div>{t.origin?.kind !== 'user' && <OriginLine origin={t.origin} className="max-w-56" />}{t.actsAsAgentId && <Badge variant="outline" className="mt-1 max-w-full truncate font-normal" data-testid="limits-token-agent">acts as {agentName(t.actsAsAgentId)}</Badge>}</> },
          { id: 'rate', header: 'Rate limit', className: 'tabular-nums', cell: (t) => (t.effectiveRateLimit ? <>{t.effectiveRateLimit}/min{t.rateLimit == null && <span className="text-muted-foreground"> (default)</span>}</> : <span className="text-muted-foreground">Unlimited</span>) },
          { id: 'types', header: 'Document types', showFrom: 'md', className: 'max-w-64 text-xs text-muted-foreground', cell: (t) => (t.permissions.includes('admin') ? 'Every type' : <>{describeTypes(t.types)}{t.writeLimit && <span className="block [overflow-wrap:anywhere]" data-testid="token-limit">Changes only {t.writeLimit.replace(/^only /, '')}</span>}</>) },
          { id: 'policy', header: 'Agent policy', showFrom: 'lg', className: 'max-w-64', cell: (t) => <span className={cn('line-clamp-2 text-xs', !t.agentPolicy && 'text-muted-foreground')}>{t.policySummary ?? describePolicy(t.agentPolicy)}</span> },
          { id: 'actions', header: <span className="sr-only">Actions</span>, width: '6rem', align: 'right', cell: (t) => <Button variant="ghost" size="sm" onClick={() => setEdit(t)} aria-label={`Edit the limits of ${t.label}`}><Gauge />Edit</Button> },
        ] satisfies Column<GovernedToken>[]} />
      {edit && <LimitsDialog token={edit} onClose={() => setEdit(null)} />}
    </>
  )
}

function LimitsDialog({ token, onClose }: { token: GovernedToken; onClose: () => void }) {
  const [policy, setPolicy] = useState<AgentPolicy | null>(token.agentPolicy ?? null)
  const p = useProject()
  const qc = useQueryClient()
  const rate = useRateLimit(token.rateLimit ?? null)
  const [types, setTypes] = useState<TypeScope>(token.types ?? allTypes(true)) // C15: one read and write choice per type
  const [limit, setLimit] = useState<WriteLimit>(limitOf(token.writeScope)) // TES-583
  const [agentId, setAgentId] = useState<string | null>(token.actsAsAgentId ?? null) // TES-551
  const isAdmin = token.permissions.includes('admin')
  const writes = token.permissions.some((x) => x === 'content:write' || x === 'content:publish')
  const limitable = writes && (!isAdmin || !!token.oauth) // a connected app with a limit does no admin work
  const limitPerms = token.oauth ? [] : token.permissions
  const save = async (confirm: StepUpRun) => {
    await agentApi(p.papi).setGovernance(token.id, { rateLimit: rate.value, ...(isAdmin ? {} : { types }), ...(limitable ? { writeScope: limit.scope } : {}) })
    // TES-551: the agent link. Unlinking a token that can administer gives it admin power again: a person confirms it.
    if (agentId !== (token.actsAsAgentId ?? null)) {
      const r = await confirm({ action: 'admin-token', title: 'Unlink this admin token from its agent?', confirmLabel: 'Unlink', description: 'Without the agent it can administer again until it is revoked, so a person confirms it. The administrators get an email notice.' }, async (proof) => { await agentApi(p.papi).setAgent(token.id, agentId, proof); return true })
      if (!r) return
      qc.invalidateQueries({ queryKey: ['tokens', p.pid] })
    }
    if (JSON.stringify(policy) !== JSON.stringify(token.agentPolicy ?? null)) {
      const r = await confirm({ action: 'admin-token', title: 'Fewer approvals for this admin token?', confirmLabel: 'Save', description: 'It can administer until it is revoked, so a person confirms it. The administrators get an email notice.' }, async (proof) => { await agentApi(p.papi).setPolicy(token.id, policy, proof); return true })
      if (!r) return
    }
    toast.success('Agent permissions saved'); qc.invalidateQueries({ queryKey: agentKeys.tokens(p.pid) }); qc.invalidateQueries({ queryKey: agentKeys.grants(p.pid) })
    return true
  }
  return (
    <TokenDialog title={<>Agent permissions for “{token.label}”</>} action="Save" stickyFooter valid={rate.valid && !(limitable && limitProblem(limit, limitPerms))} submit={save} onClose={onClose}
      description="Limits apply to REST and MCP requests; the agent policy decides which MCP tools wait for a person. What the token may do at all is its role.">
      <AgentLinkField id={`lim-agent-${token.id}`} value={agentId} onChange={setAgentId} />
      <RateLimitField state={rate} id="lim-rate-on" hint="Requests per minute; excess requests get HTTP 429." />
      <TypeScopeEditor value={types} onChange={setTypes} credential canWrite={writes} admin={isAdmin} idPrefix={`lim-types-${token.id}`} />
      {limitable && <WriteScopeEditor value={limit} onChange={setLimit} permissions={limitPerms} types={types} subject={token.oauth ? 'app' : 'token'} idPrefix={`lim-limit-${token.id}`} />}
      <div className="space-y-3 border-t pt-5">
        <div><div className="text-sm font-medium">Require approval</div><p className="text-sm text-muted-foreground">These MCP tool calls wait in All tasks until a person approves them.</p></div>
        <PolicyEditor value={policy} onChange={setPolicy} idPrefix={`pol-${token.id}`} />
      </div>
    </TokenDialog>
  )
}
