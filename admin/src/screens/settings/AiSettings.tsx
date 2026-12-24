// 0.37 (TES-374): project Settings › AI. Five tabs:
//  - Settings: the state (on or off, decided by an instance admin, and who to ask), then the project's AI form shared with
//    Server admin › AI › Projects › a project (components/ai/ProjectAiForm.tsx, 0.38 TES-383): access and roles, models, budget
//    and usage, the assistant, knowledge sources and the AI log. Project admins edit roles, the assistant and knowledge;
//    the instance admins' cards are read-only for them.
//  - Instructions (TES-551 W-G2): the project's, its datasets' and its agents', with what it inherits. Project admins
//    open the Prompt preview from it (settings/ai/instructions/prompt, ?surface=, ?dataset=, ?agent=).
//  - Agents (TES-551 M2): the built-in assistant and actions and the custom agents (the agents module) with the project's
//    kill switch; an agent opens on settings/ai/agents/<slug> (new: …/agents/new), with its eval cases and eval runs
//    (TES-551 M5; ?evalRun=<id>, ?fromRun=<run id>).
//  - Usage (admin or analytics:read): tiles against the period before, cost and tokens over time, the breakdowns, the
//    budget, and cost and prompt cache per agent (components/ai/AiUsage), with the server's Server admin › AI › Usage.
//  - Calls: one list of calls, conversations or runs (?show=calls|conversations|runs; components/ai/AiCalls). Each has its
//    detail page, settings/ai/calls/<id> (aic_, conv_ or run_; components/ai/AiCallPage, AiConversationPage, agents/RunPage).
// API: GET/PATCH /v1/projects/:pid/ai, …/ai/test, …/ai/usage, …/ai/calls[/facets|/:id], …/ai/runs[/:id]; A1: /p/:pid/v1/ai/assistant/prompt and conversations.
import { lazy, Suspense, useMemo, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { CircleAlert, Lock, SearchX, ServerCog } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { documentTypes } from '@/lib/schema'
import { fmtUsd, PERIOD_NOUN, REASON_LABEL, resetAtText, untilText, useProjectAi, type AiScope, type ProjectAiView } from '@/lib/ai-governance'
import { aiActivityKindOf, searchWithout, type AiActivityKind } from '@/lib/detail-pages'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Notice } from '@/components/app/Notice'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'
import { BackLink, DetailHeader, DetailMissing } from '@/components/app/detail-page'
import { AiCallPage, type AiPaths } from '@/components/ai/AiCallPage'
import { AiConversationPage } from '@/components/ai/AiConversationPage'
import { AiCallsView } from '@/components/ai/AiCalls'
import { ProjectAiForm, type AiProjectCtx } from '@/components/ai/ProjectAiForm'
import { InstructionsView } from '@/components/ai/instructions/InstructionsView'
import { AgentsView } from '@/components/ai/instructions/AgentsView'
import { PromptPreviewView } from '@/components/ai/instructions/PromptPreviewView'
import { useProjectInfo } from '@/components/ai/instructions/project'
import { useOrganizations } from '@/lib/organizations'
import { CustomAgentsSection } from '@/components/ai/agents/CustomAgents'
import { AgentEditorPage } from '@/components/ai/agents/AgentEditorPage'
import { RunPage } from '@/components/ai/agents/RunPage'
import { AssistantEvals } from '@/components/ai/evals/EvalsView'
import { ReadOnlyNotice, SettingsHeader } from './shared'
// The charts load with the tab that shows them.
const AiUsageView = lazy(() => import('@/components/ai/AiUsage').then((m) => ({ default: m.AiUsageView })))

export type AiTab = 'settings' | 'instructions' | 'agents' | 'usage' | 'calls'

export function AiSettings({ tab, item }: { tab: AiTab; item?: string }) {
  const p = useProject()
  const scope: AiScope = { kind: 'project', pid: p.pid, dataset: p.ds }
  const calls = p.to('settings', 'ai', 'calls')
  const paths: AiPaths = { calls }
  if (item && tab === 'calls') {
    const kind = aiActivityKindOf(item)
    if (kind === 'runs') return <RunPage key={item} id={item} listPath={calls} />
    if (kind === 'calls') return <AiCallPage key={item} scope={scope} id={item} paths={paths} />
    if (kind === 'conversations') return <AiConversationPage key={item} scope={scope} id={item} paths={paths} />
    return <UnknownActivity calls={calls} />
  }
  if (item && tab === 'agents') return <AgentEditorPage key={item} id={item} />
  if (item && tab === 'instructions') return <PromptPage />
  if (tab === 'instructions') return <InstructionsTab />
  if (tab === 'agents') {
    return (
      <div className="space-y-6">
        <SettingsHeader title="Agents" description={<>Separe's own AI agents: the built-in assistant and AI actions, and custom agents that work in the background with their own instructions, tools, role, autonomy, budget and eval cases. To connect an agent you already use, such as Claude Code or Cursor, open <Link to={`${p.to('settings', 'api', 'connections')}#connect-agent`} className="underline underline-offset-4" data-testid="agents-connect">API › Connections</Link>.</>} />
        <ReadOnlyNotice />
        <CustomAgentsSection />
        <AgentsView previewTo={p.can('admin') ? (a) => `${p.to('settings', 'ai', 'instructions', 'prompt')}${a.kind === 'actions' ? '?surface=action' : ''}` : undefined} />
        <AssistantEvals />
      </div>
    )
  }
  if (tab === 'usage') return <UsageTab />
  if (tab === 'calls') return <CallsTab />
  return <AiSettingsTab />
}

// ------------------------------------------------------------------------------------------------ Usage and Calls
/** The lists a person sees: the calls (admin or activity:read), the conversations (admin), their own runs (every run for admins). */
function callKinds(can: (perm: string) => boolean): AiActivityKind[] {
  return [...(can('admin') || can('activity:read') ? ['calls' as const] : []), ...(can('admin') ? ['conversations' as const] : []), 'runs']
}
function useCan() {
  const p = useProject()
  const { me } = useAuth()
  const instanceAdmin = !!me?.user.isInstanceAdmin
  return (perm: string) => instanceAdmin || p.can(perm as Parameters<typeof p.can>[0])
}

function UsageTab() {
  const p = useProject()
  return (
    <div className="space-y-6">
      <SettingsHeader title="AI usage" description="What AI cost and did in this project: cost, calls, tokens and latency against the period before, over time, by model, feature, person or agent, and per agent with its prompt cache." />
      <Suspense fallback={<Skeleton className="h-96 rounded-xl" />}><AiUsageView scope={{ kind: 'project', pid: p.pid, dataset: p.ds }} callsPath={p.to('settings', 'ai', 'calls')} /></Suspense>
    </div>
  )
}

function CallsTab() {
  const p = useProject()
  const can = useCan()
  return (
    <div className="space-y-6">
      <SettingsHeader title="AI calls" description="Every model call, assistant conversation and agent run of this project, each on its own page." />
      <AiCallsView scope={{ kind: 'project', pid: p.pid, dataset: p.ds }} path={p.to('settings', 'ai', 'calls')} kinds={callKinds(can)} />
    </div>
  )
}

function UnknownActivity({ calls }: { calls: string }) {
  const back = <BackLink to={calls} testId="ai-calls-back">AI calls</BackLink>
  return (
    <DetailMissing back={back} testId="ai-calls-unknown" missing icon={SearchX} heading="AI calls" title="Nothing here has this ID" backTo={calls} backLabel="Back to AI calls">
      Runs start with run_, AI calls with aic_ and conversations with conv_.
    </DetailMissing>
  )
}

// ------------------------------------------------------------------------------------------------ the Prompt preview
/** settings/ai/instructions/prompt: what a model receives on each surface (project admins), opened from Instructions or an agent. */
function PromptPage() {
  const p = useProject()
  const { search } = useLocation()
  const list = p.to('settings', 'ai', 'instructions')
  const back = <BackLink to={`${list}${searchWithout(search, ['surface', 'agent', 'document', 'as'])}`} testId="prompt-back">Instructions</BackLink>
  if (!p.can('admin')) {
    return (
      <DetailMissing back={back} testId="prompt-page" missing icon={Lock} heading="Prompt preview" title="Only project admins see the prompt preview" backTo={list} backLabel="Back to Instructions">
        It shows every instruction a model receives here, including the preferences of the person an admin previews as.
      </DetailMissing>
    )
  }
  return (
    <div className="space-y-6" data-testid="prompt-page">
      <DetailHeader back={back} title="Prompt preview" subtitle="What a model receives on each AI surface, part by part, with the instruction, level and version each part comes from. No model is called." />
      <PromptPreviewView instructionHref={(id, ds) => `${list}?open=${encodeURIComponent(id)}${ds !== p.ds ? `&dataset=${encodeURIComponent(ds)}` : ''}`} />
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ the Instructions tab
function InstructionsTab() {
  const p = useProject()
  // TES-551 (W-G2): ?dataset= (from a link of the prompt preview) picks the dataset the list is seen from.
  const [params, setParams] = useSearchParams()
  const asked = params.get('dataset')
  const [dataset, setDatasetState] = useState(asked && p.datasets.some((d) => d.name === asked) ? asked : p.ds)
  const setDataset = (ds: string) => {
    setDatasetState(ds)
    setParams((cur) => { const x = new URLSearchParams(cur); if (ds === p.ds) x.delete('dataset'); else x.set('dataset', ds); return x }, { replace: true })
  }
  const { info, agentsError } = useProjectInfo(dataset)
  const orgs = useOrganizations()
  const orgName = orgs.orgs.find((o) => o.id === p.project.organizationId)?.name
  const admin = p.can('admin')
  return (
    <div className="space-y-6">
      <SettingsHeader title="Instructions" description="How to write and work here. Every AI in this project gets them: the assistant, AI actions, automations, translation, plugins and agents over MCP. The server's and the organization's come first, then the project's, its datasets' and its agents'." />
      <ReadOnlyNotice />
      {agentsError && !info ? <ErrorState error={agentsError} />
        : !info ? <div className="space-y-4" aria-busy="true"><Skeleton className="h-9 w-full max-w-xl" /><Skeleton className="h-40 rounded-xl" /></div>
        : <InstructionsView scope={{ kind: 'project', pid: p.pid }} canWrite={admin && !p.project.archivedAt} project={info} onDataset={setDataset} orgName={orgName}
            previewTo={admin ? `${p.to('settings', 'ai', 'instructions', 'prompt')}${dataset !== p.ds ? `?dataset=${encodeURIComponent(dataset)}` : ''}` : undefined} />}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ the Settings tab
function AiSettingsTab() {
  const p = useProject()
  const q = useProjectAi(p.pid)
  return (
    <div className="space-y-6">
      <SettingsHeader title="AI" description="Whether this project uses AI, which roles may use it, its models and budget, and what the assistant may read as knowledge. Instructions, the agents, the usage and the calls have their own tabs." />
      <ReadOnlyNotice />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !q.data ? <div className="space-y-4" aria-busy="true"><Skeleton className="h-20 rounded-xl" /><Skeleton className="h-56 rounded-xl" /><Skeleton className="h-72 rounded-xl" /></div>
        : <Loaded view={q.data} />}
    </div>
  )
}

function Loaded({ view: v }: { view: ProjectAiView }) {
  const p = useProject()
  const { me } = useAuth()
  const instanceAdmin = !!me?.user.isInstanceAdmin
  const ctx: AiProjectCtx = useMemo(() => ({
    pid: p.pid, name: p.project.name, dataset: p.ds, datasets: p.datasets, types: documentTypes(p.schema),
    canLog: p.can('admin') || p.can('activity:read') || instanceAdmin, canUsage: p.can('admin') || p.can('analytics:read') || instanceAdmin,
  }), [p, instanceAdmin])
  return (
    <>
      <StateBanner view={v} />
      <ProjectAiForm view={v} ctx={ctx} audience="project" key={JSON.stringify(v.settings)} />
    </>
  )
}

/** Off, unavailable, over budget or not for this person: who decides and what it means (TES-825: nothing while it is on and usable). */
function StateBanner({ view: v }: { view: ProjectAiView }) {
  const p = useProject()
  const e = v.effective
  const s = v.settings
  const byOrganization = e.source === 'organization' // TES-864: its administrators fix it, and the server's permission is not asked
  const instanceLink = e.isInstanceAdmin && <Button asChild size="sm" variant="outline" className="mt-3 no-underline!"><Link to={`/instance/ai/projects/${encodeURIComponent(p.pid)}`} data-testid="ai-open-instance-detail">Server admin › AI › Projects › {p.project.name}</Link></Button>
  if (!e.available) {
    return (
      <Alert data-testid="ai-state" data-state="unavailable"><ServerCog /><AlertTitle>{byOrganization ? 'The organization’s AI connection does not work' : e.source === 'project' ? 'The project’s own models do not work' : 'No language model on this server'}</AlertTitle>
        <AlertDescription>{byOrganization ? <><p>{e.message ?? 'AI features are unavailable until it works again.'}</p><p className="text-muted-foreground">An administrator of the organization checks it in Organization settings › AI › Connections.</p></>
            : e.source === 'project' ? <><p>{e.message ?? 'None of their connections is set up in Server admin › AI.'}</p>{instanceLink || <p className="text-muted-foreground">Ask an instance admin (the people who run this Separe server) to choose the models again.</p>}</>
            : e.isInstanceAdmin ? <><p>Add one in Server admin › AI to use AI here: a provider with a key, or Ollama on your own server.</p><Button asChild size="sm" variant="outline" className="no-underline!"><Link to="/instance/ai">Add a model</Link></Button></>
              : <p>Ask an instance admin (the people who run this Separe server) to add one in Server admin › AI.</p>}</AlertDescription></Alert>
    )
  }
  if (!s.enabled && !byOrganization) {
    return (
      <Alert data-testid="ai-state" data-state="off"><CircleAlert /><AlertTitle>This project may not use the server's models yet</AlertTitle>
        <AlertDescription>
          <p>An instance admin decides whether a project may use the server's models, which ones and within which budget. {e.isInstanceAdmin ? 'You are one: allow it below.' : 'Ask an instance admin (the people who run this Separe server) to allow it in Server admin › AI › Projects, or an administrator of the organization to add an AI connection.'}</p>
          {e.isInstanceAdmin && <p className="text-muted-foreground">Until then only instance admins use AI here.</p>}
        </AlertDescription></Alert>
    )
  }
  const u = v.usage
  const over = u.over
  // TES-825: while AI is on and usable, the switch, models and budget below say it all: no callout repeats them.
  if (!over && e.canUse) return null
  const capped = !over && e.reason === 'ai_budget_exceeded' // TES-864: the organization's cap; its hint says when AI resumes and who raises it
  const models = e.models.map((m) => m.model ?? m.key).filter(Boolean) as string[]
  return (
    <Notice tone={over || capped ? 'warn' : 'ok'} title={over ? `AI is on, but the budget for ${PERIOD_NOUN[u.period]} is spent` : capped ? 'AI is on, but the organization’s spending cap is reached' : 'AI is on for this project'} data-testid="ai-state" data-state={over ? 'budget' : capped ? 'organization-cap' : 'on'}>
        <p>Models: {e.source === 'project' ? 'its own, ' : byOrganization ? 'the organization’s connection, ' : 'the server’s, '}{models.length > 2 ? `${models[0]} + ${models.length - 1} fallbacks` : models.join(' → ') || 'none'}. {u.limitUsd === null ? 'No budget limit.' : `Budget ${fmtUsd(u.limitUsd)} per ${u.period}.`}</p>
        {!capped && <p data-testid="ai-state-you">{e.canUse ? 'You can use AI here.' : `You cannot use AI here: ${e.reason ? REASON_LABEL[e.reason]?.toLowerCase() ?? e.message : e.message}.`}{over && ` AI resumes ${untilText(u.resetsAt)} (${resetAtText(u.resetsAt)}), or when an instance admin raises the limit.`}</p>}
        {capped && e.hint && <p className="text-muted-foreground">{e.hint}.</p>}
        {!capped && instanceLink}
    </Notice>
  )
}
