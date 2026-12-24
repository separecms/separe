// The chat app (TES-833, the chat part of the notifications module): a project's chat app connections, people's verified chat accounts, the
// assistant in a thread and decisions from cards. Design: the maintainers' notes (chat-channels-design.md).
//
//   1. A platform posts an event to POST /p/:pid/v1/chat/:connection/events (src/server/routes/chat.ts). The
//      connection's adapter verifies it (Google Chat and Teams: the platform's JWT; Slack: an HMAC of the body), checks
//      that it comes from the connected workspace, and parses it.
//   2. A message is queued in chat_events (dedupe by the platform's message id, a durable queue with a lease) and
//      answered right after the route returns; a job picks up what a stopped process left.
//   3. The sender is a Separe person only through a verified link: the person asks Separe for a one-time code
//      (Account › Chat accounts) and sends "link <code>" to the app in a direct message. The platform's signed event
//      proves the chat account, the code proves the person. Names and email addresses are never matched. Unknown
//      senders get instructions and nothing else.
//   4. A linked person's message is one assistant turn with their own access (the same role, datasets, types, ai:use,
//      budgets and fixed floor as in the Studio), run trigger `chat`, provenance `chat:<platform>`. The answer streams
//      into the thread: the first text posts a message, later text edits it about once a second.
//   5. Decisions happen in direct messages only: a held call (Run / Cancel), a proposal (Apply / Discard) and a Needs
//      you item (Approve / Reject with a reason) are cards; a click is decided with the clicker's own access and the
//      card is updated in place (Google Chat and Teams in the answer; Slack and Teams through the queue, by an edit). Shared spaces get answers only when the connection allows it, and never cards.
//   6. New Inbox rows a person wants in chat (Account › Notifications, the chat switch per kind) are sent as direct
//      messages through a connection of the row's project where the person talked to the app before.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can } from '../auth/permissions.ts'
import { personalAccessFresh, reachesRow } from '../auth/sso/reach.ts' // TES-582
import type { Project, User } from '../store/types.ts'
import type { Ctx } from '../content/types.ts'
import { SepareError } from '../lib/errors.ts'
import { nowIso, sha256 } from '../lib/ids.ts'
import { sealSecrets } from '../lib/secrets.ts'
import { allowPrivateNetwork } from '../lib/outbound.ts'
import { requestContext } from '../identity/request.ts'
import { RateLimiter, perMinute, type RateWindow } from '../lib/rate-limit.ts'
import { clip } from '../activity/actions.ts'
import { chatOn, requireChat } from '../notifications/pause.ts'
import { projectUrl } from '../email/notices.ts'
import { wantsChat } from '../email/notifications.ts'
import { getTask, decideTask } from '../agent/tasks.ts'
import type { Task } from '../agent/task-types.ts'
import { taskPath } from '../inbox/paths.ts'
import { registerInboxSink, type InboxRow } from '../inbox/notify.ts'
import { assistant } from '../ai/assistant/service.ts'
import { ChatStore, EVENT_RETENTION_DAYS } from './store.ts'
import { googleChat } from './google-chat.ts'
import { slack } from './slack.ts'
import { teams } from './teams.ts'
import { projectsForUser } from '../organizations/access.ts'
import { CARD_ACTIONS, REASON_INPUT, callCard, noticeCard, proposalCard, taskCard } from './cards.ts'
import { CHAT_PLATFORMS, PLATFORM_TITLES, invalidConnection as invalid, type ChatAdapter, type ChatAddedEvent, type ChatClickEvent, type ChatInbound, type ChatConnection, type ChatMessageEvent, type ChatOut, type ChatPlatform, type InboundRequest } from './types.ts'

/** How long a link code works. */
export const CODE_TTL_MS = 10 * 60_000
/** How long a click waits for its decision before the platform is told it is being worked on (Teams gives up after about ten seconds). */
const CLICK_ANSWER_MS = 8000
/** Messages one connection takes in: a minute and an hour (more are dropped; the platform is not asked to retry). */
export const CONNECTION_LIMITS: RateWindow[] = [{ limit: 60, windowMs: 60_000 }, { limit: 600, windowMs: 3_600_000 }]
/** Messages one chat account sends a minute. */
export const SENDER_LIMIT = 20
/** The largest event body read. */
export const MAX_EVENT_BYTES = 256 * 1024
/** A connection with this many failures in a row shows as failing. */
const FAILING_AFTER = 3

const ADAPTERS: Record<ChatPlatform, ChatAdapter> = { google_chat: googleChat, slack, teams }
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'
const LINK = /^\/?link\s+([A-Za-z0-9]{6,12})$/i
const UNLINK = /^\/?unlink$/i
const TOO_FAST = 'You are sending messages faster than I can answer. Wait a minute, then ask again.'
const HELP = /^\/?(help|\?)$/i

/** How a code is stored: with the connection it is for, so it works nowhere else. */
const codeHash = (code: string, connectionId: string) => sha256(`${code}:${connectionId}`)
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
  #noteLimit = new RateLimiter(perMinute(1))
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
      ...this.adapter(c.platform).view(c), manifest: this.adapter(c.platform).manifest?.(c, { eventsUrl: this.eventsUrl(c), publicUrl: this.app.config.publicUrl }) ?? null,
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
   * events URL comes first, the platform's app needs it. `dry`: check and answer what would be saved, store nothing and
   * ask the platform nothing.
   */
  async upsert(access: Access, id: string | null, b: Record<string, unknown>, dry: boolean) {
    const projectId = access.projectId
    const cur = id ? this.connection(projectId, id) : null
    const platform = (b.platform ?? cur?.platform ?? 'google_chat') as ChatPlatform
    if (!(CHAT_PLATFORMS as readonly unknown[]).includes(platform)) throw invalid(`platform must be one of ${CHAT_PLATFORMS.join(', ')}`, 'This server connects Google Chat (google_chat), Slack (slack) and Microsoft Teams (teams)', 'platform')
    const ad = this.adapter(cur?.platform ?? platform)
    const known = ['platform', 'name', 'dataset', ...ad.fields, 'enabled', 'sharedSpaces']
    for (const k of Object.keys(b)) if (!known.includes(k)) throw new SepareError(400, 'bad_request', `Unknown field "${k}"`, { details: { field: k }, hint: `Fields of a ${PLATFORM_TITLES[ad.platform]} connection: ${known.join(', ')}` })
    if (cur && b.platform !== undefined && b.platform !== cur.platform) throw invalid('The platform of a connection cannot change', 'Create another connection for another platform', 'platform')
    const name = b.name === undefined ? cur?.name ?? PLATFORM_TITLES[platform] : typeof b.name === 'string' && b.name.trim() && b.name.length <= 100 ? b.name.trim() : null
    if (name === null) throw invalid('name is 1 to 100 characters', 'A name people recognize, e.g. "Team chat"', 'name')
    let dataset = cur?.dataset ?? null
    if (b.dataset !== undefined) {
      if (b.dataset !== null && typeof b.dataset !== 'string') throw invalid('dataset is a dataset name or null', 'null uses the project\'s default dataset', 'dataset')
      if (b.dataset && !this.app.admin.dataset(projectId, b.dataset)) throw new SepareError(404, 'not_found', `Dataset ${b.dataset} not found`, { hint: 'Name one of the project\'s datasets, or null for its default' })
      dataset = (b.dataset as string | null) || null
    }
    const change = ad.settings(cur?.config ?? {}, b)
    const bool = (v: unknown, field: string, def: boolean) => {
      if (v === undefined) return def
      if (typeof v !== 'boolean') throw invalid(`${field} is true or false`, field === 'sharedSpaces' ? 'true lets the app answer in spaces with more people (answers there are visible to everyone in the space)' : 'false stops the app without removing it', field)
      return v
    }
    const enabled = bool(b.enabled, 'enabled', cur?.enabled ?? true)
    const sharedSpaces = bool(b.sharedSpaces, 'sharedSpaces', cur?.sharedSpaces ?? false)
    // The platform is asked last, when everything else is valid; a refused credential saves nothing.
    const config = dry || !ad.identify ? change.config : await ad.identify(change.config, change.secrets, { allowPrivate: this.#private() })
    const secrets = !Object.keys(change.secrets).length ? cur?.secrets ?? {}
      : dry ? Object.fromEntries(Object.entries({ ...(cur?.secrets ?? {}), ...Object.fromEntries(Object.entries(change.secrets).map(([k, v]) => [k, v === null ? null : { value: '', hint: null, updatedAt: nowIso() }])) }).filter(([, v]) => v !== null)) as ChatConnection['secrets']
        : sealSecrets(cur?.secrets ?? {}, change.secrets)
    const next: ChatConnection = { ...(cur ?? { id: 'chc_new', organizationId: null, projectId, platform, createdBy: access.author, createdAt: nowIso(), updatedAt: nowIso(), lastEventAt: null, lastSentAt: null, lastFailedAt: null, lastError: null, consecutiveFailures: 0 }),
      name, dataset, config, secrets, enabled, sharedSpaces }
    const changed = cur ? [...['name', 'dataset', 'enabled', 'sharedSpaces'].filter((f) => (cur as unknown as Record<string, unknown>)[f] !== (next as unknown as Record<string, unknown>)[f]), ...change.changed] : []
    // Another app may stand behind the connection now: whoever linked an account did it with the former one.
    const relink = !!cur && (change.changed.some((f) => ad.relinkOn.includes(f)) || (!dry && ad.relinkOn.includes('teamId') && cur.config.teamId !== config.teamId))
    const unlinked = relink ? this.store.linksThrough(cur!.id) : 0
    if (dry) return { dryRun: true, valid: true, connection: { ...this.view(next), ...(cur ? {} : { id: null, eventsUrl: null }) }, ...(cur ? { changed, unlinks: unlinked } : {}) }
    let saved: ChatConnection
    if (cur) {
      this.store.updateConnection(cur.id, next)
      if (unlinked) this.store.deleteLinksThrough(cur.id)
      saved = this.store.connection(cur.id)!
    } else {
      const newId = this.store.insertConnection({ projectId, platform, name, dataset, config, secrets, enabled, sharedSpaces, createdBy: access.author })
      saved = this.store.connection(newId)!
    }
    this.app.activity.record({ action: cur ? 'chat.connection_updated' : 'chat.connection_created', projectId, actor: access, target: { type: 'chat_connection', id: saved.id, label: saved.name },
      details: { name: saved.name, platform: saved.platform, ...(cur ? { fields: changed } : {}), ...(unlinked ? { unlinked } : {}), state: this.stateOf(saved) } })
    return { connection: this.view(saved), ...(cur ? { unlinked } : {}) }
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
    if (missing.length) throw new SepareError(409, 'chat_connection_incomplete', `The connection is not set up yet: ${missing.join(', ')} missing`, { details: { missing }, hint: `${this.adapter(c.platform).hints.setup} (PATCH the connection), then test again` })
    const space = b.space === undefined || b.space === null || b.space === '' ? null : String(b.space)
    const thread = space ? this.adapter(c.platform).spaceThread(space) : null // 422 when it is not a space of this platform
    let ok = true, error: string | null = null, messageId: string | null = null
    try {
      await this.adapter(c.platform).check(c, { allowPrivate: this.#private() })
      if (thread) {
        const who = access.principal.kind === 'user' ? access.principal.user.name || access.principal.user.email : 'an agent'
        messageId = await this.adapter(c.platform).post(c, thread, { text: `Test message from Separe (${this.app.project(access.projectId).name}), sent by ${who}. The connection works.` }, { allowPrivate: this.#private() })
      }
      this.store.sent(c.id)
    } catch (e) {
      ok = false
      error = e instanceof SepareError ? `${e.message}${e.hint ? ` (${e.hint})` : ''}` : (e as Error).message
      this.store.failed(c.id, error)
    }
    this.app.activity.record({ action: 'chat.connection_tested', projectId: access.projectId, actor: access, outcome: ok ? 'success' : 'failed', target: { type: 'chat_connection', id: c.id, label: c.name }, details: { name: c.name, ok, ...(space ? { space } : {}), ...(error ? { error: clip(error, 300) } : {}) } })
    return { ok, checked: space ? ['credentials', 'message'] : ['credentials'], messageId, error, connection: this.view(this.store.connection(c.id)!) }
  }

  // ------------------------------------------------------------------------------------------------ a person's chat accounts

  /**
   * A one-time code the person sends to one chat app in a direct message ("link <code>"); shown once, valid ten minutes.
   * It works in that app only, so another project's app that gets to see it cannot use it.
   */
  linkCode(user: User, connectionId: string) {
    if (!this.appsOf(user).some((a) => a.connectionId === connectionId)) throw new SepareError(404, 'not_found', `Chat app ${connectionId} not found`, { hint: 'GET /v1/auth/chat-links lists the chat apps of your projects (apps)' })
    let code = ''
    const bytes = new Uint8Array(8)
    crypto.getRandomValues(bytes)
    for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length]
    const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString()
    this.store.putCode(codeHash(code, connectionId), user.id, expiresAt)
    return { code, expiresAt, connectionId, message: `link ${code}`, hint: 'Send this message to the Separe app in a direct message in your chat within 10 minutes. The code works once.' }
  }
  /** The chat apps a person can link an account to: set up and on, in a project they may read. */
  appsOf(user: User) {
    return projectsForUser(this.app, user).filter((p) => chatOn(this.app, p.id)).flatMap((p) => this.store.connections(p.id)
      .filter((c) => c.enabled && !this.adapter(c.platform).required(c).length && typeof this.#ctxOf(c, user) !== 'string')
      .map((c) => ({ connectionId: c.id, name: c.name, platform: c.platform, platformTitle: PLATFORM_TITLES[c.platform], project: { id: p.id, name: p.name } })))
  }
  /** TES-582: a session is shown the links of the apps in organizations it opens (as with calendar addresses). */
  #linksOf(user: User) {
    return this.store.linksOf(user.id).filter((l) => reachesRow(this.app, { kind: 'user', user }, (l.connectionId && this.store.connection(l.connectionId)?.projectId) || null))
  }
  links(user: User) {
    return this.#linksOf(user).map((l) => {
      // A link holds for one app: its name tells two of them apart.
      const conn = l.connectionId ? this.store.connection(l.connectionId) : null
      const project = conn ? this.app.admin.project(conn.projectId!) : null
      return { id: l.id, platform: l.platform, platformTitle: PLATFORM_TITLES[l.platform], displayName: l.displayName, app: conn && project ? { connectionId: conn.id, name: conn.name, project: project.name } : null, linkedAt: l.linkedAt, lastUsedAt: l.lastUsedAt }
    })
  }
  unlink(user: User, id: string) {
    const l = this.#linksOf(user).find((x) => x.id === id)
    if (!l) throw new SepareError(404, 'not_found', `Chat account ${id} not found`, { hint: 'GET /v1/auth/chat-links lists your linked chat accounts' })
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
      throw new SepareError(401, 'chat_signature_invalid', 'The request is not signed by the chat platform for this connection', { hint: ad.required(conn).length ? `The connection is not set up yet (Settings › Notifications › Chat app). ${ad.hints.setup}` : ad.hints.signature })
    }
    if (req.tooLarge) throw new SepareError(413, 'payload_too_large', 'The event is too large', { hint: `At most ${MAX_EVENT_BYTES} bytes` })
    let body: unknown
    try { body = ad.body ? ad.body(req.raw) : JSON.parse(req.raw) } catch { throw new SepareError(400, 'bad_request', 'The body is not JSON') }
    const e = ad.parse(body, conn)
    if (e?.kind === 'handshake') return e.answer
    // Signed for this app, from another workspace or tenant: refused before anything is said or stored.
    if (e && ad.workspaceOf && (!e.workspace || e.workspace !== ad.workspaceOf(conn))) {
      throw new SepareError(403, 'chat_workspace_refused', 'The request comes from another workspace than the connected one', { hint: 'A connection answers one Slack workspace or Teams tenant. Connect another project, or save the credentials of the right app' })
    }
    this.store.heard(conn.id)
    if (!e || !conn.enabled) return {}
    if (e.kind === 'added') {
      if (ad.addedAnswer) return ad.addedAnswer(e, this.#greeting(conn, e))
      if (!this.#connLimit.take(conn.id).ok) return {}
      const id = this.store.enqueue(conn.id, `added:${e.eventId}`, 'added', e)
      if (id) void this.#track(this.#process(id))
      return {}
    }
    if (e.kind === 'click') return this.#clicked(conn, ad, e)
    if (e.isBot || !e.senderId || !e.text) return {}
    if (!this.#connLimit.take(conn.id).ok) return {}
    if (!this.#senderLimit.take(`${conn.id}|${e.senderId}`).ok) {
      if (!ad.queued) return { text: TOO_FAST }
      if (this.#noteLimit.take(`${conn.id}|${e.senderId}`).ok) void this.#track(this.#post(conn, e.threadId, { text: TOO_FAST }).catch((err) => this.store.failed(conn.id, (err as Error).message)))
      return {}
    }
    const id = this.store.enqueue(conn.id, e.messageId, 'message', e)
    if (id) void this.#track(this.#process(id))
    return {}
  }

  /** What the app says when it is added to a space or a direct message. */
  #greeting(conn: ChatConnection, e: ChatAddedEvent): string {
    if (e.spaceType === 'shared' && (!conn.sharedSpaces || e.external)) return 'Hi. I answer in direct messages only: send me a direct message.'
    return `Hi, I am the Separe assistant of ${this.app.project(conn.projectId!).name}. ${this.#personOf(conn, e) ? 'Ask me anything.' : 'First link your Separe account: in Separe, open Account › Chat accounts, get a code and send it to me here as: link <code>'}`
  }

  /**
   * A click. Google Chat waits for the decision and shows it. Slack and Teams go through the queue (a retry decides
   * nothing twice, a stopped process finishes it) and the card is edited; Teams also shows what is known in time.
   */
  async #clicked(conn: ChatConnection, ad: ChatAdapter, e: ChatClickEvent): Promise<unknown> {
    if (!ad.queued) return ad.clickAnswer!(e, await viaChat(conn, () => this.#click(conn, e)))
    const say = (out: ChatOut) => ad.clickAnswer?.(e, out) ?? {}
    if (!e.senderId || !this.#connLimit.take(conn.id).ok || !this.#senderLimit.take(`${conn.id}|${e.senderId}`).ok) return say({ text: TOO_FAST, refused: true })
    const id = this.store.enqueue(conn.id, `click:${e.eventId}`, 'click', e)
    if (!id) return say({ text: 'This click is already being handled.', refused: true })
    const work = this.#track(this.#process(id))
    if (!ad.clickAnswer) { void work.then((out) => this.#refusal(conn, e, out)); return {} }
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<'late'>((done) => { timer = setTimeout(() => done('late'), CLICK_ANSWER_MS) })
    const out = await Promise.race([work, late])
    clearTimeout(timer)
    if (out !== 'late') return say(out ?? { text: 'Not done. Open it in Separe.', refused: true })
    void work.then((o) => this.#refusal(conn, e, o))
    return say({ text: 'Working on it. The card changes when it is done.', refused: true })
  }
  /** Why a click decided nothing, said in the direct message it came from (the card stays as it is). */
  #refusal(conn: ChatConnection, e: ChatClickEvent, out: ChatOut | null): Promise<void> {
    if (!out?.refused || !out.text || e.spaceType !== 'direct') return Promise.resolve()
    return this.#track(this.#post(conn, e.threadId, { text: out.text }).then(() => {}, (err) => this.store.failed(conn.id, (err as Error).message)))
  }

  /** Answer the queued events that are due (the job; also what a stopped process left). */
  async processDue(limit = 10) {
    for (const row of this.store.due(Date.now(), limit)) await this.#track(this.#process(row.id))
    this.store.dropOrphanLinks()
    this.store.prune(new Date(Date.now() - EVENT_RETENTION_DAYS * 86_400_000).toISOString())
  }

  /** One queued event; returns what a click came to. */
  async #process(id: string): Promise<ChatOut | null> {
    const now = Date.now()
    if (!this.store.claim(id, now)) return null
    const row = this.store.event(id)
    const conn = row ? this.store.connection(row.connectionId) : null
    if (!row || !conn || !conn.enabled || !conn.projectId || !chatOn(this.app, conn.projectId) || this.app.admin.isArchived(conn.projectId) || this.app.admin.suspendedOrganization(conn.projectId)) { if (row) this.store.finish(id, 'skipped'); return null }
    try {
      const e = row.payload as ChatInbound
      let out: ChatOut | null = null
      if (e.kind === 'message') await viaChat(conn, () => this.#answer(conn, e))
      else if (e.kind === 'added') await this.#post(conn, e.threadId, { text: this.#greeting(conn, e) })
      else {
        out = await viaChat(conn, () => this.#click(conn, e))
        // Decided: a card that cannot be edited is no reason to decide again.
        if (!out.refused && e.messageId) await this.adapter(conn.platform).edit(conn, e.messageId, out, { allowPrivate: this.#private() }).catch((err) => this.store.failed(conn.id, (err as Error).message))
      }
      this.store.finish(id, 'done')
      return out
    } catch (e) {
      const msg = (e as Error).message ?? String(e)
      this.store.failed(conn.id, msg)
      const f = this.store.queue.failure(row.attempts, Date.now())
      if (f.gaveUp) this.store.finish(id, 'failed', msg)
      else this.store.retry(id, f.attempts, f.nextAttemptAt!, msg)
      return null
    }
  }

  #post(conn: ChatConnection, threadId: string, m: ChatOut) {
    return this.adapter(conn.platform).post(conn, threadId, m, { allowPrivate: this.#private() }).then((id) => { this.store.sent(conn.id); return id })
  }

  /** Where a link of this connection counts: here only (ChatLink.workspace). */
  #scope(conn: ChatConnection, workspace: string) { return `${workspace}/${conn.id}` }
  /** The person behind a chat account: a verified link to an active person, or null. */
  #personOf(conn: ChatConnection, e: { workspace: string; senderId: string }): { user: User; linkId: string } | null {
    const link = this.store.linkOf(conn.platform, this.#scope(conn, e.workspace), e.senderId)
    const user = link ? this.app.admin.userById(link.userId) : null
    return link && user && user.status === 'active' ? { user, linkId: link.id } : null
  }
  /** The person's context in the connection's project and dataset, or why not. */
  #ctxOf(conn: ChatConnection, user: User): Ctx | string {
    const project = this.app.admin.project(conn.projectId!)
    if (!project) return 'This project no longer exists.'
    if (!personalAccessFresh(this.app, user.id, project.organizationId)) return `${project.name} opens with your organization\'s single sign-on. Sign in to Separe there once, then ask me again.` // TES-582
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
      const code = linkCmd[1].toUpperCase()
      const userId = this.store.takeCode(codeHash(code, conn.id))
      // Everyone in the space can read it: the code is spent, so nobody else links with it.
      if (!direct) { await this.#post(conn, m.threadId, { text: 'Never send a code in a shared space: this one no longer works. Get a new one in Separe and send it to me in a direct message.' }); return }
      const user = userId ? this.app.admin.userById(userId) : null
      if (!user || user.status !== 'active') { await this.#post(conn, m.threadId, { text: 'That code is not valid or has expired. Get a new one for this app in Separe: Account › Chat accounts.' }); return }
      this.store.setLink({ userId: user.id, platform: conn.platform, workspace: this.#scope(conn, m.workspace), platformUserId: m.senderId, displayName: m.senderName || null, connectionId: conn.id })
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
    if (!direct && (!conn.sharedSpaces || m.external)) { await this.#post(conn, m.threadId, { text: 'Ask me in a direct message: answers here would be visible to everyone in this space.' }); return }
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
        if (!final && Date.now() - lastEdit < this.adapter(conn.platform).editIntervalMs) return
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
    const refuse = (text: string): ChatOut => ({ text, refused: true })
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
      if (decision === 'reject' && !reason) return { refused: true, text: 'Write a reason in the field, then click Reject again.', card: taskCard(task, url(taskPath(task)), { project: ctx.project.name }) }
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
    if (!chatOn(this.app, projectId) || !personalAccessFresh(this.app, userId, this.app.admin.project(projectId)?.organizationId)) return null // TES-582
    const links = this.store.linksOf(userId)
    if (!links.length) return null
    for (const conn of this.store.connections(projectId)) {
      if (!conn.enabled || this.adapter(conn.platform).required(conn).length || !links.some((l) => l.connectionId === conn.id)) continue
      const threadId = this.store.directThread(conn.id, userId)
      if (threadId) return { conn, threadId: this.adapter(conn.platform).noticeThread?.(threadId) ?? threadId }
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
   * Send a notification rule's message to a space through a connection (a google_chat channel with a connectionId).
   * Returns the platform's message id; throws with a hint when it cannot.
   */
  async sendToSpace(projectId: string, connectionId: string, space: string, out: ChatOut, threadKey: string | null): Promise<string> {
    const conn = this.store.connection(connectionId)
    if (!conn || conn.projectId !== projectId) throw new SepareError(404, 'not_found', 'The chat connection of this channel is gone', { hint: 'Pick another connection in the channel, or delete the channel' })
    if (!conn.enabled) throw new SepareError(409, 'chat_connection_off', 'The chat connection of this channel is turned off', { hint: 'Turn it on in Settings › Notifications › Chat app' })
    requireChat(this.app, projectId)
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
    if (!chatOn(app, project.id)) return
    void chat(app).inboxRow(project, user, row).catch((e) => console.error('[separe] chat notice failed:', (e as Error).message))
  })
}

/** The worker: queued events a stopped process left, and the retention of finished ones. */
export function startChat(app: App) {
  return app.jobs.every('chat-events', { intervalMs: 30_000, firstMs: 10_000, module: 'notifications', run: () => chat(app).processDue() })
}
