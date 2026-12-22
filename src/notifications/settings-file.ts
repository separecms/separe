// TES-847: the project's notifications to channels in its settings file (src/setup/settings-file.ts): the "notifications"
// section, { channels: [...], rules: [...] }, while the notifications module is on.
//
//   - Channels are matched by name and carry their settings: kind, enabled, threads (Google Chat), the email
//     addresses, the SMS provider, numbers, sender, daily cap, Account SID and shortLinks. Never a secret: a webhook URL,
//     a token or a key is in the file only as an environment reference ("url": "env:TEAM_CHAT_WEBHOOK", set by an
//     instance admin), anything else is refused (secret_in_file). A secret field left out or null keeps the target's.
//     The signing secret of a signed webhook is the server's and never travels; the Vonage API key neither.
//   - Rules are matched by name and name their channels by name (a channel of the same file or of the project).
//   - Push creates and updates, never deletes, through the notification routes (POST and PATCH …/notification-channels,
//     …/notification-rules), so their checks, permissions and activity entries apply.
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { isEnvRef } from '../lib/secrets.ts'
import { notifications } from './service.ts'
import { checkRule } from './rules.ts'
import { CHANNELS } from '../channels/registry.ts'
import { SECRET_KEYS, type Channel, type Owner } from '../channels/types.ts'
import type { Rule } from './types.ts'
import { fail as failed, moduleOff, same, type SettingsChange, type SettingsFileSection, type SettingsPlan, type SettingsProblem } from '../setup/settings-file-section.ts'
import { moduleEnabled } from '../modules.ts'

/** The settings of a channel the file carries (besides the secret fields, as env: references only). */
const CHANNEL_CONFIG_KEYS = Object.values(CHANNELS).flatMap((k) => k.settings)
const CHANNEL_KEYS = ['name', 'kind', 'enabled', ...CHANNEL_CONFIG_KEYS, ...SECRET_KEYS]
const RULE_KEYS = ['name', 'enabled', 'filters', 'channels', 'template', 'batchSeconds', 'maxPerHour', 'quietHours', 'includePrivate'] as const

export interface NotificationsSection { channels: Obj[]; rules: Obj[] }

const ownerOf = (projectId: string): Owner => ({ level: 'project', projectId, organizationId: null })

function channelEntry(c: Channel): Obj {
  const out: Obj = { name: c.name, kind: c.kind, enabled: c.enabled }
  for (const k of CHANNEL_CONFIG_KEYS) if (c.config[k] !== undefined) out[k] = c.config[k]
  for (const k of SECRET_KEYS) if (isEnvRef(c.secrets[k]?.value)) out[k] = c.secrets[k]!.value
  return out
}
function ruleEntry(r: Rule, names: Map<string, string>): Obj {
  return { name: r.name, enabled: r.enabled, filters: r.filters, channels: r.channels.map((id) => names.get(id)).filter(Boolean), template: r.template, batchSeconds: r.batchSeconds,
    maxPerHour: r.maxPerHour, quietHours: r.quietHours, includePrivate: r.includePrivate }
}

/** The section of the pulled file, by name. */
function exportableNotifications(app: App, projectId: string): NotificationsSection {
  const svc = notifications(app)
  const owner = ownerOf(projectId)
  const channels = svc.store.channels(owner)
  const names = new Map(channels.map((c) => [c.id, c.name]))
  return {
    channels: channels.map(channelEntry).sort((a, b) => String(a.name).localeCompare(String(b.name))),
    rules: svc.store.rules(owner).map((r) => ruleEntry(r, names)).sort((a, b) => String(a.name).localeCompare(String(b.name))),
  }
}

type Out = Pick<SettingsPlan, 'changes' | 'problems' | 'steps'>

/**
 * Plan the section: the problems of its shape and of each entry (each checked with the routes' own dry run), the
 * changes and the steps. `moduleOn`: the notifications module is on once the file's settings are saved.
 */
function planNotifications(app: App, projectId: string, file: unknown, base: string, principal: Principal | undefined, moduleOn: boolean, out: Out & { moduleOff: () => Omit<SettingsProblem, 'path'> }) {
  if (file === undefined) return
  if (!isObj(file)) { out.problems.push({ path: 'notifications', code: 'invalid', message: 'notifications must be { "channels": [ … ], "rules": [ … ] }' }); return }
  for (const k of Object.keys(file)) if (k !== 'channels' && k !== 'rules') out.problems.push({ path: `notifications.${k}`, code: 'unknown_key', message: `Unknown key "${k}"`, hint: 'The section has channels and rules' })
  for (const k of ['channels', 'rules'] as const) if (file[k] !== undefined && !Array.isArray(file[k])) out.problems.push({ path: `notifications.${k}`, code: 'invalid', message: `notifications.${k} must be an array` })
  if (out.problems.some((p) => p.path.startsWith('notifications'))) return
  const svc = notifications(app)
  const owner = ownerOf(projectId)
  const actor: Principal = principal ?? { kind: 'anonymous' } as Principal
  const stored = svc.store.channels(owner)
  const changes: SettingsChange[] = []
  const steps: SettingsPlan['steps'] = []
  const problems = out.problems
  const path = `${base}/notification-channels`

  // ---- channels (by name; created or updated, never deleted)
  const fileNames = new Set<string>()
  for (const [i, raw] of ((file.channels ?? []) as unknown[]).entries()) {
    const at = `notifications.channels[${i}]`
    if (!isObj(raw) || typeof raw.name !== 'string' || !raw.name.trim()) { problems.push({ path: at, code: 'invalid', message: 'A channel needs a name' }); continue }
    const before = problems.length
    for (const k of Object.keys(raw)) {
      if (k === 'apiKey') problems.push({ path: `${at}.apiKey`, code: 'secret_in_file', message: 'The Vonage API key is not part of a settings file', hint: 'Leave it out: an existing channel keeps its key; set a new channel\'s key in the Studio (Settings › Notifications to channels)' })
      else if (!CHANNEL_KEYS.includes(k)) problems.push({ path: `${at}.${k}`, code: 'unknown_key', message: `Unknown key "${k}"`, hint: `A channel has ${CHANNEL_KEYS.join(', ')}` })
    }
    for (const k of SECRET_KEYS) {
      const v = raw[k]
      if (v !== undefined && v !== null && !isEnvRef(v)) problems.push({ path: `${at}.${k}`, code: 'secret_in_file', message: `${at}.${k} holds a secret`, hint: `Secrets never go into a settings file: use an environment reference ("${k}": "env:TEAM_CHAT_WEBHOOK", set by an instance admin), or leave it out to keep the target's` })
    }
    if (fileNames.has(raw.name)) problems.push({ path: at, code: 'invalid', message: `The channel "${raw.name}" is in the file twice` })
    fileNames.add(raw.name)
    const matches = stored.filter((c) => c.name === raw.name)
    if (matches.length > 1) problems.push({ path: at, code: 'conflict', message: `${matches.length} channels of the project are named "${raw.name}"`, hint: 'Rename them so each name is unique, then push again' })
    if (problems.length > before) continue
    const body = Object.fromEntries(Object.entries(raw).filter(([k, v]) => !((SECRET_KEYS as readonly string[]).includes(k) && v === null)))
    const prev = matches[0] ?? null
    const label = `notifications.channels[${JSON.stringify(raw.name)}]`
    const cur = prev ? channelEntry(prev) : null
    const changed = cur ? Object.keys(body).filter((k) => k !== 'name' && !same(cur[k], body[k])) : []
    if (prev && !changed.length) continue
    try { svc.upsertChannel(owner, prev?.id ?? null, prev ? Object.fromEntries(changed.map((k) => [k, body[k]])) : body, actor, true) } catch (e) { failed(problems, at, e); continue }
    if (!prev) {
      changes.push({ section: 'notifications', path: label, action: 'create', to: body })
      steps.push({ label, method: 'POST', path, body })
    } else {
      for (const k of changed) changes.push({ section: 'notifications', path: `${label}.${k}`, action: 'update', from: cur![k], to: body[k] })
      steps.push({ label, method: 'PATCH', path: `${path}/${encodeURIComponent(prev.id)}`, body: Object.fromEntries(changed.map((k) => [k, body[k]])) })
    }
  }

  // ---- rules (by name; their channels by name, resolved when the step runs: a channel may be new in this push)
  const known = new Set([...stored.map((c) => c.name), ...fileNames])
  const names = new Map(stored.map((c) => [c.id, c.name]))
  const rules = svc.store.rules(owner)
  const seen = new Set<string>()
  for (const [i, raw] of ((file.rules ?? []) as unknown[]).entries()) {
    const at = `notifications.rules[${i}]`
    if (!isObj(raw) || typeof raw.name !== 'string' || !raw.name.trim()) { problems.push({ path: at, code: 'invalid', message: 'A rule needs a name' }); continue }
    const before = problems.length
    for (const k of Object.keys(raw)) if (!(RULE_KEYS as readonly string[]).includes(k)) problems.push({ path: `${at}.${k}`, code: 'unknown_key', message: `Unknown key "${k}"`, hint: `A rule has ${RULE_KEYS.join(', ')}` })
    if (seen.has(raw.name)) problems.push({ path: at, code: 'invalid', message: `The rule "${raw.name}" is in the file twice` })
    seen.add(raw.name)
    const matches = rules.filter((r) => r.name === raw.name)
    if (matches.length > 1) problems.push({ path: at, code: 'conflict', message: `${matches.length} rules of the project are named "${raw.name}"`, hint: 'Rename them so each name is unique, then push again' })
    if (raw.channels !== undefined && (!Array.isArray(raw.channels) || raw.channels.some((n) => typeof n !== 'string'))) problems.push({ path: `${at}.channels`, code: 'invalid', message: 'channels is a list of channel names' })
    if (problems.length > before) continue
    const prev = matches[0] ?? null
    try { checkRule(raw, prev ? { ...prev, channels: prev.channels.map((id) => names.get(id) ?? id) } : null, 'project', (n) => known.has(n)) } catch (e) { failed(problems, at, e); continue }
    const label = `notifications.rules[${JSON.stringify(raw.name)}]`
    const cur = prev ? ruleEntry(prev, names) : null
    const changed = cur ? Object.keys(raw).filter((k) => k !== 'name' && !same(cur[k], raw[k])) : []
    if (prev && !changed.length) continue
    const body = prev ? Object.fromEntries(changed.map((k) => [k, raw[k]])) : raw
    // The channels' ids once the channel steps above have run.
    const resolve = (b: unknown) => {
      const o = b as Obj
      if (!Array.isArray(o.channels)) return o
      const ids = new Map(svc.store.channels(owner).map((c) => [c.name, c.id]))
      return { ...o, channels: (o.channels as string[]).map((n) => ids.get(n) ?? n) }
    }
    if (!prev) {
      changes.push({ section: 'notifications', path: label, action: 'create', to: raw })
      steps.push({ label, method: 'POST', path: `${base}/notification-rules`, body, resolve })
    } else {
      for (const k of changed) changes.push({ section: 'notifications', path: `${label}.${k}`, action: 'update', from: cur![k], to: raw[k] })
      steps.push({ label, method: 'PATCH', path: `${base}/notification-rules/${encodeURIComponent(prev.id)}`, body, resolve })
    }
  }
  if (!changes.length) return
  if (!moduleOn) { problems.push({ path: 'notifications', ...out.moduleOff() }); return }
  out.changes.push(...changes)
  out.steps.push(...steps)
}

export const NOTIFICATIONS_FILE_SECTION: SettingsFileSection = {
  key: 'notifications', is: 'object',
  export: (app, projectId) => (moduleEnabled(app, 'notifications', projectId) ? exportableNotifications(app, projectId) : null),
  plan: ({ app, projectId, value, base, principal, mods, out }) =>
    planNotifications(app, projectId, value, base, principal, mods.after('notifications'), { ...out, moduleOff: () => moduleOff('notifications', 'the "notifications" section', mods) }),
}
