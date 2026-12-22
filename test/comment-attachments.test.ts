// feat/comment-attachments: attachments, formatting, reactions and "waiting for me" of comments
// (src/workspace/attachments.ts, src/comments/service.ts; docs/guides/comments.md). Every rule with its denial:
// uploads are checked by content (not the name), limited in size, count and rate; the files are private (signed URLs or
// a caller who may read the comment, never anonymous, `private` caching, never inline unless a raster image or a PDF
// in the Studio), never a media library asset (no list, GROQ, or export sees them), follow the comment's Trash and
// purge, and travel with snapshots; reactions are a person's, one per emoji, limited and removed with the account;
// awaiting: "me" lists the threads that wait for the caller.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import { comments } from '../src/comments/service.ts'
import { commentAttachments, attachmentBlobKey, downloadName, ATTACHMENT_LIMITS } from '../src/workspace/attachments.ts'
import { plainText } from '../src/workspace/format.ts'
import { callEffects } from '../src/ai/runtime/classify.ts'
import { setTransformLimits, withTransformSlot } from '../src/media/media.ts'
import { updatesOf } from './inbox-helpers.ts' // TES-879: a person's notices are the Inbox's Updates

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
const C = `${P}/comments/production`

type Member = Awaited<ReturnType<typeof h.member>>
const as = (m: Member) => ({ cookie: m.cookie, csrf: m.csrf })
const path = (url: string) => url.replace('http://cms.test', '')
const rpc = async (token: string, method: string, params?: unknown) =>
  (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } })).json.result
const tool = async (token: string, name: string, args: unknown = {}) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  return { isError: !!r.isError, out: r.structuredContent ?? JSON.parse(r.content[0].text) }
}
const upload = (who: { cookie?: string; csrf?: string; token?: string }, bytes: Uint8Array, filename: string, documentId = 'p1') =>
  h.call('POST', `${C}/attachments?documentId=${documentId}&filename=${encodeURIComponent(filename)}`, { ...who, raw: bytes as never, headers: { 'content-type': 'application/octet-stream' } })
const png = async (w = 64, hgt = 40) => new Uint8Array(await sharp({ create: { width: w, height: hgt, channels: 3, background: '#2b3fd8' } }).png().toBuffer())

const SCHEMA = { types: [
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  { name: 'post', type: 'document', options: { comments: false }, fields: [{ name: 'title', type: 'string' }] },
] }

let editor: Member, viewer: Member, scoped: Member
let readToken = '', writeToken = ''

test('formatting: plain text for emails and the bell; attachment names download with their real extension', () => {
  assert.equal(plainText('**Bold** and *italic*, `code`, a [link](https://x.test) and [Onboarding](doc:handbook/handbook-onboarding)'), 'Bold and italic, code, a link and Onboarding')
  assert.equal(plainText('> quoted\n\n- one\n- two\n1. first\n```js\nlet a = 1\n```'), 'quoted one two first let a = 1')
  assert.equal(downloadName('report.pdf', `${'a'.repeat(40)}.pdf`), 'report.pdf')
  assert.equal(downloadName('photo.JPEG', `${'a'.repeat(40)}-10x10.jpg`), 'photo.JPEG')
  assert.equal(downloadName('notes.sh', `${'a'.repeat(40)}.txt`), 'notes.sh.txt', 'a text file never downloads as a script')
  assert.equal(downloadName('page.html', `${'a'.repeat(40)}.txt`), 'page.html.txt')
})

test('agents: an attachment by URL counts as egress for the AI floor', () => {
  assert.equal(callEffects(() => true, 'add_comment', { attachments: [{ url: 'https://x.test/a.png' }] }).egress, true)
  assert.equal(callEffects(() => true, 'edit_comment', { attachments: ['catt_x', { url: 'https://x.test/a.png' }] }).egress, true)
  assert.equal(callEffects(() => true, 'add_comment', { attachments: ['catt_x', { assetId: 'image-x' }] }).egress, false)
  assert.equal(callEffects(() => true, 'add_comment', { body: 'https://x.test' }).egress, false)
})

test('setup', async () => {
  assert.equal((await h.call('POST', `${V}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  setInstanceModules(h.app, onlyModules(['workspace.comments']), { replace: true })
  editor = await h.member('edith@att.test', 'editor')
  viewer = await h.member('vera@att.test', 'viewer')
  const role = await h.call('POST', `${V}/roles`, { body: { name: 'Posts only', permissions: ['content:read', 'content:write'], types: { read: ['post'], write: ['post'] } } })
  scoped = await h.member('sam@att.test', role.json.role.id)
  readToken = await h.token(['content:read'])
  writeToken = await h.token(['content:read', 'content:write'])
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
    { create: { _id: 'drafts.p1', _type: 'page', title: 'Onboarding', body: [{ _type: 'block', _key: 'b1', children: [{ _type: 'span', _key: 's1', text: 'Welcome aboard' }] }] } },
    { create: { _id: 'drafts.p2', _type: 'page', title: 'Second' } },
  ] } })
  assert.equal(m.status, 200, m.text)
})

let shot = '', shotUrl = '', thread = ''

test('upload: a screenshot becomes a pending attachment; denials for anonymous, website tokens and readers outside the type', async () => {
  const r = await upload(as(editor), await png(), 'screenshot.png')
  assert.equal(r.status, 201, r.text)
  const a = r.json.attachment
  assert.match(a.id, /^catt_/)
  assert.deepEqual([a.kind, a.mimeType, a.width, a.height, a.pending, a.name], ['image', 'image/png', 64, 40, true, 'screenshot.png'])
  assert.match(a.url, /\/comments\/production\/attachments\/catt_[^?]+\?exp=\d+&sig=/)
  shot = a.id
  shotUrl = a.url
  assert.equal((await h.call('POST', `${C}/attachments?documentId=p1`, { anonymous: true, raw: (await png()) as never, headers: { 'content-type': 'image/png' } })).status, 401)
  const web = await upload({ token: readToken }, await png(), 'x.png')
  assert.deepEqual([web.status, web.json.error.code], [403, 'comments_forbidden'])
  const out = await upload(as(scoped), await png(), 'x.png')
  assert.equal(out.status, 404, 'a reader outside the type learns nothing about the document')
  const none = await upload(as(editor), await png(), 'x.png', 'nope')
  assert.equal(none.status, 404)
  const post = await h.call('POST', `${C}/attachments?documentId=p1`, { ...as(editor), raw: new Uint8Array(0) as never, headers: { 'content-type': 'image/png' } })
  assert.equal(post.status, 400)
})

test('upload: the type is read from the bytes; HTML, executables, scripts, audio are refused; 25 MB at most', async () => {
  const html = await upload(as(editor), new TextEncoder().encode('<!doctype html><script>alert(1)</script>'), 'innocent.png')
  assert.deepEqual([html.status, html.json.error.code], [415, 'comment_attachment_type'], html.text)
  assert.ok(html.json.error.hint)
  const exe = new Uint8Array(512); exe.set([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]); exe[200] = 0
  assert.equal((await upload(as(editor), exe, 'setup.png')).json.error.code, 'comment_attachment_type')
  assert.equal((await upload(as(editor), new TextEncoder().encode('#!/bin/sh\nrm -rf /\n'), 'clean.sh')).json.error.code, 'comment_attachment_type', 'a script named so is refused')
  assert.equal((await upload(as(editor), new TextEncoder().encode('<?xml version="1.0"?><a/>'), 'a.xml')).json.error.code, 'comment_attachment_type')
  const mp3 = new Uint8Array(256); mp3.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 10])
  assert.equal((await upload(as(editor), mp3, 'song.mp3')).json.error.code, 'comment_attachment_type')
  const big = await upload(as(editor), new Uint8Array(ATTACHMENT_LIMITS.bytes + 10).fill(65), 'big.txt')
  assert.deepEqual([big.status, big.json.error.code], [413, 'comment_attachment_too_large'], big.text)
  const csv = await upload(as(editor), new TextEncoder().encode('a,b\n1,2\n'), 'numbers.csv')
  assert.deepEqual([csv.status, csv.json.attachment.mimeType, csv.json.attachment.kind], [201, 'text/csv', 'file'])
  const svg = await upload(as(editor), new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script><rect width="10" height="10"/></svg>'), 'logo.svg')
  assert.deepEqual([svg.status, svg.json.attachment.kind, svg.json.attachment.thumbUrl], [201, 'file', undefined], 'SVG is a file, never a thumbnail')
  const f = await h.call('GET', path(svg.json.attachment.url), { anonymous: true })
  assert.equal(f.status, 200)
  assert.match(f.headers.get('content-disposition')!, /^attachment;/)
  assert.match(f.headers.get('content-security-policy')!, /sandbox/)
  assert.doesNotMatch(f.text, /<script/, 'stored sanitized')
  // Clean up the pending uploads of this test (DELETE), so the limits below start fresh.
  for (const id of [csv.json.attachment.id, svg.json.attachment.id]) assert.equal((await h.call('DELETE', `${C}/attachments/${id}`, as(editor))).status, 200)
  assert.equal((await h.call('DELETE', `${C}/attachments/${shot}`, as(viewer))).status, 404, 'only the uploader removes a pending upload')
})

test('serving: a signed URL works without a session, private and uncached by shared caches; no signature is 401, a bad one 403', async () => {
  const ok = await h.call('GET', path(shotUrl), { anonymous: true })
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('content-type'), 'image/png')
  assert.match(ok.headers.get('cache-control')!, /^private, max-age=\d+$/)
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff')
  assert.match(ok.headers.get('content-disposition')!, /^inline; filename="screenshot.png"/)
  assert.equal(ok.headers.get('cache-tag'), null)
  const thumb = await h.call('GET', path(`${shotUrl}&w=16&fm=webp`), { anonymous: true })
  assert.deepEqual([thumb.status, thumb.headers.get('content-type')], [200, 'image/webp'])
  const dl = await h.call('GET', path(`${shotUrl}&dl=1`), { anonymous: true })
  assert.match(dl.headers.get('content-disposition')!, /^attachment;/)
  const bare = path(shotUrl).split('?')[0]
  assert.equal((await h.call('GET', bare, { anonymous: true })).status, 401)
  const bad = await h.call('GET', `${bare}?exp=${Math.floor(Date.now() / 1000) + 600}&sig=${'A'.repeat(43)}`, { anonymous: true })
  assert.deepEqual([bad.status, bad.json.error.code], [403, 'invalid_signature'])
  const other = await h.call('GET', path(shotUrl).replace('/production/', '/staging/'), { anonymous: true })
  assert.equal(other.status, 404, 'a signature names its dataset')
  // A pending upload: its uploader with a session; nobody else.
  assert.equal((await h.call('GET', bare, as(editor))).status, 200)
  assert.equal((await h.call('GET', bare, as(viewer))).status, 404)
  // TES-707: under load a thumbnail that is not ready in time is the stored file (200, never 503, never cached);
  // the signature is checked as at any time.
  const prev = setTransformLimits({ concurrency: 1, burst: 1, waitMs: 40 })
  let free!: () => void
  const held = withTransformSlot(() => new Promise<void>((r) => { free = r }))
  try {
    const late = await h.call('GET', path(`${shotUrl}&w=20&fm=webp`), { anonymous: true })
    assert.deepEqual([late.status, late.headers.get('content-type'), late.headers.get('x-image-fallback'), late.headers.get('cache-control')], [200, 'image/png', 'original', 'private, no-store'])
    assert.equal((await h.call('GET', `${bare}?exp=${Math.floor(Date.now() / 1000) + 600}&sig=${'A'.repeat(43)}&w=20`, { anonymous: true })).status, 403)
    assert.equal((await h.call('GET', `${bare}?w=20`, as(viewer))).status, 404)
  } finally { free(); await held; setTransformLimits(prev) }
})

test('a comment with attachments; the limit of 10; another person\'s upload cannot be sent', async () => {
  const pdf = await upload(as(editor), new TextEncoder().encode('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF'), 'brief.pdf')
  assert.equal(pdf.status, 201, pdf.text)
  const theirs = (await upload(as(viewer), await png(8, 8), 'mine.png')).json.attachment.id
  const stolen = await h.call('POST', C, { ...as(editor), body: { documentId: 'p1', body: 'x', attachments: [theirs] } })
  assert.deepEqual([stolen.status, stolen.json.error.code], [404, 'comment_attachment_not_found'])
  const many = await h.call('POST', C, { ...as(editor), body: { documentId: 'p1', body: 'x', attachments: Array.from({ length: 11 }, (_, i) => `catt_${i}`) } })
  assert.deepEqual([many.status, many.json.error.code], [422, 'comment_attachment_limit'])
  const dry = await h.call('POST', C, { ...as(editor), body: { documentId: 'p1', body: 'Dry', attachments: [shot], dryRun: true } })
  assert.deepEqual([dry.status, dry.json.comment.attachments.length], [200, 1])
  const r = await h.call('POST', C, { ...as(editor), body: { documentId: 'p1', body: `**Look:** the header is cut off. <@${viewer.user.id}>`, attachments: [shot, pdf.json.attachment.id] } })
  assert.equal(r.status, 201, r.text)
  thread = r.json.comment.id
  assert.deepEqual(r.json.comment.attachments.map((a: any) => [a.name, a.kind]), [['screenshot.png', 'image'], ['brief.pdf', 'pdf']])
  // Files only: no text needed.
  const onlyFile = await h.call('POST', C, { ...as(viewer), body: { threadId: thread, attachments: [theirs] } })
  assert.equal(onlyFile.status, 201, onlyFile.text)
  assert.equal(onlyFile.json.comment.body, '')
  const empty = await h.call('POST', C, { ...as(viewer), body: { threadId: thread, body: '' } })
  assert.equal(empty.status, 400, 'no text and no file')
  // The list shows them to a reader; signed for them.
  const list = await h.call('GET', `${C}?documentId=p1`, as(viewer))
  const c = list.json.threads[0].comments[0]
  assert.equal(c.attachments.length, 2)
  assert.equal((await h.call('GET', path(c.attachments[1].url), { anonymous: true, headers: { 'sec-fetch-site': 'same-origin' } })).headers.get('content-disposition')!.startsWith('inline'), true, 'a PDF opens in the Studio viewer')
  assert.match((await h.call('GET', path(c.attachments[1].url), { anonymous: true })).headers.get('content-disposition')!, /^attachment;/, 'elsewhere a PDF downloads')
  // A reader outside the type: no list, no file through the session.
  assert.equal((await h.call('GET', `${C}?documentId=p1`, as(scoped))).status, 404)
  assert.equal((await h.call('GET', path(c.attachments[0].url).split('?')[0], as(scoped))).status, 404)
  assert.equal((await h.call('GET', path(c.attachments[0].url).split('?')[0], { token: readToken })).status, 403, 'a website token never reads comment files')
  assert.equal((await h.call('GET', path(c.attachments[0].url).split('?')[0], { token: writeToken })).status, 200)
  // The bell: plain text, "2 attachments", never the files.
  const bell = await updatesOf(h.call, h.pid, as(viewer))
  const n = bell.json.notifications.find((x: any) => x.comment?.id === thread)
  assert.equal(n.comment.excerpt, `Look: the header is cut off. @${viewer.user.name || viewer.user.email} (2 attachments)`)
})

test('never in the media library, GROQ or exports', async () => {
  const assets = await h.call('GET', `${P}/assets/production`)
  assert.equal(assets.status, 200)
  assert.ok(!JSON.stringify(assets.json).includes('screenshot.png'))
  const q = await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent('*[_type match "separe.*"]')}`)
  assert.ok(!JSON.stringify(q.json).includes('screenshot.png'))
  const all = await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent('*')}`)
  assert.ok(!JSON.stringify(all.json).includes('catt_'))
})

test('edit: add and remove files; the removed file is gone once nothing uses it', async () => {
  const more = (await upload(as(editor), new TextEncoder().encode('step 1\nstep 2\n'), 'steps.txt')).json.attachment.id
  const before = (await h.call('GET', `${C}/${thread}`, as(editor))).json.thread.comments[0].attachments as { id: string; name: string }[]
  const notYours = await h.call('PATCH', `${C}/${thread}`, { ...as(viewer), body: { attachments: [] } })
  assert.deepEqual([notYours.status, notYours.json.error.code], [403, 'comment_not_yours'])
  const r = await h.call('PATCH', `${C}/${thread}`, { ...as(editor), body: { attachments: [before[1].id, more] } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.comment.attachments.map((a: any) => a.name), ['brief.pdf', 'steps.txt'])
  assert.ok(r.json.comment.editedAt)
  await commentAttachments(h.app).idle()
  const file = commentAttachments(h.app).row(before[0].id)
  assert.equal(file, undefined, 'the screenshot row is gone')
  assert.equal((await h.call('GET', path(shotUrl), { anonymous: true })).status, 404, 'its signed URL is dead')
})

test('Trash and purge: a trashed comment\'s files are for its author and admins; purge deletes them for good', async () => {
  const c = (await h.call('GET', `${C}/${thread}`, as(viewer))).json.thread.comments[0]
  const url = c.attachments[0].url
  assert.equal((await h.call('DELETE', `${C}/${thread}`, as(editor))).status, 200)
  assert.equal((await h.call('GET', path(url).split('?')[0], as(viewer))).status, 404, 'hidden from readers while in the Trash')
  assert.equal((await h.call('GET', path(url), { anonymous: true })).status, 404, 'a signed URL handed out before does not open it either')
  assert.equal((await h.call('GET', path(url), as(viewer))).status, 404)
  assert.equal((await h.call('GET', path(url), as(editor))).status, 200, 'the author, with the signed URL of the Trash list')
  assert.equal((await h.call('GET', path(url).split('?')[0], as(editor))).status, 200, 'the author still sees it in the Trash')
  const trash = await h.call('GET', `${P}/trash/production?kind=comments`, as(editor))
  assert.match(trash.json.items.find((i: any) => i.id === thread).title, /^Look: the header is cut off\. @/, 'TES-649: in the one Trash, as plain text with the mention as a name')
  assert.equal((await h.call('POST', `${P}/trash/production/restore`, { ...as(editor), body: { kind: 'comments', id: thread } })).status, 200)
  assert.equal((await h.call('GET', path(url).split('?')[0], as(viewer))).status, 200, 'back with the comment')
  assert.equal((await h.call('DELETE', `${C}/${thread}`, as(editor))).status, 200)
  assert.equal((await h.call('POST', `${P}/trash/production/purge`, { ...as(editor), body: { kind: 'comments', id: thread } })).status, 403, 'deleting for good needs admin')
  const p = await h.call('POST', `${P}/trash/production/purge`, { body: { kind: 'comments', id: thread } })
  assert.equal(p.status, 200, p.text)
  await commentAttachments(h.app).idle()
  assert.equal((await h.call('GET', path(url), { anonymous: true })).status, 404, 'purged: even a signed URL is dead')
  const left = h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM comment_attachments WHERE comment_id = ?').get(thread) as { n: number }
  assert.equal(Number(left.n), 0)
})

test('document deleted for good: its comments\' files go too', async () => {
  const f = (await upload(as(editor), await png(12, 12), 'p2.png', 'p2')).json.attachment
  const r = await h.call('POST', C, { ...as(editor), body: { documentId: 'p2', body: 'On p2', attachments: [f.id] } })
  assert.equal(r.status, 201, r.text)
  const row = commentAttachments(h.app).row(f.id)!
  assert.ok(h.app.privateBlobs.exists(attachmentBlobKey(h.pid, row.file)))
  comments(h.app).forgetDocuments(h.app.admin.dataset(h.pid, 'production')!, ['p2'])
  await commentAttachments(h.app).idle()
  assert.equal(commentAttachments(h.app).row(f.id), undefined)
  assert.equal(h.app.privateBlobs.exists(attachmentBlobKey(h.pid, row.file)), false, 'the blob is deleted')
})

test('pending uploads expire after a day', async () => {
  const f = (await upload(as(editor), await png(5, 5), 'old.png')).json.attachment
  h.app.admin.db.prepare('UPDATE comment_attachments SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 25 * 3600_000).toISOString(), f.id)
  assert.equal(await commentAttachments(h.app).expirePending(h.pid), 1)
  assert.equal(commentAttachments(h.app).row(f.id), undefined)
})

let rthread = ''

test('reactions: toggle, once per emoji, people only, valid emoji, at most 20 kinds; readers may react', async () => {
  rthread = (await h.call('POST', C, { ...as(editor), body: { documentId: 'p1', body: 'React to me' } })).json.comment.id
  const add = await h.call('POST', `${C}/${rthread}/reactions`, { ...as(viewer), body: { emoji: '👍' } })
  assert.equal(add.status, 200, add.text)
  assert.deepEqual(add.json.comment.reactions.map((r: any) => [r.emoji, r.count, r.mine]), [['👍', 1, true]])
  assert.ok(!JSON.stringify(add.json.comment.reactions).includes('@att.test'), 'names, never emails')
  const again = await h.call('POST', `${C}/${rthread}/reactions`, { ...as(viewer), body: { emoji: '👍' } })
  assert.equal(again.json.comment.reactions[0].count, 1, 'once per person and emoji')
  await h.call('POST', `${C}/${rthread}/reactions`, { ...as(editor), body: { emoji: '👍' } })
  const tone = await h.call('POST', `${C}/${rthread}/reactions`, { ...as(editor), body: { emoji: '👍🏽' } })
  assert.equal(tone.status, 200, 'skin tones are emoji')
  const mine = tone.json.comment.reactions.find((r: any) => r.emoji === '👍')
  assert.deepEqual([mine.count, mine.mine], [2, true])
  for (const bad of ['ok', '👍👍', '<b>', '']) {
    const r = await h.call('POST', `${C}/${rthread}/reactions`, { ...as(viewer), body: { emoji: bad } })
    assert.deepEqual([r.status, r.json.error.code], [422, 'invalid_reaction'], bad)
  }
  const token = await h.call('POST', `${C}/${rthread}/reactions`, { token: writeToken, body: { emoji: '🎉' } })
  assert.deepEqual([token.status, token.json.error.code], [403, 'comments_people_only'])
  assert.equal((await h.call('POST', `${C}/${rthread}/reactions`, { token: readToken, body: { emoji: '🎉' } })).status, 403)
  assert.equal((await h.call('POST', `${C}/${rthread}/reactions`, { anonymous: true, body: { emoji: '🎉' } })).status, 401)
  assert.equal((await h.call('POST', `${C}/${rthread}/reactions`, { ...as(scoped), body: { emoji: '🎉' } })).status, 404)
  const off = await h.call('DELETE', `${C}/${rthread}/reactions?emoji=${encodeURIComponent('👍')}`, as(viewer))
  assert.deepEqual(off.json.comment.reactions.find((r: any) => r.emoji === '👍').count, 1)
  const many = ['😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '😊', '😇', '🙂', '🙃', '😉', '😌', '😍', '🥰', '😘', '😗']
  for (const e of many) assert.equal((await h.call('POST', `${C}/${rthread}/reactions`, { ...as(viewer), body: { emoji: e } })).status, 200, e)
  const over = await h.call('POST', `${C}/${rthread}/reactions`, { ...as(viewer), body: { emoji: '🤯' } })
  assert.deepEqual([over.status, over.json.error.code], [422, 'too_many_reactions'])
  assert.equal((await h.call('POST', `${C}/${rthread}/reactions`, { ...as(viewer), body: { emoji: '😀' } })).status, 200, 'an emoji already there is fine')
  // The Trash hides a comment's reactions with it; deleting the account removes the person's reactions (GDPR).
  assert.equal((await h.call('DELETE', `${C}/${rthread}`, as(editor))).status, 200)
  const trashed = await h.call('POST', `${C}/${rthread}/reactions`, { ...as(viewer), body: { emoji: '😀' } })
  assert.equal(trashed.status, 409)
  assert.equal((await h.call('POST', `${P}/trash/production/restore`, { ...as(editor), body: { kind: 'comments', id: rthread } })).status, 200)
  const n = () => Number((h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM comment_reactions WHERE user_id = ?').get(viewer.user.id) as { n: number }).n)
  assert.ok(n() > 10)
  const pend = (await upload(as(viewer), await png(6, 6), 'gdpr.png')).json.attachment.id
  const del = await h.call('DELETE', `/v1/instance/users/${viewer.user.id}`)
  assert.equal(del.status, 200, del.text)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(n(), 0)
  assert.equal(commentAttachments(h.app).row(pend), undefined, 'their unsent uploads too')
})

test('waiting for me: mentioned and not answered, or my thread with someone else last; resolved threads never', async () => {
  const ana = await h.member('ana@att.test', 'editor')
  const bob = await h.member('bob@att.test', 'editor')
  const say = (m: Member, body: Record<string, unknown>) => h.call('POST', C, { ...as(m), body: { documentId: 'p1', ...body } })
  const mentioned = (await say(ana, { body: `Can you check this, <@${bob.user.id}>?` })).json.comment.id
  const mine = (await say(bob, { body: 'My question' })).json.comment.id
  await say(ana, { threadId: mine, body: 'Here is the answer' })
  const answered = (await say(ana, { body: `Ping <@${bob.user.id}>` })).json.comment.id
  await say(bob, { threadId: answered, body: 'On it' })
  const resolved = (await say(ana, { body: `Old <@${bob.user.id}>` })).json.comment.id
  await h.call('POST', `${C}/${resolved}/resolve`, { ...as(ana), body: { resolved: true } })
  const quiet = (await say(bob, { body: 'Nobody answered yet' })).json.comment.id
  const r = await h.call('GET', `${C}?awaiting=me`, as(bob))
  assert.equal(r.status, 200, r.text)
  const got = r.json.threads.map((t: any) => [t.id, t.waiting.reason])
  assert.deepEqual(got, [[mentioned, 'mention'], [mine, 'reply']])
  assert.ok(!got.some(([id]: string[]) => [answered, resolved, quiet].includes(id)))
  assert.equal(r.json.threads[0].waiting.author.name, ana.user.name || ana.user.email)
  assert.ok(r.json.threads[0].waiting.ageSeconds >= 0)
  assert.deepEqual(r.json.documents.map((d: any) => [d.id, d.threads]), [['p1', 2]])
  assert.match(r.json.documents[0].studioUrl, /\/admin\/p\/.+\/production\/content\/page\/p1\?comment=/)
  assert.deepEqual((await h.call('GET', `${C}?awaiting=me`, as(ana))).json.threads.map((t: any) => [t.id, t.waiting.reason]), [[answered, 'reply']], 'bob answered in the thread ana started')
  assert.equal((await h.call('GET', `${C}?awaiting=you`, as(bob))).status, 400)
  assert.equal((await h.call('GET', `${C}?awaiting=me`, { token: readToken })).status, 403)
  // MCP: the same filter for the agent's person.
  const pat = (await h.call('POST', '/v1/auth/agent-tokens', { ...as(bob), body: { label: 'bob agent' } })).json.secret as string
  const t = await tool(pat, 'list_comments', { awaiting: 'me' })
  assert.equal(t.isError, false, JSON.stringify(t.out))
  assert.deepEqual(t.out.threads.map((x: any) => x.id), [mentioned, mine])
})

test('MCP: add_comment with a media asset, react_to_comment, list_comments shows files and reactions', async () => {
  const asset = await h.call('POST', `${P}/assets/images/production?filename=logo.png`, { raw: (await png(20, 20)) as never, headers: { 'content-type': 'image/png' } })
  assert.equal(asset.status, 201, asset.text)
  const assetId = asset.json.document._id
  const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'owner agent' } })).json.secret as string
  const a = await tool(pat, 'add_comment', { documentId: 'p1', body: 'The logo for the header', attachments: [{ assetId }] })
  assert.equal(a.isError, false, JSON.stringify(a.out))
  assert.equal(a.out.comment.attachments[0].kind, 'image')
  const missing = await tool(pat, 'add_comment', { documentId: 'p1', body: 'x', attachments: [{ assetId: 'image-nope' }] })
  assert.equal(missing.isError, true)
  const r = await tool(pat, 'react_to_comment', { id: a.out.comment.id, emoji: '🎉' })
  assert.equal(r.isError, false, JSON.stringify(r.out))
  assert.equal(r.out.comment.reactions[0].emoji, '🎉')
  const off = await tool(pat, 'react_to_comment', { id: a.out.comment.id, emoji: '🎉', action: 'remove' })
  assert.deepEqual(off.out.comment.reactions, [])
  const tok = await tool(writeToken, 'react_to_comment', { id: a.out.comment.id, emoji: '🎉' })
  assert.equal(tok.isError, true)
  const listed = await tool(pat, 'list_comments', { documentId: 'p1' })
  assert.ok(listed.out.threads.some((t: any) => t.comments.some((c: any) => c.attachments.length)))
  const tools = (await rpc(pat, 'tools/list')).tools as { name: string; annotations?: Record<string, unknown> }[]
  const react = tools.find((t) => t.name === 'react_to_comment')!
  assert.equal(react.annotations?.readOnlyHint, false)
})
