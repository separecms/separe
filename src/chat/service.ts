// Chat channels (TES-833, the `chat` module): a project's chat app connections, people's verified chat accounts, the
// assistant in a thread and decisions from cards. Design: the maintainers' notes (chat-channels-design.md).
//
//   1. A platform posts an event to POST /p/:pid/v1/chat/:connection/events (src/server/routes/chat.ts). The
//      connection's adapter verifies it (Google Chat: a JWT for the app's Cloud project number) and parses it.
//   2. A message is queued in chat_events (dedupe by the platform's message id, a durable queue with a lease) and
//      answered right after the route returns; a job picks up what a stopped process left.
//   3. The sender is a Separe person only through a verified link: the person asks Separe for a one-time code
//      (Account › Chat accounts) and sends "link <code>" to the app in a direct message. The platform's signed event
//      proves the chat account, the code proves the person. Names and email addresses are never matched. Unknown
//      senders get instructions and nothing else.
//   4. A linked person's message is one assistant turn with their own access (the same role, datasets, types, ai:use,
//      budgets and fixed floor as in the Studio), run trigger `chat`, provenance `chat:<platform>`. The answer streams
//      into the thread: the first text posts a message, later text edits it at most once a second.
//   5. Decisions happen in direct messages only: a held call (Run / Cancel), a proposal (Apply / Discard) and a Needs
//      you item (Approve / Reject with a reason) are cards; a click is decided with the clicker's own access and the
//      card is updated in place. Shared spaces get answers only when the connection allows it, and never cards.
//   6. New Inbox rows a person wants in chat (Account › Notifications, the chat switch per kind) are sent as direct
//      messages through a connection of the row's project where the person talked to the app before.
import { createPrivateKey } from 'node:crypto'
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can } from '../auth/permissions.ts'
import type { Project, User } from '../store/types.ts'
import type { Ctx } from '../content/types.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { nowIso, sha256 } from '../lib/ids.ts'
import { sealSecrets, secretState } from '../lib/secrets.ts'
import { allowPrivateNetwork } from '../lib/outbound.ts'
import { requestContext } from '../identity/request.ts'
import { RateLimiter, perMinute, type RateWindow } from '../lib/rate-limit.ts'
import { clip } from '../activity/actions.ts'
import { moduleEnabled } from '../modules.ts'
import { projectUrl } from '../email/notices.ts'
import { wantsChat } from '../email/notifications.ts'
import { getTask, decideTask } from '../agent/tasks.ts'
import type { Task } from '../agent/task-types.ts'
import { taskPath } from '../inbox/paths.ts'
import { registerInboxSink, type InboxRow } from '../inbox/notify.ts'
import { assistant } from '../ai/assistant/service.ts'
import { ChatStore, EVENT_RETENTION_DAYS } from './store.ts'
import { googleChat } from './google-chat.ts'
import { CARD_ACTIONS, REASON_INPUT, callCard, noticeCard, proposalCard, taskCard } from './cards.ts'
import { CHAT_PLATFORMS, PLATFORM_TITLES, type ChatAdapter, type ChatClickEvent, type ChatConnection, type ChatMessageEvent, type ChatOut, type ChatPlatform, type InboundRequest } from './types.ts'

/** How long a link code works. */
export const CODE_TTL_MS = 10 * 60_000
/** At most one edit of a streamed answer a second (Google Chat allows about one write a second per space). */
export const EDIT_INTERVAL_MS = 1000
/** Messages one connection takes in: a minute and an hour (more are dropped; the platform is not asked to retry). */
export const CONNECTION_LIMITS: RateWindow[] = [{ limit: 60, windowMs: 60_000 }, { limit: 600, windowMs: 3_600_000 }]
/** Messages one chat account sends a minute. */
export const SENDER_LIMIT = 20
/** The largest event body read. */
export const MAX_EVENT_BYTES = 256 * 1024
/** A connection with this many failures in a row shows as failing. */
const FAILING_AFTER = 3

const ADAPTERS: Record<ChatPlatform, ChatAdapter> = { google_chat: googleChat }
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'
const LINK = /^\/?link\s+([A-Za-z0-9]{6,12})$/i
const UNLINK = /^\/?unlink$/i
const HELP = /^\/?(help|\?)$/i

const invalid = (message: string, hint: string, field?: string) => new SepareError(422, 'invalid_chat_connection', message, { hint, ...(field ? { details: { field } } : {}) })
const notFound = (id: string) => new SepareError(404, 'not_found', `Chat connection ${id} not found`, { hint: 'GET /v1/projects/<pid>/chat-connections (call_api over MCP) lists the project\'s connections' })

export type ConnectionState = 'setup' | 'active' | 'failing' | 'off'

/**
 * TES-833: what a person does from a chat (a decision on a card, linking an account, the assistant's work for them) is
 * recorded "via chat" in Activity, whether it runs in the platform's request or in the queue's job.
 */
function viaChat<T>(conn: ChatConnection, run: () => Promise<T>): Promise<T> {
  return requestContext.run({ ip: null, userAgent: null, meta: () => ({ requestId: null, via: 'chat', client: conn.platform }) }, run)
}

export class ChatService {
  app: App
  store: ChatStore
  /** Tests: allow a local receiver for the platform's endpoints (null: the server's rule, SEPARE_ALLOW_PRIVATE_NETWORK). */
  allowPrivate: boolean | null = null
  #work = new Set<Promise<unknown>>()
  #connLimit = new RateLimiter(CONNECTION_LIMITS)
  #senderLimit = new RateLimiter(perMinute(SENDER_LIMIT))
  constructor(app: App) { this.app = app; this.store = new ChatStore(app.admin.db) }

  #private() { return this.allowPrivate ?? allowPrivateNetwork(this.app.config.publicUrl) }
  adapter(p: ChatPlatform): ChatAdapter { return ADAPTERS[p] }
  #track<T>(p: Promise<T>): Promise<T> {
    const job = p.finally(() => this.#work.delete(job))
    this.#work.add(job)
    return job
  }
  /** Tests: wait until the answers in flight are sent. */
  async settle() { while (this.#work.size) await Promise.allSettled([...this.#work]) }

  // ------------------------------------------------------------------------------------------------ connections (project admins)

  eventsUrl(c: Pick<ChatConnection, 'id' | 'projectId'>) {
    return `${this.app.config.publicUrl.replace(/\/$/, '')}/p/${encodeURIComponent(c.projectId ?? '')}/v1/chat/${encodeURIComponent(c.id)}/events`
  }
  stateOf(c: ChatConnection): ConnectionState {
    if (!c.enabled) return 'off'
    if (this.adapter(c.platform).required(c).length) return 'setup'
    return c.consecutiveFailures >= FAILING_AFTER ? 'failing' : 'active'
  }
  /** A connection as the API shows it: never the key. */
  view(c: ChatConnection) {
    return {
      id: c.id, platform: c.platform, platformTitle: PLATFORM_TITLES[c.platform], name: c.name, dataset: c.dataset, enabled: c.enabled, sharedSpaces: c.sharedSpaces,
      projectNumber: c.config.projectNumber ?? null, clientEmail: c.config.clientEmail ?? null, serviceAccountKey: secretState(c.secrets, 'privateKey'),
      state: this.stateOf(c), missing: this.adapter(c.platform).required(c), eventsUrl: this.eventsUrl(c), people: this.store.linkedUsers(c.id),
      channels: c.projectId ? this.store.channelsUsing(c.projectId, c.id) : [], // the notification channels that send through it
      lastEventAt: c.lastEventAt, lastSentAt: c.lastSentAt, lastFailedAt: c.lastFailedAt, lastError: c.lastError, consecutiveFailures: c.consecutiveFailures, createdAt: c.createdAt, updatedAt: c.updatedAt,
    }
  }
  connections(projectId: string) { return this.store.connections(projectId).map((c) => this.view(c)) }
  connection(projectId: string, id: string): ChatConnection {
    const c = this.store.connection(id)
    if (!c || c.projectId !== projectId) throw notFound(id)
    return c
  }

  /**
   * Create (id null) or change a connection. A connection can be saved without its credentials (state "setup"): the
   * events URL comes first, the Cloud project needs it. `dry`: check and answer what would be saved, store nothing.
   */
  upsert(access: Access, id: string | null, b: Record<string, unknown>, dry: boolean) {
    const projectId = access.projectId
    const cur = id ? this.connection(projectId, id) : null
    const known = ['platform', 'name', 'dataset', 'projectNumber', 'serviceAccountKey', 'enabled', 'sharedSpaces']
    for (const k of Object.keys(b)) if (!known.includes(k)) throw new SepareError(400, 'bad_request', `Unknown field "${k}"`, { details: { field: k }, hint: `Fields: ${known.join(', ')}` })
    const platform = (b.platform ?? cur?.platform ?? 'google_chat') as ChatPlatform
    if (!(CHAT_PLATFORMS as readonly unknown[]).includes(platform)) throw invalid(`platform must be one of ${CHAT_PLATFORMS.join(', ')}`, 'Google Chat is the platform this server connects to (google_chat)', 'platform')
    if (cur && b.platform !== undefined && b.platform !== cur.platform) throw invalid('The platform of a connection cannot change', 'Create another connection for another platform', 'platform')
    const name = b.name === undefined ? cur?.name ?? PLATFORM_TITLES[platform] : typeof b.name === 'string' && b.name.trim() && b.name.length <= 100 ? b.name.trim() : null
    if (name === null) throw invalid('name is 1 to 100 characters', 'A name people recognize, e.g. "Google Chat"', 'name')
    let dataset = cur?.dataset ?? null
    if (b.dataset !== undefined) {
      if (b.dataset !== null && typeof b.dataset !== 'string') throw invalid('dataset is a dataset name or null', 'null uses the project\'s default dataset', 'dataset')
      if (b.dataset && !this.app.admin.dataset(projectId, b.dataset)) throw new SepareError(404, 'not_found', `Dataset ${b.dataset} not found`, { hint: 'Name one of the project\'s datasets, or null for its default' })
      dataset = (b.dataset as string | null) || null
    }
    const config = { ...(cur?.config ?? {}) }
    if (b.projectNumber !== undefined) {
      if (b.projectNumber === null || b.projectNumber === '') delete config.projectNumber
      else if (typeof b.projectNumber === 'string' && /^\d{6,20}$/.test(b.projectNumber.trim())) config.projectNumber = b.projectNumber.trim()
      else throw invalid('projectNumber is the Google Cloud project number (digits)', 'Google Cloud console › the Chat app\'s project › Dashboard: Project number', 'projectNumber')
    }
    let secretChange: Record<string, string | null> = {}
    if (b.serviceAccountKey !== undefined) {
      if (b.serviceAccountKey === null) { secretChange = { privateKey: null }; delete config.clientEmail }
      else {
        let key: unknown = b.serviceAccountKey
        if (typeof key === 'string') { try { key = JSON.parse(key) } catch { key = null } }
        const k = isObj(key) ? key as { client_email?: unknown; private_key?: unknown } : {}
        const readable = (pem: string) => { try { createPrivateKey(pem); return true } catch { return false } }
        if (typeof k.client_email !== 'string' || !/^[^@\s]+@[^@\s]+$/.test(k.client_email) || typeof k.private_key !== 'string' || !k.private_key.includes('PRIVATE KEY') || !readable(k.private_key)) {
          throw invalid('serviceAccountKey is the JSON key file of the Chat app\'s service account', 'Google Cloud console › IAM › Service accounts › the account › Keys › Add key › JSON; paste the whole file', 'serviceAccountKey')
        }
        config.clientEmail = k.client_email
        secretChange = { privateKey: k.private_key }
      }
    }
    const bool = (v: unknown, field: string, def: boolean) => {
      if (v === undefined) return def
      if (typeof v !== 'boolean') throw invalid(`${field} is true or false`, field === 'sharedSpaces' ? 'true lets the app answer in spaces with more people (answers there are visible to everyone in the space)' : 'false stops the app without removing it', field)
      return v
    }
    const enabled = bool(b.enabled, 'enabled', cur?.enabled ?? true)
    const sharedSpaces = bool(b.sharedSpaces, 'sharedSpaces', cur?.sharedSpaces ?? false)
    const secrets = Object.keys(secretChange).length ? (dry ? { ...(cur?.secrets ?? {}), ...(secretChange.privateKey ? { privateKey: { value: '', hint: null, updatedAt: nowIso() } } : {}) } : sealSecrets(cur?.secrets ?? {}, secretChange)) : cur?.secrets ?? {}
    if (secretChange.privateKey === null) delete secrets.privateKey
    const next: ChatConnection = { ...(cur ?? { id: 'chc_new', organizationId: null, projectId, platform, createdBy: access.author, createdAt: nowIso(), updatedAt: nowIso(), lastEventAt: null, lastSentAt: null, lastFailedAt: null, lastError: null, consecutiveFailures: 0 }),
      name, dataset, config, secrets, enabled, sharedSpaces }
    const changed = cur ? ['name', 'dataset', 'enabled', 'sharedSpaces'].filter((f) => (cur as unknown as Record<string, unknown>)[f] !== (next as unknown as Record<string, unknown>)[f])
      .concat(b.projectNumber !== undefined && cur.config.projectNumber !== config.projectNumber ? ['projectNumber'] : [], Object.keys(secretChange).length ? ['serviceAccountKey'] : []) : []
    if (dry) return { dryRun: true, valid: true, connection: { ...this.view(next), ...(cur ? {} : { id: null, eventsUrl: null }) }, ...(cur ? { changed } : {}) }
    let saved: ChatConnection
    if (cur) {
      this.store.updateConnection(cur.id, next)
      saved = this.store.connection(cur.id)!
    } else {
      const newId = this.store.insertConnection({ projectId, platform, name, dataset, config, secrets, enabled, sharedSpaces, createdBy: access.author })
      saved = this.store.connection(newId)!
    }
    this.app.activity.record({ action: cur ? 'chat.connection_updated' : 'chat.connection_created', projectId, actor: access, target: { type: 'chat_connection', id: saved.id, label: saved.name },
      details: { name: saved.name, platform: saved.platform, ...(cur ? { fields: changed } : {}), state: this.stateOf(saved) } })
    return { connection: this.view(saved) }
  }

  remove(access: Access, id: string) {
    const c = this.connection(access.projectId, id)
    // TES-833: notification channels that post through it would fail at every send: they go first (or point elsewhere).
    const channels = this.store.channelsUsing(access.projectId, c.id)
    if (channels.length) {
      throw new SepareError(409, 'chat_connection_in_use', `${channels.length === 1 ? 'A notification channel sends' : `${channels.length} notification channels send`} through the chat connection "${c.name}"`, {
        details: { connectionId: c.id, channels },
        hint: `Delete ${channels.length === 1 ? 'that channel' : 'those channels'}, or pick another chat connection in ${channels.length === 1 ? 'it' : 'them'}, in Settings › Notifications › Channels; then delete the connection`,
      })
    }
    this.store.deleteConnection(c.id)
    this.app.activity.record({ action: 'chat.connection_deleted', projectId: access.projectId, actor: access, target: { type: 'chat_connection', id: c.id, label: c.name }, details: { name: c.name, platform: c.platform } })
    return { ok: true, deleted: c.id }
  }

  /**
   * Check a connection now: its credentials (a token from the platform) and, with `space`, a test message there (the
   * app must be a member of the space). Records the outcome on the connection and in the activity log.
   */
  async test(access: Access, id: string, b: Record<string, unknown>) {
    const c = this.connection(access.projectId, id)
    const missing = this.adapter(c.platform).required(c)
    if (missing.length) throw new SepareError(409, 'chat_connection_incomplete', `The connection is not set up yet: ${missing.join(', ')} missing`, { details: { missing }, hint: 'Add the Cloud project number and the service account key (PATCH the connection), then test again' })
    const space = b.space === undefined || b.space === null || b.space === '' ? null : String(b.space)
    let ok = true, error: string | null = null, messageId: string | null = null
    try {
      await this.adapter(c.platform).check(c, { allowPrivate: this.#private() })
      if (space) {
        const who = access.principal.kind === 'user' ? access.principal.user.name || access.principal.user.email : 'an agent'
        messageId = await this.adapter(c.platform).post(c, this.adapter(c.platform).spaceThread(space), { text: `Test message from Separe (${this.app.project(access.projectId).name}), sent by ${who}. The connection works.` }, { allowPrivate: this.#private() })
      }
      this.store.sent(c.id)
    } catch (e) {
      ok = false
      error = e instanceof SepareError ? `${e.message}${e.hint ? ` (${e.hint})` : ''}` : (e as Error).message
      this.store.failed(c.id, error)
      if (e instanceof SepareError && e.code === 'invalid_notification_channel') throw e
    }
    this.app.activity.record({ action: 'chat.connection_tested', projectId: access.projectId, actor: access, outcome: ok ? 'success' : 'failed', target: { type: 'chat_connection', id: c.id, label: c.name }, details: { name: c.name, ok, ...(space ? { space } : {}), ...(error ? { error: clip(error, 300) } : {}) } })
    return { ok, checked: space ? ['credentials', 'message'] : ['credentials'], messageId, error, connection: this.view(this.store.connection(c.id)!) }
  }

  // ------------------------------------------------------------------------------------------------ a person's chat accounts

  /** A one-time code the person sends to the app in a direct message ("link <code>"); shown once, valid ten minutes. */
  linkCode(user: User) {
    let code = ''
    const bytes = new Uint8Array(8)
    crypto.getRandomValues(bytes)
    for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length]
    const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString()
    this.store.putCode(sha256(code), user.id, expiresAt)
    return { code, expiresAt, message: `link ${code}`, hint: 'Send this message to the Separe app in a direct message in your chat within 10 minutes. The code works once.' }
  }
  links(user: User) {
    return this.store.linksOf(user.id).map((l) => ({ id: l.id, platform: l.platform, platformTitle: PLATFORM_TITLES[l.platform], displayName: l.displayName, linkedAt: l.linkedAt, lastUsedAt: l.lastUsedAt }))
  }
  unlink(user: User, id: string) {
    const l = this.store.link(id)
    if (!l || l.userId !== user.id) throw new SepareError(404, 'not_found', `Chat account ${id} not found`, { hint: 'GET /v1/auth/chat-links lists your linked chat accounts' })
    this.store.deleteLink(l.id)
    this.app.activity.record({ action: 'chat.account_unlinked', projectId: null, actor: { kind: 'user', user }, target: { type: 'user', id: user.id, label: user.name || user.email }, details: { platform: l.platform } })
    return { ok: true, unlinked: l.id }
  }

  // ------------------------------------------------------------------------------------------------ inbound

  /**
   * A platform's event: verified, parsed, answered. Returns the HTTP answer for the platform: a click is decided now
   * and answered with the updated card; a message is queued (deduplicated) and answered in the thread right after.
   */
  async receive(projectId: string, connectionId: string, req: InboundRequest): Promise<unknown> {
    const conn = this.store.connection(connectionId)
    if (!conn || conn.projectId !== projectId) throw notFound(connectionId)
    const ad = this.adapter(conn.platform)
    if (!(await ad.verify(conn, req, { allowPrivate: this.#private() }))) {
      throw new SepareError(401, 'chat_signature_invalid', 'The request is not signed by the chat platform for this connection', { hint: ad.required(conn).length ? 'The connection is not set up yet: add the Cloud project number in Settings › AI › Chat channels' : 'Check the connection\'s Cloud project number, and that the Chat app\'s authentication audience is "Project number"' })
    }
    if (req.tooLarge) throw new SepareError(413, 'payload_too_large', 'The event is too large', { hint: `At most ${MAX_EVENT_BYTES} bytes` })
    let body: unknown
    try { body = JSON.parse(req.raw) } catch { throw new SepareError(400, 'bad_request', 'The body is not JSON') }
    const e = ad.parse(body)
    this.store.heard(conn.id)
    if (!e || !conn.enabled) return {}
    if (e.kind === 'added') {
      const shared = e.spaceType === 'shared'
      return ad.addedAnswer(e, shared && !conn.sharedSpaces
        ? 'Hi. I answer in direct messages only: send me a direct message.'
        : `Hi, I am the Separe assistant of ${this.app.project(projectId).name}. ${this.store.linkOf(conn.platform, e.workspace, e.senderId) ? 'Ask me anything.' : 'First link your Separe account: in Separe, open Account › Chat accounts, get a code and send it to me here as: link <code>'}`)
    }
    if (e.kind === 'click') return ad.clickAnswer(e, await viaChat(conn, () => this.#click(conn, e)))
    if (e.isBot || !e.senderId || !e.text) return {}
    if (!this.#connLimit.take(conn.id).ok) return {}
    if (!this.#senderLimit.take(`${conn.id}|${e.senderId}`).ok) return { text: 'You are sending messages faster than I can answer. Wait a minute, then ask again.' }
    const id = this.store.enqueue(conn.id, e.messageId, 'message', e)
    if (id) void this.#track(this.#process(id))
    return {}
  }

  /** Answer the queued events that are due (the job; also what a stopped process left). */
  async processDue(limit = 10) {
    for (const row of this.store.due(Date.now(), limit)) await this.#track(this.#process(row.id))
    this.store.prune(new Date(Date.now() - EVENT_RETENTION_DAYS * 86_400_000).toISOString())
  }

  async #process(id: string): Promise<void> {
    const now = Date.now()
    if (!this.store.claim(id, now)) return
    const row = this.store.event(id)
    const conn = row ? this.store.connection(row.connectionId) : null
    if (!row || !conn || !conn.enabled || !conn.projectId || !moduleEnabled(this.app, 'chat', conn.projectId)) { if (row) this.store.finish(id, 'skipped'); return }
    try {
      await viaChat(conn, () => this.#answer(conn, row.payload as ChatMessageEvent))
      this.store.finish(id, 'done')
    } catch (e) {
      const msg = (e as Error).message ?? String(e)
      this.store.failed(conn.id, msg)
      const f = this.store.queue.failure(row.attempts, Date.now())
      if (f.gaveUp) this.store.finish(id, 'failed', msg)
      else this.store.retry(id, f.attempts, f.nextAttemptAt!, msg)
    }
  }

  #post(conn: ChatConnection, threadId: string, m: ChatOut) {
    return this.adapter(conn.platform).post(conn, threadId, m, { allowPrivate: this.#private() }).then((id) => { this.store.sent(conn.id); return id })
  }

  /** The person behind a chat account: a verified link to an active person, or null. */
  #personOf(conn: ChatConnection, e: { workspace: string; senderId: string }): { user: User; linkId: string } | null {
    const link = this.store.linkOf(conn.platform, e.workspace, e.senderId)
    const user = link ? this.app.admin.userById(link.userId) : null
    return link && user && user.status === 'active' ? { user, linkId: link.id } : null
  }
  /** The person's context in the connection's project and dataset, or why not. */
  #ctxOf(conn: ChatConnection, user: User): Ctx | string {
    const project = this.app.admin.project(conn.projectId!)
    if (!project) return 'This project no longer exists.'
    const access = this.app.identity.userAccess(project.id, user)
    const dataset = conn.dataset ?? project.settings.defaultDataset
    if (!access || !can(access, 'content:read', dataset)) return `You have no access to ${project.name} in Separe.`
    return { project, ds: this.app.dataset(project, dataset), access }
  }

  async #answer(conn: ChatConnection, m: ChatMessageEvent): Promise<void> {
    const direct = m.spaceType === 'direct'
    // 1. "link <code>": the signed event proves the chat account, the code the person. In direct messages only.
    const linkCmd = LINK.exec(m.text)
    if (linkCmd) {
      if (!direct) { await this.#post(conn, m.threadId, { text: 'Send the code in a direct message to me, not in a shared space.' }); return }
      const userId = this.store.takeCode(sha256(linkCmd[1].toUpperCase()))
      const user = userId ? this.app.admin.userById(userId) : null
      if (!user || user.status !== 'active') { await this.#post(conn, m.threadId, { text: 'That code is not valid or has expired. Get a new one in Separe: Account › Chat accounts.' }); return }
      this.store.setLink({ userId: user.id, platform: conn.platform, workspace: m.workspace, platformUserId: m.senderId, displayName: m.senderName || null, connectionId: conn.id })
      this.store.setThread(conn.id, m.threadId, user.id, { direct: true })
      this.app.activity.record({ action: 'chat.account_linked', projectId: conn.projectId, actor: { kind: 'user', user }, target: { type: 'user', id: user.id, label: user.name || user.email }, details: { platform: conn.platform, connectionId: conn.id } })
      await this.#post(conn, m.threadId, { text: `Linked. I answer you as ${user.name || user.email}, with your access in Separe. Things that wait for your decision arrive here too (Account › Chat accounts chooses which). Send "unlink" to undo this.` })
      return
    }
    // 2. Who is it? A verified link, or nothing.
    const who = this.#personOf(conn, m)
    if (!who) { await this.#post(conn, m.threadId, { text: 'I don\'t know you yet. In Separe, open Account › Chat accounts, get a code and send it to me in a direct message as: link <code>' }); return }
    const { user } = who
    if (UNLINK.test(m.text)) {
      this.store.deleteLink(who.linkId)
      this.app.activity.record({ action: 'chat.account_unlinked', projectId: conn.projectId, actor: { kind: 'user', user }, target: { type: 'user', id: user.id, label: user.name || user.email }, details: { platform: conn.platform, connectionId: conn.id } })
      await this.#post(conn, m.threadId, { text: 'Unlinked. I no longer know you here; link again from Separe whenever you want.' })
      return
    }
    if (!direct && !conn.sharedSpaces) { await this.#post(conn, m.threadId, { text: 'Ask me in a direct message: answers here would be visible to everyone in this space.' }); return }
    const ctx = this.#ctxOf(conn, user)
    if (typeof ctx === 'string') { await this.#post(conn, m.threadId, { text: ctx }); return }
    this.store.usedLink(who.linkId)
    this.store.setThread(conn.id, m.threadId, user.id, { direct })
    if (HELP.test(m.text)) {
      await this.#post(conn, m.threadId, { text: `I am the Separe assistant of ${ctx.project.name}, working in ${ctx.ds.name} with your access. Ask me about your content, or ask me to change it: changes wait for your click. "unlink" forgets this chat account.` })
      return
    }
    await this.#turn(conn, m.threadId, user, ctx, direct, { message: m.text })
  }

  /** One assistant turn streamed into a thread (a new message, or the continuation after a click). */
  async #turn(conn: ChatConnection, threadId: string, user: User, ctx: Ctx, direct: boolean, req: { message: string; continueAfter?: string }) {
    const svc = assistant(this.app)
    let conversationId = this.store.conversationOf(conn.id, threadId, user.id)
    let text = '', messageId: string | null = null, shown = '', lastEdit = 0, broken = false
    const notes: string[] = []
    const url = (path: string) => projectUrl(this.app, ctx.project.id, ctx.ds.name, path)
    const flush = async (final: boolean) => {
      if (broken) return
      const body = `${text}${notes.length ? `\n\n${notes.join('\n')}` : ''}`.trim()
      if (!body || body === shown) return
      try {
        if (!messageId) { messageId = await this.#post(conn, threadId, { text: body }); shown = body; lastEdit = Date.now(); return }
        if (!final && Date.now() - lastEdit < EDIT_INTERVAL_MS) return
        await this.adapter(conn.platform).edit(conn, messageId, { text: body }, { allowPrivate: this.#private() })
        shown = body; lastEdit = Date.now()
      } catch (e) {
        // The turn goes on (it is stored, the person reads it in the Studio); the chat shows no more of it.
        broken = true
        this.store.failed(conn.id, (e as Error).message)
      }
    }
    const card = async (out: ChatOut) => {
      if (broken) return
      try { await this.#post(conn, threadId, out) } catch (e) { this.store.failed(conn.id, (e as Error).message) }
    }
    try {
      for await (const e of svc.turn({ ctx, message: req.message, conversationId, continueAfter: req.continueAfter ?? null, via: `chat:${conn.platform}` })) {
        if (e.type === 'conversation') {
          if (conversationId !== e.id) { conversationId = e.id; this.store.setThread(conn.id, threadId, user.id, { direct, conversationId: e.id }) }
        } else if (e.type === 'text') { text += e.text; await flush(false) }
        else if (e.type === 'call') {
          // Decisions happen in a direct message; a shared space gets a link to the conversation in Separe.
          if (direct) { await flush(true); await card({ text: `Waits for your click: ${e.call.preview?.headline ?? (e.call.title || e.call.tool)}`, card: callCard(e.call, conversationId!, url(''), null, svc.changesBefore(ctx, conversationId!, e.call.approvalId)) }) }
          else notes.push(`A call waits for your click: ${e.call.title || e.call.tool}. Decide it in a direct message with me, or in Separe.`)
        } else if (e.type === 'proposal') {
          if (direct) { await flush(true); await card({ text: `A proposed change: ${e.proposal.title}`, card: proposalCard(e.proposal, conversationId!, url(`content/${encodeURIComponent(e.proposal.type)}/${encodeURIComponent(e.proposal.documentId.replace(/^drafts\./, ''))}`)) }) }
          else notes.push(`A proposed change waits for you: ${e.proposal.title}. Apply it in a direct message with me, or in Separe.`)
        } else if (e.type === 'error') notes.push(`${e.message}${e.hint ? ` (${e.hint})` : ''}`)
        else if (e.type === 'done' && e.citations.length) {
          notes.push(`Sources: ${e.citations.filter((c) => !c.unavailable && c.path).slice(0, 5).map((c) => `${c.title} ${c.path.startsWith('/') ? `${this.app.config.publicUrl.replace(/\/$/, '')}/admin${c.path}` : c.path}`).join(' · ')}`)
        }
      }
      if (!text && !notes.length) notes.push('(no answer)')
      await flush(true)
    } catch (e) {
      // The gate refused before the turn started (AI off, budget, rate limit, no ai:use): the person reads why.
      const se = e as SepareError
      await this.#post(conn, threadId, { text: `${se.message ?? 'The assistant failed'}${se.hint ? ` (${se.hint})` : ''}` })
    }
  }

  // ------------------------------------------------------------------------------------------------ clicks

  /** A click on a card: decided now with the clicker's own access; the answer is the card as it is after. */
  async #click(conn: ChatConnection, e: ChatClickEvent): Promise<ChatOut> {
    const refuse = (text: string): ChatOut => ({ text })
    if (e.spaceType !== 'direct') return refuse('Decide in a direct message with me.')
    const who = this.#personOf(conn, e)
    if (!who) return refuse('I don\'t know you yet. In Separe, open Account › Chat accounts, get a code and send it to me as: link <code>')
    const ctx = this.#ctxOf(conn, who.user)
    if (typeof ctx === 'string') return refuse(ctx)
    this.store.usedLink(who.linkId)
    const p = e.params
    const reason = (e.inputs[REASON_INPUT] ?? '').trim()
    const url = (path: string) => projectUrl(this.app, ctx.project.id, ctx.ds.name, path)
    const failed = (err: unknown) => (err instanceof SepareError ? `Not done: ${err.message}${err.hint ? ` (${err.hint})` : ''}` : `Not done: ${(err as Error).message}`)
    if (e.action === CARD_ACTIONS.task) {
      const decision = p.decision === 'approve' || p.decision === 'reject' ? p.decision : null
      let task: Task
      try { task = getTask(this.app, ctx.access, p.task ?? '') } catch (err) { return refuse(failed(err)) }
      const show = (outcome: string | null) => ({ card: taskCard(task, url(taskPath(task)), { project: ctx.project.name, outcome }) })
      if (!decision) return show(null)
      if (decision === 'reject' && !reason) return { text: 'Write a reason in the field, then click Reject again.', card: taskCard(task, url(taskPath(task)), { project: ctx.project.name }) }
      try {
        task = await decideTask(this.app, ctx.access, task.id, { decision, ...(reason ? { comment: reason } : {}) })
        return show(task.status === 'open' ? `Your approval is recorded; it waits for more approvals (${who.user.name || who.user.email}).` : `${decision === 'approve' ? 'Approved' : 'Rejected'} by ${who.user.name || who.user.email}${reason ? `: ${reason}` : ''}.${task.outcome ? ` ${task.outcome}` : ''}`)
      } catch (err) { return { card: { ...taskCard(task, url(taskPath(task)), { project: ctx.project.name }), outcome: failed(err) } } }
    }
    if (e.action === CARD_ACTIONS.call) {
      const decision = p.decision === 'run' || p.decision === 'cancel' ? p.decision : null
      if (!decision || !p.conversation || !p.call) return refuse('This card is not valid any more.')
      try {
        const r = await assistant(this.app).decideCall(ctx, p.conversation, p.call, decision, `chat:${conn.platform}`, p.apply ? p.apply.split(',') : [])
        const note = 'secrets' in r && r.secrets?.length ? ' It returned a secret, which is not sent to chat: open the conversation in Separe to see it once.' : ''
        // The assistant tells the person what happened, in the thread (the Studio does the same after a click).
        void this.#track(this.#continue(conn, e.threadId, who.user, ctx, p.call))
        return { card: callCard(r.call, p.conversation, url(''), `${r.status === 'cancelled' ? 'Cancelled' : r.status === 'failed' ? 'It ran and failed' : 'Ran'} (${who.user.name || who.user.email}).${note}`) }
      } catch (err) { return refuse(failed(err)) }
    }
    if (e.action === CARD_ACTIONS.proposal) {
      const decision = p.decision === 'apply' || p.decision === 'discard' ? p.decision : null
      if (!decision || !p.conversation || !p.proposal) return refuse('This card is not valid any more.')
      try {
        const r = await assistant(this.app).decide(ctx, p.conversation, p.proposal, decision)
        return { text: r.status === 'applied' ? `Applied to the draft (${who.user.name || who.user.email}). Publish it in Separe when it is ready.` : `Discarded (${who.user.name || who.user.email}).` }
      } catch (err) { return refuse(failed(err)) }
    }
    return refuse('I do not know this button.')
  }

  async #continue(conn: ChatConnection, threadId: string, user: User, ctx: Ctx, callId: string) {
    try { await this.#turn(conn, threadId, user, ctx, true, { message: '', continueAfter: callId }) } catch (e) { this.store.failed(conn.id, (e as Error).message) }
  }

  // ------------------------------------------------------------------------------------------------ outbound: Inbox and notification rules

  /** The connection and direct thread a person is reached in for a project, or null (no connection, never talked to it). */
  directTo(projectId: string, userId: string): { conn: ChatConnection; threadId: string } | null {
    if (!moduleEnabled(this.app, 'chat', projectId)) return null
    const links = this.store.linksOf(userId)
    if (!links.length) return null
    for (const conn of this.store.connections(projectId)) {
      if (!conn.enabled || this.adapter(conn.platform).required(conn).length || !links.some((l) => l.platform === conn.platform)) continue
      const threadId = this.store.directThread(conn.id, userId)
      if (threadId) return { conn, threadId }
    }
    return null
  }

  /** A new Inbox row as a direct message, when the person wants this kind in chat (never throws). */
  async inboxRow(project: Project, user: User, row: InboxRow): Promise<void> {
    if (!wantsChat(this.app, user.id, row.kind)) return
    const to = this.directTo(project.id, user.id)
    if (!to) return
    const dataset = row.dataset ?? project.settings.defaultDataset
    const url = projectUrl(this.app, project.id, dataset, row.subject.path)
    let out: ChatOut
    const task = row.subject.taskId ? (() => { const a = this.app.identity.userAccess(project.id, user); try { return a ? { t: getTask(this.app, a, row.subject.taskId!), a } : null } catch { return null } })() : null
    if (task && task.t.status === 'open') out = { text: `Waits for your decision: ${task.t.title}`, card: taskCard(task.t, url, { project: project.name }) }
    else out = { text: row.subject.title, card: noticeCard(row.subject.title, row.subject.text ?? null, url, project.name) }
    try { await this.#post(to.conn, to.threadId, out) } catch (e) { this.store.failed(to.conn.id, (e as Error).message) }
  }

  /**
   * Send a notification rule's message to a space through a connection (the notification channel kind `chat`).
   * Returns the platform's message id; throws with a hint when it cannot.
   */
  async sendToSpace(projectId: string, connectionId: string, space: string, out: ChatOut, threadKey: string | null): Promise<string> {
    const conn = this.store.connection(connectionId)
    if (!conn || conn.projectId !== projectId) throw new SepareError(404, 'not_found', 'The chat connection of this channel is gone', { hint: 'Pick another connection in the channel, or delete the channel' })
    if (!conn.enabled) throw new SepareError(409, 'chat_connection_off', 'The chat connection of this channel is turned off', { hint: 'Turn it on in Settings › AI › Chat channels' })
    if (!moduleEnabled(this.app, 'chat', projectId)) throw new SepareError(409, 'module_disabled', 'The chat module is off for this project', { hint: 'Turn on Chat channels in Settings › Modules' })
    const ad = this.adapter(conn.platform)
    try {
      const id = await ad.post(conn, ad.spaceThread(space), out, { allowPrivate: this.#private(), threadKey })
      this.store.sent(conn.id)
      return id
    } catch (e) { this.store.failed(conn.id, (e as Error).message); throw e }
  }
}

const services = new WeakMap<App, ChatService>()
export function chat(app: App): ChatService {
  let s = services.get(app)
  if (!s) { s = new ChatService(app); services.set(app, s) }
  return s
}

let installed = false
/**
 * New Inbox rows reach a person's chat too (the module on for the project, the kind switched on, a direct thread
 * known). Called by the App (src/server/context.ts); the sink is registered once per process.
 */
export function installChat(): void {
  if (installed) return
  installed = true
  registerInboxSink((app, project, user, row) => {
    if (!moduleEnabled(app, 'chat', project.id)) return
    void chat(app).inboxRow(project, user, row).catch((e) => console.error('[separe] chat notice failed:', (e as Error).message))
  })
}

/** The worker: queued events a stopped process left, and the retention of finished ones. */
export function startChat(app: App) {
  return app.jobs.every('chat-events', { intervalMs: 30_000, firstMs: 10_000, module: 'chat', run: () => chat(app).processDue() })
}
