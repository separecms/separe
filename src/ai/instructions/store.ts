// TES-551 (M1): the instruction tables (ai_instructions, ai_instruction_versions in 000_baseline.sql). Plain rows; the
// service (service.ts) decides who may write what and keeps the budgets.
import type { DatabaseSync } from 'node:sqlite'
import { newId, nowIso } from '../../lib/ids.ts'
import { runDeferred, stmt } from '../../store/sqlite/db.ts'
import { MAX_VERSIONS, type Activation, type AppliesTo, type Instruction, type InstructionLevel, type InstructionVersion, type Origin, type ProposalInfo } from './model.ts'
import { parseJsonColumn, str } from '../../lib/json.ts'
import { notInTrash } from '../../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

type Row = Record<string, unknown>
const bool = (v: unknown) => v === 1 || v === true || v === '1'

const fromRow = (r: Row): Instruction => ({
  id: String(r.id), slug: String(r.slug), title: String(r.title), description: String(r.description ?? ''), body: String(r.body),
  level: r.level as InstructionLevel, scopeId: String(r.scope_id), organizationId: str(r.organization_id), projectId: str(r.project_id),
  dataset: str(r.dataset), agentId: str(r.agent_id), userId: str(r.user_id), activation: r.activation as Activation, appliesTo: parseJsonColumn<AppliesTo>(r.applies_to, {}),
  locked: bool(r.locked), replaces: str(r.replaces), enabled: bool(r.enabled), status: r.status === 'pending' ? 'pending' : 'active', origin: r.origin as Origin,
  version: Number(r.version ?? 1), createdBy: str(r.created_by), updatedBy: str(r.updated_by), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
  lastUsedAt: str(r.last_used_at), expiresAt: str(r.expires_at), proposal: parseJsonColumn<ProposalInfo | null>(r.proposal, null),
})
const versionOf = (r: Row): InstructionVersion => ({
  instructionId: String(r.instruction_id), version: Number(r.version), title: String(r.title), description: String(r.description ?? ''), body: String(r.body),
  activation: r.activation as Activation, appliesTo: parseJsonColumn<AppliesTo>(r.applies_to, {}), locked: bool(r.locked), enabled: bool(r.enabled), replaces: str(r.replaces),
  savedBy: str(r.saved_by), savedAt: String(r.saved_at),
})
const appliesJson = (a: AppliesTo) => (Object.keys(a).length ? JSON.stringify(a) : null)

/** The content of one version: what restore copies back. */
export type InstructionContent = Pick<Instruction, 'title' | 'description' | 'body' | 'activation' | 'appliesTo' | 'locked' | 'enabled' | 'replaces'>

export class InstructionStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  get(id: string): Instruction | null {
    const r = stmt(this.db, 'SELECT * FROM ai_instructions WHERE id = ?').get(id) as Row | undefined
    return r ? fromRow(r) : null
  }
  bySlug(level: InstructionLevel, scopeId: string, slug: string): Instruction | null {
    const r = stmt(this.db, 'SELECT * FROM ai_instructions WHERE level = ? AND scope_id = ? AND slug = ?').get(level, scopeId, slug) as Row | undefined
    return r ? fromRow(r) : null
  }
  /** The rows of one scope, oldest first. */
  ofScope(level: InstructionLevel, scopeId: string): Instruction[] {
    return (stmt(this.db, 'SELECT * FROM ai_instructions WHERE level = ? AND scope_id = ? ORDER BY created_at, id').all(level, scopeId) as Row[]).map(fromRow)
  }
  /** Everything a project can inherit or own: instance rows, its organization's rows and its own (project, dataset, agent). */
  forProject(projectId: string, organizationId: string | null): Instruction[] {
    return (stmt(this.db, `SELECT * FROM ai_instructions WHERE level = 'instance' OR (level = 'organization' AND organization_id = ?) OR project_id = ? ORDER BY created_at, id`)
      .all(organizationId ?? '', projectId) as Row[]).map(fromRow)
  }
  /** Every row of a level (budget checks of instance and organization saves). */
  ofLevel(level: InstructionLevel): Instruction[] {
    return (stmt(this.db, 'SELECT * FROM ai_instructions WHERE level = ? ORDER BY created_at, id').all(level) as Row[]).map(fromRow)
  }
  count(level: InstructionLevel, scopeId: string): number {
    return Number((stmt(this.db, 'SELECT COUNT(*) AS n FROM ai_instructions WHERE level = ? AND scope_id = ?').get(level, scopeId) as Row).n ?? 0)
  }

  insert(i: Omit<Instruction, 'id' | 'version' | 'createdAt' | 'updatedAt' | 'updatedBy' | 'lastUsedAt' | 'userId' | 'expiresAt' | 'proposal'> & { id?: string; userId?: string | null; expiresAt?: string | null; proposal?: ProposalInfo | null }): Instruction {
    const now = nowIso()
    const id = i.id ?? newId('ins')
    stmt(this.db, `INSERT INTO ai_instructions (id, slug, level, scope_id, organization_id, project_id, dataset, agent_id, user_id, title, description, body, activation, applies_to,
      locked, replaces, enabled, status, origin, version, created_by, updated_by, created_at, updated_at, expires_at, proposal) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?)`)
      .run(id, i.slug, i.level, i.scopeId, i.organizationId, i.projectId, i.dataset, i.agentId, i.userId ?? null, i.title, i.description, i.body, i.activation, appliesJson(i.appliesTo),
        i.locked ? 1 : 0, i.replaces, i.enabled ? 1 : 0, i.status, i.origin, i.createdBy, i.createdBy, now, now, i.expiresAt ?? null, i.proposal ? JSON.stringify(i.proposal) : null)
    this.#version(id, 1, i, i.createdBy, now)
    return this.get(id)!
  }

  /** A new version with `c` (the next number); returns the row. `expiresAt` (not versioned) changes when given. */
  update(id: string, c: InstructionContent, by: string | null, o: { expiresAt?: string | null } = {}): Instruction {
    const prev = this.get(id)!
    const version = prev.version + 1
    const now = nowIso()
    stmt(this.db, `UPDATE ai_instructions SET title = ?, description = ?, body = ?, activation = ?, applies_to = ?, locked = ?, replaces = ?, enabled = ?, version = ?,
      updated_by = ?, updated_at = ?, expires_at = ? WHERE id = ?`).run(c.title, c.description, c.body, c.activation, appliesJson(c.appliesTo), c.locked ? 1 : 0, c.replaces, c.enabled ? 1 : 0, version, by, now,
      o.expiresAt === undefined ? prev.expiresAt : o.expiresAt, id)
    this.#version(id, version, c, by, now)
    return this.get(id)!
  }
  /** TES-551 (M4): change only the expiry (not a new version). */
  setExpiry(id: string, expiresAt: string | null) { stmt(this.db, 'UPDATE ai_instructions SET expires_at = ? WHERE id = ?').run(expiresAt, id) }
  /** TES-551 (M4): a proposal accepted: active, its proposal expiry replaced by `expiresAt`. */
  activate(id: string, by: string | null, expiresAt: string | null) {
    stmt(this.db, `UPDATE ai_instructions SET status = 'active', expires_at = ?, updated_by = ?, updated_at = ? WHERE id = ?`).run(expiresAt, by, nowIso(), id)
  }
  /** TES-551 (M4): a person's own instructions (level user), oldest first. */
  ofUser(userId: string): Instruction[] {
    return (stmt(this.db, `SELECT * FROM ai_instructions WHERE level = 'user' AND scope_id = ? ORDER BY created_at, id`).all(userId) as Row[]).map(fromRow)
  }
  /** TES-551 (M4): pending proposals whose time ran out. */
  expiredPending(now: string): Instruction[] {
    return (stmt(this.db, `SELECT * FROM ai_instructions WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ? AND (level <> 'project' OR ${notInTrash('scope_id')}) ORDER BY expires_at LIMIT 500`).all(now) as Row[]).map(fromRow)
  }
  /** TES-551 (M4): pending rows of one scope. */
  countPending(level: InstructionLevel, scopeId: string): number {
    return Number((stmt(this.db, `SELECT COUNT(*) AS n FROM ai_instructions WHERE level = ? AND scope_id = ? AND status = 'pending'`).get(level, scopeId) as Row).n ?? 0)
  }
  /** TES-551 (M4): mark instructions as used now (write-behind; the caller throttles). */
  touch(ids: string[], at: string) {
    for (let k = 0; k < ids.length; k += 100) {
      const part = ids.slice(k, k + 100)
      runDeferred(this.db, `UPDATE ai_instructions SET last_used_at = ? WHERE id IN (${part.map(() => '?').join(',')})`, at, ...part)
    }
  }
  /** TES-551 (M4): every user-level row of a person goes with them (account deletion); returns how many. */
  deleteForUser(userId: string): number {
    const ids = (stmt(this.db, `SELECT id FROM ai_instructions WHERE level = 'user' AND scope_id = ?`).all(userId) as Row[]).map((r) => String(r.id))
    for (const id of ids) this.delete(id)
    return ids.length
  }

  delete(id: string) {
    stmt(this.db, 'DELETE FROM ai_instruction_versions WHERE instruction_id = ?').run(id)
    stmt(this.db, 'DELETE FROM ai_instructions WHERE id = ?').run(id)
  }

  versions(id: string): InstructionVersion[] {
    return (stmt(this.db, 'SELECT * FROM ai_instruction_versions WHERE instruction_id = ? ORDER BY version DESC').all(id) as Row[]).map(versionOf)
  }
  version(id: string, version: number): InstructionVersion | null {
    const r = stmt(this.db, 'SELECT * FROM ai_instruction_versions WHERE instruction_id = ? AND version = ?').get(id, version) as Row | undefined
    return r ? versionOf(r) : null
  }

  #version(id: string, version: number, c: InstructionContent, by: string | null, at: string) {
    stmt(this.db, `INSERT INTO ai_instruction_versions (instruction_id, version, title, description, body, activation, applies_to, locked, enabled, replaces, saved_by, saved_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, version, c.title, c.description, c.body, c.activation, appliesJson(c.appliesTo), c.locked ? 1 : 0, c.enabled ? 1 : 0, c.replaces, by, at)
    stmt(this.db, 'DELETE FROM ai_instruction_versions WHERE instruction_id = ? AND version <= ?').run(id, version - MAX_VERSIONS)
  }
}
