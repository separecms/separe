// TES-669: an upsert matches a document exactly where the unique rule would call it a duplicate: the same language
// (`_lang`), a shared site (`_sites`), a page and never a template, and the value as the write stores it (no trimming
// of its own). Over HTTP and the MCP tool `upsert_documents`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const slug = (current: string) => ({ _type: 'slug', current })
const upsert = (b: Record<string, unknown>) => h.call('POST', `${P}/data/upsert/production`, { body: b })
const query = async (q: string) => {
  const r = await h.call('POST', `${P}/data/query/production`, { body: { query: q, perspective: 'drafts' } })
  assert.equal(r.status, 200, r.text)
  return r.json.result
}
const raw = () => h.app.store.load(h.app.dataset(h.app.project(h.pid), 'production'))
const current = (id: string) => raw().get(`drafts.${id}`) ?? raw().get(id)

const TYPES = [
  { name: 'article', type: 'document', i18n: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
  { name: 'promo', type: 'document', siteScoped: true, fields: [{ name: 'title', type: 'string' }, { name: 'code', type: 'string', validation: { unique: true } }] },
  { name: 'guide', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
  { name: 'item', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'code', type: 'string', validation: { unique: true } },
    { name: 'email', type: 'email', validation: { unique: true } }, { name: 'sku', type: 'number', validation: { unique: true } }] },
]

test('setup: languages, sites, schema and documents', async () => {
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'de', title: 'Deutsch' }], defaultLanguage: 'en' } } })).status, 200)
  const s = await h.call('PUT', `/v1/projects/${h.pid}/sites`, { body: { sites: [{ id: 'main', name: 'Main', url: 'https://example.com' }, { id: 'blog', name: 'Blog', url: 'https://blog.example.com' }] } })
  assert.equal(s.status, 200, s.text)
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: TYPES } } })
  assert.equal(d.status, 200, d.text)
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
    { createOrReplace: { _id: 'a-en', _type: 'article', _lang: 'en', title: 'Hello', slug: slug('hello') } },
    { createOrReplace: { _id: 'p-main', _type: 'promo', _sites: ['main'], title: 'Main sale', code: 'SALE' } },
    { createOrReplace: { _id: 'g1', _type: 'guide', title: 'Intro', slug: slug('intro') } },
    { createOrReplace: { _id: 'i1', _type: 'item', title: 'One', code: 'A1', email: 'one@x.test', sku: 5 } },
  ] } })
  assert.equal(m.status, 200, m.text)
})

test('language: the same slug in another language is another document; the match stays in its language', async () => {
  const de = await upsert({ type: 'article', matchBy: 'slug', documents: [{ slug: 'hello', _lang: 'de', title: 'Hallo' }] })
  assert.equal(de.status, 200, de.text)
  assert.deepEqual([de.json.created, de.json.updated], [1, 0], 'created next to the English document')
  const deId = de.json.rows[0].id as string
  assert.notEqual(deId, 'a-en')
  assert.equal(current(deId)!._lang, 'de')
  assert.equal(current('a-en')!.title, 'Hello', 'the English document is untouched')
  // Without _lang the input is in the default language: the English document.
  const en = await upsert({ type: 'article', matchBy: 'slug', documents: [{ slug: 'hello', title: 'Hello again' }] })
  assert.deepEqual([en.json.rows[0].action, en.json.rows[0].id], ['update', 'a-en'], en.text)
  assert.equal(current('a-en')!.title, 'Hello again')
  // The German one is found by its language.
  const de2 = await upsert({ type: 'article', matchBy: 'slug', documents: [{ slug: 'hello', _lang: 'de', title: 'Hallo wieder' }] })
  assert.deepEqual([de2.json.rows[0].action, de2.json.rows[0].id], ['update', deId], de2.text)
  assert.equal(current(deId)!.title, 'Hallo wieder')
  assert.equal(current(deId)!._lang, 'de')
  assert.equal(await query('count(*[_type == "article"])'), 2)
  // One batch: the same slug once per language; twice in one language is a duplicate.
  const batch = await upsert({ type: 'article', matchBy: 'slug', dryRun: true, documents: [{ slug: 'news', title: 'News' }, { slug: 'news', _lang: 'de', title: 'Neues' }, { slug: 'news', _lang: 'en', title: 'News 2' }] })
  assert.deepEqual(batch.json.rows.map((r: any) => r.action), ['create', 'create', 'error'], batch.text)
  assert.equal(batch.json.rows[2].errors[0].code, 'upsert_duplicate_in_batch')
  assert.match(batch.json.rows[2].errors[0].hint, /once per _lang/)
  // An unknown language is the validation's error, not a match.
  const bad = await upsert({ type: 'article', matchBy: 'slug', dryRun: true, documents: [{ slug: 'hello', _lang: 'xx', title: 'X' }] })
  assert.equal(bad.json.rows[0].action, 'error', bad.text)
  assert.equal(bad.json.rows[0].errors[0].code, 'unknown_locale')
})

test('sites: the same code on another site is another document; without _sites two sites make it ambiguous', async () => {
  const blog = await upsert({ type: 'promo', matchBy: 'code', documents: [{ code: 'SALE', _sites: ['blog'], title: 'Blog sale' }] })
  assert.equal(blog.status, 200, blog.text)
  assert.deepEqual([blog.json.created, blog.json.updated], [1, 0])
  const blogId = blog.json.rows[0].id as string
  assert.deepEqual(current(blogId)!._sites, ['blog'])
  assert.equal(current('p-main')!.title, 'Main sale', 'the other site\'s document is untouched')
  const main = await upsert({ type: 'promo', matchBy: 'code', documents: [{ code: 'SALE', _sites: ['main'], title: 'Main sale 2' }] })
  assert.deepEqual([main.json.rows[0].action, main.json.rows[0].id], ['update', 'p-main'], main.text)
  assert.equal(current('p-main')!.title, 'Main sale 2')
  assert.deepEqual(current('p-main')!._sites, ['main'], 'an update keeps the document\'s sites')
  // No _sites: a document of every site, which both stored ones would clash with.
  const all = await upsert({ type: 'promo', matchBy: 'code', dryRun: true, documents: [{ code: 'SALE', title: 'Everywhere' }] })
  assert.equal(all.json.rows[0].errors[0].code, 'upsert_ambiguous', all.text)
  assert.match(all.json.rows[0].errors[0].hint, /_sites/)
})

test('templates: an upsert never matches a template', async () => {
  const T = `/v1/projects/${h.pid}/datasets/production/templates`
  const t = await h.call('POST', T, { body: { from: 'g1', id: 'tpl-guide', title: 'Guide template' } })
  assert.equal(t.status, 201, t.text)
  assert.equal((current('tpl-guide')!.slug as { current: string }).current, 'intro', 'the template carries the page\'s slug')
  // The page is the one match (a template with the same slug is not a second one).
  const page = await upsert({ type: 'guide', matchBy: 'slug', documents: [{ slug: 'intro', title: 'Intro 2' }] })
  assert.deepEqual([page.json.rows?.[0].action, page.json.rows?.[0].id], ['update', 'g1'], page.text)
  // A slug only a template has: the input is a new page, and the template stays as it is.
  const e = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'tpl-guide', patch: { set: { slug: slug('only-template') } } }] } })
  assert.equal(e.status, 200, e.text)
  const fresh = await upsert({ type: 'guide', matchBy: 'slug', documents: [{ slug: 'only-template', title: 'A page' }] })
  assert.equal(fresh.status, 200, fresh.text)
  assert.deepEqual([fresh.json.created, fresh.json.updated], [1, 0])
  assert.notEqual(fresh.json.rows[0].id, 'tpl-guide')
  assert.equal(current('tpl-guide')!.title, 'Guide template')
  assert.equal(current(fresh.json.rows[0].id)!._template, undefined)
})

test('values compare as the write stores them: no trimming beyond the field type\'s own', async () => {
  // A string is stored as given, so " A1 " is another value than "A1" (as the unique rule sees it).
  const spaced = await upsert({ type: 'item', matchBy: 'code', dryRun: true, documents: [{ code: ' A1 ', title: 'Spaced' }] })
  assert.deepEqual([spaced.json.rows[0].action, spaced.json.rows[0].key], ['create', ' A1 '], spaced.text)
  const exact = await upsert({ type: 'item', matchBy: 'code', dryRun: true, documents: [{ code: 'A1', title: 'Exact' }] })
  assert.deepEqual([exact.json.rows[0].action, exact.json.rows[0].id], ['update', 'i1'])
  // An email loses its surrounding spaces on every write, a number field takes "5": the match sees the stored value.
  const email = await upsert({ type: 'item', matchBy: 'email', dryRun: true, documents: [{ email: '  one@x.test ', title: 'E' }] })
  assert.deepEqual([email.json.rows[0].action, email.json.rows[0].id, email.json.rows[0].key], ['update', 'i1', 'one@x.test'], email.text)
  const sku = await upsert({ type: 'item', matchBy: 'sku', dryRun: true, documents: [{ sku: '5', title: 'N' }] })
  assert.deepEqual([sku.json.rows[0].action, sku.json.rows[0].id, sku.json.rows[0].key], ['update', 'i1', 5], sku.text)
  const blank = await upsert({ type: 'item', matchBy: 'code', dryRun: true, documents: [{ code: '   ', title: 'Blank' }] })
  assert.equal(blank.json.rows[0].errors[0].code, 'upsert_value_missing')
})

test('MCP upsert_documents: the same scope', async () => {
  const writer = await h.token(['content:read', 'content:write'])
  const mcp = async (args: Record<string, unknown>) => {
    const r = (await h.call('POST', '/mcp?toolsets=all', { token: writer, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'upsert_documents', arguments: args } } })).json
    const text = r.result?.content?.[0]?.text ?? JSON.stringify(r.error)
    assert.ok(!(r.error || r.result?.isError), text)
    return JSON.parse(text)
  }
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'a2-en', _type: 'article', _lang: 'en', title: 'Agents', slug: slug('agents') } }] } })
  assert.equal(m.status, 200, m.text)
  const de = await mcp({ type: 'article', matchBy: 'slug', documents: [{ slug: 'agents', _lang: 'de', title: 'Agenten' }] })
  assert.deepEqual([de.created, de.updated], [1, 0])
  assert.equal(current('a2-en')!.title, 'Agents')
  assert.equal(current(de.rows[0].id)!._lang, 'de')
  const en = await mcp({ type: 'article', matchBy: 'slug', documents: [{ slug: 'agents', title: 'Agents 2' }] })
  assert.deepEqual([en.rows[0].action, en.rows[0].id], ['update', 'a2-en'])
  const blog = await mcp({ type: 'promo', matchBy: 'code', dryRun: true, documents: [{ code: 'SALE', _sites: ['blog'], title: 'x' }, { code: 'NEW', _sites: ['blog'], title: 'y' }] })
  assert.deepEqual(blog.rows.map((r: any) => r.action), ['update', 'create'])
  assert.notEqual(blog.rows[0].id, 'p-main')
})
