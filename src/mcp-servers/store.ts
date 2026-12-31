// TES-1012: the rows of custom MCP servers, their tokens and their daily call counts (migration 162).
import type { DatabaseSync } from 'node:sqlite'
import { newId, nowIso, randomSecret, sha256 } from '../lib/ids.ts'
import { slugify } from '../lib/text.ts'
import { stmt, runDeferred } from '../store/sqlite/db.ts'
import { notInTrash } from '../store/live-projects.ts'
import type { McpServer, ServerDefinition } from './model.ts'

export const SERVER_TOKEN_PREFIX = 'tsm_'
type Row = Record<string, any>

export interface ServerToken {
  id: string
  serverId: string
  label: string
  prefix: string
  /** `read`: never writes, whatever the server allows. `server`: what the server allows. */
  access: 'read' | 'server'
  allowedIps: string[] | null
  createdBy: string | null
  createdAt: string
  expiresAt: string
  lastUsedAt: string | null
}

const toServer = (r: Row): McpServer => ({
  id: r.id, projectId: r.project_id, address: r.address, title: r.title, description: r.description, instructions: r.instructions, enabled: !!Number(r.enabled), ownerId: r.owner_id ?? null,
  definition: JSON.parse(r.definition) as ServerDefinition, revision: Number(r.revision), createdAt: r.created_at, updatedAt: r.updated_at,
})
const toToken = (r: Row): ServerToken => ({
  id: r.id, serverId: r.server_id, label: r.label, prefix: r.prefix, access: r.access === 'server' ? 'server' : 'read', allowedIps: r.allowed_ips ? JSON.parse(r.allowed_ips) as string[] : null,
  createdBy: r.created_by ?? null, createdAt: r.created_at, expiresAt: r.expires_at, lastUsedAt: r.last_used_at ?? null,
})

export type ServerFields = Pick<McpServer, 'title' | 'description' | 'instructions' | 'enabled' | 'definition'>

export class McpServerStore {
  db: DatabaseSync
  /** Calls not written yet, by server and day: one row a moment later instead of a write per call. */
  #pending = new Map<string, { serverId: string; day: string; calls: number; errors: number }>()
  #flushedAt = 0
  constructor(db: DatabaseSync) { this.db = db }

  list(projectId: string): McpServer[] { return (stmt(this.db, 'SELECT * FROM mcp_servers WHERE project_id = ? ORDER BY title, id').all(projectId) as Row[]).map(toServer) }
  get(projectId: string, id: string): McpServer | undefined { const r = stmt(this.db, 'SELECT * FROM mcp_servers WHERE project_id = ? AND id = ?').get(projectId, id) as Row | undefined; return r && toServer(r) }
  byId(id: string): McpServer | undefined { const r = stmt(this.db, 'SELECT * FROM mcp_servers WHERE id = ?').get(id) as Row | undefined; return r && toServer(r) }
  byAddress(address: string): McpServer | undefined { const r = stmt(this.db, `SELECT * FROM mcp_servers WHERE address = ? AND ${notInTrash()}`).get(address) as Row | undefined; return r && toServer(r) }
  count(projectId: string): number { return Number((stmt(this.db, 'SELECT COUNT(*) AS n FROM mcp_servers WHERE project_id = ?').get(projectId) as Row).n) }

  create(projectId: string, ownerId: string, f: ServerFields): McpServer {
    const id = newId('mcs'), now = nowIso()
    // The title makes the address readable, the id part keeps it unique; a later title does not move it.
    const address = `${slugify(f.title, 40) || 'server'}-${id.slice(-6)}`
    stmt(this.db, 'INSERT INTO mcp_servers (id, project_id, address, title, description, instructions, enabled, owner_id, definition, revision, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?)')
      .run(id, projectId, address, f.title, f.description, f.instructions, f.enabled ? 1 : 0, ownerId, JSON.stringify(f.definition), now, now)
    return this.byId(id)!
  }
  /** Saves over `revision`; undefined when somebody saved in between. */
  update(s: McpServer, f: ServerFields & { ownerId: string | null }): McpServer | undefined {
    const r = stmt(this.db, 'UPDATE mcp_servers SET title = ?, description = ?, instructions = ?, enabled = ?, owner_id = ?, definition = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?')
      .run(f.title, f.description, f.instructions, f.enabled ? 1 : 0, f.ownerId, JSON.stringify(f.definition), nowIso(), s.id, s.revision)
    return Number(r.changes) ? this.byId(s.id) : undefined
  }
  delete(id: string): void { stmt(this.db, 'DELETE FROM mcp_servers WHERE id = ?').run(id) }

  tokens(serverId: string): ServerToken[] { return (stmt(this.db, 'SELECT * FROM mcp_server_tokens WHERE server_id = ? ORDER BY created_at DESC, id').all(serverId) as Row[]).map(toToken) }
  token(id: string): ServerToken | undefined { const r = stmt(this.db, 'SELECT * FROM mcp_server_tokens WHERE id = ?').get(id) as Row | undefined; return r && toToken(r) }
  tokenBySecret(secret: string): ServerToken | undefined {
    if (!secret.startsWith(SERVER_TOKEN_PREFIX)) return undefined
    const r = stmt(this.db, 'SELECT * FROM mcp_server_tokens WHERE token_hash = ?').get(sha256(secret)) as Row | undefined
    return r && toToken(r)
  }
  createToken(serverId: string, t: Pick<ServerToken, 'label' | 'access' | 'allowedIps' | 'expiresAt'> & { createdBy: string }): { token: ServerToken; secret: string } {
    const id = newId('mst'), secret = `${SERVER_TOKEN_PREFIX}${randomSecret(32)}`
    stmt(this.db, 'INSERT INTO mcp_server_tokens (id, server_id, label, token_hash, prefix, access, allowed_ips, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(id, serverId, t.label, sha256(secret), secret.slice(0, 10), t.access, t.allowedIps ? JSON.stringify(t.allowedIps) : null, t.createdBy, nowIso(), t.expiresAt)
    return { token: this.token(id)!, secret }
  }
  deleteToken(id: string): void { stmt(this.db, 'DELETE FROM mcp_server_tokens WHERE id = ?').run(id) }
  /** Whoever takes a server over answers for the tokens of the person before, too. */
  adoptTokens(serverId: string, from: string | null, to: string): void {
    if (from) stmt(this.db, 'UPDATE mcp_server_tokens SET created_by = ? WHERE server_id = ? AND (created_by = ? OR created_by IS NULL)').run(to, serverId, from)
    else stmt(this.db, 'UPDATE mcp_server_tokens SET created_by = ? WHERE server_id = ? AND created_by IS NULL').run(to, serverId)
  }
  touchToken(t: ServerToken): void {
    if (t.lastUsedAt && Date.now() - Date.parse(t.lastUsedAt) < 60_000) return
    runDeferred(this.db, 'UPDATE mcp_server_tokens SET last_used_at = ? WHERE id = ?', nowIso(), t.id)
  }

  // ---------------------------------------------------------------- calls
  countCall(serverId: string, error: boolean): void {
    const day = nowIso().slice(0, 10), k = `${serverId}|${day}`
    const p = this.#pending.get(k) ?? { serverId, day, calls: 0, errors: 0 }
    p.calls++
    if (error) p.errors++
    this.#pending.set(k, p)
    if (Date.now() - this.#flushedAt > 5_000) this.flush()
  }
  flush(): void {
    this.#flushedAt = Date.now()
    const rows = [...this.#pending.values()]
    this.#pending.clear()
    // A server deleted meanwhile has no row to count for.
    for (const r of rows) {
      runDeferred(this.db, `INSERT INTO mcp_server_usage (server_id, day, calls, errors) SELECT id, ?, ?, ? FROM mcp_servers WHERE id = ?
        ON CONFLICT (server_id, day) DO UPDATE SET calls = mcp_server_usage.calls + excluded.calls, errors = mcp_server_usage.errors + excluded.errors`, r.day, r.calls, r.errors, r.serverId)
    }
  }
  /** Calls of the last `days` days (today included), by server. */
  usage(projectId: string, days = 7): Map<string, { calls: number; errors: number }> {
    this.flush()
    const from = new Date(Date.now() - (days - 1) * 864e5).toISOString().slice(0, 10)
    const rows = stmt(this.db, 'SELECT u.server_id AS id, SUM(u.calls) AS calls, SUM(u.errors) AS errors FROM mcp_server_usage u JOIN mcp_servers s ON s.id = u.server_id WHERE s.project_id = ? AND u.day >= ? GROUP BY u.server_id').all(projectId, from) as Row[]
    return new Map(rows.map((r) => [r.id as string, { calls: Number(r.calls), errors: Number(r.errors) }]))
  }
  /** Counts older than a year say nothing any more. */
  prune(): void { runDeferred(this.db, 'DELETE FROM mcp_server_usage WHERE day < ?', new Date(Date.now() - 366 * 864e5).toISOString().slice(0, 10)) }
}
