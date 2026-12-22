// TES-925: a new project from a snapshot of a live project, one in the trash, and one that is gone: what comes along and
// what stays off, who may do it, that one organization never reaches another's snapshots (a shared target and the
// server disk included), the quotas before anything is written, and that an interrupted run leaves nothing behind.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-project-snapshots-01234'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { securityHarness, type CallOpts, type Res } from './security-helpers.ts'
import { activityEvents } from './activity-helpers.ts'
import { docsOf, seedProject, tmp, withoutRev } from './dataops-helpers.ts'
import { inProcess, withEnv } from './cli-helpers.ts'
import '../src/cli/local-server.ts'
import { dataopsCli } from '../sdk/cli/dataops.ts'
import { quickPasswordHash } from './password-helpers.ts'
import { dataops } from '../src/dataops/service.ts'
import { organizationBackups } from '../src/backups/organization.ts'
import { purgeDueProjects } from '../src/projects/trash.ts'
import { newProjectFromSnapshot } from '../src/projects/from-snapshot.ts'

const h = await securityHarness()
const { app, call } = h
const vault = tmp('from-snapshot-vault')
after(() => { h.cleanup(); rmSync(vault, { recursive: true, force: true }) })

const PW = 'member-password-1', OWNER_PW = 'owner-password-1'
const ok = async (p: Promise<Res>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const refused = async (p: Promise<Res>, status: number, code: string) => { const r = await p; assert.deepEqual([r.status, r.json?.error?.code], [status, code], r.text); return r }
const person = async (email: string) => {
  const user = app.admin.createUser({ email, name: email.split('@')[0], passwordHash: quickPasswordHash(PW), status: 'active' })
  const s = await h.login(email, PW)
  return { user, opts: { cookie: s.cookie, csrf: s.csrf } as CallOpts }
}
const ORG = app.admin.project(h.pid)!.organizationId!
const boss = await person('boss@alpha.test')
await ok(call('POST', `/v1/organizations/${ORG}/members`, { body: { currentPassword: OWNER_PW, email: 'boss@alpha.test', role: 'administrator' } }))
const developer = await person('dev@alpha.test')
await ok(call('POST', `/v1/organizations/${ORG}/members`, { body: { email: 'dev@alpha.test', role: 'developer' } }))
const BRAVO = (await ok(call('POST', '/v1/organizations', { body: { name: 'Bravo', slug: 'bravo' } }))).organization.id as string
const stranger = await person('admin@bravo.test')
await ok(call('POST', `/v1/organizations/${BRAVO}/members`, { body: { currentPassword: OWNER_PW, email: 'admin@bravo.test', role: 'administrator' } }))

const S = `/v1/organizations/${ORG}/project-snapshots`, SB = `/v1/organizations/${BRAVO}/project-snapshots`
const make = (source: string, id: string, body: object = {}, o: CallOpts = boss.opts, base = S) => call('POST', `${base}/${source}/${id}/new-project`, { ...o, body })
const count = (sql: string, ...args: string[]) => Number((app.admin.db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...args) as { n: number | bigint }).n)
/** Everything a half made project could leave: rows and files. */
const everything = () => ({ projects: count('projects'), datasets: count('datasets'), files: ['blobs', 'snapshots'].flatMap((d) => (existsSync(join(h.dir, d)) ? readdirSync(join(h.dir, d), { recursive: true, withFileTypes: true }) : [])).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)).sort() })
const purge = (id: string, organizationId = ORG) => ok(call('DELETE', `/v1/organizations/${organizationId}/deleted-projects/${id}?confirm=${encodeURIComponent(app.admin.trashedProject(id)!.name)}`))
const local = (await ok(call('POST', `/v1/organizations/${ORG}/backups/targets`, { body: { name: 'vault', kind: 'local', encrypt: true, config: { path: vault } } }))).target.id as string

/** A project with what comes along and what must not. */
async function source(name: string, organizationId = ORG) {
  const { project } = await seedProject(app, { name })
  const pid = project.id, P = `/v1/projects/${pid}`
  app.admin.db.prepare('UPDATE projects SET organization_id = ? WHERE id = ?').run(organizationId, pid)
  app.admin.updateProject(pid, { settings: { feeds: { hub: 'https://hub.test/' }, forms: { post: { notify: ['sales@x.test'], retentionDays: 30 } }, timeZone: 'Europe/Bratislava' } } as never)
  await ok(call('POST', `${P}/hooks`, { body: { name: 'Site', url: 'https://example.com/hook', dataset: 'production', on: ['create', 'update', 'delete'] } }))
  await ok(call('PUT', `${P}/automation-secrets/KEEP_ME`, { body: { value: 'kept-0123456789' } }))
  await ok(call('POST', `/p/${P.slice(13)}/v1/comments/production`, { body: { documentId: 'post-1', body: 'Check the title' } }))
  const category = (await ok(call('GET', `${P}/discussions/categories`))).categories?.[0]?.id
  await ok(call('POST', `${P}/discussions`, { body: { title: 'Tone of voice', body: 'How formal?', ...(category ? { category } : {}) } }))
  await h.token(['content:read'], {}, pid)
  return pid
}
const snapshot = async (pid: string, target = 'local') => (await dataops(app).snapshots.create(pid, { target, kind: 'scheduled' })).id // a target of the organization takes the policy's snapshots only

const live = await source('Shop')
const shopAdmin = await h.member('shop-admin@alpha.test', 'admin', live)
const projectAdmin: CallOpts = { cookie: shopAdmin.cookie, csrf: shopAdmin.csrf }
const liveSnap = await snapshot(live)

test('a preview says what comes, what stays off and what is missing, and writes nothing', async () => {
  const before = everything()
  const r = await ok(make(live, liveSnap, { dryRun: true }))
  assert.deepEqual([r.dryRun, r.project, r.name, r.source, r.snapshot.id, r.snapshot.targetId], [true, null, 'Shop (restored)', { projectId: live, name: 'Shop', state: 'live' }, liveSnap, 'local'])
  assert.deepEqual(r.brings.datasets.map((d: any) => [d.name, d.visibility, d.documents, d.drafts]), [['production', 'public', 7, 2], ['staging', 'private', 1, 0]])
  assert.deepEqual([r.brings.files, r.brings.comments, r.brings.discussions], [2, 1, 1])
  assert.ok(r.brings.bytes > 0)
  assert.deepEqual(r.off.map((x: any) => [x.key, x.count]), [['webhooks', 1], ['automations', 0], ['schedules', 0]])
  assert.deepEqual(r.notBrought.map((x: any) => x.key), ['members', 'tokens', 'addresses', 'forms', 'connections', 'ai'])
  assert.deepEqual(everything(), before)
})

test('from a live project: content, files, comments and discussions are there; nothing acts as the real website', async () => {
  const was = { docs: withoutRev(docsOf(app, live, 'production')), posts: count('discussions WHERE project_id = ?', live) }
  const r = await make(live, liveSnap, { name: 'Shop two' })
  assert.equal(r.status, 201, r.text)
  const id = r.json.project.id as string, P = `/v1/projects/${id}`
  assert.equal(r.json.project.url, `http://cms.test/admin/p/${id}/production`)
  assert.deepEqual([r.json.filesMissing, r.json.warnings], [0, []])
  assert.deepEqual(withoutRev(docsOf(app, id, 'production')).map((d) => [d._id, d.title]).sort(), was.docs.map((d) => [d._id, d.title]).sort())
  assert.deepEqual(app.admin.datasets(id).map((d) => [d.name, d.visibility]).sort(), [['production', 'public'], ['staging', 'private']])
  const image = docsOf(app, id, 'production').find((d) => d._type === 'image.asset' || String(d._id).startsWith('image-'))!
  assert.ok(existsSync(join(h.dir, 'blobs', id)), `the files are copied (${image._id})`)
  // Discussions and comments: copies with their own ids; the source keeps its own.
  assert.deepEqual([count('discussions WHERE project_id = ?', id), count('discussions WHERE project_id = ?', live)], [1, was.posts])
  const [thread] = (await ok(call('GET', `${P}/discussions`))).discussions
  assert.equal((await ok(call('GET', `${P}/discussions/${thread.id}`))).discussion.title, 'Tone of voice')
  assert.equal((await ok(call('GET', `/p/${P.slice(13)}/v1/comments/production?documentId=post-1`))).threads.length, 1)
  assert.equal((await ok(call('GET', `/p/${live}/v1/comments/production?documentId=post-1`))).threads.length, 1)
  // Off, and not brought.
  const p = app.admin.project(id)!
  assert.equal(p.organizationId, ORG)
  assert.equal(p.settings.modules?.automations, false)
  for (const t of ['webhooks', 'automations', 'automation_secrets', 'api_tokens', 'releases', 'document_schedules']) assert.equal(count(`${t} WHERE project_id = ?`, id), 0, t)
  assert.deepEqual(app.admin.members(id).map((m) => m.email), ['boss@alpha.test'], 'the person who made it, nobody else')
  const s = p.settings as any
  assert.equal(s.timeZone, 'Europe/Bratislava')
  assert.deepEqual(s.sites.map((x: any) => x.url), ['https://main.example.com', 'https://blog.example.com'])
  assert.deepEqual([s.feeds?.hub, s.forms?.post, s.preview?.url ?? null], [undefined, { retentionDays: 30 }, null])
  assert.ok(!JSON.stringify(s).match(/\.test\b/), JSON.stringify(s))
  // Told in the log, and an ordinary project from now on.
  const [event] = activityEvents(app, { projectId: id, action: 'project.created' })
  assert.deepEqual([event?.details?.sourceProjectId, event?.details?.snapshot], [live, liveSnap])
  assert.ok((await ok(call('GET', '/v1/projects', boss.opts))).projects.some((x: any) => x.id === id))
  await ok(call('POST', `/p/${id}/v1/data/mutate/production`, { body: { mutations: [{ patch: { id: 'post-1', set: { title: 'Changed' } } }] } }))
  assert.equal(docsOf(app, live, 'production').find((d) => d._id === 'post-1')!.title, 'First', 'the source is untouched')
})

test('from a project in the trash, and from one that is gone: on the server disk and on an encrypted target', async () => {
  const pid = await source('Old shop')
  const disk = await snapshot(pid), far = await snapshot(pid, local)
  assert.ok(!readdirSync(vault, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).some((f) => readFileSync(join(f.parentPath, f.name)).includes('Old shop')), 'encrypted')
  await ok(call('DELETE', `/v1/projects/${pid}?confirm=${pid}`))
  const listed = async (o: CallOpts = boss.opts) => (await ok(call('GET', S, o))).projects.find((p: any) => p.id === pid)
  assert.deepEqual([(await listed()).state, (await listed()).places.map((p: any) => p.targetId).sort()], ['deleted', ['local', local].sort()])
  const one = await ok(make(pid, disk))
  assert.deepEqual([one.source.state, one.name], ['deleted', 'Old shop (restored)'])
  assert.ok(app.admin.trashedProject(pid), 'the source stays in the trash')

  await purge(pid)
  assert.equal(app.admin.storedProject(pid), undefined)
  const gone = await listed()
  assert.deepEqual([gone.state, gone.name, gone.places.map((p: any) => [p.targetId, p.snapshots]).sort()], ['gone', 'Old shop', [['local', 1], [local, 1]].sort()])
  assert.ok(!('unknownOwner' in gone))
  const snaps = (await ok(call('GET', `${S}/${pid}`, boss.opts))).snapshots
  assert.deepEqual(snaps.map((s: any) => [s.id, s.targetId, s.documents]).sort(), [[disk, 'local', 8], [far, local, 8]].sort())
  for (const [id, target] of [[disk, undefined], [far, local], [far, 'vault']] as const) {
    const r = await ok(make(pid, id, { name: `From ${target ?? 'disk'}`, ...(target ? { target } : {}) }))
    assert.deepEqual([r.source, r.filesMissing], [{ projectId: pid, name: 'Old shop', state: 'gone' }, 0])
    assert.ok(!('count' in r.off[0]), 'nothing knows how many there were')
    assert.equal(docsOf(app, r.project.id, 'production').find((d) => d._id === 'post-1')!.title, 'First')
    assert.equal(count('discussions WHERE project_id = ?', r.project.id), 1)
  }
  // The record says whose they are; the activity log and the history of backups have their own retention.
  app.admin.db.prepare("DELETE FROM audit_log WHERE action = 'project.deleted' AND project_id = ?").run(pid)
  app.admin.db.prepare('DELETE FROM backup_runs WHERE project_id = ?').run(pid)
  assert.deepEqual((await listed()).places.map((p: any) => p.targetId), ['local', local])
  await ok(make(pid, far, { dryRun: true }))
  // Without the record nobody but an instance admin gets further.
  app.admin.db.prepare('DELETE FROM kept_snapshots WHERE project_id = ?').run(pid)
  await refused(make(pid, disk, { dryRun: true }), 404, 'not_found')
  await refused(call('GET', `${S}/${pid}`, boss.opts), 404, 'not_found')
  assert.equal(await listed(), undefined)
  const asked = await listed({})
  assert.deepEqual([asked.unknownOwner, asked.name, asked.places.map((p: any) => p.targetId)], [true, 'Old shop', ['local']])
  assert.equal((await ok(make(pid, disk, { dryRun: true }, {}))).source.state, 'gone')
  assert.equal((await ok(make(pid, far, { dryRun: true, target: local }, {}))).source.name, 'Old shop')
})

test('who may: administrators of the organization; an agent and a token only preview', async () => {
  const names = app.admin.storedProjects().length
  for (const o of [projectAdmin, developer.opts] as CallOpts[]) for (const p of [call('GET', S, o), call('GET', `${S}/${live}`, o), make(live, liveSnap, { dryRun: true }, o), make(live, liveSnap, {}, o)]) {
    const r = await p
    assert.ok([403, 404].includes(r.status), `${r.status} ${r.text}`)
    assert.ok(!r.text.includes(liveSnap))
  }
  for (const p of [call('GET', S, stranger.opts), call('GET', `${S}/${live}`, stranger.opts), make(live, liveSnap, { dryRun: true }, stranger.opts), make(live, liveSnap, {}, stranger.opts)]) await refused(p, 404, 'organization_not_found')
  assert.equal((await call('GET', S, { anonymous: true })).status, 401)
  const projectToken = await h.token(['admin'], {}, live)
  assert.ok((await make(live, liveSnap, { dryRun: true }, { token: projectToken })).status >= 401)

  const key = (await ok(call('POST', `/v1/organizations/${ORG}/tokens`, { ...boss.opts, body: { label: 'robot', role: 'administrator', currentPassword: PW } }))).secret as string
  const weak = (await ok(call('POST', `/v1/organizations/${ORG}/tokens`, { ...boss.opts, body: { label: 'weak', role: 'developer', currentPassword: PW } }))).secret as string
  const pat = (await ok(call('POST', '/v1/auth/agent-tokens', { ...boss.opts, body: { label: 'my agent', currentPassword: PW } }))).secret as string
  const reader = (await ok(call('POST', '/v1/auth/agent-tokens', { ...boss.opts, body: { label: 'one project', projects: [live], currentPassword: PW } }))).secret as string
  assert.equal((await ok(make(live, liveSnap, { dryRun: true }, { token: key }))).dryRun, true)
  await refused(make(live, liveSnap, {}, { token: key }), 403, 'studio_only')
  for (const token of [weak]) assert.ok([403, 404].includes((await make(live, liveSnap, { dryRun: true }, { token })).status))
  const rpc = async (args: object, token = pat) => (await call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: args } } })).text
  const path = `${S}/${live}/${liveSnap}/new-project`
  assert.match(await rpc({ method: 'POST', path, body: { dryRun: true } }), /Shop \(restored\)/)
  assert.match(await rpc({ method: 'GET', path: S }), /Shop/)
  assert.match(await rpc({ method: 'POST', path, body: {} }), /Studio|settings\/backups/)
  assert.match(await rpc({ method: 'POST', path, body: {}, confirm: true }), /Studio|settings\/backups/)
  const limited = await rpc({ method: 'POST', path, body: { dryRun: true } }, reader)
  assert.match(limited, /error/i)
  assert.ok(!/Shop \(restored\)/.test(limited), limited)
  assert.equal(app.admin.storedProjects().length, names, 'nothing was made')
})

test('one organization never reaches another\'s snapshots', async () => {
  const theirs = await source('Bravo shop', BRAVO)
  const disk = await snapshot(theirs)
  await refused(make(theirs, disk, { dryRun: true }), 404, 'not_found')
  await refused(call('GET', `${S}/${theirs}`, boss.opts), 404, 'not_found')
  // Not an instance admin either: it goes through the organization the project is in.
  await refused(make(theirs, disk, { dryRun: true }, {}), 404, 'not_found')
  await ok(make(theirs, disk, { dryRun: true }, stranger.opts, SB))
  // Bravo's project in the trash, then gone: the answers are those of a project that never was.
  await ok(call('DELETE', `/v1/projects/${theirs}?confirm=${theirs}`))
  await refused(make(theirs, disk, { dryRun: true }), 404, 'not_found')
  await purge(theirs, BRAVO)
  const never = (await refused(make('never-was', disk, { dryRun: true }), 404, 'not_found')).text.replaceAll('never-was', 'X')
  assert.equal((await refused(make(theirs, disk, { dryRun: true }), 404, 'not_found')).text.replaceAll(theirs, 'X'), never)
  await refused(make(theirs, disk, { dryRun: true }, {}), 404, 'not_found')
  assert.equal((await ok(make(theirs, disk, { dryRun: true }, stranger.opts, SB))).source.state, 'gone')

  // Both organizations write to the same place; somebody copies Bravo's files into it, with a manifest that names one of ours.
  const shared = (await ok(call('POST', `/v1/organizations/${BRAVO}/backups/targets`, { body: { name: 'same', kind: 'local', config: { path: vault } } }))).target.id as string
  mkdirSync(join(vault, 'projects', theirs), { recursive: true })
  cpSync(join(h.dir, 'snapshots', theirs), join(vault, 'projects', theirs), { recursive: true })
  const list = await call('GET', S, boss.opts)
  assert.ok(!list.text.includes(theirs), 'files on a target prove nothing')
  await refused(make(theirs, disk, { dryRun: true, target: 'vault' }), 404, 'not_found')
  assert.ok(!(await call('GET', SB, stranger.opts)).text.includes(live))
  await refused(make(live, liveSnap, { dryRun: true, target: shared }, stranger.opts, SB), 404, 'not_found')
  // Our own project with the other organization's target.
  await refused(make(live, liveSnap, { dryRun: true, target: shared }), 404, 'not_found')
  // Ids are names, never paths.
  for (const [p, s] of [['..%2F..', liveSnap], [`..%2F${live}`, liveSnap], [live, `..%2F..%2F${theirs}%2Fsnapshots%2F${disk}`], [live, '..'], [live, disk]]) {
    const r = await make(p, s, { dryRun: true })
    assert.equal(r.status, 404, `${p} ${s} ${r.text}`)
  }
  // A project that moved away is the other organization's, with its history.
  const moved = await source('Moving shop'), snap = await snapshot(moved, local)
  app.admin.db.prepare('UPDATE projects SET organization_id = ? WHERE id = ?').run(BRAVO, moved)
  await refused(make(moved, snap, { dryRun: true }), 404, 'not_found')
  await ok(call('DELETE', `/v1/projects/${moved}?confirm=${moved}`))
  await purge(moved, BRAVO)
  await refused(make(moved, snap, { dryRun: true }), 404, 'not_found')
  assert.ok(!(await call('GET', S, boss.opts)).text.includes(moved))
})

test('bad input, a damaged manifest and full quotas are refused before anything is written', async () => {
  const before = everything()
  await refused(make(live, liveSnap, { members: true }), 400, 'bad_request')
  await refused(make(live, liveSnap, { name: '' }), 400, 'bad_request')
  await refused(make(live, liveSnap, { target: 5 }), 400, 'bad_request')
  await refused(make(live, liveSnap, { target: 'nope' }), 404, 'not_found')
  const orgs = app.identity.orgs, { quotas } = orgs.get(ORG)!
  for (const q of [{ projects: 1 }, { storageBytes: 1 }]) {
    orgs.update(ORG, { quotas: { ...quotas, ...q } })
    for (const body of [{ dryRun: true }, {}]) assert.equal((await make(live, liveSnap, body)).status, 409)
  }
  orgs.update(ORG, { quotas })
  orgs.update(ORG, { suspended: { at: new Date().toISOString(), by: null } })
  await refused(make(live, liveSnap), 423, 'organization_suspended')
  orgs.update(ORG, { suspended: { at: null, by: null } })
  const file = join(h.dir, 'snapshots', live, 'snapshots', liveSnap, 'manifest.json'), text = readFileSync(file, 'utf8'), m = JSON.parse(text)
  for (const broken of [{ ...m, datasets: [] }, { ...m, datasets: [{ ...m.datasets[0], name: '../x' }] }, { ...m, datasets: [m.datasets[0], m.datasets[0]] }, { ...m, schema: { definition: null } }, { ...m, assets: 'x' }]) {
    writeFileSync(file, JSON.stringify(broken))
    await refused(make(live, liveSnap), 422, 'invalid_snapshot')
  }
  writeFileSync(file, text)
  assert.deepEqual(everything(), before)
})

test('settings of a tampered manifest: only the known ones, each checked; the rest stays behind', async () => {
  const id = await snapshot(live)
  const file = join(h.dir, 'snapshots', live, 'snapshots', id, 'manifest.json'), m = JSON.parse(readFileSync(file, 'utf8'))
  m.datasets.find((d: any) => d.name === 'staging').visibility = 'everybody'
  m.settings = { ...m.settings, timeZone: 'Nowhere/Land', ai: { provider: 'x', apiKey: 'k' }, personas: [{ id: 'x' }], approvals: { rules: [] }, preview: { url: 'https://evil.test' }, brandNew: 1, modules: { automations: true } }
  writeFileSync(file, JSON.stringify(m))
  const r = await ok(make(live, id, { name: 'Tampered' }))
  const s = app.admin.project(r.project.id)!.settings as any
  assert.match(r.warnings.join('\n'), /settings\.timeZone was not brought/)
  assert.deepEqual([s.ai, s.personas, s.approvals, s.brandNew, s.modules.automations], [undefined, undefined, undefined, undefined, false].map((x, i) => (i < 4 ? app.admin.project(h.pid)!.settings[['ai', 'personas', 'approvals', 'brandNew'][i] as never] : x)))
  assert.equal(app.admin.dataset(r.project.id, 'staging')!.visibility, 'private')
})

test('on the server itself: separe-server backup restore --new-project, also for a deleted project', async () => {
  const pid = await source('Command shop'), id = await snapshot(pid)
  await ok(call('DELETE', `/v1/projects/${pid}?confirm=${pid}`))
  await purge(pid)
  const run = async (...args: string[]) => withEnv({ SEPARE_DATA_DIR: h.dir }, () => inProcess(() => dataopsCli('backup', args)))
  const listed = await run('list', '--project', pid)
  assert.match(listed.all, new RegExp(id))
  const dry = await run('restore', id, '--project', pid, '--new-project', '--dry-run')
  assert.equal(dry.code, 0, dry.all)
  assert.match(dry.all, /\[dry run\] A new project "Command shop \(restored\)"[\s\S]*Off in the new project:\n {2}Webhooks/)
  const made = await run('restore', id, '--project', pid, '--new-project', '--name', 'From the shell', '--json')
  assert.equal(made.code, 0, made.all)
  assert.match(made.all, /"name": "From the shell"/)
  const wrong = await run('restore', id, '--project', pid, '--new-project', '--settings')
  assert.deepEqual([wrong.code, /does not go with --new-project/.test(wrong.all)], [1, true])
  const remote = await run('restore', id, '--project', live, '--new-project', '--url', 'http://cms.test', '--token', 'tsk_x')
  assert.match(remote.all, /Studio/)
  const nowhere = await run('restore', id, '--project', 'never-was', '--new-project')
  assert.match(nowhere.all, /--organization/)
})

test('a run that fails leaves nothing; one whose process dies is in no list and goes with the hourly job', async () => {
  const before = everything()
  const { snapshots } = dataops(app)
  const restore = snapshots.restore
  let half = ''
  snapshots.restore = async function (this: typeof snapshots, pid, ...rest) {
    await restore.call(this, pid, ...rest)
    half = pid
    assert.ok(app.admin.project(pid), 'the work itself knows it')
    throw new Error('the disk is full')
  } as typeof restore
  try {
    assert.equal((await make(live, liveSnap)).status, 500)
    assert.deepEqual(everything(), before)
    assert.equal(app.admin.storedProject(half), undefined)
    // The process dies: nothing cleans up.
    snapshots.restore = async function (this: typeof snapshots, pid, ...rest) { await restore.call(this, pid, ...rest); half = pid; return new Promise(() => {}) } as typeof restore
    void newProjectFromSnapshot(app, { organizationId: ORG, instanceAdmin: false }, { projectId: live, snapshotId: liveSnap, owner: boss.user, author: boss.user.id, actor: { kind: 'system' } as never })
    const dead = half
    for (let i = 0; i < 200 && half === dead; i++) await new Promise((r) => setTimeout(r, 25))
    assert.notEqual(half, dead)
  } finally { snapshots.restore = restore }
  for (const p of [`/v1/projects/${half}`, `/p/${half}/v1/data/query/production?query=*`, `${S}/${half}`]) assert.equal((await call('GET', p)).status, 404, p)
  for (const p of ['/v1/projects', `/v1/organizations/${ORG}/deleted-projects`, '/v1/instance/deleted-projects', S]) assert.ok(!(await call('GET', p)).text.includes(half), p)
  await refused(call('POST', `/v1/organizations/${ORG}/deleted-projects/${half}/restore`, { body: {} }), 404, 'not_found')
  await refused(call('DELETE', `/v1/organizations/${ORG}/deleted-projects/${half}?confirm=Shop%20(restored)`), 404, 'not_found')
  organizationBackups(app).sync()
  assert.ok(!organizationBackups(app).store.states().some((s) => s.projectId === half))
  await purgeDueProjects(app)
  assert.ok(app.admin.storedProject(half), 'somebody still holds it')
  app.admin.db.prepare('DELETE FROM scheduler_leases WHERE name = ?').run(`project-trash:${half}`)
  await purgeDueProjects(app)
  assert.deepEqual(everything(), before)
  assert.ok(!app.activity.store.deletedProjects({ projectId: half }).length, 'nobody ever saw it')
})
