// Email transports (TES-032, WS-N 0.10). Core: log, capture (dev inbox), smtp, memory (tests). The `email` module adds
// the API providers resend, postmark, ses, mailgun, sendgrid and brevo. No SDKs: fetch and node:net/tls. The instance
// transport comes from Server admin › Email (src/email/instance.ts); projects configure their own in
// src/email/settings.ts and every message goes through the pipeline in src/email/service.ts.
import { randomBytes } from 'node:crypto'
import { smtpSend, SmtpError, newSmtpProgress, type SmtpOptions, type SmtpProgress } from './smtp.ts'
import { env } from '../config.ts'
import { SepareError } from '../lib/errors.ts'
import { signV4, sha256hex } from '../dataops/targets/sigv4.ts'
import { redactUnsubscribeLinks, isUnsubscribeHeader } from './redact.ts' // TES-530
import { headerCredentials, hideCredentials } from '../lib/redact.ts'

export interface EmailMessage {
  to: string | string[]
  subject: string
  text: string
  html?: string
  /** Template name, for logs and tests; every API provider gets it as its tag (SES and Resend: tag `separe-tag`). */
  tag?: string
  replyTo?: string
  /** Extra headers (validated: X-* names and, TES-530, List-Unsubscribe and List-Unsubscribe-Post; no line breaks). */
  headers?: Record<string, string>
}
/** One redacted line of an SMTP or API conversation (debug mode, test sends). */
type Trace = (line: string) => void
/**
 * TES-692: what a send saw, filled in by the transport for a test email's steps (src/email/check.ts): the SMTP
 * conversation's progress, or the provider's HTTP status and answer, and the error it ended with.
 */
export interface SendProgress { smtp?: SmtpProgress; status?: number; response?: string; error?: unknown }
interface SendOptions { idempotencyKey?: string; trace?: Trace; progress?: SendProgress }
export interface EmailTransport { readonly name: string; send(msg: EmailMessage & { from: string }, opts?: SendOptions): Promise<{ id?: string }> }

/** A failed send. `permanent` = retrying will not help (bad credentials, rejected address, 4xx). */
export class EmailSendError extends Error {
  code: string
  permanent: boolean
  hint?: string
  status?: number
  constructor(message: string, o: { code?: string; permanent?: boolean; hint?: string; status?: number } = {}) {
    super(message)
    this.name = 'EmailSendError'
    this.code = o.code ?? 'email_send_failed'
    this.permanent = o.permanent ?? false
    this.hint = o.hint
    this.status = o.status
  }
}

// TES-509: no control characters (U+0000 cannot be stored on Postgres, so a lookup and the write after it disagreed).
const ADDR_RE = /^[^\s<>@",;\u0000-\u001f\u007f]+@[^\s<>@",;\u0000-\u001f\u007f]+\.[^\s<>@",;\u0000-\u001f\u007f]+$|^[^\s<>@",;\u0000-\u001f\u007f]+@localhost$/
export const isEmail = (s: unknown): s is string => typeof s === 'string' && s.length <= 254 && ADDR_RE.test(s.trim())
/** An address as a mailbox: lower case, without a `+tag` (ann+1@x.test and Ann@X.test are one inbox). For limits per address only: an email goes to the address as written. */
export const mailbox = (a: string) => { const s = a.trim().toLowerCase(); const at = s.lastIndexOf('@'); return at > 0 ? s.slice(0, at).replace(/\+.*$/, '') + s.slice(at) : s }
/** TES-450: Resend, Postmark and SES accept at most 50 recipients per message; the pipeline refuses more for every provider. */
export const MAX_EMAIL_RECIPIENTS = 50
export const recipientsOf = (to: string | string[]): string[] => (Array.isArray(to) ? to : [to])

/** Reject header injection: no CR/LF anywhere in header values. */
function header(v: string): string {
  if (/[\r\n]/.test(v)) throw new Error('Header values must not contain line breaks')
  return v
}
/** RFC 2047 encoded-word for non-ASCII header text. */
function encodeWord(s: string): string {
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`
}
export function formatFrom(from: string): string {
  const m = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(from)
  if (!m) return header(from.trim())
  const name = m[1].replace(/^"|"$/g, '')
  return header(name ? `${/^[\w .-]*$/.test(name) ? name : encodeWord(name)} <${m[2]}>` : `<${m[2]}>`)
}
const b64lines = (s: string) => (Buffer.from(s, 'utf8').toString('base64').match(/.{1,76}/g) ?? []).join('\r\n')
const bareAddress = (a: string) => /<([^<>]+)>\s*$/.exec(a)?.[1] ?? a.trim()
/** "Name <a@b>" → { email, name } (for the JSON APIs that want them apart). */
function splitAddress(a: string): { email: string; name?: string } {
  const m = /^\s*"?(.*?)"?\s*<([^<>]+)>\s*$/.exec(a)
  return m ? { email: m[2].trim(), ...(m[1] ? { name: m[1] } : {}) } : { email: a.trim() }
}
const HEADER_NAME = /^(X-[A-Za-z0-9-]{1,64}|List-Unsubscribe|List-Unsubscribe-Post)$/ // TES-530: RFC 8058 one-click unsubscribe
function extraHeaders(h: Record<string, string> | undefined): [string, string][] {
  return Object.entries(h ?? {}).filter(([k]) => HEADER_NAME.test(k)).map(([k, v]) => [k, header(String(v))])
}

/** Build a MIME message (multipart/alternative when HTML is present). */
export function buildMime(msg: EmailMessage & { from: string }, opts: { messageId?: string; date?: Date } = {}): string {
  const domain = /@([^>\s]+)>?\s*$/.exec(msg.from)?.[1] ?? 'separe.local'
  const id = opts.messageId ?? `<${randomBytes(12).toString('hex')}@${domain}>`
  const lines = [
    `From: ${formatFrom(msg.from)}`,
    `To: ${recipientsOf(msg.to).map(header).join(', ')}`,
    ...(msg.replyTo ? [`Reply-To: ${formatFrom(msg.replyTo)}`] : []),
    `Subject: ${encodeWord(header(msg.subject))}`,
    `Date: ${(opts.date ?? new Date()).toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: ${id}`,
    'MIME-Version: 1.0',
    'Auto-Submitted: auto-generated',
    ...extraHeaders(msg.headers).map(([k, v]) => `${k}: ${v}`),
  ]
  if (!msg.html) {
    lines.push('Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64lines(msg.text))
  } else {
    const boundary = `=_separe_${randomBytes(10).toString('hex')}`
    lines.push(`Content-Type: multipart/alternative; boundary="${boundary}"`, '',
      `--${boundary}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64lines(msg.text),
      `--${boundary}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64lines(msg.html),
      `--${boundary}--`)
  }
  return lines.join('\r\n') + '\r\n'
}

// ---------------------------------------------------------------- local transports
/** A printed email in one line: who it went to and its subject. */
export type EmailLogLine = (m: { to: string[]; subject: string; tag?: string }) => void
let logLine: EmailLogLine | null = null
/**
 * TES-811: a one-shot CLI command (tokens create, users create) is not a server log: there the log transport and the
 * dev inbox print one line per email (src/cli.ts passes a muted line on stderr) instead of the whole message, so the
 * command's own answer is not buried. null restores the whole message.
 */
export function setEmailLogLine(fn: EmailLogLine | null): void { logLine = fn }
export const emailLogLine = (): EmailLogLine | null => logLine

export class LogTransport implements EmailTransport {
  readonly name = 'log'
  async send(m: EmailMessage & { from: string }) {
    if (logLine) { logLine({ to: recipientsOf(m.to), subject: m.subject, ...(m.tag ? { tag: m.tag } : {}) }); return {} }
    // TES-530: the server log is read by others than the recipient: their unsubscribe link stays out of it.
    console.log(`\n[separe email] to=${recipientsOf(m.to).join(', ')} subject=${JSON.stringify(m.subject)}${m.tag ? ` (${m.tag})` : ''}\n${redactUnsubscribeLinks(m.text).split('\n').map((l) => '  ' + l).join('\n')}\n`)
    return {}
  }
}
export class MemoryTransport implements EmailTransport {
  readonly name = 'memory'
  sent: (EmailMessage & { from: string })[] = []
  async send(m: EmailMessage & { from: string }) { this.sent.push(m); return {} }
}
/** Dev inbox: nothing leaves the server; the pipeline keeps the message (with its body) in the email log. */
export class CaptureTransport implements EmailTransport {
  readonly name = 'capture'
  async send(_m: EmailMessage & { from: string }, o: SendOptions = {}) {
    o.trace?.('capture: stored in the dev inbox (not delivered)')
    return { id: `capture-${randomBytes(8).toString('hex')}` }
  }
}

// ---------------------------------------------------------------- SMTP
export class SmtpTransport implements EmailTransport {
  readonly name = 'smtp'
  options: SmtpOptions
  constructor(options: SmtpOptions) { this.options = options }
  async send(m: EmailMessage & { from: string }, o: SendOptions = {}) {
    const progress = o.progress ? (o.progress.smtp = newSmtpProgress()) : undefined
    try {
      const reply = await smtpSend({ ...this.options, ...(o.trace ? { trace: (l: string) => o.trace!(redactUnsubscribeLinks(l)) } : {}), ...(progress ? { progress } : {}) }, { from: bareAddress(m.from), to: recipientsOf(m.to).map(bareAddress) }, buildMime(m))
      return { id: reply }
    } catch (e) {
      if (o.progress) o.progress.error = e
      if (e instanceof EmailSendError) throw e
      // TES-1017: the outbound guard refused the address the host resolves to. Trying again would only ask it again.
      if (e instanceof SepareError && e.code === 'private_address') throw new EmailSendError(e.message, { code: 'email_host_blocked', permanent: true, hint: e.hint })
      const code = e instanceof SmtpError ? e.code : 0
      // RFC 5321: 4yz = transient, 5yz = permanent. Connection errors (code 0) are transient.
      const permanent = code >= 500 && code < 600
      throw new EmailSendError((e as Error).message, {
        code: code === 535 ? 'email_auth_failed' : permanent ? 'email_rejected' : 'email_send_failed', permanent,
        hint: code === 535 ? 'Check the SMTP user and password' : permanent ? 'The server refused the message; check the sender address and the recipient' : 'The SMTP server could not be reached or answered with a temporary error; the message is retried',
      })
    }
  }
}

// ---------------------------------------------------------------- HTTP APIs
const REDACT_HEADERS = /^(authorization|x-postmark-server-token|api-key|x-amz-security-token)$/i
/** Shorten bodies for transcripts: message text and HTML become their length. */
function traceBody(body: unknown): string {
  // TES-530: List-Unsubscribe values (Mailgun: h:List-Unsubscribe) carry the recipient's link: like a credential.
  const s = typeof body === 'string' ? body : JSON.stringify(body, (k, v) => (/^(text|html|TextBody|HtmlBody|textContent|htmlContent|value|Data)$/.test(k) && typeof v === 'string' ? `<${v.length} characters>`
    : isUnsubscribeHeader(k) && typeof v === 'string' ? '<redacted>' : v))
  const r = redactUnsubscribeLinks(s) // before cutting: a cut token would not match
  return r.length > 2000 ? r.slice(0, 2000) + '…' : r
}

/** TES-1017: a credential stored with a line break inside cannot go into a header: say so instead of trying (and retrying) it. */
export function assertSendableCredentials(headers: Record<string, string>): void {
  if (headerCredentials(headers).some((v) => /[\r\n\0]/.test(v.trim()))) throw new EmailSendError('The stored credential contains a line break and cannot be sent', { code: 'email_not_configured', permanent: true, hint: 'Enter the credential again as one line, where the email settings are' })
}

async function request(url: string, init: { method?: string; headers: Record<string, string>; body: string | URLSearchParams; traceBody?: unknown }, opts: SendOptions): Promise<{ status: number; data: any; headers: Headers }> {
  // TES-530: every traced line without the recipient's unsubscribe link (also lines a provider echoes back).
  // TES-1017: nor with the credential, which fetch prints when it refuses a header and a provider may repeat.
  const hide = (s: string) => hideCredentials(redactUnsubscribeLinks(s), headerCredentials(init.headers))
  const o: SendOptions = { ...opts, ...(opts.trace ? { trace: (l: string) => opts.trace!(hide(l)) } : {}) }
  const host = new URL(url).host
  assertSendableCredentials(init.headers)
  o.trace?.(`> POST ${url}`)
  for (const [k, v] of Object.entries(init.headers)) o.trace?.(`> ${k}: ${REDACT_HEADERS.test(k) ? `${String(v).slice(0, 6)}… (redacted)` : v}`)
  o.trace?.(`> ${traceBody(init.traceBody ?? init.body)}`)
  let res: Response
  try {
    res = await fetch(url, { method: init.method ?? 'POST', headers: init.headers, body: init.body, signal: AbortSignal.timeout(15_000), redirect: 'error' })
  } catch (e) {
    o.trace?.(`! ${(e as Error).message}`)
    const said = hide((e as Error).message)
    if (o.progress) o.progress.error = new Error(said)
    throw new EmailSendError(`${host} could not be reached: ${said}`, { code: 'email_send_failed', hint: 'A network error; the message is retried' })
  }
  const text = hide(await res.text())
  let data: any = null
  try { data = JSON.parse(text) } catch { /* not JSON */ }
  o.trace?.(`< ${res.status} ${traceBody(text)}`)
  if (o.progress) { o.progress.status = res.status; o.progress.response = text.slice(0, 4000) } // TES-530: never the recipient's link
  if (!res.ok) {
    const msg = (data?.message ?? data?.Message ?? data?.errors?.[0]?.message ?? text).toString().slice(0, 200)
    // TES-450: Resend answers 409 concurrent_idempotent_requests while an earlier attempt with the same key still runs: retry later.
    const permanent = res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408 && data?.name !== 'concurrent_idempotent_requests'
    const auth = res.status === 401 || res.status === 403
    throw new EmailSendError(`${host} responded ${res.status}: ${msg}`, {
      status: res.status, permanent, code: auth ? 'email_auth_failed' : permanent ? 'email_rejected' : 'email_send_failed',
      hint: auth ? 'Check the API key (and that it may send from this domain)' : permanent ? 'The provider refused the message; check the sender domain and the recipient' : 'The provider answered with a temporary error; the message is retried',
    })
  }
  return { status: res.status, data, headers: res.headers }
}
/** A tag value SES and Resend accept: ASCII letters, digits, _ and -, at most 256 characters. */
const tagValue = (tag: string) => tag.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 256)
const json = (headers: Record<string, string>, body: unknown) => ({ headers: { 'content-type': 'application/json', accept: 'application/json', ...headers }, body: JSON.stringify(body), traceBody: body })
const base = (u: string | undefined, d: string) => (u || d).replace(/\/$/, '')

export class ResendTransport implements EmailTransport {
  readonly name = 'resend'
  apiKey: string; baseUrl: string
  constructor(apiKey: string, baseUrl?: string) { this.apiKey = apiKey; this.baseUrl = base(baseUrl, 'https://api.resend.com') }
  async send(m: EmailMessage & { from: string }, o: SendOptions = {}) {
    const headers: Record<string, string> = { authorization: `Bearer ${this.apiKey}`, ...(o.idempotencyKey ? { 'idempotency-key': o.idempotencyKey.slice(0, 256) } : {}) }
    const extra = extraHeaders(m.headers)
    const r = await request(`${this.baseUrl}/emails`, json(headers, { from: m.from, to: recipientsOf(m.to), subject: m.subject, text: m.text, html: m.html, reply_to: m.replyTo, headers: extra.length ? Object.fromEntries(extra) : undefined, ...(m.tag ? { tags: [{ name: 'separe-tag', value: tagValue(m.tag) }] } : {}) }), o)
    return { id: r.data?.id }
  }
}
export class PostmarkTransport implements EmailTransport {
  readonly name = 'postmark'
  token: string; stream: string; baseUrl: string
  constructor(token: string, stream = 'outbound', baseUrl?: string) { this.token = token; this.stream = stream || 'outbound'; this.baseUrl = base(baseUrl, 'https://api.postmarkapp.com') }
  async send(m: EmailMessage & { from: string }, o: SendOptions = {}) {
    const extra = extraHeaders(m.headers)
    const r = await request(`${this.baseUrl}/email`, json({ 'x-postmark-server-token': this.token },
      { From: m.from, To: recipientsOf(m.to).join(', '), ReplyTo: m.replyTo, Subject: m.subject, TextBody: m.text, HtmlBody: m.html, MessageStream: this.stream, Tag: m.tag, Headers: extra.length ? extra.map(([Name, Value]) => ({ Name, Value })) : undefined }), o)
    return { id: r.data?.MessageID }
  }
}
interface SesOptions { region: string; accessKeyId: string; secretAccessKey: string; configurationSet?: string; baseUrl?: string }
export class SesTransport implements EmailTransport {
  readonly name = 'ses'
  o: SesOptions
  constructor(o: SesOptions) { this.o = o }
  async send(m: EmailMessage & { from: string }, so: SendOptions = {}) {
    const url = new URL(`${base(this.o.baseUrl, `https://email.${this.o.region}.amazonaws.com`)}/v2/email/outbound-emails`)
    const body = {
      // TES-450: SES wants a non-ASCII display name as an RFC 2047 encoded word (formatFrom), like a MIME header.
      FromEmailAddress: formatFrom(m.from), Destination: { ToAddresses: recipientsOf(m.to) }, ...(m.replyTo ? { ReplyToAddresses: [formatFrom(m.replyTo)] } : {}),
      Content: { Simple: { Subject: { Data: m.subject, Charset: 'UTF-8' }, Body: { Text: { Data: m.text, Charset: 'UTF-8' }, ...(m.html ? { Html: { Data: m.html, Charset: 'UTF-8' } } : {}) },
        ...(extraHeaders(m.headers).length ? { Headers: extraHeaders(m.headers).map(([Name, Value]) => ({ Name, Value })) } : {}) } },
      ...(m.tag ? { EmailTags: [{ Name: 'separe-tag', Value: tagValue(m.tag) }] } : {}),
      ...(this.o.configurationSet ? { ConfigurationSetName: this.o.configurationSet } : {}),
    }
    const payload = JSON.stringify(body)
    const signed = signV4({ method: 'POST', host: url.host, path: url.pathname, headers: { 'content-type': 'application/json' }, payloadHash: sha256hex(payload), region: this.o.region, service: 'ses', credentials: { accessKeyId: this.o.accessKeyId, secretAccessKey: this.o.secretAccessKey } })
    const { host: _host, ...headers } = signed.headers
    const r = await request(url.toString(), { headers, body: payload, traceBody: body }, so)
    return { id: r.data?.MessageId }
  }
}
export class MailgunTransport implements EmailTransport {
  readonly name = 'mailgun'
  apiKey: string; domain: string; baseUrl: string
  constructor(apiKey: string, domain: string, region: 'us' | 'eu' = 'us', baseUrl?: string) {
    this.apiKey = apiKey; this.domain = domain
    this.baseUrl = base(baseUrl, region === 'eu' ? 'https://api.eu.mailgun.net' : 'https://api.mailgun.net')
  }
  async send(m: EmailMessage & { from: string }, o: SendOptions = {}) {
    const form = new URLSearchParams()
    form.set('from', m.from)
    for (const to of recipientsOf(m.to)) form.append('to', to)
    form.set('subject', m.subject)
    form.set('text', m.text)
    if (m.html) form.set('html', m.html)
    if (m.replyTo) form.set('h:Reply-To', m.replyTo)
    if (m.tag) form.set('o:tag', m.tag.replace(/[^\x20-\x7e]/g, '_').slice(0, 128)) // ASCII, at most 128 characters
    for (const [k, v] of extraHeaders(m.headers)) form.set(`h:${k}`, v)
    const traced = Object.fromEntries([...form.entries()].map(([k, v]) => [k, k === 'text' || k === 'html' ? `<${v.length} characters>` : v]))
    const r = await request(`${this.baseUrl}/v3/${encodeURIComponent(this.domain)}/messages`, { headers: { authorization: `Basic ${Buffer.from(`api:${this.apiKey}`).toString('base64')}`, accept: 'application/json' }, body: form, traceBody: traced }, o)
    return { id: typeof r.data?.id === 'string' ? r.data.id.replace(/^<|>$/g, '') : undefined }
  }
}
export class SendgridTransport implements EmailTransport {
  readonly name = 'sendgrid'
  apiKey: string; baseUrl: string
  constructor(apiKey: string, baseUrl?: string) { this.apiKey = apiKey; this.baseUrl = base(baseUrl, 'https://api.sendgrid.com') }
  async send(m: EmailMessage & { from: string }, o: SendOptions = {}) {
    const extra = extraHeaders(m.headers)
    const r = await request(`${this.baseUrl}/v3/mail/send`, json({ authorization: `Bearer ${this.apiKey}` }, {
      personalizations: [{ to: recipientsOf(m.to).map((email) => ({ email })) }], from: splitAddress(m.from), ...(m.replyTo ? { reply_to: splitAddress(m.replyTo) } : {}),
      subject: m.subject, content: [{ type: 'text/plain', value: m.text }, ...(m.html ? [{ type: 'text/html', value: m.html }] : [])],
      ...(m.tag ? { categories: [m.tag.slice(0, 255)] } : {}), ...(extra.length ? { headers: Object.fromEntries(extra) } : {}),
    }), o)
    return { id: r.headers.get('x-message-id') ?? undefined }
  }
}
export class BrevoTransport implements EmailTransport {
  readonly name = 'brevo'
  apiKey: string; baseUrl: string
  constructor(apiKey: string, baseUrl?: string) { this.apiKey = apiKey; this.baseUrl = base(baseUrl, 'https://api.brevo.com') }
  async send(m: EmailMessage & { from: string }, o: SendOptions = {}) {
    const extra = extraHeaders(m.headers)
    const r = await request(`${this.baseUrl}/v3/smtp/email`, json({ 'api-key': this.apiKey }, {
      sender: splitAddress(m.from), to: recipientsOf(m.to).map((email) => ({ email })), ...(m.replyTo ? { replyTo: splitAddress(m.replyTo) } : {}),
      subject: m.subject, textContent: m.text, ...(m.html ? { htmlContent: m.html } : {}), ...(m.tag ? { tags: [m.tag] } : {}), ...(extra.length ? { headers: Object.fromEntries(extra) } : {}),
    }), o)
    return { id: typeof r.data?.messageId === 'string' ? r.data.messageId.replace(/^<|>$/g, '') : undefined }
  }
}

// ---------------------------------------------------------------- mailer (the instance transport)
/** Where a message comes from; the pipeline (src/email/service.ts) logs it under the project or the instance. */
export interface MailMeta { projectId?: string | null; source?: string; ref?: Record<string, unknown>; sensitive?: boolean; /** 0.22 (TES-333): an organization invitation (its transport) */ organizationId?: string | null }
export interface SendResult { ok: boolean; id?: string; error?: string; messageId?: string; status?: string }

export class Mailer {
  /** The transport Server admin › Email names (or the default). */
  configured: EmailTransport
  #from: string
  /** 0.19 (WS-Q): Reply-To of instance mail (Server admin › Email). */
  replyTo: string | null = null
  /** 0.19 (WS-Q): where the transport comes from: Server admin › Email, or the default. */
  origin: 'stored' | 'default' = 'default'
  /**
   * 0.19 (WS-Q): set by the App (src/email/instance.ts): picks up settings saved in Server admin › Email, also by another
   * server process, without a restart. Cheap: it reads the database at most every few seconds.
   */
  refresh?: () => void
  /** WS-N: set by the App: every send goes through the email pipeline (log, retries). Without it, sends go straight out. */
  pipeline?: (msg: EmailMessage, meta: MailMeta) => Promise<SendResult>

  constructor(transport: EmailTransport, from: string) { this.configured = transport; this.#from = from }

  get from(): string { this.refresh?.(); return this.#from }
  set from(v: string) { this.#from = v }
  /** The transport in use. */
  get transport(): EmailTransport { this.refresh?.(); return this.configured }
  set transport(t: EmailTransport) { this.configured = t }

  async send(msg: EmailMessage, meta: MailMeta = {}): Promise<SendResult> {
    if (this.pipeline) return this.pipeline(msg, meta)
    return this.sendDirect(msg)
  }

  /** Send through this transport now (no log row). The pipeline calls this for instance mail. */
  async sendDirect(msg: EmailMessage, opts: SendOptions & { from?: string } = {}): Promise<SendResult> {
    const to = recipientsOf(msg.to)
    if (!to.length || !to.every(isEmail)) return { ok: false, error: 'Invalid recipient' }
    try {
      const r = await this.transport.send({ ...msg, ...(this.replyTo && !msg.replyTo ? { replyTo: this.replyTo } : {}), from: opts.from ?? this.from }, opts)
      return { ok: true, id: r.id }
    } catch (e) {
      const error = (e as Error).message
      console.error(`[separe email] ${this.transport.name} failed to send "${msg.subject}" to ${to.join(', ')}: ${error}`)
      return { ok: false, error }
    }
  }
  /** True when emails actually leave the server (links need not be shown to admins). */
  get delivers() { return deliversVia(this.transport.name) }
}

/** Transports that do not deliver: the message stays on the server (log, dev inbox) or in memory (tests). */
export const deliversVia = (name: string) => !['log', 'memory', 'capture'].includes(name)

/** API providers: the transports that send over the provider's HTTP API. */
export const API_TRANSPORTS = ['resend', 'postmark', 'ses', 'mailgun', 'sendgrid', 'brevo']



/** Test-only: one base URL for every API provider (SEPARE_TEST_EMAIL_API_URL points them at a local mock). */
export const testApiUrl = () => env.raw('SEPARE_TEST_EMAIL_API_URL')


/**
 * The instance mailer before Server admin › Email says anything: `capture` (the dev inbox) when `dev` (a
 * loopback public URL), `log` otherwise. src/email/instance.ts applies the stored setting on top.
 */
export function defaultMailer(opts: { dev?: boolean } = {}): Mailer {
  return new Mailer(opts.dev ? new CaptureTransport() : new LogTransport(), 'Separe <no-reply@localhost>')
}
