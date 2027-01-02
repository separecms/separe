// TES-431: the Demo site is the showcase of everything Separe does. One seed as the CLI runs it
// (Acme Agency included), then at least one item per feature that docs/getting-started/demo/what-the-demo-shows.md
// lists, read back through the services an editor's Studio uses.
import { test, after } from 'node:test'
import { changedFields, withPrevious } from '../src/content/revision-diff.ts' // TES-950
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEMO_ADMIN, DEMO_SUBCATEGORIES, DEMO_SEO_SITES, DEMO_FEEDS, BLOCKS_KIT, CONNECT_AGENT_CTA } from '../src/cli/seed.ts'
import { DEMO_WEBHOOK_SECRET, AI_WRITTEN_POST } from '../src/cli/seed/showcase.ts'
import { DEMO_TEMPLATE_AUTOMATION, DEMO_FALLBACK_AUTOMATION, DEMO_WAITING_AUTOMATION } from '../src/cli/seed/automations-history.ts' // TES-774, TES-845
import { DEMO_TEAM, DEMO_LOGINS, DEMO_INVITES, DEMO_ACME_PEOPLE, DEMO_CLIENT_EDITOR, CLIENT_EDITOR_ROLE, TEAM_POSTS } from '../src/cli/seed/people.ts'
import { can } from '../src/auth/permissions.ts'
import { agents as agentService } from '../src/agent/index.ts'
import { DEMO_CROSS_ORG, DEMO_OAUTH_GRANT, DEMO_PERSONAL_TOKENS } from '../src/cli/seed/connections.ts' // TES-861
import type { Permission } from '../src/store/types.ts'
import { HANDBOOK_PAGES } from '../src/cli/seed/handbook-pages.ts'
import { mentionsOf, syncedBlocksOf, type Json } from '../src/schema/type-editor.ts' // 0.93
import { DEMO_FORMS, DEMO_SUBMISSIONS } from '../src/cli/seed/forms.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { Ctx } from '../src/content/service.ts'
import { releases } from '../src/releases/service.ts'
import { listTasks } from '../src/agent/tasks.ts'
import { inboxList, ASK_KINDS } from '../src/inbox/service.ts' // TES-879
import { outsideTasks } from '../src/agent/approvals.ts' // TES-694
import { automations } from '../src/automations/service.ts'
import { DEMO_BIG_QUOTES, DEMO_THANK_SIGNUPS, DEMO_MISSING_DESCRIPTIONS } from '../src/cli/seed/automation-recipes.ts' // TES-857
import { templates } from '../src/templates/service.ts' // TES-482
import { translation } from '../src/i18n/translation/index.ts'
import { firewall } from '../src/firewall/index.ts'
import { analytics } from '../src/analytics/index.ts' // TES-766, TES-764
import { ANALYTICS_DEFAULTS } from '../src/analytics/settings.ts'
import { AnalyticsStore } from '../src/analytics/sqlite/store.ts' // TES-919
import { generateDemoHistory } from '../src/analytics/demo.ts'
import { mediaReport } from '../src/analytics/media.ts' // TES-983
import { Approx, parsePaging, parseRange } from '../src/analytics/filters.ts'
import { dataops } from '../src/dataops/service.ts'
import { organizationBackups } from '../src/backups/organization.ts' // TES-925
import { withView } from '../src/dataops/snapshot-view.ts' // TES-736
import { activityEvents } from './activity-helpers.ts'
import { organizationBrand, projectBrand } from '../src/branding/brand.ts' // TES-830
import { mediaLibrary, parseListQuery } from '../src/media/library.ts'
import { assetFolders } from '../src/media/folders.ts' // TES-546
import { createHttpApp } from '../src/server/http.ts'
import { CATEGORY_SEO, TOPIC_SEO } from '../src/cli/seed/seo.ts'
import { USE_CASES } from '../src/cli/seed/use-cases/index.ts'
import { calendar } from '../src/calendar/service.ts'
import { comments } from '../src/comments/service.ts'
import { commentsEnabled } from '../src/schema/dates.ts'
import { notes } from '../src/notes/service.ts' // TES-586
import { discussions } from '../src/discussions/service.ts' // TES-585
import { previewLinks } from '../src/preview-links/service.ts' // TES-561
import { DEMO_RESTRICTED, DEMO_LOCKED } from '../src/cli/seed/restricted.ts' // TES-556, TES-852
import { isPrivateDoc, privacyOf } from '../src/content/visibility.ts'
import { notifications } from '../src/notifications/service.ts' // TES-842
import { digests } from '../src/digest/service.ts' // TES-819
import { DEMO_DIGESTS } from '../src/cli/seed/digests.ts'
import { chat } from '../src/chat/service.ts' // TES-833
import { DEMO_CHAT_ACCOUNT } from '../src/cli/seed/chat.ts'
import { secretKeyMaterial } from '../src/lib/secrets.ts'
import { search } from '../src/search/service.ts' // TES-432
import { moduleEnabled } from '../src/modules.ts'
import { mcpServers, serverStop } from '../src/mcp-servers/access.ts' // TES-1012
import { DEMO_MCP_SERVERS } from '../src/cli/seed/mcp-servers.ts'
import { scanIntegrity } from '../src/content/integrity.ts'
import { ViewService } from '../src/views/service.ts' // TES-522
import { Dashboards } from '../src/dashboards/service.ts' // TES-518
import { profiles } from '../src/profiles/service.ts' // TES-569
import { welcomeState } from '../src/setup/welcome.ts' // TES-778
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file
import { demoSince, peopleOf, projectPolicy, requirementFor } from '../src/auth/two-factor-policy.ts' // TES-835, TES-846
import { DEMO_TWO_FACTOR_ROLES } from '../src/cli/seed/two-factor.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-demo-showcase-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const realFetch = globalThis.fetch
globalThis.fetch = (async () => { throw new Error('no network in the seed') }) as typeof fetch
after(() => { globalThis.fetch = realFetch })

const { app, seeded } = await seededDemo({ dataDir: dir, publicUrl: 'http://localhost:4400' })
const pid = seeded.project.id
const owner = app.admin.userByEmail(DEMO_ADMIN.email)!
const project = app.project(pid)
const ctx: Ctx = { project, ds: app.dataset(project), access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner') }
const q = (query: string, perspective: 'raw' | 'published' = 'published') => app.content.query(ctx, query, {}, perspective).result as any
/** TES-879: a person's Updates (the Inbox), as their notices. */
const updatesOf = (access: Ctx['access']) => inboxList(app, access, { tab: 'updates', limit: 200 }).items.flatMap((i) => (i.notification ? [i.notification] : []))

test('the Demo site and the use-case projects in the Demo organization, and Acme Agency to show the organization switcher', () => {
  const names = app.admin.listProjects().map((p) => p.name).sort()
  assert.deepEqual(names, ['Acme website', 'Demo site', ...USE_CASES.map((u) => u.name)].sort())
  assert.ok(!names.some((n) => n.startsWith('Example:')), 'no thin example projects')
  assert.equal(seeded.organizations.acme?.admin.email, 'acme@example.com')
})

test('content model: every field type, the page builder, taxonomies, page trees, a private knowledge base and seven private forms', () => {
  const schema = app.schemas.get(pid)
  for (const t of ['siteSettings', 'page', 'post', 'author', 'category', 'topic', 'country', 'fieldShowcase', 'handbook', 'guide', ...DEMO_FORMS]) assert.ok(schema.get(t), t)
  assert.ok(schema.get('topic')!.taxonomy && schema.get('page')!.tree, 'a taxonomy and a page tree')
  assert.equal(q('count(*[_type == "fieldShowcase"])'), 1)
  assert.ok(q('count(*[_type == "page" && count(sections) > 0])') >= 10, 'pages built from sections')
  // TES-455: any page can be made private from its menu; every seeded page stays public.
  assert.equal(schema.get('page')!.perDocumentVisibility, true)
  assert.equal(q('count(*[_type == "page" && _visibility == "private"])', 'raw'), 0)
  assert.ok(q('count(*[_type == "topic" && defined(parent)])') > 10, 'a hierarchical taxonomy')
  // One public dataset; the handbook (Notion-style, 0.54) and the form submissions are private types in it.
  assert.equal(q('count(*[_type == "handbook"])'), HANDBOOK_PAGES.filter((p) => p.draft?.kind !== 'new').length)
  assert.deepEqual([schema.get('handbook')!.visibility, schema.get('handbook')!.editor?.mode], ['private', 'document'])
  // The article layout: blog posts open on a writing canvas, with panels in the sidebar and below the article.
  const postEditor = schema.get('post')!.editor as { mode?: string; lead?: string; panels?: { name: string; position: string }[] }
  assert.deepEqual([postEditor.mode, postEditor.lead], ['article', 'excerpt'])
  assert.deepEqual(postEditor.panels!.map((x) => `${x.name}:${x.position}`), ['post:sidebar', 'byline:sidebar', 'organize:sidebar', 'listen:below', 'readers:below', 'seo:below'])
  for (const t of DEMO_FORMS) assert.deepEqual([schema.get(t)!.visibility, schema.get(t)!.form?.enabled], ['private', true], t)
  assert.deepEqual(app.admin.datasets(pid).map((d) => d.name).sort(), ['production', 'staging'])
  assert.equal(q(`count(*[_type in ${JSON.stringify(DEMO_FORMS)}])`, 'raw'), DEMO_SUBMISSIONS.length, 'form submissions in Submissions')
  // TES-799: the field filter of the guide's demo walk-through (Newsletter signups › Topics › Events) finds several.
  assert.ok(q('count(*[_type == "newsletter" && "Events" in topics])', 'raw') >= 2, 'newsletter signups for Events')
  // TES-784: the Next.js example has an app route for every contact page the submissions name (/contact, /survey).
  for (const page of new Set(DEMO_SUBMISSIONS.filter((s) => s.type === 'contact' && !s.page.startsWith('/blog/')).map((s) => s.page)))
    assert.ok(existsSync(join(import.meta.dirname, `../examples/next-site/app/[site]/[lang]${page}/page.tsx`)), `the example serves ${page}`)
})

test('TES-566: the event registration form names its event (a reference field the event page fills in), checked on submit', async () => {
  const field = app.schemas.get(pid).get('eventRegistration')!.fields.find((f) => f.name === 'event')!
  assert.deepEqual([field.type, field.to, field.weak], ['reference', [{ type: 'fieldShowcase' }], true])
  const registrations = DEMO_SUBMISSIONS.filter((s) => s.type === 'eventRegistration').length
  assert.ok(registrations > 0)
  assert.equal(q('count(*[_type == "eventRegistration" && event->slug.current == "content-summit-2026"])', 'raw'), registrations, 'every registration follows its reference to the event page')
  const { submitForm } = await import('../src/forms/submit.ts')
  const anon = resolveAccess({ kind: 'anonymous' }, pid, () => undefined)
  const send = (event: string) => submitForm(app, project, ctx.ds, 'eventRegistration', { fields: { event, name: 'Probe', email: 'probe@example.com', ticket: 'Standard', day: '2026-12-03', consent: true },
    files: [], access: anon, ip: '192.0.2.200', userAgent: 'test', origin: null, selfOrigin: 'http://localhost:4400' })
  const post = q('*[_type == "post"][0]._id') as string
  const handbook = q('*[_type == "handbook"][0]._id', 'raw') as string
  assert.ok(post && handbook)
  await assert.rejects(() => send(post), (e: any) => e.status === 422 && e.details[0].code === 'reference_type', 'a post is not an event page')
  await assert.rejects(() => send(handbook), (e: any) => e.status === 422 && e.details[0].code === 'reference_missing', 'a private handbook page answers like a missing one')
})

test('TES-583: Felix changes what is only on the Journal, Greta the excerpt and the SEO fields, Hannah the German texts; the SEO reviewer has a limit too', async () => {
  const role = (name: string) => app.identity.store.roles(pid).find((r) => r.name === name)!
  assert.deepEqual(role('Journal editor').writeScope, { filter: '_sites[0] == "blog" && count(_sites) == 1', fields: null, locales: null })
  assert.deepEqual(role('Search editor').writeScope, { filter: null, fields: ['excerpt', 'seo'], locales: null })
  const project = app.project(pid), ds = app.dataset(project, 'production')
  const infoAs = (email: string, id: string) => app.content.documentInfo({ project, ds, access: app.identity.access({ kind: 'user', user: app.admin.userByEmail(email)! } as never, pid)! }, id).writeScope!
  assert.deepEqual([infoAs('felix@example.com', 'how-we-review-posts').canEdit, infoAs('felix@example.com', 'hello-world').canEdit], [true, false])
  const greta = infoAs('greta@example.com', 'hello-world')
  assert.ok(greta.canEdit && greta.readOnlyFields.includes('title') && !greta.readOnlyFields.includes('excerpt') && !greta.readOnlyFields.includes('seo'))
  // One document per language: the German post is hers, its English source is not. One document for every language: only the German texts.
  assert.deepEqual(role('German translator').writeScope, { filter: null, fields: null, locales: ['de'] })
  const german = q('*[_type == "post" && _lang == "de"][0]{_id, _translationOf}') as { _id: string; _translationOf: string }
  assert.deepEqual([infoAs('hannah@example.com', german._id).canEdit, infoAs('hannah@example.com', german._translationOf).canEdit], [true, false])
  const author = infoAs('hannah@example.com', q('*[_type == "author"][0]._id') as string)
  assert.ok(author.canEdit && !author.readOnlyFields.includes('bio') && author.readOnlyFields.includes('name'))
  assert.deepEqual(author.locales, ['de'])
  const { listAgents } = await import('../src/ai/agents.ts'), { DEMO_AGENT } = await import('../src/cli/seed.ts')
  assert.deepEqual(listAgents(app, pid).find((a) => a.slug === DEMO_AGENT.slug)!.scope.writeScope, { filter: null, fields: ['excerpt', 'seo'], locales: null })
})

test('people: two to four per built-in role and the Translator, two invitations, a disabled account', () => {
  const members = app.identity.store.members(pid)
  for (const p of DEMO_TEAM) assert.ok(members.some((m) => m.email === p.email), p.email)
  const translator = app.identity.store.roles(pid).find((r) => r.name === 'Translator')!
  assert.deepEqual(translator.types.write, ['post', 'page', 'guide'])
  assert.ok(!translator.permissions.includes('content:publish'), 'the translator never publishes')
  // TES-492: counts per role (the instance admin is the first owner).
  const roleOf = (m: { role: string; roleId: string | null; roleName: string | null }) => (m.roleId ? m.roleId === translator.id ? 'translator' : m.roleName ?? m.roleId : m.role)
  const count: Record<string, number> = {}
  for (const m of members) count[roleOf(m)] = (count[roleOf(m)] ?? 0) + 1
  // TES-861: Freya of Acme is the fourth contributor (a person in both organizations).
  assert.deepEqual(count, { owner: 2, admin: 2, developer: 2, editor: 3, contributor: 4, viewer: 2, translator: 2, 'Client editor': 1, 'Journal editor': 1, 'Search editor': 1, 'German translator': 1 })
  const pending = app.identity.store.invitations(pid, 'pending')
  assert.deepEqual(pending.map((i) => [i.email, i.roleId === translator.id ? 'translator' : i.role]).sort(), DEMO_INVITES.map((i) => [i.email, i.role]).sort())
  for (const i of DEMO_INVITES) assert.equal(app.admin.userByEmail(i.email), undefined, `${i.email} has not joined yet`)
  const disabled = DEMO_TEAM.filter((p) => p.disabled)
  assert.equal(disabled.length, 1)
  assert.equal(app.admin.userByEmail(disabled[0].email)?.status, 'disabled')
  for (const p of DEMO_LOGINS) assert.equal(app.admin.userByEmail(p.email)?.status, 'active', p.email)
  // 2026-12-04: names in parts; Rahul is shown by his nickname, Jonas has one, Inês has a middle name.
  for (const p of DEMO_TEAM) assert.ok(app.admin.userByEmail(p.email)?.names?.firstName, `${p.email} has name parts`)
  const rahul = app.admin.userByEmail('rahul@example.com')!
  assert.deepEqual([rahul.name, rahul.names], ['Raj', { firstName: 'Rahul', lastName: 'Mehta', nickname: 'Raj', display: 'nickname' }])
  assert.deepEqual([app.admin.userByEmail('jonas@example.com')!.name, app.admin.userByEmail('jonas@example.com')!.names!.nickname], ['Jonas Weber', 'Jo'])
  assert.equal(app.admin.userByEmail('ines@example.com')!.names!.middleName, 'Maria')
  // The organizations: two administrators, two developers and members in each.
  const orgCount = (id: string) => {
    const c: Record<string, number> = {}
    for (const m of app.identity.orgs.members(id)) c[m.role] = (c[m.role] ?? 0) + 1
    return c
  }
  const demo = orgCount(seeded.organizations.demo!.id)
  assert.deepEqual([demo.administrator, demo.developer], [2, 2])
  assert.ok(demo.member >= 2, `${demo.member} members`)
  assert.deepEqual(orgCount(seeded.organizations.acme!.id), { administrator: 2, developer: 2, member: 2 })
})

test('TES-830: the Demo organization and the Demo site have a brand: the site its own images, the organization\'s name', () => {
  const view = projectBrand(app, app.project(pid))
  for (const slot of ['logo', 'logoDark', 'mark'] as const) assert.ok(view[slot], `the Demo site has a ${slot}`)
  assert.equal(view.name, null)
  assert.equal(view.effective.name, 'Demo')
  assert.equal(view.effective.from.name, 'organization')
  assert.equal(view.effective.from.mark, 'project')
  const org = organizationBrand(app, app.identity.orgs.get(seeded.organizations.demo!.id)!)
  for (const slot of ['logo', 'logoDark', 'mark'] as const) assert.ok(org[slot], `the Demo organization has a ${slot}`)
  // TES-930: a use-case project shows the organization's logos, one for each theme.
  const useCase = projectBrand(app, app.project(seeded.useCases[0].projectId))
  assert.equal(useCase.logoDark, null)
  assert.deepEqual([useCase.effective.logo?.url, useCase.effective.logoDark?.url], [org.logo?.url, org.logoDark?.url])
  assert.notEqual(org.logoDark?.url, org.logo?.url)
  assert.match(view.mark!.icon32 ?? '', /-32\.png$/)
  assert.ok(app.privateBlobs.exists(`private/_brand/${view.mark!.url.split('/').pop()}`))
})

test('organization roles: the Demo organization\'s "Client editor" is offered in the Demo site and used there', async () => {
  // feat/org-roles: an organization role, defined once for the organization (docs/guides/access-control/members.md#organization-custom-roles).
  const oid = seeded.organizations.demo!.id
  const role = app.identity.store.orgRoleByName(oid, CLIENT_EDITOR_ROLE.name)!
  assert.equal(role.source, 'organization')
  assert.ok(!role.permissions.includes('admin'))
  assert.deepEqual(role.types, { read: ['page', 'author', 'category'], write: ['page'] })
  const nora = app.admin.userByEmail(DEMO_CLIENT_EDITOR.email)!
  const m = app.identity.store.members(pid).find((x) => x.id === nora.id)!
  assert.deepEqual([m.roleSource, m.roleName], ['organization', 'Client editor'])
  const access = app.identity.access({ kind: 'user', user: nora }, pid)
  assert.deepEqual(access.customRole, { id: role.id, name: 'Client editor', source: 'organization' })
  assert.ok(can(access, 'content:publish', 'production', 'page'))
  assert.ok(!can(access, 'content:write', 'production', 'post'), 'pages only')
  assert.ok(!can(access, 'admin'))
  // Offered in the Demo site next to the project's own roles; not in Acme's project.
  const http = createHttpApp(app)
  const res = await http.request('http://localhost:4400/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: DEMO_ADMIN.email, password: DEMO_ADMIN.password }) })
  const cookie = res.headers.get('set-cookie')!.split(';')[0]
  const roles = await (await http.request(`http://localhost:4400/v1/projects/${pid}/roles`, { headers: { cookie } })).json() as { organizationRoles: { name: string; source: string; members: number }[] }
  assert.deepEqual(roles.organizationRoles.map((r) => [r.name, r.source, r.members]), [['Client editor', 'organization', 1]])
  const acme = await (await http.request(`http://localhost:4400/v1/projects/${seeded.organizations.acme!.projectId}/roles`, { headers: { cookie } })).json() as { organizationRoles: unknown[] }
  assert.deepEqual(acme.organizationRoles, [])
  assert.equal((await login(DEMO_CLIENT_EDITOR.email)).status, 200)
  async function login(email: string) { return http.request('http://localhost:4400/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: DEMO_ADMIN.password }) }) }
})

test('people: every login signs in with the demo password and gets what its role allows', async () => {
  const http = createHttpApp(app)
  const login = (email: string) => http.request('http://localhost:4400/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: DEMO_ADMIN.password }) })
  const expected: Record<string, { may: Permission[]; not: Permission[] }> = {
    owner: { may: ['admin', 'content:publish', 'schema:write'], not: [] },
    admin: { may: ['admin', 'content:publish', 'schema:write'], not: [] },
    developer: { may: ['schema:write', 'content:publish'], not: ['admin'] },
    editor: { may: ['content:publish', 'automations:run'], not: ['schema:write', 'admin'] },
    contributor: { may: ['content:write'], not: ['content:publish', 'admin'] },
    viewer: { may: ['content:read'], not: ['content:write', 'content:publish'] },
    translator: { may: ['content:write'], not: ['content:publish', 'schema:write', 'admin'] },
  }
  for (const p of DEMO_LOGINS) {
    const res = await login(p.email)
    assert.equal(res.status, 200, `${p.email} signs in: ${await res.text()}`)
    const cookie = res.headers.get('set-cookie')!.split(';')[0]
    const me = await (await http.request('http://localhost:4400/v1/auth/me', { headers: { cookie } })).json() as { projects: { id: string; role: string; customRole?: { name: string } }[] }
    const mine = me.projects.find((x) => x.id === pid)!
    assert.equal(mine.customRole?.name ?? mine.role, p.role === 'translator' ? 'Translator' : p.role, p.email)
    assert.ok(!me.projects.some((x) => x.id === seeded.organizations.acme!.projectId), `${p.email} never sees Acme`)
    const access = app.identity.access({ kind: 'user', user: app.admin.userByEmail(p.email)! }, pid)
    for (const perm of expected[p.role].may) assert.ok(can(access, perm, 'production'), `${p.email} (${p.role}) may ${perm}`)
    for (const perm of expected[p.role].not) assert.ok(!can(access, perm, 'production'), `${p.email} (${p.role}) may not ${perm}`)
    if (p.role === 'translator') assert.ok(!app.content.canRead({ project, ds: ctx.ds, access }, { _id: 'x', _type: 'handbook' } as never), 'translators never read the handbook')
  }
  // The disabled account cannot sign in (the answer does not tell that the account exists).
  for (const p of DEMO_TEAM.filter((x) => x.disabled)) assert.equal((await login(p.email)).status, 401, p.email)
  // Acme's people sign in and see only Acme; its members see only the projects they belong to.
  for (const p of DEMO_ACME_PEOPLE) {
    const res = await login(p.email)
    assert.equal(res.status, 200, p.email)
    const cookie = res.headers.get('set-cookie')!.split(';')[0]
    const me = await (await http.request('http://localhost:4400/v1/auth/me', { headers: { cookie } })).json() as { projects: { id: string; role: string }[]; organizations: { slug: string; role: string | null }[] }
    // TES-861: Freya is in both organizations, a contributor in the Demo site too.
    const both = p.email === DEMO_CROSS_ORG.email
    assert.deepEqual(me.projects.map((x) => x.id).sort(), (both ? [seeded.organizations.acme!.projectId, pid] : [seeded.organizations.acme!.projectId]).sort(), p.email)
    assert.deepEqual(me.organizations.map((o) => [o.slug, o.role]).sort(), (both ? [['acme', p.orgRole], ['demo', 'member']] : [['acme', p.orgRole]]).sort(), p.email)
    assert.equal(me.projects.find((x) => x.id === seeded.organizations.acme!.projectId)!.role, p.orgRole === 'administrator' ? 'admin' : p.projectRole, p.email)
    if (both) assert.equal(me.projects.find((x) => x.id === pid)!.role, DEMO_CROSS_ORG.demoRole)
  }
})

test('TES-778: every demo login gets the welcome and the tour on its first visit', () => {
  for (const email of [DEMO_ADMIN.email, ...DEMO_LOGINS.map((p) => p.email)]) {
    const st = welcomeState(app, app.admin.userByEmail(email)!)
    assert.equal(st.due, true, email)
    assert.equal(st.welcome.status, null, email)
  }
})

test('TES-835: the project requires two-factor authentication of its admins, with 90 days: nobody is locked out', async () => {
  const policy = projectPolicy(app.project(pid))!
  assert.deepEqual(policy.roles, [...DEMO_TWO_FACTOR_ROLES])
  assert.equal(policy.graceDays, 90)
  const admins = DEMO_TEAM.filter((p) => p.role === 'admin').map((p) => p.email)
  assert.ok(admins.length >= 1)
  for (const email of [DEMO_ADMIN.email, ...DEMO_LOGINS.map((p) => p.email)]) {
    const r = requirementFor(app, app.admin.userByEmail(email)!)
    if (admins.includes(email)) { assert.equal(r.state, 'grace', email); assert.equal(r.daysLeft, 90, `${email}: day one of 90 shows 90 (TES-846)`) } else assert.ok(r.state === 'not_required' || r.state === 'on', `${email}: ${r.state}`)
  }
  // TES-846: the demo's policy starts again every 30 days, so its deadline stays 60 to 90 days away however long it runs.
  assert.equal(policy.demo, true)
  const stored = (app.project(pid).settings as unknown as { twoFactor: { since: string } }).twoFactor.since
  for (const days of [0, 29, 30, 45, 89, 90, 400]) {
    const since = Date.parse(demoSince(stored, 90, Date.parse(stored) + days * 86_400_000))
    const left = (since + 90 * 86_400_000 - (Date.parse(stored) + days * 86_400_000)) / 86_400_000
    assert.ok(left > 60 && left <= 90, `${days} days after the seed: ${left} days left`)
  }
  // The compliance view: the admins without it, and the policy in the activity log.
  const view = peopleOf(app, 'project', pid, policy)
  assert.deepEqual(view.people.filter((p) => p.covered).map((p) => p.email).sort(), [...admins].sort())
  assert.equal(activityEvents(app, { projectId: pid, action: 'auth.2fa.policy_updated' }).length, 1)
})

test('people at work: posts by the team, an edit, German drafts by both translators, a review sent back with a comment', () => {
  const posts = q(`*[_id in ${JSON.stringify([TEAM_POSTS.review, TEAM_POSTS.plainWords])}] | order(_id){ _id, "author": author[0].person->name }`) // TES-569: the byline
  assert.deepEqual(posts, [{ _id: TEAM_POSTS.review, author: 'Amara Mensah' }, { _id: TEAM_POSTS.plainWords, author: 'Kenji Watanabe' }])
  const by = (email: string) => app.admin.userByEmail(email)!.id
  const authors = new Set(app.store.history(ctx.ds, TEAM_POSTS.review, 20).map((h) => h.author))
  for (const email of ['amara@example.com', 'kenji@example.com']) assert.ok(authors.has(by(email)), `the history names ${email}`)
  // TES-950: Kenji's edit shows a text, a nested field and a rich text change in the History screen.
  const edit = withPrevious(app.store.history(ctx.ds, TEAM_POSTS.review, 20)).find((h) => h.author === by('kenji@example.com'))!
  assert.deepEqual(changedFields(app.content, ctx, TEAM_POSTS.review, [`${edit.previous}~${edit.rev}`])[0].fields?.sort(), ['body', 'excerpt', 'seo'])
  assert.equal(q(`count(*[_id == "drafts.${TEAM_POSTS.review}--de"])`, 'raw'), 1, 'Anna\'s German draft')
  assert.equal(q(`count(*[_id == "drafts.${TEAM_POSTS.audit}"])`, 'raw'), 1, 'Sofía\'s draft stays a draft')
  const closed = listTasks(app, ctx.access, { status: 'closed' }).tasks.find((t) => t.kind === 'automation_step' && t.document?.id === TEAM_POSTS.audit)
  assert.equal(closed?.status, 'rejected')
  assert.match(String((closed!.details as { comment?: string }).comment), /numbers from the audit/)
  assert.equal(q('count(*[_type == "author"])'), 10)
})

test('releases, a scheduled release and a single-document schedule', () => {
  const list = releases(app).list(ctx) as unknown as { releases?: { state: string; publishAt?: string | null }[] } | { state: string }[]
  const rows = Array.isArray(list) ? list : list.releases ?? []
  assert.ok(rows.some((r) => r.state === 'scheduled'), 'a scheduled release')
  assert.ok(rows.some((r) => r.state === 'active'), 'an open release')
  const live = (rows as { id?: string; title?: string; state: string }[]).find((r) => r.title === 'Clearer excerpts')
  assert.equal(live?.state, 'published', 'a published release')
  assert.deepEqual(releases(app).version(ctx, live!.id!, 'hello-world').diff.map((c) => [c.path, c.after]), [['excerpt', 'Our first post, written in Separe.']])
  // TES-770: the Winter edition carries a summary.
  assert.match((rows as { title?: string; summary?: { text: string } | null }[]).find((r) => r.title === 'Winter edition')?.summary?.text ?? '', /Plan your winter content/)
  const schedules = releases(app).listSchedules(ctx, { documentId: 'questions-before-a-redesign' })
  assert.equal(schedules.length, 1)
  assert.ok(Date.parse(schedules[0].runAt) > Date.now(), 'in the future')
})

test('TES-981, TES-985: Marek left: a post he planned waits for a person, and his member page shows what to hand over', async () => {
  const { DEMO_LEAVING: L } = await import('../src/cli/seed/leaving.ts')
  const { leaves } = await import('../src/identity/handover.ts')
  const waiting = listTasks(app, ctx.access, { status: 'open' }).tasks.filter((t) => t.kind === 'publish_waiting')
  assert.deepEqual(waiting.map((t) => [t.document?.id, t.canDecide]), [[L.waiting, true]])
  const l = leaves(app, ctx.access, app.admin.userByEmail(L.email)!.id)
  assert.deepEqual(l.planned.items.map((x) => x.documentId), [L.planned], 'what waits already is in the Inbox')
  assert.deepEqual(l.documents.items.map((x) => x.id).sort(), [...L.backlog, L.restricted].sort())
  assert.deepEqual(l.access?.items.map((x) => x.id), [L.restricted])
})

test('TES-501: the publishing calendar\'s coming weeks are not empty', () => {
  const cal = calendar(app).list(ctx, { within: 'next_30_days', tz: 'UTC' })
  const kinds = (k: string) => cal.entries.filter((e) => e.kind === k)
  assert.ok(kinds('publish').some((e) => e.documentId === 'questions-before-a-redesign'), 'the scheduled post')
  assert.deepEqual(kinds('release').map((e) => [e.title, e.status]).sort(), [['Clearer excerpts', 'published'], ['Winter edition', 'scheduled'], ['Year in review', 'planned']])
  const planned = kinds('planned')
  for (const id of ['internal-links-that-help', 'editing-in-two-passes', 'archive-pages-worth-visiting']) assert.equal(planned.find((e) => e.documentId === id)?.field, 'plannedFor', id)
  assert.ok(planned.some((e) => e.documentId === 'alt-text-checklist' && e.field === 'publishedAt'), 'a never-published draft with a future published date is planned too')
  assert.ok(cal.emptyDays.length > 5 && cal.planning.some((t) => t.type === 'post' && t.field === 'plannedFor'))
  assert.ok(calendar(app).list(ctx, { within: 'last_30_days', kinds: ['published'] }).entries.length > 5, 'published content by date')
})

test('TES-521: comments are on for every type but the site settings; the Onboarding page has threads and a mention under the bell', () => {
  assert.equal(moduleEnabled(app, 'workspace.comments', pid), true)
  const schema = app.schemas.get(pid)
  for (const t of ['handbook', 'post', 'page']) assert.equal(commentsEnabled(schema.get(t)), true, `${t}: TES-623, on by default`)
  assert.equal(schema.get('siteSettings')!.options?.comments, false, 'TES-623: the site settings opt out')
  assert.equal(commentsEnabled(schema.get('siteSettings')), false)
  const all = comments(app).list(ctx, { documentId: 'handbook-onboarding', status: 'all' }) as { threads: { status: string; anchor: { field?: string; block?: string; text?: string } | null; comments: { mentions: unknown[] }[] }[] }
  assert.deepEqual(all.threads.map((t) => t.status).sort(), ['open', 'open', 'open', 'resolved'])
  const onBody = all.threads.find((t) => t.anchor?.field === 'body' && t.anchor.text)!
  assert.ok(onBody.anchor?.block, 'anchored to a block of the body')
  assert.equal(onBody.comments.length, 2)
  const editor = app.admin.userByEmail(DEMO_TEAM.find((p) => p.role === 'editor')!.email)!
  const mine = updatesOf(app.identity.userAccess(pid, editor)!) // TES-879: the Inbox's Updates
  assert.ok(mine.some((n) => n.reason === 'mention' && n.document?.id === 'handbook-onboarding'), JSON.stringify(mine).slice(0, 300))
  assert.equal(app.email.store.listMessages({ projectId: pid, source: ['notification'], limit: 200 }).filter((m) => String(m.tag ?? '').startsWith('comments.')).length, 0, 'the seed sends no comment email')
})

test('feat/comment-attachments: rich demo threads: a selection, object blocks, a section, files, formatting, reactions, an agent, and waiting for the admin', () => {
  type T = { id: string; status: string; anchor: { field?: string; block?: string; text?: string } | null; comments: { body: string; editedAt: string | null; author: { kind: string }; attachments: { kind: string; name: string }[]; reactions: { emoji: string }[] }[] }
  const threads = (id: string) => (comments(app).list(ctx, { documentId: id, status: 'all' }) as { threads: T[] }).threads
  const raw = app.store.load(app.dataset(project))
  const typeOf = (docId: string, key?: string) => ((raw.get(`drafts.${docId}`) ?? raw.get(docId))?.body as { _key: string; _type: string }[] | undefined)?.find((b) => b._key === key)?._type
  // Accounts and access: the owner's example, a thread on the words "Asking for more", with a screenshot and Markdown.
  const acc = threads('handbook-accounts-and-access')
  const asking = acc.find((t) => t.anchor?.text === 'Asking for more')!
  assert.ok(asking, 'a thread on a text selection')
  assert.deepEqual(asking.comments[0].attachments.map((a) => [a.kind, a.name]), [['image', 'sign-in-screen.png']])
  assert.match(asking.comments[0].body, /\*\*SSO button\*\*/)
  assert.match(asking.comments[0].body, /\[IT requests\]\(https:/)
  assert.match(asking.comments[0].body, /`editors-2026`/)
  assert.match(asking.comments[0].body, /^1\. /m, 'a numbered list')
  const callout = acc.find((t) => typeOf('handbook-accounts-and-access', t.anchor?.block) === 'callout')!
  assert.ok(callout?.comments[0].editedAt, 'an edited comment on the callout')
  // Onboarding: a thread on the table (an object block); reactions.
  assert.ok(threads('handbook-onboarding').some((t) => typeOf('handbook-onboarding', t.anchor?.block) === 'table'))
  assert.ok(threads('handbook-onboarding').some((t) => t.comments[0].reactions.some((r) => r.emoji === '👍')))
  // Style rules: a document-level discussion with a PDF and replies.
  const style = threads('handbook-style-rules')
  assert.ok(style.some((t) => !t.anchor && t.comments.length >= 3 && t.comments[0].attachments[0]?.kind === 'pdf'))
  // Posts: three posts with threads; the Demo agent wrote one, resolved; a PDF on a quoted sentence.
  for (const id of ['hello-world', 'connect-an-agent', 'type-for-long-articles']) assert.ok(threads(id).length > 0, id)
  const byAgent = threads('connect-an-agent')[0]
  assert.deepEqual([byAgent.comments[0].author.kind, byAgent.status, byAgent.anchor?.field], ['token', 'resolved', 'title'])
  assert.equal(threads('type-for-long-articles')[0].comments[0].attachments[0].kind, 'pdf')
  // The home page (page builder): a thread on a section.
  const sections = ((raw.get('drafts.home') ?? raw.get('home'))?.sections as { _key: string }[]).map((s) => s._key)
  assert.ok(threads('home').some((t) => t.anchor?.field === 'sections' && sections.includes(t.anchor.block!)))
  // Waiting for the demo admin (demo@example.com): at least two threads.
  const admin = app.admin.userByEmail('demo@example.com')!
  const actx = { ...ctx, access: app.identity.userAccess(pid, admin)! }
  const waiting = comments(app).list(actx, { awaiting: 'me' }) as { threads: { documentId: string; waiting: { reason: string } }[] }
  assert.ok(waiting.threads.length >= 2, JSON.stringify(waiting).slice(0, 300))
  assert.deepEqual([...new Set(waiting.threads.map((t) => t.waiting.reason))].sort(), ['mention', 'reply'])
})

test('TES-842, TES-847: notifications to channels: the rule "Published posts to the team", on, with a sent delivery; a night digest, off', () => {
  assert.equal(moduleEnabled(app, 'notifications', pid), true, 'the seed turns the module on')
  const svc = notifications(app)
  const owner = { organizationId: null, projectId: pid }
  const channels = svc.channels(owner)
  const inbox = channels.find((c) => c.name === 'Editorial team inbox')!
  assert.equal(inbox.kind, 'email')
  assert.ok(channels.every((c) => !JSON.stringify(c).includes('hooks.example.com/separe-demo')), 'a channel never shows its URL')
  if (secretKeyMaterial()) assert.ok(channels.some((c) => c.name === 'Team chat (sample)'))
  const rule = svc.rules(owner).find((r) => r.name === 'Published posts to the team')!
  assert.deepEqual([rule.enabled, rule.filters.action, rule.filters.docType], [true, ['document.published'], ['post']])
  assert.deepEqual(rule.channels.map((c) => c.id), [inbox.id], 'to the email channel only (example.com: nothing leaves the server)')
  const night = svc.rules(owner).find((r) => r.name === 'Night digest (sample)')!
  assert.equal(night.enabled, false)
  assert.ok(night.quietHours, 'quiet hours')
  const log = svc.deliveries(owner, { ruleId: rule.id, status: ['sent'] })
  assert.ok(log.total >= 1, 'a sent delivery in the log')
  assert.equal(log.deliveries[0].channelId, inbox.id)
  assert.ok(svc.deliveries(owner, {}).deliveries.every((d) => d.channelId === inbox.id), 'nothing to the sample webhook')
})

test('TES-819: digests: "Weekly editorial digest" to the editors with a run in its history; "Daily agent report" for subscribers', async () => {
  assert.equal(moduleEnabled(app, 'notifications', pid), true, 'the seed turns the module on')
  const svc = digests(app)
  const list = svc.list({ level: 'project', projectId: pid, organizationId: null })
  const weekly = list.find((d) => d.name === DEMO_DIGESTS.weekly)!
  assert.deepEqual([weekly.recipients.mode, weekly.schedule.preset, weekly.schedule.weekday], ['assigned', 'weekly', 1])
  assert.ok(weekly.sections.some((s) => s.source === 'recently-edited') && weekly.sections.some((s) => s.source === 'text'))
  const history = svc.history(svc.store.get(weekly.id)!)
  assert.equal(history.total, 1, 'sent once')
  assert.ok(history.runs[0].sent >= 1, JSON.stringify(history.runs[0].deliveries.map((d) => d.status)))
  // TES-819: it also goes to the email channel "Editorial team inbox", as a viewer; the AI summary is off.
  assert.deepEqual([weekly.targets.map((t) => t.name), weekly.audienceRole, weekly.aiSummary.enabled], [['Editorial team inbox'], 'viewer', false])
  const channelRow = history.runs[0].deliveries.find((d) => 'target' in d && d.target)
  assert.equal(channelRow?.status, 'sent', JSON.stringify(history.runs[0].deliveries))
  const agents = list.find((d) => d.name === DEMO_DIGESTS.agents)!
  assert.deepEqual([agents.recipients.mode, agents.schedule.quietWeekdays], ['subscribe', [0, 6]])
  assert.deepEqual(agents.sections.map((s) => s.source), ['ai-runs', 'ai-goals', 'ai-spend', 'activity', 'health'], 'the second batch of sources')
  const mine = svc.mine(owner).digests
  assert.ok(mine.find((d) => d.id === agents.id)?.receives, 'demo@example.com subscribed to the agent report')
  assert.ok(mine.find((d) => d.id === weekly.id)?.receives, 'and gets the weekly digest')
})

test('TES-833: chat channels: a connection per platform in its setup state, and the demo admin\'s sample linked account', () => {
  assert.equal(moduleEnabled(app, 'notifications', pid), true, 'the seed turns the module on')
  const svc = chat(app)
  const list = svc.connections(pid)
  assert.deepEqual(list.map((c) => [c.name, c.platform, c.state, !!c.manifest]), [['Google Chat', 'google_chat', 'setup', false], ['Microsoft Teams', 'teams', 'setup', true], ['Slack', 'slack', 'setup', true]])
  assert.deepEqual(list.slice(1).map((c) => c.missing), [['clientSecret'], ['signingSecret', 'botToken']], 'no credentials: nothing reaches a platform')
  assert.equal((list[2].manifest as any).display_information.name, 'Separe', 'an app may not be called Slack')
  const [conn] = list
  assert.ok(conn, 'a connection')
  assert.deepEqual([conn.name, conn.platform, conn.state, conn.enabled, conn.sharedSpaces], ['Google Chat', 'google_chat', 'setup', true, false])
  assert.deepEqual(conn.missing.sort(), ['projectNumber', 'serviceAccountKey'], 'no credentials: nothing reaches Google')
  assert.equal(conn.eventsUrl, `http://localhost:4400/p/${pid}/v1/chat/${conn.id}/events`)
  const links = svc.links(owner)
  assert.deepEqual(links.map((l) => [l.platform, l.displayName, l.app?.connectionId]), [['google_chat', DEMO_CHAT_ACCOUNT.displayName, conn.id]])
  assert.ok(!/^users\/\d+$/.test(DEMO_CHAT_ACCOUNT.platformUserId), 'a sample id no real Google Chat user has')
})

test('TES-556: a guide page restricted to the admin and Mira; the page below it inherits; other members never see either', () => {
  const as = (email: string): Ctx => ({ ...ctx, access: app.identity.userAccess(pid, app.admin.userByEmail(email)!)! })
  const ids = [DEMO_RESTRICTED.id, DEMO_RESTRICTED.child]
  const read = (c: Ctx) => ids.filter((id) => { const d = app.store.load(c.ds).get(id); return !!d && app.content.canRead(c, d) })
  assert.ok(app.store.load(ctx.ds).has(DEMO_RESTRICTED.id), 'seeded'); assert.ok(app.sharing.rows(ctx.ds).has(DEMO_RESTRICTED.id), 'restricted')
  assert.deepEqual(read(as('mira@example.com')), ids)
  assert.deepEqual(read(as('leo@example.com')), [])
  assert.deepEqual(read(as('ines@example.com')), [])
  assert.deepEqual(read(as(DEMO_ADMIN.email)), ids)
  const info = app.sharing.describe(as('mira@example.com'), DEMO_RESTRICTED.child)
  assert.deepEqual([info.restricted, info.own, info.inheritedFrom, info.level], [true, false, DEMO_RESTRICTED.id, 'edit'])
  // Private, so never on the website.
  const privacy = privacyOf(app.schemas.get(pid))
  for (const id of ids) assert.equal(isPrivateDoc(app.store.load(ctx.ds).get(id)!, privacy), true, id)
})

test('TES-852: the guide page "Publishing" is locked: everyone reads it (the website too), only Mira and the admins edit it', () => {
  const as = (email: string): Ctx => ({ ...ctx, access: app.identity.userAccess(pid, app.admin.userByEmail(email)!)! })
  const raw = app.store.load(ctx.ds)
  for (const id of [DEMO_LOCKED.id, DEMO_LOCKED.child]) {
    assert.ok(app.content.canRead(as(DEMO_LOCKED.reader), raw.get(id)!), `${id}: Leo reads it`)
    assert.equal(isPrivateDoc(raw.get(id)!, privacyOf(app.schemas.get(pid))), false, `${id}: still public`)
  }
  const leo = app.sharing.describe(as(DEMO_LOCKED.reader), DEMO_LOCKED.child)
  assert.deepEqual([leo.locked, leo.restricted, leo.canEdit, leo.inheritedFrom], [true, false, false, DEMO_LOCKED.id])
  const mira = app.sharing.describe(as(DEMO_LOCKED.editor), DEMO_LOCKED.id)
  assert.deepEqual([mira.locked, mira.level, mira.canEdit], [true, 'edit', true])
  assert.deepEqual(app.sharing.describe(as(DEMO_ADMIN.email), DEMO_LOCKED.id).level, 'full')
  assert.throws(() => app.content.actions(as(DEMO_LOCKED.reader), [{ actionType: 'edit', id: DEMO_LOCKED.id, patch: { set: { title: 'x' } } }], { dryRun: true }), (e: any) => e?.code === 'document_locked')
})

test('TES-561: preview links: a draft post, the open release and three files are shared, one link expired and one was revoked', () => {
  const svc = previewLinks(app)
  assert.equal(svc.shareRefusal(project, ctx.access), null, 'the demo shares (Who can share: editors)')
  const links = svc.list(project, ctx.access)
  assert.deepEqual(links.map((l) => l.status).sort(), ['active', 'active', 'active', 'expired', 'revoked'])
  const release = links.find((l) => l.target.kind === 'release')!
  assert.deepEqual([release.target.title, release.status, release.label], ['Services rewrite', 'active', 'Northwind, review of the new Services copy'])
  const post = links.find((l) => l.target.id === 'editing-in-two-passes' && l.status === 'active')!
  assert.deepEqual([post.target.title, post.label, post.createdBy.name !== ''], ['Edit in two passes', 'Jonas, freelance copy editor', true])
  // TES-979: three files, the venue contract among them: private everywhere but behind this link.
  const files = links.find((l) => l.target.kind === 'files')!
  assert.deepEqual([files.target.title, files.files, files.allowDownload, files.label], ['venue-contract-2026.pdf and 2 more', { shared: 3, count: 3, private: 1 }, true, 'Old Market Hall, contract and programme'])
  // They open for someone without an account: the resolver finds a readable target behind each (the page is test/preview-links.test.ts).
  const row = (id: string) => app.admin.db.prepare('SELECT * FROM preview_links WHERE id = ?').get(id) as never
  for (const l of [release, post, files]) assert.ok(svc.linkAccess(row(l.id), project, ctx.ds), `${l.label}: its creator still reads the dataset`)
})

test('TES-585: project discussions: three categories, a pinned announcement, an answered question, a locked thread, files, reactions, unread and waiting for the admin', () => {
  assert.equal(moduleEnabled(app, 'workspace.discussions', pid), true, 'the seed turns the module on')
  const admin = app.admin.userByEmail('demo@example.com')!
  const dctx = { project, access: app.identity.userAccess(pid, admin)! }
  const svc = discussions(app)
  assert.deepEqual(svc.categories(dctx).map((c) => c.name), ['Announcements', 'Questions', 'Ideas'])
  const list = svc.list(dctx, {}) as { discussions: { id: string; title: string; pinned: unknown; locked: unknown; answered: unknown; unread: boolean; replies: number }[]; total: number; counts: Record<string, number> }
  assert.ok(list.total >= 5 && list.total <= 6, String(list.total))
  assert.equal(list.discussions[0].title, 'Welcome to the team discussions', 'the pinned announcement first')
  assert.ok(list.discussions[0].pinned)
  assert.ok(list.discussions.some((d) => d.locked), 'a locked thread')
  assert.ok(list.discussions.filter((d) => d.answered).length >= 2, 'answered questions')
  assert.ok(list.counts.unread >= 2, 'some unread for demo@example.com')
  assert.equal(list.counts.waiting, 1, 'one waits for demo@example.com')
  const naming = svc.get(dctx, list.discussions.find((d) => d.title.startsWith('How should we name image files'))!.id)
  assert.deepEqual(naming.posts[0].attachments.map((a) => a.kind), ['image'])
  assert.ok(naming.posts.some((p) => p.answer && p.number > 0))
  assert.ok(naming.posts.some((p) => p.reactions.length))
  assert.ok(naming.posts.some((p) => p.mentions.length), 'a mention')
  const all = list.discussions.map((d) => svc.get(dctx, d.id))
  assert.ok(all.some((d) => d.posts[0].attachments.some((a) => a.kind === 'pdf')), 'a PDF')
  assert.equal(app.email.store.listMessages({ projectId: pid, source: ['notification'], limit: 200 }).filter((m) => String(m.tag ?? '').startsWith('discussions.')).length, 0, 'the seed sends no discussion email')
})

test('TES-482 (N3): the Buddy system draft mentions the editor and the developer; both find it in their Inbox, no email', () => {
  const raw = app.store.load(app.dataset(project))
  const body = (raw.get('drafts.handbook-buddy-system') as unknown as { body: { children: { _type: string; user?: string }[] }[] }).body
  const people = [DEMO_TEAM.find((p) => p.role === 'editor')!, DEMO_TEAM.find((p) => p.role === 'developer')!].map((p) => app.admin.userByEmail(p.email)!)
  const mentioned = body.flatMap((b) => b.children).filter((c) => c._type === 'mention' && c.user).map((c) => c.user)
  assert.deepEqual(mentioned, people.map((u) => u.id), 'stored as user ids, in the order of the text')
  for (const u of people) {
    const mine = updatesOf(app.identity.userAccess(pid, u)!)
    const n = mine.find((x) => x.reason === 'text_mention' && x.document?.id === 'handbook-buddy-system')
    assert.ok(n, `${u.email}: ${JSON.stringify(mine).slice(0, 300)}`)
    assert.ok(n.mention?.excerpt.includes('@'), 'the excerpt shows the block with names')
    // 0.93: the text is kept from the time of the mention (ids only, names when listed).
    const row = app.admin.db.prepare('SELECT excerpt FROM mention_notifications WHERE user_id = ? AND document_id = ?').get(u.id, 'handbook-buddy-system') as { excerpt: string | null }
    assert.ok(row?.excerpt && !row.excerpt.includes('@'), String(row?.excerpt))
  }
  assert.equal(app.email.store.listMessages({ projectId: pid, source: ['notification'], limit: 200 }).filter((m) => m.tag === 'content.mention').length, 0, 'the seed sends no mention email')
})

test('TES-482 (N4): the Support contacts synced block shows in two handbook pages, resolved with the reader\'s access', () => {
  const ctx = { project, ds: app.dataset(project), access: resolveAccess({ kind: 'user', user: app.admin.userByEmail(DEMO_ADMIN.email)! }, pid, () => 'owner') } as Ctx
  const used = app.content.backlinks(ctx, 'snippet-support-contacts', { kind: 'synced' })
  assert.deepEqual(used.backlinks.map((b) => b.id).sort(), ['handbook-accounts-and-access', 'handbook-first-week'])
  const r = app.content.query(ctx, '*[_id == "handbook-first-week"][0]{ "synced": body[_type == "syncedBlock"]{ "content": @->body } }', {}, 'published').result as { synced: { content: unknown[] }[] }
  assert.ok(Array.isArray(r.synced[0].content) && r.synced[0].content.length > 0, JSON.stringify(r).slice(0, 200))
})

test('German: field level (with SEO per language), document level, a translator\'s draft, the glossary, dictionary strings', () => {
  assert.deepEqual(q('*[_id == "about"][0]{ "title": title.de, "seo": seo.metaTitle.de }'), { title: 'Über uns', seo: 'Über uns: das Webstudio hinter der Separe Demo' })
  assert.deepEqual(q('*[_translationOf == "hello-world" && _lang == "de"][0]{ title, "slug": slug.current }'), { title: 'Hallo Welt', slug: 'hallo-welt' })
  assert.equal(q('count(*[_id == "drafts.type-for-long-articles--de"])', 'raw'), 1, 'the translator\'s draft, not published')
  assert.ok(q('count(*[_id == "type-for-long-articles--de"])', 'raw') === 0)
  const terms = translation(app).store.glossary(pid).map((g) => g.term)
  for (const t of ['Separe', 'page builder']) assert.ok(terms.includes(t), t)
  assert.ok(q('count(*[_type == "guide" && _lang == "de"])') >= 5)
  assert.equal(app.dictionary.entries(pid).find((e) => e.key === 'nav.topics')?.messages.de, 'Themen')
})

test('Tasks: an agent\'s draft and an automation\'s open approval; automations enabled', () => {
  const { tasks } = listTasks(app, ctx.access, { status: 'open' })
  assert.ok(tasks.some((t) => t.kind === 'draft_review' && t.document?.id === 'alt-text-checklist'), 'the Demo agent\'s draft waits for review')
  assert.ok(tasks.some((t) => t.kind === 'automation_step'), 'the review automation waits for an editor')
  const autos = automations(app).list(ctx)
  for (const id of ['email-editors-on-publish', 'review-before-publishing']) assert.ok(autos.find((a) => a.id === id)?.enabled, id)
})

test('TES-774: a stored test run of Ask an editor to review, with why its condition matched', () => {
  const runs = automations(app).runs(ctx, { automationId: 'review-before-publishing', limit: 50 }).runs.filter((r) => r.dryRun)
  assert.equal(runs.length, 1, 'one test run')
  const run = automations(app).getRun(ctx, runs[0].id)
  assert.equal(run.status, 'succeeded', JSON.stringify(run.error))
  assert.equal(run.trigger.documentId, 'alt-text-checklist')
  assert.deepEqual(run.steps.map((s) => [s.stepId, s.dryRun]), [['review', 'simulated'], ['approved', 'ran'], ['publish', 'simulated']])
  const explain = (run.steps[1].output as { explain?: { result: boolean; checks: { values: { value: unknown }[] }[] } }).explain
  assert.equal(explain?.result, true)
  assert.equal(explain?.checks[0].values[0].value, 'approved')
  assert.ok(app.store.load(ctx.ds).get('drafts.alt-text-checklist'), 'the simulated publish left the draft as it was')
})

test('TES-774: an automation from a template with a restored version; a run with a fallback and a failed run', () => {
  if (!moduleEnabled(app, 'automations', pid)) return
  const vs = automations(app).versions(ctx, DEMO_TEMPLATE_AUTOMATION)
  assert.deepEqual(vs.map((v) => [v.version, v.note ?? null]), [[3, 'Restored from version 1'], [2, null], [1, 'From the template “Unpublish after a date”']])
  assert.equal(automations(app).diff(ctx, DEMO_TEMPLATE_AUTOMATION, { from: 2, to: 3 }).summary, '1 step changed; the trigger changed')
  const runs = automations(app).runs(ctx, { automationId: DEMO_FALLBACK_AUTOMATION, limit: 10 }).runs
  assert.deepEqual(runs.map((r) => r.status).sort(), ['failed', 'succeeded', 'succeeded'])
  const handled = automations(app).getRun(ctx, runs.find((r) => r.status === 'succeeded' && !r.trigger.summary.startsWith('retry of'))!.id)
  assert.deepEqual(handled.steps[0].fallback, { onError: 'continue' })
  const failed = runs.find((r) => r.status === 'failed')!
  assert.equal(failed.error?.stepId, 'stop')
  assert.ok(activityEvents(app, { projectId: pid, action: 'automation.run.failed' }).some((e) => e.details?.runId === failed.id), 'Activity has "A run of … failed"')
  // TES-845: version 2 records the missing page; the failed run retried from that step keeps the if's decision.
  const retried = automations(app).getRun(ctx, runs.find((r) => r.trigger.summary.startsWith('retry of'))!.id)
  assert.deepEqual(retried.retryOf, { runId: failed.id, stepId: 'stop' })
  assert.equal(retried.version, 2)
  assert.deepEqual(retried.steps.map((s) => [s.stepId, s.status, !!s.kept]), [['strict', 'succeeded', true], ['stop', 'succeeded', false]])
})

test('TES-857: the no-code automations: rules, placeholders, Notify people, Post to a channel, Wait, Find documents and comments', () => {
  if (!moduleEnabled(app, 'automations', pid)) return
  const autos = automations(app).list(ctx)
  const review = autos.find((a) => a.id === 'review-before-publishing')!
  assert.deepEqual((review.draft.steps[1].with as { condition?: unknown }).condition, { all: [{ field: '$steps.review.decision', op: '==', value: 'approved' }] }, 'conditions are rules')
  const scheduled = autos.find((a) => a.id === DEMO_MISSING_DESCRIPTIONS)!
  assert.equal(scheduled.enabled, false)
  assert.deepEqual(scheduled.draft.steps.map((s) => s.type), ['content.find', 'filter', 'forEach', 'comment.add', 'notify'])
  const dry = automations(app).runs(ctx, { automationId: DEMO_MISSING_DESCRIPTIONS, limit: 5 }).runs.filter((r) => r.dryRun)
  assert.equal(dry.length, 1, 'a test run of the schedule')
  const run = automations(app).getRun(ctx, dry[0].id)
  assert.equal(run.status, 'succeeded', JSON.stringify(run.error))
  const found = run.steps.find((s) => s.stepId === 'find')!.output as { count: number; documents: { _id: string; _type: string; title?: unknown }[] }
  assert.ok(found.count > 0, 'some posts have no meta description')
  // TES-857: the run's page lists the posts it found as links with their titles (whole documents in the output), and
  // the schedule has no "Only start when…" rules (the Studio hides them for schedules).
  assert.ok(found.documents.every((d) => d._type === 'post' && typeof d._id === 'string' && d.title), 'whole documents, with titles')
  assert.equal(scheduled.draft.trigger.type, 'schedule')
  assert.equal((scheduled.draft.trigger as { filter?: unknown }).filter, undefined)
  if (moduleEnabled(app, 'forms', pid)) {
    const big = autos.find((a) => a.id === DEMO_BIG_QUOTES)!
    assert.ok(big.enabled)
    assert.ok(big.draft.steps.some((s) => s.type === 'notify'))
    if (moduleEnabled(app, 'notifications', pid)) assert.ok(big.draft.steps.some((s) => s.type === 'channel.post'), 'posts to the seed channel')
    const test = automations(app).runs(ctx, { automationId: DEMO_BIG_QUOTES, limit: 5 }).runs.find((r) => r.dryRun)!
    const bigRun = automations(app).getRun(ctx, test.id)
    assert.equal((bigRun.steps[0].output as { branch?: string }).branch, 'then')
    assert.equal((bigRun.steps.find((s) => s.stepId === 'notify')!.input as { title?: string }).title, 'Big quote request from Northwind Studio', 'placeholders are filled in')
    const thanks = autos.find((a) => a.id === DEMO_THANK_SIGNUPS)!
    assert.ok(thanks.enabled)
    assert.deepEqual(thanks.draft.steps.map((s) => s.type), ['email.send', 'delay', 'email.send'])
  }
})

test('TES-845: a run waits for a hook that reported another page (a missed event, with the filter\'s checks)', () => {
  if (!moduleEnabled(app, 'automations', pid)) return
  const runs = automations(app).runs(ctx, { automationId: DEMO_WAITING_AUTOMATION, limit: 10 }).runs
  assert.equal(runs.length, 1)
  const run = automations(app).getRun(ctx, runs[0].id)
  assert.equal(run.status, 'waiting')
  assert.equal(run.waiting?.kind, 'event')
  assert.equal(run.waiting?.event?.type, 'incoming')
  assert.equal(run.waiting?.event?.misses?.count, 1)
  assert.equal((run.waiting?.event?.misses?.last?.explain as { result?: boolean } | undefined)?.result, false)
})

test('Approvals outside projects (TES-694): the owner\'s Ops assistant waits to create a project in the Demo organization', () => {
  const oid = app.project(pid).organizationId!
  const owner = app.admin.userByEmail(DEMO_ADMIN.email)!
  const { tasks, open } = outsideTasks(app, { kind: 'person', user: owner }, { organizationId: oid })
  const call = tasks[0].details as { tool: string; args: { name: string } }
  assert.equal(open, 1)
  assert.deepEqual([call.tool, call.args.name, tasks[0].requestedBy?.label, tasks[0].canDecide], ['create_project', 'Spring campaign', 'Claude Code · Ops assistant', true])
  assert.equal(outsideTasks(app, { kind: 'person', user: owner }, { scope: 'instance' }).open, 0, 'nothing waits at the server')
  assert.ok(inboxList(app, ctx.access, { tab: 'needs', limit: 200 }).items.some((x) => x.id === tasks[0].id), 'it is in Needs you of the Demo site')
})

test('AI disclosure (TES-560): posts need a person\'s review; the agent\'s reviewed post is live with its stamp, its draft is not', () => {
  assert.deepEqual((app.schemas.get(pid).get('post') as { ai?: unknown }).ai, { requireHumanReview: true })
  const raw = app.store.load(ctx.ds)
  const live = raw.get(AI_WRITTEN_POST) as { _ai?: Record<string, unknown> } | undefined
  assert.equal(live?._ai?.generated, 'generated')
  assert.equal((live as { slug?: { current?: string } }).slug?.current, 'how-we-label-ai-assisted-writing', 'docs/getting-started/demo/what-the-demo-shows.md names the URL')
  assert.equal(live?._ai?.review, 'mark', 'Mira marked it reviewed, then published it')
  assert.equal((raw.get('drafts.alt-text-checklist') as { _ai?: Record<string, unknown> })._ai?.reviewedAt, undefined, 'the agent\'s draft still waits for a review')
  const info = app.content.documentInfo(ctx, AI_WRITTEN_POST)
  assert.ok(info.ai?.reviewedBy?.name, JSON.stringify(info.ai))
})

test('TES-589: Submission triage, alt text and a signed hook in the demo automations', async () => {
  const autos = automations(app).list(ctx)
  const route = autos.find((a) => a.id === 'route-quote-requests')
  if (moduleEnabled(app, 'forms', pid)) {
    assert.ok(route?.enabled, 'quote requests are routed')
    assert.equal(route!.draft.steps[0].type, 'submission.update')
  }
  const alt = autos.find((a) => a.id === 'alt-text-for-new-images')!
  assert.equal(alt.enabled, false)
  assert.deepEqual([alt.draft.trigger.type, alt.draft.steps[0].type, (alt.draft.steps[0].with as { action?: string }).action], ['asset.uploaded', 'ai.action', 'altText'])
  const signed = autos.find((a) => a.id === 'signed-partner-hook')!
  assert.equal(signed.enabled, false)
  assert.deepEqual((signed.draft.trigger as { signature?: unknown }).signature, { scheme: 'separe' })
  // A dry run of the alt text automation on a demo image: mocked, with a cost estimate.
  const image = [...app.store.load(ctx.ds).values()].find((d) => d._type === 'separe.imageAsset' && !d._id.startsWith('private-'))!
  const dry = await automations(app).dryRun(ctx, 'alt-text-for-new-images', { sample: { assetId: image._id, asset: { mimeType: 'image/jpeg' } } })
  assert.ok(dry.steps[0].output && 'estimate' in (dry.steps[0].output as object), JSON.stringify(dry.steps[0]))
})

test('TES-883: Blog posts is pinned to the top of Content, out of its folder; its table starts with the status', async () => {
  const { DEMO_STRUCTURE } = await import('../src/cli/seed.ts')
  const { DEMO_VIEWS } = await import('../src/cli/seed/views.ts')
  assert.deepEqual(app.project(pid).settings.content, { pinned: ['post'] })
  assert.ok(!DEMO_STRUCTURE.items.some((i) => i.kind === 'type' && i.type === 'post'), 'the pin shows something: the type is in a folder')
  assert.equal((DEMO_VIEWS['all-posts'].columns as string[])[0], 'status')
})

test('TES-826: forms live in Submissions, not in Content; consultation requests can be added by hand', async () => {
  const { DEMO_STRUCTURE } = await import('../src/cli/seed.ts')
  const { DEMO_FORM_TYPES } = await import('../src/cli/seed/forms.ts')
  const listed = JSON.stringify(DEMO_STRUCTURE)
  for (const t of DEMO_FORM_TYPES) assert.ok(!listed.includes(`"type":"${t.name}"`), `${t.name} is not in the Content structure`)
  const forms = app.schemas.get(pid).documentTypes().filter((t) => t.form?.enabled)
  assert.deepEqual(forms.filter((t) => t.form?.studioCreate).map((t) => t.name), ['consultation'])
})

test('website wiring: redirects, the revalidation webhook, firewall rules, a snapshot schedule, llms.txt summaries', () => {
  assert.ok(app.redirects.list(pid, ctx.ds.id).length >= 2)
  const hook = app.admin.hooks(pid).find((h) => h.name === 'Next.js revalidation')!
  assert.equal(hook.url, 'http://localhost:3000/api/revalidate')
  assert.equal(hook.secret, DEMO_WEBHOOK_SECRET)
  const fw = firewall(app).projectSettings(pid)
  assert.equal(fw.mode, 'monitor')
  assert.ok(fw.presets.includes('ai-training') && fw.rules.some((r) => r.id === 'office'))
  // 0.121: the office range is not the test console's default address, so a test of a crawler shows the crawler rule.
  const tried = firewall(app).explain({ userAgent: 'GPTBot/1.1' } as never, pid) as { scopes: { scope: string; decision: { ruleId?: string } | null }[] }
  assert.match(String(tried.scopes.find((x) => x.scope === 'project')?.decision?.ruleId), /^ai-training/, JSON.stringify(tried.scopes).slice(0, 300))
  const schedule = dataops(app).listSchedules(pid)[0]
  assert.equal(schedule?.enabled, false, 'a snapshot schedule, off until someone turns it on')
  // TES-736: a manual snapshot by the owner and one run of the schedule, which adds only its documents (the files are
  // the first one's), so the list shows who made each and both sizes.
  const ops = dataops(app)
  const snaps = withView(app, ops.store, pid, ops.store.snapshots(pid, 'local'))
  const manual = snaps.find((s) => s.label === 'Before the winter edition')!
  const weekly = snaps.find((s) => s.kind === 'scheduled')!
  assert.equal(manual?.createdBy?.kind, 'user')
  assert.equal(weekly?.createdBy?.kind, 'schedule')
  assert.equal(weekly.createdBy?.name, 'Weekly snapshot')
  assert.ok(weekly.summary.assets > 0 && weekly.summary.bytes < weekly.summary.totalBytes!, JSON.stringify(weekly.summary))
  assert.ok(activityEvents(app, { projectId: pid, action: 'snapshot.create' }).some((e) => e.target?.id === manual.id), 'the manual snapshot has its creation in the activity log')
  assert.ok((app.plugins.options(project, 'seo').sites as { site: string; summary?: string }[]).some((s) => s.site === 'blog' && s.summary))
})

test('TES-925: the demo organization has a backup policy: the use-case projects are backed up by it, the Demo site is left out with a reason', () => {
  const svc = organizationBackups(app), o = app.identity.orgs.ofProject(pid)!
  const view = svc.view(o)
  assert.equal(view.enabled, true)
  assert.deepEqual(view.targets.map((t) => t.id), ['local'])
  assert.match(view.warnings[0], /only on the server disk/, 'and says so in plain words')
  assert.deepEqual(view.leftOut.map((x) => [x.projectId, !!x.reason]), [[pid, true]])
  const { summary, projects } = svc.overview(o)
  assert.equal(summary.covered, summary.projects - 1)
  assert.ok(projects.filter((p) => p.covered).every((p) => p.status === 'ok' && p.lastSuccessAt && p.nextRunAt && (p.bytes ?? 0) > 0), JSON.stringify(projects.map((p) => [p.name, p.status, p.error])))
  assert.equal(svc.policyFor(pid), null, 'the Demo site keeps its own schedule')
})

test('TES-766, TES-764: Analytics has slow requests for the Slow chip and scanner probes tagged as such', () => {
  const db = analytics(app).store().db
  const slowMs = (app.project(pid).settings.analytics as { slowQueryMs?: number } | undefined)?.slowQueryMs ?? ANALYTICS_DEFAULTS.slowQueryMs
  const count = (sql: string, ...a: (string | number)[]) => (db.prepare(`SELECT count(*) AS n FROM requests WHERE project = ? AND ${sql}`).get(pid, ...a) as { n: number }).n
  assert.ok(count('ms >= ?', slowMs) >= 10, `slow rows at or above ${slowMs} ms`)
  assert.ok(count("source = 'scanner' AND status IN (403, 404)") >= 10, 'scanner probes, blocked or not found')
  assert.equal(count("source = 'scanner' AND route != '(unmatched)'"), 0, 'only probes of addresses Separe never serves')
  assert.ok(count("source = 'scanner' AND path = '/.env'") > 0)
})

test('TES-983: Analytics › Media has traffic per file: busy files, downloads, websites and a file that is gone', async () => {
  const col = analytics(app)
  const report = (list: 'files' | 'large' | 'missing' | 'origins') => mediaReport({ c: col, f: { project: pid, scope: null }, r: parseRange({ range: '30d' }), approx: new Approx(), access: ctx.access },
    { list, paging: parsePaging({}, { sorts: ['requests'], sort: 'requests' }) })
  const files = await report('files')
  assert.ok(files.totals.requests > 5000 && files.totals.downloads > 20, JSON.stringify(files.totals))
  assert.ok(files.lists.files > 20)
  assert.equal(files.unnamed.requests, 0, 'every file of the demo traffic is in the library')
  assert.ok(files.previous, 'the period before is covered too')
  assert.deepEqual((await report('missing')).items.map((x) => (x as { requests: number }).requests > 5), [true])
  assert.ok(files.findings.some((f) => f.code === 'missing_files'))
  assert.equal((await report('origins')).total, 3)
  const lib = await mediaLibrary(app).listWithTraffic(ctx, parseListQuery({ sort: 'requests', order: 'desc' }))
  assert.equal((lib as { traffic: { complete: boolean } }).traffic.complete, true, 'the sort covers 90 days')
  assert.ok((lib.assets[0] as { requests: number }).requests > 1000)
  assert.equal(lib.assets.filter((a) => a.visibility === 'private' && (a as { requests?: number }).requests).length, 0, 'no traffic for private files')
})

test('TES-919: the demo traffic has slow requests whatever the time of the seed', async () => {
  // Every three hours of a Monday: the request log covers the last two days, so these are the quiet weekend ones. The
  // history is the same on every run for a given time, so twice what the test above asks for is a safe margin.
  for (let h = 1; h < 24; h += 3) {
    const store = new AnalyticsStore(':memory:')
    try {
      await generateDemoHistory(store, { projectId: 'demo', days: 3, now: Date.UTC(2026, 11, 21, h, h * 2), tokens: { read: { id: 'tok_r', label: 'Website' } } })
      const { n } = store.db.prepare('SELECT count(*) AS n FROM requests WHERE ms >= ?').get(ANALYTICS_DEFAULTS.slowQueryMs) as { n: number }
      assert.ok(n >= 20, `${n} slow requests for a seed at ${h}:00 UTC`)
    } finally { store.close() }
  }
})

test('media library: every generated file has a title, a description and tags', () => {
  const lib = mediaLibrary(app)
  // Library assets only: the CVs and briefs attached to form submissions are private assets, outside the library.
  const assets = q('*[_type in ["separe.imageAsset", "separe.fileAsset"] && private != true && !(originalFilename match "section-preview*")]', 'raw') as { _id: string }[]
  assert.ok(assets.length >= 5)
  for (const a of assets) {
    const d = lib.get(ctx, a._id) as Record<string, unknown>
    assert.ok(d.title && d.description && (d.tags as string[])?.length, `${a._id} has title, description and tags`)
  }
})

test('TES-573: image points: the Web design page\'s picture is a lookbook of the sections, each point a link', () => {
  type Def = { name?: string; fields?: Def[]; of?: Def[]; options?: Record<string, unknown> }
  const sections = (app.schemas.get(pid).get('page') as unknown as Def).fields!.find((f) => f.name === 'sections')!
  const media = sections.of!.find((m) => m.name === 'mediaText')!
  assert.deepEqual(media.fields!.find((f) => f.name === 'image')!.options!.points, { to: [{ type: 'page' }, { type: 'post' }], max: 6 })
  const look = q(`*[_id == "web-design"][0].sections[_key == "lookbook"][0].image.points[]{ _key, x, y, href, "label": label.en, "to": ref->_id }`)
  assert.deepEqual(look.map((p: { _key: string }) => p._key), ['hero', 'cards', 'cta', 'list'])
  assert.deepEqual(look.map((p: { to: string | null; href: string | null }) => p.to ?? p.href), ['home', 'services', 'careers', '/guide'])
  assert.ok(look.every((p: { x: number; y: number; label: string }) => p.x > 0 && p.x < 1 && p.y > 0 && p.y < 1 && p.label))
  // A point's reference is a reference like any other: the home page lists the Web design page among its backlinks.
  assert.ok(app.content.backlinks(ctx, 'home').backlinks.some((b) => b.id === 'web-design'))
  // The example renders the points with separe/image's imagePoints() (components/sections/Media.tsx).
  assert.match(readFileSync(join(import.meta.dirname, '../examples/next-site/components/sections/Media.tsx'), 'utf8'), /imagePoints\(/)
})

test('TES-543, TES-548: image presets in the media settings, and a near-duplicate pair in the library', async () => {
  const media = app.project(pid).settings.media
  assert.deepEqual(Object.keys(media?.presets ?? {}), ['thumb', 'card', 'hero'])
  assert.notEqual(media?.transforms?.mode, 'presets', 'the demo keeps free parameters for everyone')
  const lib = mediaLibrary(app)
  const copy = q('*[_type == "separe.imageAsset" && originalFilename == "main-hall-small.jpg"][0]', 'raw') as { _id: string; folder?: string }
  const hall = q('*[_type == "separe.imageAsset" && originalFilename == "main-hall.jpg"][0]', 'raw') as { _id: string; folder?: string }
  assert.ok(copy && hall)
  assert.ok(hall.folder && copy.folder === hall.folder, 'the copy sits in the original\'s folder (TES-546)')
  const r = await lib.similar(ctx, copy._id)
  assert.ok(r.similar.some((s) => s._id === hall._id), 'the copy looks like the main hall')
  const dups = lib.list(ctx, parseListQuery({ duplicates: '1' }))
  assert.ok(dups.assets.some((a) => a._id === hall._id) && dups.assets.some((a) => a._id === copy._id))
  // The example's blog cards keep the editor's hotspot and crop (a preset URL cannot carry them).
  assert.doesNotMatch(readFileSync(join(import.meta.dirname, '../examples/next-site/components/views/BlogArchive.tsx'), 'utf8'), /\.preset\(/)
})

test('TES-550: without the demo media cache the seed draws every picture and plays the sample clip from MDN', () => {
  // The cache case (Pexels photos and videos in their place, in folders, with credits) is test/demo-media.test.ts.
  assert.equal(q('count(*[_type in ["separe.imageAsset", "separe.fileAsset"] && source.name == "Pexels"])', 'raw'), 0)
  assert.match(q('*[_id == "careers"][0].sections[0].clip.url'), /^https:\/\/interactive-examples\.mdn\.mozilla\.net\//)
  assert.equal(q('*[_id == "hello-world"][0].mainImage.asset->originalFilename'), 'blank-notebook.jpg')
  assert.equal(q('count(*[_id == "about"][0].sections[_key == "media-team"])'), 0, 'the additions need the cache')
})

test('TES-547: the lake photo was fixed in the image editor; its sideways upload is an earlier version', () => {
  const lib = mediaLibrary(app)
  const lake = q('*[_type == "separe.imageAsset" && title == "Lake in the High Tatras" && !defined(replacedBy)][0]', 'raw') as { _id: string; metadata: { dimensions: { width: number; height: number } }; altText: string }
  const versions = lib.versions(ctx, lib.get(ctx, lake._id))
  assert.equal(versions.length, 3, 'the fixed file, the sideways upload and the first upload')
  assert.equal(versions[0]._id, lake._id)
  const sideways = versions[1].dimensions as { width: number; height: number }
  assert.deepEqual([lake.metadata.dimensions.width, lake.metadata.dimensions.height], [sideways.height, sideways.width])
  assert.ok(lake.altText, 'the alt text was kept')
  const users = q(`count(*[references("${lake._id}")])`, 'raw') as number
  assert.ok(users > 0, 'the content uses the fixed file')
  // TES-546: the edit stays in the photo's folder, with its earlier versions.
  const folder = (lib.get(ctx, lake._id) as { folder?: string }).folder
  assert.ok(folder, 'the lake is in a folder')
  for (const v of versions) assert.equal((lib.get(ctx, v._id) as { folder?: string }).folder, folder, v._id)
})

test('TES-546: the media library sits in nested folders, with one file at the top level', () => {
  const tree = assetFolders(app).list(ctx)
  const paths = tree.folders.map((f) => f.path)
  for (const p of ['Brand', 'Brand / Client logos', 'Illustrations', 'Illustrations / People', 'Documents', 'Studio / Section previews']) assert.ok(paths.includes(p), p)
  const at = (p: string) => tree.folders.find((f) => f.path === p)!
  assert.equal(at('Brand / Client logos').assetCount, 6)
  assert.equal(at('Documents').assetCount, 3)
  assert.ok(at('Studio').totalCount >= 20, 'the section previews')
  assert.equal(tree.root.assetCount, 1, 'the chime is in no folder')
  const logos = mediaLibrary(app).list(ctx, parseListQuery({ folder: 'Brand', subfolders: true }))
  assert.equal(logos.total, 7)
})

test('TES-982: a private folder and a private file: the team finds them, the website does not', async () => {
  const lib = mediaLibrary(app)
  const byName = (name: string) => lib.list(ctx, parseListQuery({ q: name })).assets[0] as unknown as { _id: string; url: string; visibility: string; ownVisibility: string; privateBecauseOf: { name: string } | null }
  const contract = byName('venue-contract-2026'), budget = byName('summit-budget-draft')
  assert.deepEqual([contract.visibility, contract.ownVisibility, contract.privateBecauseOf?.name], ['private', 'public', 'Contracts'])
  assert.deepEqual([budget.visibility, budget.ownVisibility], ['private', 'private'])
  assert.equal(assetFolders(app).list(ctx).folders.find((f) => f.path === 'Documents / Contracts')!.visibility, 'private')
  const anonymous = { ...ctx, access: resolveAccess({ kind: 'anonymous' }, pid, () => undefined) }
  assert.deepEqual(app.content.query(anonymous, '*[_id in $ids]._id', { ids: [contract._id, budget._id] }, 'published').result, [])
})

test('TES-982: a private picture in use: meeting notes show it, a draft post waits with it, the published website has none', async () => {
  const lib = mediaLibrary(app)
  const picture = lib.list(ctx, parseListQuery({ q: 'new-home-page-draft' })).assets[0] as unknown as { _id: string; url: string; kind: string; visibility: string }
  assert.deepEqual([picture.kind, picture.visibility], ['image', 'private'])
  // Used in: the notes and the draft, and in no published document a visitor reads.
  const users = app.content.referrers(ctx.ds, picture._id)
  assert.deepEqual([...users].sort(), ['drafts.new-home-page', 'handbook-meeting-2026-11-09'])
  assert.equal(q('count(*[_id == "new-home-page"])', 'raw'), 0, 'the post stays a draft')
  const checked = app.content.validateDocs(ctx, [app.store.load(ctx.ds).get('drafts.new-home-page') as never], { forPublish: true })[0]
  assert.deepEqual(checked.warnings.filter((w) => w.code === 'asset_private').map((w) => w.received), [picture._id])
  // No published document of the website uses a private file (the example site would show a broken picture).
  for (const f of lib.assets(ctx).filter((d) => (d as { _visibility?: string })._visibility === 'private' || (d as { _inheritedVisibility?: string })._inheritedVisibility === 'private')) {
    const published = [...app.content.referrers(ctx.ds, f._id)].filter((id) => !id.startsWith('drafts.') && !id.startsWith('handbook-'))
    assert.deepEqual(published, [], String(f.originalFilename))
  }
  // The roles: Mira (editor) and Inês (viewer) find it with a signed address; a visitor and the website's token do not.
  const http = createHttpApp(app)
  const open = async (url: string, token?: string) => (await http.request(new URL(url, 'http://localhost:4400').href, token ? { headers: { authorization: `Bearer ${token}` } } : {})).status
  for (const [email, role] of [['mira@example.com', 'editor'], ['ines@example.com', 'viewer']] as const) {
    const user = app.admin.userByEmail(email)!
    assert.equal(app.identity.store.members(pid).find((m) => m.id === user.id)?.role, role)
    const cookie = app.admin.createSession(user.id).cookie
    const headers = { cookie: `separe_session_4400=${cookie}` }
    const list = await http.request(`http://localhost:4400/p/${pid}/v1/assets/production?q=new-home-page-draft`, { headers })
    const seen = ((await list.json()) as { assets: { _id: string; url: string; visibility: string }[] }).assets[0]
    assert.deepEqual([list.status, seen._id, seen.visibility], [200, picture._id, 'private'], email)
    assert.match(seen.url, /[?&]sig=/, email)
    assert.equal(await open(seen.url), 200, `${email}: the signed address`)
  }
  const plain = picture.url.split('?')[0]
  assert.equal(await open(plain), 403)
  assert.equal(await open(plain, seeded.readToken), 403)
  const read = await http.request(`http://localhost:4400/p/${pid}/v1/data/query/production?query=${encodeURIComponent(`*[_id == "${picture._id}"]`)}`, { headers: { authorization: `Bearer ${seeded.readToken}` } })
  assert.deepEqual(((await read.json()) as { result: unknown[] }).result, [])
})

test('TES-545, TES-544: the Northwind logo has an earlier version; a media webhook is set up', () => {
  const lib = mediaLibrary(app)
  const logo = (q('*[_type == "separe.imageAsset" && title == "Northwind logo" && !defined(replacedBy)][0]', 'raw') as { _id: string })
  const versions = lib.versions(ctx, lib.get(ctx, logo._id))
  assert.equal(versions.length, 2)
  assert.equal(versions[0]._id, logo._id)
  assert.equal(versions[1].originalFilename, 'logo-northwind-2025.svg')
  assert.ok(versions.every((v) => !v.deleted))
  const hook = app.admin.hooks(pid).find((h) => h.name === 'Media CDN purge')!
  assert.deepEqual(hook.events, ['asset.replaced', 'asset.deleted'])
})

test('the pages use every section type, and three media posts show galleries, video and a podcast', () => {
  const used = q('*[_type == "page"].sections[]._type', 'raw') as string[]
  for (const t of ['hero', 'features', 'stats', 'steps', 'faq', 'team', 'location', 'richText', 'mediaText', 'gallery', 'podcast', 'embed', 'logoStrip', 'quotes', 'pricing', 'callToAction']) assert.ok(used.includes(t), `a page uses ${t}`)
  const home = q('*[_id == "home"][0]{ "types": separe::visible(sections)[]._type, "hero": sections[0].variant }')
  assert.ok(new Set(home.types).size >= 7, 'the home page has many kinds of sections')
  assert.equal(home.hero, 'split')
  assert.deepEqual(q('*[_id == "team"][0].sections[_type == "team"][0].people[]->name'), ['Ada Lovelace', 'Mira Novak', 'Amara Mensah', 'Kenji Watanabe', 'Leo Park', 'Sofía Herrera', 'Sam Okafor', 'Lena Brandt', 'Anna Schmid', 'Grace Hopper'])
  assert.ok(q('*[_id == "services"][0].sections[_type == "pricing"][0].download.asset->url'), 'the pricing links the price list PDF')
  // TES-462: the embed section, on the Journal's front page, stored resolved (a link card; nothing is fetched).
  assert.deepEqual(q('*[_id == "home-blog"][0].sections[_type == "embed"][0]{ url, provider, title }'), { url: 'https://www.w3.org/TR/WCAG22/', provider: 'w3.org', title: 'Web Content Accessibility Guidelines (WCAG) 2.2' })
  const story = q('*[_id == "summit-venue-photo-story"][0]{ "galleries": body[_type == "gallery"]{ display, "crops": count(images[defined(crop) || defined(hotspot)]) } }')
  assert.deepEqual(story.galleries.map((g: { display: string }) => g.display), ['grid', 'carousel'])
  assert.ok(story.galleries[0].crops >= 2, 'gallery images with crops and hotspots')
  // TES-685: the post body's gallery block has focal points on, and the mosaic's castle, gate and stage carry their own.
  const body = app.schemas.get(pid).get('post')!.fields.find((f) => f.name === 'body')!
  assert.deepEqual(body.of?.find((m) => m.type === 'gallery')?.options, { hotspot: true })
  assert.deepEqual(q('*[_id == "summit-venue-photo-story"][0].body[_type == "gallery"][0].images[defined(hotspot)]._key'), ['city', 'oldtown', 'hall'])
  assert.equal(q('count(*[_id == "video-on-a-fast-website"][0].body[_type == "video"])'), 1)
  const episode = q('*[_id == "separe-sessions-1"][0]{ "chapters": count(audio.chapters), "cover": defined(audio.cover), "category": primaryCategory->title.en }')
  assert.deepEqual(episode, { chapters: 3, cover: true, category: 'Podcast' })
  // TES-457: a stored transcript (three timed lines, one per chapter), so captions, search and WebVTT show without AI.
  assert.deepEqual(q('*[_id == "separe-sessions-1"][0]{ "lines": count(audio.transcript.segments), "lang": audio.transcript.lang, "text": defined(audio.transcript.text) }'), { lines: 3, lang: 'en', text: true })
})

test('TES-555: a plugin\'s section and block: Blocks kit is on in the Demo site, in the page builder and the post body, and used once each', () => {
  // The demo config loads it (plugins/separe.config.mjs; test/demo-seed.ts loads it for the test seed), off in new projects.
  assert.equal(app.plugins.isEnabled(project, BLOCKS_KIT.plugin), true, 'on in the Demo site')
  assert.equal(app.plugins.isEnabled(app.project(seeded.organizations.acme!.projectId), BLOCKS_KIT.plugin), false, 'off in other projects')
  const schema = app.schemas.get(pid)
  for (const t of [BLOCKS_KIT.block, BLOCKS_KIT.section]) assert.equal(schema.get(t)?.plugin, BLOCKS_KIT.plugin, t)
  const members = (type: string, field: string) => (schema.get(type)!.fields ?? []).find((f) => f.name === field)!.of!.map((m) => m.type)
  assert.ok(members('page', 'sections').includes(BLOCKS_KIT.section), 'the page builder offers the pricing table')
  assert.ok(members('post', 'body').includes(BLOCKS_KIT.block), 'the post body offers the call to action')
  // Services › Content strategy has the pricing table; Connect an AI agent ends with the call to action.
  const pricing = q(`*[_id == "content-strategy"][0].sections[_type == "${BLOCKS_KIT.section}"]{ variant, currency, "plans": count(plans), "featured": plans[featured == true].name }`)
  assert.deepEqual(pricing, [{ variant: 'cards', currency: 'EUR', plans: 3, featured: ['Retainer'] }])
  const body = q('*[_id == "connect-an-agent"][0].body')
  assert.deepEqual(body.at(-1), CONNECT_AGENT_CTA, 'the call to action is the last block')
  assert.ok(body.some((b: any) => b.children?.some((c: any) => c._type === 'mention')), 'the text before it keeps its mentions')
  assert.deepEqual(q(`*[_type == "post" && count(body[_type == "${BLOCKS_KIT.block}"]) > 0]._id`), ['connect-an-agent'], 'one post uses it')
})

test('the SEO audit of a fresh demo is strong and honest, in English and German', async () => {
  after(() => app.plugins.dispose())
  const http = createHttpApp(app)
  const audit = async (query: string) => {
    const res = await http.request(`http://localhost:4400/plugins/seo/${pid}/audit?${query}`, { headers: { authorization: `Bearer ${seeded.agentToken}` } })
    assert.equal(res.status, 200)
    return await res.json() as { documents: number; averageScore: number; byRating: { good: number; ok: number; bad: number }; issues: { code: string; documents: string[] }[]; results: { id: string; score: number }[] }
  }
  for (const query of ['site=main', 'site=blog', 'site=main&lang=de', 'site=blog&lang=de']) {
    const a = await audit(query)
    assert.ok(a.documents > 0, query)
    assert.ok(a.averageScore >= 85 && a.averageScore < 100, `${query}: average ${a.averageScore}`)
    assert.ok(a.byRating.good >= a.documents * 0.8, `${query}: ${JSON.stringify(a.byRating)}`)
    assert.equal(a.byRating.bad, 0, query)
    // TES-810: the event page is on the main site only (its document's sites): the Journal's audit leaves it out.
    assert.equal(a.results.some((r) => r.id === 'field-showcase'), query.startsWith('site=main'), query)
  }
  // Not a fake 100: the topics without SEO texts are listed, and the front pages use the site's title template.
  const main = await audit('site=main')
  // TES-589: Open positions carries a JobPosting (the plugin's preset) that the audit finds complete and not expired.
  assert.equal(q('*[_id == "open-positions"][0].seo.jsonLd[0].preset'), 'JobPosting')
  assert.ok(!main.issues.some((i) => i.code === 'structured_data'), JSON.stringify(main.issues.find((i) => i.code === 'structured_data')))
  const untitled = main.issues.find((i) => i.code === 'missing_meta_title')?.documents ?? []
  const pending = Object.entries(TOPIC_SEO).filter(([, t]) => !t.seo).map(([slug]) => `topic-${slug}`)
  assert.ok(pending.length > 0)
  assert.deepEqual([...untitled].sort(), [...pending, 'home'].sort())
  assert.ok(main.results.some((r) => r.score < 70), 'a few pages still need work')
  assert.ok(!main.issues.some((i) => i.code === 'duplicate_title' || i.code === 'duplicate_description' || i.code === 'missing_alt_text'))
})

test('categories have a page with SEO: Content and SEO tabs, texts per language, meta tags and the sitemap', async () => {
  const http = createHttpApp(app)
  const type = app.schemas.get(pid).get('category')!
  assert.deepEqual(type.groups?.map((g) => g.name), ['content', 'seo'])
  const field = (name: string) => type.fields.find((f) => f.name === name)
  // A taxonomy with tabs: the built-in term fields are on the default tab, Content.
  assert.deepEqual([field('seo')?.type, field('seo')?.group, field('title')?.group, field('description')?.group, field('parent')?.group], ['seo', 'seo', 'content', 'content', 'content'])
  // Every category has a description and SEO texts in English and German, of a width search results show whole.
  const docs = q('*[_type == "category"] | order(_id asc){ _id, "slug": slug.current, description, seo }') as any[]
  assert.deepEqual(docs.map((d) => d._id), Object.keys(CATEGORY_SEO).sort())
  for (const d of docs) {
    assert.deepEqual(d.description, CATEGORY_SEO[d._id].description, d._id)
    for (const lang of ['en', 'de']) {
      assert.ok(d.seo.metaTitle[lang].length <= 60, `${d._id}/${lang}: ${d.seo.metaTitle[lang]}`)
      const n = d.seo.metaDescription[lang].length
      assert.ok(n >= 120 && n <= 160, `${d._id}/${lang}: ${n} characters`)
      assert.ok(d.seo.metaDescription[lang].toLowerCase().includes(d.seo.focusKeyphrase[lang].toLowerCase()), `${d._id}/${lang}: the keyphrase is in the description`)
    }
  }
  // The category page (/categories/{slug}) gets its title, description, canonical and hreflang from the SEO plugin.
  const meta = async (path: string) => {
    const res = await http.request(`http://localhost:4400/plugins/seo/${pid}/meta?path=${path}&site=main`)
    assert.equal(res.status, 200, path)
    return await res.json() as any
  }
  const guides = await meta('/categories/guides')
  assert.equal(guides.title, CATEGORY_SEO.guides.seo.metaTitle!.en)
  assert.equal(guides.description, CATEGORY_SEO.guides.seo.metaDescription.en)
  assert.equal(guides.canonical, 'http://localhost:3000/categories/guides')
  assert.equal(guides.alternates?.languages?.['de-DE'], 'http://localhost:3000/de/categories/guides')
  const de = await meta('/de/categories/guides')
  assert.equal(de.title, CATEGORY_SEO.guides.seo.metaTitle!.de)
  // SEO applies to categories (they have a URL): the audit scores them, and both sitemaps list their pages.
  const res = await http.request(`http://localhost:4400/plugins/seo/${pid}/audit?site=blog`, { headers: { authorization: `Bearer ${seeded.agentToken}` } })
  const audit = await res.json() as { results: { id: string; score: number }[] }
  for (const id of Object.keys(CATEGORY_SEO)) assert.ok(audit.results.some((r) => r.id === id), `${id} is in the audit`)
  for (const site of ['main', 'blog']) {
    const sitemap = (await (await http.request(`http://localhost:4400/p/${pid}/v1/routes/production/sitemap?site=${site}`)).json()) as { url: string }[]
    assert.deepEqual(sitemap.filter((e) => e.url.includes('/categories/')).map((e) => e.url.replace(/^https?:\/\/[^/]+/, '')).sort(),
      ['development', 'events', 'guides', 'news', 'podcast', 'writing'].flatMap((slug) => [`/categories/${slug}`, `/de/categories/${slug}`]).sort(), site)
  }
  // A subcategory has its own page at /categories/{slug}, like a topic, with its own SEO texts.
  const writing = await meta('/categories/writing')
  assert.equal(writing.title, CATEGORY_SEO.writing.seo.metaTitle!.en)
  assert.equal(writing.canonical, 'http://localhost:3000/categories/writing')
})

test('categories are a hierarchical taxonomy: News › Events, Guides › Writing and Development; a parent\'s page lists its subcategories\' posts', () => {
  const type = app.schemas.get(pid).get('category')!
  assert.deepEqual(type.taxonomy, { hierarchical: true, maxDepth: 2 })
  const tree = q('*[_type == "category"] | order(order asc){ _id, "parent": parent._ref, "path": separe::path(_id, "en") }') as { _id: string; parent?: string; path: string }[]
  assert.deepEqual(tree.filter((c) => !c.parent).map((c) => c._id), ['news', 'guides', 'podcast'])
  assert.deepEqual(Object.fromEntries(tree.filter((c) => c.parent).map((c) => [c._id, c.path])),
    { events: 'News / Events', writing: 'Guides / Writing', development: 'Guides / Development' })
  for (const [id, , parent] of DEMO_SUBCATEGORIES) assert.equal(tree.find((c) => c._id === id)?.parent, parent, id)
  // Posts pick the most specific category; the primary category is one of them.
  const inCategory = (id: string) => (q(`*[_type == "post" && !defined(_translationOf) && count(categories[@._ref in separe::descendants("${id}")]) > 0]._id`) as string[]).sort()
  assert.deepEqual(inCategory('events'), ['live-content-summit-2026', 'summit-members-briefing', 'summit-venue-photo-story'])
  assert.deepEqual(inCategory('writing'), ['how-we-review-posts', 'plain-words-for-experts']) // and the agent's draft alt-text-checklist
  assert.deepEqual(inCategory('development'), ['connect-an-agent', 'type-for-long-articles', 'video-on-a-fast-website'])
  for (const id of [...inCategory('events'), ...inCategory('writing'), ...inCategory('development')]) assert.ok(inCategory(id.includes('summit') ? 'news' : 'guides').includes(id), `${id} is on its parent's page`)
  const agent = q('*[_id == "connect-an-agent"][0]{ "c": categories[]._ref, "p": primaryCategory._ref }') as { c: string[]; p: string }
  assert.deepEqual(agent, { c: ['news', 'development'], p: 'development' })
  const posts = q('*[_type == "post" && defined(primaryCategory)]{ _id, "ok": primaryCategory._ref in categories[]._ref }') as { _id: string; ok: boolean }[]
  assert.ok(posts.length > 5 && posts.every((p) => p.ok), JSON.stringify(posts.filter((p) => !p.ok)))
})

test('share images: a template of blocks for authors, cards for the blog and the contact page, a post with its own picture, the Journal in orange', async () => {
  const http = createHttpApp(app)
  const get = async (path: string) => {
    const res = await http.request(`http://localhost:4400/plugins/seo/${pid}${path}`, { headers: { authorization: `Bearer ${seeded.agentToken}` } })
    assert.equal(res.status, 200, `${path}: ${res.status}`)
    return await res.json() as any
  }
  const o = await get('/cards/templates')
  const person = o.templates.find((t: any) => t.name === 'person')
  assert.deepEqual([person.source, person.usedBy.types.map((t: any) => t.type)], ['studio', ['author']])
  assert.deepEqual(o.issues, [])
  const role = await get('/cards/preview?id=mira-novak&json=1')
  assert.equal(role.template, 'person')
  assert.ok(role.plan.values['field.role'], 'the role of the author is on the card')
  // Pages without a document, as the website asks for them.
  for (const [path, file, name] of [['/blog', 'archive.jpg', 'post'], ['/contact', 'app.jpg', '/contact']]) {
    const image = new URL((await get(`/meta?path=${path}&site=main`)).openGraph.images[0].url)
    assert.ok(image.pathname.endsWith(`/card-page/production/${file}`), `${path}: ${image.href}`)
    assert.equal(image.searchParams.get('name'), name)
  }
  const own = (await get('/meta?id=summit-venue-photo-story')).openGraph.images[0].url as string
  assert.ok(!own.includes('/card/'), own)
  assert.match(own, /&w=1200&h=630&fit=crop/)
  // A page without a picture has the one of its website.
  const plain = (id: string, site: string) => get(`/cards/preview?id=${id}&site=${site}&json=1`)
  assert.equal((await plain('terms', 'main')).plan.image, 'fallbackImage')
  assert.equal(o.settings.sites.blog.accent, '#c2410c')
})

test('TES-558: a paywalled NewsArticle, a live blog and a ProductGroup; the Journal has a Google News sitemap', async () => {
  const http = createHttpApp(app)
  const get = async (path: string) => {
    const res = await http.request(`http://localhost:4400/plugins/seo/${pid}${path}`)
    assert.equal(res.status, 200, `${path}: ${res.status}`)
    return res.headers.get('content-type')?.includes('json') ? await res.json() as any : await res.text()
  }
  const node = async (id: string, site: string, type: string) => (await get(`/meta?id=${id}&site=${site}`)).jsonLd.find((j: any) => j['@type'] === type)
  const briefing = await node('summit-members-briefing', 'blog', 'NewsArticle')
  assert.deepEqual(briefing.author.map((a: any) => a.name), ['Mira Novak', 'Kenji Watanabe'])
  assert.deepEqual([briefing.isAccessibleForFree, briefing.hasPart?.cssSelector], [false, '.paywall'])
  assert.equal(await node('summit-members-briefing', 'blog', 'Article'), undefined, 'one article node')
  const live = await node('live-content-summit-2026', 'blog', 'LiveBlogPosting')
  assert.deepEqual([live.liveBlogUpdate.length, live.liveBlogUpdate[0].headline, live.isAccessibleForFree], [4, 'Panel: one style, many languages', true])
  const notebook = await node('field-notebook', 'main', 'ProductGroup')
  assert.deepEqual([notebook.productGroupID, notebook.hasVariant.length, notebook.variesBy, notebook.aggregateRating.ratingValue], ['FN', 3, ['https://schema.org/size', 'https://schema.org/color'], 4.7])
  // The Google News sitemap of each site lists both stories (they are dated from the seed time).
  const news = await get('/news-sitemap.xml?site=blog')
  for (const slug of ['summit-members-briefing', 'live-content-summit-2026']) assert.match(news, new RegExp(`/${slug}</loc>`))
  assert.match(news, /<news:name>Separe Journal<\/news:name>/)
  // TES-719: two days later a story leaves it (Google's rule); the refresh docs/getting-started/demo/what-the-demo-shows.md describes (a new
  // published date, then publish) brings it back. The audit below runs on the refreshed story.
  const redate = (at: string) => app.content.actions(ctx, [{ actionType: 'edit', id: 'summit-members-briefing', patch: { set: { publishedAt: at } } }, { actionType: 'publish', id: 'summit-members-briefing' }] as never)
  redate(new Date(Date.now() - 3 * 864e5).toISOString())
  assert.doesNotMatch(await get('/news-sitemap.xml?site=blog'), /\/summit-members-briefing<\/loc>/, 'older than two days')
  redate(new Date().toISOString())
  assert.match(await get('/news-sitemap.xml?site=blog'), /\/summit-members-briefing<\/loc>/, 'back after the refresh')
  // The audit finds the three complete: no structured data issues on either site.
  for (const site of ['main', 'blog']) {
    const res = await http.request(`http://localhost:4400/plugins/seo/${pid}/audit?site=${site}`, { headers: { authorization: `Bearer ${seeded.agentToken}` } })
    const issues = ((await res.json()) as any).issues
    assert.ok(!issues.some((i: any) => i.code === 'structured_data'), `${site}: ${JSON.stringify(issues.find((i: any) => i.code === 'structured_data'))}`)
  }
})

test('TES-432: search finds a post by the words of its excerpt and with a typo; the schema weights posts and pages', () => {
  const svc = search(app)
  const byText = svc.search(ctx, { q: 'technical page easier', perspective: 'drafts' })
  assert.ok(byText.hits.some((h) => h.title === 'Plain words for expert readers'), JSON.stringify(byText.hits.map((h) => h.title)))
  const typo = svc.search(ctx, { q: 'plain expret', perspective: 'drafts' })
  assert.equal(typo.matched, 'typos')
  assert.ok(typo.hits.some((h) => h.title === 'Plain words for expert readers'))
  const post = app.schemas.get(pid).get('post')!
  assert.deepEqual(post.fields.find((f) => f.name === 'excerpt')!.options?.search, { weight: 6 })
  assert.equal(post.fields.find((f) => f.name === 'seo')!.options?.search, false)
  assert.deepEqual(app.schemas.get(pid).get('page')!.fields.find((f) => f.name === 'sections')!.options?.search, { weight: 2 })
})

test('TES-664: one search of every project finds the Acme website next to the Demo site, with dates', async () => {
  const { reachOf, searchEverywhere, readEverywhereInput } = await import('../src/search/everywhere.ts')
  const reach = reachOf(app, { kind: 'user', user: owner } as never)
  const r = searchEverywhere(app, reach, readEverywhereInput({ q: 'acme', perspective: 'drafts' }))
  const names = r.groups.map((g) => g.project.name)
  assert.ok(names.includes('Acme website'), JSON.stringify(names))
  assert.ok(r.groups.find((g) => g.project.name === 'Acme website')!.hits.some((h) => h.title === 'Welcome to Acme'))
  const expert = searchEverywhere(app, reach, readEverywhereInput({ q: 'plain expert', perspective: 'drafts', updatedFrom: '2000-01-01' }))
  const demoHits = expert.groups.find((g) => g.project.name === 'Demo site')
  assert.ok(demoHits?.hits.some((h) => /plain words/i.test(String(h.title))), JSON.stringify(expert.groups.map((g) => g.project.name)))
  assert.ok(!expert.groups.some((g) => g.project.name === 'Acme website'))
})

test('TES-745: a fresh demo has no stray data: the Data check finds nothing and doctor\'s data_integrity check is ok', async () => {
  const report = scanIntegrity(app.content, ctx, { details: true })
  assert.deepEqual(report.documents.map((d) => d.id), [])
  const { runDoctor } = await import('../src/setup/doctor.ts')
  const check = (await runDoctor({ app, offline: true, only: ['data_integrity'] })).checks[0]
  assert.equal(check.status, 'ok', `${check.message} ${check.hint ?? ''}`)
})

test('TES-722: Notion\'s basic blocks: to-dos in the notes of two backlog items and the Onboarding checklist, a table of contents, toggles and an attachment', () => {
  for (const id of ['backlog-seo-redirects', 'backlog-seo-hreflang']) {
    const todos = q(`*[_id == "${id}"][0].notes[listItem == "todo"]{ checked }`) as { checked?: boolean }[]
    assert.ok(todos.length >= 3, `${id}: ${todos.length} to-dos`)
  }
  assert.equal(q('*[_id == "backlog-seo-hreflang"][0].notes[_type == "callout"][0].tone'), 'warning')
  const body = q('*[_id == "handbook-onboarding"][0].body') as { _type: string; listItem?: string; checked?: boolean; title?: string; body?: unknown[]; asset?: { _ref: string } }[]
  const kinds = body.map((b) => b._type)
  assert.equal(kinds[1], 'tableOfContents', kinds.join())
  const toggles = body.filter((b) => b._type === 'toggle')
  assert.deepEqual(toggles.map((t) => t.title), ['Do I need to know Markdown?', 'Who approves my first post?'])
  assert.ok(toggles.every((t) => t.body?.length), 'toggles have a body')
  assert.match(JSON.stringify(toggles[1].body), /"kind":"internal"/, 'a link to another handbook page inside a toggle')
  const todos = body.filter((b) => b.listItem === 'todo')
  assert.deepEqual([todos.length, todos.filter((t) => t.checked).length], [9, 2])
  const file = body.find((b) => b._type === 'file')!
  const asset = q(`*[_id == "${file.asset!._ref}"][0]{ originalFilename, private }`, 'raw') as { originalFilename: string; private?: boolean }
  assert.equal(asset.originalFilename, 'onboarding-checklist.pdf')
})

test('TES-723: the guide page "Page layout" holds a breadcrumb, columns, buttons, an equation and toggle headings', () => {
  const page = q('*[_id == "guide-page-layout"][0]{ parent, body }') as { parent: { _ref: string }; body: { _type: string; style?: string; toggle?: boolean; columns?: { body?: unknown[] }[]; latex?: string; label?: string; link?: { kind: string; reference?: { _ref: string }; href?: string } }[] }
  assert.equal(page.parent._ref, 'guide-editing')
  const kinds = page.body.map((b) => (b._type === 'block' ? `${b.style}${b.toggle ? '+toggle' : ''}` : b._type))
  assert.equal(kinds[0], 'breadcrumb', kinds.join())
  for (const k of ['columns', 'equation', 'button', 'h2+toggle', 'h3+toggle']) assert.ok(kinds.includes(k), `${k} in ${kinds.join()}`)
  const columns = page.body.find((b) => b._type === 'columns')!
  assert.equal(columns.columns!.length, 2)
  assert.ok(columns.columns!.every((c) => c.body?.length), 'both columns have text')
  const buttons = page.body.filter((b) => b._type === 'button')
  assert.deepEqual(buttons.map((b) => [b.link!.kind, b.link!.reference?._ref ?? b.link!.href]), [['internal', 'guide-drafts'], ['external', 'https://separe.dev/docs']])
  assert.match(page.body.find((b) => b._type === 'equation')!.latex!, /\\frac\{w\}\{200\}/)
  // The website's query: the breadcrumb's trail from the page tree, the button's target guide page.
  const r = q('*[_id == "guide-page-layout"][0]{ "body": body[]{ _type, _type == "breadcrumb" => { "trail": separe::ancestors(^._id){ title }, "current": ^.title }, _type == "button" => { "guideSlug": select(link.reference->_type == "guide" => link.reference->slug.current) } } }') as { body: { _type: string; trail?: { title: string }[]; current?: string; guideSlug?: string | null }[] }
  const crumb = r.body.find((b) => b._type === 'breadcrumb')!
  assert.deepEqual([crumb.trail!.map((t) => t.title), crumb.current], [['Editing content'], 'Page layout'])
  assert.equal(r.body.find((b) => b._type === 'button')!.guideSlug, 'drafts')
  // The handbook offers the same blocks from "/".
  const handbook = app.schemas.get(pid).get('handbook')!.fields.find((f) => f.name === 'body')!.of!.map((m) => m.type)
  for (const t of ['columns', 'equation', 'button', 'breadcrumb']) assert.ok(handbook.includes(t), t)
})

test('TES-522: Meeting notes shows a linked view filtered by This page (its own sub-pages)', () => {
  const views = new ViewService(app)
  for (const [page, view, n] of [['meeting-notes', 'meeting-notes', 3]] as const) {
    const blocks = q(`*[_id == "handbook-${page}"][0].body[_type == "databaseView"]`) as { _key: string; view: string; filter?: { value?: unknown }[] }[]
    assert.equal(blocks.length, 1, page)
    assert.equal(blocks[0].view, view)
    assert.equal(blocks[0].filter?.[0]?.value, '@page')
    const r = views.rows(ctx, view, { page: `handbook-${page}`, block: blocks[0]._key })
    assert.equal(r.total, n, `${page}: ${JSON.stringify(r.rows.map((x) => x.title))}`)
    assert.ok(!r.warnings, JSON.stringify(r.warnings))
  }
})

test('TES-482: handbook templates (one with child pages), the type\'s default, a view\'s own and a weekly repeat that is off', () => {
  const list = templates(app).list(ctx, { type: 'handbook' })
  assert.deepEqual(list.templates.map((t) => t.title).sort(), ['Handbook page', 'Meeting notes', 'Post brief', 'Project brief', 'Weekly report'])
  assert.equal(list.defaults.handbook, 'handbook-template-page')
  const brief = list.templates.find((t) => t.title === 'Project brief')!
  assert.equal(brief.pages, 4)
  assert.deepEqual(brief.preview.children, ['Scope', 'Risks', 'Plan'])
  assert.deepEqual(list.templates.find((t) => t.title === 'Meeting notes')!.placeholders, ['@me', '@today'])
  assert.ok(list.templates.every((t) => t.description && t.icon && t.status === 'published'), 'each has a description and an icon, and is published')
  // Templates are in no page tree, view, count or website query.
  assert.equal(q('count(*[_type == "handbook" && _template == true])', 'raw'), 0)
  assert.ok(!(q('*[_type == "handbook"]._id', 'raw') as string[]).some((id) => id.includes('template-')))
  assert.equal(new ViewService(app).get(ctx, 'meeting-notes').template, 'handbook-template-meeting-notes')
  // A page from the default template (a dry run): valid, with the template's child pages for the brief.
  const r = templates(app).use(ctx, 'handbook-template-project-brief', { dryRun: true, attributes: { title: 'Spring campaign' } })
  assert.equal(r.dryRun, true)
  assert.equal(r.results.length, 4)
  assert.ok(r.validation.every((v) => v.valid), JSON.stringify(r.validation.filter((v) => !v.valid)))
  if (moduleEnabled(app, 'automations', pid)) {
    const a = automations(app).get(ctx, 'weekly-editorial-notes') as { enabled?: boolean; draft?: { trigger?: { type?: string }; steps?: { type?: string }[] } }
    assert.equal(a.enabled, false, 'off until someone turns it on')
    assert.equal(a.draft?.trigger?.type, 'schedule')
    assert.equal(a.draft?.steps?.[0]?.type, 'content.from_template')
  }
})

test('TES-482 (N2), TES-828: handbook pages with backlog items show the open-item count (a rollup), the next due date and an Overdue flag (a formula)', async () => {
  const views = new ViewService(app)
  // The Open work view filters and sorts on computed properties: pages with open backlog items, the earliest due first.
  const open = views.rows(ctx, 'open-work', { limit: 50 })
  assert.ok(!open.warnings, JSON.stringify(open.warnings))
  const byId = Object.fromEntries(open.rows.map((r) => [r._id, r.values]))
  assert.deepEqual(open.rows.map((r) => r._id), ['handbook-technical-seo', 'handbook-publishing-schedule', 'handbook-internal-linking'])
  assert.deepEqual([byId['handbook-technical-seo'].openItems, byId['handbook-technical-seo'].overdue], [2, true])
  assert.deepEqual([byId['handbook-internal-linking'].openItems, byId['handbook-internal-linking'].overdue], [2, false])
  assert.equal(byId['handbook-publishing-schedule'].overdue, true)
  // A page whose backlog items are all done has no open item; the page shows its items as the other side of `page`.
  const alt = views.rows(ctx, 'all-pages', { limit: 200, view: { type: 'handbook', name: 'x', columns: ['openItems', 'overdue', 'backlog'] } }).rows.find((r) => r._id === 'handbook-alt-text')!
  assert.deepEqual([alt.values.openItems, alt.values.overdue, (alt.values.backlog as unknown[]).length], [0, false, 2])
  // The backlog has a board by status; the computed fields compile once per schema version.
  assert.deepEqual(views.rows(ctx, 'backlog-board', {}).groups?.map((g) => [g.value, g.count]), [['todo', 3], ['doing', 2], ['done', 3], [null, 0]])
  // Every backlog item has text: a heading and at least three blocks of notes.
  for (const t of q('*[_type == "backlogItem"]{ _id, "blocks": count(notes), "headings": count(notes[style == "h2"]) }') as { _id: string; blocks: number; headings: number }[]) assert.ok(t.blocks >= 3 && t.headings >= 1, t._id)
  const handbook = app.schemas.get(pid).get('handbook')!
  assert.deepEqual(['openItems', 'nextItemDue', 'overdue'].map((n) => (handbook.fields.find((f) => f.name === n) as { returns?: string }).returns), ['number', 'date', 'boolean'])
  // 0.93: Overdue binds the rollup it names once, and its today is the project's (separe::now()).
  const overdue = (handbook.fields.find((f) => f.name === 'overdue') as { groq: string }).groq
  assert.match(overdue, /^\(@\{\.\.\., "nextItemDue": .*\}\{"overdue": defined\(nextItemDue\) && nextItemDue < string::split\(separe::now\(\), "T"\)\[0\]\}\.overdue\)$/)
  // The type builder shows the handbook's body options as switches.
  const def = app.schemas.get(pid).def.types.find((x) => x.name === 'handbook') as unknown as Json
  assert.deepEqual([mentionsOf(def).documents, mentionsOf(def).people, syncedBlocksOf(def).on, syncedBlocksOf(def).to], [true, true, true, ['snippet']])
  // Anonymous readers and the website see neither the backlog nor the pages (both types are private).
  assert.equal(q('count(*[_type == "backlogItem"])'), 8)
  const web = await createHttpApp(app).request(`http://localhost/p/${pid}/v1/data/query/production?query=${encodeURIComponent('count(*[_type == "backlogItem"])')}`)
  assert.equal(((await web.json()) as { result: number }).result, 0)
})

test('TES-725: the project dashboard is arranged: Overview (Today, Blog) and Site health as tabs, with the generic widgets on the demo\'s saved views', async () => {
  const place = { scope: 'project' as const, id: pid, principal: ctx.access.principal, person: owner.id, superadmin: true, project: app.project(pid), projectAccess: ctx.access, dataset: ctx.ds }
  const svc = new Dashboards(app)
  const overview = svc.view(place)
  // TES-817 (K2): two tabs; Site health is for developers, and the owner sees both.
  assert.deepEqual(overview.tabs.map((t) => [t.key, t.title, t.roles]), [['overview', 'Overview', []], ['site-health', 'Site health', ['developer']]])
  const health = svc.view(place, 'site-health')
  const v = { ...overview, sections: [...overview.sections, ...health.sections], widgets: [...overview.widgets, ...health.widgets] }
  assert.equal(v.dashboard.custom, true)
  // 0.135: defined in code (deployed as examples/next-site's separe.config.ts does; test/skills.test.ts compares the
  // two): read-only in the Studio.
  assert.deepEqual([v.dashboard.owner, v.dashboard.editable], ['code', false])
  assert.deepEqual(v.sections.map((s) => s.title), [null, 'Today', 'Blog', null])
  // The Intro opens the Overview: what the Demo site is, its picture and two buttons.
  assert.deepEqual(v.sections[0].widgets.map((w) => `${w.id}:${w.width}`), ['intro:12'])
  const intro = await svc.data(place, 'intro', v.sections[0].widgets[0].settings) as { data: { title: string; image: { id: string; alt: string } | null; ctas: { url: string; primary: boolean }[] } }
  assert.match(intro.data.title, /Demo site/)
  // The drawn picture has the same bytes on every run, so the id in the code (and examples/next-site) resolves.
  assert.ok(intro.data.image, `the intro image ${v.sections[0].widgets[0].settings.image} is in the media library`)
  assert.match(intro.data.image.alt, /Studio and the website/)
  assert.deepEqual(intro.data.ctas.map((c) => [c.url, c.primary]), [['content/post', true], ['media', false]])
  const blog = v.sections[2].widgets.map((w) => `${w.id}:${w.width}`)
  assert.deepEqual(blog, ['content-stats:12', 'query:3', 'query:3', 'query:6', 'query:6', 'query:6', 'view:12'])
  for (const id of ['intro', 'getting-started', 'publish-blockers', 'text', 'recently-edited', 'tasks', 'submissions', 'api', 'activity', 'health', 'backups', 'webhook-deliveries', 'seo.score', 'seo.ai-visibility', 'content-stats', 'upcoming', 'comments-for-you', 'site-status', 'agent-activity']) assert.ok(v.widgets.some((w) => w.id === id), id)
  // TES-801: Today is editor first, and Quick links are off (the edit mode adds them).
  assert.deepEqual(v.sections[1].widgets.map((w) => w.id), ['tasks', 'recently-edited', 'text', 'submissions', 'upcoming', 'comments-for-you', 'getting-started', 'publish-blockers'])
  assert.ok(!v.widgets.some((w) => w.id === 'quick-links'))
  // The stored definition passes the same checks an admin's save does (every view it names exists and is shared).
  const asDefinition = (sections: typeof v.sections) => sections.map((s) => ({ key: s.key, ...(s.title ? { title: s.title } : {}), widgets: s.widgets.map((w) => ({ key: w.key, widget: w.id, width: w.width, ...(w.itemTitle ? { title: w.itemTitle } : {}), settings: w.settings })) }))
  assert.doesNotThrow(() => svc.checkDefinition(place, { tabs: [{ key: 'overview', title: 'Overview', sections: asDefinition(overview.sections) }, { key: 'site-health', title: 'Site health', roles: ['developer'], sections: asDefinition(health.sections) }] }))
  // The generic widgets read the demo's posts.
  const item = (key: string) => v.widgets.find((w) => w.key === key)!
  const posts = await svc.data(place, 'query', item('posts').settings) as { data: { total: number } }
  assert.ok(posts.data.total >= 5, 'the number of posts')
  const chart = await svc.data(place, 'query', item('by-category').settings) as { data: { chart: { buckets: unknown[] } } }
  assert.ok(chart.data.chart.buckets.length >= 2, 'posts per category')
  const latest = await svc.data(place, 'query', item('latest').settings) as { data: { rows: unknown[]; columns: string[] } }
  assert.equal(latest.data.rows.length, 5)
  const calendar = await svc.data(place, 'view', item('calendar').settings) as { data: { view: { kind: string } } }
  assert.equal(calendar.data.view.kind, 'calendar')
  assert.match((await svc.data(place, 'text', item('note').settings) as { data: { text: string } }).data.text, /This week/)
  // TES-817: the purpose widgets read the demo: posts, authors and categories at a glance.
  const stats = await svc.data(place, 'content-stats', item('stats').settings) as { data: { types: { type: string; total: number; created: number; series: number[]; change: number | null }[] } }
  assert.deepEqual(stats.data.types.map((t) => t.type), ['post', 'author', 'category'])
  assert.ok(stats.data.types[0].total >= 5)
  // TES-849: the blog was written over the last weeks (seed.ts demoCreatedAt), so the posts' sparkline is not one bar,
  // and authors created in the period before give the tile a change.
  const [postStats, authorStats] = stats.data.types
  assert.ok(postStats.series.filter((n) => n > 0).length >= 4, `posts over the period: ${postStats.series}`)
  assert.ok(authorStats.created < authorStats.total && authorStats.change! > 0, 'some authors are older than the period: a change against it')
  // TES-817: the demo project's use case is a website (sites, public posts with a slug, the SEO plugins, webhooks).
  assert.equal(svc.templates(place).useCases.primary, 'website')
  // The demo server runs without the example plugins: their widget is not there.
  assert.ok(!v.widgets.some((w) => w.id === 'reading-time.longest-reads'))
  // An editor (Mira) sees the Overview tab only (Today and Blog), and none of the technical widgets.
  const mira = app.admin.userByEmail('mira@example.com')!
  const miraAccess = app.identity.access({ kind: 'user', user: mira } as never, pid)
  const e = svc.view({ ...place, principal: miraAccess.principal, person: mira.id, superadmin: false, projectAccess: miraAccess })
  assert.equal(e.dashboard.editable, false)
  assert.deepEqual(e.tabs, [{ key: 'overview', title: 'Overview' }])
  assert.ok(!e.widgets.some((w) => ['activity', 'health', 'backups', 'webhook-deliveries'].includes(w.id)))
  assert.ok(e.widgets.some((w) => w.id === 'query') && e.widgets.some((w) => w.id === 'view'))
  // The instance dashboard is the built-in one.
  assert.deepEqual(svc.view({ ...place, scope: 'instance', id: null }).widgets.map((w) => w.id), ['server-setup', 'instance-health', 'backups', 'storage', 'updates'])
})

test('TES-817 (K3): the Demo organization arranged its home (Home for everyone, a checklist for developers) and saved Editorial desk', async () => {
  const { Dashboards } = await import('../src/dashboards/service.ts')
  const { orgCaller } = await import('../src/organizations/access.ts')
  const { DEMO_ORG_NOTE } = await import('../src/cli/seed/dashboard.ts')
  const svc = new Dashboards(app)
  const oid = app.identity.orgs.ofProject(pid)!
  const owner = app.admin.userByEmail(DEMO_ADMIN.email)!
  const ownerP = { kind: 'user', user: owner } as never
  const org = { scope: 'organization' as const, id: oid, principal: ownerP, person: owner.id, superadmin: true, organization: orgCaller(app, ownerP, oid) }
  const v = svc.view(org)
  assert.deepEqual([v.dashboard.custom, v.dashboard.editable], [true, true])
  assert.deepEqual(v.tabs.map((t) => t.key), ['home', 'developers'])
  assert.deepEqual(v.widgets.map((w) => w.id), ['intro', 'projects', 'attention', 'usage', 'text', 'activity'])
  assert.equal(v.widgets[4].settings.text, DEMO_ORG_NOTE)
  // The Intro: what the organization holds, in the brand tone, no image; its first button opens the Demo site.
  const intro = await svc.data(org, 'intro', v.widgets[0].settings) as { data: { tone: string; image: unknown; body: string; ctas: { url: string }[] } }
  assert.deepEqual([intro.data.tone, intro.data.image, intro.data.ctas[0].url], ['brand', null, `/p/${pid}/production`])
  for (const name of ['Company website', 'News magazine', 'Product docs', 'Team wiki', 'Agent knowledge base', 'Careers site', 'Shop content', 'Real estate']) assert.ok(intro.data.body.includes(name), name)
  // A member of the organization (Mira) sees Home only, without Usage.
  const mira = app.admin.userByEmail('mira@example.com')!
  const miraP = { kind: 'user', user: mira } as never
  const m = svc.view({ ...org, principal: miraP, person: mira.id, superadmin: false, organization: orgCaller(app, miraP, oid) })
  assert.deepEqual([m.tabs.map((t) => t.key), m.dashboard.editable], [['home'], false])
  // The saved template: every project of the organization offers it, built for that project.
  const place = { scope: 'project' as const, id: pid, principal: ownerP, person: owner.id, superadmin: true, project, projectAccess: app.identity.access(ownerP, pid), dataset: app.dataset(project) }
  const t = svc.templates(place)
  const desk = t.templates.find((x) => x.id === 'editorial-desk') as { saved?: boolean; widgets: number } | undefined
  assert.ok(desk?.saved && desk.widgets >= 10, 'Editorial desk, saved from the Overview tab')
  assert.ok(!JSON.stringify((desk as { definition?: unknown }).definition).includes('"intro"'), 'a template leaves the Intro out: it introduces the Demo site')
  assert.equal(t.saveable, true)
})

test('TES-551: layered instructions: an instance default, the project voice, a dataset rule, one for the assistant only, auto and on-request ones', async () => {
  const { compile } = await import('../src/ai/compiler.ts')
  const { builtinAgent } = await import('../src/ai/agents.ts')
  const helper = builtinAgent(app, pid, 'assistant')
  assert.deepEqual([helper.name, helper.enabled], ['Demo assistant', true])
  const sources = (dataset: string, surface: 'assistant' | 'action', task = {}) => {
    const c = compile({ app, project, surface, dataset, agent: surface === 'assistant' ? helper : null, platform: { text: 'P' }, catalog: true, task })
    return { segs: Object.fromEntries(c.segments.map((s) => [s.id, s.sources.map((x) => `${x.level}:${x.slug}`)])), context: c.context.flatMap((x) => x.sources.map((s) => `${s.level}:${s.slug}`)) }
  }
  const prod = sources('production', 'assistant', { type: 'post' })
  assert.deepEqual(prod.segs.inherited, ['instance:plain-language', 'project:brand-voice', 'project:assistant-answers'])
  assert.equal(prod.segs.agent, undefined, 'TES-966: the assistant has no instructions of its own')
  assert.ok(prod.segs.style, 'TES-944: Write like a person is on in the demo')
  assert.deepEqual(prod.segs.catalog, ['project:press-release'])
  assert.deepEqual(prod.context, ['project:blog-posts'], 'the auto instruction for blog posts')
  assert.deepEqual(sources('staging', 'action').segs.inherited, ['instance:plain-language', 'project:brand-voice', 'dataset:staging-content'], 'the staging dataset has its own rule')
  assert.ok(!sources('production', 'action').segs.inherited.includes('project:assistant-answers'), 'it is the assistant\'s only')
})

test('TES-777: the persona SEO writer of the project, with an instruction that applies only while it is picked', async () => {
  const { compile } = await import('../src/ai/compiler.ts')
  const { personasAt, pickPersona } = await import('../src/ai/personas.ts')
  const view = personasAt(app, { projectId: pid })
  assert.deepEqual(view.personas.map((p) => p.id), ['separe', 'short', 'detailed', 'technical', 'seo-writer'])
  assert.equal(view.default, 'separe')
  const seo = pickPersona(view, { requested: 'seo-writer' })
  assert.equal(seo.starters?.length, 3)
  const slugs = (persona: typeof seo) => compile({ app, project, surface: 'assistant', dataset: 'production', platform: { text: 'P' }, persona }).segments.flatMap((s) => s.sources.map((x) => x.slug ?? x.level))
  assert.ok(slugs(seo).includes('persona-seo-writer'))
  assert.ok(!slugs(pickPersona(view, {})).includes('persona-seo-writer'))
})

test('TES-551 (M2): one custom agent, off, with a small budget and limits, its own credential and instructions', async () => {
  const { getAgent } = await import('../src/ai/agents.ts')
  const { customView, agentCredential } = await import('../src/ai/custom-agents.ts')
  const a = getAgent(app, pid, 'seo-reviewer')
  assert.deepEqual([a.kind, a.enabled, a.role, a.autonomy], ['custom', false, 'contributor', 'approve'])
  assert.deepEqual(a.budget, { limitUsd: 1, period: 'day' })
  assert.equal(a.limits.maxRunUsd, 0.2)
  assert.equal(a.limits.runsPerDay, 5)
  assert.ok(a.tools.deny?.includes('delete_document'))
  assert.ok(agentCredential(app, a), 'its own credential')
  assert.match(customView(app, a, ctx.access).instructions ?? '', /SEO title/)
  // TES-551 (M3): an external token linked to it, refused while the agent is off.
  const { DEMO_LINKED_TOKEN } = await import('../src/cli/seed.ts')
  const linked = app.admin.tokens(pid).find((t) => t.label === DEMO_LINKED_TOKEN)!
  assert.equal(linked.actsAsAgentId, a.id)
  assert.throws(() => app.identity.access({ kind: 'token', token: linked }, pid), (e: any) => e.code === 'ai_agent_disabled')
})

test('TES-551 (M4, M5): a proposed instruction of the Demo agent waits for review; the custom agent has an eval case', async () => {
  const { instructionStore } = await import('../src/ai/instructions/service.ts')
  const { evalStore } = await import('../src/ai/evals/store.ts')
  const { getAgent } = await import('../src/ai/agents.ts')
  const { compile } = await import('../src/ai/compiler.ts')
  const p = instructionStore(app).bySlug('project', pid, 'headlines-in-sentence-case')!
  assert.equal(p.status, 'pending')
  assert.equal(p.origin, 'agent')
  assert.match(p.proposal?.reason ?? '', /sentence case/)
  assert.ok(!compile({ app, project, surface: 'assistant', dataset: 'production', platform: { text: 'P' } }).segments.some((s) => s.text.includes('sentence case')), 'in no prompt until accepted')
  const cases = evalStore(app).cases(pid, getAgent(app, pid, 'seo-reviewer').id)
  assert.equal(cases.length, 1)
  assert.deepEqual(cases[0].checks.map((c) => c.kind), ['tool_called', 'tool_not_called', 'max_tool_calls', 'judge'])
  // TES-551: the built-in assistant has an eval case too.
  const { DEMO_ASSISTANT_EVAL_CASE } = await import('../src/cli/seed.ts')
  const mine = evalStore(app).cases(pid, getAgent(app, pid, 'assistant').id)
  assert.deepEqual(mine.map((c) => c.title), [DEMO_ASSISTANT_EVAL_CASE])
  assert.deepEqual(mine[0].checks.map((c) => c.kind), ['proposed', 'tool_not_called', 'max_tool_calls'])
})

test('TES-773: the SEO reviewer has a standing goal, off, with a stored report of the posts that miss it', async () => {
  const { getAgent } = await import('../src/ai/agents.ts')
  const { listGoals, getReport } = await import('../src/ai/goals/service.ts')
  const { DEMO_GOAL } = await import('../src/cli/seed.ts')
  const a = getAgent(app, pid, 'seo-reviewer')
  const { goals } = listGoals(app, ctx.access, a)
  const g = goals.find((x) => x.title === DEMO_GOAL)!
  assert.ok(g, 'the goal')
  assert.deepEqual([g.enabled, g.mode, g.check.kind, g.events], [false, 'dry_run', 'query', ['document.published']])
  const r = g.lastReport!
  assert.ok(r, 'a stored report')
  assert.equal(r.status, 'ok', JSON.stringify(r.error))
  assert.ok(r.examined > 0 && r.missing > 0, `posts miss it: ${r.missing} of ${r.examined}`)
  assert.equal(r.plan?.autonomy, 'suggest')
  assert.equal(r.plan?.blocked?.code, 'ai_agent_disabled', 'the fixes wait until the agent is on')
  const full = getReport(app, ctx.access, a, g.id, r.id).report
  assert.equal(full.documents.length, r.missing)
  assert.ok(full.documents.every((d) => d.type === 'post'))
})

test('TES-772, TES-773: agent work: trust and quiet hours, a goal that proposes fixes, a replay of a run', async () => {
  const { getAgent } = await import('../src/ai/agents.ts')
  const { listGoals } = await import('../src/ai/goals/service.ts')
  const { RunStore } = await import('../src/ai/runtime/store.ts')
  const { DEMO_TRUST, DEMO_QUIET_HOURS, DEMO_PROPOSE_GOAL, DEMO_REPLAY_INSTRUCTIONS } = await import('../src/cli/seed/agent-work.ts')
  const a = getAgent(app, pid, 'seo-reviewer')
  assert.deepEqual([a.trust, a.quietHours, a.enabled], [DEMO_TRUST, DEMO_QUIET_HOURS, false])
  const g = listGoals(app, ctx.access, a).goals.find((x) => x.title === DEMO_PROPOSE_GOAL)!
  assert.deepEqual([g.enabled, g.mode, g.events], [false, 'propose', ['document.published', 'goal.issues_found']])
  const chief = getAgent(app, pid, 'editor-in-chief')
  const runs = new RunStore(app.admin.db)
  const original = runs.list(pid, { agentId: chief.id }).find((r) => !r.parentRunId && !r.replayOf)!
  const [replay] = runs.list(pid, { replayOf: original.id })
  assert.ok(replay, 'the run has a replay')
  assert.equal(replay.status, 'succeeded')
  assert.equal(replay.dryRun, true)
  assert.deepEqual(replay.origin && replay.origin.kind === 'replay' ? [replay.origin.mode, replay.origin.instructions] : null, ['dry_run', DEMO_REPLAY_INSTRUCTIONS])
  // TES-844: the ready agents of the template gallery, filled in for the Demo site.
  const { listAgentTemplates } = await import('../src/ai/agent-gallery.ts')
  const gallery = new Map(listAgentTemplates(app, ctx.access).map((t) => [t.id, t]))
  assert.equal(gallery.size, 6)
  assert.deepEqual(gallery.get('seo-reviewer')!.agent?.writes, ['post'])
  const tr = gallery.get('translator')!
  assert.deepEqual([tr.issues, tr.params.find((x) => x.name === 'from')?.value], [[], 'en'])
})

test('TES-771: the review inbox has a finished run of the SEO reviewer with proposals to decide, and the proposed instruction', async () => {
  if (!moduleEnabled(app, 'agents', pid)) return
  const { tasks } = listTasks(app, ctx.access, { status: 'open', kind: ['ai_proposal', 'ai_instruction'], full: true })
  const props = tasks.filter((t) => t.kind === 'ai_proposal' && (t.details as { run?: { task?: string } }).run?.task?.startsWith('Check the SEO title'))
  assert.deepEqual(props.map((t) => t.document?.id).sort(), ['hello-world', 'type-for-long-articles'])
  assert.ok(props.every((t) => t.canDecide), 'the owner may decide them')
  const long = props.find((t) => t.document?.id === 'type-for-long-articles')!
  assert.deepEqual(((long.details as { view: { changes: { path: string }[] } }).view.changes).map((c) => c.path), ['seo.metaTitle', 'seo.metaDescription', 'excerpt'])
  const hello = props.find((t) => t.document?.id === 'hello-world')!
  const image = (hello.details as { view: { changes: { path: string; after: { asset?: { _ref: string } } }[] } }).view.changes.find((c) => c.path === 'seo.ogImage')
  assert.ok(image?.after.asset?._ref, 'the share image is an image proposal')
  assert.ok((hello.details as { refs?: Record<string, { url?: string }> }).refs?.[image!.after.asset!._ref]?.url, 'the inbox shows its thumbnail')
  assert.ok(tasks.some((t) => t.kind === 'ai_instruction' && t.title === 'Headlines in sentence case'), 'the proposed instruction waits in Needs you too')
  // The run's timeline: each proposal is a finished step, not one the run's end closed as an error.
  const { RunStore } = await import('../src/ai/runtime/store.ts')
  const runs = new RunStore(app.admin.db)
  const run = runs.list(pid, {}).find((r) => r.task?.startsWith('Check the SEO title'))
  const steps = run ? runs.steps(run.id).filter((x) => x.name === 'propose_edit') : []
  assert.equal(steps.length, 2, 'two proposal steps')
  assert.ok(steps.every((x) => x.status === 'ok' && !x.error && x.summary?.startsWith('Proposed')), JSON.stringify(steps))
})

test('TES-771: the Inbox: updates of every kind (one read, one snoozed), a followed saved view and an approval rule', async () => {
  const { subscriptionsOf } = await import('../src/inbox/jobs.ts')
  const up = inboxList(app, ctx.access, { tab: 'updates', limit: 200 })
  const kinds = new Set(up.items.filter((x) => x.source === 'notification').map((x) => x.kind))
  for (const k of ['review.requested', 'agents.escalated', 'agents.goals', 'automations.failed']) assert.ok(kinds.has(k), k)
  for (const k of ['review.waiting', 'review.reminder']) assert.ok(!kinds.has(k), `TES-879: ${k} notifies by email and chat, its task waits in Needs you`)
  assert.ok(up.items.some((x) => x.kind === 'agents.goals' && x.readAt), 'one is read')
  const failed = up.items.filter((x) => x.kind === 'automations.failed')
  assert.ok(failed.some((x) => x.summary === 'Step: Fail the run'), `the failed step by its title: ${failed.map((x) => x.summary).join(' | ')}`)
  const snoozed = inboxList(app, ctx.access, { tab: 'updates', snoozed: true })
  assert.ok(snoozed.items.some((x) => x.kind === 'views.matched'), 'the saved view match is snoozed until tomorrow')
  assert.deepEqual(subscriptionsOf(app, ctx.access).map((x) => x.viewId), ['reading-list'])
  const rules = app.project(pid).settings.approvals?.rules ?? []
  assert.equal(rules[0]?.count, 2)
  assert.deepEqual(rules[0]?.actions, ['publish'])
  // TES-890: a rule of the organization holds in the project too.
  const { inheritedRules } = await import('../src/inbox/rules.ts')
  assert.deepEqual(inheritedRules(app, { scope: 'project', projectId: pid }).map((r) => [r.level, r.id, r.hold]), [['organization', 'agents-ask-for-policies', true]])
})

test('TES-584: client projects are reviewed before they are published, and the editor\'s request waits for the owner', async () => {
  const { DEMO_PROJECTS } = await import('../src/cli/seed/projects.ts')
  const rule = app.project(pid).settings.approvals?.rules.find((r) => r.review)
  assert.deepEqual([rule?.id, rule?.types], ['review-client-projects', ['project']])
  const t = listTasks(app, ctx.access, { status: 'open' }).tasks.find((x) => x.kind === 'publish_review')!
  assert.deepEqual([t.document?.id, t.canDecide, t.requestedBy?.label], [DEMO_PROJECTS[1], true, 'Mira Novak'])
  assert.deepEqual((t.details as { changedFields: string[] }).changedFields.sort(), ['summary', 'title', 'year'])
  assert.equal((app.content.documentInfo(ctx, DEMO_PROJECTS[1]).review as { state: string }).state, 'open')
  assert.throws(() => app.content.actions(ctx, [{ actionType: 'publish', id: DEMO_PROJECTS[1] }], { dryRun: true }), (e: any) => e.code === 'review_required')
  // TES-973: the rule holds taking one down too.
  assert.equal(rule?.takedown, true)
  assert.throws(() => app.content.actions(ctx, [{ actionType: 'unpublish', id: DEMO_PROJECTS[0] }], { dryRun: true }), (e: any) => e.code === 'review_required' && e.details.action === 'unpublish')
})

test('TES-879: one count on the demo: Needs you is its list (tasks, threads and direct asks), Updates have no number', async () => {
  const { inboxCounts, myWork } = await import('../src/inbox/service.ts')
  const counts = inboxCounts(app, ctx.access)
  const needs = inboxList(app, ctx.access, { tab: 'needs', limit: 200 })
  const updates = inboxList(app, ctx.access, { tab: 'updates', limit: 200 })
  assert.ok(counts.needs > 0, 'something needs the demo admin')
  assert.equal(counts.needs, needs.total, 'Needs you: the count is the list')
  assert.equal(counts.needs, counts.tasks + counts.threads + counts.asks)
  assert.equal(counts.tasks, needs.items.filter((x) => x.source === 'task').length)
  assert.ok(counts.asks >= 2, 'the demo has a review request and an agent question waiting for the admin')
  for (const k of ['review.requested', 'agents.escalated']) assert.ok(needs.items.some((x) => x.kind === k && !x.readAt), k)
  assert.equal(myWork(app, ctx.access, app.project(pid)).waiting, counts.needs, 'My work says the same number')
  assert.equal(counts.updates, updates.items.filter((x) => !x.readAt && !ASK_KINDS.has(x.kind)).length, 'unread news: no ask, no number, the bell\'s dot')
  assert.ok(updates.total > counts.updates, 'Updates lists read rows too')
})

test('TES-551 (M6): two workflow recipes (agents off, a draft automation) and a finished delegation tree', async () => {
  const { getAgent } = await import('../src/ai/agents.ts')
  const { RunStore } = await import('../src/ai/runtime/store.ts')
  const { DEMO_TREE_TASK } = await import('../src/cli/seed.ts')
  for (const slug of ['writer', 'reviewer', 'editor-in-chief']) assert.equal(getAgent(app, pid, slug)?.enabled, false, slug)
  assert.equal(getAgent(app, pid, 'researcher')?.enabled, true, 'TES-828: the Researcher is on (a viewer: it changes nothing)')
  assert.equal(getAgent(app, pid, 'editor-in-chief')!.limits.maxDelegations, 3)
  if (moduleEnabled(app, 'automations', pid)) {
    const a = automations(app).get(ctx, 'research-write-review') as { enabled?: boolean; draft?: { steps?: { type?: string }[] } }
    assert.equal(a.enabled, false)
    assert.deepEqual(a.draft?.steps?.map((x) => x.type), ['ai.agent', 'ai.agent', 'ai.agent', 'approval'])
  }
  const runs = new RunStore(app.admin.db)
  const root = runs.list(pid, { agentId: getAgent(app, pid, 'editor-in-chief')!.id }).find((r) => r.task === DEMO_TREE_TASK && !r.replayOf)! // TES-772: not its replay
  assert.equal(root.status, 'succeeded')
  const children = runs.children(root.id)
  assert.equal(children.length, 2)
  assert.ok(children.every((c) => c.status === 'succeeded' && c.rootRunId === root.id && c.depth === 1))
  assert.ok(runs.treeSpend(root.id).spentUsd > 0.01)
  // TES-772: the run timeline: model calls with their AI log entry and cost, each delegation names its run, the report.
  const { callsOfRun } = await import('../src/ai/log.ts')
  const { runReport } = await import('../src/ai/runtime/report.ts')
  const steps = runs.steps(root.id)
  assert.deepEqual(steps.map((x) => x.kind), ['model', 'tool', 'tool', 'model'])
  assert.deepEqual(steps.filter((x) => x.name === 'delegate_to_agent').map((x) => x.childRunId).sort(), children.map((c) => c.id).sort())
  assert.ok([...callsOfRun(app, root.id).values()].every((c) => (c.costUsd ?? 0) > 0), 'each model call has its cost')
  assert.ok(runs.steps(children[0].id).some((x) => x.read && x.summary === '3 documents'))
  assert.equal(runReport(app.admin.db, runs, root).outcome, 'nothing')
})

test('TES-828: the AI area has a history: calls of the last two weeks, the Researcher on with runs, one assistant conversation', async () => {
  if (!moduleEnabled(app, 'ai', pid)) return
  const { listAiCalls, aiUsage } = await import('../src/ai/log.ts')
  const { RunStore } = await import('../src/ai/runtime/store.ts')
  const { runReport } = await import('../src/ai/runtime/report.ts')
  const { ConversationStore } = await import('../src/ai/assistant/store.ts')
  const { getAgent } = await import('../src/ai/agents.ts')
  const { DEMO_AGENT_ON, DEMO_RESEARCH_TASKS, DEMO_CONVERSATION, DEMO_PAUSED_TASK, DEMO_TAKEN_OVER_TASK, DEMO_STOPPED_TASK } = await import('../src/cli/seed/ai-history.ts')
  const now = Date.now()
  // The AI log: every feature the team uses, a provider error and a refused call, spread over the last two weeks.
  const { calls } = listAiCalls(app, { projectId: pid }, { page: 1, pageSize: 200 })
  for (const f of ['action', 'translate', 'assistant', 'agent']) assert.ok(calls.some((c) => c.feature === f), f)
  assert.ok(calls.some((c) => c.status === 'error' && c.costUsd === null), 'a failed call costs nothing')
  assert.ok(calls.some((c) => c.status === 'refused' && c.errorCode === 'ai_forbidden'), 'the translator may not use AI')
  const days = new Set(calls.map((c) => c.ts.slice(0, 10)))
  assert.ok(days.size >= 8, `calls on ${days.size} days`)
  assert.ok(calls.every((c) => Date.parse(c.ts) <= now && Date.parse(c.ts) > now - 15 * 864e5), 'within the last two weeks, none in the future')
  const usage = aiUsage(app, { projectId: pid, from: new Date(now - 30 * 864e5).toISOString(), to: new Date(now).toISOString() })
  assert.ok(usage.total.costUsd > 0.1 && usage.total.costUsd < 2, `plausible spend: ${usage.total.costUsd}`)
  // The Researcher is on and has four finished runs of its own: three answered, one failed; each with its timeline.
  const agent = getAgent(app, pid, DEMO_AGENT_ON)!
  assert.equal(agent.enabled, true)
  const runs = new RunStore(app.admin.db)
  const all = runs.list(pid, { agentId: agent.id }).filter((r) => !r.parentRunId)
  // TES-844: the demo admin paused one run and took over another; the page of each offers what comes next.
  const paused = all.find((r) => r.task === DEMO_PAUSED_TASK)!
  assert.deepEqual([paused.status, paused.waiting?.kind, paused.waiting?.by, paused.starter], ['waiting', 'paused', 'Demo Admin', `user:${owner.id}`])
  const taken = all.find((r) => r.task === DEMO_TAKEN_OVER_TASK)!
  assert.deepEqual([taken.status, taken.error?.code, taken.starter], ['cancelled', 'ai_run_taken_over', `user:${owner.id}`])
  const handover = (taken.result as { handover?: { next: { tool: string; why: string }[] } }).handover!
  assert.deepEqual(handover.next.map((n) => [n.tool, n.why]), [['get_document', 'planned']])
  assert.ok(runs.steps(taken.id).some((x) => x.kind === 'tool' && x.read), 'it read something before')
  // TES-932: one stopped at the output limit; Continue is offered on its page, with the state to go on from.
  const { canContinue } = await import('../src/ai/runtime/continue.ts')
  const { stopOf } = await import('../src/ai/runtime/turn-end.ts')
  const stopped = all.find((r) => r.task === DEMO_STOPPED_TASK)!
  assert.deepEqual([stopped.status, stopped.starter, stopOf(stopped)?.limit, canContinue(app, stopped)], ['failed', `user:${owner.id}`, 'output_tokens', true])
  assert.equal(runReport(app.admin.db, runs, stopped).outcome, 'stopped')
  assert.ok(stopped.costUsd < stopped.budgetUsd!, 'within its budget')
  const own = all.filter((r) => r !== paused && r !== taken && r !== stopped)
  assert.deepEqual(own.map((r) => r.task).sort(), [...DEMO_RESEARCH_TASKS].sort())
  assert.deepEqual(own.map((r) => r.status).sort(), ['failed', 'succeeded', 'succeeded', 'succeeded'])
  for (const r of own) {
    assert.ok(r.finishedAt && r.createdAt < r.finishedAt && Date.parse(r.createdAt) <= now - 3_600_000, `${r.id} is in the past`) // the seed's at() keeps every start an hour back at least (after midnight UTC yesterday's afternoon is under 12 h ago)
    assert.ok(runs.steps(r.id).some((x) => x.kind === 'tool' && x.read), 'it read something')
    assert.equal(runReport(app.admin.db, runs, r).outcome, r.status === 'failed' ? 'failed' : 'nothing')
  }
  // The demo admin's conversation: two turns, the handbook page cited, each answer a run with its calls.
  const conv = new ConversationStore(app.admin.db).list({ projectId: pid, userId: owner.id }, { page: 1, pageSize: 20, offset: 0, sort: 'updated', order: 'desc' }).conversations.find((c) => c.title === DEMO_CONVERSATION)!
  assert.ok(conv, 'the conversation')
  const messages = new ConversationStore(app.admin.db).messages(conv.id)
  assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant'])
  assert.ok(messages[1].citations.some((c) => c.id === 'handbook-titles-and-descriptions'))
  for (const m of messages.filter((x) => x.role === 'assistant')) {
    assert.ok(m.runId && runs.get(m.runId)?.threadId === conv.id && m.callIds.length === 2 && m.costUsd > 0, m.id)
    assert.ok(calls.filter((c) => c.messageId === m.id).length === 2, 'its calls are in the AI log')
  }
})

test('TES-1000: Craft is on, with one conversation: its plan, the draft page it made and what waits for a developer', async () => {
  if (!moduleEnabled(app, 'craft', pid)) return
  const { ConversationStore } = await import('../src/ai/assistant/store.ts')
  const { DEMO_CRAFT_CONVERSATION, DEMO_CRAFT_PAGE } = await import('../src/cli/seed/ai-history.ts')
  const store = new ConversationStore(app.admin.db)
  const listed = (surface: 'assistant' | 'craft') => store.list({ projectId: pid, userId: owner.id, surface }, { page: 1, pageSize: 20, offset: 0, sort: 'updated', order: 'desc' }).conversations
  const conv = listed('craft').find((c) => c.title === DEMO_CRAFT_CONVERSATION)!
  assert.ok(conv, 'the conversation')
  assert.ok(!listed('assistant').some((c) => c.id === conv.id), 'it is not in the panel')
  assert.deepEqual(conv.plan!.steps.map((x) => x.status), ['done', 'blocked', 'todo'])
  const answer = store.messages(conv.id)[1]
  assert.deepEqual(answer.proposals.map((p) => [p.documentId, p.status]), [[DEMO_CRAFT_PAGE, 'applied']])
  assert.ok(answer.steps.some((x) => x.tool === 'set_craft_plan'))
  // The page is a valid draft with the three sections the card names, written as AI for the person.
  const page = q(`*[_id == "drafts.${DEMO_CRAFT_PAGE}"][0]{ "sections": sections[]._type }`, 'raw')
  assert.deepEqual(page.sections, ['hero', 'steps', 'faq'])
})

test('TES-563: the links of the demo work, apart from the one that shows the check', async () => {
  const { linkIssues } = await import('../plugins/seo/server/links.js' as string)
  const user = { kind: 'user', user: app.admin.userByEmail(DEMO_ADMIN.email)! } as never
  const pctx = app.plugins.context(app.plugins.plugins.get('seo')!, app.project(pid), app.dataset(app.project(pid)), app.identity.access(user, pid))
  const found = async (site: string) => (await linkIssues(pctx, { site })).issues.map((i: any) => `${i.code} ${i.href ?? i.ref}`)
  assert.deepEqual(await found('main'), [])
  assert.deepEqual(await found('blog'), ['missing_page /events/content-summit-2026'])
})

test('the journal has its own sitemap settings; the main site uses the project\'s', async () => {
  const http = createHttpApp(app)
  const sitemap = async (site: string) => (await (await http.request(`http://localhost:4400/p/${pid}/v1/routes/production/sitemap?site=${site}`)).json()) as { url: string; priority?: number; changeFrequency?: string }[]
  const sites = app.plugins.projectSettings(project, 'seo').options?.sites as Record<string, unknown>[]
  assert.deepEqual(sites.map(({ fallbackImage: _picture, ...x }) => x), DEMO_SEO_SITES)
  const main = await sitemap('main')
  const blog = await sitemap('blog')
  const post = (list: typeof main) => list.find((e) => /\/blog\/[^/]+$/.test(e.url))!
  assert.deepEqual([post(main).priority, post(main).changeFrequency], [0.7, 'weekly'], 'main: the project\'s (permalinks.post.sitemap)')
  assert.deepEqual([post(blog).priority, post(blog).changeFrequency], [0.9, 'daily'], 'blog: its own')
  assert.ok(main.some((e) => e.url.includes('/topics/')), 'the main site lists topics')
  assert.ok(!blog.some((e) => e.url.includes('/topics/')), 'the journal leaves them out')
  // 0.98: the websites serve their sitemaps (Served from: the website); the public file list is what generateSitemaps reads.
  const pages = (await (await http.request(`http://localhost:4400/p/${pid}/v1/routes/production/sitemap/pages?site=blog&base=/sitemap`)).json()) as any
  assert.deepEqual([pages.servedFrom, pages.url, pages.files[0].url], ['website', 'http://blog.localhost:3000/sitemap.xml', 'http://blog.localhost:3000/sitemap/1.xml'])
})

test('TES-790: Preview and Presentation open the event and the policies on the Next.js example\'s own routes', async () => {
  const http = createHttpApp(app)
  const preview = async (id: string) => (await (await http.request(`http://localhost:4400/p/${pid}/v1/preview/production/doc/${id}?site=main`, { headers: { authorization: `Bearer ${seeded.agentToken}` } })).json()) as { targets: { path: string | null; pageUrl: string | null; reason?: string }[] }
  for (const [id, path] of [['field-showcase', '/events/content-summit-2026'], ['privacy-policy', '/legal/privacy-policy'], ['terms-of-use', '/legal/terms-of-use']]) {
    const [t] = (await preview(id)).targets
    assert.equal(t.reason, undefined, `${id}: ${t.reason}`)
    assert.equal(t.path, path)
    assert.equal(t.pageUrl, `http://localhost:3000${path}`)
  }
  // The German site has them under /de (the policies and the event are English; the language falls back).
  const de = (await (await http.request(`http://localhost:4400/p/${pid}/v1/preview/production/doc/privacy-policy?site=main&lang=de`, { headers: { authorization: `Bearer ${seeded.agentToken}` } })).json()) as any
  assert.equal(de.targets[0].path, '/de/legal/privacy-policy')
  // The sitemaps: the main site lists the event and the policies; the journal has no event page.
  const sitemap = async (site: string) => ((await (await http.request(`http://localhost:4400/p/${pid}/v1/routes/production/sitemap?site=${site}`)).json()) as { url: string }[]).map((e) => new URL(e.url).pathname)
  const main = await sitemap('main'), blog = await sitemap('blog')
  assert.ok(main.includes('/events/content-summit-2026') && main.includes('/legal/cookie-policy'), main.join())
  assert.ok(!blog.some((p) => p.startsWith('/events/')), 'the journal leaves the event out')
})

test('0.99 (TES-557): feeds: the blog feed with the full text, the site feed, topic and author feeds; the journal has its own title', async () => {
  const http = createHttpApp(app)
  const get = async (path: string) => { const r = await http.request(`http://localhost:4400/p/${pid}/v1/feeds/production${path}`); return { status: r.status, text: await r.text() } }
  assert.equal(moduleEnabled(app, 'feeds', pid), true)
  assert.deepEqual(project.settings.feeds, DEMO_FEEDS)
  const blog = await get('/feed?path=/blog/feed.xml&site=main')
  assert.equal(blog.status, 200, blog.text)
  assert.match(blog.text, /<atom:link href="http:\/\/localhost:3000\/blog\/feed.xml" rel="self"/)
  assert.match(blog.text, /<content:encoded>/, 'the blog feed carries the full text')
  assert.ok((blog.text.match(/<item>/g) ?? []).length >= 3)
  const site = await get('/feed.xml?site=main')
  assert.doesNotMatch(site.text, /<content:encoded>/, 'the site feed carries summaries')
  const list = JSON.parse((await get('?site=main')).text)
  assert.ok(list.feeds.some((f: any) => f.scope === 'term'), 'topic feeds')
  assert.ok(list.feeds.some((f: any) => f.scope === 'author'), 'author feeds')
  const journal = await get('/feed.xml?site=blog')
  assert.match(journal.text, /<title>Separe Journal<\/title>/)
})

test('0.100 (TES-656): a custom feed: every blog post as JSON and CSV on each website, with authors, categories, tags and the image', async () => {
  const http = createHttpApp(app)
  const get = async (path: string) => { const r = await http.request(`http://localhost:4400/p/${pid}/v1/feeds/production${path}`); return { status: r.status, type: r.headers.get('content-type'), text: await r.text() } }
  const json = await get('/custom/posts-export.json?site=main')
  assert.equal(json.status, 200, json.text)
  const rows = JSON.parse(json.text) as any[]
  assert.ok(rows.length >= 3)
  assert.ok(rows.every((r) => r.url.startsWith('http://localhost:3000/blog/') && Array.isArray(r.authors) && r.authors.length && Array.isArray(r.categories) && Array.isArray(r.tags)), JSON.stringify(rows[0]))
  assert.deepEqual(rows.find((r) => r.id === 'summit-venue-photo-story')?.authors, ['Mira Novak', 'Lena Brandt'], 'TES-569: _authors lists the co-authors, not the photos credit')
  assert.ok(rows.some((r) => r.categories.length && r.tags.length && /^http:\/\/localhost:4400\//.test(r.image ?? '')))
  const csv = await get('/at/feeds/posts-export.csv?site=main')
  assert.equal(csv.type, 'text/csv; charset=utf-8')
  assert.ok(csv.text.startsWith('id,title,url,published,authors,categories,tags,image,excerpt\r\n'))
  const journal = JSON.parse((await get('/custom/posts-export.json?site=blog')).text) as any[]
  assert.ok(journal.length >= 1 && journal.every((r) => r.url.startsWith('http://blog.localhost:3000/')))
})

test('TES-586: notes: three notebooks, eight notes (pinned, with pictures, personal, linked, followed, a reminder, a discussion, two versions)', () => {
  assert.equal(moduleEnabled(app, 'workspace.notes', pid), true)
  const svc = notes(app)
  const list = svc.list(ctx)
  assert.deepEqual(list.notebooks.map((b) => b.title), ['Clients', 'Scratchpad', 'Team']) // TES-828: no notebook named like the Personal filter
  assert.equal(list.total, 7, 'the demo admin reads seven of the eight: the editor\'s personal note is hers alone')
  assert.ok(!list.notes.some((n) => n.id === 'note-mira-draft'))
  assert.equal(list.notes[0].id, 'note-winter-launch', 'the pinned note comes first')
  const launch = svc.get(ctx, 'note-winter-launch')
  assert.equal(launch.pinned, true)
  assert.equal(launch.visibility, 'shared')
  assert.ok(launch.links.some((l) => l.id === 'hello-world'), 'linked to a post')
  assert.ok(launch.subscriberList.length >= 3, 'followed by several people')
  assert.equal(launch.reminder.pending, 1, 'a pending reminder')
  assert.ok(Date.parse(launch.reminder.next!) > Date.now())
  assert.ok(app.store.history(ctx.ds, 'note-winter-launch', 10).length >= 2, 'two versions to compare')
  const threads = comments(app).list(ctx, { documentId: 'note-winter-launch', status: 'all' }) as { threads: { comments: { reactions?: unknown[] }[] }[] }
  assert.ok(threads.threads.length >= 2 && threads.threads.some((t) => t.comments.length >= 2), 'a discussion with a reply')
  assert.ok(threads.threads.some((t) => t.comments.some((c) => (c.reactions ?? []).length)), 'and reactions')
  const mood = svc.get(ctx, 'note-spring-moodboard')
  const images = mood.body.filter((b) => (b as { _type?: string })._type === 'image') as { asset: { _ref: string } }[]
  assert.equal(images.length, 2, 'a note with pictures')
  assert.ok(images.every((i) => app.store.load(ctx.ds).get(i.asset._ref)?.private === true), 'its files are private: only a note uses them')
  // Notes are pages: icons (notebooks too), covers (a library picture, the moodboard's private palette) and properties.
  assert.deepEqual(list.notebooks.map((b) => b.icon), ['💼', '✏️', '👥'])
  assert.equal(launch.icon, '🚀')
  assert.ok(launch.cover && app.store.load(ctx.ds).get(launch.cover.asset._ref)?.private !== true, 'a cover from the media library')
  assert.deepEqual(launch.properties.map((p) => p.name), ['Status', 'Launch', 'Owner'])
  assert.equal(mood.icon, '🎨')
  assert.equal(app.store.load(ctx.ds).get(mood.cover!.asset._ref)?.private, true, 'the moodboard\'s cover is its private palette')
  assert.ok(svc.get(ctx, 'note-acme-kickoff').properties.some((p) => p.name === 'Client' && p.value === 'Acme Corp'))
  assert.equal(list.notes.filter((n) => n.icon).length, 4, 'four notes with an icon')
  const mine = svc.get(ctx, 'note-my-priorities')
  assert.equal(mine.visibility, 'personal')
  assert.equal(mine.author?.id, owner.id, 'the demo admin\'s personal note')
  assert.deepEqual(svc.list(ctx, { linkedTo: 'hello-world' }).notes.map((n) => n.id), ['note-winter-launch'], 'the note linked to the post')
  // TES-891: one list with the three kinds: a personal note, shared notes and pages, of the private handbook and of the website.
  const pages = svc.list(ctx, { withPages: true }).workedOn!
  assert.ok(pages.some((p) => p.type === 'handbook' && p.readers === 'project'), 'a knowledge base page the demo admin works with')
  assert.ok(pages.some((p) => p.type === 'page' && p.readers === 'website'), 'a page the website shows')
  assert.deepEqual((svc.copy(ctx, 'note-acme-kickoff', { type: 'handbook' }, { dryRun: true }) as { page: { leftOut: { what: string }[] } }).page.leftOut.map((x) => x.what), ['property'], 'their shared note can become a handbook page')
  assert.equal(app.email.store.listMessages({ projectId: pid, source: ['notification'], limit: 200 }).filter((m) => String(m.tag ?? '').startsWith('notes.')).length, 0, 'the seed sends no note email')
})

test('TES-649: the one Trash has a comment, a note and a discussion of the demo admin to restore', async () => {
  const { listTeamTrash } = await import('../src/content/team-trash.ts')
  const kinds = (kind: 'comments' | 'notes' | 'discussions') => listTeamTrash(app, ctx, kind, {}).items.map((i) => [i.kind, i.title])
  assert.deepEqual(kinds('comments'), [['comment', 'Reminder to myself: the old VPN guide moved to the IT wiki.']])
  assert.deepEqual(kinds('notes'), [['note', `Launch plan ${new Date().getFullYear() - 1}`]])
  assert.deepEqual(kinds('discussions'), [['discussion', 'Office plants rota']])
})

test('TES-587: Attachments shows comment files and form uploads, the files of one person, and one orphan', async () => {
  const { otherFiles } = await import('../src/files/service.ts')
  const { orphanState } = await import('../src/files/orphans.ts')
  const list = await otherFiles(app).list(project, ctx.access, { dataset: ctx.ds.name, pageSize: 200 })
  const sources = new Set(list.files.map((f) => f.source))
  assert.ok(sources.has('comments') && sources.has('forms'), [...sources].join(', '))
  assert.ok(list.files.some((f) => f.source === 'comments' && f.name === 'sign-in-screen.png' && f.state === 'live'))
  assert.ok(list.files.some((f) => f.source === 'forms' && f.name === 'tatra-outdoor-brief.pdf' && f.usedIn[0]?.kind === 'submission'))
  const sofia = await otherFiles(app).list(project, ctx.access, { dataset: ctx.ds.name, person: 'sofia.rossi@example.com' })
  assert.deepEqual(sofia.files.map((f) => f.name), ['sofia-rossi-cv.pdf'], 'the person filter: her application\'s CV')
  const o = orphanState(app, project, ctx.access)
  assert.equal(o.status, 'done')
  assert.equal(o.report!.orphanCount, 1, JSON.stringify(o.report))
  assert.equal(o.report!.orphans[0].group, 'private')
})

test('TES-434: two people can edit "Connect an AI agent" together: each sees the other, and the body is rich text', async () => {
  const { presence } = await import('../src/live/presence.ts')
  const mira = app.admin.userByEmail('mira@example.com')!
  assert.ok(mira, 'the editor of the demo team')
  const miraCtx: Ctx = { project, ds: app.dataset(project), access: app.identity.userAccess(pid, mira)! }
  const doc = presence(app).documentFor(miraCtx, 'connect-an-agent') as any
  assert.ok(doc && Array.isArray(doc.body) && doc.body.some((b: any) => b._type === 'block'), 'a body in Portable Text')
  presence(app).heartbeat(ctx, { session: 'demo-admin-tab', documentId: 'connect-an-agent', path: 'title', state: 'editing' })
  // TES-434 leftovers: Mira's caret in the body (a real block and span of the demo text) reaches the owner, the content
  // list shows who is in the document, and the body is long enough to be saved by block patches.
  const first = doc.body.find((b: any) => b._type === 'block' && b.children?.[0]?._key)
  const selection = { anchor: { block: first._key, child: first.children[0]._key, offset: 3 }, focus: { block: first._key, child: first.children[0]._key, offset: 3 } }
  const seen = presence(app).heartbeat(miraCtx, { session: 'demo-mira-tab', documentId: 'connect-an-agent', path: 'body', selection })
  assert.deepEqual(seen.presence.map((e) => [e.name, e.path, !!e.self]).sort(), [[owner.name, 'title', false], [mira.name, 'body', true]].sort())
  assert.deepEqual(presence(app).list(ctx, 'connect-an-agent', { session: 'demo-admin-tab' }).find((e) => e.name === mira.name)?.selection, selection)
  assert.ok(presence(app).listDataset(ctx).some((d) => d.documentId === 'connect-an-agent' && d.presence.some((e) => e.name === mira.name)), 'the list shows Mira in the document')
  const { blockPatches } = await import('../admin/src/lib/realtime/block-patches.ts')
  const edited = structuredClone(doc.body)
  const i = edited.findIndex((b: any) => b._type === 'block')
  edited[i] = { ...edited[i], children: [{ ...edited[i].children[0], text: `${edited[i].children[0].text} Edited.` }, ...edited[i].children.slice(1)] }
  assert.ok(blockPatches('body', doc.body, edited), 'one changed paragraph is saved as a block patch')
  // A handbook page (Notion-style): presence at its title and body.
  const page = [...app.store.load(ctx.ds).values()].find((d: any) => d._type === 'handbook' && Array.isArray(d.body) && app.content.canRead(miraCtx, d)) as any
  assert.ok(page, 'a handbook page')
  const onPage = presence(app).heartbeat(miraCtx, { session: 'demo-mira-tab', documentId: page._id, path: 'title' })
  assert.equal(onPage.presence.find((e) => e.self)?.path, 'title')
  presence(app).leave(miraCtx, { session: 'demo-mira-tab', documentId: page._id })
  presence(app).leave(ctx, { session: 'demo-admin-tab' })
  presence(app).leave(miraCtx, { session: 'demo-mira-tab' })
  presence(app).close()
})

test('TES-684: the policies are a locked type: published, read-only for everyone', async () => {
  const { DEMO_POLICIES } = await import('../src/cli/seed/policies.ts')
  const { typeLock } = await import('../src/content/type-lock.ts')
  const { DEMO_STRUCTURE } = await import('../src/cli/seed.ts')
  assert.equal((app.schemas.get(pid).get('policy')!.options as { locked?: boolean }).locked, true, 'locked in the schema')
  assert.deepEqual(q('*[_type == "policy"] | order(_id asc) { _id }').map((d: any) => d._id), DEMO_POLICIES.map((p) => p.id).sort())
  const lock = typeLock(app, pid, 'policy')
  assert.deepEqual([lock.locked, lock.source], [true, 'schema'])
  assert.throws(() => app.content.actions(ctx, [{ actionType: 'edit', id: 'privacy-policy', patch: { set: { summary: 'x' } } }]), (e: any) => e.code === 'document_type_locked', 'the owner cannot edit it either')
  assert.ok(JSON.stringify(DEMO_STRUCTURE).includes('"type":"policy"'), 'Content lists the policies (the padlock shows there)')
})

test('TES-569: a co-authored post: two authors and a photos credit in the byline; both author pages, archives and feeds include it', async () => {
  const http = createHttpApp(app)
  const story = q('*[_id == "summit-venue-photo-story"][0]{ "byline": author[]{ role, "name": person->name } }')
  assert.deepEqual(story.byline, [{ role: 'author', name: 'Mira Novak' }, { role: 'author', name: 'Lena Brandt' }, { role: 'photos', name: 'Sam Okafor' }])
  // The post type's byline: required, a two-way relation (each author's Posts), the Studio's list line.
  const post = app.schemas.get(pid).get('post')!
  assert.equal(post.fields.find((f) => f.name === 'author')?.type, 'byline')
  assert.equal(post.preview?.select?.subtitle, 'author')
  assert.ok(q('*[_id == "lena-brandt"][0]{ "posts": *[_type == "post" && ^._id in author[].person._ref]._id }').posts.includes('summit-venue-photo-story'))
  // Author archives: the profile archive says how each document credits the person.
  const archive = (email: string) => profiles(app).content(ctx, app.admin.userByEmail(email)!.id, { limit: 50, offset: 0 }).documents as any[]
  assert.deepEqual(archive('lena@example.com').find((d) => d._id === 'summit-venue-photo-story')?.roles, ['author'])
  assert.deepEqual(archive('mira@example.com').find((d) => d._id === 'summit-venue-photo-story')?.roles, ['author'])
  assert.deepEqual(archive('sam@example.com').find((d) => d._id === 'summit-venue-photo-story')?.roles, ['photos'])
  // Per-author feeds: both authors' feeds list it, the photographer's does not.
  const feed = async (slug: string) => (await (await http.request(`http://localhost:4400/p/${pid}/v1/feeds/production/feed?path=/authors/${slug}/feed.json&site=main`)).json()) as any
  for (const slug of ['mira-novak', 'lena-brandt']) {
    const item = ((await feed(slug)).items ?? []).find((i: any) => /scouting-the-summit-venue/.test(i.url))
    assert.deepEqual(item?.authors?.map((a: any) => a.name), ['Mira Novak', 'Lena Brandt'], slug)
  }
  assert.ok(!((await feed('sam-okafor')).items ?? []).some((i: any) => /scouting-the-summit-venue/.test(i.url)), 'a photos credit is not an author')
  // SEO and GEO: every author in the meta tags and the Article, the photographer as a contributor, the Markdown byline.
  const meta = await (await http.request(`http://localhost:4400/plugins/seo/${pid}/meta?id=summit-venue-photo-story&site=main&lang=en`)).json() as any
  assert.deepEqual(meta.authors?.map((a: any) => a.name), ['Mira Novak', 'Lena Brandt'], JSON.stringify(meta).slice(0, 400))
  assert.equal(meta.openGraph.authors?.length, 2)
  const article = meta.jsonLd.find((n: any) => ['Article', 'BlogPosting', 'NewsArticle'].includes(n['@type']))
  assert.deepEqual(article.author.map((a: any) => a.name), ['Mira Novak', 'Lena Brandt'])
  assert.equal(article.contributor?.name, 'Sam Okafor')
  const md = await (await http.request(`http://localhost:4400/plugins/seo/${pid}/md?id=summit-venue-photo-story&site=main&lang=en`)).text()
  assert.match(md, /\nauthor: "Mira Novak and Lena Brandt"\n/)
  assert.match(md, /_By Mira Novak and Lena Brandt\. Photos: Sam Okafor\._/)
  // RSS repeats dc:creator and Atom repeats author, one per author.
  const rss = await (await http.request(`http://localhost:4400/p/${pid}/v1/feeds/production/feed?path=/authors/lena-brandt/feed.xml&site=main`)).text()
  const item = rss.split('<item>').find((x) => x.includes('scouting-the-summit-venue'))!
  assert.deepEqual([...item.matchAll(/<dc:creator>([^<]+)<\/dc:creator>/g)].map((m) => m[1]), ['Mira Novak', 'Lena Brandt'])
  // Denials: a draft and a private post that credit Lena never reach her public archive or feed.
  const base = { _lang: 'en', publishedAt: '2026-11-25T09:00:00Z', author: ['lena-brandt'], _sites: ['main'], categories: ['news'] }
  app.content.actions(ctx, [{ actionType: 'create', type: 'post', id: 'byline-draft', attributes: { ...base, title: 'Byline draft', slug: 'byline-draft' } }])
  app.content.actions(ctx, [{ actionType: 'create', type: 'post', id: 'byline-private', attributes: { ...base, title: 'Byline private', slug: 'byline-private', _visibility: 'private' } }, { actionType: 'publish', id: 'byline-private' }])
  assert.equal(q('count(*[_id == "byline-private"])', 'raw'), 1, 'the private post is published')
  const lena = app.admin.userByEmail('lena@example.com')!.id
  const pub = await http.request(`http://localhost:4400/p/${pid}/v1/profiles/production/${lena}/content`)
  assert.equal(pub.status, 200, await pub.clone().text())
  const ids = ((await pub.json()) as any).documents.map((d: any) => d._id)
  assert.ok(ids.includes('summit-venue-photo-story'), ids.join())
  assert.ok(!ids.includes('byline-draft') && !ids.includes('byline-private'), ids.join())
  const items = ((await feed('lena-brandt')).items ?? []).map((i: any) => i.url).join(' ')
  assert.doesNotMatch(items, /byline-(draft|private)/)
})

test('TES-567: blog posts keep a corrections log: a correction in both languages, an update, the JSON-LD', async () => {
  const { DEMO_CORRECTIONS } = await import('../src/cli/seed/corrections.ts')
  assert.deepEqual(app.schemas.get(pid).get('post')!.options?.corrections, { field: 'corrections' })
  const logs = q('*[_type == "post" && count(corrections) > 0] | order(_id asc) { _id, "log": corrections[]{ kind, text } }')
  assert.deepEqual(logs.map((d: any) => [d._id, d.log.map((c: any) => c.kind)]), [['hello-world', ['correction']], ['hello-world--de', ['correction']], ['video-on-a-fast-website', ['update']]])
  for (const c of DEMO_CORRECTIONS) assert.equal(logs.find((d: any) => d._id === c.id)?.log[0].text, c.text, c.id)
  // The SEO plugin's Article carries the correction (the type keeps its own updated date, so dateModified stays).
  const http = createHttpApp(app)
  const res = await http.request(`http://localhost:4400/plugins/seo/${pid}/meta?path=/blog/hello-world&site=main`)
  const meta = await res.json() as { jsonLd: Record<string, any>[] }
  assert.equal(res.status, 200, JSON.stringify(meta))
  const article = meta.jsonLd.find((n) => n['@type'] === 'Article' || n['@type'] === 'BlogPosting')
  assert.deepEqual(article?.correction, [{ '@type': 'CorrectionComment', text: DEMO_CORRECTIONS[0].text, datePublished: DEMO_CORRECTIONS[0].date }], JSON.stringify(meta.jsonLd))
  // The GEO plugin's Markdown twin ends with the log.
  const md = await (await http.request(`http://localhost:4400/plugins/seo/${pid}/md?path=/blog/hello-world&site=main`)).text()
  assert.match(md, /## Corrections and updates\n\n- \*\*Correction\*\* \(2026-11-02\): An earlier version/)
})

test('TES-559: a press release under embargo: publishing it is refused, its publish is scheduled for the embargo time, the Calendar marks it', async () => {
  const { EMBARGOED_RELEASE } = await import('../src/cli/seed/press.ts')
  const { DEMO_STRUCTURE } = await import('../src/cli/seed.ts')
  assert.equal((app.schemas.get(pid).get('pressRelease')!.options as { embargo?: string }).embargo, 'embargoUntil')
  const draft = app.store.load(ctx.ds).get(`drafts.${EMBARGOED_RELEASE}`) as any
  assert.ok(draft && Date.parse(draft.embargoUntil) > Date.now(), 'a draft under embargo')
  assert.equal(q(`*[_id == "${EMBARGOED_RELEASE}"][0]`), null, 'not published')
  assert.ok(q('*[_type == "pressRelease"]').length >= 1, 'a published press release whose embargo is over')
  assert.throws(() => app.content.actions(ctx, [{ actionType: 'publish', id: EMBARGOED_RELEASE }]), (e: any) => e.code === 'embargoed', 'the owner cannot publish it either')
  const scheduled = releases(app).listSchedules(ctx, { documentId: EMBARGOED_RELEASE, states: ['scheduled'] })
  assert.deepEqual(scheduled.map((s) => [s.action, Date.parse(s.runAt)]), [['publish', Date.parse(draft.embargoUntil)]], 'its publish is scheduled for the embargo time')
  const day = new Date(draft.embargoUntil).toISOString().slice(0, 10)
  const cal = calendar(app).list(ctx, { from: day, to: day, tz: 'UTC', kinds: ['embargo'] })
  assert.ok(cal.entries.some((e) => e.id === `embargo:${EMBARGOED_RELEASE}`), 'the Calendar marks the embargo time')
  assert.ok(JSON.stringify(DEMO_STRUCTURE).includes('"type":"pressRelease"'), 'Content lists the press releases')
})

test('TES-700: client details: both areas on; submissions, activity entries and the forms token\'s last use show browser, device and country', async () => {
  const { clientDetailsOf, submissionRef } = await import('../src/client-details/record.ts')
  const { clientDetailsFor } = await import('../src/client-details/settings.ts')
  assert.ok(clientDetailsFor(app, 'forms', { projectId: pid }) && clientDetailsFor(app, 'security', { projectId: pid }))
  const subs = q(`*[_type in ${JSON.stringify(DEMO_FORMS)}]{_id}`, 'raw') as { _id: string }[]
  const found = clientDetailsOf(app, 'submission', subs.map((d) => submissionRef(ctx.ds.id, d._id)))
  assert.equal(found.size, DEMO_SUBMISSIONS.length, 'every submission has its client')
  const all = [...found.values()]
  assert.ok(all.some((c) => c.browser === 'Chrome' && c.os === 'macOS' && c.country === 'SK' && c.screen === '1440x900' && c.ip === '192.0.2.0'), 'the docs\' example, IP truncated')
  assert.ok(all.every((c) => !c.ip || !/\.(?!0$)\d+$/.test(c.ip)), 'no full address')
  const events = app.admin.db.prepare('SELECT id FROM audit_log').all() as { id: string }[]
  const kept = clientDetailsOf(app, 'activity', events.map((e) => e.id))
  assert.ok([...kept.values()].some((c) => c.browser === 'Chrome' && c.country === 'SK'), 'the owner on Chrome in Slovakia')
  assert.ok([...kept.values()].some((c) => c.device === 'script' && c.country === 'DE'), 'the agent as a script in Germany')
  const formsToken = app.admin.tokens(pid).find((t) => t.label === 'Website forms (write-only)')!
  assert.equal(clientDetailsOf(app, 'token', [`api:${formsToken.id}`]).get(`api:${formsToken.id}`)?.country, 'NL')
})

test('TES-993: allowed addresses: an office and a VPN are listed, and the limit is off', async () => {
  const { allowedAddresses } = await import('../src/auth/allowed-addresses.ts')
  const s = allowedAddresses(app)
  assert.deepEqual([s.enabled, s.credentials], [false, false], 'a demo that refuses its visitors shows nothing')
  assert.deepEqual(s.entries.map((e) => [e.address, e.note]), [['203.0.113.0/24', 'Office, Berlin'], ['2001:db8:20::/48', 'Company VPN']])
})

test('TES-582: single sign-on of the demo organization is set up up to the test, and off', () => {
  const c = app.sso.ofOrganization(app.admin.project(pid)!.organizationId!)
  if (!c) return assert.ok(!secretKeyMaterial(), 'left out only without a key to seal the client secret')
  assert.deepEqual([c.enabled, c.required, c.live, c.draft?.provider], [false, false, null, 'okta'], 'nobody is kept out of the demo')
  assert.deepEqual(app.sso.domains(c.id).map((d) => [d.domain, !!d.verifiedAt]), [['example.com', true], ['example.org', false]])
})

test('TES-767: the security log: sign-ins with a new device and two-factor, unknown accounts, a lockout, probes, firewall decisions and a ban', async () => {
  const { summarize, listEvents } = await import('../src/security/report.ts')
  const { DEMO_BANNED_IP, DEMO_UNKNOWN_ACCOUNTS } = await import('../src/cli/seed/security.ts')
  const week = { range: '7d', hostNames: 'false' }
  const s = summarize(app, week, 'sign_ins')
  assert.ok(s.totals.signIns >= 8 && s.totals.unknownAccounts >= DEMO_UNKNOWN_ACCOUNTS.length && s.totals.lockouts >= 1 && s.totals.failures >= 2, JSON.stringify(s.totals))
  assert.equal(s.top.ips[0].value, DEMO_BANNED_IP)
  const signIns = (await listEvents(app, { ...week, pageSize: '200' }, 'sign_ins')).events
  assert.ok(signIns.some((e) => e.result === 'success' && e.details?.newDevice === true && e.details?.remember === true), 'a new device with Remember me')
  assert.ok(signIns.some((e) => e.result === 'success' && e.factor === 'totp'), 'two-factor')
  assert.ok(signIns.some((e) => e.result === 'link_expired'), 'an expired sign-in link')
  assert.ok(signIns.filter((e) => e.result === 'unknown_account').every((e) => !e.userId && e.account && /@/.test(e.account)), 'unknown accounts: only email addresses')
  const traffic = (await listEvents(app, { ...week, pageSize: '200' }, 'traffic')).events
  for (const kind of ['probe', 'firewall', 'denied', 'ban']) assert.ok(traffic.some((e) => e.kind === kind), kind)
  assert.ok(traffic.some((e) => e.kind === 'probe' && e.path === '/.env'))
  assert.ok(firewall(app).bans('*').some((b) => b.ip === DEMO_BANNED_IP), 'the sprayer is banned')
})

test('Organization settings › Sign-ins shows the members of the demo organization, and the attack on Sam is an alert in the Inbox', async () => {
  const { organizationSignIns } = await import('../src/security/organization.ts')
  const oid = app.project(pid).organizationId!
  const all = organizationSignIns(app, oid, { pageSize: '200' }).signIns
  assert.ok(new Set(all.filter((e) => e.result === 'success').map((e) => e.user.email)).size >= 4, 'sign-ins of several members')
  const failed = organizationSignIns(app, oid, { result: 'failed' }).signIns
  for (const r of ['password', 'locked', 'rate_limited', 'two_factor', 'link_expired']) assert.ok(failed.some((e) => e.result === r), r)
  assert.deepEqual([...new Set(failed.filter((e) => e.user.email === 'sam@example.com').map((e) => e.address))], ['203.0.113.0'], 'addresses are shortened')
  assert.ok(inboxList(app, ctx.access, { tab: 'updates', limit: 200 }).items.some((i) => i.title === '16 failed sign-ins against sam@example.com'))
})

test('members and profiles: Mira\'s page has her email, a private phone and emergency contact; the list exports', async () => {
  const http = createHttpApp(app)
  const res = await http.request('http://localhost:4400/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: DEMO_ADMIN.email, password: DEMO_ADMIN.password }) })
  const cookie = res.headers.get('set-cookie')!.split(';')[0]
  const get = async (path: string) => http.request(`http://localhost:4400${path}`, { headers: { cookie } })
  const mira = app.admin.userByEmail('mira@example.com')!
  const member = (await (await get(`/v1/projects/${pid}/members/${mira.id}`)).json() as any).member
  assert.equal(member.email, 'mira@example.com')
  assert.equal(member.organization?.name, 'Demo organization')
  const profile = (await (await get(`/v1/projects/${pid}/profiles/${mira.id}`)).json() as any)
  assert.deepEqual([profile.profile.phone, profile.edit.visibility.phone, profile.profile.fields.emergencyContact, profile.profile.slug], ['+421 2 5550 0101', 'private', 'Tomas Novak, +421 2 5550 0199', 'mira-novak'])
  const priya = app.admin.userByEmail('priya@example.com')!
  assert.equal((await (await get(`/v1/projects/${pid}/profiles/${priya.id}`)).json() as any).profile.phone, '+44 20 7946 0321')
  // A website never reads the phone or the private field.
  const site = await (await http.request(`http://localhost:4400/p/${pid}/v1/profiles/production/mira-novak`)).text()
  assert.ok(!site.includes('5550 0101') && !site.includes('Tomas Novak') && !site.includes('mira@example.com'), site.slice(0, 300))
  const csv = await (await get(`/v1/projects/${pid}/members/export?format=csv`)).text()
  assert.match(csv, /mira@example\.com/)
  assert.match(csv.split('\r\n')[0], /,phone,profile,slug,fields\.tagline/)
})

test('TES-770: Q&A in the demo: the assistant\'s knowledge search finds the handbook and the Separe docs, and says found: false', async () => {
  const { assistantTools } = await import('../src/ai/assistant/tools.ts')
  const run = assistantTools({ app, project, access: ctx.access, digest: '' }).find((t) => t.name === 'search_knowledge')!
  const cited: { dataset: string }[] = []
  const env = { surface: 'assistant', knowledge: [{ dataset: 'production', types: ['handbook'] }], cite: (c: { dataset: string }) => cited.push(c) } as never
  const docs = (await run.run({ q: 'How do webhooks retry?' }, ctx, env) as { data: { docs?: { path: string }[]; found: boolean } }).data
  assert.ok(docs.found && docs.docs?.length, 'the docs answer how Separe works')
  assert.ok(cited.some((c) => c.dataset === 'docs'))
  const none = (await run.run({ q: 'zeppelinquark', docs: false }, ctx, env) as { data: { found: boolean } }).data
  assert.equal(none.found, false)
})

test('TES-727: menus: the plugin is on; the header menu nests, the footer mixes pages and a URL; the website reads a location', async () => {
  const { DEMO_MENUS } = await import('../src/cli/seed/menus.ts')
  const { DEMO_STRUCTURE } = await import('../src/cli/seed.ts')
  assert.equal(app.plugins.isEnabled(app.project(pid), 'menus'), true, 'the Menus plugin is on for the Demo site')
  assert.deepEqual(q('*[_type == "menu"] | order(_id asc)._id'), DEMO_MENUS.map((m) => m.id).sort(), 'every menu published')
  assert.ok(JSON.stringify(DEMO_STRUCTURE).includes('"type":"menu"'), 'Content lists the menus')
  assert.equal(app.schemas.get(pid).get('siteSettings')!.fields.some((f) => f.name === 'navigation'), false, 'the navigation lives in menus, not in the site settings')
  const http = createHttpApp(app)
  const header = await (await http.request(`http://localhost:4400/plugins/menus/${pid}/location/header?site=main&lang=de`)).json() as any
  assert.equal(header.menu.id, 'menu-main-header')
  assert.deepEqual(header.items.map((i: any) => [i.label, i.href, i.children.length]), [['Über uns', '/de/about', 2], ['Leistungen', '/de/services', 2]])
  const footer = await (await http.request(`http://localhost:4400/plugins/menus/${pid}/location/footer?site=main`)).json() as any
  const docs = footer.items.find((i: any) => i.key === 'docs')
  assert.deepEqual([docs.external, docs.newTab], [true, true], 'an external link that opens in a new tab')
  assert.ok(footer.items.some((i: any) => i.key === 'notebook' && i.label === 'Field notebook'), 'an item without a label shows the page title')
  const blog = await (await http.request(`http://localhost:4400/plugins/menus/${pid}/location/footer?site=blog`)).json() as any
  assert.equal(blog.menu.id, 'menu-blog-footer', 'the journal has its own footer menu')
})

test('TES-858, TES-859: client projects: a public case study and a private Internal tab; the post excerpt on two tabs', async () => {
  const { DEMO_PROJECTS } = await import('../src/cli/seed/projects.ts')
  const { DEMO_STRUCTURE } = await import('../src/cli/seed.ts')
  const t = app.schemas.get(pid).get('project')!
  assert.equal(t.groups?.find((g) => g.name === 'internal')?.visibility, 'private')
  assert.deepEqual(app.schemas.get(pid).get('post')!.fields.find((f) => f.name === 'excerpt')!.group, ['content', 'seo'])
  const internal = q(`*[_id == "${DEMO_PROJECTS[0]}"][0]{budget, contactEmail, internalNotes}`)
  assert.ok(internal.budget > 0 && internal.contactEmail && internal.internalNotes, 'the owner reads the Internal tab')
  // A viewer and the website's read token get the case study without the private fields.
  const viewerEmail = DEMO_LOGINS.find((p) => p.role === 'viewer')!.email
  const viewer: Ctx = { ...ctx, access: app.identity.access({ kind: 'user', user: app.admin.userByEmail(viewerEmail)! }, pid) }
  const seen = app.content.query(viewer, `*[_id == "${DEMO_PROJECTS[0]}"][0]`, {}, 'published').result as Record<string, unknown>
  assert.ok(seen.title && seen.summary, 'the case study')
  for (const f of ['budget', 'health', 'contactName', 'contactEmail', 'internalNotes']) assert.equal(f in seen, false, `viewer: ${f}`)
  const http = createHttpApp(app)
  const site = await (await http.request(`http://localhost:4400/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_type == "project"]{title, budget, internalNotes}')}`, { headers: { authorization: `Bearer ${seeded.readToken}` } })).json() as { result: Record<string, unknown>[] }
  assert.equal(site.result.length, DEMO_PROJECTS.length)
  assert.ok(site.result.every((p) => p.title && p.budget === null && p.internalNotes === null), JSON.stringify(site.result))
  assert.ok(JSON.stringify(DEMO_STRUCTURE).includes('"type":"project"'), 'Content lists the client projects')
})

test('TES-861: agents act for demo people: personal tokens of Mira, Leo and Priya, an OAuth grant of Freya', () => {
  const c = seeded.connections!
  assert.deepEqual(Object.keys(c.tokens).sort(), DEMO_PERSONAL_TOKENS.map((t) => t.key).sort())
  for (const t of DEMO_PERSONAL_TOKENS) {
    const cred = agentService(app).credentials.personalBySecret(c.tokens[t.key])
    assert.equal(cred?.userId, app.admin.userByEmail(t.email)!.id, t.email)
  }
  assert.equal(c.oauth?.key, DEMO_OAUTH_GRANT.key)
  assert.ok(c.oauth?.accessToken, 'Freya\'s OAuth access token')
})

test('TES-779: the demo admin finds Presentation, Translations and Submissions pinned in the Demo site; Mira has no pins', async () => {
  const { DEMO_SITE_PINS, demoPinToolOn } = await import('../src/cli/seed/pins.ts')
  const http = createHttpApp(app)
  const pinsOf = async (email: string) => {
    const res = await http.request('http://localhost:4400/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: DEMO_ADMIN.password }) })
    const cookie = res.headers.get('set-cookie')!.split(';')[0]
    const r = await http.request(`http://localhost:4400/v1/views/pin?scope=project:${pid}`, { headers: { cookie } })
    assert.equal(r.status, 200)
    return ((await r.json()) as { views: { target: string; label: string; available: boolean }[] }).views
  }
  const mine = await pinsOf(DEMO_ADMIN.email)
  assert.deepEqual(mine.map((v) => v.target), DEMO_SITE_PINS.map((t) => `tool:${t}`))
  assert.deepEqual(mine.map((v) => v.label), ['Presentation', 'Translations', 'Submissions'])
  assert.ok(mine.every((v) => v.available))
  for (const t of DEMO_SITE_PINS) assert.ok(demoPinToolOn(app, app.project(pid), t), `${t} is on in the Demo site`)
  assert.deepEqual(await pinsOf('mira@example.com'), [], 'pins are the admin\'s own')
})

test('TES-941: the message log of the server: emails and channel messages of several projects and both organizations, some failed', async () => {
  const http = createHttpApp(app)
  const res = await http.request('http://localhost:4400/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: DEMO_ADMIN.email, password: DEMO_ADMIN.password }) })
  const cookie = res.headers.get('set-cookie')!.split(';')[0]
  const get = async (path: string) => (await http.request(`http://localhost:4400/v1/instance/messages${path}`, { headers: { cookie } })).json() as Promise<any>
  const stats = await get('/stats?range=7d')
  assert.ok(stats.byStatus.sent >= 10 && stats.byStatus.failed >= 5, JSON.stringify(stats.byStatus))
  assert.equal(stats.places[0].project.name, 'Shop content', 'the project that fails most comes first')
  const names = stats.places.map((p: any) => p.project?.name ?? p.organization?.name ?? 'Server')
  for (const n of ['Shop content', 'Careers site', 'Acme website', 'Acme Agency', 'Server']) assert.ok(names.includes(n), n)
  const acme = await get(`?range=7d&project=${seeded.organizations.acme!.projectId}&status=failed`)
  assert.deepEqual(acme.messages.map((m: any) => m.kind).sort(), ['channel', 'email'])
  const channel = await get(`/${acme.messages.find((m: any) => m.kind === 'channel').id}`)
  assert.ok(!JSON.stringify(channel).includes('hooks.example.com'), 'a channel message never shows the URL')
})

test('TES-911: the relation map of the demo: linked documents, three relations to drafts, nothing missing', () => {
  const ctx = { project, ds: app.dataset(project), access: resolveAccess({ kind: 'user', user: app.admin.userByEmail(DEMO_ADMIN.email)! }, pid, () => 'owner') } as Ctx
  const g = app.content.relationGraph(ctx, { findings: true })
  assert.deepEqual(g.findings!.mostLinked.slice(0, 2).map((d) => d.title), ['Ada Lovelace', 'Content strategy'])
  assert.deepEqual([g.findings!.missing.checked, g.findings!.missing.total], [true, 0])
  assert.deepEqual([...new Set(g.findings!.unpublished.relations.map((r) => r.to!.title))].sort(), ['Buddy system', 'Writing for translation'])
  for (const k of ['field', 'mention', 'link', 'synced', 'parent'] as const) assert.ok(g.kinds[k], k)
  const near = app.content.relationGraph(ctx, { id: 'topic-content-strategy' })
  assert.ok(near.documents!.some((d) => d.type === 'post' && d.step === 1))
})

test('GraphQL: on in the demo; a visitor reads the blog of both sites', async () => {
  const http = createHttpApp(app)
  assert.equal(moduleEnabled(app, 'graphql', pid), true)
  const query = '{ allPost(limit: 3, orderBy: [publishedAt_DESC]) { title slug author { person { name } } mainImage { url(width: 800) alt } } }'
  const r = await http.request(`http://localhost:4400/p/${pid}/v1/data/graphql/production`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }) })
  const { data, errors } = await r.json() as any
  assert.equal(r.status, 200, JSON.stringify(errors))
  assert.equal(data.allPost.length, 3)
  assert.ok(data.allPost.every((p: any) => p.title && p.slug))
})

test('TES-1012: two custom MCP servers: Website assistant reads published content without the members-only story, Draft writer drafts posts and waits', async () => {
  const http = createHttpApp(app)
  assert.equal(moduleEnabled(app, 'mcp_servers', pid), true)
  const list = mcpServers(app).list(pid)
  assert.deepEqual(list.map((s) => [s.title, s.enabled, serverStop(app, s)]), [[DEMO_MCP_SERVERS.writer.title, true, null], [DEMO_MCP_SERVERS.website.title, true, null]])
  const [writer, website] = list
  assert.ok(website.description && website.instructions && writer.description && writer.instructions)
  const tool = async (url: string, secret: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await http.request(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
    const j = await r.json() as any
    return { status: r.status, data: j.result?.structuredContent, error: j.error ?? j.result?.structuredContent?.error }
  }
  // The token the seed prints reads what a visitor may, without the members-only story.
  const { url, secret } = seeded.websiteMcp!
  const count = async (groq: string) => (await tool(url, secret!, 'query', { query: groq })).data.result
  const free = q('*[_type == "post" && isAccessibleForFree != false]').filter((d: Record<string, unknown>) => !isPrivateDoc(d as never, privacyOf(app.schemas.get(pid)))).length
  assert.equal(await count('count(*[_type == "post"])'), free)
  assert.ok(q('count(*[_type == "post" && isAccessibleForFree == false])') > 0, 'a members-only story to leave out')
  assert.equal(await count('count(*[isAccessibleForFree == false])'), 0)
  assert.ok(await count('count(*[_type == "page"])') > 0 && await count('count(*[_type == "guide"])') > 0)
  assert.equal(await count('count(*[!(_type in ["post", "page", "guide", "separe.imageAsset", "separe.fileAsset"])])'), 0)
  assert.ok((await tool(url, secret!, 'search_documents', { q: 'agent' })).data.total > 0)
  assert.ok((await tool(url, secret!, 'create_document', { type: 'post', attributes: { title: 'No' } })).error)
  // Its token opens nothing else.
  assert.equal((await tool('http://localhost:4400/mcp', secret!, 'query', { query: '1' })).status, 401)
  assert.equal((await tool(`http://localhost:4400/mcp/${writer.address}`, secret!, 'query', { query: '1' })).status, 401)
  // The writer: nothing is saved before a person approves.
  assert.deepEqual(mcpServers(app).tokens(writer.id), [])
  const w = mcpServers(app).createToken(writer.id, { label: 'Test', access: 'server', allowedIps: null, expiresAt: new Date(Date.now() + 864e5).toISOString(), createdBy: owner.id }).secret
  const draft = { type: 'post', attributes: { title: 'Three habits of tidy content', author: 'ada-lovelace', categories: ['guides'], excerpt: 'Small habits that keep a site easy to edit.' } }
  const at = `http://localhost:4400/mcp/${writer.address}`
  assert.equal((await tool(at, w, 'create_document', { ...draft, dryRun: true })).error, undefined)
  assert.equal((await tool(at, w, 'create_document', draft)).data.status, 'approval_required')
  assert.equal((await tool(at, w, 'publish', { ids: ['hello-world'] })).error.data.code, 'unknown_tool')
})
