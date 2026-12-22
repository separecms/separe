// `separe seed --organization <name>`: the demo next to real projects. The Demo site lands in a new organization, the
// demo people cannot sign in, and nothing outside that organization changes: accounts that exist, the instance's
// instructions and modules, other organizations.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { seed } from '../src/cli/seed.ts'
import { DEMO_TEAM } from '../src/cli/seed/people.ts'
import { USE_CASES } from '../src/cli/seed/use-cases/index.ts'
import { hashPassword, verifyPassword } from '../src/auth/password.ts'
import { instructionStore, scopeIdOf } from '../src/ai/instructions/service.ts'
import { SepareError } from '../src/lib/errors.ts'
import { setInstanceModules } from '../src/modules.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import { emailService } from '../src/email/service.ts'
import { demoSource, refreshDemo, type DemoSource } from '../src/cli/seed-refresh.ts'
import { isAssetDoc } from '../src/dataops/core.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { existsSync } from 'node:fs'
import { removeBrandImage, setBrandImage, setBrandName, storedBrand } from '../src/branding/brand.ts' // TES-830
import { DEMO_BRAND } from '../src/cli/seed/brand.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-seed-org-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const realFetch = globalThis.fetch
globalThis.fetch = (async () => { throw new Error('no network in the seed') }) as typeof fetch
after(() => { globalThis.fetch = realFetch })

const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))

test('without an admin the organization mode refuses, with a hint', async () => {
  await assert.rejects(seed(app, { quiet: true, organization: 'Demo' }), (e: unknown) => e instanceof SepareError && e.code === 'conflict' && !!e.hint)
  assert.equal(app.admin.listProjects().length, 0)
})

test('the Demo site in a new organization: existing accounts untouched, demo people cannot sign in, nothing instance-wide', async () => {
  const admin = app.admin.createUser({ email: 'owner@company.test', name: 'Owner', passwordHash: await hashPassword('a-real-password'), isInstanceAdmin: true })
  // A real person who happens to have a demo person's email, and a colleague added by hand.
  const mira = app.admin.createUser({ email: DEMO_TEAM[0].email, name: 'The real Mira', passwordHash: await hashPassword('mira-own-password') })
  const colleague = app.admin.createUser({ email: 'colleague@company.test', name: 'Colleague', passwordHash: await hashPassword('colleague-password') })
  const own = app.admin.createProject({ name: 'Company website', ownerId: admin.id })
  const orgsBefore = app.identity.orgs.list().map((o) => o.id)

  // The areas that notify people are on, as on a server that shows the whole demo.
  setInstanceModules(app, { 'workspace.notes': true, 'workspace.comments': true, 'workspace.discussions': true })
  const seeded = await seed(app, { quiet: true, organization: 'Internal demo' })

  // The seed is quiet: the accounts that existed get nothing of the demo project under the bell or in a digest, while
  // the demo people keep theirs (the showcase), and the email service delivers again after the seed.
  const queued = (userId: string) => ['comment_notifications', 'mention_notifications', 'note_notifications', 'inbox_notifications', 'notification_digest']
    .reduce((n, t) => n + Number((stmt(app.admin.db, `SELECT count(*) AS n FROM ${t} WHERE project_id = ? AND user_id = ?`).get(seeded.project.id, userId) as { n: number }).n), 0)
  for (const u of [admin, mira, colleague]) assert.equal(queued(u.id), 0, u.email)
  assert.ok(app.admin.listUsers().some((u) => u.email.endsWith('@example.com') && u.id !== mira.id && queued(u.id) > 0), 'the demo people have notifications')
  assert.equal(emailService(app).quiet, false)

  const demo = app.project(seeded.project.id)
  const org = app.identity.orgs.get(demo.organizationId)!
  assert.equal(org.name, 'Internal demo')
  assert.ok(!orgsBefore.includes(org.id), 'a new organization')
  assert.notEqual(app.project(own.id).organizationId, org.id)
  assert.deepEqual(app.admin.listProjects().map((p) => p.name).sort(), ['Company website', 'Demo site', ...USE_CASES.map((u) => u.name)].sort(), 'no Acme website')
  // The use-case projects are in the new organization, next to the Demo site.
  assert.deepEqual(seeded.useCases.map((u) => app.project(u.projectId).organizationId), seeded.useCases.map(() => org.id))
  assert.ok(!app.identity.orgs.bySlug('acme'))
  assert.equal(app.identity.orgs.list().length, orgsBefore.length + 1)
  assert.equal(seeded.admin, null)
  // Accounts that existed keep their name and password.
  for (const [u, pw] of [[admin, 'a-real-password'], [mira, 'mira-own-password'], [colleague, 'colleague-password']] as const) {
    const now = app.admin.userByEmail(u.email)!
    assert.equal(now.name, u.name)
    assert.ok(await verifyPassword(pw, now.passwordHash), `${u.email} keeps the password`)
  }
  // A demo person made by this seed has a password nobody knows.
  const leo = app.admin.userByEmail(DEMO_TEAM[1].email)!
  assert.ok(leo.passwordHash)
  assert.equal(await verifyPassword('demo', leo.passwordHash), false)
  // Nothing instance-wide: no instance instruction.
  assert.ok(!instructionStore(app).bySlug('instance', scopeIdOf({ level: 'instance' }), 'plain-language'))
  // The same name again is refused before anything is created, with a hint that names the refresh (TES-724).
  const projects = app.admin.listProjects().length
  await assert.rejects(seed(app, { quiet: true, organization: 'Internal demo' }), (e: unknown) => e instanceof SepareError && e.code === 'conflict' && /--refresh/.test(e.hint ?? ''))
  assert.equal(app.admin.listProjects().length, projects)
})

// ------------------------------------------------------------------ TES-724: --refresh
const PEOPLE_TABLES = ['users', 'user_profiles', 'project_profiles', 'organization_members', 'memberships', 'invitations', 'roles', 'user_totp']
/** Every row of the account and membership tables, as stored. */
const peopleRows = (except: string[] = []) => Object.fromEntries(PEOPLE_TABLES.map((t) => [t, JSON.stringify((stmt(app.admin.db, `SELECT * FROM ${t}`).all() as Record<string, unknown>[])
  .filter((r) => !except.includes(String(r.user_id ?? r.id))).map((r) => JSON.stringify(r)).sort())]))
const notificationRows = () => ['comment_notifications', 'mention_notifications', 'note_notifications', 'inbox_notifications', 'notification_digest']
  .reduce((n, t) => n + Number((stmt(app.admin.db, `SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n), 0)
// The refreshes copy from one run of the seed (a run takes seconds); "a second refresh" below makes its own, as the CLI does.
let source: Promise<DemoSource> | undefined
after(async () => (await source)?.close())
const refresh = async (o: { dryRun?: boolean } = {}) => refreshDemo(app, { organization: 'Internal demo', source: await (source ??= demoSource(app, { organization: 'Internal demo' })), ...o })
/** What `fn` writes to the console. */
async function consoleOf<T>(fn: () => Promise<T>): Promise<{ result: T; lines: string[] }> {
  const lines: string[] = []
  const was = { log: console.log, warn: console.warn, error: console.error }
  console.log = console.warn = console.error = (...a: unknown[]) => { lines.push(a.join(' ')) }
  try { return { result: await fn(), lines } } finally { Object.assign(console, was) }
}
const demoProject = () => app.admin.listProjects().find((p) => p.name === 'Demo site')!
const demoCtx = () => { const project = app.project(demoProject().id); const owner = app.admin.userByEmail('owner@company.test')!; return { project, ds: app.dataset(project), access: resolveAccess({ kind: 'user', user: owner }, project.id, () => 'owner') } }
const raw = () => app.store.load(app.dataset(app.project(demoProject().id)))
const seededTitle = () => (raw().get('hello-world') as { title?: string }).title

test('refresh: a missing organization is 404 with a hint, an empty name 400', async () => {
  await assert.rejects(refreshDemo(app, { organization: 'No such demo' }), (e: unknown) => e instanceof SepareError && e.code === 'not_found' && /--organization/.test(e.hint ?? ''))
  await assert.rejects(refreshDemo(app, { organization: '  ' }), (e: unknown) => e instanceof SepareError && e.code === 'bad_request')
})

test('refresh: content back to the seed, hand-made content kept, every account and membership row byte-identical', async () => {
  const pid = demoProject().id
  const org = app.project(pid).organizationId
  const title = seededTitle()
  // Hand-made changes to people: a colleague added to the Demo site and their role changed, a demo person renamed.
  const hand = app.admin.createUser({ email: 'hand@company.test', name: 'Added by hand', passwordHash: await hashPassword('hand-password') })
  app.identity.store.setMember(pid, hand.id, 'editor', null)
  app.identity.store.setMember(pid, hand.id, 'viewer', null)
  app.identity.orgs.setMember(org, hand.id, 'developer')
  const leo = app.admin.userByEmail(DEMO_TEAM[1].email)!
  app.admin.updateUser(leo.id, { name: 'Leo, renamed by hand' })
  // Hand-made changes to content: a seed post edited and published, one deleted, a page of one's own, a type of one's own.
  const ctx = demoCtx()
  app.content.actions(ctx, [{ actionType: 'edit', id: 'hello-world', patch: { set: { title: 'Edited by hand' } } }, { actionType: 'publish', id: 'hello-world' }])
  app.content.actions(ctx, [{ actionType: 'delete', id: 'type-for-long-articles' }], { force: true })
  const def = app.schemas.get(pid).def
  app.schemas.save(pid, { ...def, types: [...def.types, { name: 'handNote', type: 'document', fields: [{ name: 'title', type: 'string' }] }] }, { author: hand.id, force: true, via: 'system' })
  app.content.actions(ctx, [{ actionType: 'create', type: 'handNote', id: 'my-note', attributes: { title: 'Mine' } }, { actionType: 'publish', id: 'my-note' }])
  assert.equal(seededTitle(), 'Edited by hand')
  assert.ok(!raw().has('type-for-long-articles'))

  const people = peopleRows()
  const notifications = notificationRows()
  const before = JSON.stringify([...raw().values()])

  // The dry run says what would change and changes nothing.
  const dry = await refresh({ dryRun: true })
  assert.equal(dry.dryRun, true)
  assert.equal(dry.project.id, pid)
  assert.deepEqual(dry.accounts, [])
  const prod = dry.datasets.find((d) => d.dataset === 'production')!
  assert.ok(prod.diff.changes.some((c) => c.id === 'hello-world' && c.op === 'changed' && c.fields?.includes('title')), 'the edited post is reset')
  assert.ok(prod.diff.changes.some((c) => c.id === 'type-for-long-articles' && c.op === 'added'), 'the deleted post comes back')
  assert.ok(!prod.diff.changes.some((c) => c.id === 'my-note'), 'the page of one\'s own is not touched')
  assert.ok(prod.kept >= 1 && prod.submissions > 0)
  assert.deepEqual(dry.schema.keptTypes, ['handNote'])
  assert.equal(JSON.stringify([...raw().values()]), before, 'a dry run changes nothing')
  assert.deepEqual(peopleRows(), people)

  const r = await refresh()
  assert.equal(r.dryRun, false)
  assert.ok(r.safetySnapshot)
  // Not one row of accounts, profiles, memberships, roles or invitations changed, and nobody was notified or mailed.
  assert.deepEqual(peopleRows(), people)
  assert.equal(notificationRows(), notifications)
  assert.equal(emailService(app).quiet, false)
  assert.equal(app.admin.userById(leo.id)!.name, 'Leo, renamed by hand')
  // The dashboards of two runs of the seed are the same: nothing to deploy.
  assert.deepEqual([r.dashboard, ...r.useCases.map((u) => u.dashboard)], ['unchanged', ...USE_CASES.map(() => 'unchanged')])
  // The content is the seed's again; what was made by hand stays.
  assert.equal(seededTitle(), title)
  assert.ok(raw().has('type-for-long-articles'))
  assert.equal((raw().get('my-note') as { title?: string }).title, 'Mine')
  assert.ok(app.schemas.get(pid).get('handNote'), 'the type of one\'s own stays')
  // Person fields point at accounts of this server (matched by email), never at the throwaway instance's.
  const users = new Set(app.admin.listUsers().map((u) => u.id))
  const ids = new Set<string>()
  JSON.stringify([...raw().values()], (_k, v) => { if (typeof v === 'string' && /^usr_[a-z0-9]+$/.test(v)) ids.add(v); return v })
  assert.ok(ids.size > 0)
  for (const id of ids) assert.ok(users.has(id), `${id} is an account of this server`)
  // Every file the documents use is there.
  for (const d of raw().values()) if (isAssetDoc(d) && typeof d.path === 'string' && /^(images|files)\//.test(d.path)) assert.ok(existsSync(app.blobs.path(app.blobKey(pid, d.path))), d.path)
  // A second refresh only moves the values the seed dates from its own run (publish times, an embargo, AI stamps).
  const { result: again, lines } = await consoleOf(() => refreshDemo(app, { organization: 'Internal demo', dryRun: true }))
  // TES-928: this server has no email transport and the plugins are on: the throwaway seed reports neither mail nor plugin work.
  assert.deepEqual(lines, [])
  const timed = new Set(['updatedAt', 'publishedAt', 'embargoUntil', 'liveUpdates', 'seo', '_ai'])
  for (const c of again.datasets.find((d) => d.dataset === 'production')!.diff.changes) assert.ok(c.op === 'changed' && c.fields?.length && c.fields.every((f) => timed.has(f)), `${c.op} ${c.id} ${c.fields}`)
})

test('refresh: a demo person with no account gets one the way the first run makes it; the others stay untouched', async () => {
  const pid = demoProject().id
  const ines = DEMO_TEAM.find((p) => p.key === 'ines')!
  app.admin.deleteUser(app.admin.userByEmail(ines.email)!.id)
  const people = peopleRows()
  const dry = await refresh({ dryRun: true })
  assert.deepEqual(dry.accounts, [{ email: ines.email, name: ines.name, role: 'viewer' }])
  assert.ok(!app.admin.userByEmail(ines.email), 'a dry run creates nobody')
  await refresh()
  const made = app.admin.userByEmail(ines.email)!
  assert.equal(made.name, ines.name)
  assert.equal(await verifyPassword('demo', made.passwordHash!), false, 'cannot sign in')
  assert.equal(app.identity.store.members(pid).find((m) => m.id === made.id)?.role, 'viewer')
  assert.deepEqual(peopleRows([made.id]), people, 'every other row as it was')
})

test('TES-830: refresh sets the demo brand where it is missing and keeps what was set by hand', async () => {
  const pid = demoProject().id
  const owner = app.admin.userByEmail('owner@company.test')!
  const actor = { kind: 'user' as const, user: owner }
  const project = () => app.project(pid)
  const org = () => app.identity.orgs.get(project().organizationId)!
  // An organization made before the brand existed: no site mark, no organization logos, no brand name. A logo set by hand.
  removeBrandImage(app, { scope: 'project', project: project() }, 'mark', { actor })
  for (const slot of ['logo', 'logoDark'] as const) removeBrandImage(app, { scope: 'organization', organization: org() }, slot, { actor })
  setBrandName(app, { scope: 'organization', organization: org() }, null)
  await setBrandImage(app, { scope: 'project', project: project() }, 'logo', DEMO_BRAND.organization.logo, { actor })
  const handLogo = storedBrand(project().settings.brand).logo
  assert.ok(handLogo)

  const dry = await refresh({ dryRun: true })
  assert.deepEqual(dry.brand, { project: ['mark'], organization: ['logo', 'logoDark'], name: true })
  assert.ok(!storedBrand(project().settings.brand).mark, 'a dry run sets nothing')

  const r = await refresh()
  assert.deepEqual(r.brand, { project: ['mark'], organization: ['logo', 'logoDark'], name: true })
  assert.ok(storedBrand(project().settings.brand).mark)
  assert.ok(storedBrand(org().settings.brand).logo)
  assert.ok(storedBrand(org().settings.brand).logoDark, 'TES-930: the use-case projects show it in the dark theme')
  assert.equal(storedBrand(org().settings.brand).name, DEMO_BRAND.organization.name)
  assert.deepEqual(storedBrand(project().settings.brand).logo, handLogo, 'the logo set by hand stays')
  // Complete now: the next refresh sets nothing.
  assert.deepEqual((await refresh({ dryRun: true })).brand, { project: [], organization: [], name: false })
})

test('refresh brings the dashboards current: the projects\' dashboards from code again, the organization home while it has no Intro', async () => {
  const pid = demoProject().id
  const oid = app.project(pid).organizationId!
  const first = (settings: { dashboard?: { tabs?: { sections: { widgets: { widget: string }[] }[] }[]; sections?: { widgets: { widget: string }[] }[] } | null }) =>
    (settings.dashboard?.tabs?.[0].sections ?? settings.dashboard?.sections ?? [])[0]?.widgets[0]?.widget
  // A demo seeded before the dashboards had an Intro: the Demo site's and a use case's without it, the home without it.
  const stored = app.project(pid).settings.dashboard as { tabs: { key: string; sections: { key: string }[] }[] }
  app.admin.updateProject(pid, { settings: { dashboard: { ...stored, tabs: stored.tabs.map((t) => ({ ...t, sections: t.sections.filter((s) => s.key !== 'welcome') })) } as never } })
  const company = app.admin.listProjects().find((p) => p.organizationId === oid && p.name === USE_CASES.find((u) => u.key === 'company')!.name)!
  app.admin.updateProject(company.id, { settings: { dashboard: null } as never })
  const org = app.identity.orgs.get(oid)!
  app.identity.orgs.update(oid, { settings: { ...org.settings, dashboard: { sections: [{ key: 'work', widgets: [{ key: 'projects', widget: 'projects', width: 12 }] }] } } })
  assert.notEqual(first(app.project(pid).settings as never), 'intro')

  const r = await refresh()
  assert.deepEqual([r.dashboard, r.organizationDashboard], ['updated', 'updated'])
  assert.equal(first(app.project(pid).settings as never), 'intro')
  assert.equal(first(app.identity.orgs.get(oid)!.settings as never), 'intro')
  assert.equal(r.useCases.find((u) => u.key === 'company')!.dashboard, 'updated')
  for (const u of r.useCases) {
    assert.ok(u.dashboard === 'updated' || u.dashboard === 'unchanged', `${u.name}: ${u.dashboard}`)
    assert.equal(first(app.project(u.project!.id).settings as never), 'intro', u.name)
  }
  // Current now: the next refresh deploys nothing, and the home with its Intro stays as it is.
  const again = await refresh()
  assert.deepEqual([again.dashboard, again.organizationDashboard], ['unchanged', 'kept'])
})

test('TES-779: the instance admin finds the demo pins; refresh adds the missing ones and leaves the admin\'s own and changed pins', async () => {
  const { DEMO_SITE_PINS, demoPinToolOn } = await import('../src/cli/seed/pins.ts')
  const { Pins } = await import('../src/views/pins.ts')
  const admin = app.admin.userByEmail('owner@company.test')!
  const caller = { principal: { kind: 'user' as const, user: admin }, access: (pid: string) => resolveAccess({ kind: 'user', user: admin }, pid, () => 'owner'), need: () => {}, instanceAdmin: () => {} }
  const svc = new Pins(app)
  const pid = demoProject().id
  const scope = `project:${pid}`
  const list = () => svc.list(caller, scope).views.map((v) => ({ target: v.target, label: v.label, position: v.position }))
  // The Demo site's pins of the tools that are on here.
  const on = DEMO_SITE_PINS.filter((t) => demoPinToolOn(app, app.project(pid), t))
  assert.ok(on.length >= 2, on.join())
  assert.deepEqual(list().map((p) => p.target), on.map((t) => `tool:${t}`))
  const kb = app.admin.listProjects().find((p) => p.organizationId === app.project(pid).organizationId && p.name === USE_CASES.find((u) => u.key === 'agent-knowledge')!.name)!
  assert.deepEqual(svc.list(caller, `project:${kb.id}`).views.map((v) => v.target), ['tool:query', 'tool:schema'])

  // The admin unpins the first, renames and moves the second and pins a tool of their own.
  const [first, second] = svc.list(caller, scope).views
  svc.delete(caller, first.id, { scope })
  svc.save(caller, second.id, { label: 'My languages', position: 0 }, { scope })
  svc.save(caller, undefined, { target: 'tool:trash' }, { scope })
  const changed = list()

  const dry = await refresh({ dryRun: true })
  assert.deepEqual(dry.pins, [first.target])
  assert.deepEqual(dry.useCases.find((u) => u.key === 'agent-knowledge')!.pins, [])
  assert.deepEqual(list(), changed, 'a dry run pins nothing')
  const r = await refresh()
  assert.deepEqual(r.pins, [first.target])
  const after = list()
  assert.deepEqual(after.slice(0, changed.length), changed, 'the changed pin and the admin\'s own stay as they are')
  assert.deepEqual(after.map((p) => p.target).sort(), [...new Set([...changed.map((p) => p.target), first.target])].sort(), 'no duplicates')
  assert.equal(after.find((p) => p.target === second.target)!.label, 'My languages')
  // Current now: the next refresh pins nothing.
  assert.deepEqual((await refresh({ dryRun: true })).pins, [])
})

test('TES-925: refresh sets the demo backup policy where the organization has none and never touches one a person set', async () => {
  const { organizationBackups } = await import('../src/backups/organization.ts')
  const svc = organizationBackups(app), org = { id: app.project(demoProject().id).organizationId! }
  assert.equal(svc.view(org.id).enabled, true, 'the first run set it')
  svc.save(org.id, { enabled: false, cron: '0 5 * * *', leftOut: [] }, null)
  const mine = svc.store.policy(org.id)
  assert.equal((await refresh({ dryRun: true })).backupPolicy, 'kept')
  assert.equal((await refresh()).backupPolicy, 'kept')
  assert.deepEqual(svc.store.policy(org.id), mine)
})

test('TES-928: a use-case project the refresh creates keeps its form notifications on this server, and the console stays quiet', async () => {
  const uc = USE_CASES.find((u) => u.key === 'company')!
  const own = app.admin.listProjects().find((p) => p.organizationId === app.project(demoProject().id).organizationId && p.name === uc.name)!
  app.admin.deleteProject(own.id)
  // The throwaway instance was made after this one: what runs per process must still answer for the App it is called for.
  const { result: r, lines } = await consoleOf(async () => { const r = await refresh(); await app.plugins.idle(); return r })
  const made = r.useCases.find((u) => u.key === 'company')!
  assert.equal(made.created, true)
  assert.deepEqual(lines, [])
  const mails = emailService(app).store.listMessages({ projectId: made.project!.id, source: ['form'], limit: 100 })
  assert.ok(mails.length > 0, 'the notifications are in the email log of the project')
  assert.ok(mails.every((m) => m.status === 'suppressed' && m.error?.code === 'email_demo_seed'), JSON.stringify(mails[0]))
})
