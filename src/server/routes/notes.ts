// TES-586: project notes (the `workspace.notes` part; src/notes/service.ts has the rules, docs/guides/notes.md the guide).
// Notes are private: every route needs a person (a Studio session, a person's agent credential) with content:read, or
// a project token with content:write. Personal notes exist for their author only (404 note_not_found for everyone else).
// Data-plane routes of a dataset:
//   GET    /p/:pid/:ver/notes/:dataset                       notes: notebook? (id | none), visibility? (personal | shared), pinned?, q?, linkedTo?, withPages? (the pages you work with, as workedOn), page?, pageSize?, sort? (created), order?
//   POST   /p/:pid/:ver/notes/:dataset                       { title?, body? (Portable Text or Markdown), icon?, cover?, properties?, notebook?, visibility?, pinned?, links?, subscribers?, dryRun? }   (201)
//   GET    /p/:pid/:ver/notes/:dataset/notebooks             the notebooks
//   POST   /p/:pid/:ver/notes/:dataset/notebooks             { title, description?, icon?, dryRun? }   (201)
//   PATCH  /p/:pid/:ver/notes/:dataset/notebooks/:id         { title?, description?, icon? }
//   DELETE /p/:pid/:ver/notes/:dataset/notebooks/:id         ?dryRun= its notes stay, without a notebook
//   GET    /p/:pid/:ver/notes/:dataset/type                  the note type as the page editor uses it (title, body, icon, cover, properties; resolved)
//   GET    /p/:pid/:ver/notes/:dataset/:id                   one note: body, subscribers, reminders
//   PATCH  /p/:pid/:ver/notes/:dataset/:id                   { title?, body?, icon?, cover?, properties?, notebook?, visibility?, pinned?, links?, ifRevisionID?, dryRun? }
//   DELETE /p/:pid/:ver/notes/:dataset/:id                   ?dryRun= to the Trash; cancels its reminders
//   POST   /p/:pid/:ver/notes/:dataset/:id/copy              { type, parent?, site?, lang?, personal?, leaveOut?, dryRun? } copy your note into a new draft page   (201)
//   POST   /p/:pid/:ver/notes/:dataset/:id/revisions/restore { revision, fields?: ["title", "body", "icon", "cover", "properties"], block?: { field: "body", key }, dryRun? }
//   POST   /p/:pid/:ver/notes/:dataset/:id/follow            { following?: true | false, userIds? } follow or unfollow it (you), or add or remove people
//   GET    /p/:pid/:ver/notes/:dataset/:id/people            the people who may be added as subscribers
//   POST   /p/:pid/:ver/notes/:dataset/:id/reminders         { at, text?, dryRun? }   (201)
//   DELETE /p/:pid/:ver/notes/:dataset/:id/reminders/:rid    remove a reminder
//   POST   /p/:pid/:ver/notes/:dataset/:id/read              mark your notices about the note read (the Studio opens it)
// The discussion of a note is the comment routes (…/comments/:dataset?documentId=<note id>), open while the notes part
// is on, with or without the comments part. While the notes part is off these routes answer 404 module_disabled.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Ctx } from '../../content/types.ts'
import { badRequest } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { refuseOffsetPaging } from '../../lib/paging.ts'
import { personOf } from '../../auth/permissions.ts'
import { notes } from '../../notes/service.ts'
import { notesNotify } from '../../notes/notify.ts'
import { type Env, type Http, type Helpers } from './shared.ts'

export function registerNotes(http: Http, app: App, h: Helpers) {
  const svc = notes(app)
  const r = http.scope({ base: '/p/:pid/:ver' })
  const nctx = (c: Context<Env>): Ctx => {
    const ctx = h.pctx(c)
    c.header('Cache-Control', 'private, no-store')
    return ctx
  }
  const object = async (c: Context<Env>, hint: string) => {
    const b = await h.body(c)
    if (!isObj(b)) throw badRequest('Body must be an object', undefined, hint)
    return b
  }
  const dry = (c: Context<Env>, b?: Record<string, unknown>) => h.bool(c.req.query('dryRun')) || b?.dryRun === true

  r.get('/notes/:dataset', (c) => {
    const q = c.req.query()
    refuseOffsetPaging(q)
    return c.json(svc.list(nctx(c), { notebook: q.notebook, visibility: q.visibility, pinned: q.pinned, q: q.q, linkedTo: q.linkedTo, withPages: q.withPages, page: q.page, pageSize: q.pageSize, sort: q.sort, order: q.order }))
  })
  r.post('/notes/:dataset', { dryRun: true }, async (c) => {
    const ctx = nctx(c)
    const b = await object(c, 'Body: { "title": "Launch checklist", "body": "Markdown or Portable Text", "notebook"?: "<id>", "visibility"?: "personal" | "shared", "pinned"?: true, "links"?: ["<document id>"], "icon"?: "📝", "cover"?: "<image asset id>", "properties"?: [{ "name": "Status", "kind": "select", "value": "Draft" }], "subscribers"?: ["usr_…"], "dryRun"?: true }')
    const out = svc.create(ctx, b, { dryRun: dry(c, b) })
    return c.json('dryRun' in out ? out : { note: out }, 'dryRun' in out ? 200 : 201)
  })
  r.get('/notes/:dataset/notebooks', (c) => c.json({ notebooks: svc.notebooks(nctx(c)) }))
  r.post('/notes/:dataset/notebooks', { dryRun: true }, async (c) => {
    const ctx = nctx(c)
    const b = await object(c, 'Body: { "title": "Clients", "description"?: "…", "icon"?: "💼", "dryRun"?: true }')
    const out = svc.createNotebook(ctx, { title: b.title, description: b.description, icon: b.icon }, { dryRun: dry(c, b) })
    return c.json('dryRun' in out ? out : { notebook: out }, 'dryRun' in out ? 200 : 201)
  })
  r.patch('/notes/:dataset/notebooks/:id', async (c) => {
    const ctx = nctx(c)
    const b = await object(c, 'Body: { "title"?: "Clients", "description"?: "…", "icon"?: "💼" | null }')
    return c.json({ notebook: svc.updateNotebook(ctx, c.req.param('id'), { title: b.title, description: b.description, icon: b.icon }) })
  })
  r.delete('/notes/:dataset/notebooks/:id', { dryRun: true }, (c) => c.json(svc.deleteNotebook(nctx(c), c.req.param('id'), { dryRun: dry(c) })))
  r.get('/notes/:dataset/type', (c) => c.json({ type: svc.editorType(nctx(c)) }))

  r.get('/notes/:dataset/:id', (c) => c.json({ note: svc.get(nctx(c), c.req.param('id')) }))
  r.patch('/notes/:dataset/:id', { dryRun: true }, async (c) => {
    const ctx = nctx(c)
    const b = await object(c, 'Body: { "title"?, "body"?, "notebook"?: "<id>" | null, "visibility"?: "personal" | "shared", "pinned"?: true | false, "links"?: ["<document id>"], "icon"?: "📝" | null, "cover"?: "<image asset id>" | null, "properties"?: [{ "name", "kind", "value" }] | null, "ifRevisionID"?: "<rev>", "dryRun"?: true }')
    const out = svc.update(ctx, c.req.param('id'), b, { dryRun: dry(c, b) })
    return c.json('dryRun' in out ? out : { note: out })
  })
  r.delete('/notes/:dataset/:id', { dryRun: true }, (c) => c.json(svc.remove(nctx(c), c.req.param('id'), { dryRun: dry(c) })))
  // TES-891: the note stays as it is; the dry run says who will read the page and what does not fit.
  r.post('/notes/:dataset/:id/copy', { dryRun: true }, async (c) => {
    const ctx = nctx(c)
    const b = await object(c, 'Body: { "type": "<page type>", "parent"?: "<page id>", "site"?, "lang"?, "personal"?: true (a personal note), "leaveOut"?: true (what the type does not take), "dryRun"?: true }')
    const out = svc.copy(ctx, c.req.param('id'), { type: b.type, parent: b.parent, site: b.site, lang: b.lang, personal: b.personal, leaveOut: b.leaveOut }, { dryRun: dry(c, b) })
    return c.json(out, 'dryRun' in out ? 200 : 201)
  })
  r.post('/notes/:dataset/:id/revisions/restore', { dryRun: true }, async (c) => {
    const ctx = nctx(c)
    const b = await object(c, 'Body: { "revision": "<rev>", "fields"?: ["title", "body", "icon", "cover", "properties"], "block"?: { "field": "body", "key": "<_key>" }, "dryRun"?: true }')
    const out = svc.restoreRevision(ctx, c.req.param('id'), { revision: b.revision, fields: b.fields, block: b.block }, { dryRun: dry(c, b) })
    return c.json('dryRun' in out ? out : { note: out })
  })
  // TES-649: one follow shape with discussions: { following?: true | false }; userIds names other people instead of you.
  r.post('/notes/:dataset/:id/follow', async (c) => {
    const ctx = nctx(c)
    const b = (await h.body(c)) ?? {}
    const hint = 'Body: { "following"?: true | false (false unfollows), "userIds"?: ["usr_…"] (other people instead of you) }'
    if (!isObj(b)) throw badRequest('Body must be an object', undefined, hint)
    if (b.following !== undefined && typeof b.following !== 'boolean') throw badRequest('following must be true or false', undefined, hint)
    const input = { userIds: b.userIds }
    return c.json({ note: b.following === false ? svc.unsubscribe(ctx, c.req.param('id'), input) : svc.subscribe(ctx, c.req.param('id'), input) })
  })
  r.get('/notes/:dataset/:id/people', (c) => c.json({ people: svc.people(nctx(c), c.req.param('id')) }))
  r.post('/notes/:dataset/:id/reminders', { dryRun: true }, async (c) => {
    const ctx = nctx(c)
    const b = await object(c, 'Body: { "at": "2026-12-01T09:00:00Z", "text"?: "Check the figures", "dryRun"?: true }')
    const out = svc.addReminder(ctx, c.req.param('id'), { at: b.at, text: b.text }, { dryRun: dry(c, b) })
    return c.json('dryRun' in out ? out : { note: out }, 'dryRun' in out ? 200 : 201)
  })
  r.delete('/notes/:dataset/:id/reminders/:rid', (c) => c.json({ note: svc.removeReminder(nctx(c), c.req.param('id'), c.req.param('rid')) }))
  r.post('/notes/:dataset/:id/read', (c) => {
    const ctx = nctx(c)
    svc.check(ctx)
    const d = svc.note(ctx, c.req.param('id'))
    const me = personOf(ctx.access)
    return c.json({ read: me ? notesNotify(app).markNoteRead(me, ctx.ds, d._id) : 0 })
  })
}
