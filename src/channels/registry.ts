// The channel kinds (core): one definition each in ./kinds/. Rules, digests and the automations' "Post to a channel" step
// send through them with one delivery path (src/notifications/service.ts: the queue, retries, the pause after repeated
// failures, the log). To add a kind: its name in ./types.ts (and the CHECK of notification_channels.kind, a migration),
// a file in ./kinds/, a row here, and its form in the Studio (admin/src/components/notifications/kinds.ts).
//
// Secrets (a webhook URL, which for the chats carries the key; SMS tokens; signing secrets) are sealed with
// SEPARE_SECRET_KEY (src/lib/secrets.ts) and never returned: a view shows whether each is set, and of a URL its origin.
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { isEnvRef, openSecret, sealSecrets, secretState, type StoredSecrets } from '../lib/secrets.ts'
import { Draft, invalidChannel, safeOpen, type ChannelKindDefinition, type RenderMeta, type SendContext } from './kind.ts'
import { CHANNEL_KINDS, SECRET_KEYS, type Attempt, type Channel, type ChannelConfig, type ChannelKind, type Message, type Outgoing, type SecretKey } from './types.ts'
import { slack } from './kinds/slack.ts'
import { teams } from './kinds/teams.ts'
import { discord } from './kinds/discord.ts'
import { googleChat } from './kinds/google-chat.ts'
import { webhook } from './kinds/webhook.ts'
import { email } from './kinds/email.ts'
import { sms } from './kinds/sms.ts'

export const CHANNELS: Record<ChannelKind, ChannelKindDefinition> = { slack, teams, discord, google_chat: googleChat, webhook, email, sms }

/** Consecutive failed attempts after which a channel pauses itself. */
export const PAUSE_AFTER_FAILURES = 10

const secretKeys = (kind: ChannelKind, c: ChannelConfig): SecretKey[] => { const s = CHANNELS[kind].secrets(c); return [...s.required, ...(s.optional ?? [])] }

const BODY_KEYS: readonly string[] = ['name', 'kind', 'enabled', 'paused', 'rotateSecret', 'connectionId', 'space', 'apiKey', ...new Set(Object.values(CHANNELS).flatMap((k) => k.settings)), ...SECRET_KEYS]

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
 * a secret field set to null removes it). `allowHttp`: http URLs (private networks allowed on this server). `envRefs`: a
 * secret field may be an environment reference ("env:TEAM_CHAT_WEBHOOK", an instance admin's choice, as in project
 * settings): it is checked with the variable's value and stored as the reference, unencrypted.
 */
export function checkChannel(b: ChannelInput, prev: Channel | null, o: { allowHttp: boolean; envRefs?: boolean }): CheckedChannel {
  if (!isObj(b)) throw invalidChannel('The body must be a channel object', 'Send { name, kind, … }: see the guide Notifications')
  const unknown = Object.keys(b).filter((k) => !BODY_KEYS.includes(k))
  if (unknown.length) throw invalidChannel(`Unknown field ${unknown.join(', ')}`, unknown.includes('format') ? `The kind says how a message looks: kind is one of ${CHANNEL_KINDS.join(', ')}` : `A channel has ${BODY_KEYS.join(', ')}`, { unknown })
  const refs: Record<string, string> = {}
  for (const k of SECRET_KEYS) {
    const v = b[k]
    if (!isEnvRef(v)) continue
    if (!o.envRefs) throw new SepareError(403, 'env_reference_forbidden', `Only an instance admin may set environment references (${k})`, { details: { field: k }, hint: 'Paste the value itself, or ask an instance admin to set the env: reference' })
    refs[k] = v
    b = { ...b, [k]: openSecret(v, k) } // checked as the value it stands for; secret_env_missing when the variable is not set
  }
  const name = b.name !== undefined ? String(b.name ?? '').trim() : prev?.name ?? ''
  if (!name || name.length > 100) throw invalidChannel('name is 1 to 100 characters', 'Name the channel after where it sends: “Team chat”, “On-call phones”')
  const kind = (b.kind !== undefined ? b.kind : prev?.kind) as ChannelKind
  if (!(CHANNEL_KINDS as readonly unknown[]).includes(kind)) throw invalidChannel(`kind must be one of ${CHANNEL_KINDS.join(', ')}`, CHANNEL_KINDS.map((k) => `${k}: ${CHANNELS[k].needs}`).join('. '), { kinds: CHANNEL_KINDS })
  if (prev && prev.kind !== kind) throw invalidChannel('A channel\'s kind cannot change', 'Create a new channel of the other kind, and delete this one')
  const d = new Draft(b, prev, o.allowHttp)
  const config = CHANNELS[kind].check(d)
  const changes: Record<string, string | null> = { ...d.secrets }
  // Secrets of another connector or transport do not stay behind.
  const allowed = new Set<string>(secretKeys(kind, config))
  for (const k of Object.keys(prev?.secrets ?? {})) if (!allowed.has(k)) changes[k] = null
  for (const k of Object.keys(changes)) if (!allowed.has(k) && changes[k] !== null) delete changes[k]
  const sealed = Object.fromEntries(Object.entries(changes).filter(([k, v]) => !(v !== null && refs[k])))
  const secrets = Object.values(sealed).some((v) => v !== null) ? sealSecrets(prev?.secrets ?? {}, sealed, undefined, { envRefs: o.envRefs }) : without(prev?.secrets ?? {}, sealed)
  for (const [k, ref] of Object.entries(refs)) if (changes[k]) secrets[k] = { value: ref, hint: ref, updatedAt: new Date().toISOString() }
  const missing = CHANNELS[kind].secrets(config).required.filter((k) => !secrets[k])
  if (missing.length) throw invalidChannel(`Missing ${missing.join(', ')}`, `A ${CHANNELS[kind].title} channel needs ${CHANNELS[kind].needs}`, { missing })
  return { name, kind, enabled: b.enabled !== undefined ? b.enabled === true : prev?.enabled ?? true, config, secrets, newSigningSecret: d.newSigningSecret, resume: b.paused === false, warnings: d.warnings }
}
function without(stored: StoredSecrets, changes: Record<string, string | null>): StoredSecrets {
  return Object.fromEntries(Object.entries(stored).filter(([k]) => changes[k] !== null))
}

/** The state a list shows: off, paused (failures, a person or an upgrade), failing (the last attempts failed), active. */
export function channelState(c: Pick<Channel, 'enabled' | 'pausedAt' | 'consecutiveFailures'>): 'off' | 'paused' | 'failing' | 'active' {
  return !c.enabled ? 'off' : c.pausedAt ? 'paused' : c.consecutiveFailures > 0 ? 'failing' : 'active'
}

/** A channel as the API shows it: never a secret; a URL by its origin. */
export function channelView(c: Channel, extra: { smsToday?: number; usedBy?: { id: string; name: string }[] } = {}) {
  const url = c.secrets.url ? safeOpen(c.secrets, 'url') : null
  // A URL's last characters are its credential (a chat's token): its hint is the origin, as the target shows it.
  const origin = url ? `${new URL(url).origin}/…` : null
  const secrets = Object.fromEntries(secretKeys(c.kind, c.config).map((k) => {
    const st = secretState(c.secrets, k)
    return [k, k === 'url' && st.set ? { ...st, hint: origin } : st]
  }))
  return {
    id: c.id, level: c.level, organizationId: c.organizationId, projectId: c.projectId, name: c.name, kind: c.kind, kindTitle: CHANNELS[c.kind].title, config: c.config,
    target: CHANNELS[c.kind].target(c.config, origin),
    secrets, enabled: c.enabled, state: channelState(c), pausedAt: c.pausedAt, pausedReason: c.pausedReason, consecutiveFailures: c.consecutiveFailures,
    lastSentAt: c.lastSentAt, lastFailedAt: c.lastFailedAt, lastError: c.lastError, createdAt: c.createdAt, updatedAt: c.updatedAt,
    ...(extra.smsToday !== undefined ? { smsToday: extra.smsToday } : {}), ...(extra.usedBy ? { usedBy: extra.usedBy } : {}),
  }
}

/** A message as this channel shows it (a rule's preview, and what `sendThrough` sends). */
export const renderFor = (c: Pick<Channel, 'id' | 'kind' | 'config'>, m: Message, meta: Omit<RenderMeta, 'channel'>) => CHANNELS[c.kind].render(m, { ...meta, channel: c })

/** One attempt to send a message through a channel. */
export function sendThrough(ctx: SendContext, c: Channel, o: Outgoing): Promise<Attempt> {
  const r = renderFor(c, o.message, { id: o.id, test: o.test, rule: o.rule, count: o.eventCount, events: o.events, imageUrl: ctx.imageUrl, publicUrl: ctx.app.config.publicUrl })
  return CHANNELS[c.kind].send(ctx, c, o, r)
}
