// TES-1012: the demo's custom MCP servers (docs/getting-started/demo/what-the-demo-shows.md, checked by
// test/demo-showcase.test.ts). "Website assistant" is what a chat on the website reads: published posts, pages and
// guide pages, without the members-only story. "Draft writer" is a writer's AI: it writes drafts of blog posts, and a
// person approves each change. The Agent knowledge base has one of its own (./use-cases/agent-knowledge.ts).
import type { App } from '../../server/context.ts'
import type { User } from '../../store/types.ts'
import { moduleEnabled } from '../../modules.ts'
import { mcpServers, serverUrl } from '../../mcp-servers/access.ts'
import { checkDefinition, readDefinition } from '../../mcp-servers/model.ts'

export interface DemoMcpServer { title: string; description: string; instructions: string; definition: Record<string, unknown>; /** A token that reads, with this label; its secret goes back to the caller. */ token?: string }

export const DEMO_MCP_SERVERS = {
  website: {
    title: 'Website assistant',
    description: 'The published blog, pages and user guide of the Demo site, for the chat on the website.',
    instructions: 'Answer visitors from this content only. Search first, then read the document. Name the title of what you used. When nothing here answers the question, say so and point to the contact page.',
    // The members-only story (Free to read is off) stays out; most posts leave the field empty.
    definition: { access: 'read', types: { post: { filter: 'isAccessibleForFree != false' }, page: {}, guide: {} }, people: [] },
    token: 'Website chat',
  },
  writer: {
    title: 'Draft writer',
    description: 'Writes and improves drafts of blog posts. An editor approves every change and publishes.',
    instructions: 'Read two recent posts before you write, to match their tone. Titles are in sentence case, at most 70 characters. Pick the author, categories and topics from what exists.',
    // A post names its author, categories and topics, so the server shows them; it writes posts only.
    definition: { access: 'draft', types: { post: { write: true }, author: {}, category: {}, topic: {} }, media: 'library', approval: 'writes' },
  },
} satisfies Record<string, DemoMcpServer>

/** Makes one server as `owner`, checked like the API does. Null when the module is off; an existing one is kept. */
export function seedMcpServer(app: App, projectId: string, owner: User, s: DemoMcpServer): { id: string; url: string; secret: string | null } | null {
  if (!moduleEnabled(app, 'mcp_servers', projectId) || mcpServers(app).list(projectId).some((x) => x.title === s.title)) return null
  const project = app.project(projectId)
  const definition = checkDefinition(readDefinition(s.definition), project, app.schemas.get(projectId), app.admin.datasets(projectId).map((d) => d.name))
  const made = mcpServers(app).create(projectId, owner.id, { title: s.title, description: s.description, instructions: s.instructions, enabled: true, definition })
  const secret = s.token ? mcpServers(app).createToken(made.id, { label: s.token, access: 'read', allowedIps: null, expiresAt: new Date(Date.now() + 365 * 864e5).toISOString(), createdBy: owner.id }).secret : null
  return { id: made.id, url: serverUrl(app, made), secret }
}
