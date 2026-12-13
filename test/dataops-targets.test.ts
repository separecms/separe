// WS-E backup targets: SigV4 vectors, a fake in-process S3 server, rclone via a fake binary, git with a bare remote,
// a deploy between two in-process Separe instances, and the removed kinds (azure, http).
import '../src/cli/local-server.ts' // TES-818: the data commands (sdk/cli/dataops.ts) run locally through it
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import { writeFileSync, readFileSync, chmodSync, rmSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { signV4, EMPTY_SHA256, sha256hex } from '../src/dataops/targets/sigv4.ts'
import { S3Target } from '../src/dataops/targets/s3.ts'
import { RcloneTarget } from '../src/dataops/targets/rclone.ts'
import { execLog } from '../src/dataops/targets/exec.ts'
import type { BackupTarget } from '../src/dataops/targets/types.ts'
import { datasetFolders, mergeDatasetFolders } from '../src/media/folders.ts' // TES-546
import { dataops } from '../src/dataops/service.ts'
import { loadMigration, runMigration } from '../src/dataops/migrate.ts'
import { remoteAdapter } from '../sdk/cli/dataops.ts'
import { serverRemote } from '../sdk/cli/remote.ts'
import { createHttpApp } from '../src/server/http.ts'
import { hostedApp, seedProject, docsOf, withoutRev, tmp } from './dataops-helpers.ts'

// The fake S3 and Separe servers listen on localhost: private target addresses need the opt-in (TES-212).
process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'

process.env.SEPARE_SECRET_KEY = 'targets-test-key-0123456789'
process.env.SEPARE_EXEC_LOG = '1'

const dirs: string[] = []
const mk = (p: string) => { const d = tmp(p); dirs.push(d); return d }
const closers: (() => unknown)[] = []
after(async () => { for (const c of closers) await c(); for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

function body(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => { const p: Buffer[] = []; req.on('data', (c) => p.push(c)); req.on('end', () => resolve(Buffer.concat(p))); req.on('error', reject) })
}
async function listen(handler: (req: IncomingMessage, res: ServerResponse, body: Buffer) => unknown, host = '127.0.0.1'): Promise<number> {
  const srv = createServer(async (req, res) => {
    try { await handler(req, res, await body(req)) } catch (e) { res.statusCode = 500; res.end(String((e as Error).stack)) }
  })
  await new Promise<void>((r) => srv.listen(0, host, () => r()))
  closers.push(() => new Promise((r) => srv.close(() => r(undefined))))
  return (srv.address() as { port: number }).port
}

/** Exercises any key/value target the same way. */
async function contract(t: BackupTarget, big?: number) {
  await t.put('a/b/one.txt', Buffer.from('one'))
  await t.put('a/two.txt', Buffer.from('two'))
  assert.equal(Buffer.from((await t.get('a/b/one.txt'))!).toString(), 'one')
  assert.equal(await t.get('a/missing.txt'), null)
  assert.equal(await t.exists('a/two.txt'), true)
  assert.equal(await t.exists('a/none.txt'), false)
  if (t.listable) assert.deepEqual((await t.list('a/')).map((i) => i.key).sort(), ['a/b/one.txt', 'a/two.txt'])
  const d = mk('contract')
  assert.equal(await t.getFile('a/two.txt', join(d, 'x', 'two.txt')), true)
  assert.equal(readFileSync(join(d, 'x', 'two.txt'), 'utf8'), 'two')
  assert.equal(await t.getFile('nope/x', join(d, 'nope')), false)
  if (big) {
    const f = join(d, 'big.bin')
    const buf = Buffer.alloc(big)
    for (let i = 0; i < buf.length; i += 4096) buf[i] = (i / 4096) % 251
    writeFileSync(f, buf)
    await t.put('big/file.bin', { file: f })
    assert.ok(Buffer.from((await t.get('big/file.bin'))!).equals(buf))
  }
  await t.delete('a/two.txt')
  await t.delete('a/never-existed.txt')
  assert.equal(await t.exists('a/two.txt'), false)
  const r = await t.test()
  assert.equal(r.ok, true, r.message)
}

// ------------------------------------------------------------------ SigV4
describe('SigV4', () => {
  // Official aws-sig-v4-test-suite vectors (credentials AKIDEXAMPLE, 2015-08-30T12:36:00Z, us-east-1, service "service").
  const creds = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' }
  const date = new Date('2015-08-30T12:36:00Z')
  const vectors: { name: string; method: string; path: string; query?: [string, string][]; headers?: Record<string, string>; body?: string; token?: string; sig: string }[] = [
    { name: 'get-vanilla', method: 'GET', path: '/', sig: '5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31' },
    { name: 'get-vanilla-query-order-key-case', method: 'GET', path: '/', query: [['Param2', 'value2'], ['Param1', 'value1']], sig: 'b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500' },
    { name: 'post-vanilla', method: 'POST', path: '/', sig: '5da7c1a2acd57cee7505fc6676e4e544621c30862966e37dddb68e92efbe5d6b' },
    { name: 'get-space-normalized', method: 'GET', path: '/example space/', sig: '652487583200325589f1fba4c7e578f72c47cb61beeca81406b39ddec1366741' },
    { name: 'get-unreserved', method: 'GET', path: '/-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', sig: '07ef7494c76fa4850883e2b006601f940f8a34d404d0cfa977f52a65bbf5f24f' },
    { name: 'get-utf8', method: 'GET', path: '/ሴ', sig: '8318018e0b0f223aa2bbf98705b62bb787dc9c0e678f255a891fd03141be5d85' },
    { name: 'get-header-value-trim', method: 'GET', path: '/', headers: { 'My-Header1': ' value1', 'My-Header2': ' "a   b   c"' }, sig: 'acc3ed3afb60bb290fc8d2dd0098b9911fcaa05412b367055dee359757a9c736' },
    { name: 'post-header-key-sort', method: 'POST', path: '/', headers: { 'My-Header1': 'value1' }, sig: 'c5410059b04c1ee005303aed430f6e6645f61f4dc9e1461ec8f8916fdf18852c' },
    { name: 'get-vanilla-with-session-token', method: 'GET', path: '/', token: '6e86291e8372ff2a2260956d9b8aae1d763fbf315fa00fa31553b73ebf194267', sig: '07ec1639c89043aa0e3e2de82b96708f198cceab042d4a97044c66dd9f74e7f8' },
    { name: 'post-x-www-form-urlencoded', method: 'POST', path: '/', body: 'Param1=value1', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': '13', 'X-Amz-Content-Sha256': '9095672bbd1f56dfc5b65f3e153adc8731a4a654192329106275f4c7b24d0b6e' }, sig: 'd3875051da38690788ef43de4db0d8f280229d82040bfac253562e56c3f20e0b' },
  ]
  for (const v of vectors) {
    test(`aws-sig-v4-test-suite: ${v.name}`, () => {
      const s = signV4({ method: v.method, host: 'example.amazonaws.com', path: v.path, query: v.query, headers: v.headers, payloadHash: v.body ? sha256hex(v.body) : EMPTY_SHA256,
        region: 'us-east-1', service: 'service', credentials: { ...creds, sessionToken: v.token }, date })
      assert.equal(s.signature, v.sig)
    })
  }
  test('S3 documentation example: GET object with Range', () => {
    const s = signV4({ method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', headers: { range: 'bytes=0-9', 'x-amz-content-sha256': EMPTY_SHA256 }, payloadHash: EMPTY_SHA256,
      region: 'us-east-1', service: 's3', credentials: { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' }, date: new Date('2013-05-24T00:00:00Z') })
    assert.equal(s.signature, 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41')
    assert.match(s.authorization, /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20130524\/us-east-1\/s3\/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=/)
  })
})

// ------------------------------------------------------------------ fake S3
const S3_CREDS = { accessKeyId: 'TESTKEY', secretAccessKey: 'test/secret+key' }
interface FakeS3 { port: number; objects: Map<string, Buffer>; requests: { method: string; host: string; path: string; style: 'path' | 'virtual' }[]; multipartCompleted: number }

async function fakeS3(bucket: string): Promise<FakeS3> {
  const state: FakeS3 = { port: 0, objects: new Map(), requests: [], multipartCompleted: 0 }
  const uploads = new Map<string, Map<number, Buffer>>()
  state.port = await listen((req, res, buf) => {
    const host = String(req.headers.host)
    const url = new URL(req.url!, `http://${host}`)
    // --- verify the SigV4 signature exactly like S3 would (recomputed from the received request)
    const auth = String(req.headers.authorization ?? '')
    const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([a-f0-9]{64})$/.exec(auth)
    const xml = (status: number, code: string) => { res.statusCode = status; res.setHeader('content-type', 'application/xml'); res.end(`<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`) }
    if (!m || m[1] !== S3_CREDS.accessKeyId) return xml(403, 'InvalidAccessKeyId')
    const signed = m[4].split(';')
    const headers: Record<string, string> = {}
    for (const h of signed) if (h !== 'host' && h !== 'x-amz-date') headers[h] = String(req.headers[h])
    const payload = String(req.headers['x-amz-content-sha256'])
    if (payload !== sha256hex(buf)) return xml(400, 'XAmzContentSHA256Mismatch')
    const virtual = host.startsWith(`${bucket}.`)
    const decodedPath = url.pathname.split('/').map(decodeURIComponent).join('/')
    const query = [...url.searchParams.entries()] as [string, string][]
    const d = String(req.headers['x-amz-date'])
    const expected = signV4({ method: req.method!, host, path: decodedPath, query, headers, payloadHash: payload, region: m[3], service: 's3', credentials: S3_CREDS,
      date: new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${d.slice(9, 11)}:${d.slice(11, 13)}:${d.slice(13, 15)}Z`) })
    if (expected.signature !== m[5]) return xml(403, 'SignatureDoesNotMatch')
    // --- route
    let key = virtual ? decodedPath.slice(1) : decodedPath.replace(new RegExp(`^/${bucket}/?`), '')
    if (!virtual && !decodedPath.startsWith(`/${bucket}`)) return xml(404, 'NoSuchBucket')
    state.requests.push({ method: req.method!, host, path: decodedPath, style: virtual ? 'virtual' : 'path' })
    key = key.replace(/^\//, '')
    const qp = url.searchParams
    if (req.method === 'GET' && !key && qp.get('list-type') === '2') {
      const prefix = qp.get('prefix') ?? ''
      const all = [...state.objects.keys()].filter((k) => k.startsWith(prefix)).sort()
      const start = Number(qp.get('continuation-token') ?? 0)
      const page = all.slice(start, start + 2) // tiny pages to exercise continuation
      const more = start + 2 < all.length
      res.setHeader('content-type', 'application/xml')
      return res.end(`<?xml version="1.0"?><ListBucketResult><Name>${bucket}</Name>${page.map((k) => `<Contents><Key>${k.replace(/&/g, '&amp;')}</Key><Size>${state.objects.get(k)!.length}</Size></Contents>`).join('')}<IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${start + 2}</NextContinuationToken>` : ''}</ListBucketResult>`)
    }
    if (req.method === 'POST' && qp.has('uploads')) { const id = `up-${uploads.size + 1}`; uploads.set(id, new Map()); return res.end(`<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`) }
    if (req.method === 'PUT' && qp.has('partNumber')) { uploads.get(qp.get('uploadId')!)!.set(Number(qp.get('partNumber')), buf); res.setHeader('etag', `"${createHash('md5').update(buf).digest('hex')}"`); return res.end() }
    if (req.method === 'POST' && qp.has('uploadId')) {
      const parts = uploads.get(qp.get('uploadId')!)!
      const nums = [...buf.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map((x) => Number(x[1]))
      if (nums.some((n, i) => n !== i + 1)) return xml(400, 'InvalidPartOrder')
      state.objects.set(key, Buffer.concat(nums.map((n) => parts.get(n)!)))
      state.multipartCompleted++
      return res.end('<CompleteMultipartUploadResult><Key>x</Key></CompleteMultipartUploadResult>')
    }
    if (req.method === 'DELETE' && qp.has('uploadId')) { uploads.delete(qp.get('uploadId')!); res.statusCode = 204; return res.end() }
    if (req.method === 'PUT') { state.objects.set(key, buf); return res.end() }
    if (req.method === 'GET' || req.method === 'HEAD') { const o = state.objects.get(key); if (!o) return xml(404, 'NoSuchKey'); res.setHeader('content-length', o.length); return res.end(req.method === 'GET' ? o : undefined) }
    if (req.method === 'DELETE') { state.objects.delete(key); res.statusCode = 204; return res.end() }
    xml(400, 'Unsupported')
  }, '::')
  return state
}

describe('S3-compatible target (fake server)', () => {
  test('path-style: object contract, listing pagination, multipart > threshold', async () => {
    const s3 = await fakeS3('backups')
    const t = new S3Target({ endpoint: `http://127.0.0.1:${s3.port}`, region: 'eu-central-1', bucket: 'backups', prefix: 'site-a', multipartThreshold: 6 * 1024 * 1024, partSizeMb: 5 }, S3_CREDS)
    assert.equal(t.pathStyle, true)
    await contract(t, 12 * 1024 * 1024 + 123)
    assert.equal(s3.multipartCompleted, 1)
    assert.ok([...s3.objects.keys()].every((k) => k.startsWith('site-a/')))
    assert.ok(s3.requests.every((r) => r.style === 'path'))
    await assert.rejects(new S3Target({ endpoint: `http://127.0.0.1:${s3.port}`, bucket: 'backups' }, { accessKeyId: 'TESTKEY', secretAccessKey: 'wrong' }).put('x', Buffer.from('x')), /SignatureDoesNotMatch/)
  })

  test('virtual-hosted style (bucket.localhost) and a full snapshot → disaster recovery on a fresh server', async () => {
    const s3 = await fakeS3('vbucket')
    const t = new S3Target({ endpoint: `http://localhost:${s3.port}`, region: 'us-east-1', bucket: 'vbucket', forcePathStyle: false }, S3_CREDS)
    assert.equal(t.pathStyle, false)
    assert.equal(t.location('k/x.txt').host, `vbucket.localhost:${s3.port}`)
    await t.put('hello.txt', Buffer.from('hi'))
    assert.ok(s3.requests.some((r) => r.style === 'virtual'))

    const app = hostedApp(mk('s3-app'))
    const { project } = await seedProject(app, { id: 's3proj01' })
    const ops = dataops(app)
    process.env.S3_TEST_SECRET = S3_CREDS.secretAccessKey
    const target = ops.createTarget(project.id, { name: 'r2', kind: 's3', encrypt: true, config: { endpoint: `http://127.0.0.1:${s3.port}`, bucket: 'vbucket', prefix: 'separe', accessKeyId: 'TESTKEY', secretAccessKey: 'env:S3_TEST_SECRET', forcePathStyle: true } })
    assert.equal((await ops.testTarget(project.id, target.id)).ok, true)
    const snap = await ops.snapshots.create(project.id, { target: 'r2', label: 'offsite' })
    assert.ok([...s3.objects].filter(([k]) => k.startsWith('separe/')).every(([, b]) => b.subarray(0, 6).toString() === 'TSENC1'), 'encrypted at rest')
    // Fresh server: same project id, empty database; the target is re-added and rescanned.
    const fresh = hostedApp(mk('s3-fresh'))
    const p2 = fresh.admin.createProject({ id: 's3proj01', name: 'Recovered' })
    dataops(fresh).createTarget(p2.id, { name: 'r2', kind: 's3', encrypt: true, config: { endpoint: `http://127.0.0.1:${s3.port}`, bucket: 'vbucket', prefix: 'separe', accessKeyId: 'TESTKEY', secretAccessKey: 'env:S3_TEST_SECRET', forcePathStyle: true } })
    assert.deepEqual((await dataops(fresh).snapshots.list(p2.id, { target: 'r2', rescan: true })).map((s) => s.id), [snap.id])
    const r = await dataops(fresh).restore(p2.id, snap.id, { target: 'r2', author: 't' })
    assert.equal(r.assetsDownloaded, 2)
    for (const ds of ['production', 'staging']) assert.deepEqual(withoutRev(docsOf(fresh, p2.id, ds)), withoutRev(docsOf(app, project.id, ds))) // TES-610: a restore writes new revisions
    assert.deepEqual(fresh.schemas.get(p2.id).def, app.schemas.get(project.id).def)
  })
})

// ------------------------------------------------------------------ kinds
describe('target kinds', () => {
  test('the kinds a project can use; an unknown kind is refused', async () => {
    const app = hostedApp(mk('kinds'))
    const { project } = await seedProject(app)
    const ops = dataops(app)
    assert.deepEqual(ops.kinds().map((k) => k.kind).sort(), ['ftp', 'local', 'rclone', 's3', 'separe', 'sftp'])
    for (const kind of ['azure', 'http', 'rsync']) assert.throws(() => ops.createTarget(project.id, { name: `x-${kind}`, kind, config: {} }), (e: any) => e.status === 400 && /Unknown target kind/.test(e.message))
  })
})

// ------------------------------------------------------------------ rclone (fake binary)
describe('rclone target', () => {
  test('copyto / lsf / deletefile through a fake rclone binary', async () => {
    const d = mk('rclone')
    const root = join(d, 'remote')
    mkdirSync(root)
    const bin = join(d, 'fake-rclone')
    writeFileSync(bin, `#!/usr/bin/env node
// Minimal rclone stand-in: "fake:" maps to FAKE_RCLONE_ROOT. Exit 3 = directory not found, 4 = file not found.
const fs = require('node:fs'), path = require('node:path')
const args = process.argv.slice(2)
let cfg = null
if (args[0] === '--config') { cfg = args[1]; args.splice(0, 2) }
if (cfg !== ${JSON.stringify(join(d, 'rclone.conf'))}) { console.error('wrong config ' + cfg); process.exit(1) }
while (['--retries', '--low-level-retries', '--contimeout'].includes(args[0])) args.splice(0, 2) // the connection test's quick flags
const cmd = args.shift()
const rest = args.filter((a) => a !== '--')
const root = ${JSON.stringify(root)}
const local = (r) => { if (!r.startsWith('fake:')) return null; return path.join(root, r.slice(5)) }
try {
  if (cmd === 'copyto') {
    const [src, dst] = rest
    const from = local(src) ?? src, to = local(dst) ?? dst
    if (!fs.existsSync(from)) { console.error('object not found'); process.exit(4) }
    fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to)
  } else if (cmd === 'lsf') {
    const target = local(rest[rest.length - 1])
    if (!fs.existsSync(target)) { console.error('directory not found'); process.exit(3) }
    if (fs.statSync(target).isFile()) { console.log(path.basename(target)); process.exit(0) }
    const walk = (dir, pre) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (e.isDirectory()) walk(path.join(dir, e.name), pre + e.name + '/'); else console.log(fs.statSync(path.join(dir, e.name)).size + ';' + pre + e.name) } }
    walk(target, '')
  } else if (cmd === 'deletefile') {
    const t = local(rest[0]); if (!fs.existsSync(t)) { console.error('object not found'); process.exit(4) } fs.rmSync(t)
  } else { console.error('unknown ' + cmd); process.exit(1) }
} catch (e) { console.error(String(e)); process.exit(1) }
`)
    chmodSync(bin, 0o755)
    writeFileSync(join(d, 'rclone.conf'), '[fake]\ntype = local\n')
    execLog.length = 0
    await contract(new RcloneTarget({ remote: 'fake:backups/separe', binary: bin, configFile: join(d, 'rclone.conf') }))
    assert.ok(execLog.every((e) => e.bin === bin && e.args[0] === '--config' && e.args.includes('--')))
    assert.throws(() => new RcloneTarget({ remote: 'fake:backups;rm -rf ~' }), /remote must look like/)
  })
})

// ------------------------------------------------------------------ remote Separe (deploy)
describe('remote Separe target (two in-process instances)', () => {
  test('deploy local → production with dry run, incremental assets and remote safety snapshot', async () => {
    // Production server
    const prod = hostedApp(mk('prod'), 'http://prod.test')
    const prodProject = prod.admin.createProject({ id: 'liveprod', name: 'Production site' })
    const prodToken = prod.admin.createToken({ projectId: prodProject.id, label: 'deploy', permissions: ['admin'] }).secret
    const readToken = prod.admin.createToken({ projectId: prodProject.id, label: 'read', permissions: ['content:read'] }).secret
    const prodHttp = createHttpApp(prod)
    const server = serve({ fetch: prodHttp.fetch, port: 0, hostname: '127.0.0.1' })
    await new Promise((r) => server.once('listening', r))
    closers.push(() => new Promise((r) => server.close(() => r(undefined))))
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    // Local/staging instance
    const local = hostedApp(mk('local'))
    const { project, ctx, ds: localDs, imageId } = await seedProject(local)
    // TES-546: a media folder with the image in it travels with the copy.
    mergeDatasetFolders(local, localDs.id, [{ id: 'fld_deploy1', parent: null, name: 'Deploy' }])
    local.content.mutate(ctx, [{ patch: { id: imageId, set: { folder: 'fld_deploy1' } } }])
    const ops = dataops(local)
    assert.throws(() => ops.createTarget(project.id, { name: 'prod', kind: 'separe', config: { url, projectId: 'liveprod' } }), /required/)
    ops.createTarget(project.id, { name: 'weak', kind: 'separe', config: { url, projectId: 'liveprod', token: readToken } })
    assert.match((await ops.testTarget(project.id, 'weak')).message, /admin/)
    ops.createTarget(project.id, { name: 'prod', kind: 'separe', config: { url, projectId: 'liveprod', token: prodToken } })
    assert.equal((await ops.testTarget(project.id, 'prod')).ok, true)

    const dry = await ops.copyToServer(project.id, 'prod', { dryRun: true })
    assert.equal(dry.dryRun, true)
    assert.equal(dry.remote.datasets.find((d: any) => d.dataset === 'production').diff.added, docsOf(local, project.id, 'production').length)
    assert.equal(prod.admin.datasets(prodProject.id).length, 1, 'dry run writes nothing remotely')

    const first = await ops.copyToServer(project.id, 'prod', {})
    assert.equal(first.remote.schema, 'restored')
    assert.ok(first.remote.safetySnapshot, 'the remote takes its own safety snapshot')
    for (const ds of ['production', 'staging']) {
      const remoteDocs = withoutRev(docsOf(prod, 'liveprod', ds)).map(({ url: _u, ...d }) => d) // TES-610: new revisions on the remote
      const localDocs = withoutRev(docsOf(local, project.id, ds)).map(({ url: _u, ...d }) => d)
      assert.deepEqual(remoteDocs, localDocs, ds)
    }
    const asset = docsOf(prod, 'liveprod', 'production').find((d) => d._type === 'separe.imageAsset')!
    assert.match(String(asset.url), /^http:\/\/prod\.test\/images\/liveprod\/production\//)
    const img = await prodHttp.request(`http://prod.test/images/liveprod/production/${String(asset.path).split('/')[1]}`)
    assert.equal(img.status, 200)
    assert.deepEqual(prod.schemas.get('liveprod').def, local.schemas.get(project.id).def)
    assert.deepEqual(datasetFolders(prod, prod.dataset(prod.project('liveprod'), 'production').id).map((f) => f.name), ['Deploy'])
    assert.equal(docsOf(prod, 'liveprod', 'production').find((d) => d._id === imageId)!.folder, 'fld_deploy1')

    // Second deploy: only changed content travels; assets are already there.
    local.content.mutate(ctx, [{ patch: { id: 'post-1', set: { title: 'Updated title' } } }])
    const second = await ops.copyToServer(project.id, 'prod', { datasets: ['production'] })
    const snapRow = ops.store.snapshot(project.id, second.snapshotId, ops.store.target(project.id, 'prod')!.id)!
    assert.equal(snapRow.kind, 'deploy')
    assert.equal(second.remote.datasets[0].upserted, 1)
    assert.equal(docsOf(prod, 'liveprod', 'production').find((d) => d._id === 'post-1')!.title, 'Updated title')
    assert.ok((await dataops(prod).snapshots.list('liveprod')).some((s) => s.kind === 'safety'))

    // Remote migration through the REST API (CLI --url mode).
    const def = await loadMigration(join(import.meta.dirname, 'fixtures', 'migrations', 'shout-titles.js'))
    const sum = await runMigration(def, remoteAdapter(serverRemote({ url, project: 'liveprod', token: prodToken })!), { dataset: 'production' })
    assert.equal(sum.errors.length, 0, JSON.stringify(sum.errors))
    assert.ok(sum.snapshot)
    assert.equal(docsOf(prod, 'liveprod', 'production').find((d) => d._id === 'post-1')!.title, 'UPDATED TITLE')
  })
})

// ------------------------------------------------------------------ encrypted local target
describe('encrypted snapshots', () => {
  test('objects on the target are AES-256-GCM encrypted and restore transparently', async () => {
    const app = hostedApp(mk('enc'))
    const { project, ctx } = await seedProject(app)
    const ops = dataops(app)
    const dir = mk('enc-target')
    ops.createTarget(project.id, { name: 'vault', kind: 'local', encrypt: true, config: { path: dir, passphrase: 'correct horse battery staple' } })
    const snap = await ops.snapshots.create(project.id, { target: 'vault' })
    const manifest = readFileSync(join(dir, 'snapshots', snap.id, 'manifest.json'))
    assert.equal(manifest.subarray(0, 6).toString(), 'TSENC2')
    assert.ok(!manifest.includes(Buffer.from('separe-snapshot')))
    for (const f of readdirSync(join(dir, 'blobs', 'images'))) assert.equal(readFileSync(join(dir, 'blobs', 'images', f)).subarray(0, 6).toString(), 'TSENC2')
    app.content.mutate(ctx, [{ delete: { id: 'post-2' } }])
    await ops.restore(project.id, snap.id, { target: 'vault', author: 't' })
    assert.ok(docsOf(app, project.id, 'production').some((d) => d._id === 'post-2'))
  })
})
