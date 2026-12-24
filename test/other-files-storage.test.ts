// TES-587: `separe-server storage move --to s3` moves the files of every file source, not only library assets: comment
// attachments (private/<pid>/comments/…), form uploads and files of private documents (private/<pid>/…) go with the
// media library, and a server on S3 serves each of them through Attachments afterwards. The S3 server is a small fake
// in a child process (the synchronous S3 calls block the main thread, so it cannot live there).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import { migrateMedia } from '../src/store/migrate.ts'
import { S3BlobStorage } from '../src/media/s3-blobs.ts'
import { App } from '../src/server/context.ts'
import { loadConfig } from '../src/config.ts'
import { otherFiles } from '../src/files/service.ts'
import { systemAccess } from '../src/dataops/core.ts'

const FAKE_S3 = `
const http = require('node:http')
const objects = new Map()
const server = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const url = new URL(req.url, 'http://x')
    const parts = decodeURIComponent(url.pathname).split('/').filter(Boolean)
    const key = parts.slice(1).join('/')
    if (req.method === 'GET' && !key && url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') || ''
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort()
      res.setHeader('content-type', 'application/xml')
      return res.end('<ListBucketResult>' + keys.map((k) => '<Contents><Key>' + k.replace(/&/g, '&amp;') + '</Key><Size>' + objects.get(k).body.length + '</Size><LastModified>' + objects.get(k).at + '</LastModified></Contents>').join('') + '<IsTruncated>false</IsTruncated></ListBucketResult>')
    }
    if (req.method === 'PUT' && !key) return res.end()
    if (req.method === 'PUT') { objects.set(key, { body: Buffer.concat(chunks), at: new Date().toISOString() }); return res.end() }
    const o = objects.get(key)
    if (req.method === 'DELETE') { objects.delete(key); res.statusCode = 204; return res.end() }
    if (!o) { res.statusCode = 404; res.setHeader('content-type', 'application/xml'); return res.end('<Error><Code>NoSuchKey</Code></Error>') }
    res.setHeader('content-length', o.body.length)
    res.end(req.method === 'GET' ? o.body : undefined)
  })
})
server.listen(0, '127.0.0.1', () => console.log('PORT ' + server.address().port))
`

const tmp = mkdtempSync(join(tmpdir(), 'separe-files-s3-'))
let child: ChildProcess | null = null
test.after(() => { child?.kill(); rmSync(tmp, { recursive: true, force: true }) })

async function startFakeS3(): Promise<number> {
  writeFileSync(join(tmp, 'fake-s3.cjs'), FAKE_S3)
  child = spawn(process.execPath, [join(tmp, 'fake-s3.cjs')], { stdio: ['ignore', 'pipe', 'inherit'] })
  return new Promise((resolve, reject) => {
    child!.stdout!.on('data', (d: Buffer) => { const m = /PORT (\d+)/.exec(String(d)); if (m) resolve(Number(m[1])) })
    child!.on('error', reject)
  })
}

test('storage move to S3 takes every source\'s files; Attachments serves them from the bucket', async () => {
  const h = await securityHarness()
  try {
    const { call, pid } = h
    const P = `/p/${pid}/v1`
    await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
      { name: 'page', type: 'document', options: { comments: true }, fields: [{ name: 'title', type: 'string' }] },
      { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'scan', type: 'file' }] },
      { name: 'application', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'email' }, { name: 'cv', type: 'file' }], form: { enabled: true, accept: 'application/pdf', maxFiles: 1 } },
    ] } } })
    setInstanceModules(h.app, onlyModules(['workspace.comments', 'forms']), { replace: true })
    const png = new Uint8Array(await sharp({ create: { width: 30, height: 20, channels: 3, background: '#2b3fd8' } }).png().toBuffer())
    const pdf = (t: string) => new TextEncoder().encode(`%PDF-1.4\n% ${t}\ntrailer<<>>\n%%EOF\n`)
    await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'p1', _type: 'page', title: 'Home' } }] } })
    const att = (await call('POST', `${P}/comments/production/attachments?documentId=p1&filename=shot.png`, { raw: png as never, headers: { 'content-type': 'application/octet-stream' } })).json.attachment.id
    assert.equal((await call('POST', `${P}/comments/production`, { body: { documentId: 'p1', body: 'See this', attachments: [att] } })).status, 201)
    const fd = new FormData()
    fd.set('email', 'ana@example.com'); fd.set('cv', new File([pdf('cv') as BlobPart], 'cv.pdf', { type: 'application/pdf' }))
    assert.equal((await call('POST', `${P}/forms/production/application`, { anonymous: true, raw: fd as never, headers: { 'x-forwarded-for': '203.0.113.5' } })).status, 201)
    const memo = (await call('POST', `${P}/assets/files/production?filename=memo.pdf&private=true`, { raw: pdf('memo') as never, headers: { 'content-type': 'application/pdf' } })).json.document._id
    await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'm1', _type: 'memo', title: 'Memo', scan: { _type: 'file', asset: { _type: 'reference', _ref: memo } } } }] } })
    const lib = await call('POST', `${P}/assets/images/production?filename=logo.png`, { raw: png as never, headers: { 'content-type': 'image/png' } })
    assert.equal(lib.status, 201)
    const listed = (await call('GET', `/v1/projects/${pid}/files`)).json.files as { id: string; source: string; size: number }[]
    assert.deepEqual([...new Set(listed.map((f) => f.source))].sort(), ['comments', 'forms', 'private'])

    const port = await startFakeS3()
    const s3 = { endpoint: `http://127.0.0.1:${port}`, bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'us-east-1', forcePathStyle: true, prefix: 'site/' }
    const dry = await migrateMedia({ from: `local:${join(h.dir, 'blobs')}`, s3, cacheDir: join(tmp, 'cache-dry'), dryRun: true })
    assert.equal(dry.uploaded, 0)
    const r = await migrateMedia({ from: `local:${join(h.dir, 'blobs')}`, s3, cacheDir: join(tmp, 'cache') })
    assert.equal(r.ok, true, JSON.stringify(r.missing))
    const keys = (await new S3BlobStorage(s3, join(tmp, 'cache-list')).list('')).map((o) => o.key)
    assert.ok(keys.some((k) => k.startsWith(`private/${pid}/comments/`)), 'comment attachments moved')
    assert.ok(keys.filter((k) => new RegExp(`^private/${pid}/[a-f0-9]{40}\\.pdf$`).test(k)).length >= 2, 'form uploads and private document files moved')
    assert.ok(keys.some((k) => k.startsWith(`${pid}/images/`)), 'library images moved')

    // A server on S3 (an empty local cache) serves every source's file from the bucket.
    const app2 = new App(loadConfig({ dataDir: h.dir, publicUrl: 'http://cms.test', s3: { ...s3 } }))
    try {
      const svc = otherFiles(app2)
      const project = app2.project(pid)
      for (const f of listed) {
        const l = await svc.locate(project, systemAccess(pid), f.id)
        const body = await svc.open(l)
        const bytes = 'bytes' in body ? body.bytes : readFileSync(body.path)
        assert.equal(bytes.byteLength, f.size, f.id)
      }
      const scan = await (await import('../src/files/orphans.ts')).scanOrphans(app2, pid)
      assert.equal(scan!.orphanCount, 0, 'every moved private file is referenced on the new storage')
      assert.ok(scan!.blobs >= 3)
    } finally { (app2.blobs as S3BlobStorage).close?.() }
  } finally { h.cleanup() }
})
