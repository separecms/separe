// TES-584: the review an approval rule wants before a document is published. The editor reads it from the document's
// info (`review`), asks for it with an action, and approvers decide it in the Inbox (task kind publish_review).
import { ApiError, projectApi } from './api'
import type { DocInfo } from './types'

/** What a published document is taken down by; a rule with `takedown` holds both (TES-973). */
export type Takedown = 'unpublish' | 'delete'

export interface DocReview {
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
  /** Did the caller change the draft (then somebody else approves it)? */
  author: boolean
  /** No rule asks for a review, and the caller, who may not publish the draft, may ask for one (TES-956). */
  mayAsk?: boolean
  /** The published version is unpublished and deleted only after a review as well: the state of each. */
  takedown?: Record<Takedown, DocReview>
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
/** How long a note, a comment or a reason may be (as the server). */
export const MAX_REVIEW_TEXT = 500

/** Does an approval rule cover the document? Without one a review is only asked for (`mayAsk`), and nothing waits for it. */
export const isCovered = (r: DocReview | null | undefined): boolean => !!r?.rules.length
/**
 * Is a review the next step of this draft: a rule waits for the approval, or the person cannot publish and may ask
 * somebody who can? `editing`: unsaved changes, which always need a new one.
 */
export const needsReview = (info: DocInfo | undefined, editing = false): boolean => {
  const r = info?.review
  return !!r && (isCovered(r) ? editing || (r.required && r.state !== 'approved') : !!r.mayAsk && (editing || r.state !== 'approved'))
}
/** The documents a refused request (409 review_required) would have taken down; null when it is about something else too. */
export function takedownsOf(e: unknown): { id: string; action: Takedown }[] | null {
  const docs = e instanceof ApiError && e.code === 'review_required' ? (e.details as { documents?: { id: string; action?: Takedown }[] } | undefined)?.documents : undefined
  const action = docs?.[0]?.action
  return action && docs!.every((d) => d.action === action) ? docs!.map((d) => ({ id: d.id, action })) : null
}

/** Ask for the review of drafts, of their versions in a release, or of taking published documents down. The same content is asked about once. */
export const requestReviews = (pid: string, ds: string, ids: string[], o: { releaseId?: string; note?: string; action?: Takedown } = {}) =>
  projectApi(pid).actions(ds, ids.map((publishedId) => ({ actionType: 'separe.action.document.requestReview', publishedId, ...(o.action ? { action: o.action } : {}), ...(o.releaseId ? { releaseId: o.releaseId } : {}), ...(o.note?.trim() ? { note: o.note.trim() } : {}) }))) as Promise<unknown> as Promise<{ reviews: { id: string; review: DocReview; created: boolean }[] }>
