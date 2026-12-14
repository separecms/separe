// TES-757: the SEO plugin's keyphrase index (plugins/seo/server/data.js keyphrases) lives with the caller's view of the
// dataset (ctx.content.memo) and follows writes from the ids that changed, instead of reading every document on each
// analysis. A long seeded sequence of writes (drafts, edits, renames, publishes, unpublishes, discards, deletes, ids
// created again, keyphrases per language and removed, types SEO does not cover) compares the index after each write
// with one read from scratch, for the owner and for a reader whose type scope hides pages.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { resolveAccess, expand } from '../src/auth/permissions.ts'
import { runActions } from '../src/releases/actions.ts'
import { BUILTIN_PLUGINS } from '../src/plugins/builtin.ts'
import type { Ctx } from '../src/content/types.ts'

const { keyphrases } = await import('../plugins/seo/server/data.js' as string)

const h = await securityHarness({}, { plugins: BUILTIN_PLUGINS.filter((b) => b.name === 'seo').map((b) => ({ use: b.module, enabled: true })) })
after(() => h.cleanup())
const app = h.app
const r = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'seo', type: 'seo' }] },
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'object', fields: [{ name: 'en', type: 'string' }, { name: 'sk', type: 'string' }] }, { name: 'seo', type: 'object', fields: [{ name: 'focusKeyphrase', type: 'object', fields: [{ name: 'en', type: 'string' }, { name: 'sk', type: 'string' }] }] }] },
  { name: 'note', type: 'document', fields: [{ name: 'name', type: 'string' }, { name: 'seo', type: 'seo' }] },
] } } })
assert.equal(r.status, 200, r.text)

const project = () => app.project(h.pid)
const ds = app.dataset(project(), 'production')
const owner = app.admin.userByEmail('owner@sec.test')!
const ownerCtx = (): Ctx => ({ project: project(), ds, access: resolveAccess({ kind: 'user', user: owner }, h.pid, () => 'owner') })
// A reader whose type scope names posts and notes only: pages (and their keyphrases and titles) are not for it.
const scopedCtx = (): Ctx => ({ project: project(), ds, access: { principal: { kind: 'anonymous' }, projectId: h.pid, perms: expand(['content:read']), datasets: null, types: { read: ['post', 'note'], write: [] }, author: 'scoped' } as never })
const seo = app.plugins.plugins.get('seo')!
const pctx = (ctx: Ctx) => app.plugins.context(seo as never, ctx.project, ctx.ds, ctx.access)
/** The plugin context as a server without ctx.content.memo gives it: every call reads every document. */
const fresh = (ctx: Ctx) => { const c = pctx(ctx); return { ...c, content: { ...c.content, memo: undefined } } }
const notPage = (t: string) => t !== 'page'

function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const WORDS = ['coffee', 'tea', 'brewing', 'grinder', 'kettle']
const mutate = (mutations: unknown[]) => app.content.mutate(ownerCtx(), mutations as never, { strict: false })
const act = (actions: unknown[]) => runActions(app, ownerCtx() as never, actions, { strict: false })

function randomWrite(rand: () => number, step: number) {
  const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]
  const type = pick(['post', 'post', 'page', 'note'])
  const id = `${type}-${Math.floor(rand() * 8)}`
  const kp = () => `${pick(WORDS)} ${pick(WORDS)}`
  const body = (): Record<string, unknown> => {
    if (type === 'page') return { title: { en: `Page ${step}`, sk: `Stránka ${step}` }, seo: rand() < 0.8 ? { focusKeyphrase: rand() < 0.5 ? { en: kp(), sk: kp() } : { en: kp() } } : {} }
    const seoValue = rand() < 0.8 ? { _type: 'seo', focusKeyphrase: rand() < 0.15 ? '  ' : kp() } : undefined
    const base: Record<string, unknown> = type === 'note' ? { name: `Note ${step}` } : { title: `Post ${step}`, slug: { _type: 'slug', current: id } }
    if (rand() < 0.3) base._lang = pick(['en', 'sk'])
    return seoValue ? { ...base, seo: seoValue } : base
  }
  const kind = pick(['draft', 'draft', 'rename', 'keyphrase', 'publish', 'publish', 'unpublish', 'discard', 'delete', 'replace', 'batch'])
  try {
    switch (kind) {
      case 'draft': mutate([{ createOrReplace: { _id: `drafts.${id}`, _type: type, ...body() } }]); break
      case 'rename': mutate([{ patch: { id: `drafts.${id}`, set: type === 'page' ? { 'title.en': `Renamed ${step}` } : type === 'note' ? { name: `Renamed ${step}` } : { title: `Renamed ${step}` } } }]); break
      case 'keyphrase': mutate([{ patch: { id: `drafts.${id}`, ...(rand() < 0.3 ? { unset: ['seo.focusKeyphrase'] } : { set: { 'seo.focusKeyphrase': type === 'page' ? { en: kp() } : kp() } }) } }]); break
      case 'publish': act([{ actionType: 'sanity.action.document.publish', publishedId: id }]); break
      case 'unpublish': act([{ actionType: 'sanity.action.document.unpublish', publishedId: id }]); break
      case 'discard': act([{ actionType: 'sanity.action.document.discard', draftId: `drafts.${id}` }]); break
      case 'delete': mutate([{ delete: { id } }, { delete: { id: `drafts.${id}` } }]); break
      case 'replace': mutate([{ createOrReplace: { _id: id, _type: type, ...body() } }]); break
      case 'batch': mutate([{ createOrReplace: { _id: `drafts.${id}`, _type: type, ...body() } }, { createOrReplace: { _id: `${id}x`, _type: type, ...body() } }, { delete: { id: `${type}-${Math.floor(rand() * 8)}x` } }]); break
    }
  } catch { /* refused by the pipeline: nothing written */ }
}

function assertSame(label: string) {
  for (const [who, ctx] of [['owner', ownerCtx], ['scoped', scopedCtx]] as const) {
    for (const applies of [undefined, notPage]) {
      const held = keyphrases(pctx(ctx()), 'seo', applies)
      const built = keyphrases(fresh(ctx()), 'seo', applies)
      assert.deepEqual(held, built, `${label}: ${who}${applies ? ', posts and notes' : ''}`)
    }
  }
  for (const k of keyphrases(pctx(scopedCtx()), 'seo')) assert.ok(!k.id.startsWith('page-'), `${label}: a page for the scoped reader`)
}

test('the keyphrase index follows a long random sequence of writes, for every reader', () => {
  const rand = rng(757)
  for (let i = 0; i < 30; i++) randomWrite(rand, i)
  assertSame('warm-up')
  assert.ok(keyphrases(pctx(ownerCtx()), 'seo').length > 3, 'some keyphrases')
  for (let step = 0; step < 300; step++) {
    randomWrite(rand, step)
    if (step % 13 === 0) { randomWrite(rand, step + 1000); randomWrite(rand, step + 2000) }
    assertSame(`step ${step}`)
  }
})

test('after a write only the changed documents are read again; rows are in id order, per language', () => {
  mutate([
    { createOrReplace: { _id: 'kp-b', _type: 'post', title: 'B', seo: { _type: 'seo', focusKeyphrase: 'french press' } } },
    { createOrReplace: { _id: 'kp-a', _type: 'page', title: { en: 'A', sk: 'A sk' }, seo: { focusKeyphrase: { en: 'pour over', sk: 'prelievanie' } } } },
  ])
  const queries: string[] = []
  const counting = (ctx: Ctx) => { const c = pctx(ctx); return { ...c, content: { ...c.content, query: (q: string, p?: unknown, persp?: string) => { queries.push(q); return c.content!.query(q, p as never, persp as never) } } } }
  keyphrases(counting(ownerCtx()), 'seo')
  queries.length = 0
  const rows = keyphrases(counting(ownerCtx()), 'seo')
  assert.deepEqual(queries, [], 'no read without a write')
  const a = rows.filter((x: any) => x.id === 'kp-a')
  assert.deepEqual(a, [{ id: 'kp-a', title: 'A', keyphrase: 'pour over', lang: 'en' }, { id: 'kp-a', title: 'A sk', keyphrase: 'prelievanie', lang: 'sk' }])
  assert.deepEqual(rows.map((x: any) => x.id), [...rows.map((x: any) => x.id)].sort())
  mutate([{ createOrReplace: { _id: 'drafts.kp-b', _type: 'post', title: 'B draft', seo: { _type: 'seo', focusKeyphrase: 'aeropress' } } }])
  const after = keyphrases(counting(ownerCtx()), 'seo')
  assert.equal(queries.length, 1, queries.join('\n'))
  assert.match(queries[0], /_id in \$ids/)
  assert.deepEqual(after.filter((x: any) => x.id === 'kp-b').map((x: any) => [x.title, x.keyphrase]), [['B draft', 'aeropress']])
  // Discarding the draft brings the published keyphrase back.
  act([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.kp-b' }])
  assert.deepEqual(keyphrases(counting(ownerCtx()), 'seo').filter((x: any) => x.id === 'kp-b').map((x: any) => [x.title, x.keyphrase]), [['B', 'french press']])
})

test('an anonymous caller is refused, as before (drafts need content:read)', () => {
  const anon: Ctx = { project: project(), ds, access: resolveAccess({ kind: 'anonymous' }, h.pid, () => undefined) }
  assert.throws(() => keyphrases(pctx(anon), 'seo'), (e: any) => e.status === 401)
})
