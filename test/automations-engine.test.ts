// TES-281 (WS-E): the automation engine through AutomationService: store and versions, every trigger, every step,
// durability (restart mid-run and during a delay), the run lease with two app instances on one database, idempotency
// keys, retries and timeouts, loop protection, run-as denials, secrets (never in runs), archived projects and dry-run
// isolation. Runs on SQLite, and on Postgres with SEPARE_DATABASE_URL=… SEPARE_DATABASE_SCHEMA='t_*'.
process.env.SEPARE_SECRET_KEY ??= 'automation-test-secret-key-0123456789'
process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'
import { runActions } from '../src/releases/actions.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createHmac } from 'node:crypto'
import { loadConfig } from '../src/config.ts'
import { createHttpApp } from '../src/server/http.ts'
import { App } from '../src/server/context.ts'
import { automations } from '../src/automations/service.ts'
import { stepRunnerTypes } from '../src/automations/steps/index.ts'
import { stepTypes } from '../src/automations/meta.ts'
import { reportedTypes, resolveAccess, type Access } from '../src/auth/permissions.ts'
import { agents } from '../src/agent/index.ts'
import { defaultAiSettings } from '../src/ai/settings.ts'
import { listAiCalls } from '../src/ai/log.ts'
import { Mailer, MemoryTransport } from '../src/email/mailer.ts'
import { releases } from '../src/releases/service.ts'
import { submitForm } from '../src/forms/submit.ts'
import { saveFormSettings } from '../src/forms/settings.ts'
import { setSubmissionStatus } from '../src/forms/submissions.ts'
import type { Automation, AutomationDefinition, Run } from '../src/automations/definition/types.ts'
import type { Dataset, Permission, Project, User } from '../src/store/types.ts'
import type { LlmProvider } from '../src/ai/provider.ts'
import { limits } from '../src/automations/engine.ts' // 0.17: constants instead of env tunables
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { MODULES, moduleEnabled, setModuleDefaults } from '../src/modules.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-automations-'))
const cfg = () => loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' })
const app = new App(cfg())
const svc = automations(app)
const apps: App[] = [app]
const servers: { close(): void }[] = []
after(() => {
  for (const s of servers) s.close()
  for (const a of apps) { try { automations(a).engine.stop() } catch { /* closed */ } }
  rmSync(dir, { recursive: true, force: true })
})

const mail = new MemoryTransport()
app.identity.mailer = new Mailer(mail, 'Separe <no-reply@cms.test>')

let owner: User, editor: User, viewer: User
let project: Project
let ds: Dataset
let ownerA: Access, editorA: Access, viewerA: Access
const actx = (access: Access) => ({ access, project })
const cctx = (access: Access = ownerA) => ({ project, ds, access })
const tokenAccess = (perms: Permission[], extra: { types?: { read: string[] | null; write: string[] | null } } = {}) => {
  const { token } = app.admin.createToken({ projectId: project.id, label: `t-${perms.join('+')}`, permissions: perms, types: extra.types })
  return { token, access: resolveAccess({ kind: 'token', token, via: 'mcp' }, project.id, () => undefined) }
}
const act = (actions: unknown[], access: Access = ownerA) => runActions(app, cctx(access), actions)
const doc = (id: string) => app.store.load(ds).get(id)
const runsOf = (id: string, a: Access = ownerA) => svc.runs(actx(a), { automationId: id, limit: 200 }).runs
const fullRun = (id: string) => svc.getRun(actx(ownerA), id)
let seq = 0
const uid = (p: string) => `${p}-${++seq}`

/** Save + enable a definition as the owner (or another access). */
function install(def: Partial<AutomationDefinition> & Pick<AutomationDefinition, 'trigger' | 'steps'>, access: Access = ownerA) {
  const full = { id: uid('auto'), title: 'Test automation', ...def } as AutomationDefinition
  svc.save(actx(access), full)
  return svc.enable(actx(access), full.id)
}

/** A local HTTP fixture: records requests; the handler decides the response. */
function server(handler: (req: IncomingMessage & { body: string }, res: ServerResponse) => void = (_q, s) => { s.setHeader('content-type', 'application/json'); s.end('{"ok":true}') }) {
  const seen: (IncomingMessage & { body: string })[] = []
  const s = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => { const r = Object.assign(req, { body }); seen.push(r); handler(r, res) })
  })
  servers.push({ close: () => { s.closeAllConnections(); s.close() } })
  return new Promise<{ url: string; seen: typeof seen }>((resolve) => s.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(s.address() as { port: number }).port}`, seen })))
}

test('setup: users, roles, schema, content', () => {
  owner = app.admin.createUser({ email: 'owner@auto.test', name: 'Owner', status: 'active' })
  editor = app.admin.createUser({ email: 'editor@auto.test', name: 'Editor', status: 'active' })
  viewer = app.admin.createUser({ email: 'viewer@auto.test', name: 'Viewer', status: 'active' })
  project = app.admin.createProject({ name: 'Automations', ownerId: owner.id })
  app.admin.setMember(project.id, editor.id, 'editor')
  app.admin.setMember(project.id, viewer.id, 'viewer')
  ds = app.dataset(project)
  ownerA = app.identity.userAccess(project.id, owner)!
  editorA = app.identity.userAccess(project.id, editor)!
  viewerA = app.identity.userAccess(project.id, viewer)!
  app.schemas.save(project.id, { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'status', type: 'string' }, { name: 'flag', type: 'boolean' }, { name: 'count', type: 'number' }, { name: 'tags', type: 'array', of: [{ type: 'string' }] }] },
    { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'event', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'eventDate', type: 'datetime' }] },
    { name: 'log', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'note', type: 'string' }] },
    { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'name', type: 'string' }, { name: 'email', type: 'email' }, { name: 'budget', type: 'number' }],
      form: { enabled: true } },
  ] } as never, { via: 'code', author: owner.id })
  saveFormSettings(app, project.id, 'lead', { statuses: [{ value: 'new', title: 'New' }, { value: 'won', title: 'Won' }, { value: 'lost', title: 'Lost' }], rateLimit: { perMinute: 100, perHour: 1000 } })
  act([{ actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'Hello' } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }])
  assert.equal(doc('p1')?.title, 'Hello')
})

test('every registered step type has a runner, and every runner has metadata', () => {
  const meta = stepTypes.map((t) => t.type).sort()
  const runners = stepRunnerTypes().sort()
  assert.deepEqual(runners, meta)
  for (const t of ['if', 'switch', 'forEach', 'set', 'transform', 'filter', 'delay', 'stop', 'fail', 'query', 'content.create', 'content.patch', 'content.publish', 'content.unpublish',
    'content.delete', 'content.duplicate', 'release.add', 'schedule.document', 'cache.revalidate', 'ai.action', 'ai.saved_action', 'ai.classify', 'ai.extract', 'http.request', 'webhook.send', 'email.send']) assert.ok(runners.includes(t), t)
  assert.equal(svc.stepTypes().length, meta.length)
  assert.ok(svc.triggerTypes().some((t) => t.type === 'content.matches'))
})

test('permissions: role defaults; viewers and plain tokens are denied', () => {
  assert.ok(ownerA.perms.has('automations:write') && ownerA.perms.has('automations:run') && ownerA.perms.has('automations:read'))
  assert.ok(editorA.perms.has('automations:read') && editorA.perms.has('automations:run') && !editorA.perms.has('automations:write'))
  assert.ok(!viewerA.perms.has('automations:read'))
  const def = { id: 'denied', title: 'D', trigger: { type: 'manual' }, steps: [] } as AutomationDefinition
  assert.throws(() => svc.list(actx(viewerA)), (e: any) => e.status === 403 && e.details.required === 'automations:read')
  assert.throws(() => svc.save(actx(editorA), def), (e: any) => e.status === 403 && e.details.required === 'automations:write')
  const { access: plain } = tokenAccess(['content:read', 'content:write'])
  assert.throws(() => svc.save(actx(plain), def), (e: any) => e.status === 403)
  // Another project's access never reaches this project.
  const other = app.admin.createProject({ name: 'Other', ownerId: owner.id })
  const otherA = app.identity.userAccess(other.id, owner)!
  assert.throws(() => svc.get({ access: otherA, project }, 'denied'), (e: any) => e.status === 404)
})

test('store and versions: save creates versions, unchanged saves do not, ifVersion guards, validation errors', () => {
  const def: AutomationDefinition = { id: 'versions', title: 'V1', trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'set', with: { x: 1 } }] }
  const a1 = svc.save(actx(ownerA), def)
  assert.equal(a1.draftVersion, 1)
  assert.equal(a1.enabled, false)
  assert.equal(svc.save(actx(ownerA), def).draftVersion, 1, 'unchanged: same version')
  const a2 = svc.save(actx(ownerA), { ...def, title: 'V2' }, { ifVersion: 1 })
  assert.equal(a2.draftVersion, 2)
  assert.throws(() => svc.save(actx(ownerA), { ...def, title: 'V3' }, { ifVersion: 1 }), (e: any) => e.code === 'version_mismatch' && e.status === 409)
  assert.equal(svc.save(actx(ownerA), { ...def, title: 'dry' }, { dryRun: true }).draftVersion, 2)
  assert.equal(svc.versions(actx(ownerA), 'versions').length, 2)
  assert.throws(() => svc.save(actx(ownerA), { ...def, steps: [{ id: 'a', type: 'nope' }] }), (e: any) => e.code === 'invalid_automation' && e.details.some((i: any) => i.code === 'unknown_step_type'))
  assert.throws(() => svc.save(actx(ownerA), { ...def, steps: [{ id: 'a', type: 'set', with: { x: { expr: '$trigger.(' } } }] }), (e: any) => e.code === 'invalid_automation')
  const v = svc.validate(actx(editorA), { ...def, trigger: { type: 'schedule', cron: '61 * * * *' } as never })
  assert.equal(v.valid, false)
  assert.ok(v.issues.some((i) => i.code === 'invalid_cron'))
  const enabled = svc.enable(actx(ownerA), 'versions', { version: 1 })
  assert.equal(enabled.activeVersion, 1)
  assert.equal(enabled.hasChanges, true)
  assert.equal(svc.get(actx(editorA), 'versions').title, 'V2')
})

test('enable creates a run-as credential: the enabler’s permissions ∩ what the steps need', () => {
  const a = install({ trigger: { type: 'manual' }, steps: [{ id: 'mk', type: 'content.create', with: { type: 'log', document: { title: 'x' }, publish: true } }] }) as any
  const tok = app.admin.tokens(project.id).find((t) => t.id === a.runAs)!
  assert.deepEqual([...tok.permissions].sort(), ['content:publish', 'content:read', 'content:write'])
  assert.ok(tok.label.startsWith('Automation: '))
  assert.equal(tok.origin?.kind, 'user')
  // An editor cannot enable at all; a token without content:publish cannot enable a publishing automation.
  assert.throws(() => svc.enable(actx(editorA), a.id), (e: any) => e.status === 403)
  const { access: weak } = tokenAccess(['automations:write', 'content:read', 'content:write'])
  assert.throws(() => svc.enable(actx(weak), a.id), (e: any) => e.status === 403 && /content:publish/.test(e.message))
})

test('content.changed: runs on publish with delta filters, writes are tagged with the automation', async () => {
  const a = install({ trigger: { type: 'content.changed', types: ['post'], filter: 'delta::changedAny(title) && after().title != "skip"' },
    steps: [{ id: 'note', type: 'content.create', with: { type: 'log', document: { expr: '{"title": "Changed " + $trigger.document.title, "note": $trigger.event}' }, publish: true } }] })
  act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'Hello 2' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }])
  act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { status: 'x' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }]) // title unchanged: filter false
  act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'skip' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }])
  act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'draft only' } } }]) // drafts do not count (published perspective)
  await svc.engine.drain()
  const runs = runsOf(a.id)
  assert.equal(runs.length, 1)
  const run = fullRun(runs[0].id)
  assert.equal(run.status, 'succeeded', JSON.stringify(run.error))
  assert.equal(run.trigger.type, 'content.changed')
  assert.equal(run.trigger.documentId, 'p1')
  const out = run.steps[0].output as any
  const created = doc(out.id)!
  assert.equal(created.title, 'Changed Hello 2')
  assert.equal(created.note, 'published')
  // Revisions name the automation and the run (origin: automation:<id>).
  const h = app.store.history(ds, out.id, 5)
  assert.equal(h[0].agent?.automation, a.id)
  assert.equal(h[0].agent?.via, 'automation')
  assert.equal(h[0].agent?.runId, run.id)
  assert.equal(h[0].author, (a as any).runAs)
  svc.disable(actx(ownerA), a.id)
})

test('content.changed in the drafts perspective: created and updated drafts', async () => {
  const a = install({ trigger: { type: 'content.changed', perspective: 'drafts', events: ['created', 'updated'], types: ['page'] }, steps: [{ id: 's', type: 'set', with: { e: { expr: '$trigger.event' } } }] })
  act([{ actionType: 'sanity.action.document.create', publishedId: 'pg1', attributes: { _type: 'page', title: 'A' } }])
  act([{ actionType: 'sanity.action.document.edit', publishedId: 'pg1', patch: { set: { title: 'B' } } }])
  act([{ actionType: 'sanity.action.document.publish', publishedId: 'pg1' }]) // a publish does not change the content
  await svc.engine.drain()
  const events = runsOf(a.id).map((r) => (fullRun(r.id).steps[0].output as any).e).sort()
  assert.deepEqual(events, ['created', 'updated'])
  svc.disable(actx(ownerA), a.id)
})

test('loop protection: own writes are ignored; chains stop at depth 3', async () => {
  // Patches the post it was triggered by (and publishes): its own write must not trigger it again.
  const self = install({ trigger: { type: 'content.changed', types: ['post'] }, steps: [{ id: 'inc', type: 'content.patch', with: { id: { expr: '$trigger.documentId' }, inc: { count: 1 }, publish: true } }] })
  act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'loop' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }])
  await svc.engine.drain()
  assert.equal(runsOf(self.id).length, 1)
  assert.equal(doc('p1')?.count, 1)
  svc.disable(actx(ownerA), self.id)
  // ignoreOwnWrites: false makes a loop; the chain depth limit stops it after 3 runs and records why.
  const loop = install({ trigger: { type: 'content.changed', types: ['post'], ignoreOwnWrites: false }, steps: [{ id: 'inc', type: 'content.patch', with: { id: { expr: '$trigger.documentId' }, inc: { count: 1 }, publish: true } }] })
  act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'loop 2' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }])
  await svc.engine.drain()
  const runs = runsOf(loop.id)
  assert.equal(runs.filter((r) => r.status === 'succeeded').length, 3)
  const stopped = runs.find((r) => r.status === 'failed')!
  assert.equal(stopped.error?.code, 'chain_depth_exceeded')
  assert.equal(stopped.depth, 3)
  assert.equal(doc('p1')?.count, 4)
  svc.disable(actx(ownerA), loop.id)
})

test('content.matches: edge-triggered on entry, onExit, cancelOnExit cancels waiting runs', async () => {
  act([{ actionType: 'sanity.action.document.create', publishedId: 'm0', attributes: { _type: 'post', title: 'Already', flag: true } }, { actionType: 'sanity.action.document.publish', publishedId: 'm0' }])
  const a = install({ trigger: { type: 'content.matches', types: ['post'], condition: 'flag == true', onExit: true, cancelOnExit: true },
    steps: [{ id: 'gate', type: 'if', with: { condition: { expr: '$trigger.event == "enter"' } }, then: ['wait'] }, { id: 'wait', type: 'delay', with: { duration: 'PT1H' } }] })
  act([{ actionType: 'sanity.action.document.edit', publishedId: 'm0', patch: { set: { title: 'Already 2' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'm0' }]) // matched when enabled: no edge
  act([{ actionType: 'sanity.action.document.create', publishedId: 'm1', attributes: { _type: 'post', title: 'New' } }, { actionType: 'sanity.action.document.publish', publishedId: 'm1' }])
  act([{ actionType: 'sanity.action.document.edit', publishedId: 'm1', patch: { set: { flag: true } } }, { actionType: 'sanity.action.document.publish', publishedId: 'm1' }])
  act([{ actionType: 'sanity.action.document.edit', publishedId: 'm1', patch: { set: { title: 'still matching' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'm1' }])
  await svc.engine.drain()
  let runs = runsOf(a.id)
  assert.equal(runs.length, 1)
  assert.equal(runs[0].status, 'waiting')
  assert.equal(runs[0].waiting?.reason, 'delay')
  act([{ actionType: 'sanity.action.document.edit', publishedId: 'm1', patch: { set: { flag: false } } }, { actionType: 'sanity.action.document.publish', publishedId: 'm1' }])
  await svc.engine.drain()
  runs = runsOf(a.id)
  assert.equal(runs.length, 2)
  assert.equal(runs.find((r) => r.trigger.summary.startsWith('enter'))!.status, 'cancelled')
  const exit = fullRun(runs.find((r) => r.trigger.summary.startsWith('exit'))!.id)
  assert.equal(exit.status, 'succeeded')
  assert.equal((exit.scope as any).event, 'exit')
  svc.disable(actx(ownerA), a.id)
})

test('schedule: cron in a time zone fires once per slot (under the lease) and advances', async () => {
  const engine = svc.engine
  const real = engine.now
  const t0 = Date.parse('2026-11-09T05:30:00Z')
  engine.now = () => t0
  try {
    const a = install({ trigger: { type: 'schedule', cron: '0 7 * * 1', timezone: 'Europe/Bratislava' }, steps: [{ id: 's', type: 'set', with: { at: { expr: '$trigger.at' } } }] }) as any
    assert.equal(a.nextFireAt, '2026-11-09T06:00:00.000Z')
    engine.tick(); await engine.drain()
    assert.equal(runsOf(a.id).length, 0)
    engine.now = () => t0 + 31 * 60_000
    await engine.drain(); engine.tick(); await engine.drain()
    const runs = runsOf(a.id)
    assert.equal(runs.length, 1)
    assert.equal((fullRun(runs[0].id).steps[0].output as any).at, '2026-11-09T06:00:00.000Z')
    assert.equal(svc.get(actx(ownerA), a.id).enabled, true)
    assert.equal((svc.get(actx(ownerA), a.id) as any).nextFireAt, '2026-11-16T06:00:00.000Z')
    const r = await svc.run(actx(editorA), a.id, {}) // schedules can also be started on request
    assert.equal(r.status, 'succeeded')
    svc.disable(actx(ownerA), a.id)
  } finally { engine.now = real }
})

test('date.relative: one day before a date field, recomputed when the document changes', async () => {
  const engine = svc.engine
  const real = engine.now
  const base = Date.now()
  engine.now = () => base
  try {
    act([{ actionType: 'sanity.action.document.create', publishedId: 'e-past', attributes: { _type: 'event', title: 'Past', eventDate: new Date(base - 5 * 864e5).toISOString() } }, { actionType: 'sanity.action.document.publish', publishedId: 'e-past' }])
    const a = install({ trigger: { type: 'date.relative', types: ['event'], field: 'eventDate', offset: '-P1D' }, steps: [{ id: 's', type: 'set', with: { id: { expr: '$trigger.documentId' } } }] })
    act([{ actionType: 'sanity.action.document.create', publishedId: 'e1', attributes: { _type: 'event', title: 'Soon', eventDate: new Date(base + 3 * 864e5).toISOString() } }, { actionType: 'sanity.action.document.publish', publishedId: 'e1' }])
    engine.now = () => base + 1.5 * 864e5
    engine.tick(); await engine.drain()
    assert.equal(runsOf(a.id).length, 0, 'not due yet; the past event never fires')
    // Moving the event earlier recomputes the timer.
    act([{ actionType: 'sanity.action.document.edit', publishedId: 'e1', patch: { set: { eventDate: new Date(base + 2 * 864e5).toISOString() } } }, { actionType: 'sanity.action.document.publish', publishedId: 'e1' }])
    engine.tick(); await engine.drain()
    const runs = runsOf(a.id)
    assert.equal(runs.length, 1)
    assert.equal(runs[0].trigger.documentId, 'e1')
    engine.tick(); await engine.drain()
    assert.equal(runsOf(a.id).length, 1, 'fires once')
    svc.disable(actx(ownerA), a.id)
  } finally { engine.now = real }
})

test('form.submitted and submission.status', async () => {
  const sub = install({ trigger: { type: 'form.submitted', form: 'lead', filter: 'submission.budget >= 10000' }, steps: [{ id: 's', type: 'set', with: { who: { expr: '$trigger.submission.name' } } }] })
  const submission = install({ trigger: { type: 'submission.status', to: ['won'] }, steps: [{ id: 's', type: 'set', with: { to: { expr: '$trigger.to' }, from: { expr: '$trigger.from' } } }] })
  const submit = (fields: Record<string, unknown>) => submitForm(app, project, ds, 'lead', { fields: { ...fields }, files: [], ip: '127.0.0.1', userAgent: 'test', origin: null, selfOrigin: 'http://cms.test', access: resolveAccess({ kind: 'anonymous' }, project.id, () => undefined) })
  const big = await submit({ name: 'Big', email: 'big@x.test', budget: 50000 })
  await submit({ name: 'Small', email: 'small@x.test', budget: 10 })
  await svc.engine.drain()
  const runs = runsOf(sub.id)
  assert.equal(runs.length, 1)
  assert.equal((fullRun(runs[0].id).steps[0].output as any).who, 'Big')
  setSubmissionStatus(app, cctx(), 'lead', [big.id], 'lost')
  setSubmissionStatus(app, cctx(), 'lead', [big.id], 'won')
  await svc.engine.drain()
  const ir = runsOf(submission.id)
  assert.equal(ir.length, 1)
  assert.deepEqual(fullRun(ir[0].id).steps[0].output, { to: 'won', from: 'lost' })
  // A viewer of the run without access to the private type sees the submission redacted.
  const { access: noPrivate } = tokenAccess(['automations:read', 'content:read'])
  const seen = svc.getRun(actx(noPrivate), runs[0].id)
  assert.equal((seen.scope as any).submission._redacted, true)
  assert.equal((seen.scope as any).submission.name, undefined)
  assert.equal((fullRun(runs[0].id).scope as any).submission.name, 'Big')
  svc.disable(actx(ownerA), sub.id); svc.disable(actx(ownerA), submission.id)
})

test('release.published, asset.uploaded, schema.changed', async () => {
  const rel = install({ trigger: { type: 'release.published' }, steps: [{ id: 's', type: 'set', with: { r: { expr: '$trigger.release.id' }, n: { expr: 'count($trigger.documents)' } } }] })
  const asset = install({ trigger: { type: 'asset.uploaded' }, steps: [{ id: 's', type: 'set', with: { id: { expr: '$trigger.assetId' } } }] })
  const schema = install({ trigger: { type: 'schema.changed' }, steps: [{ id: 's', type: 'set', with: { v: { expr: '$trigger.version' } } }] })
  const r = releases(app).create(cctx(), { title: 'Spring' })
  releases(app).putVersion(cctx(), r.id, 'p1', { patch: { set: { title: 'Spring title' } } })
  releases(app).publish(cctx(), r.id)
  await app.uploadAsset(cctx(), new TextEncoder().encode('hello automation'), { kind: 'file', filename: 'a.txt' })
  await app.uploadAsset(cctx(), new TextEncoder().encode('for the team only'), { kind: 'file', filename: 'b.txt', visibility: 'private' }) // TES-982: starts no run
  const cur = app.schemas.get(project.id).def
  app.schemas.save(project.id, { ...cur, types: [...cur.types, { name: 'extra', type: 'document', fields: [{ name: 'x', type: 'string' }] }] } as never, { via: 'code', author: owner.id })
  await new Promise((r) => setImmediate(r))
  await svc.engine.drain()
  assert.deepEqual(fullRun(runsOf(rel.id)[0].id).steps[0].output, { r: r.id, n: 1 })
  assert.equal(runsOf(asset.id).length, 1, 'the private file started none')
  assert.match(String((fullRun(runsOf(asset.id)[0].id).steps[0].output as any).id), /^file-/)
  assert.equal(runsOf(schema.id).length, 1)
  for (const a of [rel, asset, schema]) svc.disable(actx(ownerA), a.id)
})

test('manual and mcp runs: input schema, documents, types; incoming hooks with a hashed key', async () => {
  const m = install({ trigger: { type: 'manual', on: ['document'], types: ['post'], input: { type: 'object', properties: { note: { type: 'string', minLength: 2 } }, required: ['note'] } },
    steps: [{ id: 's', type: 'set', with: { note: { expr: '$trigger.input.note' }, title: { expr: '$trigger.document.title' }, n: { expr: 'count($trigger.documentIds)' } } }] })
  await assert.rejects(svc.run(actx(editorA), m.id, { input: { note: 'x' } }), (e: any) => e.code === 'invalid_input')
  await assert.rejects(svc.run(actx(editorA), m.id, { input: { note: 'ok' }, documentId: 'pg1' }), (e: any) => e.code === 'type_not_allowed')
  await assert.rejects(svc.run(actx(viewerA), m.id, { input: { note: 'ok' } }), (e: any) => e.status === 403)
  const r = await svc.run(actx(editorA), m.id, { input: { note: 'ok' }, documentIds: ['p1', 'm1'] })
  assert.equal(r.status, 'succeeded')
  assert.deepEqual(r.steps[0].output, { note: 'ok', title: doc('p1')!.title, n: 2 })
  const mcp = install({ trigger: { type: 'mcp', input: { type: 'object', properties: { n: { type: 'integer' } } } }, steps: [{ id: 's', type: 'transform', with: { value: { expr: '$trigger.input.n * 2' } } }] })
  const { access: agent } = tokenAccess(['automations:run', 'content:read'])
  assert.equal((await svc.run(actx(agent), mcp.id, { input: { n: 21 } })).steps[0].output, 42)
  const content = install({ trigger: { type: 'content.changed', types: ['nothing'] }, steps: [] })
  await assert.rejects(svc.run(actx(ownerA), content.id, {}), (e: any) => e.code === 'trigger_not_manual')
  svc.disable(actx(ownerA), content.id)
  await assert.rejects(svc.run(actx(ownerA), content.id, {}), (e: any) => e.code === 'automation_disabled')
  // Incoming: the key is shown once on enable; a wrong key, another automation or a disabled one are all "not found".
  const inc = install({ trigger: { type: 'incoming', input: { type: 'object', properties: { order: { type: 'string' } }, required: ['order'] } }, steps: [{ id: 's', type: 'set', with: { order: { expr: '$trigger.body.order' } } }] }) as any
  assert.ok(inc.incoming.key && inc.incoming.url.endsWith(`/hooks/${inc.incoming.key}`))
  assert.equal(svc.get(actx(ownerA), inc.id).hasChanges, false)
  assert.equal((svc.get(actx(ownerA), inc.id) as any).incoming.key, undefined, 'never shown again')
  await assert.rejects(svc.incoming(project.id, inc.id, 'wrong-key', { order: 'A1' }), (e: any) => e.status === 404)
  await assert.rejects(svc.incoming(project.id, m.id, inc.incoming.key, { order: 'A1' }), (e: any) => e.status === 404)
  await assert.rejects(svc.incoming(project.id, inc.id, inc.incoming.key, {}), (e: any) => e.code === 'invalid_input')
  const { runId } = await svc.incoming(project.id, inc.id, inc.incoming.key, { order: 'A1' })
  await svc.engine.drain()
  assert.deepEqual(fullRun(runId).steps[0].output, { order: 'A1' })
  const rotated = svc.rotateHookKey(actx(ownerA), inc.id)
  await assert.rejects(svc.incoming(project.id, inc.id, inc.incoming.key, { order: 'A2' }), (e: any) => e.status === 404)
  assert.ok((await svc.incoming(project.id, inc.id, rotated.key, { order: 'A2' })).runId)
  await svc.engine.drain()
})

test('logic steps: if, switch, forEach, set, transform, filter, stop, fail, next', async () => {
  const a = install({ trigger: { type: 'manual' }, steps: [
    { id: 'vars', type: 'set', with: { items: [1, 2, 3], kind: 'b' } },
    { id: 'sw', type: 'switch', with: { value: { expr: '$vars.kind' } }, cases: { a: ['caseA'], b: ['caseB'] }, default: ['caseD'] },
    { id: 'caseA', type: 'set', with: { picked: 'a' } },
    { id: 'caseB', type: 'set', with: { picked: 'b' } },
    { id: 'caseD', type: 'set', with: { picked: 'd' } },
    { id: 'loop', type: 'forEach', with: { items: { expr: '$vars.items' } }, body: ['double'] },
    { id: 'double', type: 'transform', with: { value: { expr: '$item * 2 + $index' } } },
    { id: 'sum', type: 'transform', with: { input: { expr: '$steps.loop.results' }, projection: 'count(@)' } },
    { id: 'branch', type: 'if', with: { condition: '$steps.sum == 3' }, then: ['jump'], else: ['never'] },
    { id: 'jump', type: 'set', with: { jumped: true }, next: 'tail' },
    { id: 'never', type: 'fail', with: { message: 'wrong branch' } },
    { id: 'skipped', type: 'fail', with: { message: 'next should skip me' } },
    { id: 'tail', type: 'filter', with: { condition: { expr: '$vars.picked == "b"' } } },
    { id: 'end', type: 'stop', with: { reason: 'done' } },
    { id: 'after', type: 'fail', with: { message: 'after stop' } },
  ] })
  const r = await svc.run(actx(ownerA), a.id, {})
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error))
  const out = Object.fromEntries(r.steps.filter((s) => !(s as any).iterationPath).map((s) => [s.stepId, s.output]))
  assert.deepEqual(out.sw, { value: 'b', case: 'b' })
  assert.deepEqual(out.caseB, { picked: 'b' })
  assert.equal(out.caseA, undefined)
  assert.deepEqual((out.loop as any).results.map((x: any) => x.double), [2, 5, 8])
  assert.equal(out.sum, 3)
  assert.deepEqual(r.steps.filter((s) => s.stepId === 'double').map((s) => s.iteration), [0, 1, 2])
  assert.equal(out.skipped, undefined)
  assert.equal(out.after, undefined)
  assert.deepEqual(out.end, { reason: 'done' })
  // fail and filter false.
  const f = install({ trigger: { type: 'manual' }, steps: [{ id: 'f', type: 'fail', with: { message: 'nope', code: 'custom_code' } }] })
  const fr = await svc.run(actx(ownerA), f.id, {})
  assert.equal(fr.status, 'failed')
  assert.deepEqual([fr.error?.code, fr.error?.stepId], ['custom_code', 'f'])
  const g = install({ trigger: { type: 'manual' }, steps: [{ id: 'g', type: 'filter', with: { condition: false } }, { id: 'h', type: 'fail', with: { message: 'x' } }] })
  const gr = await svc.run(actx(ownerA), g.id, {})
  assert.equal(gr.status, 'succeeded')
  assert.equal(gr.steps.length, 1)
})

test('content steps: query, create, patch (append, inc), publish, unpublish, duplicate, delete, release.add, schedule.document, cache.revalidate', async () => {
  const rel = releases(app).create(cctx(), { title: 'Autumn' })
  const a = install({ trigger: { type: 'manual' }, steps: [
    { id: 'q', type: 'query', with: { query: '*[_type == "post" && _id == $id][0]{title}', params: { id: 'p1' } } },
    { id: 'mk', type: 'content.create', with: { type: 'post', id: 'c1', document: { title: { expr: '"Copy of " + $steps.q.result.title' }, count: 1 } } },
    { id: 'pt', type: 'content.patch', with: { id: 'c1', inc: { count: 2 }, append: { tags: ['a', 'b'] } } },
    { id: 'pub', type: 'content.publish', with: { id: 'c1' } },
    { id: 'dup', type: 'content.duplicate', with: { id: 'c1', attributes: { title: 'Dup' } } },
    { id: 'unpub', type: 'content.unpublish', with: { id: 'c1' } },
    { id: 'del', type: 'content.delete', with: { id: { expr: '$steps.dup.id' } } },
    { id: 'rel', type: 'release.add', with: { release: rel.id, id: 'p1', patch: { set: { title: 'In autumn' } } } },
    { id: 'sch', type: 'schedule.document', with: { id: 'c1', action: 'publish', at: new Date(Date.now() + 864e5).toISOString() } },
    { id: 'cache', type: 'cache.revalidate', with: {} },
  ] })
  const r = await svc.run(actx(ownerA), a.id, {})
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error) + JSON.stringify(r.steps.find((s) => s.error)))
  assert.ok(!doc('c1'), 'unpublished')
  const draft = doc('drafts.c1')!
  assert.equal(draft.title, 'Copy of ' + doc('p1')!.title)
  assert.equal(draft.count, 3)
  assert.deepEqual(draft.tags, ['a', 'b'])
  const dupId = (r.steps.find((s) => s.stepId === 'dup')!.output as any).id
  assert.ok(!doc(`drafts.${dupId}`) && !doc(dupId), 'duplicate deleted')
  assert.equal(releases(app).get(cctx(), rel.id).documents[0].id, 'p1')
  assert.equal(releases(app).listSchedules(cctx(), { documentId: 'c1', states: ['scheduled'] }).length, 1)
  assert.equal((r.steps.find((s) => s.stepId === 'cache')!.output as any).dropped >= 0, true)
})

test('AI steps go through the provider (a fake, never the network)', async () => {
  const calls: string[] = []
  const fake: LlmProvider = {
    name: 'fake', model: 'fake-1',
    async complete(req) {
      calls.push(req.input)
      const props = (req.jsonSchema as any).properties ?? {}
      if (props.label) return { output: { label: 'eshop', confidence: 0.9 } }
      if (props.company) return { output: { company: 'ACME', size: 12 } }
      const out: Record<string, unknown> = {}
      for (const k of Object.keys(props)) out[k] = 'Generated summary'
      return { output: out, usage: { inputTokens: 1, outputTokens: 1 } }
    },
  }
  agents(app).setProvider(fake)
  try {
    // 0.37 (TES-372): AI steps run only in projects with AI on (roles do not apply), and every call is in the AI log.
    const off = install({ trigger: { type: 'manual' }, steps: [{ id: 'cls', type: 'ai.classify', with: { input: 'x', labels: ['a', 'b'] } }] })
    const refused = await svc.run(actx(ownerA), off.id, {})
    assert.equal(refused.error?.code, 'ai_disabled')
    assert.equal(calls.length, 0)
    app.admin.updateProject(project.id, { settings: { ai: { ...defaultAiSettings(), enabled: true, roles: [] } } })
    const a = install({ trigger: { type: 'manual' }, steps: [
      { id: 'cls', type: 'ai.classify', with: { input: 'We sell shoes online', labels: ['website', 'eshop'] } },
      { id: 'ext', type: 'ai.extract', with: { input: 'ACME has 12 people', schema: { type: 'object', properties: { company: { type: 'string' }, size: { type: 'integer' } }, required: ['company'], additionalProperties: false } } },
      { id: 'act', type: 'ai.action', with: { action: 'transform', documentId: 'p1', paths: ['title'], instruction: 'Shorten' } },
    ] })
    const r = await svc.run(actx(ownerA), a.id, {})
    assert.equal(r.status, 'succeeded', JSON.stringify(r.error))
    assert.equal((r.steps[0].output as any).label, 'eshop')
    assert.deepEqual(r.steps[1].output, { company: 'ACME', size: 12 })
    assert.equal(doc('drafts.p1')?.title, 'Generated summary')
    assert.equal(app.store.history(ds, 'drafts.p1', 1)[0].agent?.automation, a.id)
    // Dry runs mock AI steps (no model call).
    const before = calls.length
    const dry = await svc.dryRun(actx(ownerA), a.id, {})
    assert.equal(calls.length, before)
    assert.equal(dry.steps[0].dryRun, 'skipped')
    const logged = listAiCalls(app, { projectId: project.id, feature: 'automation' }, { page: 1, pageSize: 50 }).calls
    assert.ok(logged.some((c) => c.status === 'refused' && c.errorCode === 'ai_disabled' && c.principal.kind === 'automation'))
    const ok = logged.filter((c) => c.status === 'ok' && c.automationRunId === r.id)
    assert.equal(ok.length, 3, 'classify, extract and the action, each logged with the run id')
  } finally { agents(app).setProvider(null) }
  const none = install({ trigger: { type: 'manual' }, steps: [{ id: 'cls', type: 'ai.classify', with: { input: 'x', labels: ['a', 'b'] } }] })
  const r = await svc.run(actx(ownerA), none.id, {})
  assert.equal(r.error?.code, 'llm_not_configured')
  app.admin.updateProject(project.id, { settings: { ai: defaultAiSettings() } })
})

test('http.request, webhook.send and email.send; secrets are revealed only in requests and never stored', async () => {
  const srv = await server((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ echo: req.headers.authorization, path: req.url })) })
  assert.throws(() => svc.putSecret(actx(editorA), 'API_TOKEN', 'x'), (e: any) => e.status === 403)
  assert.throws(() => svc.putSecret(actx(ownerA), 'bad name', 'x'), (e: any) => e.code === 'invalid_secret_name')
  svc.putSecret(actx(ownerA), 'API_TOKEN', 'Bearer super-secret-value-123', ['127.0.0.1']) // TES-450: hosts
  svc.putSecret(actx(ownerA), 'HOOK_SECRET', 'whsec-0123456789', ['127.0.0.1'])
  svc.putSecret(actx(ownerA), 'HOOK_URL', `${srv.url}/hook`)
  const listed = svc.listSecrets(actx(ownerA))
  assert.deepEqual(listed.map((s) => s.name), ['API_TOKEN', 'HOOK_SECRET', 'HOOK_URL'])
  assert.ok(!JSON.stringify(listed).includes('super-secret'))
  const a = install({ trigger: { type: 'manual' }, steps: [
    { id: 'call', type: 'http.request', with: { method: 'POST', url: `${srv.url}/api`, query: { q: 'x' }, headers: { authorization: { secret: 'API_TOKEN' } }, json: { hello: 'world' } } },
    { id: 'hook', type: 'webhook.send', with: { url: { secret: 'HOOK_URL' }, secret: { secret: 'HOOK_SECRET' }, payload: { id: 'p1' } } },
    { id: 'mail', type: 'email.send', with: { to: ['sales@site.test'], subject: { expr: '"Lead " + $run.id' }, text: 'First paragraph.\n\nSecond.', button: { label: 'Open', url: 'https://cms.test/x' } } },
  ] })
  const r = await svc.run(actx(ownerA), a.id, {})
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error))
  const api = srv.seen.find((x) => x.url?.startsWith('/api'))!
  assert.equal(api.headers.authorization, 'Bearer super-secret-value-123')
  assert.equal(api.url, '/api?q=x')
  assert.equal(api.body, '{"hello":"world"}')
  assert.match(String(api.headers['idempotency-key']), new RegExp(`^${r.id}:call:1$`))
  const hook = srv.seen.find((x) => x.url === '/hook')!
  const [t, sig] = String(hook.headers['separe-signature']).split(',').map((p) => p.split('=')[1])
  assert.equal(sig, createHmac('sha256', 'whsec-0123456789').update(`${t}.${hook.body}`).digest('hex'))
  assert.equal(hook.headers['separe-automation-id'], a.id)
  assert.equal(mail.sent.at(-1)?.to, 'sales@site.test')
  assert.match(mail.sent.at(-1)!.text, /Second\./)
  // The run record: the secret is "[secret:NAME]" in inputs, the echoed value is scrubbed from the output.
  const json = JSON.stringify(fullRun(r.id))
  assert.ok(!json.includes('super-secret-value-123') && !json.includes('whsec-0123456789'), json)
  assert.equal((r.steps[0].input as any).headers.authorization, '[secret:API_TOKEN]')
  assert.equal((r.steps[0].output as any).body.echo, '[secret:API_TOKEN]')
  const rows = (app.admin.db as any).prepare('SELECT input, output, error FROM automation_steps WHERE run_id = ?').all(r.id)
  assert.ok(!JSON.stringify(rows).includes('super-secret'))
  // Secrets cannot flow into content or mail.
  // WS-M: static validation refuses it at save time (the runner's own check stays as a backstop).
  assert.throws(() => install({ trigger: { type: 'manual' }, steps: [{ id: 'mk', type: 'content.create', with: { type: 'log', document: { title: { secret: 'API_TOKEN' } } } }] }),
    (e: any) => e.code === 'invalid_automation' && e.details.some((i: any) => i.code === 'secret_not_allowed' && i.path === 'steps[0].with.document.title'))
  // A missing secret blocks enabling.
  svc.save(actx(ownerA), { id: 'missing-secret', title: 'M', trigger: { type: 'manual' }, steps: [{ id: 'c', type: 'http.request', with: { url: { secret: 'NOPE' } } }] })
  assert.throws(() => svc.enable(actx(ownerA), 'missing-secret'), (e: any) => e.code === 'invalid_automation' && e.details.some((i: any) => i.code === 'secret_missing'))
  svc.deleteSecret(actx(ownerA), 'HOOK_SECRET')
  assert.equal(svc.listSecrets(actx(ownerA)).length, 2)
})

test('secrets HTTP API: write-only values, automations:write, other projects denied', async () => {
  const http = createHttpApp(app)
  const call = async (method: string, path: string, token: string | { cookie: string; csrf: string }, body?: unknown) => {
    const res = await http.request(`http://cms.test${path}`, { method, headers: { ...(typeof token === 'string' ? { authorization: `Bearer ${token}` } : { cookie: `separe_session=${token.cookie}`, 'x-csrf-token': token.csrf }), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
    return { status: res.status, json: await res.json() as any }
  }
  // TES-951: people set secrets, in a Studio session: `admin` and `writer` (automations:write, no admin) are cookies.
  const role = app.identity.store.createRole(project.id, { name: 'Automation writer', permissions: ['content:read', 'automations:write'] })
  const person = app.admin.createUser({ email: 'secret-writer@example.com', name: 'Secret Writer', status: 'active' })
  app.identity.store.setMember(project.id, person.id, 'viewer', role.id)
  const writer = app.admin.createSession(person.id)
  const admin = app.admin.createSession(owner.id)
  const token = app.admin.createToken({ projectId: project.id, label: 'aw', permissions: ['admin'] }).secret
  const reader = app.admin.createToken({ projectId: project.id, label: 'ar', permissions: ['automations:read', 'automations:run'] }).secret
  const other = app.admin.createProject({ name: 'Elsewhere', ownerId: owner.id })
  const foreign = app.admin.createToken({ projectId: other.id, label: 'x', permissions: ['admin'] }).secret
  const base = `/v1/projects/${project.id}/automation-secrets`
  assert.equal((await call('PUT', `${base}/SLACK_URL`, writer, { value: 'https://hooks.slack.test/T0/very-secret-path' })).status, 201)
  assert.equal((await call('PUT', `${base}/SLACK_URL`, writer, { value: 'https://hooks.slack.test/T0/very-secret-path-2' })).status, 200)
  const list = await call('GET', base, writer)
  assert.equal(list.status, 200)
  const s = list.json.secrets.find((x: any) => x.name === 'SLACK_URL')
  assert.equal(s.hint, '…th-2')
  assert.ok(!JSON.stringify(list.json).includes('very-secret'))
  assert.equal((await call('PUT', `${base}/SLACK_URL`, token, { value: 'from-a-token-1234' })).json.error.code, 'studio_only')
  assert.equal((await call('GET', base, reader)).status, 403)
  assert.equal((await call('PUT', `${base}/X`, reader, { value: 'y' })).status, 403)
  assert.ok([403, 404].includes((await call('GET', base, foreign)).status))
  assert.equal((await call('PUT', `${base}/lower`, writer, { value: 'y' })).json.error.code, 'invalid_secret_name')
  assert.equal((await call('DELETE', `${base}/SLACK_URL`, writer)).status, 200)
  assert.equal((await call('DELETE', `${base}/SLACK_URL`, writer)).status, 404)
  // TES-450: hosts with the value (automations:write); hosts alone need project admin.
  assert.equal((await call('PUT', `${base}/ERP_KEY`, writer, { value: 'k-0123456789abcdef', hosts: ['ERP.example.com', '*.example.net'] })).status, 201)
  assert.deepEqual((await call('GET', base, writer)).json.secrets.find((x: any) => x.name === 'ERP_KEY').hosts, ['erp.example.com', '*.example.net'])
  const widen = await call('PUT', `${base}/ERP_KEY`, writer, { hosts: ['attacker.test'] })
  assert.equal(widen.status, 403, 'an editor cannot redirect a secret they cannot read')
  assert.match(widen.json.error.hint, /value/)
  assert.equal((await call('PUT', `${base}/ERP_KEY`, admin, { hosts: ['erp.example.com'] })).status, 200)
  assert.deepEqual((await call('GET', base, writer)).json.secrets.find((x: any) => x.name === 'ERP_KEY').hosts, ['erp.example.com'])
  assert.equal((await call('PUT', `${base}/MISSING`, admin, { hosts: ['a.test'] })).status, 404)
  for (const bad of [['https://a.test'], ['a.test/path'], ['a.test:443'], 'a.test', [''], Array(21).fill('a.test')]) {
    assert.equal((await call('PUT', `${base}/ERP_KEY`, writer, { value: 'k-0123456789abcdef', hosts: bad })).json.error.code, 'invalid_secret_hosts', JSON.stringify(bad))
  }
  assert.equal((await call('DELETE', `${base}/ERP_KEY`, writer)).status, 200)
})

test('TES-450: a secret goes only to its hosts (or its own URL\'s host); validation warns before the run', async () => {
  const srv = await server()
  const port = new URL(srv.url).port
  svc.putSecret(actx(ownerA), 'LOCKED_TOKEN', 'Bearer locked-secret-value-42') // no hosts
  svc.putSecret(actx(ownerA), 'WILD_TOKEN', 'Bearer wild-secret-value-42', ['*.localhost'])
  svc.putSecret(actx(ownerA), 'SELF_URL', `${srv.url}/self`) // a URL value: its own host is allowed
  // Leaving for a host the secret does not allow: the step fails, nothing is sent.
  const leak = install({ trigger: { type: 'manual' }, steps: [{ id: 'c', type: 'http.request', with: { url: `${srv.url}/leak`, headers: { authorization: { secret: 'LOCKED_TOKEN' } } } }] })
  const r = await svc.run(actx(ownerA), leak.id, {})
  assert.equal(r.status, 'failed')
  assert.equal(r.error?.code, 'secret_host_not_allowed', JSON.stringify(r.error))
  assert.match(String((r.error as any)?.hint ?? (r.steps[0] as any).error?.hint ?? r.error?.message), /LOCKED_TOKEN/)
  assert.equal(srv.seen.length, 0, 'nothing was sent')
  assert.ok(!JSON.stringify(fullRun(r.id)).includes('locked-secret-value'))
  // The signing secret of webhook.send too: signatures of chosen payloads would be forgeries.
  const sign = install({ trigger: { type: 'manual' }, steps: [{ id: 'w', type: 'webhook.send', with: { url: `${srv.url}/sig`, secret: { secret: 'LOCKED_TOKEN' }, payload: {} } }] })
  assert.equal((await svc.run(actx(ownerA), sign.id, {})).error?.code, 'secret_host_not_allowed')
  // A wildcard allows subdomains only; the URL secret reaches its own host.
  const wild = install({ trigger: { type: 'manual' }, steps: [{ id: 'c', type: 'http.request', with: { url: `http://api.localhost:${port}/w`, headers: { authorization: { secret: 'WILD_TOKEN' } } } }] })
  const w = await svc.run(actx(ownerA), wild.id, {})
  assert.notEqual(w.error?.code, 'secret_host_not_allowed', JSON.stringify(w.error))
  const self = install({ trigger: { type: 'manual' }, steps: [{ id: 'c', type: 'http.request', with: { url: { secret: 'SELF_URL' } } }] })
  assert.equal((await svc.run(actx(ownerA), self.id, {})).status, 'succeeded')
  assert.ok(srv.seen.some((x) => x.url === '/self'))
  // validate_automation warns about a literal URL the secret does not allow.
  const v = svc.validate(actx(ownerA), { id: 'v1', title: 'V', trigger: { type: 'manual' }, steps: [{ id: 'c', type: 'http.request', with: { url: 'https://evil.test/x', headers: { authorization: { secret: 'WILD_TOKEN' } } } }] } as never)
  const issue = v.issues.find((i) => i.code === 'secret_host_not_allowed')
  assert.ok(issue && issue.level === 'warning' && issue.path === 'steps[0].with', JSON.stringify(v.issues))
  // Once allowed, the same request goes out.
  svc.putSecret(actx(ownerA), 'LOCKED_TOKEN', 'Bearer locked-secret-value-42', ['127.0.0.1'])
  assert.equal((await svc.run(actx(ownerA), leak.id, {})).status, 'succeeded')
  assert.equal(srv.seen.at(-1)!.headers.authorization, 'Bearer locked-secret-value-42')
  for (const n of ['LOCKED_TOKEN', 'WILD_TOKEN', 'SELF_URL']) svc.deleteSecret(actx(ownerA), n)
})

test('http.request: the SSRF guard refuses private addresses unless allowed', async () => {
  const srv = await server()
  const a = install({ trigger: { type: 'manual' }, steps: [{ id: 'c', type: 'http.request', with: { url: `${srv.url}/x` } }] })
  process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '0'
  try {
    const r = await svc.run(actx(ownerA), a.id, {})
    assert.equal(r.status, 'failed')
    assert.match(String(r.error?.code), /blocked|private|forbidden|url/)
    assert.equal(srv.seen.length, 0)
  } finally { process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1' }
})

test('retries with backoff: a new idempotency key per attempt; onError continue and goto', async () => {
  let n = 0
  const srv = await server((_q, res) => { n++; res.statusCode = n < 3 ? 503 : 200; res.end('{}') })
  const engine = svc.engine
  const real = engine.now
  let clock = Date.now()
  engine.now = () => clock
  try {
    const a = install({ trigger: { type: 'manual' }, steps: [{ id: 'c', type: 'http.request', with: { url: srv.url }, retry: { attempts: 3, backoffSeconds: 10 } }] })
    let r = await svc.run(actx(ownerA), a.id, {})
    assert.equal(r.status, 'waiting')
    assert.equal(r.waiting?.reason, 'retry')
    assert.equal(Date.parse(r.waiting!.until!) - clock, 10_000)
    clock += 10_001; await engine.drain()
    r = fullRun(r.id)
    assert.equal(Date.parse(r.waiting!.until!) - clock, 20_000, 'exponential backoff')
    // TES-774: retries are visible: the waiting step says when its next attempt starts, and keeps the earlier ones.
    assert.deepEqual(r.steps[0].retry, { at: r.waiting!.until, next: 3, of: 4 })
    assert.deepEqual(r.steps[0].retries?.map((x) => [x.attempt, x.error?.code]), [[1, 'http_error']])
    clock += 20_001; await engine.drain()
    r = fullRun(r.id)
    assert.equal(r.status, 'succeeded')
    assert.equal(r.steps[0].attempt, 3)
    assert.equal(r.steps[0].retry, undefined)
    assert.deepEqual(r.steps[0].retries?.map((x) => x.attempt), [1, 2], 'the two failed attempts before the one that succeeded')
    assert.deepEqual(srv.seen.map((x) => String(x.headers['idempotency-key']).split(':').pop()), ['1', '2', '3'])
  } finally { engine.now = real }
  // Permanent errors are not retried; onError continue and goto.
  const b = install({ trigger: { type: 'manual' }, settings: { onError: 'continue' }, steps: [
    { id: 'bad', type: 'content.patch', with: { id: 'does-not-exist', set: { title: 'x' } }, retry: { attempts: 3 } },
    { id: 'jump', type: 'fail', with: { message: 'boom' }, onError: 'goto:handler' },
    { id: 'skip', type: 'set', with: { skipped: false } },
    { id: 'handler', type: 'set', with: { handled: { expr: '$vars.error.code' } } },
  ] })
  const rb = await svc.run(actx(ownerA), b.id, {})
  assert.equal(rb.status, 'succeeded')
  assert.deepEqual(rb.steps.map((s) => [s.stepId, s.status]), [['bad', 'failed'], ['jump', 'failed'], ['handler', 'succeeded']])
  assert.equal(rb.steps[0].attempt, 1)
  assert.deepEqual(rb.steps[2].output, { handled: 'automation_failed' })
  // TES-774: the fallback that handled each failure is on the step.
  assert.deepEqual(rb.steps.map((s) => s.fallback ?? null), [{ onError: 'continue' }, { onError: 'goto', to: 'handler' }, null])
  assert.equal(rb.steps[0].retries, undefined, 'a permanent error is not retried')
  // TES-774: a run that ends failed is the activity entry automation.run.failed (the Inbox notifies about it); one
  // that a fallback handled is not.
  const seen: { action: string; targetId?: string | null; details: Record<string, unknown>; outcome?: string }[] = []
  const stop = app.activity.listen((e) => { if (e.action === 'automation.run.failed') seen.push({ action: e.action, targetId: e.target.id, details: e.details ?? {}, outcome: e.outcome }) })
  const failures = () => seen
  await svc.run(actx(ownerA), b.id, {})
  assert.equal(failures().length, 0)
  const c = install({ trigger: { type: 'manual' }, steps: [{ id: 'boom', type: 'fail', with: { message: 'boom' } }] })
  const rc = await svc.run(actx(ownerA), c.id, {})
  assert.equal(rc.status, 'failed')
  const entry = failures().find((e) => e.details.automationId === c.id)
  assert.ok(entry, 'recorded')
  assert.deepEqual({ ...entry!.details, title: undefined, message: undefined }, { automationId: c.id, runId: rc.id, stepId: 'boom', errorCode: 'automation_failed', status: 'failed', title: undefined, message: undefined })
  assert.equal(entry!.outcome, 'failed')
  await svc.dryRun(actx(ownerA), c.id, {})
  assert.equal(failures().filter((e) => e.details.automationId === c.id).length, 1, 'dry runs are not recorded')
  stop()
})

test('step and run timeouts', async () => {
  const srv = await server((_q, res) => { setTimeout(() => { try { res.end('{}') } catch { /* closed */ } }, 1500) })
  const a = install({ trigger: { type: 'manual' }, steps: [{ id: 'slow', type: 'http.request', with: { url: srv.url }, timeoutSeconds: 1 }] })
  const r = await svc.run(actx(ownerA), a.id, {})
  assert.equal(r.status, 'failed')
  assert.equal(r.error?.code, 'step_timeout')
  const b = install({ trigger: { type: 'manual' }, settings: { timeoutSeconds: 1 }, steps: [{ id: 'slow', type: 'http.request', with: { url: srv.url }, timeoutSeconds: 5 }, { id: 'next', type: 'set', with: { x: 1 } }] })
  const rb = await svc.run(actx(ownerA), b.id, {})
  assert.equal(rb.status, 'timed_out')
  assert.equal(rb.steps.length, 1)
})

test('run-as denial: a type-scoped credential cannot write other types; read scopes cannot be carried', async () => {
  const { token } = app.admin.createToken({ projectId: project.id, label: 'posts only', permissions: ['content:read', 'content:write'], types: { read: ['*'], write: ['post'] } })
  const a = install({ trigger: { type: 'manual' }, runAs: { credential: token.id }, steps: [{ id: 'mk', type: 'content.create', with: { type: 'page', document: { title: 'nope' } } }] })
  const r = await svc.run(actx(ownerA), a.id, {})
  assert.equal(r.status, 'failed')
  assert.equal(r.error?.code, 'type_not_allowed')
  // The credential lacks content:publish: enabling a publishing automation with it fails.
  svc.save(actx(ownerA), { id: 'needs-publish', title: 'P', runAs: { credential: token.id }, trigger: { type: 'manual' }, steps: [{ id: 'p', type: 'content.publish', with: { id: 'p1' } }] })
  assert.throws(() => svc.enable(actx(ownerA), 'needs-publish'), (e: any) => e.code === 'run_as_forbidden')
  // A deleted credential fails the run with a hint.
  app.admin.deleteToken(project.id, token.id)
  const gone = await svc.run(actx(ownerA), a.id, {})
  assert.equal(gone.error?.code, 'run_as_missing')
})

test('agents enabling external or destructive automations wait for a person (agent approvals)', async () => {
  const { token, access: agent } = tokenAccess(['automations:write', 'content:read', 'content:write', 'content:publish'])
  const def: AutomationDefinition = { id: uid('agent-auto'), title: 'Agent', trigger: { type: 'manual' }, steps: [{ id: 'd', type: 'content.delete', with: { id: 'x' } }] }
  svc.save(actx(agent), def)
  const pending = svc.enable(actx(agent), def.id)
  assert.equal(pending.enabled, false)
  assert.equal(pending.approval?.state, 'pending')
  assert.equal(svc.enable(actx(agent), def.id).approval?.state, 'pending', 'asking again does not queue a second request')
  const creds = agents(app).credentials
  const req = creds.approvals(project.id, { status: 'pending', credentialId: token.id })[0]
  assert.equal(req.tool, 'set_automation_enabled')
  assert.deepEqual([req.args.id, req.args.version], [def.id, 1])
  assert.ok(creds.decide(req.id, 'approved', owner.id))
  const ok = svc.enable(actx(agent), def.id, { version: 1 }) // the approved call (runApprovedCall → set_automation_enabled)
  assert.equal(ok.enabled, true)
  assert.equal(ok.approval?.state, 'approved')
  const tok = app.admin.tokens(project.id).find((t) => t.id === (ok as any).runAs)!
  assert.deepEqual([...tok.permissions].sort(), ['content:publish', 'content:read'])
  assert.equal(tok.origin?.kind, 'token')
  // A person enables without approval; an agent enabling a content-only automation needs none either.
  const safe = { id: uid('agent-safe'), title: 'Safe', trigger: { type: 'manual' }, steps: [{ id: 's', type: 'set', with: { a: 1 } }] } as AutomationDefinition
  svc.save(actx(agent), safe)
  assert.equal(svc.enable(actx(agent), safe.id).enabled, true)
})

test('dry runs: content writes are simulated, external steps mocked unless performed, full trace returned', async () => {
  const srv = await server()
  const before = mail.sent.length
  const def: AutomationDefinition = { id: 'dry', title: 'Dry', trigger: { type: 'content.changed', types: ['post'], filter: 'document.title != "never"' }, steps: [
    { id: 'mk', type: 'content.create', with: { type: 'log', id: 'dry-log', document: { title: { expr: '$trigger.document.title' } }, publish: true } },
    { id: 'call', type: 'http.request', with: { url: srv.url, method: 'POST', json: { x: 1 } } },
    { id: 'mail', type: 'email.send', with: { to: 'a@site.test', subject: 'x' } },
    { id: 'wait', type: 'delay', with: { duration: 'P1D' } },
    { id: 'after', type: 'set', with: { done: true } },
  ] }
  const r = await svc.dryRun(actx(ownerA), def, { documentId: 'p1' })
  assert.equal(r.dryRun, true)
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error))
  assert.deepEqual(r.steps.map((s) => s.dryRun), ['simulated', 'skipped', 'skipped', 'simulated', 'ran'])
  assert.equal((r.steps[0].output as any).document.title, doc('p1')!.title)
  assert.ok(!doc('dry-log') && !doc('drafts.dry-log'), 'nothing written')
  assert.equal(srv.seen.length, 0)
  assert.equal(mail.sent.length, before)
  // perform: really send one external step.
  const p = await svc.dryRun(actx(ownerA), def, { documentId: 'p1', perform: ['call'] })
  assert.equal(p.steps[1].dryRun, 'ran')
  assert.equal(srv.seen.length, 1)
  assert.ok(!doc('dry-log'))
  // A sample payload, and a filter that is false.
  const s = await svc.dryRun(actx(ownerA), { ...def, steps: [{ id: 'echo', type: 'set', with: { t: { expr: '$trigger.document.title' } } }] }, { sample: { document: { title: 'Sample' } } })
  assert.deepEqual(s.steps[0].output, { t: 'Sample' })
  const f = await svc.dryRun(actx(ownerA), def, { sample: { document: { title: 'never' } } })
  assert.equal(f.status, 'cancelled')
  assert.equal(f.error?.code, 'trigger_filter_false')
  await assert.rejects(svc.dryRun(actx(editorA), def, {}), (e: any) => e.status === 403)
})

test('durability: a restart resumes a delay and a running step (same attempt, same idempotency key)', async () => {
  const srv = await server()
  const a = install({ trigger: { type: 'manual' }, steps: [{ id: 'wait', type: 'delay', with: { duration: 'PT1H' } }, { id: 'mk', type: 'content.create', with: { type: 'log', document: { title: 'after the wait' } } }, { id: 'call', type: 'http.request', with: { url: srv.url } }] })
  const r = await svc.run(actx(ownerA), a.id, {})
  assert.equal(r.status, 'waiting')
  // "Restart": a second process on the same database, two hours later.
  const app2 = new App(cfg())
  apps.push(app2)
  const svc2 = automations(app2)
  svc2.engine.now = () => Date.now() + 2 * 3600_000
  await svc2.engine.drain()
  const done = svc2.getRun({ access: app2.identity.userAccess(project.id, owner)!, project }, r.id)
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error))
  assert.deepEqual(done.steps.map((s) => s.status), ['succeeded', 'succeeded', 'succeeded'])

  // A process dies while a step runs: the lease expires and another process resumes the same attempt.
  const pending: ServerResponse[] = []
  const release = () => { for (const res of pending.splice(0)) { try { res.end('{}') } catch { /* closed */ } } }
  const hang = await server((_q, res) => { pending.push(res) })
  const crash = install({ trigger: { type: 'manual' }, steps: [{ id: 'mk', type: 'content.create', with: { type: 'log', document: { title: 'once' } } }, { id: 'call', type: 'http.request', with: { url: hang.url }, timeoutSeconds: 30 }] })
  const started = svc.run(actx(ownerA), crash.id, {})
  while (hang.seen.length < 1) await new Promise((r) => setTimeout(r, 10))
  const runId = runsOf(crash.id)[0].id
  assert.equal(svc.store.run(runId)!.status, 'running')
  svc2.engine.now = () => Date.now() + 120_000 // the first holder's lease looks expired to the second process
  const resumed = svc2.engine.drain()
  while (hang.seen.length < 2) await new Promise((r) => setTimeout(r, 10))
  assert.equal(hang.seen[0].headers['idempotency-key'], hang.seen[1].headers['idempotency-key'])
  assert.equal(hang.seen[1].headers['idempotency-key'], `${runId}:call:1`)
  release(); await resumed
  await started
  const fin = svc.getRun(actx(ownerA), runId)
  assert.equal(fin.status, 'succeeded')
  assert.equal(fin.steps.find((s) => s.stepId === 'mk')!.attempt, 1)
  assert.equal([...app.store.load(ds).values()].filter((d) => d.title === 'once').length, 1, 'the content step ran once')
  svc2.engine.stop()
})

test('the run lease: two app instances on one database execute each step once', async () => {
  const srv = await server()
  const a = install({ trigger: { type: 'mcp' }, settings: { concurrency: 10 }, steps: [{ id: 'call', type: 'http.request', with: { url: srv.url, json: { run: { expr: '$run.id' } } } }] })
  const app2 = new App(cfg())
  apps.push(app2)
  const svc2 = automations(app2)
  const ids: string[] = []
  for (let i = 0; i < 12; i++) {
    const r = svc.engine.enqueue({ project, automation: svc.store.automation(project.id, a.id)!, def: svc.engine.definition(project.id, a.id, 1)!, version: 1, dataset: ds.name, triggerType: 'mcp', summary: `bulk ${i}`, scope: { type: 'mcp' } })
    ids.push(r!.id)
  }
  await Promise.all([svc.engine.drain(), svc2.engine.drain(), svc.engine.drain(), svc2.engine.drain()])
  for (const id of ids) assert.equal(svc.store.run(id)!.status, 'succeeded')
  const perRun = new Map<string, number>()
  for (const req of srv.seen) { const run = JSON.parse(req.body).run; perRun.set(run, (perRun.get(run) ?? 0) + 1) }
  assert.equal(perRun.size, 12)
  assert.ok([...perRun.values()].every((n) => n === 1), JSON.stringify([...perRun]))
  svc2.engine.stop()
})

test('concurrency per automation and the rate limit', async () => {
  let open: (() => void)[] = []
  const hang = await server((_q, res) => { open.push(() => { try { res.end('{}') } catch { /* closed */ } }) })
  const a = install({ trigger: { type: 'mcp' }, settings: { concurrency: 1 }, steps: [{ id: 'call', type: 'http.request', with: { url: hang.url } }] })
  const row = svc.store.automation(project.id, a.id)!
  const def = svc.engine.definition(project.id, a.id, 1)!
  const r1 = svc.engine.enqueue({ project, automation: row, def, version: 1, dataset: ds.name, triggerType: 'mcp', summary: '1', scope: {} })!
  const r2 = svc.engine.enqueue({ project, automation: row, def, version: 1, dataset: ds.name, triggerType: 'mcp', summary: '2', scope: {} })!
  svc.engine.tick()
  while (hang.seen.length < 1) await new Promise((r) => setTimeout(r, 10))
  svc.engine.tick()
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(hang.seen.length, 1, 'the second run waits for the first')
  assert.deepEqual([svc.store.run(r1.id)!.status, svc.store.run(r2.id)!.status], ['running', 'queued'])
  for (const f of open) f(); open = []
  while (svc.store.run(r2.id)!.status !== 'succeeded') { svc.engine.tick(); for (const f of open) f(); open = []; await new Promise((r) => setTimeout(r, 10)) }
  // Rate limit: runs beyond N per minute are deferred to a later minute, not dropped.
  limits.runsPerMinute = 2
  try {
    const b = install({ trigger: { type: 'mcp' }, steps: [{ id: 's', type: 'set', with: { x: 1 } }] })
    const brow = svc.store.automation(project.id, b.id)!
    const bdef = svc.engine.definition(project.id, b.id, 1)!
    const runs = [1, 2, 3].map((i) => svc.engine.enqueue({ project, automation: brow, def: bdef, version: 1, dataset: ds.name, triggerType: 'mcp', summary: String(i), scope: {} })!)
    assert.ok(Date.parse(runs[2].dueAt!) - Date.parse(runs[0].dueAt!) >= 59_000)
  } finally { limits.runsPerMinute = 60 }
})

test('limits: forEach size, payload size, steps per run', async () => {
  const big = install({ trigger: { type: 'manual' }, steps: [{ id: 'l', type: 'forEach', with: { items: { expr: '*[_type == "post"]' } }, body: ['x'] }, { id: 'x', type: 'set', with: { y: 1 } }] })
  limits.maxForEach = 2
  try { assert.equal((await svc.run(actx(ownerA), big.id, {})).error?.code, 'foreach_too_large') } finally { limits.maxForEach = 1000 }
  const loop = install({ trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'set', with: { n: 1 }, next: 'a' }] })
  limits.maxSteps = 20
  try { assert.equal((await svc.run(actx(ownerA), loop.id, {})).error?.code, 'too_many_steps') } finally { limits.maxSteps = 1000 }
  const out = install({ trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'transform', with: { value: { expr: '*[]' } } }] })
  limits.maxPayload = 1024
  try { assert.equal((await svc.run(actx(ownerA), out.id, {})).error?.code, 'payload_too_large') } finally { limits.maxPayload = 256 * 1024 }
})

test('retry from the failed step after fixing the definition; cancel', async () => {
  const def: AutomationDefinition = { id: 'fixme', title: 'Fix me', trigger: { type: 'manual' }, steps: [
    { id: 'one', type: 'content.create', with: { type: 'log', document: { title: 'retry-one' } } },
    { id: 'two', type: 'fail', with: { message: 'broken' } },
  ] }
  svc.save(actx(ownerA), def); svc.enable(actx(ownerA), def.id)
  const r = await svc.run(actx(ownerA), def.id, {})
  assert.equal(r.error?.stepId, 'two')
  svc.save(actx(ownerA), { ...def, steps: [def.steps[0], { id: 'two', type: 'set', with: { fixed: { expr: '$steps.one.id' } } }] })
  svc.enable(actx(ownerA), def.id)
  await assert.rejects(svc.retry(actx(viewerA), r.id), (e: any) => e.status === 403)
  const again = await svc.retry(actx(editorA), r.id)
  assert.equal(again.status, 'succeeded', JSON.stringify(again.error))
  assert.equal((again.steps.find((s) => s.stepId === 'two')!.output as any).fixed, (r.steps[0].output as any).id, 'earlier outputs are kept')
  assert.equal([...app.store.load(ds).values()].filter((d) => d.title === 'retry-one').length, 1, 'step one did not run again')
  await assert.rejects(svc.retry(actx(ownerA), again.id), (e: any) => e.code === 'run_not_retryable')
  // cancel a waiting run
  const w = install({ trigger: { type: 'manual' }, steps: [{ id: 'w', type: 'delay', with: { minutes: 30 } }] })
  const wr = await svc.run(actx(ownerA), w.id, {})
  assert.equal(svc.cancel(actx(editorA), wr.id).status, 'cancelled')
  assert.throws(() => svc.cancel(actx(ownerA), wr.id), (e: any) => e.code === 'run_finished')
})

test('archived projects: runs do not start, schedules and queued runs are skipped without spinning', async () => {
  const a = install({ trigger: { type: 'mcp' }, steps: [{ id: 's', type: 'set', with: { x: 1 } }] })
  const r = svc.engine.enqueue({ project, automation: svc.store.automation(project.id, a.id)!, def: svc.engine.definition(project.id, a.id, 1)!, version: 1, dataset: ds.name, triggerType: 'mcp', summary: 'q', scope: {} })!
  const sched = install({ trigger: { type: 'schedule', everyMinutes: 1 }, steps: [{ id: 's', type: 'set', with: { x: 1 } }] })
  app.admin.setArchived(project.id, true)
  try {
    const real = svc.engine.now
    svc.engine.now = () => Date.now() + 5 * 60_000
    try {
      svc.engine.tick(); await svc.engine.drain()
      assert.equal(svc.store.run(r.id)!.status, 'queued')
      assert.equal(runsOf(sched.id).length, 0)
      assert.equal(svc.store.dueRuns(new Date(svc.engine.now()).toISOString(), svc.engine.now(), 10).length, 0)
    } finally { svc.engine.now = real }
    await assert.rejects(svc.run(actx(ownerA), a.id, {}), (e: any) => e.code === 'project_archived')
    assert.throws(() => svc.save(actx(ownerA), { id: 'archived', title: 'A', trigger: { type: 'manual' }, steps: [] }), (e: any) => e.code === 'project_archived')
  } finally { app.admin.setArchived(project.id, false) }
  await svc.engine.drain()
  assert.equal(svc.store.run(r.id)!.status, 'succeeded')
  svc.disable(actx(ownerA), sched.id)
})

test('run lists: filters, cursor pagination, retention; delete removes the owned credential', async () => {
  const a = install({ trigger: { type: 'manual' }, settings: { keepRunsDays: 1 }, steps: [{ id: 's', type: 'set', with: { x: 1 } }] }) as any
  for (let i = 0; i < 5; i++) await svc.run(actx(ownerA), a.id, { documentId: 'p1' })
  const page1 = svc.runs(actx(editorA), { automationId: a.id, limit: 2 })
  assert.equal(page1.runs.length, 2)
  const page2 = svc.runs(actx(editorA), { automationId: a.id, limit: 2, cursor: page1.nextCursor })
  assert.notEqual(page2.runs[0].id, page1.runs[0].id)
  assert.equal(svc.runs(actx(ownerA), { documentId: 'p1', status: ['succeeded'] }).runs.filter((r) => r.automationId === a.id).length, 5)
  const auto = svc.get(actx(ownerA), a.id)
  assert.equal(auto.stats?.runs24h, 5)
  assert.equal(auto.lastRun?.status, 'succeeded')
  const real = svc.engine.now
  svc.engine.now = () => Date.now() + 2 * 864e5
  try { assert.ok(svc.engine.prune() >= 5) } finally { svc.engine.now = real }
  assert.equal(runsOf(a.id).length, 0)
  // TES-517 (B14): run logs are pruned while the module is off too (nothing runs, but no payload outlives keepRunsDays).
  for (let i = 0; i < 2; i++) await svc.run(actx(ownerA), a.id, { documentId: 'p1' })
  await svc.engine.drain()
  assert.equal(runsOf(a.id).length, 2)
  setModuleDefaults(MODULES.filter((m) => m !== 'automations'))
  svc.engine.now = () => Date.now() + 3 * 864e5
  try {
    assert.equal(moduleEnabled(app, 'automations'), false)
    svc.engine.tick()
    assert.equal(runsOf(a.id).length, 0)
  } finally { svc.engine.now = real; setModuleDefaults([...MODULES]) }
  svc.remove(actx(ownerA), a.id)
  assert.ok(!app.admin.tokens(project.id).some((t) => t.id === a.runAs))
  assert.throws(() => svc.get(actx(ownerA), a.id), (e: any) => e.status === 404)
})

test('run records: viewer-facing shape', async () => {
  const a = install({ trigger: { type: 'manual' }, steps: [{ id: 's', type: 'set', with: { x: 1 } }] })
  const r: Run = await svc.run(actx(ownerA), a.id, {})
  assert.deepEqual(Object.keys(r).sort(), ['automationId', 'depth', 'dryRun', 'error', 'finishedAt', 'id', 'projectId', 'scope', 'startedAt', 'status', 'steps', 'trigger', 'version', 'waiting'])
  assert.equal(r.steps[0].durationMs !== undefined, true)
  await assert.rejects(Promise.resolve().then(() => svc.getRun(actx(ownerA), 'run_nope')), (e: any) => e.status === 404)
})

test('a step run again by a next loop gets a new idempotency key per pass', async () => {
  const b = install({ trigger: { type: 'manual' }, steps: [
    { id: 'init', type: 'set', with: { n: 0 } },
    { id: 'mk', type: 'content.create', with: { type: 'log', document: { title: { expr: '"loop pass " + string($vars.n)' } } } },
    { id: 'inc', type: 'set', with: { n: { expr: '$vars.n + 1' } } },
    { id: 'again', type: 'filter', with: { condition: { expr: '$vars.n < 3' } } },
    { id: 'jump', type: 'set', with: {}, next: 'mk' },
  ] })
  const r = await svc.run(actx(ownerA), b.id, {})
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error))
  const titles = [...app.store.load(ds).values()].map((d) => d.title).filter((t) => String(t).startsWith('loop pass')).sort()
  assert.deepEqual(titles, ['loop pass 0', 'loop pass 1', 'loop pass 2'])
})

test('a scoped enabler cannot pick a wider run-as credential; dry runs expire after 7 days', async () => {
  const wide = app.admin.createToken({ projectId: project.id, label: 'wide', permissions: ['content:read', 'content:write'] }).token
  const { access: scoped } = tokenAccess(['automations:write', 'content:read', 'content:write'], { types: { read: ['*'], write: ['post'] } })
  const def = { id: uid('wide'), title: 'W', runAs: { credential: wide.id }, trigger: { type: 'manual' }, steps: [{ id: 's', type: 'set', with: { a: 1 } }] } as AutomationDefinition
  svc.save(actx(scoped), def)
  assert.throws(() => svc.enable(actx(scoped), def.id), (e: any) => e.code === 'run_as_scope_wider')
  const dry = await svc.dryRun(actx(ownerA), def, {})
  assert.equal(svc.getRun(actx(ownerA), dry.id).dryRun, true)
  const real = svc.engine.now
  svc.engine.now = () => Date.now() + 8 * 864e5
  try { svc.engine.prune() } finally { svc.engine.now = real }
  assert.throws(() => svc.getRun(actx(ownerA), dry.id), (e: any) => e.status === 404)
})

test('TES-450: the run-as owner removed or demoted pauses the automation; admins are told; an admin resumes it', async () => {
  const person = app.admin.createUser({ email: 'runas@auto.test', name: 'Run As', status: 'active' })
  app.admin.setMember(project.id, person.id, 'admin')
  const personA = app.identity.userAccess(project.id, person)!
  const def = { trigger: { type: 'manual' as const }, steps: [{ id: 'mk', type: 'content.create', with: { type: 'log', document: { title: 'by run-as' } } }] }
  const removed = install({ ...def, title: 'Removed owner' }, personA)
  const demoted = install({ ...def, title: 'Demoted owner' }, personA)
  const kept = install({ ...def, title: 'Owner kept' }, ownerA)
  const ownedToken = (svc.get(actx(ownerA), demoted.id) as { runAs?: string | null }).runAs!
  assert.ok(app.admin.tokens(project.id).some((t) => t.id === ownedToken))
  assert.deepEqual(svc.checkRunAs(project.id), [], 'nothing changes while the person keeps access')

  // Demoted: admin → viewer (no content:write). Checked by the periodic pass (or before a run).
  app.admin.setMember(project.id, person.id, 'viewer')
  assert.deepEqual(svc.checkRunAs(project.id).sort(), [demoted.id, removed.id].sort())
  const d = svc.get(actx(ownerA), demoted.id)
  assert.equal(d.enabled, false)
  assert.equal(d.paused?.code, 'run_as_owner_demoted')
  assert.match(d.paused!.message, /Run As, who enabled it, no longer has content:write/)
  assert.ok(!app.admin.tokens(project.id).some((t) => t.id === ownedToken), 'the owned run-as credential is revoked')
  assert.equal(svc.get(actx(ownerA), kept.id).enabled, true)
  // The alert is open with the reason, and the owner got an email.
  const alert = (svc.get(actx(ownerA), demoted.id) as { alert?: { state: string; error: { code: string } | null } | null }).alert
  assert.equal(alert?.state, 'open')
  assert.equal(alert?.error?.code, 'run_as_owner_demoted')
  const { automationAlerts } = await import('../src/automations/alerts.ts')
  await automationAlerts(app).idle()
  assert.ok(mail.sent.some((m) => m.to === 'owner@auto.test' && /Automation paused: Demoted owner/.test(m.subject)), JSON.stringify(mail.sent.map((m) => m.subject)))

  // A paused automation does not run.
  const before = runsOf(demoted.id).length
  await assert.rejects(svc.run(actx(ownerA), demoted.id, {}), (e: any) => e.status >= 400)
  assert.equal(runsOf(demoted.id).filter((x) => x.status === 'succeeded').length, 0)
  assert.ok(runsOf(demoted.id).length <= before + 1)

  // Resuming needs project admin: a token with automations:write is refused, the owner re-confirms run-as.
  const { token: writer } = app.admin.createToken({ projectId: project.id, label: 'aw', permissions: ['automations:write', 'content:write', 'content:read'] })
  const writerA = resolveAccess({ kind: 'token', token: writer, via: 'api' }, project.id, () => undefined)
  assert.throws(() => svc.enable(actx(writerA), removed.id), (e: any) => e.code === 'automation_paused' && e.status === 403)
  const back = svc.enable(actx(ownerA), removed.id)
  assert.equal(back.enabled, true)
  assert.equal(back.paused, null)
  const r = await svc.run(actx(ownerA), removed.id, {})
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error))

  // The guard before a run catches what the periodic pass has not seen yet (here: removed from the project).
  app.admin.setMember(project.id, person.id, 'admin')
  const late = install({ ...def, title: 'Late' }, app.identity.userAccess(project.id, person)!)
  app.admin.removeMember(project.id, person.id)
  const lr = await svc.run(actx(ownerA), late.id, {})
  assert.equal(lr.status, 'failed')
  assert.equal(lr.error?.code, 'automation_paused')
  assert.equal(svc.get(actx(ownerA), late.id).paused?.code, 'run_as_owner_removed')
})

test('TES-984: a narrower dataset or type scope of the enabler pauses the automation; the same scope does not', async () => {
  const person = app.admin.createUser({ email: 'scope-runas@auto.test', name: 'Scoped Runner', status: 'active' })
  const perms = ['content:read', 'content:write', 'automations:read', 'automations:write'] as const
  const role = (name: string, types: { read: string[] | null; write: string[] | null } | undefined) => app.identity.store.createRole(project.id, { name, permissions: [...perms], ...(types ? { types } : {}) }).id
  const become = (roleId: string) => { app.identity.store.setMember(project.id, person.id, 'viewer', roleId); return app.identity.userAccess(project.id, person)! }
  const def = { trigger: { type: 'manual' as const }, steps: [{ id: 'mk', type: 'content.create', with: { type: 'log', document: { title: 'scoped' } } }] }
  const paused = (id: string) => svc.get(actx(ownerA), id).paused

  // The enabler writes every type, then only posts: the credential made on enable still writes logs.
  const wide = become(role('Every type', undefined))
  const byType = install({ ...def, title: 'Narrowed types' }, wide)
  const runAs = (svc.get(actx(ownerA), byType.id) as { runAs?: string | null }).runAs!
  assert.deepEqual(svc.checkRunAs(project.id), [], 'the same scope: nothing changes')
  become(role('Writes posts', { read: ['*'], write: ['post'] }))
  const r = await svc.run(actx(ownerA), byType.id, {})
  assert.equal(r.status, 'failed', 'the guard before a run catches it')
  assert.equal(r.error?.code, 'automation_paused')
  assert.equal(paused(byType.id)?.code, 'run_as_owner_demoted')
  assert.match(paused(byType.id)!.message, /Scoped Runner, who enabled it, may no longer reach every document type/)
  assert.ok(!app.admin.tokens(project.id).some((t) => t.id === runAs), 'the owned run-as credential is revoked')

  // Enabled within a limited scope: it keeps running, also when the enabler's scope gets wider.
  const logs = become(role('Writes logs', { read: ['*'], write: ['log'] }))
  const limited = install({ ...def, title: 'Limited' }, logs)
  assert.deepEqual(svc.checkRunAs(project.id), [])
  become(role('Every type again', undefined))
  assert.deepEqual(svc.checkRunAs(project.id), [])
  assert.equal(paused(limited.id), null)

  // Datasets: the credential reaches every dataset, the enabler only the trigger's one.
  const byDataset = install({ ...def, title: 'Narrowed datasets' }, app.identity.userAccess(project.id, person)!)
  const only = app.identity.store.createRole(project.id, { name: 'Production only', permissions: [...perms], datasets: ['production'] })
  become(only.id)
  assert.deepEqual(svc.checkRunAs(project.id).sort(), [byDataset.id, limited.id].sort())
  assert.match(paused(byDataset.id)!.message, /may no longer reach every dataset/)
})

test('TES-583: a chosen run-as credential pauses the automation too when its enabler may reach less than it does', async () => {
  const person = app.admin.createUser({ email: 'chosen-runas@auto.test', name: 'Chosen Runner', status: 'active' })
  const perms = ['content:read', 'content:write', 'automations:read', 'automations:write'] as const
  const become = (name: string, input: { types?: { read: string[] | null; write: string[] | null }; datasets?: string[] }) => {
    app.identity.store.setMember(project.id, person.id, 'viewer', app.identity.store.createRole(project.id, { name, permissions: [...perms], ...input }).id)
    return app.identity.userAccess(project.id, person)!
  }
  const { token } = app.admin.createToken({ projectId: project.id, label: 'chosen', permissions: ['content:read', 'content:write'], types: { read: ['*'], write: ['post', 'log'] } })
  const def = { trigger: { type: 'manual' as const }, runAs: { credential: token.id }, steps: [{ id: 'mk', type: 'content.create', with: { type: 'log', document: { title: 'chosen' } } }] }
  const paused = (id: string) => svc.get(actx(ownerA), id).paused

  const byType = install({ ...def, title: 'Chosen, types' }, become('Chosen: every type', {}))
  assert.deepEqual(svc.checkRunAs(project.id), [], 'the enabler reaches what it reaches: nothing changes')
  const narrow = become('Chosen: posts', { types: { read: ['*'], write: ['post'] } })
  const r = await svc.run(actx(ownerA), byType.id, {})
  assert.equal(r.status, 'failed')
  assert.equal(r.error?.code, 'automation_paused')
  assert.equal(paused(byType.id)?.code, 'run_as_owner_demoted')
  assert.match(paused(byType.id)!.message, /Chosen Runner, who enabled it, may no longer reach every document type its run-as credential reaches/)
  assert.ok(app.admin.tokens(project.id).some((t) => t.id === token.id), 'the token is somebody else\'s: it stays')
  // The same rule as on enable.
  assert.throws(() => install({ ...def, title: 'Chosen, again' }, narrow), (e: any) => e.code === 'run_as_scope_wider')

  const byDataset = install({ ...def, title: 'Chosen, datasets' }, become('Chosen: every type again', {}))
  become('Chosen: production', { datasets: ['production'] })
  assert.deepEqual(svc.checkRunAs(project.id), [byDataset.id])
  assert.match(paused(byDataset.id)!.message, /may no longer reach every dataset/)
})

test('TES-583: the reported type scope of an access counts every scope it is held to', () => {
  const at = (types: any, userTypes?: any, extraTypes?: any[]) => reportedTypes({ types, ...(userTypes ? { userTypes } : {}), ...(extraTypes ? { extraTypes } : {}) })
  const all = { read: null, write: null }
  assert.deepEqual(at({ read: ['*'], write: ['post'] }), { read: ['*'], write: ['post'] })
  // A token held to the agent it acts as, a run started by a limited credential: the agent's limits are in extraTypes.
  assert.deepEqual(at(all, undefined, [{ read: ['post'], write: ['post'] }]), { read: ['post'], write: ['post'] })
  assert.deepEqual(at(all, all, [{ read: ['*'], write: ['post', 'log'] }, { read: ['*', 'log'], write: ['log', 'page'] }]), { read: ['*'], write: ['log'] })
  assert.deepEqual(at({ read: ['*', 'log'], write: null }, { read: ['log', 'post'], write: [] }), { read: ['log', 'post'], write: [] })
  assert.deepEqual(at(all, all), all)
})

test('TES-865 (upgrade): a run-as credential made before submissions needed content:private-fields gets it from its enabler', async () => {
  const form = install({ trigger: { type: 'form.submitted', form: 'lead' }, steps: [{ id: 's', type: 'set', with: { a: 1 } }] })
  const tokenId = (svc.get(actx(ownerA), form.id) as { runAs?: string | null }).runAs!
  const tok = () => app.admin.tokens(project.id).find((t) => t.id === tokenId)!
  assert.ok(tok().permissions.includes('content:private-fields'), 'enabling gives it')
  // A credential of an older release: the same without the permission.
  app.admin.setTokenPermissions(project.id, tokenId, tok().permissions.filter((p) => p !== 'content:private-fields'))
  assert.ok(!tok().permissions.includes('content:private-fields'))
  assert.deepEqual(svc.checkRunAs(project.id), [])
  assert.ok(tok().permissions.includes('content:private-fields'), 'the run-as pass gives it back, bounded by the enabler')
  assert.equal(svc.get(actx(ownerA), form.id).enabled, true)
  // An automation that reads no submissions is left alone.
  const plain = install({ trigger: { type: 'manual' }, steps: [{ id: 's', type: 'set', with: { a: 1 } }] })
  const plainTok = (svc.get(actx(ownerA), plain.id) as { runAs?: string | null }).runAs!
  const before = app.admin.tokens(project.id).find((t) => t.id === plainTok)!.permissions
  svc.checkRunAs(project.id)
  assert.deepEqual(app.admin.tokens(project.id).find((t) => t.id === plainTok)!.permissions, before)
})

test('TES-910: an enabler without content:private-fields pauses a form automation (run_as_owner_demoted); an admin enables it again', async () => {
  const person = app.admin.createUser({ email: 'forms-runas@auto.test', name: 'Form Runner', status: 'active' })
  app.admin.setMember(project.id, person.id, 'admin')
  const personA = app.identity.userAccess(project.id, person)!
  // A form trigger (its events reach a run only while the credential reads submissions) and a manual run that waits for one.
  const form = install({ title: 'Form A', trigger: { type: 'form.submitted', form: 'lead' }, steps: [{ id: 's', type: 'set', with: { a: 1 } }] }, personA)
  const wait = install({ title: 'Form wait', trigger: { type: 'manual' }, steps: [{ id: 'w', type: 'waitFor', with: { event: { type: 'form.submitted', form: 'lead' }, timeout: 'P1D' } }] }, personA)
  const runAs = (id: string) => (svc.get(actx(ownerA), id) as { runAs?: string | null }).runAs
  const tok = (id: string) => app.admin.tokens(project.id).find((t) => t.id === runAs(id))
  // Credentials of an older release: the same without the permission.
  const strip = () => { for (const x of [form, wait]) app.admin.setTokenPermissions(project.id, runAs(x.id)!, tok(x.id)!.permissions.filter((p) => p !== 'content:private-fields')) }
  strip()

  // The guard before a run tops the credential up while the enabler holds the permission (before the minute's pass).
  const ok = await svc.run(actx(ownerA), wait.id, {})
  assert.equal(ok.status, 'waiting', JSON.stringify(ok.error))
  assert.ok(tok(wait.id)!.permissions.includes('content:private-fields'))

  // The enabler loses content:private-fields (a custom role without it); the credentials are of the older release again.
  strip()
  const role = app.identity.store.createRole(project.id, { name: 'Automations without submissions', permissions: ['content:read', 'content:write', 'automations:read', 'automations:write'] })
  app.identity.store.setMember(project.id, person.id, 'viewer', role.id)
  const reason = /Form Runner, who enabled it, does not have content:private-fields on production, which reading form submissions needs/
  // Before a run: the run fails as paused (not with form_submissions_forbidden), and the automation is paused.
  const r = await svc.run(actx(ownerA), wait.id, {})
  assert.equal(r.status, 'failed')
  assert.equal(r.error?.code, 'automation_paused')
  assert.equal(svc.get(actx(ownerA), wait.id).paused?.code, 'run_as_owner_demoted')
  // The periodic pass: the form trigger would drop every submission without a word; it is paused with the reason.
  assert.deepEqual(svc.checkRunAs(project.id), [form.id])
  const d = svc.get(actx(ownerA), form.id)
  assert.equal(d.enabled, false)
  assert.equal(d.paused?.code, 'run_as_owner_demoted')
  assert.match(d.paused!.message, reason)
  assert.equal(runAs(form.id), null, 'the owned run-as credential is revoked')
  // The owner is told: an open alert with the reason and an email.
  assert.equal((svc.get(actx(ownerA), form.id) as { alert?: { error: { code: string } | null } | null }).alert?.error?.code, 'run_as_owner_demoted')
  const { automationAlerts } = await import('../src/automations/alerts.ts')
  await automationAlerts(app).idle()
  assert.ok(mail.sent.some((m) => m.to === 'owner@auto.test' && /Automation paused: Form A/.test(m.subject)), JSON.stringify(mail.sent.map((m) => m.subject)))

  // Enabling it again needs a project admin who holds the permission; the new credential carries it and submissions run.
  assert.throws(() => svc.enable(actx(app.identity.userAccess(project.id, person)!), form.id), (e: any) => e.code === 'automation_paused' && e.status === 403)
  const back = svc.enable(actx(ownerA), form.id)
  assert.equal(back.enabled, true)
  assert.equal(back.paused, null)
  assert.ok(tok(form.id)!.permissions.includes('content:private-fields'))
  const before = runsOf(form.id).length
  await submitForm(app, project, ds, 'lead', { fields: { name: 'After', email: 'after@x.test', budget: 1 }, files: [], ip: '127.0.0.1', userAgent: 'test', origin: null, selfOrigin: 'http://cms.test', access: resolveAccess({ kind: 'anonymous' }, project.id, () => undefined) })
  await svc.engine.drain()
  assert.equal(runsOf(form.id).length, before + 1)
  assert.equal(runsOf(form.id)[0].status, 'succeeded', JSON.stringify(runsOf(form.id)[0]))
})

test('TES-910: the scheduler publishes form submissions while who scheduled them reads them; else the release waits for a person', () => {
  const R = releases(app)
  const person = app.admin.createUser({ email: 'sched-forms@auto.test', name: 'Scheduler', status: 'active' })
  app.admin.setMember(project.id, person.id, 'editor')
  const personCtx = () => cctx(app.identity.userAccess(project.id, person)!)
  act([{ actionType: 'sanity.action.document.create', publishedId: 'lead-s1', attributes: { _type: 'lead', name: 'Before' } }, { actionType: 'sanity.action.document.publish', publishedId: 'lead-s1' }])
  const at = new Date(Date.now() + 3600e3).toISOString()
  const due = new Date(Date.parse(at) + 1000)
  // A release and a single-document schedule of a submission, by an editor (who reads submissions).
  const rel = R.create(personCtx(), { title: 'Submission fix' })
  R.putVersion(personCtx(), rel.id, 'lead-s1', { document: { _type: 'lead', name: 'Fixed' } } as never)
  R.schedule(personCtx(), rel.id, { publishAt: at })
  let out = R.runDue(due)
  assert.deepEqual(out.releases.find((x) => x.id === rel.id), { id: rel.id, ok: true })
  assert.equal(doc('lead-s1')?.name, 'Fixed')
  act([{ actionType: 'sanity.action.document.edit', publishedId: 'lead-s1', patch: { set: { name: 'Draft' } } }])
  const sch = R.scheduleDocument(personCtx(), { documentId: 'lead-s1', at })
  out = R.runDue(due)
  assert.deepEqual(out.schedules.find((x) => x.id === sch.id), { id: sch.id, ok: true })
  assert.equal(doc('lead-s1')?.name, 'Draft')

  // Who scheduled it loses content:private-fields: the release waits for a person, and nothing is published.
  const rel2 = R.create(personCtx(), { title: 'Submission fix 2' })
  R.putVersion(personCtx(), rel2.id, 'lead-s1', { document: { _type: 'lead', name: 'Later' } } as never)
  R.schedule(personCtx(), rel2.id, { publishAt: at })
  const role = app.identity.store.createRole(project.id, { name: 'Publisher without submissions', permissions: ['content:read', 'content:write', 'content:publish'] })
  app.identity.store.setMember(project.id, person.id, 'viewer', role.id)
  out = R.runDue(due)
  assert.deepEqual(out.releases.find((x) => x.id === rel2.id), { id: rel2.id, ok: false, waiting: true, error: 'planner_not_allowed' })
  const held = R.get(cctx(), rel2.id)
  assert.deepEqual([held.state, held.waiting?.code, held.error], ['scheduled', 'planner_not_allowed', null])
  assert.equal(R.mayPublish(personCtx(), { release: rel2.id })?.code, 'type_not_allowed')
  assert.equal(doc('lead-s1')?.name, 'Draft')
})

const submitLead = (name: string) => submitForm(app, project, ds, 'lead', { fields: { name, email: 'lead@x.test', budget: 1 }, files: [], ip: '127.0.0.1', userAgent: 'test', origin: null, selfOrigin: 'http://cms.test', access: resolveAccess({ kind: 'anonymous' }, project.id, () => undefined) })

test('TES-912: a submission before the first run-as check is not dropped: the check runs at once (top-up, or a pause with the reason)', async () => {
  const person = app.admin.createUser({ email: 'forms-start@auto.test', name: 'Start Runner', status: 'active' })
  app.admin.setMember(project.id, person.id, 'admin')
  const personA = app.identity.userAccess(project.id, person)!
  const form = install({ title: 'Form at start', trigger: { type: 'form.submitted', form: 'lead' }, steps: [{ id: 's', type: 'set', with: { a: 1 } }] }, personA)
  const wait = install({ title: 'Wait at start', trigger: { type: 'manual' }, steps: [{ id: 'w', type: 'waitFor', with: { event: { type: 'form.submitted', form: 'lead' }, timeout: 'P1D' } }] }, personA)
  const runAs = (id: string) => (svc.get(actx(ownerA), id) as { runAs?: string | null }).runAs
  const tok = (id: string) => app.admin.tokens(project.id).find((t) => t.id === runAs(id))
  // Credentials of an older release (the server just started: no periodic run-as check has seen them yet).
  const strip = () => { for (const x of [form, wait]) app.admin.setTokenPermissions(project.id, runAs(x.id)!, tok(x.id)!.permissions.filter((p) => p !== 'content:private-fields')) }
  const w1 = await svc.run(actx(ownerA), wait.id, {})
  assert.equal(w1.status, 'waiting', JSON.stringify(w1.error))
  strip()

  // The enabler holds the permission: the submission tops both credentials up and starts the run, and wakes the wait.
  const before = runsOf(form.id).length
  await submitLead('Right after start')
  await svc.engine.drain()
  assert.equal(runsOf(form.id).length, before + 1, 'the submission is not dropped')
  assert.equal(runsOf(form.id)[0].status, 'succeeded', JSON.stringify(runsOf(form.id)[0]))
  assert.ok(tok(form.id)!.permissions.includes('content:private-fields'))
  assert.ok(tok(wait.id)!.permissions.includes('content:private-fields'))
  assert.equal(fullRun(w1.id).status, 'succeeded', JSON.stringify(fullRun(w1.id).error))

  // The enabler lost the permission too: the submission pauses both with the reason (alert, activity), still before any check.
  const w2 = await svc.run(actx(ownerA), wait.id, {})
  assert.equal(w2.status, 'waiting')
  strip()
  const role = app.identity.store.createRole(project.id, { name: 'Start runner without submissions', permissions: ['content:read', 'content:write', 'automations:read', 'automations:write'] })
  app.identity.store.setMember(project.id, person.id, 'viewer', role.id)
  const count = runsOf(form.id).length
  const pausedIds: string[] = []
  const stop = app.activity.listen((e) => { if (e.action === 'automation.paused') pausedIds.push(String(e.target.id)) })
  await submitLead('After the demotion')
  stop()
  await svc.engine.drain()
  assert.equal(runsOf(form.id).length, count, 'no run without the permission')
  for (const id of [form.id, wait.id]) {
    const d = svc.get(actx(ownerA), id) as Automation & { alert?: { error: { code: string } | null } | null }
    assert.equal(d.enabled, false)
    assert.equal(d.paused?.code, 'run_as_owner_demoted')
    assert.match(d.paused!.message, /Start Runner, who enabled it, does not have content:private-fields on production/)
    assert.equal(d.alert?.error?.code, 'run_as_owner_demoted')
  }
  assert.equal(fullRun(w2.id).status, 'cancelled')
  assert.equal(fullRun(w2.id).error?.code, 'automation_paused')
  assert.deepEqual(pausedIds.sort(), [form.id, wait.id].sort(), 'the pauses are in the activity')
})

test('TES-912: a chosen run-as credential must hold content:private-fields itself: enabling refuses it, losing it later pauses the automation', async () => {
  const { token } = app.admin.createToken({ projectId: project.id, label: 'Chosen form runner', permissions: ['content:read'], types: { read: ['lead'], write: null } })
  const def = { id: uid('chosen'), title: 'Chosen form', runAs: { credential: token.id }, trigger: { type: 'form.submitted', form: 'lead' }, steps: [{ id: 's', type: 'set', with: { a: 1 } }] } as AutomationDefinition
  // Saving says so early (a warning); enabling refuses it with the permission and the dataset.
  const v = svc.validate(actx(ownerA), def)
  assert.ok(v.issues.some((i) => i.code === 'run_as_forbidden' && i.level === 'warning' && i.path === 'runAs.credential'), JSON.stringify(v.issues))
  svc.save(actx(ownerA), def)
  assert.throws(() => svc.enable(actx(ownerA), def.id), (e: any) => e.status === 422 && e.code === 'run_as_forbidden'
    && e.details.required.includes('content:private-fields') && e.details.dataset === 'production' && e.details.credential === token.id && /omit runAs\.credential/.test(e.hint))

  // Granted: it enables, and submissions run as it.
  app.admin.setTokenPermissions(project.id, token.id, ['content:read', 'content:private-fields'])
  assert.equal(svc.enable(actx(ownerA), def.id).enabled, true)
  await submitLead('Chosen 1')
  await svc.engine.drain()
  assert.equal(runsOf(def.id)[0]?.status, 'succeeded', JSON.stringify(runsOf(def.id)[0]))

  // The token loses it later (never topped up): the next submission pauses the automation with its own reason.
  app.admin.setTokenPermissions(project.id, token.id, ['content:read'])
  const count = runsOf(def.id).length
  await submitLead('Chosen 2')
  await svc.engine.drain()
  assert.equal(runsOf(def.id).length, count)
  const d = svc.get(actx(ownerA), def.id) as Automation & { alert?: { error: { code: string } | null } | null }
  assert.equal(d.enabled, false)
  assert.equal(d.paused?.code, 'run_as_credential_lacks_permission')
  assert.match(d.paused!.message, /Chosen form runner.*content:private-fields on production/)
  assert.equal(d.alert?.error?.code, 'run_as_credential_lacks_permission')
  assert.ok(app.admin.tokens(project.id).some((t) => t.id === token.id), 'a chosen credential is never revoked')
  assert.deepEqual(app.admin.tokens(project.id).find((t) => t.id === token.id)!.permissions, ['content:read'], 'nor topped up')

  // The periodic check pauses it the same way.
  app.admin.setTokenPermissions(project.id, token.id, ['content:read', 'content:private-fields'])
  assert.equal(svc.enable(actx(ownerA), def.id).paused, null)
  app.admin.setTokenPermissions(project.id, token.id, ['content:read'])
  assert.deepEqual(svc.checkRunAs(project.id), [def.id])
  assert.equal(svc.get(actx(ownerA), def.id).paused?.code, 'run_as_credential_lacks_permission')

  // Enabling again: refused until the token has it, then it runs.
  assert.throws(() => svc.enable(actx(ownerA), def.id), (e: any) => e.code === 'run_as_forbidden')
  app.admin.setTokenPermissions(project.id, token.id, ['content:read', 'content:private-fields'])
  const back = svc.enable(actx(ownerA), def.id)
  assert.equal(back.enabled, true)
  assert.equal(back.paused, null)
  await submitLead('Chosen 3')
  await svc.engine.drain()
  assert.equal(runsOf(def.id)[0]?.status, 'succeeded')
})
