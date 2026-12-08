// TES-617: erasing a document's history redacts the transactions that name exactly that id. Ids are case-sensitive,
// but the match for a few ids used LIKE, which ignores case on SQLite and is ILIKE on Postgres, so erasing "Promo" also
// redacted the transactions of "promo". Both branches (few ids, many ids) now match the exact id, on both engines.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { Ctx } from '../src/content/service.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-erase-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
const owner = app.admin.createUser({ email: 'o@erase.test', passwordHash: 'x', isInstanceAdmin: true })
const project = app.admin.createProject({ name: 'Erase', ownerId: owner.id })
app.schemas.save(project.id, { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } as never, { via: 'code', author: owner.id, force: true })
const ctx: Ctx = { project: app.project(project.id), ds: app.dataset(app.project(project.id)), access: resolveAccess({ kind: 'user', user: owner }, project.id, () => 'owner') }

const create = (id: string) => app.content.mutate(ctx, [{ createOrReplace: { _id: id, _type: 'post', title: id } }]).transactionId
const redacted = (txId: string) => {
  const row = app.admin.db.prepare('SELECT mutations FROM transactions WHERE id = ?').get(txId) as { mutations: string }
  return row.mutations.includes('"redacted"')
}

test('a small erase redacts the exact id only', () => {
  const upper = create('Promo')
  const lower = create('promo')
  const other = create('PROMO_x')
  app.store.purgeHistory(ctx.ds, ['Promo'])
  assert.equal(redacted(upper), true)
  assert.equal(redacted(lower), false, 'promo is another document')
  assert.equal(redacted(other), false)
  assert.ok(app.store.history(ctx.ds, 'promo', 5).length > 0, 'its revisions stay')
})

test('a large erase (more than 20 ids) matches exactly too', () => {
  const upper = create('Big')
  const lower = create('big')
  app.store.purgeHistory(ctx.ds, ['Big', ...Array.from({ length: 25 }, (_, i) => `none-${i}`)])
  assert.equal(redacted(upper), true)
  assert.equal(redacted(lower), false)
})
