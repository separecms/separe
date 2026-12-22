// TES-935: a person's review of an agent's text (table content_reviews). A private document that an agent, a token or an
// import wrote is text from outside for the runs that read it (./content-origin.ts), until a person signed in to the
// Studio read that text and approved it. The proof is one row per write: this write's text was in the revision that the
// person approved. Everything else the document holds is judged as before, so a review settles what the person saw and
// nothing more: an older import, a later agent's edit or a copy of the document keep their own mark.
//
// The one place a proof is made is the decision of one draft review (src/agent/draft-review.ts), when all of this holds:
//
//   a person       signed in to the Studio: no agent, API token, automation, assistant or "see as" session (isPerson)
//   said so        the decision carries `reviewed: true` and the revision the person looked at, for one task (the decide
//                  route refuses it for several); approve and publish, nothing else
//   that revision  the draft still is that revision, in the database and not only in this process's copy
//   that change    the server recorded which writes made the change and shows every text of it (`whatIsShown`)
//
// A plain edit, a publish from the editor, "Mark as reviewed", an approved tool call, an accepted translation and a chat
// button are no proof: nothing says that the person read the whole change at one revision.
import type { App } from '../server/context.ts'
import type { Dataset } from '../store/types.ts'
import { stmt, tx } from '../store/sqlite/db.ts'
import { nowIso } from '../lib/ids.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { baseOf } from '../lib/names.ts'

/** The reviewed writes of a document: who approved each, by transaction id. */
export function reviewedWrites(app: App, ds: Dataset, id: string): Map<string, string> {
  const rows = stmt(app.admin.db, 'SELECT transaction_id, user_id FROM content_reviews WHERE dataset_id = ? AND document_id = ?').all(ds.id, baseOf(id)) as { transaction_id: string; user_id: string }[]
  return new Map(rows.map((r) => [r.transaction_id, r.user_id]))
}

/** Keep that `userId` approved the text of these writes at revision `rev`. */
export function recordReview(app: App, ds: Dataset, o: { id: string; rev: string; writes: readonly string[]; userId: string }): void {
  const at = nowIso()
  tx(app.admin.db, () => {
    for (const t of o.writes) {
      stmt(app.admin.db, `INSERT INTO content_reviews (dataset_id, document_id, transaction_id, rev, user_id, created_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT (dataset_id, document_id, transaction_id) DO UPDATE SET rev = excluded.rev, user_id = excluded.user_id, created_at = excluded.created_at`).run(ds.id, baseOf(o.id), t, o.rev, o.userId, at)
    }
  })
}

/** The erased history of these documents takes its reviews along. */
export function forgetReviews(app: App, ds: Dataset, ids: readonly string[]): void {
  const all = [...new Set(ids.map(baseOf))]
  for (let i = 0; i < all.length; i += 500) {
    const part = all.slice(i, i + 500)
    app.admin.db.prepare(`DELETE FROM content_reviews WHERE dataset_id = ? AND document_id IN (${part.map(() => '?').join(',')})`).run(ds.id, ...part)
  }
}

/** Is `rev` the newest stored revision of the draft? Read from the database: another process may have written since. */
export function isNewestDraft(app: App, ds: Dataset, id: string, rev: string): boolean {
  const drafts = app.store.history(ds, baseOf(id), 50).filter((r) => r.version === 'draft')
  const seen = drafts.find((r) => r.rev === rev && !r.deleted)
  return !!seen && drafts.every((r) => r.createdAt <= seen.createdAt)
}

// ------------------------------------------------------------------ what the review shows
/** More changed fields or hidden texts than this are not a review one can read. */
const MAX_SHOWN = 100
/** What a system value (_key, _type, _ref, a block's style, a mark) may look like: a name or an id, never a sentence. */
const TOKEN = /^[\p{L}\p{N}_.:\-/@+]{0,128}$/u
const NAME = /^[A-Za-z_][\w-]{0,99}$/
/** Characters a person cannot see but a model reads: tags, direction overrides, zero-width joints outside words, runs of variation selectors. */
const INVISIBLE = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\u{E0000}-\u{E01EF}]|[\u200C\u200D\uFE00-\uFE0F]{3,}/u

const isBlock = (v: unknown): v is Obj & { children: unknown[] } => isObj(v) && v._type === 'block' && Array.isArray(v.children)
const isRef = (v: unknown) => isObj(v) && (typeof v._ref === 'string' || (isObj(v.asset) && typeof v.asset._ref === 'string'))

/**
 * The texts of a changed value that its before and after in the Studio leave out (admin/src/components/app/FieldDiff.tsx,
 * admin/src/lib/value-text.ts): link addresses and marks of rich text, the alt text of an image, objects inside a text.
 * The review lists them under the field. Null: it holds something that cannot be shown as text.
 */
export function textsLeftOut(value: unknown): string[] | null {
  const out: string[] = []
  let odd = false
  /** Every text below `v`, none of which the diff shows. */
  const all = (v: unknown, key: string): void => {
    if (typeof v === 'string') { if (v && !(key.startsWith('_') && TOKEN.test(v))) out.push(`${key}: ${v}`); return }
    if (Array.isArray(v)) { for (const x of v) all(x, key); return }
    if (isObj(v)) for (const [k, x] of Object.entries(v)) { if (!NAME.test(k)) odd = true; all(x, k) }
  }
  const token = (v: unknown, key: string) => { if (typeof v !== 'string' || !TOKEN.test(v)) all(v, key) }
  const block = (b: Obj & { children: unknown[] }) => {
    for (const [k, v] of Object.entries(b)) {
      if (k === 'children') continue
      if (k === 'style' || k === 'listItem') token(v, k)
      else { if (!NAME.test(k)) odd = true; all(v, k) }
    }
    for (const c of b.children) {
      if (!isObj(c)) { all(c, 'text'); continue }
      for (const [k, v] of Object.entries(c)) {
        if (k === 'text' && typeof v === 'string') continue
        if (k === 'marks' && Array.isArray(v)) { for (const m of v) token(m, k); continue }
        if (!NAME.test(k)) odd = true
        all(v, k)
      }
    }
  }
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) { for (const x of v) walk(x); return }
    if (!isObj(v)) return
    if (isBlock(v)) return block(v)
    for (const [k, x] of Object.entries(v)) { if (k.startsWith('_') || k === 'asset') all(x, k); else walk(x) }
  }
  const refs = Array.isArray(value) ? value.length > 0 && value.every(isRef) : isRef(value)
  if (refs) all(value, 'value')
  else walk(value)
  return odd ? null : out
}

/** System values of the document and of its objects that are no name, id or date: the review has no place to show them. */
function oddSystemValue(doc: unknown, top = true): boolean {
  if (Array.isArray(doc)) return doc.some((x) => oddSystemValue(x, false))
  if (!isObj(doc)) return false
  return Object.entries(doc).some(([k, v]) => (k.startsWith('_') && !(top && k === '_ai') ? (isObj(v) || Array.isArray(v) ? oddText(v) : typeof v === 'string' && !TOKEN.test(v)) : oddSystemValue(v, false)))
}
const oddText = (v: unknown): boolean => (typeof v === 'string' ? !TOKEN.test(v) : Array.isArray(v) ? v.some(oddText) : isObj(v) ? Object.entries(v).some(([k, x]) => !NAME.test(k) || oddText(x)) : false)

/** What a review of this change covers: `texts` belong next to the fields' before and after; `reason`: why it settles nothing. */
export interface ReviewCover { counts: boolean; reason?: string; texts: { path: string; label: string; texts: string[] }[] }

/** Does the draft review show every text of the agent's change (`changes`: the fields the caller may see)? */
export function whatIsShown(o: { writes: readonly string[] | undefined; hiddenFields: number; draft: Obj; changes: { path: string; label: string; after: unknown }[] }): ReviewCover {
  const texts: ReviewCover['texts'] = []
  const no = (reason: string): ReviewCover => ({ counts: false, reason, texts })
  if (o.hiddenFields) return no('it changed private fields that you may not see')
  if (!o.writes?.length) return no('what the agent wrote was not recorded in full')
  if (o.changes.length > MAX_SHOWN) return no(`it changed more than ${MAX_SHOWN} fields`)
  let n = 0
  for (const c of o.changes) {
    const left = textsLeftOut(c.after)
    if (!left) return no(`${c.label} holds data that cannot be shown as text`)
    if (left.length) texts.push({ path: c.path, label: c.label, texts: left })
    if ((n += left.length) > MAX_SHOWN) return no(`${c.label} holds too many texts outside its body`)
    if (INVISIBLE.test(JSON.stringify(c.after) ?? '')) return no(`${c.label} holds invisible characters`)
  }
  if (oddSystemValue(o.draft)) return no('a system field of the draft holds a text')
  return { counts: true, texts }
}
