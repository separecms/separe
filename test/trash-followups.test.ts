// 0.43 (B, TES-389): Trash follow-ups. Restoring a deleted tree page moves the child pages its deletion moved up back
// under it (published and as a draft, a dry run, children moved or deleted since stay where they are).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type Res } from './security-helpers.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const A = `/p/${pid}/v1`
const T = `${A}/trash/production`
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, r.text.slice(0, 500)); return r.json }
const ref = (id: string) => ({ _type: 'reference', _ref: id })
const mutate = (mutations: unknown[]) => call('POST', `${A}/data/mutate/production`, { body: { mutations } })
const ds = () => app.dataset(app.project(pid))
const raw = () => app.store.load(ds())
const parentOf = (id: string) => (raw().get(id)?.parent as { _ref?: string } | undefined)?._ref ?? null

test('setup: a tree type and a post type', async () => {
  ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'page', type: 'document', tree: {}, fields: [{ name: 'title', type: 'string' }] },
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  ] } } }))
  ok(await mutate([
    { createOrReplace: { _id: 'home', _type: 'page', title: 'Home' } },
    { createOrReplace: { _id: 'docs', _type: 'page', title: 'Docs', parent: ref('home'), order: 10 } },
    { createOrReplace: { _id: 'about', _type: 'page', title: 'About', parent: ref('home'), order: 20 } },
    { createOrReplace: { _id: 'intro', _type: 'page', title: 'Intro', parent: ref('docs'), order: 10 } },
    { createOrReplace: { _id: 'drafts.intro', _type: 'page', title: 'Intro (draft)', parent: ref('docs'), order: 10 } },
    { createOrReplace: { _id: 'setup', _type: 'page', title: 'Setup', parent: ref('docs'), order: 20 } },
  ]))
})

const deleteDocs = async () => {
  const r = ok(await call('POST', `${A}/tree/production/page/delete`, { body: { id: 'docs', children: 'reparent' } }))
  assert.deepEqual(r.reparented, ['intro', 'setup'])
  assert.equal(parentOf('intro'), 'home')
  assert.equal(parentOf('drafts.intro'), 'home')
}

test('restoring a deleted tree page moves its re-parented children back, every version, in one transaction', async () => {
  await deleteDocs()
  const item = ok(await call('GET', `${T}/docs`))
  assert.deepEqual(item.children, [{ id: 'intro', title: 'Intro (draft)', state: 'back' }, { id: 'setup', title: 'Setup', state: 'back' }])
  const dry = ok(await call('POST', `${T}/restore`, { body: { id: 'docs', dryRun: true } }))
  assert.deepEqual(dry.children, { movedBack: ['intro', 'setup'], skipped: [] })
  assert.equal(parentOf('intro'), 'home', 'a dry run changes nothing')
  const r = ok(await call('POST', `${T}/restore`, { body: { id: 'docs' } }))
  assert.equal(r.restoredAs, 'published')
  assert.deepEqual(r.children, { movedBack: ['intro', 'setup'], skipped: [] })
  for (const id of ['intro', 'drafts.intro', 'setup']) assert.equal(parentOf(id), 'docs', id)
  assert.deepEqual([raw().get('intro')?.order, raw().get('setup')?.order], [10, 20], 'their order under the page comes back')
  assert.equal(raw().get('setup')?._rev, raw().get('docs')?._rev, 'same transaction as the restore')
  const nodes = ok(await call('GET', `${A}/tree/production/page?root=docs&depth=1`)).nodes.map((n: any) => n.id)
  assert.deepEqual(nodes, ['intro', 'setup'])
})

test('a child moved since stays where it is; a deleted one is reported missing', async () => {
  await deleteDocs()
  ok(await call('POST', `${A}/tree/production/page/move`, { body: { id: 'setup', parent: 'about' } }))
  assert.deepEqual(ok(await call('GET', `${T}/docs`)).children.map((c: any) => c.state), ['back', 'moved'])
  const r = ok(await call('POST', `${T}/restore`, { body: { id: 'docs' } }))
  assert.deepEqual(r.children, { movedBack: ['intro'], skipped: [{ id: 'setup', reason: 'moved' }] })
  assert.equal(parentOf('intro'), 'docs')
  assert.equal(parentOf('setup'), 'about')
  // Deleted since: missing.
  ok(await call('POST', `${A}/tree/production/page/delete`, { body: { id: 'docs', children: 'reparent' } }))
  ok(await mutate([{ delete: { id: 'intro' } }, { delete: { id: 'drafts.intro' } }]))
  const m = ok(await call('POST', `${T}/restore`, { body: { id: 'docs', dryRun: true } }))
  assert.deepEqual(m.children, { movedBack: [], skipped: [{ id: 'intro', reason: 'missing' }] })
  ok(await call('POST', `${T}/restore`, { body: { id: 'docs' } }))
  ok(await call('POST', `${T}/restore`, { body: { id: 'intro' } }))
  ok(await call('POST', `${A}/tree/production/page/move`, { body: { id: 'intro', parent: 'docs', index: 0 } }))
})

test('a draft restore moves the children in their drafts only; the published tree is untouched', async () => {
  ok(await call('POST', `${A}/tree/production/page/move`, { body: { id: 'setup', parent: 'docs' } }))
  await deleteDocs()
  const r = ok(await call('POST', `${T}/restore`, { body: { id: 'docs', as: 'draft' } }))
  assert.equal(r.restoredAs, 'draft')
  assert.deepEqual(r.children.movedBack, ['intro', 'setup'])
  assert.ok(raw().get('drafts.docs') && !raw().get('docs'))
  assert.equal(parentOf('drafts.intro'), 'docs')
  assert.equal(parentOf('drafts.setup'), 'docs', 'a published child without a draft gets one')
  assert.equal(parentOf('setup'), 'home', 'the published version still points where it is published')
  assert.equal(parentOf('intro'), 'home')
})

test('a delete without moved children records none; viewers cannot restore', async () => {
  ok(await mutate([{ createOrReplace: { _id: 'leaf', _type: 'page', title: 'Leaf', parent: ref('home') } }]))
  ok(await mutate([{ delete: { id: 'leaf' } }]))
  assert.deepEqual(ok(await call('GET', `${T}/leaf`)).children, [])
  const r = ok(await call('POST', `${T}/restore`, { body: { id: 'leaf', dryRun: true } }))
  assert.equal(r.children, undefined)
  const viewer = await h.member('viewer@trash-followups.test', 'viewer')
  assert.equal((await call('POST', `${T}/restore`, { ...viewer, body: { id: 'leaf' } })).status, 403)
})
