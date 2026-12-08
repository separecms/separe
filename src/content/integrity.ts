// TES-514: the data integrity check and its clean-up over a dataset. Detection is src/schema/integrity.ts; this module
// reads the documents a caller may read, pages the answer, and stores cleaned documents through ContentService.cleanUpWrite
// (normalization, validation, history, webhooks, live events, Activity), one transaction per stored version.
//
// Reads: every stored version (drafts and published) through the caller's raw view, so type scopes, private types and
// private documents behave as for a query; a document the caller cannot read answers 404. A caller that does not see
// every document gets no reference checks (a hidden target must not look like a missing one).
// Clean-up: each stored version is patched as it is (a draft stays a draft, a published version stays published), the
// way a content migration does. A published version needs content:publish, and the clean-up must not add an error at a
// path that had none (a version that was already invalid, e.g. after a field became required, is still cleaned; its
// old errors stay); a version that cannot be written is skipped and reported with the reason.
// Routes: src/server/routes/data.ts (/data/integrity/…); MCP: check_data_integrity, clean_up_document_data;
// CLI: `separe api` with these routes. Guide: docs/guides/data-integrity.md.
import type { ContentService, Ctx, Mutation } from './service.ts'
import type { Doc, DatasetView } from '../query/index.ts'
import type { Dataset, Project } from '../store/types.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import type { ValidationContext } from '../schema/validate.ts'
import { checkIntegrity, applyFixes, moveValue, countKinds, severitiesOf, isPathUnder, INTEGRITY_KINDS, CLEANABLE_KINDS, type IntegrityCounts, type IntegrityIssue, type IntegrityKind, type IntegritySeverities } from '../schema/integrity.ts'
import { SepareError, documentNotFound, forbidden } from '../lib/errors.ts'
import { can, assertCan } from '../auth/permissions.ts'
import { assertWritable } from './archive.ts'
import { assertDatasetWritable } from './freeze.ts' // TES-536
import { parsePath } from './paths.ts'
import { documentTitle } from '../schema/title.ts'
import { newKey } from '../lib/ids.ts'
import { isObj, stableStringify, type Obj } from '../lib/json.ts'
import { DOC_ID, baseOf, isDraftId } from '../lib/names.ts'
import { afterCursor, readAfterCursor } from '../lib/cursor.ts' // TES-638

export const INTEGRITY_LIMITS = { page: 50, pageMax: 200, clean: 200, cleanMax: 1000, ids: 100, listed: 200, bodies: 100 } as const

const bad = (message: string, hint: string, details?: Obj) => new SepareError(400, 'bad_request', message, { hint, ...(details ? { details } : {}) })

type Env = { schema: SchemaIndex; view: DatasetView; vctx: ValidationContext; filtered: boolean }

// ------------------------------------------------------------------ scan

/** One stored version that has issues. */
interface Entry { id: string; type: string; counts: IntegrityCounts; issues: number; /** Issues of severity info (weak missing references). */ info: number }
interface Scan { scanned: number; scannedByType: Map<string, number>; entries: Entry[] }

function scanDocs(docs: Iterable<Doc>, env: Env): Scan {
  const out: Scan = { scanned: 0, scannedByType: new Map(), entries: [] }
  for (const d of docs) {
    if (ASSET_TYPES.has(d._type)) continue
    out.scanned++
    out.scannedByType.set(d._type, (out.scannedByType.get(d._type) ?? 0) + 1)
    const r = checkIntegrity(d, env.schema, env.vctx, { references: !env.filtered })
    if (r.issues.length) out.entries.push({ id: d._id, type: d._type, counts: countKinds(r.issues), issues: r.issues.length, info: r.issues.filter((i) => i.severity === 'info').length })
  }
  return out
}

// Whole-dataset scans of callers that see everything, per schema index, dataset generation and locale set.
const scans = new WeakMap<SchemaIndex, Map<string, { gen: number; stamp: string; scan: Scan }>>()
const localeStamp = (p: Project) => `${p.settings.i18n.defaultLanguage}|${p.settings.i18n.languages.map((l) => l.id).join(',')}`

function scanDataset(svc: ContentService, project: Project, ds: Dataset, env: Env): Scan {
  if (env.filtered) return scanDocs(env.view.all(), env)
  let per = scans.get(env.schema)
  if (!per) scans.set(env.schema, (per = new Map()))
  const gen = svc.store.generation(ds), stamp = localeStamp(project)
  const hit = per.get(ds.id)
  if (hit && hit.gen === gen && hit.stamp === stamp) return hit.scan
  const scan = scanDocs(env.view.all(), env)
  per.set(ds.id, { gen, stamp, scan })
  return scan
}

// ------------------------------------------------------------------ options

function kindsOf(raw: unknown, allowed: readonly IntegrityKind[] = INTEGRITY_KINDS, what = 'kinds'): Set<IntegrityKind> | null {
  if (raw === undefined || raw === null || raw === '') return null
  const list = (Array.isArray(raw) ? raw : String(raw).split(',')).map((k) => String(k).trim()).filter(Boolean)
  const unknown = list.filter((k) => !(allowed as readonly string[]).includes(k))
  if (unknown.length) throw bad(`Unknown ${what}: ${unknown.join(', ')}`, `Use: ${allowed.join(', ')}`, { [what]: list })
  return list.length ? new Set(list as IntegrityKind[]) : null
}

function intOf(raw: unknown, name: string, def: number, max: number): number {
  if (raw === undefined || raw === null || raw === '') return def
  const n = typeof raw === 'number' ? raw : /^\d+$/.test(String(raw).trim()) ? Number(raw) : NaN
  if (!Number.isInteger(n) || n < 1) throw bad(`${name} must be a whole number of at least 1`, `Pass ${name} from 1 to ${max} (default ${def})`, { [name]: raw })
  return Math.min(n, max)
}

const flag = (v: unknown) => v === true || v === 'true' || v === '1'


/** Entries in a stable order: by document, the draft before the published version. */
const byDocument = (a: { id: string }, b: { id: string }) => {
  const x = baseOf(a.id), y = baseOf(b.id)
  return x < y ? -1 : x > y ? 1 : isDraftId(a.id) === isDraftId(b.id) ? 0 : isDraftId(a.id) ? -1 : 1
}
const sortKey = (id: string) => `${baseOf(id)}\u0000${isDraftId(id) ? '0' : '1'}`

function typeFilter(svc: ContentService, ctx: Ctx, raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw !== 'string' || raw.length > 128) throw bad('type must be a document type name', 'Pass one type name, e.g. type=post')
  // A type outside the caller's read scope does not exist for it (no oracle for type names).
  if (!svc.canReadType(ctx, raw)) throw new SepareError(404, 'not_found', `Type "${raw}" not found`, { hint: 'Check the name (GET /v1/projects/<project>/schema or MCP get_schema lists the types this credential may read)' })
  return raw
}

// ------------------------------------------------------------------ check: a dataset or a type

export interface IntegrityDocument {
  /** The stored version: `drafts.<id>` or `<id>`. */
  id: string
  documentId: string
  version: 'draft' | 'published'
  type: string
  title: string
  updatedAt: string | null
  rev: string | null
  total: number
  counts: IntegrityCounts
  truncated?: boolean
  issues?: IntegrityIssue[]
}

export interface IntegrityTypeSummary { type: string; title: string; known: boolean; scanned: number; affected: number; issues: number; kinds: IntegrityCounts }

export interface IntegrityReport {
  dataset: string
  schemaVersion: number
  type: string | null
  /** Stored versions (drafts and published) checked. */
  scanned: number
  /** Stored versions with at least one issue. */
  affected: number
  issues: number
  kinds: IntegrityCounts
  /** Issues per severity: error, warning, info (weak references to missing documents). */
  severities: IntegritySeverities
  types: IntegrityTypeSummary[]
  /** false: this caller does not see every document, so references were not checked. */
  referencesChecked: boolean
  documents: IntegrityDocument[]
  next: string | null
}

export interface IntegrityScanOptions { type?: unknown; kinds?: unknown; limit?: unknown; cursor?: unknown; details?: unknown; values?: unknown }

function describe(doc: Doc, env: Env, locale: string, opts: { details: boolean; values: boolean; kinds: Set<IntegrityKind> | null }): IntegrityDocument {
  const r = checkIntegrity(doc, env.schema, env.vctx, { references: !env.filtered, values: opts.values })
  const issues = opts.kinds ? r.issues.filter((i) => opts.kinds!.has(i.kind)) : r.issues
  return { id: doc._id, documentId: baseOf(doc._id), version: isDraftId(doc._id) ? 'draft' : 'published', type: doc._type,
    title: documentTitle(env.schema.get(doc._type), doc, locale) || baseOf(doc._id), updatedAt: typeof doc._updatedAt === 'string' ? doc._updatedAt : null, rev: typeof doc._rev === 'string' ? doc._rev : null,
    total: issues.length, counts: countKinds(issues), ...(r.truncated ? { truncated: true } : {}), ...(opts.details ? { issues } : {}) }
}

const filterCounts = (c: IntegrityCounts, kinds: Set<IntegrityKind> | null): IntegrityCounts => {
  if (!kinds) return c
  const out: IntegrityCounts = {}
  for (const k of kinds) if (c[k]) out[k] = c[k]
  return out
}
const total = (c: IntegrityCounts) => Object.values(c).reduce((n, x) => n + (x ?? 0), 0)
const addCounts = (into: IntegrityCounts, c: IntegrityCounts) => { for (const [k, n] of Object.entries(c)) into[k as IntegrityKind] = (into[k as IntegrityKind] ?? 0) + (n ?? 0) }

/**
 * The integrity report of a dataset (or of one document type) for this caller: totals, counts per type and kind, and
 * one page of the affected stored versions with their issues.
 */
export function scanIntegrity(svc: ContentService, ctx: Ctx, options: IntegrityScanOptions = {}): IntegrityReport {
  const env = svc.integrityEnv(ctx)
  const type = typeFilter(svc, ctx, options.type)
  const kinds = kindsOf(options.kinds)
  const limit = intOf(options.limit, 'limit', INTEGRITY_LIMITS.page, INTEGRITY_LIMITS.pageMax)
  const after = readAfterCursor(options.cursor)
  const scan = scanDataset(svc, ctx.project, ctx.ds, env)
  const types = new Map<string, IntegrityTypeSummary>()
  const slot = (t: string) => {
    let s = types.get(t)
    if (!s) { const def = env.schema.get(t); types.set(t, (s = { type: t, title: def?.title ?? t, known: def?.type === 'document', scanned: scan.scannedByType.get(t) ?? 0, affected: 0, issues: 0, kinds: {} })) }
    return s
  }
  const affected: Entry[] = []
  let info = 0
  for (const e of scan.entries) {
    if (type && e.type !== type) continue
    const counts = filterCounts(e.counts, kinds)
    const n = total(counts)
    if (!n) continue
    if (counts.missing_reference) info += e.info
    const s = slot(e.type)
    s.affected++; s.issues += n; addCounts(s.kinds, counts)
    affected.push(e)
  }
  affected.sort(byDocument)
  const sum: IntegrityCounts = {}
  let issues = 0
  for (const s of types.values()) { addCounts(sum, s.kinds); issues += s.issues }
  const start = after === null ? 0 : affected.findIndex((e) => sortKey(e.id) > after)
  const page = start < 0 ? [] : affected.slice(start, start + limit)
  const locale = ctx.project.settings.i18n.defaultLanguage
  const details = options.details === undefined ? true : flag(options.details)
  const documents: IntegrityDocument[] = []
  for (const e of page) {
    const d = env.view.byId(e.id)
    if (d) documents.push(describe(d, env, locale, { details, values: flag(options.values), kinds }))
  }
  const more = start >= 0 && start + limit < affected.length
  return { dataset: ctx.ds.name, schemaVersion: env.schema.version, type, scanned: type ? scan.scannedByType.get(type) ?? 0 : scan.scanned, affected: affected.length, issues, kinds: sum, severities: severitiesOf(sum, info),
    types: [...types.values()].sort((a, b) => b.issues - a.issues || a.type.localeCompare(b.type)), referencesChecked: !env.filtered, documents,
    next: more && page.length ? afterCursor(sortKey(page[page.length - 1].id)) : null }
}

// ------------------------------------------------------------------ check: one document, or documents as given

export interface DocumentIntegrity {
  id: string
  type: string
  schemaVersion: number
  /** No stored version has an issue. */
  clean: boolean
  referencesChecked: boolean
  versions: IntegrityDocument[]
}

/** Both stored versions of a document, or 404 when one of them is outside the caller's read scope (like documentInfo). */
function versionsOf(svc: ContentService, ctx: Ctx, env: Env, id: string): Doc[] {
  if (typeof id !== 'string' || !DOC_ID.test(id)) throw new SepareError(400, 'invalid_id', `Invalid document id ${JSON.stringify(id)}`, { hint: 'Ids: letters, digits, "_" and "-", optional "drafts." prefix' })
  const base = baseOf(id)
  const raw = svc.store.load(ctx.ds)
  const stored = [raw.get(`drafts.${base}`), raw.get(base)].filter((d): d is Doc => !!d)
  if (!stored.length || stored.some((d) => !env.view.byId(d._id) || !svc.canRead(ctx, d))) throw documentNotFound(base)
  return stored
}

export function checkDocument(svc: ContentService, ctx: Ctx, id: string, options: { values?: unknown; kinds?: unknown } = {}): DocumentIntegrity {
  const env = svc.integrityEnv(ctx)
  const kinds = kindsOf(options.kinds)
  const stored = versionsOf(svc, ctx, env, id)
  const locale = ctx.project.settings.i18n.defaultLanguage
  const versions = stored.map((d) => describe(d, env, locale, { details: true, values: options.values === undefined ? true : flag(options.values), kinds }))
  return { id: baseOf(id), type: stored[0]._type, schemaVersion: env.schema.version, clean: versions.every((v) => !v.total), referencesChecked: !env.filtered, versions }
}

export interface CheckedBody {
  id: string
  type: string
  issues: IntegrityIssue[]
  counts: IntegrityCounts
  truncated?: boolean
  /** With `moveTargets`: per unknown field (keyed path), the empty top-level fields of the type that accept its value. */
  moveTargets?: Record<string, string[]>
}

/**
 * The issues of documents as given (not as stored): the Studio editor checks the document it is editing, an agent a
 * document before it writes it. Nothing is normalized: the answer describes the JSON it was sent. A document of a type
 * outside the caller's read scope is not checked (422 type_not_readable), like validation.
 */
export function checkBodies(svc: ContentService, ctx: Ctx, docs: unknown, options: { moveTargets?: unknown; values?: unknown } = {}): { schemaVersion: number; referencesChecked: boolean; results: CheckedBody[] } {
  if (!Array.isArray(docs) || !docs.length || docs.some((d) => !isObj(d))) throw bad('documents must be a non-empty array of documents', '{ "documents": [{ "_id": "post-1", "_type": "post", "title": "Hello" }] }')
  if (docs.length > INTEGRITY_LIMITS.bodies) throw new SepareError(413, 'too_large', `At most ${INTEGRITY_LIMITS.bodies} documents per check`, { hint: 'Check stored documents with GET …/data/integrity/<dataset> instead: it pages through the whole dataset' })
  const env = svc.integrityEnv(ctx)
  const results = (docs as Obj[]).map((d): CheckedBody => {
    const type = typeof d._type === 'string' ? d._type : ''
    if (!type) throw bad('Every document needs _type', '{ "documents": [{ "_type": "post", … }] }')
    if (!svc.canReadType(ctx, type)) {
      throw new SepareError(422, 'type_not_readable', `Documents of type "${type}" are outside your read scope and are not checked`, { hint: 'Check only types your role or token can read (get_schema lists them)' })
    }
    const r = checkIntegrity(d, env.schema, env.vctx, { references: !env.filtered, values: options.values === undefined ? true : flag(options.values) })
    const out: CheckedBody = { id: typeof d._id === 'string' ? d._id : '', type, issues: r.issues, counts: countKinds(r.issues), ...(r.truncated ? { truncated: true } : {}) }
    if (flag(options.moveTargets)) out.moveTargets = moveTargets(d, r.issues, env)
    return out
  })
  return { schemaVersion: env.schema.version, referencesChecked: !env.filtered, results }
}

const MAX_TARGET_FIELDS = 80
const MAX_TARGET_ISSUES = 20
const emptyValue = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length)

/** Does `doc` accept the value at `to` (no issue at the path or below it)? */
function accepts(doc: Obj, to: string, env: Env): boolean {
  const r = checkIntegrity(doc, env.schema, env.vctx, { references: false })
  return !r.issues.some((i) => i.severity !== 'info' && (i.path === to || i.keyedPath === to || isPathUnder(i.path, to) || isPathUnder(i.keyedPath, to)))
}

function moveTargets(doc: Obj, issues: IntegrityIssue[], env: Env): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  const type = env.schema.get(String(doc._type))
  if (!type) return out
  const candidates = type.fields.filter((f) => f.readOnly !== true && f.hidden !== true && !f.deprecated && f.type !== 'inverse' && f.type !== 'rollup' && f.type !== 'formula' && emptyValue(doc[f.name])).slice(0, MAX_TARGET_FIELDS)
  for (const i of issues.filter((x) => x.code === 'unknown_field').slice(0, MAX_TARGET_ISSUES)) {
    const list: string[] = []
    for (const f of candidates) {
      const moved = moveValue(doc, i.keyedPath, f.name)
      if (moved && accepts(moved, f.name, env)) list.push(f.name)
    }
    out[i.keyedPath] = list
  }
  return out
}

// ------------------------------------------------------------------ clean-up

export interface CleanUpOptions {
  /** Documents to clean (base ids; both stored versions). */
  ids?: unknown
  /** Or every affected document of a type. */
  type?: unknown
  /** The kinds to resolve (required unless `paths` or `move` name single values). */
  kinds?: unknown
  /** One document only: the keyed paths of the issues to resolve. */
  paths?: unknown
  /** One document only: move stray values to fields, `[{ "from": "<keyed path>", "to": "<field path>" }]`. */
  move?: unknown
  /** all (default), drafts or published. */
  versions?: unknown
  dryRun?: unknown
  limit?: unknown
  /** The `next` of the previous answer (clean-ups by type). */
  cursor?: unknown
}

export interface CleanedVersion {
  id: string
  documentId: string
  version: 'draft' | 'published'
  type: string
  status: 'cleaned' | 'would_clean' | 'skipped'
  fixed: { kind: IntegrityKind; path: string; keyedPath: string; fix: string }[]
  moved?: { from: string; to: string }[]
  transactionId?: string
  /** skipped: why this version was not written. */
  reason?: { code: string; message: string; hint?: string }
}

export interface CleanUpReport {
  dryRun: boolean
  dataset: string
  type: string | null
  kinds: IntegrityKind[]
  versions: 'all' | 'drafts' | 'published'
  /** Stored versions written (dry run: that would be). */
  cleaned: number
  skipped: number
  /** Issues resolved (dry run: that would be). */
  fixes: number
  fixesByKind: IntegrityCounts
  /** Affected stored versions after this batch (clean-ups by type): call again with `cursor: next`. */
  remaining: number
  next: string | null
  documents: CleanedVersion[]
  /** true: `documents` lists the first 200 only. */
  documentsTruncated?: boolean
}

function stringList(raw: unknown, name: string, max: number): string[] | null {
  if (raw === undefined || raw === null) return null
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',').map((s) => s.trim()).filter(Boolean) : null
  if (!list || !list.length || list.some((x) => typeof x !== 'string' || !x)) throw bad(`${name} must be a non-empty array of strings`, `e.g. "${name}": ["…"]`)
  if (list.length > max) throw new SepareError(413, 'too_large', `At most ${max} ${name} per request, got ${list.length}`, { hint: `Split the list into requests of ${max}` })
  return list as string[]
}

function movesOf(raw: unknown): { from: string; to: string }[] | null {
  if (raw === undefined || raw === null) return null
  if (!Array.isArray(raw) || !raw.length || raw.length > 50 || raw.some((m) => !isObj(m) || typeof m.from !== 'string' || typeof m.to !== 'string' || !m.from || !m.to)) {
    throw bad('move must be an array of { from, to } (at most 50)', '"move": [{ "from": "subtitle", "to": "tagline" }]: from is the keyed path of an unknown field, to a field path of the type')
  }
  for (const m of raw as { from: string; to: string }[]) { parsePath(m.from); parsePath(m.to) }
  return (raw as { from: string; to: string }[]).map((m) => ({ from: m.from, to: m.to }))
}

/** The patch that turns `before` into `after`: top-level set and unset, guarded by the revision that was read. */
function patchFor(before: Doc, after: Obj): Mutation | null {
  const set: Obj = {}
  const unset: string[] = []
  for (const k of Object.keys(after)) if (!k.startsWith('_') && stableStringify(after[k]) !== stableStringify((before as Obj)[k])) set[k] = after[k]
  for (const k of Object.keys(before)) if (!k.startsWith('_') && !(k in after)) unset.push(k)
  if (!Object.keys(set).length && !unset.length) return null
  return { patch: { id: before._id, ...(typeof before._rev === 'string' ? { ifRevisionID: before._rev } : {}), ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) } }
}

const reasonOf = (e: SepareError) => ({ code: e.code, message: e.message, ...(e.hint ? { hint: e.hint } : {}) })

/**
 * Resolve integrity issues of stored documents. Either `ids` (those documents) or `type` (every affected document of
 * the type, in batches of `limit`); `kinds` names what to resolve. With one id, `paths` picks single issues and `move`
 * moves stray values to fields of the type. `dryRun` reports what would change and writes nothing.
 */
export function cleanUp(svc: ContentService, ctx: Ctx, options: CleanUpOptions): CleanUpReport {
  assertCan(ctx.access, 'content:write', ctx.ds.name)
  assertWritable(svc.admin, ctx.project.id)
  assertDatasetWritable(svc.admin, ctx.project.id, ctx.ds.name) // TES-536
  const dryRun = flag(options.dryRun)
  const env = svc.integrityEnv(ctx)
  const ids = stringList(options.ids, 'ids', INTEGRITY_LIMITS.ids)
  const type = typeFilter(svc, ctx, options.type)
  if (!ids === !type) throw bad('Pass either ids (documents) or type (every affected document of a type)', '{ "ids": ["post-1"], "kinds": ["unknown_field"], "dryRun": true } or { "type": "post", "kinds": ["unknown_field"], "dryRun": true }')
  const paths = stringList(options.paths, 'paths', 200)
  const moves = movesOf(options.move)
  if ((paths || moves) && ids?.length !== 1) throw bad('paths and move apply to one document: pass exactly one id', '{ "ids": ["post-1"], "paths": ["subtitle"] }')
  const kinds = kindsOf(options.kinds, CLEANABLE_KINDS, 'kinds')
  if (!kinds && !paths && !moves) throw bad('kinds is required: name what to clean up', `"kinds": one or more of ${CLEANABLE_KINDS.join(', ')}; check first (GET …/data/integrity/<dataset>) and run with dryRun: true`)
  if (kinds?.has('missing_reference') && env.filtered) {
    throw new SepareError(403, 'forbidden', 'Cleaning up missing references needs a credential that reads every document type', { details: { required: 'content:read without a type or private-type limit' },
      hint: 'This credential does not see every document, so a reference to a hidden document cannot be told from a missing one. Use a credential without a type scope' })
  }
  const versions = options.versions === undefined || options.versions === null || options.versions === '' ? 'all' : options.versions
  if (versions !== 'all' && versions !== 'drafts' && versions !== 'published') throw bad('versions must be all, drafts or published', 'all (default): each stored version is cleaned as it is; drafts or published narrows it', { versions })
  const limit = intOf(options.limit, 'limit', INTEGRITY_LIMITS.clean, INTEGRITY_LIMITS.cleanMax)
  const wanted = (d: Doc) => versions === 'all' || (versions === 'drafts') === isDraftId(d._id)

  // The stored versions to look at, in a stable order.
  let candidates: Doc[]
  let remaining = 0
  let next: string | null = null
  if (ids) candidates = ids.flatMap((id) => versionsOf(svc, ctx, env, id)).filter(wanted)
  else {
    const after = readAfterCursor(options.cursor)
    const scan = scanDataset(svc, ctx.project, ctx.ds, env)
    const selected = (c: IntegrityCounts) => !kinds || [...kinds].some((k) => c[k])
    const affected = scan.entries.filter((e) => e.type === type && selected(e.counts) && (versions === 'all' || (versions === 'drafts') === isDraftId(e.id))).sort(byDocument)
    const start = after === null ? 0 : affected.findIndex((e) => sortKey(e.id) > after)
    const page = start < 0 ? [] : affected.slice(start, start + limit)
    remaining = start < 0 ? 0 : affected.length - start - page.length
    if (remaining > 0 && page.length) next = afterCursor(sortKey(page[page.length - 1].id))
    candidates = page.map((e) => env.view.byId(e.id)).filter((d): d is Doc => !!d)
  }

  const publish = can(ctx.access, 'content:publish', ctx.ds.name)
  const report: CleanUpReport = { dryRun, dataset: ctx.ds.name, type, kinds: kinds ? [...kinds] : [], versions, cleaned: 0, skipped: 0, fixes: 0, fixesByKind: {}, remaining, next, documents: [] }
  const list = (v: CleanedVersion) => { if (report.documents.length < INTEGRITY_LIMITS.listed) report.documents.push(v); else report.documentsTruncated = true }
  const pathSet = paths ? new Set(paths) : null
  for (const doc of candidates) {
    const found = checkIntegrity(doc, env.schema, env.vctx, { references: !env.filtered })
    const picked = found.issues.filter((i) => i.fix && (kinds?.has(i.kind) || pathSet?.has(i.keyedPath) || pathSet?.has(i.path)))
    const head = { id: doc._id, documentId: baseOf(doc._id), version: isDraftId(doc._id) ? 'draft' as const : 'published' as const, type: doc._type }
    let working: Obj = doc
    const moved: { from: string; to: string }[] = []
    let refused: SepareError | null = null
    for (const m of moves ?? []) {
      const source = found.issues.find((i) => i.code === 'unknown_field' && (i.keyedPath === m.from || i.path === m.from))
      if (!source) continue // this version does not hold the stray value (already moved, or only the other version has it)
      const after = moveValue(working, source.keyedPath, m.to)
      if (!after || !accepts(after, m.to, env)) {
        refused = new SepareError(422, 'integrity_move_refused', `The value at ${m.from} does not fit ${m.to}`, { details: { from: m.from, to: m.to },
          hint: 'Move it to a field of a matching type (the check lists them as moveTargets), or remove it (paths)' })
        break
      }
      working = after
      moved.push(m)
    }
    const fixable = picked.filter((i) => !moved.some((m) => m.from === i.keyedPath || m.from === i.path))
    const { doc: cleaned, applied } = applyFixes(working, fixable, newKey)
    if (!refused && !applied.length && !moved.length) continue // nothing to do for this version: idempotent
    const fixed = applied.map((i) => ({ kind: i.kind, path: i.path, keyedPath: i.keyedPath, fix: i.fix as string }))
    const skip = (reason: CleanedVersion['reason']) => { report.skipped++; list({ ...head, status: 'skipped', fixed, ...(moved.length ? { moved } : {}), reason }) }
    if (refused) { skip(reasonOf(refused)); continue }
    if (!isDraftId(doc._id) && !publish) { skip(reasonOf(forbidden('content:publish'))); continue }
    const patch = patchFor(doc, cleaned)
    if (!patch) continue
    try {
      const r = svc.cleanUpWrite(ctx, doc._id, patch, { dryRun })
      report.cleaned++
      report.fixes += applied.length + moved.length
      countKinds(applied, report.fixesByKind)
      if (moved.length) report.fixesByKind.unknown_field = (report.fixesByKind.unknown_field ?? 0) + moved.length
      list({ ...head, status: dryRun ? 'would_clean' : 'cleaned', fixed, ...(moved.length ? { moved } : {}), ...(dryRun ? {} : { transactionId: r.transactionId }) })
    } catch (e) {
      if (!(e instanceof SepareError) || e.status >= 500 || e.status === 423) throw e
      skip(e.code === 'validation_failed' ? { code: e.code, message: `${e.message}: the clean-up would add an error to the ${head.version} version`,
        hint: head.version === 'published' ? 'The clean-up would add an error to the published version. Clean the draft, fix what validation reports there and publish it' : 'Fix what validation reports, then run the clean-up again' } : reasonOf(e))
    }
  }
  return report
}

// ------------------------------------------------------------------ project-wide: the schema save review, Health and doctor

export interface IntegrityImpact {
  /** Stored versions (drafts and published, all datasets) of the affected types with at least one issue under the new schema. */
  documents: number
  issues: number
  kinds: IntegrityCounts
  types: Record<string, { documents: number; issues: number; kinds: IntegrityCounts }>
  /** What the change adds to what the current schema already reports. */
  added: { documents: number; issues: number }
  addedKinds: IntegrityCounts
  /** Present when the change adds issues: what to do next. */
  hint?: string
}

export function integrityImpact(svc: ContentService, projectId: string, next: SchemaIndex, types: Set<string>): IntegrityImpact {
  const out: IntegrityImpact = { documents: 0, issues: 0, kinds: {}, types: {}, added: { documents: 0, issues: 0 }, addedKinds: {} }
  const project = svc.admin.project(projectId)
  if (!project || !types.size) return out
  const before: IntegrityCounts = {}
  let beforeDocs = 0
  for (const ds of svc.admin.datasets(projectId)) {
    const cur = svc.integrityEnvOf(project, ds)
    const env = svc.integrityEnvOf(project, ds, next)
    for (const e of scanDataset(svc, project, ds, cur).entries) if (types.has(e.type)) { beforeDocs++; addCounts(before, e.counts) }
    for (const t of types) {
      for (const d of env.view.byType(t)) {
        if (ASSET_TYPES.has(d._type)) continue
        const r = checkIntegrity(d, next, env.vctx)
        if (!r.issues.length) continue
        const c = countKinds(r.issues)
        const s = (out.types[t] ??= { documents: 0, issues: 0, kinds: {} })
        s.documents++; s.issues += r.issues.length; addCounts(s.kinds, c)
        out.documents++; out.issues += r.issues.length; addCounts(out.kinds, c)
      }
    }
  }
  for (const k of INTEGRITY_KINDS) { const n = (out.kinds[k] ?? 0) - (before[k] ?? 0); if (n > 0) out.addedKinds[k] = n }
  out.added = { documents: Math.max(0, out.documents - beforeDocs), issues: total(out.addedKinds) }
  if (out.added.issues > 0) out.hint = 'Nothing is removed by a schema change. List the documents with check_data_integrity (GET /p/<project>/v1/data/integrity/<dataset>?type=<type>; Studio: Schema › the type › Data check), then keep the data, move it (rename_field) or clean it up (clean_up_document_data, dry run first)'
  return out
}

export interface IntegritySummary { dataset: string; scanned: number; affected: number; issues: number; kinds: IntegrityCounts; severities: IntegritySeverities; types: { type: string; affected: number; issues: number; kinds: IntegrityCounts }[] }

/** Totals per dataset of a project as the system sees them (Server admin › Health, `separe doctor`, get_project_context). */
export function integritySummary(svc: ContentService, project: Project): IntegritySummary[] {
  return svc.admin.datasets(project.id).map((ds) => {
    const scan = scanDataset(svc, project, ds, svc.integrityEnvOf(project, ds))
    const kinds: IntegrityCounts = {}
    const types = new Map<string, { type: string; affected: number; issues: number; kinds: IntegrityCounts }>()
    let issues = 0, info = 0
    for (const e of scan.entries) {
      addCounts(kinds, e.counts); issues += e.issues; info += e.info
      const t = types.get(e.type) ?? { type: e.type, affected: 0, issues: 0, kinds: {} }
      t.affected++; t.issues += e.issues; addCounts(t.kinds, e.counts)
      types.set(e.type, t)
    }
    return { dataset: ds.name, scanned: scan.scanned, affected: scan.entries.length, issues, kinds, severities: severitiesOf(kinds, info), types: [...types.values()].sort((a, b) => b.issues - a.issues) }
  })
}
