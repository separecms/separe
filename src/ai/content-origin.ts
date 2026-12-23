// TES-935: who wrote a private document, for the trifecta rule (src/ai/runtime/taint.ts). Content that project members
// wrote is trusted for publishing (not for sending data out); everything else a run reads from a private type is text
// from outside. The answer comes from what the server recorded, never from what a document says, and it fails closed:
// a document is the members' only when every one of these is known.
//
//   the stored version   the text that was read is the document's current draft or published version, not a release
//                        version, an old revision or an item in the Trash
//   every write          each revision since the document was created was made by a person signed in to the Studio who
//                        may write content in the project today, without an agent tag: no API token, no MCP client, no AI
//                        agent, no automation, no anonymous visitor
//   no copies            no revision brought text from somewhere else: an import, a restore, a promotion from another
//                        dataset, a release, a duplicate, a page from a template, a translation or synced fields
//   the whole history    every write since the document's creation still has its revision (history retention removes old
//                        ones; a copied dataset has none)
//   nothing embedded     no embed: its text was fetched from another site
//   nothing pasted       no eight words in a row that a form submission of the project holds too
//
// TES-935: a person's review stands in for the members' authorship, write by write: a write whose text a person read and
// approved at exactly the revision they saw (./content-reviews.ts) counts like a member's, while that person is a member.
// Every other write is judged as above, so a later write by an agent, a token, an import or an automation marks the
// document again, and an earlier one that nobody reviewed keeps the mark. In a document with such a review, a member's
// write that says it only moved text (a publish, a visibility change) must have left the text as it was: a revision from
// before the review that came back in the same request is no text anyone approved.
//
// What the server cannot see stays a person's word: text a member typed or pasted from an email or a web page is that
// member's text. Sending data out waits for a person in both cases.
import type { App } from '../server/context.ts'
import type { Dataset, RevisionMeta, User, WriteLogEntry } from '../store/types.ts'
import type { Doc } from '../query/index.ts'
import type { OriginJudge } from '../lib/read-tracker.ts'
import { can } from '../auth/permissions.ts'
import { privacyOf } from '../content/visibility.ts'
import { baseOf } from '../lib/names.ts'
import { isObj } from '../lib/json.ts'
import { canonicalJson } from '../content/field-hash.ts'
import { stampOf } from './provenance.ts'
import { reviewedWrites } from './content-reviews.ts'

/** Revision kinds that hold what their author wrote. Kinds that bring text from elsewhere, and unknown ones, do not count. */
const WRITTEN = new Set(['edit', 'publish', 'unpublish', 'discard', 'delete', 'cleanup'])
/** Revision kinds that never change what a document says, whoever caused them. */
const NEUTRAL = new Set(['visibility', 'sites'])
/** TES-935: kinds that leave the text as it was; checked in a document whose writes a person reviewed. */
const MOVES = new Set(['publish', 'unpublish', 'visibility', 'sites', 'review'])
/** More writes than this are not read: the document counts as text from outside. */
const MAX_WRITES = 1000
/** More documents than this in one read are not judged. */
const MAX_DOCUMENTS = 1000
/** A document's creation and its first revision are one write: this far apart at most. */
const SAME_WRITE_MS = 5_000
/** The store merges edits of one person that follow each other within this time (content-store.ts COALESCE_MS). */
const MERGE_MS = 60_000

/** The fields of a revision, without system fields and without the dates and numbers a publish or a formula sets. */
function said(doc: Doc): Map<string, string> {
  return new Map(Object.entries(doc).filter(([k, v]) => !k.startsWith('_') && v !== null && v !== undefined && typeof v !== 'number' && typeof v !== 'boolean' && !(typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(v))).map(([k, v]) => [k, canonicalJson(v)]))
}
/**
 * TES-935: did the write of revision `r` leave the text as it was? It must say what the draft or the published version
 * said right before it (`revs`: newest first).
 */
function movedOnly(app: App, ds: Dataset, id: string, r: RevisionMeta, revs: readonly RevisionMeta[]): boolean {
  if (r.deleted) return true
  const doc = app.store.revision(ds, id, r.rev)
  if (!doc) return false
  const now = said(doc)
  const older = revs.filter((x) => !x.deleted && x.transactionId !== r.transactionId && x.createdAt <= r.createdAt)
  return (['draft', 'published'] as const).some((version) => {
    const before = older.find((x) => x.version === version)
    const was = before && app.store.revision(ds, id, before.rev)
    if (!was) return false
    const then = said(was)
    return then.size === now.size && [...now].every(([k, v]) => then.get(k) === v)
  })
}

/**
 * Did only members write the document, from its creation to now? `log` is every write of it since then (the write log is
 * never pruned), and each one must have a revision that says what it was. A write without one is only accepted when the
 * store merged it into the same person's next edit; a revision that history retention removed leaves a write nobody can
 * account for. `reviewed`: the writes a person's review settles, with that person (TES-935).
 */
function writtenByMembers(app: App, ds: Dataset, doc: Doc, log: readonly WriteLogEntry[], member: (author: string) => boolean, reviewed: ReadonlyMap<string, string>): boolean {
  const created = Date.parse(String(doc._createdAt ?? ''))
  if (!Number.isFinite(created) || !log.length || log.length > MAX_WRITES || Date.parse(log[0].createdAt) > created + SAME_WRITE_MS) return false
  const revs = app.store.history(ds, baseOf(doc._id), MAX_WRITES * 2 + 1)
  if (revs.length > MAX_WRITES * 2 || !revs.some((r) => r.rev === doc._rev && !r.deleted)) return false
  const moved = new Set(revs.filter((r) => r.version === 'draft' && r.kind === 'publish' && r.deleted).map((r) => r.transactionId))
  const settled = log.some((w) => reviewed.has(w.transactionId))
  const ok = (r: RevisionMeta) => (!settled || !MOVES.has(r.kind) || movedOnly(app, ds, baseOf(doc._id), r, revs)) && (NEUTRAL.has(r.kind) || (!r.agent && (WRITTEN.has(r.kind) || (settled && r.kind === 'review')) && member(r.author)
    // A publish stores the draft and removes it in one write. Without the draft it came from a release, whose versions
    // have no history here.
    && (r.kind !== 'publish' || r.version === 'draft' || r.deleted || moved.has(r.transactionId))))
  const known = new Map<string, RevisionMeta[]>()
  for (const r of revs) known.set(r.transactionId, [...(known.get(r.transactionId) ?? []), r])
  return log.every((w, i) => {
    const by = reviewed.get(w.transactionId)
    if (by !== undefined) return member(by)
    const rows = known.get(w.transactionId)
    if (rows) return rows.every(ok)
    const next = log[i + 1]
    return !!next && !w.agent && !next.agent && next.author === w.author && member(w.author) && Date.parse(next.createdAt) - Date.parse(w.createdAt) < MERGE_MS
  })
}

/** Does the document hold text fetched from another site (an embed's snapshot)? Looks at 20,000 values at most, then says yes. */
export function holdsFetchedText(doc: unknown): boolean {
  let budget = 20_000
  const walk = (v: unknown): boolean => {
    if (!v || typeof v !== 'object') return false
    if (--budget < 0) return true
    if (Array.isArray(v)) return v.some(walk)
    const o = v as Record<string, unknown>
    if (typeof o.fetchedAt === 'string' || (o._type === 'embed' && ['title', 'text', 'html', 'authorName', 'authorHandle'].some((k) => typeof o[k] === 'string' && o[k]))) return true
    return Object.values(o).some(walk)
  }
  return walk(doc)
}

// ------------------------------------------------------------------ text of form submissions
/** Words in a row that count as the same text. */
const RUN = 8
/** A submitted field shorter than RUN words counts as a whole from this many words on. */
const SHORT = 5
/** A script without spaces: each character counts as a word. */
const WORDS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}]|[\p{L}\p{N}]+/gu
/** More submitted text than this is not compared: then nothing is cleared. */
const MAX_WORDS = 3_000_000

/** Two 32-bit hashes in one number (53 bits): collisions among millions of runs stay out of reach. */
function hash(words: readonly string[], from: number, n: number): number {
  let a = 0xdeadbeef, b = 0x41c6ce57
  for (let i = from; i < from + n; i++) {
    const w = words[i]
    for (let j = 0; j < w.length; j++) { const c = w.charCodeAt(j); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677) }
    a = Math.imul(a ^ 32, 2654435761); b = Math.imul(b ^ 32, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return 4294967296 * (2097151 & b) + (a >>> 0)
}
const wordsOf = (s: string) => s.normalize('NFKC').toLowerCase().match(WORDS) ?? []
/** The words of every text in a document, one list per block: the spans of a paragraph read as one text. */
function textsOf(doc: unknown): string[][] {
  const out: string[][] = []
  const walk = (v: unknown, key: string) => {
    if (typeof v === 'string') { if (!key.startsWith('_')) out.push(wordsOf(v)); return }
    if (Array.isArray(v)) { for (const x of v) walk(x, key); return }
    if (!isObj(v)) return
    if (Array.isArray(v.children) && v.children.every((c) => isObj(c))) out.push(wordsOf(v.children.map((c) => (typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join('')))
    for (const [k, x] of Object.entries(v)) walk(x, k)
  }
  walk(doc, '')
  return out.filter((w) => w.length)
}
const submitted = new WeakMap<Doc, number[]>()
/** What a submission's text leaves to compare: each run of RUN words, and short fields as they are. */
function submittedRuns(doc: Doc): number[] {
  let r = submitted.get(doc)
  if (!r) {
    r = []
    for (const w of textsOf(doc)) {
      if (w.length >= RUN) for (let i = 0; i + RUN <= w.length; i++) r.push(hash(w, i, RUN))
      else if (w.length >= SHORT) r.push(hash(w, 0, w.length))
    }
    submitted.set(doc, r)
  }
  return r
}
let last: { key: string; runs: Set<number> | null } | null = null
/** The runs of words of every form submission of the project (null: too many to compare). The last answer is kept. */
function submissionText(app: App, projectId: string): Set<number> | null {
  const forms = privacyOf(app.schemas.get(projectId)).forms
  const datasets = app.admin.datasets(projectId)
  const key = JSON.stringify([projectId, [...forms].sort(), datasets.map((d) => [d.id, app.store.generation(d)])])
  if (last?.key === key) return last.runs
  let runs: Set<number> | null = new Set()
  if (forms.size) scan: for (const ds of datasets) for (const d of app.store.load(ds).values()) {
    if (!forms.has(d._type)) continue
    for (const x of submittedRuns(d)) runs.add(x)
    if (runs.size > MAX_WORDS) { runs = null; break scan }
  }
  last = { key, runs }
  return runs
}
/** Does the document repeat text of a form submission of the project? */
function repeatsSubmission(app: App, projectId: string, doc: Doc): boolean {
  const runs = submissionText(app, projectId)
  if (!runs) return true
  if (!runs.size) return false
  return textsOf(doc).some((w) => {
    for (let n = SHORT; n <= RUN; n++) for (let i = 0; i + n <= w.length; i++) if (runs.has(hash(w, i, n))) return true
    return false
  })
}

// ------------------------------------------------------------------ the judge
/** What a document's own records say, kept while its stored version is the same object. */
const byRecords = new WeakMap<Doc, { authors: Set<string>; ok: boolean }>()

/** The judge of a run's reads (src/lib/read-tracker.ts): which of these documents only members of the project wrote. */
export function originJudge(app: App, projectId: string): OriginJudge {
  const members = new Map<string, boolean>()
  const member = (author: string): boolean => {
    let ok = members.get(author)
    if (ok === undefined) {
      const user = app.admin.userById(author) as User | undefined
      const access = user ? app.identity.access({ kind: 'user', user }, projectId) : null
      members.set(author, (ok = !!access && can(access, 'content:read') && can(access, 'content:write')))
    }
    return ok
  }
  return (datasetId, docs) => {
    const cleared = new Set<string>()
    const ds = app.admin.datasets(projectId).find((d) => d.id === datasetId)
    if (!ds || docs.length > MAX_DOCUMENTS) return cleared
    const forms = privacyOf(app.schemas.get(projectId)).forms
    const stored = app.store.load(ds)
    const open: Doc[] = []
    for (const read of docs) {
      const doc = stored.get(String(read._id))
      if (!doc || doc._rev !== read._rev || forms.has(doc._type) || (doc._ai !== undefined && !stampOf(doc._ai)?.reviewedAt)) return cleared
      open.push(doc)
    }
    // One is enough: the run read text from outside. So the checks stop at the first document that is not the members'.
    const news = open.filter((d) => { const k = byRecords.get(d); return !k || !k.ok || ![...k.authors].every(member) })
    const first = news.map((d) => String(d._createdAt ?? '')).sort()[0]
    const log = news.length ? app.store.writesTo(ds, news.map((d) => baseOf(d._id)), new Date((Date.parse(first) || 0) - SAME_WRITE_MS).toISOString()) : null
    if (news.length && !log) return cleared
    for (const doc of news) {
      const authors = new Set<string>()
      const from = Date.parse(String(doc._createdAt ?? '')) - SAME_WRITE_MS
      const writes = (log!.get(baseOf(doc._id)) ?? []).filter((w) => Date.parse(w.createdAt) >= from)
      const reviewed = reviewedWrites(app, ds, doc._id)
      // An AI agent's stamp needs a review of what it wrote; that a person edited the draft since is none.
      const ok = !holdsFetchedText(doc) && (doc._ai === undefined || reviewed.size > 0) && writtenByMembers(app, ds, doc, writes, (a) => { authors.add(a); return member(a) }, reviewed)
      byRecords.set(doc, { authors, ok })
      if (!ok) return cleared
    }
    for (const doc of open) {
      if (repeatsSubmission(app, projectId, doc)) return cleared
      cleared.add(doc._id)
    }
    return cleared
  }
}
