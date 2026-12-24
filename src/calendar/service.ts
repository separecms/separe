// TES-501: the publishing calendar (core since TES-888; guide: docs/guides/calendar.md).
// One list of dated things in a dataset, read with the caller's access:
//   publish / unpublish   pending (or failed) single-document schedules, at their run time
//   release               releases at their planned or scheduled time, published releases at the time they went live
//   planned               drafts with a planned date: the type's `options.dates.planned` field, else (no such field, or no
//                         value in it) the published date field of a draft that was never published
//   published             published documents at their published date field, else at the time of their last publish
//   embargo               TES-559: drafts of a type with options.embargo whose embargo time is still ahead, at that time
//                         (the earliest they can be published; they do not move: the date is the document's own)
// Moving an entry runs the ordinary write behind it (the release service or a document edit), with its permissions
// and checks; `dryRun` runs every check and writes nothing. Private types and documents are left out for callers who
// may not read them, on every path (the list, a move, the iCal feed).
import { isTemplate } from '../content/templates.ts' // TES-482 (N1)
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import type { FieldDef, TypeDef } from '../schema/types.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { plannedDateField, publishDates, schedulingEnabled } from '../schema/dates.ts'
import { isTaxonomyDef } from '../taxonomy/expand.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { can, personOf, assertCan } from '../auth/permissions.ts'
import { releases } from '../releases/service.ts'
import { waitingView, type WaitingView } from '../releases/planner.ts' // TES-981
import { ViewService } from '../views/service.ts'
import { ME, addDays, dayStart, isPeriod, localToday, periodRange } from '../views/relative.ts'
import { documentRef } from '../activity/content.ts'
import { docName } from '../activity/summary.ts'
import { BASE_DOC_ID } from '../lib/names.ts'
import { documentTitle, titleField } from '../schema/title.ts'
import { embargoField, embargoOf } from '../content/embargo.ts' // TES-559

export const CALENDAR_KINDS = ['publish', 'unpublish', 'release', 'planned', 'published', 'embargo'] as const
export type CalendarKind = (typeof CALENDAR_KINDS)[number]
export const CALENDAR_STATUSES = ['planned', 'scheduled', 'waiting', 'failed', 'published'] as const
export type CalendarStatus = (typeof CALENDAR_STATUSES)[number]
/** Limits: the longest range in days, and entries per answer (default and maximum). */
export const CALENDAR_LIMITS = { days: 400, entries: 1000, maxEntries: 5000, list: 50 } as const
const DAY = /^\d{4}-\d{2}-\d{2}$/
const LOCAL_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/

/** The calendar's filters. Every list is "any of"; filters combine with AND. Empty or missing = no filter. */
export interface CalendarFilter {
  types?: string[]
  /** Site ids; documents that belong to no site in particular match every site. */
  sites?: string[]
  /** Locales; documents that are not per language match every language. */
  languages?: string[]
  /** User ids, or "@me": people named in a document's top-level user fields, and who made a schedule or a release. */
  authors?: string[]
  statuses?: CalendarStatus[]
  kinds?: CalendarKind[]
  /** Release ids: the release itself and the documents with a version in it. */
  releases?: string[]
  /** A saved database view (table or board) of a type: only documents its filters match (with "@me" and relative dates). */
  view?: string
}

export interface CalendarQuery extends CalendarFilter {
  /** First day, YYYY-MM-DD (in `tz`). */
  from?: string
  /** Last day, YYYY-MM-DD, inclusive. */
  to?: string
  /** A period instead of from/to: this_week, next_month, next_30_days, … (src/views/relative.ts). */
  within?: string
  /** IANA time zone the days are cut in (default: the project's time zone, else UTC). */
  tz?: string
  limit?: number
  /** SIZE-5 (0.121): one page of the entries (pageSize, default 50 when page is given) instead of the first `limit`. */
  page?: number
  pageSize?: number
}

export interface CalendarEntry {
  /** "schedule:<id>", "release:<id>", "planned:<documentId>", "published:<documentId>" or "embargo:<documentId>": pass it to reschedule (embargo entries do not move). */
  id: string
  kind: CalendarKind
  status: CalendarStatus
  /** The instant (ISO, UTC). All-day entries: the start of their day in the calendar's time zone. */
  at: string
  /** The day in the calendar's time zone. */
  date: string
  allDay: boolean
  title: string
  /** Document type (null for releases). */
  type: string | null
  typeTitle: string | null
  documentId: string | null
  releaseId: string | null
  /** Open releases that hold a version of the document. */
  releases: string[]
  lang: string | null
  sites: string[]
  authors: string[]
  /** Planned and published entries: the date field behind the entry (null: the time of the last publish). */
  field: string | null
  /** Releases: how many documents the caller sees in it. */
  documentCount?: number
  /** Failed schedules and releases: what went wrong. */
  error?: string
  /** TES-981: held back at its time (status waiting): since when and why. It waits for a person. */
  waiting?: WaitingView
  /** May the caller move the entry? `reason` says why not. */
  can: { reschedule: boolean; reason?: string }
}

export interface CalendarAnswer {
  range: { from: string; to: string; timezone: string; today: string }
  entries: CalendarEntry[]
  /** Entries per day (only days that have some). */
  days: Record<string, number>
  /** Days from today on with nothing planned, scheduled or in a release (after the filters). */
  emptyDays: string[]
  /** Types the caller may plan a draft of on a day, with the date field that holds the plan. */
  planning: { type: string; title: string; field: string; fieldType: 'date' | 'datetime' }[]
  total: number
  truncated: boolean
  /** With page or pageSize: the page of the entries. */
  page?: number
  pageSize?: number
  pages?: number
}

/** SIZE-5 (0.121): entries of one calendar page for agents. */
export const CALENDAR_PAGE = 50

const invalid = (message: string, hint: string, details?: unknown) => new SepareError(400, 'invalid_calendar_range', message, { hint, ...(details ? { details } : {}) })
const RANGE_HINT = 'Pass from and to as YYYY-MM-DD (both inclusive, at most 400 days), or within=this_week | next_week | this_month | next_month | next_30_days'

function checkZone(tz: unknown, fallback: string): string {
  if (tz === undefined || tz === null || tz === '') return fallback
  try { new Intl.DateTimeFormat('en', { timeZone: String(tz) }); return String(tz) } catch {
    throw new SepareError(422, 'invalid_timezone', `Unknown time zone "${String(tz)}"`, { hint: 'Use an IANA name such as Europe/Bratislava or America/New_York' })
  }
}

/** A day and a wall-clock time in a time zone, as an instant. */
export function zonedInstant(date: string, hours: number, minutes: number, tz: string): string {
  const start = Date.parse(dayStart(date, tz))
  const guess = start + (hours * 60 + minutes) * 60000
  // A day with a clock change is 23 or 25 hours long: settle on the instant whose wall clock reads the asked time.
  const wall = (t: number) => {
    try {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(t)).map((x) => [x.type, x.value]))
      return (Number(p.hour) % 24) * 60 + Number(p.minute)
    } catch { return hours * 60 + minutes }
  }
  const off = hours * 60 + minutes - wall(guess)
  return new Date(Math.abs(off) <= 120 ? guess + off * 60000 : guess).toISOString()
}

/** The wall-clock time of an instant in a time zone. */
function localTime(iso: string, tz: string): { hours: number; minutes: number } {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]))
    return { hours: Number(p.hour) % 24, minutes: Number(p.minute) }
  } catch { return { hours: 9, minutes: 0 } }
}

const strings = (v: unknown, name: string, max = 50): string[] | undefined => {
  if (v === undefined || v === null || v === '') return undefined
  const list = Array.isArray(v) ? v : String(v).split(',')
  const out = [...new Set(list.map((x) => String(x).trim()).filter(Boolean))]
  if (out.length > max || out.some((x) => x.length > 200)) throw new SepareError(400, 'bad_request', `${name} takes at most ${max} values`)
  return out.length ? out : undefined
}

/** Validate a filter (query parameters, a saved view's filter or a feed's): unknown keys and values are 400. */
export function checkCalendarFilter(input: unknown): CalendarFilter {
  if (input === undefined || input === null) return {}
  if (!isObj(input)) throw new SepareError(400, 'bad_request', 'filter must be an object', { hint: 'filter: { types?, sites?, languages?, authors?, statuses?, kinds?, releases?, view? }' })
  const known = ['types', 'sites', 'languages', 'authors', 'statuses', 'kinds', 'releases', 'view']
  const unknown = Object.keys(input).filter((k) => !known.includes(k))
  if (unknown.length) throw new SepareError(400, 'bad_request', `Unknown calendar filter "${unknown[0]}"`, { details: { allowed: known }, hint: `Filters: ${known.join(', ')}` })
  const out: CalendarFilter = {}
  for (const k of ['types', 'sites', 'languages', 'authors', 'releases'] as const) { const v = strings(input[k], k); if (v) out[k] = v }
  const statuses = strings(input.statuses, 'statuses')
  if (statuses) {
    const bad = statuses.find((s) => !(CALENDAR_STATUSES as readonly string[]).includes(s))
    if (bad) throw new SepareError(400, 'bad_request', `Unknown status "${bad}"`, { details: { allowed: [...CALENDAR_STATUSES] }, hint: `Statuses: ${CALENDAR_STATUSES.join(', ')}` })
    out.statuses = statuses as CalendarStatus[]
  }
  const kinds = strings(input.kinds, 'kinds')
  if (kinds) {
    const bad = kinds.find((s) => !(CALENDAR_KINDS as readonly string[]).includes(s))
    if (bad) throw new SepareError(400, 'bad_request', `Unknown kind "${bad}"`, { details: { allowed: [...CALENDAR_KINDS] }, hint: `Kinds: ${CALENDAR_KINDS.join(', ')}` })
    out.kinds = kinds as CalendarKind[]
  }
  if (input.view !== undefined && input.view !== null && input.view !== '') {
    if (typeof input.view !== 'string' || input.view.length > 200) throw new SepareError(400, 'bad_request', 'view must be the id of a saved database view')
    out.view = input.view
  }
  return out
}

const services = new WeakMap<App, CalendarService>()
export function calendar(app: App): CalendarService {
  let s = services.get(app)
  if (!s) services.set(app, (s = new CalendarService(app)))
  return s
}

export class CalendarService {
  app: App
  views: ViewService
  constructor(app: App) { this.app = app; this.views = new ViewService(app) }

  #need(ctx: Ctx, perm: 'content:read' | 'content:write') {
    if (ctx.access.principal.kind === 'anonymous' && !ctx.access.perms.size) throw new SepareError(401, 'unauthorized', 'Authentication required')
    assertCan(ctx.access, perm, ctx.ds.name)
  }

  timezone(ctx: Ctx, tz?: unknown): string {
    return checkZone(tz, checkZone(ctx.project.settings.timeZone, 'UTC'))
  }

  /** The asked days, inclusive, in the calendar's time zone. */
  range(ctx: Ctx, q: Pick<CalendarQuery, 'from' | 'to' | 'within' | 'tz'>, now = Date.now()): CalendarAnswer['range'] {
    const timezone = this.timezone(ctx, q.tz)
    const today = localToday(now, timezone)
    let from: string, to: string
    if (q.within !== undefined && q.within !== '') {
      if (q.from || q.to) throw invalid('Pass within, or from and to, not both', RANGE_HINT)
      if (!isPeriod(q.within)) throw invalid(`Unknown period "${String(q.within).slice(0, 40)}"`, RANGE_HINT)
      const r = periodRange(q.within, today)
      from = r.from; to = addDays(r.to, -1)
    } else if (!q.from && !q.to) {
      from = today; to = addDays(today, 30)
    } else {
      const day = (v: unknown, name: string) => {
        if (typeof v !== 'string' || !DAY.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw invalid(`${name} must be a day like 2026-12-01`, RANGE_HINT)
        return v
      }
      from = day(q.from ?? q.to, 'from'); to = day(q.to ?? addDays(from, 30), 'to')
    }
    if (to < from) throw invalid('to is before from', RANGE_HINT, { from, to })
    const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1
    if (days > CALENDAR_LIMITS.days) throw invalid(`The range is ${days} days; at most ${CALENDAR_LIMITS.days}`, RANGE_HINT, { from, to, days })
    return { from, to, timezone, today }
  }

  /** May the caller see every live version of this document? */
  #visible(ctx: Ctx, docs: (Doc | undefined)[]): boolean {
    const list = docs.filter((d): d is Doc => !!d)
    return list.length > 0 && list.every((d) => can(ctx.access, 'content:read', ctx.ds.name, d._type) && this.app.content.canRead(ctx, d))
  }

  #titleField(t: TypeDef): FieldDef | undefined {
    const name = titleField(t) // TES-631: the shared title field
    return name ? t.fields.find((f) => f.name === name) : undefined
  }

  #title(t: TypeDef, d: Doc, locale: string): string {
    return documentTitle(t, d, locale, { max: 200 })
  }

  /** People named in the document's top-level user fields. */
  #people(t: TypeDef, d: Doc): string[] {
    const out = new Set<string>()
    for (const f of t.fields) {
      if (f.type !== 'user') continue
      const v = d[f.name]
      for (const x of Array.isArray(v) ? v : [v]) if (isObj(x) && typeof x.id === 'string' && x.id) out.add(x.id)
    }
    return [...out]
  }

  /** Types a planned draft can be made of (and moved): a planning date field, not a singleton, form or taxonomy. */
  #plannable(t: TypeDef): FieldDef | undefined {
    if (t.type !== 'document' || t.singleton || t.form || isTaxonomyDef(t)) return undefined
    return plannedDateField(t)
  }

  /**
   * The field that holds a draft's plan: the type's planned date field when the draft has a value there, else the
   * published date field while the document was never published (a date set ahead of publishing).
   */
  #planField(t: TypeDef | undefined, draft: Doc, pub: Doc | undefined): FieldDef | undefined {
    const dates = publishDates(t)
    const set = (f: FieldDef | undefined) => !!f && typeof draft[f.name] === 'string' && draft[f.name] !== ''
    if (set(dates.planned)) return dates.planned
    if (!pub && set(dates.published)) return dates.published
    return dates.planned ?? (pub ? undefined : dates.published)
  }

  /** Does the calendar list documents of this type at all? Not settings (singletons), form submissions or taxonomy terms. */
  #listed(t: TypeDef | undefined): t is TypeDef {
    return !!t && t.type === 'document' && !ASSET_TYPES.has(t.name) && !t.form && !t.singleton && !isTaxonomyDef(t)
  }

  planning(ctx: Ctx): CalendarAnswer['planning'] {
    const schema = this.app.schemas.get(ctx.project.id)
    if (this.app.admin.isArchived(ctx.project.id)) return []
    return schema.documentTypes().flatMap((t) => {
      const f = this.#plannable(t)
      if (!f || !can(ctx.access, 'content:write', ctx.ds.name, t.name) || !this.app.content.canReadType(ctx, t.name)) return []
      return [{ type: t.name, title: t.title ?? t.name, field: f.name, fieldType: f.type as 'date' | 'datetime' }]
    })
  }

  /** Every entry in the range the caller may see, filtered and ordered by time. */
  list(ctx: Ctx, q: CalendarQuery = {}, now = Date.now()): CalendarAnswer {
    this.#need(ctx, 'content:read')
    const range = this.range(ctx, q, now)
    const tz = range.timezone
    const filter = checkCalendarFilter({ types: q.types, sites: q.sites, languages: q.languages, authors: q.authors, statuses: q.statuses, kinds: q.kinds, releases: q.releases, view: q.view })
    const limit = q.limit ?? CALENDAR_LIMITS.entries
    if (!Number.isInteger(limit) || limit < 1 || limit > CALENDAR_LIMITS.maxEntries) throw new SepareError(400, 'bad_request', `limit must be an integer from 1 to ${CALENDAR_LIMITS.maxEntries}`)
    const startMs = Date.parse(dayStart(range.from, tz)), endMs = Date.parse(dayStart(addDays(range.to, 1), tz))
    const schema = this.app.schemas.get(ctx.project.id)
    const locale = ctx.project.settings.i18n.defaultLanguage
    const raw = this.app.store.load(ctx.ds)
    const svc = releases(this.app)
    const archived = this.app.admin.isArchived(ctx.project.id)
    const dayOf = (iso: string) => localToday(Date.parse(iso), tz)
    const inRange = (ms: number) => Number.isFinite(ms) && ms >= startMs && ms < endMs
    const dateIn = (d: string) => d >= range.from && d <= range.to
    const fixed = (reason: string) => ({ reschedule: false, reason })

    // A saved database view narrows the calendar to the documents its filters match (resolved for this caller).
    let viewIds: Set<string> | null = null
    let viewType: string | null = null
    if (filter.view) {
      const r = this.views.rows(ctx, filter.view, { limit: 50_000 }, { unbounded: true, matchesOnly: true, outsidePage: true }) // TES-522: also a calendar or map view's undated or unplaced documents; "@page" (no page here) matches nothing
      viewIds = new Set(r.rows.map((x) => x._id.replace(/^drafts\./, '')))
      viewType = r.view.type
    }
    const me = personOf(ctx.access)
    const authors = filter.authors?.map((a) => (a === ME ? me ?? '@nobody' : a))
    const membership = svc.membership(ctx)
    const releasesOf = (id: string) => (membership.documents[id] ?? []).map((m) => m.releaseId)

    const entries: CalendarEntry[] = []
    const docEntry = (kind: CalendarKind, status: CalendarStatus, id: string, t: TypeDef, d: Doc, at: string, allDay: boolean, date: string, extra: Partial<CalendarEntry>): CalendarEntry => ({
      id, kind, status, at, date, allDay, title: this.#title(t, d, typeof d._lang === 'string' ? d._lang : locale) || 'Untitled', type: t.name, typeTitle: t.title ?? t.name,
      documentId: String(d._id).replace(/^drafts\./, ''), releaseId: null, releases: releasesOf(String(d._id).replace(/^drafts\./, '')), lang: typeof d._lang === 'string' ? d._lang : null,
      sites: Array.isArray(d._sites) ? d._sites.filter((s): s is string => typeof s === 'string') : [], authors: this.#people(t, d), field: null, can: { reschedule: false }, ...extra,
    })
    // Formatting a day in a time zone is the expensive part, and most documents are far from the asked days: a time more
    // than a day outside them is not formatted. `date` is then empty, which is in no range (dateIn), so such a time still
    // counts as set. The day of slack leaves the exact answer to dateIn, also where a clock change moves midnight.
    const near = (ms: number) => ms >= startMs - 86_400_000 && ms < endMs + 86_400_000
    const dayNear = (iso: string) => (near(Date.parse(iso)) ? dayOf(iso) : '')
    /** A date or datetime field value as an entry time (`date` empty: far outside the asked days). */
    const fieldTime = (f: FieldDef, v: unknown): { at: string; date: string; allDay: boolean } | null => {
      if (typeof v !== 'string' || !v) return null
      if (f.type === 'date') return DAY.test(v) ? { at: dateIn(v) ? dayStart(v, tz) : v, date: v, allDay: true } : null
      const ms = Date.parse(v)
      return Number.isFinite(ms) ? { at: new Date(ms).toISOString(), date: near(ms) ? localToday(ms, tz) : '', allDay: false } : null
    }

    // ---- single-document schedules
    const scheduled = new Set<string>()
    for (const s of svc.store.schedules(ctx.ds.id, { states: ['scheduled', 'failed'] })) {
      const pub = raw.get(s.documentId), draft = raw.get(`drafts.${s.documentId}`)
      const d = draft ?? pub
      const t = d ? schema.get(d._type) : undefined
      if (!d || !t || !this.#visible(ctx, [draft, pub])) continue
      if (isTemplate(draft) || isTemplate(pub)) continue // TES-482 (N1): templates are in no calendar, for anyone
      if (s.state === 'scheduled' && s.action === 'publish') scheduled.add(s.documentId)
      if (!inRange(Date.parse(s.runAt))) continue
      const may = archived ? fixed('The project is archived') : !can(ctx.access, 'content:publish', ctx.ds.name, d._type) ? fixed(`Needs content:publish for "${d._type}"`) : !schedulingEnabled(t) ? fixed(`"${d._type}" documents cannot be scheduled`) : { reschedule: true }
      entries.push(docEntry(s.action, s.state === 'failed' ? 'failed' : s.waiting ? 'waiting' : 'scheduled', `schedule:${s.id}`, t, d, s.runAt, false, dayOf(s.runAt), {
        authors: [...new Set([...this.#people(t, d), ...(s.createdBy?.startsWith('usr_') ? [s.createdBy] : [])])], can: may, ...(s.error ? { error: s.error.message } : {}), ...(s.waiting ? { waiting: waitingView(s.waiting)! } : {}),
      }))
    }

    // ---- releases
    for (const r of svc.list(ctx, { states: ['active', 'scheduled', 'published'] })) {
      const at = r.state === 'published' ? r.publishedAt : r.publishAt
      if (!at || !inRange(Date.parse(at))) continue
      const perm = r.state === 'scheduled' ? 'content:publish' : 'content:write'
      entries.push({
        id: `release:${r.id}`, kind: 'release', status: r.state === 'published' ? 'published' : r.waiting ? 'waiting' : r.error ? 'failed' : r.state === 'scheduled' ? 'scheduled' : 'planned',
        at, date: dayOf(at), allDay: false, title: r.title, type: null, typeTitle: null, documentId: null, releaseId: r.id, releases: [r.id], lang: null, sites: [],
        authors: r.createdBy?.startsWith('usr_') ? [r.createdBy] : [], field: null, documentCount: r.documentCount ?? 0, ...(r.error ? { error: r.error.message } : {}), ...(r.waiting ? { waiting: r.waiting } : {}),
        can: r.state === 'published' ? fixed('A published release cannot move') : archived ? fixed('The project is archived') : can(ctx.access, perm, ctx.ds.name) ? { reschedule: true } : fixed(`Needs ${perm}`),
      })
    }

    // ---- documents: planned drafts and published content
    const seen = new Set<string>()
    for (const [id, doc] of raw) {
      const base = id.startsWith('drafts.') ? id.slice(7) : id
      if (seen.has(base) || id.startsWith('versions.')) continue
      seen.add(base)
      const t = schema.get(doc._type)
      if (!this.#listed(t)) continue
      const pub = raw.get(base), draft = raw.get(`drafts.${base}`)
      if (!this.#visible(ctx, [draft, pub])) continue
      if (isTemplate(draft) || isTemplate(pub)) continue // TES-482 (N1): templates are in no calendar or feed, for anyone
      const dates = publishDates(t)
      const plannedField = draft ? this.#planField(t, draft, pub) : undefined
      if (draft && plannedField && !scheduled.has(base)) {
        const when = fieldTime(plannedField, draft[plannedField.name])
        // A published document's draft shows its plan only while the plan differs from what is live.
        if (when && dateIn(when.date) && !(pub && pub[plannedField.name] === draft[plannedField.name])) {
          entries.push(docEntry('planned', 'planned', `planned:${base}`, t, draft, when.at, when.allDay, when.date, {
            field: plannedField.name,
            can: archived ? fixed('The project is archived') : can(ctx.access, 'content:write', ctx.ds.name, t.name) ? { reschedule: true } : fixed(`Needs content:write for "${t.name}"`),
          }))
        }
      }
      // TES-559: a draft still under embargo, at its embargo time (a published document without a draft is not held back).
      const embargo = draft ? embargoField(t) : undefined
      const until = embargo && draft ? embargoOf(t, draft) : null
      if (embargo && until && Date.parse(until) > now && inRange(Date.parse(until))) {
        entries.push(docEntry('embargo', 'planned', `embargo:${base}`, t, draft!, until, false, dayOf(until), {
          field: embargo.name, can: fixed('The embargo time is the document\'s own date: change it in the editor'),
        }))
      }
      if (pub) {
        const when = (dates.published && fieldTime(dates.published, pub[dates.published.name])) || (typeof pub._updatedAt === 'string' ? { at: pub._updatedAt, date: dayNear(pub._updatedAt), allDay: false } : null)
        if (when && dateIn(when.date)) {
          const viaField = !!(dates.published && pub[dates.published.name])
          entries.push(docEntry('published', 'published', `published:${base}`, t, pub, when.at, when.allDay, when.date, {
            field: viaField ? dates.published!.name : null, can: fixed('Published content does not move; change its published date in the editor'),
          }))
        }
      }
    }

    // ---- filters
    const has = <T,>(list: T[] | undefined, v: T | null) => !list || (v !== null && list.includes(v))
    const filtered = entries.filter((e) => {
      if (!has(filter.kinds, e.kind) || !has(filter.statuses, e.status)) return false
      if (filter.types && !(e.type && filter.types.includes(e.type))) return false
      if (filter.sites && e.sites.length && !e.sites.some((s) => filter.sites!.includes(s))) return false
      if (filter.sites && e.kind === 'release') return false
      if (filter.languages && e.lang && !filter.languages.includes(e.lang)) return false
      if (filter.languages && e.kind === 'release') return false
      if (authors && !e.authors.some((a) => authors.includes(a))) return false
      if (filter.releases && !e.releases.some((r) => filter.releases!.includes(r))) return false
      if (viewIds && !(e.documentId && e.type === viewType && viewIds.has(e.documentId))) return false
      return true
    }).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1))

    const days: Record<string, number> = {}
    const busy = new Set<string>()
    for (const e of filtered) {
      days[e.date] = (days[e.date] ?? 0) + 1
      if (e.kind === 'publish' || e.kind === 'release' || e.kind === 'planned') busy.add(e.date)
    }
    const emptyDays: string[] = []
    for (let d = range.from < range.today ? range.today : range.from; d <= range.to; d = addDays(d, 1)) if (!busy.has(d)) emptyDays.push(d)
    if (q.page !== undefined || q.pageSize !== undefined) {
      const pageSize = q.pageSize ?? CALENDAR_PAGE
      const page = q.page ?? 1
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > CALENDAR_LIMITS.maxEntries || !Number.isInteger(page) || page < 1) throw new SepareError(400, 'bad_request', `page is from 1 and pageSize from 1 to ${CALENDAR_LIMITS.maxEntries}`, { hint: `Leave them out for the first ${CALENDAR_PAGE} entries` })
      return { range, entries: filtered.slice((page - 1) * pageSize, page * pageSize), days, emptyDays, planning: this.planning(ctx), total: filtered.length, truncated: false, page, pageSize, pages: Math.max(1, Math.ceil(filtered.length / pageSize)) }
    }
    return { range, entries: filtered.slice(0, limit), days, emptyDays, planning: this.planning(ctx), total: filtered.length, truncated: filtered.length > limit }
  }

  /** The new time of a move: an ISO instant, a local "YYYY-MM-DDTHH:mm" in the time zone, or a day (the entry keeps its time of day). */
  #target(to: unknown, tz: string, current: string | null): { at: string; date: string } {
    const hint = '"to": "2026-12-01" (the entry keeps its time of day), "2026-12-01T09:00" (in the calendar\'s time zone) or "2026-12-01T09:00:00Z"'
    if (typeof to !== 'string' || !to.trim()) throw new SepareError(422, 'publish_at_required', 'Moving an entry needs "to"', { hint })
    const v = to.trim()
    if (DAY.test(v)) {
      if (Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new SepareError(422, 'invalid_time', `"${v}" is not a day`, { hint })
      const t = current ? localTime(current, tz) : { hours: 9, minutes: 0 }
      return { at: zonedInstant(v, t.hours, t.minutes, tz), date: v }
    }
    const local = LOCAL_TIME.exec(v)
    if (local) {
      if (Number.isNaN(Date.parse(`${local[1]}T00:00:00Z`)) || Number(local[2]) > 23 || Number(local[3]) > 59) throw new SepareError(422, 'invalid_time', `"${v}" is not a time`, { hint })
      return { at: zonedInstant(local[1], Number(local[2]), Number(local[3]), tz), date: local[1] }
    }
    const ms = Date.parse(v)
    if (!Number.isFinite(ms) || !/^\d{4}-\d{2}-\d{2}T/.test(v)) throw new SepareError(422, 'invalid_time', `"${v.slice(0, 40)}" is not a time`, { hint })
    const at = new Date(ms).toISOString()
    return { at, date: localToday(ms, tz) }
  }

  /**
   * Move an entry to another day or time. The write behind it decides: a schedule needs content:publish on the type, a
   * scheduled release content:publish and a valid release, a planned release or a planned draft content:write.
   */
  reschedule(ctx: Ctx, input: { entry?: unknown; to?: unknown; timezone?: unknown }, opts: { dryRun?: boolean } = {}) {
    this.#need(ctx, 'content:read')
    const entry = typeof input.entry === 'string' ? input.entry : ''
    const m = /^(schedule|release|planned|published):(.+)$/.exec(entry)
    if (!m) throw new SepareError(400, 'bad_request', 'entry must be the id of a calendar entry', { hint: 'list_calendar (GET …/calendar/<dataset>) returns the ids: "schedule:sch_…", "release:<id>", "planned:<documentId>"' })
    const tz = this.timezone(ctx, input.timezone)
    const dryRun = !!opts.dryRun
    const svc = releases(this.app)
    const [, kind, key] = m
    const missing = () => new SepareError(404, 'calendar_entry_not_found', `Calendar entry ${entry} not found`, { hint: 'List the calendar again: the entry ran, was cancelled or deleted, or you may not read its document' })
    if (kind === 'published') {
      throw new SepareError(422, 'calendar_entry_fixed', 'Published content does not move on the calendar', { hint: 'Change the document\'s published date field and publish it, or schedule an unpublish (schedule_document)' })
    }
    if (kind === 'schedule') {
      const s = svc.store.schedule(key)
      if (!s || s.datasetId !== ctx.ds.id) throw missing()
      const to = this.#target(input.to, tz, s.runAt)
      const r = svc.rescheduleDocument(ctx, key, { at: to.at, timezone: tz }, { dryRun })
      return { dryRun, entry, kind: s.action, from: r.from, to: r.to, date: to.date, timezone: tz, schedule: r.schedule }
    }
    if (kind === 'release') {
      const current = svc.store.release(ctx.ds.id, key)
      const to = this.#target(input.to, tz, current?.publishAt ?? null)
      const r = svc.reschedule(ctx, key, { publishAt: to.at, timezone: tz }, { dryRun })
      return { dryRun, entry, kind: 'release' as const, from: r.from, to: r.to, date: to.date, timezone: tz, release: r.release }
    }
    // A planned draft: its planning date field is edited like any other field.
    const base = key.replace(/^drafts\./, '')
    if (!BASE_DOC_ID.test(base)) throw missing()
    const raw = this.app.store.load(ctx.ds)
    const pub = raw.get(base), draft = raw.get(`drafts.${base}`)
    if (!draft || !this.#visible(ctx, [draft, pub])) throw missing()
    const t = this.app.schemas.get(ctx.project.id).get(draft._type)
    const field = this.#planField(t, draft, pub)
    if (!t || !field) throw new SepareError(422, 'calendar_entry_fixed', `"${draft._type}" documents have no planning date`, { hint: 'Name a date field in the type\'s options.dates.planned (Schema → the type → Publishing → Planned date)' })
    const currentValue = typeof draft[field.name] === 'string' ? draft[field.name] as string : null
    const to = this.#target(input.to, tz, field.type === 'datetime' ? currentValue : null)
    const value = field.type === 'date' ? to.date : to.at
    const w = this.app.content.actions(ctx, [{ actionType: 'edit', id: base, patch: { set: { [field.name]: value } } }], { dryRun })
    if (!dryRun) {
      const ref = documentRef(this.app, ctx, base)
      this.app.activity.record({
        action: 'calendar.rescheduled', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access,
        target: { type: 'document', id: base, label: ref.label }, docType: ref.type,
        summary: `Moved the planned date of ${docName(ref.label, base)} to ${value}`, details: { documentId: base, field: field.name, from: currentValue, to: value, transactionId: w.transactionId || null },
      })
    }
    return { dryRun, entry, kind: 'planned' as const, from: currentValue, to: value, date: to.date, timezone: tz, field: field.name, documentId: base, validation: w.validation }
  }

  /** Create a planned draft of a type on a day: an ordinary create with the type's planning date field set. */
  plan(ctx: Ctx, input: Obj, opts: { dryRun?: boolean } = {}) {
    this.#need(ctx, 'content:read')
    const schema = this.app.schemas.get(ctx.project.id)
    const planning = this.planning(ctx)
    const typeName = typeof input.type === 'string' ? input.type : ''
    const t = schema.get(typeName)
    const readable = !!t && t.type === 'document' && this.app.content.canReadType(ctx, t.name) && can(ctx.access, 'content:read', ctx.ds.name, t.name)
    if (!t || !readable) {
      throw new SepareError(404, 'not_found', `Unknown document type "${typeName.slice(0, 80)}"`, { hint: planning.length ? `Types you can plan: ${planning.map((p) => p.type).join(', ')}` : 'No type you can write has a planning date (options.dates.planned or options.dates.published)' })
    }
    if (!can(ctx.access, 'content:write', ctx.ds.name, t.name)) throw new SepareError(403, 'type_not_allowed', `You may not write "${t.name}" documents`)
    const field = this.#plannable(t)
    if (!field) {
      throw new SepareError(422, 'calendar_type_not_plannable', `"${t.name}" documents cannot be planned on the calendar`, {
        details: { type: t.name }, hint: t.singleton || t.form || isTaxonomyDef(t) ? 'Singletons, form types and taxonomies are not planned' : 'Name a date field in the type\'s options.dates.planned (or options.dates.published): Schema → the type → Publishing',
      })
    }
    const tz = this.timezone(ctx, input.timezone)
    const to = this.#target(input.date, tz, null)
    const value = field.type === 'date' ? to.date : to.at
    const attributes: Obj = isObj(input.attributes) ? { ...input.attributes } : {}
    const title = typeof input.title === 'string' ? input.title.trim().slice(0, 200) : ''
    const tf = this.#titleField(t)
    const lang = typeof input.lang === 'string' && input.lang ? input.lang : undefined
    if (title && tf && attributes[tf.name] === undefined) attributes[tf.name] = tf.localized ? { [lang ?? ctx.project.settings.i18n.defaultLanguage]: title } : title
    if (lang && t.i18n === 'document') attributes._lang = lang
    if (typeof input.site === 'string' && input.site && t.siteScoped) attributes._sites = [input.site]
    attributes[field.name] = value
    const w = this.app.content.actions(ctx, [{ actionType: 'create', type: t.name, attributes }], { dryRun: !!opts.dryRun })
    const id = w.results[0]?.id?.replace(/^drafts\./, '') ?? null
    return { dryRun: !!opts.dryRun, documentId: id, type: t.name, field: field.name, value, date: to.date, timezone: tz, entry: id ? `planned:${id}` : null, transactionId: w.transactionId, validation: w.validation }
  }
}
