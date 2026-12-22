// The chat app (TES-833): the Google Chat adapter, without dependencies.
//
// Ported in part from @chat-adapter/gchat 4.49.0 (Chat SDK, https://github.com/vercel/chat):
//   MIT License, Copyright (c) 2026 Vercel, Inc.
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
//   documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
//   rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
//   permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright
//   notice and this permission notice shall be included in all copies or substantial portions of the Software.
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
//   WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS
//   OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
//   OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
// What was taken: the thread id format (gchat:<space>[:<base64url thread>][:dm]), the project-number token rule (a JWT
// self-signed by chat@system.gserviceaccount.com with aud = the Cloud project number, verified against that account's
// own certificates, not Google's OIDC keys), the reply option REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD and the card click
// shapes. What was not: googleapis, google-auth-library and the SDK's environment defaults; node:crypto verifies and
// signs, the outbound guard sends, and every field comes from the connection. The rest of this file is Separe's
// (AGPL-3.0-only). THIRD-PARTY-NOTICES.md lists the port.
//
// Two event shapes arrive: a Chat app's interaction events ({ type: "MESSAGE" | "CARD_CLICKED" | "ADDED_TO_SPACE",
// message, space, user, common }) and a Workspace add-on's ({ chat: { messagePayload | buttonClickedPayload |
// addedToSpacePayload }, commonEventObject }). Both are parsed; a click is answered in the shape it came in.
import { createHash, createPrivateKey, createPublicKey, createSign } from 'node:crypto'
import { outboundRequest } from '../lib/outbound.ts'
import { SepareError } from '../lib/errors.ts'
import { clip } from '../activity/actions.ts'
import { chatEsc, htmlEsc } from '../channels/format.ts'
import { openSecret, secretState } from '../lib/secrets.ts'
import { isObj } from '../lib/json.ts'
import { KeySet, verifyBearer } from './jwt.ts'
import { mrkdwn } from './text.ts'
import { invalidConnection as invalid, type ChatAdapter, type ChatAddedEvent, type ChatCard, type ChatClickEvent, type ChatConnection, type ChatInbound, type ChatOut, type InboundRequest } from './types.ts'

export const GOOGLE_CHAT_ISSUER = 'chat@system.gserviceaccount.com'
const DEFAULT_API = {
  certs: `https://www.googleapis.com/service_accounts/v1/metadata/x509/${GOOGLE_CHAT_ISSUER}`,
  token: 'https://oauth2.googleapis.com/token',
  chat: 'https://chat.googleapis.com',
}
/** Where Google is reached; tests point all three at a local receiver. */
const API = { ...DEFAULT_API }
export function setGoogleApiBase(base: Partial<typeof API> | null) {
  Object.assign(API, DEFAULT_API, base ?? {})
  certs.clear()
  tokens.clear()
}

/** Google Chat allows 4096 characters in a message's text; cards have their own limits. */
export const MAX_TEXT = 4000

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url')
const unb64 = (s: string) => Buffer.from(s, 'base64url')
type Obj = Record<string, any>

// ------------------------------------------------------------------------------------------------ inbound: verify

/** Google Chat's signing certificates by key id, kept an hour. */
const certs = new KeySet(3600_000, async (allowPrivate) => {
  const r = await outboundRequest(API.certs, { timeoutMs: 5000, maxBytes: 64 * 1024, allowPrivate })
  if (r.status !== 200) throw new Error(`Google Chat certificates: HTTP ${r.status}`)
  return Object.entries(JSON.parse(r.body.toString('utf8')) as Record<string, string>).map(([kid, pem]) => ({ kid, key: createPublicKey(pem) }))
})

/**
 * Is this request from Google Chat for this app? "Project number" audience: the Authorization bearer is a JWT signed by
 * Google Chat's service account (RS256, its published certificates), issued by chat@system.gserviceaccount.com for the
 * app's Cloud project number, not expired. Fails closed: no audience configured, no token, an unknown key, a bad claim.
 */
export async function verifyGoogleChat(authorization: string | undefined, projectNumber: string | undefined, o: { allowPrivate: boolean; now?: number }): Promise<boolean> {
  if (!projectNumber) return false
  return !!(await verifyBearer(authorization, certs, { issuer: GOOGLE_CHAT_ISSUER, audience: projectNumber, skewS: 30, ...o }))
}

// ------------------------------------------------------------------------------------------------ inbound: parse

export function encodeThreadId(space: string, thread: string | null, dm: boolean): string {
  return `gchat:${space}${thread ? `:${b64url(thread)}` : ''}${dm ? ':dm' : ''}`
}
export function decodeThreadId(id: string): { space: string; thread: string | null; dm: boolean } {
  const dm = id.endsWith(':dm')
  const parts = (dm ? id.slice(0, -3) : id).split(':')
  if (parts[0] !== 'gchat' || !parts[1] || !/^spaces\/[A-Za-z0-9_-]+$/.test(parts[1])) throw new SepareError(400, 'bad_request', `Not a Google Chat thread id: ${id}`, { hint: 'A Google Chat space is spaces/<id>' })
  const thread = parts[2] ? unb64(parts[2]).toString('utf8') : null
  if (thread !== null && !thread.startsWith(`${parts[1]}/threads/`)) throw new SepareError(400, 'bad_request', 'The thread is not in the space')
  return { space: parts[1], thread, dm }
}

const isDirect = (space: Obj | undefined) => space?.type === 'DM' || space?.spaceType === 'DIRECT_MESSAGE' || space?.singleUserBotDm === true
/** A card input's value (classic common.formInputs or the add-on's commonEventObject.formInputs). */
const inputValue = (v: Obj | undefined): string => String(v?.stringInputs?.value?.[0] ?? '')

/**
 * The event of a verified body, or null for the events the module ignores (removed from a space, a dialog, …).
 * The sender is the platform's stable id (users/…), never a display name.
 */
export function parseGoogleChatEvent(body: Obj): ChatInbound | null {
  if (!body || typeof body !== 'object') return null
  const addon = body.chat && typeof body.chat === 'object' ? body.chat as Obj : null
  // A message.
  const m: Obj | undefined = addon?.messagePayload?.message ?? (body.type === 'MESSAGE' ? body.message : undefined)
  if (m) {
    const space: Obj | undefined = addon?.messagePayload?.space ?? body.space ?? m.space
    if (!space?.name || !m.name) return null
    const dm = isDirect(space)
    const thread = dm ? null : m.thread?.name ?? null
    const sender: Obj = m.sender ?? addon?.user ?? body.user ?? {}
    return {
      kind: 'message', messageId: String(m.name), threadId: encodeThreadId(String(space.name), thread, dm), space: String(space.name), spaceType: dm ? 'direct' : 'shared',
      senderId: String(sender.name ?? ''), senderName: String(sender.displayName ?? ''), isBot: sender.type === 'BOT', workspace: '',
      // argumentText is the text without the app's @mention.
      text: String(m.argumentText ?? m.text ?? '').trim(),
    }
  }
  // A click on one of the app's cards.
  const clicked: Obj | undefined = addon?.buttonClickedPayload ?? (body.type === 'CARD_CLICKED' ? body : undefined)
  if (clicked) {
    const space: Obj | undefined = clicked.space ?? body.space
    const msg: Obj | undefined = clicked.message ?? body.message
    const user: Obj = clicked.user ?? addon?.user ?? body.user ?? {}
    if (!space?.name) return null
    const common: Obj = body.commonEventObject ?? body.common ?? {}
    const params: Record<string, string> = {}
    if (common.parameters && typeof common.parameters === 'object') for (const [k, v] of Object.entries(common.parameters as Obj)) params[k] = String(v)
    for (const p of (body.action?.parameters ?? []) as Obj[]) if (p?.key) params[String(p.key)] = String(p.value ?? '')
    const inputs: Record<string, string> = {}
    for (const [k, v] of Object.entries((common.formInputs ?? {}) as Obj)) inputs[k] = inputValue(v as Obj)
    const dm = isDirect(space)
    return {
      kind: 'click', action: params.separeAction ?? String(body.action?.actionMethodName ?? common.invokedFunction ?? ''), params, inputs,
      messageId: msg?.name ? String(msg.name) : null, threadId: encodeThreadId(String(space.name), dm ? null : msg?.thread?.name ?? null, dm), space: String(space.name), spaceType: dm ? 'direct' : 'shared',
      senderId: String(user.name ?? ''), senderName: String(user.displayName ?? ''), workspace: '', shape: addon ? 'addon' : 'app',
    }
  }
  // Added to a space or a direct message.
  const added: Obj | undefined = addon?.addedToSpacePayload ?? (body.type === 'ADDED_TO_SPACE' ? body : undefined)
  if (added) {
    const space: Obj | undefined = added.space ?? body.space
    const user: Obj = addon?.user ?? body.user ?? {}
    if (!space?.name) return null
    const dm = isDirect(space)
    return { kind: 'added', space: String(space.name), spaceType: dm ? 'direct' : 'shared', threadId: encodeThreadId(String(space.name), null, dm), senderId: String(user.name ?? ''), senderName: String(user.displayName ?? ''), workspace: '', shape: addon ? 'addon' : 'app' }
  }
  return null
}

// ------------------------------------------------------------------------------------------------ outbound: text and cards

/**
 * The assistant's Markdown as Google Chat text: angle brackets become look-alikes (no <users/all> pings, no forged links),
 * **bold** becomes *bold*, headings become bold lines and [text](https://…) becomes Google Chat's <url|text> link.
 */
export const chatText = (md: string): string => mrkdwn(md, chatEsc)

/** A card as Google Chat cardsV2 (user text is escaped; Google Chat card text is a small HTML subset). */
export function googleCard(c: ChatCard, cardId = 'separe'): Obj {
  const widgets: Obj[] = [
    ...(c.text ? [{ textParagraph: { text: htmlEsc(clip(c.text, 4000)) } }] : []),
    ...(c.facts ?? []).map((f) => ({ decoratedText: { topLabel: htmlEsc(f.label), text: htmlEsc(clip(f.value, 1500)), wrapText: true } })),
    ...(c.outcome ? [{ textParagraph: { text: `<b>${htmlEsc(clip(c.outcome, 500))}</b>` } }] : []),
    ...(c.input ? [{ textInput: { name: c.input.name, label: c.input.label, type: 'SINGLE_LINE', ...(c.input.hint ? { hintText: c.input.hint } : {}) } }] : []),
  ]
  const buttons = (c.buttons ?? []).map((b) => 'url' in b
    ? { text: b.label, onClick: { openLink: { url: b.url } } }
    : { text: b.label, onClick: { action: { function: b.action, parameters: Object.entries({ ...b.params, separeAction: b.action }).map(([key, value]) => ({ key, value })) } },
      ...(b.primary ? { type: 'FILLED' } : b.danger ? { type: 'OUTLINED' } : {}) })
  if (buttons.length) widgets.push({ buttonList: { buttons } })
  return { cardId, card: { header: { title: clip(c.title, 200), ...(c.subtitle ? { subtitle: clip(c.subtitle, 200) } : {}) }, ...(widgets.length ? { sections: [{ widgets }] } : {}) } }
}

/** The message body of a ChatOut. */
export function googleMessage(m: ChatOut): Obj {
  if (m.raw) return m.raw
  return {
    ...(m.text ? { text: clip(chatText(m.text), MAX_TEXT) } : {}),
    ...(m.card ? { cardsV2: [googleCard(m.card)], ...(m.text ? {} : { fallbackText: clip(m.card.title, 200) }) } : {}),
  }
}

// ------------------------------------------------------------------------------------------------ outbound: the API

interface Credentials { clientEmail: string; privateKey: string }
function credentials(c: ChatConnection): Credentials {
  let privateKey: string | undefined
  try { privateKey = openSecret(c.secrets.privateKey?.value, 'privateKey') } catch { privateKey = undefined }
  if (!privateKey || !c.config.clientEmail) {
    throw new SepareError(409, 'chat_connection_incomplete', 'The connection has no readable service account key', { hint: 'Paste the service account key of the Chat app again (Settings › Notifications › Chat app; was SEPARE_SECRET_KEY changed?)' })
  }
  return { clientEmail: c.config.clientEmail, privateKey }
}

const tokens = new Map<string, { token: string; until: number }>()
/** An access token of the app's service account (the JWT bearer grant, RFC 7523), cached until shortly before it expires. */
async function accessToken(cr: Credentials, allowPrivate: boolean): Promise<string> {
  const key = createHash('sha256').update(`${cr.clientEmail}\n${cr.privateKey}`).digest('hex')
  const hit = tokens.get(key)
  if (hit && hit.until > Date.now() + 60_000) return hit.token
  const now = Math.floor(Date.now() / 1000)
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = b64url(JSON.stringify({ iss: cr.clientEmail, scope: 'https://www.googleapis.com/auth/chat.bot', aud: API.token, iat: now, exp: now + 3600 }))
  let sig: string
  try { sig = createSign('RSA-SHA256').update(`${head}.${claims}`).sign(cr.privateKey).toString('base64url') } catch {
    throw new SepareError(422, 'invalid_chat_connection', 'The service account key is not a valid private key', { hint: 'Paste the whole JSON key file of the service account (IAM › Service accounts › Keys › Add key › JSON)' })
  }
  const body = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claims}.${sig}` }).toString()
  const r = await outboundRequest(API.token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, timeoutMs: 10_000, maxBytes: 64 * 1024, allowPrivate })
  if (r.status !== 200) throw new SepareError(502, 'chat_platform_error', `Google refused the app's credentials (HTTP ${r.status})`, { details: { status: r.status }, hint: 'Check the service account key of the connection, and that the Google Chat API is enabled in its Cloud project' })
  const j = JSON.parse(r.body.toString('utf8')) as { access_token: string; expires_in?: number }
  if (tokens.size > 200) tokens.clear()
  tokens.set(key, { token: j.access_token, until: Date.now() + (j.expires_in ?? 3600) * 1000 })
  return j.access_token
}

async function chatApi(c: ChatConnection, method: string, path: string, body: unknown, allowPrivate: boolean): Promise<Obj> {
  const token = await accessToken(credentials(c), allowPrivate)
  const r = await outboundRequest(`${API.chat}/v1/${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=UTF-8' }, body: JSON.stringify(body), timeoutMs: 10_000, maxBytes: 256 * 1024, allowPrivate })
  if (r.status < 200 || r.status >= 300) {
    throw new SepareError(502, 'chat_platform_error', `Google Chat answered HTTP ${r.status}`, { details: { status: r.status },
      hint: r.status === 404 || r.status === 403 ? 'Check that the app is still a member of the space (add it to the space, or send it a direct message)' : 'Try again later; the connection shows the last error' })
  }
  try { return JSON.parse(r.body.toString('utf8') || '{}') as Obj } catch { return {} }
}

const SPACE = /^spaces\/[A-Za-z0-9_-]+$/

export const googleChat: ChatAdapter = {
  platform: 'google_chat',
  fields: ['projectNumber', 'serviceAccountKey'],
  hints: {
    signature: 'Check the connection\'s Cloud project number, and that the Chat app\'s authentication audience is "Project number"',
    setup: 'Add the Cloud project number and the service account key',
  },
  editIntervalMs: 1000, // about one write a second per space
  linksPerConnection: false,
  relinkOn: [],
  settings(cur, b) {
    const config = { ...cur }
    const changed: string[] = []
    let secrets: Record<string, string | null> = {}
    if (b.projectNumber !== undefined) {
      if (b.projectNumber === null || b.projectNumber === '') delete config.projectNumber
      else if (typeof b.projectNumber === 'string' && /^\d{6,20}$/.test(b.projectNumber.trim())) config.projectNumber = b.projectNumber.trim()
      else throw invalid('projectNumber is the Google Cloud project number (digits)', 'Google Cloud console › the Chat app\'s project › Dashboard: Project number', 'projectNumber')
      if (cur.projectNumber !== config.projectNumber) changed.push('projectNumber')
    }
    if (b.serviceAccountKey !== undefined) {
      changed.push('serviceAccountKey')
      if (b.serviceAccountKey === null) { secrets = { privateKey: null }; delete config.clientEmail }
      else {
        let key: unknown = b.serviceAccountKey
        if (typeof key === 'string') { try { key = JSON.parse(key) } catch { key = null } }
        const k = isObj(key) ? key as { client_email?: unknown; private_key?: unknown } : {}
        const readable = (pem: string) => { try { createPrivateKey(pem); return true } catch { return false } }
        if (typeof k.client_email !== 'string' || !/^[^@\s]+@[^@\s]+$/.test(k.client_email) || typeof k.private_key !== 'string' || !k.private_key.includes('PRIVATE KEY') || !readable(k.private_key)) {
          throw invalid('serviceAccountKey is the JSON key file of the Chat app\'s service account', 'Google Cloud console › IAM › Service accounts › the account › Keys › Add key › JSON; paste the whole file', 'serviceAccountKey')
        }
        config.clientEmail = k.client_email
        secrets = { privateKey: k.private_key }
      }
    }
    return { config, secrets, changed }
  },
  view: (c) => ({ projectNumber: c.config.projectNumber ?? null, clientEmail: c.config.clientEmail ?? null, serviceAccountKey: secretState(c.secrets, 'privateKey') }),
  required(c) {
    return [...(c.config.projectNumber ? [] : ['projectNumber']), ...(c.config.clientEmail && c.secrets.privateKey ? [] : ['serviceAccountKey'])]
  },
  verify(c, req: InboundRequest, o) { return verifyGoogleChat(req.authorization, c.config.projectNumber, o) },
  parse: (body) => parseGoogleChatEvent(body as Obj),
  async post(c, threadId, m, o) {
    const t = decodeThreadId(threadId)
    // A reply in the thread (or a new one when it is gone); a thread key groups a notification channel's messages.
    const reply = t.thread || o.threadKey
    const q = reply ? '?messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD' : ''
    const thread = t.thread ? { thread: { name: t.thread } } : o.threadKey ? { thread: { threadKey: o.threadKey } } : {}
    const r = await chatApi(c, 'POST', `${t.space}/messages${q}`, { ...googleMessage(m), ...thread }, o.allowPrivate)
    return String(r.name ?? '')
  },
  async edit(c, messageId, m, o) {
    if (!/^spaces\/[A-Za-z0-9_-]+\/messages\/[A-Za-z0-9_.-]+$/.test(messageId)) throw new SepareError(400, 'bad_request', 'Not a Google Chat message name')
    const body = googleMessage(m)
    const mask = [...(m.text !== undefined ? ['text'] : []), ...(m.card ? ['cardsV2'] : [])].join(',') || 'text'
    await chatApi(c, 'PATCH', `${messageId}?updateMask=${mask}`, body, o.allowPrivate)
  },
  clickAnswer(e: ChatClickEvent, m: ChatOut) {
    const message = googleMessage(m)
    if (e.shape === 'addon') return { hostAppDataAction: { chatDataAction: { updateMessageAction: { message } } } }
    return { actionResponse: { type: 'UPDATE_MESSAGE' }, ...message }
  },
  addedAnswer(e: ChatAddedEvent, text: string) {
    if (!text) return {}
    // A Chat app answers with the message itself; a Workspace add-on with a create action.
    return e.shape === 'addon' ? { hostAppDataAction: { chatDataAction: { createMessageAction: { message: { text } } } } } : { text }
  },
  async check(c, o) { await accessToken(credentials(c), o.allowPrivate) },
  spaceThread(space: string) {
    if (!SPACE.test(space)) throw new SepareError(422, 'invalid_notification_channel', 'space is a Google Chat space name: spaces/<id>', { hint: 'In Google Chat, open the space; its URL ends with /room/<id> or /space/<id>: the space is spaces/<id>. Add the app to the space first' })
    return encodeThreadId(space, null, false)
  },
}
