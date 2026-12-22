// 0.38 (TES-383): everything configurable about one project's AI, as one form shared by Server admin › AI › Projects › a project
// (audience "instance") and the project's Settings › AI (audience "project"), so the two screens stay in sync. Cards:
//
//   Access              AI on/off (instance admins); who may use AI: built-in and custom roles (project admins)
//   Connection          TES-864: the organization's connection, or the server's (project admins), and which one answers now
//   Models              instance default or the project's own set, with Test models (instance admins; read-only else)
//   Budget & usage      limit per day, week or month, 0 = unlimited (instance admins); the period's spend, a small chart
//   Agents and instructions  (Server admin only) the built-in agents' state and the instructions, with links to their
//                       tabs (Settings › AI › Instructions, Agents, Prompt preview), where they are edited
//   Knowledge sources   datasets and types the assistant reads (project admins)
//   Advanced            TES-946: agent suggestions (TES-773), files of private datasets, the log's retention, and the
//                       connection while the organization has none
//   AI log              (Server admin only) retention; the latest calls; links to the log and the conversations
//
// Each card says who sets it. Instance admins edit everything; project admins see the instance cards read-only. One save
// bar sends what changed (PATCH /v1/projects/:pid/ai).
import { lazy, Suspense, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookText, Bot, Cpu, Eye, Info, Library, ListChecks, Lock, MessagesSquare, PlugZap, Plus, ScrollText, ShieldCheck, Sparkles, Trash2, Users, Wallet } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from 'sonner'
import { useAgents, useInstructionList } from '@/lib/instructions'
import { agentKeys } from '@/lib/agent'
import { ago } from '@/lib/time'
import type { TypeDef } from '@/lib/types'
import {
  aiKeys, aiLogApi, BUILTIN_ROLE_INFO, featureLabel, fmtUsd, projectAiApi, SUGGESTION_MODE_LABEL,
  type AiScope, type ProjectAiSettings, type ProjectAiView, type SuggestionMode, type SuggestionRule,
} from '@/lib/ai-governance'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { KeptFor } from '@/screens/settings/shared'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { SectionCard, EmptyState } from '@/components/app/common'
import { AiStatusBadge, BudgetBar, BudgetFields, budgetDraftOf, changedFields, parseBudget, type BudgetDraft } from './parts'
import { ModelSetEditor } from './ModelSetEditor'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { CONNECTION_SOURCE_LABEL, type ConnectionChoice } from '@/lib/ai' // TES-864
import { cn } from '@/lib/utils'
import { toastError } from '@/lib/toast'
import { useProjectRoles } from '@/lib/queries'
import { Advanced } from '@/components/app/Advanced' // TES-946
import { SaveBar } from '@/components/app/SaveBar'
import { ToneBadge } from '@/components/app/ToneBadge'
import { ErrorState } from '@/components/app/StateScreen' // TES-808

const AiUsageMini = lazy(() => import('./AiUsage').then((m) => ({ default: m.AiUsageMini })))

/** What the form needs to know about the project (from the project context, or loaded by the instance page). */
export interface AiProjectCtx {
  pid: string
  name: string
  /** The dataset the prompt preview and the project links use. */
  dataset: string
  datasets: { name: string; visibility: string }[]
  types: TypeDef[]
  /** May read the log (admin, activity:read or instance admin) and the usage (admin, analytics:read or instance admin). */
  canLog: boolean
  canUsage: boolean
}
export type AiAudience = 'instance' | 'project'

type Draft = {
  enabled: boolean; models: ProjectAiSettings['models']; connection: ConnectionChoice; budget: BudgetDraft
  roles: string[]; knowledge: ProjectAiSettings['knowledge']
  privateMedia: boolean
  suggestions: SuggestionRule[]
}
const draftOf = (s: ProjectAiSettings): Draft => ({
  enabled: s.enabled, models: s.models, connection: s.connection ?? 'auto', budget: budgetDraftOf(s.budget),
  roles: s.roles, knowledge: s.knowledge, privateMedia: s.privateMedia === true, suggestions: s.suggestions ?? [],
})
/** The comparable settings of a draft (an invalid budget keeps the saved value; the save is disabled anyway). The log retention is edited only in Settings › Data retention (TES-517). */
const settingsOf = (d: Draft, saved: ProjectAiSettings) => {
  const b = parseBudget(d.budget)
  return {
    enabled: d.enabled, models: d.models?.map(({ provider, model, vision, priceInput, priceOutput }) => ({ provider, model, vision, priceInput, priceOutput })) ?? null,
    connection: d.connection,
    budget: b === 'invalid' ? saved.budget : b, logRetentionDays: saved.logRetentionDays,
    roles: d.roles, knowledge: d.knowledge,
    privateMedia: d.privateMedia,
    suggestions: d.suggestions.map((r) => ({ ...r, field: r.field.trim() || '*' })),
  }
}
const FIELD_LABEL: Record<string, string> = { enabled: 'AI on/off', models: 'models', connection: 'AI connection', budget: 'budget', logRetentionDays: 'log retention', roles: 'who may use AI', knowledge: 'knowledge sources', privateMedia: 'media of private datasets', suggestions: 'agent suggestions' }

export function ProjectAiForm({ view: v, ctx, audience }: { view: ProjectAiView; ctx: AiProjectCtx; audience: AiAudience }) {
  const qc = useQueryClient()
  const inst = v.effective.canConfigureInstance
  const proj = v.effective.canConfigure
  const saved = useMemo(() => draftOf(v.settings), [v.settings])
  const [draft, setDraft] = useState<Draft>(saved)
  const [busy, setBusy] = useState(false)
  const set = <K extends keyof Draft>(k: K, val: Draft[K]) => setDraft((d) => ({ ...d, [k]: val }))
  const base = settingsOf(saved, v.settings)
  const patch: Record<string, unknown> = changedFields(base, settingsOf(draft, v.settings))
  const dirty = Object.keys(patch).length > 0
  const badBudget = parseBudget(draft.budget) === 'invalid'
  const emptySet = draft.models !== null && draft.models.length === 0
  const invalid = badBudget || emptySet
  const save = async () => {
    setBusy(true)
    try {
      const r = await projectAiApi.put(ctx.pid, patch)
      qc.setQueryData(aiKeys.project(ctx.pid), r)
      void qc.invalidateQueries({ queryKey: aiKeys.projects })
      void qc.invalidateQueries({ queryKey: agentKeys.status(ctx.pid) })
      toast.success('AI settings saved')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const undo = () => setDraft(saved)
  const scope: AiScope = { kind: 'project', pid: ctx.pid, dataset: ctx.dataset }
  // TES-946: the choice of a connection matters once the organization has one; until then it is under Advanced.
  const connectionIsRare = !v.effective.organization?.available && v.settings.connection !== 'organization' && v.effective.source !== 'organization'
  const projectLink = (...segs: string[]) => `/p/${ctx.pid}/${ctx.dataset}/${segs.join('/')}`

  return (
    <div className="space-y-6" data-testid="ai-project-form" data-audience={audience}>
      <SectionCard id="ai-access" title={<CardTitle icon={ShieldCheck} owner="mixed">Access</CardTitle>}
        description="Whether the project uses AI, and which of its roles may use it.">
        <div className="grid gap-5" data-testid="ai-access">
          <label className="flex items-start justify-between gap-4" htmlFor="ai-enabled">
            <span className="space-y-0.5">
              <span className="flex flex-wrap items-center gap-2 text-sm font-medium">Allowed to use the server's models<Owner who="instance" /></span>
              <span className="block text-sm text-muted-foreground">When on, the roles below may use AI here.</span>
            </span>
            <Switch id="ai-enabled" checked={draft.enabled} onCheckedChange={(x) => set('enabled', x)} disabled={!inst} data-testid="ai-enabled-switch" aria-label="Allowed to use the server's models" />
          </label>
          <RolesField pid={ctx.pid} roles={draft.roles} onChange={(r) => set('roles', r)} disabled={!proj} />
        </div>
      </SectionCard>

      {v.effective.organization && !connectionIsRare && <ConnectionCard view={v} value={draft.connection} onChange={(c) => set('connection', c)} disabled={!proj} />}

      <SectionCard id="ai-models" title={<CardTitle icon={Cpu} owner="instance">Models</CardTitle>}
        description="Which models answer for this project. The keys stay with the connections of Server admin › AI.">
        {inst && v.effective.source === 'organization' && (
          <p className="mb-4 text-sm text-muted-foreground" data-testid="ai-models-unused">The project uses the organization’s connection now, so the server’s models below do not answer.{v.settings.connection === 'organization' ? '' : ' A custom set takes the organization’s place.'}</p>
        )}
        {inst ? (
          <ModelSetEditor pid={ctx.pid} value={draft.models} onChange={(m) => set('models', m)} connections={v.effective.connections ?? []}
            instanceModels={v.effective.instanceModels ?? []} readOnly={false} />
        ) : <EffectiveModels view={v} />}
      </SectionCard>

      <SectionCard id="ai-budget" title={<CardTitle icon={Wallet} owner="instance">Budget and usage</CardTitle>}
        description="A spend limit per day, week or month (UTC). At the limit, AI calls stop until the period resets.">
        {v.usage.paidBy === 'organization' && <p className="mb-4 text-sm text-muted-foreground" data-testid="ai-budget-organization">The organization pays for this project’s calls. The spend below is what went through the organization’s connection. The limit holds for it too, next to the spending cap the organization may have set.</p>}
        <div className="grid gap-5" data-testid="ai-budget">
          <div className="grid gap-4 md:grid-cols-[auto_minmax(0,1fr)] md:items-start">
            {inst ? <BudgetFields value={draft.budget} onChange={(b) => set('budget', b)} idPrefix="ai-budget" />
              : <p className="text-sm">{v.settings.budget && v.settings.budget.limitUsd > 0 ? `${fmtUsd(v.settings.budget.limitUsd)} per ${v.settings.budget.period}` : 'Unlimited'}</p>}
            <div className="min-w-0 rounded-lg border bg-muted/20 p-3" data-testid="ai-usage-summary">
              <BudgetBar spent={v.usage.spentUsd} limit={v.usage.limitUsd} period={v.usage.period} resetsAt={v.usage.resetsAt} />
              <p className="mt-1 text-xs text-muted-foreground tabular-nums">{v.usage.calls.toLocaleString('en')} calls {v.usage.period === 'day' ? 'today' : `this ${v.usage.period}`}</p>
            </div>
          </div>
          {audience === 'instance' && ctx.canUsage && <Suspense fallback={<Skeleton className="h-40 rounded-lg" />}><AiUsageMini scope={scope} /></Suspense>}
          {audience === 'instance' && ctx.canUsage && <div><Button asChild size="sm" variant="outline"><Link to={projectLink('settings', 'ai', 'usage')} data-testid="ai-open-usage">Open the usage</Link></Button></div>}
        </div>
      </SectionCard>

      {/* TES-946: in the project, Instructions, Agents, Usage and Calls are the tabs next door; only Server admin shows their summaries. */}
      {audience === 'instance' && <AgentsCard ctx={ctx} admin={proj} link={projectLink} />}
      <KnowledgeCard ctx={ctx} sources={draft.knowledge.sources} onChange={(sources) => set('knowledge', { sources })} disabled={!proj} />

      <Advanced testId="ai-advanced" className="bg-card" hint={`${connectionIsRare && v.effective.organization ? 'Connection, a' : 'A'}gent suggestions, files of private datasets${audience === 'project' ? ', how long the log is kept' : ''}`}
        inUse={v.settings.privateMedia === true || (v.settings.suggestions?.length ?? 0) > 0 || (connectionIsRare && (v.settings.connection ?? 'auto') !== 'auto')}>
        {v.effective.organization && connectionIsRare && <ConnectionCard plain view={v} value={draft.connection} onChange={(c) => set('connection', c)} disabled={!proj} />}
        <SuggestionsCard ctx={ctx} rules={draft.suggestions} onChange={(r) => set('suggestions', r)} disabled={!proj} />
        <label className="flex items-start justify-between gap-4" htmlFor="ai-private-media">
          <span className="space-y-0.5">
            <span className="flex flex-wrap items-center gap-2 text-sm font-medium">AI may send files of private datasets<Owner who="project" /></span>
            <span className="block text-sm text-muted-foreground">When on, alt text, AI focal points, image edits, AI tags and transcripts may send the images, audio and video of this project's private datasets to the AI provider. While it is off, they are not offered there. Private files (form uploads) are never sent.</span>
          </span>
          <Switch id="ai-private-media" checked={draft.privateMedia} onCheckedChange={(x) => set('privateMedia', x)} disabled={!proj} data-testid="ai-private-media-switch" aria-label="AI may send files of private datasets" />
        </label>
        {audience === 'project' && <KeptFor label="The AI log and the assistant's conversations are kept for" kept={`${v.settings.logRetentionDays} days`} to={inst || proj ? projectLink('settings', 'retention') : null} />}
      </Advanced>

      {audience === 'instance' && (
        <SectionCard id="ai-log" title={<CardTitle icon={ScrollText} owner="instance">AI log</CardTitle>}
          description="Every call this project makes to a model: who, which feature and model, tokens, cost, the prompt and the response.">
          <div className="grid gap-4" data-testid="ai-log-card">
            <KeptFor label="The log and the assistant's conversations are kept for" kept={`${v.settings.logRetentionDays} days`} to={inst || proj ? projectLink('settings', 'retention') : null} />
            {ctx.canLog && <LatestCalls scope={scope} />}
            {(ctx.canLog || proj) && (
              <div className="flex flex-wrap gap-2">
                {ctx.canLog && <Button asChild size="sm" variant="outline"><Link to={`${projectLink('settings', 'ai', 'calls')}?show=calls`} data-testid="ai-open-log"><ScrollText />Open the calls</Link></Button>}
                {proj && <Button asChild size="sm" variant="outline"><Link to={`${projectLink('settings', 'ai', 'calls')}?show=conversations`} data-testid="ai-open-conversations"><MessagesSquare />Conversations</Link></Button>}
              </div>
            )}
          </div>
        </SectionCard>
      )}

      {(inst || proj) && (
        <SaveBar dirty={dirty} saving={busy} disabled={invalid} onSave={save} onReset={undo} resetLabel="Undo" testId="ai-save-bar" saveTestId="ai-save"
          status={emptySet ? <span className="text-destructive">Add a model, or choose the server’s models.</span> : `Unsaved changes to ${Object.keys(patch).map((k) => FIELD_LABEL[k] ?? k).join(', ')}`}
          className={cn('-mx-4 px-4 sm:mx-0 sm:rounded-xl sm:border', !dirty && 'static border-transparent bg-transparent backdrop-blur-none')} />
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ pieces

/**
 * TES-551 (W-G2): the built-in agents' state and the instructions at a glance. They are edited on their own tabs:
 * Settings › AI › Instructions, Agents and (project admins) Prompt preview.
 */
function AgentsCard({ ctx, admin, link }: { ctx: AiProjectCtx; admin: boolean; link: (...segs: string[]) => string }) {
  const agents = useAgents(ctx.pid)
  const list = useInstructionList({ kind: 'project', pid: ctx.pid }, { dataset: ctx.dataset })
  const own = list.data?.instructions.length ?? 0
  const inherited = list.data?.inherited.length ?? 0
  return (
    <SectionCard id="ai-agents-card" title={<CardTitle icon={Bot} owner="project">Agents and instructions</CardTitle>}
      description="The assistant and the AI actions are the project's built-in agents. Instructions tell every AI here how to write and work.">
      <div className="grid gap-4" data-testid="ai-agents-summary">
        {agents.isLoading ? <Skeleton className="h-16 rounded-lg" /> : agents.error ? <ErrorState size="compact" title="The agents could not be loaded" error={agents.error} onRetry={() => agents.refetch()} /> : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {(agents.data ?? []).map((a) => (
              <li key={a.id} className="flex min-w-0 items-center gap-3 rounded-lg border bg-muted/20 px-3 py-2.5" data-testid="ai-agent-summary" data-agent={a.slug}>
                {a.kind === 'actions' ? <Sparkles className="size-4 shrink-0 text-muted-foreground" aria-hidden /> : <Bot className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{a.name}</span>
                <ToneBadge tone={a.enabled ? 'ok' : 'plain'} className="h-5 px-1.5 text-[11px] font-normal">{a.enabled ? 'On' : 'Off'}</ToneBadge>
              </li>
            ))}
          </ul>
        )}
        {list.error ? <ErrorState size="compact" title="The instructions could not be loaded" error={list.error} onRetry={() => list.refetch()} /> : (
          <p className="flex items-center gap-2 text-sm"><BookText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            {list.isLoading ? <Skeleton className="h-4 w-48" />
              : <span data-testid="ai-instructions-count">{own === 0 && inherited === 0 ? 'No instructions yet.' : `${own} of the project's own${inherited ? `, ${inherited} inherited` : ''}.`}</span>}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm" variant="outline"><Link to={link('settings', 'ai', 'instructions')} data-testid="ai-open-instructions"><BookText />Instructions</Link></Button>
          <Button asChild size="sm" variant="outline"><Link to={link('settings', 'ai', 'agents')} data-testid="ai-open-agents"><Bot />Agents</Link></Button>
          {admin && <Button asChild size="sm" variant="outline"><Link to={link('settings', 'ai', 'instructions', 'prompt')} data-testid="ai-open-prompt"><Eye />Prompt preview</Link></Button>}
        </div>
      </div>
    </SectionCard>
  )
}
/** A setting under Advanced: the same words as a card, without a frame of its own. */
function Part({ title, description, children }: { title: ReactNode; description: ReactNode; children: ReactNode }) {
  return <section className="grid gap-3"><div className="space-y-1"><h3 className="text-sm font-medium">{title}</h3><p className="text-sm text-muted-foreground">{description}</p></div>{children}</section>
}
function CardTitle({ icon: Icon, owner, children }: { icon: typeof Bot; owner: 'instance' | 'project' | 'mixed'; children: ReactNode }) {
  return <span className="flex flex-wrap items-center gap-2"><Icon className="size-4 text-muted-foreground" />{children}{owner !== 'mixed' && <Owner who={owner} />}</span>
}

/**
 * TES-864: whose AI connection the project uses: the choice (project admins) and the one that answers now. The key and
 * its settings stay with the organization's administrators; nothing here shows them.
 */
function ConnectionCard({ view: v, value, onChange, disabled, plain }: { plain?: boolean; view: ProjectAiView; value: ConnectionChoice; onChange: (c: ConnectionChoice) => void; disabled: boolean }) {
  const org = v.effective.organization!
  const main = v.effective.models[0]
  const Frame = plain ? Part : SectionCard
  const options: { id: ConnectionChoice; label: string; desc: string }[] = [
    { id: 'auto', label: 'Automatic', desc: 'The project’s own models when an instance admin set some, else the organization’s connection, else the server’s.' },
    { id: 'organization', label: `The connection of ${org.name}`, desc: org.available ? `${org.model ?? 'Its models'} answers and the organization pays.${org.working ? '' : ' It does not work now: an administrator of the organization has to check it.'}` : 'The organization has none yet. Until it adds one, the project works as with Automatic.' },
    { id: 'instance', label: 'The server’s connection', desc: 'Never the organization’s. Needs the permission to use the server’s models.' },
  ]
  return (
    <Frame {...(plain ? {} : { id: 'ai-connection' })} title={<CardTitle icon={PlugZap} owner="project">Connection</CardTitle>}
      description="Whose AI provider and key answer for this project. Administrators of the organization manage its connection in Organization settings › AI.">
      <div className="grid gap-4" data-testid="ai-connection">
        <p className="text-sm" data-testid="ai-connection-now" data-source={v.effective.source}>
          <span className="text-muted-foreground">In use now: </span>{CONNECTION_SOURCE_LABEL[v.effective.source]}{main?.model && <> (<span className="font-mono text-xs break-all">{main.model}</span>)</>}
        </p>
        <RadioGroup value={value} onValueChange={(x) => onChange(x as ConnectionChoice)} disabled={disabled} aria-label="AI connection" className="gap-2">
          {options.map((o) => (
            <label key={o.id} htmlFor={`ai-connection-${o.id}`} className={cn('flex items-start gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-foreground/25 has-[[data-state=checked]]:bg-muted/40', !disabled && 'cursor-pointer')}>
              <RadioGroupItem id={`ai-connection-${o.id}`} value={o.id} className="mt-0.5" data-testid={`ai-connection-${o.id}`} />
              <span className="min-w-0 space-y-0.5"><span className="block text-sm font-medium [overflow-wrap:anywhere]">{o.label}</span><span className="block text-xs text-muted-foreground">{o.desc}</span></span>
            </label>
          ))}
        </RadioGroup>
      </div>
    </Frame>
  )
}

/** Who sets a card or a field. */
function Owner({ who }: { who: 'instance' | 'project' }) {
  return (
    <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[11px] font-normal text-muted-foreground" data-testid="ai-owner" data-owner={who}>
      {who === 'instance' ? <Lock className="size-3" aria-hidden /> : <Users className="size-3" aria-hidden />}
      {who === 'instance' ? 'Set by instance admins' : 'Set by project admins'}
    </Badge>
  )
}

/** The models in effect, read-only (project admins). */
function EffectiveModels({ view: v }: { view: ProjectAiView }) {
  const models = v.effective.models
  return (
    <div className="space-y-2" data-testid="ai-models-readonly">
      <p className="text-sm">{v.effective.source === 'project' ? 'This project’s own models:' : v.effective.source === 'organization' ? 'The organization’s models:' : 'The server’s models:'}</p>
      {models.length ? (
        <ol className="space-y-1.5">
          {models.map((m, i) => (
            <li key={`${m.key}-${i}`} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg border bg-muted/30 px-3 py-2 text-sm">
              <span className="w-16 shrink-0 text-xs text-muted-foreground">{i === 0 ? 'Main' : `Fallback ${i}`}</span>
              <span className="min-w-0 font-mono text-xs break-all">{m.model ?? m.key}</span>
              {m.missing && <span className="text-xs text-amber-700 dark:text-amber-400">connection gone</span>}
            </li>
          ))}
        </ol>
      ) : <p className="text-sm text-muted-foreground">No model is set up.</p>}
      <p className="text-xs text-muted-foreground">{v.effective.source === 'organization' ? 'An administrator of the organization changes them in Organization settings › AI › Connections.' : 'Ask an instance admin to change the models (Server admin › AI › Projects).'}</p>
    </div>
  )
}

function RolesField({ pid, roles, onChange, disabled }: { pid: string; roles: string[]; onChange: (r: string[]) => void; disabled: boolean }) {
  const q = useProjectRoles(pid)
  const custom = [...(q.data?.roles ?? []), ...(q.data?.organizationRoles ?? [])] // feat/org-roles: the organization's roles too
  const toggle = (id: string, on: boolean) => onChange(on ? [...roles, id] : roles.filter((r) => r !== id))
  const row = (id: string, label: ReactNode, desc: ReactNode) => (
    <label key={id} htmlFor={`ai-role-${id}`} className={cn('flex items-start gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-foreground/25 has-[[data-state=checked]]:bg-muted/40', !disabled && 'cursor-pointer')} data-testid="ai-role" data-role={id}>
      <Checkbox id={`ai-role-${id}`} checked={roles.includes(id)} onCheckedChange={(c) => toggle(id, c === true)} disabled={disabled} className="mt-0.5" />
      <span className="min-w-0 space-y-0.5"><span className="block text-sm font-medium">{label}</span><span className="block text-xs text-muted-foreground">{desc}</span></span>
    </label>
  )
  const stale = q.data ? roles.filter((r) => !BUILTIN_ROLE_INFO.some((b) => b.id === r) && !custom.some((c) => c.id === r)) : []
  return (
    <div className="space-y-3" data-testid="ai-roles">
      <h3 className="flex flex-wrap items-center gap-2 text-sm font-medium">Who may use AI<Owner who="project" /></h3>
      <div className="grid gap-2 sm:grid-cols-2">{BUILTIN_ROLE_INFO.map((r) => row(r.id, r.label, r.desc))}</div>
      {q.isLoading ? <Skeleton className="h-14 rounded-lg" /> : custom.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-medium text-muted-foreground">Custom roles</h4>
          <div className="grid gap-2 sm:grid-cols-2">{custom.map((r) => row(r.id, r.name, r.permissions.includes('ai:use') ? 'Has Use AI in its own permissions too' : r.description || `${r.members ?? 0} member${r.members === 1 ? '' : 's'}`))}</div>
        </div>
      )}
      {stale.length > 0 && <p className="text-xs text-amber-700 dark:text-amber-400">No longer a role here: {stale.join(', ')}. Saving keeps it until you untick it.</p>}
      <ul className="space-y-1 text-xs text-muted-foreground">
        <li className="flex gap-1.5"><Info className="mt-px size-3.5 shrink-0" aria-hidden />Instance admins always may, also while AI is off.</li>
        <li className="flex gap-1.5"><Info className="mt-px size-3.5 shrink-0" aria-hidden /><span>API tokens and agents need the <code className="font-mono">ai:use</code> permission (Settings › API › Tokens), or a role listed here.</span></li>
        <li className="flex gap-1.5"><Info className="mt-px size-3.5 shrink-0" aria-hidden />Writing content still needs the role's write permission; AI only suggests changes to drafts.</li>
      </ul>
    </div>
  )
}

function KnowledgeCard({ ctx, sources, onChange, disabled }: { ctx: AiProjectCtx; sources: ProjectAiSettings['knowledge']['sources']; onChange: (s: ProjectAiSettings['knowledge']['sources']) => void; disabled: boolean }) {
  const on = (ds: string) => sources.find((s) => s.dataset === ds)
  const set = (ds: string, v: { types?: string[] } | null) => onChange(v === null ? sources.filter((s) => s.dataset !== ds) : on(ds) ? sources.map((s) => (s.dataset === ds ? { dataset: ds, ...(v.types?.length ? { types: v.types } : {}) } : s)) : [...sources, { dataset: ds, ...(v.types?.length ? { types: v.types } : {}) }])
  return (
    <SectionCard id="ai-knowledge-card" title={<CardTitle icon={Library} owner="project">Knowledge sources</CardTitle>}
      description="Datasets the assistant may read as knowledge besides the one that is open, for example a private knowledge base. Always with the person's own access: nobody gets content they could not read.">
      <div className="space-y-2" data-testid="ai-knowledge">
        {ctx.datasets.length === 0 ? <p className="text-sm text-muted-foreground">No datasets yet.</p> : ctx.datasets.map((d) => {
          const s = on(d.name)
          return (
            <div key={d.name} className={cn('rounded-lg border p-3', s && 'border-foreground/25 bg-muted/40')} data-testid="ai-knowledge-dataset" data-dataset={d.name}>
              <label className={cn('flex items-center gap-3', !disabled && 'cursor-pointer')} htmlFor={`ai-ks-${d.name}`}>
                <Checkbox id={`ai-ks-${d.name}`} checked={!!s} onCheckedChange={(c) => set(d.name, c === true ? {} : null)} disabled={disabled} />
                <span className="min-w-0 flex-1"><span className="font-mono text-sm">{d.name}</span>{d.visibility === 'private' && <Badge variant="outline" className="ml-2 h-4 gap-0.5 px-1 text-[10px] font-normal"><Lock className="size-2.5" />private</Badge>}</span>
                {s && <span className="text-xs text-muted-foreground">{s.types?.length ? `${s.types.length} type${s.types.length === 1 ? '' : 's'}` : 'Every type'}</span>}
              </label>
              {s && ctx.types.length > 0 && (
                <fieldset className="mt-3 border-t pt-3">
                  <legend className="sr-only">Types of {d.name}</legend>
                  <p className="mb-2 text-xs text-muted-foreground">Only these document types (none ticked: every type):</p>
                  <div className="flex flex-wrap gap-x-4 gap-y-2">
                    {ctx.types.map((t) => (
                      <label key={t.name} className="flex items-center gap-2 text-sm">
                        <Checkbox checked={!!s.types?.includes(t.name)} disabled={disabled} onCheckedChange={(c) => set(d.name, { types: c === true ? [...(s.types ?? []), t.name] : (s.types ?? []).filter((x) => x !== t.name) })} aria-label={`${t.title ?? t.name} in ${d.name}`} />
                        {t.title ?? t.name}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
            </div>
          )
        })}
      </div>
    </SectionCard>
  )
}

/**
 * TES-773: what happens to an agent's suggested edit of a document, per type and field. Show (the default) leaves it a
 * proposal in Tasks; Hide drops it; Apply writes it into the draft at once (revertible from the run). The most specific
 * rule wins. New documents, schema changes and replays are always shown.
 */
function SuggestionsCard({ ctx, rules, onChange, disabled }: { ctx: AiProjectCtx; rules: SuggestionRule[]; onChange: (r: SuggestionRule[]) => void; disabled: boolean }) {
  const setAt = (i: number, patch: Partial<SuggestionRule>) => onChange(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  // TES-844: the rules cover custom agents only; a rule names one of them or every one.
  const agents = useAgents(ctx.pid)
  const custom = (agents.data ?? []).filter((a) => a.kind === 'custom')
  return (
    <Part title={<CardTitle icon={ListChecks} owner="project">Agent suggestions</CardTitle>}
      description="What happens when a custom agent suggests an edit: Show leaves a proposal in All tasks, Hide drops it, Apply writes it into the draft at once. The most specific rule wins. New documents, schema changes and the assistant's proposals always wait for a person.">
      <div className="space-y-3" data-testid="ai-suggestions">
        {rules.length === 0 ? <p className="text-sm text-muted-foreground" data-testid="ai-suggestions-empty">No rules: every suggestion of a custom agent is shown as a proposal.</p> : (
          <ul className="divide-y rounded-lg border">
            {rules.map((r, i) => (
              <li key={i} className="grid items-center gap-2 px-3 py-2 sm:grid-cols-[11rem_10rem_minmax(0,1fr)_10rem_auto]" data-testid="ai-suggestion-rule">
                <Select value={r.agent ?? '*'} onValueChange={(v) => setAt(i, { agent: v })} disabled={disabled}>
                  <SelectTrigger className="w-full" aria-label={`Rule ${i + 1}: agent`} data-testid="ai-suggestion-agent"><SelectValue /></SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="*">Every custom agent</SelectItem>
                    {custom.map((a) => <SelectItem key={a.slug} value={a.slug}>{a.name}</SelectItem>)}
                    {r.agent && r.agent !== '*' && !custom.some((a) => a.slug === r.agent) && <SelectItem value={r.agent}>{r.agent}</SelectItem>}
                  </SelectContent>
                </Select>
                <Select value={r.type} onValueChange={(v) => setAt(i, { type: v })} disabled={disabled}>
                  <SelectTrigger className="w-full" aria-label={`Rule ${i + 1}: document type`}><SelectValue /></SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="*">Every type</SelectItem>
                    {ctx.types.map((t) => <SelectItem key={t.name} value={t.name}>{t.title ?? t.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Input value={r.field === '*' ? '' : r.field} onChange={(e) => setAt(i, { field: e.target.value })} placeholder="Every field" className="font-mono text-[13px]" disabled={disabled} aria-label={`Rule ${i + 1}: field`} data-testid="ai-suggestion-field" />
                <Select value={r.mode} onValueChange={(v) => setAt(i, { mode: v as SuggestionMode })} disabled={disabled}>
                  <SelectTrigger className="w-full" aria-label={`Rule ${i + 1}: what happens`} data-testid="ai-suggestion-mode"><SelectValue /></SelectTrigger>
                  <SelectContent position="popper">{(['show', 'hide', 'apply'] as const).map((m) => <SelectItem key={m} value={m}>{SUGGESTION_MODE_LABEL[m]}</SelectItem>)}</SelectContent>
                </Select>
                <Button type="button" variant="ghost" size="icon-sm" onClick={() => onChange(rules.filter((_, j) => j !== i))} disabled={disabled} aria-label={`Remove rule ${i + 1}`}><Trash2 /></Button>
              </li>
            ))}
          </ul>
        )}
        {!disabled && <Button type="button" size="sm" variant="outline" onClick={() => onChange([...rules, { type: '*', field: '*', mode: 'show', agent: '*' }])} disabled={rules.length >= 50} data-testid="ai-suggestion-add"><Plus />Add a rule</Button>}
        <p className="text-xs text-muted-foreground">Apply needs an agent that may write the type, and never applies a change that waits for a person (its “Ask a person first” list) or a run that read untrusted content.</p>
      </div>
    </Part>
  )
}

/** The project's five latest AI calls, compact. */
function LatestCalls({ scope }: { scope: AiScope }) {
  const q = useQuery({ queryKey: [...aiKeys.scope(scope), 'latest'], queryFn: () => aiLogApi(scope).calls({ range: '90d' }, { page: 1, pageSize: 5 }), retry: false, staleTime: 15_000 })
  if (q.isLoading) return <Skeleton className="h-28 rounded-lg" />
  if (q.error) return <ErrorState size="compact" title="The latest calls could not be loaded" error={q.error} onRetry={() => q.refetch()} />
  const calls = q.data?.calls ?? []
  return (
    <div className="space-y-1.5">
      <h3 className="text-xs font-medium text-muted-foreground">Latest calls</h3>
      {calls.length === 0 ? <EmptyState variant="card" size="compact" data-testid="ai-latest-empty" title="No AI calls in the last 90 days." /> : (
        <ul className="divide-y rounded-lg border" data-testid="ai-latest-calls">
          {calls.map((c) => (
            <li key={c.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2 text-sm" data-testid="ai-latest-call">
              <span className="min-w-0 flex-1 truncate"><span className="font-medium">{c.principal.label ?? c.principal.id ?? c.principal.kind}</span> <span className="text-xs text-muted-foreground">{featureLabel(c.feature)}</span></span>
              <span className="max-w-[12rem] truncate font-mono text-xs text-muted-foreground">{c.modelAnswered ?? c.modelRequested ?? ''}</span>
              <span className="text-xs text-muted-foreground tabular-nums">{fmtUsd(c.costUsd)}</span>
              <span className="text-xs text-muted-foreground" title={c.ts}>{ago(c.ts)}</span>
              <AiStatusBadge status={c.status} className="h-5 px-1.5 text-[11px]" />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
