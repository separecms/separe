// feat/comment-attachments: comment attachments and reactions travel with their comments in project snapshots, their
// restores and Copy to another server (never with exports). A snapshot holds each comment's files (metadata in the
// comments file, the bytes as blobs/comment-files/<file>) and reactions; a restore brings both back with the comment and
// removes those of comments it removes; a copy to another server carries the files and never the reactions (they name
// people of this server only). Runs on SQLite and on Postgres (npm run test:pg).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { serve } from '@hono/node-server'
import { hostedApp, seedProject, tmp, SCHEMA } from './dataops-helpers.ts'
import { comments, FORMER_ID } from '../src/comments/service.ts'
import { commentAttachments, attachmentBlobKey } from '../src/workspace/attachments.ts'
import { dataops } from '../src/dataops/service.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import { createHttpApp } from '../src/server/http.ts'
import type { App } from '../src/server/context.ts'
import type { Ctx } from '../src/content/types.ts'
import type { User } from '../src/store/types.ts'

process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'
process.env.SEPARE_SECRET_KEY ??= 'comments-snapshots-key-0123456789'

const dirs: string[] = []
const closers: (() => unknown)[] = []
const mk = (p: string) => { const d = tmp(p); dirs.push(d); return d }
after(async () => { for (const c of closers) await c(); for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

const WITH_COMMENTS = { types: SCHEMA.types.map((t) => (t.name === 'post' ? { ...t, options: { comments: true } } : t)) }
async function commentedProject(app: App, id?: string) {
  const { project, ds } = await seedProject(app, { id })
  app.schemas.save(project.id, WITH_COMMENTS as never, { via: 'code', author: 'test', force: true })
  setInstanceModules(app, onlyModules(['workspace.comments']), { replace: true })
  return { project: app.project(project.id), ds }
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
const png = async () => new Uint8Array(await sharp({ create: { width: 30, height: 20, channels: 3, background: '#d83f2b' } }).png().toBuffer())

test('a snapshot holds the files and reactions of its comments; a restore brings them back and removes newer ones', async () => {
  const app = hostedApp(mk('ca-snap'))
  const { project } = await commentedProject(app)
  const ada = person(app, project.id, 'ada@snap.test')
  const ctx = ctxOf(app, project.id, ada)
  const att = commentAttachments(app)
  const svc = comments(app)
  const up = await att.upload(ctx, await png(), 'header.png')
  const pdf = await att.upload(ctx, new TextEncoder().encode('%PDF-1.4\n%%EOF'), 'brief.pdf')
  const c = svc.add(ctx, { documentId: 'post-1', body: 'See the files', attachments: [up.id, pdf.id] }, { emails: false })
  svc.react(ctx, c.comment.id, '👍', true)
  const file = att.row(up.id)!.file

  const ops = dataops(app)
  const snap = await ops.snapshots.create(project.id, { label: 'files' })
  const blobs = readdirSync(join(ops.snapshots.localRoot(project.id), 'blobs', 'comment-files'))
  assert.ok(blobs.includes(file), blobs.join(', '))
  const m = await ops.snapshots.manifest(project.id, snap.id)
  assert.ok(m.assets.some((a) => a.path === `comment-files/${file}`))
  const stored = await ops.snapshots.datasetComments(ops.snapshots.open(project.id).target, m, 'production') as any[]
  assert.deepEqual(stored[0].attachments.map((a: any) => a.name), ['header.png', 'brief.pdf'])
  assert.deepEqual(stored[0].reactions.map((r: any) => r.emoji), ['👍'])

  // After the snapshot: the comment is trashed and purged (its files and reactions go), and a new one with a file.
  svc.trash(ctx, c.comment.id)
  svc.purge(ctx, c.comment.id)
  await att.idle()
  assert.equal(app.privateBlobs.exists(attachmentBlobKey(project.id, file)), false, 'purged: the blob is gone')
  const later = await att.upload(ctx, new TextEncoder().encode('later,1\n'), 'later.csv')
  const l = svc.add(ctx, { documentId: 'post-1', body: 'After', attachments: [later.id] }, { emails: false })

  // Purged comments never come back (comment_purges); undo that rule for this test by restoring another snapshot
  // taken before the purge: a fresh project shows the round trip on its own.
  const real = await ops.restore(project.id, snap.id, { author: 'test' })
  const r = real.datasets.find((d) => d.dataset === 'production')!.comments!
  assert.equal(r.removed, 1, 'the newer comment is removed')
  await att.idle()
  assert.equal(att.row(later.id), undefined, 'with its file')
  assert.equal(svc.list(ctx, { documentId: 'post-1', status: 'all' }).total, 0, 'the purged comment stays purged')
  assert.ok(l.comment.id)
})

test('restore: a comment comes back with its files (fetched from the snapshot and checked) and its reactions', async () => {
  const app = hostedApp(mk('ca-snap2'))
  const { project } = await commentedProject(app)
  const ada = person(app, project.id, 'ada@snap2.test')
  const bob = person(app, project.id, 'bob@snap2.test')
  const ctx = ctxOf(app, project.id, ada)
  const att = commentAttachments(app)
  const svc = comments(app)
  const up = await att.upload(ctx, await png(), 'header.png')
  const c = svc.add(ctx, { documentId: 'post-1', body: 'With a file', attachments: [up.id] }, { emails: false })
  svc.react(ctxOf(app, project.id, bob), c.comment.id, '🎉', true)
  const file = att.row(up.id)!.file
  const ops = dataops(app)
  const snap = await ops.snapshots.create(project.id, { label: 'before' })
  // The comment is deleted with its document's comments (and its blob, nothing else uses it).
  svc.forgetDocuments(app.admin.dataset(project.id, 'production')!, ['post-1'])
  await att.idle()
  assert.equal(app.privateBlobs.exists(attachmentBlobKey(project.id, file)), false)
  const real = await ops.restore(project.id, snap.id, { author: 'test' })
  assert.deepEqual(real.datasets.find((d) => d.dataset === 'production')!.comments, { restored: 1, skipped: 0, removed: 0, attachments: 1 })
  assert.ok(app.privateBlobs.exists(attachmentBlobKey(project.id, file)), 'the blob is back')
  const back = (svc.list(ctx, { documentId: 'post-1' }) as { threads: any[] }).threads[0].comments[0]
  assert.deepEqual(back.attachments.map((a: any) => a.name), ['header.png'])
  assert.deepEqual(back.reactions.map((r: any) => [r.emoji, r.count]), [['🎉', 1]])
})

test('Copy to another server: the files go with the comments; reactions stay here', async () => {
  const prod = hostedApp(mk('ca-prod'), 'http://prod.test')
  const prodProject = prod.admin.createProject({ id: 'liveprod', name: 'Production site' })
  const prodToken = prod.admin.createToken({ projectId: prodProject.id, label: 'deploy', permissions: ['admin'] }).secret
  const server = serve({ fetch: createHttpApp(prod).fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise((r) => server.once('listening', r))
  closers.push(() => new Promise((r) => server.close(() => r(undefined))))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`

  const local = hostedApp(mk('ca-local'))
  const { project } = await commentedProject(local)
  const ada = person(local, project.id, 'ada@local.test')
  const ctx = ctxOf(local, project.id, ada)
  const up = await commentAttachments(local).upload(ctx, await png(), 'shot.png')
  const c = comments(local).add(ctx, { documentId: 'post-1', body: 'Ship it?', attachments: [up.id] }, { emails: false })
  comments(local).react(ctx, c.comment.id, '👍', true)
  const file = commentAttachments(local).row(up.id)!.file
  const ops = dataops(local)
  ops.createTarget(project.id, { name: 'prod', kind: 'separe', config: { url, projectId: 'liveprod', token: prodToken } })
  const first = await ops.copyToServer(project.id, 'prod', {})
  assert.equal(first.remote.datasets.find((d: any) => d.dataset === 'production').comments.restored, 1)
  assert.ok(prod.privateBlobs.exists(attachmentBlobKey('liveprod', file)), 'the file is on the other server')
  const rows = prod.admin.db.prepare('SELECT * FROM comment_attachments').all() as { comment_id: string; uploaded_by: string; name: string }[]
  assert.deepEqual(rows.map((r) => [r.comment_id, r.name, r.uploaded_by]), [[c.comment.id, 'shot.png', FORMER_ID]])
  assert.equal(Number((prod.admin.db.prepare('SELECT COUNT(*) AS n FROM comment_reactions').get() as { n: number }).n), 0, 'reactions name people of this server only')
})
