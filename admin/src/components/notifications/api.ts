// The shapes of the notification routes (src/server/routes/notification-channels.ts) and the queries the pages of
// Notifications share.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import type { StatusInfo } from '@/components/app/ToneBadge'
import { channelKind, type ChannelKind } from './kinds'

export type Provider = 'twilio' | 'vonage' | 'http'
export interface ChannelConfig { threads?: boolean; addresses?: string[]; provider?: Provider; sender?: string; numbers?: string[]; dailyCap?: number; accountSid?: string; apiKey?: string; shortLinks?: boolean
  /** Google Chat through the project's chat app */ connectionId?: string; space?: string }
export interface Channel {
  id: string; name: string; kind: ChannelKind; config: ChannelConfig; target: string | null; secrets: Record<string, { set: boolean; hint: string | null }>
  enabled: boolean; state: 'active' | 'failing' | 'paused' | 'off'; pausedAt: string | null; pausedReason: string | null; consecutiveFailures: number
  lastSentAt: string | null; lastError: string | null; smsToday?: number; usedBy?: { id: string; name: string }[]
}
export type Filters = Record<string, string[]>
export interface Template { title?: string; text?: string }
export interface Quiet { from: string; to: string; timeZone: string }
export interface Rule {
  id: string; name: string; enabled: boolean; filters: Filters; channels: { id: string; name: string; kind: string; state: string }[]; template: Template | null
  batchSeconds: number; maxPerHour: number | null; quietHours: Quiet | null; includePrivate: boolean; lastMatchedAt: string | null
}
export interface Catalog { groups: { category: string; title: string; actions: { action: string; description: string }[] }[]; wildcards: { pattern: string; description: string }[]; placeholders: Record<string, string>; defaultTemplate: Required<Template>
  /** TES-847: the projects an organization's or the server's rule may name (absent for a project's rule). */
  projects?: { id: string; name: string }[] }
export interface Message { title: string; text: string; url: string | null; lines: { text: string; url: string | null }[]; more: number; subtitle?: string | null; facts?: { label: string; value: string }[] }
export interface Preview {
  checked: number; matched: number; entries: { id: string; ts: string; action: string; summary: string; actor: string | null; url: string }[]; message: Message | null
  channels: { id: string; name: string; kind: ChannelKind; payload?: Record<string, unknown>; text?: string; subject?: string }[]; quietUntil?: string
}
export interface Delivery {
  id: string; channelId: string; ruleId: string | null; status: 'pending' | 'sent' | 'failed' | 'skipped'; message: Message; eventCount: number; test: boolean; attempts: number
  nextAttemptAt: string | null; lastStatus: number | null; lastError: string | null; lastResponse: string | null; createdAt: string; channelName?: string; ruleName?: string | null
}

export const useRefresh = (base: string) => {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: ['notifications', base] })
}
export const useChannels = (base: string) => useQuery({ queryKey: ['notifications', base, 'channels'], queryFn: () => api<{ canManage: boolean; channels: Channel[] }>(`${base}/notification-channels`) })
export const useRules = (base: string) => useQuery({ queryKey: ['notifications', base, 'rules'], queryFn: () => api<{ canManage: boolean; rules: Rule[] }>(`${base}/notification-rules`) })

export const PROVIDERS: { id: Provider; label: string }[] = [{ id: 'twilio', label: 'Twilio' }, { id: 'vonage', label: 'Vonage' }, { id: 'http', label: 'HTTP gateway' }]
export const kindLabel = (c: Pick<Channel, 'kind' | 'config'>) => (c.kind === 'sms' ? `SMS · ${PROVIDERS.find((p) => p.id === c.config.provider)?.label ?? ''}` : c.config.connectionId ? `${channelKind(c.kind).label} · chat app` : channelKind(c.kind).label)
export const CHANNEL_STATUS: Record<string, StatusInfo> = { active: null, failing: { label: 'Failing', tone: 'warn' }, paused: { label: 'Paused', tone: 'bad' }, off: { label: 'Off', tone: 'muted' } }
