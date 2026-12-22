// TES-945: undo a schema change that was applied from the assistant. The proposal keeps the types as they were before
// (SchemaPlan.base) and as they were stored after (SchemaApplied), so undo puts the old definitions back in one save,
// moves renamed values back and removes the terms the change itself made. It is refused when a type changed since
// (409 schema_undo_refused), and it asks first when content uses the change (409 schema_undo_loses_content, with what
// would be lost; `confirm` goes on). It never deletes what somebody wrote since: such documents and values stay stored
// and are back when the type or the field is.
import type { App } from '../server/context.ts'
import { can, type Access } from '../auth/permissions.ts'
import type { SchemaDefinition } from '../schema/types.ts'
import type { SchemaSaveResult } from '../schema/service.ts'
import type { WrittenTerms } from './schema-terms.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj, stableStringify } from '../lib/json.ts'
import { baseOf, draftOf } from '../lib/names.ts'
import { titleFromName, type Json } from '../schema/type-editor.ts'
import { parseFieldPath, renameField, renameSchemaField } from '../dataops/migrate.ts'
import { freezeBy } from '../content/freeze.ts'
import { schemaApplyBlock, seesImpact, serialized, storedTypes, typeTitle, type SchemaApplied, type SchemaPlan } from './schema-change.ts'

const refused = (message: string, details: Record<string, unknown> = {}) => new SepareError(409, 'schema_undo_refused', message, { details,
  hint: 'Change the types by hand in the type builder (Schema), or ask the assistant for the change that is needed now' })

/** The path of a renamed field after the rename ("seo.title" → "seo.heading"). */
const renamedPath = (r: { from: string; to: string }) => [...r.from.split('.').slice(0, -1), r.to].join('.')

/** Does a document hold a value at a schema path below its type ("seo.title", "steps[step].title")? */
function holds(v: unknown, parts: string[]): boolean {
  if (!parts.length) return v !== undefined && v !== null
  if (!isObj(v)) return false
  const [, name, member] = /^([^[]+)(\[.*\])?$/.exec(parts[0]) ?? []
  const at = v[name ?? '']
  return member ? Array.isArray(at) && at.some((x) => holds(x, parts.slice(1))) : holds(at, parts.slice(1))
}

interface Undo { target: Json[]; dry: SchemaSaveResult; losses: string[]; terms: WrittenTerms[] }

/** What undo would do now, checked; throws when it cannot. Nothing is written. */
function planUndo(app: App, access: Access, plan: SchemaPlan, applied: SchemaApplied): Undo {
  const pid = access.projectId
  const now = storedTypes(app, pid)
  const nowBy = new Map(now.map((t) => [String(t.name), t]))
  const changed = Object.entries(applied.after).filter(([n, was]) => stableStringify(nowBy.get(n) ?? null) !== was).map(([n]) => n)
  if (changed.length) throw refused(`Changed again since: ${changed.map((n) => typeTitle(nowBy.get(n), n)).join(', ')}. Undo would throw that newer change away`, { types: changed })
  const before = Object.fromEntries(Object.entries(plan.base).map(([n, t]) => [n, t === null ? null : JSON.parse(t) as Json]))
  const target = now.flatMap((t) => (String(t.name) in before ? (before[String(t.name)] ? [before[String(t.name)]!] : []) : [t]))
  // Checked against the values as they are after the renames: those move back first.
  let checked = { types: target } as unknown as SchemaDefinition
  for (const r of plan.renames) checked = renameSchemaField(checked, r.type, parseFieldPath(r.from), r.to, false)
  let dry: SchemaSaveResult
  try { dry = app.schemas.save(pid, checked, { author: access.author, dryRun: true }) } catch (e) {
    if (e instanceof SepareError && e.code === 'invalid_schema') throw refused('Other types use this change now, so it cannot be undone alone', { problems: e.details })
    throw e
  }
  const gone = Object.keys(before).filter((n) => before[n] === null)
  const removed = dry.changes.filter((c) => c.kind === 'field_removed').map((c) => c.path)
  const documents = new Map<string, Set<string>>(), values = new Map<string, Set<string>>()
  const own = new Map(applied.terms.flatMap((t) => Object.entries(t.revs)))
  const kept = new Set<string>()
  const note = (m: Map<string, Set<string>>, k: string, id: string) => m.set(k, (m.get(k) ?? new Set()).add(id))
  for (const ds of app.admin.datasets(pid)) {
    for (const d of app.store.load(ds).values()) {
      const id = baseOf(d._id), key = `${ds.name}/${id}`
      if (gone.includes(d._type)) {
        // A term the change made and nobody touched goes with it.
        if (ds.name === applied.dataset && own.get(id) === d._rev) continue
        if (own.has(id)) kept.add(id)
        note(documents, d._type, key)
      }
      for (const p of removed) if (p.split('.')[0] === d._type && holds(d, p.split('.').slice(1))) note(values, p, key)
    }
  }
  const count = (n: number) => `${n} ${n === 1 ? 'document' : 'documents'}`
  const title = (n: string) => typeTitle(nowBy.get(n), n)
  const failing = Object.entries(dry.impact).filter(([n]) => !gone.includes(n)).reduce((n, [, i]) => n + i.wouldFail, 0)
    - Object.values(app.schemas.impactOf?.(pid, app.schemas.get(pid), new Set(Object.keys(dry.impact).filter((n) => !gone.includes(n)))) ?? {}).reduce((n, i) => n + i.wouldFail, 0)
  const losses = [
    ...[...documents].map(([n, ids]) => `${count(ids.size)} of “${title(n)}” can no longer be opened in the Studio`),
    ...[...values].map(([p, ids]) => `The values of “${titleFromName(p.split('.').at(-1)!.replace(/\[.*$/, ''))}” in ${count(ids.size)} of “${title(p.split('.')[0])}” are no longer shown`),
    ...(failing > 0 ? [`${count(failing)} would not pass the check any more`] : []),
  ]
  return { target, dry, losses, terms: applied.terms.map((t) => ({ ...t, ids: t.ids.filter((id) => !kept.has(id)) })) }
}

/** Remove the terms the change made (children first); terms something points at stay. Answers how many are gone. */
function removeTerms(app: App, access: Access, dataset: string, terms: WrittenTerms[]): number {
  const project = app.project(access.projectId)
  if (!app.admin.dataset(project.id, dataset)) return 0
  const ds = app.dataset(project, dataset)
  let n = 0
  for (const t of terms) {
    if (!t.ids.length || !can(access, 'content:write', dataset, t.taxonomy)) continue
    const raw = app.store.load(ds)
    const mutations = [...t.ids].reverse().flatMap((id) => [draftOf(id), id].filter((x) => raw.has(x)).map((x) => ({ delete: { id: x } })))
    if (!mutations.length) continue
    try { app.content.mutate({ project, ds, access }, mutations); n += t.ids.length } catch (e) {
      if (!(e instanceof SepareError) || e.status >= 500) throw e // in use, locked or not allowed: they stay stored
    }
  }
  return n
}

/**
 * Undo an applied change as `access` (a person). `confirm`: go on although content uses the change. Answers the new
 * schema version, the types put back or removed and the terms that went with them.
 */
export function undoSchemaChange(app: App, access: Access, plan: SchemaPlan, applied: SchemaApplied, o: { confirm?: boolean } = {}) {
  return serialized(access.projectId, async () => {
    const pid = access.projectId
    const block = schemaApplyBlock(access, plan)
    if (block) throw block
    if (app.schemas.owner(pid) === 'code') throw new SepareError(409, 'schema_managed_in_code', 'The schema is managed in code now: this change is not undone here', { hint: 'Change separe.config.ts and deploy it' })
    const u = planUndo(app, access, plan, applied)
    if (u.losses.length && !o.confirm) {
      const losses = seesImpact(access) ? u.losses : ['Content uses this change']
      throw new SepareError(409, 'schema_undo_loses_content', `Content has used this change since: ${losses.join('; ')}`, { details: { losses },
        hint: 'Nothing is deleted: those documents and values stay stored and are back when the type or field is. Undo anyway with { "confirm": true }' })
    }
    const removedTerms = removeTerms(app, access, applied.dataset, u.terms)
    for (const r of [...plan.renames].reverse()) {
      const back = { type: r.type, from: renamedPath(r), to: parseFieldPath(r.from).leaf }
      const res = await renameField(app, pid, { ...back, author: access.author, by: freezeBy(access) })
      app.activity.record({ action: 'schema.rename_field', projectId: pid, target: { type: 'type', id: r.type }, details: { from: back.from, to: back.to, snapshot: res.snapshot, via: 'ai_proposal' }, actor: access })
    }
    // `force`: the person confirmed, or no document fails that did not fail before.
    const saved = app.schemas.save(pid, { types: u.target } as unknown as SchemaDefinition, { author: access.author, force: true })
    const names = Object.keys(plan.base)
    return { version: saved.version, removed: names.filter((n) => plan.base[n] === null), restored: names.filter((n) => plan.base[n] !== null), removedTerms }
  })
}
