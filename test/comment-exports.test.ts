// feat/comment-attachments (owner: "include it in exports"): comments, with their attachments and reactions, as an
// optional part of the dataset export (`comments: true`, `--with-comments`, a switch in the Studio; off by default).
// Only callers who may read comments get them; an import puts them back with the snapshot rules: authors and reactions
// only from a file this server signed for this project, every record checked, the files checked against their hash.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { Readable } from 'node:stream'
import sharp from 'sharp'
import { hostedApp, seedProject, tmp, SCHEMA } from './dataops-helpers.ts'
import { securityHarness } from './security-helpers.ts'
import { comments, FORMER_ID } from '../src/comments/service.ts'
import { commentAttachments, attachmentBlobKey } from '../src/workspace/attachments.ts'
import { dataops } from '../src/dataops/service.ts'
import { readArchive } from '../src/dataops/archive.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import type { App } from '../src/server/context.ts'
import type { ImportArchiveOptions } from '../src/dataops/import.ts'
import { systemCtx } from '../src/dataops/core.ts'
import type { Ctx } from '../src/content/types.ts'
import type { User } from '../src/store/types.ts'

process.env.SEPARE_SECRET_KEY ??= 'comment-exports-key-0123456789'
const dirs: string[] = []
const mk = (p: string) => { const d = tmp(p); dirs.push(d); return d }
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

const WITH_COMMENTS = { types: SCHEMA.types.map((t) => (t.name === 'post' ? { ...t, options: { comments: true } } : t)) }
async function commentedProject(app: App, id?: string) {
  const { project } = await seedProject(app, { id })
  app.schemas.save(project.id, WITH_COMMENTS as never, { via: 'code', author: 'test', force: true })
  setInstanceModules(app, onlyModules(['workspace.comments']), { replace: true })
  return app.project(project.id)
}
function person(app: App, projectId: string, email: string): User {
  const u = app.admin.createUser({ email, name: email.split('@')[0], status: 'active' })
  app.admin.setMember(projectId, u.id, 'admin')
  return app.admin.userById(u.id)!
}
const ctxOf = (app: App, projectId: string, user: User): Ctx => {
  const project = app.project(projectId)
  return { project, ds: app.dataset(project, 'production'), access: app.identity.userAccess(projectId, user)! } as Ctx
}
async function exportBytes(app: App, projectId: string, withComments: boolean): Promise<Buffer> {
  const { stream, done } = dataops(app).export(projectId, { datasets: ['production'], kind: 'dataset', ...(withComments ? { comments: { admin: true } } : {}) })
  const parts: Buffer[] = []
  for await (const c of stream) parts.push(c as Buffer)
  await done
  return Buffer.concat(parts)
}
const png = async () => new Uint8Array(await sharp({ create: { width: 24, height: 16, channels: 3, background: '#2b8f3a' } }).png().toBuffer())

/** TES-622: the one archive import into production, as the CLI runs it (a system context: an admin). */
const importInto = (app: App, pid: string, archive: Uint8Array, opts: Omit<ImportArchiveOptions, 'beforeOverwrite'>) =>
  dataops(app).import(systemCtx(app, app.project(pid), app.dataset(app.project(pid), 'production'), 'test'), Readable.from([archive]), opts)

test('an export with comments holds them, their files and reactions; without the option it holds none', async () => {
  const app = hostedApp(mk('ce-1'))
  const project = await commentedProject(app)
  const ada = person(app, project.id, 'ada@export.test')
  const ctx = ctxOf(app, project.id, ada)
  const up = await commentAttachments(app).upload(ctx, await png(), 'shot.png')
  const c = comments(app).add(ctx, { documentId: 'post-1', body: 'With a **file**', attachments: [up.id] }, { emails: false })
  comments(app).react(ctx, c.comment.id, '👍', true)
  const file = commentAttachments(app).row(up.id)!.file

  const plain = await readArchive(Readable.from([await exportBytes(app, project.id, false)]))
  assert.equal(plain.comments, undefined, 'off by default')
  assert.equal(plain.manifest!.datasets[0].comments, undefined)
  plain.cleanup()

  const full = await readArchive(Readable.from([await exportBytes(app, project.id, true)]))
  const entry = full.manifest!.datasets[0].comments!
  assert.equal(entry.count, 1)
  assert.equal(entry.path, 'comments.ndjson')
  assert.match(entry.hmac!, /^[a-f0-9]{64}$/, 'signed for this project')
  const rec = full.comments!.get('')!.records[0] as { body: string; attachments: { file: string }[]; reactions: { emoji: string }[] }
  assert.equal(rec.body, 'With a **file**')
  assert.equal(rec.attachments[0].file, file)
  assert.deepEqual(rec.reactions.map((r) => r.emoji), ['👍'])
  assert.ok(full.assets.has(`comment-files/${file}`), 'the file travels as assets/comment-files/<file>')
  full.cleanup()
})

test('round trip: an import into the same project puts the comments back with their files and reactions', async () => {
  const app = hostedApp(mk('ce-2'))
  const project = await commentedProject(app)
  const ada = person(app, project.id, 'ada@trip.test')
  const ctx = ctxOf(app, project.id, ada)
  const up = await commentAttachments(app).upload(ctx, await png(), 'trip.png')
  const c = comments(app).add(ctx, { documentId: 'post-1', body: 'Round trip' , attachments: [up.id] }, { emails: false })
  comments(app).add(ctx, { threadId: c.comment.id, body: 'A reply' }, { emails: false })
  comments(app).react(ctx, c.comment.id, '🎉', true)
  const file = commentAttachments(app).row(up.id)!.file
  const archive = await exportBytes(app, project.id, true)
  // The comments go (as with a document deleted for good), and so does the file.
  comments(app).forgetDocuments(app.admin.dataset(project.id, 'production')!, ['post-1'])
  await commentAttachments(app).idle()
  assert.equal(app.privateBlobs.exists(attachmentBlobKey(project.id, file)), false)
  const dry = await importInto(app, project.id, archive, { conflict: 'overwrite', as: 'archive', dryRun: true })
  assert.equal(dry.comments?.restored, 2)
  const r = await importInto(app, project.id, archive, { conflict: 'overwrite', as: 'archive' })
  assert.deepEqual(r.comments, { restored: 2, skipped: 0, removed: 0, attachments: 1 })
  assert.ok(app.privateBlobs.exists(attachmentBlobKey(project.id, file)), 'the file is back')
  const t = (comments(app).list(ctx, { documentId: 'post-1' }) as { threads: any[] }).threads[0]
  assert.deepEqual([t.comments.length, t.comments[0].author.id, t.comments[0].attachments[0].name, t.comments[0].reactions[0].emoji], [2, ada.id, 'trip.png', '🎉'])
  // An import that leaves comments out (comments: false) keeps the current ones.
  const again = await importInto(app, project.id, archive, { conflict: 'overwrite', as: 'archive', comments: false })
  assert.equal(again.comments, undefined)
})

test('into another server: authors are Former member and reactions stay behind; the files come along', async () => {
  const src = hostedApp(mk('ce-3a'))
  const project = await commentedProject(src)
  const ada = person(src, project.id, 'ada@src.test')
  const ctx = ctxOf(src, project.id, ada)
  const up = await commentAttachments(src).upload(ctx, await png(), 'elsewhere.png')
  const c = comments(src).add(ctx, { documentId: 'post-1', body: 'Elsewhere', attachments: [up.id] }, { emails: false })
  comments(src).react(ctx, c.comment.id, '👍', true)
  const archive = await exportBytes(src, project.id, true)

  const dst = hostedApp(mk('ce-3b'))
  const target = dst.admin.createProject({ id: 'other', name: 'Other' })
  dst.schemas.save(target.id, WITH_COMMENTS as never, { via: 'code', author: 'test', force: true })
  setInstanceModules(dst, onlyModules(['workspace.comments']), { replace: true })
  const r = await importInto(dst, target.id, archive, { as: 'archive' })
  assert.equal(r.comments?.restored, 1)
  const rows = dst.admin.db.prepare('SELECT author_id FROM comments').all() as { author_id: string }[]
  assert.deepEqual(rows.map((x) => x.author_id), [FORMER_ID], 'no author is taken on the file\'s word')
  assert.equal(Number((dst.admin.db.prepare('SELECT COUNT(*) AS n FROM comment_reactions').get() as { n: number }).n), 0)
  const att = dst.admin.db.prepare('SELECT name, uploaded_by FROM comment_attachments').all() as { name: string; uploaded_by: string }[]
  assert.deepEqual(att.map((a) => [a.name, a.uploaded_by]), [['elsewhere.png', FORMER_ID]])
})

test('HTTP: comments only on request, only for callers who may read them; the module must be on', async () => {
  const h = await securityHarness()
  after(() => h.cleanup())
  const V = `/v1/projects/${h.pid}`
  const P = `/p/${h.pid}/v1`
  assert.equal((await h.call('POST', `${V}/schema/deploy`, { body: { schema: { types: [{ name: 'page', type: 'document', options: { comments: true }, fields: [{ name: 'title', type: 'string' }] }] } } })).status, 200)
  await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'p1', _type: 'page', title: 'One' } }] } })
  const read = await h.token(['content:read'])
  const off = await h.call('GET', `${V}/export?dataset=production&comments=1`)
  assert.deepEqual([off.status, off.json.error.code], [404, 'module_disabled'], 'the module is off')
  setInstanceModules(h.app, onlyModules(['workspace.comments']), { replace: true })
  await h.call('POST', `${P}/comments/production`, { body: { documentId: 'p1', body: 'Private note' } })
  const web = await h.call('GET', `${V}/export?dataset=production&comments=1`, { token: read })
  assert.deepEqual([web.status, web.json.error.code], [403, 'comments_forbidden'], 'a website token never exports comments')
  assert.equal((await h.call('GET', `${V}/export?dataset=production`, { token: read })).status, 200, 'without comments it may export')
  const ok = await h.call('GET', `${V}/export?dataset=production&comments=1`)
  assert.equal(ok.status, 200)
})
