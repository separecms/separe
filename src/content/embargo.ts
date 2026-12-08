// TES-559: an enforced embargo. `options.embargo` on a document type names one of its datetime fields; a document whose
// embargo field holds a time in the future cannot be published before that time. Every publish path meets the same
// refusal, 409 embargoed with a hint to schedule the publish at or after the embargo time: the publish action, mutations
// of published ids, MCP tools and agents, bulk actions, releases, document schedules, automations, imports and
// promotions. A scheduled publish that runs at or after the embargo passes on its own.
//
// The rule, on the version a write stores as the published one (the draft's value, after the write's own changes):
//  - its embargo field holds a time after the moment of the publish: refused;
//  - an empty or unreadable value is no embargo (a published version must be valid anyway);
//  - a published version that already had the same embargo value passes: the write publishes nothing new as far as the
//    embargo goes (a page inheriting visibility, a translation that follows its source). A document that is published
//    stays published: moving the published version's embargo into the future is refused like any publish of it;
//    unpublish it to hold it back.
// Not affected: drafts, unpublishing, deleting, reads and delivery (an embargoed draft was never public).
// No bypass and no admin override: whoever may edit the document changes the date.
//
// Where it is checked: the write pipeline (src/content/write.ts, dry runs too) and the store commit (src/server/context.ts,
// the backstop for writes that do not pass the pipeline: promotions, system writes). Releases and document schedules
// check it up front against their publish time (src/releases/service.ts); imports leave embargoed documents out per
// document (src/dataops/import.ts). A restore of a snapshot or a backup brings the data back as it was and passes.
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { isDraftId, baseOf } from '../lib/names.ts'
import type { FieldDef, TypeDef } from '../schema/types.ts'
import type { MetaIssue } from '../schema/fields/index.ts'

/** The type's embargo field: `options.embargo` naming a top-level, non-localized datetime field (else undefined). */
export function embargoField(def: TypeDef | undefined): FieldDef | undefined {
  if (def?.type !== 'document' || !isObj(def.options)) return undefined
  const name = def.options.embargo
  if (typeof name !== 'string' || !name) return undefined
  return def.fields.find((f) => f.name === name && f.type === 'datetime' && !f.localized)
}

/** The embargo time a version holds (ISO), or null: no embargo field, an empty value, or one that does not parse. */
export function embargoOf(def: TypeDef | undefined, doc: Record<string, unknown> | undefined | null): string | null {
  const f = embargoField(def)
  const v = f && doc ? doc[f.name] : undefined
  if (typeof v !== 'string' || !v) return null
  const t = Date.parse(v)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

/** An embargo that holds a publish back: the field and the time. */
export interface Embargo { type: string; id: string; field: string; until: string }

/**
 * The embargo that refuses storing `doc` as the published version at `atMs`, or null. `previous` is the published
 * version before the write: one that held the same embargo time already was published with it, and passes.
 */
export function publishEmbargo(def: TypeDef | undefined, doc: Record<string, unknown>, previous: Record<string, unknown> | undefined | null, atMs: number): Embargo | null {
  const id = String(doc._id ?? '')
  if (!id || isDraftId(id)) return null
  const until = embargoOf(def, doc)
  if (!until || Date.parse(until) <= atMs) return null
  if (previous && embargoOf(def, previous) === until) return null
  return { type: String(doc._type), id: baseOf(id), field: embargoField(def)!.name, until }
}

const SCHEDULE_HINT = (e: Embargo, until: string) => `Schedule the publish at or after ${until}: POST /p/<project>/v1/schedules/<dataset> { "documentId": "${e.id}", "action": "publish", "at": "${until}" }, the MCP tool schedule_document, or Schedule… in the Studio (a release scheduled at or after that time works too). Or change the embargo date (the "${e.field}" field) if it no longer applies`

/**
 * 409 embargoed: the document cannot be published before `until`. The time is not secret from someone who may publish.
 * `when`: a schedule or a release would publish it at that time. `all`: every embargoed document of a release.
 */
export function embargoed(e: Embargo, when?: { at: string; what: 'schedule' | 'release' }, all: Embargo[] = [e]): SepareError {
  const by = when ? `; the ${when.what} would publish ${all.length > 1 ? 'them' : 'it'} at ${when.at}, before that` : ''
  const message = all.length > 1
    ? `${all.length} documents are embargoed (${all.map((x) => `${x.id} until ${x.until}`).join(', ')})${by || ' and cannot be published yet'}`
    : `${e.id} is embargoed until ${e.until}${by || ' and cannot be published before then'}`
  return new SepareError(409, 'embargoed', message, {
    details: { ...e, ...(when ? { at: when.at } : {}), ...(all.length > 1 ? { documents: all } : {}) },
    hint: `${when ? 'Nothing was scheduled' : 'Nothing was published'}. ${SCHEDULE_HINT(e, all.map((x) => x.until).sort().at(-1)!)}`,
  })
}

/**
 * Throws 409 embargoed when one of `upserts` would store an embargoed published version at `atMs` (default now).
 * `typeOf` gives the type definitions, `previous` the published version before the write.
 */
export function assertNotEmbargoed(typeOf: (type: string) => TypeDef | undefined, upserts: Iterable<Record<string, unknown>>, previous: (id: string) => Record<string, unknown> | undefined | null, atMs = Date.now()): void {
  for (const d of upserts) {
    const id = String(d._id ?? '')
    if (!id || isDraftId(id)) continue
    const def = typeOf(String(d._type))
    if (!embargoField(def)) continue
    const e = publishEmbargo(def, d, previous(id), atMs)
    if (e) throw embargoed(e)
  }
}

/** Meta-validation of `options.embargo` (path: `types[i].options`), with a code and a hint on every issue. */
export function checkEmbargoOption(t: TypeDef, p: string): MetaIssue[] {
  const o = t.options as Record<string, unknown>
  const name = o.embargo
  if (name === undefined) return []
  const path = `${p}.embargo`
  if (t.type !== 'document') return [] // "applies to document types only" is said by the caller for every option
  if ((t as { form?: unknown }).form !== undefined) return [{ path, code: 'embargo_on_form', message: 'Form types cannot have an embargo: they collect submissions, nothing is published', hint: 'Remove options.embargo from the form type' }]
  const fields = Array.isArray(t.fields) ? t.fields.filter(isObj) as FieldDef[] : []
  const candidates = fields.filter((f) => f.type === 'datetime' && !f.localized).map((f) => f.name)
  const hint = candidates.length ? `Name one of the type's datetime fields: ${candidates.join(', ')}` : 'Add a top-level datetime field, e.g. { "name": "embargoUntil", "type": "datetime" }, and name it in options.embargo'
  if (typeof name !== 'string' || !name) return [{ path, code: 'invalid_embargo', message: 'embargo must name a datetime field of the type, e.g. "embargoUntil"', hint }]
  const f = fields.find((x) => x.name === name)
  if (!f) return [{ path, code: 'embargo_field_missing', message: `embargo names "${name}", which is not a top-level field of this type`, hint }]
  if (f.type !== 'datetime') return [{ path, code: 'embargo_field_type', message: `embargo must name a datetime field; "${name}" is a ${f.type} field`, hint }]
  if (f.localized) return [{ path, code: 'embargo_field_localized', message: `embargo cannot name a localized field ("${name}" has one value per locale)`, hint: 'Use a plain datetime field: one embargo time for the document' }]
  const dates = isObj(o.dates) ? o.dates : {}
  if (dates.updated === name) return [{ path, code: 'embargo_is_updated_date', message: `embargo cannot name the updated date ("${name}" is options.dates.updated, which every publish sets to the publish time)`, hint: 'Add a separate datetime field for the embargo' }]
  return []
}
