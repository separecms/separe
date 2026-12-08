import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase } from '../src/store/sqlite/db.ts'
import { AdminStore } from '../src/store/sqlite/admin-store.ts'
import { SqliteContentStore } from '../src/store/sqlite/content-store.ts'
import { SchemaService } from '../src/schema/service.ts'
import { ContentService, type Ctx } from '../src/content/service.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { SchemaDefinition } from '../src/schema/types.ts'

const schema: SchemaDefinition = {
  types: [
    { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string', validation: { required: true } }] },
    {
      name: 'post', type: 'document', fields: [
        { name: 'title', type: 'string', localized: true, validation: [{ required: true, max: 80 }] },
        { name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } },
        { name: 'author', type: 'reference', to: [{ type: 'author' }] },
        { name: 'tags', type: 'array', of: [{ type: 'string' }] },
        { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'object', name: 'callout', fields: [{ name: 'text', type: 'text', validation: { required: true } }] }] },
      ],
    },
    { name: 'siteSettings', type: 'document', singleton: true, fields: [{ name: 'siteName', type: 'string' }] },
  ],
}

function setup() {
  const db = openDatabase(':memory:')
  const admin = new AdminStore(db)
  const user = admin.createUser({ email: 'a@b.c', passwordHash: 'x', isInstanceAdmin: true })
  const project = admin.createProject({ name: 'Test', ownerId: user.id, settings: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'cs', title: 'Czech' }], defaultLanguage: 'en' } as never } })
  const schemas = new SchemaService(admin)
  const content = new ContentService(new SqliteContentStore(db), admin, schemas)
  schemas.save(project.id, schema, { via: 'code', author: user.id })
  const ds = admin.dataset(project.id, 'production')!
  const ctx: Ctx = { project: admin.project(project.id)!, ds, access: resolveAccess({ kind: 'user', user }, project.id, () => 'owner') }
  return { admin, content, ctx, schemas }
}

test('create → edit → publish lifecycle with markdown, slugs and keys', () => {
  const { content, ctx } = setup()
  content.actions(ctx, [{ actionType: 'create', type: 'author', id: 'ada', attributes: { name: 'Ada' } }, { actionType: 'publish', id: 'ada' }])
  const r = content.actions(ctx, [{
    actionType: 'create', type: 'post', id: 'hello',
    attributes: { title: 'Hello Wörld', author: 'ada', tags: ['a'], body: '## Intro\n\nSome **bold** text with a [link](https://x.com).\n\n- one\n- two' },
  }])
  assert.equal(r.results[0].id, 'drafts.hello')
  const draft = content.getDocuments(ctx.ds, ['drafts.hello'])[0]!
  assert.deepEqual(draft.title, { en: 'Hello Wörld' })
  assert.deepEqual(draft.slug, { _type: 'slug', current: 'hello-world' })
  assert.deepEqual(draft.author, { _type: 'reference', _ref: 'ada' })
  const body = draft.body as any[]
  assert.equal(body.length, 4)
  assert.equal(body[0].style, 'h2')
  assert.equal(body[1].children[1].marks[0], 'strong')
  assert.equal(body[1].markDefs[0].href, 'https://x.com')
  assert.equal(body[2].listItem, 'bullet')
  assert.ok(body.every((b) => typeof b._key === 'string'))

  content.actions(ctx, [{ actionType: 'edit', id: 'hello', patch: { set: { 'title.cs': 'Ahoj' } } }])
  content.actions(ctx, [{ actionType: 'publish', id: 'hello' }])
  const q = content.query(ctx, '*[_type == "post"][0]{"t": separe::locale(title, $lang), author->{name}}', { lang: 'cs' }, 'published')
  assert.deepEqual(q.result, { t: 'Ahoj', author: { name: 'Ada' } })
  assert.ok(q.cacheTags.includes(`separe:${ctx.project.id}:type:post`))
  assert.equal(content.getDocuments(ctx.ds, ['drafts.hello'])[0], null)
})

test('validation: drafts save invalid, strict and publish reject with paths', () => {
  const { content, ctx } = setup()
  const r = content.actions(ctx, [{ actionType: 'create', type: 'post', id: 'p1', attributes: { body: [{ _type: 'callout' }] } }])
  assert.equal(r.validation[0].valid, false)
  const codes = r.validation[0].errors.map((e: any) => `${e.path}:${e.code}`)
  assert.ok(codes.includes('title.en:required'), codes.join())
  assert.ok(codes.includes('body[0].text:required'), codes.join())
  assert.throws(() => content.actions(ctx, [{ actionType: 'publish', id: 'p1' }]), (e: any) => e.status === 422 && e.code === 'validation_failed')
  assert.throws(() => content.actions(ctx, [{ actionType: 'edit', id: 'p1', patch: { set: { tags: [1] } } }], { strict: true }), (e: any) => e.status === 422)
})

test('reference integrity, singleton ids, unique slugs, perspectives', () => {
  const { content, ctx } = setup()
  content.actions(ctx, [
    { actionType: 'create', type: 'author', id: 'ada', attributes: { name: 'Ada' } },
    { actionType: 'create', type: 'post', id: 'p1', attributes: { title: 'Same', author: 'ada' } },
    { actionType: 'publish', id: 'ada' },
    { actionType: 'publish', id: 'p1' },
  ])
  assert.throws(() => content.actions(ctx, [{ actionType: 'unpublish', id: 'ada' }]), (e: any) => e.code === 'reference_integrity')
  const dup = content.actions(ctx, [{ actionType: 'create', type: 'post', id: 'p2', attributes: { title: 'Same' } }])
  assert.ok(dup.validation[0].errors.some((e: any) => e.code === 'unique'))
  assert.throws(() => content.actions(ctx, [{ actionType: "create", type: "siteSettings", id: "other" }]), (e: any) => e.code === "singleton_id")
  const s = content.actions(ctx, [{ actionType: 'create', type: 'siteSettings', attributes: { siteName: 'X' } }])
  assert.equal(s.results[0].id, 'drafts.siteSettings')
  // drafts perspective overlays drafts and reports base ids
  content.actions(ctx, [{ actionType: 'edit', id: 'p1', patch: { set: { 'title.en': 'Changed' } } }])
  assert.equal(content.query(ctx, '*[_id == "p1"][0].title.en', {}, 'published').result, 'Same')
  assert.equal(content.query(ctx, '*[_id == "p1"][0].title.en', {}, 'drafts').result, 'Changed')
  assert.equal(content.query(ctx, 'count(*[_type == "post"])', {}, 'raw').result, 3)
})

test('mutations: patch ops, ifRevisionID, query patches, dryRun, permissions', () => {
  const { content, ctx, admin } = setup()
  content.mutate(ctx, [{ createOrReplace: { _id: 'drafts.p', _type: 'post', title: { en: 'A' }, tags: ['x'] } }])
  const d = content.getDocuments(ctx.ds, ['drafts.p'])[0]!
  content.mutate(ctx, [{ patch: { id: 'drafts.p', ifRevisionID: String(d._rev), insert: { after: 'tags[-1]', items: ['y'] }, set: { 'title.cs': 'B' }, unset: ['title.en'] } }])
  assert.deepEqual(content.getDocuments(ctx.ds, ['drafts.p'])[0]!.tags, ['x', 'y'])
  assert.throws(() => content.mutate(ctx, [{ patch: { id: 'drafts.p', ifRevisionID: String(d._rev), set: { tags: [] } } }]), (e: any) => e.code === 'revision_mismatch')
  const dry = content.mutate(ctx, [{ patch: { query: '*[_type == "post"]', set: { tags: ['z'] } } }], { dryRun: true })
  assert.equal(dry.dryRun, true)
  assert.deepEqual(content.getDocuments(ctx.ds, ['drafts.p'])[0]!.tags, ['x', 'y'])
  const { token } = admin.createToken({ projectId: ctx.project.id, label: 'agent', permissions: ['content:read', 'content:write'] })
  const agent: Ctx = { ...ctx, access: resolveAccess({ kind: 'token', token }, ctx.project.id, () => undefined) }
  assert.throws(() => content.mutate(agent, [{ createOrReplace: { _id: 'pub', _type: 'author', name: 'x' } }]), (e: any) => e.status === 403)
  assert.equal(content.mutate(agent, [{ createOrReplace: { _id: 'drafts.pub', _type: 'author', name: 'x' } }]).results[0].operation, 'create')
})

test('TES-611: insert before or after a missing _key is 400 invalid_path (it went to the start); ifMatch still answers 409 first', async () => {
  const { content, ctx } = setup()
  const { fieldHash } = await import('../src/content/field-hash.ts')
  const blk = (k: string) => ({ _type: 'block', _key: k, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${k}s`, text: k, marks: [] }] })
  const keys = () => (content.getDocuments(ctx.ds, ['drafts.p'])[0]!.body as { _key: string }[]).map((b) => b._key)
  content.mutate(ctx, [{ createOrReplace: { _id: 'drafts.p', _type: 'post', title: { en: 'A' }, body: [blk('a'), blk('b'), blk('c')] } }])
  for (const where of ['before', 'after'] as const) {
    assert.throws(() => content.mutate(ctx, [{ patch: { id: 'drafts.p', insert: { [where]: 'body[_key=="gone"]', items: [blk('n')] } } }]),
      (e: any) => e.status === 400 && e.code === 'invalid_path' && /gone/.test(e.message) && /\[-1\]/.test(e.hint))
  }
  assert.deepEqual(keys(), ['a', 'b', 'c'])
  // A key that exists still anchors; [-1] appends, also to an empty or missing array (the documented case).
  content.mutate(ctx, [{ patch: { id: 'drafts.p', insert: { after: 'body[_key=="b"]', items: [blk('n')] } } }])
  content.mutate(ctx, [{ patch: { id: 'drafts.p', insert: { before: 'body[_key=="a"]', items: [blk('z')] } } }])
  assert.deepEqual(keys(), ['z', 'a', 'b', 'n', 'c'])
  content.mutate(ctx, [{ patch: { id: 'drafts.p', insert: { after: 'tags[-1]', items: ['t'] } } }])
  assert.deepEqual(content.getDocuments(ctx.ds, ['drafts.p'])[0]!.tags, ['t'])
  // The Studio's block patch (insert with an anchor plus ifMatch): a removed anchor is a 409 field_conflict, nothing inserted.
  content.mutate(ctx, [{ patch: { id: 'drafts.p', unset: ['body[_key=="b"]'] } }])
  assert.throws(() => content.mutate(ctx, [{ patch: { id: 'drafts.p', insert: { after: 'body[_key=="b"]', items: [blk('m')] }, ifMatch: { 'body[_key=="b"]._key': fieldHash('b'), 'body[_key=="m"]._key': fieldHash(null) } } }]),
    (e: any) => e.status === 409 && e.code === 'field_conflict')
  // In one transaction: an earlier patch removed the anchor.
  assert.throws(() => content.mutate(ctx, [{ patch: { id: 'drafts.p', unset: ['body[_key=="n"]'] } }, { patch: { id: 'drafts.p', insert: { after: 'body[_key=="n"]', items: [blk('m')] }, ifMatch: { 'body[_key=="n"]._key': fieldHash('n') } } }]),
    (e: any) => e.status === 409 && e.code === 'field_conflict')
  assert.deepEqual(keys(), ['z', 'a', 'n', 'c'])
})

test('schema evolution: breaking changes need force; history recorded', () => {
  const { content, ctx, schemas } = setup()
  content.actions(ctx, [{ actionType: 'create', type: 'author', id: 'a1', attributes: {} }])
  const next = structuredClone(schema)
  next.types[0].fields.push({ name: 'bio', type: 'text', validation: { required: true } })
  const dry = schemas.save(ctx.project.id, next, { via: 'code', author: 'x', dryRun: true })
  assert.equal(dry.breaking, true)
  assert.equal(dry.impact.author.wouldFail, 1)
  assert.equal(dry.forceRequired, true)
  assert.throws(() => schemas.save(ctx.project.id, next, { via: 'code', author: 'x' }), (e: any) => e.code === 'schema_breaking_change' && e.details.forceRequired === true)
  const forced = schemas.save(ctx.project.id, next, { via: 'code', author: 'x', force: true })
  assert.equal(forced.saved, true)
  assert.equal(forced.warnings[0].code, 'breaking_change_forced')
  // TES-149: a breaking change that makes no document fail is saved without force and returns a warning.
  const another = structuredClone(next)
  another.types[1].fields.push({ name: 'subtitle', type: 'string', validation: { required: true } }) // no post exists yet
  const plan = schemas.save(ctx.project.id, another, { via: 'code', author: 'x', dryRun: true })
  assert.equal(plan.breaking, true)
  assert.equal(plan.forceRequired, false)
  const saved = schemas.save(ctx.project.id, another, { via: 'code', author: 'x' })
  assert.equal(saved.saved, true)
  assert.equal(saved.warnings[0].code, 'breaking_change_saved')
  assert.deepEqual(saved.warnings[0].paths, ['post.subtitle'])
  assert.throws(() => schemas.save(ctx.project.id, { types: [{ name: 'Bad', type: 'document', fields: [{ name: 'x', type: 'nope' }] }] } as any, { via: 'code', author: 'x' }),
    (e: any) => e.code === 'invalid_schema' && e.details.length >= 2)
  assert.ok(content.store.history(ctx.ds, 'a1', 10).length >= 1)
})

test('edit with ifRevisionID on a published-only document uses the published revision', () => {
  const { content, ctx } = setup()
  content.actions(ctx, [{ actionType: 'create', type: 'author', id: 'x', attributes: { name: 'X' } }, { actionType: 'publish', id: 'x' }])
  const rev = String(content.getDocuments(ctx.ds, ['x'])[0]!._rev)
  const r = content.actions(ctx, [{ actionType: 'edit', id: 'x', patch: { ifRevisionID: rev, set: { name: 'Y' } } }])
  assert.equal(r.results.find((x) => x.id === 'drafts.x')?.operation, 'create')
  assert.throws(() => content.actions(ctx, [{ actionType: 'edit', id: 'x', patch: { ifRevisionID: 'stale', set: { name: 'Z' } } }]), (e: any) => e.code === 'revision_mismatch')
})

test('a publish-only token can publish and unpublish', () => {
  const { content, ctx, admin } = setup()
  content.actions(ctx, [{ actionType: 'create', type: 'author', id: 'p', attributes: { name: 'P' } }])
  const { token } = admin.createToken({ projectId: ctx.project.id, label: 'publisher', permissions: ['content:publish'] })
  const pub: Ctx = { ...ctx, access: resolveAccess({ kind: 'token', token }, ctx.project.id, () => undefined) }
  assert.equal(content.actions(pub, [{ actionType: 'publish', id: 'p' }]).results.length, 2)
  assert.ok(content.actions(pub, [{ actionType: 'unpublish', id: 'p' }]).results.length >= 1)
})

test('WS-X: unique slugs stay correct across writes (maintained index), deletes, slug changes and foreign commits', () => {
  const { content, ctx } = setup()
  const unique = (r: any) => r.validation.some((v: any) => v.errors.some((e: any) => e.code === 'unique'))
  // Drafts save even when invalid, so each write reports its uniqueness result.
  const mk = (id: string, slug: string) => content.mutate(ctx, [{ createOrReplace: { _id: `drafts.${id}`, _type: 'post', title: { en: id }, slug: { _type: 'slug', current: slug } } }])
  assert.equal(unique(mk('a', 'x')), false)
  assert.equal(unique(mk('b', 'x')), true, 'second x clashes')
  assert.equal(unique(mk('a', 'y')), false, 'a moves to y')
  assert.equal(unique(mk('c', 'x')), true, 'b still holds x')
  content.mutate(ctx, [{ delete: { id: 'drafts.b' } }])
  assert.equal(unique(mk('c', 'x')), false, 'x is free after the delete (c replaces its own draft)')
  assert.equal(unique(mk('e', 'y')), true, 'a still holds y')
  // A commit the index does not see (a restore through the store) makes it rebuild.
  content.store.commit(ctx.ds, { transactionId: 'tx-foreign', author: 't', upserts: [{ _id: 'f', _type: 'post', _rev: 'tx-foreign', _createdAt: 'now', _updatedAt: 'now', title: { en: 'f' }, slug: { _type: 'slug', current: 'z' } } as any], deletes: [], validation: new Map(), mutations: [], kinds: new Map(), schemaVersion: 1 })
  assert.equal(unique(mk('g', 'z')), true, 'sees the foreign commit')
  // A draft does not clash with its own published version.
  content.mutate(ctx, [{ delete: { id: 'drafts.g' } }])
  assert.equal(unique(mk('f', 'z')), false)
})
