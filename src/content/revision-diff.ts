// TES-482 (N4): compare two versions of a document from its history, field by field, with a block and word diff for
// Portable Text (./pt-diff.ts). Used by GET /p/:pid/v1/data/history/:dataset/documents/:id/diff and the MCP tool
// get_revision_diff. Both versions are read with the caller's access: a revision the caller may not read (the document
// was private then, or another type used the id) is "not found", as for GET …/history?revision=.
import type { ContentService, Ctx } from './service.ts'
import type { Doc } from '../query/index.ts'
import { SepareError, notFound } from '../lib/errors.ts'
import { stableStringify, type Obj } from '../lib/json.ts'
import type { RevisionMeta } from '../store/types.ts'
import { baseOf, draftOf } from './types.ts'
import { diffPortableText, isPortableText, ptDiffToText, type PtDiff } from './pt-diff.ts'

export interface FieldDiff {
  field: string
  /** The field's title in the schema (absent for fields the type no longer has). */
  title?: string
  changed: boolean
  /** portableText: `diff` holds the block diff; value: `before` and `after` hold the values. */
  kind: 'portableText' | 'value'
  diff?: PtDiff
  before?: unknown
  after?: unknown
}

export interface RevisionDiff {
  id: string
  from: { rev: string; type: string; updatedAt: string | null }
  to: { rev: string | null; current: boolean; type: string; updatedAt: string | null }
  /** Fields that differ. */
  changed: number
  fields: FieldDiff[]
  /** The same diff as compact text: one section per changed field (agents read this). */
  text: string
}

const SYSTEM = (k: string) => k.startsWith('_')
const json = (v: unknown) => JSON.stringify(v ?? null)
/** Two field values are the same: missing and null are one, and the order of an object's keys does not count. */
const same = (a: unknown, b: unknown) => json(a) === json(b) || stableStringify(a ?? null) === stableStringify(b ?? null)
/** Values longer than this are cut in the text form. */
const MAX_VALUE_TEXT = 300

function valueText(v: unknown): string {
  if (v === undefined || v === null || v === '') return '(empty)'
  const s = typeof v === 'string' ? JSON.stringify(v) : json(v)
  return s.length > MAX_VALUE_TEXT ? `${s.slice(0, MAX_VALUE_TEXT)}…` : s
}

/** The field diff of two versions (either may be null: created or deleted), in the type's field order. */
export function diffDocuments(before: Obj | null, after: Obj | null, order: { name: string; title?: string }[] = []): { fields: FieldDiff[]; changed: number; text: string } {
  const a = before ?? {}, b = after ?? {}
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !SYSTEM(k))
  const rank = (k: string) => { const i = order.findIndex((f) => f.name === k); return i === -1 ? Number.MAX_SAFE_INTEGER : i }
  keys.sort((x, y) => rank(x) - rank(y) || x.localeCompare(y))
  const fields: FieldDiff[] = keys.map((field) => {
    const title = order.find((f) => f.name === field)?.title
    const changed = !same(a[field], b[field])
    if (isPortableText(a[field]) || isPortableText(b[field])) return { field, ...(title ? { title } : {}), changed, kind: 'portableText', diff: diffPortableText(a[field], b[field]) }
    return { field, ...(title ? { title } : {}), changed, kind: 'value', before: a[field], after: b[field] }
  })
  const changedFields = fields.filter((f) => f.changed)
  const text = changedFields.length
    ? changedFields.map((f) => f.kind === 'portableText' ? `## ${f.field}\n${ptDiffToText(f.diff!)}` : `## ${f.field}\n- ${valueText(f.before)}\n+ ${valueText(f.after)}`).join('\n\n')
    : 'No field differs.'
  return { fields, changed: changedFields.length, text }
}

/** The version of a document the caller sees now: the draft over the published version. */
function current(svc: ContentService, ctx: Ctx, id: string): Doc | null {
  const raw = svc.store.load(ctx.ds)
  const d = raw.get(draftOf(id)) ?? raw.get(id) ?? null
  return d && svc.canRead(ctx, d) ? svc.redact(ctx, d) : null // TES-858: without private fields unless the caller reads them
}

function revision(svc: ContentService, ctx: Ctx, id: string, rev: string): Doc {
  const snap = svc.store.revision(ctx.ds, id, rev)
  if (!snap || !svc.canRead(ctx, snap)) throw notFound(`Revision ${rev} of ${id}`)
  return svc.redact(ctx, snap) // TES-858
}

/**
 * Compare revision `from` with revision `to` of document `id` (default: the current version, draft over published).
 * `onlyChanged` leaves unchanged fields out of `fields`.
 */
export function revisionDiff(svc: ContentService, ctx: Ctx, id: string, from: string, to?: string | null, opts: { onlyChanged?: boolean } = {}): RevisionDiff {
  const base = baseOf(id)
  if (!from) throw new SepareError(400, 'bad_request', 'from is the revision to compare', { hint: 'Take a rev from GET …/data/history/<dataset>/documents/<id> (MCP get_history)' })
  const a = revision(svc, ctx, base, from)
  const b = to ? revision(svc, ctx, base, to) : current(svc, ctx, base)
  if (!b && !to) throw new SepareError(404, 'not_found', `Document ${base} has no current version`, { hint: 'It was deleted: compare two revisions (to=<rev>), or restore it from the Trash' })
  const type = svc.schemas.get(ctx.project.id).get(String((b ?? a)._type))
  const order = type && 'fields' in type && Array.isArray(type.fields) ? type.fields.map((f) => ({ name: f.name, title: f.title })) : []
  const d = diffDocuments(a, b, order)
  return {
    id: base,
    from: { rev: from, type: String(a._type), updatedAt: typeof a._updatedAt === 'string' ? a._updatedAt : null },
    to: { rev: to ?? (b && typeof b._rev === 'string' ? b._rev : null), current: !to, type: String(b?._type ?? a._type), updatedAt: b && typeof b._updatedAt === 'string' ? b._updatedAt : null },
    changed: d.changed,
    fields: opts.onlyChanged ? d.fields.filter((f) => f.changed) : d.fields,
    text: d.text,
  }
}

/** Revisions looked through for the version before each row. */
export const HISTORY_ROWS = 1000
/** At most this many pairs per changedFields call. */
export const MAX_PAIRS = 50

/**
 * TES-950: `revisions` (newest first), each with `previous`: the revision that holds what the document was before it, or
 * null when none is kept. A draft follows the draft before it, or the published version when there was no draft; a
 * published version follows the published version before it (a publish then shows what changed for visitors).
 */
export function withPrevious(revisions: RevisionMeta[]): (RevisionMeta & { previous: string | null })[] {
  const out: (RevisionMeta & { previous: string | null })[] = new Array(revisions.length)
  let draft: string | null = null, published: string | null = null
  for (let i = revisions.length - 1; i >= 0;) {
    // A publish or an unpublish writes two rows with one rev: both follow what was there before that write.
    let first = i
    while (first > 0 && revisions[first - 1].rev === revisions[i].rev) first--
    const was = { draft, published }
    for (let k = i; k >= first; k--) {
      const r = revisions[k]
      out[k] = { ...r, previous: r.version === 'published' ? was.published : was.draft ?? was.published }
      if (r.version !== 'published') draft = r.deleted ? null : r.rev
      else if (!r.deleted) published = r.rev
    }
    i = first - 1
  }
  return out
}

/**
 * TES-950: the names of the top-level fields that differ between pairs of revisions ("<from>~<to>"; an empty `from` is
 * an empty document), without values: what the rows of a history list say. Both versions are read as the caller may
 * read them, so a private field is never named to somebody who cannot read it. `fields` is null when a revision of the
 * pair is no longer kept or not readable.
 */
export function changedFields(svc: ContentService, ctx: Ctx, id: string, pairs: string[]): { from: string | null; to: string; fields: string[] | null }[] {
  const split = pairs.map((x) => x.split('~'))
  if (!pairs.length || pairs.length > MAX_PAIRS || split.some((x) => x.length !== 2 || !x[1])) {
    throw new SepareError(400, 'bad_request', `pairs lists 1 to ${MAX_PAIRS} comparisons as <from>~<to>, separated by commas`, { hint: 'Take rev and previous from GET …/data/history/<dataset>/documents/<id>: pairs=<previous>~<rev>' })
  }
  const base = baseOf(id)
  const read = new Map<string, Doc | null>()
  const at = (rev: string) => {
    if (!read.has(rev)) { const d = svc.store.revision(ctx.ds, base, rev); read.set(rev, d && svc.canRead(ctx, d) ? svc.redact(ctx, d) : null) }
    return read.get(rev)!
  }
  return split.map(([from, to]) => {
    const a: Obj | null = from ? at(from) : {}, b = at(to)
    const fields = a && b ? [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !SYSTEM(k) && !same(a[k], (b as Obj)[k])).sort() : null
    return { from: from || null, to, fields }
  })
}

/** A field diff without the raw blocks (agents get words and labels, not every span twice). */
export function compactFieldDiff(f: FieldDiff): unknown {
  if (f.kind !== 'portableText' || !f.diff) return f
  return { ...f, diff: { ...f.diff, blocks: f.diff.blocks.filter((b) => b.status !== 'unchanged').map(({ before: _b, after: _a, ...rest }) => rest) } }
}

