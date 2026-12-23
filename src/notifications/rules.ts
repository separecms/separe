// The notifications module: checking a rule, and which activity a rule may send. A rule forwards only activity its
// level's administrators read in their own activity log: a project's rule its project's entries; an organization's
// rule the entries of the organization and its projects (outsiders already redacted there, src/activity/outsiders.ts);
// the server's rule every entry. Activity of private document types and private datasets stays in the Studio unless
// the rule opts in (includePrivate): a channel is outside Separe, and its readers are not the level's members.
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { isTimeZone, localParts, zonedToUtc } from '../lib/time-zone.ts'
import { narrowEvent } from '../activity/store.ts'
import { eventMatches, type ActivityDims } from '../activity/filters.ts'
import { parseActivityMatch } from '../activity/match.ts'
import type { ActivityEvent } from '../activity/types.ts'
import { PLACEHOLDERS } from './render.ts'
import type { Owner } from '../channels/types.ts'
import type { QuietHours, Rule, RuleTemplate } from './types.ts'

export const MAX_BATCH_SECONDS = 3600
export const MAX_PER_HOUR = 1000
export const MAX_CHANNELS_PER_RULE = 10
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/

const bad = (message: string, hint: string, details?: Record<string, unknown>) => new SepareError(422, 'invalid_notification_rule', message, { ...(details ? { details } : {}), hint })

export interface RuleInput { [k: string]: unknown }
export type CheckedRule = Pick<Rule, 'name' | 'enabled' | 'filters' | 'channels' | 'template' | 'batchSeconds' | 'maxPerHour' | 'quietHours' | 'includePrivate'>

/**
 * Check a rule body. `prev`: the stored rule (an update keeps absent fields). `channelOk`: whether a channel id is one
 * of this level's channels.
 */
export function checkRule(b: RuleInput, prev: Rule | null, level: Owner['level'], channelOk: (id: string) => boolean): CheckedRule {
  if (!isObj(b)) throw bad('The body must be a rule object', 'Send { name, filters: { action: [...] }, channels: [<channel id>] }')
  const has = (k: string) => b[k] !== undefined
  const name = has('name') ? String(b.name ?? '').trim() : prev?.name ?? ''
  if (!name || name.length > 100) throw bad('name is 1 to 100 characters', 'Say what the rule sends: “Published posts to the team chat”')
  const enabled = has('enabled') ? b.enabled === true : prev?.enabled ?? true
  const filters = has('filters') ? parseActivityMatch(b.filters, level, { requireAction: true }) : prev?.filters ?? parseActivityMatch(undefined, level, { requireAction: true })
  const channels = has('channels') ? b.channels : prev?.channels
  if (!Array.isArray(channels) || !channels.length || channels.length > MAX_CHANNELS_PER_RULE) throw bad(`channels is a list of 1 to ${MAX_CHANNELS_PER_RULE} channel ids of this ${level}`, 'Create a channel first (…/notification-channels), then name its id here')
  const ids = [...new Set(channels.map(String))]
  const unknown = ids.filter((id) => !channelOk(id))
  if (unknown.length) throw bad(`Unknown channel${unknown.length === 1 ? '' : 's'} at this ${level}: ${unknown.join(', ')}`, `A rule sends to the channels of its own ${level}; list them with GET …/notification-channels`, { unknown })
  let template: RuleTemplate | null = prev?.template ?? null
  if (has('template')) {
    if (b.template === null) template = null
    else {
      if (!isObj(b.template)) throw bad('template is { title?, text? }', `Placeholders: ${Object.keys(PLACEHOLDERS).map((k) => `{${k}}`).join(' ')}`)
      const t = b.template as Record<string, unknown>
      const out: RuleTemplate = {}
      for (const k of ['title', 'text'] as const) {
        if (t[k] === undefined || t[k] === null || t[k] === '') continue
        if (typeof t[k] !== 'string' || (t[k] as string).length > (k === 'title' ? 200 : 1000)) throw bad(`template.${k} is text of up to ${k === 'title' ? 200 : 1000} characters`, 'Leave it out for the default of each action')
        const unknownPh = [...(t[k] as string).matchAll(/\{([a-z]+)\}/g)].map((m) => m[1]).filter((p) => !(p in PLACEHOLDERS))
        if (unknownPh.length) throw bad(`Unknown placeholder {${unknownPh[0]}} in template.${k}`, `Placeholders: ${Object.keys(PLACEHOLDERS).map((x) => `{${x}}`).join(' ')}`)
        out[k] = (t[k] as string).trim()
      }
      template = Object.keys(out).length ? out : null
    }
  }
  const batchSeconds = has('batchSeconds') ? Number(b.batchSeconds ?? 0) : prev?.batchSeconds ?? 0
  if (!Number.isInteger(batchSeconds) || batchSeconds < 0 || batchSeconds > MAX_BATCH_SECONDS) throw bad(`batchSeconds is a whole number from 0 to ${MAX_BATCH_SECONDS}`, '0 sends every entry on its own; 60 collects a burst of a minute into one message')
  const maxPerHour = has('maxPerHour') ? (b.maxPerHour === null ? null : Number(b.maxPerHour)) : prev?.maxPerHour ?? null
  if (maxPerHour !== null && (!Number.isInteger(maxPerHour) || maxPerHour < 1 || maxPerHour > MAX_PER_HOUR)) throw bad(`maxPerHour is a whole number from 1 to ${MAX_PER_HOUR}, or null for no limit`, 'Messages over the limit are not sent; the delivery log counts them')
  const quietHours = has('quietHours') ? checkQuiet(b.quietHours) : prev?.quietHours ?? null
  const includePrivate = has('includePrivate') ? b.includePrivate === true : prev?.includePrivate ?? false
  return { name, enabled, filters, channels: ids, template, batchSeconds, maxPerHour, quietHours, includePrivate }
}

function checkQuiet(v: unknown): QuietHours | null {
  if (v === null) return null
  const q = isObj(v) ? v as Record<string, unknown> : null
  const ex = { from: '22:00', to: '07:00', timeZone: 'Europe/Bratislava' }
  if (!q || typeof q.from !== 'string' || typeof q.to !== 'string' || !HHMM.test(q.from) || !HHMM.test(q.to) || q.from === q.to) throw bad('quietHours is { from: "HH:MM", to: "HH:MM", timeZone }', 'Two different times of day, 24-hour clock', { example: ex })
  const tz = typeof q.timeZone === 'string' && q.timeZone ? q.timeZone : 'UTC'
  if (!isTimeZone(tz)) throw bad(`Unknown time zone ${tz}`, 'An IANA time zone such as Europe/Bratislava or America/New_York', { example: ex })
  return { from: q.from, to: q.to, timeZone: tz }
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))
/** When the quiet hours around `now` end (epoch ms), or null when `now` is outside them. */
export function quietUntil(q: QuietHours | null, now = Date.now()): number | null {
  if (!q) return null
  const p = localParts(now, q.timeZone)
  const m = p.hour * 60 + p.minute, from = minutes(q.from), to = minutes(q.to)
  const inside = from < to ? m >= from && m < to : m >= from || m < to
  if (!inside) return null
  const day = m < to ? p.day : p.day + 1
  return zonedToUtc(p.year, p.month, day, Math.floor(to / 60), to % 60, 0, 0, q.timeZone)
}

/** Is the entry in the rule's level (the level's administrators read it in their activity log)? */
export function inLevel(e: Pick<ActivityEvent, 'projectId' | 'organizationId'>, o: Pick<Owner, 'level' | 'organizationId' | 'projectId'>): boolean {
  if (o.level === 'project') return e.projectId === o.projectId
  if (o.level === 'organization') return !!o.organizationId && e.organizationId === o.organizationId
  return true
}

/** What a project keeps from outside readers: its private document types and private datasets. */
const NO_IDS: ReadonlySet<string> = new Set()

/** `fields` (TES-954): document type → its private fields, which an entry then does not name. */
export interface PrivateParts { types: Set<string>; datasets: Set<string>; fields?: Record<string, string[]> }

/**
 * The entry as a rule may send it, or null. Outside its level: null. Without includePrivate: entries of a private
 * type or dataset are null, and a bulk entry loses the documents of private types (narrowEvent, as for a reader
 * without access to them).
 */
export function visibleTo(e: ActivityEvent, rule: Pick<Rule, 'level' | 'organizationId' | 'projectId' | 'includePrivate'>, privateOf: (projectId: string) => PrivateParts,
  restrictedOf: (projectId: string, dataset: string) => ReadonlySet<string> = () => NO_IDS): ActivityEvent | null {
  if (!inLevel(e, rule)) return null
  // TES-556: restricted documents never leave through a channel, includePrivate or not (a channel has no person to
  // hold to the document's list): their entries are null, and bulk entries do not list them.
  if (e.projectId && e.dataset) {
    const restricted = restrictedOf(e.projectId, e.dataset)
    if (restricted.size) {
      if (typeof e.target.id === 'string' && restricted.has(e.target.id.replace(/^drafts\./, ''))) return null
      e = narrowEvent(e, { hiddenDocs: { [e.dataset]: [...restricted] } })
    }
  }
  if (rule.includePrivate || !e.projectId) return e
  const p = privateOf(e.projectId)
  if (e.dataset && p.datasets.has(e.dataset)) return null
  if (e.docType && p.types.has(e.docType)) return null
  return narrowEvent(e, { hiddenTypes: [...p.types], privateFields: p.fields })
}

/** A visitor sent a form: the name a rule uses for the entry of a submission (the automations' trigger has the same). */
export const FORM_SUBMITTED = 'form.submitted'
/**
 * The entry (as `visibleTo` answers it) as the rule sends it, or null when its filters leave it out. A form submission is
 * logged as the document it creates (with its files); a rule may also name it `form.submitted`, and the message then
 * reads "New submission of <form>". Submissions are private, so only a rule with includePrivate hears of them.
 */
export function matchedEvent(e: ActivityEvent, rule: Pick<Rule, 'includePrivate'>, dims: ActivityDims): ActivityEvent | null {
  if (eventMatches(e, dims)) return e
  if (e.details?.submission !== true || !rule.includePrivate) return null
  const docs = Array.isArray(e.details.documents) ? e.details.documents.filter(isObj) : []
  const doc = docs.find((d) => typeof d.type === 'string' && !d.type.startsWith('separe.'))
  const type = e.docType ?? (doc?.type as string | undefined) ?? null
  const sent: ActivityEvent = { ...e, action: FORM_SUBMITTED, docType: type, summary: `New submission of ${type ?? 'a form'}` }
  return eventMatches(sent, dims) ? sent : null
}
