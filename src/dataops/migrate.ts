// Content migrations as code (defineMigration from separe/migrate) and the field-rename helper.
//
// The runner reads matching documents (drafts included), applies the document visitor, then node visitors, and turns
// each changed document into a `patch` mutation (top-level set/unset, guarded with ifRevisionID). Mutations go through
// the normal ContentService pipeline (normalization, validation, history, webhooks). A safety snapshot is taken first.
// The same runner works locally (CLI against the data dir) and remotely (CLI against a server URL + token: the adapter
// over the CLI's remote client is remoteAdapter() in src/cli/dataops.ts).
import { assertSchemaWrite } from '../schema/owner.ts' // 0.17
import { assertDatasetWritable, withFreeze } from '../content/freeze.ts' // TES-536
import { assertTypesUnlocked } from '../content/type-lock.ts' // TES-684
import type { DatasetFreeze } from '../store/types.ts'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import type { App } from '../server/context.ts'
import type { Doc } from '../query/index.ts'
import type { Mutation, WriteResult } from '../content/service.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import type { FieldDef, SchemaDefinition, TypeDef } from '../schema/types.ts'
import { parsePath } from '../content/paths.ts'
import { SepareError } from '../lib/errors.ts'
import { stableStringify, isObj, clone, type Obj } from '../lib/json.ts'
import { systemCtx } from './core.ts'
import { dataops } from './service.ts'
import { FIELD_NAME } from '../lib/names.ts'
import { includeEntries } from '../taxonomy/expand.ts' // TES-480
import { profiles } from '../profiles/service.ts' // TES-483

type Seg = string | number | { _key: string }
type Op = { type: 'set' | 'unset' | 'setIfMissing' | 'inc' | 'dec' | 'insert'; value?: unknown; amount?: number; items?: unknown[]; position?: string; referenceItem?: number | { _key: string } }
type At = { type: 'at'; path: string | Seg[]; ops: Op[] }
type Mut = { type: 'create' | 'createIfNotExists' | 'createOrReplace' | 'delete' | 'patch'; document?: Obj; id?: string; patches?: (At | Op)[]; ifRevisionID?: string }

export interface MigrationDef {
  title: string
  description?: string
  documentTypes?: string[]
  filter?: string
  migrate: Record<string, ((...a: any[]) => unknown) | undefined>
}

export interface MigrationAdapter {
  projectId: string
  fetch(dataset: string, query: string, params?: Obj): Promise<unknown>
  mutate(dataset: string, mutations: Mutation[], opts: { dryRun: boolean }): Promise<WriteResult>
  snapshot(datasets: string[], label: string): Promise<string | undefined>
  /** TES-536: run the writes of a migration with the dataset frozen for everyone else (in-process runs). */
  exclusive?<T>(dataset: string, label: string, fn: () => Promise<T>): Promise<T>
}

export interface MigrationSummary {
  title: string
  dataset: string
  dryRun: boolean
  scanned: number
  changed: number
  mutations: number
  transactions: number
  created: number
  deleted: number
  snapshot?: string
  sample: { id: string; set: string[]; unset: string[] }[]
  errors: { id?: string; message: string }[]
}

const SYSTEM = new Set(['_id', '_type', '_rev', '_createdAt', '_updatedAt'])
const OP_TYPES = new Set(['set', 'unset', 'setIfMissing', 'inc', 'dec', 'insert'])
const MUT_TYPES = new Set(['create', 'createIfNotExists', 'createOrReplace', 'delete', 'patch'])

export async function loadMigration(file: string): Promise<MigrationDef> {
  const mod = await import(pathToFileURL(resolve(file)).href)
  const def = (mod.default ?? mod.migration ?? mod) as MigrationDef
  if (!def || typeof def !== 'object' || typeof def.title !== 'string' || !def.migrate) {
    throw new SepareError(400, 'invalid_migration', `${file} must default-export defineMigration({ title, migrate })`)
  }
  if (typeof def.migrate === 'function') def.migrate = { document: def.migrate as never }
  return def
}

// ------------------------------------------------------------------ path operations

function toSegs(path: string | Seg[]): Seg[] {
  if (Array.isArray(path)) return path
  if (path === '') return []
  return parsePath(path).map((s) => (s.kind === 'field' ? s.name : s.kind === 'index' ? s.index : { _key: s.key }))
}
const segIndex = (arr: unknown[], s: Seg): number => (typeof s === 'number' ? (s < 0 ? arr.length + s : s) : isObj(s) ? arr.findIndex((x) => isObj(x) && x._key === s._key) : -1)

/** Applies one operation at `segs` inside holder.root. Missing intermediate objects are created for set ops. */
function applyOp(holder: { root: unknown }, segs: Seg[], op: Op) {
  if (!OP_TYPES.has(op.type)) throw new SepareError(400, 'invalid_migration', `Unknown operation ${JSON.stringify(op.type)}`)
  if (segs.length === 0) {
    if (op.type === 'set') holder.root = clone(op.value)
    else if (op.type === 'unset') holder.root = undefined
    else if (op.type === 'setIfMissing') { if (holder.root === undefined) holder.root = clone(op.value) }
    else if (op.type === 'inc' || op.type === 'dec') holder.root = (typeof holder.root === 'number' ? holder.root : 0) + (op.type === 'inc' ? 1 : -1) * (op.amount ?? 1)
    else if (op.type === 'insert') {
      if (!Array.isArray(holder.root)) throw new SepareError(400, 'invalid_migration', 'insert needs an array')
      const arr = holder.root
      const i = segIndex(arr, op.referenceItem ?? -1)
      if (i < 0) throw new SepareError(400, 'invalid_migration', `insert: reference item ${JSON.stringify(op.referenceItem)} not found`)
      const items = clone(op.items ?? [])
      if (op.position === 'before') arr.splice(i, 0, ...items)
      else if (op.position === 'after') arr.splice(i + 1, 0, ...items)
      else arr.splice(i, 1, ...items)
    }
    return
  }
  const create = op.type !== 'unset'
  let parent: unknown = holder.root
  if (parent === undefined && create) parent = holder.root = typeof segs[0] === 'string' ? {} : []
  for (let i = 0; i < segs.length - 1; i++) {
    const s = segs[i]
    if (typeof s === 'string') {
      if (!isObj(parent)) { if (!create) return; throw new SepareError(400, 'invalid_migration', `Path segment ${s} is not inside an object`) }
      if (parent[s] === undefined) { if (!create) return; parent[s] = typeof segs[i + 1] === 'string' ? {} : [] }
      parent = parent[s]
    } else {
      if (!Array.isArray(parent)) { if (!create) return; throw new SepareError(400, 'invalid_migration', 'Index segment used on a non-array') }
      const idx = segIndex(parent, s)
      if (idx < 0 || idx >= parent.length) { if (!create) return; throw new SepareError(400, 'invalid_migration', `Array item ${JSON.stringify(s)} not found`) }
      parent = parent[idx]
    }
  }
  const last = segs[segs.length - 1]
  const sub = { root: typeof last === 'string' ? (isObj(parent) ? parent[last] : undefined) : Array.isArray(parent) ? parent[segIndex(parent, last)] : undefined }
  applyOp(sub, [], op)
  if (typeof last === 'string') {
    if (!isObj(parent)) return
    if (sub.root === undefined) delete parent[last]
    else parent[last] = sub.root
  } else if (Array.isArray(parent)) {
    const idx = segIndex(parent, last)
    if (idx < 0 || idx >= parent.length) return
    if (sub.root === undefined) parent.splice(idx, 1)
    else parent[idx] = sub.root
  }
}

/** A visitor result: op(s), at-patch(es) (relative to `base`), or a plain replacement value. */
function applyResult(holder: { root: unknown }, base: Seg[], r: unknown) {
  const items = Array.isArray(r) && r.every((x) => isObj(x) && (x.type === 'at' || OP_TYPES.has(String(x.type)))) ? r : [r]
  for (const it of items) {
    if (isObj(it) && it.type === 'at') { for (const op of (it as At).ops) applyOp(holder, [...base, ...toSegs((it as At).path)], op) }
    else if (isObj(it) && OP_TYPES.has(String(it.type)) && Object.keys(it).every((k) => ['type', 'value', 'amount', 'items', 'position', 'referenceItem'].includes(k))) applyOp(holder, base, it as Op)
    else applyOp(holder, base, { type: 'set', value: it })
  }
}

const kindOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'object' ? 'object' : typeof v)

/** Visits every node below a document (system fields excluded; primitive visitors skip "_"-prefixed keys). */
function visitNodes(doc: Obj, visitors: MigrationDef['migrate'], ctx: unknown): Obj {
  const holder = { root: doc as unknown }
  const walk = (value: unknown, path: Seg[], key: string | number | null) => {
    const kind = kindOf(value)
    const primitive = kind !== 'object' && kind !== 'array'
    const fn = visitors[kind] ?? visitors.node
    if (fn && !(primitive && typeof key === 'string' && key.startsWith('_'))) {
      const r = fn(value, path, ctx)
      if (r !== undefined) { applyResult(holder, path, r); return }
    }
    if (Array.isArray(value)) {
      // Visit by _key when present so removals/insertions do not shift later paths.
      const snapshot = [...value]
      for (let i = snapshot.length - 1; i >= 0; i--) {
        const item = snapshot[i]
        walk(item, [...path, isObj(item) && typeof item._key === 'string' ? { _key: item._key } : i], i)
      }
    } else if (isObj(value)) {
      for (const k of Object.keys(value)) {
        if (path.length === 0 && SYSTEM.has(k)) continue
        walk(value[k], [...path, k], k)
      }
    }
  }
  for (const k of Object.keys(doc)) if (!SYSTEM.has(k)) walk(doc[k], [k], k)
  return holder.root as Obj
}

function toMutation(m: Mut): Mutation {
  switch (m.type) {
    case 'create': return { create: m.document! }
    case 'createIfNotExists': return { createIfNotExists: m.document! }
    case 'createOrReplace': return { createOrReplace: m.document! }
    case 'delete': return { delete: { id: m.id! } }
    case 'patch': throw new Error('patch handled separately')
  }
}

/** Run a migration on one dataset. */
export async function runMigration(def: MigrationDef, adapter: MigrationAdapter, opts: { dataset: string; dryRun?: boolean; batchSize?: number; snapshot?: boolean }): Promise<MigrationSummary> {
  const dryRun = !!opts.dryRun
  const summary: MigrationSummary = { title: def.title, dataset: opts.dataset, dryRun, scanned: 0, changed: 0, mutations: 0, transactions: 0, created: 0, deleted: 0, sample: [], errors: [] }
  const types = def.documentTypes?.length ? def.documentTypes : null
  const query = `*[${types ? '_type in $types' : 'true'}${def.filter ? ` && (${def.filter})` : ''}]`
  const all = (await adapter.fetch(opts.dataset, query, types ? { types } : {})) as Doc[]
  const docs = (Array.isArray(all) ? all : []).filter((d) => isObj(d) && (types || !ASSET_TYPES.has(d._type)))
  summary.scanned = docs.length
  const ctx = { projectId: adapter.projectId, dataset: opts.dataset, dryRun, client: { fetch: (q: string, p?: Obj) => adapter.fetch(opts.dataset, q, p) } }
  const byId = new Map(docs.map((d) => [d._id, d]))
  const mutations: Mutation[] = []
  for (const original of docs) {
    let doc = clone(original) as Obj
    const extra: Mutation[] = []
    let deleted = false
    try {
      if (def.migrate.document) {
        const r = await def.migrate.document(clone(original), ctx)
        if (r !== undefined && r !== null) {
          const items = Array.isArray(r) ? r : [r]
          const holder = { root: doc as unknown }
          for (const it of items) {
            if (!isObj(it)) throw new SepareError(400, 'invalid_migration', `document() returned ${JSON.stringify(it)}`)
            if (MUT_TYPES.has(String(it.type)) && (it.document !== undefined || it.id !== undefined)) {
              const m = it as Mut
              if (m.type === 'delete' && m.id === original._id) { deleted = true; extra.push({ delete: { id: m.id } }); continue }
              if (m.type === 'patch') {
                const target = byId.get(m.id!)
                if (m.id === original._id) { applyResult(holder, [], m.patches); continue }
                if (!target) throw new SepareError(404, 'not_found', `patch target ${m.id} is not part of this migration's documents`)
                const h = { root: clone(target) as unknown }
                applyResult(h, [], m.patches)
                extra.push(...patchFor(target, h.root as Obj, m.ifRevisionID))
                continue
              }
              extra.push(toMutation(m))
              if (m.type !== 'delete') summary.created++
              else summary.deleted++
            } else if (typeof it._id === 'string' && typeof it._type === 'string' && it.type === undefined) {
              if (it._id !== original._id) throw new SepareError(400, 'invalid_migration', `document() returned a document with a different _id (${it._id}); use createOrReplace() for new documents`)
              holder.root = clone(it)
            } else applyResult(holder, [], it)
          }
          doc = holder.root as Obj
        }
      }
      if (!deleted) {
        const nodeVisitors = Object.keys(def.migrate).filter((k) => k !== 'document' && typeof def.migrate[k] === 'function')
        if (nodeVisitors.length) doc = visitNodes(doc, def.migrate, ctx)
        const patch = patchFor(original, doc)
        if (patch.length) {
          summary.changed++
          if (summary.sample.length < 20) summary.sample.push({ id: original._id, set: Object.keys((patch[0] as { patch: { set?: Obj } }).patch.set ?? {}), unset: (patch[0] as { patch: { unset?: string[] } }).patch.unset ?? [] })
        }
        mutations.push(...patch)
      } else summary.deleted++
      mutations.push(...extra)
    } catch (e) {
      summary.errors.push({ id: original._id, message: (e as Error).message })
    }
  }
  summary.mutations = mutations.length
  if (summary.errors.length || !mutations.length) return summary
  // TES-536: on the server, the dataset is frozen for everyone else from the snapshot to the last batch.
  const writes = async () => {
    if (!dryRun && opts.snapshot !== false) summary.snapshot = await adapter.snapshot([opts.dataset], `before migration: ${def.title}`)
    // ≤1000 mutations run as one atomic transaction; larger migrations are batched (the snapshot allows rollback).
    const batch = mutations.length <= 1000 ? 1000 : Math.max(1, Math.min(opts.batchSize ?? 200, 1000))
    for (let i = 0; i < mutations.length; i += batch) {
      try {
        await adapter.mutate(opts.dataset, mutations.slice(i, i + batch), { dryRun })
        summary.transactions++
      } catch (e) {
        const err = e as SepareError
        summary.errors.push({ message: `${err.message}${err.details ? ` ${JSON.stringify(err.details).slice(0, 500)}` : ''}${i > 0 ? ` (after ${i} mutations were applied; restore snapshot ${summary.snapshot} to roll back)` : ''}` })
        break
      }
    }
  }
  if (!dryRun && adapter.exclusive) await adapter.exclusive(opts.dataset, `migration "${def.title}"`, writes)
  else await writes()
  return summary
}

function patchFor(before: Doc | Obj, after: Obj, ifRevisionID?: string): Mutation[] {
  const set: Obj = {}
  const unset: string[] = []
  for (const k of Object.keys(after)) {
    if (SYSTEM.has(k)) continue
    if (stableStringify(after[k]) !== stableStringify((before as Obj)[k])) set[k] = after[k]
  }
  for (const k of Object.keys(before)) if (!SYSTEM.has(k) && !(k in after)) unset.push(k)
  if (!Object.keys(set).length && !unset.length) return []
  return [{ patch: { id: String(before._id), ifRevisionID: ifRevisionID ?? (typeof before._rev === 'string' ? before._rev : undefined), ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) } }]
}

// ------------------------------------------------------------------ adapters

/** Runs against an App in-process (CLI on the data dir, REST rename endpoint, tests). */
export function localAdapter(app: App, projectId: string, author = 'system:migration'): MigrationAdapter {
  const project = () => app.project(projectId)
  const ctx = (dataset: string) => systemCtx(app, project(), app.dataset(project(), dataset), author)
  return {
    projectId,
    fetch: async (dataset, query, params = {}) => app.content.query(ctx(dataset), query, params, 'raw').result,
    mutate: async (dataset, mutations, o) => app.content.mutate(ctx(dataset), mutations, { dryRun: o.dryRun, review: { exempt: true } }), // TES-584: the server's operator changes the shape of the data
    snapshot: async (datasets, label) => (await dataops(app).snapshots.create(projectId, { datasets, kind: 'migration', label })).id,
    exclusive: (dataset, label, fn) => withFreeze(app.admin, projectId, [dataset], { reason: 'migration', label }, fn),
  }
}


// ------------------------------------------------------------------ field rename

const renameInPaths = (s: string, from: string, to: string) => (s === from ? to : s.startsWith(`${from}.`) || s.startsWith(`${from}[`) ? to + s.slice(from.length) : s)

/**
 * One step down from a list of fields: into an object field (`seo`), or into the items of an array (`steps[]`,
 * `sections[hero]` for the member named hero). `localized`: the value is a map of locales, each holding the shape.
 */
export interface RenameStep { field: string; items?: string | true; localized?: boolean }
/** Where a field's values live: a document type and the way down to the objects that hold the field. */
interface RenameSite { type: string; steps: RenameStep[] }

const STEP_RE = /^([a-zA-Z][a-zA-Z0-9_]{0,63})(?:\[([a-zA-Z][a-zA-Z0-9_.]{0,63})?\])?$/
const PATH_HINT = 'A field path is the names from the type down: "seo.title" (a field of a group), "steps[].title" (a field of each list item) or "sections[hero].title" (a list with several item types)'

/** "seo.title" → steps [seo] and the leaf "title"; "steps[].title" → steps [steps (items)] and "title". */
export function parseFieldPath(path: string): { steps: RenameStep[]; leaf: string } {
  const parts = typeof path === 'string' ? path.split('.') : []
  const leaf = parts.pop() ?? ''
  if (!FIELD_NAME.test(leaf)) throw new SepareError(400, 'bad_request', `"${path}" is not a field path: field names must match ^[a-zA-Z][a-zA-Z0-9_]{0,63}$`, { hint: PATH_HINT })
  const steps = parts.map((p) => {
    const m = STEP_RE.exec(p)
    if (!m) throw new SepareError(400, 'bad_request', `"${path}" is not a field path ("${p}" is not a field name)`, { hint: PATH_HINT })
    return { field: m[1], ...(p.includes('[') ? { items: m[2] ?? (true as const) } : {}) }
  })
  if (steps.length > 8) throw new SepareError(400, 'bad_request', 'A field path has at most 8 levels')
  return { steps, leaf }
}
const stepText = (s: RenameStep) => `${s.field}${s.items === undefined ? '' : `[${s.items === true ? '' : s.items}]`}`
const sitePath = (steps: RenameStep[], leaf: string) => [...steps.map(stepText), leaf].join('.')
const memberName = (m: { name?: string; type: string }) => m.name ?? m.type

/** The list of fields a path leads to inside a type (the stored definition), with the steps resolved (item types named). */
export function resolveList(def: SchemaDefinition, type: string, steps: RenameStep[]): { t: TypeDef; list: FieldDef[]; steps: RenameStep[] } {
  const t = def.types.find((x) => x.name === type) as TypeDef | undefined
  if (!t) throw new SepareError(404, 'not_found', `Type "${type}" not found`)
  const objectTypes = new Set(def.types.filter((x) => x.type === 'object').map((x) => x.name))
  const reusable = (name: string, at: string, rest: string) => new SepareError(400, 'bad_request', `"${at}" uses the reusable group "${name}", whose fields belong to that type`, {
    hint: `Rename the field on the group itself: { "type": "${name}", "from": "${rest}" }. Its values move in every type that uses the group` })
  let list = (t.fields ?? []) as FieldDef[]
  const out: RenameStep[] = []
  steps.forEach((s, i) => {
    const at = [...out.map(stepText), s.field].join('.')
    const rest = [...steps.slice(i + 1).map(stepText), '<field>'].join('.')
    const f = list.find((x) => x.name === s.field)
    if (!f) throw new SepareError(404, 'not_found', `Field "${at}" not found on ${type}`)
    const loc = f.localized ? { localized: true } : {}
    if (s.items === undefined) {
      if (objectTypes.has(f.type)) throw reusable(f.type, at, rest)
      if (f.type === 'array') throw new SepareError(400, 'bad_request', `"${at}" is a list: name its items with "${s.field}[]"`, { hint: PATH_HINT })
      if (!Array.isArray(f.fields)) throw new SepareError(400, 'bad_request', `"${at}" (${f.type}) holds no fields`, { hint: PATH_HINT })
      list = f.fields
      out.push({ field: s.field, ...loc })
      return
    }
    if (f.type !== 'array' || !Array.isArray(f.of)) throw new SepareError(400, 'bad_request', `"${at}" is not a list; leave out the "[]"`, { hint: PATH_HINT })
    const named = f.of.filter((m) => objectTypes.has(m.type))
    const inline = f.of.filter((m) => Array.isArray(m.fields) && !objectTypes.has(m.type))
    const want = s.items === true ? null : s.items
    const hit = want ? inline.find((m) => memberName(m) === want) : inline.length === 1 ? inline[0] : undefined
    if (!hit) {
      const group = want ? named.find((m) => memberName(m) === want || m.type === want) : !inline.length && named.length === 1 ? named[0] : undefined
      if (group) throw reusable(group.type, `${at}[${memberName(group)}]`, rest)
      const names = inline.map(memberName)
      throw new SepareError(want ? 404 : 400, want ? 'not_found' : 'bad_request', want ? `"${at}" has no item type "${want}" with fields` : names.length ? `"${at}" has several item types: name one` : `The items of "${at}" hold no fields`,
        { hint: names.length ? `Item types of ${at}: ${names.map((n) => `${s.field}[${n}]`).join(', ')}` : PATH_HINT })
    }
    list = hit.fields as FieldDef[]
    out.push({ field: s.field, items: memberName(hit), ...loc })
  })
  return { t, list, steps: out }
}

/** Every place the values of a type's fields live: the type itself (a document type), or wherever a reusable group is used. */
function sitesOf(def: SchemaDefinition, t: TypeDef, steps: RenameStep[]): RenameSite[] {
  if (t.type === 'document') return [{ type: t.name, steps }]
  const objects = new Map(def.types.filter((x) => x.type === 'object').map((x) => [x.name, x]))
  const out: RenameSite[] = []
  const seen = new Set<string>()
  const add = (type: string, prefix: RenameStep[]) => {
    const key = `${type}:${prefix.map((s) => `${stepText(s)}${s.localized ? '*' : ''}`).join('.')}`
    if (!seen.has(key)) { seen.add(key); out.push({ type, steps: [...prefix, ...steps] }) }
  }
  // `via`: the reusable groups entered on the way (a group that contains itself is walked once).
  const walk = (doc: string, fields: FieldDef[], prefix: RenameStep[], via: string[]) => {
    if (prefix.length > 8) return
    const into = (name: string, step: RenameStep) => {
      if (name === t.name) return add(doc, [...prefix, step])
      const o = objects.get(name)
      if (o && !via.includes(name)) walk(doc, o.fields ?? [], [...prefix, step], [...via, name])
    }
    for (const f of fields) {
      if (!isObj(f)) continue
      const loc = f.localized ? { localized: true } : {}
      if (objects.has(f.type)) into(f.type, { field: f.name, ...loc })
      else if (Array.isArray(f.fields)) walk(doc, f.fields, [...prefix, { field: f.name, ...loc }], via)
      for (const m of Array.isArray(f.of) ? f.of : []) {
        if (!isObj(m)) continue
        const step = { field: f.name, items: memberName(m), ...loc }
        if (objects.has(m.type)) into(m.type, step)
        else if (Array.isArray(m.fields)) walk(doc, m.fields as FieldDef[], [...prefix, step], via)
      }
    }
  }
  for (const d of def.types) {
    // TES-483: the values of the profile type (`profile: true`) are people's profiles, a place of their own.
    if (d.type === 'object' && d.profile === true) {
      if (d.name === t.name) add(d.name, [])
      else walk(d.name, d.fields ?? [], [], [d.name])
      continue
    }
    if (d.type !== 'document') continue
    // TES-480: an included group's fields are the type's own fields (src/taxonomy/expand.ts).
    for (const inc of includeEntries(d)) {
      if (inc.type === t.name) add(d.name, [])
      else { const o = objects.get(inc.type); if (o) walk(d.name, o.fields ?? [], [], [inc.type]) }
    }
    walk(d.name, d.fields ?? [], [], [])
  }
  return out
}

/** The objects inside a document that a site's steps lead to (the ones that may hold the field). */
function holders(doc: Obj, steps: RenameStep[]): Obj[] {
  let level: Obj[] = [doc]
  for (const s of steps) {
    const next: Obj[] = []
    for (const o of level) {
      const v = o[s.field]
      const values = s.localized && isObj(v) ? Object.entries(v).filter(([k]) => k !== '_type').map(([, x]) => x) : [v]
      for (const x of values) {
        if (s.items === undefined) { if (isObj(x)) next.push(x) }
        else if (Array.isArray(x)) for (const item of x) if (isObj(item) && (s.items === true || item._type === undefined || item._type === s.items)) next.push(item)
      }
    }
    level = next
    if (!level.length) break
  }
  return level
}

/** Conditions name sibling fields: `{ field, op }`, nested in `all` / `any`. */
function renameInCondition(c: unknown, from: string, to: string): void {
  if (Array.isArray(c)) { for (const x of c) renameInCondition(x, from, to); return }
  if (!isObj(c)) return
  if (typeof c.field === 'string') c.field = renameInPaths(c.field, from, to)
  renameInCondition(c.all, from, to)
  renameInCondition(c.any, from, to)
  renameInCondition(c.not, from, to)
}

export function renameSchemaField(def: SchemaDefinition, type: string, path: { steps: RenameStep[]; leaf: string }, to: string, keepOld: boolean): SchemaDefinition {
  const next = clone(def)
  const { t, list: fields, steps } = resolveList(next, type, path.steps)
  const from = path.leaf
  const i = fields.findIndex((f) => f.name === from)
  const j = fields.findIndex((f) => f.name === to)
  if (i < 0) {
    if (j >= 0 && !keepOld) return next // already renamed
    throw new SepareError(404, 'not_found', `Field "${sitePath(steps, from)}" not found on ${type}`)
  }
  if (keepOld) {
    // Intermediate schema: both fields exist and the old one loses its rules, so documents stay valid while values move.
    const { validation: _v, ...loose } = fields[i]
    if (j < 0) fields.splice(i + 1, 0, { ...fields[i], name: to })
    fields[i] = loose
    return next
  }
  if (j >= 0) fields.splice(i, 1)
  else fields[i] = { ...fields[i], name: to }
  // What points at the field by name follows it: siblings (a slug's source, conditions) and the type's own options.
  renameSiblingRefs(fields, from, to)
  renameTypeRefs(t, steps, from, to)
  // A reusable group: the document types that use or include it point at the field too (their list preview and sort
  // options by path; where the group is included its fields are the type's own, so the type's fields are siblings).
  if (t.type === 'object') for (const site of sitesOf(next, t, steps)) {
    const d = next.types.find((x) => x.name === site.type)
    if (!d) continue
    if (!site.steps.length) renameSiblingRefs((d.fields ?? []) as FieldDef[], from, to)
    renameTypeRefs(d, site.steps, from, to)
  }
  return next
}

/** Fields of the same list that point at the renamed field by name: a slug's source and conditions. */
function renameSiblingRefs(fields: FieldDef[], from: string, to: string) {
  for (const f of fields) {
    if (!isObj(f)) continue
    if (isObj(f.options) && f.options.source === from) f.options.source = to
    renameInCondition(f.hidden, from, to)
    renameInCondition(f.readOnly, from, to)
    for (const r of Array.isArray(f.validation) ? f.validation : [f.validation]) if (isObj(r)) renameInCondition((r as { required?: unknown }).required, from, to)
  }
}

/** What a type points at by name: the list preview and sort options (paths through groups) and, for a top-level field of a document type, its options. */
function renameTypeRefs(t: TypeDef, steps: RenameStep[], from: string, to: string) {
  if (steps.every((s) => s.items === undefined)) {
    const a = sitePath(steps, from), b = sitePath(steps, to)
    const tt = t as TypeDef & { preview?: { select?: Record<string, string> }; orderings?: { by: { field: string }[] }[] }
    if (tt.preview?.select) for (const k of Object.keys(tt.preview.select)) tt.preview.select[k] = renameInPaths(tt.preview.select[k], a, b)
    for (const o of tt.orderings ?? []) for (const x of o.by) x.field = renameInPaths(x.field, a, b)
  }
  if (!steps.length && t.type === 'document') {
    if (t.featuredImage === from) t.featuredImage = to
    else if (isObj(t.featuredImage) && t.featuredImage.field === from) t.featuredImage.field = to
    const dates = isObj(t.options) && isObj(t.options.dates) ? t.options.dates as Record<string, unknown> : null
    if (dates) for (const k of Object.keys(dates)) if (dates[k] === from) dates[k] = to
    if (isObj(t.options) && t.options.byline === from) t.options.byline = to // TES-569
    const ed = isObj(t.editor) ? t.editor as { title?: unknown; body?: unknown; properties?: unknown } : null
    if (ed) {
      if (ed.title === from) ed.title = to
      if (ed.body === from) ed.body = to
      if (Array.isArray(ed.properties)) ed.properties = ed.properties.map((x) => (x === from ? to : x))
    }
  }
}

/**
 * A rename onto a field that already exists would merge two fields and drop the old one's values wherever both are
 * set. The only pair the schema may hold is the one an interrupted rename leaves behind (the old field without its
 * rules next to its copy), so that rename can be run again.
 */
function assertNoOtherField(def: SchemaDefinition, type: string, path: { steps: RenameStep[]; leaf: string }, to: string) {
  const { list, steps } = resolveList(def, type, path.steps)
  const a = list.find((f) => f.name === path.leaf), b = list.find((f) => f.name === to)
  if (!a || !b) return
  const shape = ({ name: _n, validation: _v, ...rest }: FieldDef) => stableStringify(rest)
  if (a.validation === undefined && shape(a) === shape(b)) return
  throw new SepareError(409, 'conflict', `${type} already has a field "${sitePath(steps, to)}"`, {
    details: { type, field: sitePath(steps, to) },
    hint: 'Pick a name no field of that list uses. To merge two fields, move the values with a migration (separe-server migration run) and remove the old field',
  })
}

/**
 * Renames a field: (1) adds the new field to the schema next to the old one, (2) moves the values in every dataset
 * (drafts too) through the migration runner, (3) removes the old field. Values are moved unchanged.
 * TES-480: `from` may be a path into groups and lists ("seo.title", "steps[].title", "sections[hero].title"), and
 * `type` may be a reusable group (an object type): its values move in every document type that uses or includes it.
 * `to` is the new name (or the same path with the new name at the end).
 */
export async function renameField(app: App, projectId: string, opts: { type: string; from: string; to: string; datasets?: string[]; schema?: boolean; dryRun?: boolean; author: string; /** TES-536 */ by?: DatasetFreeze['by'] }) {
  const path = parseFieldPath(opts.from)
  const target = parseFieldPath(opts.to)
  if (target.steps.length && target.steps.map(stepText).join('.') !== path.steps.map(stepText).join('.')) {
    throw new SepareError(400, 'bad_request', 'A rename keeps the field where it is: "to" is the new name, or the same path with the new name', { hint: `e.g. { "from": "${opts.from}", "to": "${target.leaf}" }` })
  }
  const from = path.leaf, to = target.leaf
  if (from === to) throw new SepareError(400, 'bad_request', 'from and to are the same')
  const updateSchema = opts.schema !== false
  const schema = app.schemas.get(projectId).def
  const renamed = updateSchema ? renameSchemaField(schema, opts.type, path, to, false) : null // validates that the type and the field exist
  if (updateSchema) assertNoOtherField(schema, opts.type, path, to)
  // 0.17: renaming the field in the schema is a live schema write (refused while the code owns the schema: rename it
  // there and call this with schema: false to move the values).
  if (updateSchema) assertSchemaWrite(app.admin, projectId, 'live')
  // The renamed schema must be one the server accepts (a name that a type including the group already has is
  // 422 invalid_schema): checked here, in dry runs too, before the snapshot and the first write.
  if (renamed) app.schemas.save(projectId, renamed, { author: opts.author, force: true, dryRun: true })
  const datasets = opts.datasets?.length ? opts.datasets : app.admin.datasets(projectId).map((d) => d.name)
  // A top-level field needs no schema to move (schema: false works for a type the schema does not describe).
  const known = schema.types.some((x) => x.name === opts.type)
  let sites: RenameSite[]
  if (!known && !path.steps.length) sites = [{ type: opts.type, steps: [] }]
  else { const r = resolveList(schema, opts.type, path.steps); sites = sitesOf(schema, r.t, r.steps) }
  const byType = new Map<string, RenameStep[][]>()
  for (const s of sites) byType.set(s.type, [...(byType.get(s.type) ?? []), s.steps])
  // TES-483: the profile type's values are not documents: they move in the project's profiles (moveProfiles below).
  const profileType = schema.types.find((x) => x.type === 'object' && x.profile === true)?.name
  const profileSteps = (profileType && byType.get(profileType)) || []
  if (profileType) byType.delete(profileType)
  const heads = [...new Set(sites.filter((s) => s.type !== profileType).map((s) => s.steps[0]?.field ?? from))]
  const clashes = (o: Obj) => from in o && to in o && stableStringify(o[from]) !== stableStringify(o[to])
  const def: MigrationDef = {
    title: `Rename ${opts.type}.${opts.from} → ${to}`, documentTypes: [...byType.keys()], filter: heads.map((h) => `defined(${h})`).join(' || '),
    migrate: {
      document: (doc: Obj) => {
        let changed = false
        for (const steps of byType.get(String(doc._type)) ?? []) {
          for (const o of holders(doc, steps)) {
            if (!(from in o)) continue
            if (clashes(o)) throw new SepareError(409, 'conflict', `"${from}" and "${to}" both hold a value`)
            o[to] = o[from]
            delete o[from]
            changed = true
          }
        }
        return changed ? doc : undefined
      },
    },
  }
  /** Moves the field in every person's custom profile values of the project (or only counts, for dry runs and the check). */
  const moveProfiles = (write: boolean): number => {
    if (!profileSteps.length) return 0
    const svc = profiles(app)
    let moved = 0
    for (const [userId, row] of svc.store.projectRows(projectId)) {
      const fields = clone(row.fields) as Obj
      let changed = false
      for (const steps of profileSteps) for (const o of holders(fields, steps)) {
        if (!(from in o)) continue
        if (clashes(o)) throw new SepareError(409, 'conflict', `A profile holds a value under both "${from}" and "${to}"; the rename would drop one of them`, {
          details: { user: userId }, hint: 'Pick another name, or clear one of the two values on that profile and run the rename again' })
        o[to] = o[from]
        delete o[from]
        changed = true
      }
      if (!changed) continue
      moved++
      if (write) svc.store.saveProject(projectId, userId, { public: row.public, slug: row.slug, fields }, null)
    }
    if (write && moved) svc.bump()
    return moved
  }
  const adapter = localAdapter(app, projectId, opts.author)
  let profilesMoved = moveProfiles(false)
  // Nothing is written while a document holds different values under both names: the move would drop one of them.
  if (byType.size) for (const ds of datasets) {
    const docs = (await adapter.fetch(ds, `*[_type in $types && (${def.filter})]`, { types: def.documentTypes })) as Obj[]
    const ids = (Array.isArray(docs) ? docs : []).filter((d) => (byType.get(String(d._type)) ?? []).some((steps) => holders(d, steps).some(clashes))).map((d) => String(d._id))
    if (ids.length) throw new SepareError(409, 'conflict', `${ids.length} document(s) in ${ds} hold a value under both "${from}" and "${to}"; the rename would drop one of them`, {
      details: { dataset: ds, count: ids.length, documents: ids.slice(0, 20) },
      hint: 'Pick another name, or decide in those documents which value stays (unset the other) and run the rename again',
    })
  }
  const results: MigrationSummary[] = []
  let snapshot: string | undefined
  // TES-536: a frozen dataset refuses the rename (dry runs say so too); the rename freezes the datasets it rewrites.
  for (const ds of datasets) assertDatasetWritable(app.admin, projectId, ds)
  // TES-684: moving the values rewrites the documents of a locked type: refused (dry runs too), before the schema changes.
  assertTypesUnlocked(app, projectId, byType.keys())
  const work = async () => {
    if (!opts.dryRun) {
      snapshot = await adapter.snapshot(datasets, `before rename ${opts.type}.${opts.from} → ${to}`)
      if (updateSchema) app.schemas.save(projectId, renameSchemaField(app.schemas.get(projectId).def, opts.type, path, to, true), { author: opts.author, force: true })
    }
    // A reusable group that no document type uses has no values to move: only the schema changes.
    if (byType.size) for (const ds of datasets) results.push(await runMigration(def, adapter, { dataset: ds, dryRun: opts.dryRun, snapshot: false }))
  }
  if (opts.dryRun) await work()
  else await withFreeze(app.admin, projectId, datasets, { reason: 'migration', label: `rename of ${opts.type}.${opts.from}`, by: opts.by }, work)
  const failed = results.some((r) => r.errors.length)
  if (!opts.dryRun && !failed) profilesMoved = moveProfiles(true)
  if (!opts.dryRun && updateSchema && !failed) app.schemas.save(projectId, renameSchemaField(app.schemas.get(projectId).def, opts.type, path, to, false), { author: opts.author, force: true })
  return {
    type: opts.type, from: opts.from, to, dryRun: !!opts.dryRun, snapshot, schemaUpdated: !opts.dryRun && updateSchema && !failed,
    /** Where the values live: one entry per document type and path (several for a reusable group). */
    sites: sites.map((s) => ({ type: s.type, path: sitePath(s.steps, from) })),
    datasets: results,
    /** TES-483: how many people's profiles hold the field (the profile type's values; snapshots do not cover them). */
    ...(profileSteps.length ? { profiles: profilesMoved } : {}),
  }
}
