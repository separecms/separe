// TES-583: write limits in page trees: a move changes only the pages that must change, so a person with a limit can place
// their own page among pages of others; translations that follow a move are the server's change, not the person's.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type CallOpts, type Res } from './security-helpers.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const P = `/v1/projects/${pid}`, A = `/p/${pid}/v1`
const at = (id: string) => ({ _type: 'reference', _ref: id })
let n = 0
const person = async (writeScope: unknown, permissions = ['content:read', 'content:write', 'content:publish']): Promise<CallOpts> => {
  const r = await call('POST', `${P}/roles`, { body: { name: `Tree ${++n}`, permissions, writeScope } }); assert.equal(r.status, 201, r.text)
  const m = await h.member(`tree${n}@ws.test`, r.json.role.id)
  return { cookie: m.cookie, csrf: m.csrf }
}
const ok = (r: Res) => { assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const refused = (r: Res, code: string) => { assert.equal(r.status, 403, r.text); assert.equal(r.json.error.code, code, r.text) }
const mutate = (mutations: unknown[]) => call('POST', `${A}/data/mutate/production`, { body: { mutations } })
const move = (p: CallOpts, type: string, body: Record<string, unknown>) => call('POST', `${A}/tree/production/${type}/move`, { ...p, body })
const raw = (id: string) => app.store.load(app.admin.dataset(pid, 'production')!).get(id) as Record<string, any> | undefined
const orders = (...ids: string[]) => ids.map((id) => raw(id)?.order ?? null)
const page = (id: string, o: Record<string, unknown>) => ({ createOrReplace: { _id: id, _type: 'page', title: id, team: 'theirs', ...o } })

test('setup', async () => {
  ok(await call('PATCH', `${P}/i18n`, { body: { defaultLanguage: 'en', languages: [{ id: 'en', title: 'English' }, { id: 'de', title: 'German' }] } }))
  const fields = [{ name: 'title', type: 'string' }, { name: 'team', type: 'string' }]
  ok(await call('POST', `${P}/schema/deploy`, { body: { schema: { types: [{ name: 'page', type: 'document', tree: { orderable: true }, fields }, { name: 'guide', type: 'document', i18n: 'document', translationSync: true, tree: { orderable: true }, fields }] } } }))
})

test('a page goes between the pages of others without a change to them', async () => {
  const p = await person({ filter: 'team == "mine"' })
  ok(await mutate([page('root', {}), page('a', { parent: at('root'), order: 3 }), page('b', { parent: at('root'), order: 9 }), page('c', { parent: at('root') }), page('d', { parent: at('root') }), page('own', { team: 'mine' }), page('own2', { team: 'mine' })]))
  // No position: after the pages with a number; the ones without stay as they are.
  assert.deepEqual(ok(await move(p, 'page', { id: 'own', parent: 'root' })).order, ['a', 'b', 'own', 'c', 'd'])
  assert.deepEqual(orders('a', 'b', 'own', 'c', 'd'), [3, 9, 19, null, null])
  assert.deepEqual(ok(await move(p, 'page', { id: 'own2', parent: 'root', before: 'b' })).order, ['a', 'own2', 'b', 'own', 'c', 'd'])
  assert.deepEqual(orders('a', 'own2', 'b', 'own'), [3, 6, 9, 19]); assert.equal(raw('own2')!.parent._ref, 'root')
  const tree = ok(await call('GET', `${A}/tree/production/page?root=root`)); assert.match(JSON.stringify(tree), /"a".*"own2".*"b".*"own".*"c".*"d"/)
  // Where another page would have to change it is refused, and nothing is written.
  refused(await move(p, 'page', { id: 'own', after: 'd' }), 'document_out_of_scope'); assert.deepEqual(orders('own', 'c', 'd'), [19, null, null])
  refused(await move(p, 'page', { id: 'a', parent: null }), 'document_out_of_scope')
  // Without a limit the level is numbered anew, as before.
  ok(await move({}, 'page', { id: 'own', after: 'd' })); assert.deepEqual(orders('a', 'own2', 'b', 'c', 'd', 'own'), [10, 20, 30, 40, 50, 60])
})

test('deleting a page with pages below: they move up only when they are inside the limit', async () => {
  const p = await person({ filter: 'team == "mine"' })
  const remove = (id: string) => call('POST', `${A}/tree/production/page/delete`, { ...p, body: { id, children: 'reparent' } })
  ok(await mutate([page('t1', { order: 5 }), page('gone', { team: 'mine', order: 7 }), page('kid', { team: 'mine', parent: at('gone') }), page('t2', { order: 11 }), page('kept', { team: 'mine', order: 12 }), page('foreign', { parent: at('kept') })]))
  ok(await remove('gone')); assert.equal(raw('gone'), undefined); assert.equal(raw('kid')!.parent, undefined); assert.deepEqual(orders('t1', 'kid', 't2'), [5, 8, 11])
  refused(await remove('kept'), 'document_out_of_scope'); assert.ok(raw('kept'))
})

test('translations follow a move of the default language; a translator moves pages of their language only', async () => {
  const guide = (id: string, lang: string, o: Record<string, unknown> = {}) => ({ createOrReplace: { _id: id, _type: 'guide', _lang: lang, title: id, ...(lang === 'de' ? { _translationOf: id.replace('--de', '') } : {}), ...o } })
  ok(await mutate([guide('g1', 'en', { order: 10 }), guide('g2', 'en', { order: 20 }), guide('g1--de', 'de', { order: 10 }), guide('g2--de', 'de', { order: 20 })]))
  const en = await person({ locales: ['en'] }), de = await person({ locales: ['de'] })
  refused(await move(de, 'guide', { id: 'g2', parent: 'g1' }), 'document_out_of_scope')
  ok(await move(en, 'guide', { id: 'g2', parent: 'g1' })); assert.equal(raw('g2')!.parent._ref, 'g1'); assert.equal(raw('g2--de')!.parent._ref, 'g1--de')
  refused(await move(en, 'guide', { id: 'g2--de', parent: null }), 'document_out_of_scope')
  ok(await move(de, 'guide', { id: 'g2--de', parent: null })); assert.equal(raw('g2')!.parent._ref, 'g1'); assert.equal(raw('g2--de')!.parent, undefined)
  // Copying the structure onto another language is a change of its own.
  const sync = (p: CallOpts) => call('POST', `${A}/tree/production/guide/sync-structure`, { ...p, body: { from: 'en', to: ['de'] } })
  refused(await sync(en), 'document_out_of_scope')
  // Somebody who only writes drafts gets the same answers.
  const draft = await person({ locales: ['en'] }, ['content:read', 'content:write'])
  ok(await move(draft, 'guide', { id: 'g2', parent: null })); assert.ok(raw('drafts.g2'))
})
