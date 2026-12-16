// The notifications module: checking a channel a person or an agent sends, sealing its secrets, and the view the API
// answers with. Secrets (the webhook URL, which for Google Chat, Slack, Teams and Discord carries the key; SMS tokens;
// the JSON signing secret) are sealed with SEPARE_SECRET_KEY (src/lib/secrets.ts) and never returned: a view shows
// whether each is set, and for URLs the host only.
import { SepareError } from '../lib/errors.ts'
import { randomSecret } from '../lib/ids.ts'
import { isObj } from '../lib/json.ts'
import { isEnvRef, openSecret, sealSecrets, secretState, type StoredSecrets } from '../lib/secrets.ts'
import { isEmail } from '../email/mailer.ts'
import { CHANNEL_KINDS, FORMAT_TITLES, SECRET_KEYS, SMS_PROVIDERS, SMS_TITLES, WEBHOOK_FORMATS, type Channel, type ChannelConfig, type ChannelKind, type SecretKey, type SmsProvider, type WebhookFormat } from './types.ts'

export const MAX_EMAILS = 20
export const MAX_NUMBERS = 10
export const DEFAULT_DAILY_CAP = 50
export const MAX_DAILY_CAP = 1000
/** Consecutive failed attempts after which a channel pauses itself. */
export const PAUSE_AFTER_FAILURES = 10
/** E.164: a plus, a country code and up to 15 digits. */
export const E164 = /^\+[1-9]\d{6,14}$/
/** An SMS sender: an E.164 number, an alphanumeric sender id (up to 11 characters), or a Twilio Messaging Service SID. */
const SENDER = /^(\+[1-9]\d{6,14}|[A-Za-z0-9][A-Za-z0-9 ]{0,10}|MG[0-9a-fA-F]{32})$/

/** The hosts of each chat's incoming webhooks (a URL elsewhere is allowed, with a warning). */
const CHAT_HOSTS: Partial<Record<WebhookFormat, RegExp>> = {
  google_chat: /^chat\.googleapis\.com$/,
  slack: /^hooks\.slack\.com$/,
  discord: /^(discord|discordapp)\.com$/,
  teams: /(\.logic\.azure\.com|\.powerplatform\.com|\.webhook\.office\.com|\.environment\.api\.powerplatform\.com)$/,
}

const bad = (message: string, hint: string, details?: Record<string, unknown>) => new SepareError(422, 'invalid_notification_channel', message, { ...(details ? { details } : {}), hint })

/** The secret keys each kind (and connector) uses. */
export function secretKeysOf(kind: ChannelKind, c: ChannelConfig): SecretKey[] {
  if (kind === 'webhook') return c.format === 'json' ? ['url', 'signingSecret'] : ['url']
  if (kind === 'sms') return c.provider === 'twilio' ? ['authToken'] : c.provider === 'vonage' ? ['apiSecret'] : ['url', 'token', 'signingSecret']
  return []
}
/** Secrets a channel cannot work without (the optional token of an HTTP gateway is not one). */
const requiredSecrets = (kind: ChannelKind, c: ChannelConfig): SecretKey[] => secretKeysOf(kind, c).filter((k) => k !== 'token')

/** A URL a channel may post to: https, or http where private networks are allowed (a local test receiver). */
function checkUrl(v: unknown, field: string, allowHttp: boolean): string {
  let u: URL
  try { u = new URL(String(v)) } catch { throw bad(`${field} must be a URL`, 'Paste the whole webhook URL, starting with https://') }
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) throw bad(`${field} must start with https://`, 'Webhooks of Google Chat, Slack, Teams and Discord are https URLs')
  if (u.username || u.password) throw bad(`${field} must not carry a user name or password`, 'Put credentials into the token field instead')
  return u.toString()
}

export interface ChannelInput { name?: unknown; kind?: unknown; enabled?: unknown; [k: string]: unknown }
export interface CheckedChannel {
  name: string
  kind: ChannelKind
  enabled: boolean
  config: ChannelConfig
  secrets: StoredSecrets
  /** The signing secret generated or rotated by this write (shown once). */
  newSigningSecret: string | null
  /** True when a paused channel is resumed by this write. */
  resume: boolean
  warnings: string[]
}

/**
 * Check a channel body and seal its secrets. `prev` is the stored channel (an update: absent fields keep their value,
 * a secret field set to null removes it). `allowHttp`: http URLs (private networks allowed on this server).
 * TES-847: `envRefs`: a secret field may be an environment reference ("env:TEAM_CHAT_WEBHOOK", an instance admin's
 * choice, as in project settings): it is checked with the variable's value and stored as the reference, unencrypted.
 */
export function checkChannel(b: ChannelInput, prev: Channel | null, o: { allowHttp: boolean; envRefs?: boolean }): CheckedChannel {
  if (!isObj(b)) throw bad('The body must be a channel object', 'Send { name, kind, … }: see the guide Notifications to channels')
  const refs: Record<string, string> = {}
  for (const k of SECRET_KEYS) {
    const v = b[k]
    if (!isEnvRef(v)) continue
    if (!o.envRefs) throw new SepareError(403, 'env_reference_forbidden', `Only an instance admin may set environment references (${k})`, { details: { field: k }, hint: 'Paste the value itself, or ask an instance admin to set the env: reference' })
    refs[k] = v
    b = { ...b, [k]: openSecret(v, k) } // checked as the value it stands for; secret_env_missing when the variable is not set
  }
  const has = (k: string) => b[k] !== undefined
  const name = has('name') ? String(b.name ?? '').trim() : prev?.name ?? ''
  if (!name || name.length > 100) throw bad('name is 1 to 100 characters', 'Name the channel after where it sends: “Team chat”, “On-call phones”')
  const kind = (has('kind') ? b.kind : prev?.kind) as ChannelKind
  if (!(CHANNEL_KINDS as readonly string[]).includes(kind)) throw bad(`kind must be one of ${CHANNEL_KINDS.join(', ')}`, 'webhook posts to a chat or a URL, email mails typed-in addresses, sms texts phone numbers, chat posts as a connected chat app (the chat module)', { kinds: CHANNEL_KINDS })
  if (prev && prev.kind !== kind) throw bad('A channel\'s kind cannot change', 'Create a new channel of the other kind, and delete this one')
  const enabled = has('enabled') ? b.enabled === true : prev?.enabled ?? true
  const config: ChannelConfig = {}
  const keep = <K extends keyof ChannelConfig>(k: K): ChannelConfig[K] => (has(k) ? b[k] : prev?.config[k]) as ChannelConfig[K]
  const changes: Record<string, string | null> = {}
  const warnings: string[] = []
  let newSigningSecret: string | null = null

  if (kind === 'webhook') {
    const format = keep('format') as WebhookFormat
    if (!(WEBHOOK_FORMATS as readonly string[]).includes(format)) throw bad(`format must be one of ${WEBHOOK_FORMATS.join(', ')}`, Object.entries(FORMAT_TITLES).map(([k, t]) => `${k}: ${t}`).join(', '), { formats: WEBHOOK_FORMATS })
    config.format = format
    if (format === 'google_chat') config.threads = keep('threads') !== false
    if (has('url')) changes.url = b.url === null ? null : checkUrl(b.url, 'url', o.allowHttp)
    const url = has('url') ? changes.url : prev ? safeOpen(prev.secrets, 'url') : null
    const host = url ? hostOf(url) : null
    if (host && CHAT_HOSTS[format] && !CHAT_HOSTS[format]!.test(host)) warnings.push(`The URL's host ${host} is not where ${FORMAT_TITLES[format]} webhooks live; check that the format matches the URL`)
    if (format === 'json' && (!prev?.secrets.signingSecret || b.rotateSecret === true)) { newSigningSecret = `whsec_${randomSecret(24)}`; changes.signingSecret = newSigningSecret }
  } else if (kind === 'chat') {
    // TES-833: the connection is checked against the channel's project by the service (it knows the owner).
    const connectionId = String(keep('connectionId') ?? '')
    if (!/^chc_[0-9a-z]{20}$/.test(connectionId)) throw bad('connectionId is the id of one of the project\'s chat connections', 'GET /v1/projects/<pid>/chat-connections lists them (list_chat_connections)')
    const space = String(keep('space') ?? '').trim()
    if (!/^spaces\/[A-Za-z0-9_-]{1,100}$/.test(space)) throw bad('space is a Google Chat space name: spaces/<id>', 'In Google Chat, open the space: its URL ends with /room/<id> or /space/<id>, so the space is spaces/<id>. Add the app to the space first')
    config.connectionId = connectionId
    config.space = space
    config.threads = keep('threads') !== false
  } else if (kind === 'email') {
    const addresses = keep('addresses')
    const list = Array.isArray(addresses) ? [...new Set(addresses.map((x) => String(x ?? '').trim().toLowerCase()).filter(Boolean))] : []
    if (!list.length || list.length > MAX_EMAILS) throw bad(`addresses is a list of 1 to ${MAX_EMAILS} email addresses`, 'Type the addresses that get these messages, e.g. ["web-team@example.org"]')
    const wrong = list.find((x) => !isEmail(x))
    if (wrong) throw bad(`Not an email address: ${wrong}`, 'Fix or remove that address')
    config.addresses = list
  } else {
    const provider = keep('provider') as SmsProvider
    if (!(SMS_PROVIDERS as readonly string[]).includes(provider)) throw bad(`provider must be one of ${SMS_PROVIDERS.join(', ')}`, Object.entries(SMS_TITLES).map(([k, t]) => `${k}: ${t}`).join(', '), { providers: SMS_PROVIDERS })
    if (prev && prev.config.provider !== provider && !has('authToken') && !has('apiSecret') && !has('url')) throw bad('Changing the SMS connector needs its credentials', `Send the ${provider} credentials with the change`)
    config.provider = provider
    const numbers = keep('numbers')
    const list = Array.isArray(numbers) ? [...new Set(numbers.map((x) => String(x ?? '').replace(/[\s()-]/g, '')).filter(Boolean))] : []
    if (!list.length || list.length > MAX_NUMBERS) throw bad(`numbers is a list of 1 to ${MAX_NUMBERS} phone numbers in E.164`, 'A plus, the country code and the number, without spaces: +421900123456')
    const wrong = list.find((x) => !E164.test(x))
    if (wrong) throw bad(`Not a phone number in E.164: ${wrong}`, 'A plus, the country code and the number: +421900123456')
    config.numbers = list
    const sender = String(keep('sender') ?? '').trim()
    if (provider !== 'http' || sender) {
      if (!SENDER.test(sender)) throw bad('sender is: a number in E.164, an alphanumeric sender id of up to 11 characters, or (Twilio) a Messaging Service SID', 'e.g. "+15005550006" or "Separe"')
      config.sender = sender
    }
    const cap = keep('dailyCap')
    const n = cap === undefined || cap === null ? DEFAULT_DAILY_CAP : Number(cap)
    if (!Number.isInteger(n) || n < 1 || n > MAX_DAILY_CAP) throw bad(`dailyCap is a whole number from 1 to ${MAX_DAILY_CAP}`, 'The most text messages a day (UTC); SMS costs money, so keep it low')
    config.dailyCap = n
    if (keep('shortLinks') === true) config.shortLinks = true // TES-847: /n/<code> in place of the Studio link
    if (provider === 'twilio') {
      const sid = String(keep('accountSid') ?? '')
      if (!/^AC[0-9a-fA-F]{32}$/.test(sid)) throw bad('accountSid is the Twilio Account SID (AC followed by 32 characters)', 'Copy it from the Twilio Console › Account info')
      config.accountSid = sid
      if (has('authToken')) changes.authToken = b.authToken === null ? null : nonEmpty(b.authToken, 'authToken')
    } else if (provider === 'vonage') {
      const key = String(keep('apiKey') ?? '')
      if (!/^[A-Za-z0-9]{6,32}$/.test(key)) throw bad('apiKey is the Vonage API key', 'Copy it from the Vonage API Dashboard')
      config.apiKey = key
      if (has('apiSecret')) changes.apiSecret = b.apiSecret === null ? null : nonEmpty(b.apiSecret, 'apiSecret')
    } else {
      if (has('url')) changes.url = b.url === null ? null : checkUrl(b.url, 'url', o.allowHttp)
      if (has('token')) changes.token = b.token === null || b.token === '' ? null : nonEmpty(b.token, 'token')
      if (!prev?.secrets.signingSecret || b.rotateSecret === true) { newSigningSecret = `whsec_${randomSecret(24)}`; changes.signingSecret = newSigningSecret }
    }
  }
  // Secrets of another connector or format do not stay behind.
  const allowed = new Set<string>(secretKeysOf(kind, config))
  for (const k of Object.keys(prev?.secrets ?? {})) if (!allowed.has(k) && !(k in changes)) changes[k] = null
  for (const k of Object.keys(changes)) if (!allowed.has(k)) delete changes[k]
  const sealed = Object.fromEntries(Object.entries(changes).filter(([k, v]) => !(v !== null && refs[k])))
  const secrets = Object.values(sealed).some((v) => v !== null) ? sealSecrets(prev?.secrets ?? {}, sealed) : dropSecrets(prev?.secrets ?? {}, sealed)
  for (const [k, ref] of Object.entries(refs)) if (k in changes && changes[k] !== null) secrets[k] = { value: ref, hint: ref, updatedAt: new Date().toISOString() }
  const missing = requiredSecrets(kind, config).filter((k) => !secrets[k])
  if (missing.length) throw bad(`Missing ${missing.join(', ')}`, kind === 'webhook' ? 'Paste the webhook URL (url): Google Chat › the space › Apps and integrations › Webhooks; Slack › Incoming Webhooks; Teams › Workflows; Discord › Integrations › Webhooks' : `Send ${missing.join(', ')} of the ${SMS_TITLES[config.provider!]} account`, { missing })
  return { name, kind, enabled, config, secrets, newSigningSecret, resume: b.paused === false, warnings }
}

const nonEmpty = (v: unknown, field: string): string => {
  const s = typeof v === 'string' ? v.trim() : ''
  if (!s || s.length > 2000 || /[\r\n]/.test(s)) throw bad(`${field} must be a non-empty string`, `Paste the ${field} as the provider shows it`)
  return s
}
function dropSecrets(stored: StoredSecrets, changes: Record<string, string | null>): StoredSecrets {
  const out = { ...stored }
  for (const [k, v] of Object.entries(changes)) if (v === null) delete out[k]
  return out
}
const hostOf = (url: string): string | null => { try { return new URL(url).hostname.toLowerCase() } catch { return null } }
/** A stored secret in plain text, or null when it cannot be read (no key, another key). */
export function safeOpen(secrets: StoredSecrets, key: string): string | null {
  try { return openSecret(secrets[key]?.value, key) ?? null } catch { return null }
}

/** The state a list shows: off, paused (failures or a person), failing (the last attempts failed), active. */
export function channelState(c: Pick<Channel, 'enabled' | 'pausedAt' | 'consecutiveFailures'>): 'off' | 'paused' | 'failing' | 'active' {
  return !c.enabled ? 'off' : c.pausedAt ? 'paused' : c.consecutiveFailures > 0 ? 'failing' : 'active'
}

/** A channel as the API shows it: never a secret; a URL by its host. */
export function channelView(c: Channel, extra: { smsToday?: number; usedBy?: { id: string; name: string }[] } = {}) {
  const url = c.secrets.url ? safeOpen(c.secrets, 'url') : null
  // A URL's last characters are its credential (a chat's token): its hint is the origin, as the target shows it.
  const secrets = Object.fromEntries(secretKeysOf(c.kind, c.config).map((k) => {
    const st = secretState(c.secrets, k)
    return [k, k === 'url' && st.set ? { ...st, hint: url ? `${new URL(url).origin}/…` : null } : st]
  }))
  return {
    id: c.id, level: c.level, organizationId: c.organizationId, projectId: c.projectId, name: c.name, kind: c.kind, config: c.config,
    target: c.kind === 'webhook' ? (url ? `${new URL(url).origin}/…` : null) : c.kind === 'chat' ? `Chat app: ${c.config.space ?? '?'}` : c.kind === 'email' ? (c.config.addresses ?? []).join(', ') : c.config.provider ? `${SMS_TITLES[c.config.provider]}: ${(c.config.numbers ?? []).length} number${(c.config.numbers ?? []).length === 1 ? '' : 's'}` : null,
    secrets, enabled: c.enabled, state: channelState(c), pausedAt: c.pausedAt, pausedReason: c.pausedReason, consecutiveFailures: c.consecutiveFailures,
    lastSentAt: c.lastSentAt, lastFailedAt: c.lastFailedAt, lastError: c.lastError, createdAt: c.createdAt, updatedAt: c.updatedAt,
    ...(extra.smsToday !== undefined ? { smsToday: extra.smsToday } : {}), ...(extra.usedBy ? { usedBy: extra.usedBy } : {}),
  }
}
export type ChannelView = ReturnType<typeof channelView>
