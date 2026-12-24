// TES-583: write scopes: which documents and fields a role or a project token may change. This file: the model (filter
// language, stored forms, comparing scopes), the write pipeline over HTTP as an attacker would use it, and who gets a
// limit. test/write-scopes-paths.test.ts has the write paths outside the pipeline.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type Res } from './security-helpers.ts'
import { bindWriteScope, compileWriteFilter, matchesWriteFilter, parseWriteScope, writeScopeFromJson, writeScopeJson, writeScopesWithin, type WriteScope } from '../src/auth/write-scope.ts'
import { SepareError } from '../src/lib/errors.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
const P = `/v1/projects/${pid}`
const DATA = `/p/${pid}/v1/data`

const TYPES = [
  { name: 'office', type: 'document', title: 'Office', fields: [{ name: 'name', type: 'string' }] },
  { name: 'listing', type: 'document', title: 'Listing', fields: [
    { name: 'title', type: 'string', title: 'Title' }, { name: 'price', type: 'number', title: 'Price' }, { name: 'summary', type: 'text', title: 'Summary' },
    { name: 'office', type: 'reference', title: 'Office', to: [{ type: 'office' }] }, { name: 'owner', type: 'user', title: 'Owner' },
    { name: 'commission', type: 'number', title: 'Commission', visibility: 'private' },
    { name: 'body', type: 'array', of: [{ type: 'block' }] }, { name: 'facts', type: 'array', of: [{ type: 'object', name: 'fact', fields: [{ name: 'label', type: 'string' }] }] },
    { name: 'status', type: 'string', initialValue: 'new' },
  ] },
  { name: 'page', type: 'document', title: 'Page', siteScoped: true, perDocumentVisibility: true, tree: {}, fields: [{ name: 'title', type: 'string' }, { name: 'text', type: 'text' }] },
]

const NORTH = 'office._ref == "office-north"'
let n = 0
const role = async (writeScope: unknown, permissions = ['content:read', 'content:write', 'content:publish'], extra: Record<string, unknown> = {}) => {
  const r = await call('POST', `${P}/roles`, { body: { name: `Role ${++n}`, permissions, writeScope, ...extra } })
  assert.equal(r.status, 201, r.text)
  return r.json.role as { id: string; writeScope: WriteScope | null }
}
type Person = Awaited<ReturnType<typeof h.member>>
const person = async (writeScope: unknown, permissions?: string[], extra?: Record<string, unknown>): Promise<Person & { role: string }> => {
  const r = await role(writeScope, permissions, extra)
  return { ...(await h.member(`p${n}@ws.test`, r.id)), role: r.id }
}
const as = (p: Person) => ({ cookie: p.cookie, csrf: p.csrf })
const mutate = (p: Person | null, mutations: unknown[]) => call('POST', `${DATA}/mutate/production`, { ...(p ? as(p) : {}), body: { mutations } })
// The HTTP API's names of the actions.
const wire = ({ actionType: t, id, type, ...a }: Record<string, any>): Record<string, unknown> => {
  if (t === 'create') return { actionType: 'sanity.action.document.create', publishedId: id, attributes: { ...a.attributes, _type: type } }
  if (t === 'discard') return { actionType: 'sanity.action.document.discard', draftId: `drafts.${id}` }
  return { actionType: `${['restore', 'duplicate', 'visibility'].includes(t) ? 'separe' : 'sanity'}.action.document.${t}`, publishedId: id, ...a }
}
const actions = (p: Person | null, list: Record<string, unknown>[]) => call('POST', `${DATA}/actions/production`, { ...(p ? as(p) : {}), body: { actions: list.map(wire) } })
const raw = (id: string) => app.store.load(app.admin.dataset(pid, 'production')!).get(id) as Record<string, any> | undefined
const refused = (r: Res, code: string, what = '') => { assert.equal(r.status, 403, `${what} ${r.text}`); assert.equal(r.json.error.code, code, `${what} ${r.text}`); return r.json.error }
const ok = (r: Res, what = '') => { assert.ok(r.status < 300, `${what} ${r.status} ${r.text}`); return r.json }
const office = (id: string) => ({ _type: 'reference', _ref: id })
const block = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })

before(async () => {
  ok(await call('PUT', `${P}/sites`, { body: { sites: [{ id: 'a', name: 'Brand A', url: 'https://a.test' }, { id: 'b', name: 'Brand B', url: 'https://b.test' }] } }))
  ok(await call('POST', `${P}/schema/deploy`, { body: { schema: { types: TYPES } } }))
  ok(await mutate(null, [
    { create: { _id: 'office-north', _type: 'office', name: 'North' } }, { create: { _id: 'office-south', _type: 'office', name: 'South' } },
    { create: { _id: 'n1', _type: 'listing', title: 'North one', price: 100, commission: 3, office: office('office-north'), body: [block('a', 'Text')], facts: [{ _type: 'fact', _key: 'f1', label: 'one' }] } },
    { create: { _id: 's1', _type: 'listing', title: 'South one', price: 200, office: office('office-south') } },
  ]))
})

// ---------------------------------------------------------------- the model
test('the filter language: a condition on the document\'s own fields, nothing else', () => {
  for (const f of [NORTH, 'owner.id == identity()', '_sites[0] == "a" && count(_sites) == 1', '"a" in _sites', '_type in ["post", "page"] || !defined(office)', 'references("office-north")', 'price >= -5 && lower(title) != "x"', 'identity() in authors[].id']) compileWriteFilter(f)
  for (const f of ['office->name == "North"', '*[_type == "x"][0].a == 1', 'price + 1 == 2', '$identity == owner.id', 'title match "a*"', 'now() > date', 'facts[label == "x"]', '_rev == "1"', '_updatedAt > "2020"', '@ == 1', 'pt::text(body) == "x"', 'references(office._ref)', 'title ==', 'select(a => true)', 'office{name}', 'count(*[]) > 0', `title == "${'x'.repeat(1000)}"`]) {
    assert.throws(() => compileWriteFilter(f), (e) => e instanceof SepareError && e.status === 422 && e.code === 'invalid_write_filter', f)
  }
  const m = (filter: string, doc: Record<string, unknown>, identity: string | null = 'u1') => matchesWriteFilter({ filter, identity }, { _id: 'x', _type: 'listing', ...doc })
  assert.equal(m(NORTH, { office: office('office-north') }), true)
  assert.equal(m(NORTH, {}), false)
  assert.equal(m('owner.id == identity()', { owner: { id: 'u1' } }), true)
  assert.equal(m('owner.id == identity()', {}, null), false, 'nobody owns nothing')
  assert.equal(m('owner.id != identity()', {}, null), false, 'nobody is not a way in')
  assert.equal(m('title', { title: 'yes' }), false, 'only true matches')
  assert.equal(matchesWriteFilter({ filter: '_id == "x"', identity: null }, { _id: 'drafts.x' }), true, 'a draft has the id of its document')
})

test('stored scopes fail closed', () => {
  assert.equal(writeScopeFromJson(null), null)
  const keep: WriteScope = { filter: NORTH, fields: ['title'], locales: null }
  for (const locales of [null, ['sk'], []]) assert.deepEqual(writeScopeFromJson(writeScopeJson({ ...keep, locales })), { ...keep, locales })
  assert.deepEqual(writeScopeFromJson('{"filter":null,"fields":["title"]}'), { filter: null, fields: ['title'], locales: null }, 'a limit without languages')
  for (const bad of [undefined, '', '{', '[]', '"x"', 'null', '{}', '{"filter":null,"fields":null}', '{"filter":5,"fields":null}', '{"filter":null,"fields":"title"}', '{"filter":"office->x == 1","fields":null}', '{"filter":null,"fields":["title"],"sites":["sk"]}', '{"filter":null,"fields":["title"],"locales":"sk"}', '{"filter":null,"fields":["title"],"locales":null}', '{"filter":null,"locales":["sk"]}']) {
    const s = writeScopeFromJson(bad)!
    assert.deepEqual(s?.fields, [], String(bad))
    assert.equal(matchesWriteFilter({ ...s, identity: 'u' }, { _id: 'x', _type: 'listing' }), false, String(bad))
  }
})

test('one scope is within another only when it cannot allow more', () => {
  const b = (s: WriteScope | null, who = 'u1') => bindWriteScope(s, who)
  const f = (filter: string | null, fields: string[] | null = null, locales: string[] | null = null): WriteScope => ({ filter, fields, locales })
  assert.ok(writeScopesWithin(b(f(NORTH)), []))
  assert.ok(!writeScopesWithin([], b(f(NORTH))))
  assert.ok(writeScopesWithin(b(f(NORTH, ['title'])), b(f(NORTH, ['title', 'price']))))
  assert.ok(!writeScopesWithin(b(f(NORTH, ['title', 'price'])), b(f(NORTH, ['title']))))
  assert.ok(!writeScopesWithin(b(f(null, ['title'])), b(f(NORTH, ['title']))))
  assert.ok(writeScopesWithin(b(f(null, null, ['sk'])), b(f(null, null, ['sk', 'de']))))
  assert.ok(writeScopesWithin([...b(f(null, null, ['sk', 'de'])), ...b(f(null, null, ['sk', 'en']))], b(f(null, null, ['sk']))), 'two limits together')
  assert.ok(!writeScopesWithin(b(f(null, null, ['sk', 'de'])), b(f(null, null, ['sk']))))
  assert.ok(!writeScopesWithin(b(f(null, ['title'])), b(f(null, null, ['sk']))))
  assert.ok(!writeScopesWithin(b(f('office._ref in ["office-north"]')), b(f(NORTH))), 'filters are not compared by meaning')
  assert.ok(!writeScopesWithin(b(f('owner.id == identity()'), 'u2'), b(f('owner.id == identity()'), 'u1')), 'the documents of somebody else')
  assert.ok(writeScopesWithin(b(writeScopeFromJson('broken')), b(f(NORTH))), 'nothing is within everything')
})

test('writeScope input: refused with words, and never next to a permission that gets around it', async () => {
  for (const bad of ['x', [], { filter: 1 }, { fields: 'title' }, { fields: ['a.b'] }, { fields: ['_sites'] }, { filter: NORTH, sites: ['sk'] }, { locales: 'sk' }, { locales: ['Slovak language'] }, { locales: [1] }]) assert.throws(() => parseWriteScope(bad), (e) => e instanceof SepareError && e.status === 400, JSON.stringify(bad))
  assert.equal(parseWriteScope({ filter: ' ', fields: null, locales: null }), null)
  assert.deepEqual(parseWriteScope({ locales: ['sk', 'pt_BR', 'sk'] }), { filter: null, fields: null, locales: ['sk', 'pt_BR'] })
  const post = (body: Record<string, unknown>) => call('POST', `${P}/roles`, { body: { name: `Bad ${++n}`, permissions: ['content:read', 'content:write'], ...body } })
  const wrong = await post({ writeScope: { filter: 'office->name == "x"' } })
  assert.equal(wrong.status, 422); assert.equal(wrong.json.error.code, 'invalid_write_filter')
  for (const p of ['schema:write', 'automations:write', 'content:create']) {
    const r = await post({ permissions: ['content:read', p], writeScope: { fields: ['title'] } })
    assert.equal(r.status, 422, r.text); assert.equal(r.json.error.code, 'write_scope_not_available'); assert.deepEqual(r.json.error.details.permissions, [p])
    if (p !== 'content:create') {
      const t = await call('POST', `${P}/tokens`, { body: { label: 't', permissions: [p], writeScope: { fields: ['title'] }, currentPassword: 'owner-password-1' } })
      assert.equal(t.json.error?.code, 'write_scope_not_available', t.text)
    }
  }
  const adminToken = await call('POST', `${P}/tokens`, { body: { label: 't', permissions: ['admin'], writeScope: { fields: ['title'] }, currentPassword: 'owner-password-1' } })
  assert.equal(adminToken.json.error?.code, 'write_scope_not_available', adminToken.text)
  // Added later: the scope stays when a PATCH leaves it out, so the permission is refused.
  const r = await role({ filter: NORTH })
  assert.equal((await call('PATCH', `${P}/roles/${r.id}`, { body: { permissions: ['content:write', 'schema:write'] } })).json.error.code, 'write_scope_not_available')
  assert.deepEqual((await call('PATCH', `${P}/roles/${r.id}`, { body: { description: 'x' } })).json.role.writeScope, { filter: NORTH, fields: null, locales: null })
  assert.equal((await call('PATCH', `${P}/roles/${r.id}`, { body: { writeScope: null } })).json.role.writeScope, null)
  const warned = await post({ writeScope: { filter: '"a" in _sites', fields: ['titel'] } })
  assert.ok(warned.json.warnings.some((w: string) => w.includes('titel')) && warned.json.warnings.some((w: string) => w.includes('more websites')), warned.text)
})

// ---------------------------------------------------------------- the filter on writes
test('by document: only documents inside the filter change, and no change takes one in or out', async () => {
  const p = await person({ filter: NORTH })
  ok(await mutate(p, [{ patch: { id: 'n1', set: { price: 110 } } }]))
  const e = refused(await mutate(p, [{ patch: { id: 's1', set: { price: 1 } } }]), 'document_out_of_scope')
  assert.equal(e.details.when, 'before'); assert.deepEqual(e.details.writeScope, { filter: NORTH, fields: null, locales: null }); assert.ok(e.hint)
  // Take a document: the change would make it mine.
  refused(await mutate(p, [{ patch: { id: 's1', set: { office: office('office-north') } } }]), 'document_out_of_scope', 'take')
  refused(await mutate(p, [{ createOrReplace: { _id: 's1', _type: 'listing', title: 'Mine', office: office('office-north') } }]), 'document_out_of_scope', 'replace')
  // Push one out, or change what puts it in to something that matches as well.
  const out = refused(await mutate(p, [{ patch: { id: 'n1', set: { office: office('office-south') } } }]), 'field_not_writable', 'push out')
  assert.deepEqual(out.details.fields, ['office']); assert.equal(out.details.frozen, true)
  refused(await mutate(p, [{ patch: { id: 'n1', set: { 'office._weak': true } } }]), 'field_not_writable', 'still matches')
  refused(await mutate(p, [{ patch: { id: 'n1', unset: ['office'] } }]), 'field_not_writable', 'unset')
  // Drafts of others, deletes, unpublish, publish, discard, duplicates.
  for (const a of [{ actionType: 'edit', id: 's1', patch: { set: { title: 'x' } } }, { actionType: 'unpublish', id: 's1' }, { actionType: 'delete', id: 's1' }]) refused(await actions(p, [a]), 'document_out_of_scope', a.actionType)
  refused(await mutate(p, [{ delete: { id: 's1' } }]), 'document_out_of_scope', 'delete')
  refused(await mutate(p, [{ delete: { id: 's1' } }, { create: { _id: 's1', _type: 'listing', title: 'x', office: office('office-north') } }]), 'document_out_of_scope', 'delete and create')
  assert.equal(raw('s1')!.title, 'South one')
  assert.equal(raw('n1')!.office._ref, 'office-north')
})

test('by document: new documents are inside the filter, and the error says how', async () => {
  const p = await person({ filter: NORTH })
  const e = refused(await mutate(p, [{ create: { _id: 'new1', _type: 'listing', title: 'x' } }]), 'document_out_of_scope')
  assert.equal(e.details.when, 'after'); assert.deepEqual(e.details.initial, { office: { _type: 'reference', _ref: 'office-north' } })
  ok(await mutate(p, [{ create: { _id: 'new1', _type: 'listing', title: 'x', ...e.details.initial } }]))
  refused(await actions(p, [{ actionType: 'create', type: 'listing', id: 'new2', attributes: { title: 'x', office: office('office-south') } }]), 'document_out_of_scope')
  // A copy starts with the values a new document would have; other values are refused as in a create.
  const copy = ok(await actions(p, [{ actionType: 'duplicate', id: 's1' }])).results[0].id
  assert.equal((raw(copy) as any).office._ref, 'office-north'); assert.equal((raw('s1') as any).office._ref, 'office-south')
  refused(await actions(p, [{ actionType: 'duplicate', id: 's1', attributes: { office: office('office-south') } }]), 'document_out_of_scope')
  ok(await actions(p, [{ actionType: 'duplicate', id: 'n1' }]))
})

test('by document: a published version and a draft are both asked', async () => {
  ok(await mutate(null, [{ create: { _id: 'both', _type: 'listing', title: 'x', office: office('office-south') } }]))
  ok(await actions(null, [{ actionType: 'edit', id: 'both', patch: { set: { office: office('office-north') } } }]))
  const p = await person({ filter: NORTH })
  for (const a of [{ actionType: 'edit', id: 'both', patch: { set: { title: 'y' } } }, { actionType: 'publish', id: 'both' }, { actionType: 'discard', id: 'both' }]) refused(await actions(p, [a]), 'document_out_of_scope', a.actionType)
})

test('my own documents: identity() is the person, whatever credential they use', async () => {
  const p = await person({ filter: 'owner.id == identity()' })
  const mine = { _type: 'userRef', id: p.user.id }
  const e = refused(await mutate(p, [{ create: { _id: 'own', _type: 'listing', title: 'x' } }]), 'document_out_of_scope')
  assert.deepEqual(e.details.initial, { owner: mine })
  ok(await mutate(p, [{ create: { _id: 'own', _type: 'listing', title: 'x', owner: mine } }]))
  refused(await mutate(p, [{ patch: { id: 'own', set: { owner: { _type: 'userRef', id: app.admin.listUsers()[0].id } } } }]), 'field_not_writable')
  refused(await mutate(p, [{ patch: { id: 'n1', set: { owner: mine } } }]), 'document_out_of_scope')
})

test('one brand: a second website cannot be added, and a wider document is not mine', async () => {
  const p = await person({ filter: '_sites[0] == "a" && count(_sites) == 1' })
  ok(await mutate(null, [{ create: { _id: 'pa', _type: 'page', title: 'A', _sites: ['a'] } }, { create: { _id: 'pab', _type: 'page', title: 'AB', _sites: ['a', 'b'] } }, { create: { _id: 'pall', _type: 'page', title: 'All' } }]))
  ok(await mutate(p, [{ patch: { id: 'pa', set: { text: 'x' } } }]))
  refused(await mutate(p, [{ patch: { id: 'pa', set: { _sites: ['a', 'b'] } } }]), 'field_not_writable')
  refused(await mutate(p, [{ patch: { id: 'pa', unset: ['_sites'] } }]), 'field_not_writable')
  for (const id of ['pab', 'pall']) refused(await mutate(p, [{ patch: { id, set: { text: 'x' } } }]), 'document_out_of_scope', id)
  refused(await mutate(p, [{ patch: { id: 'pab', set: { _sites: ['a'] } } }]), 'document_out_of_scope', 'narrow to mine')
})

test('pages below a page: moving or restricting it changes them, so they are inside the filter too', async () => {
  ok(await mutate(null, [{ create: { _id: 'top', _type: 'page', title: 'Mine', text: 'mine' } }, { create: { _id: 'below', _type: 'page', title: 'Not mine', parent: { _type: 'reference', _ref: 'top' } } }]))
  const p = await person({ filter: 'text == "mine"' })
  const r = await actions(p, [{ actionType: 'visibility', id: 'top', visibility: 'private' }])
  refused(r, 'document_out_of_scope')
  assert.equal(raw('top')!._visibility, undefined)
})

// ---------------------------------------------------------------- the field list on writes
test('by field: every patch operation is compared by value', async () => {
  const p = await person({ fields: ['title', 'summary', 'facts'] })
  ok(await mutate(p, [{ patch: { id: 'n1', set: { title: 'New', summary: 's' } } }]))
  ok(await mutate(p, [{ patch: { id: 'n1', insert: { after: 'facts[-1]', items: [{ _type: 'fact', label: 'two' }] } } }]), 'an allowed list')
  const tries: [string, Record<string, unknown>][] = [
    ['set', { set: { price: 1 } }], ['set nested', { set: { 'body[0].children[0].text': 'x' } }], ['set by key', { set: { 'body[_key=="a"].style': 'h1' } }],
    ['unset', { unset: ['price'] }], ['unset nested', { unset: ['body[0]'] }], ['inc', { inc: { price: 1 } }], ['dec', { dec: { price: 1 } }],
    ['insert', { insert: { after: 'body[-1]', items: [block('z', 'x')] } }], ['setIfMissing', { setIfMissing: { status: 'x', owner: { _type: 'userRef', id: 'x' } } }],
    ['system field', { set: { _sites: ['a'] } }], ['visibility', { set: { _lang: 'sk' } }],
  ]
  for (const [what, patch] of tries) {
    const r = await mutate(p, [{ patch: { id: 'n1', ...patch } }])
    if (what === 'visibility' && r.status === 400) continue
    refused(r, 'field_not_writable', what)
  }
  const e = refused(await mutate(p, [{ patch: { id: 'n1', set: { title: 'x', price: 5 } } }]), 'field_not_writable')
  assert.deepEqual(e.details.fields, ['price']); assert.ok(e.message.includes('price'))
  assert.equal(raw('n1')!.price, 110)
})

test('by field: a replace, two patches, no-op values and loose input', async () => {
  const p = await person({ fields: ['title'] })
  const { _rev, _updatedAt, ...now } = raw('n1')!
  const { price: _price, ...without } = now
  refused(await mutate(p, [{ createOrReplace: { ...without, _id: 'n1', _type: 'listing' } }]), 'field_not_writable', 'replace without price')
  ok(await mutate(p, [{ createOrReplace: { ...now, _id: 'n1', _type: 'listing', title: 'Replaced' } }]), 'replace with everything')
  refused(await mutate(p, [{ patch: { id: 'n1', set: { price: 1 } } }, { patch: { id: 'n1', set: { title: 'y' } } }]), 'field_not_writable', 'two patches')
  ok(await mutate(p, [{ patch: { id: 'n1', set: { price: 1 } } }, { patch: { id: 'n1', set: { price: 110, title: 'z' } } }]), 'only the end state counts')
  ok(await mutate(p, [{ patch: { id: 'n1', set: { price: 110 } } }]), 'the same value')
  assert.equal(raw('n1')!.price, 110)
})

test('by field: creating, deleting, unpublishing and other changes of a whole document are refused', async () => {
  const p = await person({ fields: ['title'] })
  const act = (r: Res) => refused(r, 'field_not_writable').details.action
  assert.equal(act(await mutate(p, [{ create: { _type: 'listing', title: 'x' } }])), 'create')
  assert.equal(act(await mutate(p, [{ delete: { id: 'n1' } }])), 'delete')
  assert.equal(act(await actions(p, [{ actionType: 'unpublish', id: 'n1' }])), 'unpublish')
  refused(await mutate(p, [{ delete: { id: 'n1' } }, { create: { _id: 'n1', _type: 'listing', title: 'x' } }]), 'field_not_writable', 'delete and create')
  refused(await actions(p, [{ actionType: 'duplicate', id: 'n1' }]), 'field_not_writable')
  assert.ok(raw('n1'))
})

test('by field: publishing and discarding somebody else\'s draft changes', async () => {
  const p = await person({ fields: ['title'] })
  ok(await actions(p, [{ actionType: 'edit', id: 'n1', patch: { set: { title: 'Draft title' } } }]))
  ok(await actions(p, [{ actionType: 'publish', id: 'n1' }]), 'only my field changed')
  assert.equal(raw('n1')!.title, 'Draft title')
  ok(await actions(null, [{ actionType: 'edit', id: 'n1', patch: { set: { price: 999, commission: 9 } } }]))
  ok(await actions(p, [{ actionType: 'edit', id: 'n1', patch: { set: { title: 'More' } } }]), 'my field in a draft with other changes')
  const e = refused(await actions(p, [{ actionType: 'publish', id: 'n1' }]), 'publish_out_of_scope')
  assert.deepEqual(e.details.fields, ['price'])
  assert.equal(e.details.hiddenFields, 1, 'a private field is counted, not named')
  assert.ok(!JSON.stringify(e).includes('commission'))
  refused(await actions(p, [{ actionType: 'discard', id: 'n1' }]), 'field_not_writable', 'discard')
  // What the Studio asks before it offers Publish.
  const info = ok(await call('GET', `${DATA}/info/production/n1`, as(p))).writeScope
  assert.equal(info.canEdit, true); assert.equal(info.canPublish, false); assert.deepEqual(info.publishBlockedBy, { fields: ['price'], hiddenFields: 1 })
  assert.ok(info.readOnlyFields.includes('price') && !info.readOnlyFields.includes('title')); assert.equal(info.limit, 'only the field Title')
  ok(await actions(null, [{ actionType: 'discard', id: 'n1' }]))
  assert.equal(raw('n1')!.price, 110)
})

test('by field: an old revision comes back only when it differs in the allowed fields', async () => {
  // Three people, so the history keeps every step.
  const p = await person({ fields: ['title'] })
  ok(await mutate(null, [{ create: { _id: 'rev', _type: 'listing', title: 'One', price: 1 } }]))
  const first = raw('rev')!._rev
  ok(await mutate(p, [{ patch: { id: 'rev', set: { title: 'Two' } } }]))
  const second = raw('rev')!._rev
  ok(await mutate(null, [{ patch: { id: 'rev', set: { price: 2 } } }]))
  refused(await actions(p, [{ actionType: 'restore', id: 'rev', revision: first }]), 'field_not_writable')
  refused(await actions(p, [{ actionType: 'restore', id: 'rev', revision: second }]), 'field_not_writable')
  refused(await actions(p, [{ actionType: 'restore', id: 'rev', revision: first, fields: ['price'] }]), 'field_not_writable', 'another field of it')
  ok(await mutate(null, [{ patch: { id: 'rev', set: { price: 1 } } }]))
  assert.equal(raw('drafts.rev'), undefined)
  ok(await actions(p, [{ actionType: 'restore', id: 'rev', revision: first, fields: ['title'] }]), 'one field of it')
})

test('both: the document and the fields', async () => {
  const p = await person({ filter: NORTH, fields: ['title', 'office'] })
  ok(await mutate(p, [{ patch: { id: 'n1', set: { title: 'Both' } } }]))
  refused(await mutate(p, [{ patch: { id: 'n1', set: { office: office('office-south') } } }]), 'field_not_writable', 'frozen beats the list')
  refused(await mutate(p, [{ patch: { id: 's1', set: { title: 'x' } } }]), 'document_out_of_scope')
  // One bad document refuses the whole transaction.
  refused(await mutate(p, [{ patch: { id: 'n1', set: { title: 'Half' } } }, { patch: { id: 's1', set: { title: 'x' } } }]), 'document_out_of_scope')
  assert.equal(raw('n1')!.title, 'Both')
})

// ---------------------------------------------------------------- who has a limit, and that nothing widens it
test('no limit: an access without write scopes behaves as before', async () => {
  const p = await person(null)
  for (const m of [{ patch: { id: 's1', set: { price: 201, office: office('office-south') } } }, { create: { _id: 'free', _type: 'listing', title: 'x' } }, { delete: { id: 'free' } }]) ok(await mutate(p, [m]))
  const scope = ok(await call('GET', P, as(p))).scope
  assert.deepEqual(scope.writeScopes, []); assert.ok(!('create' in scope))
  const doc = ok(await call('GET', `${DATA}/info/production/s1`, as(p)))
  assert.ok(!('writeScope' in doc))
})

test('a damaged stored scope allows no change and does not hide anything', async () => {
  const p = await person({ filter: NORTH })
  app.admin.db.prepare('UPDATE roles SET write_scope = ? WHERE id = ?').run('{broken', p.role)
  app.identity.store.updateRole(pid, p.role, { description: 'x' })
  const cur = app.admin.db.prepare('SELECT write_scope FROM roles WHERE id = ?').get(p.role) as { write_scope: string }
  assert.ok(cur.write_scope, 'an update of another field does not turn it into no limit')
  for (const m of [{ patch: { id: 'n1', set: { title: 'x' } } }, { create: { _type: 'listing', title: 'x', office: office('office-north') } }, { delete: { id: 'n1' } }]) assert.equal((await mutate(p, [m])).status, 403)
  const seen = ok(await call('GET', P, as(p)))
  assert.equal(seen.scope.writeScopes[0].unreadable, true)
})

test('a project token with a limit, its PATCH, and the activity', async () => {
  const t = ok(await call('POST', `${P}/tokens`, { body: { label: 'Agency', permissions: ['content:read', 'content:write', 'content:publish'], writeScope: { filter: NORTH, fields: ['title'] } } }))
  assert.deepEqual(t.token.writeScope, { filter: NORTH, fields: ['title'], locales: null })
  const put = (set: Record<string, unknown>, id = 'n1') => call('POST', `${DATA}/mutate/production`, { token: t.secret, body: { mutations: [{ patch: { id, set } }] } })
  ok(await put({ title: 'Token' }))
  refused(await put({ price: 5 }), 'field_not_writable')
  refused(await put({ title: 'x' }, 's1'), 'document_out_of_scope')
  const patched = ok(await call('PATCH', `${P}/tokens/${t.token.id}`, { body: { writeScope: { fields: ['price'] } } }))
  assert.deepEqual(patched.token.writeScope, { filter: null, fields: ['price'], locales: null })
  ok(await put({ price: 201 }, 's1')); refused(await put({ title: 'x' }), 'field_not_writable')
  // Another setting leaves it; null removes it.
  assert.deepEqual(ok(await call('PATCH', `${P}/tokens/${t.token.id}`, { body: { rateLimit: 50 } })).token.writeScope, { filter: null, fields: ['price'], locales: null })
  assert.equal(ok(await call('PATCH', `${P}/tokens/${t.token.id}`, { body: { writeScope: null } })).token.writeScope ?? null, null)
  const log = ok(await call('GET', `${P}/activity?action=token.write_scope_changed`))
  assert.ok(JSON.stringify(log).includes('write limit'), JSON.stringify(log).slice(0, 400))
})

test('a limited person cannot widen a limit: no role, token, schema or automation change', async () => {
  const p = await person({ fields: ['title'] }, ['content:read', 'content:write', 'content:publish', 'members:read'].filter((x) => x !== 'members:read'))
  // Even a stored admin permission next to a limit does nothing (an old row, a hand edit).
  app.admin.db.prepare('UPDATE roles SET permissions = ? WHERE id = ?').run(JSON.stringify(['content:read', 'content:write', 'admin', 'schema:write', 'automations:write']), p.role)
  app.identity.store.updateRole(pid, p.role, { description: 'y' })
  const no = async (method: string, path: string, body: unknown) => { const r = await call(method, path, { ...as(p), body }); assert.equal(r.status, 403, `${method} ${path} ${r.text}`) }
  await no('PATCH', `${P}/roles/${p.role}`, { writeScope: null })
  await no('POST', `${P}/roles`, { name: 'Wide', permissions: ['content:write'] })
  await no('POST', `${P}/tokens`, { label: 'Wide', permissions: ['content:write'], currentPassword: 'member-password-1' })
  await no('POST', `${P}/schema/deploy`, { schema: { types: TYPES } })
  await no('POST', `${P}/roles/check`, { writeScope: null })
  const seen = ok(await call('GET', P, as(p)))
  assert.deepEqual(seen.permissions.filter((x: string) => ['admin', 'schema:write', 'automations:write'].includes(x)), [])
})

test('an organization role carries a limit into every project', async () => {
  const oid = app.admin.project(pid)!.organizationId as string
  const r = await call('POST', `/v1/organizations/${oid}/roles`, { body: { name: 'Org titles', permissions: ['content:read', 'content:write', 'content:publish'], writeScope: { fields: ['title'] } } })
  assert.equal(r.status, 201, r.text)
  assert.deepEqual(r.json.role.writeScope, { filter: null, fields: ['title'], locales: null })
  const p = await h.member('orgrole@ws.test', r.json.role.id)
  ok(await mutate(p, [{ patch: { id: 'n1', set: { title: 'Org' } } }]))
  refused(await mutate(p, [{ patch: { id: 'n1', set: { price: 3 } } }]), 'field_not_writable')
})

test('the check before saving: matches, words, start values', async () => {
  const r = ok(await call('POST', `${P}/roles/check`, { body: { types: { write: ['listing'] }, writeScope: { filter: NORTH, fields: ['title', 'price'] } } }))
  assert.ok(r.matches.total >= 1 && r.matches.total < r.matches.of, JSON.stringify(r.matches))
  assert.ok(r.matches.examples.some((x: { id: string }) => x.id === 'n1'))
  assert.equal(r.limit, 'documents where Office is North, only the fields Title and Price')
  assert.deepEqual(r.create, {})
  const f = ok(await call('POST', `${P}/roles/check`, { body: { writeScope: { filter: NORTH } } }))
  assert.deepEqual(f.create, { listing: { office: { _type: 'reference', _ref: 'office-north' } } })
  const seen = ok(await call('GET', P, as(await person({ filter: NORTH }))))
  assert.deepEqual(seen.scope.create, f.create)
})
