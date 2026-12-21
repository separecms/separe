// WS-L test helpers: a project with a schema, and a one-call "write and validate".
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/store/sqlite/db.ts'
import { AdminStore } from '../src/store/sqlite/admin-store.ts'
import { SqliteContentStore } from '../src/store/sqlite/content-store.ts'
import { SchemaService } from '../src/schema/service.ts'
import { ContentService, type Ctx } from '../src/content/service.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { SchemaDefinition } from '../src/schema/types.ts'
import type { ValidationIssue } from '../src/schema/types.ts'

export function setup(schema: SchemaDefinition, opts: { locales?: string[]; members?: Record<string, string> } = {}) {
  // A file, not ':memory:': the runner puts a migrated database there (scripts/test-database.mjs), memory runs every migration.
  const db = openDatabase(join(mkdtempSync(join(tmpdir(), 'separe-fields-')), 'separe.db'))
  const admin = new AdminStore(db)
  const user = admin.createUser({ email: 'a@b.c', passwordHash: 'x', isInstanceAdmin: true })
  const locales = (opts.locales ?? ['en']).map((id) => ({ id, title: id }))
  const project = admin.createProject({ name: 'Test', ownerId: user.id, settings: { i18n: { languages: locales, defaultLanguage: locales[0].id } } as never })
  const schemas = new SchemaService(admin)
  const content = new ContentService(new SqliteContentStore(db), admin, schemas)
  if (opts.members) content.members = (_pid, uid) => (opts.members![uid] ? { role: opts.members![uid] } : undefined)
  schemas.save(project.id, schema, { via: 'code', author: user.id })
  const ds = admin.dataset(project.id, 'production')!
  const ctx: Ctx = { project: admin.project(project.id)!, ds, access: resolveAccess({ kind: 'user', user }, project.id, () => 'owner') }
  let n = 0
  /** Creates a draft and returns the stored document with its validation. */
  const write = (type: string, attributes: Record<string, unknown>) => {
    const id = `doc${++n}`
    const r = content.actions(ctx, [{ actionType: 'create', type, id, attributes }])
    const v = r.validation[0] as { valid: boolean; errors: ValidationIssue[]; warnings: ValidationIssue[] }
    const doc = content.getDocuments(ctx.ds, [`drafts.${id}`])[0] as Record<string, any>
    return { id, doc, valid: v.valid, errors: v.errors, warnings: v.warnings, codes: v.errors.map((e) => `${e.path}:${e.code}`), warn: v.warnings.map((e) => `${e.path}:${e.code}`) }
  }
  return { content, ctx, schemas, project, user, write }
}
