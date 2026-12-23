// TES-950: what the History screen says about revisions (admin/src/lib/history.ts): one entry per write or group of
// edits, by day, and who made a change, named once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { entryPair, historyDays, historyEntries, isCreation, kindOfRevision, writerOf, type Revision } from '../admin/src/lib/history.ts'

const rev = (r: string, x: Partial<Revision> = {}): Revision => ({ rev: r, author: 'usr_1', kind: 'edit', createdAt: '2026-12-01T12:00:00.000Z', deleted: false, previous: null, ...x })
const group = (...revisions: Revision[]) => ({ revisions })

test('entries: a publish is one row, a group compares with what was there before all of it', () => {
  const e = historyEntries([
    group(rev('5', { kind: 'discard', deleted: true, previous: '4' })), group(rev('4', { previous: '3' }), rev('3', { previous: '2' })),
    group(rev('2', { kind: 'publish', deleted: true, version: 'draft' })), group(rev('2', { kind: 'publish', version: 'published' })), group(rev('1')),
  ])
  assert.deepEqual(e.map((x) => [x.head.rev, x.rest.length, entryPair(x)]), [['5', 0, null], ['4', 1, '2~4'], ['2', 0, '~2'], ['1', 0, null]])
  assert.equal(e[2].head.deleted, false)
  // The first entry is the creation; a publish right after it is a publish.
  assert.deepEqual(historyEntries([group(rev('2', { kind: 'publish', version: 'published' })), group(rev('1'))]).map((x) => isCreation(x, '2026-12-01T12:00:00.000Z')), [false, true])
  assert.equal(isCreation(e[3], '2026-10-01T12:00:00.000Z'), false)
})

test('days in words', () => {
  const now = new Date('2026-12-22T12:00:00.000Z')
  const at = (iso: string) => historyEntries([group(rev(iso, { createdAt: iso }))])[0]
  const d = historyDays([at('2026-12-22T11:00:00.000Z'), at('2026-12-22T10:00:00.000Z'), at('2026-12-21T12:00:00.000Z'), at('2026-11-02T12:00:00.000Z')], now)
  assert.deepEqual(d.map((x) => x.entries.length), [2, 1, 1])
  assert.deepEqual(d.slice(0, 2).map((x) => x.title), ['Today', 'Yesterday'])
  assert.match(d[2].title, /November/)
})

test('who: a person, an agent for a person, a token, an automation, AI in the Studio', () => {
  const members = [{ id: 'usr_1', name: 'Ada' }]
  const w = (x: Partial<Revision>, m: typeof members | undefined = members) => writerOf(rev('1', x), m, new Map([['tag', 'Tag new posts']]))
  assert.deepEqual(w({}), { kind: 'person', name: 'Ada', facts: [] })
  assert.deepEqual(w({ author: 'pat_1', agent: { kind: 'token', label: 'Laptop', client: 'Claude Code', via: 'mcp', userId: 'usr_1' } }),
    { kind: 'agent', name: 'Laptop', facts: [{ label: 'Through', value: 'Claude Code over MCP' }, { label: 'For', value: 'Ada' }] })
  assert.deepEqual(w({ author: 'tok_1', agent: { kind: 'token', label: 'Website sync', via: 'api' } }), { kind: 'token', name: 'Website sync', facts: [{ label: 'Through', value: 'API' }] })
  assert.equal(w({ author: 'tok_1', agent: { kind: 'token', label: 'x', via: 'automation', automation: 'tag' } }).name, 'Tag new posts')
  assert.deepEqual(w({ agent: { kind: 'llm', via: 'studio', model: 'm-1' } }), { kind: 'person', name: 'Ada', facts: [{ label: 'Made with', value: 'AI (m-1)' }] })
  assert.equal(w({ author: 'usr_2' }).name, 'Someone outside the project')
  assert.equal(writerOf(rev('1'), undefined).name, 'A member')
  assert.equal(w({ author: 'cli' }).name, 'Command line')
  assert.equal(kindOfRevision('something').label, 'Something')
})
