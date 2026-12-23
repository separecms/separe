// TES-925: the snapshots that stay when their project is deleted for good (src/backups/kept.ts): the record and its dates,
// the hourly job, a person's delete, and what keeps other files safe: a neighbour on the same target, a live project
// with the same id, a target that is gone, unreachable or empty, two processes, and who is refused.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-kept-snapshots-01234567'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { test, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { securityHarness, type CallOpts } from './security-helpers.ts'
import { activityEvents } from './activity-helpers.ts'
import { tmp } from './dataops-helpers.ts'
import { quickPasswordHash } from './password-helpers.ts'
import { applyRetention, parseSchedule, retentionEnds, type Retention } from '../src/dataops/retention.ts'
import { dataops } from '../src/dataops/service.ts'
import { organizationBackups } from '../src/backups/organization.ts'
import { adoptEarlier, keepKept, keptProjects, keptStore } from '../src/backups/kept.ts'
import { purgeDueProjects, setProjectTrashDays } from '../src/projects/trash.ts'
import { acquireLease, holderId } from '../src/store/leases.ts'
import { SERVER_RESTORED_KEY } from '../src/store/live-projects.ts'

const h = await securityHarness()
const { app, call } = h
const vault = tmp('kept-vault')
after(() => { h.cleanup(); rmSync(vault, { recursive: true, force: true }) })
const DAY = 864e5
const PW = 'member-password-1', OWNER_PW = 'owner-password-1'
type R = { status: number; text: string; json: any }
const ok = async (p: Promise<R>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const refused = async (p: Promise<R>, status: number, code: string) => { const r = await p; assert.deepEqual([r.status, r.json?.error?.code], [status, code], r.text); return r.json.error }
const person = async (email: string) => {
  app.admin.createUser({ email, name: email.split('@')[0], passwordHash: quickPasswordHash(PW), status: 'active' })
  const s = await h.login(email, PW)
  return { cookie: s.cookie, csrf: s.csrf } as CallOpts
}
const ORG = app.admin.project(h.pid)!.organizationId!
const member = async (org: string, email: string, role: string) => { const o = await person(email); await ok(call('POST', `/v1/organizations/${org}/members`, { body: { currentPassword: OWNER_PW, email, role } })); return o }
const BRAVO = (await ok(call('POST', '/v1/organizations', { body: { name: 'Bravo', slug: 'bravo' } }))).organization.id as string
const boss = await member(ORG, 'boss@alpha.test', 'administrator'), developer = await member(ORG, 'dev@alpha.test', 'developer'), stranger = await member(BRAVO, 'admin@bravo.test', 'administrator')

const B = `/v1/organizations/${ORG}/backups`, K = `${B}/kept`, I = '/v1/instance/backups/kept'
const target = (await ok(call('POST', `${B}/targets`, { body: { name: 'vault', kind: 'local', config: { path: vault } } }))).target.id as string
await ok(call('PATCH', B, { ...boss, body: { enabled: true, cron: '0 3 * * *', targets: [target], retention: { keepLast: 3 } } }))
const policies = organizationBackups(app), { snapshots, store: index } = dataops(app)

async function project(name: string, organizationId = ORG) {
  const id = (await ok(call('POST', `/v1/organizations/${organizationId}/projects`, { body: { name } }))).project.id as string
  await ok(call('POST', `/v1/projects/${id}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } }))
  await ok(call('POST', `/p/${id}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'post-1', _type: 'post', title: `Of ${name}` } }] } }))
  return id
}
const policySnapshot = async (id: string) => { policies.sync(); await policies.run(id, snapshots); return index.snapshots(id, target)[0].id }
const safety = async (id: string) => (await snapshots.create(id, { target: 'local', kind: 'safety', label: 'before a restore' })).id
const mcp = async (token: string, name: string, args: object) => { const { result } = await ok(call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })); return result.structuredContent ?? result }
const filesIn = (dir: string) => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)).sort() : [])
const onVault = (id: string) => filesIn(join(vault, 'projects', id)), onDisk = (id: string) => filesIn(join(h.dir, 'snapshots', id))
const T = (org = ORG) => `/v1/organizations/${org}/deleted-projects`
const trash = (id: string) => ok(call('DELETE', `/v1/projects/${id}?confirm=${id}`))
const drop = async (id: string, org = ORG) => { await trash(id); await ok(call('DELETE', `${T(org)}/${id}?confirm=${encodeURIComponent(app.admin.trashedProject(id)!.name)}`)) }
const listed = async (id: string, o: CallOpts = boss, path = K) => (await ok(call('GET', path, o))).projects.find((p: any) => p.projectId === id)
const quietly = async <X>(fn: () => Promise<X>) => { const { warn, error } = console; console.warn = console.error = () => {}; try { return await fn() } finally { console.warn = warn; console.error = error } }
afterEach(() => { setProjectTrashDays(app, 90); app.admin.settings.delete(SERVER_RESTORED_KEY) })
const neighbour = await project('Neighbour')
await policySnapshot(neighbour); await safety(neighbour)
const safe = JSON.stringify([onVault(neighbour), onDisk(neighbour)])
const neighbourIsSafe = () => { assert.equal(JSON.stringify([onVault(neighbour), onDisk(neighbour)]), safe, 'the neighbour keeps every file'); assert.equal(index.snapshots(neighbour).length, 2) }

test('the date a snapshot goes is never before the retention would have removed it', () => {
  /** What the job would do: a run by the schedule, then the retention. When is each snapshot gone? */
  const simulate = (items: { id: string; createdAt: string }[], r: Retention, cron: string, from: Date) => {
    const gone = new Map<string, number>(), s = parseSchedule(cron)
    let have = [...items]
    for (let t = s.next(from), i = 0; i < 1200 && have.some((x) => !x.id.startsWith('run')); t = s.next(t), i++) {
      have.push({ id: `run${i}`, createdAt: t.toISOString() })
      const { remove: del } = applyRetention(have, r)
      for (const x of del) gone.set(x.id, t.getTime())
      have = have.filter((x) => !del.some((d) => d.id === x.id))
    }
    return gone
  }
  const from = new Date('2026-05-14T10:00:00Z')
  const items = Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, createdAt: new Date(Date.parse('2026-05-14T03:00:00Z') - i * DAY).toISOString() }))
  for (const r of [{ keepLast: 7 }, { keepDaily: 5 }, { keepLast: 2, keepDaily: 6, keepWeekly: 4, keepMonthly: 3 }, { keepMonthly: 6 }] as Retention[]) {
    const kept = applyRetention(items, r).keep
    const ends = retentionEnds(kept, r, '0 3 * * *', from), real = simulate(kept, r, '0 3 * * *', from)
    for (const s of kept) {
      assert.ok(Date.parse(ends.get(s.id)!) >= real.get(s.id)!, `${JSON.stringify(r)} ${s.createdAt}: ${ends.get(s.id)} is before ${new Date(real.get(s.id)!).toISOString()}`)
      if (!r.keepWeekly && !r.keepMonthly) assert.equal(Date.parse(ends.get(s.id)!), real.get(s.id), `${JSON.stringify(r)} ${s.createdAt}`)
    }
  }
  assert.equal(retentionEnds(items.slice(0, 1), { keepMonthly: 6 }, '0 3 * * *', from).get('s0'), '2026-11-01T03:00:00.000Z')
  for (const [r, cron] of [[{}, '0 3 * * *'], [{ keepLast: 3 }, 'nonsense'], [{ keepLast: 5000 }, '0 0 1 1 *']] as [Retention, string][]) assert.equal(retentionEnds(items.slice(0, 1), r, cron, from).get('s0'), null)
})

test('a project deleted for good: its snapshots are listed with size, age and date, and the job removes them when it comes', async () => {
  const id = await project('Shop')
  const first = await policySnapshot(id), last = await policySnapshot(id), hand = await safety(id)
  await trash(id)
  const deletedAt = app.admin.trashedProject(id)!.deletedAt
  await ok(call('DELETE', `${T()}/${id}?confirm=Shop`))
  app.admin.db.prepare("DELETE FROM audit_log WHERE project_id = ?").run(id) // the record does not depend on the log
  const p = await listed(id)
  assert.deepEqual([p.name, p.snapshots, p.withoutDate, p.targets.map((t: any) => [t.name, t.state, t.path, t.snapshots.length])], ['Shop', 3, 1, [['Server disk', 'ok', `snapshots/${id}/`, 1], ['vault', 'ok', `projects/${id}/`, 2]]])
  assert.ok(p.bytes > 0)
  const goes = new Map(p.targets.flatMap((t: any) => t.snapshots).map((s: any) => [s.id, s.goesAt]))
  assert.equal(goes.get(hand), null, 'no retention applied to the one made by hand')
  const runs = [1, 2, 3].reduce<Date[]>((a) => [...a, parseSchedule('0 3 * * *').next(a.at(-1) ?? new Date(deletedAt))], [])
  assert.ok(Math.abs(Date.parse(goes.get(first) as string) - +runs[1]) < 60_000 && Math.abs(Date.parse(goes.get(last) as string) - +runs[2]) < 60_000, 'after the 2nd and the 3rd backup that would have followed')
  assert.equal((await ok(call('GET', B, boss))).kept.snapshots, 3)
  assert.equal((await listed(id, {}, I)).organization.id, ORG)

  assert.deepEqual((await keepKept(app)).deleted, 0)
  assert.equal((await keepKept(app, Date.parse(goes.get(first) as string) + 120_000)).deleted, 1)
  assert.deepEqual((await listed(id)).targets.map((t: any) => t.snapshots.map((s: any) => s.id)), [[hand], [last]])
  assert.ok(!filesIn(join(vault, 'projects', id, 'snapshots', first)).length && existsSync(join(vault, 'projects', id, 'snapshots', last, 'manifest.json')))
  // The snapshot that brought a file may be gone: what is left still takes its full size.
  app.admin.db.prepare('UPDATE kept_snapshots SET summary = ? WHERE id = ?').run(JSON.stringify({ bytes: 10, totalBytes: 5000 }), last)
  assert.equal((await listed(id)).targets.find((t: any) => t.targetId === target).bytes, 5000)
  assert.equal((await keepKept(app, Date.now() + 3650 * DAY)).deleted, 1)
  assert.deepEqual([onVault(id), (await listed(id)).snapshots], [[], 1])
  assert.ok(onDisk(id).length > 0, 'without a date it stays until a person deletes it')
  const [event] = activityEvents(app, { action: 'organization.backup.kept_deleted' })
  assert.deepEqual([event.actor?.id, event.details?.name, event.details?.snapshots], ['kept-snapshots', 'Shop', 1])
  neighbourIsSafe()
})

test('the time in the trash does not count, and after a server restore nothing goes for a week', async () => {
  const id = await project('Rested')
  await policySnapshot(id)
  await trash(id)
  app.admin.db.prepare('UPDATE projects SET deleted_at = ? WHERE id = ?').run(new Date(Date.now() - 91 * DAY).toISOString(), id)
  assert.deepEqual((await purgeDueProjects(app)).deleted, [id])
  const at = Date.parse((await listed(id)).nextAt)
  assert.ok(at > Date.now() + 2 * DAY && at < Date.now() + 4 * DAY, new Date(at).toISOString())
  app.admin.settings.set(SERVER_RESTORED_KEY, new Date(at - DAY).toISOString())
  assert.equal((await keepKept(app, at + 1000)).deleted, 0)
  assert.equal(Date.parse((await listed(id)).nextAt), at + 6 * DAY)
  assert.equal((await keepKept(app, at + 6 * DAY + 1000)).deleted, 1)
  neighbourIsSafe()
})

test('a person deletes them earlier by typing the name; a preview deletes nothing; everybody else is refused', async () => {
  const id = await project('Old brand')
  await policySnapshot(id); await safety(id)
  await drop(id)
  const files = () => onVault(id).length + onDisk(id).length, before = files()
  const url = `${K}/${id}`, confirm = `?confirm=${encodeURIComponent('Old brand')}`
  await refused(call('DELETE', url, boss), 400, 'bad_request')
  await refused(call('DELETE', `${url}?confirm=old%20brand`, boss), 400, 'bad_request')
  const dry = await ok(call('DELETE', `${url}?dryRun=true`, boss))
  assert.deepEqual([dry.dryRun, dry.snapshots, dry.left], [true, 2, []])
  // Not a developer, another organization, a token, an agent, nor the wrong place.
  const key = (await ok(call('POST', `/v1/organizations/${ORG}/tokens`, { ...boss, body: { label: 'robot', role: 'administrator', currentPassword: PW } }))).secret as string
  const pat = (await ok(call('POST', '/v1/auth/agent-tokens', { ...boss, body: { label: 'my agent', currentPassword: PW } }))).secret as string
  await refused(call('DELETE', url + confirm, developer), 403, 'forbidden')
  await refused(call('GET', K, developer), 403, 'forbidden')
  for (const m of ['GET', 'DELETE']) await refused(call(m, m === 'GET' ? K : url + confirm, stranger), 404, 'organization_not_found')
  await refused(call('DELETE', `/v1/organizations/${BRAVO}/backups/kept/${id}${confirm}`, stranger), 404, 'not_found')
  assert.ok(await listed(id, { token: key }), 'a token of an administrator reads')
  await refused(call('DELETE', url + confirm, { token: key }), 403, 'studio_only')
  const seen = await mcp(pat, 'get_organization', { organizationId: ORG, backups: true })
  assert.deepEqual(seen.keptSnapshots.filter((x: any) => x.projectId === id).map((x: any) => x.targets.map((t: any) => [t.name, t.snapshots])), [[['Server disk', 1], ['vault', 1]]])
  assert.match(JSON.stringify(await mcp(pat, 'call_api', { project: neighbour, method: 'DELETE', path: url, query: { confirm: 'Old brand' }, confirm: true })), /studio_only/)
  for (const path of [I, `${I}/${id}${confirm}`]) await refused(call(path === I ? 'GET' : 'DELETE', path, boss), 403, 'forbidden')
  await refused(call('DELETE', `${I}/${id}${confirm}`), 404, 'not_found') // the server's own route is for snapshots no organization has
  assert.equal((await call('DELETE', url + confirm, { anonymous: true })).status, 401)
  assert.equal(files(), before)
  // One target, then the rest.
  assert.deepEqual((({ snapshots, left }) => [snapshots, left])(await ok(call('DELETE', `${url}${confirm}&target=${target}`, boss))), [1, []])
  assert.deepEqual([onVault(id), onDisk(id).length > 0], [[], true])
  await ok(call('DELETE', url + confirm, boss))
  assert.deepEqual([files(), await listed(id)], [0, undefined])
  await refused(call('DELETE', url + confirm, boss), 404, 'not_found')
  neighbourIsSafe()
})

test('a target that does not answer, is empty or is gone keeps the record and says so', async () => {
  const id = await project('Far away')
  await policySnapshot(id)
  await drop(id)
  const url = `${K}/${id}?confirm=${encodeURIComponent('Far away')}`
  const far = Date.now() + 3650 * DAY
  const state = async () => { const [t] = (await listed(id)).targets; return [t.state, t.snapshots.length] }
  // The disk is not mounted: no directory, then an empty one.
  const away = `${vault}-away`
  renameSync(vault, away)
  try {
    assert.deepEqual((await quietly(() => keepKept(app, far))).failed.includes(id), true)
    assert.deepEqual(await state(), ['failing', 1])
    const r = await ok(call('DELETE', url, boss))
    assert.deepEqual([r.snapshots, r.left.map((x: any) => x.state)], [0, ['failing']])
    mkdirSync(vault)
    await quietly(() => keepKept(app, far))
    assert.deepEqual(await state(), ['missing', 1], 'finding nothing is no proof that it is gone')
    rmSync(vault, { recursive: true })
  } finally { renameSync(away, vault) }
  assert.ok(onVault(id).length > 0)
  assert.equal((await listed(id)).targets[0].snapshots[0].requested, true, 'what a person asked for is not forgotten')
  // Back again: the hourly job does what the person asked for, long before the date.
  await quietly(() => keepKept(app))
  assert.deepEqual([onVault(id), await listed(id)], [[], undefined])
  neighbourIsSafe()

  // The target leaves the server: its files stay, the record too; only then may a person take it off the list.
  const gone = await project('Left behind')
  await policySnapshot(gone)
  await drop(gone)
  const G = `${K}/${gone}?confirm=${encodeURIComponent('Left behind')}`
  await refused(call('DELETE', `${G}&forget=true`, boss), 409, 'kept_snapshots_deletable')
  const row = app.admin.db.prepare('SELECT * FROM organization_backup_targets WHERE id = ?').get(target) as Record<string, any>
  app.admin.db.prepare('DELETE FROM organization_backup_targets WHERE id = ?').run(target)
  try {
    await keepKept(app, far)
    const [t] = (await listed(gone)).targets
    assert.deepEqual([t.state, t.name, t.snapshots[0].goesAt], ['gone', 'vault', null])
    await refused(call('DELETE', G, boss), 409, 'backup_target_gone')
    assert.equal((await ok(call('DELETE', `${G}&forget=true`, boss))).snapshots, 1)
    assert.equal(await listed(gone), undefined)
    assert.ok(onVault(gone).length > 0, 'the files are not touched')
  } finally { app.admin.db.prepare(`INSERT INTO organization_backup_targets (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row)) }
  neighbourIsSafe()
})

test('a delete that stops half way goes on: a file that cannot be deleted, then only the shared files left', async () => {
  const id = await project('Half')
  await policySnapshot(id)
  await drop(id)
  const url = `${K}/${id}?confirm=Half`, part = snapshots.part.bind(snapshots)
  const failing = (when: (key: string) => boolean) => { snapshots.part = ((rec: any, pid: any) => { const t = part(rec, pid), del = t.delete.bind(t); t.delete = async (k: string) => { if (when(k)) throw new Error('connection reset'); return del(k) }; return t }) as never }
  try {
    failing((k) => k.startsWith('snapshots/') && !k.endsWith('manifest.json'))
    const r = await ok(call('DELETE', url, boss))
    assert.deepEqual([r.snapshots, r.left[0].error], [0, 'connection reset'])
    assert.ok(onVault(id).length > 0)
  } finally { snapshots.part = part }
  await keepKept(app)
  assert.deepEqual([onVault(id), await listed(id)], [[], undefined])

  const two = await project('Half too')
  await policySnapshot(two)
  await drop(two)
  const [k] = keptStore(app).ofProject(two)
  for (const f of onVault(two).filter((f) => f.includes(k.id))) rmSync(f)
  keptStore(app).removed(k); keptStore(app).request(k) // the process stopped before the prune
  await keepKept(app)
  assert.deepEqual([onVault(two), await listed(two)], [[], undefined])
  neighbourIsSafe()
})

test('never while a project with this id is stored, never outside the snapshot\'s own folder, one process at a time', async () => {
  const id = await project('Twice there')
  await policySnapshot(id)
  await drop(id)
  const store = keptStore(app), [k] = store.ofProject(id), before = onVault(id)
  // As after a server restore from a time when the project still existed: it is live, and the record names its snapshots.
  store.add({ ...k, projectId: neighbour, id: index.snapshots(neighbour, target)[0].id, expiresAt: new Date(0).toISOString() })
  // Ids nobody may turn into a path.
  for (const bad of ['..', `../../${neighbour}/snapshots`, '']) store.add({ ...k, id: bad, expiresAt: new Date(0).toISOString() })
  await quietly(() => keepKept(app))
  neighbourIsSafe()
  assert.deepEqual(onVault(id), before)
  assert.ok(store.ofProject(neighbour)[0].error?.includes('exists again'))
  app.admin.db.prepare('DELETE FROM kept_snapshots WHERE project_id = ? OR id <> ?').run(neighbour, k.id)

  const lease = `project-trash:${id}`
  assert.ok(acquireLease(app.admin.db, lease, holderId('other').replace(/^[^:]*/, 'another-host'), 60_000))
  await refused(call('DELETE', `${K}/${id}?confirm=${encodeURIComponent('Twice there')}`, boss), 409, 'project_trash_busy')
  assert.deepEqual(await keepKept(app, Date.now() + 3650 * DAY), { deleted: 0, failed: [] })
  assert.deepEqual(onVault(id), before)
  app.admin.db.prepare('DELETE FROM scheduler_leases WHERE name = ?').run(lease)
  const both = await Promise.all([keepKept(app, Date.now() + 3650 * DAY), keepKept(app, Date.now() + 3650 * DAY)])
  assert.equal(both[0].deleted + both[1].deleted, 1)
  assert.equal(activityEvents(app, { action: 'organization.backup.kept_deleted' }).filter((e) => e.details?.name === 'Twice there').length, 1)
})

test('without a trash: snapshots that could not be deleted are tried again, also on the project\'s own target', async () => {
  setProjectTrashDays(app, 0)
  const id = await project('At once'), own = tmp('kept-own')
  after(() => rmSync(own, { recursive: true, force: true }))
  await ok(call('PATCH', B, { ...boss, body: { leftOut: [{ projectId: id, reason: 'It has its own target' }] } }))
  const t = dataops(app).createTarget(id, { name: 'my disk', kind: 'local', config: { path: own } })
  await snapshots.create(id, { target: t.id, kind: 'safety' }); await safety(id)
  const away = `${own}-away`
  renameSync(own, away)
  const r = await ok(call('DELETE', `/v1/projects/${id}?confirm=${id}&snapshots=delete`))
  assert.deepEqual([r.trashed, r.snapshotsWaiting, app.admin.storedProject(id), onDisk(id)], [false, 1, undefined, []])
  const p = await listed(id)
  assert.deepEqual(p.targets.map((x: any) => [x.name, x.state, x.snapshots[0].requested]), [['my disk', 'failing', true]])
  assert.match(p.targets[0].error, /not there/)
  assert.ok(!JSON.stringify(await ok(call('GET', K, boss))).includes(own), 'where a target is stays the instance admin\'s')
  renameSync(away, own)
  await keepKept(app)
  assert.deepEqual([filesIn(own), await listed(id)], [[], undefined])
  neighbourIsSafe()
})

test('a project that had moved away: each organization sees only what is on its own target, without the other\'s name for it', async () => {
  const id = await project('Before the move')
  await policySnapshot(id); await safety(id)
  app.admin.db.prepare('UPDATE projects SET organization_id = ?, name = ? WHERE id = ?').run(BRAVO, 'Secret new name', id)
  app.admin.cache.clear()
  await drop(id, BRAVO)
  const mine = await listed(id), theirs = await listed(id, stranger, `/v1/organizations/${BRAVO}/backups/kept`)
  assert.deepEqual([mine.name, mine.targets.map((t: any) => t.name)], [id, ['vault']])
  assert.deepEqual([theirs.name, theirs.targets.map((t: any) => t.name)], ['Secret new name', ['Server disk']])
  assert.equal((await ok(call('GET', `/v1/organizations/${ORG}/project-snapshots`, boss))).projects.some((x: any) => x.id === id), false, 'no new project of it here')
  await ok(call('DELETE', `${K}/${id}?confirm=${id}`, boss))
  assert.deepEqual([onVault(id), onDisk(id).length > 0], [[], true])
  neighbourIsSafe()
})

test('projects deleted before the record existed are found once, by what the server wrote down itself', async () => {
  const known = await project('Known'), silent = await project('Silent'), unknown = 'folder0nly'
  await policySnapshot(known); await safety(known); await policySnapshot(silent)
  await drop(known); await drop(silent)
  app.admin.db.prepare("DELETE FROM audit_log WHERE project_id = ?").run(silent) // the history of backups still names the target
  cpSync(join(h.dir, 'snapshots', neighbour), join(h.dir, 'snapshots', unknown), { recursive: true })
  // Somebody else's files on the same target: no record of this server names them.
  cpSync(join(vault, 'projects', neighbour), join(vault, 'projects', 'planted1'), { recursive: true })
  app.admin.db.prepare('DELETE FROM kept_snapshots WHERE project_id IN (?, ?)').run(known, silent)
  app.admin.settings.delete('kept_snapshots.adopted')
  const away = `${vault}-away`
  renameSync(vault, away); writeFileSync(vault, 'not a directory')
  await quietly(() => adoptEarlier(app))
  rmSync(vault); renameSync(away, vault)
  const half = await ok(call('GET', K, boss))
  assert.deepEqual([half.looking, half.projects.find((p: any) => p.projectId === known).targets.map((t: any) => t.name)], [true, ['Server disk']])
  await adoptEarlier(app, Date.now() + DAY)
  const all = await ok(call('GET', I))
  assert.equal(all.looking, false)
  const of = (id: string) => all.projects.find((p: any) => p.projectId === id)
  assert.deepEqual([of(known).name, of(known).organization.id, of(known).snapshots, of(known).withoutDate], ['Known', ORG, 2, 2])
  assert.deepEqual([of(silent).name, of(silent).organization.id, of(silent).targets.map((t: any) => t.name)], [silent, ORG, ['vault']])
  assert.deepEqual([of(unknown).organization, of('planted1')], [null, undefined])
  assert.ok(of(known).targets.every((t: any) => t.bytes > 0))
  assert.equal(await listed(unknown), undefined, 'only instance admins see what no record names')
  assert.equal((await keepKept(app, Date.now() + 3650 * DAY)).deleted, 0, 'nothing found this way goes by itself')
  await ok(call('DELETE', `${I}/${unknown}?confirm=${unknown}`))
  assert.deepEqual(onDisk(unknown), [])
  assert.equal(keptProjects(app).some((p) => p.projectId === unknown), false)
  neighbourIsSafe()
})
