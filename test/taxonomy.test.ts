// WS-H taxonomies / code lists: schema expansion, terms fields, validation (cycles, depth, leafOnly), GROQ hierarchy
// helpers, merge, move, CSV import/export, MCP tools. Drives the Hono app in-process like http.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { diffSchemas } from '../src/schema/diff.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { expandSchema } from '../src/taxonomy/expand.ts'
import { parseCsv, toCsv } from '../src/lib/csv.ts'
import { termIndex } from '../src/taxonomy/hierarchy.ts'
import { runQuery, viewFromDocs } from '../src/query/index.ts'
import type { SchemaDefinition } from '../src/schema/types.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-tax-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-tax'
const http = createHttpApp(app)
let cookie = ''
let csrf = ''
let pid = ''
test.after(() => rmSync(dir, { recursive: true, force: true }))

async function call(method: string, path: string, opts: { body?: unknown; token?: string; raw?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, headers: res.headers }
}
const P = () => `/p/${pid}/v1`
const actions = (list: unknown[], extra: Record<string, unknown> = {}) => call('POST', `${P()}/data/actions/production`, { body: { actions: list, ...extra } })
const query = async (q: string, params: Record<string, unknown> = {}, perspective = 'published') =>
  (await call('POST', `${P()}/data/query/production`, { body: { query: q, params, perspective } })).json.result
const doc = async (id: string) => (await call('GET', `${P()}/data/doc/production/${id}`)).json.documents[0]

const SCHEMA: SchemaDefinition = {
  types: [
    { name: 'topic', type: 'document', title: 'Topic', taxonomy: { hierarchical: true, maxDepth: 3 }, fields: [{ name: 'color', type: 'color' }] },
    { name: 'country', type: 'document', title: 'Country', taxonomy: {}, fields: [] },
    { name: 'post', type: 'document', fields: [
      { name: 'title', type: 'string' },
      { name: 'topics', type: 'array', of: [{ type: 'reference', to: [{ type: 'topic' }], options: { allowCreate: true } }], validation: { max: 3 } },
      { name: 'primary', type: 'reference', to: [{ type: 'topic' }], options: { leafOnly: true } },
      { name: 'country', type: 'reference', to: [{ type: 'country' }] },
      { name: 'meta', type: 'object', fields: [{ name: 'region', type: 'reference', to: [{ type: 'country' }] }] },
    ] },
    { name: 'story', type: 'document', fields: [{ name: 'headline', type: 'string' }, { name: 'country', type: 'reference', to: [{ type: 'country' }] }] },
  ],
}

test('setup: project with two locales and a taxonomy schema', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-tax', email: 'owner@tax.dev', password: 'password1234', projectName: 'Tax' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const r = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovenčina' }], defaultLanguage: 'en' } } })
  assert.equal(r.status, 200)
  const put = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(put.status, 200, JSON.stringify(put.json))
})

test('meta-validation reports precise paths for taxonomy mistakes', () => {
  const issues = checkSchema({ types: [
    { name: 'flat', type: 'document', taxonomy: { maxDepth: 2, levels: 1 }, singleton: true, fields: [{ name: 'slug', type: 'string' }] },
    { name: 'doc', type: 'document', fields: [
      { name: 'a', type: 'terms' },
      { name: 'b', type: 'reference', to: [{ type: 'doc' }], options: { leafOnly: true } },
      { name: 'c', type: 'reference', to: [{ type: 'flat' }], options: { leafOnly: true } },
      { name: 'e', type: 'flat' },
      { name: 'f', type: 'reference', to: [{ type: 'flat' }] },
    ] },
    { name: 'old', type: 'taxonomy', fields: [] },
  ] as never })
  const paths = Object.fromEntries(issues.map((i) => [i.path, i.message]))
  assert.match(paths['types[0].taxonomy.maxDepth'], /hierarchical/)
  assert.match(paths['types[0].taxonomy.levels'], /Unknown taxonomy option/)
  assert.match(paths['types[0].singleton'], /singleton/)
  assert.match(paths['types[0].fields[0].name'], /built into every term/)
  assert.match(paths['types[1].fields[0].type'], /Unknown field type "terms"/)
  assert.match(paths['types[1].fields[1].options.leafOnly'], /one taxonomy/)
  assert.match(paths['types[1].fields[2].options.leafOnly'], /flat/)
  assert.match(paths['types[1].fields[3].type'], /"type": "reference"/)
  assert.ok(!paths['types[1].fields[4].to[0].type'], 'references may target taxonomies')
  assert.match(paths['types[2].type'], /"taxonomy": \{ "hierarchical": true \}/, 'the old type kind points at the option')
  assert.deepEqual(checkSchema(SCHEMA), [])
})

test('schema keeps the stored taxonomy and serves the expanded one', async () => {
  const r = await call('GET', `/v1/projects/${pid}/schema`)
  const stored = r.json.schema.types.find((t: any) => t.name === 'topic')
  assert.equal(stored.type, 'document')
  assert.deepEqual(stored.taxonomy, { hierarchical: true, maxDepth: 3 })
  assert.deepEqual(stored.fields, [{ name: 'color', type: 'color' }])
  const topic = r.json.resolved.types.find((t: any) => t.name === 'topic')
  assert.equal(topic.type, 'document')
  assert.deepEqual(topic.taxonomy, { hierarchical: true, maxDepth: 3 })
  assert.deepEqual(topic.fields.map((f: any) => f.name), ['title', 'slug', 'code', 'description', 'parent', 'order', 'mergedInto', 'color'])
  assert.equal(topic.fields[0].localized, true, 'titles are localized with several locales')
  assert.ok(topic.fields.every((f: any) => f.group === undefined), 'without groups the built-in fields have no group')
  const country = r.json.resolved.types.find((t: any) => t.name === 'country')
  assert.ok(!country.fields.some((f: any) => f.name === 'parent'), 'flat taxonomies have no parent')
  const post = r.json.resolved.types.find((t: any) => t.name === 'post')
  const topics = post.fields.find((f: any) => f.name === 'topics')
  assert.equal(topics.type, 'array')
  assert.deepEqual(topics.of[0].to, [{ type: 'topic' }])
  assert.equal(post.fields.find((f: any) => f.name === 'country').type, 'reference')
  assert.equal(post.fields.find((f: any) => f.name === 'meta').fields[0].type, 'reference')
  // Round trip: saving the stored schema again is a no-op.
  const again = await call('POST', `/v1/projects/${pid}/schema/deploy?dryRun=true`, { body: { schema: r.json.schema } })
  assert.deepEqual(again.json.changes, [])
  const ts = await call('GET', `/v1/projects/${pid}/schema/typescript`)
  assert.match(ts.json, /export interface Topic extends DocumentBase \{\n  _type: "topic"\n  title: Localized<string>/)
  assert.match(ts.json, /topics\?: Array<\(Reference<"topic"> & \{ _type: "reference"; _key: string \}\)>/)
})

test('a taxonomy with tabs: the built-in term fields are on the default tab (else the first), its own fields where they say', () => {
  const tax = (groups: object[]) => expandSchema({ types: [{ name: 'category', type: 'document', taxonomy: { hierarchical: true }, groups,
    fields: [{ name: 'seo', type: 'string', group: 'seo' }] }] } as any).types[0]
  const builtIn = ['title', 'slug', 'code', 'description', 'parent'] // order and mergedInto are hidden
  const withDefault = tax([{ name: 'seo', title: 'SEO' }, { name: 'content', title: 'Content', default: true }])
  assert.deepEqual(withDefault.fields.filter((f) => builtIn.includes(f.name)).map((f) => f.group), builtIn.map(() => 'content'))
  assert.equal(withDefault.fields.find((f) => f.name === 'seo')!.group, 'seo')
  const first = tax([{ name: 'main', title: 'Main' }, { name: 'seo', title: 'SEO' }])
  assert.equal(first.fields.find((f) => f.name === 'description')!.group, 'main')
})

test('terms: create a tree, write refs as slugs/codes, dedupe, leafOnly', async () => {
  const r = await actions([
    { actionType: 'sanity.action.document.create', publishedId: 'tech', attributes: { _type: 'topic', title: { en: 'Technology', sk: 'Technológie' }, code: 'TECH' } },
    { actionType: 'sanity.action.document.create', publishedId: 'web', attributes: { _type: 'topic', title: { en: 'Web' }, parent: 'tech' } },
    { actionType: 'sanity.action.document.create', publishedId: 'css', attributes: { _type: 'topic', title: { en: 'CSS' }, parent: 'web' } },
    { actionType: 'sanity.action.document.create', publishedId: 'design', attributes: { _type: 'topic', title: { en: 'Design' } } },
    { actionType: 'sanity.action.document.create', publishedId: 'country-sk', attributes: { _type: 'country', title: { en: 'Slovakia', sk: 'Slovensko' }, code: 'SK' } },
    { actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'One', topics: ['css', 'TECH', { slug: 'design' }, 'css'], country: 'sk', primary: 'css', meta: { region: { code: 'SK' } } } },
  ])
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const pubAll = await actions(['tech', 'web', 'css', 'design', 'country-sk', 'p1'].map((id) => ({ actionType: 'sanity.action.document.publish', publishedId: id })))
  assert.equal(pubAll.status, 200, JSON.stringify(pubAll.json))
  const p1 = await doc('p1')
  assert.deepEqual(p1.topics.map((t: any) => t._ref), ['css', 'tech', 'design'], 'slugs/codes resolved, duplicates dropped')
  assert.ok(p1.topics.every((t: any) => t._type === 'reference' && t._key))
  assert.deepEqual(p1.country, { _type: 'reference', _ref: 'country-sk' })
  assert.equal(p1.meta.region._ref, 'country-sk')
  assert.equal((await doc('web')).slug.current, 'web')
  assert.deepEqual(await query('*[_id == "p1"][0].topics[]->title.en'), ['CSS', 'Technology', 'Design'])
  // leafOnly: "web" has children
  const bad = await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { primary: 'web' } } }], { strict: true })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.details[0].code, 'term_not_leaf')
  assert.equal(bad.json.error.details[0].path, 'primary')
  // max: 3 from the terms field
  const many = await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { topics: ['css', 'tech', 'design', 'web'] } } }], { strict: true })
  assert.equal(many.status, 422)
  assert.equal(many.json.error.details[0].code, 'max')
  await actions([{ actionType: 'sanity.action.document.discard', draftId: 'p1' }]).catch(() => {})
})

test('parent cycles and maxDepth are rejected at the parent path', async () => {
  const self = await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'tech', patch: { set: { parent: 'tech' } } }], { strict: true })
  assert.equal(self.status, 422)
  assert.deepEqual([self.json.error.details[0].path, self.json.error.details[0].code], ['parent', 'term_cycle'])
  const cycle = await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'tech', patch: { set: { parent: 'css' } } }], { strict: true })
  assert.equal(cycle.status, 422)
  assert.equal(cycle.json.error.details[0].path, 'parent')
  assert.equal(cycle.json.error.details[0].keyedPath, 'parent')
  assert.match(cycle.json.error.details[0].message, /tech → web → css/)
  // Drafts may be saved (non-strict) but never published with a cycle.
  const draft = await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'tech', patch: { set: { parent: 'css' } } }])
  assert.equal(draft.json.validation[0].errors[0].code, 'term_cycle')
  const pub = await actions([{ actionType: 'sanity.action.document.publish', publishedId: 'tech' }])
  assert.equal(pub.status, 422)
  await actions([{ actionType: 'sanity.action.document.discard', draftId: 'tech' }])
  // maxDepth 3: tech > web > css; putting css's subtree one level deeper fails, and so does moving "web" under "design/…"
  await actions([{ actionType: 'sanity.action.document.create', publishedId: 'ux', attributes: { _type: 'topic', title: { en: 'UX' }, parent: 'design' } }, { actionType: 'sanity.action.document.publish', publishedId: 'ux' }])
  const deep = await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'web', patch: { set: { parent: 'ux' } } }], { strict: true })
  assert.equal(deep.status, 422)
  assert.equal(deep.json.error.details[0].code, 'max_depth')
  assert.equal(deep.json.error.details[0].path, 'parent')
})

test('GROQ: separe::descendants / ancestors / path', async () => {
  assert.deepEqual((await query('separe::descendants("tech")')).sort(), ['css', 'tech', 'web'])
  assert.deepEqual(await query('separe::descendants("nope")'), [])
  assert.deepEqual(await query('*[_type == "post" && count(topics[@._ref in separe::descendants($t)]) > 0]._id', { t: 'web' }), ['p1'])
  assert.deepEqual(await query('*[_type == "post" && count(topics[@._ref in separe::descendants($t)]) > 0]._id', { t: 'ux' }), [])
  assert.deepEqual(await query('separe::ancestors("css"){_id, "slug": slug.current}'), [{ _id: 'tech', slug: 'technology' }, { _id: 'web', slug: 'web' }])
  assert.equal(await query('separe::path("css", "sk")'), 'Technológie / Web / CSS')
  assert.equal(await query('*[_id == "p1"][0]{"p": separe::path(primary, "en", " › ")}.p'), 'Technology › Web › CSS')
  assert.equal(await query('separe::path(*[_id == "web"][0])'), 'Technology / Web')
})

test('hierarchy index is memoized per dataset view and invalidated by writes', async () => {
  const ds = app.dataset(app.project(pid), 'production')
  const v1 = app.content.view(ds, 'published')
  assert.equal(termIndex(v1, 'topic'), termIndex(v1, 'topic'))
  const d1 = runQuery('separe::descendants("tech")', v1)
  assert.equal(runQuery('separe::descendants("tech")', v1), d1, 'same array from the memo')
  await actions([{ actionType: 'sanity.action.document.create', publishedId: 'js', attributes: { _type: 'topic', title: { en: 'JavaScript' }, parent: 'web' } }, { actionType: 'sanity.action.document.publish', publishedId: 'js' }])
  const v2 = app.content.view(ds, 'published')
  assert.notEqual(v1, v2)
  assert.ok((runQuery('separe::descendants("tech")', v2) as string[]).includes('js'))
  // Pure view: big flat chain stays fast and cycle-safe.
  const docs = Array.from({ length: 2000 }, (_, i) => ({ _id: `t${i}`, _type: 'x', ...(i ? { parent: { _ref: `t${i - 1}` } } : {}) }))
  docs[0] = { ...docs[0], parent: { _ref: 't1999' } } as any // cycle
  const v = viewFromDocs(docs as any)
  const t0 = performance.now()
  for (let i = 0; i < 200; i++) runQuery('separe::descendants("t0")', v)
  assert.ok(performance.now() - t0 < 500)
  assert.equal((runQuery('separe::descendants("t0")', v) as string[]).length, 2000)
  assert.equal((runQuery('separe::ancestors("t5")', v) as unknown[]).length, 1999)
})

test('tree endpoint: depth-first order, status and usage counts', async () => {
  const r = await call('GET', `${P()}/taxonomies/production/topic`)
  assert.equal(r.status, 200)
  const ids = r.json.terms.map((t: any) => t.id)
  assert.deepEqual(ids, ['design', 'ux', 'tech', 'web', 'css', 'js'])
  const css = r.json.terms.find((t: any) => t.id === 'css')
  assert.deepEqual([css.depth, css.path, css.usage, css.status], [2, ['tech', 'web'], 1, 'published'])
  assert.equal(r.json.terms.find((t: any) => t.id === 'web').usage, 0, 'child terms are structure, not usage')
  const u = await call('GET', `${P()}/taxonomies/production/topic/usage/css`)
  assert.deepEqual(u.json.documents.map((d: any) => d.id), ['p1'])
  // A document is named by its type's title field.
  const country = (await call('GET', `${P()}/taxonomies/production/country`)).json.terms[0].id
  await actions([{ actionType: 'sanity.action.document.create', publishedId: 's1', attributes: { _type: 'story', headline: 'Harbour opens', country } }])
  assert.deepEqual((await call('GET', `${P()}/taxonomies/production/country/usage/${country}`)).json.documents.filter((d: any) => d.type === 'story').map((d: any) => d.title), ['Harbour opens'])
  await actions([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.s1' }])
  const list = await call('GET', `${P()}/taxonomies/production`)
  assert.deepEqual(list.json.taxonomies.map((t: any) => [t.name, t.terms]), [['topic', 6], ['country', 1]])
  const nf = await call('GET', `${P()}/taxonomies/production/post`)
  assert.equal(nf.status, 422)
})

test('tree endpoint: one level (parent), search (q, ids) and fullUpTo for large taxonomies (Studio lazy loading)', async () => {
  const T = `${P()}/taxonomies/production/topic`
  const ids = (r: { json: { terms: { id: string }[] } }) => r.json.terms.map((t) => t.id)
  const roots = await call('GET', `${T}?parent=`)
  assert.equal(roots.status, 200, JSON.stringify(roots.json))
  assert.deepEqual([ids(roots), roots.json.partial, roots.json.count], [['design', 'tech'], true, 6])
  assert.equal(roots.json.terms.find((t: any) => t.id === 'tech').children, 1, 'children counts tell the Studio which terms can open')
  const web = await call('GET', `${T}?parent=web`)
  assert.deepEqual(ids(web), ['css', 'js'])
  assert.deepEqual(web.json.terms[0].path, ['tech', 'web'])
  assert.equal(web.json.terms[0].depth, 2)
  assert.deepEqual(ids(await call('GET', `${T}?parent=nope`)), [])
  // fullUpTo: small taxonomies come back whole (partial false), large ones as the requested level.
  const whole = await call('GET', `${T}?parent=&fullUpTo=10`)
  assert.deepEqual([whole.json.partial, ids(whole)], [false, ['design', 'ux', 'tech', 'web', 'css', 'js']])
  const big = (await call('GET', `${T}?fullUpTo=5`)).json
  assert.deepEqual([big.partial, big.parent, big.terms.map((t: any) => t.id)], [true, null, ['design', 'tech']], 'fullUpTo alone: the roots of a larger taxonomy')
  assert.equal((await call('GET', `${T}?fullUpTo=10`)).json.partial, false)
  // q searches every language, codes and slugs; hits carry match, their ancestors come along in tree order.
  const sk = await call('GET', `${T}?q=technol%C3%B3gie`)
  assert.deepEqual(ids(sk), ['tech'])
  const css = await call('GET', `${T}?q=css`)
  assert.deepEqual(ids(css), ['tech', 'web', 'css'])
  assert.deepEqual(css.json.terms.map((t: any) => !!t.match), [false, false, true])
  const capped = await call('GET', `${T}?q=e&limit=1`)
  assert.equal(capped.json.truncated, true)
  assert.equal(capped.json.terms.filter((t: any) => t.match).length, 1)
  const byId = await call('GET', `${T}?ids=css,design,ghost`)
  assert.deepEqual(ids(byId), ['design', 'tech', 'web', 'css'])
  // Bad parameters and denials.
  assert.equal((await call('GET', `${T}?limit=x`)).status, 400)
  assert.equal((await call('GET', `${T}?fullUpTo=-1`)).status, 400)
  assert.equal((await call('GET', `${T}?q=${'x'.repeat(201)}`)).status, 400)
  const saved = cookie
  cookie = ''
  try {
    assert.equal((await call('GET', `${T}?parent=`)).status, 401, 'anonymous: no drafts tree')
    const pub = await call('GET', `${T}?parent=&perspective=published`)
    assert.equal(pub.status, 200, 'published trees of public datasets stay public')
    assert.ok(pub.json.terms.every((t: any) => t.status === undefined), 'no draft status for anonymous readers')
  } finally { cookie = saved }
})

test('move: reorder siblings and re-parent; cycles rejected', async () => {
  const before = await call('POST', `${P()}/taxonomies/production/topic/move`, { body: { id: 'tech', before: 'design' } })
  assert.equal(before.status, 200, JSON.stringify(before.json))
  assert.deepEqual(before.json.order, ['tech', 'design'])
  assert.equal((await doc('tech')).order, 10)
  const re = await call('POST', `${P()}/taxonomies/production/topic/move`, { body: { id: 'js', parent: 'tech', index: 0 } })
  assert.equal(re.status, 200, JSON.stringify(re.json))
  assert.equal((await doc('js')).parent._ref, 'tech')
  const top = (await call('GET', `${P()}/taxonomies/production/topic`)).json.terms.map((t: any) => t.id)
  assert.deepEqual(top, ['tech', 'js', 'web', 'css', 'design', 'ux'])
  const loop = await call('POST', `${P()}/taxonomies/production/topic/move`, { body: { id: 'tech', parent: 'css' } })
  assert.equal(loop.status, 422)
  assert.equal(loop.json.error.code, 'term_cycle')
  const root = await call('POST', `${P()}/taxonomies/production/topic/move`, { body: { id: 'js', parent: null } })
  assert.equal(root.status, 200)
  assert.equal((await doc('js')).parent, undefined)
  // TES-531: a position that does not fit is refused, not silently placed last.
  const notSibling = await call('POST', `${P()}/taxonomies/production/topic/move`, { body: { id: 'js', before: 'css' } })
  assert.equal(notSibling.status, 400, JSON.stringify(notSibling.json))
  assert.ok(notSibling.json.error.hint)
  const badIndex = await call('POST', `${P()}/taxonomies/production/topic/move`, { body: { id: 'js', index: '1' } })
  assert.equal(badIndex.status, 400)
})

test('merge: atomic reference rewrite across published + drafts, children re-parented, dryRun', async () => {
  // A second post references both, with a pending draft that references "web".
  await actions([
    { actionType: 'sanity.action.document.create', publishedId: 'p2', attributes: { _type: 'post', title: 'Two', topics: ['web', 'css'] } }, { actionType: 'sanity.action.document.publish', publishedId: 'p2' },
  ])
  await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'p2', patch: { set: { title: 'Two (draft)', topics: ['web', 'design'] } } }])
  const blocked = await actions([{ actionType: 'sanity.action.document.delete', publishedId: 'css' }])
  assert.equal(blocked.status, 409, 'deleting a term in use is blocked')
  const dry = await call('POST', `${P()}/taxonomies/production/topic/merge`, { body: { source: 'web', target: 'tech', dryRun: true } })
  assert.equal(dry.status, 200, JSON.stringify(dry.json))
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual(dry.json.summary, { documents: 1, published: 1, drafts: 1, childTerms: 1, references: 3 })
  assert.ok(await doc('web'), 'dry run changes nothing')
  const m = await call('POST', `${P()}/taxonomies/production/topic/merge`, { body: { source: 'web', target: 'tech' } })
  assert.equal(m.status, 200, JSON.stringify(m.json))
  assert.deepEqual(m.json.deleted.sort(), ['web'])
  assert.equal(await doc('web'), undefined)
  assert.deepEqual((await doc('p2')).topics.map((t: any) => t._ref), ['tech', 'css'])
  assert.deepEqual((await doc('drafts.p2')).topics.map((t: any) => t._ref), ['tech', 'design'])
  assert.equal((await doc('css')).parent._ref, 'tech', 'children move to the target')
  // One transaction: every rewritten document carries the same _rev.
  const revs = new Set([(await doc('p2'))._rev, (await doc('drafts.p2'))._rev, (await doc('css'))._rev])
  assert.equal(revs.size, 1)
  assert.equal(m.json.transactionId, [...revs][0])
})

test('merge: redirect mode keeps an alias; target inside the source subtree is lifted', async () => {
  // tech > css ; merge tech into its own child css
  const m = await call('POST', `${P()}/taxonomies/production/topic/merge`, { body: { source: 'tech', target: 'css', mode: 'redirect' } })
  assert.equal(m.status, 200, JSON.stringify(m.json))
  const tech = await doc('tech')
  assert.deepEqual(tech.mergedInto, { _type: 'reference', _ref: 'css', _weak: true })
  assert.equal((await doc('css')).parent, undefined, 'lifted to the source\'s place (top level)')
  assert.deepEqual((await doc('p1')).topics.map((t: any) => t._ref), ['css', 'design'], 'duplicate collapsed')
  // Writes using the old code/slug now land on the target.
  const w = await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { topics: ['TECH'] } } }])
  assert.equal(w.status, 200)
  assert.deepEqual((await doc('drafts.p1')).topics.map((t: any) => t._ref), ['css'])
  await actions([{ actionType: 'sanity.action.document.discard', draftId: 'p1' }])
  const bad = await call('POST', `${P()}/taxonomies/production/topic/merge`, { body: { source: 'design', target: 'tech' } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'merge_into_alias')
})

test('CSV import: preview with row errors, then commit; export round-trips', async () => {
  const csv = 'code;title.en;title.sk;parent;order\n' +
    'EU;Europe;Európa;;1\n' +
    'SK;Slovakia;Slovensko;EU;2\n' +
    'CZ;Czechia;Česko;EU;3\n' +
    'XX;;;;\n' +
    'CZ;Again;;;\n' +
    'AT;Austria;Rakúsko;NOPE;\n'
  // country is flat: parent columns are errors, which also exercises the report.
  const flat = await call('POST', `${P()}/taxonomies/production/country/import`, { body: { csv, dryRun: true } })
  assert.equal(flat.status, 200)
  assert.ok(flat.json.errors.some((e: any) => e.row === 3 && e.column === 'parent' && /flat/.test(e.message)))
  // Same file into the hierarchical topic taxonomy (create a fresh one to keep things readable).
  const schema = (await call('GET', `/v1/projects/${pid}/schema`)).json.schema
  schema.types.push({ name: 'region', type: 'document', taxonomy: { hierarchical: true }, fields: [] })
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  const pre = await call('POST', `${P()}/taxonomies/production/region/import`, { body: { csv, dryRun: true } })
  assert.equal(pre.status, 200, JSON.stringify(pre.json))
  const errs = pre.json.errors.map((e: any) => `${e.row}:${e.column}`)
  assert.deepEqual(errs.sort(), ['5:title', '6:code', '7:parent'].sort())
  assert.equal(pre.json.dryRun, true)
  assert.equal(pre.json.rows.find((r: any) => r.row === 3).action, 'create')
  assert.equal(pre.json.rows.find((r: any) => r.row === 3).parent, 'region-eu')
  assert.deepEqual((await query('*[_type == "region"]._id')), [], 'nothing written while there are errors')
  // Commit the valid rows only.
  const ok = await call('POST', `${P()}/taxonomies/production/region/import`, { body: { csv, skipErrors: true } })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.equal(ok.json.created, 3)
  assert.ok(ok.json.transactionId)
  assert.deepEqual(await query('separe::descendants("region-eu")'), ['region-eu', 'region-sk', 'region-cz'])
  assert.equal(await query('separe::path("region-sk", "sk")'), 'Európa / Slovensko')
  assert.equal((await doc('region-sk')).slug.current, 'slovakia')
  // Re-import: unchanged, then an update by code.
  const valid = csv.split('\n').slice(0, 4).join('\n')
  assert.equal((await call('POST', `${P()}/taxonomies/production/region/import`, { body: { csv: valid } })).json.unchanged, 3)
  const upd = await call('POST', `${P()}/taxonomies/production/region/import`, { body: { rows: [{ code: 'SK', title: { en: 'Slovak Republic', sk: 'Slovenská republika' } }] } })
  assert.equal(upd.json.updated, 1)
  assert.equal((await doc('region-sk')).title.en, 'Slovak Republic')
  // Export (CSV with a BOM and per-locale columns), then import it back unchanged.
  const ex = await call('GET', `${P()}/taxonomies/production/region/export?format=csv`)
  assert.match(ex.headers.get('content-type') ?? '', /text\/csv/)
  assert.match(ex.headers.get('content-disposition') ?? '', /region\.csv/)
  const rows = parseCsv(ex.json)
  assert.deepEqual(rows[0], ['code', 'slug', 'title.en', 'title.sk', 'parent', 'description.en', 'description.sk', 'order'])
  assert.deepEqual(rows[2].slice(0, 5), ['SK', 'slovakia', 'Slovak Republic', 'Slovenská republika', 'EU'])
  const back = await call('POST', `${P()}/taxonomies/production/region/import`, { raw: ex.json, headers: { 'content-type': 'text/csv' } })
  assert.equal(back.status, 200, JSON.stringify(back.json))
  assert.equal(back.json.unchanged, 3)
  const js = await call('GET', `${P()}/taxonomies/production/region/export?format=json`)
  assert.equal(JSON.parse(js.json === undefined ? '[]' : JSON.stringify(js.json))[1].parent, 'EU')
})

test('CSV helpers: quotes, escaped quotes, CRLF, BOM, delimiter detection', () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n"x, y","he said ""hi"""\r\n'), [['a', 'b'], ['x, y', 'he said "hi"']])
  assert.deepEqual(parseCsv('a;b\n1;"2;3"\n'), [['a', 'b'], ['1', '2;3']])
  assert.deepEqual(parseCsv('a\tb\nx\ty'), [['a', 'b'], ['x', 'y']])
  assert.deepEqual(parseCsv('a,b\n"line\nbreak",2'), [['a', 'b'], ['line\nbreak', '2']])
  assert.equal(toCsv(['a', 'b'], [{ a: 'x,y', b: 'q"' }]), 'a,b\r\n"x,y","q"""\r\n')
})

test('diff: taxonomy changes are classified', () => {
  const ref = (o: Record<string, unknown> = {}) => ({ name: 'x', type: 'reference', to: [{ type: 't' }], ...o })
  const base: SchemaDefinition = { types: [{ name: 't', type: 'document', taxonomy: { hierarchical: true, maxDepth: 4 }, fields: [] }, { name: 'p', type: 'document', fields: [ref()] }] }
  const next: SchemaDefinition = { types: [{ name: 't', type: 'document', taxonomy: { hierarchical: true, maxDepth: 2 }, fields: [] }, { name: 'p', type: 'document', fields: [ref({ options: { leafOnly: true } })] }] }
  const kinds = diffSchemas(base, next).map((c) => `${c.kind}:${c.breaking}`)
  assert.ok(kinds.includes('max_depth_tightened:true'))
  assert.ok(kinds.includes('leaf_only_enabled:true'))
  const multi = diffSchemas(base, { types: [base.types[0], { name: 'p', type: 'document', fields: [{ name: 'x', type: 'array', of: [{ type: 'reference', to: [{ type: 't' }] }] }] }] })
  assert.ok(multi.some((c) => c.kind === 'field_type_changed' && c.breaking), 'single → multiple changes the stored shape')
  const toDoc = diffSchemas({ types: [{ name: 'c', type: 'document', fields: [{ name: 'title', type: 'string' }] }] }, { types: [{ name: 'c', type: 'document', taxonomy: {}, fields: [] }] })
  assert.ok(toDoc.some((c) => c.kind === 'taxonomy_enabled'))
  assert.ok(toDoc.some((c) => c.kind === 'field_required_added' && c.path === 'c.slug' && c.breaking))
  // Migration path: a document type turned taxonomy keeps the references to it as they are.
  const before: SchemaDefinition = { types: [
    { name: 'category', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } }] },
    { name: 'post', type: 'document', fields: [{ name: 'cats', type: 'array', of: [{ type: 'reference', to: [{ type: 'category' }] }] }, { name: 'main', type: 'reference', to: [{ type: 'category' }] }] },
  ] }
  const after: SchemaDefinition = { types: [
    { name: 'category', type: 'document', taxonomy: {}, fields: [] },
    { name: 'post', type: 'document', fields: [{ name: 'cats', type: 'array', of: [{ type: 'reference', to: [{ type: 'category' }] }] }, { name: 'main', type: 'reference', to: [{ type: 'category' }] }] },
  ] }
  const mig = diffSchemas(before, after)
  assert.ok(!mig.some((c) => c.path.startsWith('post.') && c.breaking), JSON.stringify(mig))
  assert.ok(!mig.some((c) => c.kind === 'field_type_changed'))
  // Expansion does not mutate its input and SchemaIndex exposes both shapes.
  const copy = JSON.parse(JSON.stringify(base))
  expandSchema(base)
  assert.deepEqual(base, copy)
  const idx = new SchemaIndex(base)
  assert.deepEqual(idx.def.types[0].fields, [], 'stored as written: no built-in fields')
  assert.equal(idx.get('t')?.type, 'document')
  assert.deepEqual(idx.taxonomies().map((t) => t.name), ['t'])
})

test('MCP: list_terms, upsert_terms, merge_terms, move_page for terms and the digest', async () => {
  const tok = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'agent', permissions: ['content:read', 'content:write', 'content:publish'] } })
  assert.equal(tok.status, 201, JSON.stringify(tok.json))
  const token = tok.json.secret
  const mcp = async (name: string, args: Record<string, unknown>) => {
    const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
    return { isError: r.json.result.isError, data: JSON.parse(r.json.result.content[0].text) }
  }
  const list = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const tools = list.json.result.tools.map((t: any) => t.name)
  for (const n of ['list_terms', 'upsert_terms', 'merge_terms', 'move_page']) assert.ok(tools.includes(n), n)
  assert.ok(!tools.includes('move_term'), '0.121: terms move with move_page')
  const init = (await call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } } })).json.result.instructions
  assert.match(init, /topic \(taxonomy\) \d+/) // 0.121 (SIZE-1): the short model; get_schema the fields
  const compact = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_schema', arguments: {} } } })).json.result.content[0].text
  assert.match(compact, /topic "Topic" \(hierarchical taxonomy ≤3 levels\) \[\d+ terms\]/)
  assert.match(compact, /topics:term→topic\[\]/)

  const up = await mcp('upsert_terms', { taxonomy: 'country', terms: [{ code: 'CZ', title: { en: 'Czechia', sk: 'Česko' } }, { code: 'SK', title: { en: 'Slovakia' } }] })
  assert.equal(up.isError, false, JSON.stringify(up.data))
  assert.deepEqual([up.data.created, up.data.updated, up.data.unchanged], [1, 0, 1])
  const tree = await mcp('list_terms', { taxonomy: 'region' })
  assert.equal(tree.data.terms[0].code, 'EU')
  assert.deepEqual(tree.data.terms[0].children.map((c: any) => c.code), ['SK', 'CZ'])
  const level = await mcp('list_terms', { taxonomy: 'region', parent: '' })
  assert.deepEqual([level.data.partial, level.data.terms.map((t: any) => t.code), level.data.terms[0].children], [true, ['EU'], 2])
  const found = await mcp('list_terms', { taxonomy: 'region', q: 'cz' })
  assert.deepEqual(found.data.terms.map((t: any) => [t.code, !!t.match]), [['EU', false], ['CZ', true]])
  const mv = await mcp('move_page', { id: 'region-cz', before: 'region-sk' })
  assert.equal(mv.isError, false, JSON.stringify(mv.data))
  assert.deepEqual(mv.data.order, ['region-cz', 'region-sk'])
  // A flat taxonomy has no parents; the refusal comes from the taxonomy (not "not a tree type").
  const flat = await mcp('move_page', { id: 'country-cz', parent: 'country-sk' })
  assert.equal(flat.data.error.code, 'not_hierarchical', JSON.stringify(flat.data))
  await actions([{ actionType: 'sanity.action.document.create', publishedId: 'p3', attributes: { _type: 'post', title: 'Three', country: 'CZ' } }, { actionType: 'sanity.action.document.publish', publishedId: 'p3' }])
  const mg = await mcp('merge_terms', { source: 'country-cz', target: 'country-sk', dryRun: true })
  assert.equal(mg.isError, false, JSON.stringify(mg.data))
  assert.equal(mg.data.summary.documents, 1)
  assert.ok(await doc('country-cz'))
})
