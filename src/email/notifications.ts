// TES-530: a person's email switches: Account › Notifications and GET/PATCH /v1/auth/notifications (the person's own
// session); agents of the person reach the same routes with call_api (changing them needs a credential with write
// access: personOf in src/mcp/api.ts). The conventions every email follows:
// docs/reference/emails.md § Conventions.
//
//   if (wantsEmail(app, user.id, 'tasks.approval')) await app.email.send({ … })
//
// Mail to a person about their work can be turned off per kind; every kind is on until the person turns it off.
// Account and security mail, invitations and mail to typed-in addresses (a form's notification list, analytics alert
// addresses) have no switch here. A new kind is added to NOTIFICATION_KINDS, named <area>.<event>.
//
// 0.77 (TES-530): the daily digest. A kind in DIGEST_KINDS can be held for one email a day (`digest`), sent at the
// person's hour (`digestHour`, default 8) in their time zone (`timeZone`; else their projects' one, else UTC). Where
// a notice goes is `deliveryOf()`: off, digest or now (src/digest/personal.ts holds and sends the digest). Every mail a
// person can turn off carries a one-click unsubscribe link (src/email/unsubscribe.ts).
import type { App } from '../server/context.ts'
import type { User } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'

/**
 * Who a kind concerns: everyone, instance admins, administrators of an organization, or people who administer a
 * project (owners and admins of one, organization administrators, instance admins).
 */
type Audience = 'everyone' | 'instance' | 'organization' | 'projectAdmin'
export interface NotificationKind { id: string; label: string; description: string; audience: Audience }

export const NOTIFICATION_KINDS: NotificationKind[] = [
  { id: 'submissions.assigned', label: 'Submission assignments', description: 'Form submissions someone assigns to you', audience: 'everyone' },
  { id: 'tasks.approval', label: 'Approvals', description: 'An automation waits for your approval in the Inbox (and a reminder a day before it times out), or an agent\'s call that its connection holds for approval waits for you (in a project\'s Inbox, or outside projects for you as an administrator)', audience: 'everyone' },
  { id: 'automations.alert', label: 'Automation alerts', description: 'An automation that names you or your role keeps failing, or was paused', audience: 'everyone' },
  { id: 'publishing.failed', label: 'Scheduled publishing', description: 'A publish you scheduled (a document or a release) failed', audience: 'everyone' },
  // TES-771: the Inbox's own kinds (in the Studio's Inbox always; these switches are for email).
  { id: 'review.waiting', label: 'New in Needs you', description: 'Something new waits for your decision: an AI agent\'s proposal or held call, a proposed instruction, a draft an agent wrote, a document to review before it is published', audience: 'everyone' },
  { id: 'review.requested', label: 'Review requests', description: 'Someone asks you to review a document', audience: 'everyone' },
  { id: 'review.decided', label: 'Review decisions', description: 'Someone approves or rejects a review you requested', audience: 'everyone' }, // TES-584
  { id: 'review.reminder', label: 'Needs you reminders', description: 'An item in Needs you still waits for you, or expires within a day', audience: 'everyone' },
  { id: 'agents.escalated', label: 'Agent questions', description: 'An AI agent asks you, or your role, to decide or answer something', audience: 'everyone' },
  { id: 'agents.goals', label: 'Agent goal reports', description: 'A standing goal of an AI agent found issues', audience: 'everyone' },
  { id: 'automations.failed', label: 'Failed automation runs', description: 'An automation run failed after its retries', audience: 'everyone' },
  { id: 'automations.message', label: 'Automation messages', description: 'An automation notifies you (a Notify people step)', audience: 'everyone' }, // TES-857
  { id: 'views.matched', label: 'Saved view updates', description: 'A document enters a saved view you follow', audience: 'everyone' },
  { id: 'agents.run', label: 'Agent runs', description: 'An AI agent run you started waits for an approval, failed, or finished with changes or proposals', audience: 'everyone' }, // TES-551 (M2)
  { id: 'tokens.expiring', label: 'Expiring tokens', description: 'A token you created expires in 7 days', audience: 'everyone' },
  { id: 'comments.mention', label: 'Comment mentions', description: 'Someone mentions you in a comment', audience: 'everyone' }, // TES-521
  { id: 'comments.reply', label: 'Comment replies', description: 'Someone replies in a comment thread you wrote in', audience: 'everyone' }, // TES-521
  { id: 'content.mention', label: 'Page mentions', description: 'Someone mentions you in the text of a page', audience: 'everyone' }, // TES-482 (N3)
  { id: 'discussions.reply', label: 'Discussion replies', description: 'A new reply in a project discussion you follow', audience: 'everyone' }, // TES-585
  { id: 'discussions.mention', label: 'Discussion mentions', description: 'Someone mentions you in a project discussion', audience: 'everyone' }, // TES-585
  { id: 'notes.updated', label: 'Note changes', description: 'A note you subscribe to changes or gets a comment (edits in a row are grouped)', audience: 'everyone' }, // TES-586
  { id: 'notes.reminder', label: 'Note reminders', description: 'A reminder on a note you subscribe to is due', audience: 'everyone' }, // TES-586
  { id: 'webhooks.failing', label: 'Failing webhooks', description: 'A webhook of a project you administer has failed for 24 hours', audience: 'projectAdmin' },
  { id: 'organizations.quota', label: 'Organization quotas', description: 'Storage or API requests of an organization you administer near the limit', audience: 'organization' },
  { id: 'organizations.backups', label: 'Organization backups', description: 'Backups of websites of an organization you administer failed or are late (organizations with a backup policy)', audience: 'organization' }, // TES-925
  { id: 'organizations.signins', label: 'Failed sign-ins of members', description: 'Many failed sign-ins in a short time against a member of an organization you administer', audience: 'organization' },
  { id: 'server.alerts', label: 'Server alerts', description: 'A failed server backup, a disk almost full, a certificate about to expire, the site address no longer pointing at the server', audience: 'instance' },
  { id: 'server.security', label: 'Security releases', description: 'A new Separe release fixes security issues', audience: 'instance' },
  { id: 'server.signins', label: 'Failed sign-ins', description: 'Many failed sign-ins in a short time, on the whole server or against one account', audience: 'instance' },
  { id: 'server.updates', label: 'Server updates', description: 'An update started from the Studio or by an agent finished, was rolled back or failed', audience: 'instance' }, // TES-775
]
const KNOWN = new Set(NOTIFICATION_KINDS.map((k) => k.id))

/**
 * Kinds the daily digest can hold: work that can wait a few hours. Alerts, security and account mail never wait, and
 * neither does the approval reminder (a day before the deadline: the digest could arrive after it).
 */
export const DIGEST_KINDS = ['submissions.assigned', 'tasks.approval', 'comments.mention', 'comments.reply', 'content.mention', 'discussions.reply', 'discussions.mention', 'notes.updated',
  'review.waiting', 'review.requested', 'review.decided', 'agents.escalated', 'agents.goals', 'automations.failed', 'automations.message', 'views.matched'] as const // TES-771, TES-857
const DIGESTIBLE = new Set<string>(DIGEST_KINDS)
/**
 * TES-833: kinds a person can also get as a direct message from a chat app they linked (the chat app). Off until the
 * person turns one on, except the decisions that wait for them (CHAT_DEFAULT_ON), which are on once they link an account.
 */
export const CHAT_KINDS = ['review.waiting', 'review.reminder', 'review.requested', 'review.decided', 'agents.escalated', 'agents.run', 'agents.goals', 'automations.failed', 'automations.message'] as const
const CHATTABLE = new Set<string>(CHAT_KINDS)
export const CHAT_DEFAULT_ON = new Set<string>(['review.waiting', 'review.reminder', 'agents.escalated'])
/** The hour of the digest when the person chose none (in their time zone). */
export const DEFAULT_DIGEST_HOUR = 8

const key = (userId: string) => `notify:${userId}`
interface Stored { email?: Record<string, boolean>; digest?: Record<string, boolean>; digestHour?: number; timeZone?: string
  /** TES-833: chat messages per kind (absent: the default, CHAT_DEFAULT_ON). */
  chat?: Record<string, boolean> }

function read(app: Pick<App, 'admin'>, userId: string): Stored {
  const v = app.admin.settings.get<Stored>(key(userId))
  return isObj(v) ? v as Stored : {}
}
/** The kinds this person turned off. */
function stored(app: App, userId: string): Record<string, boolean> {
  const v = read(app, userId)
  return isObj(v.email) ? v.email as Record<string, boolean> : {}
}
const digestOf = (s: Stored): Record<string, boolean> => (isObj(s.digest) ? s.digest as Record<string, boolean> : {})
/** Does this kind go into the daily digest for this person: only when they chose it (Account › Notifications). */
const inDigest = (s: Stored, kind: string): boolean => digestOf(s)[kind] === true

/** Is this an IANA time zone? */
export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true } catch { return false }
}

/**
 * Does this person want email of this kind? True unless they turned it off. Unknown kinds are a programming error
 * (a sender names a kind that is not in NOTIFICATION_KINDS): they throw, so a test catches them.
 */
export function wantsEmail(app: App, userId: string | null | undefined, kind: string): boolean {
  if (!KNOWN.has(kind)) throw new Error(`Unknown notification kind ${kind}: add it to NOTIFICATION_KINDS (src/email/notifications.ts)`)
  if (!userId) return true
  return stored(app, userId)[kind] !== false
}

/** TES-833: does this person want a chat message of this kind (once they linked a chat account)? */
export function wantsChat(app: Pick<App, 'admin'>, userId: string, kind: string): boolean {
  if (!CHATTABLE.has(kind)) return false
  const c = read(app, userId).chat
  const v = isObj(c) ? (c as Record<string, unknown>)[kind] : undefined
  return typeof v === 'boolean' ? v : CHAT_DEFAULT_ON.has(kind)
}

/** Where a notice of this kind goes for this person: nowhere, into the daily digest, or out now. */
export function deliveryOf(app: App, userId: string | null | undefined, kind: string): 'off' | 'digest' | 'now' {
  if (!wantsEmail(app, userId, kind)) return 'off'
  if (!userId || !DIGESTIBLE.has(kind)) return 'now'
  return inDigest(read(app, userId), kind) ? 'digest' : 'now'
}

/** The kinds this person gets in the daily digest. */
export function digestKinds(app: App, userId: string): string[] {
  const s = read(app, userId)
  const off = isObj(s.email) ? s.email as Record<string, boolean> : {}
  return DIGEST_KINDS.filter((k) => inDigest(s, k) && off[k] !== false)
}

/**
 * The digest's hour and time zone for a person: their own zone; else the zone their projects share (one zone among
 * the projects they belong to that set one); else UTC, the instance default.
 */
export function digestSchedule(app: Pick<App, 'admin'>, user: User): { hour: number; timeZone: string; source: 'person' | 'project' | 'instance' } {
  const s = read(app, user.id)
  const hour = Number.isInteger(s.digestHour) && s.digestHour! >= 0 && s.digestHour! <= 23 ? s.digestHour! : DEFAULT_DIGEST_HOUR
  if (isTimeZone(s.timeZone)) return { hour, timeZone: s.timeZone, source: 'person' }
  const zones = new Set(app.admin.projectsForUser(user.id).map((p) => p.settings?.timeZone).filter(isTimeZone))
  if (zones.size === 1) return { hour, timeZone: [...zones][0], source: 'project' }
  return { hour, timeZone: 'UTC', source: 'instance' }
}

/** TES-819: the time zone a person set for themselves (Account › Notifications), or null (defined digests follow it). */
export function ownTimeZone(app: Pick<App, 'admin'>, userId: string): string | null {
  const tz = read(app, userId).timeZone
  return isTimeZone(tz) ? tz : null
}

/** Does this kind concern this person (the Studio and the API list only those)? */
function concerns(app: App, user: User, k: NotificationKind): boolean {
  if (k.audience === 'instance') return user.isInstanceAdmin
  const administers = () => app.identity.orgs.forUser(user.id).some((o) => o.role === 'administrator') // only administrators get quota mail
  if (k.audience === 'organization') return administers()
  if (k.audience === 'projectAdmin') return user.isInstanceAdmin || administers() || app.admin.projectsForUser(user.id).some((p) => p.role === 'owner' || p.role === 'admin')
  return true
}

/** The answer of GET /v1/auth/notifications. */
export function notificationSettings(app: App, user: User) {
  const s = read(app, user.id)
  const off = isObj(s.email) ? s.email as Record<string, boolean> : {}
  const mine = NOTIFICATION_KINDS.filter((k) => concerns(app, user, k))
  const schedule = digestSchedule(app, user)
  const digest = Object.fromEntries(mine.filter((k) => DIGESTIBLE.has(k.id)).map((k) => [k.id, inDigest(s, k.id)]))
  return {
    email: Object.fromEntries(mine.map((k) => [k.id, off[k.id] !== false])),
    digest,
    digestHour: schedule.hour,
    timeZone: isTimeZone(s.timeZone) ? s.timeZone : null,
    digestTimeZone: { zone: schedule.timeZone, source: schedule.source },
    // TES-833: chat messages per kind (they reach a person who linked a chat account; Account › Chat accounts).
    chat: Object.fromEntries(mine.filter((k) => CHATTABLE.has(k.id)).map((k) => [k.id, wantsChat(app, user.id, k.id)])),
    // TES-771: delivery, the same two switches as one choice: immediate (an email each time), daily (the digest) or off.
    kinds: mine.map(({ id, label, description }) => ({ id, label, description, email: off[id] !== false, digestible: DIGESTIBLE.has(id), ...(DIGESTIBLE.has(id) ? { digest: digest[id] === true } : {}),
      delivery: off[id] === false ? 'off' : digest[id] === true ? 'daily' : 'immediate', ...(CHATTABLE.has(id) ? { chat: wantsChat(app, user.id, id) } : {}) })),
  }
}

const kindsHint = () => `Kinds: ${NOTIFICATION_KINDS.map((k) => k.id).join(', ')}`

/**
 * PATCH /v1/auth/notifications: `{ email: { <kind>: true | false } }` changes the kinds named; `digest: true | false`
 * puts every kind the digest can hold into it (or takes them out), `digest: { <kind>: true | false }` one at a time;
 * `digestHour` (0–23, null for the default) and `timeZone` (an IANA name, null for the default) set when it comes.
 * Everything is checked before anything is saved.
 */
export function updateNotificationSettings(app: App, user: User, body: unknown) {
  const shape = 'Send { "delivery": { "<kind>": "immediate" | "daily" | "off" } }, { "email": { "<kind>": true | false } }, "digest": true | false | { "<kind>": true | false }, "chat": { "<kind>": true | false }, "digestHour": 0–23 or "timeZone": "Europe/Bratislava"'
  if (!isObj(body) || !FIELDS.some((k) => k in body)) throw new SepareError(400, 'bad_request', shape, { hint: kindsHint() })
  for (const k of Object.keys(body)) if (!FIELDS.includes(k)) throw new SepareError(400, 'bad_request', `Unknown field "${k}"`, { details: { field: k }, hint: shape })
  // An atomic read-change-write (compare-and-set on the stored text): an unsubscribe link and a Studio save at the same
  // moment both land, also from two server processes.
  for (let attempt = 0; attempt < 10; attempt++) {
    const raw = app.admin.settings.raw(key(user.id), { fresh: true }) ?? null
    let cur: Stored = {}
    try { const v = raw === null ? {} : JSON.parse(raw); cur = isObj(v) ? v as Stored : {} } catch { cur = {} }
    const next = applyPatch(cur, body)
    if (app.admin.settings.compareAndSet(key(user.id), raw, JSON.stringify(next))) return notificationSettings(app, user)
  }
  throw new SepareError(409, 'conflict', 'The notification settings changed while they were saved', { hint: 'Try again' })
}

const FIELDS = ['delivery', 'email', 'digest', 'chat', 'digestHour', 'timeZone']
export const DELIVERIES = ['immediate', 'daily', 'off'] as const

/** The settings after a checked patch (throws 400 before anything is saved). */
function applyPatch(cur: Stored, body: Record<string, unknown>): Stored {
  const next: Stored = { ...cur, email: { ...(isObj(cur.email) ? cur.email as Record<string, boolean> : {}) }, digest: { ...digestOf(cur) }, chat: { ...(isObj(cur.chat) ? cur.chat as Record<string, boolean> : {}) } }
  // TES-771: delivery per kind sets both switches: off (no email), daily (the digest), immediate (an email each time).
  if (body.delivery !== undefined) {
    if (!isObj(body.delivery)) throw new SepareError(400, 'bad_request', 'delivery must be an object of kinds', { hint: kindsHint() })
    for (const [k, v] of Object.entries(body.delivery)) {
      if (!KNOWN.has(k)) throw new SepareError(400, 'bad_request', `Unknown notification kind "${k}"`, { details: { kind: k }, hint: kindsHint() })
      if (!(DELIVERIES as readonly unknown[]).includes(v)) throw new SepareError(400, 'bad_request', `delivery.${k} must be "immediate", "daily" or "off"`, { details: { kind: k }, hint: 'immediate sends an email each time, daily holds it for the daily digest, off sends none (the Studio\'s Inbox shows it either way)' })
      if (v === 'daily' && !DIGESTIBLE.has(k)) throw new SepareError(400, 'bad_request', `"${k}" always goes out at once: the daily digest does not hold it`, { details: { kind: k }, hint: `Kinds the daily digest can hold: ${DIGEST_KINDS.join(', ')}` })
      if (v === 'off') next.email![k] = false
      else delete next.email![k]
      if (DIGESTIBLE.has(k)) next.digest![k] = v === 'daily'
    }
  }
  if (body.email !== undefined) {
    if (!isObj(body.email)) throw new SepareError(400, 'bad_request', 'email must be an object of kinds', { hint: kindsHint() })
    for (const [k, v] of Object.entries(body.email)) {
      if (!KNOWN.has(k)) throw new SepareError(400, 'bad_request', `Unknown notification kind "${k}"`, { details: { kind: k }, hint: kindsHint() })
      if (typeof v !== 'boolean') throw new SepareError(400, 'bad_request', `email.${k} must be true or false`, { details: { kind: k }, hint: 'false turns the email off, true turns it on again' })
      if (v) delete next.email![k]
      else next.email![k] = false
    }
  }
  if (body.digest !== undefined) {
    const digestHint = `Kinds the daily digest can hold: ${DIGEST_KINDS.join(', ')}`
    if (typeof body.digest === 'boolean') {
      for (const k of DIGEST_KINDS) next.digest![k] = body.digest
    } else if (isObj(body.digest)) {
      for (const [k, v] of Object.entries(body.digest)) {
        if (!DIGESTIBLE.has(k)) throw new SepareError(400, 'bad_request', KNOWN.has(k) ? `"${k}" always goes out at once: the daily digest does not hold it` : `Unknown notification kind "${k}"`, { details: { kind: k }, hint: digestHint })
        if (typeof v !== 'boolean') throw new SepareError(400, 'bad_request', `digest.${k} must be true or false`, { details: { kind: k }, hint: 'true holds the kind for the daily digest, false sends each email at once' })
        next.digest![k] = v
      }
    } else throw new SepareError(400, 'bad_request', 'digest must be true, false or an object of kinds', { hint: digestHint })
  }
  if (body.chat !== undefined) {
    const chatHint = `Kinds a chat app can send you: ${CHAT_KINDS.join(', ')}`
    if (!isObj(body.chat)) throw new SepareError(400, 'bad_request', 'chat must be an object of kinds', { hint: chatHint })
    for (const [k, v] of Object.entries(body.chat)) {
      if (!CHATTABLE.has(k)) throw new SepareError(400, 'bad_request', KNOWN.has(k) ? `"${k}" is not sent to chat` : `Unknown notification kind "${k}"`, { details: { kind: k }, hint: chatHint })
      if (typeof v !== 'boolean') throw new SepareError(400, 'bad_request', `chat.${k} must be true or false`, { details: { kind: k }, hint: 'true sends it as a direct message from your linked chat app, false does not' })
      next.chat![k] = v
    }
  }
  if (body.digestHour !== undefined) {
    if (body.digestHour === null) delete next.digestHour
    else if (typeof body.digestHour === 'number' && Number.isInteger(body.digestHour) && body.digestHour >= 0 && body.digestHour <= 23) next.digestHour = body.digestHour
    else throw new SepareError(400, 'bad_request', 'digestHour must be a whole hour from 0 to 23, or null', { hint: `8 sends the digest at 08:00 in your time zone (the default is ${DEFAULT_DIGEST_HOUR})` })
  }
  if (body.timeZone !== undefined) {
    if (body.timeZone === null || body.timeZone === '') delete next.timeZone
    else if (isTimeZone(body.timeZone)) next.timeZone = body.timeZone
    else throw new SepareError(400, 'invalid_time_zone', `"${String(body.timeZone)}" is not a time zone`, { hint: 'Use an IANA name such as Europe/Bratislava, America/New_York or UTC, or null for the default' })
  }
  if (!Object.keys(next.email!).length) delete next.email
  if (!Object.keys(next.digest!).length) delete next.digest
  if (!Object.keys(next.chat!).length) delete next.chat
  return next
}

/**
 * The one-click unsubscribe (src/email/unsubscribe.ts): turn one kind off, or `digest`: every kind the person gets in
 * the daily digest. Returns the kinds that were on and are now off.
 */
export function unsubscribeKinds(app: App, user: User, kind: string): string[] {
  const kinds = kind === 'digest' ? digestKinds(app, user.id) : KNOWN.has(kind) && wantsEmail(app, user.id, kind) ? [kind] : []
  if (kinds.length) updateNotificationSettings(app, user, { email: Object.fromEntries(kinds.map((k) => [k, false])) })
  return kinds
}

/** The label of a kind (an email's footer, the unsubscribe page). */
export const kindLabel = (kind: string): string => (kind === 'digest' ? 'Daily digest' : NOTIFICATION_KINDS.find((k) => k.id === kind)?.label ?? kind)
export const isNotificationKind = (kind: string): boolean => KNOWN.has(kind)
