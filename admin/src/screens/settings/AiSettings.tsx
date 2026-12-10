// 0.37 (TES-374): project Settings › AI. TES-626: four tabs, nothing removed:
//  - Settings: the state (on or off, decided by an instance admin, and who to ask), then the project's AI form shared with
//    Server admin › AI › Projects › a project (components/ai/ProjectAiForm.tsx, 0.38 TES-383): access and roles, models, budget
//    and usage, the assistant, knowledge sources and the AI log. Project admins edit roles, the assistant and knowledge;
//    the instance admins' cards are read-only for them.
//  - Instructions (TES-551 W-G2): the project's, its datasets' and its agents', with what it inherits. Project admins
//    open the Effective prompt from it (settings/ai/instructions/prompt, ?surface=, ?dataset=, ?agent=).
//  - Agents (TES-551 M2): the built-in assistant and actions and the custom agents (the agents module) with the project's
//    kill switch; an agent opens on settings/ai/agents/<slug> (new: …/agents/new), with its eval cases and eval runs
//    (TES-551 M5; ?evalRun=<id>, ?fromRun=<run id>).
//  - Activity: the usage (by day, model, feature, person; cost and prompt cache per agent) on top, then one list of
//    runs, calls or conversations (?show=runs|calls|conversations; components/ai/AiActivity). Each has its detail page,
//    settings/ai/activity/<id> (run_, aic_ or conv_; components/ai/agents/RunPage, AiCallPage, AiConversationPage).
// API: GET/PATCH /v1/projects/:pid/ai, …/ai/test, …/ai/usage, …/ai/calls[/:id], …/ai/runs[/:id]; A1: /p/:pid/v1/ai/assistant/prompt and conversations.
import { useMemo, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import { CircleAlert, CircleCheck, Lock, SearchX, ServerCog } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { documentTypes } from '@/lib/schema'
import { fmtUsd, PERIOD_NOUN, REASON_LABEL, resetAtText, untilText, useProjectAi, type AiScope, type ProjectAiView } from '@/lib/ai-governance'
import { aiActivityKindOf, searchWithout, type AiActivityKind } from '@/lib/detail-pages'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'
import { BackLink, DetailHeader, DetailMissing } from '@/components/app/detail-page'
import { AiCallPage, type AiPaths } from '@/components/ai/AiCallPage'
import { AiConversationPage } from '@/components/ai/AiConversationPage'
import { AiActivityView } from '@/components/ai/AiActivity'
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

export type AiTab = 'settings' | 'instructions' | 'agents' | 'activity'

export function AiSettings({ tab, item }: { tab: AiTab; item?: string }) {
  const p = useProject()
  const scope: AiScope = { kind: 'project', pid: p.pid, dataset: p.ds }
  const activity = p.to('settings', 'ai', 'activity')
  const paths: AiPaths = { activity }
  if (item && tab === 'activity') {
    const kind = aiActivityKindOf(item)
    if (kind === 'runs') return <RunPage key={item} id={item} activityPath={activity} />
    if (kind === 'calls') return <AiCallPage key={item} scope={scope} id={item} paths={paths} />
    if (kind === 'conversations') return <AiConversationPage key={item} scope={scope} id={item} paths={paths} />
    return <UnknownActivity activity={activity} />
  }
  if (item && tab === 'agents') return <AgentEditorPage key={item} id={item} />
  if (item && tab === 'instructions') return <PromptPage />
  if (tab === 'instructions') return <InstructionsTab />
  if (tab === 'agents') {
    return (
      <div className="space-y-6">
        <SettingsHeader title="Agents" description="The project's AI agents: the built-in assistant and AI actions, and custom agents that work in the background with their own instructions, tools, role, autonomy, budget and eval cases." />
        <ReadOnlyNotice />
        <CustomAgentsSection />
        <AgentsView previewTo={p.can('admin') ? (a) => `${p.to('settings', 'ai', 'instructions', 'prompt')}${a.kind === 'actions' ? '?surface=action' : ''}` : undefined} />
        <AssistantEvals />
      </div>
    )
  }
  if (tab === 'activity') return <ActivityTab />
  return <AiSettingsTab />
}

// ------------------------------------------------------------------------------------------------ the Activity tab
/** The lists a person sees: their own runs (every run for admins), the calls (admin or activity:read), the conversations (admin). */
function activityKinds(can: (perm: string) => boolean): AiActivityKind[] {
  return ['runs', ...(can('admin') || can('activity:read') ? ['calls' as const] : []), ...(can('admin') ? ['conversations' as const] : [])]
}

function ActivityTab() {
  const p = useProject()
  const { me } = useAuth()
  const instanceAdmin = !!me?.user.isInstanceAdmin
  const can = (perm: string) => instanceAdmin || p.can(perm as Parameters<typeof p.can>[0])
  return (
    <div className="space-y-6">
      <SettingsHeader title="AI activity" description="What AI did in this project: tokens and cost over time, then every agent run, model call and assistant conversation, each on its own page." />
      <AiActivityView scope={{ kind: 'project', pid: p.pid, dataset: p.ds }} activity={p.to('settings', 'ai', 'activity')} kinds={activityKinds(can)} usage={can('admin') || can('analytics:read')} />
    </div>
  )
}

function UnknownActivity({ activity }: { activity: string }) {
  const back = <BackLink to={activity} testId="ai-activity-back">AI activity</BackLink>
  return (
    <DetailMissing back={back} testId="ai-activity-unknown" missing icon={SearchX} heading="AI activity" title="Nothing here has this ID" backTo={activity} backLabel="Back to AI activity">
      Runs start with run_, AI calls with aic_ and conversations with conv_.
    </DetailMissing>
  )
}

// ------------------------------------------------------------------------------------------------ the Effective prompt
/** settings/ai/instructions/prompt: what a model receives on each surface (project admins), opened from Instructions or an agent. */
function PromptPage() {
  const p = useProject()
  const { search } = useLocation()
  const list = p.to('settings', 'ai', 'instructions')
  const back = <BackLink to={`${list}${searchWithout(search, ['surface', 'agent', 'document', 'as'])}`} testId="prompt-back">Instructions</BackLink>
  if (!p.can('admin')) {
    return (
      <DetailMissing back={back} testId="prompt-page" missing icon={Lock} heading="Effective prompt" title="Only project admins see the effective prompt" backTo={list} backLabel="Back to Instructions">
        It shows every instruction a model receives here, including the preferences of the person an admin previews as.
      </DetailMissing>
    )
  }
  return (
    <div className="space-y-6" data-testid="prompt-page">
      <DetailHeader back={back} title="Effective prompt" subtitle="What a model receives on each AI surface, part by part, with the instruction, level and version each part comes from. No model is called." />
      <PromptPreviewView instructionHref={(id, ds) => `${list}?open=${encodeURIComponent(id)}${ds !== p.ds ? `&dataset=${encodeURIComponent(ds)}` : ''}`} />
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ the Instructions tab
function InstructionsTab() {
  const p = useProject()
  // TES-551 (W-G2): ?dataset= (from a link of the effective prompt) picks the dataset the list is seen from.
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
      <SettingsHeader title="AI" description="Whether this project uses AI, which roles may use it, its models and budget, and what the assistant may read as knowledge. Instructions, the agents and the activity have their own tabs." />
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

/** On or off, who decides, and what it means for the person looking. */
function StateBanner({ view: v }: { view: ProjectAiView }) {
  const p = useProject()
  const e = v.effective
  const s = v.settings
  const instanceLink = e.isInstanceAdmin && <Button asChild size="sm" variant="outline" className="mt-3 no-underline!"><Link to={`/instance/ai/projects/${encodeURIComponent(p.pid)}`} data-testid="ai-open-instance-detail">Server admin › AI › Projects › {p.project.name}</Link></Button>
  if (!e.available) {
    return (
      <Alert data-testid="ai-state" data-state="unavailable"><ServerCog /><AlertTitle>No language model on this server</AlertTitle>
        <AlertDescription><p>{e.reason === 'llm_not_configured' && e.message ? e.message : 'AI features are unavailable until an instance admin sets up a provider in Server admin › AI.'}</p>
          {e.isInstanceAdmin ? <Button asChild size="sm" variant="outline" className="no-underline!"><Link to="/instance/ai">Set up providers</Link></Button> : <p className="text-muted-foreground">Ask an instance admin (the people who run this Separe server).</p>}</AlertDescription></Alert>
    )
  }
  if (!s.enabled) {
    return (
      <Alert data-testid="ai-state" data-state="off"><CircleAlert /><AlertTitle>AI is off for this project</AlertTitle>
        <AlertDescription>
          <p>An instance admin decides whether a project uses AI, with which models and within which budget. {e.isInstanceAdmin ? 'You are one: turn it on below.' : 'Ask an instance admin (the people who run this Separe server) to turn it on in Server admin › AI › Projects.'}</p>
          {e.isInstanceAdmin && <p className="text-muted-foreground">Until then only instance admins use AI here.</p>}
        </AlertDescription></Alert>
    )
  }
  const u = v.usage
  const over = u.over
  const models = e.models.map((m) => m.model ?? m.key).filter(Boolean) as string[]
  return (
    <Alert data-testid="ai-state" data-state={over ? 'budget' : 'on'} className={over ? 'border-amber-500/40 bg-amber-500/5' : 'border-emerald-500/30 bg-emerald-500/5'}>
      {over ? <CircleAlert className="text-amber-600" /> : <CircleCheck className="text-emerald-600" />}
      <AlertTitle>{over ? `AI is on, but the budget for ${PERIOD_NOUN[u.period]} is spent` : 'AI is on for this project'}</AlertTitle>
      <AlertDescription>
        <p className="mb-1!">Models: {e.source === 'project' ? 'a custom set, ' : 'the instance default, '}{models.length > 2 ? `${models[0]} + ${models.length - 1} fallbacks` : models.join(' → ') || 'none'}. {u.limitUsd === null ? 'No budget limit.' : `Budget ${fmtUsd(u.limitUsd)} per ${u.period}.`}</p>
        <p className="mb-0! text-muted-foreground" data-testid="ai-state-you">{e.canUse ? 'You can use AI here.' : `You cannot use AI here: ${e.reason ? REASON_LABEL[e.reason]?.toLowerCase() ?? e.message : e.message}.`}{over && ` AI resumes ${untilText(u.resetsAt)} (${resetAtText(u.resetsAt)}), or when an instance admin raises the limit.`}</p>
        {instanceLink}
      </AlertDescription>
    </Alert>
  )
}
