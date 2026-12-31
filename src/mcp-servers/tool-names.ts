// TES-1012: the tools a custom MCP server can offer, by what they need. Every name here is run by the leak matrix
// (test/mcp-servers-matrix.test.ts), which fails for a tool it does not know: a tool that was not tried against content
// outside the server cannot be offered.
import type { ServerDefinition } from './model.ts'

export const SERVER_TOOL_GROUPS = [
  { id: 'read', title: 'Find and read', tools: ['get_project_context', 'get_schema', 'query', 'search_documents', 'get_document'] },
  { id: 'media', title: 'Look up files', tools: ['list_assets'] },
  { id: 'write', title: 'Write drafts', tools: ['create_document', 'edit_document', 'discard_draft', 'validate_document'] },
  { id: 'publish', title: 'Publish', tools: ['publish', 'unpublish'] },
] as const
export type ServerToolName = (typeof SERVER_TOOL_GROUPS)[number]['tools'][number]
export const SERVER_TOOL_NAMES: readonly ServerToolName[] = SERVER_TOOL_GROUPS.flatMap((g) => [...g.tools])
/** Always there: an AI that connects learns from it what the server is for. */
export const ALWAYS_OFFERED: ServerToolName = 'get_project_context'

/** The tools of a definition, in a fixed order. */
export function offeredTools(d: Pick<ServerDefinition, 'access' | 'media' | 'tools'>): ServerToolName[] {
  const groups = new Set(['read', ...(d.media === 'none' ? [] : ['media']), ...(d.access === 'read' ? [] : ['write']), ...(d.access === 'publish' ? ['publish'] : [])])
  const able = SERVER_TOOL_GROUPS.filter((g) => groups.has(g.id)).flatMap((g) => [...g.tools]) as ServerToolName[]
  return d.tools ? able.filter((t) => t === ALWAYS_OFFERED || d.tools!.includes(t)) : able
}
