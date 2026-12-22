// The chat app (TES-833, part of the notifications module): the vocabulary shared by the service, the store and the platform
// adapters. An adapter turns one platform's HTTP into these shapes and back; the service never sees a platform's JSON.
//
// The adapter contract is a small subset of the Chat SDK's `Adapter` (verify, parse, post, edit, encode a thread id,
// answer a click), so a plugin could later wrap an `@chat-adapter/*` package for a long-tail platform with its
// configuration always passed explicitly (internal/chat-channels-design.md § 4).
import type { StoredSecrets } from '../lib/secrets.ts'

export const CHAT_PLATFORMS = ['google_chat'] as const
export type ChatPlatform = (typeof CHAT_PLATFORMS)[number]
export const PLATFORM_TITLES: Record<ChatPlatform, string> = { google_chat: 'Google Chat' }

/** A connection's settings without its secrets. Google Chat: the Cloud project number (the token audience) and the service account's email. */
export interface ConnectionConfig {
  projectNumber?: string
  clientEmail?: string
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
  /** Google Chat: `privateKey`, the service account's key (sealed with SEPARE_SECRET_KEY). */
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
  /** The platform workspace (Slack team, Teams tenant); '' where the platform's user ids are global (Google). */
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
  /** '' where user ids are global. */
  workspace: string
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
}
export interface ChatAddedEvent extends EventBase { kind: 'added'; shape: string }

/** A card, platform-neutral: the adapter renders it (Google Chat cardsV2; Slack Block Kit and Adaptive Cards later). */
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
export interface ChatOut { text?: string; card?: ChatCard; raw?: Record<string, unknown> }

/** One inbound HTTP request, as the route hands it over. */
/** `tooLarge`: the body passed the size limit and was not kept (refused once the platform is verified). */
export interface InboundRequest { authorization?: string; raw: string; tooLarge?: boolean; headers?: Record<string, string | undefined> }

/** The calls a platform adapter makes; `allowPrivate`: a local receiver is allowed (tests, a private server). */
export interface ChatAdapter {
  platform: ChatPlatform
  /** Which config and secret fields a connection needs before it can verify and send. */
  required(c: ChatConnection): string[]
  /** Is this request from the platform for this connection? Fails closed. */
  verify(c: ChatConnection, req: InboundRequest, o: { allowPrivate: boolean }): Promise<boolean>
  /** The event of a verified body, or null for events the module ignores. */
  parse(body: unknown): ChatInbound | null
  /** Post into a thread; returns the platform's message id. */
  post(c: ChatConnection, threadId: string, m: ChatOut, o: { allowPrivate: boolean; threadKey?: string | null }): Promise<string>
  /** Replace a posted message (streaming, a card's outcome). */
  edit(c: ChatConnection, messageId: string, m: ChatOut, o: { allowPrivate: boolean }): Promise<void>
  /** The synchronous answer to a click: the card as it is now (the platform updates the message in place). */
  clickAnswer(e: ChatClickEvent, m: ChatOut): unknown
  /** The synchronous answer to "added to a space": a greeting. */
  addedAnswer(e: ChatAddedEvent, text: string): unknown
  /** Check the credentials (get a token); throws a SepareError with a hint. */
  check(c: ChatConnection, o: { allowPrivate: boolean }): Promise<void>
  /** A thread id for a space (a notification channel's target). */
  spaceThread(space: string): string
}
