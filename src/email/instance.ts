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
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { nowIso } from '../lib/ids.ts'
import { decryptSecret, isEncrypted } from '../lib/secrets.ts'
import { guardedFetch, linkLocalGuardedLookup } from '../lib/outbound.ts'
import { signV4, sha256hex } from '../dataops/targets/sigv4.ts'
import {
  type EmailTransport, EmailSendError, CaptureTransport, LogTransport, SmtpTransport, ResendTransport, PostmarkTransport, SesTransport,
  MailgunTransport, SendgridTransport, BrevoTransport, API_TRANSPORTS, assertSendableCredentials, testApiUrl, formatFrom,
} from './mailer.ts'
import { smtpVerify, newSmtpProgress, type SmtpOptions } from './smtp.ts'
import { KIND_LABEL, domainOfAddress, explainSmtpError, localSteps, providerVerifySteps, smtpSteps, verdictOf, type CheckStep } from './check.ts'
import { SettingsReader, bareHost, isLinkLocalHost, mergeStored, missingProviderFields, type ProviderFields } from './provider-settings.ts'
import { senderProvenAt } from './store.ts'
import { sealSecrets, type StoredSecrets } from '../lib/secrets.ts'
import { headerCredentials, hideCredentials } from '../lib/redact.ts'

export const META_KEY = 'instance.email'
const INSTANCE_KINDS = ['smtp', 'capture', 'log', ...API_TRANSPORTS] as const
export type InstanceKind = (typeof INSTANCE_KINDS)[number]
const SMTP_SECURITY = ['starttls', 'tls', 'none'] as const
export type SmtpSecurity = (typeof SMTP_SECURITY)[number]
const DEFAULT_FROM = 'Separe <no-reply@localhost>'

export interface InstanceEmailSettings extends ProviderFields {
  kind: InstanceKind
  /** Display name of the sender ("Acme CMS"). */
  fromName: string | null
  fromAddress: string | null
  replyTo: string | null
  smtp: { host: string | null; port: number | null; security: SmtpSecurity; username: string | null; timeoutSeconds: number; authMethod: 'PLAIN' | 'LOGIN' | null }
}

/** Credentials per kind, stored sealed under "<kind>.<field>"; write-only. */
export const INSTANCE_SECRET_FIELDS: Record<string, string[]> = {
  smtp: ['password'], resend: ['apiKey'], postmark: ['serverToken'], ses: ['secretAccessKey'], mailgun: ['apiKey'], sendgrid: ['apiKey'], brevo: ['apiKey'],
}
const INSTANCE_SECRET_KEYS = Object.entries(INSTANCE_SECRET_FIELDS).flatMap(([k, fs]) => fs.map((f) => `${k}.${f}`))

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
export const withInstanceDefaults = (stored: unknown, kind: InstanceKind = 'log'): InstanceEmailSettings => mergeStored(defaultSettings(kind), stored)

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
/**
 * Apply a PUT body to the current settings. Credentials come inline (`smtp: { password }`, `resend: { apiKey }`) or in
 * `secrets: { "smtp.password": "…" | null }`; they are returned apart, to be sealed.
 */
export function applyInstancePatch(current: InstanceEmailSettings, raw: unknown): { settings: InstanceEmailSettings; secrets: Record<string, string | null>; fields: string[] } {
  const r = new SettingsReader(raw, { secretFields: INSTANCE_SECRET_FIELDS, hint: 'GET /v1/instance/email' })
  const { body } = r
  const s = JSON.parse(JSON.stringify(current)) as InstanceEmailSettings
  const known = ['kind', 'fromName', 'fromAddress', 'replyTo', 'smtp', 'postmark', 'ses', 'mailgun', 'resend', 'sendgrid', 'brevo', 'secrets']
  for (const k of Object.keys(body)) if (!known.includes(k)) throw r.invalid(k, 'is not an email setting', `Settings: ${known.join(', ')} (and dryRun, verify, testTo)`)
  if (body.kind !== undefined) {
    if (!(INSTANCE_KINDS as readonly string[]).includes(body.kind as string)) throw r.invalid('kind', `must be one of ${INSTANCE_KINDS.join(', ')}`)
    s.kind = body.kind as InstanceKind
  }
  if (body.fromName !== undefined) {
    const n = r.str('fromName', body.fromName, 100)
    if (n && /[<>"@]/.test(n)) throw r.invalid('fromName', 'must not contain <, >, " or @', 'The display name only, e.g. Acme CMS; the address goes in fromAddress')
    s.fromName = n
  }
  if (body.fromAddress !== undefined) {
    const a = r.address('fromAddress', body.fromAddress)
    if (a && /[<>]/.test(a)) throw r.invalid('fromAddress', 'must be a bare address', 'e.g. cms@example.com; the name goes in fromName')
    s.fromAddress = a
  }
  if (body.replyTo !== undefined) s.replyTo = r.address('replyTo', body.replyTo)
  const smtp = r.smtp(s.smtp, ['security', 'username', 'timeoutSeconds'])
  if (smtp?.security !== undefined) {
    if (!(SMTP_SECURITY as readonly string[]).includes(smtp.security as string)) throw r.invalid('smtp.security', `must be one of ${SMTP_SECURITY.join(', ')}`, 'starttls for port 587, tls for port 465, none for a relay on a trusted network')
    s.smtp.security = smtp.security as SmtpSecurity
  }
  if (smtp?.username !== undefined) s.smtp.username = r.str('smtp.username', smtp.username, 320)
  if (smtp?.timeoutSeconds !== undefined) s.smtp.timeoutSeconds = r.int('smtp.timeoutSeconds', smtp.timeoutSeconds, 1, 120)
  if (s.kind === 'smtp') r.host('smtp.host', s.smtp.host) // also a stored host the patch leaves alone: nothing sends through it
  r.providers(s)
  r.section('sendgrid', [])
  r.credentials()
  r.dropPasswordOfOtherHost('smtp.password', current.smtp.host, s.smtp.host)
  return { settings: s, secrets: r.secrets, fields: Object.keys(body).filter((k) => k !== 'secrets') }
}

/** What the kind cannot send without (empty = complete). `plain` = the credentials that will be in effect. */
export function missingFor(s: InstanceEmailSettings, plain: Record<string, string>): string[] {
  const out = missingProviderFields(s.kind, s, { user: s.smtp.username, secret: 'smtp.password' }, plain)
  if (API_TRANSPORTS.includes(s.kind) && !s.fromAddress) out.push('fromAddress')
  return out
}

// ------------------------------------------------------------------------------------------------ transports
/** 0.22 (TES-333): `net.lookup` replaces the lookup that refuses only link-local addresses (organization transports pass the SSRF guard). */
export interface NetOptions { lookup?: SmtpOptions['lookup'] }

function smtpOptions(s: InstanceEmailSettings, plain: Record<string, string>, net: NetOptions = {}): SmtpOptions {
  const tls = s.smtp.security === 'tls'
  return {
    host: bareHost(s.smtp.host!), port: s.smtp.port ?? (tls ? 465 : 587), secure: tls, starttls: s.smtp.security === 'starttls', requireTls: s.smtp.security !== 'none',
    user: s.smtp.username ?? undefined, pass: plain['smtp.password'], ...(s.smtp.authMethod ? { authMethod: s.smtp.authMethod } : {}),
    timeoutMs: s.smtp.timeoutSeconds * 1000, lookup: net.lookup ?? linkLocalGuardedLookup,
  }
}

/** A stored host saved before link-local addresses were refused on every level: it is never connected to. */
export const linkLocalHostError = (host: string) => new EmailSendError(`The SMTP host ${host} is a link-local address (cloud metadata)`, { code: 'email_host_blocked', permanent: true, hint: 'Link-local addresses are never reachable. Use the address of a mail server' })

/** The transport a complete setting describes. Throws EmailSendError (`email_not_configured`) when something is missing. */
export function buildTransport(s: InstanceEmailSettings, plain: Record<string, string>, net: NetOptions = {}, where = 'Server admin › Email'): EmailTransport {
  const missing = missingFor(s, plain)
  if (missing.length) throw new EmailSendError(`The ${KIND_LABEL[s.kind] ?? s.kind} settings are incomplete: ${missing.join(', ')}`, { code: 'email_not_configured', permanent: true, hint: `Set ${missing.join(', ')} in ${where}` })
  if (s.kind === 'smtp' && isLinkLocalHost(s.smtp.host!)) throw linkLocalHostError(s.smtp.host!)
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
  const hide = (l: string) => hideCredentials(l, headerCredentials(c.headers)) // TES-1017: a provider may repeat the key
  try { assertSendableCredentials(c.headers) } catch (e) { throw new SepareError(422, 'invalid_email_settings', (e as Error).message, { details: { field: 'secrets' }, hint: (e as EmailSendError).hint }) }
  trace(`> ${c.what}`)
  let res: Response
  try {
    res = await guardedFetch(c.url, { headers: c.headers, signal: AbortSignal.timeout(15_000) }, !!testApiUrl())
  } catch (e) {
    const said = hide((e as Error).message)
    trace(`! ${said}`)
    const v = providerVerifySteps(s.kind, { error: said }, ctx)
    throw transportInvalid(v.failure!.message, v.failure!.hint, { kind: s.kind, stage: 'connect', cause: 'unreachable', response: said, steps: v.steps, transcript })
  }
  // The whole answer for the steps (Resend's domain list), a shorter one for the transcript and details.
  const full = hide(await res.text()).slice(0, 200_000)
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
