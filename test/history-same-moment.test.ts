// The history keeps the order of the writes when several of them have the same time (a fast script, two people at once).
// Every edit asks for the revision before it: with another one, an edit of the same person merged into the wrong
// revision and that one was lost.
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { Ctx } from '../src/content/service.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-same-moment-'))
test.after(() => { mock.timers.reset(); rmSync(dir, { recursive: true, force: true }) })

test('edits of two people in one millisecond: every step stays, newest first', () => {
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
  const [anna, ben] = ['anna', 'ben'].map((n) => app.admin.createUser({ email: `${n}@test.dev`, passwordHash: 'x', isInstanceAdmin: true }))
  const project = app.admin.createProject({ name: 'Moment', ownerId: anna.id })
  app.schemas.save(project.id, { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] }, { via: 'code', author: anna.id, force: true })
  const as = (user: typeof anna): Ctx => ({ project: app.project(project.id), ds: app.dataset(app.project(project.id)), access: resolveAccess({ kind: 'user', user }, project.id, () => 'owner') })
  const a = as(anna), b = as(ben)
  mock.timers.enable({ apis: ['Date'], now: Date.now() })
  // One document per write, then two in one write: the store reads the revision before them in two ways.
  for (const ids of [['one'], ['two', 'three']]) {
    const revs: string[] = []
    const set = (ctx: Ctx, title: string) => revs.push(app.content.mutate(ctx, ids.map((id) => ({ patch: { id, set: { title } } }))).transactionId)
    revs.push(app.content.mutate(a, ids.map((id) => ({ create: { _id: id, _type: 'post', title: '1' } }))).transactionId)
    for (let i = 2; i <= 9; i++) set(i % 2 ? a : b, String(i))
    for (const id of ids) {
      assert.deepEqual(app.store.history(a.ds, id, 50).map((r) => r.rev), revs.toReversed(), id)
      assert.deepEqual(app.store.history(a.ds, id, 2).map((r) => r.rev), revs.slice(-2).toReversed(), `${id}, the newest two`)
      assert.equal(app.store.revision(a.ds, id, revs[0])?.title, '1')
    }
  }
})
