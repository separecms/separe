// The vocabulary of a channel (src/channels/, core): a place outside Separe a message goes to, and the message itself.
// The kinds and what each one does are in ./registry.ts; what sends through channels: the rules, the digests and the
// automations' "Post to a channel" step (the notifications module, src/notifications/).
import type { StoredSecrets } from '../lib/secrets.ts'

/** Where a channel, a rule or a digest is defined: the whole server, one organization, one project. */
export type Level = 'instance' | 'organization' | 'project'
export interface Owner { level: Level; organizationId: string | null; projectId: string | null }

export const CHANNEL_KINDS = ['slack', 'teams', 'discord', 'google_chat', 'webhook', 'email', 'sms'] as const
export type ChannelKind = typeof CHANNEL_KINDS[number]

/** The SMS connectors: two providers' HTTP APIs and a generic gateway. */
export const SMS_PROVIDERS = ['twilio', 'vonage', 'http'] as const
export type SmsProvider = typeof SMS_PROVIDERS[number]

/** A channel's settings without its secrets (the webhook URL, tokens and keys are sealed in `secrets`). */
export interface ChannelConfig {
  /** google_chat: messages about one thing (a document, a rule, a run) reply in one thread (default on) */
  threads?: boolean
  /** google_chat through a chat app: the project's chat connection that posts, instead of an incoming webhook URL */
  connectionId?: string
  /** google_chat through a chat app: the space it posts to (spaces/<id>; the app must be a member) */
  space?: string
  /** email: the addresses */
  addresses?: string[]
  /** sms */
  provider?: SmsProvider
  /** sms: the sender (an E.164 number or an alphanumeric sender id; Twilio: or a Messaging Service SID MG…) */
  sender?: string
  /** sms: the numbers in E.164 (+421…) */
  numbers?: string[]
  /** sms: the most messages a day (UTC), each number counts */
  dailyCap?: number
  /** sms: the link in the text is a short one of this server (/n/<code>, valid while the delivery is kept) */
  shortLinks?: boolean
  /** sms twilio: the Account SID (AC…) */
  accountSid?: string
  /** sms vonage: the API key */
  apiKey?: string
}
/** Every secret a kind may have: `url` (chats, webhook, http SMS gateway), `signingSecret` (webhook, http SMS), `authToken` (Twilio), `apiSecret` (Vonage), `token` (http SMS bearer). */
export const SECRET_KEYS = ['url', 'signingSecret', 'authToken', 'apiSecret', 'token'] as const
export type SecretKey = typeof SECRET_KEYS[number]

export interface Channel extends Owner {
  id: string
  name: string
  kind: ChannelKind
  config: ChannelConfig
  secrets: StoredSecrets
  enabled: boolean
  /** Paused after repeated failures, by a person, or by an upgrade (the reason says which); deliveries wait until it is resumed. */
  pausedAt: string | null
  pausedReason: string | null
  consecutiveFailures: number
  lastSentAt: string | null
  lastFailedAt: string | null
  lastError: string | null
  createdBy: string | null
  createdAt: string
  updatedAt: string
}

/** What a delivery keeps of an activity entry (no addresses, no details). */
export interface DeliveryEvent {
  id: string
  ts: string
  action: string
  summary: string
  actor: string | null
  target: string | null
  docType: string | null
  dataset: string | null
  projectId: string | null
  organizationId: string | null
  url: string | null
  /** What the entry is about (`<type>:<id>` of its target), for a chat's thread; null when it names nothing. */
  subject?: string | null
  /** The names of the fields or settings it changed (never values). */
  changed?: string[] | null
}

/** The message itself, before a channel's format: a title, a text, a link and, for a burst, one line per entry. */
export interface Message {
  title: string
  text: string
  url: string | null
  lines: { text: string; url: string | null }[]
  more: number
  /** Where it happened: “Demo site · Demo organization”. */
  subtitle?: string | null
  /** Key facts of one entry: Who, What, When, Changed. */
  facts?: { label: string; value: string }[]
  /** Messages with the same key belong in one chat thread (the entry's subject, else the rule). */
  thread?: string | null
  /** A digest's Markdown rendering (src/digest/targets.ts): Discord and the webhook kind carry it. */
  markdown?: string | null
  /** Who sent it, for an email's footer, when it is not a rule (a digest). */
  footer?: string | null
}

/** One message on its way to one channel, as a kind's `send` gets it. */
export interface Outgoing {
  id: string
  test: boolean
  message: Message
  events: DeliveryEvent[]
  eventCount: number
  rule: { id: string; name: string } | null
  /** Units (text messages) sent so far, and to whom: a retry never texts a number twice. */
  units: number
  progress: { sent?: string[] } | null
}

/** The outcome of one attempt. `permanent`: retrying cannot help (a 4xx answer, missing credentials, the daily cap). */
export interface Attempt { ok: boolean; status?: number | null; response?: string | null; error?: string | null; permanent?: boolean; skipped?: boolean; units?: number; progress?: { sent: string[] } }
