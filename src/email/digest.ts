// TES-530 (0.77): the daily digest. A person who chose it for a kind (Account › Notifications; DIGEST_KINDS of
// src/email/notifications.ts) gets that kind's notices as items of one email a day instead of one email each.
//
//   - holdForDigest(): notifyPerson (src/email/notices.ts) stores the item in `notification_digest`, once per event and
//     person (dedupe_key), instead of sending it.
//   - runDigests(): the `digests` job (every 15 minutes, src/email/notices.ts startNotices). For each person with held
//     items it takes the last digest time that has passed (their hour in their time zone, digestSchedule) and claims
//     the items held before it with one UPDATE, so of several server processes exactly one sends. The email's
//     idempotency key is the person and that time: a run that died after sending sends nothing twice.
//   - At send time every item is checked again: the kind still on, the person still active and a member who reads the
//     dataset, the document still readable (else the item says less, `safeLine`). Nothing left: nothing is sent.
//   - Sent rows are kept 7 days, then deleted; a claim older than an hour that was never sent is released again.
// Security, account and alert mail is never held. Server transport, source `notification`, logged in Server admin › Email.
import type { App } from '../server/context.ts'
import type { User } from '../store/types.ts'
import { stmt } from '../store/sqlite/db.ts'
import { newId, nowIso } from '../lib/ids.ts'
import { zonedToUtc } from '../lib/time-zone.ts'
import { digestSchedule, wantsEmail, kindLabel, isNotificationKind } from './notifications.ts'
import { privateTypes } from '../content/visibility.ts'
import { moduleEnabled } from '../modules.ts' // TES-585
import { digestEmail } from './templates.ts'
import { optOut } from './unsubscribe.ts'
import { isEmail } from './mailer.ts'

/** What a held notice shows in the digest. `line` may name a document; `safeLine` does not (for a person who lost access). */
export interface DigestItem {
  line: string
  safeLine?: string
  url: string
  /** Checked again at send time: the person still reads this dataset … */
  dataset?: string | null
  /** … and this document (its draft or published version). */
  documentId?: string | null
  /** … and this type's submissions (a submission assignment: the form's type, private submissions included). */
  formType?: string | null
  /** TES-585: a project discussion: named only while the person may still read it (the module on, discussions:read, not in the Trash). */
  discussionId?: string | null
  /** An approval: dropped unless the task is still open. */
  taskId?: string | null
  /** Dropped once this time has passed (an approval's deadline): too late to act on it. */
  deadline?: string | null
}

const MAX_ITEMS = 40
const KEEP_SENT_MS = 7 * 864e5
const STALE_CLAIM_MS = 3600_000
const DAY = 864e5

/** Hold a notice for the person's next digest (once per key). */
export function holdForDigest(app: App, userId: string, kind: string, projectId: string | null, key: string, item: DigestItem): void {
  stmt(app.admin.db, 'INSERT INTO notification_digest (id, user_id, kind, project_id, dedupe_key, item, created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING')
    .run(newId('ndg'), userId, kind, projectId, key.slice(0, 300), JSON.stringify(item), nowIso())
}

/** Wall-clock date and time of an instant in a zone. */
function local(t: number, tz: string): { year: number; month: number; day: number; hour: number; minute: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(t)).map((x) => [x.type, x.value]))
  return { year: Number(p.year), month: Number(p.month), day: Number(p.day), hour: Number(p.hour) % 24, minute: Number(p.minute) }
}

/**
 * The instant when it is `hour`:00 on a calendar date in `tz`: the first one when the hour happens twice (the clocks
 * go back: one digest a day), and in a gap (the clocks go forward) the instant zonedToUtc moves it to.
 */
function hourOn(year: number, month: number, day: number, hour: number, tz: string): number {
  const t = zonedToUtc(year, month, day, hour, 0, 0, 0, tz)
  const same = (x: number) => { const l = local(x, tz); return l.year === year && l.month === month && l.day === day && l.hour === hour && l.minute === 0 }
  return Math.min(t, ...[3600e3, 1800e3].map((d) => t - d).filter(same))
}

/**
 * The last time at or before `now` when it was `hour`:00 in `tz`: the digest's cut-off. Days are stepped back by the
 * calendar date in the zone, never by 24 hours (a day is 23 or 25 hours long when the clocks change).
 */
export function lastDigestTime(now: number, hour: number, tz: string): number {
  const today = local(now, tz)
  for (const back of [0, 1, 2]) {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day - back))
    const t = hourOn(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), hour, tz)
    if (t <= now) return t
  }
  return now - DAY
}

/** The next digest time after `now` (an approval due before it, with a margin, does not wait for it). */
export function nextDigestTime(now: number, hour: number, tz: string): number {
  const today = local(now, tz)
  for (const ahead of [0, 1, 2]) {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day + ahead))
    const t = hourOn(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), hour, tz)
    if (t > now) return t
  }
  return now + DAY
}

type Row = { id: string; kind: string; project_id: string | null; item: string; created_at: string }

/** May this person still read what the item is about? `named`: the document too. */
function stillReads(app: App, user: User, projectId: string | null, item: DigestItem, now: number): { ok: boolean; named: boolean } {
  if (item.deadline && Date.parse(item.deadline) <= now) return { ok: false, named: false }
  if (item.taskId) {
    const t = stmt(app.admin.db, 'SELECT status FROM automation_tasks WHERE id = ?').get(item.taskId) as { status?: string } | undefined
    if (t?.status !== 'open') return { ok: false, named: false } // decided, expired or cancelled meanwhile
  }
  if (!projectId) return { ok: true, named: true }
  const project = app.admin.project(projectId)
  if (!project || project.archivedAt || app.admin.suspendedOrganization(projectId)) return { ok: false, named: false }
  const access = app.identity.userAccess(projectId, user)
  if (!access) return { ok: false, named: false }
  if (item.dataset && access.datasets && !access.datasets.includes(item.dataset)) return { ok: false, named: false }
  if (item.formType) {
    const ds = item.dataset ? app.admin.datasets(projectId).find((d) => d.name === item.dataset) : undefined
    if (!ds) return { ok: false, named: false }
    const priv = privateTypes(app.schemas.get(projectId)).has(item.formType)
    if (!app.content.canReadType({ access, project, ds }, item.formType, priv ? 'private' : 'any')) return { ok: false, named: false }
  }
  if (item.discussionId) {
    const live = stmt(app.admin.db, 'SELECT 1 AS x FROM discussions WHERE id = ? AND project_id = ? AND deleted_at IS NULL').get(item.discussionId, projectId)
    if (!moduleEnabled(app, 'discussions', projectId) || !access.perms.has('discussions:read')) return { ok: false, named: false }
    return { ok: true, named: !!live }
  }
  if (!item.documentId || !item.dataset) return { ok: true, named: true }
  const ds = app.admin.datasets(projectId).find((d) => d.name === item.dataset)
  if (!ds || !access.perms.has('content:read')) return { ok: true, named: false }
  try {
    const raw = app.store.load(ds)
    const doc = raw.get(`drafts.${item.documentId}`) ?? raw.get(item.documentId)
    return { ok: true, named: !!doc && app.content.canRead({ project, ds, access }, doc) }
  } catch { return { ok: true, named: false } }
}

/** Send the digests that are due. Returns how many were sent. */
export async function runDigests(app: App, now = Date.now()): Promise<number> {
  const db = app.admin.db
  const at = new Date(now).toISOString()
  // Housekeeping: sent rows after a week; claims of a run that died before it sent (its email key stays the same).
  stmt(db, 'DELETE FROM notification_digest WHERE sent_at IS NOT NULL AND sent_at < ?').run(new Date(now - KEEP_SENT_MS).toISOString())
  stmt(db, 'UPDATE notification_digest SET batch = NULL, claimed_at = NULL WHERE batch IS NOT NULL AND sent_at IS NULL AND claimed_at < ?').run(new Date(now - STALE_CLAIM_MS).toISOString())
  const users = (stmt(db, 'SELECT DISTINCT user_id FROM notification_digest WHERE batch IS NULL').all() as { user_id: string }[]).map((r) => r.user_id)
  let sent = 0
  for (const userId of users) {
    try { if (await digestFor(app, userId, now, at)) sent++ } catch (e) { console.error(`[separe] digest for ${userId} failed: ${(e as Error).message}`) }
  }
  return sent
}

async function digestFor(app: App, userId: string, now: number, at: string): Promise<boolean> {
  const db = app.admin.db
  const user = app.admin.userById(userId)
  if (!user || user.status !== 'active' || !isEmail(user.email) || user.email.endsWith('@separe')) {
    // Nobody to send to: the held items go (a disabled account gets nothing, now or later).
    stmt(db, 'UPDATE notification_digest SET batch = ?, claimed_at = ?, sent_at = ? WHERE user_id = ? AND batch IS NULL').run('dropped', at, at, userId)
    return false
  }
  const { hour, timeZone } = digestSchedule(app, user)
  const cutoff = new Date(lastDigestTime(now, hour, timeZone)).toISOString()
  const batch = `${userId}:${cutoff}`
  const claimed = Number(stmt(db, 'UPDATE notification_digest SET batch = ?, claimed_at = ? WHERE user_id = ? AND batch IS NULL AND created_at < ?').run(batch, at, userId, cutoff).changes)
  if (!claimed) return false
  const rows = stmt(db, 'SELECT id, kind, project_id, item, created_at FROM notification_digest WHERE batch = ? AND sent_at IS NULL ORDER BY created_at DESC, id').all(batch) as Row[]
  const items: { label: string; text: string; url: string; at: string }[] = []
  for (const r of rows) {
    if (!isNotificationKind(r.kind) || !wantsEmail(app, userId, r.kind)) continue // a kind that no longer exists, or turned off since
    let item: DigestItem
    try { item = JSON.parse(r.item) } catch { continue }
    // TES-556: an item about a document the person may not read never shows its title (safeLine, else a plain line).
    const check = stillReads(app, user, r.project_id, item, now)
    if (!check.ok) continue
    const project = r.project_id ? app.admin.project(r.project_id)?.name : null
    items.push({ label: `${kindLabel(r.kind)}${project ? ` · ${project}` : ''}`, text: check.named ? item.line : item.safeLine ?? (item.documentId ? 'An update about a document you cannot open now' : item.line), url: item.url, at: r.created_at })
  }
  const done = () => stmt(db, 'UPDATE notification_digest SET sent_at = ? WHERE batch = ?').run(at, batch)
  if (!items.length) { done(); return false }
  const shown = items.slice(0, MAX_ITEMS)
  const first = items.reduce((m, i) => (i.at < m ? i.at : m), items[0].at)
  const since = `${new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(first))} (${timeZone})`
  const base = app.config.publicUrl.replace(/\/$/, '')
  const opt = optOut(app, user, 'digest')
  try {
    const msg = digestEmail({ to: user.email, server: app.config.publicUrl, since, items: shown.map(({ label, text, url }) => ({ label, text, url })), more: items.length - shown.length, url: `${base}/admin/`, manage: opt })
    await app.email.send({ projectId: null, source: 'notification', ref: { digest: cutoff, userId, items: items.length }, sensitive: false, idempotencyKey: `digest:${batch}`,
      message: { ...msg, headers: { ...(msg.headers ?? {}), ...opt.headers } } })
    done()
    return true
  } catch (e) {
    // Not logged: release the claim, the next run tries again (with the same key).
    stmt(db, 'UPDATE notification_digest SET batch = NULL, claimed_at = NULL WHERE batch = ? AND sent_at IS NULL').run(batch)
    throw e
  }
}
