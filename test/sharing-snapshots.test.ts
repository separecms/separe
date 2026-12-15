// TES-850: snapshots and Copy to another server carry who may open or change a document. A snapshot holds the lists of
// each dataset's restricted and locked documents (own and inherited down a page tree); a restore into a new dataset or
// on another server gives the restored documents their lists before they are written, people found by email there;
// a restore into the same dataset brings back the list of a document that is gone and leaves the lists of the
// documents that are there alone. Without it a restricted document came back open to everyone. Runs on both engines.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { hostedApp, seedProject, tmp, SCHEMA } from './dataops-helpers.ts'
import { dataops } from '../src/dataops/service.ts'
import { createHttpApp } from '../src/server/http.ts'
import { systemCtx } from '../src/dataops/core.ts'
import type { App } from '../src/server/context.ts'
import type { Ctx } from '../src/content/types.ts'
import type { User } from '../src/store/types.ts'

process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'
process.env.SEPARE_SECRET_KEY ??= 'sharing-snapshots-key-0123456789'

const dirs: string[] = []
const closers: (() => unknown)[] = []
const mk = (p: string) => { const d = tmp(p); dirs.push(d); return d }
after(async () => { for (const c of closers) await c(); for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

const MEMO = { name: 'memo', type: 'document', tree: {}, perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }] }
const ref = (id: string) => ({ _type: 'reference', _ref: id })

async function sharedProject(app: App, id?: string) {
  const { project } = await seedProject(app, { id })
  app.schemas.save(project.id, { types: [...SCHEMA.types, MEMO] } as never, { via: 'code', author: 'test', force: true })
  const ds = app.dataset(app.project(project.id), 'production')
  app.content.mutate(systemCtx(app, app.project(project.id), ds, 'test'), [
    { createOrReplace: { _id: 'plan', _type: 'memo', title: 'SECRET PLAN', _visibility: 'private' } },
    { createOrReplace: { _id: 'plan-child', _type: 'memo', title: 'SECRET CHILD', parent: ref('plan'), _visibility: 'private' } },
    { createOrReplace: { _id: 'rules', _type: 'memo', title: 'House rules' } },
    { createOrReplace: { _id: 'open', _type: 'memo', title: 'Open memo' } },
  ])
  return { project: app.project(project.id), ds }
}
function person(app: App, projectId: string, email: string, role: 'editor' | 'admin' = 'editor'): User {
  const u = app.admin.createUser({ email, name: email.split('@')[0], status: 'active' })
  app.admin.setMember(projectId, u.id, role)
  return app.admin.userById(u.id)!
}
const ctxOf = (app: App, projectId: string, dataset: string, user: User): Ctx => {
  const project = app.project(projectId)
  return { project, ds: app.dataset(project, dataset), access: app.identity.userAccess(projectId, user)! } as Ctx
}
const ids = (app: App, projectId: string, dataset: string, user: User) =>
  [...app.store.load(app.dataset(app.project(projectId), dataset)).values()].filter((d) => d._type === 'memo' && app.content.canRead(ctxOf(app, projectId, dataset, user), d)).map((d) => d._id).sort()

test('a restore into a new dataset gives the restored documents their lists (restricted, inherited, locked); a dry run says how many', async () => {
  const app = hostedApp(mk('ss-new'))
  const { project } = await sharedProject(app)
  const ada = person(app, project.id, 'ada@snap.test', 'admin')
  const bob = person(app, project.id, 'bob@snap.test')
  const eve = person(app, project.id, 'eve@snap.test')
  const as = ctxOf(app, project.id, 'production', ada)
  app.sharing.update(as, 'plan', { restricted: true, add: [{ user: bob.id, level: 'view' }] })
  app.sharing.update(as, 'rules', { generalAccess: 'view', add: [{ user: bob.id, level: 'edit' }] })
  assert.deepEqual(ids(app, project.id, 'production', eve), ['open', 'rules'])

  const ops = dataops(app)
  const snap = await ops.snapshots.create(project.id, { label: 'with lists' })
  const manifest = await ops.snapshots.manifest(project.id, snap.id)
  const lists = manifest.datasets.find((d) => d.name === 'production')!.access!
  assert.deepEqual(lists.map((l) => [l.id, l.general, !!l.inherited]), [['plan', 'restricted', false], ['plan-child', 'restricted', true], ['rules', 'view', false]])
  assert.ok(lists[0].people.some((p) => p.email === 'bob@snap.test' && p.level === 'view'), 'people with their email')

  const dry = await ops.restore(project.id, snap.id, { author: 'test', mapDatasets: { production: 'copy' }, datasets: ['production'], dryRun: true })
  assert.deepEqual(dry.datasets[0].access, { lists: 2, dropped: 0, skipped: 0 })
  assert.equal(app.admin.dataset(project.id, 'copy'), undefined, 'a dry run creates nothing')

  const r = await ops.restore(project.id, snap.id, { author: 'test', mapDatasets: { production: 'copy' }, datasets: ['production'] })
  assert.equal(r.datasets[0].access!.lists, 2, 'the own lists; the child inherits from its restored parent')
  assert.deepEqual(ids(app, project.id, 'copy', eve), ['open', 'rules'], 'nothing restricted is open to everyone in the copy')
  assert.deepEqual(ids(app, project.id, 'copy', bob), ['open', 'plan', 'plan-child', 'rules'])
  // The lock came along: Bob edits the locked memo, Eve may not.
  const copy = app.dataset(app.project(project.id), 'copy')
  const rules = app.store.load(copy).get('rules')!
  assert.equal(app.sharing.refusal(ctxOf(app, project.id, 'copy', eve), rules, 'edit')?.code, 'document_locked')
  assert.equal(app.sharing.refusal(ctxOf(app, project.id, 'copy', bob), rules, 'edit'), null)
})

test('a restore into the same dataset brings back the list of a document that is gone, never an old list of one that is there', async () => {
  const app = hostedApp(mk('ss-same'))
  const { project, ds } = await sharedProject(app)
  const ada = person(app, project.id, 'ada@same.test', 'admin')
  const eve = person(app, project.id, 'eve@same.test')
  const as = ctxOf(app, project.id, 'production', ada)
  app.sharing.update(as, 'plan', { restricted: true })
  app.sharing.update(as, 'rules', { generalAccess: 'view' })
  const ops = dataops(app)
  const snap = await ops.snapshots.create(project.id, { label: 'before' })
  // Rules is unlocked since (its people decided so): the restore leaves it open. Plan is deleted and purged.
  app.sharing.update(as, 'rules', { restricted: false })
  app.content.mutate(systemCtx(app, project, ds, 'test'), [{ delete: { id: 'plan-child' } }, { delete: { id: 'plan' } }])
  app.sharing.purge(ds, ['plan', 'plan-child'])
  assert.equal(app.sharing.rows(ds).size, 0)
  const r = await ops.restore(project.id, snap.id, { author: 'test', datasets: ['production'], ids: ['plan', 'plan-child', 'rules'] })
  assert.equal(r.datasets[0].access!.lists, 1)
  assert.deepEqual(ids(app, project.id, 'production', eve), ['open', 'rules'], 'the restored plan is restricted again; rules stays unlocked')
  assert.equal(app.sharing.refusal(ctxOf(app, project.id, 'production', eve), app.store.load(ds).get('rules')!, 'edit'), null)
})

test('Copy to another server: the lists go with the documents; people are found by email there, the rest are left out', async () => {
  const prod = hostedApp(mk('ss-prod'), 'http://prod.test')
  const prodProject = prod.admin.createProject({ id: 'liveprod', name: 'Production site' })
  const prodToken = prod.admin.createToken({ projectId: prodProject.id, label: 'deploy', permissions: ['admin'] }).secret
  const bobThere = person(prod, prodProject.id, 'bob@copy.test')
  const eveThere = person(prod, prodProject.id, 'eve@copy.test')
  const server = serve({ fetch: createHttpApp(prod).fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise((r) => server.once('listening', r))
  closers.push(() => new Promise((r) => server.close(() => r(undefined))))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`

  const local = hostedApp(mk('ss-local'))
  const { project } = await sharedProject(local)
  const ada = person(local, project.id, 'ada@copy.test', 'admin')
  const bob = person(local, project.id, 'bob@copy.test')
  const cy = person(local, project.id, 'cy@copy.test')
  local.sharing.update(ctxOf(local, project.id, 'production', ada), 'plan', { restricted: true, add: [{ user: bob.id, level: 'edit' }, { user: cy.id, level: 'view' }] })
  const ops = dataops(local)
  ops.createTarget(project.id, { name: 'prod', kind: 'separe', config: { url, projectId: 'liveprod', token: prodToken } })

  const dry = await ops.copyToServer(project.id, 'prod', { dryRun: true })
  assert.equal(dry.remote.datasets.find((d: any) => d.dataset === 'production').access.lists, 1)
  const first = await ops.copyToServer(project.id, 'prod', {})
  const report = first.remote.datasets.find((d: any) => d.dataset === 'production').access
  assert.deepEqual(report, { lists: 1, dropped: 2, skipped: 0 }, 'Ada (the one who restricted it) and Cy have no account there')
  assert.equal(bobThere.id === bob.id, false, 'another server, other user ids')
  assert.deepEqual(ids(prod, 'liveprod', 'production', eveThere), ['open', 'rules'])
  assert.deepEqual(ids(prod, 'liveprod', 'production', bobThere), ['open', 'plan', 'plan-child', 'rules'], 'Bob, by email')
  const rows = prod.sharing.rows(prod.admin.dataset('liveprod', 'production')!)
  assert.deepEqual([...rows.get('plan')!.people], [[bobThere.id, 'edit']])
})
