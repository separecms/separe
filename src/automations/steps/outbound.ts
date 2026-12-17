// TES-281: outbound steps. http.request and webhook.send go through the outbound SSRF guard (private addresses refused
// unless SEPARE_ALLOW_PRIVATE_NETWORK=1, or on a loopback instance), never follow redirects for writes, cap the
// response, and send Idempotency-Key. Secrets ({ "secret": "NAME" }) are revealed only here and scrubbed from outputs.
// email.send goes through the project's email pipeline (WS-N, src/email/service.ts: settings, log, outbox). Dry runs mock
// all three unless the step is listed in `perform`.
import { SepareError } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { outboundRequest, allowPrivateNetwork } from '../../lib/outbound.ts'
import { signBody } from '../../webhooks/worker.ts'
import { isEmail } from '../../email/mailer.ts'
import { automationEmail } from '../../email/templates.ts'
import { reveal, secretsIn, scrubSecrets, assertNoSecrets } from '../expr.ts'
import { assertSecretHosts } from '../secrets.ts'
import { defineStepRunner, type StepContext } from './index.ts'
import { listOf, membersOf } from './people.ts' // TES-857

const MAX_RESPONSE = 256 * 1024
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']
/** Headers a step may not set (Separe owns them, or they would break the request). */
const RESERVED = /^(host|content-length|transfer-encoding|connection|idempotency-key|separe-.*)$/i

const allowPrivate = (ctx: StepContext) => allowPrivateNetwork(ctx.app.config.publicUrl)

function headersOf(v: unknown): Record<string, string> {
  if (v === undefined || v === null) return {}
  if (!isObj(v)) throw new SepareError(422, 'invalid_input', 'headers must be an object of strings')
  const out: Record<string, string> = {}
  for (const [k, x] of Object.entries(v)) {
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/.test(k)) throw new SepareError(422, 'invalid_input', `Invalid header name ${JSON.stringify(k)}`)
    if (RESERVED.test(k)) continue
    const s = String(x)
    if (/[\r\n]/.test(s)) throw new SepareError(422, 'invalid_input', `Header ${k} contains a line break`)
    out[k.toLowerCase()] = s.slice(0, 8192)
  }
  return out
}

function urlOf(v: unknown, query?: unknown): string {
  if (typeof v !== 'string' || !v) throw new SepareError(422, 'invalid_input', 'url must be an http(s) URL')
  let u: URL
  try { u = new URL(v) } catch { throw new SepareError(422, 'invalid_url', 'url is not a valid URL') }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new SepareError(422, 'invalid_url', 'Only http(s) URLs are allowed')
  if (isObj(query)) for (const [k, x] of Object.entries(query)) if (x !== undefined && x !== null) u.searchParams.set(k, typeof x === 'object' ? JSON.stringify(x) : String(x))
  return u.toString()
}

/** Parse a response body: JSON when it says so (or looks like it), text otherwise. */
function bodyOf(buf: Buffer, contentType: string | undefined): unknown {
  const t = buf.toString('utf8')
  if (/json/i.test(contentType ?? '') || /^\s*[[{]/.test(t)) { try { return JSON.parse(t) } catch { /* text */ } }
  return t
}

const keepHeaders = (h: Record<string, string>) => Object.fromEntries(Object.entries(h).filter(([k]) => /^(content-type|location|retry-after|etag|x-request-id|request-id)$/i.test(k)))

defineStepRunner('http.request', async (ctx, input) => {
  const secrets = secretsIn(input)
  const raw = reveal(input) as Record<string, unknown>
  const method = String(raw.method ?? (raw.json !== undefined || raw.body !== undefined ? 'POST' : 'GET')).toUpperCase()
  if (!METHODS.includes(method)) throw new SepareError(422, 'invalid_input', `method must be one of ${METHODS.join(', ')}`)
  const url = urlOf(raw.url, raw.query)
  assertSecretHosts(secrets, url, 'http.request') // TES-450
  const headers: Record<string, string> = { 'user-agent': 'Separe-Automations/1', ...headersOf(raw.headers), 'idempotency-key': ctx.idempotencyKey }
  let body: string | undefined
  if (raw.json !== undefined) { body = JSON.stringify(raw.json); headers['content-type'] ??= 'application/json' }
  else if (raw.body !== undefined && raw.body !== null) body = typeof raw.body === 'string' ? raw.body : JSON.stringify(raw.body)
  if (body !== undefined && Buffer.byteLength(body) > 1024 * 1024) throw new SepareError(422, 'payload_too_large', 'http.request bodies are limited to 1 MB')
  const timeoutMs = Math.min(Math.max(Number(raw.timeoutSeconds ?? 30), 1), 30) * 1000
  let res
  try {
    res = await outboundRequest(url, { method, headers, body, timeoutMs, maxBytes: MAX_RESPONSE, allowPrivate: allowPrivate(ctx), maxRedirects: method === 'GET' || method === 'HEAD' ? 3 : 0 })
  } catch (e) {
    const err = e instanceof SepareError ? e : new SepareError(502, 'http_unreachable', `Request failed: ${(e as Error).message}`, { hint: 'Check the URL; the step retries when retry.attempts is set' })
    throw new SepareError(err.status, err.code, scrubSecrets(err.message, secrets), { details: scrubSecrets(err.details, secrets), hint: err.hint })
  }
  const output = scrubSecrets({ status: res.status, headers: keepHeaders(res.headers), body: bodyOf(res.body, res.headers['content-type']) }, secrets)
  if (res.status >= 400 && raw.failOnStatus !== false) {
    throw new SepareError(res.status >= 500 || res.status === 429 || res.status === 408 ? 502 : 422, 'http_error', `HTTP ${res.status} from ${new URL(url).host}`, {
      details: output, hint: res.status >= 500 || res.status === 429 ? 'The remote side failed; set retry on the step to try again with backoff' : 'Check the request (url, headers, body); failOnStatus: false keeps the run going',
    })
  }
  return output
}, { mock: (input) => ({ status: 200, headers: {}, body: null, mocked: true, request: { method: input.method ?? 'GET', url: input.url } }) })

defineStepRunner('webhook.send', async (ctx, input) => {
  const secrets = secretsIn(input)
  const raw = reveal(input) as Record<string, unknown>
  if (typeof raw.secret !== 'string' || raw.secret.length < 8) throw new SepareError(422, 'invalid_input', 'webhook.send needs with.secret (at least 8 characters, usually { "secret": "NAME" })', { hint: 'Store it with PUT /v1/projects/:pid/automation-secrets/NAME' })
  const url = urlOf(raw.url)
  assertSecretHosts(secrets, url, 'webhook.send') // TES-450: the signing secret too (signatures of chosen payloads)
  const body = JSON.stringify(raw.payload ?? null)
  if (Buffer.byteLength(body) > 1024 * 1024) throw new SepareError(422, 'payload_too_large', 'webhook.send payloads are limited to 1 MB')
  const headers: Record<string, string> = {
    ...headersOf(raw.headers), 'content-type': 'application/json', 'user-agent': 'Separe-Webhooks/1', 'idempotency-key': ctx.idempotencyKey,
    'separe-project-id': ctx.ctx.project.id, 'separe-automation-id': ctx.run.automationId, 'separe-run-id': ctx.run.id, 'separe-signature': signBody(raw.secret, body),
  }
  let res
  try { res = await outboundRequest(url, { method: 'POST', headers, body, timeoutMs: 10_000, maxBytes: 64 * 1024, allowPrivate: allowPrivate(ctx), maxRedirects: 0 }) } catch (e) {
    if (e instanceof SepareError) throw new SepareError(e.status, e.code, scrubSecrets(e.message, secrets))
    throw new SepareError(502, 'http_unreachable', scrubSecrets(`Webhook failed: ${(e as Error).message}`, secrets))
  }
  if (res.status < 200 || res.status >= 300) throw new SepareError(502, 'http_error', `HTTP ${res.status} from ${new URL(url).host}`, { details: scrubSecrets({ status: res.status, body: res.body.toString('utf8').slice(0, 2000) }, secrets) })
  return { status: res.status }
}, { mock: () => ({ status: 200, mocked: true }) })

defineStepRunner('email.send', async (ctx, input) => {
  assertNoSecrets(input, 'email.send')
  const to = recipientsOf(ctx, input.to)
  if (!to.length) throw new SepareError(422, 'no_recipients', 'Nobody to email: the roles have no active members and no address was given', { details: { to: input.to ?? null }, hint: 'Pick roles that have members, members of this project, or email addresses' })
  if (to.length > MAX_EMAILS) throw new SepareError(422, 'invalid_input', `email.send sends to at most ${MAX_EMAILS} recipients; this step names ${to.length}`, { hint: 'Narrow the roles, or post to a channel instead' })
  const subject = String(input.subject ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200)
  if (!subject) throw new SepareError(422, 'invalid_input', 'email.send needs with.subject')
  const button = isObj(input.button) && typeof input.button.url === 'string' && /^https?:\/\//.test(input.button.url) ? { label: String(input.button.label ?? 'Open').slice(0, 80), url: input.button.url } : undefined
  // WS-N: the project pipeline (settings, sandbox, suppressions, log, retries). The key is stable across attempts of this
  // step, so a retried step returns the messages it already queued instead of mailing twice.
  const email = ctx.app.email
  const pid = ctx.ctx.project.id
  const brand = email.brand(pid)
  let sent = 0, failed = 0, queued = 0, suppressed = 0
  let transport = ''
  const errors: { message: string; hint?: string }[] = []
  const messages: { id: string; to: string; status: string }[] = []
  for (const addr of to) {
    const msg = automationEmail({ to: addr, subject, heading: typeof input.heading === 'string' ? input.heading.slice(0, 200) : subject, text: typeof input.text === 'string' ? input.text.slice(0, 20_000) : '', button, project: ctx.ctx.project.name, automation: ctx.def.title, brand })
    const r = await email.send({ projectId: pid, source: 'automation', ref: { automationId: ctx.run.automationId, runId: ctx.run.id, stepId: ctx.step.id, ...(ctx.run.iteration ? { iteration: ctx.run.iteration } : {}) }, message: msg, idempotencyKey: `${ctx.stableKey}:${addr.toLowerCase()}` })
    transport = r.provider
    messages.push({ id: r.id, to: addr, status: r.status })
    if (r.status === 'sent' || r.status === 'captured' || r.status === 'delivered') sent++
    else if (r.status === 'queued') queued++
    else if (r.status === 'suppressed') suppressed++
    else { failed++; errors.push({ message: r.error?.message ?? r.status, hint: r.error?.hint }) }
  }
  if (!sent && !queued && failed) throw new SepareError(502, 'email_failed', `The email could not be sent: ${errors[0]?.message ?? 'unknown error'}`, { details: { messages }, hint: errors[0]?.hint ?? 'Check Settings › Email › Delivery (or Server admin › Email when the project inherits); the email log shows each attempt' })
  return { sent, queued, failed, suppressed, transport, recipients: to, messages }
}, { mock: (input, ctx) => { let recipients: string[] = []; try { recipients = recipientsOf(ctx, input.to) } catch { /* shown when it runs */ } return { sent: 0, failed: 0, mocked: true, recipients } } })

const MAX_EMAILS = 50
/** TES-857: the addresses of `to`: { roles, users, emails } (members by role, members by id or email, addresses), or an address or a list. */
function recipientsOf(ctx: StepContext, v: unknown): string[] {
  const out: string[] = []
  if (isObj(v) && !Array.isArray(v)) {
    for (const u of membersOf(ctx, v)) out.push(u.email)
    out.push(...listOf(v.emails))
  } else out.push(...listOf(v))
  const seen = new Set<string>()
  const list = out.filter((x) => { const k = x.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true })
  const bad = list.filter((x) => !isEmail(x))
  if (bad.length) throw new SepareError(422, 'invalid_email', `Not an email address: ${bad[0]}`, { hint: 'Check the address, or the value it is read from' })
  return list
}
