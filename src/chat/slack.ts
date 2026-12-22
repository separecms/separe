// The chat app (TES-833): the Slack adapter, without dependencies. Written against Slack's documentation:
//   - signatures: https://docs.slack.dev/authentication/verifying-requests-from-slack
//   - events: https://docs.slack.dev/apis/events-api (app_mention, message.im; url_verification; retries)
//   - buttons: https://docs.slack.dev/reference/interaction-payloads/block_actions-payload
//   - sending: chat.postMessage, chat.update, auth.test
//
// Events (JSON) and button clicks (a form field `payload`) come to the same URL, both signed with the app's signing
// secret. Slack wants an answer within three seconds, so clicks are queued and the card is edited when they are decided.
// The response_url of a click is never used: the card is edited by its channel and timestamp, on slack.com only.
import { createHmac } from 'node:crypto'
import { SepareError } from '../lib/errors.ts'
import { openSecret, secretState } from '../lib/secrets.ts'
import { safeEqual } from '../auth/crypto.ts'
import { clip } from '../activity/actions.ts'
import { htmlEsc } from '../channels/format.ts'
import { platformRequest } from './platform-api.ts'
import { mrkdwn } from './text.ts'
import { appName, invalidConnection as invalid, type ChatAdapter, type ChatCard, type ChatConnection, type ChatHandshake, type ChatInbound, type ChatOut } from './types.ts'

const DEFAULT_API = 'https://slack.com/api'
/** Where Slack is reached; tests point it at a local receiver. */
let api = DEFAULT_API
export function setSlackApiBase(base: string | null) { api = base ?? DEFAULT_API }

/** A request older (or newer) than this is refused: Slack's own replay window. */
export const SLACK_WINDOW_S = 5 * 60
/** chat.update refuses a text over 4,000 characters. */
const MAX_TEXT = 3900
type Obj = Record<string, any>

// ------------------------------------------------------------------------------------------------ inbound: verify

/** Slack's signature: v0=HMAC-SHA256(signing secret, "v0:<timestamp>:<raw body>"), at most five minutes old. */
export function verifySlack(secret: string | undefined, headers: Record<string, string | undefined>, raw: string, now = Date.now()): boolean {
  const ts = headers['x-slack-request-timestamp'], sig = headers['x-slack-signature']
  if (!secret || !ts || !sig || !/^\d{1,12}$/.test(ts)) return false
  if (Math.abs(now / 1000 - Number(ts)) > SLACK_WINDOW_S) return false
  return safeEqual(sig, `v0=${createHmac('sha256', secret).update(`v0:${ts}:${raw}`).digest('hex')}`)
}

// ------------------------------------------------------------------------------------------------ thread and message ids

const CHANNEL = /^[CDG][A-Z0-9]{2,30}$/
const TS = /^\d{1,12}\.\d{1,8}$/
/** slack:<channel>[:<thread ts>][:dm] */
const encodeThread = (channel: string, thread: string | null, dm: boolean) => `slack:${channel}${thread ? `:${thread}` : ''}${dm ? ':dm' : ''}`
function decodeThread(id: string): { channel: string; thread: string | null } {
  const [kind, channel, thread] = id.replace(/:dm$/, '').split(':')
  if (kind !== 'slack' || !CHANNEL.test(channel ?? '') || (thread !== undefined && !TS.test(thread))) throw new SepareError(400, 'bad_request', 'Not a Slack thread id')
  return { channel, thread: thread ?? null }
}

// ------------------------------------------------------------------------------------------------ inbound: parse

/** Slack's message text as plain text: links and mentions unwrapped, its three escapes undone, the app's own mention out. */
export function slackPlain(text: string, botUserId?: string): string {
  return text
    .replace(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g, (_m, id: string) => (id === botUserId ? ' ' : `@${id}`))
    .replace(/<((?:https?|mailto):[^>|]+)(?:\|([^>]*))?>/g, (_m, url: string, label?: string) => (label && label !== url ? `${label} (${url})` : url))
    .replace(/<[#!]([^>|]+)(?:\|([^>]*))?>/g, (_m, id: string, label?: string) => label || id)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ').trim()
}

/** A person of another organization in a Slack Connect channel: their messages are ignored. */
const foreign = (team: string, ...teams: unknown[]) => teams.some((t) => typeof t === 'string' && t && t !== team)

export function parseSlackEvent(body: unknown, c: ChatConnection): ChatInbound | ChatHandshake | null {
  if (!body || typeof body !== 'object') return null
  const b = body as Obj
  if (b.type === 'url_verification') return typeof b.challenge === 'string' ? { kind: 'handshake', answer: { challenge: b.challenge } } : null
  const team = c.config.teamId ?? ''
  if (b.type === 'event_callback') {
    const e: Obj = b.event ?? {}
    const direct = e.type === 'message' && e.channel_type === 'im'
    if (!direct && e.type !== 'app_mention') return null
    // Edits, deletions and the app's own messages carry a subtype or a bot_id; a message with a file is still a message.
    if ((e.subtype && e.subtype !== 'file_share') || !CHANNEL.test(e.channel ?? '') || !TS.test(e.ts ?? '')) return null
    // The workspace itself is checked by the service (another one is refused); this is about the sender.
    if (b.team_id === team && foreign(team, e.team, e.user_team, e.source_team)) return null
    const thread = TS.test(e.thread_ts ?? '') ? String(e.thread_ts) : direct ? null : String(e.ts)
    return {
      kind: 'message', messageId: `${e.channel}:${e.ts}`, threadId: encodeThread(e.channel, thread, direct), space: e.channel, spaceType: direct ? 'direct' : 'shared', external: b.is_ext_shared_channel === true,
      senderId: String(e.user ?? ''), senderName: '', isBot: !!e.bot_id || e.user === c.config.botUserId, workspace: String(b.team_id ?? ''), text: slackPlain(String(e.text ?? ''), c.config.botUserId),
    }
  }
  if (b.type === 'block_actions') {
    const a: Obj | undefined = Array.isArray(b.actions) ? b.actions[0] : undefined
    const channel = b.channel?.id ?? b.container?.channel_id
    const ts = b.message?.ts ?? b.container?.message_ts
    let value: Obj
    // A link button reports its click too: it has no value, and nothing to do.
    try { value = JSON.parse(a?.value ?? '') } catch { return null }
    if (!CHANNEL.test(channel ?? '') || !TS.test(ts ?? '') || typeof value?.action !== 'string' || (b.team?.id === team && foreign(team, b.user?.team_id))) return null
    const direct = channel.startsWith('D')
    const inputs: Record<string, string> = {}
    for (const block of Object.values((b.state?.values ?? {}) as Obj)) for (const [k, v] of Object.entries(block as Obj)) if (typeof (v as Obj)?.value === 'string') inputs[k] = (v as Obj).value
    const params = Object.fromEntries(Object.entries((value.params ?? {}) as Obj).map(([k, v]) => [k, String(v)]))
    return {
      kind: 'click', action: value.action, params, inputs, messageId: `${channel}:${ts}`, eventId: `${channel}:${ts}:${a?.action_id}:${a?.action_ts}`, shape: 'slack',
      threadId: encodeThread(channel, TS.test(b.message?.thread_ts ?? '') ? b.message.thread_ts : direct ? null : ts, direct), space: channel, spaceType: direct ? 'direct' : 'shared',
      senderId: String(b.user?.id ?? ''), senderName: String(b.user?.username ?? ''), workspace: String(b.team?.id ?? ''),
    }
  }
  return null
}

// ------------------------------------------------------------------------------------------------ outbound: text and cards

/** Converted text within Slack's limit, never cut inside an escape (&amp;) or a link. */
const fit = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).replace(/(&[a-z]{0,4}|<[^>]*)$/, '').trimEnd()}…`)
export const slackText = (md: string) => fit(mrkdwn(md, htmlEsc), MAX_TEXT)
const section = (text: string) => ({ type: 'section', text: { type: 'mrkdwn', text: fit(text, 2900) } })

/** A card as Block Kit. */
export function slackBlocks(c: ChatCard): Obj[] {
  const facts = (c.facts ?? []).map((f) => ({ type: 'mrkdwn', text: fit(`*${htmlEsc(f.label)}*\n${htmlEsc(f.value)}`, 1900) }))
  const buttons = (c.buttons ?? []).flatMap((b, i): Obj[] => {
    const text = { type: 'plain_text', text: clip(b.label, 75) }
    if ('url' in b) return b.url.length <= 3000 ? [{ type: 'button', action_id: `open:${i}`, text, url: b.url }] : []
    const value = JSON.stringify({ action: b.action, params: b.params })
    return value.length <= 2000 ? [{ type: 'button', action_id: `${b.action}:${i}`, text, value, ...(b.primary ? { style: 'primary' } : b.danger ? { style: 'danger' } : {}) }] : []
  })
  return [
    { type: 'header', text: { type: 'plain_text', text: clip(c.title, 150) } },
    ...(c.subtitle ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: fit(htmlEsc(c.subtitle), 1900) }] }] : []),
    ...(c.text ? [section(htmlEsc(c.text))] : []),
    ...(facts.length ? [{ type: 'section', fields: facts.slice(0, 10) }] : []),
    ...(facts.length > 10 ? [{ type: 'section', fields: facts.slice(10, 20) }] : []),
    ...(c.outcome ? [section(`*${htmlEsc(c.outcome)}*`)] : []),
    ...(c.input ? [{ type: 'input', optional: true, label: { type: 'plain_text', text: clip(c.input.label, 150) }, ...(c.input.hint ? { hint: { type: 'plain_text', text: clip(c.input.hint, 150) } } : {}),
      element: { type: 'plain_text_input', action_id: c.input.name, max_length: 1000 } }] : []),
    ...(buttons.length ? [{ type: 'actions', elements: buttons }] : []),
  ]
}

const message = (m: ChatOut): Obj => ({ text: m.text ? slackText(m.text) : m.card ? fit(htmlEsc(m.card.title), 300) : '', blocks: m.card ? slackBlocks(m.card) : [] })

// ------------------------------------------------------------------------------------------------ outbound: the API

const HINTS: Record<string, string> = {
  not_in_channel: 'Invite the app to the channel first: /invite @<app>',
  channel_not_found: 'Check the channel id, and invite the app to a private channel first',
  missing_scope: 'Add the scopes of the app manifest in Slack (OAuth & Permissions), reinstall the app and save its new bot token',
}
const REVOKED = ['invalid_auth', 'account_inactive', 'token_revoked', 'token_expired', 'not_authed']

async function slackApi(token: string | undefined, method: string, body: Obj, allowPrivate: boolean): Promise<Obj> {
  if (!token) throw new SepareError(409, 'chat_connection_incomplete', 'The connection has no readable bot token', { hint: 'Paste the bot token of the Slack app again (Settings › Notifications › Chat app; was SEPARE_SECRET_KEY changed?)' })
  const r = await platformRequest(`${api}/${method}`, { token, body, allowPrivate })
  if (r.status === 200 && r.json.ok === true) return r.json
  const error = typeof r.json.error === 'string' && /^[a-z0-9_]{1,60}$/.test(r.json.error) ? r.json.error : null
  throw new SepareError(502, 'chat_platform_error', error ? `Slack refused the request: ${error}` : `Slack answered HTTP ${r.status}`, { details: { status: r.status, ...(error ? { error } : {}) },
    hint: error && REVOKED.includes(error) ? 'Copy the Bot User OAuth Token again (the Slack app › OAuth & Permissions) and save it' : HINTS[error ?? ''] ?? 'Try again later; the connection shows the last error' })
}
const secretOf = (c: ChatConnection, key: string): string | undefined => { try { return openSecret(c.secrets[key]?.value, key) } catch { return undefined } }

export const slack: ChatAdapter = {
  platform: 'slack',
  fields: ['signingSecret', 'botToken'],
  hints: {
    signature: 'Check the connection\'s signing secret (the Slack app › Basic Information), and that the server\'s clock is right',
    setup: 'Add the app\'s signing secret and its bot token',
  },
  editIntervalMs: 1500, // chat.update: 50 a minute
  linksPerConnection: true,
  relinkOn: ['signingSecret', 'teamId'],
  queued: true,
  settings(cur, b) {
    const config = { ...cur }
    const secrets: Record<string, string | null> = {}
    const read = (field: string, ok: RegExp, message: string, hint: string) => {
      const v = b[field]
      if (v === undefined) return
      if (v !== null && (typeof v !== 'string' || !ok.test(v.trim()))) throw invalid(message, hint, field)
      secrets[field] = v === null ? null : (v as string).trim()
    }
    read('signingSecret', /^[A-Za-z0-9]{16,128}$/, 'signingSecret is the signing secret of the Slack app', 'api.slack.com/apps › the app › Basic Information › Signing Secret: Show')
    read('botToken', /^xoxb-[A-Za-z0-9-]{10,400}$/, 'botToken is the bot token of the Slack app (xoxb-…)', 'api.slack.com/apps › the app › OAuth & Permissions › Bot User OAuth Token, after Install to Workspace')
    if (secrets.botToken !== undefined) { delete config.teamId; delete config.teamName; delete config.botUserId }
    return { config, secrets, changed: Object.keys(secrets) }
  },
  // The workspace is the token's own, asked from Slack: nobody types it, and events of another one are refused.
  async identify(config, secrets, o) {
    if (!secrets.botToken) return config
    const r = await slackApi(secrets.botToken, 'auth.test', {}, o.allowPrivate)
    if (typeof r.team_id !== 'string' || typeof r.user_id !== 'string') throw invalid('The bot token belongs to no workspace', 'Install the app to one workspace and copy its Bot User OAuth Token', 'botToken')
    return { ...config, teamId: r.team_id, teamName: String(r.team ?? '').slice(0, 200), botUserId: r.user_id }
  },
  view: (c) => ({ teamId: c.config.teamId ?? null, teamName: c.config.teamName ?? null, signingSecret: secretState(c.secrets, 'signingSecret'), botToken: secretState(c.secrets, 'botToken') }),
  manifest: (c, o) => ({
    display_information: { name: appName(c, /slack/i, 35), description: 'Ask your Separe project and decide what waits for you' },
    features: {
      app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
      bot_user: { display_name: appName(c, /slack/i, 80), always_online: true },
    },
    oauth_config: { scopes: { bot: ['app_mentions:read', 'chat:write', 'im:history'] } },
    settings: {
      event_subscriptions: { request_url: o.eventsUrl, bot_events: ['app_mention', 'message.im'] },
      interactivity: { is_enabled: true, request_url: o.eventsUrl },
      org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false,
    },
  }),
  required: (c) => ['signingSecret', 'botToken'].filter((k) => !c.secrets[k]),
  workspaceOf: (c) => c.config.teamId ?? '',
  async verify(c, req) { return !req.tooLarge && verifySlack(secretOf(c, 'signingSecret'), req.headers ?? {}, req.raw) },
  // An event is JSON; a click is a form with the JSON in `payload`.
  body: (raw) => (raw.startsWith('{') ? JSON.parse(raw) : JSON.parse(new URLSearchParams(raw).get('payload') ?? '')),
  parse: parseSlackEvent,
  async post(c, threadId, m, o) {
    const t = decodeThread(threadId)
    // No link previews: Slack would fetch every address in an answer.
    const r = await slackApi(secretOf(c, 'botToken'), 'chat.postMessage', { channel: t.channel, ...(t.thread ? { thread_ts: t.thread } : {}), ...message(m), unfurl_links: false, unfurl_media: false }, o.allowPrivate)
    return `${t.channel}:${r.ts ?? ''}`
  },
  async edit(c, messageId, m, o) {
    const [channel, ts] = messageId.split(':')
    if (!CHANNEL.test(channel) || !TS.test(ts ?? '')) throw new SepareError(400, 'bad_request', 'Not a Slack message id')
    await slackApi(secretOf(c, 'botToken'), 'chat.update', { channel, ts, ...message(m) }, o.allowPrivate)
  },
  async check(c, o) {
    const r = await slackApi(secretOf(c, 'botToken'), 'auth.test', {}, o.allowPrivate)
    if (r.team_id !== c.config.teamId) throw new SepareError(502, 'chat_platform_error', 'The bot token belongs to another workspace now', { hint: 'Save the bot token again' })
  },
  spaceThread(space) {
    if (!/^[CG][A-Z0-9]{2,30}$/.test(space)) throw invalid('space is a Slack channel id (C…)', 'In Slack, open the channel\'s details: the id is at the bottom of About. Invite the app to the channel first', 'space')
    return encodeThread(space, null, false)
  },
  noticeThread: (threadId) => encodeThread(decodeThread(threadId).channel, null, true),
}
