// 0.40 (T, TES-387): the Trash index of the content store (000_baseline.sql) on SQLite, and on Postgres (test/engines.ts;
// npm run test:pg): rows written in the commit, taken out by a create of the same id, filters (case-insensitive
// search with LIKE wildcards escaped, types, author, time, read scope), facets, sorting, paging, expiry and removal.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { AdminStore } from '../src/store/sqlite/admin-store.ts'
import { SqliteContentStore } from '../src/store/sqlite/content-store.ts'
import type { PreparedWrite, TrashEntry } from '../src/store/types.ts'
import type { Doc } from '../src/query/index.ts'
import { engines, closeEngines, type Engine } from './engines.ts'

after(closeEngines)

async function open(engine: Engine) {
  const db: any = engine.open()
  const admin = new AdminStore(db)
  const p = admin.createProject({ name: 'P', datasets: [{ name: 'production', visibility: 'public' }] })
  return { db, ds: admin.dataset(p.id, 'production')!, store: new SqliteContentStore(db) }
}

const doc = (id: string, type = 'post', extra: Record<string, unknown> = {}): Doc => ({ _id: id, _type: type, _rev: `r-${id}`, _createdAt: '2026-01-01T00:00:00Z', _updatedAt: '2026-01-01T00:00:00Z', ...extra }) as Doc
const entry = (id: string, title: string | null, type = 'post', draft = false): TrashEntry => ({ id, type, title, published: draft ? null : doc(id, type, { title }), draft: draft ? doc(`drafts.${id}`, type, { title }) : null })
const write = (txId: string, w: Partial<PreparedWrite>, author = 'usr_a'): PreparedWrite => ({
  transactionId: txId, author, upserts: [], deletes: [], validation: new Map(), mutations: [], kinds: new Map(), schemaVersion: 1, ...w,
})

for (const engine of engines()) {
  const kind = engine.name
  test(`trash index (${kind})`, { skip: engine.skip }, async () => {
    const { db, ds, store } = await open(engine)
    store.commit(ds, write('t1', { upserts: [doc('a'), doc('b'), doc('c', 'author'), doc('drafts.d')] }))
    store.commit(ds, write('t2', { deletes: ['a'], trash: [entry('a', '100% Natural_Juice')] }))
    store.commit(ds, write('t3', { deletes: ['b', 'drafts.d'], trash: [entry('b', 'Bravo'), entry('d', null, 'post', true)] }, 'usr_b'))
    store.commit(ds, write('t4', { deletes: ['c'], trash: [entry('c', 'charlie', 'author')] }))
    const q = (o: Record<string, unknown> = {}) => store.trashList(ds, { limit: 50, offset: 0, ...o })
    assert.equal(q().total, 4)
    // Search is case-insensitive and treats % and _ literally.
    assert.deepEqual(q({ q: 'natural_juice' }).rows.map((r) => r.id), ['a'])
    assert.deepEqual(q({ q: '100%' }).rows.map((r) => r.id), ['a'])
    assert.equal(q({ q: '_' }).total, 1, 'only the title with an underscore')
    assert.deepEqual(q({ q: 'D' }).rows.map((r) => r.id), ['d'], 'ids match too')
    assert.deepEqual(q({ types: ['author'] }).rows.map((r) => r.id), ['c'])
    assert.deepEqual(q({ allow: ['author'] }).rows.map((r) => r.id), ['c'], 'read scope')
    assert.equal(q({ deny: ['post'] }).total, 1)
    assert.equal(q({ allow: [] }).total, 0)
    assert.deepEqual(q({ deletedBy: 'usr_b' }).rows.map((r) => r.id).sort(), ['b', 'd'])
    assert.equal(q({ from: '2999-01-01T00:00:00Z' }).total, 0)
    assert.deepEqual(q({ sort: 'title', order: 'asc' }).rows.map((r) => r.id), ['a', 'b', 'c', 'd'], 'untitled last')
    const page = q({ sort: 'title', order: 'asc', limit: 2, offset: 2 })
    assert.deepEqual([page.rows.map((r) => r.id), page.total], [['c', 'd'], 4])
    const d = q({ q: 'd' }).rows[0]
    assert.deepEqual([d.hasPublished, d.hasDraft, d.deletedBy, d.transactionId], [false, true, 'usr_b', 't3'])
    // Facets within the scope.
    const f = store.trashFacets(ds, { allow: null, deny: [] })
    assert.deepEqual(f.types, [{ type: 'author', count: 1 }, { type: 'post', count: 3 }])
    assert.deepEqual(f.deletedBy.find((x) => x.id === 'usr_b'), { id: 'usr_b', count: 2 })
    // One item with its versions.
    const item = store.trashItem(ds, 'drafts.d')!
    assert.equal(item.draft?._id, 'drafts.d')
    assert.equal(item.published, null)
    // A create of the same id takes it out (the draft id counts for its base id).
    store.commit(ds, write('t5', { upserts: [doc('drafts.b')], previous: new Map([['drafts.b', null]]) }))
    assert.equal(store.trashItem(ds, 'b'), null)
    // An edit of an existing document does not touch the Trash.
    store.commit(ds, write('t6', { upserts: [doc('drafts.b', 'post', { title: 'x' })], previous: new Map([['drafts.b', doc('drafts.b')]]) }))
    assert.equal(q().total, 3)
    // Expiry and removal.
    db.prepare("UPDATE trash SET deleted_at = '2000-01-01T00:00:00.000Z' WHERE document_id = ?").run('a')
    const old = store.trashExpired(ds, '2020-01-01T00:00:00.000Z', 10)
    assert.deepEqual(old.map((r) => r.id), ['a'])
    assert.equal(old[0].published?.title, '100% Natural_Juice')
    assert.equal(store.trashRemove(ds, ['a', 'drafts.c']), 2)
    assert.deepEqual(store.trashIds(ds), ['d'])
    // Erasing a document's history takes it out too; dropping the dataset empties it.
    store.purgeHistory(ds, ['drafts.d'])
    assert.equal(q().total, 0)
    store.commit(ds, write('t7', { deletes: ['drafts.b'], trash: [entry('b', 'Again', 'post', true)] }))
    store.dropDataset(ds)
    assert.equal(q().total, 0)
  })
}

// 0.43 (TES-389): the moved child pages of a deleted tree page.
for (const engine of engines()) {
  const kind = engine.name
  test(`trash children (${kind})`, { skip: engine.skip }, async () => {
    const { ds, store } = await open(engine)
    store.commit(ds, write('t1', { upserts: [doc('p'), doc('k')] }))
    store.commit(ds, write('t2', { deletes: ['p'], trash: [{ ...entry('p', 'Page'), children: [{ id: 'k', parent: null, order: 10 }] }] }))
    assert.deepEqual(store.trashItem(ds, 'p')!.children, [{ id: 'k', parent: null, order: 10 }])
    assert.equal(store.trashList(ds, { limit: 10, offset: 0 }).rows[0].children, undefined, 'lists leave them out')
  })
}

// 0.55 review: erasing a document's history redacts the payload of every transaction that touched it, also when the id
// has LIKE wildcards in it ("_" is a legal id character; it used to be stripped from the pattern, which then matched nothing).
for (const engine of engines()) {
  const kind = engine.name
  test(`purgeHistory redacts the transactions of ids with "_" and leaves others alone (${kind})`, { skip: engine.skip }, async () => {
    const { db, ds, store } = await open(engine)
    const secret = [{ createOrReplace: { _id: 'x', secret: 'personal data' } }]
    store.commit(ds, write('p1', { upserts: [doc('order_1')], mutations: secret }))
    store.commit(ds, write('p2', { upserts: [doc('drafts.order_1')], mutations: secret }))
    store.commit(ds, write('p3', { upserts: [doc('orderX1')], mutations: secret })) // "_" must not act as a wildcard
    store.commit(ds, write('p4', { upserts: [doc('order_10')], mutations: secret })) // a longer id that starts the same
    store.commit(ds, write('p5', { upserts: [doc('order_1'), doc('keep')], mutations: secret }))
    store.purgeHistory(ds, ['order_1', 'drafts.order_1'])
    const mutations = (id: string) => (db.prepare('SELECT mutations FROM transactions WHERE dataset_id = ? AND id = ?').get(ds.id, id) as { mutations: string }).mutations
    for (const id of ['p1', 'p2', 'p5']) assert.equal(mutations(id), '[{"redacted":"erased"}]', id)
    for (const id of ['p3', 'p4']) assert.equal(mutations(id), JSON.stringify(secret), id)
    assert.equal(Number((db.prepare('SELECT COUNT(*) AS n FROM revisions WHERE dataset_id = ? AND document_id IN (?, ?)').get(ds.id, 'order_1', 'drafts.order_1') as { n: number }).n), 0)
    assert.equal(Number((db.prepare('SELECT COUNT(*) AS n FROM revisions WHERE dataset_id = ? AND document_id = ?').get(ds.id, 'order_10') as { n: number }).n), 1)
  })
}

// 0.55 review: a document's history reads one index range per id (published and draft) and merges them, newest first.
for (const engine of engines()) {
  const kind = engine.name
  test(`history merges the published and the draft revisions, newest first, within the limit (${kind})`, { skip: engine.skip }, async () => {
    const { db, ds, store } = await open(engine)
    const agent = { kind: 'agent', id: 'a1' } as unknown as PreparedWrite['agent']
    // Agent-tagged writes are never coalesced, so every commit keeps its revision.
    const at = (i: number) => `2026-02-01T00:00:${String(i).padStart(2, '0')}.000Z`
    for (let i = 0; i < 6; i++) {
      const id = i % 2 ? 'drafts.h' : 'h'
      store.commit(ds, write(`h${i}`, { upserts: [{ ...doc(id), _rev: `rev${i}` }], agent }))
      db.prepare('UPDATE revisions SET created_at = ? WHERE dataset_id = ? AND transaction_id = ?').run(at(i), ds.id, `h${i}`)
    }
    store.commit(ds, write('other', { upserts: [doc('hh'), doc('drafts.hh')], agent }))
    store.commit(ds, write('gone', { deletes: ['drafts.h'], agent }))
    db.prepare('UPDATE revisions SET created_at = ? WHERE dataset_id = ? AND transaction_id = ?').run(at(9), ds.id, 'gone')
    const all = store.history(ds, 'h', 50)
    assert.deepEqual(all.map((r) => r.transactionId), ['gone', 'h5', 'h4', 'h3', 'h2', 'h1', 'h0'])
    assert.deepEqual(all.map((r) => r.deleted), [true, false, false, false, false, false, false])
    assert.deepEqual(all[1].agent, { kind: 'agent', id: 'a1' })
    assert.deepEqual(store.history(ds, 'h', 3).map((r) => r.transactionId), ['gone', 'h5', 'h4'], 'the limit is over both ids together')
    assert.deepEqual(store.history(ds, 'drafts.h', 50).map((r) => r.transactionId), ['gone', 'h5', 'h3', 'h1'], 'a draft id: the draft only, as before')
    assert.deepEqual(store.history(ds, 'missing', 50), [])
    if (kind === 'sqlite') {
      // The plan: the per-document index for both ids, never a walk of the dataset's revisions by time.
      const plan = (db.prepare(`EXPLAIN QUERY PLAN SELECT rev FROM (SELECT * FROM (SELECT rev, created_at FROM revisions WHERE dataset_id = ? AND document_id = ? ORDER BY created_at DESC LIMIT ?) AS a
        UNION ALL SELECT * FROM (SELECT rev, created_at FROM revisions WHERE dataset_id = ? AND document_id = ? ORDER BY created_at DESC LIMIT ?) AS b) AS u ORDER BY created_at DESC LIMIT ?`).all('d', 'a', 1, 'd', 'b', 1, 1) as { detail: string }[]).map((r) => r.detail).join(' | ')
      assert.equal((plan.match(/revisions_doc_time \(dataset_id=\? AND document_id=\?\)/g) ?? []).length, 2, plan)
    }
  })
}

// TES-469: retention candidates come one page of documents at a time; paging must find exactly what one query over the
// whole dataset finds: draft and published revisions counted together (also when "drafts.x" and "x" land on different
// pages), a document with more revisions than a page counted whole, every candidate once.
for (const engine of engines()) {
  const kind = engine.name
  test(`retentionCandidates pages by document and matches the whole-dataset answer (${kind})`, { skip: engine.skip }, async () => {
    const { db, ds, store } = await open(engine)
    const ins = db.prepare('INSERT INTO revisions (dataset_id, document_id, rev, transaction_id, author, kind, snapshot, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    let n = 0
    const add = (id: string, count: number) => { for (let i = 0; i < count; i++, n++) ins.run(ds.id, id, `r${n}`, `t${n}`, 'u', 'edit', '{}', new Date(Date.UTC(2025, 0, 1) + n * 60_000).toISOString()) }
    add('a', 3); add('drafts.a', 4) // 7 together: 4 past keepLast 3
    add('b', 25) // more than one page alone
    add('drafts.c', 6) // a draft only
    add('d_1', 2); add('drafts.d_1', 2) // 4 together: 1 past keepLast
    for (let i = 0; i < 12; i++) add(`m${String(i).padStart(2, '0')}`, 5) // many small documents
    add('z', 1); add('drafts.z', 9)
    const before = '2100-01-01T00:00:00.000Z'
    const expected = new Map<string, number>()
    for (const r of db.prepare('SELECT document_id FROM revisions WHERE dataset_id = ?').all(ds.id) as { document_id: string }[]) {
      const b = r.document_id.replace(/^drafts\./, '')
      expected.set(b, (expected.get(b) ?? 0) + 1)
    }
    const want = [...expected.values()].reduce((s, c) => s + Math.max(0, c - 3), 0)
    for (const size of [10, 23, 5000]) {
      const seen = new Set<string>()
      const perBase = new Map<string, number>()
      let after: string | undefined, pages = 0
      for (;;) {
        const page = store.retentionCandidates(ds, { before, keepLast: 3, after, revisions: size })
        pages++
        for (const c of page.candidates) {
          assert.ok(!seen.has(c.rev), `${c.rev} once (page size ${size})`)
          seen.add(c.rev)
          const b = c.documentId.replace(/^drafts\./, '')
          perBase.set(b, (perBase.get(b) ?? 0) + 1)
        }
        if (!page.next) break
        after = page.next
        assert.ok(pages < 200, 'paging ends')
      }
      assert.equal(seen.size, want, `page size ${size}`)
      for (const [b, c] of expected) assert.equal(perBase.get(b) ?? 0, Math.max(0, c - 3), `${b} (page size ${size})`)
      if (size === 10) assert.ok(pages > 5, `several pages (${pages})`)
    }
    // The oldest go: the newest three of a and drafts.a together stay.
    const kept = db.prepare('SELECT rev FROM revisions WHERE dataset_id = ? AND document_id IN (?, ?) ORDER BY created_at DESC LIMIT 3').all(ds.id, 'a', 'drafts.a') as { rev: string }[]
    const page = store.retentionCandidates(ds, { before, keepLast: 3, revisions: 5000 })
    for (const k of kept) assert.ok(!page.candidates.some((c) => c.rev === k.rev), `${k.rev} is among the newest three`)
  })
}

// TES-469: many ids at once are matched in one pass over the transactions (not one scan per id), with the same answer.
for (const engine of engines()) {
  const kind = engine.name
  test(`purgeHistory with many ids redacts exactly the transactions that touched them (${kind})`, { skip: engine.skip }, async () => {
    const { db, ds, store } = await open(engine)
    const secret = [{ createOrReplace: { _id: 'x', secret: 'personal data' } }]
    const ids = Array.from({ length: 30 }, (_, i) => `sub_${i}`)
    for (const id of ids) store.commit(ds, write(`w-${id}`, { upserts: [doc(id)], mutations: secret }))
    store.commit(ds, write('w-draft', { upserts: [doc('drafts.sub_3')], mutations: secret }))
    store.commit(ds, write('w-both', { upserts: [doc('keep_1'), doc('sub_7')], mutations: secret }))
    store.commit(ds, write('w-keep', { upserts: [doc('keep_1'), doc('subX1'), doc('sub_30')], mutations: secret })) // "_" is no wildcard; sub_30 is not purged
    store.purgeHistory(ds, [...ids, 'drafts.sub_3'])
    const mutations = (id: string) => (db.prepare('SELECT mutations FROM transactions WHERE dataset_id = ? AND id = ?').get(ds.id, id) as { mutations: string }).mutations
    for (const id of [...ids.map((x) => `w-${x}`), 'w-draft', 'w-both']) assert.equal(mutations(id), '[{"redacted":"erased"}]', id)
    assert.equal(mutations('w-keep'), JSON.stringify(secret))
    const left = (db.prepare("SELECT DISTINCT document_id FROM revisions WHERE dataset_id = ? AND document_id NOT LIKE 'keep%' AND document_id <> 'subX1'").all(ds.id) as { document_id: string }[]).map((r) => r.document_id)
    assert.deepEqual(left, ['sub_30'], 'only sub_30 keeps its revisions')
  })
}
