// The notifications module: one attempt to send a message through a channel. Webhooks and SMS connectors go out
// through the outbound guard (src/lib/outbound.ts: no private addresses unless the server allows them, no redirects,
// a time budget, a capped answer); email goes through the email pipeline (its transport, suppressions, sandbox, rate
// limit and log). No SDKs: Twilio and Vonage are plain HTTP APIs.
import type { App } from '../server/context.ts'
import { outboundRequest, allowPrivateNetwork } from '../lib/outbound.ts'
import { signBody } from '../webhooks/worker.ts'
import { emailService } from '../email/service.ts'
import { channelNotificationEmail } from '../email/templates.ts'
import { safeOpen } from './channels.ts'
import { shortLinkOf, smsText, webhookPayload } from './render.ts'
import type { Channel, Delivery } from './types.ts'
import { chat } from '../chat/service.ts'
import { SepareError } from '../lib/errors.ts'

/** The outcome of one attempt. `permanent`: retrying cannot help (a 4xx answer, missing credentials, the daily cap). */
export interface Attempt { ok: boolean; status?: number | null; response?: string | null; error?: string | null; permanent?: boolean; skipped?: boolean; units?: number; progress?: { sent: string[] } }

/** Where Twilio and Vonage are reached (tests point both at a local receiver). */
const API = { twilio: 'https://api.twilio.com', vonage: 'https://rest.nexmo.com' }
/** Tests: send the SMS providers' calls to a local receiver. */
export function setSmsApiBase(base: { twilio?: string; vonage?: string } | null) {
  API.twilio = base?.twilio ?? 'https://api.twilio.com'
  API.vonage = base?.vonage ?? 'https://rest.nexmo.com'
}

const TIMEOUT_MS = 10_000
const MAX_RESPONSE = 16 * 1024
/** 4xx answers are permanent, except a timeout (408) and a rate limit (429). */
const permanentStatus = (s: number) => s >= 400 && s < 500 && s !== 408 && s !== 429
const errorText = (e: unknown) => {
  const m = (e as Error)?.message ?? String(e)
  // An error from the HTTP stack may quote the URL; a chat's URL is its key.
  return m.replace(/https?:\/\/\S+/g, (u) => { try { return `${new URL(u).origin}/…` } catch { return '…' } })
}

export interface SendContext {
  app: App
  manageUrl: string
  /** The level's name in the email footer (“Acme website”, “the server”). */
  where: string
  ruleName: string | null
  /** Text messages the channel sent today (the daily cap). */
  smsToday: (channelId: string) => number
  allowPrivate?: boolean
  /** A public image for chat card headers (the Separe mark), null on a server the chat cannot reach. */
  imageUrl?: string | null
}

export async function sendOnce(ctx: SendContext, c: Channel, d: Delivery): Promise<Attempt> {
  const allowPrivate = ctx.allowPrivate ?? allowPrivateNetwork(ctx.app.config.publicUrl)
  if (c.kind === 'webhook') return sendWebhook(c, d, allowPrivate, ctx.imageUrl ?? null)
  if (c.kind === 'email') return sendEmail(ctx, c, d)
  if (c.kind === 'chat') return sendChat(ctx, c, d)
  return sendSms(ctx, c, d, allowPrivate)
}

async function post(url: string, body: string, headers: Record<string, string>, allowPrivate: boolean): Promise<Attempt> {
  try {
    const res = await outboundRequest(url, { method: 'POST', headers: { 'user-agent': 'Separe-Notifications/1', ...headers }, body, timeoutMs: TIMEOUT_MS, maxBytes: MAX_RESPONSE, allowPrivate })
    const text = res.body.toString('utf8').slice(0, 1000)
    const ok = res.status >= 200 && res.status < 300
    return { ok, status: res.status, response: text, ...(ok ? {} : { error: `HTTP ${res.status}`, permanent: permanentStatus(res.status) }) }
  } catch (e) {
    return { ok: false, error: errorText(e) }
  }
}

async function sendWebhook(c: Channel, d: Delivery, allowPrivate: boolean, imageUrl: string | null): Promise<Attempt> {
  let url = safeOpen(c.secrets, 'url')
  if (!url) return { ok: false, error: 'The webhook URL cannot be read (was SEPARE_SECRET_KEY changed?). Paste the URL again', permanent: true }
  const format = c.config.format ?? 'json'
  const threads = format === 'google_chat' && c.config.threads !== false && !!d.message.thread
  const payload = webhookPayload(format, d.message, { id: d.id, test: d.test, channelId: c.id, rule: d.ruleId ? { id: d.ruleId, name: d.ruleName ?? '' } : null, count: d.eventCount, events: d.events, imageUrl, threads })
  // Google Chat replies in the thread of the key, or starts it (https://developers.google.com/workspace/chat/create-messages#start-or-reply-thread).
  if (threads) { const u = new URL(url); u.searchParams.set('messageReplyOption', 'REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD'); url = u.toString() }
  const body = JSON.stringify(payload)
  const headers: Record<string, string> = { 'content-type': format === 'google_chat' ? 'application/json; charset=UTF-8' : 'application/json' }
  if (format === 'json') {
    const secret = safeOpen(c.secrets, 'signingSecret')
    if (!secret) return { ok: false, error: 'The signing secret cannot be read: rotate it (rotateSecret: true)', permanent: true }
    Object.assign(headers, { 'separe-signature': signBody(secret, body), 'separe-delivery-id': d.id, 'separe-channel-id': c.id, 'separe-event': 'notification' })
  }
  return post(url, body, headers, allowPrivate)
}

/**
 * TES-833: post as a connected chat app (the chat module): the Google Chat card of a webhook, sent with the
 * connection's own credential into the channel's space. A missing or switched-off connection is permanent.
 */
async function sendChat(ctx: SendContext, c: Channel, d: Delivery): Promise<Attempt> {
  if (!c.projectId || !c.config.connectionId || !c.config.space) return { ok: false, error: 'The channel has no chat connection or space', permanent: true }
  const threads = c.config.threads !== false && !!d.message.thread
  const payload = webhookPayload('google_chat', d.message, { id: d.id, test: d.test, channelId: c.id, rule: d.ruleId ? { id: d.ruleId, name: d.ruleName ?? '' } : null, count: d.eventCount, events: d.events, imageUrl: ctx.imageUrl ?? null, threads }) as Record<string, unknown>
  const { thread, ...raw } = payload as { thread?: { threadKey?: string } } & Record<string, unknown>
  try {
    const id = await chat(ctx.app).sendToSpace(c.projectId, c.config.connectionId, c.config.space, { raw }, threads ? thread?.threadKey ?? null : null)
    return { ok: true, response: id ? `Posted ${id}` : 'Posted' }
  } catch (e) {
    const se = e instanceof SepareError ? e : null
    return { ok: false, error: errorText(se ? `${se.message}${se.hint ? ` (${se.hint})` : ''}` : e), permanent: !!se && se.status !== 502 }
  }
}

async function sendEmail(ctx: SendContext, c: Channel, d: Delivery): Promise<Attempt> {
  const email = emailService(ctx.app)
  const brand = c.projectId ? email.brand(c.projectId) : undefined
  const failed: string[] = []
  let sent = 0
  for (const to of c.config.addresses ?? []) {
    const msg = channelNotificationEmail({ to, title: d.message.title, text: d.message.text, url: d.message.url, more: d.message.more,
      list: d.message.lines.map((l, i) => ({ label: `${i + 1}`, text: l.text, url: l.url })), subtitle: d.message.subtitle ?? null, facts: d.message.facts ?? [], rule: ctx.ruleName ?? 'Send a test', where: ctx.where, manageUrl: ctx.manageUrl, brand, footer: d.message.footer ?? null })
    try {
      const r = await email.send({ projectId: c.projectId, organizationId: c.projectId ? null : c.organizationId, source: 'channel', ref: { channelId: c.id, deliveryId: d.id, ...(d.ruleId ? { ruleId: d.ruleId } : {}) },
        idempotencyKey: `notification:${d.id}:${to}`, message: msg })
      if (r.status === 'failed') failed.push(`${to}: ${r.error?.message ?? 'failed'}`)
      else sent++
    } catch (e) { failed.push(`${to}: ${errorText(e)}`) }
  }
  if (failed.length) return { ok: false, error: failed.join('; ').slice(0, 500), response: sent ? `${sent} sent` : null }
  return { ok: true, response: `${sent} email${sent === 1 ? '' : 's'} handed to the email pipeline (see the email log)` }
}

/** The start of today in UTC (the daily cap's day). */
export const dayStart = (now = Date.now()) => new Date(Math.floor(now / 864e5) * 864e5).toISOString()

async function sendSms(ctx: SendContext, c: Channel, d: Delivery, allowPrivate: boolean): Promise<Attempt> {
  const text = smsText(d.message, c.config.shortLinks ? shortLinkOf(ctx.app.config.publicUrl, d.id) : null)
  const done = new Set(d.progress?.sent ?? [])
  const cap = c.config.dailyCap ?? 50
  let today = ctx.smsToday(c.id)
  let units = d.units
  let last: Attempt = { ok: true }
  for (const to of c.config.numbers ?? []) {
    if (done.has(to)) continue
    if (today >= cap) return { ok: false, skipped: true, permanent: true, error: `sms_daily_cap: the channel sent its ${cap} text messages for today (UTC); the rest are not sent`, units, progress: { sent: [...done] } }
    last = await smsOne(c, to, text, d, allowPrivate)
    if (!last.ok) return { ...last, units, progress: { sent: [...done] } }
    done.add(to); units++; today++
  }
  return { ...last, ok: true, units, progress: { sent: [...done] }, response: `${done.size} text message${done.size === 1 ? '' : 's'} sent` }
}

async function smsOne(c: Channel, to: string, text: string, d: Delivery, allowPrivate: boolean): Promise<Attempt> {
  const p = c.config.provider
  if (p === 'twilio') {
    const token = safeOpen(c.secrets, 'authToken')
    if (!token) return { ok: false, error: 'The Twilio auth token cannot be read: enter it again', permanent: true }
    const form = new URLSearchParams({ To: to, Body: text, ...(c.config.sender!.startsWith('MG') ? { MessagingServiceSid: c.config.sender! } : { From: c.config.sender! }) })
    return post(`${API.twilio}/2010-04-01/Accounts/${c.config.accountSid}/Messages.json`, form.toString(),
      { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${c.config.accountSid}:${token}`).toString('base64')}` }, allowPrivate)
  }
  if (p === 'vonage') {
    const secret = safeOpen(c.secrets, 'apiSecret')
    if (!secret) return { ok: false, error: 'The Vonage API secret cannot be read: enter it again', permanent: true }
    const form = new URLSearchParams({ api_key: c.config.apiKey!, api_secret: secret, from: c.config.sender!, to: to.slice(1), text })
    const r = await post(`${API.vonage}/sms/json`, form.toString(), { 'content-type': 'application/x-www-form-urlencoded' }, allowPrivate)
    if (!r.ok) return r
    // Vonage answers 200 with a status per message part: "0" is accepted.
    try {
      const parts = (JSON.parse(r.response ?? '{}') as { messages?: { status?: string; 'error-text'?: string }[] }).messages ?? []
      const wrong = parts.find((m) => m.status !== '0')
      if (wrong) return { ok: false, status: r.status, response: r.response, error: `Vonage refused the message: ${wrong['error-text'] ?? `status ${wrong.status}`}`, permanent: wrong.status !== '1' }
    } catch { /* an answer without parts: accepted */ }
    return r
  }
  const url = safeOpen(c.secrets, 'url')
  if (!url) return { ok: false, error: 'The gateway URL cannot be read: paste it again', permanent: true }
  const body = JSON.stringify({ to, from: c.config.sender ?? null, text, id: d.id, test: d.test })
  const token = safeOpen(c.secrets, 'token')
  const secret = safeOpen(c.secrets, 'signingSecret')
  return post(url, body, { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(secret ? { 'separe-signature': signBody(secret, body) } : {}), 'separe-delivery-id': d.id }, allowPrivate)
}
