// The chat app (TES-833, part of the notifications module): the vocabulary shared by the service, the store and the platform
// adapters. An adapter turns one platform's HTTP into these shapes and back; the service never sees a platform's JSON.
//
// The adapter contract is a small subset of the Chat SDK's `Adapter` (verify, parse, post, edit, encode a thread id,
// answer a click), so a plugin could later wrap an `@chat-adapter/*` package for a long-tail platform with its
// configuration always passed explicitly (internal/chat-channels-design.md § 4).
import { SepareError } from '../lib/errors.ts'
import type { StoredSecrets } from '../lib/secrets.ts'

export const CHAT_PLATFORMS = ['google_chat', 'slack', 'teams'] as const
export type ChatPlatform = (typeof CHAT_PLATFORMS)[number]
export const PLATFORM_TITLES: Record<ChatPlatform, string> = { google_chat: 'Google Chat', slack: 'Slack', teams: 'Microsoft Teams' }

/** A connection's settings without its secrets, each platform its own. */
export interface ConnectionConfig {
  /** Google Chat: the Cloud project number (the token audience) and the service account's email. */
  projectNumber?: string
  clientEmail?: string
  /** Slack: the workspace the bot token belongs to and the app's bot user, read from Slack when the token is saved. */
  teamId?: string
  teamName?: string
  botUserId?: string
  /** Teams: the bot's Microsoft app ID and the Entra tenant it belongs to. */
  appId?: string
  tenantId?: string
}

/** A chat app connected to a project. */
export interface ChatConnection {
  id: string
  organizationId: string | null
  projectId: string | null
  platform: ChatPlatform
  name: string
  /** The dataset the assistant works in (null: the project's default). */
  dataset: string | null
  config: ConnectionConfig
  /** Sealed with SEPARE_SECRET_KEY. Google Chat: `privateKey`; Slack: `signingSecret`, `botToken`; Teams: `clientSecret`. */
  secrets: StoredSecrets
  enabled: boolean
  /** Answer in spaces with more people than the person and the app (off: direct messages only). */
  sharedSpaces: boolean
  lastEventAt: string | null
  lastSentAt: string | null
  lastFailedAt: string | null
  lastError: string | null
  consecutiveFailures: number
  createdBy: string | null
  createdAt: string
  updatedAt: string
}

/** A person's verified chat account. */
export interface ChatLink {
  id: string
  userId: string
  platform: ChatPlatform
  /** Where the account counts: '' for Google Chat (every connection), "<Slack team or Teams tenant>/<connection id>" where a link holds for one connection (ChatAdapter.linksPerConnection). */
  workspace: string
  /** The platform's stable user id (Google Chat users/…), never a name or an email. */
  platformUserId: string
  /** The name the chat showed when the person linked (for their own list only). */
  displayName: string | null
  connectionId: string | null
  linkedAt: string
  lastUsedAt: string | null
}

/** What an inbound event says, the same for every platform. */
export type ChatInbound = ChatMessageEvent | ChatClickEvent | ChatAddedEvent

interface EventBase {
  /** A one-to-one chat with the app (direct) or a space with more people (shared). */
  spaceType: 'direct' | 'shared'
  space: string
  /** The platform's thread id, encoded (gchat:<space>[:<base64url thread>][:dm]). */
  threadId: string
  /** The sender's stable platform id, never a display name. */
  senderId: string
  senderName: string
  /** The platform's workspace the event comes from (Slack team, Teams tenant); '' where user ids are global. */
  workspace: string
  /** A shared space that other organizations are in too (Slack Connect, a Teams shared channel): never answered with content. */
  external?: boolean
}
export interface ChatMessageEvent extends EventBase {
  kind: 'message'
  /** The platform's message id (dedupe). */
  messageId: string
  /** The text with the app's mention taken out. */
  text: string
  isBot: boolean
}
export interface ChatClickEvent extends EventBase {
  kind: 'click'
  /** The action the button names (CARD_ACTIONS). */
  action: string
  params: Record<string, string>
  /** Values of the card's inputs (the reason of a rejection). */
  inputs: Record<string, string>
  /** The message the card is in (edited with the outcome). */
  messageId: string | null
  /** The event's shape, so the answer uses the same one (Google Chat: a Chat app or a Workspace add-on). */
  shape: string
  /** The platform's id of this click (dedupe of a queued one). */
  eventId?: string
}
export interface ChatAddedEvent extends EventBase { kind: 'added'; shape: string; eventId?: string }
/** A request about the endpoint itself (Slack's url_verification), answered as it is. */
export interface ChatHandshake { kind: 'handshake'; answer: unknown }

/** A card, platform-neutral: the adapter renders it (Google Chat cardsV2, Slack Block Kit, Teams Adaptive Cards). */
export interface ChatCard {
  title: string
  subtitle?: string | null
  text?: string | null
  facts?: { label: string; value: string }[]
  /** A text input (a rejection's reason). */
  input?: { name: string; label: string; hint?: string }
  buttons?: ChatButton[]
  /** A line about the outcome, shown in place of the buttons once decided. */
  outcome?: string | null
}
export type ChatButton =
  | { label: string; action: string; params: Record<string, string>; primary?: boolean; danger?: boolean }
  | { label: string; url: string }

/**
 * What is posted: a text, a card, or both (the text is the notification a phone shows). `raw`: a message already in
 * the platform's format (a notification rendered by src/channels/kinds/google-chat.ts), sent as it is.
 */
export interface ChatOut {
  text?: string; card?: ChatCard; raw?: Record<string, unknown>
  /** The answer to a click that decided nothing: said to the person, and the card stays where the platform allows it. */
  refused?: boolean
}

/** One inbound HTTP request, as the route hands it over. */
/** `tooLarge`: the body passed the size limit and was not kept (refused once the platform is verified). */
export interface InboundRequest { authorization?: string; raw: string; tooLarge?: boolean; headers?: Record<string, string | undefined> }

/** What a write changes in a connection: its settings, the secrets to seal (null removes one), the names of the changed fields. */
export interface SettingsChange { config: ConnectionConfig; secrets: Record<string, string | null>; changed: string[] }
type Call = { allowPrivate: boolean }

/** The calls a platform adapter makes; `allowPrivate`: a local receiver is allowed (tests, a private server). */
export interface ChatAdapter {
  platform: ChatPlatform
  /** The fields of a connection only this platform has. */
  fields: readonly string[]
  /** What to check when a request is not verified, and what a connection in its setup state needs. */
  hints: { signature: string; setup: string }
  /** The least time between two edits of a streamed answer. */
  editIntervalMs: number
  /**
   * A linked account holds for the connection it was linked through only. True where the app's owner could send events in
   * another person's name: whoever knows a Slack signing secret can sign any body, and a Bot Framework token does not
   * cover the body. A project's admin must not become somebody else through an app of their own.
   */
  linksPerConnection: boolean
  /** Fields whose change unlinks the accounts of a connection (the app may belong to somebody else now). */
  relinkOn: readonly string[]
  /** Read this platform's fields of a write; throws 422 invalid_chat_connection. */
  settings(cur: ConnectionConfig, body: Record<string, unknown>): SettingsChange
  /** Facts only the platform knows, read once when credentials are saved (Slack: the token's workspace). */
  identify?(config: ConnectionConfig, secrets: Record<string, string | null>, o: Call): Promise<ConnectionConfig>
  /** The platform's part of a connection as the API shows it: never a secret. */
  view(c: ChatConnection): Record<string, unknown>
  /** The app manifest to paste, once the connection has what it needs for it. */
  manifest?(c: ChatConnection, o: { eventsUrl: string; publicUrl: string }): Record<string, unknown> | null
  /** Which config and secret fields a connection needs before it can verify and send. */
  required(c: ChatConnection): string[]
  /** The one workspace events may come from (undefined: the platform's signature already names the app's own). */
  workspaceOf?(c: ChatConnection): string
  /** Is this request from the platform for this connection? Fails closed. */
  verify(c: ChatConnection, req: InboundRequest, o: Call): Promise<boolean>
  /** The body of a verified request (default: JSON). */
  body?(raw: string): unknown
  /** The event of a verified body, or null for events the module ignores. */
  parse(body: unknown, c: ChatConnection): ChatInbound | ChatHandshake | null
  /** Post into a thread; returns the id edit() takes. */
  post(c: ChatConnection, threadId: string, m: ChatOut, o: Call & { threadKey?: string | null }): Promise<string>
  /** Replace a posted message (streaming, a card's outcome). */
  edit(c: ChatConnection, messageId: string, m: ChatOut, o: Call): Promise<void>
  /** Clicks and "added" events go through the queue and the card is edited, instead of being answered in the response alone. */
  queued?: boolean
  /** The synchronous answer to a click (the platform updates the message in place, or shows the text). */
  clickAnswer?(e: ChatClickEvent, m: ChatOut): unknown
  /** The synchronous answer to "added to a space": a greeting. */
  addedAnswer?(e: ChatAddedEvent, text: string): unknown
  /** Check the credentials (get a token); throws a SepareError with a hint. */
  check(c: ChatConnection, o: Call): Promise<void>
  /** A thread id for a space (a test message, a notification channel's target). */
  spaceThread(space: string): string
  /** The direct chat itself, for a notice that belongs to no question (default: the thread as it is). */
  noticeThread?(threadId: string): string
}

/** The app's name in a manifest: the connection's, or Separe while that is the platform's own name (which it does not allow, and which says nothing there). */
export const appName = (c: ChatConnection, own: RegExp, max: number) => (own.test(c.name) ? 'Separe' : c.name).slice(0, max).trim()

/** 422 invalid_chat_connection, naming the field. */
export const invalidConnection = (message: string, hint: string, field?: string) => new SepareError(422, 'invalid_chat_connection', message, { hint, ...(field ? { details: { field } } : {}) })
