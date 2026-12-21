// TES-925: the trash of projects: who may delete, restore and delete for good, that a restored project is exactly as it
// was, what stands in the way of a restore, and that deleting for good is safe to interrupt and to run twice at once.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { securityHarness, type CallOpts } from './security-helpers.ts'
import { activityEvents } from './activity-helpers.ts'
import { png } from './dataops-helpers.ts'
import { dataops } from '../src/dataops/service.ts'
import { purgeDueProjects, purgeProject, restoreProject, setProjectTrashDays } from '../src/projects/trash.ts'
import { SERVER_RESTORED_KEY } from '../src/store/live-projects.ts'
import { localProjectId, unknownProject } from '../src/cli/local.ts'
import { acquireLease, holderId } from '../src/store/leases.ts'

process.env.SEPARE_SECRET_KEY ??= 'project-trash-test-key'
const h = await securityHarness()
after(() => h.cleanup())
const { app, call } = h
const DAY = 864e5
const ORG = app.admin.project(h.pid)!.organizationId
const TRASH = `/v1/organizations/${ORG}/deleted-projects`

const ok = async (method: string, path: string, o: CallOpts = {}) => { const r = await call(method, path, o); assert.ok(r.status < 300, `${method} ${path}: ${r.status} ${r.text}`); return r.json }
const refused = async (status: number, code: string, method: string, path: string, o: CallOpts = {}) => { const r = await call(method, path, o); assert.deepEqual([r.status, r.json?.error?.code], [status, code], `${method} ${path}: ${r.text}`); return r.json.error }

/** A project with a bit of everything a restore has to bring back. */
async function project(name: string) {
  const id = (await ok('POST', '/v1/projects', { body: { name, organizationId: ORG } })).project.id as string
  const P = `/v1/projects/${id}`
  await ok('PATCH', `${P}/datasets/production`, { body: { visibility: 'public' } })
  await ok('POST', `${P}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  const token = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'], {}, id)
  const mutate = (mutations: unknown[]) => ok('POST', `/p/${id}/v1/data/mutate/production`, { token, body: { mutations } })
  await mutate([{ create: { _id: 'a', _type: 'post', title: 'First' } }, { create: { _id: 'drafts.b', _type: 'post', title: 'A draft' } }])
  await mutate([{ patch: { id: 'a', set: { title: 'Second' } } }])
  const file = await call('POST', `/p/${id}/v1/assets/images/production?filename=x.png`, { token, raw: await png('#cc3366') as never, headers: { 'content-type': 'image/png' } })
  assert.ok(file.status < 300, file.text)
  await ok('POST', `${P}/hooks`, { body: { name: 'Site', url: 'https://example.com/hook', dataset: 'production', on: ['create', 'update', 'delete'] } })
  const snapshot = (await ok('POST', `${P}/snapshots`, { body: {} })).snapshot.id as string
  return { id, P, token, mutate, image: new URL(file.json.document.url).pathname, snapshot }
}
const trash = (id: string) => ok('DELETE', `/v1/projects/${id}?confirm=${id}`)
/** As if it had been deleted that long ago. */
const age = (id: string, ms: number) => app.admin.db.prepare('UPDATE projects SET deleted_at = ? WHERE id = ?').run(new Date(Date.now() - ms).toISOString(), id)
/** Does the server's disk hold files of the project: media, and snapshots? */
const dirs = (id: string) => [join(h.dir, 'blobs', id), join(h.dir, 'snapshots', id)].map((d) => existsSync(d) && readdirSync(d, { recursive: true, withFileTypes: true }).some((f) => f.isFile()))
const count = (table: string, id: string) => Number((app.admin.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ?`).get(id) as { n: number }).n)

test('deleting moves a project to the trash, and restoring brings it back exactly as it was', async () => {
  const p = await project('Shop')
  const member = await h.member('shop-editor@x.test', 'editor', p.id)
  const as = { cookie: member.cookie, csrf: member.csrf }
  const look = async () => ({
    project: (({ project: { updatedAt: _u, ...x } }) => x)(await ok('GET', p.P)),
    docs: (await ok('GET', `/p/${p.id}/v1/data/query/production?perspective=raw&query=*[]|order(_id)`, { token: p.token })).result,
    history: count('revisions r JOIN datasets d ON d.id = r.dataset_id', p.id),
    members: (await ok('GET', `${p.P}/members`)).members.map((m: any) => [m.email, m.role]),
    tokens: (await ok('GET', `${p.P}/tokens`)).tokens.map((t: any) => t.id),
    hooks: (await ok('GET', `${p.P}/hooks`)).hooks,
    snapshots: (await ok('GET', `${p.P}/snapshots`)).snapshots.map((s: any) => s.id),
    settings: app.admin.project(p.id)!.settings,
    editor: (await ok('GET', '/v1/projects', as)).projects.map((x: any) => x.id),
    image: (await call('GET', p.image, { anonymous: true })).status,
  })
  const before = await look()
  const asked = await ok('DELETE', `${p.P}?dryRun=true`)
  assert.deepEqual([asked.trashed, asked.days, asked.canRestore, asked.snapshots[0].snapshots], [true, 90, true, 1])
  await refused(400, 'bad_request', 'DELETE', p.P)

  const gone = await trash(p.id)
  assert.deepEqual([gone.trashed, gone.canRestore, gone.organizationId], [true, true, ORG])
  assert.equal(Math.round((Date.parse(gone.restoreUntil) - Date.parse(gone.deletedAt)) / DAY), 90)
  // Off at once, everywhere.
  assert.equal((await call('GET', p.P)).status, 404)
  assert.equal((await call('GET', `/p/${p.id}/v1/data/query/production?query=1`, { anonymous: true })).status, 404)
  assert.equal((await call('GET', `/p/${p.id}/v1/data/query/production?query=1`, { token: p.token })).status, 401)
  assert.equal((await call('GET', p.image, { anonymous: true })).status, 404)
  assert.deepEqual((await ok('GET', '/v1/projects', as)).projects, [])
  assert.ok(!(await ok('GET', '/v1/projects?archived=include')).projects.some((x: any) => x.id === p.id))
  await refused(404, 'not_found', 'DELETE', `${p.P}?confirm=${p.id}`)
  assert.equal(app.identity.orgs.projectCount(ORG), 1, 'it counts in no quota')

  const list = await ok('GET', TRASH)
  const item = list.projects.find((x: any) => x.id === p.id)
  assert.deepEqual([item.name, item.deletedBy.name.length > 0, item.daysLeft, item.state, item.datasets, item.fileBytes > 0, item.snapshots[0].kind], ['Shop', true, 90, 'restorable', ['production'], true, 'local'])
  assert.deepEqual((await ok('GET', '/v1/instance/deleted-projects')).projects.map((x: any) => x.id), [p.id])

  const dry = await ok('POST', `${TRASH}/${p.id}/restore`, { body: { dryRun: true } })
  assert.deepEqual([dry.dryRun, dry.missed.total, app.admin.inTrash(p.id)], [true, 0, true])
  const back = await ok('POST', `${TRASH}/${p.id}/restore`)
  assert.deepEqual([back.id, back.dryRun, back.warnings], [p.id, false, []])
  assert.deepEqual(await look(), before)
  await p.mutate([{ patch: { id: 'a', set: { title: 'Third' } } }]) // its token and its writes work again
  assert.deepEqual(activityEvents(app, { projectId: p.id }).map((e) => e.action).filter((a) => /^project\.(trashed|restored|deleted)$/.test(a)), ['project.restored', 'project.trashed'])
  await refused(404, 'not_found', 'POST', `${TRASH}/${p.id}/restore`)
})

test('who may: admins of the project delete, administrators of the organization restore, agents and tokens neither', async () => {
  const p = await project('Rights')
  const admin = await h.member('rights-admin@x.test', 'admin', p.id)
  const editor = await h.member('rights-editor@x.test', 'editor', p.id)
  const boss = await h.member('rights-boss@x.test', 'viewer', p.id)
  app.identity.orgs.setMember(ORG, boss.user.id, 'administrator')
  const who = (m: typeof admin) => ({ cookie: m.cookie, csrf: m.csrf })
  await refused(403, 'forbidden', 'DELETE', `${p.P}?confirm=${p.id}`, who(editor))
  const token = await h.token(['admin'], {}, p.id)
  assert.equal((await call('DELETE', `${p.P}?confirm=${p.id}`, { token })).status, 403)
  const org = (await ok('POST', `/v1/organizations/${ORG}/tokens`, { body: { label: 'agent', role: 'administrator', currentPassword: 'owner-password-1' } })).secret as string
  assert.equal((await call('DELETE', `${p.P}?confirm=${p.id}`, { token: org })).status, 403)

  // The project's own admin deletes it, and cannot bring it back or see it: no Undo is offered.
  const gone = await ok('DELETE', `${p.P}?confirm=${p.id}`, who(admin))
  assert.deepEqual([gone.trashed, gone.canRestore], [true, false])
  for (const [m, path] of [['GET', TRASH], ['POST', `${TRASH}/${p.id}/restore`], ['DELETE', `${TRASH}/${p.id}?confirm=Rights`]]) {
    assert.ok([403, 404].includes((await call(m, path, who(admin))).status), `${m} ${path}`)
    assert.equal((await call(m, path, { anonymous: true })).status, 401, `${m} ${path}`)
  }
  await refused(403, 'forbidden', 'GET', '/v1/instance/deleted-projects', who(boss))
  await refused(403, 'forbidden', 'PATCH', '/v1/instance/deleted-projects', { ...who(boss), body: { days: 1 } })
  // An organization token reads the list and is sent to the Studio for the rest.
  assert.ok((await ok('GET', TRASH, { token: org })).projects.some((x: any) => x.id === p.id))
  const e = await refused(403, 'studio_only', 'POST', `${TRASH}/${p.id}/restore`, { token: org })
  assert.match(e.details.url, new RegExp(`/organizations/${ORG}/settings/deleted-projects$`))
  await refused(403, 'studio_only', 'DELETE', `${TRASH}/${p.id}?confirm=Rights`, { token: org })
  // A project of another organization is unknown here, deleted or not.
  const other = (await ok('POST', '/v1/organizations', { body: { name: 'Other', slug: 'other', administratorEmail: 'owner@sec.test', currentPassword: 'owner-password-1' } })).organization.id
  await refused(404, 'not_found', 'POST', `/v1/organizations/${other}/deleted-projects/${p.id}/restore`)
  await refused(404, 'not_found', 'POST', `${TRASH}/nosuchid/restore`)
  await ok('POST', `${TRASH}/${p.id}/restore`, who(boss))
})

test('what stands in the way of a restore: the quota, a suspended organization; an archived project comes back archived', async () => {
  const p = await project('Blocked')
  await ok('POST', `${p.P}/archive`, { body: { confirm: true } })
  await trash(p.id)
  const O = `/v1/organizations/${ORG}`
  await ok('PATCH', O, { body: { quotas: { projects: app.identity.orgs.projectCount(ORG) } } })
  await refused(409, 'quota_exceeded', 'POST', `${TRASH}/${p.id}/restore`, { body: { dryRun: true } })
  await refused(409, 'quota_exceeded', 'POST', `${TRASH}/${p.id}/restore`)
  await ok('PATCH', O, { body: { quotas: { projects: null, storageBytes: 1 } } })
  const boss = await h.member('blocked-boss@x.test', 'viewer')
  app.identity.orgs.setMember(ORG, boss.user.id, 'administrator')
  await ok('PATCH', O, { body: { suspended: true } })
  await refused(423, 'organization_suspended', 'POST', `${TRASH}/${p.id}/restore`, { cookie: boss.cookie, csrf: boss.csrf })
  await ok('PATCH', O, { body: { suspended: false } })
  const back = await ok('POST', `${TRASH}/${p.id}/restore`)
  assert.deepEqual([back.warnings.length, /storage/.test(back.warnings[0]), /archived/.test(back.warnings[1])], [2, true, true])
  assert.ok(app.admin.project(p.id)!.archivedAt)
  await ok('PATCH', O, { body: { quotas: { storageBytes: null } } })
})

test('for good: by typing the name, or by the job when the time is over; files, rows and secrets go, snapshots stay unless asked', async () => {
  const mine = await project('Mine'), old = await project('Old')
  assert.deepEqual(dirs(mine.id), [true, true])
  await trash(mine.id); await trash(old.id)
  await refused(400, 'bad_request', 'DELETE', `${TRASH}/${mine.id}`)
  await refused(400, 'bad_request', 'DELETE', `${TRASH}/${mine.id}?confirm=mine`)
  await refused(400, 'bad_request', 'DELETE', `${TRASH}/${mine.id}?confirm=Mine&snapshots=all`)
  assert.deepEqual((await ok('DELETE', `${TRASH}/${mine.id}?confirm=Mine&snapshots=delete`)).keptSnapshots, [])
  assert.deepEqual(dirs(mine.id), [false, false])

  assert.deepEqual(await purgeDueProjects(app), { deleted: [], failed: [] }, 'its time is not over')
  age(old.id, 90 * DAY + 1000)
  assert.deepEqual(await purgeDueProjects(app), { deleted: [old.id], failed: [] })
  assert.deepEqual(dirs(old.id), [false, true], 'the job leaves the snapshots')
  for (const id of [mine.id, old.id]) {
    for (const t of ['datasets', 'webhooks', 'api_tokens', 'memberships', 'snapshots', 'redirects', 'i18n_dictionary', 'schema_versions']) assert.equal(count(t, id), 0, `${t} of ${id}`)
    assert.equal(app.admin.storedProject(id), undefined)
    await refused(404, 'not_found', 'POST', `${TRASH}/${id}/restore`)
  }
  const last = activityEvents(app, { projectId: old.id, action: 'project.deleted' })[0]
  assert.deepEqual([last.actor?.kind ?? (last as any).actorKind, (last.details as any).keptSnapshots?.[0]?.snapshots], ['system', 1])
})

test('after a server restore the job waits a week, so a project the archive brought back can be restored', async () => {
  const p = await project('Archived')
  await trash(p.id); age(p.id, 100 * DAY)
  app.admin.settings.set(SERVER_RESTORED_KEY, new Date(Date.now() - DAY).toISOString()) // what a restore writes into the database
  assert.deepEqual(await purgeDueProjects(app), { deleted: [], failed: [] })
  assert.equal((await ok('GET', TRASH)).projects.find((x: any) => x.id === p.id).daysLeft, 6)
  assert.deepEqual(await purgeDueProjects(app, Date.now() + 6 * DAY + 1000), { deleted: [p.id], failed: [] })
  app.admin.settings.set(SERVER_RESTORED_KEY, null)
})

test('agents and the command line see that a project is deleted, and until when', async () => {
  const p = await project('Seen')
  await trash(p.id)
  const org = (await ok('POST', `/v1/organizations/${ORG}/tokens`, { body: { label: 'agent 2', role: 'administrator', currentPassword: 'owner-password-1' } })).secret as string
  const dev = (await ok('POST', `/v1/organizations/${ORG}/tokens`, { body: { label: 'agent 3', role: 'developer', currentPassword: 'owner-password-1' } })).secret as string
  const list = async (token: string, args: object) => (await ok('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_projects', arguments: args } } })).result.structuredContent
  assert.equal('deletedProjects' in await list(org, {}), false)
  const seen = (await list(org, { deleted: true })).deletedProjects
  assert.deepEqual([seen.length, seen[0].id, seen[0].daysLeft], [1, p.id, 90])
  assert.match(seen[0].studioUrl, /\/admin\/organizations\/[^/]+\/settings\/deleted-projects$/)
  assert.deepEqual((await list(dev, { deleted: true })).deletedProjects, [])

  const u = unknownProject(app, p.id, 'x')
  assert.match(u.message, /is deleted/)
  assert.equal(unknownProject(app, 'nosuchid', 'x').message, 'Unknown project nosuchid')
  assert.throws(() => localProjectId(app, p.id), /is deleted/)
  await ok('DELETE', `${TRASH}/${p.id}?confirm=Seen&snapshots=delete`)
})

test('deleting for good can be interrupted, and two processes do not get in each other\'s way', async () => {
  const p = await project('Halfway')
  await trash(p.id)
  // Another process works on it: this one does not, and does not count it as a failure.
  const lease = `project-trash:${p.id}`, other = holderId('other').replace(/^[^:]*/, 'another-host')
  assert.ok(acquireLease(app.admin.db, lease, other, 60_000))
  age(p.id, 91 * DAY)
  assert.deepEqual(await purgeDueProjects(app), { deleted: [], failed: [] })
  await refused(409, 'project_trash_busy', 'POST', `${TRASH}/${p.id}/restore`)
  app.admin.db.prepare('DELETE FROM scheduler_leases WHERE name = ?').run(lease)

  // The storage does not answer in the middle of it.
  const del = app.blobs.delete
  app.blobs.delete = () => { throw new Error('storage is down') }
  const error = console.error; console.error = () => {}
  try {
    assert.deepEqual(await purgeDueProjects(app), { deleted: [], failed: [p.id] })
    await refused(502, 'project_delete_unfinished', 'DELETE', `${TRASH}/${p.id}?confirm=Halfway`)
  } finally { app.blobs.delete = del; console.error = error }
  assert.equal((await ok('GET', TRASH)).projects.find((x: any) => x.id === p.id).state, 'deleting')
  await refused(409, 'project_deleting', 'POST', `${TRASH}/${p.id}/restore`)
  setProjectTrashDays(app, 3650) // what began is finished whatever the setting says
  assert.deepEqual(await purgeDueProjects(app), { deleted: [p.id], failed: [] })
  setProjectTrashDays(app, 90)

  const q = await project('Twice')
  await trash(q.id)
  const both = await Promise.allSettled([purgeProject(app, q.id, { actor: undefined }), purgeProject(app, q.id, { actor: undefined }), restoreProject(app, q.id, { actor: undefined })])
  assert.deepEqual(both.map((r) => r.status), ['fulfilled', 'rejected', 'rejected'])
  assert.equal(activityEvents(app, { projectId: q.id, action: 'project.deleted' }).length, 1)
})

test('snapshots that cannot be deleted stop the final delete before anything is gone', async () => {
  const p = await project('Remote')
  await trash(p.id)
  const ops = dataops(app), real = ops.snapshots.fetch
  const target = ops.store.createTarget({ projectId: p.id, name: 'Vault', kind: 's3', config: { bucket: 'b', region: 'eu', accessKeyId: 'AKIAEXAMPLE1' }, secrets: {}, encrypt: false })
  app.admin.db.prepare('UPDATE snapshots SET target_id = ? WHERE project_id = ?').run(target.id, p.id)
  ops.snapshots.fetch = async () => { throw new Error('the bucket does not answer') }
  after(() => { ops.snapshots.fetch = real })
  const e = await refused(502, 'snapshots_not_deleted', 'DELETE', `${TRASH}/${p.id}?confirm=Remote&snapshots=delete`)
  assert.equal(e.details.targets[0].target, 'Vault')
  await ok('POST', `${TRASH}/${p.id}/restore`)
  assert.equal((await ok('GET', `/p/${p.id}/v1/data/query/production?query=count(*)`, { token: p.token })).result > 0, true)
  await trash(p.id)
  // A target nobody can reach any more does not hold the project here for ever: its snapshots stay, and the answer says so.
  app.admin.db.prepare("UPDATE snapshots SET target_id = 'bkt_gone' WHERE project_id = ?").run(p.id)
  const kept = (await ok('DELETE', `${TRASH}/${p.id}?confirm=Remote&snapshots=delete`)).keptSnapshots
  assert.deepEqual([kept[0].targetId, kept[0].stays], ['bkt_gone', 'unreachable'])
})

test('the setting: days a deleted project can be restored; 0 deletes for good at once', async () => {
  const S = '/v1/instance/deleted-projects'
  const p = await project('Setting')
  await trash(p.id); age(p.id, 10 * DAY)
  for (const days of [-1, 1.5, '30', 99999, null]) await refused(400, 'bad_request', 'PATCH', S, { body: { days } })
  assert.deepEqual((await ok('PATCH', S, { body: { days: 7, dryRun: true } })).settings, { days: 7, default: 90, projects: 1, due: 1 })
  assert.equal((await ok('GET', S)).settings.days, 90)
  assert.equal((await ok('PATCH', S, { body: { days: 30 } })).settings.due, 0)
  assert.equal((await ok('GET', S)).projects[0].daysLeft, 20)
  await ok('POST', `${TRASH}/${p.id}/restore`)
  await ok('PATCH', S, { body: { days: 0 } })
  assert.deepEqual((({ trashed, canRestore }) => [trashed, canRestore])(await ok('DELETE', `${p.P}?dryRun=true`)), [false, false])
  const gone = await ok('DELETE', `${p.P}?confirm=${p.id}&snapshots=delete`)
  assert.deepEqual([gone.trashed, gone.restoreUntil, gone.canRestore, app.admin.storedProject(p.id)], [false, null, false, undefined])
  assert.deepEqual(dirs(p.id), [false, false])
  await ok('PATCH', S, { body: { days: 90 } })
  await refused(400, 'bad_request', 'DELETE', `/v1/projects/${h.pid}?confirm=${h.pid}&snapshots=delete`)
})

test('an organization with deleted projects cannot be deleted', async () => {
  const oid = (await ok('POST', '/v1/organizations', { body: { name: 'Agency', slug: 'agency', administratorEmail: 'owner@sec.test', currentPassword: 'owner-password-1' } })).organization.id as string
  const id = (await ok('POST', `/v1/organizations/${oid}/projects`, { body: { name: 'Client' } })).project.id as string
  await trash(id)
  const e = await refused(409, 'organization_has_deleted_projects', 'DELETE', `/v1/organizations/${oid}`)
  assert.deepEqual(e.details.projects, [{ id, name: 'Client' }])
  await ok('DELETE', `/v1/organizations/${oid}/deleted-projects/${id}?confirm=Client`)
  assert.equal((await call('DELETE', `/v1/organizations/${oid}`)).status, 204)
})
