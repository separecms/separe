// TES-941: Server admin › Message log: every email and every channel message of the server, its organizations and its
// projects. API: GET /v1/instance/messages (the list), …/stats (the same filters), …/:id (src/server/routes/message-log.ts).
import { api } from './api'
import type { EmailDetail } from './email'
import type { Delivery } from '@/components/notifications/api'
import type { StatusInfo } from '@/components/app/ToneBadge'

export type MessageStatus = 'sent' | 'waiting' | 'failed' | 'skipped' | 'captured'
export type MessageLevel = 'server' | 'organization' | 'project'
interface Named { id: string; name: string }
export interface MessagePlace { level: MessageLevel; organization: Named | null; project: Named | null }
export interface LogMessage extends MessagePlace {
  id: string
  kind: 'email' | 'channel'
  /** `email`, or the kind of the channel. */
  type: string
  status: MessageStatus
  /** The word of the log it comes from: `bounced`, `pending`. */
  originalStatus: string
  source: string
  template: string | null
  subject: string
  /** An email's recipients; a channel message has none. */
  to: string[] | null
  recipientsHidden?: boolean
  channel: { id: string; name: string; kind: string | null } | null
  rule: Named | null
  provider: string | null
  attempts: number
  error: { code?: string; message: string; hint?: string; status?: number } | null
  createdAt: string
  completedAt: string | null
}
export interface MessageTotals { total: number; byStatus: Record<MessageStatus, number>; failureRate: number | null }
export type MessagePlaceTotals = MessagePlace & MessageTotals & { lastFailedAt: string | null }
export interface MessageStats extends MessageTotals {
  previous?: MessageTotals & { from: string; to: string }
  series: { unit: 'hour' | 'day'; buckets: ({ at: string; total: number } & Record<MessageStatus, number>)[] }
  /** The places with the most failures first (50 at most). */
  places: MessagePlaceTotals[]
  templates: { template: string; total: number; failed: number }[]
  errors: { error: string; count: number; lastAt: string; types: string[] }[]
}
export interface MessageListPage { messages: LogMessage[]; total: number; page: number; pages: number; pageSize: number }
type SendAgain = { method: 'POST'; path: string } | null
export type MessageDetail = { entry: LogMessage; sendAgain: SendAgain } & (EmailDetail | { delivery: Delivery })
export const isEmailDetail = (d: MessageDetail): d is MessageDetail & EmailDetail => 'message' in d

export const MESSAGE_STATUS: Record<MessageStatus, NonNullable<StatusInfo>> = {
  sent: { label: 'Sent', tone: 'ok' }, waiting: { label: 'Waiting', tone: 'info' }, failed: { label: 'Failed', tone: 'bad' },
  skipped: { label: 'Skipped', tone: 'warn' }, captured: { label: 'Dev inbox', tone: 'violet' },
}
export const LEVEL_NAME: Record<MessageLevel, string> = { server: 'Server', organization: 'Organization', project: 'Project' }

type Query = Record<string, string | undefined>
export const messageKeys = {
  all: ['instance-messages'] as const,
  list: (q: Query) => ['instance-messages', 'list', q] as const,
  stats: (q: Query) => ['instance-messages', 'stats', q] as const,
  message: (id: string) => ['instance-messages', 'message', id] as const,
}
const BASE = '/v1/instance/messages'
export const messagesApi = {
  list: (q: Query) => api<MessageListPage>(BASE, { query: q }),
  stats: (q: Query) => api<MessageStats>(`${BASE}/stats`, { query: { ...q, compare: 'previous' } }),
  message: (id: string) => api<MessageDetail>(`${BASE}/${encodeURIComponent(id)}`),
  /** Through the resend or the retry of the log the message comes from. */
  sendAgain: <T,>(to: NonNullable<SendAgain>) => api<T>(to.path, { method: to.method }),
}
/** The log of the server's and its organizations' own mail (Server admin › Email links here). */
export const ACCOUNT_MAIL_LOG = '/instance/messages?level=server,organization&type=email&range=30d'
