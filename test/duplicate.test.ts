// TES-017: duplicating a document regenerates unique slugs (service, HTTP actions API, MCP duplicate_document).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase } from '../src/store/sqlite/db.ts'
import { AdminStore } from '../src/store/sqlite/admin-store.ts'
import { SqliteContentStore } from '../src/store/sqlite/content-store.ts'
import { SchemaService } from '../src/schema/service.ts'
import { ContentService, type Ctx } from '../src/content/service.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { uniqueSlug } from '../src/content/duplicate.ts'
import { securityHarness } from './security-helpers.ts'
import type { SchemaDefinition } from '../src/schema/types.ts'

const schema: SchemaDefinition = {
  types: [
    {
      name: 'post', type: 'document', fields: [
        { name: 'title', type: 'string', validation: { required: true } },
        { name: 'slug', type: 'slug', options: { source: 'title', maxLength: 20 }, validation: { required: true } },
        { name: 'tags', type: 'array', of: [{ type: 'string' }] },
      ],
    },
    {
      name: 'page', type: 'document', fields: [
        { name: 'title', type: 'string', localized: true },
        { name: 'slug', type: 'slug', localized: true, options: { source: 'title' } },
      ],
    },
    { name: 'secret', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
    { name: 'settings', type: 'document', singleton: true, fields: [{ name: 'siteName', type: 'string' }] },
  ],
}

function setup() {
  const db = openDatabase(':memory:')
  const admin = new AdminStore(db)
  const user = admin.createUser({ email: 'a@b.c', passwordHash: 'x', isInstanceAdmin: true })
  const project = admin.createProject({ name: 'T', ownerId: user.id, settings: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'cs', title: 'Czech' }], defaultLanguage: 'en' } as never } })
  const schemas = new SchemaService(admin)
  const content = new ContentService(new SqliteContentStore(db), admin, schemas)
  schemas.save(project.id, schema, { via: 'code', author: user.id })
  const ds = admin.dataset(project.id, 'production')!
  const ctx: Ctx = { project: admin.project(project.id)!, ds, access: resolveAccess({ kind: 'user', user }, project.id, () => 'owner') }
  const member = admin.createUser({ email: 'm@b.c', passwordHash: 'x' })
  const as = (role: string): Ctx => ({ ...ctx, access: resolveAccess({ kind: 'user', user: member }, project.id, () => role as any) })
  return { content, ctx, as }
}
const doc = (c: ContentService, ctx: Ctx, id: string) => c.getDocuments(ctx.ds, [id])[0] as any

test('uniqueSlug: -copy, then -copy-2 …, never longer than maxLength', () => {
  assert.equal(uniqueSlug('hello', new Set()), 'hello-copy')
  assert.equal(uniqueSlug('hello', new Set(['hello-copy'])), 'hello-copy-2')
  assert.equal(uniqueSlug('hello-copy', new Set(['hello-copy', 'hello-copy-2'])), 'hello-copy-3')
  assert.equal(uniqueSlug('hello-copy-2', new Set(['hello-copy'])), 'hello-copy-2')
  const long = uniqueSlug('a-very-long-slug-indeed', new Set(), 20)
  assert.ok(long.length <= 20 && long.endsWith('-copy'), long)
})

test('duplicate copies the current version into a new draft with a unique slug, repeatedly', () => {
  const { content, ctx } = setup()
  content.actions(ctx, [{ actionType: 'create', type: 'post', id: 'hello', attributes: { title: 'Hello', tags: ['a'] } }, { actionType: 'publish', id: 'hello' }])
  content.actions(ctx, [{ actionType: 'edit', id: 'hello', patch: { set: { title: 'Hello draft' } } }])

  const r1 = content.actions(ctx, [{ actionType: 'duplicate', id: 'hello', newId: 'hello-2' }], { strict: true })
  assert.deepEqual(r1.results.map((x) => [x.id, x.operation]), [['drafts.hello-2', 'create']])
  const c1 = doc(content, ctx, 'drafts.hello-2')
  assert.equal(c1.title, 'Hello draft', 'copied from the draft')
  assert.deepEqual(c1.tags, ['a'])
  assert.equal(c1.slug.current, 'hello-copy')
  assert.equal(r1.validation[0].valid, true)

  // Duplicating the copy (or the original again) keeps counting instead of clashing.
  content.actions(ctx, [{ actionType: 'duplicate', id: 'hello-2', newId: 'hello-3' }])
  assert.equal(doc(content, ctx, 'drafts.hello-3').slug.current, 'hello-copy-2')
  const r3 = content.actions(ctx, [{ actionType: 'duplicate', id: 'hello' }])
  const id3 = r3.results[0].id
  assert.match(id3, /^drafts\.[0-9a-f-]{36}$/)
  assert.equal(doc(content, ctx, id3).slug.current, 'hello-copy-3')

  // Two duplicates in one request see each other; attributes override copied fields (a new title keeps its own slug only if unique).
  const r4 = content.actions(ctx, [{ actionType: 'duplicate', id: 'hello', newId: 'd1' }, { actionType: 'duplicate', id: 'hello', newId: 'd2', attributes: { title: 'Other' } }])
  assert.equal(r4.results.length, 2)
  assert.equal(doc(content, ctx, 'drafts.d1').slug.current, 'hello-copy-4')
  assert.equal(doc(content, ctx, 'drafts.d2').slug.current, 'hello-copy-5')
  assert.equal(doc(content, ctx, 'drafts.d2').title, 'Other')
})

test('duplicate: localized slugs are made unique per locale; a slug that is already unique is kept', () => {
  const { content, ctx } = setup()
  content.actions(ctx, [{ actionType: 'create', type: 'page', id: 'about', attributes: { title: { en: 'About', cs: 'O nas' } } }])
  assert.deepEqual(doc(content, ctx, 'drafts.about').slug, { en: { _type: 'slug', current: 'about' }, cs: { _type: 'slug', current: 'o-nas' } })
  content.actions(ctx, [{ actionType: 'duplicate', id: 'about', newId: 'about2' }])
  assert.deepEqual(doc(content, ctx, 'drafts.about2').slug, { en: { _type: 'slug', current: 'about-copy' }, cs: { _type: 'slug', current: 'o-nas-copy' } })

  // A slug that is already unique (here passed in attributes) is kept as is.
  content.actions(ctx, [{ actionType: 'create', type: 'post', id: 'fresh', attributes: { title: 'Fresh' } }])
  content.actions(ctx, [{ actionType: 'duplicate', id: 'fresh', newId: 'fresh2', attributes: { title: 'Brand new', slug: { _type: 'slug', current: 'brand-new' } } }])
  assert.equal(doc(content, ctx, 'drafts.fresh2').slug.current, 'brand-new')
})

test('duplicate: errors and permission denials', () => {
  const { content, ctx, as } = setup()
  content.actions(ctx, [{ actionType: 'create', type: 'post', id: 'p', attributes: { title: 'P' } }, { actionType: 'create', type: 'settings', attributes: { siteName: 'S' } }])
  assert.throws(() => content.actions(ctx, [{ actionType: 'duplicate', id: 'missing' }]), (e: any) => e.status === 404)
  assert.throws(() => content.actions(ctx, [{ actionType: 'duplicate', id: 'settings' }]), (e: any) => e.status === 422 && e.code === 'cannot_duplicate_singleton' && !!e.hint)
  assert.throws(() => content.actions(ctx, [{ actionType: 'duplicate', id: 'p', newId: 'p' }]), (e: any) => e.status === 409 && e.code === 'document_exists')
  assert.throws(() => content.actions(ctx, [{ actionType: 'duplicate', id: 'p', newId: 'bad id!' }]), (e: any) => e.status === 400)
  assert.throws(() => content.actions(ctx, [{ actionType: 'duplicate' } as any]), (e: any) => e.status === 400)
  assert.throws(() => content.actions(as('viewer'), [{ actionType: 'duplicate', id: 'p' }]), (e: any) => e.status === 403)
  assert.equal(content.actions(as('editor'), [{ actionType: 'duplicate', id: 'p', newId: 'by-editor' }]).results[0].id, 'drafts.by-editor')
  // A read scope hides other types: duplicating them is a 404, not a leak.
  content.actions(ctx, [{ actionType: 'create', type: 'secret', id: 's1', attributes: { title: 'S', slug: 's' } }])
  const postsOnly: Ctx = { ...ctx, access: { ...as('editor').access, types: { read: ['post'], write: ['post'] } } }
  assert.throws(() => content.actions(postsOnly, [{ actionType: 'duplicate', id: 's1' }]), (e: any) => e.status === 404)
  // dryRun writes nothing.
  const dry = content.actions(ctx, [{ actionType: 'duplicate', id: 'p', newId: 'dry' }], { dryRun: true })
  assert.equal(dry.dryRun, true)
  assert.equal(doc(content, ctx, 'drafts.dry'), null)
})

test('duplicate over HTTP and MCP: works with a write token, denied for read-only and write-only tokens', async () => {
  // The three kinds of token the demo seed creates (an agent, a website's read token, a write-only forms token), on a
  // project with one published post: the full seed took seconds and adds nothing to this test.
  const h = await securityHarness()
  try {
    const { app, http, pid } = h
    const ownerId = app.admin.listUsers()[0].id
    assert.equal((await h.call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
      { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug', options: { source: 'title' } }] },
      { name: 'contact', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'email' }], form: { enabled: true } },
    ] } } })).status, 200)
    const s = {
      agentToken: app.createAgentToken(pid, 'Agent', ownerId).secret,
      readToken: await h.token(['content:read']),
      formsToken: await h.token(['content:create'], { types: { read: ['*'], write: ['contact'] } }),
    }
    const made = await h.call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [ // the owner publishes
      { actionType: 'sanity.action.document.create', publishedId: 'hello', attributes: { _type: 'post', title: 'Hello', slug: { _type: 'slug', current: 'hello' } } },
      { actionType: 'sanity.action.document.publish', publishedId: 'hello' },
    ] } })
    assert.equal(made.status, 200, made.text)
    const post = async (path: string, token: string, body: unknown) => {
      const r = await http.request(`http://cms.test${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: r.status, json: await r.json() as any }
    }
    const q = await post(`/p/${pid}/v1/data/query/production`, s.agentToken, { query: '*[_type == "post" && defined(slug.current)][0]{_id, "slug": slug.current}', perspective: 'drafts' })
    const src = q.json.result
    assert.ok(src?._id, JSON.stringify(q.json))

    const r = await post(`/p/${pid}/v1/data/actions/production`, s.agentToken, { actions: [{ actionType: 'separe.action.document.duplicate', publishedId: src._id, newId: 'dup-http' }] })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    const copy = await post(`/p/${pid}/v1/data/query/production`, s.agentToken, { query: '*[_id == "drafts.dup-http"][0].slug.current', perspective: 'raw' })
    assert.equal(copy.json.result, `${src.slug}-copy`)

    const denied = await post(`/p/${pid}/v1/data/actions/production`, s.readToken, { actions: [{ actionType: 'separe.action.document.duplicate', publishedId: src._id }] })
    assert.equal(denied.status, 403)
    const writeOnly = await post(`/p/${pid}/v1/data/actions/production`, s.formsToken, { actions: [{ actionType: 'separe.action.document.duplicate', publishedId: src._id }] })
    assert.ok(writeOnly.status === 403 || writeOnly.status === 404, String(writeOnly.status))

    // MCP: the tool is listed, annotated as a draft write, and produces the next unique slug.
    const rpc = async (token: string, method: string, params?: unknown) => (await post('/mcp?toolsets=all', token, { jsonrpc: '2.0', id: 1, method, params })).json
    const tools = (await rpc(s.agentToken, 'tools/list')).result.tools
    // 0.17: duplicating is a Separe action in run_document_actions.
    const t = tools.find((x: any) => x.name === 'run_document_actions')
    assert.ok(t, 'run_document_actions is listed')
    assert.equal(t.annotations.readOnlyHint, false)
    assert.ok(t.title)
    const call = await rpc(s.agentToken, 'tools/call', { name: 'run_document_actions', arguments: { actions: [{ actionType: 'separe.action.document.duplicate', publishedId: src._id, newId: 'dup-mcp' }] } })
    assert.ok(!call.result.isError, call.result.content[0].text)
    const copy2 = await post(`/p/${pid}/v1/data/query/production`, s.agentToken, { query: '*[_id == "drafts.dup-mcp"][0].slug.current', perspective: 'raw' })
    assert.equal(copy2.json.result, `${src.slug}-copy-2`)
    const readTools = (await rpc(s.readToken, 'tools/list')).result?.tools ?? []
    assert.ok(!readTools.some((x: any) => x.name === 'duplicate_document'), 'read-only tokens do not get the tool')
  } finally { h.cleanup() }
})
