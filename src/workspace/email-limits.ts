// TES-521, TES-482 (N3): the limits on notification emails from one person to another, shared by comment emails
// (src/comments/service.ts) and page mention emails (src/workspace/mentions.ts). Both count together: one author can
// send one person at most EMAIL_PER_SENDER emails in EMAIL_WINDOW_MS, comments and page mentions alike; the rest stay
// in-app (docs/reference/emails.md § Deduplication).
import type { DatabaseSync } from 'node:sqlite'
import { nowIso } from '../lib/ids.ts'
import { stmt, tx } from '../store/sqlite/db.ts'

/** At most one email per person and thread (comments) or document (page mentions) in this window. */
export const EMAIL_WINDOW_MS = 15 * 60_000
/** At most this many emails from one author to one person in EMAIL_WINDOW_MS, comments and page mentions together. */
export const EMAIL_PER_SENDER = 5

/**
 * SQL: how many notification emails `author` sent `user` since a time, comment emails and page mention emails together.
 * Its parameters, in order: user id, author id, since; user id, author id, since.
 */
export const SENT_BY_AUTHOR = `((SELECT COUNT(*) FROM comment_notifications sn JOIN comments sc ON sc.id = sn.comment_id WHERE sn.user_id = ? AND sc.author_id = ? AND sn.emailed_at >= ?)
  + (SELECT COUNT(*) FROM mention_notifications sm WHERE sm.user_id = ? AND sm.author_id = ? AND sm.emailed_at >= ?))`

/** The parameters of SENT_BY_AUTHOR. */
export const sentByParams = (userId: string, authorId: string, since: string) => [userId, authorId, since, userId, authorId, since]

/**
 * The claim of a comment's or a discussion post's email (both are rows of `comments` with notifications in
 * `comment_notifications`): true when this notification may be emailed now, and then it is marked as emailed. At most
 * one email per person and thread in EMAIL_WINDOW_MS, and at most EMAIL_PER_SENDER from the author to the person. The
 * check and the mark are one conditional UPDATE in a write transaction, so two posts at once never both send.
 */
export function claimCommentEmail(db: DatabaseSync, o: { userId: string; commentId: string; threadId: string; authorId: string }): boolean {
  const now = nowIso()
  const since = new Date(Date.parse(now) - EMAIL_WINDOW_MS).toISOString()
  return tx(db, () => Number(stmt(db, `UPDATE comment_notifications SET emailed_at = ? WHERE user_id = ? AND comment_id = ? AND emailed_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM comment_notifications n JOIN comments c ON c.id = n.comment_id WHERE n.user_id = ? AND c.thread_id = ? AND n.emailed_at >= ?)
    AND ${SENT_BY_AUTHOR} < ?`)
    .run(now, o.userId, o.commentId, o.userId, o.threadId, since, ...sentByParams(o.userId, o.authorId, since), EMAIL_PER_SENDER).changes)) > 0
}
