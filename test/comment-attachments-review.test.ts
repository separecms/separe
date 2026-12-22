// feat/comment-attachments: regressions of the independent security review (2026-11-23). A server whose public URL is
// loopback (the default without SEPARE_PUBLIC_URL), so the SSRF rule is the one of the media URL upload:
//   1. an attachment { url } never reaches a private address (only SEPARE_ALLOW_PRIVATE_NETWORK opens it);
//   2. comment files, sent and pending, count in the organization's storage quota, and an upload over it is refused;
//   3. removing an upload never gives its place in the upload rate limit back;
//   4. deleting a dataset or a project deletes its comment files from the blob store;
//   5. a signed URL stops working while the comment's document is in the Trash (and works again after a restore);
//   6. an edit by someone else, or a reply to a missing thread, is refused before any URL is fetched, and uploads a
//      failed write made are removed.
delete process.env.SEPARE_ALLOW_PRIVATE_NETWORK
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { securityHarness } from './security-helpers.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import { commentAttachments, attachmentBlobKey, ATTACHMENT_LIMITS } from '../src/workspace/attachments.ts'
import { storageBytes, usageOf } from '../src/organizations/usage.ts'

const h = await securityHarness({ publicUrl: 'http://localhost:4499' })
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
const C = `${P}/comments/production`
const path = (url: string) => url.replace(/^https?:\/\/[^/]+/, '')
type Member = Awaited<ReturnType<typeof h.member>>
const as = (m: Member) => ({ cookie: m.cookie, csrf: m.csrf })
const upload = (who: { cookie?: string; csrf?: string; token?: string }, bytes: Uint8Array, filename: string, ds = 'production', documentId = 'p1', pid = h.pid) =>
  h.call('POST', `/p/${pid}/v1/comments/${ds}/attachments?documentId=${documentId}&filename=${encodeURIComponent(filename)}`, { ...who, raw: bytes as never, headers: { 'content-type': 'application/octet-stream' } })
const text = (s: string) => new TextEncoder().encode(s)
const SCHEMA = { types: [{ name: 'page', type: 'document', options: { comments: true }, fields: [{ name: 'title', type: 'string' }] }] }

let viewer: Member, editor: Member
let hits = 0
const internal = createServer((_req, res) => { hits++; res.writeHead(200, { 'content-type': 'text/plain' }); res.end('INTERNAL-ONLY\n') })
await new Promise<void>((r) => internal.listen(0, '127.0.0.1', () => r()))
test.after(() => internal.close())
const internalUrl = `http://127.0.0.1:${(internal.address() as { port: number }).port}/secret.txt`

test('setup', async () => {
  assert.equal((await h.call('POST', `${V}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  setInstanceModules(h.app, onlyModules(['workspace.comments']), { replace: true })
  viewer = await h.member('vic@review.test', 'viewer')
  editor = await h.member('eve@review.test', 'editor')
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.p1', _type: 'page', title: 'One' } }, { create: { _id: 'drafts.p9', _type: 'page', title: 'Nine' } }] } })
  assert.equal(m.status, 200, m.text)
})

test('1. SSRF: an attachment { url } to a private address is refused, also when the public URL is loopback', async () => {
  const r = await h.call('POST', C, { ...as(viewer), body: { documentId: 'p1', body: 'see', attachments: [{ url: internalUrl }] } })
  assert.ok(r.status >= 400, r.text)
  assert.equal(hits, 0, 'nothing was fetched')
  assert.equal(Number((h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM comments').get() as { n: number }).n), 0, 'no comment was written')
})

test('2. quota: comment files count in the organization\'s storage, and an upload over the quota is refused', async () => {
  const org = h.app.project(h.pid)!.organizationId!
  const before = h.app.identity.orgs.get(org)!.quotas
  const used = storageBytes(h.app, org, true)
  const one = await upload(as(viewer), text('a'.repeat(2000)), 'one.txt')
  assert.equal(one.status, 201, one.text)
  assert.equal(storageBytes(h.app, org, true), used + 2000, 'a pending upload counts')
  assert.equal(usageOf(h.app, org).storageBySource.comments, 2000)
  h.app.identity.orgs.update(org, { quotas: { ...before, storageBytes: used + 3000 } })
  try {
    const two = await upload(as(viewer), text('b'.repeat(2000)), 'two.txt')
    assert.deepEqual([two.status, two.json.error?.code], [409, 'quota_exceeded'], two.text)
  } finally { h.app.identity.orgs.update(org, { quotas: before }) }
  await h.call('DELETE', `${C}/attachments/${one.json.attachment.id}`, as(viewer))
  assert.equal(storageBytes(h.app, org, true), used)
})

test('3. rate: removing uploads does not reset the upload limit', async () => {
  for (let i = 0; i < ATTACHMENT_LIMITS.perWindow; i++) {
    const r = await upload(as(editor), text(`loop ${i}`), `l${i}.txt`)
    if (r.status === 201) await h.call('DELETE', `${C}/attachments/${r.json.attachment.id}`, as(editor))
  }
  const over = await upload(as(editor), text('one more'), 'more.txt')
  assert.deepEqual([over.status, over.json.error?.code], [429, 'comment_rate_limited'], over.text)
  h.app.admin.db.prepare('DELETE FROM comment_uploads').run() // the next tests start fresh
})

test('5. a signed URL stops while the document is in the Trash, and works again after a restore', async () => {
  const up = await upload(as(viewer), text('doc trash'), 'n.txt', 'production', 'p9')
  const c = await h.call('POST', C, { ...as(viewer), body: { documentId: 'p9', body: 'x', attachments: [up.json.attachment.id] } })
  assert.equal(c.status, 201, c.text)
  const url = c.json.comment.attachments[0].url
  assert.equal((await h.call('GET', path(url), { anonymous: true })).status, 200)
  const del = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ delete: { id: 'drafts.p9' } }] } })
  assert.equal(del.status, 200, del.text)
  assert.equal((await h.call('GET', path(url), { anonymous: true })).status, 404)
  assert.equal((await h.call('GET', path(url).split('?')[0], as(viewer))).status, 404)
  const restore = await h.call('POST', `${P}/trash/production/restore`, { body: { id: 'p9' } })
  assert.equal(restore.status, 200, restore.text)
  assert.equal((await h.call('GET', path(url), { anonymous: true })).status, 200, 'back with the document')
})

test('6. an edit by someone else is refused before its { url } is fetched; a failed write removes the uploads it made', async () => {
  process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1' // so a fetch would succeed if it ran
  try {
    const c = await h.call('POST', C, { body: { documentId: 'p1', body: 'owner comment' } })
    assert.equal(c.status, 201, c.text)
    const e = await h.call('PATCH', `${C}/${c.json.comment.id}`, { ...as(viewer), body: { attachments: [{ url: internalUrl }] } })
    assert.deepEqual([e.status, e.json.error?.code], [403, 'comment_not_yours'])
    assert.equal(hits, 0, 'nothing was fetched')
    const reply = await h.call('POST', C, { ...as(viewer), body: { threadId: 'cmt_nope', body: 'x', attachments: [{ url: internalUrl }] } })
    assert.equal(reply.status, 404)
    assert.equal(hits, 0)
    // A write that fails after the fetch (too many mentions here) leaves no pending upload behind.
    const pending = () => Number((h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM comment_attachments WHERE comment_id IS NULL').get() as { n: number }).n)
    const n0 = pending()
    const bad = await h.call('POST', C, { ...as(viewer), body: { documentId: 'p1', body: `${'<@usr_x> '.repeat(21)}`, attachments: [{ url: internalUrl }] } })
    assert.equal(bad.status, 422, bad.text)
    assert.equal(hits, 1)
    assert.equal(pending(), n0, 'the upload made for the failed write is gone')
  } finally { delete process.env.SEPARE_ALLOW_PRIVATE_NETWORK }
})

test('4. deleting a dataset, then a project for good, deletes their comment files', async () => {
  assert.ok((await h.call('POST', `${V}/datasets`, { body: { name: 'side', visibility: 'private' } })).status < 300)
  await h.call('POST', `${P}/data/mutate/side`, { body: { mutations: [{ create: { _id: 'drafts.s1', _type: 'page', title: 'S' } }] } })
  const up = await upload(as(editor), text('side file unique 123'), 's.txt', 'side', 's1')
  assert.equal(up.status, 201, up.text)
  assert.equal((await h.call('POST', `${P}/comments/side`, { ...as(editor), body: { documentId: 's1', body: 'x', attachments: [up.json.attachment.id] } })).status, 201)
  const file = commentAttachments(h.app).row(up.json.attachment.id)!.file
  // The same bytes in production stay: the blob is shared within the project.
  const shared = await upload(as(editor), text('shared bytes 456'), 'a.txt')
  const sharedSide = await upload(as(editor), text('shared bytes 456'), 'b.txt', 'side', 's1')
  const sharedFile = commentAttachments(h.app).row(shared.json.attachment.id)!.file
  assert.equal(commentAttachments(h.app).row(sharedSide.json.attachment.id)!.file, sharedFile)
  assert.equal((await h.call('DELETE', `${V}/datasets/side?confirm=side`)).status, 200)
  await commentAttachments(h.app).idle()
  assert.equal(h.app.privateBlobs.exists(attachmentBlobKey(h.pid, file)), false, 'the dataset\'s file is gone')
  assert.equal(h.app.privateBlobs.exists(attachmentBlobKey(h.pid, sharedFile)), true, 'a file production still uses stays')

  const pb = (await h.call('POST', '/v1/projects', { body: { name: 'Bee' } })).json.project.id as string
  assert.equal((await h.call('POST', `/v1/projects/${pb}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  await h.call('POST', `/p/${pb}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.b1', _type: 'page', title: 'B' } }] } })
  const bu = await upload({}, text('project bee file'), 'bee.txt', 'production', 'b1', pb)
  assert.equal(bu.status, 201, bu.text)
  const beeFile = commentAttachments(h.app).row(bu.json.attachment.id)!.file
  assert.equal(h.app.privateBlobs.exists(attachmentBlobKey(pb, beeFile)), true)
  const d = await h.call('DELETE', `/v1/projects/${pb}?confirm=${pb}`)
  assert.equal(d.status, 200, d.text)
  await commentAttachments(h.app).idle()
  // TES-925: in the trash the project keeps its files, so that a restore brings them back; deleted for good, they go.
  assert.equal(h.app.privateBlobs.exists(attachmentBlobKey(pb, beeFile)), true, 'a project in the trash keeps its files')
  const gone = await h.call('DELETE', `/v1/organizations/${d.json.organizationId}/deleted-projects/${pb}?confirm=Bee`)
  assert.equal(gone.status, 200, gone.text)
  await commentAttachments(h.app).idle()
  assert.equal(h.app.privateBlobs.exists(attachmentBlobKey(pb, beeFile)), false, 'the project\'s files are gone')
})
