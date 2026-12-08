// Regression (found by the e2e lifecycle spec): a publish stores the published snapshot and the draft deletion
// (snapshot NULL) under the same rev; revision() could pick the NULL row and report "Revision not found".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { Ctx } from '../src/content/service.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-rev-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))

test('the publish revision resolves to the published snapshot, for the draft and the published id', () => {
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
  const owner = app.admin.createUser({ email: 'o@test.dev', passwordHash: 'x', isInstanceAdmin: true })
  const project = app.admin.createProject({ name: 'Rev', ownerId: owner.id })
  app.schemas.save(project.id, { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] }, { via: 'code', author: owner.id, force: true })
  const ctx: Ctx = { project: app.project(project.id), ds: app.dataset(app.project(project.id)), access: resolveAccess({ kind: 'user', user: owner }, project.id, () => 'owner') }
  app.content.actions(ctx, [{ actionType: 'create', type: 'post', id: 'p1', attributes: { title: 'Draft' } }])
  const r = app.content.actions(ctx, [{ actionType: 'publish', id: 'p1' }])
  const rev = r.transactionId
  for (const id of ['p1', 'drafts.p1']) {
    const doc = app.store.revision(ctx.ds, id, rev)
    assert.ok(doc, `revision ${rev} of ${id}`)
    assert.equal(doc!._id, 'p1')
    assert.equal(doc!.title, 'Draft')
  }
})
