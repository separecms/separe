// WS-N: per-project email settings. Plain settings are JSON; credentials are sealed with SEPARE_SECRET_KEY (AES-256-GCM,
// src/lib/secrets.ts), write-only (responses show { set, hint }) and never logged.
// The rules shared with the server's and organizations' settings are in src/email/provider-settings.ts.
import { secretState, type SecretState, type StoredSecrets } from '../lib/secrets.ts'
import { isEmail } from './mailer.ts'
import { isObj } from '../lib/json.ts'
import { SettingsReader, mergeStored, missingProviderFields, type ProviderFields } from './provider-settings.ts'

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

export interface EmailSettings extends ProviderFields {
  provider: Provider
  from: string | null
  replyTo: string | null
  smtp: { host: string | null; port: number | null; secure: boolean; user: string | null; requireTls: boolean | null; authMethod: 'PLAIN' | 'LOGIN' | null }
  /** topicArn (TES-303): the SNS topic allowed to post delivery events; other topics are refused. */
  ses: ProviderFields['ses'] & { topicArn: string | null }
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
  const d = mergeStored(clone(DEFAULT_EMAIL_SETTINGS), stored)
  for (const k of STORED_BRANDING) if (!d.branding[k]) delete d.branding[k]
  return d
}

/**
 * Apply a PUT body to the current settings. Credentials may come in `secrets: { "resend.apiKey": "…" | null }` or inline
 * in the provider object (`resend: { apiKey: "…" }`); they are returned apart, to be sealed. `debug.minutes` turns
 * debug mode on for that long (0 turns it off).
 */
export function applyPatch(current: EmailSettings, raw: unknown, now = Date.now()): { settings: EmailSettings; secrets: Record<string, string | null> } {
  const r = new SettingsReader(raw, { secretFields: SECRET_FIELDS, hint: 'GET /v1/projects/:pid/email' })
  const { body } = r
  const s = clone(current)
  const known = new Set([...Object.keys(DEFAULT_EMAIL_SETTINGS), 'resend', 'brevo', 'secrets']) // resend and brevo only take credentials
  for (const k of Object.keys(body)) if (!known.has(k)) throw r.invalid(k, 'is not an email setting', `Settings: ${[...known].join(', ')}`)

  if (body.provider !== undefined) {
    if (!PROVIDERS.includes(body.provider as Provider)) throw r.invalid('provider', `must be one of ${PROVIDERS.join(', ')}`)
    s.provider = body.provider as Provider
  }
  if (body.from !== undefined) s.from = r.address('from', body.from)
  if (body.replyTo !== undefined) s.replyTo = r.address('replyTo', body.replyTo)

  const smtp = r.smtp(s.smtp, ['secure', 'user', 'requireTls'])
  if (smtp?.secure !== undefined) s.smtp.secure = r.bool('smtp.secure', smtp.secure)
  if (smtp?.user !== undefined) s.smtp.user = r.str('smtp.user', smtp.user, 320)
  if (smtp?.requireTls !== undefined) s.smtp.requireTls = smtp.requireTls === null ? null : r.bool('smtp.requireTls', smtp.requireTls)
  const { ses } = r.providers(s, ['topicArn'])
  if (ses?.topicArn !== undefined) {
    const arn = r.str('ses.topicArn', ses.topicArn, 256)
    if (arn && !/^arn:aws(-cn|-us-gov)?:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]{1,256}$/.test(arn)) throw r.invalid('ses.topicArn', 'must be an SNS topic ARN', 'e.g. arn:aws:sns:eu-central-1:123456789012:separe-email-events')
    s.ses.topicArn = arn
  }
  const sendgrid = r.section('sendgrid', ['webhookPublicKey'])
  if (sendgrid?.webhookPublicKey !== undefined) {
    const k = r.str('sendgrid.webhookPublicKey', sendgrid.webhookPublicKey, 400)
    if (k && !/^[A-Za-z0-9+/=\s-]+$/.test(k)) throw r.invalid('sendgrid.webhookPublicKey', 'must be the base64 public key from SendGrid (Mail Settings → Signed Event Webhook)')
    s.sendgrid.webhookPublicKey = k ? k.replace(/-----[^-]+-----|\s+/g, '') : null
  }
  if (body.sandbox !== undefined) {
    if (!isObj(body.sandbox)) throw r.invalid('sandbox', 'must be an object')
    r.only('sandbox', body.sandbox, ['enabled', 'to'])
    if (body.sandbox.enabled !== undefined) s.sandbox.enabled = r.bool('sandbox.enabled', body.sandbox.enabled)
    if (body.sandbox.to !== undefined) {
      const to = body.sandbox.to
      if (!Array.isArray(to) || to.length > 10 || !to.every(isEmail)) throw r.invalid('sandbox.to', 'must be a list of up to 10 email addresses')
      s.sandbox.to = [...new Set((to as string[]).map((x) => x.trim().toLowerCase()))]
    }
  }
  if (s.sandbox.enabled && !s.sandbox.to.length) throw r.invalid('sandbox.to', 'needs at least one address while the sandbox is on', 'e.g. { "sandbox": { "enabled": true, "to": ["you@example.com"] } }')
  if (body.debug !== undefined) {
    if (!isObj(body.debug)) throw r.invalid('debug', 'must be an object')
    r.only('debug', body.debug, ['minutes', 'until'])
    if (body.debug.minutes !== undefined) {
      const m = r.int('debug.minutes', body.debug.minutes, 0, 1440)
      s.debug.until = m ? new Date(now + m * 60_000).toISOString() : null
    } else if (body.debug.until === null) s.debug.until = null
    else if (body.debug.until !== undefined) throw r.invalid('debug.until', 'is set by the server; send { "minutes": 60 }')
  }
  if (body.log !== undefined) {
    if (!isObj(body.log)) throw r.invalid('log', 'must be an object')
    r.only('log', body.log, ['storeBodies', 'bodyDays', 'retentionDays', 'maskRecipients'])
    if (body.log.storeBodies !== undefined) s.log.storeBodies = r.bool('log.storeBodies', body.log.storeBodies)
    if (body.log.bodyDays !== undefined) s.log.bodyDays = r.int('log.bodyDays', body.log.bodyDays, 1, 90)
    if (body.log.retentionDays !== undefined) s.log.retentionDays = r.int('log.retentionDays', body.log.retentionDays, 1, 365)
    if (body.log.maskRecipients !== undefined) s.log.maskRecipients = r.bool('log.maskRecipients', body.log.maskRecipients)
  }
  if (body.rateLimitPerHour !== undefined) s.rateLimitPerHour = r.int('rateLimitPerHour', body.rateLimitPerHour, 1, 100_000)
  if (body.branding !== undefined) {
    if (!isObj(body.branding)) throw r.invalid('branding', 'must be an object')
    r.only('branding', body.branding, ['name', 'logoUrl', 'accentColor', 'footer'])
    const b = body.branding
    for (const k of STORED_BRANDING) {
      if (b[k] === undefined || b[k] === s.branding[k]) continue // a settings object sent back as it was read
      if (b[k] !== null && b[k] !== '') throw r.invalid(`branding.${k}`, 'is not set here: emails use the name and logo of the project\'s Brand', 'Set the Brand in Settings › General (docs/guides/branding.md). null removes a value stored here')
      delete s.branding[k]
    }
    if (b.accentColor !== undefined) {
      const c = r.str('branding.accentColor', b.accentColor, 7)
      if (c && !/^#[0-9a-fA-F]{6}$/.test(c)) throw r.invalid('branding.accentColor', 'must be a hex colour like #2563eb')
      s.branding.accentColor = c
    }
    if (b.footer !== undefined) s.branding.footer = r.str('branding.footer', b.footer, 300)
  }
  if (body.domain !== undefined) {
    if (!isObj(body.domain)) throw r.invalid('domain', 'must be an object')
    r.only('domain', body.domain, ['dkimSelector'])
    const sel = r.str('domain.dkimSelector', body.domain.dkimSelector, 63)
    if (sel && !/^[A-Za-z0-9._-]+$/.test(sel)) throw r.invalid('domain.dkimSelector', 'must be a DNS label', 'e.g. resend or s1')
    s.domain.dkimSelector = sel
  }
  r.credentials()
  r.dropPasswordOfOtherHost('smtp.pass', current.smtp.host, s.smtp.host)
  return { settings: s, secrets: r.secrets }
}

/** Credentials as the API shows them: never the value. */
export function describeSecrets(stored: StoredSecrets): Record<string, SecretState> {
  return Object.fromEntries(SECRET_KEYS.map((k) => [k, secretState(stored, k)]))
}

/** What is missing for the provider to send (empty = ready). */
export function missingFor(s: EmailSettings, secrets: Record<string, unknown>): string[] {
  return missingProviderFields(s.provider, s, { user: s.smtp.user, secret: 'smtp.pass' }, secrets)
}

/** j***@example.com */
export function maskAddress(a: string): string {
  const m = /^([^@]{0,1})[^@]*(@.*)$/.exec(a)
  return m ? `${m[1]}***${m[2]}` : '***'
}
