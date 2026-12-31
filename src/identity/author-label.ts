// 0.121: the one resolver for who wrote something, by the author id a write stores (revisions, uploads, schema saves,
// Trash entries, a dataset's last write, the Structure, live events, presence, files): a member (usr_…), a project token
// or project-scoped OAuth connection (tok_…), a personal agent token or account connection (pat_…), or the server.
// Lists show its name, never a raw credential id. Each caller decides whether a member without a name shows as their
// email (admins, the Studio's own lists) or as "A member".
import type { App } from '../server/context.ts'
import { agents } from '../agent/index.ts'
import { mcpServers } from '../mcp-servers/access.ts'

export interface AuthorLabel { id: string; kind: 'user' | 'token' | 'system'; name: string }

/** A resolver for one project, memoized for one answer (create one per request or loop). */
export function authorLabels(app: App, projectId: string, o: { email?: boolean } = {}): (id: string | null | undefined) => AuthorLabel {
  const memo = new Map<string, AuthorLabel>()
  let tokens: Map<string, string> | undefined
  const resolve = (id: string): AuthorLabel => {
    if (id === 'system') return { id, kind: 'system', name: 'Separe' }
    if (id === 'anonymous') return { id, kind: 'system', name: 'Anonymous' }
    if (id.startsWith('tok_')) {
      tokens ??= new Map(app.admin.tokens(projectId).map((t) => [t.id, t.label]))
      return { id, kind: 'token', name: tokens.get(id) ?? 'Deleted token' }
    }
    if (id.startsWith('mst_')) { // TES-1012: a token of a custom MCP server
      const t = mcpServers(app).token(id), s = t && mcpServers(app).byId(t.serverId)
      return { id, kind: 'token', name: s ? `${s.title} · ${t.label}` : 'Deleted token' }
    }
    if (id.startsWith('pat_')) {
      let label: string | undefined
      try { label = agents(app).credentials.personal(id)?.label || undefined } catch { /* no agent store */ }
      return { id, kind: 'token', name: label ?? 'Deleted connection' }
    }
    const u = app.admin.userById(id)
    if (u) return { id, kind: 'user', name: u.name || (o.email ? u.email : 'A member') }
    if (id.startsWith('usr_')) return { id, kind: 'user', name: 'Deleted user' }
    return { id, kind: 'system', name: id }
  }
  return (raw) => {
    const id = raw || 'system'
    let a = memo.get(id)
    if (!a) memo.set(id, (a = resolve(id)))
    return a
  }
}
