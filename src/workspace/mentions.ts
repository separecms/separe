// TES-482 (N3): mentions of people in page text: { _type: "mention", user } in rich text (src/schema/fields/types/mention.ts,
// docs/guides/notion-style-pages/connected-pages.md#mentions-of-people). Saving text that adds a mention notifies the person once, like a mention
// in a comment: an item in the Studio's notifications (the bell; CommentService.notifications, reason "text_mention")
// and an email of the kind content.mention (Account › Notifications: off, the daily digest, or at once).
//
// The rules:
//   - who: the people mentioned in a version of the document after the write who were mentioned in no version of it
//     before (the draft or the published one). A mention that already existed never notifies again, and publishing a
//     draft that already notified does not either. The first save that contains the mention notifies. A translation
//     (`_translationOf`) does not notify the people its source document mentions.
//   - never the author of the write (a person's agent writes as that person), never in "See as another user" (it would
//     notify in the seen person's name), and never someone who cannot read the
//     document or is not a member: the write keeps the mention with a warning (user_missing, mention_no_access).
//   - which writes: edits and publishes (revision kinds edit and publish) by a person, an agent or a token. Templates
//     never notify, nor documents made from a template (PreparedWrite.copied) or duplicated (kind duplicate), new translations, restores from the
//     Trash or the history, clean-ups and file swaps. Imports, dataset restores and promotions are quiet writes that no
//     listener of every write hears (src/content/commit.ts), so they notify nobody. A publish notifies as whoever
//     publishes; a scheduled one (a release, a document schedule) as whoever scheduled it (WriteOptions.mentionsBy).
//   - emails: at most one per person and document in 15 minutes, and at most EMAIL_PER_SENDER from one author to one
//     person in that window, comment emails included (src/workspace/email-limits.ts).
//   - at most MENTION_LIMITS.perWrite people per document and write who may read it (in the order of the text); the rest are skipped. A
//     write that would notify about more than MENTION_LIMITS.documents documents (a bulk load: a CSV import, an upsert
//     of many rows) notifies nobody.
//   - once: a person hears about one document at most once in NOTIFY_WINDOW_MS (a day), whatever the mention's `_key`, so
//     removing a mention and adding it again does not re-notify; one row per person, document and mention `_key`
//     (INSERT OR IGNORE). A retried request never commits twice (409 transaction_exists).
//   - whether or not the comments part is on (mentions are a core feature of pages). The Inbox (/v1/projects/:pid/inbox,
//     TES-879: TEXT_MENTION_SOURCE) lists page mentions while the module is off, and comment notifications only while
//     it is on; mentions inside comments still need the module. Until opened, a page mention waits in Needs you.
// Rows live in mention_notifications (migration 002). 0.93 (migration 013): the block's text at the time of the mention
// is kept with the row (`excerpt`: text and person mentions by id, never a name or an email), so a later edit of the
// block does not change what the notification says. It is shown only while the person may still read the document,
// with names by the profile rules of the moment, and goes with the row (the document deleted for good, the person's
// account erased). Rows from before 0.93 show the block's current text.
import type { App } from '../server/context.ts'
import type { InboxSource, UpdateNotice } from '../inbox/sources.ts'
import type { Ctx } from '../content/types.ts'
import type { Doc } from '../query/index.ts'
import type { Access } from '../auth/permissions.ts'
import type { Dataset, PreparedWrite, Project, User } from '../store/types.ts'
import { can, personOf, scopeWrites, assertCan } from '../auth/permissions.ts'
import { SepareError, badRequest, forbidden, unauthorized } from '../lib/errors.ts'
import { newId, nowIso } from '../lib/ids.ts'
import { stmt, tx } from '../store/sqlite/db.ts'
import { isObj } from '../lib/json.ts'
import { isTemplate } from '../content/templates.ts'
import { documentTitle } from '../schema/title.ts'
import { documentRef } from '../activity/content.ts'
import { startNotice } from '../email/notices.ts' // TES-671
import { mentionEmail } from '../email/templates.ts'
import { FORMER_MEMBER, people, type People, type PersonLabel } from '../content/people.ts'
import { USER_ID } from '../schema/fields/types/mention.ts'
import { studioDocPath } from '../notes/model.ts' // TES-586
import { EMAIL_PER_SENDER, EMAIL_WINDOW_MS, SENT_BY_AUTHOR, sentByParams } from './email-limits.ts' // shared with comment emails
import { baseOf } from '../lib/names.ts'
import { pickerEmails } from '../identity/member-view.ts' // TES-865

export const MENTION_LIMITS = {
  /** People notified per document and write (the first ones in the text). */
  perWrite: 20,
  /** Documents one write may notify about; a write with more (a bulk load) notifies nobody. */
  documents: 10,
  /** Characters of an excerpt in the notifications. */
  excerpt: 200,
}
/**
 * Review: a person is notified about one document at most once in this window, whatever the mention's `_key`: removing
 * a mention and adding it again, or a paste that gives it a new key, never re-notifies within a day.
 */
export const NOTIFY_WINDOW_MS = 24 * 60 * 60_000
/** Revision kinds that notify: a person's or an agent's edit, and a publish. */
const NOTIFYING_KINDS = new Set(['edit', 'publish'])

/** One person mention in a document: who, its `_key`, the top-level field and the block it is in. */
export interface TextMention { user: string; key: string; field: string; block: string | null }

/** 0.93: a part of a block's text: a run of text, or a person mention by id (names are read when it is shown). */
export type ExcerptPart = string | { user: string }

/** Characters of text an excerpt keeps (more than the notification shows, so the shown one ends with "…"). */
const EXCERPT_KEEP = 400

/** The block with this `_key` inside a field's value, or null. */
function findBlock(doc: Doc, field: string, key: string | null): Record<string, unknown> | null {
  if (!key) return null
  let found: Record<string, unknown> | null = null
  const find = (v: unknown, depth: number) => {
    if (found || depth > 12 || v === null || typeof v !== 'object') return
    if (Array.isArray(v)) { for (const x of v) find(x, depth + 1); return }
    const o = v as Record<string, unknown>
    if (o._type === 'block' && o._key === key) { found = o; return }
    for (const [k, x] of Object.entries(o)) if (!k.startsWith('_')) find(x, depth + 1)
  }
  find(doc[field], 0)
  return found
}

/** 0.93: the parts of a block's text (text runs and person mentions), at most EXCERPT_KEEP characters of text. */
export function blockParts(doc: Doc, field: string, key: string | null): ExcerptPart[] | null {
  const b = findBlock(doc, field, key)
  if (!b || !Array.isArray(b.children)) return null
  const out: ExcerptPart[] = []
  let left = EXCERPT_KEEP
  for (const c of b.children) {
    if (left <= 0) break
    if (!isObj(c)) continue
    if (c._type === 'span' && typeof c.text === 'string' && c.text) {
      const t = c.text.slice(0, left)
      left -= t.length
      if (typeof out[out.length - 1] === 'string') out[out.length - 1] += t; else out.push(t)
    } else if (c._type === 'mention' && c._ref === undefined && 'user' in c) out.push({ user: typeof c.user === 'string' ? c.user : '' })
  }
  return out
}

/** The text of excerpt parts, mentions as @Name (names as members see them; never an email). */
function partsText(labels: People, parts: unknown): string {
  if (!Array.isArray(parts)) return ''
  return parts.map((p) => (typeof p === 'string' ? p : isObj(p) ? `@${typeof p.user === 'string' && p.user ? labels.label(p.user).name : FORMER_MEMBER}` : ''))
    .join('').replace(/\s+/g, ' ').trim()
}

/** The person mentions in a document's fields, in the order of the text (depth-limited walk of every value). */
export function textMentions(doc: Doc | null | undefined): TextMention[] {
  const out: TextMention[] = []
  if (!doc) return out
  const walk = (v: unknown, field: string, block: string | null, depth: number) => {
    if (depth > 12 || v === null || typeof v !== 'object') return
    if (Array.isArray(v)) { for (const x of v) walk(x, field, block, depth + 1); return }
    const o = v as Record<string, unknown>
    if (o._type === 'mention' && o._ref === undefined && typeof o.user === 'string' && o.user) {
      out.push({ user: o.user, key: typeof o._key === 'string' && o._key ? o._key : `${block ?? ''}:${out.length}`, field, block })
      return
    }
    const here = o._type === 'block' && typeof o._key === 'string' ? o._key : block
    for (const [k, x] of Object.entries(o)) if (!k.startsWith('_') || k === '_key') walk(x, field, here, depth + 1)
  }
  for (const [k, v] of Object.entries(doc)) if (!k.startsWith('_')) walk(v, k, null, 0)
  return out
}

/** Is this a person the write may notify: an active member (or organization administrator) who may read `doc`? */
export function personMayRead(app: App, project: Project, ds: Dataset, user: User | undefined, doc: Doc): boolean {
  if (!user || user.status !== 'active') return false
  const access = app.identity.userAccess(project.id, user)
  return !!access && can(access, 'content:read', ds.name) && app.content.canRead({ project, ds, access }, doc)
}

type Author = { kind: 'user' | 'token'; id: string; agent: string | null }

/**
 * Who wrote: the person (an agent credential of a person writes as that person), else the token. Nobody for
 * "See as another user" (review: a notification would go out in the seen person's name, as comments refuse it), and
 * for system writes, except a scheduled publish that names who scheduled it (`mentionsBy`).
 */
function authorOf(app: App, a: Access, w: PreparedWrite): Author | null {
  if (a.principal.kind === 'user' && a.principal.seeAs) return null
  if (a.principal.kind === 'anonymous') {
    const by = w.mentionsBy ? app.admin.userById(w.mentionsBy) : undefined
    return by ? { kind: 'user', id: by.id, agent: JSON.stringify({ label: 'Scheduled publish', via: 'scheduler' }) } : null
  }
  const person = personOf(a)
  const tag = a.agent ?? (a.principal.kind === 'user' ? a.principal.agent : undefined)
  const agent = tag ? JSON.stringify({ label: (tag as { label?: string }).label ?? 'Agent', via: (tag as { via?: string }).via ?? null }) : null
  if (person) return { kind: 'user', id: person, agent }
  if (a.principal.kind === 'token') return { kind: 'token', id: a.principal.token.id, agent: JSON.stringify({ label: a.principal.token.label, via: a.principal.via ?? 'api' }) }
  return null
}

const n = (v: unknown) => Number(v ?? 0)

/**
 * The commit listener's part (installComments): the notifications of the people a committed write newly mentions.
 * Rows in one transaction, then one activity event per document, then the emails.
 */
export function notifyTextMentions(app: App, ctx: Ctx, w: PreparedWrite): void {
  if (!w.upserts.length) return
  const author = authorOf(app, ctx.access, w)
  if (!author) return
  const prev = w.previous ?? new Map<string, Doc | null>()
  const raw = app.store.load(ctx.ds)
  const bases = new Set<string>()
  for (const d of w.upserts) if (NOTIFYING_KINDS.has(w.kinds.get(d._id) ?? 'edit') && !w.copied?.has(d._id)) bases.add(baseOf(d._id))
  const todo: { doc: Doc; mentions: (TextMention & { excerpt: ExcerptPart[] | null })[] }[] = []
  for (const base of bases) {
    const did = `drafts.${base}`
    const now = [w.upserts.find((d) => d._id === did), w.upserts.find((d) => d._id === base)].filter((d): d is Doc => !!d)
    // A version this write did not touch is as it was; one it touched is in `previous`.
    const before = [did, base].map((id) => (prev.has(id) ? prev.get(id) ?? null : raw.get(id) ?? null)).filter((d): d is Doc => !!d)
    const current = raw.get(did) ?? raw.get(base)
    if (!current || isTemplate(current) || now.some(isTemplate)) continue
    const had = new Set(before.flatMap((d) => textMentions(d).map((m) => m.user)))
    // A translation repeats the mentions of its source (a translation job writes them): those people heard already.
    const source = typeof current._translationOf === 'string' ? current._translationOf : null
    if (source) for (const id of [`drafts.${source}`, source]) for (const m of textMentions(raw.get(id))) had.add(m.user)
    const fresh = new Map<string, TextMention & { excerpt: ExcerptPart[] | null }>()
    for (const d of now) {
      // A mention the validator refused (a field that takes no people, a bad shape) is stored by a non-strict write
      // as an invalid draft; it notifies nobody.
      const refused = (w.validation.get(d._id)?.errors ?? []).map((e) => String((e as { keyedPath?: unknown }).keyedPath ?? ''))
      for (const m of textMentions(d)) {
        if (had.has(m.user) || fresh.has(m.user) || (author.kind === 'user' && m.user === author.id)) continue
        if (refused.some((p) => p.includes(`_key=="${m.key}"`))) continue
        fresh.set(m.user, { ...m, excerpt: blockParts(d, m.field, m.block) }) // 0.93: the text at the time of the mention
      }
    }
    if (fresh.size) todo.push({ doc: current, mentions: [...fresh.values()] }) // capped after the access check (notifyDocument)
  }
  // A bulk write (an import of rows, an upsert of many documents) that would notify about many documents at once
  // notifies nobody: people hear about a page someone wrote, not about a data load.
  if (todo.length > MENTION_LIMITS.documents) return
  for (const t of todo) {
    try { notifyDocument(app, ctx, author, t.doc, t.mentions, !w.quietEmails) } catch (e) { console.error('[separe] mention notifications failed:', (e as Error).message) }
  }
}

function notifyDocument(app: App, ctx: Ctx, author: Author, doc: Doc, mentions: (TextMention & { excerpt: ExcerptPart[] | null })[], emails: boolean) {
  const db = app.admin.db
  const base = baseOf(doc._id)
  const created = typeof doc._createdAt === 'string' ? doc._createdAt : ''
  const at = nowIso()
  // Review: the people who may read the document first, then the cap (a mention of someone without access never takes
  // the place of someone with it).
  const readers = mentions.map((m) => ({ m, user: app.admin.userById(m.user) })).filter((x) => personMayRead(app, ctx.project, ctx.ds, x.user, doc)).slice(0, MENTION_LIMITS.perWrite)
  const since = new Date(Date.parse(at) - NOTIFY_WINDOW_MS).toISOString()
  const notified = tx(db, () => {
    const out: { id: string; user: User; mention: TextMention }[] = []
    for (const { m, user: u } of readers) {
      const user = u!
      // Once per person and document in NOTIFY_WINDOW_MS, whatever the mention's key (a removed and re-added mention).
      if (stmt(db, 'SELECT 1 AS x FROM mention_notifications WHERE user_id = ? AND dataset_id = ? AND document_id = ? AND created_at >= ? LIMIT 1').get(user.id, ctx.ds.id, base, since)) continue
      const id = newId('mnt')
      const r = stmt(db, `INSERT OR IGNORE INTO mention_notifications (id, user_id, project_id, dataset_id, document_id, document_type, document_created_at, mention_key, field, block, author_kind, author_id, agent, created_at, excerpt)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, user.id, ctx.project.id, ctx.ds.id, base, doc._type, created, m.key, m.field, m.block, author.kind, author.id, author.agent, at, m.excerpt ? JSON.stringify(m.excerpt) : null)
      if (n(r.changes)) out.push({ id, user, mention: m })
    }
    return out
  })
  if (!notified.length) return
  // The activity log: who was told about which document (never the text), like comment.created's mention count.
  const ref = documentRef(app, ctx, base)
  app.activity.record({ action: 'document.mentioned', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, docType: ref.type ?? doc._type,
    target: { type: 'document', id: base, label: ref.label }, summary: `Mentioned ${notified.length === 1 ? '1 person' : `${notified.length} people`}${ref.label ? ` in “${ref.label}”` : ''}`,
    details: { mentioned: notified.length, userIds: notified.map((x) => x.user.id) } })
  if (emails) emailMentions(app, ctx, author, doc, notified)
}

/**
 * The display name of a writer as a reader sees it: a person by the profile rules (src/content/people.ts: the name
 * members see, "Former member" for someone gone or no longer in the project, never an email), or the token's label.
 */
function writerName(labels: People, kind: string, id: string, agent: string | null): string {
  if (kind === 'token') { try { return (JSON.parse(agent ?? '{}') as { label?: string }).label || 'API token' } catch { return 'API token' } }
  return labels.label(id).name
}

/**
 * After the commit: the emails, by each person's switches; at most one per person and document in 15 minutes, and at
 * most EMAIL_PER_SENDER from one author to one person in that window, comment emails included (src/workspace/email-limits.ts).
 */
function emailMentions(app: App, ctx: Ctx, author: Author, doc: Doc, notified: { id: string; user: User; mention: TextMention }[]) {
  const db = app.admin.db
  const base = baseOf(doc._id)
  const type = app.schemas.get(ctx.project.id).get(doc._type)
  const title = documentTitle(type, doc, ctx.project.settings.i18n.defaultLanguage) || base
  const what = type?.title ?? type?.name ?? doc._type
  const kind = 'content.mention'
  for (const { id, user, mention } of notified) {
    // The author's name as the recipient may see it (never an email, never a name the profile rules hide).
    const access = app.identity.userAccess(ctx.project.id, user)
    if (!access) continue
    const by = writerName(people(app, ctx.project, access), author.kind, author.id, author.agent)
    const url = `${app.config.publicUrl}/admin${studioDocPath(ctx.project.id, ctx.ds.name, doc._type, base)}${mention.block ? `?block=${encodeURIComponent(mention.block)}` : ''}` // TES-586: a note opens on the Notes screen
    // TES-671: sent like every notice (src/email/notices.ts): a person who can get mail, their switch, the digest.
    void startNotice(app, { user, kind, projectId: ctx.project.id, source: 'notification', key: `${kind}:${id}`, digestKey: `${kind}:${id}`,
      ref: { dataset: ctx.ds.name, type: doc._type, documentId: base, recipient: user.id },
      digest: { line: `${by} mentioned you in “${title}” (${what})`, safeLine: `${by} mentioned you in a page`, url, dataset: ctx.ds.name, documentId: base },
      // The check and the mark are one conditional UPDATE in a write transaction, so two saves at once never both send.
      claim: () => {
        const now = nowIso()
        const since = new Date(Date.parse(now) - EMAIL_WINDOW_MS).toISOString()
        return tx(db, () => n(stmt(db, `UPDATE mention_notifications SET emailed_at = ? WHERE id = ? AND emailed_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM mention_notifications m WHERE m.user_id = ? AND m.dataset_id = ? AND m.document_id = ? AND m.emailed_at >= ?)
          AND ${SENT_BY_AUTHOR} < ?`)
          .run(now, id, user.id, ctx.ds.id, base, since, ...sentByParams(user.id, author.id, since), EMAIL_PER_SENDER).changes)) > 0
      },
      message: (to, manage) => mentionEmail({ to, by, what, title, project: ctx.project.name, url, manage, brand: app.email.brand(ctx.project.id) }) })
  }
}

// ---------------------------------------------------------------- who may be mentioned

export interface MentionablePerson { id: string; name: string; email?: string; avatar?: string }

/** People one list returns at most. */
export const MAX_MENTIONABLE = 500

/**
 * The people who may be mentioned in a document (the Studio's "@" picker, MCP list_mentionable_people): project members
 * and organization administrators who may read it (the dataset, the type scope, the document's visibility). The caller
 * needs content:write in the dataset and write access to the type: a viewer or a website's read token gets 403, so a
 * read-only credential cannot list who works on a project. A document that does not exist yet is checked as a new
 * document of `type`. Names follow the profile rules (src/content/people.ts); emails only for Studio sessions.
 */
export function mentionablePeople(app: App, ctx: Ctx, q: { documentId?: unknown; type?: unknown; query?: unknown; limit?: number }): MentionablePerson[] {
  const a = ctx.access
  if (a.principal.kind === 'anonymous') throw unauthorized('Sign in to the Studio or send a token', 'Send Authorization: Bearer <token> (a person\'s agent credential, or a project token with content:write)')
  if (!can(a, 'content:write', ctx.ds.name)) {
    throw new SepareError(403, 'forbidden', 'Listing the people to mention needs content:write in this dataset', { details: { required: 'content:write' },
      hint: 'Only people who can edit the text can mention someone. Ask a project admin for an editor role, or use a token with content:write' })
  }
  const id = typeof q.documentId === 'string' ? q.documentId.trim().replace(/^drafts\./, '') : ''
  if (!id || id.length > 200 || /\s/.test(id)) throw badRequest('documentId is required: the document the mention is written in', undefined, '?documentId=handbook-onboarding (with &type=<type> for a document not saved yet)')
  const raw = app.store.load(ctx.ds)
  let doc: Doc | undefined = raw.get(`drafts.${id}`) ?? raw.get(id)
  if (doc && !app.content.canRead(ctx, doc)) doc = undefined
  if (!doc) {
    const type = typeof q.type === 'string' ? q.type : ''
    const t = type ? app.schemas.get(ctx.project.id).get(type) : undefined
    if (!t || t.type !== 'document' || !app.content.canReadType(ctx, type)) {
      throw new SepareError(404, 'not_found', `Document ${id} not found`, { details: { documentId: id }, hint: 'Check the id. For a document that is not saved yet, pass type=<its type> too' })
    }
    doc = { _id: `drafts.${id}`, _type: type } as Doc
  }
  if (!scopeWrites(a, doc._type)) throw forbidden('content:write')
  const users = new Map<string, User>()
  for (const m of app.admin.members(ctx.project.id)) users.set(m.id, m)
  const oid = app.identity.orgs.ofProject(ctx.project.id)
  if (oid) for (const m of app.identity.orgs.members(oid)) {
    if (m.role !== 'administrator' || users.has(m.userId)) continue
    const u = app.admin.userById(m.userId)
    if (u) users.set(u.id, u)
  }
  const labels = people(app, ctx.project, a)
  const emails = pickerEmails(a, ctx.project.settings) // TES-865: as the members list shows them (src/identity/member-view.ts)
  const words = typeof q.query === 'string' ? q.query.trim().toLowerCase().split(/\s+/).filter(Boolean) : []
  const out: MentionablePerson[] = []
  for (const u of users.values()) {
    if (!personMayRead(app, ctx.project, ctx.ds, u, doc)) continue
    const l = labels.label(u.id)
    const hay = `${l.name} ${emails ? u.email : ''}`.toLowerCase()
    if (words.length && !words.every((w) => hay.includes(w))) continue
    out.push({ id: u.id, name: l.name, ...(emails ? { email: u.email } : {}), ...(l.avatar ? { avatar: l.avatar } : {}) })
  }
  out.sort((x, y) => x.name.localeCompare(y.name) || x.id.localeCompare(y.id))
  return out.slice(0, Math.min(q.limit ?? MAX_MENTIONABLE, MAX_MENTIONABLE))
}

/** Ids one names request takes at most. */
export const MAX_NAMES = 200

/**
 * The names of mentioned people as the caller may see them (the Studio's mention chips): one label per id by the
 * profile rules (src/content/people.ts), so project members and organization administrators are named, and anyone else
 * (a deleted account, someone who left, an unknown id) is "Former member". Never an email. Needs content:read in the
 * dataset: the people a reader sees in the text, nothing more.
 */
export function mentionNames(app: App, ctx: Ctx, ids: unknown): Record<string, PersonLabel> {
  const a = ctx.access
  if (a.principal.kind === 'anonymous') throw unauthorized('Sign in to the Studio or send a token', 'Send Authorization: Bearer <token> with content:read')
  assertCan(a, 'content:read', ctx.ds.name)
  const list = (typeof ids === 'string' ? ids.split(',') : []).map((s) => s.trim()).filter(Boolean)
  if (!list.length) throw badRequest('ids is required: user ids separated by commas', undefined, '?ids=usr_1,usr_2')
  if (list.length > MAX_NAMES) throw new SepareError(413, 'too_large', `At most ${MAX_NAMES} ids per request`, { hint: 'Ask for the people of one page at a time' })
  const labels = people(app, ctx.project, a)
  return Object.fromEntries([...new Set(list)].map((id) => [id, USER_ID.test(id) ? labels.label(id) : { name: FORMER_MEMBER, former: true as const }]))
}

// ---------------------------------------------------------------- the notifications list

export interface TextMentionNotice {
  id: string
  createdAt: string
  readAt: string | null
  /** The mention: the field and block it is in, the block's text when it was written (mentions as @Name), who wrote it. */
  mention: { key: string; field: string; block: string | null; excerpt: string; author: { kind: 'user' | 'token'; id: string; name: string; agent: { label: string; via: string | null } | null; former?: true } }
  document: { id: string; type: string; dataset: string; title: string }
}

type MRow = { id: string; dataset_id: string; document_id: string; document_type: string; document_created_at: string; mention_key: string; field: string; block: string | null
  author_kind: string; author_id: string; agent: string | null; created_at: string; read_at: string | null; excerpt?: string | null }

/** The current text of a block, mentions as @Name (rows from before 0.93, which kept no excerpt). */
function blockText(labels: People, doc: Doc, field: string, key: string | null): string {
  return partsText(labels, blockParts(doc, field, key)) // review: names by the profile rules, never an email
}

/**
 * A person's text mention notifications in a project, newest first, only for documents they may still read (each
 * checked with their own access, like comment notifications). `limit` caps the list.
 */
function textMentionNotices(app: App, access: Access, project: Project, userId: string, o: { unread?: boolean; limit: number }): UpdateNotice[] {
  const db = app.admin.db
  const datasets = new Map(app.admin.datasets(project.id).map((d) => [d.id, d]))
  const schema = app.schemas.get(project.id)
  const locale = project.settings.i18n.defaultLanguage
  const labels = people(app, project, access) // names as this person may see them (review: never an email)
  const docs = new Map<string, Doc | null>()
  const docOf = (r: MRow): Doc | null => {
    const ds = datasets.get(r.dataset_id)
    if (!ds || !can(access, 'content:read', ds.name)) return null
    const k = `${ds.id}\u0000${r.document_id}`
    if (!docs.has(k)) {
      let d: Doc | null = null
      try {
        const raw = app.store.load(ds)
        const x = raw.get(`drafts.${r.document_id}`) ?? raw.get(r.document_id) ?? null
        d = x && app.content.canRead({ project, ds, access }, x) ? x : null
      } catch { d = null }
      docs.set(k, d)
    }
    const d = docs.get(k)!
    // The document the mention was written in, not a later one with the same id.
    return d && d._type === r.document_type && (typeof d._createdAt === 'string' ? d._createdAt : '') === r.document_created_at ? d : null
  }
  const base = 'SELECT * FROM mention_notifications WHERE user_id = ? AND project_id = ?'
  const out: UpdateNotice[] = []
  for (let offset = 0; out.length < o.limit; offset += 200) {
    const rows = stmt(db, `${base}${o.unread ? ' AND read_at IS NULL' : ''} ORDER BY created_at DESC, id LIMIT 200 OFFSET ?`).all(userId, project.id, offset) as MRow[]
    for (const r of rows) {
      if (out.length >= o.limit) break
      const d = docOf(r)
      if (!d) continue
      // 0.93: the block's text as the save that notified wrote it; rows from before show the current text.
      let kept: unknown = null
      try { kept = r.excerpt ? JSON.parse(r.excerpt) : null } catch { kept = null }
      const text = Array.isArray(kept) ? partsText(labels, kept) : blockText(labels, d, r.field, r.block)
      let tag: { label?: string; via?: string } | null = null
      try { tag = r.agent ? JSON.parse(r.agent) : null } catch { tag = null }
      const user = r.author_kind !== 'token'
      out.push({
        id: r.id, reason: 'text_mention', createdAt: r.created_at, readAt: r.read_at, comment: null,
        mention: { key: r.mention_key, field: r.field, block: r.block, excerpt: text.length > MENTION_LIMITS.excerpt ? `${text.slice(0, MENTION_LIMITS.excerpt - 1)}…` : text,
          author: { kind: user ? 'user' : 'token', id: r.author_id, name: writerName(labels, r.author_kind, r.author_id, r.agent), agent: tag ? { label: tag.label ?? 'Agent', via: tag.via ?? null } : null,
            ...(user && labels.label(r.author_id).former ? { former: true as const } : {}) } },
        document: { id: r.document_id, type: d._type, dataset: datasets.get(r.dataset_id)!.name, title: documentTitle(schema.get(d._type), d, locale) || r.document_id },
      })
    }
    if (rows.length < 200) break
  }
  return out
}

/** Mark text mention notifications read: `ids` (others are ignored), or all of the person's in the project. */
function markTextMentionsRead(app: App, userId: string, projectId: string, o: { ids?: string[]; all?: boolean }): number {
  const db = app.admin.db
  const now = nowIso()
  if (o.all) return n(stmt(db, 'UPDATE mention_notifications SET read_at = ? WHERE user_id = ? AND project_id = ? AND read_at IS NULL').run(now, userId, projectId).changes)
  const ids = (o.ids ?? []).filter((id) => id.startsWith('mnt_')).slice(0, 500)
  if (!ids.length) return 0
  return n(stmt(db, `UPDATE mention_notifications SET read_at = ? WHERE user_id = ? AND project_id = ? AND read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`).run(now, userId, projectId, ...ids).changes)
}

/** TES-853: mark the person's mention notifications (mnt_ ids) unread again. */
function markTextMentionsUnread(app: App, userId: string, projectId: string, ids: string[]): number {
  const own = ids.filter((id) => id.startsWith('mnt_')).slice(0, 500)
  if (!own.length) return 0
  return n(stmt(app.admin.db, `UPDATE mention_notifications SET read_at = NULL WHERE user_id = ? AND project_id = ? AND read_at IS NOT NULL AND id IN (${own.map(() => '?').join(',')})`).run(userId, projectId, ...own).changes)
}

/** TES-879: mentions in page text as a source of the Inbox's Updates (core: whether or not the comments part is on). */
export const TEXT_MENTION_SOURCE: InboxSource = {
  id: 'text-mentions', prefix: 'mnt_',
  list: textMentionNotices,
  markRead: (app, { projectId }, userId, o) => markTextMentionsRead(app, userId, projectId, o),
  markUnread: (app, { projectId }, userId, ids) => markTextMentionsUnread(app, userId, projectId, ids),
}

/** A document deleted for good takes its mention notifications with it. */
export function forgetTextMentions(app: App, ds: Dataset, ids: string[]): void {
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200).map(baseOf)
    stmt(app.admin.db, `DELETE FROM mention_notifications WHERE dataset_id = ? AND document_id IN (${part.map(() => '?').join(',')})`).run(ds.id, ...part)
  }
}
