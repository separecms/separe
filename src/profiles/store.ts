// TES-483: persistence of user profiles (000_baseline.sql): the account part (user_profiles) and the
// project part (project_profiles). A user without a row has an empty profile; rows are written on the first change.
import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { stmt } from '../store/sqlite/db.ts'
import { readCache } from '../store/read-cache.ts'
import { nowIso } from '../lib/ids.ts'
import type { Obj } from '../lib/json.ts'
import type { BasicData, BasicVisibility } from './model.ts'
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

type Row = Record<string, any>
const parse = <T>(v: unknown, empty: T): T => { try { return typeof v === 'string' && v ? JSON.parse(v) as T : empty } catch { return empty } }

export interface AccountProfile { userId: string; data: BasicData; visibility: BasicVisibility; avatar: string | null; updatedAt: string | null }
export interface ProjectProfile { projectId: string; userId: string; public: boolean; slug: string | null; fields: Obj; updatedAt: string | null }

const toAccount = (userId: string, r: Row | undefined): AccountProfile =>
  r ? { userId, data: parse<BasicData>(r.data, {}), visibility: parse<BasicVisibility>(r.visibility, {}), avatar: r.avatar ?? null, updatedAt: r.updated_at }
    : { userId, data: {}, visibility: {}, avatar: null, updatedAt: null }
const toProject = (projectId: string, userId: string, r: Row | undefined): ProjectProfile =>
  r ? { projectId, userId, public: !!r.is_public, slug: r.slug ?? null, fields: parse<Obj>(r.fields, {}), updatedAt: r.updated_at }
    : { projectId, userId, public: false, slug: null, fields: {}, updatedAt: null }

export class ProfileStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  #get(sql: string, ...p: any[]): Row | undefined { return stmt(this.db, sql).get(...p) as Row | undefined }
  #all(sql: string, ...p: any[]): Row[] { return stmt(this.db, sql).all(...p) as Row[] }
  #run(sql: string, ...p: any[]) { return stmt(this.db, sql).run(...p) }

  account(userId: string): AccountProfile {
    return toAccount(userId, this.#get('SELECT * FROM user_profiles WHERE user_id = ?', userId))
  }
  saveAccount(userId: string, p: { data: BasicData; visibility: BasicVisibility; avatar: string | null }, by: string | null): void {
    this.#run(`INSERT INTO user_profiles (user_id, data, visibility, avatar, updated_at, updated_by) VALUES (?,?,?,?,?,?)
      ON CONFLICT (user_id) DO UPDATE SET data = excluded.data, visibility = excluded.visibility, avatar = excluded.avatar, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      userId, JSON.stringify(p.data), JSON.stringify(p.visibility), p.avatar, nowIso(), by)
  }

  /** TES-507: the account parts of several people in one statement per 500 (the profiles of a project). */
  accounts(userIds: string[]): Map<string, AccountProfile> {
    const out = new Map<string, AccountProfile>()
    for (let i = 0; i < userIds.length; i += 500) {
      const part = userIds.slice(i, i + 500)
      for (const r of this.#all(`SELECT * FROM user_profiles WHERE user_id IN (${part.map(() => '?').join(',')})`, ...part)) out.set(r.user_id as string, toAccount(r.user_id as string, r))
    }
    for (const id of userIds) if (!out.has(id)) out.set(id, toAccount(id, undefined))
    return out
  }

  project(projectId: string, userId: string): ProjectProfile {
    return toProject(projectId, userId, this.#get('SELECT * FROM project_profiles WHERE project_id = ? AND user_id = ?', projectId, userId))
  }
  /** Every stored project part of a project, by user id. */
  /** The project part of someone who has not stored one. */
  emptyProject(projectId: string, userId: string): ProjectProfile { return toProject(projectId, userId, undefined) }
  projectRows(projectId: string): Map<string, ProjectProfile> {
    return new Map(this.#all('SELECT * FROM project_profiles WHERE project_id = ?', projectId).map((r) => [r.user_id as string, toProject(projectId, r.user_id, r)]))
  }
  bySlug(projectId: string, slug: string): ProjectProfile | undefined {
    const r = this.#get('SELECT * FROM project_profiles WHERE project_id = ? AND slug = ?', projectId, slug)
    return r && toProject(projectId, r.user_id, r)
  }
  saveProject(projectId: string, userId: string, p: { public: boolean; slug: string | null; fields: Obj }, by: string | null): void {
    this.#run(`INSERT INTO project_profiles (project_id, user_id, is_public, slug, fields, updated_at, updated_by) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT (project_id, user_id) DO UPDATE SET is_public = excluded.is_public, slug = excluded.slug, fields = excluded.fields, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      projectId, userId, p.public ? 1 : 0, p.slug, JSON.stringify(p.fields), nowIso(), by)
  }
  /**
   * A short value that changes when the project's members or their accounts change (someone joins or leaves, by any
   * route; a name or a status changes; an account is deleted). Kept in the read cache, which drops it after any write
   * to `memberships` or `users`: the query runs again then, and the value stays the same unless one of them changed.
   */
  peopleStamp(projectId: string): string {
    return readCache(this.db).get(`profiles:people:${projectId}`, () => {
      const rows = this.#all('SELECT m.user_id, u.updated_at FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.user_id', projectId)
      return createHash('sha1').update(rows.map((r) => `${r.user_id}:${r.updated_at}`).join('|')).digest('base64url').slice(0, 12)
    })
  }
  /** The projects whose website may read this person's profile (their caches follow a change of the account part). */
  publicProjects(userId: string): string[] {
    return this.#all(`SELECT project_id FROM project_profiles WHERE user_id = ? AND is_public = 1 AND ${notInTrash()}`, userId).map((r) => r.project_id as string)
  }
}
