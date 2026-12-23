// Content service, commits: the one way a prepared write reaches the store, and the one ordered list of listeners that
// hear about it (TES-517). Before, a commit was announced through separate channels (the webhook outbox, onCommit, the
// commit listeners with the plugins' afterCommit among them) and entered four ways (commitWithEvents, commitPrivate,
// emitCommitted, systemCommit), and write paths missed listeners because of it (TES-450). The plugins' beforeWrite and
// validators (`hooks`) are not announcements of a commit: they run in the write pipeline, before it.
//
// Every write path ends in `commit()`: the write pipeline (./write.ts: mutations, actions, release publishes, Trash
// restores, clean-ups, asset swaps, translations that follow their source, visibility changes), server-managed writes
// (`systemCommit`: media assets), the repair of inherited visibility, form submissions and Submissions, and dataset
// imports, restores and promotions.
//
// What happens, in order:
//   1. Inside the commit transaction (SQLite, Postgres), with the write already
//      visible in the store: the in-transaction listeners, the file moves of a visibility change (a durable job), the
//      caller's own `inTransaction`. A throw rolls the write back.
//   2. The store commits.
//   3. After the commit: the listeners of every write (drafts included), the public content version when the write
//      changed what anonymous readers see, the listeners of published changes. A throw is logged and never fails the
//      write, which is already stored.
import type { Doc } from '../query/index.ts'
import type { Dataset, PreparedWrite } from '../store/types.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { SepareError } from '../lib/errors.ts'
import { newTxId, nowIso } from '../lib/ids.ts'
import { expand, UNRESTRICTED } from '../auth/permissions.ts'
import { NO_WRITE_SCOPES } from '../auth/write-scope.ts' // TES-583
import { privacyOf, isPrivateDoc } from './visibility.ts' // WS-I; TES-455
import { privateFolders, stampAssets } from '../media/visibility.ts' // TES-982
import { staleInheritedIn } from '../tree/visibility.ts' // TES-477
import { commitWithOutbox, type CommitEvent } from './outbox.ts' // TES-147
import { assertContentWritable } from './gate.ts' // TES-878: the one write gate
import { assertCommitInScope } from './write-scope.ts' // TES-583
import type { ContentService } from './service.ts'
import { trashEntries } from './trash-entries.ts' // 0.40 (TES-387)
import { isNoteDoc } from '../notes/model.ts' // TES-586
import { ContentValidation } from './validation.ts'
import { baseOf, draftOf, isDraftId, type Ctx, type FileHooks, type VisibilityChange } from './types.ts'

/** Someone who hears about committed writes (`ContentService.listen`). */
export interface CommitListener {
  /** Names the listener in `ContentService.listeners` and in the log when it fails. */
  name: string
  /**
   * true: every committed write, drafts included (activity, live events, plugins). false: only writes that publish,
   * unpublish or delete published documents, with those changes as `events` (webhooks, the CDN purge).
   */
  drafts: boolean
  /**
   * true: inside the commit transaction, with the write already visible in the store: what the listener stores commits or rolls back with the write, and a throw rolls the
   * write back. false: after the commit; a throw is logged.
   */
  inTransaction: boolean
  /**
   * TES-432: also hear quiet writes (`CommitOptions.quiet`: imports, restores and promotions without notify, retention
   * erasures in read-only projects). For data derived from the content inside the server (the search index), never
   * for anything that leaves it, except the CDN purge of a file that turned private (TES-982): it names tags of the
   * project's own CDN and tells nobody about content. Only with `drafts: true`.
   */
  quiet?: boolean
  /** `events`: the published-document changes of the write (empty when it only touched drafts or assets). */
  run(ctx: Ctx, write: PreparedWrite, events: CommitEvent[]): void
}

export interface CommitOptions {
  /** The published-document changes of the write (publish, unpublish, delete); listeners with `drafts: false` hear only writes that have some. */
  events?: CommitEvent[]
  /** Runs inside the commit transaction after the in-transaction listeners. A throw rolls the write back. */
  inTransaction?: () => void
  /** TES-477: documents whose effective visibility the write changes: their files follow, as a durable job of the same transaction. */
  visibility?: VisibilityChange[]
  /** The write changes what anonymous readers see: the public content version (the ETag of public reads) moves on. */
  publicChange?: boolean
  /**
   * Listeners that want drafts are not told: a retention erasure in a read-only project, an import, restore or
   * promotion without `notify`. The caller passes no `events` either, so nothing leaves the server.
   */
  quiet?: boolean
  /** TES-982: the private folders as the write leaves them, when it changes folders too (its rows are written in `inTransaction`). */
  privateFolders?: ReadonlySet<string>
  /** TES-982: the documents come from somewhere else (an import, a promotion, a restore): no file ends up more visible than it was. */
  carried?: boolean
  /**
   * TES-583: how the caller's write scopes were asked. `checked`: the write pipeline asked before the server's own
   * changes. `visitor`: a form submission, which anybody may send. Left out, `commit` asks (assertCommitInScope).
   */
  writeScope?: 'checked' | 'visitor'
}

/** Where a listener runs: in the transaction, after the commit for every write, after the commit for published changes. */
const stage = (l: CommitListener) => (l.inTransaction ? 0 : l.drafts ? 1 : 2)

export class ContentCommits extends ContentValidation {
  #listeners: CommitListener[] = []
  /** TES-477: files follow the visibility of their documents (set by src/media/follow.ts). */
  files?: FileHooks

  /**
   * The commit listeners in the order they run: in-transaction listeners, then the listeners of every write, then the
   * listeners of published changes; within each group in the order they were added.
   */
  get listeners(): readonly CommitListener[] { return this.#listeners }

  /** Add a commit listener (see CommitListener); returns the function that removes it. */
  listen(listener: CommitListener): () => void {
    const at = this.#listeners.findLastIndex((l) => stage(l) <= stage(listener))
    this.#listeners.splice(at + 1, 0, listener)
    return () => { const i = this.#listeners.indexOf(listener); if (i >= 0) this.#listeners.splice(i, 1) }
  }

  /** Commit a prepared write and tell the listeners (the order is described at the top of this file). */
  commit(ctx: Ctx, write: PreparedWrite, opts: CommitOptions = {}): void {
    if (!opts.writeScope) assertCommitInScope(this as unknown as ContentService, ctx, write.upserts, write.deletes)
    // TES-982: every asset is stored with what its folder says, whichever path writes it.
    const raw = () => this.store.load(ctx.ds)
    stampAssets(write.upserts, () => opts.privateFolders ?? privateFolders(this.admin.db, ctx.ds.id), (id) => raw().get(id), opts.carried)
    // TES-586: notes are no website content: their writes publish nothing (no webhook, CDN purge, route or publish event).
    const events = (opts.events ?? []).filter((e) => !isNoteDoc(e.doc))
    const hears = this.#listeners.filter((l) => (l.drafts ? !opts.quiet || l.quiet === true : events.length > 0))
    const inside = hears.filter((l) => l.inTransaction)
    const follow = opts.visibility?.length ? this.files : undefined
    const transaction = inside.length || follow || opts.inTransaction ? () => {
      for (const l of inside) l.run(ctx, write, events)
      follow?.enqueue(ctx, opts.visibility!, write.transactionId)
      opts.inTransaction?.()
    } : undefined
    const genBefore = this.store.generation(ctx.ds)
    commitWithOutbox(this.store, ctx.ds, write, transaction)
    follow?.kick(ctx)
    this.advanceUnique(ctx.ds, write, genBefore) // WS-X: the unique-value index follows the commit
    // The write is stored: a listener must never fail it.
    const tell = (l: CommitListener) => { try { l.run(ctx, write, events) } catch (e) { console.error(`[separe] commit listener "${l.name}" failed`, e) } }
    for (const l of hears) if (stage(l) === 1) tell(l)
    if (opts.publicChange) this.admin.bumpContentVersion(ctx.ds.id)
    for (const l of hears) if (stage(l) === 2) tell(l)
  }

  /**
   * TES-477: bring the stored `_inheritedVisibility` of a dataset's pages in line with its trees. The write pipeline
   * keeps it current; this covers what does not pass through it: data from before 0.63, a schema change (a type
   * becomes a tree, gains or loses per-document visibility). It runs once per dataset
   * and schema, the first time the dataset is read. Pages whose visibility changes are written like any visibility
   * change (history kind "visibility", webhooks, live events, caches).
   */
  protected ensureInherited(ds: Dataset, raw: Map<string, Doc>) {
    let schema: SchemaIndex
    try { schema = this.schemas.get(ds.projectId) } catch { return }
    if (this.inheritedFor.get(ds.id) === schema) {
      const retry = this.inheritedRetry.get(ds.id)
      if (retry === undefined || Date.now() < retry) return
    }
    this.inheritedFor.set(ds.id, schema)
    this.inheritedRetry.delete(ds.id)
    const stale = staleInheritedIn(schema, raw.values())
    if (!stale.length) return
    const project = this.admin.project(ds.projectId)
    if (!project) return
    try {
      const txId = newTxId()
      const upserts = stale.map((d) => ({ ...d, _rev: txId }) as Doc)
      const write: PreparedWrite = { transactionId: txId, author: 'system', upserts, deletes: [], validation: new Map(), mutations: [{ system: 'visibility' }],
        kinds: new Map(upserts.map((d) => [d._id, 'visibility'] as const)), schemaVersion: schema.version, previous: new Map(upserts.map((d) => [d._id, raw.get(d._id) ?? null] as const)) }
      const ctx: Ctx = { project, ds, access: { principal: { kind: 'anonymous' }, projectId: project.id, perms: expand(['admin']), datasets: null, types: UNRESTRICTED, writeScopes: NO_WRITE_SCOPES, author: 'system' } }
      const events: CommitEvent[] = upserts.filter((d) => !isDraftId(d._id)).map((d) => ({ op: 'published' as const, doc: d, transactionId: txId, before: raw.get(d._id) ?? null }))
      // 0.63 review: files follow these changes like any other (a page that becomes private on the upgrade takes the
      // library files only private documents use). Decided before the commit: it changes `raw` in place.
      const privacy = privacyOf(schema)
      const after = new Map(upserts.map((d) => [d._id, d]))
      const changes: VisibilityChange[] = []
      for (const b of new Set(upserts.map((d) => baseOf(d._id)))) {
        const was = raw.get(b) ?? raw.get(draftOf(b)), now = after.get(b) ?? raw.get(b) ?? after.get(draftOf(b)) ?? raw.get(draftOf(b))
        if (was && now && isPrivateDoc(was, privacy) !== isPrivateDoc(now, privacy)) changes.push({ id: b, to: isPrivateDoc(now, privacy) ? 'private' : 'public' })
      }
      this.commit(ctx, write, { events, visibility: changes })
      this.admin.bumpContentVersion(ds.id)
    } catch (e) {
      // A read-only project (archived, suspended organization) cannot be repaired now: try again later. 0.63 review:
      // in a minute, not on the next read. Every read of such a project resolved its trees and began a transaction.
      this.inheritedRetry.set(ds.id, Date.now() + 60_000)
      if (!(e instanceof SepareError)) console.error('[separe] inherited visibility repair failed', e)
    }
  }
}

interface SystemWrite { upserts?: Doc[]; deletes?: string[]; kind?: string; /** 0.40 (TES-387): false = deleted assets skip the Trash */ trash?: boolean
  /** TES-982: see CommitOptions. */
  privateFolders?: ReadonlySet<string>; carried?: boolean; inTransaction?: () => void }

/**
 * Server-managed writes (asset documents) that bypass client restrictions but keep history + caches consistent. They
 * have no published-document events: asset documents never fire webhooks.
 */
export function systemCommit(svc: ContentCommits, ctx: Ctx, w: SystemWrite): string {
  assertContentWritable(svc.admin, ctx.project.id, ctx.ds.name) // WS-G (TES-209), TES-536
  const txId = newTxId()
  const now = nowIso()
  const raw = svc.store.load(ctx.ds)
  // 0.40 (TES-387): a restored asset keeps its creation time.
  const created = (d: Doc) => raw.get(d._id)?._createdAt ?? (w.kind === 'restore' && typeof d._createdAt === 'string' ? d._createdAt : now)
  const upserts = (w.upserts ?? []).map((d) => ({ ...d, _rev: txId, _createdAt: created(d), _updatedAt: now }) as Doc)
  const deletes = (w.deletes ?? []).filter((id) => raw.has(id))
  const kinds = new Map<string, string>([...upserts.map((d) => [d._id, w.kind === 'delete' ? 'edit' : w.kind ?? 'edit'] as const), ...deletes.map((id) => [id, 'delete'] as const)]) // TES-545: a delete's link repairs are edits
  const previous = new Map<string, Doc | null>([...upserts.map((d) => [d._id, raw.get(d._id) ?? null] as const), ...deletes.map((id) => [id, raw.get(id) ?? null] as const)]) // TES-008: types of deleted docs for live events
  const write: PreparedWrite = { transactionId: txId, author: ctx.access.author, upserts, deletes, validation: new Map(), mutations: [{ system: w.kind ?? 'asset' }], reviewed: 'exempt', kinds, schemaVersion: 0, agent: ctx.access.agent ?? null, previous }
  // 0.40 (TES-387): deleted media assets go to the Trash (their files are kept until it is emptied, see src/content/trash.ts).
  if (deletes.length && w.trash !== false) {
    const gone = new Set(deletes)
    const trash = trashEntries({ schema: svc.schemas.get(ctx.project.id), locale: ctx.project.settings.i18n.defaultLanguage, deletes, before: (x) => raw.get(x),
      exists: (x) => !gone.has(x) && (upserts.some((d) => d._id === x) || raw.has(x)) })
    if (trash.length) write.trash = trash
  }
  svc.commit(ctx, write, { publicChange: true, privateFolders: w.privateFolders, carried: w.carried, inTransaction: w.inTransaction })
  return txId
}
