// The notifications module's own vocabulary (src/notifications/): rules and deliveries. Channels, their kinds and the
// message are core: src/channels/types.ts.
import type { ActivityMatch } from '../activity/match.ts'
import type { ChannelKind, DeliveryEvent, Message, Owner } from '../channels/types.ts'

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
  /** What groups or names it: a burst's key, an automation step's, a digest's. Internal: never in an answer. */
  batchKey: string | null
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
