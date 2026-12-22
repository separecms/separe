// The chat app (TES-833): the Microsoft Teams adapter over the Bot Framework's REST API, without dependencies. Written
// against Microsoft's documentation:
//   - tokens both ways: https://learn.microsoft.com/azure/bot-service/rest-api/bot-framework-rest-connector-authentication
//   - activities: …/bot-framework-rest-connector-api-reference
//   - buttons: https://learn.microsoft.com/adaptive-cards/authoring-cards/universal-action-model (adaptiveCard/action)
//
// An activity names the address to answer at (serviceUrl). It must be in the signed token too, and on one of Microsoft's
// hosts below: the app's own token is never sent anywhere else. One tenant per connection (a single-tenant bot).
import { createHash, createPublicKey } from 'node:crypto'
import { outboundRequest } from '../lib/outbound.ts'
import { SepareError } from '../lib/errors.ts'
import { openSecret, secretState } from '../lib/secrets.ts'
import { clip } from '../activity/actions.ts'
import { chatEsc, mdEsc } from '../channels/format.ts'
import { KeySet, verifyBearer } from './jwt.ts'
import { platformRequest } from './platform-api.ts'
import { appName, invalidConnection as invalid, type ChatAdapter, type ChatCard, type ChatConnection, type ChatInbound, type ChatOut } from './types.ts'

export const BOT_ISSUER = 'https://api.botframework.com'
const DEFAULT_API = {
  metadata: 'https://login.botframework.com/v1/.well-known/openidconfiguration',
  login: 'https://login.microsoftonline.com',
  /** The public cloud's address when no activity named one (a test message). */
  service: 'https://smba.trafficmanager.net/teams',
  /** Where activities are answered: the public cloud and GCC, which share the public sign-in and keys. */
  hosts: ['https://smba.trafficmanager.net', 'https://smba.infra.gcc.teams.microsoft.com'],
}
/** Where Microsoft is reached; tests point it at a local receiver. */
const API = { ...DEFAULT_API }
export function setTeamsApiBase(base: Partial<typeof API> | null) {
  Object.assign(API, DEFAULT_API, base ?? {})
  keys.clear()
  tokens.clear()
}

const MAX_TEXT = 12_000
/** Microsoft's clock difference. */
const SKEW_S = 300
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Obj = Record<string, any>
const b64 = (s: string) => Buffer.from(s).toString('base64url')
const unb64 = (s: string) => Buffer.from(s, 'base64url').toString('utf8')

/** A service address on an allowed host, without its trailing slash, or null. */
export function serviceBase(url: unknown): string | null {
  if (typeof url !== 'string' || url.length > 500) return null
  try {
    const u = new URL(url)
    if (!API.hosts.includes(u.origin) || u.username || u.password || u.search || u.hash || !/^[A-Za-z0-9/_-]*$/.test(u.pathname)) return null
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`
  } catch { return null }
}

// ------------------------------------------------------------------------------------------------ inbound: verify

/** The Bot Connector's signing keys: its fixed metadata document names the key list, which must be on the same host. */
const keys = new KeySet(12 * 3600_000, async (allowPrivate) => {
  const get = async (url: string) => {
    const r = await outboundRequest(url, { timeoutMs: 5000, maxBytes: 4 * 1024 * 1024, maxRedirects: 0, allowPrivate }) // the list carries certificates: about half a megabyte
    if (r.status !== 200) throw new Error(`Bot Framework keys: HTTP ${r.status}`)
    return JSON.parse(r.body.toString('utf8')) as Obj
  }
  const jwks = String((await get(API.metadata)).jwks_uri ?? '')
  if (new URL(jwks).origin !== new URL(API.metadata).origin) throw new Error('Bot Framework keys: the key list is on another host')
  return ((await get(jwks)).keys as Obj[]).filter((k) => k.kty === 'RSA' && typeof k.kid === 'string')
    .map((k) => ({ kid: k.kid as string, key: createPublicKey({ key: { kty: 'RSA', n: k.n, e: k.e }, format: 'jwk' }), endorsements: Array.isArray(k.endorsements) ? k.endorsements.map(String) : [] }))
})

/**
 * Is this request from the Bot Connector for this bot? The token first (issuer, audience = the app id, validity,
 * signature), then what ties the body to it: a key endorsed for Teams, and the same service address in both.
 */
async function verifyTeams(c: ChatConnection, authorization: string | undefined, raw: string, tooLarge: boolean, allowPrivate: boolean): Promise<boolean> {
  if (!c.config.appId) return false
  const v = await verifyBearer(authorization, keys, { issuer: BOT_ISSUER, audience: c.config.appId, skewS: SKEW_S, allowPrivate })
  if (!v || !v.key.endorsements?.includes('msteams')) return false
  if (tooLarge) return true // signed for this bot: the answer is "too large", nothing is read
  let a: Obj
  try { a = JSON.parse(raw) } catch { return false }
  const claimed = serviceBase(v.claims.serviceurl ?? v.claims.serviceUrl)
  return a?.channelId === 'msteams' && !!claimed && claimed === serviceBase(a.serviceUrl)
}

// ------------------------------------------------------------------------------------------------ thread and message ids

/** teams:<service address>:<conversation id>[:dm], both base64url. A channel's conversation id names the thread (;messageid=…). */
const encodeThread = (service: string, conversation: string, dm: boolean) => `teams:${b64(service)}:${b64(conversation)}${dm ? ':dm' : ''}`
function decodeThread(id: string): { service: string; conversation: string } {
  const [kind, s, conv] = id.split(':')
  const service = serviceBase(unb64(s ?? '')) // checked again: the address is stored, and the token goes there
  const conversation = unb64(conv ?? '')
  if (kind !== 'teams' || !service || !conversation) throw new SepareError(400, 'bad_request', 'Not a Teams thread id')
  return { service, conversation }
}

// ------------------------------------------------------------------------------------------------ inbound: parse

/** The text without the app's own mention, its HTML escapes undone. */
function plain(a: Obj): string {
  let t = String(a.text ?? '')
  for (const e of Array.isArray(a.entities) ? a.entities as Obj[] : []) if (e?.type === 'mention' && e.mentioned?.id && e.mentioned.id === a.recipient?.id && e.text) t = t.replaceAll(String(e.text), ' ')
  return t.replace(/<at[^>]*>([^<]*)<\/at>/gi, '@$1').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/[ \t\u00a0]+/g, ' ').trim()
}

export function parseTeamsActivity(body: unknown): ChatInbound | null {
  if (!body || typeof body !== 'object') return null
  const a = body as Obj
  const service = serviceBase(a.serviceUrl)
  const conv: Obj = a.conversation ?? {}
  if (!service || typeof conv.id !== 'string' || !conv.id || conv.id.length > 1000) return null
  // Both places that name the tenant must agree; a disagreement matches no connection.
  const tenants = [...new Set([a.channelData?.tenant?.id, conv.tenantId].filter((t) => typeof t === 'string' && t).map((t: string) => t.toLowerCase()))]
  const direct = conv.conversationType === 'personal'
  const base = {
    space: conv.id as string, spaceType: direct ? 'direct' as const : 'shared' as const, threadId: encodeThread(service, conv.id, direct), workspace: tenants.length === 1 ? tenants[0] : '',
    // The Entra object id: stable in the tenant. Without one (an anonymous guest) nobody can be linked.
    senderId: typeof a.from?.aadObjectId === 'string' ? a.from.aadObjectId.toLowerCase() : '', senderName: String(a.from?.name ?? ''),
    external: a.channelData?.channel?.type === 'shared',
  }
  const id = `${createHash('sha256').update(conv.id).digest('base64url')}:${String(a.id ?? '').slice(0, 200)}`
  if (a.type === 'message') return a.id ? { kind: 'message', messageId: id, text: plain(a), isBot: a.from?.role === 'bot' || String(a.from?.id ?? '').startsWith('28:'), ...base } : null
  if (a.type === 'installationUpdate' && a.action === 'add') return { kind: 'added', shape: 'teams', eventId: id, ...base }
  if (a.type === 'invoke' && a.name === 'adaptiveCard/action') {
    const act: Obj = a.value?.action ?? {}
    const { separe, ...data } = (act.data ?? {}) as Obj
    if (typeof separe?.action !== 'string') return null
    const strings = (o: Obj) => Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === 'string')) as Record<string, string>
    return { kind: 'click', action: separe.action, params: strings(separe.params ?? {}), inputs: strings(data), messageId: a.replyToId ? `${base.threadId}|${a.replyToId}` : null, eventId: id, shape: 'teams', ...base }
  }
  return null
}

// ------------------------------------------------------------------------------------------------ outbound: text and cards

/** The assistant's Markdown for Teams, which reads Markdown itself: no HTML, and no images (a client would fetch them). */
export const teamsText = (md: string) => clip(chatEsc(md).replace(/!\[/g, '['), MAX_TEXT)

/** A card as an Adaptive Card. The buttons' data is under `separe`, apart from the values of the inputs. */
export function teamsCard(c: ChatCard): Obj {
  const text = (t: string, o: Obj = {}) => ({ type: 'TextBlock', text: mdEsc(t), wrap: true, ...o })
  return {
    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
    body: [
      text(clip(c.title, 200), { weight: 'Bolder', size: 'Medium' }),
      ...(c.subtitle ? [text(clip(c.subtitle, 200), { isSubtle: true, spacing: 'None' })] : []),
      ...(c.text ? [text(clip(c.text, 4000))] : []),
      ...(c.facts?.length ? [{ type: 'FactSet', facts: c.facts.map((f) => ({ title: mdEsc(f.label), value: mdEsc(clip(f.value, 1500)) })) }] : []),
      ...(c.outcome ? [text(clip(c.outcome, 500), { weight: 'Bolder' })] : []),
      ...(c.input ? [{ type: 'Input.Text', id: c.input.name, label: c.input.label, maxLength: 1000, ...(c.input.hint ? { placeholder: c.input.hint } : {}) }] : []),
    ],
    actions: (c.buttons ?? []).map((b) => ('url' in b ? { type: 'Action.OpenUrl', title: b.label, url: b.url }
      : { type: 'Action.Execute', title: b.label, verb: b.action, data: { separe: { action: b.action, params: b.params } }, ...(b.primary ? { style: 'positive' } : b.danger ? { style: 'destructive' } : {}) })),
  }
}

const activity = (m: ChatOut): Obj => (m.card
  ? { type: 'message', summary: clip(teamsText(m.text ?? m.card.title), 300), attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: teamsCard(m.card) }] }
  : { type: 'message', text: teamsText(m.text ?? ''), textFormat: 'markdown' })

// ------------------------------------------------------------------------------------------------ outbound: the API

const tokens = new Map<string, { token: string; until: number }>()
/** The bot's token from its own tenant (client credentials), cached until shortly before it expires. */
async function accessToken(c: ChatConnection, allowPrivate: boolean): Promise<string> {
  let secret: string | undefined
  try { secret = openSecret(c.secrets.clientSecret?.value, 'clientSecret') } catch { secret = undefined }
  const { appId, tenantId } = c.config
  if (!secret || !appId || !tenantId) throw new SepareError(409, 'chat_connection_incomplete', 'The connection has no readable client secret', { hint: 'Paste the client secret of the bot\'s app registration again (Settings › Notifications › Chat app; was SEPARE_SECRET_KEY changed?)' })
  const key = createHash('sha256').update(`${tenantId}\n${appId}\n${secret}`).digest('hex')
  const hit = tokens.get(key)
  if (hit && hit.until > Date.now() + 60_000) return hit.token
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: appId, client_secret: secret, scope: 'https://api.botframework.com/.default' }).toString()
  const r = await outboundRequest(`${API.login}/${tenantId}/oauth2/v2.0/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, timeoutMs: 10_000, maxBytes: 64 * 1024, allowPrivate })
  let j: Obj = {}
  try { j = JSON.parse(r.body.toString('utf8')) } catch { /* the status says enough */ }
  if (r.status !== 200 || typeof j.access_token !== 'string') throw new SepareError(502, 'chat_platform_error', `Microsoft refused the app's credentials (HTTP ${r.status})`, { details: { status: r.status }, hint: 'Check the app ID, the tenant ID and the client secret (its value, not its id; it may have expired) in the Entra admin center › App registrations' })
  if (tokens.size > 200) tokens.clear()
  tokens.set(key, { token: j.access_token, until: Date.now() + (Number(j.expires_in) || 3600) * 1000 })
  return j.access_token
}

async function connector(c: ChatConnection, method: string, threadId: string, activityId: string | null, m: ChatOut, allowPrivate: boolean): Promise<Obj> {
  const t = decodeThread(threadId)
  // ".." would name another path of the API.
  if ([t.conversation, activityId ?? 'x'].some((x) => /^\.*$/.test(x))) throw new SepareError(400, 'bad_request', 'Not a Teams conversation or message id')
  const url = `${t.service}/v3/conversations/${encodeURIComponent(t.conversation)}/activities${activityId ? `/${encodeURIComponent(activityId)}` : ''}`
  const r = await platformRequest(url, { method, token: await accessToken(c, allowPrivate), body: activity(m), allowPrivate })
  if (r.status >= 200 && r.status < 300) return r.json
  throw new SepareError(502, 'chat_platform_error', `Microsoft Teams answered HTTP ${r.status}`, { details: { status: r.status },
    hint: r.status === 403 || r.status === 404 ? 'Check that the app is still installed for the person, or in the team' : r.status === 401 ? 'Check that the Azure Bot uses this app ID, and that its Teams channel is on' : 'Try again later; the connection shows the last error' })
}

export const teams: ChatAdapter = {
  platform: 'teams',
  fields: ['appId', 'tenantId', 'clientSecret'],
  hints: {
    signature: 'Check the connection\'s app ID, and that the Azure Bot\'s messaging endpoint is this connection\'s events URL',
    setup: 'Add the bot\'s app ID, its tenant ID and a client secret',
  },
  editIntervalMs: 1500,
  linksPerConnection: true,
  relinkOn: ['appId', 'tenantId'],
  queued: true,
  settings(cur, b) {
    const config = { ...cur }
    const changed: string[] = []
    const secrets: Record<string, string | null> = {}
    const id = (field: 'appId' | 'tenantId', what: string) => {
      const v = b[field]
      if (v === undefined) return
      if (v === null || v === '') delete config[field]
      else if (typeof v === 'string' && GUID.test(v.trim())) config[field] = v.trim().toLowerCase()
      else throw invalid(`${field} is the ${what} (a GUID)`, 'Azure portal › the Azure Bot › Configuration: Microsoft App ID and App Tenant ID', field)
      if (config[field] !== cur[field]) changed.push(field)
    }
    id('appId', 'Microsoft App ID of the bot')
    id('tenantId', 'ID of the Entra tenant the bot belongs to')
    if (b.clientSecret !== undefined) {
      if (b.clientSecret !== null && (typeof b.clientSecret !== 'string' || !/^\S{8,300}$/.test(b.clientSecret.trim()) || GUID.test(b.clientSecret.trim()))) throw invalid('clientSecret is the value of a client secret of the bot\'s app registration', 'Entra admin center › App registrations › the app › Certificates & secrets: copy the Value, not the Secret ID', 'clientSecret')
      secrets.clientSecret = b.clientSecret === null ? null : (b.clientSecret as string).trim()
      changed.push('clientSecret')
    }
    return { config, secrets, changed }
  },
  view: (c) => ({ appId: c.config.appId ?? null, tenantId: c.config.tenantId ?? null, clientSecret: secretState(c.secrets, 'clientSecret') }),
  manifest(c, o) {
    if (!c.config.appId) return null
    const site = o.publicUrl.replace(/\/$/, '')
    return {
      $schema: 'https://developer.microsoft.com/en-us/json-schemas/teams/v1.19/MicrosoftTeams.schema.json', manifestVersion: '1.19', version: '1.0.0', id: c.config.appId,
      developer: { name: 'Separe', websiteUrl: site, privacyUrl: site, termsOfUseUrl: site },
      name: { short: appName(c, /teams|microsoft/i, 30), full: appName(c, /teams|microsoft/i, 100) },
      description: { short: 'Ask your Separe project and decide what waits for you', full: 'Ask the AI assistant of your Separe project, with your own access, and decide what waits for you.' },
      icons: { color: 'color.png', outline: 'outline.png' }, accentColor: '#2B3FD8',
      bots: [{ botId: c.config.appId, scopes: ['personal', 'team', 'groupChat'], supportsFiles: false, isNotificationOnly: false }],
    }
  },
  required: (c) => [...(c.config.appId ? [] : ['appId']), ...(c.config.tenantId ? [] : ['tenantId']), ...(c.secrets.clientSecret ? [] : ['clientSecret'])],
  workspaceOf: (c) => c.config.tenantId ?? '',
  verify: (c, req, o) => verifyTeams(c, req.authorization, req.raw, !!req.tooLarge, o.allowPrivate),
  parse: parseTeamsActivity,
  async post(c, threadId, m, o) {
    const r = await connector(c, 'POST', threadId, null, m, o.allowPrivate)
    return `${threadId}|${r.id ?? ''}`
  },
  async edit(c, messageId, m, o) {
    const [threadId, id] = messageId.split('|')
    if (!id) throw new SepareError(400, 'bad_request', 'Not a Teams message id')
    await connector(c, 'PUT', threadId, id, m, o.allowPrivate)
  },
  // The card that replaces the clicked one, or a text shown while the card stays.
  clickAnswer: (_e, m) => (m.card && !m.refused
    ? { statusCode: 200, type: 'application/vnd.microsoft.card.adaptive', value: teamsCard(m.card) }
    : { statusCode: 200, type: 'application/vnd.microsoft.activity.message', value: clip(m.text ?? '', 1000) }),
  async check(c, o) { await accessToken(c, o.allowPrivate) },
  spaceThread(space) {
    if (!/^19:[A-Za-z0-9_-]{1,200}@thread\.(tacv2|skype|v2)$/.test(space)) throw invalid('space is a Teams channel id (19:…@thread.tacv2)', 'In Teams, copy the link to the channel: the id is the part after /channel/, URL-decoded. Add the app to the team first', 'space')
    return encodeThread(API.service, space, false)
  },
  noticeThread(threadId) {
    const t = decodeThread(threadId)
    return encodeThread(t.service, t.conversation.replace(/;messageid=.*$/, ''), true)
  },
}
