// TES-528 (TES-519): the owner's decisions on the content core.
//  1. A failed single-document schedule fires `schedule.failed` and is a task (schedule_failed) for the person who
//     scheduled it; rejecting the task cancels the schedule.
//  2. Translation sync copies `_sites`: a translation is on the same sites as its source.
//  3. Removing a site with force moves its per-site singletons to the Trash; adding the site again restores them.
//  4. An edit with an empty patch writes nothing: no revision, no `_rev` or `_updatedAt` change, no webhook, no activity.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { releases } from '../src/releases/service.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
type Auth = { token?: string; cookie?: string; csrf?: string }
const act = (actions: unknown[], auth: Auth = {}) => h.call('POST', `${P}/data/actions/production`, { ...auth, body: { actions } })
const ok = async (p: Promise<{ status: number; text: string; json: any }>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const create = (type: string, id: string, attributes: Record<string, unknown>, publish = true) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } },
  ...(publish ? [{ actionType: 'sanity.action.document.publish', publishedId: id }] : []),
]
const raw = (id: string) => h.app.store.load(h.app.admin.dataset(h.pid, 'production')!).get(id) as Record<string, any> | undefined
const flush = () => (h.app.admin.db as unknown as { flush?: () => void }).flush?.()
const deliveries = (hook: string) => h.app.admin.db.prepare('SELECT operation, body FROM webhook_deliveries WHERE webhook_id = ? ORDER BY rowid').all(hook) as { operation: string; body: string }[]

let editor: Awaited<ReturnType<typeof h.member>>
let viewer: Awaited<ReturnType<typeof h.member>>
let hook = ''

test('setup: sites, languages, a synced site-scoped type, a per-site singleton, an editor and a viewer', async () => {
  await ok(h.call('PATCH', `${V}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovak' }], defaultLanguage: 'en' } } }))
  await ok(h.call('PUT', `${V}/sites`, { body: { sites: [{ id: 'main', name: 'Main', url: 'https://main.example.test' }, { id: 'shop', name: 'Shop', url: 'https://shop.example.test' }] } }))
  await ok(h.call('POST', `${V}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }] },
    { name: 'article', type: 'document', siteScoped: true, i18n: 'document', translationSync: true, fields: [
      { name: 'title', type: 'string' }, { name: 'code', type: 'string', options: { translate: 'copy' } }] },
    { name: 'siteSettings', type: 'document', singleton: 'perSite', fields: [{ name: 'siteName', type: 'string' }] },
  ] } } }))
  editor = await h.member('editor@core528.test', 'editor')
  viewer = await h.member('viewer@core528.test', 'viewer')
  const hk = await ok(h.call('POST', `${V}/hooks`, { body: { name: 'Schedules', url: 'https://hooks.example.test/s', events: ['schedule.failed'] } }))
  hook = hk.hook?.id ?? hk.id
})

// ------------------------------------------------------------------------------------------------ 1. failed schedules

test('a failed schedule fires schedule.failed and is a task for the person who scheduled it', async () => {
  await ok(act(create('post', 'p1', { title: 'One' }), editor))
  // A draft that will not validate when the schedule runs.
  await ok(act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { unset: ['title'] } }], editor))
  const s = await ok(h.call('POST', `${P}/schedules/production`, { ...editor, body: { documentId: 'p1', action: 'publish', at: new Date(Date.now() + 3600e3).toISOString() } }))
  const run = releases(h.app).runDue(new Date(Date.now() + 7200e3))
  assert.deepEqual(run.schedules.map((x) => [x.id, x.ok]), [[s.id, false]])
  // The webhook.
  const sent = deliveries(hook)
  assert.equal(sent.length, 1)
  const body = JSON.parse(sent[0].body)
  assert.deepEqual([body._operation, body.schedule.id, body.schedule.action, body.schedule.state, body.document._id, body.document._type, typeof body.error.code], ['schedule.failed', s.id, 'publish', 'failed', 'p1', 'post', 'string'])
  // The task: the editor's own, decidable by them; the viewer sees it but cannot decide it.
  const mine = await ok(h.call('GET', `${V}/tasks?kind=schedule_failed&mine=1`, editor))
  assert.equal(mine.tasks.length, 1)
  const t = mine.tasks[0]
  assert.deepEqual([t.id, t.kind, t.status, t.document.id, t.canDecide, t.details.mine], [`schedule:${s.id}`, 'schedule_failed', 'open', 'p1', true, true])
  assert.match(t.title, /scheduled publish of One failed/)
  assert.equal((await ok(h.call('GET', `${V}/tasks?kind=schedule_failed&mine=1`))).tasks.length, 0, 'not the owner\'s: they did not schedule it')
  const seen = await ok(h.call('GET', `${V}/tasks?kind=schedule_failed`, viewer))
  assert.deepEqual(seen.tasks.map((x: any) => [x.id, x.canDecide]), [[t.id, false]])
  // Approve is not a decision for it; the viewer may not cancel it; the editor rejects it and the schedule is cancelled.
  const approve = await ok(h.call('POST', `${V}/tasks/decide`, { ...editor, body: { ids: [t.id], decision: 'approve' } }))
  assert.equal(approve.results[0].ok, false)
  assert.match(approve.results[0].error.hint, /calendar|schedule_document/)
  const denied = await ok(h.call('POST', `${V}/tasks/decide`, { ...viewer, body: { ids: [t.id], decision: 'reject' } }))
  assert.deepEqual([denied.results[0].ok, denied.results[0].error.status], [false, 403])
  const done = await ok(h.call('POST', `${V}/tasks/decide`, { ...editor, body: { ids: [t.id], decision: 'reject' } }))
  assert.deepEqual([done.results[0].ok, done.results[0].task.status], [true, 'cancelled'])
  assert.equal(releases(h.app).store.schedule(s.id)!.state, 'cancelled')
  assert.equal((await ok(h.call('GET', `${V}/tasks?kind=schedule_failed`, editor))).tasks.length, 0)
  // Over MCP too: list_tasks takes the kind.
  const token = await h.token(['content:read', 'content:write', 'content:publish'])
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_tasks', arguments: { kind: ['schedule_failed'] } } } })
  assert.equal(r.json.result.isError, false, JSON.stringify(r.json))
})

// ------------------------------------------------------------------------------------------------ 2. translation sync

test('translation sync copies _sites: a translation is on the same sites as its source', async () => {
  await ok(act([...create('article', 'a1', { title: 'Hello', code: 'X1', _lang: 'en', _sites: ['main'] }),
    { actionType: 'separe.action.document.translate', publishedId: 'a1', lang: 'sk', attributes: { title: 'Ahoj' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'a1--sk' }]))
  assert.deepEqual(raw('a1--sk')!._sites, ['main'])
  // The source moves to both sites: its translations follow, published and draft.
  await ok(act([{ actionType: 'sanity.action.document.edit', publishedId: 'a1', patch: { set: { _sites: ['main', 'shop'] } } }, { actionType: 'sanity.action.document.publish', publishedId: 'a1' }]))
  assert.deepEqual(raw('a1--sk')!._sites, ['main', 'shop'])
  assert.equal(raw('a1--sk')!.code, 'X1')
  // A translation cannot drift: its own _sites are put back to the source's.
  await ok(act([{ actionType: 'sanity.action.document.edit', publishedId: 'a1--sk', patch: { set: { _sites: ['shop'] } } }]))
  assert.deepEqual(raw('drafts.a1--sk')!._sites, ['main', 'shop'])
})

// ------------------------------------------------------------------------------------------------ 3. sites

test('removing a site with force moves its per-site singletons to the Trash; adding it again restores them', async () => {
  await ok(act([...create('siteSettings', 'siteSettings--main', { siteName: 'Main' }), ...create('siteSettings', 'siteSettings--shop', { siteName: 'Shop' })]))
  await ok(act([{ actionType: 'sanity.action.document.edit', publishedId: 'siteSettings--shop', patch: { set: { siteName: 'Shop draft' } } }]))
  const keep = [{ id: 'main', name: 'Main', url: 'https://main.example.test' }]
  // Without force: refused, the hint names what force does.
  const refused = await h.call('PUT', `${V}/sites`, { body: { sites: keep } })
  assert.deepEqual([refused.status, refused.json.error.code], [409, 'site_in_use'])
  assert.match(refused.json.error.hint, /Trash/)
  // A dry run lists what goes to the Trash and moves nothing.
  const dry = await ok(h.call('PUT', `${V}/sites`, { body: { sites: keep, force: true, dryRun: true } }))
  assert.deepEqual(dry.trashed, [{ dataset: 'production', id: 'siteSettings--shop' }])
  assert.ok(raw('siteSettings--shop'))
  // Only a project admin changes sites.
  assert.equal((await h.call('PUT', `${V}/sites`, { ...editor, body: { sites: keep, force: true } })).status, 403)
  const removed = await ok(h.call('PUT', `${V}/sites`, { body: { sites: keep, force: true } }))
  assert.deepEqual(removed.trashed.map((x: any) => [x.id, x.ok]), [['siteSettings--shop', true]])
  assert.equal(raw('siteSettings--shop'), undefined)
  assert.equal(raw('drafts.siteSettings--shop'), undefined)
  assert.ok(raw('siteSettings--main'), 'the other site keeps its own')
  const trash = await ok(h.call('GET', `${P}/trash/production`))
  assert.ok((trash.items ?? trash.documents ?? []).some((x: any) => x.id === 'siteSettings--shop'), JSON.stringify(trash).slice(0, 300))
  // Adding the site again brings them back, published and with the draft.
  const back = await ok(h.call('PUT', `${V}/sites`, { body: { sites: [...keep, { id: 'shop', name: 'Shop', url: 'https://shop.example.test' }] } }))
  assert.deepEqual(back.restored.map((x: any) => [x.id, x.ok]), [['siteSettings--shop', true]])
  assert.equal(raw('siteSettings--shop')!.siteName, 'Shop')
  assert.equal(raw('drafts.siteSettings--shop')!.siteName, 'Shop draft')
  // And they can be edited again.
  await ok(act([{ actionType: 'sanity.action.document.edit', publishedId: 'siteSettings--shop', patch: { set: { siteName: 'Shop again' } } }]))
  flush()
  const ev = (await ok(h.call('GET', `${V}/activity?action=project.sites_updated&pageSize=5`))).events as any[]
  assert.ok(ev.some((e) => e.details.trashed?.includes('production/siteSettings--shop')))
  assert.ok(ev.some((e) => e.details.restored?.includes('production/siteSettings--shop')))
})

// ------------------------------------------------------------------------------------------------ 4. empty patches

test('an edit with an empty patch writes nothing and returns the document as it is', async () => {
  await ok(act(create('post', 'e1', { title: 'Empty' })))
  const doc = await ok(h.call('POST', `${V}/hooks`, { body: { name: 'Docs', url: 'https://hooks.example.test/d', events: ['published', 'unpublished', 'deleted'] } }))
  const docsHook = doc.hook?.id ?? doc.id
  const before = raw('e1')!
  const revs = async () => { const j = await ok(h.call('GET', `${P}/data/history/production/documents/e1`)); return (j.revisions ?? j.items ?? j.history).length as number }
  const revBefore = await revs()
  flush()
  const actBefore = (await ok(h.call('GET', `${V}/activity?target=e1&pageSize=50`))).events.length
  for (const patch of [{}, { set: {} }, { unset: [] }, { set: {}, unset: [], ifRevisionID: before._rev }]) {
    const r = await ok(act([{ actionType: 'sanity.action.document.edit', publishedId: 'e1', patch }]))
    assert.deepEqual([r.transactionId, r.results], ['', [{ id: 'e1', operation: 'none' }]], JSON.stringify(patch))
  }
  const after = raw('e1')!
  assert.deepEqual([after._rev, after._updatedAt], [before._rev, before._updatedAt])
  assert.equal(raw('drafts.e1'), undefined, 'no draft was made')
  assert.equal(await revs(), revBefore)
  assert.equal(deliveries(docsHook).length, 0)
  flush()
  assert.equal((await ok(h.call('GET', `${V}/activity?target=e1&pageSize=50`))).events.length, actBefore)
  // With returnDocuments the document comes back unchanged; an unknown id is still 404.
  const ret = await ok(h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'e1', patch: {} }], returnDocuments: true } }))
  assert.equal(ret.documents[0]._rev, before._rev)
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: 'nope', patch: {} }])).status, 404)
  // An edit that sets the values the document holds changes nothing either (2026-12-02: it made a draft and a revision).
  for (const patch of [{ set: { title: 'Empty' } }, { setIfMissing: { title: 'Other' } }, { unset: ['missing'] }]) {
    const r = await ok(act([{ actionType: 'sanity.action.document.edit', publishedId: 'e1', patch }], editor))
    assert.deepEqual([r.transactionId, r.results, r.validation], ['', [{ id: 'e1', operation: 'none' }], []], JSON.stringify(patch))
  }
  assert.equal(raw('drafts.e1'), undefined, 'no draft was made')
  assert.equal(await revs(), revBefore)
  assert.equal(deliveries(docsHook).length, 0)
  // A real change still writes; then setting the draft's own value again leaves the draft as it is.
  const real = await ok(act([{ actionType: 'sanity.action.document.edit', publishedId: 'e1', patch: { set: { title: 'Changed' } } }]))
  assert.ok(real.transactionId)
  const draftRev = raw('drafts.e1')!._rev
  const same = await ok(act([{ actionType: 'sanity.action.document.edit', publishedId: 'e1', patch: { set: { title: 'Changed' } } }]))
  assert.deepEqual([same.transactionId, same.results], ['', [{ id: 'drafts.e1', operation: 'none' }]])
  assert.equal(raw('drafts.e1')!._rev, draftRev)
  // With a publish in the same request the edit still counts: the draft is published.
  const pub = await ok(act([{ actionType: 'sanity.action.document.edit', publishedId: 'e1', patch: { set: { title: 'Changed' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'e1' }]))
  assert.ok(pub.transactionId)
  assert.equal(raw('e1')!.title, 'Changed')
})

// ------------------------------------------------------------------------- 5. one write of sites (TES-528 follow-up, TES-677)

test('PATCH /v1/projects/:pid refuses settings.sites; PUT …/sites and a settings file push are the way', async () => {
  const both = [{ id: 'main', name: 'Main', url: 'https://main.example.test' }, { id: 'shop', name: 'Shop', url: 'https://shop.example.test' }]
  const keep = both.slice(0, 1)
  assert.deepEqual((await ok(h.call('GET', `${V}/sites`))).sites.map((s: any) => s.id), ['main', 'shop'])
  assert.ok(raw('siteSettings--shop'), 'the per-site singleton is back from the previous test')
  // The project PATCH names the sites route; nothing is saved, not even the other keys.
  const refused = await h.call('PATCH', V, { body: { settings: { sites: keep, exposeSchema: true }, force: true } })
  assert.deepEqual([refused.status, refused.json.error.code], [400, 'bad_request'])
  assert.match(refused.json.error.hint, /PUT \/v1\/projects\/<project>\/sites/)
  assert.match(refused.json.error.hint, /update_settings \{ section: "sites" \}/)
  assert.deepEqual((await ok(h.call('GET', `${V}/sites`))).sites.map((s: any) => s.id), ['main', 'shop'])
  assert.notEqual(h.app.project(h.pid).settings.exposeSchema, true)
  assert.ok(raw('siteSettings--shop'))
  // A settings file push reports the refusal of PUT …/sites in its dry run (a push has no force).
  const file = await ok(h.call('GET', `${V}/settings-file`))
  const planned = await h.call('PUT', `${V}/settings-file?dryRun=true`, { body: { ...file, settings: { ...file.settings, sites: keep } } })
  assert.equal(planned.status, 422, planned.text)
  assert.ok(planned.json.error.details.problems.some((p: any) => p.path === 'settings.sites' && p.code === 'site_in_use'), planned.text)
  // A push that adds a site sends the whole list to PUT …/sites (its activity event).
  const blog = { id: 'blog', name: 'Blog', url: 'https://blog.example.test' }
  const pushed = await ok(h.call('PUT', `${V}/settings-file`, { body: { ...file, settings: { ...file.settings, sites: [...both, blog] } } }))
  assert.ok(pushed.applied.includes('settings.sites'), JSON.stringify(pushed))
  assert.deepEqual((await ok(h.call('GET', `${V}/sites`))).sites.map((s: any) => s.id), ['main', 'shop', 'blog'])
  flush()
  const ev = (await ok(h.call('GET', `${V}/activity?action=project.sites_updated&pageSize=5`))).events as any[]
  assert.deepEqual(ev[0]?.details.sites, ['main', 'shop', 'blog'], JSON.stringify(ev).slice(0, 400))
  await ok(h.call('PUT', `${V}/sites`, { body: { sites: both } }))
})
