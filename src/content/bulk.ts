// TES-533: bulk actions on selected documents (the desk list's selection bar, MCP run_bulk_action, POST /data/bulk).
// One action over up to MAX_BULK documents: publish, unpublish, trash, addToRelease, setField or runAction (a saved AI action).
// A dry run first says per document what would change and what is skipped and why; the run then writes each document
// on its own through the existing paths (ContentService.actions, the release service, saved AI actions), so the
// caller's permissions, type scope, validation, history, webhooks and activity apply per document, and one failure
// does not stop the rest. Nothing here writes to a store directly.
import { isDeepStrictEqual } from 'node:util'
import type { App } from '../server/context.ts'
import type { Doc } from '../query/index.ts'
import type { FieldDef, TypeDef } from '../schema/types.ts'
import type { Action, Ctx } from './service.ts'
import type { Permission } from '../store/types.ts'
import { SepareError, unauthorized } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { can, assertCan } from '../auth/permissions.ts'
import { DOC_ID } from '../lib/names.ts'
import { assertContentWritable } from './gate.ts' // TES-878: the one write gate
import { documentTitle } from '../schema/title.ts'
import { releases } from '../releases/service.ts'
import { aiStatus } from '../ai/access.ts'
import { publicErrorCode } from '../ai/provider-errors.ts'
import { getVisible, publicView, runAction } from '../ai/saved-actions.ts'
import { assertAgentEnabled } from '../ai/agents.ts'
import { baseOf, draftOf } from './types.ts'
import { DEFAULT_ROLE } from '../schema/byline.ts'
import { replacePerson } from './people.ts' // TES-985
import { correctionsField, newCorrection } from '../schema/corrections.ts' // TES-688: a note for readers with a bulk publish

export const BULK_ACTIONS = ['publish', 'unpublish', 'trash', 'addToRelease', 'setField', 'runAction'] as const
export type BulkAction = (typeof BULK_ACTIONS)[number]
/** Documents per request. */
export const MAX_BULK = 500
/** Documents per request that runs a saved AI action (each one is a model call); dry runs take MAX_BULK. */
export const MAX_BULK_AI = 25
/** The field types `setField` writes: scalars, selects (a string or number with options.list), single references, people and bylines. */
export const SETTABLE_FIELD_TYPES = new Set(['string', 'text', 'number', 'boolean', 'date', 'datetime', 'url', 'email', 'reference', 'user', 'byline'])
/** TES-985: the field types where `replace` puts one person in the place of another (a reference: one document). */
const REPLACEABLE_FIELD_TYPES = new Set(['user', 'byline', 'reference'])

/** What publishing, unpublishing and trashing change: the live website (the agent policy group content.publish). */
export const PUBLISHING_BULK = new Set<string>(['publish', 'unpublish', 'trash'])

const PERM: Record<BulkAction, Permission> = {
  publish: 'content:publish', unpublish: 'content:publish', trash: 'content:publish',
  addToRelease: 'content:write', setField: 'content:write', runAction: 'content:write',
}
/** Errors that may go away when other selected documents change first (a page with children, references between them). */
const DEPENDENT = new Set(['reference_integrity', 'page_has_children', 'translation_integrity', 'validation_failed'])
/** AI refusals that hold for every further document: the run stops and the rest is skipped with the same reason. */
const AI_STOP = new Set(['ai_budget_exceeded', 'rate_limited', 'ai_disabled', 'ai_forbidden', 'llm_not_configured', 'module_disabled', 'agent_provider_setup'])
const AI_STATUS: Record<string, number> = { ai_budget_exceeded: 402, llm_not_configured: 409, module_disabled: 404 }

export interface BulkInput { ids?: unknown; action?: unknown; params?: unknown; dryRun?: unknown }
export interface BulkOutcome {
  id: string
  type: string | null
  title: string
  /** ok: changed (dry run: would change). skipped: left as it is, with the reason in code, message and hint. */
  status: 'ok' | 'skipped'
  code?: string
  message?: string
  hint?: string
  details?: unknown
  transactionId?: string
  /** TES-688 (publish): already published and its type keeps a corrections log, so it can take a note for readers. */
  correctionLog?: true
  /** TES-688 (publish with params.correction): the note is (dry run: would be) added, in the same write as the publish. */
  correction?: true
}
export interface BulkResult {
  action: BulkAction
  dryRun: boolean
  total: number
  ok: number
  skipped: number
  /** Skipped documents per reason code. */
  reasons: Record<string, number>
  results: BulkOutcome[]
  release?: { id: string | null; title: string; state: string; created: boolean }
  field?: { name: string; path: string; type: string; value: unknown; /** TES-985: `value` is null then */ replace?: Replace }
  savedAction?: { id: string; title: string; type: string }
  /** TES-688: the note of a bulk publish and how many documents get (dry run: would get) it. */
  correction?: { kind: string; text: string; documents: number }
}

interface Item { id: string; doc: Doc | null; type: string | null; title: string; out: BulkOutcome }

const skip = (code: string, message: string, extra: { hint?: string; details?: unknown } = {}): Partial<BulkOutcome> => ({ status: 'skipped', code, message, ...extra })
/** A write error as a skip reason (validation details trimmed to what a summary can show). */
function asSkip(e: unknown): Partial<BulkOutcome> {
  if (!(e instanceof SepareError)) throw e
  const details = Array.isArray(e.details) ? e.details.slice(0, 10) : e.details
  // A validation failure names the draft id ("drafts.x has 2 error(s)"); the first error says more.
  const first = e.code === 'validation_failed' && Array.isArray(e.details) ? e.details[0] as { path?: unknown; message?: unknown } | undefined : undefined
  const n = Array.isArray(e.details) ? e.details.length : 0
  const message = first ? `${n} validation error${n === 1 ? '' : 's'}${first.message ? `: ${first.path ? `${String(first.path)}: ` : ''}${String(first.message)}` : ''}` : e.message
  return skip(publicErrorCode(e) ?? e.code, message, { ...(e.hint ? { hint: e.hint } : {}), ...(details !== undefined ? { details } : {}) })
}

/** Check the request and run (or dry-run) the action on every document. */
export async function runBulk(app: App, ctx: Ctx, input: BulkInput): Promise<BulkResult> {
  if (ctx.access.principal.kind === 'anonymous') throw unauthorized()
  const action = input.action as BulkAction
  if (typeof action !== 'string' || !(BULK_ACTIONS as readonly string[]).includes(action)) {
    throw new SepareError(400, 'bad_request', `action must be one of ${BULK_ACTIONS.join(', ')}`, { hint: '{ "ids": ["post-1", "post-2"], "action": "publish", "dryRun": true }' })
  }
  const dryRun = input.dryRun === true
  const ids = idsOf(input.ids, action, dryRun)
  // The whole request needs the action's permission in the dataset, and reading (the answer reports each document).
  assertCan(ctx.access, 'content:read', ctx.ds.name)
  assertCan(ctx.access, PERM[action], ctx.ds.name)
  assertContentWritable(app.admin, ctx.project.id, ctx.ds.name) // archived projects and (TES-536) frozen datasets are read-only (dry runs say so too)
  const params = isObj(input.params) ? input.params : {}
  if (input.params !== undefined && input.params !== null && !isObj(input.params)) throw new SepareError(400, 'bad_request', 'params must be an object')

  const schema = app.schemas.get(ctx.project.id)
  const raw = app.store.load(ctx.ds)
  const locale = ctx.project.settings.i18n.defaultLanguage
  const readable = (d: Doc | undefined) => (d && app.content.canRead(ctx, d) ? d : undefined)
  const items: Item[] = ids.map((id) => {
    const doc = readable(raw.get(draftOf(id))) ?? readable(raw.get(id)) ?? null
    const type = doc ? String(doc._type) : null
    const title = doc ? documentTitle(schema.get(type!), doc, locale) : ''
    const out: BulkOutcome = { id, type, title, status: 'ok' }
    if (!doc) Object.assign(out, skip('not_found', `Document ${id} not found`, { hint: 'Check the id; documents you may not read count as missing' }))
    else if (!can(ctx.access, PERM[action], ctx.ds.name, type!)) {
      Object.assign(out, skip('type_not_allowed', `You may not ${action === 'trash' ? 'delete' : 'change'} "${type}" documents`, { details: { type }, hint: 'Ask a project admin to extend your role or token (its type scope)' }))
    }
    return { id, doc, type, title, out }
  })
  const todo = () => items.filter((x) => x.out.status === 'ok')
  const result: BulkResult = { action, dryRun, total: items.length, ok: 0, skipped: 0, reasons: {}, results: items.map((x) => x.out) }

  // TES-688: publish takes an optional note for readers (params.correction), checked before anything is written.
  const note = correctionParam(action, params.correction)
  switch (action) {
    case 'publish': case 'unpublish': case 'trash':
      lifecycle(app, ctx, action, todo(), raw, dryRun, { note, hasLog: (type) => !!correctionsField(schema.get(type)) })
      break
    case 'addToRelease':
      result.release = addToRelease(app, ctx, todo(), params, dryRun)
      break
    case 'setField':
      result.field = setField(app, ctx, todo(), params, dryRun, schema.get.bind(schema))
      break
    case 'runAction':
      result.savedAction = await savedAction(app, ctx, items, params, dryRun)
      break
  }
  for (const r of result.results) if (r.status !== 'ok') delete r.correction // a skipped publish adds no note
  if (note) result.correction = { kind: note.kind, text: note.text, documents: result.results.filter((r) => r.status === 'ok' && r.correction).length }
  for (const r of result.results) {
    if (r.status === 'ok') result.ok++
    else { result.skipped++; result.reasons[r.code ?? 'skipped'] = (result.reasons[r.code ?? 'skipped'] ?? 0) + 1 }
  }
  return result
}

function idsOf(v: unknown, action: BulkAction, dryRun: boolean): string[] {
  if (!Array.isArray(v) || !v.length || v.some((x) => typeof x !== 'string')) throw new SepareError(400, 'bad_request', 'ids must be a non-empty array of document ids', { hint: '{ "ids": ["post-1", "post-2"] } (published ids; drafts. prefixes are accepted)' })
  const ids = [...new Set((v as string[]).map((x) => baseOf(x)))]
  const limit = action === 'runAction' && !dryRun ? MAX_BULK_AI : MAX_BULK
  if (ids.length > limit) {
    throw new SepareError(400, 'too_many_documents', `${ids.length} documents in one request; the limit is ${limit}${limit === MAX_BULK_AI ? ' for an AI action run' : ''}`, {
      details: { documents: ids.length, limit }, hint: `Send batches of up to ${limit}${limit === MAX_BULK_AI ? ` (a dry run takes up to ${MAX_BULK})` : ''}`,
    })
  }
  const bad = ids.find((id) => !DOC_ID.test(id))
  if (bad !== undefined) throw new SepareError(400, 'invalid_id', `Invalid document id ${JSON.stringify(bad)}`, { hint: 'Document ids: letters, digits, "_" and "-" (up to 128 characters)' })
  return ids
}

/**
 * TES-688: `params.correction` of a bulk publish, `{ kind, text }` checked like a single note (400 invalid_correction),
 * or null. The note is dated at the publish. Other actions take none.
 */
function correctionParam(action: BulkAction, v: unknown): { kind: string; text: string } | null {
  if (v === undefined || v === null) return null
  const hint = '{ "action": "publish", "params": { "correction": { "kind": "update", "text": "Prices updated for 2027." } } }'
  if (action !== 'publish') throw new SepareError(400, 'invalid_correction', 'params.correction goes with the publish action only', { details: { field: 'correction' }, hint })
  if (!isObj(v)) throw new SepareError(400, 'invalid_correction', 'params.correction must be an object: { kind, text }', { details: { field: 'correction' }, hint })
  const c = newCorrection({ kind: v.kind, text: v.text })
  return { kind: c.kind, text: c.text }
}

// ------------------------------------------------------------------ publish, unpublish, trash
/**
 * TES-688: a publish marks the documents that can take a note for readers (`correctionLog`: already published, and the
 * type keeps a corrections log); with `note`, each of them gets it in the same write as its publish (`correction`), so a
 * refused publish (validation, a locked type, an embargo) adds no note. First publishes and types without a log get none.
 */
function lifecycle(app: App, ctx: Ctx, action: 'publish' | 'unpublish' | 'trash', items: Item[], raw: Map<string, Doc>, dryRun: boolean,
  notes: { note: { kind: string; text: string } | null; hasLog: (type: string) => boolean }) {
  const noted = new Set<string>()
  const actionsOf = (id: string): Action[] => {
    if (action === 'trash') return [{ actionType: 'delete', id }]
    if (action === 'publish' && notes.note && noted.has(id)) return [{ actionType: 'addCorrection', id, kind: notes.note.kind, text: notes.note.text }, { actionType: 'publish', id }]
    return [{ actionType: action, id }]
  }
  const todo: Item[] = []
  for (const x of items) {
    const draft = raw.get(draftOf(x.id)), pub = raw.get(x.id)
    if (action === 'publish' && !draft) Object.assign(x.out, skip('already_published', 'No draft to publish'))
    else if (action === 'unpublish' && !pub) Object.assign(x.out, skip('not_published', 'Has no published version'))
    else {
      todo.push(x)
      if (action === 'publish' && pub && x.type && notes.hasLog(x.type)) {
        x.out.correctionLog = true
        if (notes.note) { noted.add(x.id); x.out.correction = true }
      }
    }
  }
  const once = (x: Item) => {
    try {
      const r = app.content.actions(ctx, actionsOf(x.id), { dryRun })
      if (!dryRun && r.transactionId) x.out.transactionId = r.transactionId
      return true
    } catch (e) { Object.assign(x.out, asSkip(e)); return false }
  }
  const reset = (x: Item) => { x.out.status = 'ok'; delete x.out.code; delete x.out.message; delete x.out.hint; delete x.out.details }
  const dependent = (x: Item) => DEPENDENT.has(x.out.code ?? '')
  let failed = todo.filter((x) => !once(x))
  // Documents that depend on each other (a page and its child pages, a document and the published one that references
  // it): a run tries the blocked ones again while the others make progress; a dry run checks them together with the rest.
  if (!dryRun) {
    for (let pass = 0; pass < 5; pass++) {
      const retry = failed.filter(dependent)
      if (!retry.length || failed.length === todo.length) break
      const still = retry.filter((x) => { reset(x); return !once(x) })
      failed = failed.filter((x) => !retry.includes(x)).concat(still)
      if (still.length === retry.length) break
    }
  } else if (failed.some(dependent) && failed.length < todo.length) {
    const okIds = todo.filter((x) => x.out.status === 'ok').map((x) => x.id)
    for (const x of failed.filter(dependent)) {
      try { app.content.actions(ctx, [...okIds, x.id].flatMap(actionsOf), { dryRun: true }); reset(x) } catch { /* still blocked: keep the reason of its own check */ }
    }
  }
}

// ------------------------------------------------------------------ add to a release
function addToRelease(app: App, ctx: Ctx, items: Item[], params: Obj, dryRun: boolean): NonNullable<BulkResult['release']> {
  const svc = releases(app)
  const newRelease = isObj(params.release) ? params.release : null
  if (!newRelease && (typeof params.releaseId !== 'string' || !params.releaseId)) {
    throw new SepareError(400, 'bad_request', 'addToRelease needs params.releaseId (an active release) or params.release ({ title } of a new one)', { hint: '{ "action": "addToRelease", "params": { "releaseId": "spring" } }; list_releases lists the active ones' })
  }
  if (newRelease) {
    const title = String(newRelease.title ?? '').trim()
    if (!title) throw new SepareError(422, 'title_required', 'A release needs a title', { hint: '{ "params": { "release": { "title": "Spring campaign" } } }' })
    if (dryRun) return { id: null, title, state: 'active', created: false }
    const r = svc.create(ctx, { title, description: typeof newRelease.description === 'string' ? newRelease.description : undefined, releaseType: newRelease.releaseType as never })
    put(svc, ctx, r.id, items, false)
    return { id: r.id, title: r.title, state: r.state, created: true }
  }
  const id = params.releaseId as string
  const r = svc.get(ctx, id)
  if (r.state !== 'active') {
    throw r.state === 'scheduled'
      ? new SepareError(409, 'release_locked', `Release ${id} is scheduled; its documents are locked`, { hint: 'Unschedule it to add documents, or pick another release' })
      : new SepareError(409, 'release_state', `Release ${id} is ${r.state}; cannot add documents to it`, { details: { state: r.state }, hint: 'Pick an active release, or create one with params.release: { title }' })
  }
  const members = new Set(r.documents.map((d) => d.id))
  const todo = items.filter((x) => {
    if (!members.has(x.id)) return true
    Object.assign(x.out, skip('already_in_release', `Already in release "${r.title}"`))
    return false
  })
  put(svc, ctx, id, todo, dryRun)
  return { id, title: r.title, state: r.state, created: false }
}

function put(svc: ReturnType<typeof releases>, ctx: Ctx, releaseId: string, items: Item[], dryRun: boolean) {
  for (const x of items) {
    try { svc.putVersions(ctx, releaseId, [{ documentId: x.id }], { dryRun }) } catch (e) {
      const s = asSkip(e)
      // putVersions names the item ("documents[0] (post-1): …"); one document per call, so the prefix says nothing.
      if (typeof s.message === 'string') s.message = s.message.replace(/^documents\[0\](?: \([^)]*\))?: /, '')
      Object.assign(x.out, s)
    }
  }
}

// ------------------------------------------------------------------ set a field
/** The top-level field of `type` that setField may write, or the reason it may not. */
export function settableField(type: TypeDef | undefined, name: string): FieldDef | string {
  const f = type?.fields.find((x) => x.name === name)
  if (!f) return 'unknown_field'
  if (!SETTABLE_FIELD_TYPES.has(f.type) || f.readOnly === true) return 'field_not_settable'
  return f
}

function setField(app: App, ctx: Ctx, items: Item[], params: Obj, dryRun: boolean, typeOf: (t: string) => TypeDef | undefined): NonNullable<BulkResult['field']> {
  const name = params.field
  if (typeof name !== 'string' || !/^[A-Za-z_][\w]*$/.test(name)) throw new SepareError(400, 'bad_request', 'setField needs params.field (a top-level field name) and params.value (null clears it)', { hint: '{ "action": "setField", "params": { "field": "category", "value": "news" } }' })
  const replace = replaceParam(params)
  if (!replace && !('value' in params)) throw new SepareError(400, 'bad_request', 'setField needs params.value (null clears the field) or params.replace', { hint: '{ "params": { "field": "featured", "value": true } }' })
  const value = params.value === undefined ? null : params.value
  const locales = ctx.project.settings.i18n.languages.map((l) => l.id)
  const locale = typeof params.locale === 'string' && params.locale ? params.locale : ctx.project.settings.i18n.defaultLanguage
  if (typeof params.locale === 'string' && params.locale && locales.length && !locales.includes(params.locale)) throw new SepareError(422, 'unknown_locale', `Unknown locale "${params.locale}"`, { hint: `Project locales: ${locales.join(', ')}` })
  // A field no selected type can take is a mistake in the request, not a skip.
  const types = [...new Set(items.map((x) => x.type!))]
  const fields = new Map(types.map((t) => [t, settableField(typeOf(t), name)]))
  if (types.length && [...fields.values()].every((f) => typeof f === 'string')) {
    const settable = (typeOf(types[0])?.fields ?? []).filter((f) => typeof settableField(typeOf(types[0]), f.name) !== 'string').map((f) => f.name)
    throw new SepareError(400, 'bad_request', `"${name}" is not a field setField can write on ${types.join(', ')}`, {
      details: { field: name, settable }, hint: `setField writes top-level string, text, number, boolean, date, datetime, url, email, select, reference, user and byline fields${settable.length ? `: ${settable.join(', ')}` : ''}`,
    })
  }
  if (replace && ![...fields.values()].some((f) => typeof f !== 'string' && REPLACEABLE_FIELD_TYPES.has(f.type))) {
    throw new SepareError(400, 'bad_request', `"${name}" holds no people: replace works on user, byline and reference fields`, { details: { field: name }, hint: 'Set the field with params.value instead' })
  }
  if (replace?.with && [...fields.values()].some((f) => typeof f !== 'string' && f.type === 'user') && !app.identity.grantFor(ctx.project.id, replace.with)) {
    throw new SepareError(400, 'bad_request', 'replace.with is not a member of this project', { details: { with: replace.with }, hint: 'Use the user id of a project member (list_members), or null to take the person out' })
  }
  // A byline or a reference: the document that comes in must exist for the caller and be of a type the field takes.
  const docFields = [...fields.values()].filter((f): f is FieldDef => typeof f !== 'string' && (f.type === 'byline' || f.type === 'reference'))
  if (replace?.with && docFields.length) {
    const raw = app.store.load(ctx.ds)
    const d = raw.get(replace.with) ?? raw.get(draftOf(replace.with))
    if (!d || !app.content.canRead(ctx, d) || !docFields.some((f) => (f.to ?? []).some((t) => t.type === d._type))) {
      throw new SepareError(400, 'bad_request', `replace.with is not a document that "${name}" can name`, { details: { with: replace.with }, hint: 'Use the id of an existing document of a type the field takes, or null to take the person out' })
    }
  }
  let shown: FieldDef | undefined
  for (const x of items) {
    const f = fields.get(x.type!)!
    if (typeof f === 'string') {
      Object.assign(x.out, f === 'unknown_field' ? skip('unknown_field', `"${x.type}" has no field "${name}"`) : skip('field_not_settable', `"${name}" of "${x.type}" cannot be set in bulk`, { hint: 'setField writes top-level scalar, select and reference fields that are not read-only' }))
      continue
    }
    shown ??= f
    const path = f.localized && typeOf(x.type!)?.i18n !== 'document' ? `${name}.${locale}` : name
    const current = path.includes('.') ? (isObj(x.doc![name]) ? (x.doc![name] as Obj)[locale] : undefined) : x.doc![name]
    let next: unknown = value
    if (replace) {
      if (!REPLACEABLE_FIELD_TYPES.has(f.type)) { Object.assign(x.out, skip('field_not_settable', `"${name}" of "${x.type}" holds no people`)); continue }
      next = replaceIn(f.type, current, replace) ?? null
      if (isDeepStrictEqual(next, current ?? null)) { Object.assign(x.out, skip('unchanged', `"${name}" does not name the one to replace`)); continue }
    } else if (isDeepStrictEqual(current ?? null, value)) { Object.assign(x.out, skip('unchanged', `"${name}" already has this value`)); continue }
    const patch = next === null ? { unset: [path] } : { set: { [path]: next } }
    const act: Action = { actionType: 'edit', id: x.id, patch } as Action
    try {
      // Drafts may be invalid elsewhere; the value itself must be valid (its path has no error after the change).
      const dry = app.content.actions(ctx, [act], { dryRun: true, strict: false, notReview: true }) // TES-560: setting a field on many documents reviews none
      const v = dry.validation.find((r) => baseOf(String(r.id)) === x.id)
      const errs = (v?.errors ?? []).filter((e) => { const p = String((e as { path?: unknown }).path ?? ''); return p === name || p.startsWith(`${name}.`) || p.startsWith(`${name}[`) })
      if (errs.length) { Object.assign(x.out, skip('validation_failed', `The value is not valid for "${name}": ${String((errs[0] as { message?: unknown }).message ?? '')}`, { details: errs.slice(0, 5) })); continue }
      if (!dryRun) {
        const r = app.content.actions(ctx, [act], { strict: false, notReview: true })
        if (r.transactionId) x.out.transactionId = r.transactionId
      }
    } catch (e) { Object.assign(x.out, asSkip(e)) }
  }
  return { name, path: shown?.localized ? `${name}.${locale}` : name, type: shown?.type ?? 'unknown', value: replace ? null : value, ...(replace ? { replace } : {}) }
}

/** TES-985: `params.replace` { from, with }: ids of people (a user field) or of documents (a byline, a reference). */
export interface Replace { from: string; with: string | null }
function replaceParam(params: Obj): Replace | null {
  const v = params.replace
  if (v === undefined || v === null) return null
  const hint = '{ "params": { "field": "byline", "replace": { "from": "author-jana", "with": "author-peter" } } } (with: null takes the person out)'
  if ('value' in params && params.value !== undefined) throw new SepareError(400, 'bad_request', 'setField takes params.value or params.replace, not both', { hint })
  if (!isObj(v) || typeof v.from !== 'string' || !v.from || !(v.with === null || (typeof v.with === 'string' && v.with))) throw new SepareError(400, 'bad_request', 'params.replace needs from and with (null takes the person out)', { hint })
  const r = { from: baseOf(v.from), with: v.with === null ? null : baseOf(v.with as string) }
  if (r.from === r.with) throw new SepareError(400, 'bad_request', 'replace.from and replace.with are the same', { hint })
  return r
}

/** A field's value with one person in the place of another. A list keeps its order, and each person once (a byline: once per role). */
function replaceIn(type: string, v: unknown, r: Replace): unknown {
  const swap = (x: Obj): Obj | undefined => (baseOf(String(x._ref)) !== r.from ? x : r.with === null ? undefined : { ...x, _ref: r.with })
  if (type === 'user') { const n = replacePerson(v, r.from, r.with); return Array.isArray(n) && !n.length ? undefined : n }
  if (type === 'reference') return isObj(v) && typeof v._ref === 'string' ? swap(v) : v
  if (!Array.isArray(v)) return v
  const key = (ref: unknown, role: unknown) => `${baseOf(String(ref ?? ''))} ${String(role ?? DEFAULT_ROLE)}`
  const credited = new Set(v.filter((c) => isObj(c) && isObj(c.person)).map((c) => key((c as { person: Obj }).person._ref, (c as Obj).role)))
  const out = v.flatMap((c) => {
    if (!isObj(c) || !isObj(c.person) || typeof c.person._ref !== 'string' || baseOf(c.person._ref) !== r.from) return [c]
    const person = swap(c.person)
    return !person || credited.has(key(r.with, c.role)) ? [] : [{ ...c, person }]
  })
  return out.length ? out : undefined
}

// ------------------------------------------------------------------ run a saved AI action
async function savedAction(app: App, ctx: Ctx, items: Item[], params: Obj, dryRun: boolean): Promise<NonNullable<BulkResult['savedAction']>> {
  const ai = aiStatus(app, ctx.access, 'saved_action')
  if (!ai.canUse) throw new SepareError(AI_STATUS[ai.reason ?? ''] ?? 403, ai.reason ?? 'ai_forbidden', ai.message ?? 'AI is not available', ai.hint ? { hint: ai.hint } : {})
  assertAgentEnabled(app, ctx.project.id, 'actions') // TES-551: the whole request, not document by document
  const ins = getVisible(app, ctx, params.actionId)
  const input = typeof params.input === 'string' ? params.input : undefined
  if (publicView(ctx.access, ins).needsInput && !input?.trim()) throw new SepareError(400, 'bad_request', `Saved action "${ins.title}" asks for input`, { hint: 'Pass params.input: the text for {{input}}' })
  const locale = typeof params.locale === 'string' && params.locale ? params.locale : undefined
  let stopped: Partial<BulkOutcome> | null = null
  for (const x of items) {
    if (x.out.status !== 'ok') continue
    if (x.type !== ins.type) { Object.assign(x.out, skip('ai_action_wrong_type', `Saved action "${ins.title}" is for ${ins.type} documents, not ${x.type}`)); continue }
    if (dryRun) continue // the model runs only in the run itself: a dry run spends nothing
    if (stopped) { Object.assign(x.out, stopped); continue }
    try {
      const r = await runAction(app, ctx, { actionId: ins.id, documentId: x.id, locale, input })
      if (r.transactionId) x.out.transactionId = r.transactionId
    } catch (e) {
      const s = asSkip(e)
      Object.assign(x.out, s)
      if (AI_STOP.has(s.code ?? '')) stopped = { ...s, message: `Not run: ${s.message}` }
    }
  }
  return { id: ins.id, title: ins.title, type: ins.type }
}
