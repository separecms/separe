// TES-678: the mechanisms that had several copies (src/lib/sleep.ts, http-retry.ts, signed-url.ts, …).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sleep } from '../src/lib/sleep.ts'
import { fetchWithRetry, retryAfterMs } from '../src/lib/http-retry.ts'
import { checkUrlSignature, urlSignature, withSignature, type UrlSigning } from '../src/lib/signed-url.ts'
import { signPrivateUrl, verifyPrivateUrl } from '../src/forms/signed.ts'
import { mediaSignature } from '../src/media/private.ts'
import { CommentAttachments } from '../src/workspace/attachments.ts'
import { OtherFiles } from '../src/files/service.ts'
import { workUnderLease } from '../src/lib/leased-work.ts'
import { decryptStream } from '../src/backups/codec.ts'
import { decryptObject, encryptObject, resetSnapshotKeys } from '../src/dataops/crypto.ts'

process.env.SEPARE_SECRET_KEY = 'tes-678-fixture-secret-0123456789abcdef' // the signed-URL fixtures below were made with it

test('sleep waits at least the given time; unref does not change when it resolves', async () => {
  for (const o of [{}, { unref: true }]) {
    const t0 = performance.now()
    await sleep(20, o)
    assert.ok(performance.now() - t0 >= 15)
  }
})

test('fetchWithRetry: retries the statuses of the policy, returns the last answer, discards the bodies it drops', async () => {
  const answers = [503, 429, 200]
  const got: Response[] = []
  const f = async () => { const r = new Response('x', { status: answers[got.length] }); got.push(r); return r }
  const delays: [number, number | null][] = []
  const res = await fetchWithRetry(f, 'https://x.test', {}, { retries: 3, timeoutMs: 1000, retryStatus: (s) => s >= 500 || s === 429, delayMs: (a, r) => { delays.push([a, r?.status ?? null]); return 1 } })
  assert.equal(res.status, 200)
  assert.deepEqual(got.map((r) => r.status), [503, 429, 200])
  assert.deepEqual(delays, [[0, 503], [1, 429]])
  assert.ok(got[0].bodyUsed && got[1].bodyUsed, 'the dropped answers were cancelled')
  assert.equal(await res.text(), 'x')

  let n = 0
  const always503 = async () => { n++; return new Response('busy', { status: 503 }) }
  const last = await fetchWithRetry(always503, 'https://x.test', {}, { retries: 2, timeoutMs: 1000, retryStatus: (s) => s === 503, delayMs: () => 1 })
  assert.equal(last.status, 503, 'a retryable status is returned once the attempts are used up')
  assert.equal(n, 3)
  assert.equal(await last.text(), 'busy')

  n = 0
  const notRetried = await fetchWithRetry(async () => { n++; return new Response('', { status: 501 }) }, 'https://x.test', {}, { retries: 2, timeoutMs: 1000, retryStatus: (s) => s === 503, delayMs: () => 1 })
  assert.equal(notRetried.status, 501)
  assert.equal(n, 1)
})

test('fetchWithRetry: network errors are retried and the last one thrown; an aborted request is not retried', async () => {
  let n = 0
  const down = async () => { n++; throw new Error(`down ${n}`) }
  const delays: (number | null)[] = []
  await assert.rejects(fetchWithRetry(down, 'https://x.test', {}, { retries: 2, timeoutMs: 1000, retryStatus: () => true, delayMs: (_a, r) => { delays.push(r ? r.status : null); return 1 } }), /down 3/)
  assert.deepEqual(delays, [null, null])

  n = 0
  const ac = new AbortController()
  const aborting = async (_u: string, init: RequestInit) => { n++; ac.abort(); init.signal!.throwIfAborted(); return new Response('') }
  await assert.rejects(fetchWithRetry(aborting, 'https://x.test', { signal: ac.signal }, { retries: 3, timeoutMs: 1000, retryStatus: () => true, delayMs: () => 1 }))
  assert.equal(n, 1)

  const hangs = (_u: string, init: RequestInit) => new Promise<Response>((_r, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))
  await assert.rejects(fetchWithRetry(hangs, 'https://x.test', {}, { retries: 1, timeoutMs: 20, retryStatus: () => true, delayMs: () => 1 }), { name: 'TimeoutError' })
})

test('retryAfterMs reads the delay form in seconds, capped; absent, zero or a date is null', () => {
  const r = (v?: string) => new Response('', { status: 429, headers: v === undefined ? {} : { 'retry-after': v } })
  assert.equal(retryAfterMs(r('3'), 20_000), 3000)
  assert.equal(retryAfterMs(r('120'), 20_000), 20_000)
  assert.equal(retryAfterMs(r(), 20_000), null)
  assert.equal(retryAfterMs(r('0'), 20_000), null)
  assert.equal(retryAfterMs(r('Wed, 21 Oct 2026 07:28:00 GMT'), 20_000), null)
})

// ------------------------------------------------------------------------------------------------ signed URLs
// Made by the code before TES-678 (each caller had its own copy) with the secret above at now = NOW: links already
// handed out (emails, API answers) must keep verifying.
const NOW = 1_800_000_000_000
const config = { publicUrl: 'https://cms.test', dataDir: '/nonexistent-tes-678' } as any
const app = { config } as any
const OLD = {
  forms: `https://cms.test/files/private/acme/${'a'.repeat(40)}.pdf?exp=1800000300&sig=vP0n7kEvm8fV7K-W7SLpqGUBIzU5SUWxbB09qBzZRXY`,
  media: 'ROqtVCHdo-VgBZ9zqRxceB5oEn9ND7Gm3BlBBpjSG3U',
  comment: 'https://cms.test/p/acme/v1/comments/production/attachments/att1?exp=1800003600&sig=yEv6aMAv_w2UksxNYav_MMJ0-y0Uj-0JxccOWPny5BA',
  files: 'https://cms.test/v1/projects/acme/files/file1/content?exp=1800003600&sig=CkN5HAdn6u8kspHqLWsTpT386s8x3n3Szjo2F5XoHl8',
}
const q = (url: string) => { const u = new URL(url); return [u.searchParams.get('exp') ?? undefined, u.searchParams.get('sig') ?? undefined] as const }
const row = (id: string) => ({ id, mime: 'application/pdf', name: 'x.pdf', size: 1, created_at: 'x' }) as any

test('signed URLs: every caller makes the same URL as before, and the old URLs verify', () => {
  const file = `${'a'.repeat(40)}.pdf`
  assert.equal(signPrivateUrl(config, 'acme', file, 300, NOW).url, OLD.forms)
  assert.equal(verifyPrivateUrl(config, 'acme', file, ...q(OLD.forms), NOW), 'ok')
  const media = `${'b'.repeat(40)}-10x10.png`
  assert.equal(mediaSignature(app, 'images', 'acme', 'secret', media, 1_800_003_600), OLD.media)
  assert.equal(checkUrlSignature({ purpose: 'media-url', maxTtlS: 86_400 }, `images/acme/secret/${media}`, '1800003600', OLD.media, NOW), 'ok')
  const att = new CommentAttachments(app)
  assert.equal(att.view('acme', 'production', row('att1'), NOW).url, OLD.comment)
  assert.equal(att.verify('acme', 'production', 'att1', ...q(OLD.comment), NOW), 'ok')
  const files = new OtherFiles(app)
  assert.equal(files.sign('acme', 'file1', NOW).url, OLD.files)
  assert.equal(files.verify('acme', 'file1', ...q(OLD.files), NOW), 'ok')
})

test('signed URLs: a signature for one purpose never verifies for another, even for the same resource', () => {
  const purposes = ['signed-url', 'media-url', 'comment-attachment', 'other-files']
  const exp = Math.floor(NOW / 1000) + 600
  for (const a of purposes) {
    const sig = urlSignature({ purpose: a, maxTtlS: 3600 }, 'acme/production/x', exp)
    for (const b of purposes) assert.equal(checkUrlSignature({ purpose: b, maxTtlS: 3600 }, 'acme/production/x', String(exp), sig, NOW), a === b ? 'ok' : 'invalid', `${a} → ${b}`)
  }
  // Through the callers: a comment attachment's signature does not open a file of the same id, and the reverse.
  const [exp1, sig1] = q(new CommentAttachments(app).view('acme', 'production', row('x1'), NOW).url)
  assert.equal(new OtherFiles(app).verify('acme', 'x1', exp1, sig1, NOW), 'invalid')
  const [exp2, sig2] = q(new OtherFiles(app).sign('acme', 'x1', NOW).url)
  assert.equal(new CommentAttachments(app).verify('acme', 'production', 'x1', exp2, sig2, NOW), 'invalid')
})

test('signed URLs: expiry, tampering, too far ahead, missing and malformed parameters', () => {
  const s: UrlSigning = { purpose: 'tes-678-test', maxTtlS: 3600 }
  const nowS = Math.floor(NOW / 1000)
  const exp = nowS + 600
  const sig = urlSignature(s, 'acme/file', exp)
  assert.equal(checkUrlSignature(s, 'acme/file', String(exp), sig, NOW), 'ok')
  assert.equal(checkUrlSignature(s, 'acme/file', String(exp), sig, exp * 1000), 'ok', 'valid through its last second')
  assert.equal(checkUrlSignature(s, 'acme/file', String(exp), sig, (exp + 1) * 1000), 'expired')
  assert.equal(checkUrlSignature(s, 'acme/other', String(exp), sig, NOW), 'invalid', 'another resource')
  assert.equal(checkUrlSignature(s, 'acme/file', String(exp + 1), sig, NOW), 'invalid', 'a moved expiry')
  assert.equal(checkUrlSignature(s, 'acme/file', String(nowS - 10), sig, NOW), 'invalid', 'a moved expiry in the past is invalid, not expired')
  const flipped = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1)
  assert.equal(checkUrlSignature(s, 'acme/file', String(exp), flipped, NOW), 'invalid', 'a changed signature')
  const far = nowS + 3600 + 61
  assert.equal(checkUrlSignature(s, 'acme/file', String(far), urlSignature(s, 'acme/file', far), NOW), 'invalid', 'further ahead than maxTtlS plus a minute')
  const edge = nowS + 3600 + 60
  assert.equal(checkUrlSignature(s, 'acme/file', String(edge), urlSignature(s, 'acme/file', edge), NOW), 'ok')
  assert.equal(checkUrlSignature(s, 'acme/file', undefined, undefined, NOW), 'missing')
  assert.equal(checkUrlSignature(s, 'acme/file', '', '', NOW), 'missing')
  assert.equal(checkUrlSignature(s, 'acme/file', String(exp), undefined, NOW), 'invalid')
  assert.equal(checkUrlSignature(s, 'acme/file', undefined, sig, NOW), 'invalid')
  assert.equal(checkUrlSignature(s, 'acme/file', `${exp}.0`, sig, NOW), 'invalid')
  assert.equal(checkUrlSignature(s, 'acme/file', String(exp), `${sig}=`, NOW), 'invalid')
  assert.equal(checkUrlSignature(s, 'acme/file', String(exp), sig.slice(1), NOW), 'invalid')
})

// ------------------------------------------------------------------------------------------------ archive encryption
// Written by the code before TES-678 moved the archive key to src/lib/archive-key.ts (server backup stream, snapshot
// objects with SEPARE_SECRET_KEY and with a passphrase): a backup made then must stay restorable.
const ARCHIVE_PLAIN = 'TES-678 archive fixture: a backup made before the shared module must stay restorable.\n'
const ARCHIVE_PASS = 'fixture passphrase for TES-678'
const OLD_ARCHIVES = {
  SEPAREBK: 'U0VQQVJFQksBDwgBqpTGBUTKAwHsfAIFN0d3tvvfQMSyLSbLAAAAVsO9f6gcFE288vueiZH1zLnFIgMBMkP0kfTJxaxj+lRgteB8nYjkQG/wV5nuPROgQdNZBowaFDRxL4MyCVWY4pN1lqrUrtWVQ9mSR9uYE4DxY0ySQDlg+T1dtPyfbatLmWqqSiR+HA==',
  TSENC1: 'VFNFTkMx6F4jR8ZaVgrmlLuXlW+ceh4CYtblQBibrNDPKhe8SvI8P8M1tG+Oy1iLaDmzWKCT9wl1Lc4MFkDjMi/XKVB8oXtnrfwcJ+40czo14VqoMieARKv8R7QsLNOhK3BhGOJwbFkyn0eKXhOuzghkgAY1l0z5',
  TSENC2: 'VFNFTkMyDwgBQFRc5hgMf+ObMviTyKkhjNN2jpbVRCe6or+InanZIuUD7q7iv5paLpeA3Qvf6mXLCymz3S8NJ4IgC+ea5bYqgkAAiGDqMYz55SkSKDUqx/zvg6RvDwLymBiKpThM9cdw8bE811eeO3GybtBk/jcTHUBJ9y6NXR5WpZAHVuFOIGToLg==',
}
const decryptArchive = async (b64: string, pass: string) => {
  const out: Buffer[] = []
  const t = decryptStream(pass)
  t.on('data', (c: Buffer) => out.push(c))
  await new Promise<void>((resolve, reject) => { t.on('end', resolve); t.on('error', reject); t.end(Buffer.from(b64, 'base64')) })
  return Buffer.concat(out).toString()
}

test('archives written before TES-678 still decrypt: a server backup and snapshot objects of both formats', async () => {
  assert.equal(await decryptArchive(OLD_ARCHIVES.SEPAREBK, ARCHIVE_PASS), ARCHIVE_PLAIN)
  await assert.rejects(decryptArchive(OLD_ARCHIVES.SEPAREBK, `${ARCHIVE_PASS}!`), { code: 'backup_decrypt_failed' })
  assert.equal(decryptObject(Buffer.from(OLD_ARCHIVES.TSENC1, 'base64')).toString(), ARCHIVE_PLAIN)
  resetSnapshotKeys()
  assert.equal(decryptObject(Buffer.from(OLD_ARCHIVES.TSENC2, 'base64'), ARCHIVE_PASS).toString(), ARCHIVE_PLAIN)
  assert.throws(() => decryptObject(Buffer.from(OLD_ARCHIVES.TSENC2, 'base64'), `${ARCHIVE_PASS}!`), { code: 'snapshot_decrypt_failed' })
  // What is written now has the same header: magic and the scrypt parameters of the shared module.
  assert.deepEqual([...encryptObject(Buffer.from('x'), ARCHIVE_PASS).subarray(0, 9)], [...Buffer.from(OLD_ARCHIVES.TSENC2, 'base64').subarray(0, 9)])
})

// ------------------------------------------------------------------------------------------------ leased work
test('workUnderLease: registered while it works, a heartbeat every third of the lease, fail on a throw, never rejects', async () => {
  const active = new Map<string, Promise<void>>()
  let beats = 0
  const p = workUnderLease(active, 'r1', { leaseMs: 3000, extend: () => { beats++; throw new Error('database closed') }, work: () => sleep(1150), fail: () => assert.fail('no failure') })
  assert.equal(active.get('r1'), p)
  await p
  assert.equal(beats, 1, 'one beat after 1 s (a third of 3 s)')
  assert.equal(active.size, 0)

  const failed: unknown[] = []
  await workUnderLease(active, 'r2', { leaseMs: 60_000, extend: () => {}, work: async () => { await sleep(1); throw new Error('boom') }, fail: (e) => { failed.push(e); throw new Error('database closed') } })
  assert.equal((failed[0] as Error).message, 'boom')
  assert.equal(active.size, 0)

  // Work that ends without waiting (an automation whose definition is gone) is not left behind as active.
  await workUnderLease(active, 'r3', { leaseMs: 60_000, extend: () => {}, work: async () => {}, fail: () => {} })
  assert.equal(active.size, 0)

  const order: string[] = []
  await workUnderLease(active, 'r4', { leaseMs: 60_000, extend: () => {}, wrap: (body) => { order.push('wrap'); return body() }, work: async () => { order.push('work') }, fail: () => {} })
  assert.deepEqual(order, ['wrap', 'work'])
})

test('withSignature replaces exp and sig and keeps the other parameters in order', () => {
  assert.equal(withSignature('https://x/images/a.png', 5, 's'), 'https://x/images/a.png?exp=5&sig=s')
  assert.equal(withSignature('https://x/images/a.png?w=10&exp=1&rect=0,0,5,5&sig=old', 5, 's'), 'https://x/images/a.png?w=10&rect=0,0,5,5&exp=5&sig=s')
})
