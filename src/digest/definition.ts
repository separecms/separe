// TES-819: a digest an administrator defines (the digests module), its shape and its checks. Stored as JSON in
// `digests.definition` (migration 090); the name and `enabled` have their own columns too.
//
//   {
//     "name": "Weekly editorial digest",
//     "description": "What the team published and what waits",          optional, shown in Account › Notifications
//     "dataset": "production",                                            project digests: the dataset sections read
//     "sections": [{ "key": "s1", "source": "recently-edited", "title": "Edited this week", "settings": { "limit": 8 } }, …],
//     "recipients": { "mode": "assigned", "people": ["usr_…"], "roles": ["editor"] },     or mode "subscribe"
//     "schedule": { "preset": "weekly", "hour": 8, "weekday": 1, "timeZone": "Europe/Bratislava", "quietWeekdays": [], "recipientZones": true },
//     "skipWhenEmpty": true,
//     "enabled": true
//   }
//
// A section's `source` is a dashboard widget of the digest's scope that has a digest adapter (src/digest/sources.ts),
// and its `settings` follow that widget's settings schema. Recipients are resolved at every run (./service.ts).
import { SepareError, badRequest } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { isTimeZone } from '../email/notifications.ts'
import { SCHEDULE_PRESETS, checkScheduleCron, scheduleCron, type DigestSchedule, type SchedulePreset } from './schedule.ts'
import { AUDIENCE_ROLES, MAX_TARGETS, audienceOf, targetKey, targetsOf, type AudienceRole, type DigestTarget } from './audience.ts' // TES-819 (5)

/** TES-819: a project's, an organization's, or (instance admins) the server's own digest. */
export type DigestLevel = 'project' | 'organization' | 'instance'
export interface DigestOwner { level: DigestLevel; projectId: string | null; organizationId: string | null }

export interface DigestSection { key: string; source: string; title: string | null; settings: Record<string, unknown> }
export const RECIPIENT_MODES = ['assigned', 'subscribe'] as const
export type RecipientMode = (typeof RECIPIENT_MODES)[number]
export interface DigestRecipients {
  /** assigned: the people and roles named here get it (each can unsubscribe); subscribe: members opt in (roles limit who may). */
  mode: RecipientMode
  /** User ids. */
  people: string[]
  /** Project: built-in roles (owner, admin, developer, editor, contributor, viewer) or custom roles (id or name); organization: administrator, developer, member; instance: admin (the instance admins). */
  roles: string[]
}
export interface DigestDefinition {
  name: string
  description: string | null
  dataset: string | null
  sections: DigestSection[]
  recipients: DigestRecipients
  schedule: DigestSchedule
  skipWhenEmpty: boolean
  enabled: boolean
  /** TES-819 (5): notification channels (every level) and chat spaces (project digests) that get the digest besides people (./targets.ts). Absent in older definitions. */
  targets?: DigestTarget[]
  /** TES-819 (5): the role a target's copy is rendered as (./audience.ts; project and organization digests). */
  audienceRole?: AudienceRole
  /** TES-819 (4): an AI summary opens each copy (./summary.ts); off by default. */
  aiSummary?: { enabled: boolean }
}

export const DIGEST_LIMITS = { sections: 12, people: 500, recipients: 500, perOwner: 20, name: 80, description: 300, title: 80 } as const
const KEY = /^[a-z0-9][a-z0-9_-]{0,31}$/

/** What a check needs to know about the place: its sources, its roles, its people, its default time zone. */
export interface CheckContext {
  level: DigestLevel
  /** The source ids of the scope (widgets with a digest adapter). */
  sources: string[]
  /** Check one section's settings against its source's schema: a message, or null. */
  settingsProblem(source: string, settings: Record<string, unknown>): string | null
  /** Roles that may be named. */
  roles: string[]
  /** May this user be named (a member of the project or organization)? */
  isMember(userId: string): boolean
  /** Project digests: the datasets of the project. */
  datasets: string[]
  /** The zone a schedule takes when it names none (the project's, else UTC). */
  defaultTimeZone: string
}

const sectionError = (path: string, message: string, hint: string, details: Record<string, unknown> = {}) =>
  new SepareError(400, 'digest_section_invalid', `${path}: ${message}`, { details: { path, ...details }, hint })

/** A digest's definition after the check, from a create (`prev` null) or a change (absent fields keep `prev`'s). */
export function checkDefinition(body: unknown, prev: DigestDefinition | null, c: CheckContext): DigestDefinition {
  if (!isObj(body)) throw badRequest('The body must be a digest: { name, sections, recipients, schedule }', undefined, 'list_digest_sources lists the sections a digest can have')
  const known = ['name', 'description', 'dataset', 'sections', 'recipients', 'schedule', 'skipWhenEmpty', 'enabled', 'targets', 'audienceRole', 'aiSummary']
  for (const k of Object.keys(body)) if (!known.includes(k)) throw badRequest(`Unknown field "${k}"`, { field: k }, `A digest has ${known.join(', ')}`)

  const name = body.name !== undefined ? text(body.name, 'name', DIGEST_LIMITS.name, true)! : prev?.name
  if (!name) throw badRequest('A digest needs a name', { field: 'name' }, 'name: "Weekly editorial digest"')
  const description = body.description !== undefined ? text(body.description, 'description', DIGEST_LIMITS.description, false) : prev?.description ?? null

  let dataset = body.dataset !== undefined ? (body.dataset === null || body.dataset === '' ? null : String(body.dataset)) : prev?.dataset ?? null
  if (c.level !== 'project') dataset = null
  else if (dataset !== null && !c.datasets.includes(dataset)) throw badRequest(`There is no dataset "${dataset.slice(0, 64)}" in this project`, { field: 'dataset', datasets: c.datasets }, `dataset is one of ${c.datasets.join(', ')}, or null for the project's default`)

  const sections = body.sections !== undefined ? checkSections(body.sections, c) : prev?.sections ?? []
  const recipients = body.recipients !== undefined ? checkRecipients(body.recipients, prev?.recipients ?? null, c) : prev?.recipients ?? { mode: 'assigned', people: [], roles: [] }
  const schedule = body.schedule !== undefined ? checkSchedule(body.schedule, prev?.schedule ?? null, c) : prev?.schedule ?? checkSchedule({}, null, c)
  const bool = (k: 'skipWhenEmpty' | 'enabled', def: boolean) => {
    if (body[k] === undefined) return prev ? prev[k] : def
    if (typeof body[k] !== 'boolean') throw badRequest(`${k} must be true or false`, { field: k })
    return body[k] as boolean
  }
  const targets = body.targets !== undefined ? checkTargetShape(body.targets, c) : targetsOf(prev)
  const audienceRole = body.audienceRole !== undefined && body.audienceRole !== null ? checkAudience(body.audienceRole, c) : audienceOf(prev)
  const aiSummary = body.aiSummary !== undefined ? checkAiSummary(body.aiSummary, c) : { enabled: prev?.aiSummary?.enabled === true }
  return { name, description, dataset, sections, recipients, schedule, skipWhenEmpty: bool('skipWhenEmpty', true), enabled: bool('enabled', true), targets, audienceRole, aiSummary }
}

// TES-819 (5): the shape of the targets; the channels and connections they name are checked by the service (./targets.ts).
function checkTargetShape(v: unknown, c: CheckContext): DigestTarget[] {
  const hint = '[{ "channel": "<notification channel id>" }, { "chat": "<chat connection id>", "space": "spaces/<id>" }]: list_digest_sources lists them under targets'
  if (v === null) return []
  if (!Array.isArray(v)) throw badRequest('targets must be a list', { field: 'targets' }, hint)
  if (v.length > MAX_TARGETS) throw new SepareError(400, 'digest_limit_reached', `A digest goes to at most ${MAX_TARGETS} channels`, { details: { limit: MAX_TARGETS }, hint: 'Send to fewer channels, or split the digest' })
  const seen = new Set<string>()
  const out: DigestTarget[] = []
  v.forEach((t, i) => {
    const path = `targets[${i}]`
    if (!isObj(t)) throw badRequest(`${path} must be an object`, { field: path }, hint)
    const keys = Object.keys(t)
    let target: DigestTarget
    if (typeof t.channel === 'string' && t.channel && keys.every((k) => k === 'channel')) target = { channel: t.channel.slice(0, 64) }
    else if (typeof t.chat === 'string' && t.chat && keys.every((k) => k === 'chat' || k === 'space')) {
      // Chat connections belong to a project: an organization's or the server's digest goes to their notification channels.
      if (c.level !== 'project') throw badRequest(`${path}: chat spaces are a project's (its chat connections)`, { field: path }, `An ${c.level === 'organization' ? 'organization' : 'server'} digest goes to the ${c.level === 'organization' ? 'organization' : 'server'}'s notification channels: { "channel": "<id>" }`)
      const space = typeof t.space === 'string' ? t.space.trim() : ''
      if (!space) throw badRequest(`${path}.space: a chat target names the space the app posts in`, { field: `${path}.space` }, 'Google Chat: spaces/<id> (open the space; its URL ends with /space/<id>). Add the app to the space first')
      target = { chat: t.chat.slice(0, 64), space: space.slice(0, 128) }
    } else throw badRequest(`${path} must be { channel } or { chat, space }`, { field: path }, hint)
    const key = targetKey(target)
    if (!seen.has(key)) { seen.add(key); out.push(target) }
  })
  return out
}

function checkAudience(v: unknown, c: CheckContext): AudienceRole {
  // A server digest's channels get what the instance admins get (the server's health, backups, storage, updates).
  if (c.level === 'instance' && v !== audienceOf(null)) throw badRequest('A server digest has no audience role', { field: 'audienceRole' }, 'Its channels get the server\'s sections as the instance admins see them (no content of any project): leave audienceRole out')
  if (!(AUDIENCE_ROLES as readonly unknown[]).includes(v)) throw badRequest(`audienceRole must be one of ${AUDIENCE_ROLES.join(', ')}`, { field: 'audienceRole' }, 'A channel\'s copy is rendered as this role, without private types, private datasets or form submissions (viewer is the safest)')
  return v as AudienceRole
}

// TES-819 (4): the AI summary, at every level. A project's digest uses the project's models and budget; an
// organization's and the server's use the server's models (./summary.ts).
function checkAiSummary(v: unknown, c: CheckContext): { enabled: boolean } {
  if (v === null) return { enabled: false }
  if (!isObj(v) || typeof v.enabled !== 'boolean' || Object.keys(v).some((k) => k !== 'enabled')) {
    throw badRequest('aiSummary must be { "enabled": true | false }', { field: 'aiSummary' }, `An AI summary of 2 to 4 sentences opens each copy (${c.level === 'project' ? 'the project\'s AI budget pays for it' : 'written by the server\'s models'})`)
  }
  return { enabled: v.enabled }
}

function text(v: unknown, field: string, max: number, required: boolean): string | null {
  if (v === null && !required) return null
  if (typeof v !== 'string') throw badRequest(`${field} must be text`, { field })
  const t = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  if (!t && required) throw badRequest(`${field} must not be empty`, { field })
  if (t.length > max) throw badRequest(`${field} has at most ${max} characters`, { field, max })
  return t || null
}

function checkSections(v: unknown, c: CheckContext): DigestSection[] {
  if (!Array.isArray(v)) throw sectionError('sections', 'must be a list of sections', 'sections: [{ "source": "tasks" }, { "source": "recently-edited", "title": "Edited this week" }]')
  if (v.length > DIGEST_LIMITS.sections) throw new SepareError(400, 'digest_limit_reached', `A digest has at most ${DIGEST_LIMITS.sections} sections (${v.length} given)`, { details: { limit: DIGEST_LIMITS.sections, sections: v.length }, hint: 'Split it into two digests, or leave out the sections that tell the least' })
  const keys = new Set<string>()
  return v.map((s, i) => {
    const path = `sections[${i}]`
    if (!isObj(s)) throw sectionError(path, 'must be an object { source, title?, settings? }', 'A section names its source: { "source": "tasks" }')
    for (const k of Object.keys(s)) if (!['key', 'source', 'title', 'settings'].includes(k)) throw sectionError(`${path}.${k}`, 'is not a field of a section', 'A section has key, source, title and settings')
    const source = typeof s.source === 'string' ? s.source : ''
    if (!c.sources.includes(source)) {
      throw new SepareError(400, 'digest_source_unknown', `${path}.source: there is no digest source "${source.slice(0, 80)}" for a ${c.level} digest`, {
        details: { path: `${path}.source`, source: source.slice(0, 80), sources: c.sources }, hint: `Sources here: ${c.sources.join(', ')} (list_digest_sources describes each, with its settings)` })
    }
    let key = typeof s.key === 'string' && s.key ? s.key : ''
    if (key && !KEY.test(key)) throw sectionError(`${path}.key`, 'must be 1 to 32 lowercase letters, digits, - or _', 'Leave the key out and one is made')
    if (!key || keys.has(key)) { let n = i + 1; while (keys.has(`s${n}`)) n++; key = `s${n}` }
    keys.add(key)
    const title = s.title === undefined || s.title === null || s.title === '' ? null : text(s.title, `${path}.title`, DIGEST_LIMITS.title, false)
    if (s.settings !== undefined && !isObj(s.settings)) throw sectionError(`${path}.settings`, 'must be an object', 'The settings follow the source\'s settingsSchema (list_digest_sources)')
    const settings = (s.settings ?? {}) as Record<string, unknown>
    const problem = c.settingsProblem(source, settings)
    if (problem) throw sectionError(`${path}.settings`, problem, `The settings of "${source}" follow its settingsSchema (list_digest_sources)`, { source })
    return { key, source, title, settings }
  })
}

function checkRecipients(v: unknown, prev: DigestRecipients | null, c: CheckContext): DigestRecipients {
  const hint = c.level === 'project' ? '{ "mode": "assigned", "people": ["usr_…"], "roles": ["editor", "admin"] } or { "mode": "subscribe", "roles": [] }'
    : c.level === 'organization' ? '{ "mode": "assigned", "roles": ["administrator"] } or { "mode": "subscribe" }' : '{ "mode": "assigned", "roles": ["admin"] } (every instance admin) or { "mode": "subscribe" }'
  if (!isObj(v)) throw badRequest('recipients must be an object', { field: 'recipients' }, hint)
  for (const k of Object.keys(v)) if (!['mode', 'people', 'roles'].includes(k)) throw badRequest(`recipients.${k} is not a field`, { field: `recipients.${k}` }, hint)
  const mode = (v.mode ?? prev?.mode ?? 'assigned') as RecipientMode
  if (!(RECIPIENT_MODES as readonly string[]).includes(mode)) throw badRequest('recipients.mode must be assigned or subscribe', { field: 'recipients.mode' }, 'assigned: the people and roles you name get it; subscribe: members choose it in Account › Notifications')
  const list = (k: 'people' | 'roles') => {
    const x = v[k] ?? prev?.[k] ?? []
    if (!Array.isArray(x) || x.some((y) => typeof y !== 'string' || !y)) throw badRequest(`recipients.${k} must be a list of ${k === 'people' ? 'user ids' : 'role names'}`, { field: `recipients.${k}` }, hint)
    return [...new Set(x as string[])]
  }
  const people = mode === 'subscribe' ? [] : list('people')
  const roles = list('roles')
  if (people.length > DIGEST_LIMITS.people) throw new SepareError(400, 'digest_limit_reached', `A digest names at most ${DIGEST_LIMITS.people} people`, { details: { limit: DIGEST_LIMITS.people }, hint: 'Name a role instead of each person' })
  const outsider = people.find((id) => !c.isMember(id))
  if (outsider) throw new SepareError(400, 'digest_recipient_not_member', `${outsider.slice(0, 64)} is not a member of this ${c.level}`, { details: { userId: outsider.slice(0, 64) }, hint: `Recipients are members of the ${c.level}: invite the person first, or leave them out (list_members lists the members)` })
  const unknownRole = roles.find((r) => !c.roles.includes(r))
  if (unknownRole) throw badRequest(`recipients.roles: there is no role "${unknownRole.slice(0, 64)}" here`, { field: 'recipients.roles', roles: c.roles }, `Roles here: ${c.roles.join(', ')}`)
  if (mode === 'assigned' && !people.length && !roles.length) throw badRequest('An assigned digest names people or roles', { field: 'recipients' }, 'Add people or roles, or use mode "subscribe" so members choose it themselves')
  return { mode, people, roles }
}

function checkSchedule(v: unknown, prev: DigestSchedule | null, c: CheckContext): DigestSchedule {
  const hint = '{ "preset": "weekly", "hour": 8, "weekday": 1 } (daily, weekly, monthly) or { "preset": "custom", "cron": "0 8 * * 1-5" }; with "timeZone", "quietWeekdays" (0 Sunday … 6 Saturday) and "recipientZones"'
  if (!isObj(v)) throw new SepareError(400, 'digest_schedule_invalid', 'schedule must be an object', { hint })
  for (const k of Object.keys(v)) if (!['preset', 'hour', 'weekday', 'monthDay', 'cron', 'timeZone', 'quietWeekdays', 'recipientZones'].includes(k)) throw new SepareError(400, 'digest_schedule_invalid', `schedule.${k} is not a field`, { hint })
  // Definitions saved before recipientZones existed read as true (the field is new and on by default).
  const base: DigestSchedule = { recipientZones: true, ...(prev ?? { preset: 'weekly', hour: 8, weekday: 1, monthDay: 1, cron: '', timeZone: c.defaultTimeZone, quietWeekdays: [] }) }
  const preset = (v.preset ?? base.preset) as SchedulePreset
  if (!(SCHEDULE_PRESETS as readonly string[]).includes(preset)) throw new SepareError(400, 'digest_schedule_invalid', `schedule.preset must be ${SCHEDULE_PRESETS.join(', ')}`, { hint })
  const int = (k: 'hour' | 'weekday' | 'monthDay', min: number, max: number) => {
    const x = v[k] ?? base[k]
    if (typeof x !== 'number' || !Number.isInteger(x) || x < min || x > max) throw new SepareError(400, 'digest_schedule_invalid', `schedule.${k} must be a whole number from ${min} to ${max}`, { hint })
    return x
  }
  const timeZone = (v.timeZone ?? base.timeZone) as string
  if (!isTimeZone(timeZone)) throw new SepareError(422, 'invalid_timezone', `Unknown time zone "${String(timeZone).slice(0, 64)}"`, { hint: 'Use an IANA name such as Europe/Bratislava, America/New_York or UTC' })
  const quiet = v.quietWeekdays ?? base.quietWeekdays
  if (!Array.isArray(quiet) || quiet.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new SepareError(400, 'digest_schedule_invalid', 'schedule.quietWeekdays must be a list of weekdays from 0 (Sunday) to 6 (Saturday)', { hint })
  if (new Set(quiet).size >= 7) throw new SepareError(400, 'digest_schedule_invalid', 'Every weekday is quiet: the digest would never go out', { hint: 'Leave at least one weekday out of quietWeekdays, or switch the digest off (enabled: false)' })
  const recipientZones = v.recipientZones ?? base.recipientZones
  if (typeof recipientZones !== 'boolean') throw new SepareError(400, 'digest_schedule_invalid', 'schedule.recipientZones must be true or false', { hint: 'true (the default): a person who set their own time zone gets a daily, weekly or monthly digest at its hour in their zone; false: everyone at the hour in timeZone' })
  const s: DigestSchedule = {
    preset, hour: int('hour', 0, 23), weekday: int('weekday', 0, 6), monthDay: int('monthDay', 1, 28), cron: '',
    timeZone, quietWeekdays: [...new Set(quiet as number[])].sort(), recipientZones,
  }
  if (preset === 'custom') {
    const cron = v.cron ?? (prev?.preset === 'custom' ? prev.cron : undefined)
    if (typeof cron !== 'string' || !cron.trim()) throw new SepareError(400, 'digest_schedule_invalid', 'A custom schedule needs cron', { hint })
    s.cron = cron.trim().replace(/\s+/g, ' ')
  } else s.cron = scheduleCron(s)
  checkScheduleCron(s.cron, s.timeZone)
  return s
}

/** One line for people: "Weekly on Monday at 08:00 (Europe/Bratislava)". */
export function scheduleLabel(s: DigestSchedule): string {
  const at = `${String(s.hour).padStart(2, '0')}:00`
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  const what = s.preset === 'daily' ? `Daily at ${at}` : s.preset === 'weekly' ? `Weekly on ${days[s.weekday]} at ${at}` : s.preset === 'monthly' ? `Monthly on day ${s.monthDay} at ${at}` : `On the schedule ${s.cron}`
  // Monday first, as people read a week: "not on Saturday or Sunday".
  const names = [...s.quietWeekdays].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => days[d])
  const quiet = names.length ? `, not on ${names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names[0]}` : ''
  return `${what}${quiet} (${s.timeZone})`
}

/**
 * TES-819: the zone a person's copy follows: their own time zone (Account › Notifications) for a daily, weekly or
 * monthly digest that follows recipients' zones, else the digest's. A custom (cron) schedule always runs in its own zone.
 */
export function recipientZone(s: DigestSchedule, own: string | null | undefined): string {
  return own && s.preset !== 'custom' && s.recipientZones !== false ? own : s.timeZone
}
