// TES-736: the snapshot list and detail: sizes (what a snapshot added to its target next to the full size of what it
// restores), who made it, the kind filter, the restored snapshot of a safety snapshot, the activity of one snapshot
// (also for snapshots an operation makes on its own), the inspect route, the MCP tools and their denial paths.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { dataops } from '../src/dataops/service.ts'
import { createHttpApp } from '../src/server/http.ts'
import { handleMcp } from '../src/mcp/server.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { RunStore } from '../src/backups/store.ts'
import { restoredSnapshotId, snapshotIdTime, snapshotViews } from '../src/dataops/snapshot-view.ts'
import { hostedApp, seedProject, tmp } from './dataops-helpers.ts'
import { activityEvents } from './activity-helpers.ts'

async function setup(name: string) {
  const app = hostedApp(tmp(name))
  const http = createHttpApp(app)
  const { project } = await seedProject(app)
  const tok = (label: string, permissions: string[]) => app.admin.createToken({ projectId: project.id, label, permissions: permissions as never })
  const admin = tok('ops', ['admin', 'activity:read'])
  // A project admin in the Studio (a person): restoring a snapshot is a person's (TES-856: Studio only for agents).
  const user = app.admin.createUser({ email: 'restorer@test.dev', name: 'Rita', passwordHash: 'x', status: 'active' })
  app.admin.setMember(project.id, user.id, 'admin')
  const person = { ...app.admin.createSession(user.id), user }
  const call = async (method: string, path: string, token: string | typeof person, body?: unknown) => {
    const auth: Record<string, string> = typeof token === 'string' ? { authorization: `Bearer ${token}` } : { cookie: `separe_session=${token.cookie}`, 'x-csrf-token': token.csrf }
    const r = await http.request(`http://cms.test${path}`, { method, headers: { ...auth, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined })
    return { status: r.status, json: (await r.json().catch(() => null)) as any }
  }
  return { app, project, tok, admin, person, call, P: `/v1/projects/${project.id}` }
}

describe('snapshot sizes', () => {
  test('a snapshot records what it added next to its full size; a later one reuses the files', async () => {
    const { app, project } = await setup('snap-sizes')
    const ops = dataops(app).snapshots
    const first = await ops.create(project.id, { label: 'one' })
    const s1 = first.summary
    assert.ok(s1.totalBytes! > 0)
    assert.equal(s1.uploadedAssets, 2)
    assert.equal(s1.reusedAssets, 0)
    assert.equal(s1.bytes, s1.totalBytes, 'the first snapshot uploads every file: it added its full size')
    const second = (await ops.create(project.id, { label: 'two' })).summary
    assert.equal(second.uploadedAssets, 0)
    assert.equal(second.reusedAssets, 2)
    assert.ok(second.bytes < second.totalBytes!, 'a later snapshot adds only its data')
    // The inspect route's sizes agree with the index: total = data + files.
    const info = await ops.inspect(project.id, (await ops.list(project.id))[0].id)
    assert.equal(info.sizes.total, info.sizes.data + info.sizes.files)
    assert.equal(info.sizes.total, second.totalBytes)
    assert.equal(info.sizes.added, second.bytes)
    assert.ok(info.sizes.documents! > 0)
    assert.match(info.compression, /^(zstd|gzip)$/) // the server backup settings' default (zstd where Node has it)
  })

  test('a copy knows what it added; a rescanned row does not; an older row learns its full size when inspected', async () => {
    const { app, project } = await setup('snap-copy')
    const d = dataops(app)
    const target = d.createTarget(project.id, { name: 'disk', kind: 'local', config: { path: tmp('snap-copy-target') } }, { instanceAdmin: true })
    const s = await d.snapshots.create(project.id, { label: 'copy me', by: { kind: 'user', id: 'usr_x', label: 'Ada' } })
    const copied = await d.snapshots.copy(project.id, s.id, 'local', target.id)
    assert.equal(copied.summary.rescanned, undefined)
    assert.equal(copied.summary.bytes, copied.summary.totalBytes, 'a target without the files gets all of them')
    assert.deepEqual(copied.summary.by, { kind: 'user', id: 'usr_x', label: 'Ada' }, 'the copy keeps who made it')
    d.store.deleteSnapshot(project.id, target.id, s.id)
    await d.snapshots.rescan(project.id, target.id)
    const found = d.store.snapshot(project.id, s.id, target.id)!
    assert.equal(found.summary.rescanned, true)
    assert.equal((await d.snapshots.inspect(project.id, s.id, target.id)).sizes.added, null, 'what a rescanned snapshot added is not known')
    // A row from before TES-736 (no totalBytes): the inspect route computes it and the index keeps it.
    const local = d.store.snapshot(project.id, s.id, 'local')!
    const { totalBytes: _t, ...old } = local.summary
    d.store.upsertSnapshot({ ...local, summary: old })
    const info = await d.snapshots.inspect(project.id, s.id)
    assert.equal(d.store.snapshot(project.id, s.id, 'local')!.summary.totalBytes, info.sizes.total)
  })
})

describe('who made it and the restored snapshot', () => {
  test('a person, a token, a schedule, the server, and older rows from the backup history', async () => {
    const { app, project } = await setup('snap-by')
    const d = dataops(app)
    const user = app.admin.createUser({ email: 'ada@example.com', name: 'Ada Lovelace' })
    const byUser = await d.snapshots.create(project.id, { label: 'mine', by: { kind: 'user', id: user.id, label: 'Ada' } })
    const byToken = await d.snapshots.create(project.id, { by: { kind: 'token', id: 'tok_1', label: 'CI' } })
    const sched = d.createSchedule(project.id, { name: 'Nightly', cron: '0 3 * * *', target: 'local' })
    const scheduled = (await d.runSchedule(sched))!
    const older = await d.snapshots.create(project.id, { actor: 'ada@example.com' }) // a row from before `by`: its run names the person
    const anonymous = await d.snapshots.create(project.id, {})
    const safety = await d.snapshots.create(project.id, { kind: 'safety', label: `before restore of ${byUser.id}` })
    const rows = [byUser, byToken, scheduled, older, anonymous, safety].map((s) => d.store.snapshot(project.id, s.id)!)
    const views = snapshotViews(app, d.store, project.id, rows)
    assert.deepEqual(views[0].createdBy, { kind: 'user', id: user.id, name: 'Ada Lovelace' }, 'the current name')
    assert.deepEqual(views[1].createdBy, { kind: 'token', id: 'tok_1', name: 'CI' })
    assert.deepEqual(views[2].createdBy, { kind: 'schedule', id: sched.id, name: 'Nightly' })
    assert.deepEqual(views[2].schedule, { id: sched.id, name: 'Nightly', exists: true })
    assert.deepEqual(views[3].createdBy, { kind: 'user', id: user.id, name: 'Ada Lovelace' })
    assert.equal(views[4].createdBy, null, 'nobody is named when nothing recorded it')
    assert.deepEqual(views[5].createdBy, { kind: 'system', id: null, name: 'Server' })
    assert.deepEqual(views[5].restoreOf, { id: byUser.id, createdAt: byUser.createdAt, label: 'mine', targetId: 'local', exists: true })
    assert.equal(new RunStore(app.admin.db).snapshotActors(project.id, [older.id]).get(older.id), 'ada@example.com')
  })

  test('snapshot ids carry their time; safety labels name the restored snapshot', () => {
    assert.equal(snapshotIdTime('20261202T072124404Z-a6a6f9'), '2026-12-02T07:21:24.404Z')
    assert.equal(snapshotIdTime('20261202T072124Z-a6a6f9'), '2026-12-02T07:21:24.000Z')
    assert.equal(snapshotIdTime('nope'), null)
    assert.equal(restoredSnapshotId('before restore of 20261202T072124404Z-a6a6f9'), '20261202T072124404Z-a6a6f9')
    assert.equal(restoredSnapshotId('before import (overwrite)'), null)
  })
})

describe('HTTP and MCP', () => {
  test('the list (kinds, views), the inspect route, the activity of one snapshot, and the denials', async () => {
    const { app, project, tok, admin, person, call, P } = await setup('snap-http')
    const created = await call('POST', `${P}/snapshots`, admin.secret, { label: 'Before the redesign' })
    assert.equal(created.status, 201)
    const id = created.json.snapshot.id
    // A restore takes a safety snapshot: it records its creation, by the person who restored (a token never restores).
    assert.equal((await call('POST', `${P}/snapshots/${id}/restore`, admin.secret, { datasets: ['production'] })).json.error.code, 'studio_only')
    assert.equal((await call('POST', `${P}/snapshots/${id}/restore`, person, { datasets: ['production'] })).status, 200)
    const list = await call('GET', `${P}/snapshots`, admin.secret)
    assert.equal(list.status, 200)
    const safety = list.json.snapshots.find((s: any) => s.kind === 'safety')
    assert.deepEqual(safety.restoreOf.id, id)
    assert.equal(safety.createdBy.kind, 'user')
    assert.equal(safety.createdBy.name, 'Rita')
    const manual = list.json.snapshots.find((s: any) => s.id === id)
    assert.deepEqual(manual.createdBy, { kind: 'token', id: admin.token.id, name: 'ops' })
    assert.ok(manual.summary.totalBytes > 0)
    // ?kind= filters (one or a comma list); an unknown kind is a 400 with the kinds in the hint.
    assert.deepEqual((await call('GET', `${P}/snapshots?kind=safety`, admin.secret)).json.snapshots.map((s: any) => s.id), [safety.id])
    assert.equal((await call('GET', `${P}/snapshots?kind=manual,scheduled`, admin.secret)).json.total, 1)
    const bad = await call('GET', `${P}/snapshots?kind=weekly`, admin.secret)
    assert.equal(bad.status, 400)
    assert.match(bad.json.error.hint, /manual, scheduled, safety/)

    // Inspect: without ?target the target that holds it; sizes, who, and where its activity is.
    const info = await call('GET', `${P}/snapshots/${id}`, admin.secret)
    assert.equal(info.status, 200)
    assert.equal(info.json.targetId, 'local')
    assert.equal(info.json.sizes.total, info.json.sizes.data + info.json.sizes.files)
    assert.equal(info.json.createdBy.name, 'ops')
    assert.equal(info.json.activity.allowed, true)
    const events = activityEvents(app, { projectId: project.id }).filter((e) => e.target.type === 'snapshot')
    assert.ok(events.some((e) => e.action === 'snapshot.create' && e.target.id === safety.id && e.summary === 'Made a safety snapshot'), 'a safety snapshot has its creation in the log')
    assert.equal(events.filter((e) => e.action === 'snapshot.create' && e.target.id === id).length, 1, 'the route records a manual snapshot once')
    const log = await call('GET', `${info.json.activity.path}&pageSize=50`, admin.secret)
    assert.equal(log.status, 200)
    assert.deepEqual(new Set(log.json.events.map((e: any) => e.action)), new Set(['snapshot.create', 'snapshot.restore']))

    // Denials: the detail and the list need admin; a snapshot's activity needs activity:read.
    const editor = tok('ed', ['content:read', 'content:write'])
    assert.equal((await call('GET', `${P}/snapshots/${id}`, editor.secret)).status, 403)
    assert.equal((await call('GET', `${P}/snapshots?kind=manual`, editor.secret)).status, 403)
    assert.equal((await call('GET', info.json.activity.path, editor.secret)).status, 403)
  })

  test('MCP: get_snapshot with its activity, list_snapshots with sizes and kinds, and the denials', async () => {
    const { app, project, tok, admin } = await setup('snap-mcp')
    const reader = tok('reader', ['content:read'])
    const acc = (t: typeof admin.token) => resolveAccess({ kind: 'token', token: t }, project.id, () => undefined)
    const call = async (t: typeof admin.token, name: string, args: unknown = {}) => {
      const r = await handleMcp(app, acc(t), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { toolsets: 'all' }) as any
      return { error: r.json.result.isError, data: JSON.parse(r.json.result.content[0].text) }
    }
    const tools = ((await handleMcp(app, acc(admin.token), { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { toolsets: 'all' })) as any).json.result.tools
    const get = tools.find((t: any) => t.name === 'get_snapshot')
    assert.equal(get.annotations.readOnlyHint, true)
    assert.equal(get.title, 'Snapshot details')
    const made = await call(admin.token, 'create_snapshot', { label: 'agent' })
    assert.equal(made.error, false)
    assert.ok(made.data.size.total >= made.data.size.added)
    const listed = await call(admin.token, 'list_snapshots', { kind: 'manual' })
    assert.equal(listed.data.snapshots[0].createdBy.name, 'ops')
    assert.ok(listed.data.snapshots[0].size.total > 0)
    assert.equal((await call(admin.token, 'list_snapshots', { kind: 'weekly' })).error, true)
    const one = await call(admin.token, 'get_snapshot', { id: made.data.id })
    assert.equal(one.error, false, JSON.stringify(one.data).slice(0, 300))
    assert.equal(one.data.label, 'agent')
    assert.equal(typeof one.data.assets, 'number', 'the file list is a count')
    assert.equal(one.data.settings, undefined)
    assert.ok(one.data.sizes.total > 0)
    assert.deepEqual(one.data.activity.map((e: any) => e.action), ['snapshot.create'])
    assert.equal(one.data.activity[0].via, 'mcp')
    // Without admin: no snapshot tools.
    const denied = await call(reader.token, 'get_snapshot', { id: made.data.id })
    assert.equal(denied.error, true)
  })
})
