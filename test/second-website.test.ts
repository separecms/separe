// TES-960: a project gets its second website (PUT /v1/projects/:pid/sites with `assign`, src/content/site-assign.ts).
//   - the dry run counts the documents that would be on no website, and says what `assign` leaves
//   - every document gets its website before the sites are saved: drafts, published versions, private types, every dataset
//   - the live website loses nothing for a moment, and an interrupted run leaves it as it was and continues
//   - old addresses keep answering, stored content that comes back goes to the first website
//   - no webhooks, no content edits, reviews stay valid; who may not do it, and where it is refused
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { securityHarness, type Res } from './security-helpers.ts'
import { decideTask } from './task-helpers.ts'
import { SepareError } from '../src/lib/errors.ts'
import { expand, UNRESTRICTED } from '../src/auth/permissions.ts'
import { assertAssignable } from '../src/content/site-assign.ts'

const h = await securityHarness()
const { app, call } = h
after(() => h.cleanup())

const MAIN = { id: 'main', name: 'Main', url: 'https://www.example.com' }
const BLOG = { id: 'blog', name: 'Blog', url: 'https://blog.example.com' }
const TWO = [MAIN, BLOG]
const TO_MAIN = { sites: ['main'] }
const TYPES = [
  { name: 'post', title: 'Post', type: 'document', siteScoped: true, fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'slug', type: 'slug' }] },
  { name: 'page', title: 'Page', type: 'document', siteScoped: true, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
  { name: 'lead', title: 'Lead', type: 'document', siteScoped: true, visibility: 'private', fields: [{ name: 'email', type: 'string' }] },
  { name: 'author', title: 'Author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
  { name: 'siteSettings', title: 'Site settings', type: 'document', singleton: 'perSite', fields: [{ name: 'siteName', type: 'string' }] },
]
const slug = (current: string) => ({ _type: 'slug', current })
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, r.text); return r.json }
const refused = (r: Res, status: number, code: string) => { assert.equal(r.status, status, r.text); assert.equal(r.json.error.code, code, r.text); return r.json.error }

/** A project with one website and content from before it had sites. */
async function make(name: string, docs: Record<string, unknown>[] = []) {
  const pid = ok(await call('POST', '/v1/projects', { body: { name } }), 201).project.id as string
  ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: TYPES } } }))
  ok(await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { preview: { url: 'https://www.example.com/api/draft?path={path}', secret: 'one-secret' } } } }))
  ok(await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { permalinks: { post: { pattern: '/blog/{slug}' }, page: { pattern: '/{slug}' } } } } }))
  const p = {
    pid,
    ds: (n = 'production') => app.dataset(app.project(pid), n),
    raw: (n = 'production') => app.store.load(p.ds(n)),
    write: async (list: Record<string, unknown>[], n = 'production') => { for (let i = 0; i < list.length; i += 500) ok(await call('POST', `/p/${pid}/v1/data/mutate/${n}`, { body: { mutations: list.slice(i, i + 500).map((d) => ({ createOrReplace: d })) } })) },
    act: (actions: unknown[], o: object = {}) => call('POST', `/p/${pid}/v1/data/actions/production`, { ...o, body: { actions } }),
    put: (body: object, o: object = {}) => call('PUT', `/v1/projects/${pid}/sites`, { ...o, body }),
    sites: () => app.project(pid).settings.sites ?? [],
    resolve: async (path: string, site?: string) => (await call('GET', `/p/${pid}/v1/routes/production/resolve?path=${encodeURIComponent(path)}${site ? `&site=${site}` : ''}`, { anonymous: true })).json,
    history: async (id: string) => ok(await call('GET', `/p/${pid}/v1/data/history/production/documents/${id}`)).revisions as { rev: string; kind: string }[],
  }
  if (docs.length) await p.write(docs)
  return p
}
const CONTENT = [
  { _id: 'hello', _type: 'post', title: 'Hello', slug: slug('hello') },
  { _id: 'drafts.hello', _type: 'post', title: 'Hello, edited', slug: slug('hello') },
  { _id: 'drafts.idea', _type: 'post', title: 'Idea', slug: slug('idea') },
  { _id: 'about', _type: 'page', title: 'About', slug: slug('about') },
  { _id: 'l1', _type: 'lead', email: 'a@example.com' },
  { _id: 'ann', _type: 'author', name: 'Ann' },
]

test('the dry run counts the documents that would be on no website, and writes nothing', async () => {
  const p = await make('Counts', CONTENT)
  ok(await call('POST', `/v1/projects/${p.pid}/datasets`, { body: { name: 'staging', visibility: 'private' } }), 201)
  await p.write([{ _id: 'hello', _type: 'post', title: 'Hello', slug: slug('hello') }], 'staging')
  const before = JSON.stringify([...p.raw().values()])
  const r = ok(await p.put({ sites: TWO, dryRun: true }))
  assert.deepEqual(r.unassigned, { documents: 5, datasets: [{ dataset: 'production', documents: 4 }, { dataset: 'staging', documents: 1 }],
    types: [{ type: 'post', title: 'Post', documents: 3 }, { type: 'lead', title: 'Lead', documents: 1 }, { type: 'page', title: 'Page', documents: 1 }] })
  assert.deepEqual([r.urlImpact.removed, r.urlImpact.changed, r.urlImpact.added], [2, 0, 0], 'without assign the two pages leave the website')
  const given = ok(await p.put({ sites: TWO, assign: TO_MAIN, dryRun: true }))
  assert.equal(given.unassigned.documents, 5)
  assert.deepEqual([given.urlImpact.removed, given.urlImpact.changed, given.urlImpact.added], [0, 0, 0], 'the first website keeps its addresses')
  const both = ok(await p.put({ sites: TWO, assign: { sites: ['main'], types: { page: ['main', 'blog'] } }, dryRun: true }))
  assert.deepEqual([both.urlImpact.removed, both.urlImpact.added], [0, 1])
  assert.deepEqual(p.sites(), [])
  assert.equal(JSON.stringify([...p.raw().values()]), before)
})

test('the documents go to the first website: drafts, published versions, private types and every dataset', async () => {
  const p = await make('Assign', CONTENT)
  ok(await call('POST', `/v1/projects/${p.pid}/datasets`, { body: { name: 'staging', visibility: 'private' } }), 201)
  await p.write([{ _id: 'hello', _type: 'post', title: 'Hello', slug: slug('hello') }], 'staging')
  const hook = ok(await call('POST', `/v1/projects/${p.pid}/hooks`, { body: { name: 'all', url: 'https://hooks.example.test/x', dataset: 'production', events: ['published', 'unpublished', 'deleted'], includePrivate: true } }), 201).hook.id
  const updated = p.raw().get('hello')!._updatedAt
  const r = ok(await p.put({ sites: TWO, assign: { sites: ['main'], types: { page: ['main', 'blog'] } } }))
  assert.equal(r.assigned, 5)
  assert.equal(r.unassigned, undefined)
  const sitesOf = (id: string, n?: string) => p.raw(n).get(id)?._sites
  assert.deepEqual(['hello', 'drafts.hello', 'drafts.idea', 'l1'].map((id) => sitesOf(id)), [['main'], ['main'], ['main'], ['main']])
  assert.deepEqual([sitesOf('about'), sitesOf('ann'), sitesOf('hello', 'staging')], [['main', 'blog'], undefined, ['main']])
  assert.equal(p.raw().get('hello')!._updatedAt, updated, 'not a content edit')
  assert.deepEqual(p.sites().map((s) => s.id), ['main', 'blog'])
  assert.equal((await p.history('hello'))[0].kind, 'sites')
  assert.deepEqual([(await p.resolve('/blog/hello')).id, (await p.resolve('/blog/hello', 'blog')).status, (await p.resolve('/about', 'blog')).id], ['hello', 404, 'about'])
  const sent = app.admin.db.prepare('SELECT COUNT(*) AS n FROM webhook_deliveries WHERE webhook_id = ?').get(hook) as { n: number }
  assert.equal(Number(sent.n), 0, 'no webhook for documents whose content is the same')
  const log = ok(await call('GET', `/v1/projects/${p.pid}/activity?action=project.sites_updated`))
  const events = (log.entries ?? log.events ?? log.activity) as { details?: { assigned?: number }; summary?: string }[]
  assert.equal(events.length, 1)
  assert.equal(events[0].details?.assigned, 5)
  assert.match(String(events[0].summary), /gave 5 documents to a site/)
  // The same request again has nothing to do.
  assert.equal(ok(await p.put({ sites: TWO, assign: TO_MAIN })).assigned, 0)
  // A third website leaves everything where it is.
  const third = ok(await p.put({ sites: [...TWO, { id: 'shop', name: 'Shop', url: 'https://shop.example.com' }], assign: TO_MAIN }))
  assert.deepEqual([third.assigned, sitesOf('hello'), third.urlImpact.removed], [0, ['main'], 0])
})

test('thousands of documents: visitors lose nothing for a moment, and what is created meanwhile is not left out', async () => {
  const many = Array.from({ length: 2300 }, (_, i) => ({ _id: `p${i}`, _type: 'post', title: `Post ${i}`, slug: slug(`p${i}`) }))
  const p = await make('Thousands', many)
  const seen: number[] = []
  let running = true, probes = 0
  const watch = (async () => {
    while (running) {
      const site = p.sites()[0]?.id
      const list = ok(await call('GET', `/p/${p.pid}/v1/routes/production/list?limit=1&type=post${site ? `&site=${site}` : ''}`, { anonymous: true }))
      seen.push(list.total)
      const q = await call('POST', `/p/${p.pid}/v1/data/query/production`, { anonymous: true, body: { query: 'count(*[_type == "post" && (!defined($site) || $site in _sites)])', params: { site: site ?? null } } })
      seen.push(q.json.result)
      if (probes++ === 2) await p.write([{ _id: 'late', _type: 'post', title: 'Late', slug: slug('late') }, { _id: 'p0', _type: 'post', title: 'Post 0, edited', slug: slug('p0') }])
      await sleep(0)
    }
  })()
  const r = ok(await p.put({ sites: TWO, assign: TO_MAIN }))
  running = false
  await watch
  assert.ok(probes > 3, `requests were served in between (${probes})`)
  assert.ok(seen.every((n) => n >= 2300), `always on the website: ${[...new Set(seen)]}`)
  assert.equal(r.assigned, 2301)
  assert.deepEqual([p.raw().get('late')?._sites, p.raw().get('p0')?._sites, p.raw().get('p0')?.title], [['main'], ['main'], 'Post 0, edited'])
})

test('a run that stops half way changes no website, says how far it came and continues', async () => {
  const p = await make('Stops', Array.from({ length: 700 }, (_, i) => ({ _id: `p${i}`, _type: 'post', title: `Post ${i}`, slug: slug(`p${i}`) })))
  let commits = 0
  const off = app.content.listen({ name: 'test-stop', drafts: true, quiet: true, inTransaction: true, run: (ctx) => { if (ctx.project.id === p.pid && ++commits === 2) throw new SepareError(503, 'store_busy', 'The database is busy') } })
  const e = refused(await p.put({ sites: TWO, assign: TO_MAIN }), 503, 'store_busy')
  off()
  assert.match(e.message, /^The websites were not changed: /)
  assert.equal(e.details.assigned, 250)
  assert.match(e.hint, /same request again/)
  assert.deepEqual(p.sites(), [])
  assert.equal((await p.resolve('/blog/p1')).id, 'p1')
  assert.equal((await p.resolve('/blog/p699')).id, 'p699')
  assert.equal(ok(await p.put({ sites: TWO, assign: TO_MAIN })).assigned, 450)
  assert.equal(ok(await p.put({ sites: TWO, dryRun: true })).unassigned, undefined)
})

test('an address renamed before the second website still redirects, and again after the way back', async () => {
  const p = await make('Renamed', CONTENT)
  ok(await call('PATCH', `/v1/projects/${p.pid}/redirect-settings`, { body: { auto: true } }))
  ok(await p.act([{ actionType: 'sanity.action.document.edit', publishedId: 'about', patch: { set: { slug: slug('about-us') } } }, { actionType: 'sanity.action.document.publish', publishedId: 'about' }]))
  const to = async (site?: string) => { const r = await p.resolve('/about', site); return [r.status, r.redirect ?? r.location ?? r.to] }
  const before = await to()
  assert.equal(before[0], 308, JSON.stringify(await p.resolve('/about')))
  ok(await p.put({ sites: TWO, assign: TO_MAIN }))
  assert.deepEqual(await to(), before)
  assert.deepEqual(await to('main'), before)
  assert.equal((await to('blog'))[0], 404, 'the page was never on the blog')
  // Without the automatic redirect the stored address does it alone.
  app.admin.db.prepare('DELETE FROM redirects WHERE project_id = ?').run(p.pid); (app.routes.redirects as any).dropDataset(p.pid, p.ds().id)
  assert.equal((await to('main'))[0], 308)
  // The way back: one website again, with every page and its old address.
  const back = ok(await p.put({ sites: [], force: true }))
  assert.deepEqual([back.sites, back.urlImpact.removed, back.urlImpact.changed], [[], 0, 0])
  assert.equal((await to())[0], 308)
  assert.equal((await p.resolve('/blog/hello')).id, 'hello')
})

test('documents that name only the second website are counted, not moved', async () => {
  const p = await make('Elsewhere', CONTENT)
  ok(await p.put({ sites: TWO, assign: { sites: ['main'], types: { page: ['blog'] } } }))
  ok(await p.put({ sites: [], force: true }))
  assert.equal((await p.resolve('/about')).id, 'about', 'one website shows everything')
  const dry = ok(await p.put({ sites: TWO, assign: TO_MAIN, dryRun: true }))
  assert.deepEqual([dry.elsewhere, dry.unassigned], [1, undefined])
  ok(await p.put({ sites: TWO, assign: TO_MAIN }))
  assert.deepEqual(p.raw().get('about')?._sites, ['blog'])
})

test('what was stored before comes back to the first website: Trash, an older revision, a release', async () => {
  const p = await make('Back', CONTENT)
  await p.write([{ _id: 'old', _type: 'post', title: 'Old', slug: slug('old') }])
  ok(await p.act([{ actionType: 'sanity.action.release.create', releaseId: 'rspring', metadata: { title: 'Spring', releaseType: 'undecided' } },
    { actionType: 'sanity.action.document.version.create', publishedId: 'fresh', versionId: 'versions.rspring.fresh', document: { _type: 'post', title: 'Fresh', slug: slug('fresh') } },
    { actionType: 'sanity.action.document.version.create', publishedId: 'about', versionId: 'versions.rspring.about', document: { _type: 'page', title: 'About, spring', slug: slug('about') } }]))
  ok(await p.act([{ actionType: 'sanity.action.document.delete', publishedId: 'old' }]))
  const rev = p.raw().get('hello')!._rev
  ok(await p.put({ sites: TWO, assign: { sites: ['main'], types: { page: ['main', 'blog'] } } }))
  ok(await call('POST', `/p/${p.pid}/v1/trash/production/restore`, { body: { id: 'old' } }))
  assert.deepEqual((p.raw().get('old') ?? p.raw().get('drafts.old'))?._sites, ['main'])
  ok(await p.act([{ actionType: 'separe.action.document.restore', publishedId: 'hello', revision: rev }]))
  assert.deepEqual(p.raw().get('drafts.hello')?._sites, ['main'])
  ok(await p.act([{ actionType: 'sanity.action.release.publish', releaseId: 'rspring' }]))
  assert.deepEqual([p.raw().get('fresh')?._sites, p.raw().get('about')?._sites, p.raw().get('about')?.title], [['main'], ['main', 'blog'], 'About, spring'])
  // A new document that says nothing goes to every website, as before.
  ok(await p.act([{ actionType: 'sanity.action.document.create', publishedId: 'new', attributes: { _type: 'post', title: 'New' } }]))
  assert.deepEqual(p.raw().get('drafts.new')?._sites, ['main', 'blog'])
})

test('an approved draft stays approved', async () => {
  const p = await make('Reviewed')
  const ann = await h.member('ann@second.test', 'editor', p.pid), ben = await h.member('ben@second.test', 'editor', p.pid)
  const as = (w: { cookie: string; csrf: string }) => ({ cookie: w.cookie, csrf: w.csrf })
  ok(await call('PUT', `/v1/projects/${p.pid}/approval-rules`, { body: { rules: [{ id: 'four-eyes', review: true, types: ['post'], approvers: { roles: ['editor'] } }] } }))
  ok(await p.act([{ actionType: 'sanity.action.document.create', publishedId: 'plan', attributes: { _type: 'post', title: 'Plan', slug: slug('plan') } }], as(ann)))
  const review = ok(await p.act([{ actionType: 'separe.action.document.requestReview', publishedId: 'plan' }], as(ann))).reviews[0]
  ok(await decideTask(call, `/v1/projects/${p.pid}/tasks`, review.review.taskId, { ...as(ben), body: { decision: 'approve' } }))
  ok(await p.put({ sites: TWO, assign: TO_MAIN }))
  assert.deepEqual(p.raw().get('drafts.plan')?._sites, ['main'])
  ok(await p.act([{ actionType: 'sanity.action.document.publish', publishedId: 'plan' }], as(ann)))
  assert.deepEqual(p.raw().get('plan')?._sites, ['main'])
})

test('refused before anything is written: who may not, a frozen dataset, a locked type, an assignment that does not fit', async () => {
  const p = await make('Refused', CONTENT)
  const untouched = () => { assert.deepEqual(p.sites(), []); assert.ok([...p.raw().values()].every((d) => d._sites === undefined)) }
  const editor = await h.member('editor@second.test', 'editor', p.pid)
  refused(await p.put({ sites: TWO, assign: TO_MAIN }, { cookie: editor.cookie, csrf: editor.csrf }), 403, 'forbidden')
  refused(await p.put({ sites: TWO, assign: TO_MAIN, dryRun: true }, { token: await h.token(['content:read', 'content:write', 'content:publish'], {}, p.pid) }), 403, 'forbidden')
  refused(await p.put({ sites: TWO, assign: TO_MAIN }, { anonymous: true }), 401, 'unauthorized')
  // An admin whose credential reaches one dataset cannot leave the documents of the others without a website.
  ok(await call('POST', `/v1/projects/${p.pid}/datasets`, { body: { name: 'staging', visibility: 'private' } }), 201)
  await p.write([{ _id: 'hello', _type: 'post', title: 'Hello', slug: slug('hello') }], 'staging')
  const limited = { principal: { kind: 'token' }, projectId: p.pid, perms: expand(['admin']), datasets: ['production'], types: UNRESTRICTED, author: 'test' }
  assert.throws(() => assertAssignable(app, limited as never, p.pid, { sites: TWO }), (e: any) => e.status === 403 && e.code === 'forbidden' && /in staging/.test(e.message) && /every dataset/.test(e.hint))
  for (const [assign, words] of [[{ sites: [] }, /assign\.sites must be a list/], [{ sites: ['nope'] }, /names no site of the list: nope/], [{ sites: ['main'], types: { author: ['main'] } }, /"author" is not a site scoped/],
    [{ sites: ['main'], types: { post: ['nope'] } }, /assign\.types\.post/], [{ sites: ['main'], all: true }, /Unknown key in assign: all/], ['main', /must be an object/]] as const) {
    const e = refused(await p.put({ sites: TWO, assign, dryRun: true }), 400, 'bad_request')
    assert.match(e.message, words)
    assert.match(e.hint, /assign: \{/)
  }
  refused(await p.put({ sites: [], assign: TO_MAIN }), 400, 'bad_request')
  ok(await call('PATCH', `/v1/projects/${p.pid}/datasets/production`, { body: { frozen: true } }))
  for (const dryRun of [true, false]) refused(await p.put({ sites: TWO, assign: TO_MAIN, dryRun }), 409, 'dataset_frozen')
  ok(await call('PATCH', `/v1/projects/${p.pid}/datasets/production`, { body: { frozen: false } }))
  ok(await call('POST', `/v1/projects/${p.pid}/schema/deploy`, { body: { schema: { types: TYPES.map((t) => (t.name === 'page' ? { ...t, options: { locked: true } } : t)) } } }))
  for (const dryRun of [true, false]) assert.equal(refused(await p.put({ sites: TWO, assign: TO_MAIN, dryRun }), 409, 'document_type_locked').details.type, 'page')
  untouched()
})

test('an agent does the same over MCP: a dry run with the counts, then one call', async () => {
  const p = await make('Agent', CONTENT)
  const token = await h.token(['admin'], {}, p.pid)
  const tool = async (args: object) => {
    const r = ok(await call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_settings', arguments: args } } })).result
    return { isError: r.isError, text: r.content[0].text as string, data: JSON.parse(r.content[0].text) }
  }
  const dry = await tool({ section: 'sites', value: { sites: TWO, assign: TO_MAIN }, dryRun: true })
  assert.ok(!dry.isError, dry.text)
  assert.match(dry.text, /"unassigned":\s*\{\s*"documents":\s*4/)
  assert.deepEqual(p.sites(), [])
  const done = await tool({ section: 'sites', value: { sites: TWO, assign: TO_MAIN } })
  assert.match(done.text, /"assigned":\s*4/)
  assert.deepEqual(p.sites().map((s) => s.id), ['main', 'blog'])
})

test('a settings file with sites warns about the documents that would be on no website', async () => {
  const p = await make('File', CONTENT)
  const file = ok(await call('GET', `/v1/projects/${p.pid}/settings-file`))
  const r = ok(await call('PUT', `/v1/projects/${p.pid}/settings-file?dryRun=true`, { body: { ...file, settings: { ...file.settings, sites: TWO } } }))
  assert.match(JSON.stringify(r.warnings), /4 document\(s\) are on none of these websites \(post, lead, page\)/)
  assert.match(JSON.stringify(r.warnings), /assign/)
})
