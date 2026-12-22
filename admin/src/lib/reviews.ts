// TES-584: the review an approval rule wants before a document is published. The editor reads it from the document's
// info (`review`), asks for it with an action, and approvers decide it in the Inbox (task kind publish_review).
import { projectApi } from './api'
import type { DocInfo } from './types'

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

/** Does this draft wait for an approval? `editing`: unsaved changes, which always need a new one. */
export const needsReview = (info: DocInfo | undefined, editing = false): boolean => !!info?.review && (editing || (info.review.required && info.review.state !== 'approved'))

/** Ask for the review of drafts, or of their versions in a release. The same content is asked about once. */
export const requestReviews = (pid: string, ds: string, ids: string[], o: { releaseId?: string; note?: string } = {}) =>
  projectApi(pid).actions(ds, ids.map((publishedId) => ({ actionType: 'separe.action.document.requestReview', publishedId, ...(o.releaseId ? { releaseId: o.releaseId } : {}), ...(o.note?.trim() ? { note: o.note.trim() } : {}) }))) as Promise<unknown> as Promise<{ reviews: { id: string; review: DocReview; created: boolean }[] }>
