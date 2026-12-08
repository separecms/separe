// TES-670: one strict grammar of field paths (src/content/paths.ts canonicalPath) for `ifMatch`, comment anchors and
// presence. A locale key such as `title.pt-BR` works in all three; invalid paths keep their error codes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { securityHarness } from './security-helpers.ts'
import { canonicalPath, formatPath, parsePath } from '../src/content/paths.ts'
import { fieldHash } from '../src/content/field-hash.ts'

import './all-modules.ts' // comments are an optional module
const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`

const VALID = ['title', 'title.pt-BR', 'seo.title', 'items[0]', 'items[-1]', 'items[12].name', 'body[_key=="a1"]', 'body[_key=="a1"].children[0].text', 'body[_key=="k.1:x y"]', '_lang']
const INVALID = ['', '.title', 'title.', 'seo..title', 'title .en', '[0]', '[_key=="a"].x', 'items[01]', 'items[-0]', 'items[0]name', 'body[_key == "a1"]', "body[_key=='a1']", 'body[_key=="a]b"]',
  'body[_key==""]', '-x', 'a.-b', '9a', 'a b', '__proto__.x', 'a.constructor', `body[_key=="${'k'.repeat(129)}"]`]

test('canonicalPath: one spelling, the formatter\'s; parsePath strict refuses the rest with invalid_path', () => {
  for (const p of VALID) {
    assert.equal(canonicalPath(p), p, p)
    assert.equal(formatPath(parsePath(p, { strict: true })), p, p)
  }
  for (const p of INVALID) {
    assert.equal(canonicalPath(p), null, p)
    assert.throws(() => parsePath(p, { strict: true }), (e: any) => e.code === 'invalid_path' && e.status === 400 && /title\.pt-BR/.test(e.hint), p)
  }
  assert.equal(canonicalPath('a'.repeat(301)), null)
  assert.equal(canonicalPath('abcdef', 5), null)
  assert.equal(canonicalPath(5), null)
  // Patch paths stay lenient.
  assert.equal(formatPath(parsePath('body[_key == \'a1\'].x')), 'body[_key=="a1"].x')
})

test('the Studio\'s mirror of presence paths accepts and refuses the same paths', () => {
  const src = readFileSync(new URL('../admin/src/lib/realtime/presence.ts', import.meta.url), 'utf8')
  const m = /const PRESENCE_PATH = \/(.+)\/\n/.exec(src)
  assert.ok(m, 'PRESENCE_PATH is a regex literal')
  const re = new RegExp(m![1])
  for (const p of VALID) assert.equal(re.test(p), true, p)
  for (const p of INVALID.filter((x) => !x.includes('proto') && !x.includes('constructor'))) assert.equal(re.test(p), false, p) // unsafe names are the server's check
})

test('ifMatch, a comment anchor and presence on title.pt-BR; invalid paths keep their codes', async () => {
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'pt-BR', title: 'Português' }], defaultLanguage: 'en' } } })).status, 200)
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', localized: true }, { name: 'items', type: 'array', of: [{ type: 'string' }] }] }] } } })
  assert.equal(d.status, 200, d.text)
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'p1', _type: 'post', title: { en: 'Hello', 'pt-BR': 'Olá' }, items: ['a'] } }] } })
  assert.equal(m.status, 200, m.text)
  const edit = (patch: Record<string, unknown>) => h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch }] } })

  // ifMatch: the hash of the value read guards the locale; a stale one is a field conflict at that path.
  const ok = await edit({ set: { 'title.pt-BR': 'Olá mundo' }, ifMatch: { 'title.pt-BR': fieldHash('Olá') } })
  assert.equal(ok.status, 200, ok.text)
  const stale = await edit({ set: { 'title.pt-BR': 'Oi' }, ifMatch: { 'title.pt-BR': fieldHash('Olá') } })
  assert.equal(stale.status, 409, stale.text)
  assert.equal(stale.json.error.code, 'field_conflict')
  assert.deepEqual(stale.json.error.details.conflicts.map((c: any) => [c.path, c.value]), [['title.pt-BR', 'Olá mundo']])
  for (const bad of ['.title', 'title.', 'title..en', 'items[01]', 'title .en', '__proto__.x']) {
    const r = await edit({ set: { 'title.en': 'x' }, ifMatch: { [bad]: fieldHash(null) } })
    assert.equal(r.status, 400, bad)
    assert.equal(r.json.error.code, 'invalid_patch', bad)
    assert.match(r.json.error.hint, /title\.pt-BR/)
  }

  // A comment anchored at the locale.
  const C = `${P}/comments/production`
  const c = await h.call('POST', C, { body: { documentId: 'p1', body: 'Check the Portuguese title', anchor: { field: 'title.pt-BR' } } })
  assert.equal(c.status, 201, c.text)
  assert.equal(c.json.thread.anchor.field, 'title.pt-BR')
  for (const bad of ['title..en', 'title.', 'items[-1]', 'missing.pt-BR']) {
    const r = await h.call('POST', C, { body: { documentId: 'p1', body: 'x', anchor: { field: bad } } })
    assert.equal(r.status, 422, bad)
    assert.equal(r.json.error.code, 'invalid_anchor', bad)
  }

  // Presence in the locale's field.
  const pr = await h.call('POST', `${P}/data/presence/production`, { body: { session: 'owner-tab-1', documentId: 'p1', path: 'title.pt-BR', state: 'editing' } })
  assert.equal(pr.status, 200, pr.text)
  const list = await h.call('GET', `${P}/data/presence/production?documentId=p1&session=owner-tab-1`)
  assert.equal(list.json.presence[0].path, 'title.pt-BR', list.text)
  for (const bad of ['title..en', 'title.', 'missing', 'items[01]']) {
    const r = await h.call('POST', `${P}/data/presence/production`, { body: { session: 'owner-tab-1', documentId: 'p1', path: bad } })
    assert.equal(r.status, 400, bad)
    assert.equal(r.json.error.code, 'bad_request', bad)
  }
})
