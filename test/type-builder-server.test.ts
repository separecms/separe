// TES-480 follow-ups, the server side:
//  - rename_field takes paths into groups and lists ("seo.metaTitle", "steps[].heading", "sections[hero].heading") and
//    reusable groups (object types: the values move in every type that uses or includes the group), with the same dry
//    run counts, snapshot and history as a top-level rename; what points at the field by name follows it;
//  - `include` on a document type spreads a reusable group's fields into the type (flat values);
//  - PUT …/schema/types/:name?ifVersion= and upsert_type { ifVersion } refuse to replace a type someone else changed.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { systemCtx } from '../src/dataops/core.ts'
import { parseFieldPath } from '../src/dataops/migrate.ts'
import { handleMcp } from '../src/mcp/server.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { expandSchema, includeEntries } from '../src/taxonomy/expand.ts'
import type { Mutation } from '../src/content/service.ts'
import { profiles } from '../src/profiles/service.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h

const ctx = (ds = 'production') => systemCtx(app, app.project(pid), app.dataset(app.project(pid), ds))
const write = (docs: Record<string, unknown>[]) => app.content.mutate(ctx(), docs.map((d) => ({ createOrReplace: d })) as Mutation[])
const doc = (id: string) => (app.content.query(ctx(), '*[_id == $id][0]', { id }, 'raw').result as Record<string, any> | null)
const stored = (name: string) => app.schemas.get(pid).def.types.find((t) => t.name === name) as Record<string, any>
const rename = (body: Record<string, unknown>, opts: Record<string, unknown> = {}) => call('POST', `/v1/projects/${pid}/migrate/rename-field`, { body, ...opts })

const SCHEMA = { types: [
  { name: 'seoFields', type: 'object', title: 'SEO', fields: [{ name: 'metaTitle', type: 'string' }, { name: 'noIndex', type: 'boolean' }] },
  { name: 'address', type: 'object', fields: [{ name: 'street', type: 'string' }, { name: 'town', type: 'string' }] },
  { name: 'guide', type: 'document', title: 'Guide',
    groups: [{ name: 'seoTab', title: 'SEO' }],
    preview: { select: { title: 'title', subtitle: 'hero.kicker' } },
    orderings: [{ name: 'kicker', title: 'Kicker', by: [{ field: 'hero.kicker', direction: 'asc' }] }],
    fields: [
      { name: 'title', type: 'string', validation: { required: true } },
      { name: 'hero', type: 'object', fields: [
        { name: 'kicker', type: 'string', validation: { required: true } },
        { name: 'kickerSlug', type: 'slug', options: { source: 'kicker' } },
        { name: 'note', type: 'string', hidden: { all: [{ field: 'kicker', op: 'empty' }] }, validation: { required: { field: 'kicker', op: '==', value: 'Sale' } } },
      ] },
      { name: 'steps', type: 'array', of: [{ type: 'object', name: 'step', fields: [{ name: 'heading', type: 'string' }, { name: 'text', type: 'text' }] }] },
      { name: 'sections', type: 'array', of: [
        { type: 'object', name: 'hero', fields: [{ name: 'heading', type: 'string' }] },
        { type: 'object', name: 'quote', fields: [{ name: 'heading', type: 'string' }] },
      ] },
      { name: 'seo', type: 'seoFields' },
      { name: 'offices', type: 'array', of: [{ type: 'address' }] },
    ] },
  { name: 'shop', type: 'document', include: ['address'], fields: [{ name: 'name', type: 'string' }, { name: 'seo', type: 'seoFields' }] },
] }

test('setup: a live schema with groups, lists and reusable groups, and documents', async () => {
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
  const r = await call('PUT', `/v1/projects/${pid}/schema`, { body: { schema: SCHEMA } })
  assert.equal(r.status, 200, r.text)
  await write([
    { _id: 'g1', _type: 'guide', title: 'One', hero: { kicker: 'Hello' }, steps: [{ _key: 'a', _type: 'step', heading: 'First' }, { _key: 'b', _type: 'step', text: 'no heading' }],
      sections: [{ _key: 'h', _type: 'hero', heading: 'Hero' }, { _key: 'q', _type: 'quote', heading: 'Quote' }], seo: { metaTitle: 'G1' }, offices: [{ _key: 'o', _type: 'address', street: 'Main 1', town: 'Nitra' }] },
    { _id: 'g2', _type: 'guide', title: 'Two', hero: { kicker: 'Bye' } },
    { _id: 'g3', _type: 'guide', title: 'Three' },
    { _id: 'drafts.g4', _type: 'guide', title: 'Draft', seo: { metaTitle: 'G4' } },
    { _id: 's1', _type: 'shop', name: 'Shop', street: 'Side 2', town: 'Trnava', seo: { metaTitle: 'S1', noIndex: true } },
  ])
})

test('paths: parsed, and refused with a hint when they are not paths', () => {
  assert.deepEqual(parseFieldPath('seo.title'), { steps: [{ field: 'seo' }], leaf: 'title' })
  assert.deepEqual(parseFieldPath('steps[].title'), { steps: [{ field: 'steps', items: true }], leaf: 'title' })
  assert.deepEqual(parseFieldPath('sections[hero].title'), { steps: [{ field: 'sections', items: 'hero' }], leaf: 'title' })
  for (const bad of ['', 'a..b', 'a.[x].b', '_id', 'a.b[]', '1a']) assert.throws(() => parseFieldPath(bad), (e: any) => e.code === 'bad_request' && /path/.test(e.hint ?? e.message), bad)
})

test('a field of a group: dry run counts, then the move with a snapshot, history and the references by name', async () => {
  const before = app.schemas.get(pid).version
  const dry = await rename({ type: 'guide', from: 'hero.kicker', to: 'eyebrow', dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.datasets[0].changed, 2)
  assert.deepEqual(dry.json.sites, [{ type: 'guide', path: 'hero.kicker' }])
  assert.equal(app.schemas.get(pid).version, before, 'a dry run writes nothing')
  assert.equal(doc('g1')!.hero.kicker, 'Hello')

  const r = await rename({ type: 'guide', from: 'hero.kicker', to: 'hero.eyebrow' }) // the same path with the new name
  assert.equal(r.status, 200, r.text)
  assert.ok(r.json.snapshot)
  assert.equal(r.json.schemaUpdated, true)
  assert.equal(r.json.to, 'eyebrow')
  assert.deepEqual(doc('g1')!.hero, { eyebrow: 'Hello' })
  assert.deepEqual(doc('g2')!.hero, { eyebrow: 'Bye' })
  const hero = stored('guide').fields.find((f: any) => f.name === 'hero').fields
  assert.deepEqual(hero.map((f: any) => f.name), ['eyebrow', 'kickerSlug', 'note'])
  assert.deepEqual(hero[0].validation, { required: true }, 'the rules come along')
  assert.equal(hero[1].options.source, 'eyebrow', 'a slug made from the field follows it')
  assert.equal(hero[2].hidden.all[0].field, 'eyebrow', 'so do conditions')
  assert.equal(hero[2].validation.required.field, 'eyebrow', 'and required conditions')
  assert.equal(stored('guide').preview.select.subtitle, 'hero.eyebrow')
  assert.equal(stored('guide').orderings[0].by[0].field, 'hero.eyebrow')
  // History: the rename is a revision of the document, like any write.
  const hist = await call('GET', `/p/${pid}/v1/data/history/production/documents/g1`)
  assert.equal(hist.status, 200, hist.text)
  assert.ok(hist.json.revisions.length >= 2)
  assert.equal(app.content.issues(ctx()).documents.length, 0, 'no document is invalid afterwards')
})

test('a field of each list item, and of one item type of a list with several', async () => {
  const dry = await rename({ type: 'guide', from: 'steps[].heading', to: 'title', dryRun: true })
  assert.equal(dry.json.datasets[0].changed, 1)
  assert.deepEqual(dry.json.sites, [{ type: 'guide', path: 'steps[step].heading' }])
  assert.equal((await rename({ type: 'guide', from: 'steps[].heading', to: 'title' })).status, 200)
  assert.deepEqual(doc('g1')!.steps.map((s: any) => [s._key, s.title, s.heading]), [['a', 'First', undefined], ['b', undefined, undefined]])
  assert.deepEqual(stored('guide').fields.find((f: any) => f.name === 'steps').of[0].fields.map((f: any) => f.name), ['title', 'text'])

  const several = await rename({ type: 'guide', from: 'sections[].heading', to: 'title', dryRun: true })
  assert.equal(several.status, 400)
  assert.match(several.json.error.hint, /sections\[hero\], sections\[quote\]/)
  assert.equal((await rename({ type: 'guide', from: 'sections[hero].heading', to: 'title' })).status, 200)
  assert.deepEqual(doc('g1')!.sections.map((s: any) => [s._type, s.title, s.heading]), [['hero', 'Hero', undefined], ['quote', undefined, 'Quote']])
})

test('a field of a reusable group moves in every type that uses or includes it (drafts too)', async () => {
  const dry = await rename({ type: 'seoFields', from: 'metaTitle', to: 'title', dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual(dry.json.sites, [{ type: 'guide', path: 'seo.metaTitle' }, { type: 'shop', path: 'seo.metaTitle' }])
  assert.equal(dry.json.datasets[0].changed, 3) // g1, the draft g4, s1
  assert.equal((await rename({ type: 'seoFields', from: 'metaTitle', to: 'title' })).status, 200)
  assert.deepEqual(doc('g1')!.seo, { _type: 'seoFields', title: 'G1' })
  assert.deepEqual(doc('drafts.g4')!.seo, { _type: 'seoFields', title: 'G4' })
  assert.deepEqual(doc('s1')!.seo, { _type: 'seoFields', title: 'S1', noIndex: true })
  assert.deepEqual(stored('seoFields').fields.map((f: any) => f.name), ['title', 'noIndex'])

  // As list items of one type, and spread into another (include): the values are the type's own fields there.
  const adr = await rename({ type: 'address', from: 'town', to: 'city', dryRun: true })
  assert.deepEqual(adr.json.sites, [{ type: 'guide', path: 'offices[address].town' }, { type: 'shop', path: 'town' }])
  assert.equal((await rename({ type: 'address', from: 'town', to: 'city' })).status, 200)
  assert.deepEqual(doc('g1')!.offices[0], { _key: 'o', _type: 'address', street: 'Main 1', city: 'Nitra' })
  assert.equal(doc('s1')!.city, 'Trnava')
  assert.equal(doc('s1')!.town, undefined)
  assert.equal(app.content.issues(ctx()).documents.length, 0)
})

test('refused: through a reusable group, unknown or malformed paths, a move to another place', async () => {
  const through = await rename({ type: 'guide', from: 'seo.title', to: 'heading', dryRun: true })
  assert.equal(through.status, 400)
  assert.match(through.json.error.hint, /"type": "seoFields", "from": "<field>"/)
  const items = await rename({ type: 'guide', from: 'offices[].street', to: 'line1', dryRun: true })
  assert.equal(items.status, 400)
  assert.match(items.json.error.hint, /"type": "address"/)
  assert.equal((await rename({ type: 'guide', from: 'hero.nope', to: 'x', dryRun: true })).status, 404)
  assert.equal((await rename({ type: 'guide', from: 'nope.kicker', to: 'x', dryRun: true })).status, 404)
  assert.equal((await rename({ type: 'guide', from: 'steps.title', to: 'x', dryRun: true })).status, 400) // a list needs []
  assert.equal((await rename({ type: 'guide', from: 'hero[].eyebrow', to: 'x', dryRun: true })).status, 400) // not a list
  assert.equal((await rename({ type: 'guide', from: 'title.x', to: 'y', dryRun: true })).status, 400) // a string holds no fields
  assert.equal((await rename({ type: 'guide', from: 'hero.eyebrow', to: 'steps[].eyebrow', dryRun: true })).status, 400)
  assert.equal((await rename({ type: 'guide', from: 'hero.eyebrow', to: 'eyebrow', dryRun: true })).status, 400)
  assert.equal((await rename({ type: 'guide', from: 'hero.eyebrow', to: 'bad name', dryRun: true })).status, 400)
  assert.equal((await rename({ type: 'nope', from: 'a.b', to: 'c', dryRun: true })).status, 404)
})

test('denied: without admin, without schema:write, and while the code owns the schema', async () => {
  const editor = await h.token(['content:read', 'content:write', 'content:publish', 'schema:write'])
  const denied = await rename({ type: 'guide', from: 'hero.eyebrow', to: 'kicker', dryRun: true }, { token: editor })
  assert.equal(denied.status, 403, denied.text)
  const member = await h.member('editor-tb2@sec.test', 'editor')
  assert.equal((await rename({ type: 'guide', from: 'hero.eyebrow', to: 'kicker', dryRun: true }, { cookie: member.cookie, csrf: member.csrf })).status, 403)
  assert.equal((await rename({ type: 'guide', from: 'hero.eyebrow', to: 'kicker', dryRun: true }, { anonymous: true })).status, 401)
  assert.equal(doc('g1')!.hero.eyebrow, 'Hello', 'nothing moved')

  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'code' } })).status, 200)
  const owned = await rename({ type: 'guide', from: 'hero.eyebrow', to: 'kicker', dryRun: true })
  assert.equal(owned.status, 409)
  assert.equal(owned.json.error.code, 'schema_managed_in_code')
  // schema: false moves only the values (the code renames the field): the path is read from the deployed schema.
  const values = await rename({ type: 'guide', from: 'hero.eyebrow', to: 'kicker', schema: false, dryRun: true })
  assert.equal(values.status, 200, values.text)
  assert.equal(values.json.datasets[0].changed, 2)
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
})

test('MCP rename_field: the same paths, a dry run by default, admin only', async () => {
  const adminTok = app.admin.createToken({ projectId: pid, label: 'a', permissions: ['admin'] }).token
  const writeTok = app.admin.createToken({ projectId: pid, label: 'w', permissions: ['content:read', 'schema:write'] }).token
  const acc = (t: typeof adminTok) => resolveAccess({ kind: 'token', token: t }, pid, () => undefined)
  const mcp = async (t: typeof adminTok, name: string, args: unknown = {}) => {
    const r = await handleMcp(app, acc(t), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { toolsets: 'all' }) as any
    return { error: r.json.result?.isError ?? !!r.json.error, data: r.json.result ? JSON.parse(r.json.result.content[0].text) : r.json.error }
  }
  const names = async (t: typeof adminTok) => ((await handleMcp(app, acc(t), { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { toolsets: 'all' })) as any).json.result.tools.map((x: any) => x.name)
  assert.ok(!(await names(writeTok)).includes('rename_field'), 'the tool is hidden without admin')
  assert.equal((await mcp(writeTok, 'rename_field', { type: 'guide', source: 'steps[].title', target: 'heading' })).error, true)
  const dry = await mcp(adminTok, 'rename_field', { type: 'guide', source: 'steps[].title', target: 'heading', dryRun: true })
  assert.equal(dry.error, false, JSON.stringify(dry.data).slice(0, 300))
  assert.equal(dry.data.datasets[0].changed, 1)
  const bad = await mcp(adminTok, 'rename_field', { type: 'guide', source: 'seo.title', target: 'x', dryRun: true })
  assert.equal(bad.error, true)
  assert.match(JSON.stringify(bad.data), /seoFields/)
  // upsert_type: ifVersion refuses a stale write.
  const v = app.schemas.get(pid).version
  const first = await mcp(adminTok, 'upsert_type', { definition: { ...stored('shop'), title: 'Shop (agent A)' }, ifVersion: v })
  assert.equal(first.error, false, JSON.stringify(first.data).slice(0, 300))
  const stale = await mcp(adminTok, 'upsert_type', { definition: { ...stored('shop'), title: 'Shop (agent B)' }, ifVersion: v })
  assert.equal(stale.error, true)
  assert.equal(stale.data.error.code, 'schema_type_changed')
  assert.equal(stored('shop').title, 'Shop (agent A)')
})

test('ifVersion: another type may change in between; a change to the same type is a 409 with who and when', async () => {
  const v = app.schemas.get(pid).version
  const put = (name: string, def: unknown, q = '') => call('PUT', `/v1/projects/${pid}/schema/types/${name}${q}`, { body: def })
  // Someone else changes another type: my write still goes through.
  assert.equal((await put('address', { ...stored('address'), title: 'Postal address' })).status, 200)
  const mine = await put('guide', { ...stored('guide'), description: 'Mine' }, `?ifVersion=${v}`)
  assert.equal(mine.status, 200, mine.text)
  // Someone else changed this type since the version I read: refused, dry runs too.
  for (const q of [`?ifVersion=${v}`, `?ifVersion=${v}&dryRun=true`]) {
    const r = await put('guide', { ...stored('guide'), description: 'Stale' }, q)
    assert.equal(r.status, 409, r.text)
    assert.equal(r.json.error.code, 'schema_type_changed')
    assert.equal(r.json.error.details.type, 'guide')
    assert.equal(r.json.error.details.version, app.schemas.get(pid).version)
    assert.equal(r.json.error.details.changedIn, mine.json.version)
    assert.match(r.json.error.hint, /ifVersion/)
  }
  assert.equal(stored('guide').description, 'Mine')
  // The current version, no version at all, and a new type all save.
  assert.equal((await put('guide', { ...stored('guide'), description: 'Current' }, `?ifVersion=${app.schemas.get(pid).version}`)).status, 200)
  assert.equal((await put('guide', { ...stored('guide'), description: 'Unconditional' })).status, 200)
  assert.equal((await put('fresh', { type: 'document', fields: [{ name: 'title', type: 'string' }] }, `?ifVersion=${v}`)).status, 200)
  assert.equal((await put('guide', stored('guide'), '?ifVersion=abc')).status, 400)
  assert.equal((await put('guide', stored('guide'), '?ifVersion=99999')).status, 409)
  // Without schema:write the answer is 403 before any comparison.
  const reader = await h.token(['content:read'])
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/types/guide?ifVersion=${v}`, { body: stored('guide'), token: reader })).status, 403)
})

test('include: a reusable group\'s fields become the type\'s own fields', async () => {
  assert.deepEqual(includeEntries({ include: ['a', { type: 'b', group: 'g' }, 5, { nope: 1 }] }), [{ type: 'a' }, { type: 'b', group: 'g' }])
  const shop = app.schemas.get(pid).get('shop')!
  assert.deepEqual(shop.fields.map((f) => f.name), ['name', 'seo', 'street', 'city'], 'the expanded type carries the group\'s fields after its own')
  assert.deepEqual(stored('shop').fields.map((f: any) => f.name), ['name', 'seo'], 'the stored type keeps only its own')
  // Values are flat and validated like any field: a wrong type is an error.
  assert.throws(() => app.content.mutate(ctx(), [{ createOrReplace: { _id: 's2', _type: 'shop', name: 'Bad', street: 5 } }] as Mutation[], { dryRun: true }),
    (e: any) => e.code === 'validation_failed' && e.details[0].path === 'street')
  // A tab for the group's fields; the group's own tab and fieldset names do not leak into the type.
  const def = { types: [
    { name: 'meta', type: 'object', fieldsets: [{ name: 'box', title: 'Box' }], fields: [{ name: 'metaTitle', type: 'string', fieldset: 'box' }, { name: 'metaImage', type: 'image' }] },
    { name: 'page', type: 'document', groups: [{ name: 'seo', title: 'SEO' }], include: [{ type: 'meta', group: 'seo' }], fields: [{ name: 'title', type: 'string' }] },
  ] }
  assert.deepEqual(checkSchema(def), [])
  const page = expandSchema(def as never).types[1]
  assert.deepEqual(page.fields.map((f) => [f.name, f.group, f.fieldset]), [['title', undefined, undefined], ['metaTitle', 'seo', undefined], ['metaImage', 'seo', undefined]])
  // A change to the group reaches the including type: the dry run of the group shows the type's new field.
  const dry = await call('PUT', `/v1/projects/${pid}/schema/types/address?dryRun=true`, { body: { ...stored('address'), fields: [...stored('address').fields, { name: 'zip', type: 'string' }] } })
  assert.equal(dry.status, 200, dry.text)
  assert.ok(dry.json.changes.some((c: any) => c.kind === 'field_added' && c.path === 'shop.zip'), JSON.stringify(dry.json.changes))
  // Removing the include reports the values it leaves behind.
  const off = await call('PUT', `/v1/projects/${pid}/schema/types/shop?dryRun=true`, { body: { ...stored('shop'), include: undefined } })
  assert.equal(off.status, 200, off.text)
  const left = off.json.warnings.find((w: any) => w.code === 'fields_removed_with_data')
  assert.equal(left?.counts['shop.street'], 1)
})

test('include: what meta-validation refuses', () => {
  const base = (extra: Record<string, unknown>, group: Record<string, unknown> = {}) => ({ types: [
    { name: 'grp', type: 'object', fields: [{ name: 'title', type: 'string' }, { name: 'parent', type: 'string' }], ...group },
    { name: 'other', type: 'object', fields: [{ name: 'extra', type: 'string' }, { name: 'title', type: 'string' }] },
    { name: 'tags', type: 'document', taxonomy: {} },
    { name: 'doc', type: 'document', fields: [{ name: 'body', type: 'text' }], ...extra },
  ] })
  const messages = (def: unknown) => checkSchema(def).map((i) => `${i.path}: ${i.message}`).join('\n')
  assert.equal(messages(base({ include: ['grp'] })), '')
  assert.match(messages(base({ include: 'grp' })), /include must be an array/)
  assert.match(messages(base({ include: [{ group: 'x' }] })), /include must be an array/)
  assert.match(messages(base({ include: ['nope'] })), /"nope", which is not a reusable group.*Object types: grp, other/)
  assert.match(messages(base({ include: ['tags'] })), /not a reusable group/)
  assert.match(messages(base({ include: ['grp', 'grp'] })), /included twice/)
  assert.match(messages(base({ include: ['grp', 'other'] })), /"other" brings a field named "title", which the included group "grp" brings too/)
  assert.match(messages(base({ include: ['grp'], fields: [{ name: 'title', type: 'string' }] })), /which the type already has/)
  assert.match(messages(base({ include: ['grp'], tree: {} })), /"parent", which the tree option adds/)
  assert.match(messages(base({ include: [{ type: 'grp', group: 'seo' }] })), /Unknown group "seo"/)
  assert.match(messages(base({ include: [{ type: 'grp', fieldset: 'box' }] })), /Unknown fieldset "box"/)
  assert.match(messages(base({ include: [{ type: 'grp', after: 'body' }] })), /Unknown include key "after"/)
  assert.match(messages({ types: [{ name: 'a', type: 'object', fields: [] }, { name: 'b', type: 'object', include: ['a'], fields: [] }] }), /document types only/)
  assert.match(messages({ types: [{ name: 'a', type: 'object', fields: [] }, { name: 'b', type: 'document', taxonomy: {}, include: ['a'] }] }), /taxonomy cannot include/)
})

// Review 0.62: the types that use or include a reusable group point at its fields by name too.
test('a rename in a reusable group is followed by the types that include or use it (preview, orderings, a slug\'s source)', async () => {
  const put = (name: string, def: unknown) => call('PUT', `/v1/projects/${pid}/schema/types/${name}`, { body: def })
  assert.equal((await put('card', { type: 'object', fields: [{ name: 'headline', type: 'string' }, { name: 'teaser', type: 'text' }] })).status, 200)
  const landing = await put('landing', { type: 'document', include: ['card'],
    preview: { select: { title: 'headline', subtitle: 'teaser' } }, orderings: [{ name: 'h', title: 'Headline', by: [{ field: 'headline', direction: 'asc' }] }],
    fields: [{ name: 'slug', type: 'slug', options: { source: 'headline' } }, { name: 'label', type: 'string' }] })
  assert.equal(landing.status, 200, landing.text)
  const story = await put('story', { type: 'document', preview: { select: { title: 'card.headline' } }, orderings: [{ name: 'h', title: 'Headline', by: [{ field: 'card.headline', direction: 'asc' }] }],
    fields: [{ name: 'headline', type: 'string' }, { name: 'slug', type: 'slug', options: { source: 'headline' } }, { name: 'card', type: 'card' }] })
  assert.equal(story.status, 200, story.text)
  await write([{ _id: 'l1', _type: 'landing', headline: 'Landing', teaser: 'T' }, { _id: 'st1', _type: 'story', headline: 'Own', card: { headline: 'Card' } }])

  // A name that an including type already has is refused before anything is written, in the dry run too.
  for (const dryRun of [true, false]) {
    const clash = await rename({ type: 'card', from: 'headline', to: 'label', dryRun })
    assert.equal(clash.status, 422, clash.text)
    assert.equal(clash.json.error.code, 'invalid_schema')
  }
  assert.deepEqual(stored('card').fields.map((f: any) => f.name), ['headline', 'teaser'])

  const r = await rename({ type: 'card', from: 'headline', to: 'heading' })
  assert.equal(r.status, 200, r.text)
  assert.equal(doc('l1')!.heading, 'Landing')
  assert.deepEqual(stored('landing').preview.select, { title: 'heading', subtitle: 'teaser' })
  assert.equal(stored('landing').orderings[0].by[0].field, 'heading')
  assert.equal(stored('landing').fields[0].options.source, 'heading', 'a slug of the including type made from the group\'s field')
  assert.equal(stored('story').preview.select.title, 'card.heading')
  assert.equal(stored('story').orderings[0].by[0].field, 'card.heading')
  // The using type's own field of the same name is another field: nothing of it moves.
  assert.deepEqual(stored('story').fields.map((f: any) => f.name), ['headline', 'slug', 'card'])
  assert.equal(stored('story').fields[1].options.source, 'headline')
  assert.deepEqual([doc('st1')!.headline, doc('st1')!.card.heading], ['Own', 'Card'])
  assert.equal(app.content.issues(ctx()).documents.length, 0)
})

// Review 0.62: a rename never merges two fields. Before, the old field's values were dropped where both were set.
test('refused: a rename onto a field that exists, or onto values that are already there', async () => {
  const put = (name: string, def: unknown) => call('PUT', `/v1/projects/${pid}/schema/types/${name}`, { body: def })
  assert.equal((await put('memo', { type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'summary', type: 'text' }, { name: 'box', type: 'object', fields: [{ name: 'a', type: 'string' }, { name: 'b', type: 'string' }] }] })).status, 200)
  await write([{ _id: 'm1', _type: 'memo', title: 'T', summary: 'S', box: { a: 'A', b: 'B' } }, { _id: 'm2', _type: 'memo', title: 'T2' }])
  const version = app.schemas.get(pid).version
  for (const [from, to] of [['title', 'summary'], ['box.a', 'b']]) for (const dryRun of [true, false]) {
    const r = await rename({ type: 'memo', from, to, dryRun })
    assert.equal(r.status, 409, r.text)
    assert.equal(r.json.error.code, 'conflict')
    assert.ok(r.json.error.hint)
  }
  assert.equal(app.schemas.get(pid).version, version, 'the schema is untouched')
  assert.deepEqual([doc('m1')!.title, doc('m1')!.summary, doc('m1')!.box], ['T', 'S', { a: 'A', b: 'B' }])

  // Values the schema does not describe (a field removed earlier, or schema: false): the documents that hold both are named.
  await app.content.mutate(ctx(), [{ patch: { id: 'm1', set: { stray: 'kept' } } }] as Mutation[])
  for (const body of [{ type: 'memo', from: 'title', to: 'stray', dryRun: true }, { type: 'memo', from: 'title', to: 'stray' }, { type: 'memo', from: 'title', to: 'stray', schema: false }]) {
    const r = await rename(body)
    assert.equal(r.status, 409, r.text)
    assert.deepEqual(r.json.error.details, { dataset: 'production', count: 1, documents: ['m1'] })
  }
  assert.equal(app.schemas.get(pid).version, version)
  assert.deepEqual([doc('m1')!.title, doc('m1')!.stray], ['T', 'kept'])

  // An interrupted rename leaves the old field (without its rules) next to its copy: running it again finishes it.
  const memo = stored('memo')
  assert.equal((await put('memo', { ...memo, fields: [memo.fields[0], { ...memo.fields[0], name: 'heading' }, ...memo.fields.slice(1)] })).status, 200)
  await app.content.mutate(ctx(), [{ patch: { id: 'm2', set: { heading: 'T2' }, unset: ['title'] } }] as Mutation[])
  const again = await rename({ type: 'memo', from: 'title', to: 'heading' })
  assert.equal(again.status, 200, again.text)
  assert.equal(again.json.schemaUpdated, true)
  assert.deepEqual([doc('m1')!.heading, doc('m1')!.title, doc('m2')!.heading], ['T', undefined, 'T2'])
  assert.deepEqual(stored('memo').fields.map((f: any) => f.name), ['heading', 'summary', 'box'])
})

// Review 0.62 (TES-483 × TES-480): the profile type's values live on people's profiles, not in documents.
test('a rename in the profile type moves the values on every profile, and in groups the profile type uses', async () => {
  const put = (name: string, def: unknown) => call('PUT', `/v1/projects/${pid}/schema/types/${name}`, { body: def })
  assert.equal((await put('social', { type: 'object', fields: [{ name: 'handle', type: 'string' }] })).status, 200)
  const t = await put('teamProfile', { type: 'object', profile: true, fields: [{ name: 'desk', type: 'string', audience: 'public' }, { name: 'phone', type: 'string' }, { name: 'social', type: 'social' }] })
  assert.equal(t.status, 200, t.text)
  const a = await h.member('profile-a@sec.test', 'editor'), b = await h.member('profile-b@sec.test', 'editor')
  const store = profiles(app).store
  store.saveProject(pid, a.user.id, { public: true, slug: 'a', fields: { desk: 'D1', phone: 'P1', social: { _type: 'social', handle: '@a' } } }, null)
  store.saveProject(pid, b.user.id, { public: false, slug: null, fields: { phone: 'P2' } }, null)

  const dry = await rename({ type: 'teamProfile', from: 'desk', to: 'room', dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.profiles, 1)
  assert.deepEqual(dry.json.sites, [{ type: 'teamProfile', path: 'desk' }])
  assert.equal(store.project(pid, a.user.id).fields.desk, 'D1', 'a dry run writes nothing')

  const r = await rename({ type: 'teamProfile', from: 'desk', to: 'room' })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.profiles, 1)
  assert.deepEqual(store.project(pid, a.user.id), { ...store.project(pid, a.user.id), public: true, slug: 'a', fields: { room: 'D1', phone: 'P1', social: { _type: 'social', handle: '@a' } } })
  assert.deepEqual(store.project(pid, b.user.id).fields, { phone: 'P2' })
  const field = stored('teamProfile').fields[0]
  assert.deepEqual([field.name, field.audience], ['room', 'public'], 'the audience comes along')

  // A group the profile type uses as a field.
  const g = await rename({ type: 'social', from: 'handle', to: 'account' })
  assert.equal(g.status, 200, g.text)
  assert.deepEqual(g.json.sites, [{ type: 'teamProfile', path: 'social.handle' }])
  assert.deepEqual(store.project(pid, a.user.id).fields.social, { _type: 'social', account: '@a' })

  // Both names hold a value on a profile: refused, nothing moves.
  store.saveProject(pid, b.user.id, { public: false, slug: null, fields: { phone: 'P2', mobile: 'M2' } }, null)
  const clash = await rename({ type: 'teamProfile', from: 'phone', to: 'mobile' })
  assert.equal(clash.status, 409, clash.text)
  assert.equal(clash.json.error.code, 'conflict')
  assert.deepEqual(store.project(pid, a.user.id).fields.phone, 'P1')
  assert.deepEqual(stored('teamProfile').fields.map((f: any) => f.name), ['room', 'phone', 'social'])
})
