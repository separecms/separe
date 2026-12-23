// WS-N: per-project email settings. Plain settings are JSON; credentials are sealed with SEPARE_SECRET_KEY (AES-256-GCM,
// src/lib/secrets.ts), write-only (responses show { set, hint }) and never logged. Design: internal/email.md §2.
import { SepareError } from '../lib/errors.ts'
import { secretState, type SecretState, type StoredSecrets } from '../lib/secrets.ts'
import { isEmail } from './mailer.ts'
import { isObj } from '../lib/json.ts'

export const PROVIDERS = ['inherit', 'capture', 'log', 'smtp', 'resend', 'postmark', 'ses', 'mailgun', 'sendgrid', 'brevo'] as const
export type Provider = (typeof PROVIDERS)[number]
/** Providers whose delivery events Separe understands (POST /p/:pid/v1/email/events/:provider). */
export const EVENT_PROVIDERS = ['resend', 'postmark', 'ses', 'mailgun', 'sendgrid', 'brevo'] as const

/** Credential fields per provider (stored sealed under "<provider>.<field>"). */
const SECRET_FIELDS: Record<string, string[]> = {
  smtp: ['pass'], resend: ['apiKey', 'webhookSecret'], postmark: ['serverToken'], ses: ['secretAccessKey'],
  mailgun: ['apiKey', 'webhookSigningKey'], sendgrid: ['apiKey'], brevo: ['apiKey'],
}
export const SECRET_KEYS = Object.entries(SECRET_FIELDS).flatMap(([p, fs]) => fs.map((f) => `${p}.${f}`))
/** The credential a provider cannot send without. */
export const REQUIRED_SECRET: Record<string, string | undefined> = { resend: 'resend.apiKey', postmark: 'postmark.serverToken', ses: 'ses.secretAccessKey', mailgun: 'mailgun.apiKey', sendgrid: 'sendgrid.apiKey', brevo: 'brevo.apiKey' }

export interface EmailSettings {
  provider: Provider
  from: string | null
  replyTo: string | null
  smtp: { host: string | null; port: number | null; secure: boolean; user: string | null; requireTls: boolean | null; authMethod: 'PLAIN' | 'LOGIN' | null }
  postmark: { stream: string }
  /** topicArn (TES-303): the SNS topic allowed to post delivery events; other topics are refused. */
  ses: { region: string; accessKeyId: string | null; configurationSet: string | null; topicArn: string | null }
  mailgun: { domain: string | null; region: 'us' | 'eu' }
  sendgrid: { webhookPublicKey: string | null }
  /** Redirect every message to these addresses (the original recipients are named in a banner and a header). */
  sandbox: { enabled: boolean; to: string[] }
  /** Record the redacted SMTP/API transcript of every send until this time. */
  debug: { until: string | null }
  log: { storeBodies: boolean; bodyDays: number; retentionDays: number; maskRecipients: boolean }
  rateLimitPerHour: number
  /**
   * The look of emails: the button colour and the footer line. The name and the logo are the project's Brand
   * (src/branding/brand.ts). TES-959: `name` and `logoUrl` are values an older version stored here that could not move
   * to the Brand. They are present only while stored, stay in force, and can only be removed.
   */
  branding: { accentColor: string | null; footer: string | null; name?: string; logoUrl?: string }
  domain: { dkimSelector: string | null }
}


export const DEFAULT_EMAIL_SETTINGS: EmailSettings = {
  provider: 'inherit', from: null, replyTo: null,
  smtp: { host: null, port: null, secure: false, user: null, requireTls: null, authMethod: null },
  postmark: { stream: 'outbound' },
  ses: { region: 'us-east-1', accessKeyId: null, configurationSet: null, topicArn: null },
  mailgun: { domain: null, region: 'us' },
  sendgrid: { webhookPublicKey: null },
  sandbox: { enabled: false, to: [] },
  debug: { until: null },
  log: { storeBodies: false, bodyDays: 7, retentionDays: 30, maskRecipients: false },
  rateLimitPerHour: 500,
  branding: { accentColor: null, footer: null },
  domain: { dkimSelector: null },
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))
/** TES-959: branding keys that can be kept or removed, never set (the project's Brand has them). */
const STORED_BRANDING = ['name', 'logoUrl'] as const

/** Stored JSON merged over the defaults (new fields appear with their defaults). */
export function withDefaults(stored: unknown): EmailSettings {
  const d = clone(DEFAULT_EMAIL_SETTINGS) as unknown as Record<string, unknown>
  if (!isObj(stored)) return d as unknown as EmailSettings
  for (const [k, v] of Object.entries(stored)) {
    if (!(k in d)) continue
    d[k] = isObj(d[k]) && isObj(v) ? { ...(d[k] as object), ...v } : v
  }
  const branding = d.branding as Record<string, unknown>
  for (const k of STORED_BRANDING) if (!branding[k]) delete branding[k]
  return d as unknown as EmailSettings
}

const invalid = (field: string, message: string, hint?: string) =>
  new SepareError(422, 'invalid_email_settings', `${field}: ${message}`, { details: { field }, hint: hint ?? 'GET /v1/projects/:pid/email shows the current settings; docs/self-hosting/email.md explains each field' })

const str = (field: string, v: unknown, max = 500): string | null => {
  if (v === null || v === undefined || v === '') return null
  if (typeof v !== 'string') throw invalid(field, 'must be a string')
  if (/[\r\n]/.test(v)) throw invalid(field, 'must not contain line breaks')
  if (v.length > max) throw invalid(field, `is longer than ${max} characters`)
  return v.trim()
}
const int = (field: string, v: unknown, min: number, max: number): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw invalid(field, `must be an integer from ${min} to ${max}`)
  return v
}
const bool = (field: string, v: unknown): boolean => { if (typeof v !== 'boolean') throw invalid(field, 'must be true or false'); return v }
/** "Name <a@b.c>" or "a@b.c". */
export function checkAddress(field: string, v: unknown): string | null {
  const s = str(field, v, 320)
  if (s === null) return null
  const m = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(s)
  const addr = m ? m[2] : s
  if (!isEmail(addr) || (m && /[<>"]/.test(m[1].replace(/^"|"$/g, '')))) throw invalid(field, `${JSON.stringify(s)} is not an email address`, 'e.g. "Acme <hello@acme.com>" or hello@acme.com')
  return s
}

/**
 * Apply a PUT body to the current settings. Credentials may come in `secrets: { "resend.apiKey": "…" | null }` or inline
 * in the provider object (`resend: { apiKey: "…" }`); they are returned apart, to be sealed. `debug.minutes` turns
 * debug mode on for that long (0 turns it off).
 */
export function applyPatch(current: EmailSettings, body: unknown, now = Date.now()): { settings: EmailSettings; secrets: Record<string, string | null> } {
  if (!isObj(body)) throw invalid('(body)', 'send a JSON object')
  const s = clone(current)
  const secrets: Record<string, string | null> = {}
  const known = new Set([...Object.keys(DEFAULT_EMAIL_SETTINGS), 'resend', 'brevo', 'secrets']) // resend and brevo only take credentials
  for (const k of Object.keys(body)) if (!known.has(k)) throw invalid(k, 'is not an email setting', `Settings: ${[...known].join(', ')}`)

  if (body.provider !== undefined) {
    if (!PROVIDERS.includes(body.provider as Provider)) throw invalid('provider', `must be one of ${PROVIDERS.join(', ')}`)
    s.provider = body.provider as Provider
  }
  if (body.from !== undefined) s.from = checkAddress('from', body.from)
  if (body.replyTo !== undefined) s.replyTo = checkAddress('replyTo', body.replyTo)

  const section = (name: string): Record<string, unknown> | undefined => {
    const v = body[name]
    if (v === undefined) return undefined
    if (!isObj(v)) throw invalid(name, 'must be an object')
    // Inline credentials move to `secrets`.
    for (const f of SECRET_FIELDS[name] ?? []) if (f in v) { secrets[`${name}.${f}`] = v[f] === null || v[f] === '' ? null : (v[f] as string); delete v[f] }
    return v
  }
  const only = (name: string, v: Record<string, unknown>, keys: string[]) => {
    for (const k of Object.keys(v)) if (!keys.includes(k)) throw invalid(`${name}.${k}`, 'is not a setting', `${name} takes ${[...keys, ...(SECRET_FIELDS[name] ?? [])].join(', ')}`)
  }
  const smtp = section('smtp')
  if (smtp) {
    only('smtp', smtp, ['host', 'port', 'secure', 'user', 'requireTls', 'authMethod'])
    if (smtp.host !== undefined) {
      const h = str('smtp.host', smtp.host, 253)
      if (h && !/^[A-Za-z0-9.-]+$|^\[?[0-9a-fA-F:.]+\]?$/.test(h)) throw invalid('smtp.host', 'must be a host name or an IP address', 'e.g. smtp.example.com (no scheme, no port)')
      s.smtp.host = h
    }
    if (smtp.port !== undefined) s.smtp.port = smtp.port === null ? null : int('smtp.port', smtp.port, 1, 65535)
    if (smtp.secure !== undefined) s.smtp.secure = bool('smtp.secure', smtp.secure)
    if (smtp.user !== undefined) s.smtp.user = str('smtp.user', smtp.user, 320)
    if (smtp.requireTls !== undefined) s.smtp.requireTls = smtp.requireTls === null ? null : bool('smtp.requireTls', smtp.requireTls)
    if (smtp.authMethod !== undefined) {
      if (smtp.authMethod !== null && smtp.authMethod !== 'PLAIN' && smtp.authMethod !== 'LOGIN') throw invalid('smtp.authMethod', 'must be PLAIN, LOGIN or null')
      s.smtp.authMethod = smtp.authMethod as EmailSettings['smtp']['authMethod']
    }
  }
  for (const p of ['resend', 'brevo']) { const v = section(p); if (v) only(p, v, []) }
  const postmark = section('postmark')
  if (postmark) {
    only('postmark', postmark, ['stream'])
    if (postmark.stream !== undefined) s.postmark.stream = str('postmark.stream', postmark.stream, 100) ?? 'outbound'
  }
  const ses = section('ses')
  if (ses) {
    only('ses', ses, ['region', 'accessKeyId', 'configurationSet', 'topicArn'])
    if (ses.region !== undefined) {
      const r = str('ses.region', ses.region, 40)
      if (!r || !/^[a-z]{2}(-[a-z]+)+-\d$/.test(r)) throw invalid('ses.region', 'must be an AWS region', 'e.g. eu-central-1')
      s.ses.region = r
    }
    if (ses.accessKeyId !== undefined) s.ses.accessKeyId = str('ses.accessKeyId', ses.accessKeyId, 128)
    if (ses.configurationSet !== undefined) s.ses.configurationSet = str('ses.configurationSet', ses.configurationSet, 64)
    if (ses.topicArn !== undefined) {
      const arn = str('ses.topicArn', ses.topicArn, 256)
      if (arn && !/^arn:aws(-cn|-us-gov)?:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]{1,256}$/.test(arn)) throw invalid('ses.topicArn', 'must be an SNS topic ARN', 'e.g. arn:aws:sns:eu-central-1:123456789012:separe-email-events')
      s.ses.topicArn = arn
    }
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
  const sendgrid = section('sendgrid')
  if (sendgrid) {
    only('sendgrid', sendgrid, ['webhookPublicKey'])
    if (sendgrid.webhookPublicKey !== undefined) {
      const k = str('sendgrid.webhookPublicKey', sendgrid.webhookPublicKey, 400)
      if (k && !/^[A-Za-z0-9+/=\s-]+$/.test(k)) throw invalid('sendgrid.webhookPublicKey', 'must be the base64 public key from SendGrid (Mail Settings → Signed Event Webhook)')
      s.sendgrid.webhookPublicKey = k ? k.replace(/-----[^-]+-----|\s+/g, '') : null
    }
  }
  if (body.sandbox !== undefined) {
    if (!isObj(body.sandbox)) throw invalid('sandbox', 'must be an object')
    only('sandbox', body.sandbox, ['enabled', 'to'])
    if (body.sandbox.enabled !== undefined) s.sandbox.enabled = bool('sandbox.enabled', body.sandbox.enabled)
    if (body.sandbox.to !== undefined) {
      const to = body.sandbox.to
      if (!Array.isArray(to) || to.length > 10 || !to.every(isEmail)) throw invalid('sandbox.to', 'must be a list of up to 10 email addresses')
      s.sandbox.to = [...new Set((to as string[]).map((x) => x.trim().toLowerCase()))]
    }
  }
  if (s.sandbox.enabled && !s.sandbox.to.length) throw invalid('sandbox.to', 'needs at least one address while the sandbox is on', 'e.g. { "sandbox": { "enabled": true, "to": ["you@example.com"] } }')
  if (body.debug !== undefined) {
    if (!isObj(body.debug)) throw invalid('debug', 'must be an object')
    only('debug', body.debug, ['minutes', 'until'])
    if (body.debug.minutes !== undefined) {
      const m = int('debug.minutes', body.debug.minutes, 0, 1440)
      s.debug.until = m ? new Date(now + m * 60_000).toISOString() : null
    } else if (body.debug.until === null) s.debug.until = null
    else if (body.debug.until !== undefined) throw invalid('debug.until', 'is set by the server; send { "minutes": 60 }')
  }
  if (body.log !== undefined) {
    if (!isObj(body.log)) throw invalid('log', 'must be an object')
    only('log', body.log, ['storeBodies', 'bodyDays', 'retentionDays', 'maskRecipients'])
    if (body.log.storeBodies !== undefined) s.log.storeBodies = bool('log.storeBodies', body.log.storeBodies)
    if (body.log.bodyDays !== undefined) s.log.bodyDays = int('log.bodyDays', body.log.bodyDays, 1, 90)
    if (body.log.retentionDays !== undefined) s.log.retentionDays = int('log.retentionDays', body.log.retentionDays, 1, 365)
    if (body.log.maskRecipients !== undefined) s.log.maskRecipients = bool('log.maskRecipients', body.log.maskRecipients)
  }
  if (body.rateLimitPerHour !== undefined) s.rateLimitPerHour = int('rateLimitPerHour', body.rateLimitPerHour, 1, 100_000)
  if (body.branding !== undefined) {
    if (!isObj(body.branding)) throw invalid('branding', 'must be an object')
    only('branding', body.branding, ['name', 'logoUrl', 'accentColor', 'footer'])
    const b = body.branding
    for (const k of STORED_BRANDING) {
      if (b[k] === undefined || b[k] === s.branding[k]) continue // a settings object sent back as it was read
      if (b[k] !== null && b[k] !== '') throw invalid(`branding.${k}`, 'is not set here: emails use the name and logo of the project\'s Brand', 'Set the Brand in Settings › General (docs/guides/branding.md). null removes a value stored here')
      delete s.branding[k]
    }
    if (b.accentColor !== undefined) {
      const c = str('branding.accentColor', b.accentColor, 7)
      if (c && !/^#[0-9a-fA-F]{6}$/.test(c)) throw invalid('branding.accentColor', 'must be a hex colour like #2563eb')
      s.branding.accentColor = c
    }
    if (b.footer !== undefined) s.branding.footer = str('branding.footer', b.footer, 300)
  }
  if (body.domain !== undefined) {
    if (!isObj(body.domain)) throw invalid('domain', 'must be an object')
    only('domain', body.domain, ['dkimSelector'])
    const sel = str('domain.dkimSelector', body.domain.dkimSelector, 63)
    if (sel && !/^[A-Za-z0-9._-]+$/.test(sel)) throw invalid('domain.dkimSelector', 'must be a DNS label', 'e.g. resend or s1')
    s.domain.dkimSelector = sel
  }
  if (body.secrets !== undefined) {
    if (!isObj(body.secrets)) throw invalid('secrets', 'must be an object of credential names', `Credentials: ${SECRET_KEYS.join(', ')}`)
    for (const [k, v] of Object.entries(body.secrets)) {
      if (!SECRET_KEYS.includes(k)) throw invalid(`secrets.${k}`, 'is not a credential', `Credentials: ${SECRET_KEYS.join(', ')}`)
      secrets[k] = v === null || v === '' ? null : (v as string)
    }
  }
  for (const [k, v] of Object.entries(secrets)) {
    if (v === null) continue
    if (typeof v !== 'string') throw invalid(`secrets.${k}`, 'must be a string (or null to remove it)')
    if (v.length > 8192) throw invalid(`secrets.${k}`, 'is longer than 8192 characters')
    if (/^env:/.test(v)) throw invalid(`secrets.${k}`, 'environment references are not accepted for project credentials', 'Paste the value (it is encrypted with SEPARE_SECRET_KEY), or set up the email of the server in Server admin › Email and use provider "inherit"')
  }
  // 0.11 (review of 0.10): the stored SMTP password goes only to the host it was saved for. Pointing smtp.host at
  // another server without sending the password again removes it, so email:manage cannot redirect it to a host of
  // its own (in saved settings or in a test send with draft settings).
  if (current.smtp.host && s.smtp.host !== current.smtp.host && !('smtp.pass' in secrets)) secrets['smtp.pass'] = null
  return { settings: s, secrets }
}

/** Credentials as the API shows them: never the value. */
export function describeSecrets(stored: StoredSecrets): Record<string, SecretState> {
  return Object.fromEntries(SECRET_KEYS.map((k) => [k, secretState(stored, k)]))
}

/** What is missing for the provider to send (empty = ready). */
export function missingFor(s: EmailSettings, secrets: Record<string, unknown>): string[] {
  const out: string[] = []
  const need = REQUIRED_SECRET[s.provider]
  if (need && !secrets[need]) out.push(need)
  if (s.provider === 'smtp' && !s.smtp.host) out.push('smtp.host')
  if (s.provider === 'ses' && !s.ses.accessKeyId) out.push('ses.accessKeyId')
  if (s.provider === 'mailgun' && !s.mailgun.domain) out.push('mailgun.domain')
  if (s.provider === 'smtp' && s.smtp.user && !secrets['smtp.pass']) out.push('smtp.pass')
  return out
}

/** j***@example.com */
export function maskAddress(a: string): string {
  const m = /^([^@]{0,1})[^@]*(@.*)$/.exec(a)
  return m ? `${m[1]}***${m[2]}` : '***'
}
