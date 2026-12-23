// 0.21 (WS-W) / 0.22 (TES-336): Server admin › AI. The server's LLM (AI actions, AI steps in automations, AI translation and
// plugins such as SEO insights), built like Server admin › Email:
//  - providers: Anthropic, OpenAI, OpenRouter or a custom OpenAI-compatible endpoint, each with its own form, a sealed
//    key (custom endpoints also sealed extra headers) and "Check key", which lists its models for free;
//  - models: the main model, then fallbacks tried in order when a provider fails; per model "Accepts images" and an
//    optional price per million tokens (OpenRouter reports the cost itself);
//  - Use for (TES-520): per purpose (the assistant, translation) "Default model" or a chain of its own, edited with
//    the same rows as the default chain and saved with it;
//  - Test connection makes one tiny call per model and shows each model's time and answer, without saving; Save tests
//    first and applies at once, without a restart.
// API: GET|PUT|DELETE /v1/instance/ai, POST /v1/instance/ai/test, POST /v1/instance/ai/models.
// 0.37 (TES-374): this is the Providers sub-page; Projects, Instructions (TES-551), Usage and Calls are the others. Usage
// is what AI cost and did on the whole server (components/ai/AiUsage); Calls lists every call to a language model and
// every assistant conversation (?show=calls|conversations; components/ai/AiCalls), each on its own page
// (/instance/ai/calls/<id>). Both read the same filters from the URL (components/ai/filters), so a link from Usage to
// Calls keeps them.
// TES-551 (M5): the Providers page ends with the trace export (components/ai/TraceExportCard).
import { lazy, Suspense, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import { orgSettingsPath, useCurrentOrg } from '@/lib/organizations'
import { Bot } from 'lucide-react'
import { useInstanceModuleOn } from '@/lib/modules'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { PageHeader } from '@/components/app/common'
import { LlmConnections } from './LlmConnections' // TES-864: shared with Organization settings › AI › Connections
import { InstanceAiProjects } from './InstanceAiProjects' // 0.37 (TES-374)
import { InstanceAiProjectDetail } from './InstanceAiProjectDetail' // 0.38 (TES-383)
import { PersonasView } from '@/components/ai/personas/PersonasView' // TES-777
import { InstructionsView } from '@/components/ai/instructions/InstructionsView' // TES-551 (W-G2)
import { AiCallsView } from '@/components/ai/AiCalls'
import { AiCallPage, type AiPaths } from '@/components/ai/AiCallPage'
import { AiConversationPage } from '@/components/ai/AiConversationPage'
import { aiActivityKindOf } from '@/lib/detail-pages'
import { PauseCard } from '@/components/ai/agents/parts' // TES-551 (M2)
import { TraceExportCard } from '@/components/ai/TraceExportCard' // TES-551 (M5)
import { pauseApi, pauseKey } from '@/lib/ai-agents'
import { adminHref, useAdminSub } from './nav'
import { AdminSubNav } from './AdminSubNav'
// The charts load with the page that shows them.
const AiUsageView = lazy(() => import('@/components/ai/AiUsage').then((m) => ({ default: m.AiUsageView })))

/**
 * 0.37 (TES-374): Server admin › AI has sub-pages (nav.ts `subs`): Providers (this page's form, the default), Projects,
 * Instructions, Usage and Calls. The sidebar lists them under AI; below lg a strip of links does.
 */
export function InstanceAiPanel() {
  const sub = useAdminSub() ?? 'providers'
  const detail = decodeURIComponent(useLocation().pathname.split('/')[4] ?? '')
  // 0.38 (TES-383): /instance/ai/projects/<project>: everything about one project's AI on one page.
  if (sub === 'projects' && detail) return <InstanceAiProjectDetail pid={detail} />
  // /instance/ai/calls/<id>: one call (aic_…) or one conversation (conv_…).
  if (sub === 'calls' && detail) {
    const kind = aiActivityKindOf(detail)
    if (kind === 'conversations') return <AiConversationPage key={detail} scope={INSTANCE} id={detail} paths={INSTANCE_PATHS} />
    return <AiCallPage key={detail} scope={INSTANCE} id={detail} paths={INSTANCE_PATHS} />
  }
  const page = AI_PAGES[sub] ?? AI_PAGES.providers
  return (
    <>
      <PageHeader title={page.title} description={page.description} />
      <AdminSubNav item="ai" current={sub} label="AI pages" />
      {page.render()}
    </>
  )
}

const INSTANCE = { kind: 'instance' } as const
const INSTANCE_PATHS: AiPaths = { calls: adminHref('ai', 'calls') }
const AI_PAGES: Record<string, { title: string; description: string; render: () => ReactNode }> = {
  providers: { title: 'AI', description: 'The language models this server uses for AI actions, the assistant, AI steps in automations, AI translation, saved AI actions and plugins such as SEO insights. Projects use them as chosen in AI › Projects; keys are never shown again.', render: () => <ProvidersPage /> },
  projects: { title: 'AI projects', description: 'Which projects may use AI, with which models, within which budget, and how long their AI log is kept. Open a project for all of its AI settings.', render: () => <InstanceAiProjects /> },
  // TES-551 (W-G2): the server's instructions, first in every project's prompts (locked ones as binding policy).
  instructions: { title: 'AI instructions', description: 'Instructions every project on this server follows, before its organization’s and its own: plain language, legal lines, what never to write. Lock one to make it binding policy that no project can replace.', render: () => <InstructionsView scope={{ kind: 'instance' }} canWrite /> },
  personas: { title: 'AI personas', description: 'How the assistant answers, in every project and outside projects: Separe, Short, Detailed, Technical and the server’s own. Organizations and projects may switch them off and add their own.', render: () => <PersonasView scope={{ kind: 'instance' }} canWrite instructionsTo={adminHref('ai', 'instructions')} /> }, // TES-777
  // TES-823: "Pause all agents" sits with the agents at every level: here, Organization settings › AI › Agents and a project's Settings › AI › Agents.
  agents: { title: 'AI agents', description: 'Pause every custom agent on this server at once. Projects build their agents in Settings › AI › Agents; organizations keep templates in their AI settings.', render: () => <AgentsPage /> },
  usage: { title: 'AI usage', description: 'What AI cost and did on this server: cost, calls, tokens and latency against the period before, over time, and by model, feature, person or agent, and project.',
    render: () => <Suspense fallback={<Skeleton className="h-96 rounded-xl" />}><AiUsageView scope={INSTANCE} callsPath={INSTANCE_PATHS.calls} /></Suspense> },
  calls: { title: 'AI calls', description: 'Every call to a language model and every assistant conversation on this server, with their filters. Each call and conversation you open is recorded in the activity log.',
    render: () => <AiCallsView scope={INSTANCE} path={INSTANCE_PATHS.calls} kinds={['calls', 'conversations']} /> },
}


/** TES-551 (M2): the server's kill switch of custom AI agents. */
function AgentsPage() {
  const agentsOn = useInstanceModuleOn('agents')
  return (
    <div className="space-y-4">
      {agentsOn === false && (
        <Alert data-testid="instance-agents-module-off"><Bot /><AlertTitle>The AI agents module is off</AlertTitle>
          <AlertDescription>No custom agent runs on this server now. The switch below still holds when the module is turned on again in Modules & plugins.</AlertDescription></Alert>
      )}
      <PauseCard scopeLabel="every project on this server" queryKey={pauseKey('instance')} get={() => pauseApi('instance').get()} set={(x) => pauseApi('instance').set(x)} canWrite testId="instance-agents-pause" />
    </div>
  )
}

/** The server's connections and, below them, the AI log as OpenTelemetry traces (TES-551, M5; off by default). */
const ProvidersPage = () => <LlmConnections footer={<><OrganizationConnections /><TraceExportCard /></>} />

/** TES-864: with one organization, its settings are a part of Server admin, so nothing else leads to its own connections. */
function OrganizationConnections() {
  const { current } = useCurrentOrg()
  if (!current) return null
  return (
    <p className="text-sm text-muted-foreground" data-testid="instance-ai-organization">
      An organization can use its own providers and keys, and pay for them itself:{' '}
      <Link to={`${orgSettingsPath(current.id, 'ai')}/connections`} className="font-medium text-foreground underline underline-offset-4">connections of {current.name}</Link>
    </p>
  )
}
