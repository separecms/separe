// TES-584: a review before a document goes live. A rule with `review` (src/inbox/rules.ts) asks for it: what the rule
// covers is published only when its approvers approved exactly that content, whoever publishes it and on whatever path.
//
//   gate       `check` runs in the write pipeline (src/content/write.ts) for every published version a write stores. It
//              compares content, not actions, so the editor, bulk actions, the mutate API, releases, schedules,
//              automations, plugins, imports and the CLI meet the same rule: 409 review_required, in dry runs too. The
//              store guard (src/content/gate.ts) refuses a commit that did not pass it.
//   approval   a row of document_reviews is for one content (content_key). A later change of the draft closes it (state
//              changed) and asks again. The rules, the approvers and their rights are read when the document goes live,
//              so a schedule or a release that runs later is checked again then.
//   authors    everyone who changed the draft since it was last published or discarded; the person behind an agent, the
//              person who created an API token and the person who applied a suggestion included. They do not approve it. Who only asked may.
//   exception  an administrator of the project, signed in to the Studio, publishes without the approval with a written
//              reason, unless a rule forbids it. Agents, tokens and "see as" never do.
//   takedown   a review rule with `takedown` (TES-973) also holds removing a published version: `unpublish` (a draft
//              stays) and `delete` (nothing does), told apart by what the write leaves, not by the action that was sent.
//              Its approval is for one action on exactly the published version that is live, whatever the draft holds,
//              and for one time: a later publish closes it, and so does the write that takes the document down. Its
//              author is who asked, so nobody approves their own request.
//   by request where no review rule covers a document, a person who may not publish it may still ask for its review
//              (TES-956). Nothing is held then: whoever may publish the document answers, also when they changed it.
//
// Not reviewed: files, notes, form submissions, a change of visibility, translations that follow an approved source,
// data clean-ups, embed snapshots, unpublishing and deleting without `takedown`, and what an administrator restores.
// The requests are tasks of the Inbox: src/agent/publish-review.ts. Guide: docs/guides/approvals.md.
import { createHash } from 'node:crypto'
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can } from '../auth/permissions.ts'
import type { PreparedWrite, User } from '../store/types.ts'
import type { Doc } from '../query/index.ts'
import { takenDown, type Ctx, type PublishedVersion, type ReviewHook, type ReviewOptions, type Takedown } from '../content/types.ts'
import { SepareError, documentNotFound, forbidden } from '../lib/errors.ts'
import { isObj, parseJsonColumn, stableStringify, type Obj } from '../lib/json.ts'
import { newId, nowIso } from '../lib/ids.ts'
import { baseOf, draftOf, isDraftId } from '../lib/names.ts'
import { stmt } from '../store/sqlite/db.ts'
import { readCache } from '../store/read-cache.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { documentTitle } from '../schema/title.ts'
import { isNoteType } from '../notes/model.ts'
import { privacyOf } from '../content/visibility.ts'
import { approvalFor, isPerson, writeTag } from '../ai/provenance.ts'
import { docName } from '../activity/summary.ts'
import { notify } from './notify.ts'
import { approversInWords, countApprovers, matches, projectPlace, publishFacts, reviewOwnChange, ruleKey, rulesAt, takedownFacts, votersOf, type LevelRule } from './rules.ts'

export type ReviewState = 'open' | 'approved' | 'rejected' | 'changed' | 'published' | 'cancelled'
/** What a review lets happen. A `published` review was carried out, whichever it is. */
export type ReviewAction = 'publish' | Takedown
export const REVIEW_ACTIONS: readonly ReviewAction[] = ['publish', 'unpublish', 'delete']
export interface DocumentReview {
  id: string; projectId: string; datasetId: string; documentId: string; releaseId: string | null; action: ReviewAction; type: string; title: string | null
  contentKey: string; publishedKey: string | null; rev: string | null; state: ReviewState
  requestedBy: { id: string; kind: string; label: string }; note: string | null
  authors: string[]; approvedBy: { id: string; at: string }[]
  exception: { by: string; reason: string } | null
  decidedBy: string | null; comment: string | null; createdAt: string; decidedAt: string | null
}
type Row = Record<string, any>
const ROW = (r: Row): DocumentReview => ({
  id: r.id, projectId: r.project_id, datasetId: r.dataset_id, documentId: r.document_id, releaseId: r.release_id ?? null, action: r.action, type: r.doc_type, title: r.title ?? null,
  contentKey: r.content_key, publishedKey: r.published_key ?? null, rev: r.rev ?? null, state: r.state,
  requestedBy: { id: r.requested_by, kind: r.requested_kind, label: r.requested_label }, note: r.note ?? null,
  authors: parseJsonColumn(r.authors, []) as string[], approvedBy: parseJsonColumn(r.approved_by, []) as DocumentReview['approvedBy'],
  exception: r.exception_by ? { by: r.exception_by, reason: r.exception_reason ?? '' } : null,
  decidedBy: r.decided_by ?? null, comment: r.comment ?? null, createdAt: r.created_at, decidedAt: r.decided_at ?? null,
})

/** Not part of what is reviewed: ids, times, and what other rules decide (who may read it, who wrote it with AI). */
const NOT_CONTENT = new Set(['_id', '_type', '_rev', '_createdAt', '_updatedAt', '_originalId', '_ai', '_visibility', '_inheritedVisibility'])
export const reviewKey = (d: Obj): string => createHash('sha256').update(stableStringify(Object.fromEntries(Object.entries(d).filter(([k, v]) => !NOT_CONTENT.has(k) && v !== undefined)))).digest('hex').slice(0, 40)

/** Revision kinds that change no content of the draft. */
/** Where a token's creator is, by the prefix of its id. */
const TOKEN_TABLES: Record<string, string> = { tok_: 'api_tokens', otk_: 'organization_tokens', itk_: 'instance_tokens' }
const NO_EDIT = new Set(['sync', 'visibility', 'cleanup', 'sites', 'review', 'unpublish'])
const MAX_REASON = 500

/** What covers a document that is about to go live (or to be taken down) and is not approved yet. */
interface Missing { v: PublishedVersion; hit: LevelRule[]; key: string }

export class DocumentReviews implements ReviewHook {
  app: App
  constructor(app: App) { this.app = app }
  get #db() { return this.app.admin.db }

  // ------------------------------------------------------------------------------------------------ rules
  #rules(projectId: string): LevelRule[] { return rulesAt(this.app, projectPlace(projectId)).filter((r) => r.review) }
  /** Every rule an approval of this document has to meet, when a review rule covers it; [] when none does. */
  covering(ctx: Pick<Ctx, 'project' | 'ds'>, type: string, rules = this.#rules(ctx.project.id), action: ReviewAction = 'publish'): LevelRule[] {
    if (!rules.length || !this.#reviewable(ctx.project.id, type)) return []
    const facts = action === 'publish' ? publishFacts(type, ctx.ds.name) : takedownFacts(type, ctx.ds.name)
    return rules.some((r) => matches(r, facts)) ? rulesAt(this.app, projectPlace(ctx.project.id)).filter((r) => matches(r, facts)) : []
  }
  #reviewable(projectId: string, type: string): boolean {
    return !ASSET_TYPES.has(type) && !isNoteType(type) && !privacyOf(this.app.schemas.get(projectId)).forms.has(type)
  }

  // ------------------------------------------------------------------------------------------------ the gate
  /** See the file header. Returns the content each published version was made from, and what to store with the write. */
  check(ctx: Ctx, versions: PublishedVersion[], o: { review?: ReviewOptions; restoring?: boolean; dryRun?: boolean; agent?: Ctx['access']['agent'] }): ReturnType<ReviewHook['check']> {
    const rules = this.#rules(ctx.project.id)
    if (!versions.length || (!rules.length && !this.#hasLive(ctx.ds.id))) return { missing: [] }
    const sources = new Map(versions.filter((v) => !v.takedown).map((v) => [v.id, reviewKey(v.source)]))
    const record: (() => void)[] = []
    const after: (() => void)[] = []
    const missing: Missing[] = []
    const review = o.review ?? {}
    for (const v of rules.length && !review.exempt ? versions : []) {
      const hit = this.covering(ctx, v.type, rules, actionOf(v))
      const key = v.takedown ? reviewKey(v.source) : sources.get(v.id)!
      if (!hit.length || unchanged(v)) continue
      if ((o.restoring || review.restore) && isPerson(ctx.access) && can(ctx.access, 'admin', ctx.ds.name)) continue
      if (this.#approved(ctx, v, key, hit, review.releaseId)) continue
      const by = this.#deciding(ctx, v, hit, review, o.agent, !!o.dryRun)
      if (by) { record.push(() => this.#store(ctx, v, key, { approvedBy: by })); continue }
      missing.push({ v, hit, key })
    }
    if (missing.length && review.exception !== undefined) {
      const reason = this.#exception(ctx, missing, review.exception)
      for (const m of missing.splice(0)) {
        record.push(() => this.#store(ctx, m.v, m.key, { exception: reason }))
        after.push(() => this.#recordException(ctx, m.v, m.hit, reason))
      }
    }
    return {
      missing: missing.map((m) => ({ id: m.v.id, type: m.v.type, ...(m.v.takedown ? { action: m.v.takedown } : {}) })), sources,
      ...(missing.length ? { error: this.#required(ctx, missing) } : {}),
      ...(record.length ? { record: () => { for (const f of record) f() }, afterCommit: () => { for (const f of after) f() } } : {}),
    }
  }

  /** The store guard: this commit changes or removes what is live of something a review rule covers, and did not pass `check`. */
  assertChecked(projectId: string, dataset: string, published: Doc[], before: (id: string) => Doc | null | undefined, removed: { doc: Doc; how: Takedown }[] = []) {
    const rules = this.#rules(projectId)
    if (!rules.length) return
    const ds = this.app.admin.dataset(projectId, dataset)
    if (!ds) return
    const ctx = { project: this.app.project(projectId), ds }
    const d = published.find((x) => { const was = before(x._id); return this.covering(ctx, x._type, rules).length && !(was && reviewKey(was) === reviewKey(x)) })
    if (d) throw this.#required(ctx, [{ v: { id: d._id, type: d._type, after: d, source: d, draft: false }, hit: this.covering(ctx, d._type, rules), key: '' }])
    const down = removed.map((x) => ({ v: takenDown(x.doc, x.how), hit: this.covering(ctx, x.doc._type, rules, x.how), key: '' })).filter((x) => x.hit.length)
    if (down.length) throw this.#required(ctx, down)
  }

  /** Published versions a review rule covers and nobody approved yet (a plan that would write them is refused with this error). */
  needed(ctx: Ctx, docs: { before?: Doc; after: Doc }[], o: Pick<ReviewOptions, 'exception' | 'restore'> = {}): SepareError | null {
    const r = this.check(ctx, docs.map((d) => ({ id: d.after._id, type: d.after._type, before: d.before, after: d.after, source: d.after, draft: false })), { dryRun: true, review: o })
    return r.error ?? null
  }

  /** The draft of a document as a publish now would send it live; null without a draft. */
  draftVersion(ctx: Ctx, documentId: string): PublishedVersion | null {
    const raw = this.app.store.load(ctx.ds), d = raw.get(draftOf(documentId))
    return d ? { id: documentId, type: d._type, before: raw.get(documentId), after: { ...d, _id: documentId }, source: d, draft: true } : null
  }
  /** The published version of a document, about to be taken down; null when it is not published. */
  takedownVersion(ctx: Ctx, documentId: string, how: Takedown): PublishedVersion | null {
    const d = this.app.store.load(ctx.ds).get(documentId)
    return d ? takenDown(d, how) : null
  }
  /** Something is planned that publishes (or takes down) these versions later: 409 now when they would be refused then. */
  assertApproved(ctx: Ctx, versions: PublishedVersion[], o: Pick<ReviewOptions, 'exception' | 'releaseId'> = {}) {
    const r = this.check(ctx, versions, { dryRun: true, review: o })
    if (r.error) throw r.error
  }

  #required(ctx: Pick<Ctx, 'project' | 'ds'> & { access?: Access }, list: Missing[]): SepareError {
    const hit = [...new Map(list.flatMap((m) => m.hit).map((r) => [ruleKey(r), r])).values()]
    const first = list[0].v
    const approvers = approversInWords(this.app, projectPlace(ctx.project.id), hit)
    const exception = hit.every((r) => r.exception !== false)
    const down = list.filter((m) => m.v.takedown)
    const action = down.length < list.length ? 'publish' : down.every((m) => m.v.takedown === 'delete') ? 'delete' : 'unpublish'
    const done = down.length && down.length < list.length ? 'published or taken down' : { publish: 'published', unpublish: 'unpublished', delete: 'deleted' }[action]
    return new SepareError(409, 'review_required', list.length === 1 ? `${first.id} is ${done} only after a review${approvers ? ` by ${approvers}` : ''}` : `${list.length} documents are ${done} only after a review: ${list.slice(0, 5).map((m) => m.v.id).join(', ')}${list.length > 5 ? ', …' : ''}`, {
      details: { action: actionOf(first), documents: list.slice(0, 200).map((m) => ({ id: m.v.id, type: m.v.type, ...(m.v.takedown ? { action: m.v.takedown } : {}) })), rules: hit.map(ruleKey), approvers, need: Math.max(1, ...hit.map((r) => r.count ?? 1)), exception },
      hint: first.takedown ? `Nothing was changed: ${first.id} is still published. Request the review: { "actionType": "separe.action.document.requestReview", "publishedId": "${first.id}", "action": "${first.takedown}" } on /data/actions (MCP: run_document_actions), then ${first.takedown} it once it is approved.`
        + (exception ? ' A project administrator signed in to the Studio may do it without the review and says why.' : '')
        : `Nothing was published. Save the change as a draft and request the review: { "actionType": "separe.action.document.requestReview", "publishedId": "${first.id}" } on /data/actions (MCP: run_document_actions), then publish it once it is approved.`
        + (exception ? ' A project administrator signed in to the Studio may publish without it and says why.' : ''),
    })
  }

  // ------------------------------------------------------------------------------------------------ is it approved?
  #rows(datasetId: string, documentId: string, action: ReviewAction): DocumentReview[] {
    return (stmt(this.#db, 'SELECT * FROM document_reviews WHERE dataset_id = ? AND document_id = ? AND action = ? ORDER BY created_at DESC, id DESC').all(datasetId, documentId, action) as Row[]).map(ROW)
  }
  #hasLive(datasetId: string): boolean {
    return readCache(this.#db).get(`reviews:live:${datasetId}`, () => !!stmt(this.#db, "SELECT 1 AS x FROM document_reviews WHERE dataset_id = ? AND state IN ('open','approved') LIMIT 1").get(datasetId))
  }
  /**
   * The draft goes live only with the approval that is current for it. Another source (a release version, a promotion, a
   * restore) is approved when exactly its content was approved before, in this dataset or another one of the project.
   * A document is taken down only with an open approval of that action on the version that is live here; one given for a
   * release holds for that release only.
   */
  #approved(ctx: Pick<Ctx, 'project' | 'ds'>, v: Pick<PublishedVersion, 'id' | 'draft' | 'takedown'>, key: string, hit: LevelRule[], releaseId?: string): boolean {
    const rows = v.takedown ? this.#rows(ctx.ds.id, v.id, v.takedown).filter((r) => (r.releaseId === null || r.releaseId === releaseId) && r.state === 'approved' && r.contentKey === key)
      : v.draft ? this.#rows(ctx.ds.id, v.id, 'publish').filter((r) => r.releaseId === null && r.state === 'approved' && r.contentKey === key)
      : (stmt(this.#db, "SELECT * FROM document_reviews WHERE project_id = ? AND document_id = ? AND action = 'publish' AND (content_key = ? OR published_key = ?)").all(ctx.project.id, v.id, key, key) as Row[]).map(ROW)
        .filter((r) => r.state === 'approved' || r.state === 'published' || r.state === 'changed')
    return rows.some((r) => this.#holds(ctx, r, hit))
  }
  /** Does this approval still meet the rules as they are now? */
  #holds(ctx: Pick<Ctx, 'project' | 'ds'>, r: DocumentReview, hit: LevelRule[]): boolean {
    if (r.exception) return hit.every((x) => x.exception !== false)
    if (!r.approvedBy.length) return false
    const c = countApprovers(this.app, projectPlace(ctx.project.id), hit, r.approvedBy.map((a) => a.id), this.mayApprove(ctx, r.type, r.authors))
    return c.have.length >= c.need
  }
  /** May this person approve a document of the type: they may publish it, and they did not change it. */
  mayApprove(ctx: Pick<Ctx, 'project' | 'ds'>, type: string, authors: readonly string[]): (u: User) => boolean {
    return (u) => {
      if (authors.includes(u.id)) return false
      const access = this.app.identity.userAccess(ctx.project.id, u)
      return !!access && can(access, 'content:publish', ctx.ds.name, type)
    }
  }

  /**
   * The people whose decision in the Inbox is this very write: they published an agent's draft or a review there, or
   * approved the held call that publishes. A held call is a review of what it shows: the draft, when it is still the one
   * they saw, or the content in the call itself, which its writer does not approve. It is none of a release's versions
   * or of another dataset's content: the call only names them. A call that takes a document down shows which one: it
   * counts while the published version is the one they saw. Null when they are not enough.
   */
  #deciding(ctx: Ctx, v: PublishedVersion, hit: LevelRule[], review: ReviewOptions, agent: Ctx['access']['agent'], dryRun: boolean): string[] | null {
    let people = review.approvedBy
    if (!people) {
      const a = approvalFor(writeTag(ctx.access, agent))
      const seen = v.takedown ? v.source : this.app.store.load(ctx.ds).get(draftOf(v.id))
      if (!a?.task || review.releaseId || !(v.draft || v.direct || v.takedown) || (seen && Date.parse(String(seen._updatedAt)) > Date.parse(a.heldAt))) return null
      people = [...votersOf(this.app, ctx.project.id, a.task), a.userId]
    }
    const c = countApprovers(this.app, projectPlace(ctx.project.id), hit, people, this.mayApprove(ctx, v.type, v.takedown && !review.approvedBy ? [...this.#writers(ctx, v), ...this.#withTokenOwners(ctx.ds, [ctx.access.author])] : this.#writers(ctx, v)))
    return c.have.length >= c.need || (dryRun && review.pending) ? c.have : null
  }

  // ------------------------------------------------------------------------------------------------ the exception
  /** The reason, when the caller may publish without the approval; else why not. */
  #exception(ctx: Ctx, list: { hit: LevelRule[] }[], e: { reason: unknown }): string {
    if (!isPerson(ctx.access) || !can(ctx.access, 'admin', ctx.ds.name)) {
      throw new SepareError(403, 'review_exception_forbidden', 'Only a project administrator signed in to the Studio publishes or takes down without the review', { hint: 'Request the review instead. Agents and API tokens never use the exception' })
    }
    const no = list.flatMap((m) => m.hit).filter((r) => r.exception === false)
    if (no.length) throw new SepareError(403, 'review_exception_forbidden', 'The approval rule allows no exception', { details: { rules: [...new Set(no.map(ruleKey))] }, hint: 'Request the review: an approver the rule names lets it through' })
    const reason = typeof e.reason === 'string' ? e.reason.trim() : ''
    if (!reason || reason.length > MAX_REASON) throw new SepareError(400, 'review_reason_required', `Going on without the review needs a written reason of up to ${MAX_REASON} characters`, { hint: '"reviewException": { "reason": "The price was wrong and legal is away" }. It is kept in Activity' })
    return reason
  }
  /** An exception for something that goes live later (a schedule): it holds for exactly this content. */
  except(ctx: Ctx, versions: PublishedVersion[], e: { reason: unknown }, releaseId: string | null = null): void {
    for (const v of versions) {
      const key = reviewKey(v.source), hit = this.covering(ctx, v.type, undefined, actionOf(v))
      if (!hit.length || unchanged(v) || this.#approved(ctx, v, key, hit, releaseId ?? undefined)) continue
      const reason = this.#exception(ctx, [{ hit }], e)
      this.#store(ctx, v, key, { exception: reason, state: 'approved', releaseId })
      this.#recordException(ctx, v, hit, reason)
    }
  }
  #recordException(ctx: Ctx, v: PublishedVersion, hit: LevelRule[], reason: string) {
    const title = this.#title(ctx, v.source)
    this.app.activity.record({ action: 'review.exception', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, target: { type: 'document', id: v.id, label: title }, docType: v.type,
      details: { reason, rules: hit.map(ruleKey), ...(v.takedown ? { action: v.takedown } : {}) } })
  }

  // ------------------------------------------------------------------------------------------------ rows
  #store(ctx: Ctx, v: PublishedVersion, key: string, o: { approvedBy?: string[]; exception?: string; state?: 'approved'; releaseId?: string | null }) {
    const now = nowIso()
    const who = actorOf(ctx.access)
    const state = o.state ?? 'published'
    const approved = o.approvedBy ? JSON.stringify(o.approvedBy.map((id) => ({ id, at: now }))) : null
    const decided = o.approvedBy?.at(-1) ?? who.id
    const open = v.draft || v.takedown ? this.#rows(ctx.ds.id, v.id, actionOf(v)).find((r) => r.releaseId === null && r.contentKey === key && (r.state === 'open' || r.state === 'approved')) : undefined
    if (open) {
      stmt(this.#db, 'UPDATE document_reviews SET state = ?, approved_by = COALESCE(?, approved_by), exception_by = ?, exception_reason = ?, decided_by = ?, decided_at = ?, published_key = ? WHERE id = ?')
        .run(state, approved, o.exception ? who.id : null, o.exception ?? null, decided, now, state === 'published' ? reviewKey(v.after) : null, open.id)
      return
    }
    this.#insert(ctx, { documentId: v.id, releaseId: o.releaseId ?? null, action: actionOf(v), type: v.type, title: this.#title(ctx, v.source), contentKey: key, rev: null, state, note: null, authors: this.#writers(ctx, v),
      publishedKey: state === 'published' ? reviewKey(v.after) : null, approvedBy: approved, exceptionBy: o.exception ? who.id : null, exceptionReason: o.exception ?? null, decidedBy: decided, decidedAt: now })
  }
  #insert(ctx: Ctx, r: { documentId: string; releaseId: string | null; action: ReviewAction; type: string; title: string | null; contentKey: string; rev: string | null; state: ReviewState; note: string | null; authors: string[];
    publishedKey?: string | null; approvedBy?: string | null; exceptionBy?: string | null; exceptionReason?: string | null; decidedBy?: string | null; decidedAt?: string | null }): string {
    const id = newId('rev'), who = actorOf(ctx.access)
    stmt(this.#db, `INSERT INTO document_reviews (id, project_id, dataset_id, document_id, release_id, action, doc_type, title, content_key, published_key, rev, state, requested_by, requested_kind, requested_label, note, authors, approved_by, exception_by, exception_reason, decided_by, created_at, decided_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, ctx.project.id, ctx.ds.id, r.documentId, r.releaseId, r.action, r.type, r.title, r.contentKey, r.publishedKey ?? null, r.rev, r.state, who.id, who.kind, who.label, r.note,
      JSON.stringify(r.authors), r.approvedBy ?? null, r.exceptionBy ?? null, r.exceptionReason ?? null, r.decidedBy ?? null, nowIso(), r.decidedAt ?? null)
    return id
  }
  #title(ctx: Pick<Ctx, 'project'>, d: Obj): string | null {
    return documentTitle(this.app.schemas.get(ctx.project.id).get(String(d._type)), d as Doc, ctx.project.settings.i18n.defaultLanguage) || null
  }

  /** Inside every commit: a draft that changed asks again, a published one closes its review, a discarded one withdraws it. */
  onCommit(ctx: Ctx, w: { upserts: Doc[]; deletes: string[]; reviewed?: PreparedWrite['reviewed']; kinds?: PreparedWrite['kinds']; previous?: PreparedWrite['previous'] }) {
    if (w.kinds?.size && [...w.kinds.values()].every((k) => k === 'sites')) return this.#keepReviews(ctx, w)
    const passed = isObj(w.reviewed) ? w.reviewed as Exclude<PreparedWrite['reviewed'], 'exempt'> : undefined
    passed?.record?.()
    const drafts = new Map<string, string | null>()
    for (const d of w.upserts) if (isDraftId(d._id)) drafts.set(baseOf(d._id), reviewKey(d))
    for (const id of w.deletes) if (isDraftId(id)) drafts.set(baseOf(id), null)
    const live = w.upserts.filter((d) => !isDraftId(d._id) && !ASSET_TYPES.has(d._type))
    const down = new Map<string, Takedown>()
    for (const id of w.deletes) if (!isDraftId(id)) down.set(id, w.upserts.some((d) => d._id === draftOf(id)) || (!w.deletes.includes(draftOf(id)) && this.app.store.load(ctx.ds).has(draftOf(id))) ? 'unpublish' : 'delete')
    if ((!drafts.size && !live.length && !down.size) || !this.#hasLive(ctx.ds.id)) return
    const rows = (stmt(this.#db, "SELECT * FROM document_reviews WHERE dataset_id = ? AND state IN ('open','approved')").all(ctx.ds.id) as Row[]).map(ROW)
    if (!rows.length) return
    const published = new Map(live.map((d) => [d._id, d]))
    const now = nowIso()
    for (const r of rows) {
      const to = published.get(r.documentId)
      if (r.action !== 'publish') { // TES-973: it is about the version that is live
        const how = down.get(r.documentId)
        if (how) stmt(this.#db, 'UPDATE document_reviews SET state = ?, decided_at = COALESCE(decided_at, ?) WHERE id = ?').run(how === r.action && r.state === 'approved' ? 'published' : 'cancelled', now, r.id)
        else if (to && reviewKey(to) !== r.contentKey) this.#close(r.id, 'changed')
        continue
      }
      if (to && (passed?.sources?.get(r.documentId) ?? reviewKey(to)) === r.contentKey) {
        stmt(this.#db, "UPDATE document_reviews SET state = 'published', published_key = ?, decided_at = COALESCE(decided_at, ?) WHERE id = ?").run(r.approvedBy.length || r.exception ? reviewKey(to) : null, now, r.id)
      } else if (r.releaseId === null && drafts.has(r.documentId) && drafts.get(r.documentId) !== r.contentKey) {
        stmt(this.#db, 'UPDATE document_reviews SET state = ?, decided_at = COALESCE(decided_at, ?) WHERE id = ?').run(drafts.get(r.documentId) === null && !to ? 'cancelled' : 'changed', now, r.id)
      }
    }
  }

  /** TES-960: the server gave documents to a website: what was asked about or approved is the same content, under its new key. */
  #keepReviews(ctx: Ctx, w: { upserts: Doc[]; previous?: PreparedWrite['previous'] }) {
    if (!stmt(this.#db, 'SELECT 1 FROM document_reviews WHERE dataset_id = ? LIMIT 1').get(ctx.ds.id)) return
    for (const d of w.upserts) {
      const was = w.previous?.get(d._id)
      if (!was) continue
      const id = baseOf(d._id), from = reviewKey(was), to = reviewKey(d)
      stmt(this.#db, 'UPDATE document_reviews SET content_key = ? WHERE dataset_id = ? AND document_id = ? AND release_id IS NULL AND content_key = ?').run(to, ctx.ds.id, id, from)
      if (!isDraftId(d._id)) stmt(this.#db, 'UPDATE document_reviews SET published_key = ? WHERE dataset_id = ? AND document_id = ? AND published_key = ?').run(to, ctx.ds.id, id, from)
    }
  }

  // ------------------------------------------------------------------------------------------------ authors
  /** Who changed the draft since the document was last published or discarded (user and token ids; see the file header). */
  authorsOf(ctx: Pick<Ctx, 'ds'>, documentId: string): string[] {
    const out = new Set<string>()
    for (const r of this.app.store.history(ctx.ds, draftOf(documentId), 1000)) {
      if (r.deleted) break
      if (NO_EDIT.has(r.kind)) continue
      out.add(r.author)
      const by = (r.agent as { approvedBy?: string; userId?: string } | null | undefined)
      if (by?.approvedBy) out.add(by.approvedBy)
      if (by?.userId) out.add(by.userId)
    }
    return this.#withTokenOwners(ctx.ds, out)
  }

  /**
   * The person who created an API token wrote what it wrote: else they would approve their own change by sending it with
   * a token. Tokens of a project, an organization and the server; not the credential of a custom agent (agent_id), whose
   * drafts people review. A deleted token is looked up in the activity log, so deleting it does not hide its owner.
   */
  #withTokenOwners(ds: Ctx['ds'], ids: Iterable<string>): string[] {
    const out = new Set(ids)
    for (const id of [...out]) {
      const table = TOKEN_TABLES[id.slice(0, 4)]
      if (!table) continue
      const row = stmt(this.#db, `SELECT * FROM ${table} WHERE id = ?`).get(id) as Row | undefined
      const owner = row ? (row.agent_id ? null : row.created_by)
        : (stmt(this.#db, `SELECT COALESCE(as_user_id, actor_id) AS id FROM audit_log WHERE project_id ${table === 'api_tokens' ? '= ?' : 'IS NULL'} AND target_id = ? AND action IN ('token.created', 'organization.token.created', 'instance_token.created') AND (as_user_id IS NOT NULL OR actor_kind = 'user') LIMIT 1`).get(...(table === 'api_tokens' ? [ds.projectId] : []), id) as Row | undefined)?.id
      if (typeof owner === 'string') out.add(owner)
    }
    return [...out]
  }

  /** The authors of a version that goes live: of the draft, and whoever sends content of its own (the person behind an agent). */
  #writers(ctx: Ctx, v: PublishedVersion): string[] {
    // Who asks to take a document down: of the request that is open, else whoever sends the write.
    if (v.takedown) return this.#rows(ctx.ds.id, v.id, v.takedown).find((r) => r.state === 'open' && r.releaseId === null)?.authors ?? this.#withTokenOwners(ctx.ds, [ctx.access.author])
    const by = this.authorsOf(ctx, v.id)
    return v.direct ? this.#withTokenOwners(ctx.ds, [...by, ctx.access.author]) : by
  }

  /** Somebody else approves what this person changed. */
  ownChange(ctx: Pick<Ctx, 'project' | 'ds'>, type: string, action: ReviewAction = 'publish'): SepareError {
    const rules = this.covering(ctx, type, undefined, action).map(ruleKey)
    return action === 'publish' ? reviewOwnChange(rules) : new SepareError(403, 'review_own_change', 'You asked for this, so somebody else approves it', { details: { rules }, hint: 'Ask another approver' })
  }
  /** Does somebody who changed the document (or asked to take it down) leave its approval to others? Only where a rule covers it. */
  isAuthor(ctx: Pick<Ctx, 'project' | 'ds'>, r: DocumentReview, userId: string): boolean {
    return r.authors.includes(userId) && this.covering(ctx, r.type, undefined, r.action).length > 0
  }

  // ------------------------------------------------------------------------------------------------ requests
  /** What would go live: the draft of a document, or its version in a release; for a takedown the published version. */
  #source(ctx: Ctx, documentId: string, releaseId: string | null, action: ReviewAction): { doc: Doc; rev: string | null; authors: string[] } | null {
    if (action !== 'publish') {
      const d = this.app.store.load(ctx.ds).get(documentId)
      return d && (!releaseId || this.#versionAction(ctx.ds.id, releaseId, documentId) === action) ? { doc: d, rev: (d._rev as string) ?? null, authors: this.#withTokenOwners(ctx.ds, [ctx.access.author]) } : null
    }
    if (!releaseId) {
      const d = this.app.store.load(ctx.ds).get(draftOf(documentId))
      return d ? { doc: d, rev: (d._rev as string) ?? null, authors: this.authorsOf(ctx, documentId) } : null
    }
    const r = stmt(this.#db, "SELECT doc, doc_type, rev, created_by, editors FROM release_documents WHERE dataset_id = ? AND release_id = ? AND document_id = ? AND action = 'upsert'").get(ctx.ds.id, releaseId, documentId) as Row | undefined
    if (!r?.doc) return null
    return { doc: { ...(parseJsonColumn(r.doc, {}) as Obj), _id: documentId, _type: r.doc_type } as Doc, rev: r.rev, authors: this.#withTokenOwners(ctx.ds, r.editors ? parseJsonColumn(r.editors, []) as string[] : [r.created_by as string]) }
  }

  /** What an open release does with a document: publishes a version of it, or unpublishes it. */
  #versionAction(datasetId: string, releaseId: string, documentId: string): ReviewAction | null {
    const v = stmt(this.#db, "SELECT d.action FROM release_documents d JOIN releases x ON x.dataset_id = d.dataset_id AND x.id = d.release_id WHERE d.dataset_id = ? AND d.release_id = ? AND d.document_id = ? AND x.state IN ('active','scheduled')").get(datasetId, releaseId, documentId) as { action: string } | undefined
    return v ? (v.action === 'unpublish' ? 'unpublish' : 'publish') : null
  }

  /**
   * TES-956: may the caller ask for a review that no rule asks for: a person (not an agent, a token or "see as") who may
   * edit the document and not publish it. Whoever may publish it needs nobody.
   */
  mayAskAnyway(ctx: Ctx, type: string): boolean {
    return isPerson(ctx.access) && this.#reviewable(ctx.project.id, type) && can(ctx.access, 'content:write', ctx.ds.name, type) && !can(ctx.access, 'content:publish', ctx.ds.name, type)
  }

  /**
   * Ask for the review of a draft (or of its version in a release), or of unpublishing or deleting the document. The
   * same content is asked about once.
   */
  request(ctx: Ctx, input: { id: string; releaseId?: string | null; action?: ReviewAction; note?: unknown }, o: { dryRun?: boolean } = {}): { id: string; review: ReviewInfo; created: boolean; dryRun?: true } {
    const id = baseOf(input.id), releaseId = input.releaseId || null
    const raw = this.app.store.load(ctx.ds)
    const known = raw.get(draftOf(id)) ?? raw.get(id)
    if (known && !this.app.content.canRead(ctx, known)) throw documentNotFound(id)
    if (!known && !releaseId) throw documentNotFound(id)
    if (input.note !== undefined && input.note !== null && (typeof input.note !== 'string' || input.note.length > MAX_REASON)) throw new SepareError(400, 'bad_request', `note must be text of up to ${MAX_REASON} characters`)
    if (releaseId && input.action === 'delete') throw new SepareError(400, 'bad_request', 'A release publishes or unpublishes a document, it does not delete it', { hint: 'Leave releaseId out, or leave action out: the review is of what the release does' })
    const action = input.action ?? (releaseId && this.#versionAction(ctx.ds.id, releaseId, id) === 'unpublish' ? 'unpublish' : 'publish')
    const src = this.#source(ctx, id, releaseId, action)
    if (src && !this.app.content.canRead(ctx, src.doc)) throw documentNotFound(id)
    const type = src?.doc._type ?? known?._type ?? ''
    if (!can(ctx.access, 'content:write', ctx.ds.name, type)) throw forbidden('content:write')
    const locked = known && this.app.sharing.refusal(ctx, known, 'edit')
    if (locked) throw locked
    if (!src && action !== 'publish') throw new SepareError(409, 'review_nothing_to_publish', releaseId ? `Release ${releaseId} does not unpublish ${id}` : `${id} is not published`, { hint: 'Only a published document is taken down after a review; a draft that was never published is deleted without one' })
    if (!src) throw new SepareError(409, 'review_nothing_to_publish', releaseId ? `Release ${releaseId} publishes no version of ${id}` : `${id} has no unpublished changes`, { hint: releaseId ? 'Add the document to the release first' : 'Save a change first: the review is of the draft' })
    const hit = this.covering(ctx, type, undefined, action)
    if (!hit.length && action !== 'publish') throw new SepareError(409, 'review_not_needed', `No approval rule asks for a review before ${id} is ${action === 'delete' ? 'deleted' : 'unpublished'}`, { hint: 'Whoever may publish it takes it down' })
    if (!hit.length && (releaseId || !this.mayAskAnyway(ctx, type))) throw new SepareError(409, 'review_not_needed', `No approval rule asks for a review of ${id}`, { hint: 'Whoever may publish it publishes it. To ask somebody to read it, use a review request (POST …/inbox/review-requests)' })
    const v = action === 'publish' ? this.app.content.validateDocs(ctx, [src.doc], { forPublish: true })[0] : null
    if (v && !v.valid) throw new SepareError(422, 'validation_failed', `${id} has ${v.errors.length} error(s)`, { details: v.errors.map((e) => ({ documentId: id, ...e })), hint: 'Fix the draft first: only what can be published is reviewed' })
    const key = reviewKey(src.doc)
    const same = this.#rows(ctx.ds.id, id, action).filter((r) => r.releaseId === releaseId)
    const current = same.find((r) => r.contentKey === key && (r.state === 'open' || (r.state === 'approved' && (!hit.length || this.#holds(ctx, r, hit)))))
    if (current || o.dryRun) return { id, review: this.#view(ctx, src.doc, releaseId, hit, current ?? null, src.authors, { action }), created: false, ...(o.dryRun ? { dryRun: true as const } : {}) }
    for (const r of same) if (r.state === 'open' || r.state === 'approved') this.#close(r.id, 'changed')
    const title = this.#title(ctx, src.doc)
    const rid = this.#insert(ctx, { documentId: id, releaseId, action, type, title, contentKey: key, rev: src.rev, state: 'open', note: typeof input.note === 'string' && input.note.trim() ? input.note.trim() : null, authors: src.authors })
    this.app.activity.record({ action: 'review.requested', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, target: { type: 'document', id, label: title }, docType: type, details: { reviewId: rid, rules: hit.map(ruleKey), ...(action !== 'publish' ? { action } : {}), ...(releaseId ? { releaseId } : {}) } })
    return { id, review: this.#view(ctx, src.doc, releaseId, hit, this.review(rid), src.authors, { action }), created: true }
  }
  #close(id: string, state: ReviewState) { stmt(this.#db, 'UPDATE document_reviews SET state = ?, decided_at = ? WHERE id = ?').run(state, nowIso(), id) }

  /** One request. An open one whose release changed the version or left its release is closed on the way. */
  review(id: string): DocumentReview | null {
    const r = stmt(this.#db, 'SELECT * FROM document_reviews WHERE id = ?').get(id) as Row | undefined
    return r ? this.#fresh(ROW(r)) : null
  }
  /** The requests of a project, newest first (recorded approvals and exceptions nobody asked about are left out). */
  list(projectId: string, o: { open?: boolean; closed?: boolean; documentId?: string; limit?: number } = {}): DocumentReview[] {
    const where = o.open ? " AND state = 'open'" : o.closed ? " AND state <> 'open'" : ''
    return (stmt(this.#db, `SELECT * FROM document_reviews WHERE project_id = ? AND rev IS NOT NULL${where}${o.documentId ? ' AND document_id = ?' : ''} ORDER BY created_at DESC, id LIMIT ?`)
      .all(projectId, ...(o.documentId ? [o.documentId] : []), o.limit ?? 200) as Row[]).map((r) => this.#fresh(ROW(r))).filter((r) => (o.open ? r.state === 'open' : true))
  }
  #fresh(r: DocumentReview): DocumentReview {
    if (r.state !== 'open' || !r.releaseId) return r
    if (r.action !== 'publish') {
      if (this.#versionAction(r.datasetId, r.releaseId, r.documentId) === r.action) return r
      this.#close(r.id, 'cancelled')
      return { ...r, state: 'cancelled' }
    }
    const v = stmt(this.#db, "SELECT d.doc FROM release_documents d JOIN releases x ON x.dataset_id = d.dataset_id AND x.id = d.release_id WHERE d.dataset_id = ? AND d.release_id = ? AND d.document_id = ? AND d.action = 'upsert' AND x.state IN ('active','scheduled')")
      .get(r.datasetId, r.releaseId, r.documentId) as { doc: string } | undefined
    if (v?.doc && reviewKey(parseJsonColumn(v.doc, {}) as Obj) === r.contentKey) return r
    this.#close(r.id, 'changed')
    return { ...r, state: 'changed' }
  }
  /** The content a request is about, while it is open. */
  contentOf(ctx: Ctx, r: DocumentReview): Doc | null { return this.#source(ctx, r.documentId, r.releaseId, r.action)?.doc ?? null }

  /** Decide an open request (the Inbox checked who may; src/agent/publish-review.ts). False: somebody was faster. */
  decide(ctx: Ctx, r: DocumentReview, state: 'approved' | 'rejected' | 'cancelled', o: { voters?: string[]; comment?: string | null }): boolean {
    const who = actorOf(ctx.access), now = nowIso()
    const done = stmt(this.#db, "UPDATE document_reviews SET state = ?, approved_by = ?, decided_by = ?, comment = ?, decided_at = ? WHERE id = ? AND state = 'open'")
      .run(state, o.voters?.length ? JSON.stringify(o.voters.map((id) => ({ id, at: now }))) : null, who.id, o.comment ? o.comment.slice(0, MAX_REASON) : null, now, r.id)
    if (!Number(done.changes)) return false
    this.decided(ctx, r, state, o.comment)
    return true
  }
  /** Activity and the note to the person who asked. */
  decided(ctx: Ctx, r: DocumentReview, state: 'approved' | 'rejected' | 'cancelled' | 'published', comment?: string | null) {
    this.app.activity.record({ action: state === 'rejected' ? 'review.rejected' : state === 'cancelled' ? 'review.cancelled' : 'review.approved', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access,
      target: { type: 'document', id: r.documentId, label: r.title }, docType: r.type, details: { reviewId: r.id, ...(r.action !== 'publish' ? { action: r.action } : {}), ...(state === 'published' ? { published: true } : {}), ...(comment ? { comment: comment.slice(0, MAX_REASON) } : {}) } })
    const asked = this.app.admin.userById(r.requestedBy.id)
    const who = actorOf(ctx.access)
    if (!asked || state === 'cancelled' || asked.id === who.id) return
    const name = docName(r.title, r.documentId)
    const [did, may] = { publish: ['published', 'it can be published'], unpublish: ['unpublished', 'it can be unpublished'], delete: ['deleted', 'it can be deleted'] }[r.action]
    const what = r.action === 'publish' ? name : `${r.action === 'delete' ? 'deleting' : 'unpublishing'} ${name}`
    notify(this.app, [asked], { kind: 'review.decided', projectId: ctx.project.id, dataset: ctx.ds.name, key: `review-decided:${r.id}`, actor: { kind: who.kind, id: who.id, label: who.label },
      subject: { title: state === 'rejected' ? `${who.label} did not approve ${what}` : state === 'published' ? `${who.label} approved and ${did} ${name}` : `${who.label} approved ${what}: ${may}`, ...(comment ? { text: comment.slice(0, 300) } : {}),
        path: r.releaseId ? `releases/${encodeURIComponent(r.releaseId)}` : `content/${encodeURIComponent(r.type)}/${encodeURIComponent(r.documentId)}`, documentId: r.documentId, type: r.type } })
  }

  // ------------------------------------------------------------------------------------------------ the editor's state
  /**
   * The review of a document's draft as the caller sees it. Null when no rule covers the document, unless somebody asked
   * anyway or the caller may (required is false then). `takedown`: where a rule holds unpublishing and deleting too.
   */
  info(ctx: Ctx, documentId: string): ReviewInfo | null {
    const raw = this.app.store.load(ctx.ds)
    const draft = raw.get(draftOf(documentId)), pub = raw.get(documentId)
    const d = draft ?? pub
    if (!d) return null
    const hit = this.covering(ctx, d._type)
    const row = draft ? this.#rows(ctx.ds.id, documentId, 'publish').find((r) => r.releaseId === null && r.rev !== null || r.exception && r.state === 'approved') ?? null : null
    const changed = !!draft && !(pub && reviewKey(pub) === reviewKey(draft))
    if (!hit.length) {
      const asked = row && (row.state === 'open' || row.requestedBy.id === ctx.access.author && row.state !== 'published' && row.state !== 'cancelled')
      const ask = changed && this.mayAskAnyway(ctx, d._type)
      return asked || ask ? { ...this.#view(ctx, d, null, hit, row, this.authorsOf(ctx, documentId), { required: false }), ...(ask ? { mayAsk: true } : {}) } : null
    }
    const down = pub ? this.covering(ctx, pub._type, undefined, 'unpublish') : []
    const of = (action: Takedown) => {
      const r = this.#rows(ctx.ds.id, documentId, action).find((x) => x.releaseId === null && (x.rev !== null || x.exception && x.state === 'approved')) ?? null
      return this.#view(ctx, pub!, null, down, r, r?.authors ?? [], { action })
    }
    return { ...this.#view(ctx, d, null, hit, row, draft ? this.authorsOf(ctx, documentId) : [], { required: changed }), ...(down.length ? { takedown: { unpublish: of('unpublish'), delete: of('delete') } } : {}) }
  }
  #view(ctx: Ctx, d: Doc, releaseId: string | null, hit: LevelRule[], row: DocumentReview | null, authors: string[], { required = true, action = 'publish' }: { required?: boolean; action?: ReviewAction } = {}): ReviewInfo {
    if (!hit.length) required = false // nobody has to ask: a request is answered, and nothing waits for it
    const approved = hit.length ? required && this.#approved(ctx, { id: baseOf(d._id), draft: !releaseId, ...(action !== 'publish' ? { takedown: action } : {}) }, reviewKey(d), hit, releaseId ?? undefined) : row?.state === 'approved'
    const state: ReviewInfo['state'] = approved ? 'approved' : !row || row.state === 'published' || row.state === 'cancelled' || row.state === 'approved' ? 'none' : row.state
    const shown = state === 'none' ? null : row
    const name = (id: string) => this.app.admin.userById(id)?.name || 'A member'
    const need = Math.max(1, ...hit.map((r) => r.count ?? 1))
    return {
      required, state, need, approvers: approversInWords(this.app, projectPlace(ctx.project.id), hit), rules: hit.map(ruleKey),
      exception: hit.every((r) => r.exception !== false) && isPerson(ctx.access) && can(ctx.access, 'admin', ctx.ds.name), author: hit.length > 0 && authors.includes(ctx.access.author),
      ...(shown ? { taskId: `publish:${shown.id}`, requestedBy: shown.requestedBy.label, requestedByMe: shown.requestedBy.id === ctx.access.author, requestedAt: shown.createdAt, note: shown.note,
        approvedBy: (shown.state === 'open' ? votersOf(this.app, ctx.project.id, `publish:${shown.id}`).map((id) => ({ id })) : shown.approvedBy).map((a) => name(a.id)),
        ...(shown.decidedBy && shown.state !== 'open' ? { decidedBy: name(shown.decidedBy), decidedAt: shown.decidedAt } : {}), comment: shown.comment, ...(shown.exception ? { exceptionReason: shown.exception.reason } : {}) } : {}),
    }
  }
}

/** The review of a document as the editor and agents see it (`review` of a document's info). */
export interface ReviewInfo {
  /** The draft holds changes that go live only with an approval. */
  required: boolean
  /** none: nobody asked yet. changed: the draft changed after it was asked about or approved. */
  state: 'none' | 'open' | 'approved' | 'rejected' | 'changed'
  need: number
  /** Who may approve, in words; null: whoever may publish it. */
  approvers: string | null
  rules: string[]
  /** May the caller publish without the approval, with a reason? */
  exception: boolean
  /** Did the caller change the draft, or ask to take the document down (then somebody else approves it)? */
  author: boolean
  /** No rule asks for a review, and the caller, who may not publish the draft, may ask for one (TES-956). */
  mayAsk?: boolean
  /** Unpublishing and deleting the published version wait for a review as well (TES-973): the state of each. */
  takedown?: Record<Takedown, ReviewInfo>
  taskId?: string
  requestedBy?: string
  requestedByMe?: boolean
  requestedAt?: string
  note?: string | null
  approvedBy?: string[]
  decidedBy?: string
  decidedAt?: string | null
  comment?: string | null
  exceptionReason?: string
}

const actionOf = (v: PublishedVersion): ReviewAction => v.takedown ?? 'publish'
/** Stored again with the content that is live already: nothing to review. */
const unchanged = (v: PublishedVersion): boolean => !v.takedown && !!v.before && reviewKey(v.before) === reviewKey(v.after)

function actorOf(a: Access): { id: string; kind: string; label: string } {
  const p = a.principal
  if (p.kind === 'user') return { id: a.author, kind: p.agent ? 'agent' : 'user', label: p.user.name || 'A member' }
  if (p.kind === 'personal') return { id: a.author, kind: 'agent', label: p.credential.label || p.user.name || 'An agent' }
  if (p.kind === 'token') return { id: a.author, kind: 'token', label: p.token.label || 'An API token' }
  return { id: a.author, kind: 'system', label: 'Separe' }
}

/** `reviewException: { reason }` of a request, as the gate takes it: the gate says who may use it and what is wrong with it. */
export const exceptionOf = (b: Obj): { exception?: { reason: unknown } } => (b.reviewException === undefined || b.reviewException === null ? {} : { exception: { reason: isObj(b.reviewException) ? b.reviewException.reason : undefined } })

/** App start: the gate of every write, and the listener that keeps the requests in step with the drafts. */
export function installDocumentReviews(app: App): DocumentReviews {
  const s = new DocumentReviews(app)
  app.content.reviews = s
  app.content.listen({ name: 'document-reviews', drafts: true, quiet: true, inTransaction: true, run: (ctx, w) => s.onCommit(ctx, w) })
  return s
}
