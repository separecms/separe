// TES-570: snapshots, exports, snapshot downloads, imports and restores stream a dataset line by line. V8 refuses strings
// over 512 MB (about 90,000 news articles), so a dataset must never become one string or one buffer.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import { constants } from 'node:buffer'
import { ndjsonChunks, ndjsonBytes, eachNdjsonLine, readNdjsonDocs, contentKey, replaceDataset, sortedDocs, isAssetDoc, NDJSON_CHUNK } from '../src/dataops/core.ts'
import * as core from '../src/dataops/core.ts'
import { TarWriter } from '../src/dataops/tar.ts'
import { streamExport, readArchive } from '../src/dataops/archive.ts'
import { dataops } from '../src/dataops/service.ts'
import { SepareError } from '../src/lib/errors.ts'
import { hostedApp, seedProject, docsOf, tmp, chunks, collect } from './dataops-helpers.ts'
import type { Doc } from '../src/query/index.ts'

const dirs: string[] = []
const mk = (p: string) => { const d = tmp(p); dirs.push(d); return d }
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

/** The NDJSON of a dataset as Separe has always written it: sorted by id, one line each, a final newline. */
const oldNdjson = (docs: Doc[]) => Buffer.from(docs.length ? sortedDocs(docs).map((d) => JSON.stringify(d)).join('\n') + '\n' : '')

/** A dataset whose NDJSON is longer than the longest string V8 can make, from one 1 MiB document repeated (≈ 1 MiB of memory). */
function overStringLimit(): { docs: Doc[]; bytes: number } {
  const big: Doc = { _id: 'big', _type: 'post', body: 'x'.repeat(1 << 20) }
  const n = Math.ceil(constants.MAX_STRING_LENGTH / (1 << 20)) + 2
  return { docs: Array(n).fill(big), bytes: n * (Buffer.byteLength(JSON.stringify(big)) + 1) }
}

test('NDJSON is written in bounded chunks, byte for byte as before, and read back across any chunk boundary', async () => {
  const docs: Doc[] = Array.from({ length: 3000 }, (_, i) => ({ _id: `doc-${String(i).padStart(5, '0')}`, _type: 'post', title: `Článok ${i} 🚀 „úvodzovky“`, n: i, nested: { a: [i, 'ß'] } }))
  const expected = oldNdjson(docs)
  const size = 16 * 1024
  const parts = [...ndjsonChunks(sortedDocs(docs), size)]
  assert.ok(parts.length > 10, 'many chunks')
  const longest = Math.max(...docs.map((d) => Buffer.byteLength(JSON.stringify(d)) + 1))
  for (const p of parts) assert.ok(p.length < 4 * size + longest, `a chunk stays near the chunk size (${p.length} bytes)`)
  assert.ok(Buffer.concat(parts).equals(expected), 'the same bytes as the NDJSON of a whole string')
  assert.equal(ndjsonBytes(docs), expected.length)
  assert.equal([...ndjsonChunks([])].length, 0, 'an empty dataset is an empty file')
  // Read back in pieces of 1 to 13 bytes: lines and multi-byte characters are cut anywhere.
  const few = sortedDocs(docs).slice(0, 100)
  assert.deepEqual(await readNdjsonDocs(chunks(oldNdjson(few), 1)), few, 'pieces of 1 byte')
  for (const step of [3, 13, 4096]) assert.deepEqual(await readNdjsonDocs(chunks(expected, step)), sortedDocs(docs), `pieces of ${step} bytes`)
  // A last line without a newline, blank lines and CRLF are read as before.
  assert.deepEqual((await readNdjsonDocs(chunks(Buffer.from('{"_id":"a","_type":"t"}\r\n\n{"_id":"b","_type":"t"}'), 5))).map((d) => d._id), ['a', 'b'])
  await assert.rejects(readNdjsonDocs(chunks(Buffer.from('{"_id":"a","_type":"t"}\n{oops\n'), 4), 'x.ndjson'), (e: SepareError) => e.code === 'invalid_ndjson' && /x\.ndjson:2:/.test(e.message))
  await assert.rejects(readNdjsonDocs(chunks(Buffer.from('{"_id":"a"}\n'))), (e: SepareError) => e.code === 'invalid_ndjson' && /_id and _type/.test(e.message))
  assert.equal(NDJSON_CHUNK, 1 << 20)
  assert.equal((core as Record<string, unknown>).toNdjson, undefined, 'no whole-dataset NDJSON writer is left')
  assert.equal((core as Record<string, unknown>).parseNdjson, undefined, 'no whole-dataset NDJSON reader is left')
})

test('a dataset larger than the longest possible string is written into an archive and read back line by line', async () => {
  const { docs, bytes } = overStringLimit()
  assert.ok(bytes > constants.MAX_STRING_LENGTH)
  // Into a tar entry (what an export and a snapshot download write), counted instead of kept.
  let written = 0, biggest = 0
  const tar = new TarWriter({ write: (c) => { written += c.byteLength; biggest = Math.max(biggest, c.byteLength) } })
  await tar.addChunks('data.ndjson', ndjsonBytes(docs), ndjsonChunks(docs))
  assert.ok(written > bytes && written < bytes + 1024, 'the whole entry went through')
  assert.ok(biggest <= 2 * NDJSON_CHUNK + 512, `no write held more than a chunk (${biggest} bytes)`)
  // Read back (what a restore and an import read), from a source that never holds more than one line.
  const line = Buffer.from(JSON.stringify(docs[0]) + '\n')
  const source = async function* () { for (let i = 0; i < docs.length; i++) yield line }
  let lines = 0, chars = 0
  await eachNdjsonLine(source(), (text) => { lines++; chars += text.length })
  assert.equal(lines, docs.length)
  assert.equal(chars + lines, bytes)
  // A tar entry refuses chunks that do not add up to the size it announced.
  const short = new TarWriter({ write: () => {} })
  await assert.rejects(short.addChunks('x', 10, [Buffer.from('12345')]), /changed size/)
})

test('a restore of a streamed snapshot equals its source; exports, downloads and imports keep every document', async () => {
  const app = hostedApp(mk('stream-snap'))
  const { project, ds } = await seedProject(app)
  // More documents than one chunk holds, with characters of every width.
  const more: Doc[] = Array.from({ length: 2500 }, (_, i) => ({ _id: `bulk-${i}`, _type: 'post', title: `Ťažký ${i} — 日本語 🙂`, views: i, body: [{ _type: 'block', _key: `b${i}`, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `s${i}`, text: 'ž'.repeat(400), marks: [] }] }] }))
  replaceDataset(app, project, ds, [...app.store.load(ds).values(), ...more], { author: 'test', kind: 'import' })
  const source = docsOf(app, project.id, 'production')
  assert.ok(source.length > 2500)
  const ops = dataops(app)

  const snap = await ops.snapshots.create(project.id, { datasets: ['production'], label: 'stream' })
  const m = await ops.snapshots.manifest(project.id, snap.id)
  const entry = m.datasets[0]
  const expected = oldNdjson(source)
  assert.equal(entry.sha256, createHash('sha256').update(expected).digest('hex'), 'the snapshot holds the same NDJSON as before (format unchanged)')
  assert.equal(entry.originalBytes, expected.length)

  // Restore into another dataset: the same documents (content; a restore gives new documents its own revision, and an
  // asset document the URL of the dataset it is in).
  const r = await ops.restore(project.id, snap.id, { datasets: ['production'], mapDatasets: { production: 'restored' }, author: 'test' })
  assert.equal(r.datasets[0].upserted, source.length)
  const restored = docsOf(app, project.id, 'restored')
  const same = (d: Doc) => { const { url: _u, ...rest } = d; return contentKey(rest as Doc) }
  assert.deepEqual(restored.map(same), source.map(same))
  // Restore over the source: nothing changes.
  const again = await ops.restore(project.id, snap.id, { datasets: ['production'], author: 'test' })
  assert.deepEqual([again.datasets[0].upserted, again.datasets[0].deleted, again.datasets[0].unchanged], [0, 0, source.length])

  // An export and a snapshot download read back as an import reads them.
  const exp = ops.export(project.id, { datasets: ['production'], kind: 'dataset' })
  const archive = await readArchive(chunks(await collect(exp.stream), 4093))
  await exp.done
  try { assert.deepEqual(sortedDocs(archive.datasets.get('')!).map(contentKey), source.map(contentKey)) } finally { archive.cleanup() }
  const dl = await ops.snapshots.exportSource(project.id, snap.id)
  try {
    const { stream, done } = streamExport(dl.source)
    const back = await readArchive(chunks(await collect(stream), 5003))
    const manifest = await done
    try {
      assert.deepEqual(sortedDocs(back.datasets.get('production')!).map(contentKey), source.map(contentKey))
      const d = manifest.datasets.find((x) => x.name === 'production')!
      assert.equal(d.documents, source.filter((x) => !isAssetDoc(x)).length)
      assert.equal(d.drafts, source.filter((x) => x._id.startsWith('drafts.')).length)
      assert.ok(manifest.assets.length >= 2, 'the asset files travel with the download')
    } finally { back.cleanup() }
  } finally { dl.cleanup() }
})

test('a corrupt or tampered snapshot is refused before its documents are used', async () => {
  const app = hostedApp(mk('stream-corrupt'))
  const { project } = await seedProject(app)
  const ops = dataops(app)
  const snap = await ops.snapshots.create(project.id, { datasets: ['production'] })
  const { target } = ops.snapshots.open(project.id, 'local')
  const m = await ops.snapshots.manifest(project.id, snap.id)
  const key = m.datasets[0].key
  // A valid NDJSON file that is not the one the manifest names: checksum mismatch.
  const { packNdjson } = await import('../src/dataops/snapshots.ts')
  const dir = mk('stream-corrupt-file')
  await packNdjson([{ _id: 'evil', _type: 'post', title: 'planted' }], m.datasets[0].compression ?? 'gzip', `${dir}/x`)
  await target.put(key, { file: `${dir}/x` })
  await assert.rejects(ops.restore(project.id, snap.id, { datasets: ['production'], mapDatasets: { production: 'r1' }, author: 't' }), (e: SepareError) => e.code === 'invalid_snapshot' && /Checksum mismatch/.test(e.message))
  // Bytes that are not NDJSON at all: still the checksum first (a corrupt snapshot, not a bad line).
  await packNdjson(['not a document'], m.datasets[0].compression ?? 'gzip', `${dir}/y`)
  await target.put(key, { file: `${dir}/y` })
  await assert.rejects(ops.snapshots.exportSource(project.id, snap.id), (e: SepareError) => e.code === 'invalid_snapshot')
  // A missing object.
  await target.delete(key)
  await assert.rejects(ops.restore(project.id, snap.id, { datasets: ['production'], mapDatasets: { production: 'r2' }, author: 't' }), (e: SepareError) => e.code === 'invalid_snapshot' && /missing/.test(e.message))
})
