// 0.43: the demo shows tree structures in its main data and a private knowledge base. Pages are a tree type (built-in
// parent and order) whose nesting still gives /parent/child URLs, the page tree narrows to a site, the topic taxonomy has
// three levels in several branches, and the editorial handbook (TES-379) is a private type in production (owner,
// 2026-11-16), the assistant's knowledge source. TES-443: the handbook shows everything a Notion-style type can do.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHttpApp } from '../src/server/http.ts'
import { DEMO_PAGES, DEMO_GUIDE, DEMO_GUIDE_DE } from '../src/cli/seed.ts'
import { HANDBOOK_PAGES, HANDBOOK_VIEWS, handbookWords } from '../src/cli/seed/handbook-pages.ts'
import { DEMO_FORMS, DEMO_SUBMISSIONS } from '../src/cli/seed/forms.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { searchKnowledge } from '../src/ai/knowledge.ts'
import { projectAiSettings } from '../src/ai/access.ts'
import { validateDocument } from '../src/schema/validate.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const dir = mkdtempSync(join(tmpdir(), 'separe-seed-trees-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const realFetch = globalThis.fetch
globalThis.fetch = (async () => { throw new Error('no network in the seed') }) as typeof fetch
after(() => { globalThis.fetch = realFetch })

const { app, seeded } = await seededDemo({ dataDir: dir, publicUrl: 'http://cms.test', secondOrganization: false })
const http = createHttpApp(app)
const pid = seeded.project.id
const get = async (path: string, token?: string) => {
  const res = await http.request(`http://cms.test${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} })
  return { status: res.status, json: await res.json() as any }
}
const query = async (q: string, token = seeded.readToken, ds = 'production') => (await get(`/p/${pid}/v1/data/query/${ds}?${new URLSearchParams({ query: q })}`, token)).json.result

test('pages are a tree type: built-in parent and order, nested pages keep their /parent/child URLs', async () => {
  const page = app.schemas.get(pid).get('page')!
  assert.deepEqual(page.tree, { maxDepth: 4, orderable: true })
  assert.equal(page.fields.filter((f) => f.name === 'parent').length, 1, 'one parent: the built-in one')
  assert.ok(DEMO_PAGES.length >= 6)
  const urls = await query('{ "team": separe::url("team", "en", "main"), "open": separe::url("open-positions", "en", "main"), "privacy": separe::url("privacy", "en", "main"), "web": separe::url("web-design", "en", "main") }')
  assert.deepEqual(urls, { team: '/about/team', open: '/about/careers/open-positions', privacy: '/legal/privacy', web: '/services/web-design' })
})

test('the page tree: About › Careers › Open positions in order; narrowed to a site like the lists', async () => {
  const all = (await get(`/p/${pid}/v1/tree/production/page`, seeded.readToken)).json
  const top = all.nodes.filter((n: any) => n.depth === 0).map((n: any) => n.id)
  assert.deepEqual(top.filter((id: string) => id !== 'home-blog'), ['home', 'about', 'services', 'field-notebook', 'legal'])
  const open = all.nodes.find((n: any) => n.id === 'open-positions')
  assert.deepEqual([open.depth, open.path], [2, ['about', 'careers']])
  assert.deepEqual(all.nodes.filter((n: any) => n.parent === 'about').map((n: any) => n.id), ['team', 'careers'])
  const blog = (await get(`/p/${pid}/v1/tree/production/page?site=blog`, seeded.readToken)).json
  assert.deepEqual(blog.nodes.map((n: any) => n.id), ['home-blog'])
  const main = (await get(`/p/${pid}/v1/tree/production/page?site=main`, seeded.readToken)).json
  assert.ok(!main.nodes.some((n: any) => n.id === 'home-blog'))
  assert.equal(main.nodes.length, all.nodes.length - 1)
})

test('topics: three levels in several branches; posts are tagged at different levels', async () => {
  const topics: { _id: string; parent: string | null }[] = await query('*[_type == "topic"]{ _id, "parent": parent._ref }')
  assert.ok(topics.length >= 15 && topics.length <= 20, `${topics.length} topics`)
  const parentOf = new Map(topics.map((t) => [t._id, t.parent]))
  const depth = (id: string): number => (parentOf.get(id) ? 1 + depth(parentOf.get(id)!) : 0)
  const rootOf = (id: string): string => (parentOf.get(id) ? rootOf(parentOf.get(id)!) : id)
  const deepRoots = new Set(topics.filter((t) => depth(t._id) === 2).map((t) => rootOf(t._id)))
  assert.ok(deepRoots.size >= 2, 'three levels in at least two branches')
  const tagged: string[] = (await query('*[_type == "post"].topics[]._ref')).filter(Boolean)
  assert.deepEqual([...new Set(tagged.map(depth))].sort(), [0, 1, 2])
})

test('TES-379, TES-443 handbook: 25 to 35 pages in four levels, a private type in production, the assistant\'s knowledge source', async () => {
  assert.equal(app.schemas.get(pid).get('handbook')!.visibility, 'private')
  assert.ok(!app.admin.dataset(pid, 'handbook'), 'no separate handbook dataset')
  assert.ok(HANDBOOK_PAGES.length >= 25 && HANDBOOK_PAGES.length <= 35, `${HANDBOOK_PAGES.length} pages`)
  // Private: anonymous readers and the website's token never see a page (the privacy test below checks every path).
  assert.equal((await get(`/p/${pid}/v1/tree/production/handbook`)).status >= 400, true, 'no tree for anonymous readers')
  const tree = (await get(`/p/${pid}/v1/tree/production/handbook`, seeded.agentToken)).json
  assert.equal(tree.nodes.length, HANDBOOK_PAGES.length)
  // Sections, topics and sub-topics down to the type's maxDepth (4 levels: depth 0 to 3), in their manual order.
  assert.deepEqual(app.schemas.get(pid).get('handbook')!.tree, { maxDepth: 4, orderable: true })
  assert.deepEqual(tree.nodes.filter((n: any) => n.depth === 3).map((n: any) => n.id).sort(), ['handbook-accounts-and-access', 'handbook-citing-sources'], 'pages at the deepest level the type allows')
  assert.deepEqual(tree.nodes.filter((n: any) => n.depth === 0).map((n: any) => n.id),
    ['start-here', 'writing', 'seo', 'images-and-media', 'publishing', 'rituals', 'templates'].map((id) => `handbook-${id}`))
  assert.deepEqual(tree.nodes.filter((n: any) => n.parent === 'handbook-writing').map((n: any) => n.id),
    ['voice-and-tone', 'style-rules', 'titles-and-descriptions', 'writing-for-translation'].map((id) => `handbook-${id}`), 'siblings in their manual order')
  const parents = new Set(tree.nodes.map((n: any) => n.parent))
  assert.ok(tree.nodes.filter((n: any) => !parents.has(n.id)).length > HANDBOOK_PAGES.length / 2, 'many leaves')
  // Mostly published; two new pages being written (drafts only) and two published pages with newer drafts.
  const status = (s: string) => tree.nodes.filter((n: any) => n.status === s).map((n: any) => n.id).sort()
  assert.deepEqual(status('draft'), ['handbook-buddy-system', 'handbook-writing-for-translation'])
  assert.deepEqual(status('changed'), ['handbook-publishing-schedule', 'handbook-technical-seo'])
  assert.equal(status('published').length, HANDBOOK_PAGES.length - 4)
  assert.equal(await query('count(*[_type == "handbook"])'), 0, 'the website\'s read token never sees it')
  // The assistant's knowledge source: the right page answers each question (members read private types).
  assert.deepEqual(projectAiSettings(app, pid).knowledge.sources, [{ dataset: 'production', types: ['handbook'] }])
  const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
  const access = resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner')
  const top = (q: string) => searchKnowledge(app, access, q, { sources: projectAiSettings(app, pid).knowledge.sources, limit: 3 }).hits[0]
  const alt = top('alt text')
  assert.equal(alt?.id, 'handbook-alt-text')
  assert.deepEqual(alt.breadcrumb, ['Images and media'])
  assert.equal(top('meta description')?.id, 'handbook-titles-and-descriptions')
  // bm25 counts words over every dataset of the instance (the use-case projects too), and the engines rank close hits
  // differently: the section is among the first three, not always the first.
  const top3 = (q: string) => searchKnowledge(app, access, q, { sources: projectAiSettings(app, pid).knowledge.sources, limit: 3 }).hits.map((h) => h.id)
  assert.ok(top3('cropping and the focal point').includes('handbook-images-and-media'), String(top3('cropping and the focal point')))
  assert.deepEqual(top('accounts and access')?.breadcrumb, ['Start here', 'Onboarding', 'Your first week'])
  // English only, and no secrets in the seeded knowledge.
  for (const p of HANDBOOK_PAGES) assert.doesNotMatch(`${p.title} ${p.summary} ${JSON.stringify(p.body)} ${JSON.stringify(p.draft ?? '')}`, /sk-|api[_ ]?key|[áéíóúčďľňšťžô]/i, p.id)
})

test('0.54 (TES-443, TES-448, TES-449): the handbook shows every Notion-style feature: icons, covers, properties of each kind (TES-650: all fields), long pages, saved views', async () => {
  const schema = app.schemas.get(pid)
  const handbook = schema.get('handbook')!
  const PROPS = ['state', 'owner', 'team', 'audience', 'tags', 'reviewedAt', 'reviewDue', 'readingTime', 'confidential', 'related', 'sourceUrl', 'summary']
  // TES-650: what only some pages fill in is a field too: the priority and a meeting's facts.
  const MEETING = ['priority', 'meetingDate', 'meetingType', 'facilitator', 'decisions', 'actionItemsDone']
  assert.equal(handbook.editor?.mode, 'document')
  // TES-482: the computed "Related from" (the other side of `related`) sits after it; it is not a stored field.
  // TES-482 (N2): then the tasks of the page (the other side of a task's `page`), two rollups over them and a formula.
  assert.deepEqual(handbook.editor?.properties, [...PROPS.slice(0, 10), 'relatedFrom', 'backlog', 'openItems', 'nextItemDue', 'overdue', ...PROPS.slice(10), ...MEETING])
  assert.deepEqual(handbook.fields.find((f) => f.name === 'relatedFrom')?.from, { type: 'handbook', path: 'related', multiple: true })
  const field = (n: string) => handbook.fields.find((f) => f.name === n)!
  assert.deepEqual(PROPS.map((n) => field(n).type), ['string', 'user', 'string', 'array', 'array', 'date', 'date', 'number', 'boolean', 'array', 'url', 'text'])
  assert.ok(field('audience').options?.list && field('tags').options?.layout === 'tags', 'a multi-select and tags')
  // The body allows the article blocks of posts, (TES-722) toggles and a table of contents, (TES-723) columns, equations,
  // buttons and a breadcrumb, and (TES-522, 0.77) linked views of other databases.
  const members = (field('body').of ?? []).map((m) => m.name ?? m.type)
  assert.deepEqual(members, ['block', 'inlineImage', 'gallery', 'embed', 'code', 'table', 'video', 'audio', 'file', 'callout', 'divider', 'toggle', 'tableOfContents', 'columns', 'equation', 'button', 'breadcrumb', 'databaseView', 'syncedBlock'])
  const review = app.store.load(app.dataset(app.project(pid), 'production')).get('handbook-review-and-approval') as { body?: { _type: string; view?: string }[] } | undefined
  assert.deepEqual(review?.body?.filter((b) => b._type === 'databaseView').map((b) => b.view), ['post-calendar'], 'Review and approval embeds the blog\'s calendar')
  // TES-482: editor.mentions lets the text mention and link any document (not form submissions or singletons).
  const blockMember = (field('body').of ?? []).find((m) => m.type === 'block')!
  const mentionTo = (blockMember.of?.[0].to ?? []).map((t) => t.type)
  assert.equal(blockMember.of?.[0].type, 'mention')
  assert.ok(['handbook', 'post', 'author', 'page', 'guide'].every((t) => mentionTo.includes(t)), mentionTo.join(', '))
  assert.ok(!mentionTo.includes('siteSettings') && !mentionTo.includes('contactMessage'), 'no singletons, no form submissions')

  const store = app.store.load(app.dataset(app.project(pid)))
  const all = [...store.values()].filter((d) => d._type === 'handbook' && d._template !== true) // TES-482: the pages, not the templates
  const docs = all.filter((d) => !String(d._id).startsWith('drafts.'))
  const byId = new Map(all.map((d) => [String(d._id).replace(/^drafts\./, ''), d]))
  // An icon on every page; a cover with a hotspot on every section and on a few pages below them.
  assert.ok(all.every((d) => typeof d.icon === 'string' && d.icon.length > 0), 'every page has an icon')
  const sections = docs.filter((d) => !d.parent)
  for (const d of sections) assert.ok((d.cover as any)?.asset?._ref && (d.cover as any).hotspot, `${d._id} has a cover with a hotspot`)
  assert.ok(docs.filter((d) => (d.cover as any)?.asset?._ref).length > sections.length, 'covers below the sections too')
  // Every schema property is filled in on some pages and empty on others (so "Add property" has something to offer).
  for (const n of PROPS.filter((x) => x !== 'state' && x !== 'summary')) {
    const filled = docs.filter((d) => d[n] !== undefined && !(Array.isArray(d[n]) && !(d[n] as unknown[]).length)).length
    assert.ok(filled > 0 && filled < docs.length, `${n}: filled on ${filled} of ${docs.length}`)
  }
  // TES-650: no page has properties of its own; the priority and the meetings' facts are fields.
  assert.ok(all.every((d) => !('extraProperties' in d)), 'pages keep only their type\'s fields')
  assert.deepEqual(MEETING.map((n) => field(n).type), ['string', 'date', 'string', 'user', 'number', 'boolean'])
  const members_ = new Set(app.identity.store.members(pid).map((m) => m.id))
  assert.ok(docs.every((d) => !d.owner || members_.has((d.owner as { id: string }).id)), 'owners are members')
  assert.ok(docs.every((d) => !d.facilitator || members_.has((d.facilitator as { id: string }).id)), 'facilitators are members')

  // Long-form pages: at least six of 600 to 1500 words with an outline (h2 to h4); together they use every block the
  // body allows, nested lists, quotes, marks and links.
  const long = HANDBOOK_PAGES.filter((p) => handbookWords(p) >= 600)
  assert.ok(long.length >= 6, `${long.length} long pages`)
  const used = new Set<string>(), styles = new Set<string>(), marks = new Set<string>(), lists = new Set<string>()
  const hrefs: string[] = []
  const internal: string[] = []
  for (const p of long) {
    assert.ok(handbookWords(p) <= 1500, p.id)
    const body = byId.get(`handbook-${p.id}`)!.body as any[]
    for (const h of ['h2', 'h3', 'h4']) assert.ok(body.some((b) => b.style === h), `${p.id} has ${h}`)
    for (const b of body) {
      used.add(b._type)
      if (b._type !== 'block') continue
      styles.add(b.style)
      if (b.listItem) lists.add(`${b.listItem}${b.level}`)
      for (const c of b.children) for (const m of c.marks ?? []) marks.add(b.markDefs.some((d: any) => d._key === m) ? 'link' : m)
      for (const d of b.markDefs) { if (d.kind === 'internal') internal.push(d.reference._ref); else hrefs.push(d.href) }
    }
  }
  // TES-482 (N4): the synced block sits in two short pages (demo-showcase.test.ts checks it).
  assert.deepEqual([...used].sort(), [...members].filter((m) => m !== 'syncedBlock').sort(), 'every block kind in the long pages')
  for (const s of ['h2', 'h3', 'h4', 'blockquote', 'normal']) assert.ok(styles.has(s), s)
  for (const l of ['bullet1', 'bullet2', 'number1', 'number2']) assert.ok(lists.has(l), `nested lists: ${l}`)
  for (const m of ['strong', 'em', 'code', 'link']) assert.ok(marks.has(m), m)
  // TES-482: links between pages are links to documents (weak references), never Studio URLs; external links are absolute.
  assert.ok(internal.length > 10, 'internal links')
  assert.ok(hrefs.every((h) => typeof h === 'string' && h.startsWith('https://')), 'external links are absolute, and no Studio URL is left')
  assert.ok(hrefs.length > 0, 'external links')
  for (const id of internal) assert.ok(byId.has(id), id)
  // Mentions: of other pages and of people's author profiles; no title is stored.
  const mentions = all.flatMap((d) => ((d.body ?? []) as any[]).filter((b) => b._type === 'block').flatMap((b) => b.children.filter((c: any) => c._type === 'mention')))
  assert.ok(mentions.some((m: any) => m._ref === 'handbook-meeting-notes') && mentions.some((m: any) => m._ref === 'mira-novak'), 'a page and an author are mentioned')
  for (const m of mentions) assert.deepEqual(Object.keys(m).sort(), m.user ? ['_key', '_type', 'user'] : ['_key', '_ref', '_type', '_weak'], 'a mention stores the id only (TES-482 N3: a person, the user id)')
  assert.ok(mentions.some((m: any) => typeof m.user === 'string'), 'a person is mentioned')
  // Templates and Meeting notes have backlinks; the relation shows on the other page.
  const ctx = { project: app.project(pid), ds: app.dataset(app.project(pid)), access: resolveAccess({ kind: 'user', user: app.admin.listUsers().find((u) => u.isInstanceAdmin)! }, pid, () => 'owner') }
  for (const id of ['handbook-templates', 'handbook-meeting-notes', 'handbook-alt-text']) {
    const links = app.content.backlinks(ctx, id)
    assert.ok(links.total > 0, `${id} has backlinks`)
    assert.ok(links.backlinks.every((b) => b.via.length > 0 && b.via.every((v) => v.kind !== 'parent')), id)
  }
  assert.ok(app.content.backlinks(ctx, 'handbook-meeting-notes').backlinks.some((b) => b.via.some((v) => v.kind === 'mention' && /@Meeting notes/.test(v.snippet ?? ''))))

  // The seeded pages are valid documents: assets, references and members included.
  const member = (id: string) => (members_.has(id) ? { role: 'editor' } : undefined)
  for (const d of all) {
    const r = validateDocument(d, schema, { locales: ['en'], defaultLocale: 'en', lookup: (id) => (store.get(id) ?? store.get(`drafts.${id}`)) as never, isUnique: () => true, member })
    assert.deepEqual([r.errors, r.warnings ?? []], [[], []], String(d._id))
  }

  // Six saved views; each one answers rows.
  const post = async (path: string, body: unknown) => { const res = await http.request(`http://cms.test${path}`, { method: 'POST', headers: { authorization: `Bearer ${seeded.agentToken}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, json: await res.json() as any } }
  const views = (await get(`/v1/views/documents?scope=project:${pid}&dataset=production&type=handbook`, seeded.agentToken)).json.views
  assert.deepEqual(views.map((x: any) => [x.id, x.kind, x.groupBy ?? null]), Object.entries(HANDBOOK_VIEWS).filter(([, v]) => v.type === 'handbook').map(([id, v]) => [id, v.kind, v.groupBy ?? null]))
  const rows: Record<string, any> = {}
  for (const v of views) {
    const r = await post(`/v1/projects/${pid}/datasets/production/views/${v.id}/rows`, { limit: 200 })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.ok(r.json.rows.length > 0, `${v.id} has rows`)
    assert.equal(r.json.warnings, undefined, v.id)
    rows[v.id] = r.json
  }
  assert.equal(rows['all-pages'].total, HANDBOOK_PAGES.length, 'editors see the drafts too')
  const titles = rows['all-pages'].rows.map((r: any) => r.title)
  assert.deepEqual(titles, [...titles].sort((a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)), 'sorted by title')
  assert.deepEqual(rows['by-state'].groups.map((g: any) => [g.value, g.count > 0]), [['current', true], ['review', true], ['outdated', true], [null, false]])
  assert.ok(rows['needs-review'].rows.every((r: any) => r.values.state !== 'current' && r.values.reviewDue <= '2026-12-31'))
  assert.ok(rows['needs-review'].total >= 4 && rows['needs-review'].total < 10, `${rows['needs-review'].total} pages need a review`)
  assert.ok(rows['by-team'].groups.filter((g: any) => g.count > 0).length >= 5, 'pages in most teams')
  assert.deepEqual(rows['priorities'].groups.map((g: any) => [g.value, g.count > 0]), [['High', true], ['Medium', true], ['Low', true], [null, false]])
  assert.deepEqual(rows['meeting-notes'].rows.map((r: any) => r.values.meetingDate), ['2026-11-09', '2026-11-02', '2026-10-22'], 'meeting notes, newest first')
  // The example of docs/guides/notion-style-pages.md: the pages with priority High.
  const high = await post(`/v1/projects/${pid}/datasets/production/views/default.handbook.table/rows`, { view: { name: 'High', columns: ['priority'], filter: [{ field: 'priority', op: '==', value: 'High' }] } })
  assert.deepEqual(high.json.rows.map((r: any) => r._id).sort(), ['handbook-alt-text', 'handbook-onboarding', 'handbook-style-rules'])
})

const call = async (method: string, path: string, token?: string, body?: unknown) => {
  const res = await http.request(`http://cms.test${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, json: await res.json() as any }
}
const FORM_LIST = JSON.stringify(DEMO_FORMS)
const submissionsOf = (type: string) => DEMO_SUBMISSIONS.filter((s) => s.type === type)
const store = () => app.store.load(app.dataset(app.project(pid)))

test('production keeps private types: anonymous readers and public tokens never see the handbook or the form submissions', async () => {
  const schema = app.schemas.get(pid)
  for (const t of ['handbook', ...DEMO_FORMS]) assert.equal(schema.get(t)!.visibility, 'private', t)
  assert.deepEqual(app.admin.datasets(pid).map((d) => [d.name, d.visibility]).sort(), [['production', 'public'], ['staging', 'private']], 'one public dataset (and staging)')
  const aSubmission = [...store().values()].find((d) => d._type === 'quoteRequest')!._id
  const ids = ['handbook-onboarding', aSubmission]
  const probes = [
    `count(*[_type in ["handbook", ...${FORM_LIST}]])`,
    `count(*[_id in ${JSON.stringify(ids)}])`,
    'count(*[references("handbook-writing")])',
    'count(*[title match "Onboarding" || email match "*@tatra-outdoor.test" || company match "Tatra"])',
  ]
  // Anonymous, the Next.js read token, the browser preview token and the write-only forms token: nothing, in every perspective.
  for (const [who, token] of [['anonymous', undefined], ['read token', seeded.readToken], ['browser token', seeded.browserToken], ['forms token', seeded.formsToken]] as const) {
    for (const q of probes) {
      for (const perspective of ['published', 'drafts', 'raw']) {
        const r = await call('GET', `/p/${pid}/v1/data/query/production?${new URLSearchParams({ query: q, perspective })}`, token)
        assert.ok(r.status >= 400 || r.json.result === 0, `${who} ${perspective} ${q}: ${JSON.stringify(r.json)}`)
      }
    }
    const docs = await call('GET', `/p/${pid}/v1/data/doc/production/${ids.join(',')}`, token)
    assert.ok(docs.status >= 400 || docs.json.documents.length === 0, `${who}: GET /data/doc ${JSON.stringify(docs.json)}`)
    // Submissions API lists no form and exports nothing.
    const inbox = await call('GET', `/p/${pid}/v1/forms/production`, token)
    assert.ok(inbox.status >= 400 || inbox.json.forms.length === 0, `${who}: Submissions ${JSON.stringify(inbox.json).slice(0, 200)}`)
    assert.ok((await http.request(`http://cms.test/p/${pid}/v1/forms/production/newsletter/export`, { headers: token ? { authorization: `Bearer ${token}` } : {} })).status >= 400, `${who}: export`)
    assert.ok((await call('GET', `/v1/views/documents?scope=project:${pid}&dataset=production&type=handbook`, token)).status >= 400, `${who}: handbook views`)
    assert.ok((await call('POST', `/v1/projects/${pid}/datasets/production/views/default.handbook.table/rows`, token, {})).status >= 400, `${who}: handbook rows`)
  }
  // The Form export token reads the submissions (and the public content), never the handbook.
  assert.deepEqual(app.admin.tokens(pid).find((t) => t.label === 'Form export')?.types, { read: ['*', ...DEMO_FORMS], write: null })
  const exporter = async (q: string) => (await call('GET', `/p/${pid}/v1/data/query/production?${new URLSearchParams({ query: q })}`, seeded.exportToken)).json.result
  assert.equal(await exporter(`count(*[_type in ${FORM_LIST}])`), DEMO_SUBMISSIONS.length)
  assert.equal(await exporter('count(*[_type == "handbook"])'), 0)
  assert.equal(await exporter('*[_id == "handbook-onboarding"][0]'), null)
  assert.ok(await exporter('count(*[_type == "post"])') > 0, 'and the public content')
  assert.deepEqual(await exporter('*[_type == "newsletter" && "Events" in topics] | order(email asc).email'), ['casino-bonus@spam.test', 'david.cho@example.com', 'marta@studio-north.test'])
  const forms = await call('GET', `/p/${pid}/v1/forms/production`, seeded.exportToken)
  assert.deepEqual(forms.json.forms.map((f: any) => f.type), DEMO_FORMS)
  const csv = await http.request(`http://cms.test/p/${pid}/v1/forms/production/newsletter/export`, { headers: { authorization: `Bearer ${seeded.exportToken}` } })
  assert.equal(csv.status, 200)
  const lines = (await csv.text()).trim().split('\r\n')
  assert.equal(lines.length, 1 + submissionsOf('newsletter').length, 'a header and one row per signup')
  assert.match(lines.find((l) => l.includes('nina.fischer@example.com'))!, /Product news; Guides and tutorials/)
  assert.ok((await call('GET', `/v1/views/documents?scope=project:${pid}&dataset=production&type=handbook`, seeded.exportToken)).status >= 400, 'no handbook views for the export token')
  // The demo agent follows the handbook and triages Submissions.
  const agent = async (q: string) => (await call('GET', `/p/${pid}/v1/data/query/production?${new URLSearchParams({ query: q })}`, seeded.agentToken)).json.result
  assert.ok(await agent('count(*[_type == "handbook"])') > 25)
  assert.equal(await agent(`count(*[_type in ${FORM_LIST}])`), DEMO_SUBMISSIONS.length)
  // Members read both in the Studio; the custom Translator role (a read scope without them) reads neither.
  const as = (email: string) => app.identity.access({ kind: 'user', user: app.admin.userByEmail(email)! }, pid)
  const ds = app.dataset(app.project(pid))
  const count = (access: any, q: string) => app.content.query({ project: app.project(pid), ds, access }, q, {}, 'drafts').result
  for (const email of ['demo@example.com', 'mira@example.com', 'leo@example.com']) {
    // One more for the owner: "Freelancer rates" is restricted to a member who left (src/cli/seed/leaving.ts).
    assert.equal(count(as(email), 'count(*[_type == "handbook"])'), HANDBOOK_PAGES.length + (email === 'demo@example.com' ? 1 : 0), email)
    assert.equal(count(as(email), `count(*[_type in ${FORM_LIST}])`), DEMO_SUBMISSIONS.length, email)
  }
  assert.deepEqual([count(as('lena@example.com'), 'count(*[_type == "handbook"])'), count(as('lena@example.com'), `count(*[_type in ${FORM_LIST}])`)], [0, 0], 'the translator reads neither')
})

test('seven private forms with realistic submissions in every submission status, over the last five weeks', async () => {
  const schema = app.schemas.get(pid)
  const settings = (app.project(pid).settings as any).forms
  const inbox = (await call('GET', `/p/${pid}/v1/forms/production`, seeded.agentToken)).json
  assert.deepEqual(inbox.forms.map((f: any) => f.type), DEMO_FORMS, 'the Submissions screen lists every form, in the schema\'s order')
  for (const name of DEMO_FORMS) {
    const t = schema.get(name)!
    assert.equal(t.visibility, 'private', name)
    assert.equal(t.siteScoped, true, name)
    assert.ok(t.form?.enabled && t.form.honeypot, `${name}: enabled, with a honeypot`)
    assert.ok(settings[name].notify.emails.length > 0 && settings[name].retentionDays > 0, `${name}: notifications and retention`)
    const subs = submissionsOf(name)
    assert.ok(subs.length >= 4 && subs.length <= 10, `${name}: ${subs.length} submissions`)
    const f = inbox.forms.find((x: any) => x.type === name)
    const expected: Record<string, number> = {}
    for (const s of subs) expected[s.status] = (expected[s.status] ?? 0) + 1
    assert.equal(f.total, subs.length, name)
    assert.deepEqual(f.byStatus, expected, name)
    assert.deepEqual(Object.keys(f.byStatus).sort(), f.statuses.map((s: any) => s.value).sort(), `${name}: every status has submissions`)
    assert.equal(f.unread, expected.new, `${name}: the new ones are unread`)
    assert.ok(expected.spam >= 1 && expected.spam <= 2, `${name}: one or two spam`)
  }
  // The consultation form keeps its own statuses; the others use New, In progress, Resolved and Spam.
  assert.deepEqual(inbox.forms.find((f: any) => f.type === 'consultation').statuses.map((s: any) => s.value), ['new', 'scheduled', 'done', 'spam'])
  assert.deepEqual(inbox.forms.find((f: any) => f.type === 'newsletter').statuses.map((s: any) => s.value), ['new', 'in_progress', 'resolved', 'spam'])
  assert.equal(inbox.unread, DEMO_SUBMISSIONS.filter((s) => s.status === 'new').length)
  // The submissions came through the intake: hashed IP, consent text, page and site; spread over five weeks, newest first.
  const list = async (type: string, qs = '') => (await call('GET', `/p/${pid}/v1/forms/production/${type}/submissions?${qs}`, seeded.agentToken)).json
  const news = await list('newsletter')
  assert.deepEqual([...new Set(news.submissions.map((d: any) => d._sites[0]))].sort(), ['blog', 'main'], 'signups from both sites')
  for (const d of news.submissions) {
    assert.ok(d._submission.ip && d._submission.page && d._submission.formTitle === 'Get new posts by email', d._id)
    assert.match(d._submission.consents[0].text, /^Send me the Separe newsletter/)
    assert.ok(Array.isArray(d.topics) && d.topics.length > 0, `${d._id}: topics`)
  }
  // TES-486: the submissions in progress are assigned (the owner's work queue), with follow-up dates and some notes.
  const queue = (await Promise.all(DEMO_FORMS.map(async (t) => (await list(t, 'assignee=any')).submissions))).flat()
  assert.equal(queue.length, DEMO_SUBMISSIONS.filter((s) => s.status === 'in_progress').length)
  assert.ok(queue.every((d: any) => d._submission.assignee && /^\d{4}-\d{2}-\d{2}$/.test(d._submission.followUp)))
  assert.ok(queue.filter((d: any) => d._submission.notes?.length).length >= 3, 'some carry internal notes')
  assert.ok((await Promise.all(DEMO_FORMS.map(async (t) => (await list(t, 'due=true')).total))).reduce((a, b) => a + b, 0) >= 2, 'one overdue, one due today')
  const times = (await Promise.all(DEMO_FORMS.map(async (t) => (await list(t)).submissions.map((d: any) => Date.parse(d._submission.receivedAt) as number)))).flat()
  const span = (Math.max(...times) - Math.min(...times)) / 86_400_000
  assert.ok(span > 21 && span < 30, `received over ${span.toFixed(1)} days`)
  assert.ok(Math.max(...times) > Date.now() - 2 * 3_600_000, 'the newest arrived in the last two hours')
  // Two applications carry a CV and one consultation a brief: private PDF assets of the submission.
  const jobs = (await list('jobApplication')).submissions
  assert.equal(jobs.filter((d: any) => d.cv?.asset?._ref).length, 2)
  const cv = store().get(jobs.find((d: any) => d.cv).cv.asset._ref)!
  assert.deepEqual([cv.private, cv.mimeType], [true, 'application/pdf'])
  assert.equal((await list('consultation')).submissions.filter((d: any) => d.attachment).length, 1)
  // The tabs and the search: the counts per status after a search, a status tab, and the multi-select values.
  const tatra = await list('quoteRequest', 'q=tatra')
  assert.deepEqual([tatra.total, tatra.counts], [1, { in_progress: 1 }])
  const spam = await list('eventRegistration', 'status=spam')
  assert.deepEqual(spam.submissions.map((d: any) => d.email), ['free-tickets@spam.test'])
  const quotes = (await list('quoteRequest')).submissions
  assert.deepEqual(quotes.find((d: any) => d.company === 'Novak & Partners').services, ['Web design', 'Development', 'Content'])
  // The seeded submissions are valid documents of their types.
  for (const d of [...store().values()].filter((x) => DEMO_FORMS.includes(x._type as string))) {
    const r = validateDocument(d, schema, { locales: ['en'], defaultLocale: 'en', sites: ['main', 'blog'], forPublish: true, lookup: (id) => store().get(id) as never, isUnique: () => true })
    assert.deepEqual(r.errors, [], String(d._id))
  }
})

test('the new forms still refuse bad input at the intake', async () => {
  const post = (type: string, fields: Record<string, unknown>, origin?: string) => http.request(`http://cms.test/p/${pid}/v1/forms/production/${type}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) }, body: JSON.stringify({ _site: 'main', ...fields }) })
  const res = async (r: Response | Promise<Response>) => { const x = await r; return { status: x.status, json: await x.json() as any } }
  const paths = (r: { json: any }) => (r.json.error?.details ?? []).map((d: any) => `${d.path}:${d.code}`)
  // The newsletter (rate limit: 3 a minute per visitor): the topics are required and must come from the list.
  const noTopics = await res(post('newsletter', { email: 'a@example.com', consent: true }))
  assert.deepEqual([noTopics.status, paths(noTopics)], [422, ['topics:required']])
  const badTopic = await res(post('newsletter', { email: 'a@example.com', topics: ['Product news', 'Crypto'], consent: true }))
  assert.equal(badTopic.status, 422)
  assert.ok(paths(badTopic).some((p: string) => p.startsWith('topics')), JSON.stringify(badTopic.json))
  const ok = await res(post('newsletter', { email: 'a@example.com', topics: ['Product news', 'Events'], consent: true }))
  assert.equal(ok.status, 201, JSON.stringify(ok.json))
  assert.deepEqual(store().get(ok.json.id)!.topics, ['Product news', 'Events'])
  // Event registrations: at most three guests, a ticket from the list, consent required.
  const guests = await res(post('eventRegistration', { event: 'field-showcase', name: 'A', email: 'a@example.com', ticket: 'Standard', day: '2026-12-03', guests: 5, consent: true }))
  assert.deepEqual([guests.status, paths(guests)], [422, ['guests:max']])
  const noConsent = await res(post('eventRegistration', { event: 'field-showcase', name: 'A', email: 'a@example.com', ticket: 'Standard', day: '2026-12-03' }))
  assert.deepEqual([noConsent.status, noConsent.json.error.code], [422, 'consent_required'])
  const ticket = await res(post('eventRegistration', { event: 'field-showcase', name: 'A', email: 'a@example.com', ticket: 'VIP', day: '2026-12-03', consent: true }))
  assert.deepEqual([ticket.status, paths(ticket)], [422, ['ticket:not_in_list']])
  // Job applications take a PDF only.
  const fd = new FormData()
  for (const [k, v] of Object.entries({ _site: 'main', name: 'A', email: 'a@example.com', position: 'Content designer', coverLetter: 'Hello', consent: 'on' })) fd.append(k, v)
  fd.append('cv', new File(['plain text, not a PDF'], 'cv.txt', { type: 'text/plain' }))
  const txt = await res(http.request(`http://cms.test/p/${pid}/v1/forms/production/jobApplication`, { method: 'POST', body: fd }))
  assert.deepEqual([txt.status, txt.json.error.code], [415, 'unsupported_media_type'])
  // Quote requests: only the demo websites may post from a browser; the budget comes from the list.
  const quote = { company: 'A', name: 'A', email: 'a@example.com', services: ['SEO'], budget: 'Under €5,000', message: 'Hi', consent: true }
  const foreign = await res(post('quoteRequest', quote, 'https://elsewhere.example'))
  assert.deepEqual([foreign.status, foreign.json.error.code], [403, 'origin_not_allowed'])
  const budget = await res(post('quoteRequest', { ...quote, budget: 'A lot' }, 'http://localhost:3000'))
  assert.deepEqual([budget.status, paths(budget)], [422, ['budget:not_in_list']])
  assert.equal((await res(post('quoteRequest', quote, 'http://localhost:3000'))).status, 201)
})

test('0.43 (TES-412): the user guide is a translatable page tree; German is the websites\' second language (/de)', async () => {
  const settings = app.project(pid).settings
  assert.deepEqual(settings.i18n?.languages.map((l) => [l.id, l.tag, l.enabled]), [['en', 'en-US', true], ['de', 'de-DE', true]])
  const guide = app.schemas.get(pid).get('guide')!
  assert.equal(guide.i18n, 'document')
  assert.deepEqual(guide.tree, { maxDepth: 3, orderable: true })
  const tree = async (lang: string) => (await get(`/p/${pid}/v1/tree/production/guide?lang=${lang}`, seeded.readToken)).json
  const en = await tree('en')
  assert.equal(en.count, DEMO_GUIDE.length)
  // TES-477: the private section "Internal notes" and the page that inherits from it are not there for the read token.
  const stored = app.store.load(app.admin.dataset(pid, 'production')!)
  assert.equal(stored.get('guide-internal')!._visibility, 'private')
  assert.deepEqual([stored.get('guide-launch-checklist')!._visibility, stored.get('guide-launch-checklist')!._inheritedVisibility], [undefined, 'private'])
  assert.equal(en.nodes.some((n: any) => n.id === 'guide-internal' || n.id === 'guide-launch-checklist'), false)
  assert.deepEqual(en.nodes.map((n: any) => `${'-'.repeat(n.depth)}${n.id}`), ['guide-start', '-guide-account', '-guide-first-page', 'guide-editing', '-guide-drafts', '-guide-page-layout', 'guide-publishing', '-guide-releases'])
  assert.deepEqual(en.nodes.find((n: any) => n.id === 'guide-start').translations, ['de', 'en'])
  assert.deepEqual(en.nodes.find((n: any) => n.id === 'guide-publishing').translations, ['en'], 'the Publishing branch is untranslated on purpose')
  // Each German translation sits under the German translation of its source's parent (placed by the translate action).
  const de = await tree('de')
  assert.equal(de.count, Object.keys(DEMO_GUIDE_DE).length)
  assert.deepEqual(de.nodes.map((n: any) => `${'-'.repeat(n.depth)}${n.id}`), ['guide-start--de', '-guide-account--de', '-guide-first-page--de', 'guide-editing--de', '-guide-drafts--de'])
  assert.equal(de.nodes[0].title, 'Erste Schritte')
  assert.equal(de.nodes.filter((n: any) => n.status !== 'published').length, 0)
  // The websites are English and German (the Next.js example's language switcher and hreflang).
  assert.equal(await query('separe::url("about", "de", "main")'), '/de/about')
  assert.equal(await query('separe::url("hello-world--de", "de", "main")'), '/de/blog/hallo-welt', 'a translated post has a German slug')
  assert.equal(await query('separe::locale(*[_id == "home"][0].sections[0].heading, "de")'), 'Strukturierte Inhalte für jede Website')
  assert.ok(String(await query('pt::text(*[_id == "guide-account--de"][0].body)')).includes('Zwei-Faktor'), 'the guide pages have a body in both languages')
  // No Slovak left in the demo: every localized value is English or German.
  assert.equal(await query('count(*[_lang == "sk" || defined(title.sk) || defined(seo.metaTitle.sk)])'), 0)
})

test('TES-413 featured image: pages get the built-in field, posts mark mainImage; SEO uses it as the share image', async () => {
  const page = app.schemas.get(pid).get('page')!
  assert.deepEqual(page.featuredImage, { field: 'featuredImage' })
  const f = page.fields.find((x) => x.name === 'featuredImage')!
  assert.equal(f.type, 'image')
  assert.equal(f.options?.hotspot, true)
  assert.ok(page.fields.some((x) => x.name === 'parent'), 'still a tree')
  assert.deepEqual(app.schemas.get(pid).get('post')!.featuredImage, { field: 'mainImage' })
  assert.ok(app.schemas.get(pid).get('post')!.fields.every((x) => x.name !== 'featuredImage'), 'no second image field on posts')
  // A few pages carry one; the rest show the empty state in the Studio.
  const withImage = await query('*[_type == "page" && defined(featuredImage.asset)]._id')
  assert.ok(withImage.includes('home') && withImage.includes('about'), JSON.stringify(withImage))
  assert.ok(!withImage.includes('team'))
  // The SEO plugin: the demo has Share images on (0.44, TES-414), so /about shares its generated card (the featured
  // image inside it); with the part off, the featured image itself, and explain names it.
  const m = await get(`/plugins/seo/${pid}/meta?path=/about&site=main&explain=1`)
  assert.equal(m.status, 200, JSON.stringify(m.json))
  assert.match(m.json.openGraph.images[0].url, new RegExp(`/plugins/seo/${pid}/card/production/about\\.jpg\\?v=`))
  assert.deepEqual([m.json.openGraph.images[0].width, m.json.openGraph.images[0].type], [1200, 'image/jpeg'])
  assert.equal(m.json.sources.ogImage.label, 'Share images › demo-brand template')
  app.plugins.switchProject(pid, { 'seo.images': false })
  const plain = await get(`/plugins/seo/${pid}/meta?path=/about&site=main&explain=1`)
  assert.match(plain.json.openGraph.images[0].url, /\/images\//)
  assert.equal(plain.json.sources.ogImage.field, 'featuredImage')
  assert.equal(plain.json.sources.ogImage.label, 'This page › Featured image')
  app.plugins.switchProject(pid, { 'seo.images': true })
})
