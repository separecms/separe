// TES-671: comment, discussion, page mention and note emails go through the one notice path (src/email/notices.ts), so
// none of them writes to an address nobody reads: the local owner of CLI commands (`…@separe`) or an invalid address.
// Each path mails a reachable person in the same write (the path does send) and nothing to the unreachable ones.
// Mail goes to an in-memory transport; nothing leaves the process.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { MemoryTransport } from '../src/email/mailer.ts'
import { notesNotify, QUIET_MS } from '../src/notes/notify.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import './all-modules.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const { app, call, pid } = h
const mail = new MemoryTransport()
app.identity.mailer.transport = mail
const P = `/p/${pid}/v1`
const V = `/v1/projects/${pid}`
const LOCAL = 'owner@separe', INVALID = 'not an address'
const ok = async (p: Promise<{ status: number; text: string; json: any }>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const settle = () => new Promise((r) => setTimeout(r, 40))
const to = (addr: string, tag: string) => mail.sent.filter((m) => [m.to].flat().includes(addr) && m.tag === tag).length
/** The messages of the email log for an address (queued, sent or failed: none may exist for an unreachable one). */
const logged = (addr: string) => (stmt(app.admin.db, 'SELECT COUNT(*) AS n FROM email_messages WHERE recipients LIKE ?').get(`%${addr}%`) as { n: number | bigint }).n

let editor: Awaited<ReturnType<typeof h.member>>
let viewer: Awaited<ReturnType<typeof h.member>>
let local: Awaited<ReturnType<typeof h.member>>
let broken: Awaited<ReturnType<typeof h.member>>
const block = (key: string, ...children: unknown[]) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children })
const person = (id: string) => ({ _type: 'mention', user: id })

test('setup: two members with real addresses, the local owner address and an invalid one', async () => {
  editor = await h.member('editor@reach.test', 'editor')
  viewer = await h.member('viewer@reach.test', 'editor')
  local = await h.member('local@reach.test', 'editor')
  broken = await h.member('broken@reach.test', 'editor')
  // Addresses the server cannot write to: set in the database, as the CLI's local owner and old imports have them.
  stmt(app.admin.db, 'UPDATE users SET email = ? WHERE id = ?').run(LOCAL, local.user.id)
  stmt(app.admin.db, 'UPDATE users SET email = ? WHERE id = ?').run(INVALID, broken.user.id)
  assert.equal(app.admin.userById(local.user.id)!.email, LOCAL)
  await ok(call('POST', `${V}/schema/deploy`, { body: { schema: { types: [{ name: 'page', type: 'document', editor: { mode: 'document' }, options: { comments: true },
    fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] }] } } }))
  await ok(call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'p1', _type: 'page', title: 'Plan' } }] } }))
})

/** Notifications of the unreachable people in a table that were marked as emailed: the claim is never asked for them. */
const claimed = (table: string) => Number((stmt(app.admin.db, `SELECT COUNT(*) AS n FROM ${table} WHERE user_id IN (?,?) AND emailed_at IS NOT NULL`).get(local.user.id, broken.user.id) as { n: number | bigint }).n)
const inApp = (table: string) => Number((stmt(app.admin.db, `SELECT COUNT(*) AS n FROM ${table} WHERE user_id IN (?,?)`).get(local.user.id, broken.user.id) as { n: number | bigint }).n)

const nobody = async (what: string) => {
  await settle()
  assert.equal(mail.sent.filter((m) => [m.to].flat().some((a) => a === LOCAL || a === INVALID)).length, 0, `${what}: nothing is sent to an unreachable address`)
  assert.equal(Number(logged(LOCAL)) + Number(logged(INVALID)), 0, `${what}: nothing is logged for one either`)
}

test('comments: a mention mails the reachable person only', async () => {
  await ok(call('POST', `${P}/comments/production`, { ...editor, body: { documentId: 'p1', body: `Look <@${viewer.user.id}> <@${local.user.id}> <@${broken.user.id}>` } }))
  await settle()
  assert.equal(to('viewer@reach.test', 'comments.mention'), 1)
  await nobody('comment')
  // Their notification is in the app and was not marked as emailed (the claim is not asked for them).
  assert.equal(inApp('comment_notifications'), 2)
  assert.equal(claimed('comment_notifications'), 0)
})

test('discussions: a mention mails the reachable person only', async () => {
  await ok(call('POST', `${V}/discussions`, { ...editor, body: { title: 'Launch', body: `Hey <@${viewer.user.id}> <@${local.user.id}> <@${broken.user.id}>` } }))
  await settle()
  assert.equal(to('viewer@reach.test', 'discussions.mention'), 1)
  await nobody('discussion')
  assert.equal(inApp('comment_notifications'), 4)
  assert.equal(claimed('comment_notifications'), 0)
})

test('page mentions: a mention in a text mails the reachable person only', async () => {
  await ok(call('POST', `${P}/data/mutate/production`, { ...editor, body: { mutations: [{ create: { _id: 'drafts.p2', _type: 'page', title: 'Memo',
    body: [block('b1', { _type: 'span', text: 'Ask ', marks: [] }, person(viewer.user.id), person(local.user.id), person(broken.user.id))] } }] } }))
  await settle()
  assert.equal(to('viewer@reach.test', 'content.mention'), 1)
  await nobody('page mention')
  assert.equal(inApp('mention_notifications'), 2)
  assert.equal(claimed('mention_notifications'), 0)
})

test('notes: a change mails the reachable subscriber only, and the others\' notices are handled (not tried again)', async () => {
  const note = (await ok(call('POST', `${P}/notes/production`, { ...editor, body: { title: 'Checklist', body: 'Check the images', visibility: 'shared', subscribers: [viewer.user.id, local.user.id, broken.user.id] } }))).note
  await ok(call('PATCH', `${P}/notes/production/${note.id}`, { ...editor, body: { body: 'Check the images and the captions' } }))
  const pending = () => (stmt(app.admin.db, "SELECT COUNT(*) AS n FROM note_notifications WHERE reason = 'updated' AND emailed_at IS NULL AND user_id IN (?,?)").get(local.user.id, broken.user.id) as { n: number | bigint }).n
  assert.equal(Number(pending()), 2)
  assert.equal(notesNotify(app).runEmails(Date.now() + QUIET_MS + 1000), 1, 'one email: the reachable subscriber')
  await settle()
  assert.equal(to('viewer@reach.test', 'notes.updated'), 1)
  assert.equal(Number(pending()), 0)
  await nobody('note')
})
