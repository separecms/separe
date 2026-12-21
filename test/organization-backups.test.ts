// TES-925: the organization backup policy. Every project of the organization is backed up under its own prefix from its
// first day; the project cannot change it (HTTP, MCP, services) but sees it, backs up now and restores; one project
// never reaches another's snapshots on the shared target; the starts are spread and one scheduler runs them; moving,
// archiving, suspending, a target in use and a failing target; the alerts; and who is refused.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-organization-backups-0123'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { securityHarness, type CallOpts } from './security-helpers.ts'
import { tmp } from './dataops-helpers.ts'
import { quickPasswordHash } from './password-helpers.ts'
import { MemoryTransport } from '../src/email/mailer.ts'
import { runNotices } from '../src/email/notices.ts'
import { dataops, DataOps } from '../src/dataops/service.ts'
import { nextSlot, organizationBackups, ORGANIZATION_SCHEDULE } from '../src/backups/organization.ts'
import { serverBackups } from '../src/backups/service.ts'
import { projectHealth } from '../src/setup/onboarding.ts'
import { runDoctor } from '../src/setup/doctor.ts'
import { setProjectTrashDays } from '../src/projects/trash.ts'

const h = await securityHarness()
const { app, call } = h
const mail = new MemoryTransport()
app.identity.mailer.transport = mail
const vault = tmp('orgbk-vault'), vault2 = tmp('orgbk-vault2')
after(() => { h.cleanup(); for (const d of [vault, vault2]) rmSync(d, { recursive: true, force: true }) })

const PW = 'member-password-1', OWNER_PW = 'owner-password-1'
const ok = async (p: Promise<{ status: number; text: string; json: any }>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const refused = async (p: Promise<{ status: number; text: string; json: any }>, status: number, code: string) => {
  const r = await p
  assert.equal(r.status, status, r.text)
  assert.equal(r.json.error.code, code, r.text)
  return r.json.error
}
const person = async (email: string) => {
  const user = app.admin.createUser({ email, name: email.split('@')[0], passwordHash: quickPasswordHash(PW), status: 'active' })
  const s = await h.login(email, PW)
  return { user, opts: { cookie: s.cookie, csrf: s.csrf } as CallOpts }
}
const ORG = app.admin.project(h.pid)!.organizationId!
const B = `/v1/organizations/${ORG}/backups`
const boss = await person('boss@alpha.test')
await ok(call('POST', `/v1/organizations/${ORG}/members`, { body: { currentPassword: OWNER_PW, email: 'boss@alpha.test', role: 'administrator' } }))
const developer = await person('dev@alpha.test')
await ok(call('POST', `/v1/organizations/${ORG}/members`, { body: { email: 'dev@alpha.test', role: 'developer' } }))
const other = (await ok(call('POST', '/v1/organizations', { body: { name: 'Bravo', slug: 'bravo' } }))).organization.id as string
const stranger = await person('admin@bravo.test')
await ok(call('POST', `/v1/organizations/${other}/members`, { body: { currentPassword: OWNER_PW, email: 'admin@bravo.test', role: 'administrator' } }))

const newProject = async (name: string, organizationId = ORG) => {
  const pid = (await ok(call('POST', `/v1/organizations/${organizationId}/projects`, { body: { name } }))).project.id as string
  await ok(call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } }))
  await ok(call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'post-1', _type: 'post', title: `Secret of ${name}` } }] } }))
  return pid
}
const one = await newProject('Site one'), two = await newProject('Site two'), foreign = await newProject('Bravo site', other)
const admin1 = await h.member('admin1@alpha.test', 'admin', one)
const asAdmin = { cookie: admin1.cookie, csrf: admin1.csrf }
const policies = organizationBackups(app), ops = dataops(app)
const P1 = `/v1/projects/${one}`, P2 = `/v1/projects/${two}`
/** Every state's slot in the past, then one pass of the scheduler. */
const runDue = async () => { policies.sync(); for (const s of policies.store.states()) policies.store.setNextRun(s.projectId, new Date(Date.now() - 1000).toISOString()); return ops.tick() }
const row = async (pid: string) => (await ok(call('GET', B, boss.opts))).projects.find((p: any) => p.id === pid)

let target: { id: string }
const own: { schedule: string; snapshot: string; target: string } = { schedule: '', snapshot: '', target: '' }

test('without a policy nothing changes: a project decides itself, and its schedules run', async () => {
  const s = await ok(call('POST', `${P1}/backup/schedules`, { ...asAdmin, body: { name: 'nightly', cron: '0 3 * * *', targetId: 'local', retention: { keepLast: 3 } } }))
  own.schedule = s.schedule.id
  own.snapshot = (await ok(call('POST', `${P1}/snapshots`, { ...asAdmin, body: { label: 'mine' } }))).snapshot.id
  own.target = ops.createTarget(one, { name: 'own-s3', kind: 's3', config: { bucket: 'own-bucket', region: 'eu', accessKeyId: 'AKIAEXAMPLE1', secretAccessKey: 'own-secret' } }).id
  const v = await ok(call('GET', B, boss.opts))
  assert.equal(v.policy.configured, false)
  assert.equal(v.policy.enabled, false)
  assert.equal((await ok(call('GET', `${P1}/backup/policy`, asAdmin))).organization, null)
  assert.deepEqual(policies.due(new Date(Date.now() + 9e9)), [])
})

test('targets: the organization\'s administrators add them, secrets are never returned, and the protections of a project target hold', async () => {
  const s3 = { name: 'offsite', kind: 's3', config: { bucket: 'org-bucket', region: 'eu', accessKeyId: 'AKIAEXAMPLE2', secretAccessKey: 'very-secret-value' } }
  const made = await call('POST', `${B}/targets`, { ...boss.opts, body: s3 })
  assert.equal(made.status, 201, made.text)
  const list = await call('GET', `${B}/targets`, boss.opts)
  for (const r of [made, list]) assert.ok(!r.text.includes('very-secret-value'), r.text)
  const stored = app.admin.db.prepare('SELECT secrets FROM organization_backup_targets WHERE id = ?').get(made.json.target.id) as { secrets: string }
  assert.ok(!stored.secrets.includes('very-secret-value'), 'sealed in the database')
  // The host itself: a directory is the instance admin's, and never inside the data directory; private networks as for projects.
  await refused(call('POST', `${B}/targets`, { ...boss.opts, body: { name: 'dir', kind: 'local', config: { path: vault } } }), 403, 'instance_admin_required')
  const inside = await call('POST', `${B}/targets`, { body: { name: 'dir', kind: 'local', config: { path: join(h.dir, 'x') } } })
  assert.equal(inside.status, 400, inside.text)
  const kind = await call('POST', `${B}/targets`, { ...boss.opts, body: { name: 'srv', kind: 'separe', config: { url: 'https://x.test', project: 'p', token: 't' } } })
  assert.equal(kind.status, 400, kind.text)
  target = (await ok(call('POST', `${B}/targets`, { body: { name: 'vault', kind: 'local', config: { path: vault } } }))).target
  assert.equal((await ok(call('POST', `${B}/targets/${target.id}/test`, boss.opts))).ok, true)
  await ok(call('DELETE', `${B}/targets/${made.json.target.id}`, boss.opts))
  // An organization target is no target of a project before the policy uses it.
  assert.ok(!(await call('GET', `${P1}/backup/targets`, asAdmin)).text.includes(target.id))
  await refused(call('POST', `${P1}/snapshots`, { ...asAdmin, body: { target: target.id } }), 403, 'organization_backup_policy')
})

test('who may set it: not a project admin, a developer, another organization, a project token, nor an agent', async () => {
  const body = { enabled: true, targets: ['local'] }
  await refused(call('PATCH', B, { ...stranger.opts, body }), 404, 'organization_not_found')
  await refused(call('GET', B, stranger.opts), 404, 'organization_not_found')
  for (const o of [asAdmin, developer.opts] as CallOpts[]) for (const [m, p] of [['GET', B], ['PATCH', B], ['GET', `${B}/targets`], ['POST', `${B}/targets`], ['POST', `${B}/run`], ['GET', `${B}/history`]]) {
    const r = await call(m, p, { ...o, ...(m === 'GET' ? {} : { body }) })
    assert.ok([403, 404].includes(r.status), `${m} ${p} ${r.status} ${r.text}`)
  }
  const token = await h.token(['admin'], {}, one)
  assert.ok((await call('PATCH', B, { token, body })).status >= 401)
  // An organization token reads; what changes the policy or its targets is a person's.
  const key = (await ok(call('POST', `/v1/organizations/${ORG}/tokens`, { ...boss.opts, body: { label: 'agent', role: 'administrator', currentPassword: PW } }))).secret as string
  await ok(call('GET', B, { token: key }))
  const pat = (await ok(call('POST', '/v1/auth/agent-tokens', { ...boss.opts, body: { label: 'my agent', currentPassword: PW } }))).secret as string
  const rpc = (name: string, args: object) => call('POST', '/mcp', { token: pat, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const read = await rpc('get_organization', { organizationId: ORG, backups: true })
  assert.match(read.text, /leftOut/)
  assert.ok(!read.text.includes('secretAccessKey') && !read.text.includes(vault), 'no configuration of a target')
  for (const [method, path] of [['PATCH', B], ['POST', `${B}/targets`], ['DELETE', `${B}/targets/${target.id}`], ['POST', `${B}/run`]]) {
    const r = await rpc('call_api', { method, path, body: method === 'DELETE' ? undefined : { ...body, projectId: one } })
    assert.match(r.text, /Studio|studio_only|settings\/backups/, r.text)
  }
  assert.equal(policies.store.policy(ORG), undefined, 'nothing was saved')
})

test('the dry run names the projects, and the schedules and targets that wait; bad input is refused', async () => {
  for (const [body, code] of [[{ enabled: true, targets: [] }, 'bad_request'], [{ enabled: true, targets: ['local'], cron: '*/10 * * * *' }, 'bad_schedule'], [{ targets: ['nope'] }, 'not_found'], [{ retention: { keepLast: 0 } }, 'bad_request'],
    [{ leftOut: [{ projectId: one }] }, 'bad_request'], [{ leftOut: [{ projectId: foreign, reason: 'x' }] }, 'not_found'], [{ bucket: 1 }, 'bad_request']] as const) {
    const r = await call('PATCH', B, { ...boss.opts, body })
    assert.equal(r.json.error?.code, code, JSON.stringify(body) + r.text)
  }
  const r = await ok(call('PATCH', B, { ...boss.opts, body: { enabled: true, targets: ['local', target.id], cron: '0 2 * * *', dryRun: true } }))
  assert.equal(r.dryRun, true)
  const p = r.plan.covered.find((x: any) => x.id === one)
  assert.deepEqual([p.isNew, p.schedules.map((x: any) => x.name), p.targets.map((x: any) => x.name)], [true, ['nightly'], ['own-s3']])
  assert.ok(r.plan.covered.some((x: any) => x.id === two))
  assert.ok(!JSON.stringify(r).includes(foreign))
  assert.match(r.plan.warnings.join(' '), /server disk/)
  assert.equal(policies.store.policy(ORG), undefined)
})

test('turned on: every project is backed up under its own prefix; the project\'s own schedule waits', async () => {
  const r = await ok(call('PATCH', B, { ...boss.opts, body: { enabled: true, targets: [target.id], cron: '0 2 * * *', retention: { keepLast: 2 } } }))
  assert.equal(r.policy.enabled, true)
  assert.equal(r.policy.updatedBy, 'boss@alpha.test')
  const state = policies.store.state(one)!
  assert.ok(Date.parse(state.nextRunAt!) - Date.now() <= 25 * 3600e3)
  const ran = (await runDue())!
  assert.ok(ran.includes(one) && ran.includes(two) && !ran.includes(foreign))
  assert.deepEqual(readdirSync(join(vault, 'projects')).sort(), app.admin.listProjects().filter((p) => p.organizationId === ORG).map((p) => p.id).sort())
  const x = await row(one)
  assert.equal(x.status, 'ok')
  assert.ok(x.lastSuccessAt && x.nextRunAt > new Date().toISOString() && x.bytes > 0)
  // The project's own schedule passes its slot, and its row is untouched.
  app.admin.db.prepare('UPDATE backup_schedules SET next_run_at = ? WHERE id = ?').run(new Date(0).toISOString(), own.schedule)
  const before = ops.snapshots.store.snapshots(one).length
  await ops.tick()
  assert.equal(ops.snapshots.store.snapshots(one).length, before)
  const s = ops.store.schedule(one, own.schedule)!
  assert.deepEqual([s.enabled, s.lastStatus], [true, null])
})

test('a new project is covered from its first day, also with a weekly schedule', async () => {
  await ok(call('PATCH', B, { ...boss.opts, body: { cron: '0 2 * * 0' } }))
  const pid = await newProject('Site three')
  policies.sync()
  assert.ok(Date.parse(policies.store.state(pid)!.nextRunAt!) - Date.now() <= 24 * 3600e3)
  assert.equal((await row(pid)).status, 'waiting')
  assert.ok((await runDue())!.includes(pid))
  assert.equal((await row(pid)).status, 'ok')
  await ok(call('PATCH', B, { ...boss.opts, body: { cron: '0 2 * * *' } }))
})

test('a project admin sees the plan, backs up now and restores, and cannot change anything', async () => {
  const plan = (await ok(call('GET', `${P1}/backup/policy`, asAdmin)))
  assert.equal(plan.organizationAdmin, false)
  assert.deepEqual(plan.organization.targets.map((t: any) => t.name), ['vault'])
  assert.ok(!JSON.stringify(plan).includes(vault), 'names, no configuration')
  const targets = await call('GET', `${P1}/backup/targets`, asAdmin)
  assert.ok(!targets.text.includes(vault), targets.text)
  const code = 'organization_backup_policy'
  const now = (await ok(call('POST', `${P1}/snapshots`, { ...asAdmin, body: { label: 'by hand' } }))).snapshot
  assert.equal(now.targetId, target.id, 'the policy\'s target, unasked')
  const errors = [
    await refused(call('POST', `${P1}/backup/schedules`, { ...asAdmin, body: { name: 'mine', cron: '@daily', targetId: 'local' } }), 403, code),
    await refused(call('PATCH', `${P1}/backup/schedules/${own.schedule}`, { ...asAdmin, body: { enabled: false } }), 403, code),
    await refused(call('DELETE', `${P1}/backup/schedules/${own.schedule}`, asAdmin), 403, code),
    await refused(call('POST', `${P1}/backup/schedules/${own.schedule}/run`, asAdmin), 403, code),
    await refused(call('POST', `${P1}/backup/targets`, { ...asAdmin, body: { name: 'more', kind: 's3', config: { bucket: 'more-bucket', region: 'eu', accessKeyId: 'AKIAEXAMPLE3', secretAccessKey: 'some-secret' } } }), 403, code),
    await refused(call('PATCH', `${P1}/backup/targets/${own.target}`, { ...asAdmin, body: { name: 'x' } }), 403, code),
    await refused(call('DELETE', `${P1}/backup/targets/${own.target}`, asAdmin), 403, code),
    await refused(call('POST', `${P1}/snapshots`, { ...asAdmin, body: { target: 'local' } }), 403, code),
    await refused(call('POST', `${P1}/snapshots`, { ...asAdmin, body: { target: own.target } }), 403, code),
    await refused(call('DELETE', `${P1}/snapshots/${now.id}`, asAdmin), 403, code),
    await refused(call('POST', `${P1}/snapshots/prune`, { ...asAdmin, body: { target: target.id, retention: { keepLast: 1 } } }), 403, code),
    await refused(call('POST', `${P1}/backup/targets/${target.id}/test`, asAdmin), 403, code),
  ]
  for (const e of errors) assert.ok(e.hint?.length > 20, JSON.stringify(e))
  // An admin token of the project is no way round it.
  await refused(call('POST', `${P1}/backup/schedules`, { token: await h.token(['admin'], {}, one), body: { name: 'mine', cron: '@daily', targetId: 'local' } }), 403, code)
  // The settings file and the settings route have no backup settings to push.
  const push = await call('PATCH', P1, { ...asAdmin, body: { settings: { backups: { cron: '@daily' } } } })
  assert.ok(push.status < 500, push.text)
  assert.equal((await ok(call('GET', `${P1}/backup/policy`, asAdmin))).organization.cron, '0 2 * * *')
  assert.equal(ops.store.schedules(one).length, 1)
  // Their old snapshots stay listed and restorable, and so are the policy's.
  const ids = (await ok(call('GET', `${P1}/snapshots`, asAdmin))).snapshots.map((s: any) => s.id)
  assert.ok(ids.includes(own.snapshot) && ids.includes(now.id))
  await ok(call('POST', `/p/${one}/v1/data/mutate/production`, { body: { mutations: [{ patch: { id: 'post-1', set: { title: 'Broken' } } }] } }))
  const r = await ok(call('POST', `${P1}/snapshots/${now.id}/restore`, { ...asAdmin, body: {} }))
  assert.ok(r.safetySnapshot, 'the safety snapshot is taken as ever')
  assert.match((await call('GET', `/p/${one}/v1/data/doc/production/post-1`)).text, /Secret of Site one/)
  // An administrator of the organization removes a snapshot of its target.
  await ok(call('DELETE', `${P1}/snapshots/${now.id}`, boss.opts))
})

test('a project never lists, reads, restores, copies or deletes another project\'s snapshots on the shared target', async () => {
  const mine = ops.snapshots.store.snapshots(one).find((s) => s.targetId === target.id)!, theirs = ops.snapshots.store.snapshots(two).find((s) => s.targetId === target.id)!
  const all = await call('GET', `${P1}/snapshots?rescan=1`, asAdmin)
  assert.ok(all.text.includes(mine.id) && !all.text.includes(theirs.id), 'a rescan of the target reads this project\'s prefix only')
  for (const id of [theirs.id, `../../${two}/snapshots/${theirs.id}`, `..%2F..%2F${two}%2Fsnapshots%2F${theirs.id}`]) for (const [m, tail] of [['GET', ''], ['GET', '/download'], ['GET', '/diff'], ['POST', '/restore'], ['POST', '/copy'], ['DELETE', '']]) {
    const r = await call(m, `${P1}/snapshots/${encodeURIComponent(id)}${tail}?target=${target.id}`, { ...boss.opts, ...(m === 'POST' ? { body: { target: target.id, from: target.id, to: 'local' } } : {}) })
    if (m !== 'DELETE') assert.ok(r.status >= 400, `${m} ${tail} ${id}: ${r.status} ${r.text.slice(0, 200)}`) // a delete of nothing is ok; that it removed nothing is checked below
    assert.ok(!r.text.includes('Secret of Site two'))
  }
  assert.ok(ops.snapshots.store.snapshots(two).some((s) => s.id === theirs.id))
  assert.equal((await ops.snapshots.inspect(two, theirs.id, target.id)).id, theirs.id, 'its files are untouched')
  // A project of another organization does not know the target at all.
  for (const id of [target.id, 'vault']) await refused(call('GET', `/v1/projects/${foreign}/snapshots?target=${id}`), 404, 'not_found')
  const { target: opened } = ops.snapshots.open(one, target.id)
  for (const key of ['../x', `../${two}/snapshots/x`, '/etc/passwd', 'a/../../x']) await assert.rejects(async () => opened.get(key))
})

test('the retention applies per project', async () => {
  for (let i = 0; i < 3; i++) await runDue()
  for (const pid of [one, two]) assert.equal(ops.snapshots.store.snapshots(pid).filter((s) => s.targetId === target.id && s.scheduleId === ORGANIZATION_SCHEDULE).length, 2)
})

test('the starts are spread, and the same project keeps its minute', () => {
  const from = new Date('2026-05-01T00:00:00Z')
  const slots = Array.from({ length: 50 }, (_, i) => nextSlot('0 2 * * *', `project-${i}`, from))
  assert.ok(slots.every((d) => d >= new Date('2026-05-01T02:00:00Z') && d < new Date('2026-05-01T03:00:00Z')))
  const minutes = new Map<string, number>()
  for (const d of slots) { const m = d.toISOString().slice(0, 16); minutes.set(m, (minutes.get(m) ?? 0) + 1) }
  assert.ok(minutes.size > 25 && Math.max(...minutes.values()) <= 6, JSON.stringify([...minutes]))
  assert.equal(nextSlot('0 2 * * *', 'project-7', slots[7]).getTime() - slots[7].getTime(), 86400e3)
  for (const cron of ['@every 6h', '0 * * * *', '0 2 * * 0']) { const a = nextSlot(cron, 'p', from); assert.ok(nextSlot(cron, 'p', a) > a) }
})

test('two server processes: one of them runs the pass', async () => {
  const second = new DataOps(app)
  policies.sync()
  for (const s of policies.store.states()) policies.store.setNextRun(s.projectId, new Date(Date.now() - 1000).toISOString())
  const before = ops.snapshots.store.snapshots(one).filter((s) => s.scheduleId === ORGANIZATION_SCHEDULE)[0].id
  const [a, b] = await Promise.all([ops.tick(), second.tick()])
  assert.deepEqual([a === null, b === null].sort(), [false, true])
  assert.deepEqual((await second.tick())!.filter((x) => x === one || x === two), [], 'the slots have moved on')
  assert.notEqual(ops.snapshots.store.snapshots(one).filter((s) => s.scheduleId === ORGANIZATION_SCHEDULE)[0].id, before)
})

test('the server\'s switch for a project stays above the policy; doctor and the hub count covered projects', async () => {
  serverBackups(app).setProjectBackups(two, false, 'cost', 'owner@sec.test')
  const n = ops.snapshots.store.snapshots(two).length
  await runDue()
  assert.equal(ops.snapshots.store.snapshots(two).length, n)
  assert.equal((await row(two)).status, 'off')
  serverBackups(app).setProjectBackups(two, true, undefined, 'owner@sec.test')
  await runDue()
  assert.equal((await row(two)).status, 'ok')
  const doctor = await runDoctor({ app, only: ['backups'] } as never)
  const c = doctor.checks.find((x: any) => x.id === 'backups')!
  assert.ok(!c.message.includes('Site two'), c.message)
  const hub = (await ok(call('GET', '/v1/instance/backups/overview'))) as any
  const p = (hub.projects ?? []).find((x: any) => (x.id ?? x.projectId) === two)
  if (p) assert.equal(p.status, 'ok')
})

test('a failing target: the others still run, the run fails with its name, and administrators are told once', async () => {
  const broken = (await ok(call('POST', `${B}/targets`, { body: { name: 'broken', kind: 'local', config: { path: vault2 } } }))).target
  await ok(call('PATCH', B, { ...boss.opts, body: { targets: [broken.id, target.id] } }))
  rmSync(vault2, { recursive: true, force: true })
  writeFileSync(vault2, 'a file where the directory was')
  const lastOk = (await row(one)).lastSuccessAt
  const good = ops.snapshots.store.snapshots(one).filter((s) => s.targetId === target.id)[0].id
  await runDue()
  const x = await row(one)
  assert.equal(x.status, 'failing')
  assert.match(x.error, /broken/)
  assert.ok(lastOk)
  assert.notEqual(ops.snapshots.store.snapshots(one).filter((s) => s.targetId === target.id)[0].id, good, 'the second target has a new one')
  const overview = await ok(call('GET', B, boss.opts))
  assert.equal(overview.projects[0].status, 'failing', 'problems first')
  // The project sees that it fails, not why (the target is not its own).
  const plan = await ok(call('GET', `${P1}/backup/policy`, asAdmin))
  assert.equal(plan.organization.status, 'failing')
  assert.ok(!JSON.stringify(plan).includes(vault2))
  assert.ok(projectHealth(app, one).issues.some((i) => i.id === 'backups'))

  mail.sent.length = 0
  await runNotices(app, Date.now(), { disk: () => null })
  const sent = () => mail.sent.filter((m) => m.tag === 'organizations.backups')
  assert.deepEqual(sent().map((m) => [m.to].flat()[0]).filter((a) => a !== 'owner@sec.test'), ['boss@alpha.test'])
  assert.match(sent()[0].text ?? '', /Site one/)
  assert.ok(!/undefined|null/.test(sent()[0].text ?? ''))
  const count = sent().length
  await runNotices(app, Date.now() + 2 * 3600e3, { disk: () => null })
  assert.equal(sent().length, count, 'once per failure')
  assert.ok((await ok(call('GET', `/v1/organizations/${ORG}/activity`, boss.opts))).events.some((e: any) => e.action === 'organization.backup.failed'))

  await refused(call('DELETE', `${B}/targets/${broken.id}`, boss.opts), 409, 'backup_target_in_use')
  await ok(call('PATCH', B, { ...boss.opts, body: { targets: [target.id] } }))
  const run = await ok(call('POST', `${B}/run`, { ...boss.opts, body: { projectId: one } }))
  assert.equal(run.ok, true)
  assert.equal((await row(one)).status, 'ok')
  await ok(call('DELETE', `${B}/targets/${broken.id}`, boss.opts))
  assert.ok((await ok(call('GET', `${B}/history?project=${one}`, boss.opts))).items.some((r: any) => r.status === 'error'))
  await refused(call('GET', `${B}/history?project=${foreign}`, boss.opts), 404, 'not_found')
  await refused(call('POST', `${B}/run`, { ...boss.opts, body: { projectId: foreign } }), 404, 'not_found')
})

test('a late backup is a problem too', async () => {
  policies.store.setNextRun(one, new Date(Date.now() - 7 * 3600e3).toISOString())
  assert.equal((await row(one)).status, 'late')
  assert.deepEqual(policies.problems(ORG).filter((p) => !p.told).map((p) => p.id), [one])
  await runDue()
  assert.deepEqual(policies.problems(ORG), [])
})

test('a project left out decides itself; turning the policy off brings everything back', async () => {
  await ok(call('PATCH', B, { ...boss.opts, body: { leftOut: [{ projectId: one, reason: 'Backed up by the agency' }] } }))
  await ok(call('PATCH', `${P1}/backup/schedules/${own.schedule}`, { ...asAdmin, body: { name: 'nightly again' } }))
  assert.equal((await row(one)).leftOut, 'Backed up by the agency')
  await ok(call('PATCH', B, { ...boss.opts, body: { leftOut: [] } }))
  await refused(call('PATCH', `${P1}/backup/schedules/${own.schedule}`, { ...asAdmin, body: { name: 'no' } }), 403, 'organization_backup_policy')
  const held = ops.snapshots.store.snapshots(one).find((s) => s.targetId === target.id)!
  const off = await ok(call('PATCH', B, { ...boss.opts, body: { enabled: false, dryRun: true } }))
  assert.equal(off.plan.released.find((p: any) => p.id === two).unprotected, true, 'says who has no backups without it')
  await ok(call('PATCH', B, { ...boss.opts, body: { enabled: false } }))
  app.admin.db.prepare('UPDATE backup_schedules SET next_run_at = ? WHERE id = ?').run(new Date(0).toISOString(), own.schedule)
  assert.deepEqual(await ops.tick(), [own.schedule])
  assert.equal(ops.store.schedule(one, own.schedule)!.lastStatus, 'ok')
  await ok(call('GET', `${P1}/snapshots/${held.id}`, asAdmin))
  await ok(call('PATCH', B, { ...boss.opts, body: { enabled: true } }))
})

test('the policy on the server disk: the project cannot take its snapshots away through the store', async () => {
  await ok(call('PATCH', B, { ...boss.opts, body: { targets: ['local'] } }))
  await runDue()
  const s = ops.snapshots.store.snapshots(one).find((x) => x.targetId === 'local' && x.scheduleId === ORGANIZATION_SCHEDULE)!
  await refused(call('DELETE', `${P1}/snapshots/${s.id}`, asAdmin), 403, 'organization_backup_policy')
  const files = await ok(call('GET', `${P1}/backup/store?prefix=snapshots/`, asAdmin))
  const key = (files.items ?? files.objects ?? files.files ?? files.keys ?? []).map((x: any) => x.key ?? x).find((k: string) => k.includes(s.id))
  assert.ok(key, JSON.stringify(files).slice(0, 300))
  await refused(call('DELETE', `${P1}/backup/store/${key}`, asAdmin), 403, 'organization_backup_policy')
  await refused(call('PUT', `${P1}/backup/store/${key}`, { ...asAdmin, raw: 'x', headers: { 'content-type': 'application/octet-stream' } }), 403, 'organization_backup_policy')
  await ok(call('DELETE', `${P1}/snapshots/${own.snapshot}`, asAdmin)) // their own old one is theirs
  const doctor = await runDoctor({ app, only: ['backups'] } as never)
  assert.ok(doctor.checks.find((x: any) => x.id === 'backups'))
  await ok(call('PATCH', B, { ...boss.opts, body: { targets: [target.id] } }))
})

test('archived, suspended and moved projects', async () => {
  app.admin.setArchived(two, true)
  assert.ok((await runDue())!.includes(two), 'an archived project keeps its backups')
  assert.equal((await row(two)).archived, true)

  await ok(call('PATCH', `/v1/organizations/${ORG}`, { body: { suspended: true } }))
  assert.ok((await runDue())!.includes(one), 'a suspended organization keeps its backups')
  await refused(call('PATCH', B, { ...boss.opts, body: { enabled: false } }), 423, 'organization_suspended')
  await ok(call('PATCH', `/v1/organizations/${ORG}`, { body: { suspended: false } }))

  const held = ops.snapshots.store.snapshots(two).find((s) => s.targetId === target.id)!
  const dry = await ok(call('POST', `/v1/projects/${two}/transfer`, { body: { organizationId: other, dryRun: true } }))
  assert.match(JSON.stringify(dry), /stay there|stays there/)
  assert.match(JSON.stringify(dry), /policy of/)
  await ok(call('POST', `/v1/projects/${two}/transfer`, { body: { organizationId: other, currentPassword: OWNER_PW } }))
  assert.equal(policies.policyFor(two), null)
  policies.sync()
  assert.equal(policies.store.state(two), undefined)
  assert.ok(!(await call('GET', `${P2}/snapshots`)).text.includes(held.id), 'the old organization\'s target is out of reach')
  assert.equal((await call('GET', `${P2}/snapshots/${held.id}?target=${target.id}`)).status, 404)
  assert.ok(existsSync(join(vault, 'projects', two)), 'its files stay there')
})

const filesOf = (pid: string) => { const d = join(vault, 'projects', pid); return existsSync(d) ? (readdirSync(d, { recursive: true, withFileTypes: true })).filter((f) => f.isFile()).length : 0 }

test('a project in the trash is no part of the policy; a restored one is covered again and nothing runs late', async () => {
  const pid = await newProject('Closed shop'), out = await newProject('Left out shop')
  await ok(call('PATCH', B, { ...boss.opts, body: { leftOut: [{ projectId: out, reason: 'By the agency' }] } }))
  await runDue()
  assert.equal((await row(pid)).status, 'ok')
  const before = policies.store.state(pid)!
  policies.store.recordRun(pid, { status: 'error', error: 'closed-shop-error', nextRunAt: before.nextRunAt })
  for (const id of [pid, out]) await ok(call('DELETE', `/v1/projects/${id}?confirm=${id}`))
  // It is trashed for days: its slot passed, and its last run had failed.
  app.admin.db.prepare('UPDATE projects SET deleted_at = ? WHERE id = ?').run(new Date(Date.now() - 5 * 86400e3).toISOString(), pid)
  policies.store.setNextRun(pid, new Date(Date.now() - 4 * 86400e3).toISOString())
  const n = ops.snapshots.store.snapshots(pid).length

  assert.ok(!(await ops.tick())!.includes(pid))
  assert.equal(await policies.run(pid, ops.snapshots), null)
  assert.equal(ops.snapshots.store.snapshots(pid).length, n)
  assert.deepEqual(policies.problems(ORG).map((p) => p.id), [], 'no alert')
  for (const path of [B, `${B}/history`]) {
    const { text } = await call('GET', path, boss.opts)
    assert.ok(!text.includes(pid) && !text.includes('Closed shop') && !text.includes(out), path)
  }
  await refused(call('GET', `${B}/history?project=${pid}`, boss.opts), 404, 'not_found')
  await refused(call('POST', `${B}/run`, { ...boss.opts, body: { projectId: pid } }), 404, 'not_found')
  const plan = await ok(call('PATCH', B, { ...boss.opts, body: { leftOut: [], dryRun: true } }))
  assert.ok(!JSON.stringify(plan).includes(pid) && !JSON.stringify(plan).includes(out))
  assert.ok(!JSON.stringify(await runDoctor({ app, only: ['backups'] } as never)).includes('closed-shop-error'))
  // A save meanwhile, by somebody who does not see it, leaves out what was left out.
  await ok(call('PATCH', B, { ...boss.opts, body: { leftOut: [] } }))

  const T = `/v1/organizations/${ORG}/deleted-projects`
  const back = await ok(call('POST', `${T}/${pid}/restore`, boss.opts))
  assert.deepEqual(back.missed.items.map((x: any) => [x.kind, x.name, x.outcome]), [['backup', 'Organization backup', 'next']])
  assert.ok(!(await ops.tick())!.includes(pid), 'not late')
  const s = policies.store.state(pid)!
  assert.deepEqual([s.nextRunAt! > new Date().toISOString(), s.lastSuccessAt, s.since], [true, before.lastSuccessAt, before.since])
  assert.equal((await row(pid)).covered, true)
  await runDue()
  assert.equal(ops.snapshots.store.snapshots(pid).length, n + 1)
  await ok(call('POST', `${T}/${out}/restore`, boss.opts))
  assert.equal((await row(out)).leftOut, 'By the agency')
})

test('delete for good: the backups on the organization\'s target stay, or go when an administrator asks', async () => {
  const keep = await newProject('Keep files'), drop = await newProject('Drop files')
  await runDue()
  assert.ok(filesOf(keep) > 0 && filesOf(drop) > 0)
  const T = `/v1/organizations/${ORG}/deleted-projects`
  for (const id of [keep, drop]) await ok(call('DELETE', `/v1/projects/${id}?confirm=${id}`))
  const listed = (await ok(call('GET', T, boss.opts))).projects.find((p: any) => p.id === keep).snapshots
  assert.deepEqual(listed.map((x: any) => [x.targetId, x.name, x.path, x.stays]), [[target.id, 'vault', `projects/${keep}/`, undefined]])
  const others = filesOf(one)
  await ok(call('DELETE', `${T}/${drop}?confirm=${encodeURIComponent('Drop files')}&snapshots=delete`, boss.opts))
  assert.deepEqual([filesOf(drop), filesOf(one)], [0, others], 'its files only')
  await ok(call('DELETE', `${T}/${keep}?confirm=${encodeURIComponent('Keep files')}`, boss.opts))
  assert.ok(filesOf(keep) > 0)
  assert.equal(policies.store.state(keep), undefined)
  // What finds them again: the activity entry names the target and the path, and the files name their project.
  const entry = (await ok(call('GET', `/v1/organizations/${ORG}/activity`, boss.opts))).events.find((e: any) => e.action === 'project.deleted' && e.target?.id === keep)
  assert.deepEqual(entry.details.keptSnapshots, [{ targetId: target.id, target: 'vault', snapshots: 1, path: `projects/${keep}/` }])
  const dir = join(vault, 'projects', keep, 'snapshots')
  const manifest = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0], 'manifest.json'), 'utf8'))
  assert.deepEqual([manifest.projectId, manifest.projectName], [keep, 'Keep files'])
})

test('without a trash, a project\'s own admin cannot delete the organization\'s backups with the project', async () => {
  const pid = await newProject('No trash')
  const admin = await h.member('admin-nt@alpha.test', 'admin', pid)
  const as = { cookie: admin.cookie, csrf: admin.csrf }
  await runDue()
  const n = filesOf(pid)
  setProjectTrashDays(app, 0)
  try {
    const dry = await ok(call('DELETE', `/v1/projects/${pid}?dryRun=true`, as))
    assert.deepEqual([dry.trashed, dry.snapshots[0].stays], [false, 'organization'])
    await ok(call('DELETE', `/v1/projects/${pid}?confirm=${pid}&snapshots=delete`, as))
    assert.equal(app.admin.storedProject(pid), undefined)
    assert.ok(n > 0 && filesOf(pid) === n)
  } finally { setProjectTrashDays(app, 90) }
})
