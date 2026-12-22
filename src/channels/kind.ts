// What a channel kind defines (./registry.ts lists them) and the checks kinds share. A kind is one file in ./kinds/: its
// title, which secrets it has, how its settings are checked, how a message looks in it, and how one is sent. Everything
// around it (sealing the secrets, retries, the pause after repeated failures, the delivery log) is the same for all.
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { randomSecret } from '../lib/ids.ts'
import { openSecret, type StoredSecrets } from '../lib/secrets.ts'
import { post, type HttpAttempt } from './transport.ts'
import type { Attempt, Channel, ChannelConfig, ChannelKind, Message, Outgoing, SecretKey } from './types.ts'

export const invalidChannel = (message: string, hint: string, details?: Record<string, unknown>) => new SepareError(422, 'invalid_notification_channel', message, { ...(details ? { details } : {}), hint })

/** A stored secret in plain text, or null when it cannot be read (no key, another key). */
export function safeOpen(secrets: StoredSecrets, key: string): string | null {
  try { return openSecret(secrets[key]?.value, key) ?? null } catch { return null }
}
export const hostOf = (url: string): string | null => { try { return new URL(url).hostname.toLowerCase() } catch { return null } }

/** A channel being checked: the body over the stored channel. A kind reads fields with `keep` and puts secrets into `secrets`. */
export class Draft {
  readonly body: Record<string, unknown>
  readonly prev: Channel | null
  readonly allowHttp: boolean
  /** Secrets this write sets (null removes one). */
  readonly secrets: Partial<Record<SecretKey, string | null>> = {}
  readonly warnings: string[] = []
  /** The signing secret made or rotated by this write (shown once). */
  newSigningSecret: string | null = null
  constructor(body: Record<string, unknown>, prev: Channel | null, allowHttp: boolean) { this.body = body; this.prev = prev; this.allowHttp = allowHttp }

  has(k: string): boolean { return this.body[k] !== undefined }
  /** A setting: the body's value, else the stored one. */
  keep<K extends keyof ChannelConfig>(k: K): unknown { return this.has(k) ? this.body[k] : this.prev?.config[k] }
  /** A one-line secret (a token, a key). `optional`: an empty value removes it. */
  secret(k: SecretKey, optional = false) {
    if (!this.has(k)) return
    const v = this.body[k]
    if (v === null || (optional && v === '')) { this.secrets[k] = null; return }
    const s = typeof v === 'string' ? v.trim() : ''
    if (!s || s.length > 2000 || /[\r\n]/.test(s)) throw invalidChannel(`${k} must be a non-empty string`, `Paste the ${k} as the provider shows it`)
    this.secrets[k] = s
  }
  /** The URL to post to: https, or http where private networks are allowed (a local test receiver). Returns the URL in force. */
  url(): string | null {
    if (this.has('url')) {
      if (this.body.url === null) { this.secrets.url = null; return null }
      let u: URL
      try { u = new URL(String(this.body.url)) } catch { throw invalidChannel('url must be a URL', 'Paste the whole webhook URL, starting with https://') }
      if (u.protocol !== 'https:' && !(this.allowHttp && u.protocol === 'http:')) throw invalidChannel('url must start with https://', 'Webhooks of Google Chat, Slack, Teams and Discord are https URLs')
      if (u.username || u.password) throw invalidChannel('url must not carry a user name or password', 'Put credentials into the token field instead')
      this.secrets.url = u.toString()
      return this.secrets.url
    }
    return this.prev ? safeOpen(this.prev.secrets, 'url') : null
  }
  /** Make the signing secret of a new channel, or a new one (rotateSecret: true). */
  signing() {
    if (this.prev?.secrets.signingSecret && this.body.rotateSecret !== true) return
    this.newSigningSecret = `whsec_${randomSecret(24)}`
    this.secrets.signingSecret = this.newSigningSecret
  }
}

/** What a message needs from the server on its way out. */
export interface SendContext {
  app: App
  manageUrl: string
  /** The level's name in an email's footer (“Acme website”, “the server”). */
  where: string
  /** Text messages the channel sent today (the daily cap). */
  smsToday: (channelId: string) => number
  allowPrivate: boolean
  /** A public image for a chat card's header (the Separe mark), null on a server the chat cannot reach. */
  imageUrl: string | null
  /** Post a Google Chat message as the project's chat app (src/chat/service.ts); returns the platform's message id. */
  postAsApp: (projectId: string, connectionId: string, space: string, message: Record<string, unknown>, threadKey: string | null) => Promise<string>
}

/** What a kind shows of a message: the JSON it posts, or a text with (an email) or without (an SMS) a subject. */
export interface Rendered { payload?: Record<string, unknown>; subject?: string; text?: string }
export type RenderMeta = Pick<Outgoing, 'id' | 'test' | 'rule' | 'events'> & { channel: Pick<Channel, 'id' | 'config'>; count: number; imageUrl: string | null; publicUrl: string }

export interface ChannelKindDefinition {
  kind: ChannelKind
  /** The name people know it by. */
  title: string
  /** One line for agents and people: what it is and what it needs. */
  needs: string
  /** The settings (ChannelConfig) it has; the project's settings file carries them. */
  settings: readonly (keyof ChannelConfig)[]
  /** Its secrets with these settings; the first ones it cannot work without. */
  secrets: (c: ChannelConfig) => { required: SecretKey[]; optional?: SecretKey[] }
  check: (d: Draft) => ChannelConfig
  /** Where it sends, without a secret (a URL by its origin). `origin`: the stored URL's, if it has one. */
  target: (c: ChannelConfig, origin: string | null) => string | null
  render: (m: Message, meta: RenderMeta) => Rendered
  send: (ctx: SendContext, c: Channel, o: Outgoing, r: Rendered) => Promise<Attempt>
}

const USER_AGENT = 'Separe-Notifications/1'
/** POST as a channel does it: Separe-Notifications/1, the answer cut to what the delivery log keeps. */
export async function channelPost(ctx: SendContext, url: string, body: string, headers: Record<string, string> = {}, secret: string | null = null): Promise<HttpAttempt> {
  const r = await post(url, body, { headers, secret, allowPrivate: ctx.allowPrivate, userAgent: USER_AGENT })
  return r.response ? { ...r, response: r.response.slice(0, 1000) } : r
}
export const unreadable = (what: string): Attempt => ({ ok: false, error: `${what} cannot be read (was SEPARE_SECRET_KEY changed?). Enter it again`, permanent: true })

/** A chat reached through its incoming webhook URL: Slack, Teams and Discord differ in the message and the URL's host. */
export function webhookChat(o: { kind: ChannelKind; title: string; needs: string; hosts: RegExp; message: (m: Message) => Record<string, unknown> }): ChannelKindDefinition {
  return {
    kind: o.kind, title: o.title, needs: o.needs, settings: [], secrets: () => ({ required: ['url'] }),
    check: (d) => { warnHost(d, o.title, o.hosts); return {} },
    target: (_c, origin) => origin,
    render: (m) => ({ payload: o.message(m) }),
    send: async (ctx, c, _o, r) => {
      const url = safeOpen(c.secrets, 'url')
      return url ? channelPost(ctx, url, JSON.stringify(r.payload)) : unreadable('The webhook URL')
    },
  }
}
/** Check the URL, and warn when its host is not the chat's (a wrong kind, or a proxy). */
export function warnHost(d: Draft, title: string, hosts: RegExp) {
  const url = d.url()
  const host = url ? hostOf(url) : null
  if (host && !hosts.test(host)) d.warnings.push(`The URL's host ${host} is not where ${title} webhooks live; check that the kind matches the URL`)
}
