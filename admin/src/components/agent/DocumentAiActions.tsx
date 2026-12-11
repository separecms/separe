// TES-785: the open document's AI actions for the ⌘K palette (lib/actions.ts): each saved AI action of its type ("Run AI
// action: Summarize", the same run as the ✨ menu's item) and Delegate to each custom agent (the Run dialog of Settings ›
// AI › Agents, its task naming this document). Rendered inside AgentAssistProvider; the editor's own actions come from
// the editor and merge with these under the document's title. The same checks as the buttons: the saved actions only
// while the ✨ menu offers them (the AI module, a model, the actions agent, write access), Delegate only with the agents
// module, read access and an agent that is on (the Run button's rule); the server checks the run again.
import { useState } from 'react'
import { useProject } from '@/lib/project'
import { baseId } from '@/lib/schema'
import { useAgentList, type AgentView } from '@/lib/ai-agents'
import { useScreenActions, type ScreenAction } from '@/lib/actions'
import { RunAgentDialog } from '@/components/ai/agents/CustomAgents'
import { useAgentAssist } from './AgentAssist'

export function DocumentAiActions({ id, type, title }: { id: string; type: string; title: string }) {
  const p = useProject()
  const a = useAgentAssist()
  const agentsOn = p.moduleOn('ai') && p.moduleOn('agents') && p.can('content:read')
  const agents = useAgentList(p.pid, agentsOn)
  const [delegate, setDelegate] = useState<AgentView | null>(null)
  const docId = baseId(id)
  const actions: ScreenAction[] = [
    ...(a?.enabled ? a.actions.map((ins): ScreenAction => ({ id: 'document.aiAction', key: `ai:${ins.id}`, label: `Run AI action: ${ins.title}`, run: () => a.runAction(ins) })) : []),
    ...(agentsOn && agents.data?.module.agents ? agents.data.agents.filter((g) => g.kind === 'custom' && g.enabled)
      .map((g): ScreenAction => ({ id: 'document.delegate', key: `agent:${g.slug}`, label: `Delegate to ${g.name}…`, run: () => setDelegate(g) })) : []),
  ]
  useScreenActions('editor-ai', actions.length ? { kind: 'document', key: docId, title: '', actions } : null)
  const task = `Work on the ${type} document “${title || 'Untitled'}” (id ${docId}): `
  return agentsOn ? <RunAgentDialog agent={delegate} onClose={() => setDelegate(null)} initialTask={task} documents={[{ id: docId, title }]} /> : null // TES-772: the run gets the document
}
