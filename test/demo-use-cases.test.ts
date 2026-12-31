// The demo organization's use-case projects (src/cli/seed/use-cases/): next to the Demo site, one project per use case
// separe.dev communicates. Each must look like a real customer's project: its own schema, published content, drafts,
// a desk structure, saved views, people at work and something in the owner's inbox; a dashboard of its own that opens
// with an Intro; the team's discussions and notes where the modules are on; the article editor on its writing types; a
// few tools pinned to the owner's sidebar, a different few in each. The private ones (the team wiki
// and the agent knowledge base) show nothing to anonymous visitors or read tokens.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { USE_CASES } from '../src/cli/seed/use-cases/index.ts'
import { signedAssetUrl } from '../src/media/private.ts'
import { mediaLibrary, parseListQuery } from '../src/media/library.ts'
import { MODULES, moduleEnabled, onlyModules } from '../src/modules.ts'
import { structureService } from '../src/structure/service.ts'
import { ViewService } from '../src/views/service.ts'
import { inboxList } from '../src/inbox/service.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { createHttpApp } from '../src/server/http.ts'
import { isFormType } from '../src/schema/type-options.ts'
import type { Ctx } from '../src/content/service.ts'
import { Dashboards } from '../src/dashboards/service.ts'
import { discussions as discussionService } from '../src/discussions/service.ts'
import { NOTE_TYPE, NOTEBOOK_TYPE } from '../src/notes/model.ts'
import { Pins } from '../src/views/pins.ts'
import { assistant } from '../src/ai/assistant/service.ts'
import { SHOP_STRUCTURE_TALK } from '../src/cli/seed/use-cases/shop.ts'
import { DEMO_SITE_PINS, demoPinToolOn } from '../src/cli/seed/pins.ts'
import { mcpServers, serverUrl } from '../src/mcp-servers/access.ts' // TES-1012
import { CUSTOMER_ANSWERS } from '../src/cli/seed/use-cases/agent-knowledge.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const dir = mkdtempSync(join(tmpdir(), 'separe-demo-use-cases-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const realFetch = globalThis.fetch
globalThis.fetch = (async () => { throw new Error('no network in the seed') }) as typeof fetch
after(() => { globalThis.fetch = realFetch })

const { app, seeded } = await seededDemo({ dataDir: dir, publicUrl: 'http://localhost:4400' })
const demoOrg = app.project(seeded.project.id).organizationId
const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
const ctxOf = (pid: string): Ctx => { const project = app.project(pid); return { project, ds: app.dataset(project), access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner') } }

test('every use case is a project of the demo organization, next to the Demo site', () => {
  assert.deepEqual(seeded.useCases.map((u) => u.key), USE_CASES.map((u) => u.key))
  const inOrg = app.admin.listProjects().filter((p) => app.project(p.id).organizationId === demoOrg).map((p) => p.name)
  for (const uc of USE_CASES) assert.equal(inOrg.filter((n) => n === uc.name).length, 1, `one project "${uc.name}" in the demo organization`)
  assert.ok(inOrg.includes('Demo site'))
  assert.equal(new Set(USE_CASES.map((u) => u.name)).size, USE_CASES.length, 'the names differ (the refresh finds them by name)')
})

for (const uc of USE_CASES) {
  test(`${uc.name}: schema, content, structure, views, team and inbox`, () => {
    const pid = seeded.useCases.find((u) => u.key === uc.key)!.projectId
    const ctx = ctxOf(pid)
    // The schema: several document types of its own, none of the Demo site's showcase.
    const types = app.schemas.get(pid).def.types.filter((t) => t.type === 'document')
    assert.ok(types.length >= 3, `${types.length} document types`)
    assert.ok(!types.some((t) => t.name === 'post' && uc.key !== 'blog' && uc.key !== 'docs'), 'not a copy of the Demo site')
    // Published content, written by people, and work in progress.
    const docs = [...app.store.load(ctx.ds).values()].filter((d) => !String(d._type).startsWith('separe.'))
    const published = docs.filter((d) => !d._id.startsWith('drafts.') && !d._id.startsWith('versions.'))
    assert.ok(published.length >= 10, `${published.length} published documents`)
    assert.ok(docs.some((d) => d._id.startsWith('drafts.')), 'a draft')
    const typesWithContent = new Set(published.map((d) => d._type))
    for (const t of types) if (!isFormType(t) && !t.options?.['template' as never]) assert.ok(typesWithContent.has(t.name) || docs.some((d) => d._type === t.name), `content of the type ${t.name}`)
    // The desk and saved views.
    assert.ok(structureService(app).versions(pid).some((v) => v.source === 'custom'), 'a desk structure of its own')
    assert.ok(new ViewService(app).list(ctx).views.length >= 1, 'saved views')
    // Only the modules it needs.
    const on = onlyModules(uc.modules)
    for (const m of MODULES) assert.equal(moduleEnabled(app, m, pid), on[m], `module ${m}`)
    // People at work in it, and something waiting for the owner.
    const members = app.identity.store.members(pid)
    assert.ok(members.length >= 4, `${members.length} members`)
    const inbox = inboxList(app, ctx.access, { tab: 'needs' }) as { items: unknown[] }
    const updates = inboxList(app, ctx.access, { tab: 'updates' }) as { items: unknown[] }
    assert.ok(inbox.items.length + updates.items.length >= 1, 'the inbox is not empty')
    // Its dataset is private exactly when the use case is.
    assert.equal(app.dataset(app.project(pid)).visibility, uc.private ? 'private' : 'public')
  })
}

test('the private projects show nothing to anonymous visitors, read tokens or other projects\' tokens', async () => {
  const http = createHttpApp(app)
  const query = async (pid: string, token?: string) => {
    const res = await http.request(`http://localhost:4400/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[!(_type match "separe.*")]')}`, token ? { headers: { authorization: `Bearer ${token}` } } : {})
    return { status: res.status, result: res.status === 200 ? ((await res.json()) as { result: unknown[] }).result : null }
  }
  const privates = USE_CASES.filter((u) => u.private)
  assert.ok(privates.length >= 2, 'the wiki and the agent knowledge base')
  for (const uc of privates) {
    const pid = seeded.useCases.find((u) => u.key === uc.key)!.projectId
    // Anonymous: a private dataset is closed.
    const anon = await query(pid)
    assert.ok(anon.status !== 200 || anon.result!.length === 0, `${uc.name}: anonymous reads nothing (${anon.status})`)
    // A read token of the project without a type scope reads no private content.
    const read = app.admin.createToken({ projectId: pid, label: 'Website read', permissions: ['content:read'], createdBy: owner.id }).secret
    const r = await query(pid, read)
    assert.ok(r.status !== 200 || r.result!.length === 0, `${uc.name}: a read token reads nothing (${r.status}, ${r.result?.length})`)
    // The Demo site's read token is not a credential of this project.
    const other = await query(pid, seeded.readToken)
    assert.notEqual(other.status, 200, `${uc.name}: the Demo site's read token is refused`)
    // The owner does read it (the denial is about the credential, not an empty project).
    assert.ok([...app.store.load(ctxOf(pid).ds).values()].length > 10)
  }
  // A public use case does serve its published content anonymously.
  const company = seeded.useCases.find((u) => !u.private)!
  const open = await query(company.projectId)
  assert.equal(open.status, 200)
  assert.ok(open.result!.length >= 10)
})

test('TES-1012: the Agent knowledge base has an MCP server for customers: articles and FAQ entries for them, nothing internal', async () => {
  const pid = seeded.useCases.find((u) => u.key === 'agent-knowledge')!.projectId
  const [server, ...others] = mcpServers(app).list(pid)
  assert.deepEqual([server.title, others.length], [CUSTOMER_ANSWERS.title, 0])
  const http = createHttpApp(app)
  const { secret } = mcpServers(app).createToken(server.id, { label: 'Test', access: 'read', allowedIps: null, expiresAt: new Date(Date.now() + 864e5).toISOString(), createdBy: owner.id })
  const query = async (q: string) => {
    const r = await http.request(serverUrl(app, server), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'query', arguments: { query: q } } }) })
    return ((await r.json()) as any).result.structuredContent.result
  }
  const all = (q: string) => app.content.query(ctxOf(pid), q, {}, 'published').result
  for (const type of ['article', 'faq']) {
    assert.ok(all(`count(*[_type == "${type}" && audience == "internal"])`) as number > 0, `an internal ${type} to leave out`)
    assert.equal(await query(`count(*[_type == "${type}"])`), all(`count(*[_type == "${type}" && audience == "customers"])`), type)
  }
  assert.deepEqual(await query('array::unique(*[]._type) | order(@ asc)'), ['article', 'faq'])
})

test('TES-583: a broker of Real estate changes the listings that name them, and only those', () => {
  const pid = seeded.useCases.find((u) => u.key === 'real-estate')!.projectId
  const ctx = ctxOf(pid), amara = app.admin.userByEmail('amara@example.com')!
  const access = app.identity.access({ kind: 'user', user: amara } as never, pid)!
  assert.deepEqual(access.writeScopes.map((s) => [s.filter, s.identity]), [['owner.id == identity()', amara.id]])
  const listings = [...app.store.load(ctx.ds).values()].filter((d) => d._type === 'listing' && !d._id.startsWith('drafts.')) as { _id: string; owner?: { id: string } }[]
  const mine = listings.filter((d) => d.owner?.id === amara.id)
  assert.ok(mine.length > 0 && mine.length < listings.length)
  for (const d of listings) assert.equal(app.content.documentInfo({ ...ctx, access }, d._id).writeScope!.canEdit, mine.includes(d), d._id)
})

test('TES-982: Real estate keeps the signed mandates private next to the public listings', async () => {
  const pid = seeded.useCases.find((u) => u.key === 'real-estate')!.projectId
  const ctx = ctxOf(pid)
  const http = createHttpApp(app)
  const listing = app.store.load(ctx.ds).get('listing-riverside-loft') as { mandateFile?: { asset: { _ref: string } } }
  const file = mediaLibrary(app).list(ctx, parseListQuery({ q: 'lv-2041-mandate' })).assets[0] as unknown as { _id: string; url: string; visibility: string; privateBecauseOf: { name: string } | null }
  assert.equal(listing.mandateFile?.asset._ref, file._id)
  assert.deepEqual([file.visibility, file.privateBecauseOf?.name], ['private', 'Mandates'])
  // The team opens it with its signed address; the listing's page has neither the field nor the file.
  const open = async (url: string) => (await http.request(new URL(url, 'http://localhost:4400').href)).status
  assert.equal(await open(signedAssetUrl(app, ctx, file._id).url), 200)
  assert.equal(await open(file.url.split('?')[0]), 403)
  const res = await http.request(`http://localhost:4400/p/${pid}/v1/data/query/production?query=${encodeURIComponent(`{ "listing": *[_id == "listing-riverside-loft"][0], "file": *[_id == "${file._id}"] }`)}`)
  const { result } = (await res.json()) as { result: { listing: Record<string, unknown>; file: unknown[] } }
  assert.ok(result.listing.title && !('mandateFile' in result.listing), 'the listing without its mandate')
  assert.deepEqual(result.file, [])
})

/** The types each project writes in the article editor, with its sidebar panels. */
const ARTICLE_TYPES: Record<string, string[]> = {
  company: ['product'], blog: ['post'], docs: ['docPage'], careers: ['jobPosting'], 'real-estate': ['listing'], 'agent-knowledge': ['article', 'policy'],
}

for (const uc of USE_CASES) {
  test(`${uc.name}: a dashboard of its own, the Intro first; every widget answers`, async () => {
    createHttpApp(app) // the widgets' data providers are registered with the routes
    const pid = seeded.useCases.find((u) => u.key === uc.key)!.projectId
    const ctx = ctxOf(pid)
    const place = { scope: 'project' as const, id: pid, principal: ctx.access.principal, person: owner.id, superadmin: true, project: ctx.project, projectAccess: ctx.access, dataset: ctx.ds }
    const svc = new Dashboards(app)
    const v = svc.view(place)
    assert.equal(v.dashboard.owner, 'code', 'deployed from code, as a site deploys separe.config.ts')
    assert.equal(v.sections[0].key, 'welcome')
    assert.deepEqual(v.sections[0].widgets.map((w) => w.id), ['intro'])
    const others = v.sections.slice(1).flatMap((s) => s.widgets)
    assert.ok(others.length >= 3 && others.length <= 8, `${others.length} widgets after the Intro`)
    const intro = (await svc.data(place, 'intro', v.sections[0].widgets[0].settings)) as { data: { title: string; body: string; image: { id: string } | null; layout: string; ctas: { url: string }[] } }
    assert.ok(intro.data.title && intro.data.body, 'a title and a text')
    assert.ok(intro.data.ctas.length >= 1, 'a button to start with')
    // A picture of the project's own library, except where every picture is a private file (an intro never shows one).
    if (uc.private) assert.equal(intro.data.layout, 'none')
    else assert.ok(intro.data.image, `the intro image ${v.sections[0].widgets[0].settings.image} resolves`)
    for (const w of others) await svc.data(place, w.id, w.settings)
  })
}

test('Real estate: the share card of a listing has its price, and leaves it out when the price is on request', async () => {
  const pid = seeded.useCases.find((u) => u.key === 'real-estate')!.projectId
  const http = createHttpApp(app)
  const { secret: token } = app.admin.createToken({ projectId: pid, label: 'cards', permissions: ['content:read'] })
  const listings = app.content.query(ctxOf(pid), '*[_type == "listing"]{ _id, priceOnRequest, price }', {}, 'published').result as { _id: string; priceOnRequest?: boolean; price?: number }[]
  const price = async (id: string) => {
    const res = await http.request(`http://localhost:4400/plugins/seo/${pid}/cards/preview?id=${id}&perspective=published&json=1`, { headers: { authorization: `Bearer ${token}` } })
    const text = await res.text()
    assert.equal(res.status, 200, text)
    const card = JSON.parse(text) as { template: string; plan: { values: Record<string, string> } }
    assert.equal(card.template, 'listing')
    return card.plan.values['field.price']
  }
  assert.ok(await price(listings.find((l) => !l.priceOnRequest && l.price)!._id))
  assert.equal(await price(listings.find((l) => l.priceOnRequest)!._id), '')
})

test('the use cases with Discussions and Notes have threads and a team notebook', () => {
  const withBoth = USE_CASES.filter((u) => u.modules.includes('workspace.discussions') && u.modules.includes('workspace.notes'))
  assert.deepEqual(withBoth.map((u) => u.key).sort(), ['blog', 'careers', 'company', 'docs', 'real-estate', 'shop', 'wiki'])
  for (const uc of withBoth) {
    const pid = seeded.useCases.find((u) => u.key === uc.key)!.projectId
    const ctx = ctxOf(pid)
    const list = discussionService(app).list({ project: ctx.project, access: ctx.access }, { pageSize: 50 }) as { discussions: { pinned: unknown; answered: unknown }[] }
    assert.ok(list.discussions.length >= 3, `${uc.name}: ${list.discussions.length} discussions`)
    assert.ok(list.discussions.some((d) => d.pinned), `${uc.name}: a pinned discussion`)
    assert.ok(list.discussions.some((d) => d.answered), `${uc.name}: an answered question`)
    const raw = app.content.view(ctx.ds, 'raw')
    assert.ok([...raw.byType(NOTEBOOK_TYPE)].length >= 1, `${uc.name}: a notebook`)
    assert.ok([...raw.byType(NOTE_TYPE)].length >= 2, `${uc.name}: notes`)
  }
})

test('the writing types open in the article editor with sidebar panels; the wiki keeps the document mode', () => {
  for (const uc of USE_CASES) {
    const pid = seeded.useCases.find((u) => u.key === uc.key)!.projectId
    const types = app.schemas.get(pid).def.types
    for (const name of ARTICLE_TYPES[uc.key] ?? []) {
      const editor = (types.find((t) => t.name === name) as { editor?: { mode?: string; panels?: { fields: string[] }[] } } | undefined)?.editor
      assert.equal(editor?.mode, 'article', `${uc.name}: ${name}`)
      assert.ok((editor?.panels ?? []).filter((p) => p.fields.length).length >= 2, `${uc.name}: ${name} has panels`)
    }
  }
  const wiki = seeded.useCases.find((u) => u.key === 'wiki')!.projectId
  assert.equal((app.schemas.get(wiki).def.types.find((t) => t.name === 'wikiPage') as { editor?: { mode?: string } }).editor?.mode, 'document')
})

test('the Company website\'s pages are a tree: sections with their pages, paths that follow it', () => {
  const pid = seeded.useCases.find((u) => u.key === 'company')!.projectId
  const ctx = ctxOf(pid)
  const pages = [...app.content.view(ctx.ds, 'raw').byType('page')].filter((d) => !d._id.startsWith('drafts.') && !d._id.startsWith('versions.')) as { _id: string; parent?: { _ref: string } }[]
  const byId = new Map(pages.map((p) => [p._id, p]))
  const depth = (p: { parent?: { _ref: string } }): number => (p.parent && byId.has(p.parent._ref) ? 1 + depth(byId.get(p.parent._ref)!) : 0)
  assert.ok(pages.some((p) => depth(p) >= 1), 'pages under a parent')
  const top = pages.filter((p) => depth(p) === 0).length
  assert.ok(top <= 6, `${top} pages at the top level`)
  for (const [child, parent] of [['page-about', 'page-company'], ['page-schools', 'page-solutions']]) assert.equal(byId.get(child)?.parent?._ref, parent, child)
})

test('TES-779: the owner has one to three tools pinned in each project, tools that are on there, a different set in each', () => {
  const caller = { principal: { kind: 'user' as const, user: owner }, access: (pid: string) => resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner'), need: () => {}, instanceAdmin: () => {} }
  const pinsOf = (pid: string) => new Pins(app).list(caller, `project:${pid}`).views
  const sets = new Map<string, string>([['Demo site', pinsOf(seeded.project.id).map((v) => v.target).sort().join()]])
  for (const uc of USE_CASES) {
    const pid = seeded.useCases.find((u) => u.key === uc.key)!.projectId
    const pins = pinsOf(pid)
    assert.ok(uc.pins.length >= 1 && uc.pins.length <= 3, `${uc.name}: ${uc.pins.length} pins`)
    assert.deepEqual(pins.map((v) => v.target), uc.pins.map((t) => `tool:${t}`), `${uc.name}: the owner's pins, in order`)
    assert.deepEqual(seeded.useCases.find((u) => u.key === uc.key)!.pins, uc.pins.map((t) => `tool:${t}`))
    for (const t of uc.pins) assert.ok(demoPinToolOn(app, app.project(pid), t), `${uc.name}: ${t} is on`)
    assert.ok(pins.every((v) => v.available && v.label && !v.label.includes('/')), `${uc.name}: labelled like the Studio's pin button`)
    sets.set(uc.name, pins.map((v) => v.target).sort().join())
  }
  assert.equal(new Set(sets.values()).size, sets.size, `a different set in every project: ${JSON.stringify(Object.fromEntries(sets))}`)
  assert.equal(sets.get('Demo site'), DEMO_SITE_PINS.map((t) => `tool:${t}`).sort().join())
  // A tool that is off is never pinned: the Agent knowledge base has no forms, so Submissions is off there.
  const kb = seeded.useCases.find((u) => u.key === 'agent-knowledge')!.projectId
  assert.equal(demoPinToolOn(app, app.project(kb), 'submissions'), false)
  assert.equal(demoPinToolOn(app, app.project(kb), 'discussions'), false)
})

test('TES-945: Shop content has a conversation in which the assistant made a taxonomy and its field; its Undo works', async () => {
  const pid = seeded.useCases.find((u) => u.key === 'shop')!.projectId
  const ctx = ctxOf(pid)
  const svc = assistant(app)
  const conv = svc.store.list({ projectId: pid, userId: owner.id }, { page: 1, pageSize: 20, offset: 0, sort: 'updated', order: 'desc' }).conversations.find((c) => c.title === SHOP_STRUCTURE_TALK.ask)!
  assert.equal(conv.mode, 'do')
  const [asked, answer] = svc.store.messages(conv.id)
  assert.deepEqual([asked.content, answer.content], [SHOP_STRUCTURE_TALK.ask, SHOP_STRUCTURE_TALK.answer])
  const [card] = answer.proposals
  assert.deepEqual([card.status, card.auto, card.schema!.owner, card.schema!.problems], ['applied', true, 'live', []])
  assert.deepEqual(card.outcome!.terms, [{ taxonomy: 'activity', title: 'Activities', written: 5, published: true }])
  const fields = () => app.schemas.get(pid).get('product')!.fields!.map((f) => f.name)
  const terms = () => [...app.content.view(ctx.ds, 'published').byType('activity')] as { parent?: unknown }[]
  assert.ok(fields().includes('activities'))
  assert.deepEqual([terms().length, terms().filter((t) => t.parent).length], [5, 2])
  // Last: the copy of the demo this file has goes back to before the change.
  await svc.undo(ctx, conv.id, card.id)
  assert.ok(!fields().includes('activities'))
  assert.equal(app.schemas.get(pid).get('activity'), undefined)
  assert.equal(terms().length, 0)
})
