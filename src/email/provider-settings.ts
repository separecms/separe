// The rules email settings share, whoever saves them: the server and organizations (src/email/instance.ts,
// src/email/organization.ts) and projects (src/email/settings.ts). Each of those keeps its own fields and names; how a
// host, a sender, a provider or a credential is read is decided here once.
//
// Credentials are pasted values, on every level. An environment reference ("env:NAME") is refused: organization and
// project administrators are not the server's operator, and a variable they name would go out as a password to a mail
// server of their choice. The server has none either: Server admin › Email is the only source of its transport.
//
// The rules apply when settings are saved. Stored settings are never read through them, so older ones still load.
import { isIP } from 'node:net'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { isLinkLocalAddress } from '../lib/outbound.ts'
import { API_TRANSPORTS, isEmail } from './mailer.ts'

/** The provider fields that every level stores in the same shape. */
export interface ProviderFields {
  postmark: { stream: string }
  ses: { region: string; accessKeyId: string | null; configurationSet: string | null }
  mailgun: { domain: string | null; region: 'us' | 'eu' }
}
/** The SMTP fields that every level stores in the same shape. */
interface SmtpFields { host: string | null; port: number | null; authMethod: 'PLAIN' | 'LOGIN' | null }

/** The credential an API provider cannot send without. */
const REQUIRED_SECRET: Record<string, string> = { resend: 'resend.apiKey', postmark: 'postmark.serverToken', ses: 'ses.secretAccessKey', mailgun: 'mailgun.apiKey', sendgrid: 'sendgrid.apiKey', brevo: 'brevo.apiKey' }

/** "[::1]" → "::1": the form net.connect and isIP take. */
export const bareHost = (host: string): string => host.replace(/^\[|\]$/g, '')
/** A literal link-local address (cloud metadata). A host name is checked when it connects (linkLocalGuardedLookup). */
export const isLinkLocalHost = (host: string): boolean => isIP(bareHost(host)) !== 0 && isLinkLocalAddress(bareHost(host))

/** Stored JSON merged over the defaults: unknown keys are dropped, new fields appear with their defaults. */
export function mergeStored<T extends object>(defaults: T, stored: unknown): T {
  const d = defaults as Record<string, unknown>
  if (!isObj(stored)) return defaults
  for (const [k, v] of Object.entries(stored)) {
    if (!(k in d)) continue
    d[k] = isObj(d[k]) && isObj(v) ? { ...(d[k] as object), ...v } : v
  }
  return defaults
}

/** What `kind` cannot send without (empty = complete); `secrets` has the credentials that will be in effect. */
export function missingProviderFields(kind: string, s: ProviderFields & { smtp: { host: string | null } }, smtpLogin: { user: string | null; secret: string }, secrets: Record<string, unknown>): string[] {
  const out: string[] = []
  const need = API_TRANSPORTS.includes(kind) ? REQUIRED_SECRET[kind] : undefined
  if (need && !secrets[need]) out.push(need)
  if (kind === 'smtp' && !s.smtp.host) out.push('smtp.host')
  if (kind === 'smtp' && smtpLogin.user && !secrets[smtpLogin.secret]) out.push(smtpLogin.secret)
  if (kind === 'ses' && !s.ses.accessKeyId) out.push('ses.accessKeyId')
  if (kind === 'mailgun' && !s.mailgun.domain) out.push('mailgun.domain')
  return out
}

/** `secretFields`: the credential fields per provider of this level. `hint`: where its settings are read (the default hint). */
export interface ReaderRules { secretFields: Record<string, string[]>; hint: string }

/** Reads one PATCH body. Credentials found on the way are collected in `secrets` (null removes one), to be sealed apart. */
export class SettingsReader {
  readonly body: Record<string, unknown>
  readonly secrets: Record<string, string | null> = {}
  #rules: ReaderRules

  constructor(body: unknown, rules: ReaderRules) {
    this.#rules = rules
    if (!isObj(body)) throw this.invalid('(body)', 'send a JSON object')
    this.body = body
  }

  invalid(field: string, message: string, hint?: string): SepareError {
    return new SepareError(422, 'invalid_email_settings', `${field}: ${message}`, { details: { field }, hint: hint ?? `${this.#rules.hint} shows the current settings; docs/self-hosting/email.md explains each field` })
  }

  // ---------------------------------------------------------------- values
  str(field: string, v: unknown, max = 500): string | null {
    if (v === null || v === undefined || v === '') return null
    if (typeof v !== 'string') throw this.invalid(field, 'must be a string')
    this.#oneLine(field, v)
    if (v.length > max) throw this.invalid(field, `is longer than ${max} characters`)
    return v.trim() || null
  }
  /** Values end up in SMTP commands and HTTP headers. */
  #oneLine(field: string, v: string) {
    if (/[\r\n\0]/.test(v)) throw this.invalid(field, 'must not contain line breaks', 'Paste the value as one line')
  }
  int(field: string, v: unknown, min: number, max: number, hint?: string): number {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw this.invalid(field, `must be an integer from ${min} to ${max}`, hint)
    return v
  }
  bool(field: string, v: unknown): boolean {
    if (typeof v !== 'boolean') throw this.invalid(field, 'must be true or false')
    return v
  }
  /** "Name <a@b.c>" or "a@b.c". */
  address(field: string, v: unknown): string | null {
    const s = this.str(field, v, 320)
    if (s === null) return null
    const m = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(s)
    const addr = m ? m[2] : s
    if (!isEmail(addr) || (m && /[<>"]/.test(m[1].replace(/^"|"$/g, '')))) throw this.invalid(field, `${JSON.stringify(s)} is not an email address`, 'e.g. "Acme <hello@acme.com>" or hello@acme.com')
    return s
  }
  /** A host name or IP address of a mail server. Private ones are the caller's policy; link-local ones are never one. */
  host(field: string, v: unknown): string | null {
    const h = this.str(field, v, 253)
    if (h && !/^[A-Za-z0-9.-]+$|^\[?[0-9a-fA-F:.]+\]?$/.test(h)) throw this.invalid(field, 'must be a host name or an IP address', 'e.g. smtp.example.com (no scheme, no port)')
    if (h && isLinkLocalHost(h)) throw this.invalid(field, 'is a link-local address (cloud metadata)', 'Use the address of a mail server')
    return h
  }

  // ---------------------------------------------------------------- sections
  /** Refuse keys that are not settings of `name`. */
  only(name: string, v: Record<string, unknown>, keys: string[]) {
    for (const k of Object.keys(v)) if (!keys.includes(k)) throw this.invalid(`${name}.${k}`, 'is not a setting', `${name} takes ${[...keys, ...(this.#rules.secretFields[name] ?? [])].join(', ')}`)
  }
  /** The object `body[name]` with only `keys`, or undefined when it was not sent. Its inline credentials move to `secrets`. */
  section(name: string, keys: string[]): Record<string, unknown> | undefined {
    const v = this.body[name]
    if (v === undefined) return undefined
    if (!isObj(v)) throw this.invalid(name, 'must be an object')
    const rest = { ...v }
    for (const f of this.#rules.secretFields[name] ?? []) if (f in rest) { this.#secret(`${name}.${f}`, rest[f]); delete rest[f] }
    this.only(name, rest, keys)
    return rest
  }
  /** The shared SMTP fields, applied to `target`. `keys`: the fields the level adds (returned for it to read). */
  smtp(target: SmtpFields, keys: string[]): Record<string, unknown> | undefined {
    const v = this.section('smtp', ['host', 'port', 'authMethod', ...keys])
    if (!v) return undefined
    if (v.host !== undefined) target.host = this.host('smtp.host', v.host)
    if (v.port !== undefined) target.port = v.port === null ? null : this.int('smtp.port', v.port, 1, 65535, '587 (STARTTLS), 465 (TLS), 25 or 1025 (local relay)')
    if (v.authMethod !== undefined) {
      if (v.authMethod !== null && v.authMethod !== 'PLAIN' && v.authMethod !== 'LOGIN') throw this.invalid('smtp.authMethod', 'must be PLAIN, LOGIN or null')
      target.authMethod = v.authMethod
    }
    return v
  }
  /** The shared fields of the API providers, applied to `target`. `sesKeys`: SES fields the level adds (returned for it to read). */
  providers(target: ProviderFields, sesKeys: string[] = []): { ses?: Record<string, unknown> } {
    for (const p of ['resend', 'brevo']) this.section(p, []) // credentials only
    const postmark = this.section('postmark', ['stream'])
    if (postmark?.stream !== undefined) target.postmark.stream = this.str('postmark.stream', postmark.stream, 100) ?? 'outbound'
    const ses = this.section('ses', ['region', 'accessKeyId', 'configurationSet', ...sesKeys])
    if (ses?.region !== undefined) {
      const r = this.str('ses.region', ses.region, 40)
      if (!r || !/^[a-z]{2}(-[a-z]+)+-\d$/.test(r)) throw this.invalid('ses.region', 'must be an AWS region', 'e.g. eu-central-1')
      target.ses.region = r
    }
    if (ses?.accessKeyId !== undefined) target.ses.accessKeyId = this.str('ses.accessKeyId', ses.accessKeyId, 128)
    if (ses?.configurationSet !== undefined) target.ses.configurationSet = this.str('ses.configurationSet', ses.configurationSet, 64)
    const mailgun = this.section('mailgun', ['domain', 'region'])
    if (mailgun?.domain !== undefined) {
      const d = this.str('mailgun.domain', mailgun.domain, 253)
      if (d && !/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(d)) throw this.invalid('mailgun.domain', 'must be a domain name', 'e.g. mg.example.com')
      target.mailgun.domain = d
    }
    if (mailgun?.region !== undefined) {
      if (mailgun.region !== 'us' && mailgun.region !== 'eu') throw this.invalid('mailgun.region', 'must be "us" or "eu"')
      target.mailgun.region = mailgun.region
    }
    return { ses }
  }

  // ---------------------------------------------------------------- credentials
  /** `body.secrets`: credentials by name ({ "resend.apiKey": "…" | null }). */
  credentials() {
    if (this.body.secrets === undefined) return
    const names = Object.entries(this.#rules.secretFields).flatMap(([p, fs]) => fs.map((f) => `${p}.${f}`))
    if (!isObj(this.body.secrets)) throw this.invalid('secrets', 'must be an object of credential names', `Credentials: ${names.join(', ')}`)
    for (const [k, v] of Object.entries(this.body.secrets)) {
      if (!names.includes(k)) throw this.invalid(`secrets.${k}`, 'is not a credential', `Credentials: ${names.join(', ')}`)
      this.#secret(k, v)
    }
  }
  #secret(name: string, v: unknown) {
    const field = `secrets.${name}`
    if (v === null || v === '') { this.secrets[name] = null; return }
    if (typeof v !== 'string') throw this.invalid(field, 'must be a string (or null to remove it)')
    if (v.length > 8192) throw this.invalid(field, 'is longer than 8192 characters')
    this.#oneLine(field, v)
    if (/^\s*env:/.test(v)) throw this.invalid(field, 'environment references (env:NAME) are not accepted for email credentials', 'Paste the value itself: it is stored encrypted with SEPARE_SECRET_KEY and never shown again')
    this.secrets[name] = v
  }
  /**
   * The stored SMTP password goes only to the host it was saved for: pointing smtp.host at another server without sending
   * the password again removes it, so whoever may change the settings cannot redirect it to a server of their own (in
   * saved settings or in a test with draft settings).
   */
  dropPasswordOfOtherHost(name: string, before: string | null, after: string | null) {
    if (before && after !== before && !(name in this.secrets)) this.secrets[name] = null
  }
}
