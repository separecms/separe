// The notifications module's vocabulary (src/notifications/): channels, rules, deliveries and the message they carry.
import type { StoredSecrets } from '../lib/secrets.ts'
import type { ActivityMatch } from '../activity/match.ts'

/** Where a channel or a rule is defined: the whole server, one organization, one project. */
export type Level = 'instance' | 'organization' | 'project'
export interface Owner { level: Level; organizationId: string | null; projectId: string | null }

/** TES-833: `chat` posts through a chat app connection of the project (the chat module), as the app, into a space. */
export const CHANNEL_KINDS = ['webhook', 'email', 'sms', 'chat'] as const
export type ChannelKind = typeof CHANNEL_KINDS[number]
/** What a webhook channel posts: a chat's incoming-webhook format, or Separe's signed JSON. */
export const WEBHOOK_FORMATS = ['google_chat', 'slack', 'teams', 'discord', 'json'] as const
export type WebhookFormat = typeof WEBHOOK_FORMATS[number]
export const FORMAT_TITLES: Record<WebhookFormat, string> = { google_chat: 'Google Chat', slack: 'Slack', teams: 'Microsoft Teams', discord: 'Discord', json: 'Signed JSON' }
/** The SMS connectors: two providers' HTTP APIs and a generic gateway. */
export const SMS_PROVIDERS = ['twilio', 'vonage', 'http'] as const
export type SmsProvider = typeof SMS_PROVIDERS[number]
export const SMS_TITLES: Record<SmsProvider, string> = { twilio: 'Twilio', vonage: 'Vonage', http: 'HTTP gateway' }

/** A channel's settings without its secrets (the webhook URL, tokens and keys are sealed in `secrets`). */
export interface ChannelConfig {
  /** webhook */
  format?: WebhookFormat
  /** webhook, Google Chat: messages about one thing (a document, a rule, a run) reply in one thread (default on) */
  threads?: boolean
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
  /** sms: TES-847: the link in the text is a short one of this server (/n/<code>, valid while the delivery is kept) */
  shortLinks?: boolean
  /** sms twilio: the Account SID (AC…) */
  accountSid?: string
  /** sms vonage: the API key */
  apiKey?: string
  /** chat (TES-833): the project's chat connection that sends (its app's credential) */
  connectionId?: string
  /** chat: the space the app posts to (Google Chat: spaces/<id>; the app must be a member) */
  space?: string
}
/** Secret keys per kind: `url` (webhook, http SMS gateway), `signingSecret` (signed JSON, http SMS), `authToken` (Twilio), `apiSecret` (Vonage), `token` (http SMS bearer). */
export const SECRET_KEYS = ['url', 'signingSecret', 'authToken', 'apiSecret', 'token'] as const
export type SecretKey = typeof SECRET_KEYS[number]

export interface Channel extends Owner {
  id: string
  name: string
  kind: ChannelKind
  config: ChannelConfig
  secrets: StoredSecrets
  enabled: boolean
  /** Paused after repeated failures (or by a person); deliveries wait until it is resumed. */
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

/** A message template: placeholders in braces ({summary}, {actor}, {project}, …, see render.ts). */
export interface RuleTemplate { title?: string; text?: string }
/** Hours when nothing is sent: what comes in waits, collapsed into one message, until they end. */
export interface QuietHours { from: string; to: string; timeZone: string }

export interface Rule extends Owner {
  id: string
  name: string
  enabled: boolean
  /** Which activity: the activity filter grammar (src/activity/match.ts). */
  filters: ActivityMatch
  /** Channel ids of the same level. */
  channels: string[]
  template: RuleTemplate | null
  /** Seconds a burst waits for more matching activity (one message); 0 sends each entry on its own. */
  batchSeconds: number
  /** The most messages per hour to each channel; the rest are counted as skipped. */
  maxPerHour: number | null
  quietHours: QuietHours | null
  /** Also activity of private document types and private datasets (off: their entries are never sent outside). */
  includePrivate: boolean
  lastMatchedAt: string | null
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
  /** TES-819: a digest's Markdown rendering (src/digest/targets.ts): Discord and signed JSON carry it. */
  markdown?: string | null
  /** TES-819: who sent it, for an email's footer, when it is not a rule (a digest). */
  footer?: string | null
}

export const DELIVERY_STATUSES = ['pending', 'sent', 'failed', 'skipped'] as const
export type DeliveryStatus = typeof DELIVERY_STATUSES[number]
export interface Delivery {
  id: string
  channelId: string
  ruleId: string | null
  status: DeliveryStatus
  events: DeliveryEvent[]
  eventCount: number
  message: Message
  test: boolean
  /** SMS sent by this delivery (the daily cap). */
  units: number
  progress: { sent?: string[] } | null
  attempts: number
  nextAttemptAt: string | null
  lastStatus: number | null
  lastError: string | null
  lastResponse: string | null
  createdAt: string
  completedAt: string | null
  channelName?: string
  channelKind?: ChannelKind
  ruleName?: string | null
}
