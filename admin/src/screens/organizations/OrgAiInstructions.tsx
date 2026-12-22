// TES-551 (W-G2): Organization settings › AI: the instructions every project of the organization gets, after the
// server's and before the project's own (GET|POST /v1/organizations/:oid/ai/instructions). Everyone who sees the
// organization reads them; administrators write them and may lock one (binding policy no project can replace).
// TES-777: the assistant's personas of the organization (GET|PATCH /v1/organizations/:oid/ai/personas).
// TES-823: tabs like Server admin › AI (…/settings/ai/<tab>): Instructions, Personas and Agents. Agents holds the
// organization's kill switch of custom AI agents (GET|PUT /v1/organizations/:oid/ai/agents/pause), next to the agent
// templates (TES-551 M6): "Pause all agents" sits with the agents at every level (Server admin › AI › Agents, a
// project's Settings › AI › Agents).
// TES-864: Connections (administrators): the organization's own AI providers, keys and models (GET|PATCH|DELETE
// /v1/organizations/:oid/ai), the server's screen on the organization's level, and which of its projects use them.
import { Link, useNavigate } from 'react-router'
import { Info } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { InstructionsView } from '@/components/ai/instructions/InstructionsView'
import { PauseCard } from '@/components/ai/agents/parts'
import { OrgAgentTemplates } from '@/components/ai/agents/AgentTemplates'
import { PersonasView } from '@/components/ai/personas/PersonasView'
import { pauseApi, pauseKey } from '@/lib/ai-agents'
import { SettingsHeader } from '@/screens/settings/shared'
import { LlmConnections } from '@/screens/instance/LlmConnections'
import { CONNECTION_SOURCE_LABEL, type InstanceAiView } from '@/lib/ai'
import { SectionCard } from '@/components/app/common'
import { useOrg } from './context'

const TABS = [
  { id: 'instructions', label: 'Instructions' },
  { id: 'personas', label: 'Personas' },
  { id: 'agents', label: 'Agents' },
  { id: 'connections', label: 'Connections' },
] as const
type TabId = (typeof TABS)[number]['id']

const DESCRIPTION: Record<TabId, (name: string) => string> = {
  instructions: (n) => `How every AI in ${n}'s projects writes and works: the assistant, AI actions, automations, translation, plugins and agents over MCP. They come after the server's instructions and before each project's own.`,
  personas: (n) => `How the assistant answers in ${n}'s projects: the server's personas, which the organization may switch off, and its own.`,
  connections: (n) => `${n}'s own AI providers, keys and models. Its projects use them before the server's, and the provider bills the organization. Keys are never shown again.`,
  agents: (n) => `The custom agents of ${n}'s projects: pause them all at once, and the templates projects copy.`,
}

export function OrgAiInstructions() {
  const { oid, org, access, canManage, settingsPath, sub, part } = useOrg() // TES-881: the page around the section knows its sub-page
  const navigate = useNavigate()
  const tabs = TABS.filter((t) => t.id !== 'connections' || access.admin)
  const tab: TabId = tabs.some((t) => t.id === sub) ? (sub as TabId) : 'instructions'
  return (
    <>
      <SettingsHeader plain title={part ? `AI ${TABS.find((t) => t.id === tab)!.label.toLowerCase()}` : 'AI'} description={DESCRIPTION[tab](org.name)} />
      {/* TES-881: as part of Server admin › AI › <tab>, the server page's sidebar picks the tab. */}
      {!part && (
        <Tabs value={tab} onValueChange={(v) => navigate(settingsPath('ai', v === 'instructions' ? undefined : v))}>
          <TabsList aria-label="AI pages">
            {tabs.map((t) => <TabsTrigger key={t.id} value={t.id} data-testid={`org-ai-tab-${t.id}`}>{t.label}</TabsTrigger>)}
          </TabsList>
        </Tabs>
      )}
      {!canManage && (
        <Alert><Info /><AlertDescription>Read-only: organization administrators change these.</AlertDescription></Alert>
      )}
      {tab === 'instructions' && <InstructionsView scope={{ kind: 'organization', oid }} canWrite={canManage} serverListed={part} />}
      {tab === 'personas' && <PersonasView scope={{ kind: 'organization', oid }} canWrite={canManage} instructionsTo={settingsPath('ai')} />}
      {tab === 'connections' && <LlmConnections org={{ oid, name: org.name }} canWrite={canManage} footer={(v) => <ConnectionProjects view={v} />} />}
      {tab === 'agents' && (
        <>
          <PauseCard scopeLabel={`every project of ${org.name}`} queryKey={pauseKey({ oid })} get={() => pauseApi({ oid }).get()} set={(x) => pauseApi({ oid }).set(x)}
            canWrite={canManage} readOnlyNote="Organization administrators pause and resume the agents." testId="org-agents-pause" />
          <OrgAgentTemplates oid={oid} canWrite={canManage} />
        </>
      )}
    </>
  )
}

/** TES-864: whose connection each project of the organization uses now; a project's admin chooses it in the project. */
function ConnectionProjects({ view }: { view: InstanceAiView }) {
  const projects = view.projects ?? []
  return (
    <SectionCard title="Projects" description="Whose connection each project uses now. A project's admin chooses it in the project's Settings › AI; an instance admin can give a project models of its own.">
      {projects.length === 0 ? <p className="text-sm text-muted-foreground" data-testid="org-ai-projects-empty">The organization has no projects yet.</p> : (
        <ul className="divide-y rounded-lg border" data-testid="org-ai-projects">
          {projects.map((p) => (
            <li key={p.id} className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2 text-sm" data-testid="org-ai-project" data-source={p.source}>
              <Link to={`/p/${encodeURIComponent(p.id)}`} className="min-w-0 truncate font-medium underline-offset-2 hover:underline">{p.name}</Link>
              <span className="text-muted-foreground">{CONNECTION_SOURCE_LABEL[p.source]}</span>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  )
}
