// 0.19 (WS-Q): the instance email transport, configured in Server admin › Email (owner decision 2026-11-11). Like optional
// modules and plugins: stored in the admin database (the setting `instance.email`). Server admin › Email is its only source
// (TES-517: no environment variables).
//
//   1. The stored setting (kind, sender, per-kind fields; credentials sealed with SEPARE_SECRET_KEY).
//   2. Otherwise the default: `capture` (the dev inbox) on a loopback server, `log` elsewhere.
//
// Saving applies at once (no restart): the Mailer rebuilds its transport here, and other processes on the same
// database pick the change up within a few seconds (Mailer.refresh). Verify (`verify: true`) connects to the SMTP
// server (EHLO, STARTTLS, AUTH, QUIT) or calls the provider's cheapest authenticated endpoint; it never sends mail.
// SMTP hosts typed by an instance admin may be private (a relay on localhost is common); link-local addresses
// (cloud metadata) are always refused. Provider calls go through the outbound guard (src/lib/outbound.ts).
import { lookup as dnsLookup } from 'node:dns'
import { isIP } from 'node:net'
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { nowIso } from '../lib/ids.ts'
import { decryptSecret, isEncrypted } from '../lib/secrets.ts'
import { guardedFetch } from '../lib/outbound.ts'
import { signV4, sha256hex } from '../dataops/targets/sigv4.ts'
import {
  type EmailTransport, EmailSendError, CaptureTransport, LogTransport, SmtpTransport, ResendTransport, PostmarkTransport, SesTransport,
  MailgunTransport, SendgridTransport, BrevoTransport, API_TRANSPORTS, testApiUrl, formatFrom,
} from './mailer.ts'
import { smtpVerify, SmtpError, newSmtpProgress, type SmtpOptions } from './smtp.ts'
import { KIND_LABEL, domainOfAddress, explainSmtpError, localSteps, providerVerifySteps, smtpSteps, verdictOf, type CheckStep } from './check.ts'
import { checkAddress } from './settings.ts'
import { senderProvenAt } from './store.ts'
import { sealSecrets, type StoredSecrets } from '../lib/secrets.ts'

export const META_KEY = 'instance.email'
const INSTANCE_KINDS = ['smtp', 'capture', 'log', ...API_TRANSPORTS] as const
export type InstanceKind = (typeof INSTANCE_KINDS)[number]
const SMTP_SECURITY = ['starttls', 'tls', 'none'] as const
export type SmtpSecurity = (typeof SMTP_SECURITY)[number]
const DEFAULT_FROM = 'Separe <no-reply@localhost>'

export interface InstanceEmailSettings {
  kind: InstanceKind
  /** Display name of the sender ("Acme CMS"). */
  fromName: string | null
  fromAddress: string | null
  replyTo: string | null
  smtp: { host: string | null; port: number | null; security: SmtpSecurity; username: string | null; timeoutSeconds: number; authMethod: 'PLAIN' | 'LOGIN' | null }
  postmark: { stream: string }
  ses: { region: string; accessKeyId: string | null; configurationSet: string | null }
  mailgun: { domain: string | null; region: 'us' | 'eu' }
}

/** Credentials per kind, stored sealed under "<kind>.<field>"; write-only. */
export const INSTANCE_SECRET_FIELDS: Record<string, string[]> = {
  smtp: ['password'], resend: ['apiKey'], postmark: ['serverToken'], ses: ['secretAccessKey'], mailgun: ['apiKey'], sendgrid: ['apiKey'], brevo: ['apiKey'],
}
const INSTANCE_SECRET_KEYS = Object.entries(INSTANCE_SECRET_FIELDS).flatMap(([k, fs]) => fs.map((f) => `${k}.${f}`))
const REQUIRED_SECRET: Record<string, string> = { resend: 'resend.apiKey', postmark: 'postmark.serverToken', ses: 'ses.secretAccessKey', mailgun: 'mailgun.apiKey', sendgrid: 'sendgrid.apiKey', brevo: 'brevo.apiKey' }

export { KIND_LABEL } from './check.ts'


export function defaultSettings(kind: InstanceKind = 'log'): InstanceEmailSettings {
  return {
    kind, fromName: null, fromAddress: null, replyTo: null,
    smtp: { host: null, port: null, security: 'starttls', username: null, timeoutSeconds: 15, authMethod: null },
    postmark: { stream: 'outbound' },
    ses: { region: 'us-east-1', accessKeyId: null, configurationSet: null },
    mailgun: { domain: null, region: 'us' },
  }
}

/** Stored JSON merged over the defaults. */
export function withInstanceDefaults(stored: unknown, kind: InstanceKind = 'log'): InstanceEmailSettings {
  const d = defaultSettings(kind) as unknown as Record<string, unknown>
  if (!isObj(stored)) return d as unknown as InstanceEmailSettings
  for (const [k, v] of Object.entries(stored)) {
    if (!(k in d)) continue
    d[k] = isObj(d[k]) && isObj(v) ? { ...(d[k] as object), ...v } : v
  }
  return d as unknown as InstanceEmailSettings
}

// ------------------------------------------------------------------------------------------------ storage
interface StoredInstanceEmail { settings: InstanceEmailSettings; secrets: StoredSecrets; updatedAt: string; updatedBy: string | null }

function readStored(app: App): StoredInstanceEmail | null {
  const v = app.admin.settings.get<Partial<StoredInstanceEmail>>(META_KEY)
  if (!isObj(v)) return null
  return { settings: withInstanceDefaults(v.settings), secrets: isObj(v.secrets) ? { ...v.secrets } as StoredSecrets : {}, updatedAt: String(v.updatedAt ?? ''), updatedBy: v.updatedBy ?? null }
}
const writeStored = (app: App, v: StoredInstanceEmail | null) => app.admin.settings.set(META_KEY, v)
/** What tells one stored setting from the next (null: nothing stored). */
const storedVersion = (app: App): string | null => { const v = app.admin.settings.get<{ updatedAt?: string }>(META_KEY); return v ? String(v.updatedAt ?? '') : null }

interface Runtime { dev: boolean; applied: string | null | undefined }
const runtimes = new WeakMap<App, Runtime>()

/** The default kind when nothing is configured: the dev inbox on a development server, the server log otherwise. */
export const defaultKind = (app: App): InstanceKind => (runtimes.get(app)?.dev ? 'capture' : 'log')

/**
 * Hook the instance mailer up to the stored setting. Called once by the App after the identity service exists;
 * applies a stored setting right away.
 */
export function installInstanceEmail(app: App, o: { dev: boolean }) {
  const rt: Runtime = { dev: o.dev, applied: undefined }
  runtimes.set(app, rt)
  const mailer = app.identity.mailer
  // A setting saved by another process: the settings store sees the change, so this is one cached lookup per send.
  mailer.refresh = () => { if (storedVersion(app) !== rt.applied) applyInstanceEmail(app) }
  mailer.refresh()
}

/** Rebuild the instance mailer from the stored setting (or the default). */
function applyInstanceEmail(app: App) {
  const rt = runtimes.get(app)
  const mailer = app.identity.mailer
  if (!rt) return
  const stored = readStored(app)
  rt.applied = storedVersion(app)
  if (!stored) {
    // Nothing stored: the default. Leave a mailer alone that never had a stored setting (tests swap transports).
    if (mailer.origin === 'stored') {
      mailer.configured = rt.dev ? new CaptureTransport() : new LogTransport()
      mailer.from = DEFAULT_FROM
      mailer.replyTo = null
    }
    mailer.origin = 'default'
    return
  }
  const s = stored.settings
  try {
    mailer.configured = buildTransport(s, plainSecrets(stored.secrets))
  } catch (e) {
    const err = e instanceof EmailSendError ? e : new EmailSendError((e as Error).message, { code: 'email_not_configured', permanent: true })
    mailer.configured = new UnavailableTransport(s.kind, err)
  }
  mailer.from = senderOf(s)
  mailer.replyTo = s.replyTo
  mailer.origin = 'stored'
}

/** A stored setting that cannot be used (an undecryptable credential): every send fails with the reason. */
class UnavailableTransport implements EmailTransport {
  readonly name: string
  error: EmailSendError
  constructor(name: string, error: EmailSendError) { this.name = name; this.error = error }
  async send(): Promise<{ id?: string }> { throw this.error }
}

export function senderOf(s: Pick<InstanceEmailSettings, 'fromName' | 'fromAddress'>): string {
  if (!s.fromAddress) return DEFAULT_FROM
  return s.fromName ? formatFrom(`${s.fromName} <${s.fromAddress}>`) : s.fromAddress
}

/** Decrypt the stored credentials (a value that cannot be decrypted is left out and reported as a problem). */
export function plainSecrets(stored: StoredSecrets): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(stored)) {
    if (!v?.value) continue
    if (!isEncrypted(v.value)) { out[k] = v.value; continue }
    try { out[k] = decryptSecret(v.value) } catch {
      throw new EmailSendError(`The credential ${k} cannot be decrypted (was SEPARE_SECRET_KEY changed or removed?)`, { code: 'email_not_configured', permanent: true, hint: 'Enter the credential again in Server admin › Email' })
    }
  }
  return out
}

// ------------------------------------------------------------------------------------------------ validation
const invalid = (field: string, message: string, hint?: string) =>
  new SepareError(422, 'invalid_email_settings', `${field}: ${message}`, { details: { field }, hint: hint ?? 'GET /v1/instance/email shows the current settings; docs/self-hosting/email.md explains each field' })
const str = (field: string, v: unknown, max = 500): string | null => {
  if (v === null || v === undefined || v === '') return null
  if (typeof v !== 'string') throw invalid(field, 'must be a string')
  if (/[\r\n]/.test(v)) throw invalid(field, 'must not contain line breaks')
  if (v.length > max) throw invalid(field, `is longer than ${max} characters`)
  return v.trim() || null
}
const only = (name: string, v: Record<string, unknown>, keys: string[]) => {
  for (const k of Object.keys(v)) if (!keys.includes(k)) throw invalid(`${name}.${k}`, 'is not a setting', `${name} takes ${keys.join(', ')}`)
}
const isMetadataAddress = (ip: string) => /^169\.254\./.test(ip) || /^fe[89ab][0-9a-f]:/i.test(ip) || ip === '0.0.0.0' || /^fd00:ec2::/i.test(ip)

/**
 * Apply a PUT body to the current settings. Credentials come inline (`smtp: { password }`, `resend: { apiKey }`) or in
 * `secrets: { "smtp.password": "…" | null }`; they are returned apart, to be sealed.
 */
export function applyInstancePatch(current: InstanceEmailSettings, body: unknown): { settings: InstanceEmailSettings; secrets: Record<string, string | null>; fields: string[] } {
  if (!isObj(body)) throw invalid('(body)', 'send a JSON object')
  const s = JSON.parse(JSON.stringify(current)) as InstanceEmailSettings
  const secrets: Record<string, string | null> = {}
  const known = ['kind', 'fromName', 'fromAddress', 'replyTo', 'smtp', 'postmark', 'ses', 'mailgun', 'resend', 'sendgrid', 'brevo', 'secrets']
  for (const k of Object.keys(body)) if (!known.includes(k)) throw invalid(k, 'is not an email setting', `Settings: ${known.join(', ')} (and dryRun, verify, testTo)`)
  if (body.kind !== undefined) {
    if (!(INSTANCE_KINDS as readonly string[]).includes(body.kind as string)) throw invalid('kind', `must be one of ${INSTANCE_KINDS.join(', ')}`)
    s.kind = body.kind as InstanceKind
  }
  if (body.fromName !== undefined) {
    const n = str('fromName', body.fromName, 100)
    if (n && /[<>"@]/.test(n)) throw invalid('fromName', 'must not contain <, >, " or @', 'The display name only, e.g. Acme CMS; the address goes in fromAddress')
    s.fromName = n
  }
  if (body.fromAddress !== undefined) {
    const a = checkAddress('fromAddress', body.fromAddress)
    if (a && /[<>]/.test(a)) throw invalid('fromAddress', 'must be a bare address', 'e.g. cms@example.com; the name goes in fromName')
    s.fromAddress = a
  }
  if (body.replyTo !== undefined) s.replyTo = checkAddress('replyTo', body.replyTo)
  const section = (name: string): Record<string, unknown> | undefined => {
    const v = body[name]
    if (v === undefined) return undefined
    if (!isObj(v)) throw invalid(name, 'must be an object')
    const copy = { ...v }
    for (const f of INSTANCE_SECRET_FIELDS[name] ?? []) if (f in copy) { secrets[`${name}.${f}`] = copy[f] === null || copy[f] === '' ? null : (copy[f] as string); delete copy[f] }
    return copy
  }
  const smtp = section('smtp')
  if (smtp) {
    only('smtp', smtp, ['host', 'port', 'security', 'username', 'timeoutSeconds', 'authMethod'])
    if (smtp.host !== undefined) {
      const h = str('smtp.host', smtp.host, 253)
      if (h && !/^[A-Za-z0-9.-]+$|^\[?[0-9a-fA-F:.]+\]?$/.test(h)) throw invalid('smtp.host', 'must be a host name or an IP address', 'e.g. smtp.example.com (no scheme, no port)')
      if (h && isIP(h.replace(/^\[|\]$/g, '')) && isMetadataAddress(h.replace(/^\[|\]$/g, ''))) throw invalid('smtp.host', 'is a link-local address (cloud metadata)', 'Use the address of a mail server')
      s.smtp.host = h
    }
    if (smtp.port !== undefined) {
      if (smtp.port !== null && (typeof smtp.port !== 'number' || !Number.isInteger(smtp.port) || smtp.port < 1 || smtp.port > 65535)) throw invalid('smtp.port', 'must be an integer from 1 to 65535', '587 (STARTTLS), 465 (TLS), 25 or 1025 (local relay)')
      s.smtp.port = smtp.port as number | null
    }
    if (smtp.security !== undefined) {
      if (!(SMTP_SECURITY as readonly string[]).includes(smtp.security as string)) throw invalid('smtp.security', `must be one of ${SMTP_SECURITY.join(', ')}`, 'starttls for port 587, tls for port 465, none for a relay on a trusted network')
      s.smtp.security = smtp.security as SmtpSecurity
    }
    if (smtp.username !== undefined) s.smtp.username = str('smtp.username', smtp.username, 320)
    if (smtp.timeoutSeconds !== undefined) {
      if (typeof smtp.timeoutSeconds !== 'number' || !Number.isInteger(smtp.timeoutSeconds) || smtp.timeoutSeconds < 1 || smtp.timeoutSeconds > 120) throw invalid('smtp.timeoutSeconds', 'must be an integer from 1 to 120')
      s.smtp.timeoutSeconds = smtp.timeoutSeconds
    }
    if (smtp.authMethod !== undefined) {
      if (smtp.authMethod !== null && smtp.authMethod !== 'PLAIN' && smtp.authMethod !== 'LOGIN') throw invalid('smtp.authMethod', 'must be PLAIN, LOGIN or null')
      s.smtp.authMethod = smtp.authMethod as InstanceEmailSettings['smtp']['authMethod']
    }
  }
  for (const p of ['resend', 'sendgrid', 'brevo']) { const v = section(p); if (v) only(p, v, []) }
  const postmark = section('postmark')
  if (postmark) {
    only('postmark', postmark, ['stream'])
    if (postmark.stream !== undefined) s.postmark.stream = str('postmark.stream', postmark.stream, 100) ?? 'outbound'
  }
  const ses = section('ses')
  if (ses) {
    only('ses', ses, ['region', 'accessKeyId', 'configurationSet'])
    if (ses.region !== undefined) {
      const r = str('ses.region', ses.region, 40)
      if (!r || !/^[a-z]{2}(-[a-z]+)+-\d$/.test(r)) throw invalid('ses.region', 'must be an AWS region', 'e.g. eu-central-1')
      s.ses.region = r
    }
    if (ses.accessKeyId !== undefined) s.ses.accessKeyId = str('ses.accessKeyId', ses.accessKeyId, 128)
    if (ses.configurationSet !== undefined) s.ses.configurationSet = str('ses.configurationSet', ses.configurationSet, 64)
  }
  const mailgun = section('mailgun')
  if (mailgun) {
    only('mailgun', mailgun, ['domain', 'region'])
    if (mailgun.domain !== undefined) {
      const d = str('mailgun.domain', mailgun.domain, 253)
      if (d && !/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(d)) throw invalid('mailgun.domain', 'must be a domain name', 'e.g. mg.example.com')
      s.mailgun.domain = d
    }
    if (mailgun.region !== undefined) {
      if (mailgun.region !== 'us' && mailgun.region !== 'eu') throw invalid('mailgun.region', 'must be "us" or "eu"')
      s.mailgun.region = mailgun.region
    }
  }
  if (body.secrets !== undefined) {
    if (!isObj(body.secrets)) throw invalid('secrets', 'must be an object of credential names', `Credentials: ${INSTANCE_SECRET_KEYS.join(', ')}`)
    for (const [k, v] of Object.entries(body.secrets)) {
      if (!INSTANCE_SECRET_KEYS.includes(k)) throw invalid(`secrets.${k}`, 'is not a credential', `Credentials: ${INSTANCE_SECRET_KEYS.join(', ')}`)
      secrets[k] = v === null || v === '' ? null : (v as string)
    }
  }
  for (const [k, v] of Object.entries(secrets)) {
    if (v === null) continue
    if (typeof v !== 'string') throw invalid(`secrets.${k}`, 'must be a string (or null to remove it)')
    if (v.length > 8192) throw invalid(`secrets.${k}`, 'is longer than 8192 characters')
    if (/[\r\n]/.test(v)) throw invalid(`secrets.${k}`, 'must not contain line breaks')
  }
  // The stored SMTP password goes only to the host it was saved for: pointing smtp.host elsewhere without sending the
  // password again removes it (a stolen admin session cannot redirect it to a server of its own).
  if (current.smtp.host && s.smtp.host !== current.smtp.host && !('smtp.password' in secrets)) secrets['smtp.password'] = null
  const fields = Object.keys(body).filter((k) => k !== 'secrets')
  return { settings: s, secrets, fields }
}

/** What the kind cannot send without (empty = complete). `plain` = the credentials that will be in effect. */
export function missingFor(s: InstanceEmailSettings, plain: Record<string, string>): string[] {
  const out: string[] = []
  const need = REQUIRED_SECRET[s.kind]
  if (need && !plain[need]) out.push(need)
  if (s.kind === 'smtp' && !s.smtp.host) out.push('smtp.host')
  if (s.kind === 'smtp' && s.smtp.username && !plain['smtp.password']) out.push('smtp.password')
  if (s.kind === 'ses' && !s.ses.accessKeyId) out.push('ses.accessKeyId')
  if (s.kind === 'mailgun' && !s.mailgun.domain) out.push('mailgun.domain')
  if (API_TRANSPORTS.includes(s.kind) && !s.fromAddress) out.push('fromAddress')
  return out
}

// ------------------------------------------------------------------------------------------------ transports
/** DNS lookup for admin-typed SMTP hosts: private addresses are fine (local relays), link-local ones are not. */
function adminSmtpLookup(hostname: string, options: any, callback: (err: Error | null, address?: any, family?: number) => void) {
  dnsLookup(hostname, options, (err, address, family) => {
    if (err) return callback(err)
    const list = Array.isArray(address) ? address : [{ address, family }]
    const bad = list.find((a: { address: string }) => isMetadataAddress(a.address))
    if (bad) return callback(new SmtpError(`The SMTP host ${hostname} resolves to ${bad.address}, a link-local address; refusing to connect`))
    callback(null, address, family)
  })
}

/** 0.22 (TES-333): `net.lookup` replaces the admin lookup (organization transports pass the SSRF guard). */
export interface NetOptions { lookup?: SmtpOptions['lookup'] }

function smtpOptions(s: InstanceEmailSettings, plain: Record<string, string>, net: NetOptions = {}): SmtpOptions {
  const tls = s.smtp.security === 'tls'
  return {
    host: s.smtp.host!.replace(/^\[|\]$/g, ''), port: s.smtp.port ?? (tls ? 465 : 587), secure: tls, starttls: s.smtp.security === 'starttls', requireTls: s.smtp.security !== 'none',
    user: s.smtp.username ?? undefined, pass: plain['smtp.password'], ...(s.smtp.authMethod ? { authMethod: s.smtp.authMethod } : {}),
    timeoutMs: s.smtp.timeoutSeconds * 1000, lookup: net.lookup ?? adminSmtpLookup,
  }
}

/** The transport a complete setting describes. Throws EmailSendError (`email_not_configured`) when something is missing. */
export function buildTransport(s: InstanceEmailSettings, plain: Record<string, string>, net: NetOptions = {}, where = 'Server admin › Email'): EmailTransport {
  const missing = missingFor(s, plain)
  if (missing.length) throw new EmailSendError(`The ${KIND_LABEL[s.kind] ?? s.kind} settings are incomplete: ${missing.join(', ')}`, { code: 'email_not_configured', permanent: true, hint: `Set ${missing.join(', ')} in ${where}` })
  const api = testApiUrl()
  switch (s.kind) {
    case 'capture': return new CaptureTransport()
    case 'log': return new LogTransport()
    case 'smtp': return new SmtpTransport(smtpOptions(s, plain, net))
    case 'resend': return new ResendTransport(plain['resend.apiKey'], api)
    case 'postmark': return new PostmarkTransport(plain['postmark.serverToken'], s.postmark.stream, api)
    case 'ses': return new SesTransport({ region: s.ses.region, accessKeyId: s.ses.accessKeyId!, secretAccessKey: plain['ses.secretAccessKey'], configurationSet: s.ses.configurationSet ?? undefined, baseUrl: api })
    case 'mailgun': return new MailgunTransport(plain['mailgun.apiKey'], s.mailgun.domain!, s.mailgun.region, api)
    case 'sendgrid': return new SendgridTransport(plain['sendgrid.apiKey'], api)
    case 'brevo': return new BrevoTransport(plain['brevo.apiKey'], api)
  }
  throw new EmailSendError(`Unknown email kind ${s.kind}`, { code: 'email_not_configured', permanent: true })
}

// ------------------------------------------------------------------------------------------------ verify
// TES-396 (0.42) and TES-692: explainSmtpError and the causes live in src/email/check.ts with the step builders.
export { explainSmtpError, type EmailFailureCause } from './check.ts'

/**
 * TES-692: the answer of a connection check. `status` is the verdict of `steps` (ok, or warn when a step warns: the
 * connection works with a limit); `summary` says it in one sentence; `transcript` is the raw conversation.
 */
export interface VerifyResult { ok: true; kind: string; status: 'ok' | 'warn'; summary: string; steps: CheckStep[]; transcript: string[]; details: Record<string, unknown> }

const transportInvalid = (message: string, hint: string, details: Record<string, unknown>) => new SepareError(422, 'email_transport_invalid', message, { details, hint })
/** The verdict of steps that did not fail. */
const passed = (steps: CheckStep[]): 'ok' | 'warn' => (verdictOf(steps) === 'warn' ? 'warn' : 'ok')

/** The connection check of a local kind (dev inbox, server log): nothing to connect to. */
export function verifyLocal(kind: string): VerifyResult {
  return { ok: true, kind, status: 'ok', summary: kind === 'capture' ? 'The dev inbox needs no connection: emails stay in the log.' : 'The server log needs no connection: emails are printed, not delivered.', steps: localSteps(kind), transcript: [], details: {} }
}

/**
 * Check an SMTP server without sending: connect, EHLO, STARTTLS and AUTH, then QUIT. `security` and `from` only shape
 * the steps' words (the options decide what happens). Throws `422 email_transport_invalid` with the steps.
 */
export async function verifySmtp(o: SmtpOptions, security: SmtpSecurity, from: string | null): Promise<VerifyResult> {
  const transcript: string[] = []
  const trace = (l: string) => { if (transcript.length < 200) transcript.push(l) }
  const progress = newSmtpProgress()
  const port = o.port ?? (o.secure ? 465 : 587)
  const base = { host: o.host, port, security, user: o.user ?? null, from, send: false, progress }
  try {
    const r = await smtpVerify({ ...o, port, trace, progress })
    const { steps } = smtpSteps(base)
    const status = passed(steps)
    const warn = steps.find((s) => s.status === 'warn')
    return { ok: true, kind: 'smtp', status, steps, transcript, details: { host: o.host, port, encrypted: r.encrypted, auth: r.auth, greeting: r.greeting },
      summary: `Connected to ${o.host}:${port}${r.encrypted ? ' over TLS' : ' without encryption'}${r.auth ? `, logged in with AUTH ${r.auth}` : ', no login'}.${warn ? ` ${warn.message}` : ''}` }
  } catch (e) {
    const x = explainSmtpError(e, { host: o.host, port, security })
    const { steps } = smtpSteps({ ...base, error: e })
    throw transportInvalid(x.message, x.hint, { kind: 'smtp', stage: x.stage, cause: x.cause, response: String((e as Error)?.message ?? e).slice(0, 500), smtpCode: x.smtpCode, steps, transcript })
  }
}

/** Provider endpoints that prove a credential without sending (GET, authenticated, cheap). */
function providerCheck(s: InstanceEmailSettings, plain: Record<string, string>): { url: string; headers: Record<string, string>; what: string } {
  const api = testApiUrl()
  const base = (d: string) => (api || d).replace(/\/$/, '')
  switch (s.kind) {
    case 'resend': return { url: `${base('https://api.resend.com')}/domains`, headers: { authorization: `Bearer ${plain['resend.apiKey']}` }, what: 'GET /domains' }
    case 'postmark': return { url: `${base('https://api.postmarkapp.com')}/server`, headers: { 'x-postmark-server-token': plain['postmark.serverToken'], accept: 'application/json' }, what: 'GET /server' }
    case 'mailgun': return { url: `${base(s.mailgun.region === 'eu' ? 'https://api.eu.mailgun.net' : 'https://api.mailgun.net')}/v3/domains/${encodeURIComponent(s.mailgun.domain!)}`, headers: { authorization: `Basic ${Buffer.from(`api:${plain['mailgun.apiKey']}`).toString('base64')}` }, what: `GET /v3/domains/${s.mailgun.domain}` }
    case 'sendgrid': return { url: `${base('https://api.sendgrid.com')}/v3/scopes`, headers: { authorization: `Bearer ${plain['sendgrid.apiKey']}` }, what: 'GET /v3/scopes' }
    case 'brevo': return { url: `${base('https://api.brevo.com')}/v3/account`, headers: { 'api-key': plain['brevo.apiKey'], accept: 'application/json' }, what: 'GET /v3/account' }
    case 'ses': {
      const url = new URL(`${base(`https://email.${s.ses.region}.amazonaws.com`)}/v2/email/account`)
      const signed = signV4({ method: 'GET', host: url.host, path: url.pathname, headers: {}, payloadHash: sha256hex(''), region: s.ses.region, service: 'ses', credentials: { accessKeyId: s.ses.accessKeyId!, secretAccessKey: plain['ses.secretAccessKey'] } })
      const { host: _h, ...headers } = signed.headers
      return { url: url.toString(), headers, what: 'GET /v2/email/account' }
    }
  }
  throw new Error(`No check for ${s.kind}`)
}


/**
 * Check a setting without sending: SMTP connect, EHLO, STARTTLS and AUTH; providers: one authenticated GET. Throws
 * `422 email_transport_invalid` with the server's answer, a hint and the steps. Local kinds (capture, log) always pass.
 */
export async function verifyTransport(s: InstanceEmailSettings, plain: Record<string, string>, net: NetOptions = {}, provenAt: (domain: string | null) => string | null = () => null): Promise<VerifyResult> {
  const missing = missingFor(s, plain)
  if (missing.length) throw new SepareError(422, 'invalid_email_settings', `The ${KIND_LABEL[s.kind]} settings are incomplete: ${missing.join(', ')}`, { details: { field: missing[0], missing }, hint: `Set ${missing.join(', ')}` })
  if (s.kind === 'capture' || s.kind === 'log') return verifyLocal(s.kind)
  if (s.kind === 'smtp') return verifySmtp(smtpOptions(s, plain, net), s.smtp.security, s.fromAddress)
  return verifyProvider(s, plain, provenAt)
}

/** The provider check: one authenticated, read-only GET (providerCheck); the answer becomes the steps (src/email/check.ts). */
export async function verifyProvider(s: InstanceEmailSettings, plain: Record<string, string>, provenAt: (domain: string | null) => string | null = () => null): Promise<VerifyResult> {
  const transcript: string[] = []
  const trace = (l: string) => { if (transcript.length < 200) transcript.push(l) }
  const ctx = { from: s.fromAddress, mailgun: s.mailgun, ses: { region: s.ses.region }, provenAt: provenAt(domainOfAddress(s.fromAddress)) }
  const c = providerCheck(s, plain)
  trace(`> ${c.what}`)
  let res: Response
  try {
    res = await guardedFetch(c.url, { headers: c.headers, signal: AbortSignal.timeout(15_000) }, !!testApiUrl())
  } catch (e) {
    trace(`! ${(e as Error).message}`)
    const v = providerVerifySteps(s.kind, { error: (e as Error).message }, ctx)
    throw transportInvalid(v.failure!.message, v.failure!.hint, { kind: s.kind, stage: 'connect', cause: 'unreachable', response: (e as Error).message, steps: v.steps, transcript })
  }
  // The whole answer for the steps (Resend's domain list), a shorter one for the transcript and details.
  const full = (await res.text()).slice(0, 200_000)
  const text = full.slice(0, 1000)
  trace(`< ${res.status} ${text.slice(0, 300)}`)
  const v = providerVerifySteps(s.kind, { status: res.status, text: full }, ctx)
  if (!v.failure) return { ok: true, kind: s.kind, status: passed(v.steps), summary: v.summary, steps: v.steps, transcript, details: { status: res.status } }
  const f = v.failure
  throw transportInvalid(f.message, f.hint, { kind: s.kind, stage: f.cause === 'auth_failed' ? 'auth' : 'api', cause: f.cause, status: res.status, response: text, steps: v.steps, transcript })
}


// ------------------------------------------------------------------------------------------------ the API
export function describeInstanceSecrets(stored: StoredSecrets): Record<string, { set: boolean; hint: string | null; updatedAt: string | null }> {
  return Object.fromEntries(INSTANCE_SECRET_KEYS.map((k) => [k, stored[k] ? { set: true, hint: stored[k].hint, updatedAt: stored[k].updatedAt } : { set: false, hint: null, updatedAt: null }]))
}

/** GET /v1/instance/email. */
export function instanceEmailView(app: App) {
  const mailer = app.identity.mailer
  const stored = readStored(app)
  const dk = defaultKind(app)
  const source: 'stored' | 'default' = stored ? 'stored' : 'default'
  const settings = stored?.settings ?? defaultSettings(dk)
  const configured = mailer.configured
  const problem = configured instanceof UnavailableTransport ? { code: configured.error.code, message: configured.error.message, hint: configured.error.hint ?? null } : null
  return {
    source,
    settings,
    secrets: describeInstanceSecrets(stored?.secrets ?? {}),
    effective: { transport: mailer.transport.name, configured: configured.name, from: mailer.from, replyTo: mailer.replyTo, delivers: mailer.delivers },
    problem,
    defaultKind: dk,
    kinds: INSTANCE_KINDS.map((id) => ({ id, label: KIND_LABEL[id], api: API_TRANSPORTS.includes(id) })),
    updatedAt: stored?.updatedAt ?? null,
    updatedBy: stored?.updatedBy ?? null,
  }
}

/** What a change of email settings returns, for the instance and for an organization. */
export interface PutResult {
  settings: InstanceEmailSettings
  secrets: Record<string, string | null>
  fields: string[]
  /** The transport and sender of the new setting (for a test email). */
  transport: EmailTransport
  from: string
  replyTo: string | null
  verify: VerifyResult | null
  saved: boolean
}

/** Validate, optionally verify, and (unless dryRun) store and apply a change. */
export async function putInstanceEmail(app: App, body: Record<string, unknown>, o: { dryRun: boolean; verify: boolean; by: string | null }): Promise<PutResult> {
  const stored = readStored(app)
  const current = stored?.settings ?? defaultSettings(defaultKind(app))
  const { settings, secrets, fields } = applyInstancePatch(current, body)
  const kept = Object.fromEntries(Object.entries(stored?.secrets ?? {}).filter(([k]) => secrets[k] !== null && !(k in secrets)))
  let plain: Record<string, string>
  try { plain = plainSecrets(kept) } catch (e) { throw new SepareError(422, 'invalid_email_settings', (e as Error).message, { details: { field: 'secrets' }, hint: 'Enter the credential again (it was saved with another SEPARE_SECRET_KEY)' }) }
  for (const [k, v] of Object.entries(secrets)) if (typeof v === 'string') plain[k] = v
  const missing = missingFor(settings, plain)
  if (missing.length) throw new SepareError(422, 'invalid_email_settings', `The ${KIND_LABEL[settings.kind]} settings are incomplete: ${missing.join(', ')}`, { details: { field: missing[0], missing }, hint: `Set ${missing.join(', ')}; account emails need a complete setting` })
  const transport = buildTransport(settings, plain)
  // Seal before verifying, so a missing SEPARE_SECRET_KEY fails fast (and nothing is stored on a dry run).
  const sealed = o.dryRun ? null : sealSecrets(stored?.secrets ?? {}, secrets, nowIso())
  const verify = o.verify ? await verifyTransport(settings, plain, {}, (d) => senderProvenAt(app.admin.db, { level: 'server' }, settings.kind, d)) : null
  if (sealed) {
    // Credentials of other kinds are dropped: they are not used, and the stored setting stays small.
    const used = new Set(INSTANCE_SECRET_FIELDS[settings.kind]?.map((f) => `${settings.kind}.${f}`) ?? [])
    const secretsOut = Object.fromEntries(Object.entries(sealed).filter(([k]) => used.has(k)))
    let updatedAt = nowIso()
    if (stored?.updatedAt && updatedAt <= stored.updatedAt) updatedAt = new Date(Date.parse(stored.updatedAt) + 1).toISOString()
    writeStored(app, { settings, secrets: secretsOut, updatedAt, updatedBy: o.by })
    if (stored) noteTransportChange(app) // TES-537: a change (not the first setting) pauses step-up links for a day
    applyInstanceEmail(app)
  }
  return { settings, secrets, fields, transport, from: senderOf(settings), replyTo: settings.replyTo, verify, saved: !!sealed }
}

/** DELETE /v1/instance/email: back to the default (the dev inbox or the server log). */
export function resetInstanceEmail(app: App) {
  if (readStored(app)) noteTransportChange(app)
  writeStored(app, null)
  applyInstanceEmail(app)
}

/**
 * TES-537 (second review): when the instance transport last changed (not its first setting). Step-up confirmation links
 * are unavailable for STEP_UP_LINK_PAUSE_MS afterwards, so whoever re-points the server's email cannot confirm a change
 * with a link it receives itself. Sign-in links keep working.
 */
export const TRANSPORT_CHANGED_KEY = 'instance.email.changedAt'
export const STEP_UP_LINK_PAUSE_MS = 24 * 3600e3
const noteTransportChange = (app: App) => app.admin.settings.set(TRANSPORT_CHANGED_KEY, nowIso())
export function transportChangedWithin(app: App, ms = STEP_UP_LINK_PAUSE_MS): boolean {
  const v = app.admin.settings.get<string>(TRANSPORT_CHANGED_KEY)
  return typeof v === 'string' && Date.now() - Date.parse(v) < ms
}
