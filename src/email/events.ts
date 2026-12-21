// WS-N: delivery events from providers (POST /p/:pid/v1/email/events/:provider). Each provider authenticates its own
// way; every event carries a dedupe key, so a replayed request changes nothing (internal/email.md §2.5).
//
//   resend    Svix: svix-id / svix-timestamp / svix-signature, HMAC-SHA256 with the whsec_ secret, ±5 min
//   mailgun   signature { timestamp, token, signature }: HMAC-SHA256(signing key, timestamp + token), ±5 min
//   sendgrid  ECDSA P-256 over timestamp + body (X-Twilio-Email-Event-Webhook-Signature / -Timestamp), ±5 min
//   ses       SNS message signature (certificate from sns.<region>.amazonaws.com) and the events token
//   postmark  the events token (basic auth password or ?token=); Postmark does not sign webhooks
//   brevo     the events token (basic auth password or ?token=); Brevo does not sign webhooks
import { createHmac, createPublicKey, verify as cryptoVerify } from 'node:crypto'
import { safeEqual } from '../auth/crypto.ts'
import { SepareError } from '../lib/errors.ts'
import { verifyStandardWebhook, whsecKey } from '../lib/standard-webhooks.ts'

type EventType = 'sent' | 'delivered' | 'bounced' | 'complained' | 'delayed' | 'failed' | 'opened' | 'clicked' | 'suppressed' | 'other'
interface NormalizedEvent {
  type: EventType
  providerMessageId: string | null
  recipient: string | null
  detail: string | null
  /** A hard bounce (the address does not exist): the recipient is suppressed. */
  permanent: boolean
  occurredAt: string
  dedupeKey: string
}
export interface EventRequest { header(name: string): string | undefined; rawBody: string; query: Record<string, string | undefined> }
interface EventContext {
  /** Plain credential of this project ("resend.webhookSecret", "mailgun.webhookSigningKey"). */
  secret(name: string): string | undefined
  /** SendGrid's verification key (settings.sendgrid.webhookPublicKey). */
  sendgridPublicKey: string | null
  /** SES: the SNS topic allowed to post (settings.ses.topicArn); null accepts any topic signed by SNS. */
  sesTopicArn?: string | null
  /** True when the events token (basic auth password or ?token=) is right. */
  tokenOk(token: string | undefined): boolean
  now: number
  /** HTTPS GET for SNS certificates and subscription confirmations (tests inject one). */
  fetchText?: (url: string) => Promise<string>
}
interface ParsedEvents { events: NormalizedEvent[]; /** SES: the SNS subscription was confirmed. */ confirmed?: boolean }

const TOLERANCE_S = 300
export const denied = (hint?: string) => new SepareError(401, 'invalid_event_signature', 'The event could not be verified', { hint: hint ?? 'Check the webhook URL and the signing secret or events token in Settings › Email › Delivery (delivery events)' })
const bad = (msg: string) => new SepareError(400, 'invalid_event', msg, { hint: 'Send the provider\'s webhook payload unchanged (JSON)' })
const iso = (v: unknown, fallback: number): string => {
  if (typeof v === 'number') return new Date(v > 1e12 ? v : v * 1000).toISOString()
  if (typeof v === 'string' && !Number.isNaN(Date.parse(v))) return new Date(v).toISOString()
  return new Date(fallback).toISOString()
}
const lower = (v: unknown) => (typeof v === 'string' && v ? v.trim().toLowerCase() : null)
const stripAngles = (v: unknown) => (typeof v === 'string' && v ? v.trim().replace(/^<|>$/g, '') : null)
const parseJson = (raw: string): any => { try { return JSON.parse(raw) } catch { throw bad('The body is not JSON') } }
const fresh = (ts: number, now: number) => Number.isFinite(ts) && Math.abs(now / 1000 - ts) <= TOLERANCE_S

/** The events token from basic auth (password) or ?token=. */
function eventsToken(req: EventRequest): string | undefined {
  const auth = req.header('authorization')
  if (auth?.startsWith('Basic ')) {
    const dec = Buffer.from(auth.slice(6), 'base64').toString('utf8')
    const i = dec.indexOf(':')
    return i >= 0 ? dec.slice(i + 1) : dec
  }
  return req.query.token || undefined
}

// ---------------------------------------------------------------- Resend (Svix)
function verifySvix(secret: string, req: EventRequest, now: number): string {
  const id = req.header('svix-id'), ts = req.header('svix-timestamp'), sig = req.header('svix-signature')
  if (!id || !ts || !sig) throw denied('Resend events need the svix-id, svix-timestamp and svix-signature headers')
  if (!fresh(Number(ts), now)) throw denied('The event timestamp is outside the 5-minute window (replayed or the clock is off)')
  // The key must be real: a malformed secret would decode to an empty or short key that anyone can sign with.
  const key = whsecKey(secret)
  if (!key) throw denied('The Resend signing secret is not valid: copy the whole whsec_… value from Resend into Settings › Email › Delivery (delivery events)')
  if (!verifyStandardWebhook(key, id, ts, req.rawBody, sig).ok) throw denied()
  return id
}
function resend(req: EventRequest, ctx: EventContext): ParsedEvents {
  const secret = ctx.secret('resend.webhookSecret')
  if (!secret) throw denied('Set the Resend signing secret (whsec_…) in Settings › Email › Delivery (delivery events)')
  const id = verifySvix(secret, req, ctx.now)
  const b = parseJson(req.rawBody)
  const map: Record<string, EventType> = { 'email.sent': 'sent', 'email.delivered': 'delivered', 'email.delivery_delayed': 'delayed', 'email.bounced': 'bounced', 'email.complained': 'complained', 'email.failed': 'failed', 'email.suppressed': 'suppressed', 'email.opened': 'opened', 'email.clicked': 'clicked' }
  const type = map[String(b?.type)] ?? 'other'
  const d = b?.data ?? {}
  const to: string[] = Array.isArray(d.to) ? d.to : [d.to].filter(Boolean)
  const transient = String(d.bounce?.type ?? '').toLowerCase() === 'transient'
  const detail = d.bounce?.message ?? d.failed?.reason ?? d.bounce?.subType ?? null
  return { events: (to.length ? to : [null]).map((r, i) => ({ type: type === 'bounced' && transient ? 'delayed' : type, providerMessageId: stripAngles(d.email_id), recipient: lower(r), detail: detail ? String(detail) : null, permanent: type === 'bounced' && !transient, occurredAt: iso(b?.created_at, ctx.now), dedupeKey: `${id}:${i}` })) }
}

// ---------------------------------------------------------------- Mailgun
export function mailgunSignature(key: string, timestamp: string, token: string) { return createHmac('sha256', key).update(timestamp + token).digest('hex') }
function mailgun(req: EventRequest, ctx: EventContext): ParsedEvents {
  const key = ctx.secret('mailgun.webhookSigningKey')
  if (!key) throw denied('Set the Mailgun webhook signing key in Settings › Email › Delivery (delivery events)')
  // The signature is in the body: one that is not JSON is not verified (401, as for a wrong signature), so nobody
  // without the key learns that this project uses Mailgun (TES-915).
  let b: any
  try { b = JSON.parse(req.rawBody) } catch { throw denied('Mailgun events are JSON and carry signature { timestamp, token, signature }') }
  const s = b?.signature ?? {}
  if (typeof s.timestamp !== 'string' || typeof s.token !== 'string' || typeof s.signature !== 'string') throw denied('Mailgun events carry signature { timestamp, token, signature }')
  if (!fresh(Number(s.timestamp), ctx.now)) throw denied('The event timestamp is outside the 5-minute window (replayed or the clock is off)')
  if (!safeEqual(s.signature, mailgunSignature(key, s.timestamp, s.token))) throw denied()
  const e = b['event-data'] ?? {}
  const ev = String(e.event ?? '')
  const severity = String(e.severity ?? '')
  const type: EventType = ev === 'delivered' ? 'delivered' : ev === 'failed' ? (severity === 'permanent' ? 'bounced' : 'delayed') : ev === 'complained' ? 'complained'
    : ev === 'opened' ? 'opened' : ev === 'clicked' ? 'clicked' : ev === 'accepted' ? 'sent' : 'other'
  const ds = e['delivery-status'] ?? {}
  return { events: [{ type, providerMessageId: stripAngles(e.message?.headers?.['message-id']), recipient: lower(e.recipient), detail: ds.description || ds.message || e.reason || null, permanent: type === 'bounced', occurredAt: iso(e.timestamp, ctx.now), dedupeKey: `mg:${s.token}` }] }
}

// ---------------------------------------------------------------- SendGrid
function verifySendgrid(publicKey: string, signature: string, timestamp: string, rawBody: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' })
    return cryptoVerify('sha256', Buffer.from(timestamp + rawBody, 'utf8'), key, Buffer.from(signature, 'base64'))
  } catch { return false }
}
function sendgrid(req: EventRequest, ctx: EventContext): ParsedEvents {
  if (!ctx.sendgridPublicKey) throw denied('Paste the SendGrid verification key (Mail Settings → Signed Event Webhook) in Settings › Email › Delivery (delivery events)')
  const sig = req.header('x-twilio-email-event-webhook-signature'), ts = req.header('x-twilio-email-event-webhook-timestamp')
  if (!sig || !ts) throw denied('SendGrid events need the signed event webhook (X-Twilio-Email-Event-Webhook-Signature)')
  if (!fresh(Number(ts), ctx.now)) throw denied('The event timestamp is outside the 5-minute window (replayed or the clock is off)')
  if (!verifySendgrid(ctx.sendgridPublicKey, sig, ts, req.rawBody)) throw denied()
  const list = parseJson(req.rawBody)
  if (!Array.isArray(list)) throw bad('SendGrid sends a JSON array of events')
  return { events: list.slice(0, 1000).map((e: any, i: number) => {
    const ev = String(e?.event ?? '')
    const blocked = ev === 'bounce' && e?.type === 'blocked'
    const type: EventType = ev === 'delivered' ? 'delivered' : ev === 'bounce' ? (blocked ? 'failed' : 'bounced') : ev === 'deferred' ? 'delayed' : ev === 'spamreport' ? 'complained'
      : ev === 'dropped' ? 'suppressed' : ev === 'open' ? 'opened' : ev === 'click' ? 'clicked' : ev === 'processed' ? 'sent' : 'other'
    return { type, providerMessageId: typeof e?.sg_message_id === 'string' ? e.sg_message_id.split('.')[0] : null, recipient: lower(e?.email), detail: e?.reason ? String(e.reason) : null,
      permanent: type === 'bounced', occurredAt: iso(e?.timestamp, ctx.now), dedupeKey: `sg:${e?.sg_event_id ?? `${ts}:${i}`}` }
  }) }
}

// ---------------------------------------------------------------- Postmark and Brevo (token)
function postmark(req: EventRequest, ctx: EventContext): ParsedEvents {
  if (!ctx.tokenOk(eventsToken(req))) throw denied('Postmark does not sign webhooks: add the events token as the basic auth password (https://events:<token>@…) or ?token=<token>')
  const b = parseJson(req.rawBody)
  const rt = String(b?.RecordType ?? '')
  const hard = ['HardBounce', 'BadEmailAddress', 'ManuallyDeactivated'].includes(String(b?.Type))
  const type: EventType = rt === 'Delivery' ? 'delivered' : rt === 'Bounce' ? (hard ? 'bounced' : 'delayed') : rt === 'SpamComplaint' ? 'complained' : rt === 'Open' ? 'opened' : rt === 'Click' ? 'clicked'
    : rt === 'SubscriptionChange' && b?.SuppressSending ? 'suppressed' : 'other'
  const at = b?.DeliveredAt ?? b?.BouncedAt ?? b?.ReceivedAt ?? b?.ChangedAt ?? null
  return { events: [{ type, providerMessageId: stripAngles(b?.MessageID), recipient: lower(b?.Recipient ?? b?.Email), detail: b?.Description || b?.Details || b?.SuppressionReason || null, permanent: type === 'bounced', occurredAt: iso(at, ctx.now), dedupeKey: `pm:${rt}:${b?.MessageID}:${b?.ID ?? ''}:${at ?? ''}` }] }
}
function brevo(req: EventRequest, ctx: EventContext): ParsedEvents {
  if (!ctx.tokenOk(eventsToken(req))) throw denied('Brevo does not sign webhooks: add the events token as the basic auth password or ?token=<token>')
  const b = parseJson(req.rawBody)
  const list = Array.isArray(b) ? b : [b]
  return { events: list.slice(0, 1000).map((e: any) => {
    const ev = String(e?.event ?? '')
    const type: EventType = ev === 'delivered' ? 'delivered' : ev === 'hard_bounce' || ev === 'invalid_email' ? 'bounced' : ev === 'soft_bounce' || ev === 'deferred' ? 'delayed' : ev === 'spam' ? 'complained'
      : ev === 'blocked' ? 'suppressed' : ev === 'error' ? 'failed' : ev === 'opened' || ev === 'unique_opened' ? 'opened' : ev === 'click' ? 'clicked' : ev === 'request' ? 'sent' : 'other'
    return { type, providerMessageId: stripAngles(e?.['message-id']), recipient: lower(e?.email), detail: e?.reason ? String(e.reason) : null, permanent: type === 'bounced', occurredAt: iso(e?.ts_event ?? e?.date, ctx.now), dedupeKey: `bv:${ev}:${e?.['message-id']}:${e?.ts_event ?? e?.date ?? ''}:${e?.email ?? ''}` }
  }) }
}

// ---------------------------------------------------------------- SES (SNS)
const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/
const certCache = new Map<string, string>()
const snsUrl = (u: unknown): URL => {
  let url: URL
  try { url = new URL(String(u)) } catch { throw denied('The SNS message has no valid SigningCertURL') }
  if (url.protocol !== 'https:' || !SNS_HOST.test(url.hostname)) throw denied('SNS URLs must be https://sns.<region>.amazonaws.com')
  return url
}
/** The string SNS signs (https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html). */
export function snsStringToSign(m: Record<string, unknown>): string {
  const keys = m.Type === 'Notification' ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'] : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type']
  return keys.filter((k) => m[k] !== undefined && m[k] !== null).map((k) => `${k}\n${m[k]}\n`).join('')
}
const defaultFetch = async (url: string) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: 'error' })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.text()
}
async function ses(req: EventRequest, ctx: EventContext): Promise<ParsedEvents> {
  if (!ctx.tokenOk(eventsToken(req))) throw denied('Subscribe the SNS topic with the events token: …/email/events/ses?token=<token>')
  const m = parseJson(req.rawBody)
  if (!m || typeof m !== 'object' || typeof m.Signature !== 'string') throw denied('Not a signed SNS message')
  const certUrl = snsUrl(m.SigningCertURL)
  const get = ctx.fetchText ?? defaultFetch
  let pem = certCache.get(certUrl.href)
  if (!pem) {
    try { pem = await get(certUrl.href) } catch (e) { throw new SepareError(502, 'event_verification_unavailable', `The SNS certificate could not be fetched: ${(e as Error).message}`, { hint: 'SNS retries the delivery' }) }
    if (certCache.size > 20) certCache.clear()
    certCache.set(certUrl.href, pem)
  }
  let ok = false
  try { ok = cryptoVerify(m.SignatureVersion === '2' ? 'sha256' : 'sha1', Buffer.from(snsStringToSign(m), 'utf8'), pem, Buffer.from(m.Signature, 'base64')) } catch { ok = false }
  if (!ok) throw denied()
  // TES-303: any AWS account can sign SNS messages; pin the topic so only this project's topic can post events.
  if (ctx.sesTopicArn && m.TopicArn !== ctx.sesTopicArn) throw denied('The SNS topic is not the one set in the email settings (ses.topicArn)')
  if (m.Type === 'SubscriptionConfirmation') {
    const sub = snsUrl(m.SubscribeURL)
    try { await get(sub.href) } catch (e) { throw new SepareError(502, 'event_verification_unavailable', `Confirming the SNS subscription failed: ${(e as Error).message}`, { hint: 'SNS sends the confirmation again; or confirm it in the AWS console' }) }
    return { events: [], confirmed: true }
  }
  if (m.Type !== 'Notification') return { events: [] }
  let n: any
  try { n = JSON.parse(String(m.Message)) } catch { return { events: [] } }
  const kind = String(n?.eventType ?? n?.notificationType ?? '')
  const mail = n?.mail ?? {}
  const pid = typeof mail.messageId === 'string' ? mail.messageId : null
  const at = iso(n?.delivery?.timestamp ?? n?.bounce?.timestamp ?? n?.complaint?.timestamp ?? mail.timestamp, ctx.now)
  const out: NormalizedEvent[] = []
  const push = (type: EventType, recipients: unknown[], detail: string | null, permanent = false) => {
    for (const r of recipients.length ? recipients : [null]) {
      const addr = typeof r === 'string' ? r : (r as { emailAddress?: string } | null)?.emailAddress ?? null
      out.push({ type, providerMessageId: pid, recipient: lower(addr), detail, permanent, occurredAt: at, dedupeKey: `ses:${m.MessageId}:${addr ?? ''}` })
    }
  }
  if (kind === 'Delivery') push('delivered', n.delivery?.recipients ?? [], null)
  else if (kind === 'Bounce') {
    const permanent = n.bounce?.bounceType === 'Permanent'
    push(permanent ? 'bounced' : 'delayed', n.bounce?.bouncedRecipients ?? [], [n.bounce?.bounceType, n.bounce?.bounceSubType].filter(Boolean).join(' / ') || null, permanent)
  } else if (kind === 'Complaint') push('complained', n.complaint?.complainedRecipients ?? [], n.complaint?.complaintFeedbackType ?? null)
  else if (kind === 'DeliveryDelay') push('delayed', n.deliveryDelay?.delayedRecipients ?? [], n.deliveryDelay?.delayType ?? null)
  else if (kind === 'Reject' || kind === 'Rendering Failure') push('failed', mail.destination ?? [], n.reject?.reason ?? n.failure?.errorMessage ?? kind)
  else if (kind === 'Send') push('sent', mail.destination ?? [], null)
  else if (kind === 'Open') push('opened', mail.destination ?? [], null)
  else if (kind === 'Click') push('clicked', mail.destination ?? [], n.click?.link ?? null)
  else push('other', [], kind || null)
  return { events: out }
}

export async function parseProviderEvents(provider: string, req: EventRequest, ctx: EventContext): Promise<ParsedEvents> {
  switch (provider) {
    case 'resend': return resend(req, ctx)
    case 'mailgun': return mailgun(req, ctx)
    case 'sendgrid': return sendgrid(req, ctx)
    case 'postmark': return postmark(req, ctx)
    case 'brevo': return brevo(req, ctx)
    case 'ses': return ses(req, ctx)
    default: throw new SepareError(404, 'not_found', 'Not found')
  }
}
