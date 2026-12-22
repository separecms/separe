// TES-833: the chat app (the notifications module). A project's chat app connections (Settings › Notifications › Chat app, project
// admins) and a person's linked chat accounts (Account › Chat accounts). Routes: src/server/routes/chat.ts.
import { api } from './api'
import type { Tone } from './tone'

export type ChatPlatform = 'google_chat' | 'slack' | 'teams'
export interface StoredSecret { set: boolean; hint: string | null; updatedAt: string | null }
export type ChatConnectionState = 'setup' | 'active' | 'failing' | 'off'
export interface ChatConnection {
  id: string; platform: ChatPlatform; platformTitle: string; name: string; dataset: string | null; enabled: boolean; sharedSpaces: boolean
  /** Google Chat. */
  projectNumber?: string | null; clientEmail?: string | null; serviceAccountKey?: StoredSecret
  /** Slack: the workspace the bot token belongs to. */
  teamId?: string | null; teamName?: string | null; signingSecret?: StoredSecret; botToken?: StoredSecret
  /** Microsoft Teams. */
  appId?: string | null; tenantId?: string | null; clientSecret?: StoredSecret
  /** The app manifest to paste at the platform (null: not needed, or the app ID comes first). */
  manifest: Record<string, unknown> | null
  state: ChatConnectionState; missing: string[]; eventsUrl: string; people: number
  /** The notification channels that send through it: deleting the connection is refused while there are any. */
  channels: { id: string; name: string }[]
  lastEventAt: string | null; lastSentAt: string | null; lastFailedAt: string | null; lastError: string | null; consecutiveFailures: number; createdAt: string; updatedAt: string
}
/** The fields only one platform has. */
export type ChatCredentialField = 'projectNumber' | 'serviceAccountKey' | 'signingSecret' | 'botToken' | 'appId' | 'tenantId' | 'clientSecret'
export type ChatConnectionInput = { platform?: ChatPlatform; name?: string; dataset?: string | null; enabled?: boolean; sharedSpaces?: boolean } & Partial<Record<ChatCredentialField, string | null>>
export interface ChatTestResult { ok: boolean; checked: string[]; messageId: string | null; error: string | null; connection: ChatConnection }
export interface ChatLink { id: string; platform: string; platformTitle: string; displayName: string | null; app: { connectionId: string; name: string; project: string } | null; linkedAt: string; lastUsedAt: string | null }
/** A chat app the person can link an account to. */
export interface ChatLinkApp { connectionId: string; name: string; platform: ChatPlatform; platformTitle: string; project: { id: string; name: string } }
export interface ChatLinkCode { code: string; expiresAt: string; message: string; hint: string }

export const CHAT_STATE: Record<ChatConnectionState, { label: string; tone: Tone; text: string }> = {
  setup: { label: 'Setup', tone: 'warn', text: 'Finish the setup steps below: the app does not answer yet.' },
  active: { label: 'Active', tone: 'ok', text: 'The app answers people who linked their account.' },
  failing: { label: 'Failing', tone: 'bad', text: 'The last messages could not be sent. Check the credentials and test the connection.' },
  off: { label: 'Off', tone: 'muted', text: 'Turned off: the app answers nobody and sends nothing.' },
}

export const chatConnectionsApi = (pid: string) => {
  const base = `/v1/projects/${encodeURIComponent(pid)}/chat-connections`
  return {
    key: (...rest: unknown[]) => ['chat-connections', pid, ...rest],
    list: () => api<{ connections: ChatConnection[] }>(base).then((r) => r.connections),
    create: (body: ChatConnectionInput) => api<{ connection: ChatConnection }>(base, { method: 'POST', body }).then((r) => r.connection),
    update: (id: string, body: ChatConnectionInput) => api<{ connection: ChatConnection }>(`${base}/${encodeURIComponent(id)}`, { method: 'PATCH', body }).then((r) => r.connection),
    remove: (id: string) => api(`${base}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    test: (id: string, space?: string) => api<ChatTestResult>(`${base}/${encodeURIComponent(id)}/test`, { method: 'POST', body: space ? { space } : {} }),
  }
}

export const CHAT_LINKS_KEY = ['account', 'chat-links']
export const chatLinksApi = {
  list: () => api<{ links: ChatLink[]; apps: ChatLinkApp[] }>('/v1/auth/chat-links'),
  code: (connectionId?: string) => api<ChatLinkCode>('/v1/auth/chat-link-codes', { method: 'POST', body: connectionId ? { connectionId } : {} }),
  unlink: (id: string) => api(`/v1/auth/chat-links/${encodeURIComponent(id)}`, { method: 'DELETE' }),
}
