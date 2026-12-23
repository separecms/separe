// WS-I: Inbox operations shared by the REST API (src/server/routes/forms.ts) and MCP tools (src/mcp/tools/forms.ts).
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import { assertCommitInScope } from '../content/write-scope.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { formStatuses, formFields, canReadPrivate, privacyOf, readsSubmissions, formSubmissionsForbidden } from '../content/visibility.ts'
import { commitPrivate } from './retention.ts'
import { can, scopeReads, scopeWrites, personOf, type Access } from '../auth/permissions.ts'
import { formSnippets } from './snippets.ts'
import { nowIso } from '../lib/ids.ts'
import { localToday } from '../views/relative.ts'
import { submissionAssignedEmail } from '../email/templates.ts'
import { notifyPerson, projectUrl } from '../email/notices.ts'
import type { TypeDef } from '../schema/types.ts'
import type { Doc } from '../query/index.ts'

/** TES-486: limits of the Submissions work queue. */
export const NOTE_LIMITS = { text: 4000, notes: 200 } as const
const DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * TES-697: 403 private_type_not_granted, for a caller with content:read whose type scope does not name a private type.
 * Such a caller already reads the schema (GET /schema, get_schema list private types), so naming the type reveals
 * nothing; callers without content:read (anonymous, write-only tokens) keep getting "not found".
 */
export function privateTypeNotGranted(access: Access, type: string): SepareError {
  const person = access.principal.kind === 'user' && !access.principal.agent
  const hint = person
    ? `Your role's type scope does not name "${type}": ask a project admin to add it to the role (Settings › Members › Roles), or to give you a role without a type scope`
    : `Add the type to this credential's type scope: { "types": { "read": ["*", "${type}"] } } (Studio: Settings › API › Tokens › Advanced › Document types, or Settings › API › Connections › Agent permissions; API: PATCH /v1/projects/${access.projectId}/tokens/<id>). A project admin can change it`
  return new SepareError(403, 'private_type_not_granted', `"${type}" is a private type and this credential may not read its documents`, { details: { type }, hint })
}

/**
 * The 403 for a caller with content:read that may not read a private type's documents: (TES-697) private_type_not_granted
 * when its type scope does not name the type, else (TES-865) form_submissions_forbidden for a form type when it lacks
 * content:private-fields.
 */
export function typeReadRefusal(app: App, access: Access, projectId: string, dataset: string, type: string, write = false): SepareError {
  if (scopeReads(access, type, true) && privacyOf(app.schemas.get(projectId)).forms.has(type) && !readsSubmissions(access, dataset)) return formSubmissionsForbidden(type, write)
  return privateTypeNotGranted(access, type)
}

const formTypeNotFound = (name: string) => new SepareError(404, 'not_found', `Private type ${name} not found`, { hint: 'list_submissions without type (GET /p/<project>/v1/forms/<dataset>) lists the forms you may read' })
const submissionNotFound = (type: string, message = 'Submission not found') => new SepareError(404, 'not_found', message, { hint: `Check the id and the dataset: list_submissions { type: "${type}" } lists the submissions (erased ones and those past retentionDays are gone)` })

/**
 * A private type the principal may read (C15 canReadType: an unreadable type is "not found", or 403 for a schema reader,
 * TES-697; TES-865: a form type needs content:private-fields too).
 */
export function submissionType(app: App, ctx: Ctx, name: string, write = false) {
  const t = app.schemas.get(ctx.project.id).get(name)
  if (!t || t.type !== 'document' || t.visibility !== 'private') throw formTypeNotFound(name)
  if (!app.content.canReadType(ctx, t.name, 'private')) {
    if (canReadPrivate(ctx.access, ctx.ds.name)) throw typeReadRefusal(app, ctx.access, ctx.project.id, ctx.ds.name, t.name, write)
    throw formTypeNotFound(name)
  }
  if (write && !scopeWrites(ctx.access, t.name)) throw new SepareError(403, 'type_not_allowed', `You may not change "${t.name}" documents`, { details: { type: t.name }, hint: `This credential's type scope does not let it write "${t.name}": ask a project admin to add the type to types.write of the token or role` })
  return t
}

export function formSummaries(app: App, ctx: Ctx) {
  const schema = app.schemas.get(ctx.project.id)
  const raw = app.store.load(ctx.ds)
  const base = `${app.config.publicUrl}/p/${ctx.project.id}/v1/forms/${ctx.ds.name}`
  return schema.documentTypes().filter((t) => t.visibility === 'private' && t.form?.enabled && app.content.canReadType(ctx, t.name, 'private') /* TES-217 R-01 */).map((t) => {
    const byStatus: Record<string, number> = {}
    let total = 0
    let latest: string | null = null
    let assignedToMe = 0
    const me = personOf(ctx.access)
    const closed = closedStatuses(t)
    for (const d of raw.values()) {
      if (d._type !== t.name || d._id.startsWith('drafts.')) continue
      const m = (d._submission ?? {}) as { status?: string; receivedAt?: string; assignee?: string | null }
      const st = m.status ?? 'new'
      const at = String(m.receivedAt ?? d._createdAt ?? '')
      if (!latest || at > latest) latest = at
      total++
      byStatus[st] = (byStatus[st] ?? 0) + 1
      if (me && m.assignee === me && !closed.has(st)) assignedToMe++ // TES-486: open items assigned to the caller
    }
    return {
      type: t.name, title: t.title ?? t.name, endpoint: `${base}/${t.name}`, enabled: t.form!.enabled !== false, latest,
      snippets: formSnippets({ endpoint: `${base}/${t.name}`, type: t }), statuses: formStatuses(t),
      fields: formFields(t).map((f) => ({ name: f.name, type: f.type, title: f.title ?? null })), total, byStatus,
      unread: byStatus[formStatuses(t)[0].value] ?? 0, assignedToMe,
      settings: { requireToken: !!t.form!.requireToken, captcha: t.form!.captcha?.provider ?? null, honeypot: t.form!.honeypot ?? null,
        rateLimit: t.form!.rateLimit ?? { perMinute: 5, perHour: 50 }, retentionDays: t.form!.retentionDays ?? null, origins: t.form!.origins ?? null,
        maxFileMb: t.form!.maxFileMb ?? 10, accept: t.form!.accept ?? null, notify: { emails: t.form!.notify?.emails?.length ?? 0, webhook: t.form!.notify?.webhook !== false, includeData: t.form!.notify?.includeData !== false } },
    }
  })
}

/** TES-486: the statuses that end the work on an item (resolved, spam, or the last two of custom statuses). */
export function closedStatuses(t: TypeDef): Set<string> {
  const list = formStatuses(t).map((s) => s.value)
  const named = list.filter((v) => ['resolved', 'done', 'closed', 'spam', 'archived', 'rejected'].includes(v))
  return new Set(named.length ? named : list.length > 2 ? list.slice(-1) : [])
}

/** TES-486: an assignee filter value: "me" (the caller), "none" (unassigned), "any" (assigned) or a user id. */
function assigneeMatcher(ctx: Ctx, v: string | undefined): ((a: string | null) => boolean) | null {
  if (!v) return null
  if (v === 'none') return (a) => !a
  if (v === 'any') return (a) => !!a
  const id = v === 'me' ? personOf(ctx.access) : v
  return (a) => !!id && a === id
}

/** Today in the project's time zone (follow-up dates are days). */
const todayIn = (ctx: Ctx) => localToday(Date.now(), ctx.project.settings.timeZone || 'UTC')

/**
 * TES-799: the fields of a form people filter by: one-line text fields (a select is a string field with a list of
 * options) and multi-selects (an array of strings with a list). Their values are short and repeat, so they make
 * dimensions with counts; long text, emails, files and references do not.
 */
export function filterFields(t: TypeDef): { name: string; title: string; options: { value: string; title: string }[] | null }[] {
  const listOf = (o: unknown): { value: string; title: string }[] | null => {
    const list = (o as { list?: unknown } | undefined)?.list
    if (!Array.isArray(list)) return null
    return list.map((x) => (typeof x === 'string' ? { value: x, title: x } : { value: String((x as { value?: unknown })?.value ?? ''), title: String((x as { title?: unknown })?.title ?? (x as { value?: unknown })?.value ?? '') })).filter((x) => x.value)
  }
  return formFields(t).flatMap((f) => {
    if (f.type === 'string') return [{ name: f.name, title: f.title ?? f.name, options: listOf(f.options) }]
    const of = (f as { of?: { type?: string }[] }).of
    if (f.type === 'array' && of?.length === 1 && of[0].type === 'string' && listOf(f.options)) return [{ name: f.name, title: f.title ?? f.name, options: listOf(f.options) }]
    return []
  })
}

/** TES-799: `field.<name>=a,b` query parameters as field filters, checked against the form's filter fields. */
export function readFieldFilters(t: TypeDef, q: Record<string, unknown>): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  const fields = filterFields(t)
  for (const [k, v] of Object.entries(q)) {
    if (!k.startsWith('field.')) continue
    const name = k.slice(6)
    if (!fields.some((f) => f.name === name)) {
      throw new SepareError(400, 'bad_request', `${name} is not a field you can filter ${t.title ?? t.name} submissions by`, {
        details: { field: name, fields: fields.map((f) => f.name) },
        hint: fields.length ? `Filter by one of details.fields (text and select fields), e.g. field.${fields[0].name}=<value>` : 'This form has no text or select field to filter by',
      })
    }
    const vals = (Array.isArray(v) ? v.map(String) : String(v ?? '').split(',')).map((x) => x.trim()).filter(Boolean)
    if (vals.length) out[name] = [...new Set(vals)].slice(0, 50)
  }
  return out
}

/** The values a field holds in a submission, as strings (a multi-select holds several). */
function fieldValues(d: Record<string, unknown>, name: string): string[] {
  const v = d[name]
  if (Array.isArray(v)) return v.filter((x) => typeof x === 'string' || typeof x === 'number').map(String)
  return typeof v === 'string' || typeof v === 'number' ? [String(v)] : []
}
const fieldMatch = (d: Record<string, unknown>, fields: Record<string, string[]>, skip?: string) =>
  Object.entries(fields).every(([name, vals]) => name === skip || fieldValues(d, name).some((x) => vals.includes(x)))

export interface SubmissionFilter {
  status?: string; limit?: number; offset?: number; search?: string; sort?: 'received' | 'status' | 'followUp'; order?: 'asc' | 'desc'; id?: string; assignee?: string; due?: boolean
  /** TES-799: received at or after / at or before (ISO; lib/period.ts readPeriod). */
  from?: string | null; to?: string | null
  /** TES-799: field name → values (any of them matches; readFieldFilters). */
  fields?: Record<string, string[]>
  /** TES-799: count the values of the form's filter fields (`facets`). */
  facets?: boolean
}

type SubMeta = { status?: string; receivedAt?: string; assignee?: string | null; followUp?: string | null }
const sub = (d: Record<string, unknown>) => (d._submission ?? {}) as SubMeta
const receivedOf = (d: Record<string, unknown>) => String(sub(d).receivedAt ?? d._createdAt)

/**
 * Submissions of a form type, newest first. TES-364: `sort` (received, status) and `order` sort the list; `counts` are
 * the submissions per status (after the search, before the status filter: the Studio's tabs). TES-486: `assignee`
 * ("me", "none", "any" or a user id) and `due` (a follow-up date today or earlier, on an open item); sort `followUp`
 * puts the earliest follow-up first. TES-799: `from` / `to` (when it was received) and `fields` (the form's own text and
 * select fields); `facets` counts the values of each filter field under the other filters.
 */
export function listSubmissions(app: App, ctx: Ctx, type: string, o: SubmissionFilter) {
  // TES-858: private fields of a form type only for readers with content:private-fields (lists, search, filters, facets).
  const all = [...app.store.load(ctx.ds).values()].filter((d) => d._type === type && !d._id.startsWith('drafts.') && (!o.id || d._id === o.id)).map((d) => app.content.redact(ctx, d))
  let list = narrow(app, ctx, type, all, o)
  const fields = o.fields ?? {}
  let facets: Record<string, { value: string; count: number }[]> | undefined
  if (o.facets) {
    const t = app.schemas.get(ctx.project.id).get(type)
    facets = {}
    for (const f of t ? filterFields(t) : []) {
      const m = new Map<string, number>()
      for (const d of list) {
        if (!fieldMatch(d, fields, f.name)) continue
        for (const v of new Set(fieldValues(d, f.name))) if (v.length <= 120) m.set(v, (m.get(v) ?? 0) + 1)
      }
      facets[f.name] = [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 50).map(([value, count]) => ({ value, count }))
    }
  }
  if (Object.keys(fields).length) list = list.filter((d) => fieldMatch(d, fields))
  const counts: Record<string, number> = {}
  for (const d of list) { const s = sub(d).status ?? 'new'; counts[s] = (counts[s] ?? 0) + 1 }
  if (o.status) list = list.filter((d) => (sub(d).status ?? 'new') === o.status)
  sortSubmissions(list, o)
  const limit = Math.min(Math.max(1, o.limit || 50), 100_000), offset = Math.max(0, o.offset || 0)
  return { total: list.length, submissions: list.slice(offset, offset + limit), counts, ...(facets ? { facets } : {}) }
}

/** The search, the work queue (assignee, due) and the period: the filters every form has. */
function narrow<D extends Record<string, unknown>>(app: App, ctx: Ctx, type: string, docs: D[], o: SubmissionFilter): D[] {
  let list = docs
  if (o.search) {
    const q = o.search.toLowerCase()
    list = list.filter((d) => JSON.stringify(d).toLowerCase().includes(q))
  }
  const who = assigneeMatcher(ctx, o.assignee)
  if (who) list = list.filter((d) => who(sub(d).assignee ?? null))
  if (o.due) {
    const t = app.schemas.get(ctx.project.id).get(type)
    const closed = t ? closedStatuses(t) : new Set<string>()
    const today = todayIn(ctx)
    list = list.filter((d) => { const s = sub(d); return !!s.followUp && s.followUp <= today && !closed.has(s.status ?? 'new') })
  }
  if (o.from || o.to) {
    list = list.filter((d) => {
      const ms = Date.parse(receivedOf(d))
      return Number.isFinite(ms) && (!o.from || ms >= Date.parse(o.from)) && (!o.to || ms <= Date.parse(o.to))
    })
  }
  return list
}

function sortSubmissions(list: Record<string, unknown>[], o: Pick<SubmissionFilter, 'sort' | 'order'>) {
  const dir = o.order === 'asc' ? -1 : 1
  const follow = (d: Record<string, unknown>) => sub(d).followUp ?? '9999-12-31'
  list.sort((a, b) => (o.sort === 'status' ? String(sub(a).status ?? 'new').localeCompare(String(sub(b).status ?? 'new')) * -dir : 0)
    || (o.sort === 'followUp' ? follow(a).localeCompare(follow(b)) * -dir : 0) || receivedOf(b).localeCompare(receivedOf(a)) * dir)
}

/**
 * TES-799: one list across every form the caller may read (Submissions › All forms): the search, the work queue
 * (assignee, due), the period and a status value, newest first, paged. Each submission keeps its `_type`; `forms` counts
 * the matches per form type (before the status filter).
 */
export function searchSubmissions(app: App, ctx: Ctx, o: Omit<SubmissionFilter, 'fields' | 'facets' | 'id'>) {
  const types = app.schemas.get(ctx.project.id).documentTypes().filter((t) => t.visibility === 'private' && t.form?.enabled && app.content.canReadType(ctx, t.name, 'private'))
  const names = new Set(types.map((t) => t.name))
  const docs = [...app.store.load(ctx.ds).values()].filter((d) => names.has(d._type) && !d._id.startsWith('drafts.'))
  let list = types.flatMap((t) => narrow(app, ctx, t.name, docs.filter((d) => d._type === t.name), o))
  const forms: Record<string, number> = {}
  for (const d of list) forms[d._type] = (forms[d._type] ?? 0) + 1
  if (o.status) list = list.filter((d) => (sub(d).status ?? 'new') === o.status)
  sortSubmissions(list, o)
  const limit = Math.min(Math.max(1, o.limit || 50), 1000), offset = Math.max(0, o.offset || 0)
  return { total: list.length, submissions: list.slice(offset, offset + limit), forms }
}

export function setSubmissionStatus(app: App, ctx: Ctx, type: string, ids: unknown, status: unknown) {
  return updateSubmissions(app, ctx, type, ids, { status })
}

/** TES-486: the changes a triage call makes (each optional; at least one). */
export interface SubmissionUpdate { status?: unknown; assignee?: unknown; followUp?: unknown }

/**
 * A user who may be assigned submissions of this type: a member of this project who can read them, named by user id
 * or (TES-589) by email address. 422 otherwise. TES-589 review: an email only ever matches someone with access to this
 * project, and the error echoes what the caller sent, never a resolved id: an unknown address, another tenant's user
 * and a member who may not read the form all get the same answer, so Submissions cannot be used to look people up.
 */
function checkAssignee(app: App, ctx: Ctx, t: TypeDef, given: string): { id: string; email: string | null; name: string | null } {
  const byEmail = given.includes('@')
  const user = byEmail ? app.admin.userByEmail(given.trim().toLowerCase()) : app.admin.userById(given)
  const access = user ? app.identity.userAccess(ctx.project.id, user) : null
  if (!user || !access || !app.content.canReadType({ ...ctx, access }, t.name, 'private')) {
    throw new SepareError(422, 'invalid_assignee', `${given} cannot be assigned: not a member who may read ${t.title ?? t.name} submissions`, {
      details: { assignee: given }, hint: 'Assign a project member whose role can read this form (Settings › Members lists them) by user id or email address, "me", or null to unassign',
    })
  }
  return { id: user.id, email: user.email ?? null, name: user.name ?? null }
}

/**
 * Change the status, the assignee and the follow-up date of submissions (TES-486; kept in `_submission` like the
 * status, so GROQ reads them: `_submission.assignee == "usr_…"`). `assignee` is a user id, "me" or null; `followUp` a
 * date (YYYY-MM-DD) or null. A new assignee other than the caller gets an email.
 */
export function updateSubmissions(app: App, ctx: Ctx, type: string, ids: unknown, u: SubmissionUpdate, opts: { dryRun?: boolean } = {}) {
  const t = submissionType(app, ctx, type, true)
  const set: Record<string, unknown> = {}
  if (u.status !== undefined) {
    const allowed = formStatuses(t).map((s) => s.value)
    if (typeof u.status !== 'string' || !allowed.includes(u.status)) throw new SepareError(422, 'invalid_status', `status must be one of: ${allowed.join(', ')}`, { details: { allowed }, hint: 'Send one of details.allowed; the form\'s statuses change with update_form (statuses)' })
    set.status = u.status
  }
  let assignee: ReturnType<typeof checkAssignee> | null = null
  if (u.assignee !== undefined) {
    if (u.assignee === null || u.assignee === '') set.assignee = null
    else if (typeof u.assignee !== 'string') throw new SepareError(422, 'invalid_assignee', 'assignee must be a user id, "me" or null', { hint: 'null unassigns' })
    else {
      // TES-589: an email address names the member with that address (automations route by an agent profile's email).
      const id = u.assignee === 'me' ? personOf(ctx.access) : u.assignee.trim()
      if (!id) throw new SepareError(422, 'invalid_assignee', '"me" needs a person: this credential acts for nobody', { hint: 'Pass the user id of the person to assign' })
      assignee = checkAssignee(app, ctx, t, id)
      set.assignee = assignee.id
    }
  }
  if (u.followUp !== undefined) {
    if (u.followUp !== null && u.followUp !== '' && (typeof u.followUp !== 'string' || !DATE.test(u.followUp) || Number.isNaN(Date.parse(u.followUp)))) {
      throw new SepareError(422, 'invalid_follow_up', 'followUp must be a date (YYYY-MM-DD) or null', { hint: 'For example "2026-11-24"; null removes it' })
    }
    set.followUp = u.followUp || null
  }
  if (!Object.keys(set).length) throw new SepareError(400, 'bad_request', 'Nothing to change', { hint: 'Send status, assignee and/or followUp' })
  if (!Array.isArray(ids) || !ids.length || ids.length > 1000) throw badRequest('ids must be a non-empty array (max 1000)')
  const raw = app.store.load(ctx.ds)
  const docs = ids.map(String).map((id) => raw.get(id)).filter((d): d is Doc => !!d && d._type === type)
  if (!docs.length) throw submissionNotFound(type, 'None of the ids is a submission of this form')
  const now = nowIso()
  const by = personOf(ctx.access) ?? ctx.access.author
  const next = docs.map((d) => {
    const m = { ...(d._submission as Record<string, unknown>), ...set }
    if ('assignee' in set && (d._submission as { assignee?: unknown } | undefined)?.assignee !== set.assignee) { m.assignedAt = set.assignee ? now : null; m.assignedBy = set.assignee ? by : null }
    return { ...d, _submission: m }
  })
  const changed = next.filter((d, i) => JSON.stringify(d._submission) !== JSON.stringify(docs[i]._submission))
  assertCommitInScope(app.content, ctx, changed, []) // TES-583: a dry run says it too
  if (opts.dryRun) return { updated: changed.length, dryRun: true, transactionId: null }
  if (!changed.length) return { updated: 0, transactionId: null }
  // System metadata: a triage change never re-validates content (old submissions stay triageable after schema edits).
  const kind = 'assignee' in set ? 'assign' : 'status'
  const txId = commitPrivate(app, ctx, changed, kind)
  const before = new Map(docs.map((d) => [d._id, (d._submission as { assignee?: unknown } | undefined)?.assignee ?? null]))
  const newlyAssigned = assignee && assignee.id !== personOf(ctx.access) ? changed.filter((d) => before.get(d._id) !== assignee!.id) : []
  if (assignee && newlyAssigned.length) notifyAssignee(app, ctx, t, assignee, newlyAssigned.map((d) => d._id), txId)
  return { updated: changed.length, transactionId: txId }
}

/** The assignment email (through the project's email pipeline; no submission data, only a link to Submissions). */
function notifyAssignee(app: App, ctx: Ctx, t: TypeDef, to: { id: string; email: string | null; name: string | null }, ids: string[], txId: string) {
  if (!to.email) return
  const form = (t.title ?? t.name).replace(/[\r\n\t]+/g, ' ').slice(0, 80)
  const one = ids.length === 1
  const url = projectUrl(app, ctx.project.id, ctx.ds.name, `submissions/${encodeURIComponent(t.name)}${one ? `/${encodeURIComponent(ids[0])}` : '?assignee=me'}`) // TES-530: in the dataset of the submissions
  const by = ctx.access.principal.kind === 'user' ? ctx.access.principal.user.name || ctx.access.principal.user.email : null
  const what = one ? `a ${form} submission` : `${ids.length} ${form} submissions`
  // TES-530: the person's switch, the daily digest and the unsubscribe link (src/email/notices.ts notifyPerson).
  void notifyPerson(app, { user: app.admin.userById(to.id), kind: 'submissions.assigned', projectId: ctx.project.id, source: 'form', ref: { dataset: ctx.ds.name, type: t.name, documentId: ids[0], assignee: to.id }, key: `assign:${ctx.ds.name}:${txId}`,
    message: (addr, manage) => submissionAssignedEmail({ to: addr, form, project: ctx.project.name, count: ids.length, by, url, brand: app.email.brand(ctx.project.id), manage }),
    digest: { line: `${by ? `${by} assigned` : 'Someone assigned'} ${what} to you`, url, dataset: ctx.ds.name, formType: t.name } })
}

/** TES-486: add an internal note to a submission (never sent to the submitter; erased with the submission). */
export function addSubmissionNote(app: App, ctx: Ctx, type: string, id: string, text: unknown, opts: { key?: string; dryRun?: boolean; automation?: { id: string; title: string } } = {}) {
  submissionType(app, ctx, type, true)
  if (typeof text !== 'string' || !text.trim()) throw badRequest('text must be the note (1 to 4000 characters)')
  if (text.length > NOTE_LIMITS.text) throw new SepareError(422, 'note_too_long', `A note has at most ${NOTE_LIMITS.text} characters`, { hint: 'Split it into several notes' })
  const d = app.store.load(ctx.ds).get(id)
  if (!d || d._type !== type) throw submissionNotFound(type)
  const m = (d._submission ?? {}) as { notes?: { _key?: string }[] }
  const notes = Array.isArray(m.notes) ? m.notes : []
  // TES-589: a caller-chosen key (an automation step's) makes the note idempotent: a retried attempt finds it.
  const same = opts.key ? notes.find((n) => n?._key === opts.key) : undefined
  if (same) return { note: same, transactionId: null, replayed: true }
  if (notes.length >= NOTE_LIMITS.notes) throw new SepareError(422, 'too_many_notes', `A submission keeps at most ${NOTE_LIMITS.notes} notes`, { hint: 'Delete old notes first' })
  // TES-742: a note an automation writes names it (`by` is then its run-as credential, which is nobody's name).
  const note = { _key: opts.key ?? crypto.randomUUID().slice(0, 12), text: text.trim(), by: personOf(ctx.access) ?? ctx.access.author, at: nowIso(), ...(opts.automation ? { automation: opts.automation } : {}) }
  const next = { ...d, _submission: { ...m, notes: [...notes, note] } } as Doc
  assertCommitInScope(app.content, ctx, [next], []) // TES-583: a dry run says it too
  if (opts.dryRun) return { note, transactionId: null, dryRun: true }
  const txId = commitPrivate(app, ctx, [next], 'note')
  return { note, transactionId: txId }
}

/** TES-486: delete a note: its author, or anyone with admin. */
export function deleteSubmissionNote(app: App, ctx: Ctx, type: string, id: string, key: string) {
  submissionType(app, ctx, type, true)
  const d = app.store.load(ctx.ds).get(id)
  if (!d || d._type !== type) throw submissionNotFound(type)
  const m = (d._submission ?? {}) as { notes?: { _key: string; by?: string }[] }
  const note = (m.notes ?? []).find((n) => n._key === key)
  if (!note) throw new SepareError(404, 'not_found', 'Note not found', { hint: 'The submission\'s notes and their _key are in _submission.notes (list_submissions)' })
  const me = personOf(ctx.access) ?? ctx.access.author
  if (note.by !== me && !can(ctx.access, 'admin')) throw new SepareError(403, 'forbidden', 'Only the note\'s author or an admin may delete it', { hint: 'Add a note that corrects it instead' })
  const txId = commitPrivate(app, ctx, [{ ...d, _submission: { ...m, notes: (m.notes ?? []).filter((n) => n._key !== key) } }], 'note')
  return { deleted: true, transactionId: txId }
}

