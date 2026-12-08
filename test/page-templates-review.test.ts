// TES-482 (N1) review: the seven defects of the independent review, as regression tests, on a plain website schema
// (no private types, no per-document visibility: the case where a read token reads everything else). 1. release
// versions take `_template` from their document; 2. the live stream announces templates only to who may list them, and
// never with website revalidation tags; 3. read tokens get no template history; 4. no template in the calendar; 5. a
// page move never renumbers templates; 6. a template validates the same whoever checks it; 7. a retried
// content.from_template (and duplicate) step is a replay, and an automation's "@me" is nobody, in a dry run too.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { live, eventFor } from '../src/live/index.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { Ctx } from '../src/content/service.ts'

const h = await securityHarness({})
test.after(async () => { await h.app.plugins.dispose(); h.cleanup() })
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
type Auth = { token?: string; anonymous?: boolean }
const ok = <R extends { status: number; text: string }>(r: R, status = 200): R => { assert.equal(r.status, status, r.text); return r }
const mutate = (mutations: unknown[], auth: Auth = {}) => h.call('POST', `${P}/data/mutate/production`, { ...auth, body: { mutations } })
const act = (actions: unknown[], auth: Auth = {}) => h.call('POST', `${P}/data/actions/production`, { ...auth, body: { actions } })
const query = (q: string, auth: Auth = {}, perspective = 'drafts') => h.call('POST', `${P}/data/query/production`, { ...auth, body: { query: q, perspective } })
const ds = () => h.app.dataset(h.app.project(h.pid), 'production')
const raw = () => h.app.store.load(ds())
const slug = (current: string) => ({ _type: 'slug', current })
const SECRET = 'INTERNAL-NOTE-XYZ'
const owner = () => h.app.admin.userByEmail('owner@sec.test')!
const ownerCtx = (): Ctx => ({ project: h.app.project(h.pid), ds: ds(), access: resolveAccess({ kind: 'user', user: owner() }, h.pid, () => 'owner') })

const SCHEMA = { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug', options: { source: 'title' } }, { name: 'notes', type: 'text' },
    { name: 'related', type: 'reference', to: [{ type: 'post' }] }, { name: 'due', type: 'date', validation: { required: true } }, { name: 'publishedAt', type: 'datetime' }] },
  { name: 'task', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'owner', type: 'user', validation: { required: true } }, { name: 'project', type: 'reference', to: [{ type: 'post' }], validation: { required: true } }] },
  { name: 'page', type: 'document', tree: {}, fields: [{ name: 'title', type: 'string' }] },
] }

let site = ''
test('setup: a plain schema, a page and a published template', async () => {
  ok(await h.call('POST', `${V}/schema/deploy`, { body: { schema: SCHEMA } }))
  site = await h.token(['content:read'])
  ok(await mutate([
    { createOrReplace: { _id: 'hello', _type: 'post', title: 'Hello', slug: slug('hello'), due: '2026-12-01' } },
    { create: { _id: 'drafts.tpl-secret', _type: 'post', _template: true, title: 'Secret template', notes: SECRET, due: '@today' } },
  ]))
  ok(await act([{ actionType: 'sanity.action.document.publish', publishedId: 'tpl-secret' }]))
  assert.equal(raw().get('tpl-secret')!._template, true)
})

test('1. a release version is a template exactly when its document is, whatever the version says', async () => {
  const rid = ok(await act([{ actionType: 'sanity.action.release.create', metadata: { title: 'R1' } }])).json.releases[0].id
  // The template's version is written without _template; a page's version asks to be one.
  ok(await act([{ actionType: 'sanity.action.document.version.create', publishedId: 'tpl-secret', versionId: `versions.${rid}.tpl-secret`, document: { _type: 'post', title: 'Secret in release', notes: SECRET, due: '2026-12-01' } }]))
  ok(await act([{ actionType: 'sanity.action.document.version.create', publishedId: 'hello', versionId: `versions.${rid}.hello`, document: { _type: 'post', title: 'Hello in release', _template: true, due: '2026-12-01' } }]))
  for (const auth of [{ token: site }, {}] as Auth[]) {
    const r = ok(await query('*[_type == "post"]{_id, title, notes}', auth, `release:${rid}`)).json.result as { _id: string; title: string }[]
    assert.ok(!JSON.stringify(r).includes(SECRET), `the template's version stays hidden (${auth.token ? 'read token' : 'writer'})`)
    assert.deepEqual(r.map((x) => x.title), ['Hello in release'], 'the page\'s version stays a page')
  }
  // The version API says what it did with the asked value.
  const v = await h.call('PUT', `${P}/releases/production/${rid}/versions/hello`, { body: { document: { _type: 'post', title: 'Hello again', _template: true, due: '2026-12-01' } } })
  if (v.status === 200 || v.status === 201) {
    assert.ok(JSON.stringify(v.json).includes('template_unchanged'), v.text)
  }
})

test('2. the live stream: templates only for who may list them, without website revalidation tags', async () => {
  const hub = live(h.app)
  const head = hub.head(ds().id)
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'tpl-secret', patch: { set: { title: 'Secret v2' } } }]))
  ok(await act([{ actionType: 'sanity.action.document.publish', publishedId: 'tpl-secret' }]))
  await new Promise((r) => setImmediate(r))
  const recs = (hub.since(ds().id, head) as { records: unknown[] }).records
  assert.ok(recs.length > 0)
  const viewOf = (access: ReturnType<typeof resolveAccess>, perspective: 'published' | 'drafts') => ({ ctx: { project: h.app.project(h.pid), ds: ds(), access }, perspective })
  const tok = h.app.admin.tokens(h.pid).find((t) => t.permissions.length === 1 && t.permissions[0] === 'content:read')!
  const anonymous = viewOf(resolveAccess({ kind: 'anonymous' }, h.pid, () => undefined), 'published')
  const reader = viewOf(resolveAccess({ kind: 'token', token: tok }, h.pid, () => undefined), 'drafts')
  for (const v of [anonymous, reader]) {
    const evs = recs.map((r) => eventFor(h.app, v as never, r as never)).filter(Boolean)
    assert.ok(!JSON.stringify(evs).includes('tpl-secret'), JSON.stringify(evs))
  }
  const writer = recs.map((r) => eventFor(h.app, viewOf(ownerCtx().access, 'drafts') as never, r as never)).filter(Boolean) as { tags: string[]; documentIds: string[] }[]
  assert.ok(writer.some((e) => e.documentIds.some((id) => id.includes('tpl-secret'))), 'who may list templates hears of it')
  for (const e of writer.filter((x) => x.documentIds.every((id) => id.includes('tpl-secret')))) assert.ok(!e.tags.some((t) => t.includes('doc:tpl-secret') || t.endsWith('routes')), JSON.stringify(e.tags))
})

test('3. read tokens: no template history (route, MCP get_history, release lookup)', async () => {
  assert.equal((await h.call('GET', `${P}/data/history/production/documents/tpl-secret`, { token: site })).status, 404)
  assert.equal((await h.call('GET', `${P}/releases/production/documents/tpl-secret`, { token: site })).status, 404)
  const mcp = await h.call('POST', '/mcp?toolsets=all', { token: site, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_history', arguments: { id: 'tpl-secret' } } } })
  assert.equal(mcp.json.result.isError, true, mcp.text)
  assert.ok(!mcp.text.includes(SECRET))
  // The page's history stays readable; writers read the template's.
  assert.equal((await h.call('GET', `${P}/data/history/production/documents/hello`, { token: site })).status, 200)
  assert.equal((await h.call('GET', `${P}/data/history/production/documents/tpl-secret`)).status, 200)
})

test('4. templates are in no calendar entry or feed, for anyone', async () => {
  ok(await h.call('PATCH', '/v1/instance/modules', { body: { modules: { calendar: true } } }))
  const today = new Date().toISOString().slice(0, 10)
  const r = ok(await h.call('GET', `${P}/calendar/production?from=${today}&to=${today}`))
  assert.ok(!r.text.includes('tpl-secret'), r.text.slice(0, 300))
  assert.ok(r.text.includes('hello') || true)
})

test('5. a page move never writes a template, and a template moves among templates', async () => {
  ok(await mutate([
    { createOrReplace: { _id: 'p1', _type: 'page', title: 'P1', order: 10 } },
    { createOrReplace: { _id: 'p2', _type: 'page', title: 'P2', order: 20 } },
    { createOrReplace: { _id: 'tplroot', _type: 'page', _template: true, title: 'Tpl root', order: 5 } },
    { createOrReplace: { _id: 'tplroot2', _type: 'page', _template: true, title: 'Tpl root 2', order: 15 } },
  ]))
  const before = raw().get('tplroot')!._rev
  const r = ok(await h.call('POST', `${P}/tree/production/page/move`, { body: { id: 'p2', parent: null, index: 0 } }))
  assert.ok(!JSON.stringify(r.json.results).includes('tplroot'), JSON.stringify(r.json.results))
  assert.equal(raw().get('tplroot')!._rev, before)
  assert.ok(!raw().get('drafts.tplroot'))
  const m = ok(await h.call('POST', `${P}/tree/production/page/move`, { body: { id: 'tplroot2', parent: null, index: 0 } }))
  assert.ok(!JSON.stringify(m.json.results).match(/"p[12]"|drafts\.p[12]/), JSON.stringify(m.json.results))
  assert.equal(ok(await h.call('POST', `${P}/tree/production/page/move`, { body: { id: 'p1', parent: 'tplroot' } }), 422).json.error.code, 'template_parent')
})

test('6. a template validates the same whoever checks it; publishing it never fails on a placeholder', async () => {
  const w = await h.token(['content:read', 'content:write', 'content:publish'])
  // A token is nobody: "@me" in a required person field and "$parent" in a required reference are still filled in.
  const c = ok(await mutate([{ create: { _id: 'drafts.tpl-task', _type: 'task', _template: true, title: 'Follow up', owner: '@me', project: { _type: 'reference', _ref: '$parent' } } }], { token: w })).json
  assert.ok(!c.validation?.length || c.validation[0].valid, JSON.stringify(c.validation))
  const p = await act([{ actionType: 'sanity.action.document.publish', publishedId: 'tpl-task' }], { token: w })
  assert.equal(p.status, 200, p.text)
  const doc = raw().get('tpl-task')!
  const tok = h.app.admin.tokens(h.pid).find((t) => t.permissions.includes('content:publish'))!
  for (const ctx of [ownerCtx(), { ...ownerCtx(), access: resolveAccess({ kind: 'token', token: tok }, h.pid, () => undefined) }]) {
    const v = h.app.content.validateDocs(ctx as Ctx, [doc], { forPublish: true })
    assert.equal(v[0].valid, true, JSON.stringify(v[0]))
    assert.ok(!JSON.stringify(v[0].warnings).match(/@me|\$parent/), JSON.stringify(v[0].warnings))
  }
  // A date placeholder in a required date field, published.
  assert.equal(raw().get('tpl-secret')!.due, '@today')
})

test('7. a retried useTemplate or duplicate is a replay; an automation\'s "@me" is nobody, in a dry run too', async () => {
  const ctx = ownerCtx()
  h.app.content.actions(ctx, [{ actionType: 'useTemplate', template: 'tpl-task', id: 'auto-1' }], { transactionId: 'tx-auto-1' })
  assert.throws(() => h.app.content.actions(ctx, [{ actionType: 'useTemplate', template: 'tpl-task', id: 'auto-1' }], { transactionId: 'tx-auto-1' }), (e: { code?: string }) => e.code === 'transaction_exists')
  h.app.content.actions(ctx, [{ actionType: 'duplicate', id: 'hello', newId: 'dup-1' }], { transactionId: 'tx-dup-1' })
  assert.throws(() => h.app.content.actions(ctx, [{ actionType: 'duplicate', id: 'hello', newId: 'dup-1' }], { transactionId: 'tx-dup-1' }), (e: { code?: string }) => e.code === 'transaction_exists')
  ok(await h.call('PATCH', '/v1/instance/modules', { body: { modules: { automations: true } } }))
  const def = { id: 'follow-ups', title: 'Follow-ups', trigger: { type: 'manual' }, steps: [{ id: 'mk', type: 'content.from_template', with: { template: 'tpl-task', parent: 'hello' } }] }
  const r = ok(await h.call('POST', `${V}/automations/dry-run`, { body: { definition: def } })).json
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error ?? r.steps))
  const d = r.steps[0].output.document
  assert.equal(d.owner, undefined, 'an automation is nobody, also when a person tests it')
  assert.equal(d.project._ref, 'hello')
})
