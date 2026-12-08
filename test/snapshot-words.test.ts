// TES-736: the words of the Studio's snapshot list and page (admin/src/lib/snapshots.ts): what a snapshot holds, its
// title (the labels the server gives its own snapshots in words), who made it and its two sizes. The screens are
// covered by e2e/tests/snapshots.spec.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contentLine, creatorWords, documentWords, fileWords, isQuietKind, sizeWords, snapshotIdTime, snapshotTitle, type WordsSnapshot } from '../admin/src/lib/snapshots.ts'

const when = (iso: string) => iso.slice(0, 16).replace('T', ' ')
const snap = (over: Partial<WordsSnapshot> = {}): WordsSnapshot => ({
  id: '20261202T072124404Z-a6a6f9', kind: 'manual', label: '', createdAt: '2026-12-02T07:21:24.404Z',
  summary: { datasets: [{ name: 'production', documents: 4, drafts: 1 }], assets: 18, bytes: 8900, totalBytes: 1_500_000 },
  ...over,
})

test('content in words: documents with their drafts, files once per snapshot, one line for phones', () => {
  assert.equal(documentWords({ documents: 4, drafts: 1 }), '4 documents (1 draft)')
  assert.equal(documentWords({ documents: 1, drafts: 0 }), '1 document')
  assert.equal(documentWords({ documents: 1200, drafts: 3 }), '1,200 documents (3 drafts)')
  assert.equal(fileWords(1), '1 file')
  assert.equal(fileWords(18), '18 files')
  assert.equal(contentLine(snap()), 'production 4 documents · 18 files')
  assert.equal(contentLine(snap({ summary: { datasets: [{ name: 'production', documents: 4, drafts: 0 }, { name: 'staging', documents: 1, drafts: 0 }], assets: 0, bytes: 1 } })), 'production 4 documents, staging 1 document')
  assert.equal(contentLine(snap({ summary: { datasets: [], assets: 0, bytes: 1 } })), 'No datasets')
})

test('titles: a person\'s label as written, the server\'s labels in words, names for snapshots without one', () => {
  assert.equal(snapshotTitle(snap({ label: 'Before the winter edition' }), when), 'Before the winter edition')
  assert.equal(snapshotTitle(snap(), when), 'Snapshot')
  assert.equal(snapshotTitle(snap({ kind: 'scheduled', schedule: { name: 'Weekly snapshot' } }), when), 'Weekly snapshot')
  assert.equal(snapshotTitle(snap({ kind: 'scheduled' }), when), 'Scheduled snapshot')
  assert.equal(snapshotTitle(snap({ kind: 'deploy' }), when), 'Copy to server snapshot')
  assert.equal(snapshotTitle(snap({ kind: 'safety', label: 'before import (overwrite)' }), when), 'Before an import that overwrote documents')
  assert.equal(snapshotTitle(snap({ kind: 'safety', label: 'before promote staging → production' }), when), 'Before promoting staging to production')
  assert.equal(snapshotTitle(snap({ kind: 'migration', label: 'before migration rename-title' }), when), 'Before migration rename-title')
  // A restore's safety snapshot names the restored one by its label, else by its time (from the row or the id).
  const restoreOf = { id: '20261201T100000000Z-abcdef', createdAt: null, label: null }
  assert.equal(snapshotTitle(snap({ kind: 'safety', label: `before restore of ${restoreOf.id}`, restoreOf }), when), 'Before restoring the snapshot of 2026-12-01 10:00')
  assert.equal(snapshotTitle(snap({ kind: 'safety', restoreOf: { ...restoreOf, label: 'Launch' } }), when), 'Before restoring the snapshot “Launch”')
  assert.equal(snapshotTitle(snap({ kind: 'safety', restoreOf: { id: 'odd-id', createdAt: null, label: null } }), when), 'Before restoring the snapshot odd-id')
  assert.ok(isQuietKind('safety') && isQuietKind('deploy') && isQuietKind('migration'))
  assert.ok(!isQuietKind('manual') && !isQuietKind('scheduled') && !isQuietKind('unknown'))
})

test('the time in a snapshot id, who made it, and both sizes', () => {
  assert.equal(snapshotIdTime('20261202T072124404Z-a6a6f9'), '2026-12-02T07:21:24.404Z')
  assert.equal(snapshotIdTime('20261202T072124Z-a6a6f9'), '2026-12-02T07:21:24.000Z')
  assert.equal(snapshotIdTime('not-an-id'), null)
  assert.equal(creatorWords(null), null)
  assert.equal(creatorWords({ kind: 'user', name: 'Ada Lovelace' }), 'Ada Lovelace')
  assert.equal(creatorWords({ kind: 'token', name: 'CI' }), 'CI (API token)')
  assert.equal(creatorWords({ kind: 'schedule', name: 'Weekly snapshot' }), 'Weekly snapshot (schedule)')
  assert.equal(creatorWords({ kind: 'system', name: 'Server' }), 'The server')
  const kb = (n: number) => `${Math.round(n / 1000)} kB`
  assert.deepEqual(sizeWords(snap(), kb), { full: '1500 kB', added: '9 kB' })
  // An older row knows only what it added; a rescanned one only its full size.
  assert.deepEqual(sizeWords(snap({ summary: { datasets: [], assets: 0, bytes: 8900 } }), kb), { full: null, added: '9 kB' })
  assert.deepEqual(sizeWords(snap({ summary: { datasets: [], assets: 0, bytes: 1_500_000, totalBytes: 1_500_000, rescanned: true } }), kb), { full: '1500 kB', added: null })
})
