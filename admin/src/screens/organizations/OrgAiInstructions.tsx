// TES-551 (W-G2): Organization settings › AI instructions: the instructions every project of the organization gets,
// after the server's and before the project's own (GET|POST /v1/organizations/:oid/ai/instructions). Everyone who sees
// the organization reads them; administrators write them and may lock one (binding policy no project can replace).
// TES-551 (M2): the server's instructions it inherits (read-only), and the organization's kill switch of custom AI agents
// (GET|PUT /v1/organizations/:oid/ai/agents/pause). TES-551 (M6): the organization's agent templates (OrgAgentTemplates).
// TES-777: the assistant's personas of the organization (GET|PATCH /v1/organizations/:oid/ai/personas).
import { Info } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { InstructionsView } from '@/components/ai/instructions/InstructionsView'
import { PauseCard } from '@/components/ai/agents/parts'
import { OrgAgentTemplates } from '@/components/ai/agents/AgentTemplates'
import { PersonasView } from '@/components/ai/personas/PersonasView'
import { pauseApi, pauseKey } from '@/lib/ai-agents'
import { SettingsHeader } from '@/screens/settings/shared'
import { useOrg } from './context'

export function OrgAiInstructions() {
  const { oid, org, canManage, settingsPath } = useOrg()
  return (
    <>
      <SettingsHeader title="AI instructions" description={`How every AI in ${org.name}'s projects writes and works: the assistant, AI actions, automations, translation, plugins and agents over MCP. They come after the server's instructions and before each project's own.`} />
      {!canManage && (
        <Alert><Info /><AlertDescription>Read-only: organization administrators change these.</AlertDescription></Alert>
      )}
      <PauseCard scopeLabel={`every project of ${org.name}`} queryKey={pauseKey({ oid })} get={() => pauseApi({ oid }).get()} set={(x) => pauseApi({ oid }).set(x)}
        canWrite={canManage} readOnlyNote="Organization administrators pause and resume the agents." testId="org-agents-pause" />
      <InstructionsView scope={{ kind: 'organization', oid }} canWrite={canManage} />
      <PersonasView scope={{ kind: 'organization', oid }} canWrite={canManage} headed instructionsTo={settingsPath('ai')} />
      <OrgAgentTemplates oid={oid} canWrite={canManage} />
    </>
  )
}
