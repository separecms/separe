// Term lifecycle on top of the ordinary mutation pipeline: tree + usage, merge (atomic reference rewrite),
// move/reorder, CSV/JSON import (with dry-run preview and per-row error report) and export.
// Every write goes through ContentService.mutate/actions, so validation, history, webhooks and caches apply.
import type { App } from '../server/context.ts'
import type { Ctx, Mutation, WriteResult } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import type { FieldDef, TypeDef } from '../schema/types.ts'
import { documentTitle } from '../schema/title.ts'
import { SepareError, notFound, forbidden } from '../lib/errors.ts'
import { can, assertCan } from '../auth/permissions.ts'
import { clone, isObj, type Obj } from '../lib/json.ts'
import { buildIndex, ancestorIds, localeValue, parentOf } from './hierarchy.ts'
import { termResolver, slugKey } from './resolve.ts'
import { csvRecords, toCsv } from '../lib/csv.ts'
import { SLUG_RE, slugBase } from '../lib/text.ts' // TES-744, TES-750
import { assertDatasetWritable } from '../content/freeze.ts' // TES-744
import { canReadPrivate } from '../content/visibility.ts' // WS-I
import { moveWithin } from '../tree/service.ts'
import { baseOf, draftOf, isDraftId } from '../lib/names.ts'
import { approvalFor, isAiTag, requiresHumanReview, writeTag } from '../ai/provenance.ts' // 0.121: merges under the review rule


/** Options of tree(): see the method. */
interface TreeOptions { perspective?: 'drafts' | 'published'; parent?: string | null; q?: string; ids?: string[]; fullUpTo?: number; limit?: number }
/** A localized title's strings (all locales), for search. */
/** TES-744: the error of a real term import that wrote nothing: 422 terms_import_failed with the report. */
function importFailed(report: ImportReport, errors: ImportIssue[]): SepareError {
  const first = errors[0]
  return new SepareError(422, 'terms_import_failed', `${errors.length} problem(s) in the terms; nothing was imported (${first.row ? `row ${first.row}` : 'the file'}${first.column ? `, ${first.column}` : ''}: ${first.message})`, {
    details: { ...report, dryRun: false, written: 0, transactionId: null },
    hint: 'Fix the listed rows and import again, or send skipErrors: true to import the rows without errors. dryRun: true checks a file without writing.',
  })
}

/** TES-744: a term slug from an import: a slug in another script stays (lower-cased), anything else is slugified as before. */
const termSlug = (v: string): string => { const s = v.normalize('NFC').trim(); return /[^\x00-\x7f]/.test(s) && SLUG_RE.test(s) ? s.toLowerCase() : slugKey(s) }
const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : isObj(v) ? Object.values(v).filter((x): x is string => typeof x === 'string') : [])

export interface TermNode {
  id: string
  title: unknown
  slug: string | null
  code: string | null
  description: unknown
  parent: string | null
  order: number | null
  depth: number
  /** Ancestor ids, root first. */
  path: string[]
  /** Omitted for readers without content:read (anonymous published trees): a draft's existence is not public (TES-243). */
  status?: 'draft' | 'changed' | 'published'
  children: number
  /** Distinct documents (outside this taxonomy) that reference the term, drafts included. */
  usage: number
  mergedInto: string | null
  /** Extra (custom) field values. */
  fields: Obj
  /** Search answers (q / ids): true on the terms that matched; their ancestors come without it. */
  match?: boolean
}

interface ImportRowReport { row: number; action: 'create' | 'update' | 'unchanged' | 'skip'; id: string | null; code?: string; slug?: string; title?: string; parent?: string | null }
interface ImportIssue { row: number; column?: string; message: string }
export interface ImportReport {
  dryRun: boolean
  transactionId: string | null
  created: number
  updated: number
  unchanged: number
  skipped: number
  rows: ImportRowReport[]
  errors: ImportIssue[]
  warnings: ImportIssue[]
}

const SCALAR = new Set(['string', 'text', 'number', 'boolean', 'color', 'country', 'url', 'email', 'date', 'datetime'])

class TaxonomyService {
  app: App
  constructor(app: App) { this.app = app }

  /** The expanded document type of a taxonomy, or a 404/422 with the list of taxonomies. */
  taxonomy(ctx: Ctx, name: string): TypeDef {
    const schema = this.app.schemas.get(ctx.project.id)
    const t = schema.get(name)
    const names = schema.taxonomies().map((x) => x.name)
    if (!t || !this.app.content.canReadType(ctx, name)) throw notFound(`Taxonomy ${name}`) // WS-B: read scope
    if (!t.taxonomy) throw new SepareError(422, 'not_a_taxonomy', `"${name}" is not a taxonomy`, { hint: names.length ? `Taxonomies: ${names.join(', ')}` : 'Define one with { "type": "taxonomy" }' })
    return t
  }

  #terms(ctx: Ctx, type: string, perspective: 'drafts' | 'published'): Doc[] {
    const terms = this.app.content.view(ctx.ds, perspective).byType(type)
    // TES-556: a restricted term only for its people (a private taxonomy's terms can be restricted).
    const hidden = this.app.content.hiddenIn(ctx)
    return hidden.size ? terms.filter((d) => !hidden.has(d._id.replace(/^drafts\./, ''))) : terms
  }

  #sortKey(ctx: Ctx) {
    const loc = ctx.project.settings.i18n.defaultLanguage
    return (a: Obj, b: Obj) => {
      const oa = typeof a.order === 'number' ? a.order : Infinity, ob = typeof b.order === 'number' ? b.order : Infinity
      if (oa !== ob) return oa - ob
      return String(localeValue(a.title, loc, loc) ?? '').localeCompare(String(localeValue(b.title, loc, loc) ?? ''))
    }
  }

  /** Usage per term id: distinct base ids of referencing documents outside the taxonomy. */
  #usage(ctx: Ctx, type: string, id: string): Map<string, { draft: boolean; published: boolean; type: string }> {
    const raw = this.app.store.load(ctx.ds)
    const out = new Map<string, { draft: boolean; published: boolean; type: string }>()
    for (const src of this.app.content.referrers(ctx.ds, id)) {
      const d = raw.get(src)
      if (!d || d._type === type) continue // children (parent refs) and redirect aliases are structure, not usage
      // WS-I: count only what this principal may see (anonymous trees must not reveal private or draft referrers).
      if (!this.app.content.canRead(ctx, d, isDraftId(src) ? 'drafts' : 'published') || (isDraftId(src) && !canReadPrivate(ctx.access, ctx.ds.name))) continue
      const b = baseOf(src)
      const e = out.get(b) ?? { draft: false, published: false, type: d._type }
      if (isDraftId(src)) e.draft = true
      else e.published = true
      out.set(b, e)
    }
    return out
  }

  /** All terms, depth-first in display order, with status, depth and usage counts. */
  /**
   * The term tree in display order (depth-first, siblings by order then title).
   * Studio performance: `parent` returns one level (null = the roots), `q` / `ids` return the matching terms plus
   * their ancestors (hits carry `match: true`), and `fullUpTo` returns the whole tree when the taxonomy has at most
   * that many terms, otherwise the requested level (the roots without `parent`). Usage counts (the expensive part)
   * are computed only for the terms returned.
   */
  tree(ctx: Ctx, name: string, opts: TreeOptions = {}) {
    const t = this.taxonomy(ctx, name)
    const docs = this.#terms(ctx, name, opts.perspective ?? 'drafts')
    const raw = this.app.store.load(ctx.ds)
    const idx = buildIndex(name, docs)
    const byId = new Map(docs.map((d) => [d._id, d]))
    const builtin = new Set(['title', 'slug', 'code', 'description', 'parent', 'order', 'mergedInto'])
    const custom = t.fields.filter((f) => !builtin.has(f.name)).map((f) => f.name)
    const sort = this.#sortKey(ctx)
    // WS-S (TES-243, audit R-08): "changed" would reveal that an unpublished draft exists.
    const showStatus = canReadPrivate(ctx.access, ctx.ds.name)
    const kidsOf = new Map<string | null, Doc[]>()
    for (const d of docs) {
      const p = parentOf(d)
      const key = p && byId.has(p) ? p : null
      const list = kidsOf.get(key)
      if (list) list.push(d)
      else kidsOf.set(key, [d])
    }
    for (const list of kidsOf.values()) list.sort(sort)
    // Display order without building nodes (cheap): entries carry the parent the walk came from and the depth.
    const order: { d: Doc; parent: string | null; depth: number; cycle?: boolean }[] = []
    const seen = new Set<string>()
    const walk = (p: string | null, depth: number) => {
      for (const d of kidsOf.get(p) ?? []) {
        if (seen.has(d._id)) continue
        seen.add(d._id)
        order.push({ d, parent: p, depth })
        walk(d._id, depth + 1)
      }
    }
    walk(null, 0)
    // Terms caught in a pre-existing (invalid) cycle are unreachable from the roots; list them at the top level.
    for (const d of docs) if (!seen.has(d._id)) { seen.add(d._id); order.push({ d, parent: parentOf(d), depth: 0, cycle: true }) }
    const node = (e: (typeof order)[number], match?: boolean): TermNode => {
      const d = e.d
      const pub = raw.has(d._id), draft = raw.has(draftOf(d._id))
      return {
        id: d._id, title: d.title ?? null, slug: isObj(d.slug) ? String(d.slug.current ?? '') || null : null, code: typeof d.code === 'string' ? d.code : null,
        description: d.description ?? null, parent: e.parent, order: typeof d.order === 'number' ? d.order : null, depth: e.depth,
        path: e.cycle ? [] : ancestorIds(idx, d._id).reverse(), ...(showStatus ? { status: pub && draft ? 'changed' as const : draft ? 'draft' as const : 'published' as const } : {}),
        children: idx.children.get(d._id)?.length ?? 0, usage: this.#usage(ctx, name, d._id).size,
        mergedInto: isObj(d.mergedInto) && typeof d.mergedInto._ref === 'string' ? d.mergedInto._ref : null,
        fields: Object.fromEntries(custom.filter((k) => d[k] !== undefined).map((k) => [k, d[k]])),
        ...(match ? { match: true } : {}),
      }
    }
    const head = {
      taxonomy: { name: t.name, title: t.title ?? t.name, description: t.description ?? null, hierarchical: !!t.taxonomy?.hierarchical, maxDepth: t.taxonomy?.maxDepth ?? null, fields: custom },
      count: order.length,
      aliases: docs.filter((d) => isObj(d.mergedInto)).length,
    }
    const search = opts.q !== undefined || opts.ids !== undefined
    // fullUpTo without parent: the whole tree when small enough, else the roots.
    const parent = opts.parent !== undefined ? opts.parent : opts.fullUpTo !== undefined ? null : undefined
    if (!search && (parent === undefined || (opts.fullUpTo !== undefined && order.length <= opts.fullUpTo))) return { ...head, partial: false, terms: order.map((e) => node(e)) }
    if (!search) {
      const level = parent === null ? order.filter((e) => e.depth === 0) : order.filter((e) => !e.cycle && e.parent === parent)
      return { ...head, partial: true, parent, terms: level.map((e) => node(e)) }
    }
    const limit = opts.limit ?? 100
    const hits = new Set<string>()
    for (const id of opts.ids ?? []) if (byId.has(id)) hits.add(id)
    let truncated = false
    const needle = opts.q?.trim().toLowerCase()
    if (needle) {
      for (const e of order) {
        const d = e.d
        const text = [...strings(d.title), typeof d.code === 'string' ? d.code : '', isObj(d.slug) ? String(d.slug.current ?? '') : ''].join(' ').toLowerCase()
        if (!text.includes(needle) || hits.has(d._id)) continue
        if (hits.size >= limit) { truncated = true; break }
        hits.add(d._id)
      }
    }
    const keep = new Set(hits)
    for (const h of hits) for (const a of ancestorIds(idx, h)) keep.add(a)
    return { ...head, partial: true, truncated, terms: order.filter((e) => keep.has(e.d._id)).map((e) => node(e, hits.has(e.d._id))) }
  }

  /** Documents that reference a term (both versions), for the "used by" list. */
  usage(ctx: Ctx, id: string) {
    const base = baseOf(id)
    const raw = this.app.store.load(ctx.ds)
    const term = raw.get(draftOf(base)) ?? raw.get(base)
    if (!term) throw notFound(`Term ${base}`)
    this.taxonomy(ctx, term._type)
    const loc = ctx.project.settings.i18n.defaultLanguage
    const schema = this.app.schemas.get(ctx.project.id)
    const usage = this.#usage(ctx, term._type, base)
    // WS-B: documents outside the principal's read scope are counted but not listed
    const hiddenCount = [...usage].filter(([, u]) => !this.app.content.canReadType(ctx, u.type)).length
    const documents = [...usage].filter(([, u]) => this.app.content.canReadType(ctx, u.type)).map(([docId, u]) => {
      const d = raw.get(draftOf(docId)) ?? raw.get(docId)!
      return { id: docId, type: u.type, title: documentTitle(schema.get(u.type), d, loc) || docId, status: u.draft && u.published ? 'changed' : u.draft ? 'draft' : 'published' }
    })
    return { id: base, total: documents.length + hiddenCount, documents, ...(hiddenCount ? { hidden: hiddenCount } : {}) }
  }

  // ------------------------------------------------------------------ merge

  /**
   * Merge `source` into `target` in one transaction: every reference to the source (published and drafts, in any
   * document type, including child terms' parent refs) is rewritten to the target, duplicate picks collapse, and the
   * source is deleted (`mode: "delete"`) or kept as a redirect alias (`mode: "redirect"`, sets `mergedInto`).
   */
  merge(ctx: Ctx, input: { source: string; target: string; mode?: 'delete' | 'redirect'; dryRun?: boolean; /** TES-584 */ reviewException?: { reason: unknown } }) {
    const source = baseOf(String(input.source ?? '')), target = baseOf(String(input.target ?? ''))
    const mode = input.mode ?? 'delete'
    if (!source || !target) throw new SepareError(400, 'bad_request', 'merge needs source and target term ids')
    if (mode !== 'delete' && mode !== 'redirect') throw new SepareError(400, 'bad_request', 'mode must be "delete" or "redirect"')
    if (source === target) throw new SepareError(422, 'merge_same_term', 'Source and target are the same term')
    const raw = this.app.store.load(ctx.ds)
    const sv = { published: raw.get(source), draft: raw.get(draftOf(source)) }
    const tv = { published: raw.get(target), draft: raw.get(draftOf(target)) }
    const s = sv.draft ?? sv.published, t = tv.draft ?? tv.published
    if (!s) throw notFound(`Term ${source}`)
    if (!t) throw notFound(`Term ${target}`)
    const tax = this.taxonomy(ctx, s._type)
    if (t._type !== s._type) throw new SepareError(422, 'merge_type_mismatch', `Cannot merge a ${s._type} term into a ${t._type} term`)
    if (isObj(t.mergedInto)) throw new SepareError(422, 'merge_into_alias', `Target ${target} is itself merged into ${t.mergedInto._ref}`, { hint: `Merge into ${t.mergedInto._ref} instead` })
    assertCan(ctx.access, 'content:publish', ctx.ds.name)

    // If the target sits under the source, lift it into the source's place first so the rewrite cannot form a loop.
    const idx = buildIndex(tax.name, this.#terms(ctx, tax.name, 'drafts'))
    const targetUnderSource = ancestorIds(idx, target).includes(source)
    const sourceParent = parentOf(s)

    const mutations: Mutation[] = []
    const rewritten: { id: string; refs: number }[] = []
    const touched = new Set<string>([source, draftOf(source)])
    for (const v of [tv.published, tv.draft]) {
      if (!v) continue
      const { value, count } = rewriteRefs(stripSystem(v), source, target)
      if (targetUnderSource || parentOf(value) === target) {
        if (sourceParent && sourceParent !== target) value.parent = { _type: 'reference', _ref: sourceParent }
        else delete value.parent
      }
      mutations.push({ createOrReplace: { ...value, _id: v._id, _type: v._type } })
      rewritten.push({ id: v._id, refs: count })
      touched.add(v._id)
    }
    for (const src of this.app.content.referrers(ctx.ds, source)) {
      if (touched.has(src)) continue
      const d = raw.get(src)
      if (!d) continue
      const { value, count } = rewriteRefs(stripSystem(d), source, target)
      if (!count) continue
      mutations.push({ createOrReplace: { ...value, _id: d._id, _type: d._type } })
      rewritten.push({ id: d._id, refs: count })
      touched.add(src)
    }
    const deleted: string[] = []
    const redirected: string[] = []
    for (const v of [sv.published, sv.draft]) {
      if (!v) continue
      if (mode === 'delete') { mutations.push({ delete: { id: v._id } }); deleted.push(v._id) }
      else {
        const { value } = rewriteRefs(stripSystem(v), source, target)
        mutations.push({ createOrReplace: { ...value, _id: v._id, _type: v._type, mergedInto: { _type: 'reference', _ref: target, _weak: true } } })
        redirected.push(v._id)
      }
    }
    const docs = new Set(rewritten.map((r) => raw.get(r.id)).filter((d) => d && d._type !== tax.name).map((d) => baseOf(d!._id)))
    // 0.121: an agent's rewrite of published documents whose type has ai.requireHumanReview is refused by the write
    // pipeline (409 human_review_required). The rule stays; the dry run reports what would change and that the real
    // call needs a person, and the real call says how to get one.
    const schema = this.app.schemas.get(ctx.project.id)
    const tag = writeTag(ctx.access)
    const blocked = isAiTag(tag) && !approvalFor(tag) ? rewritten.filter((r) => !isDraftId(r.id) && requiresHumanReview(schema.get(raw.get(r.id)?._type ?? ''))).map((r) => r.id) : []
    const reviewHint = `The merge rewrites published ${[...new Set(blocked.map((id) => raw.get(id)!._type))].join(', ')} documents, which are published only after a person's review. ` +
      'A person runs it in the Studio (the term\'s menu › Merge into…), or approves this call: with an agent policy that asks before publishing (requireApproval: ["content.publish"]) the call waits in the Inbox and runs when a person approves it'
    if (blocked.length && !input.dryRun) throw new SepareError(409, 'human_review_required', `${blocked.length} published document(s) the merge rewrites are published only after a person's review`, { details: { rule: 'ai.requireHumanReview', documents: blocked }, hint: reviewHint })
    // A dry run the pipeline would refuse is the plan alone: the documents it changes, not their validation.
    const result: WriteResult = blocked.length
      ? { transactionId: null, dryRun: true, results: mutations.map((m) => ('delete' in m ? { id: (m.delete as { id: string }).id, operation: 'delete' } : { id: String(((m as { createOrReplace: Obj }).createOrReplace)._id), operation: 'update' })) } as unknown as WriteResult
      : this.app.content.mutate(ctx, mutations, { dryRun: input.dryRun, ...(input.reviewException ? { review: { exception: input.reviewException } } : {}) })
    return {
      ...result, source, target, mode, ...(blocked.length ? { humanReview: { required: true, documents: blocked, hint: reviewHint } } : {}),
      summary: {
        documents: docs.size,
        published: rewritten.filter((r) => !isDraftId(r.id) && raw.get(r.id)?._type !== tax.name).length,
        drafts: rewritten.filter((r) => isDraftId(r.id) && raw.get(r.id)?._type !== tax.name).length,
        childTerms: new Set(rewritten.filter((r) => raw.get(r.id)?._type === tax.name && baseOf(r.id) !== target).map((r) => baseOf(r.id))).size,
        references: rewritten.reduce((n, r) => n + r.refs, 0),
      },
      rewritten, deleted, redirected,
    }
  }

  // ------------------------------------------------------------------ move / reorder

  /** Re-parent and/or reorder a term among its siblings. Siblings are renumbered with gaps of 10 as needed. */
  move(ctx: Ctx, input: { id: string; parent?: string | null; index?: number; before?: string; after?: string; dryRun?: boolean }): WriteResult & { order: string[] } {
    const id = baseOf(String(input.id ?? ''))
    const raw = this.app.store.load(ctx.ds)
    const cur = raw.get(draftOf(id)) ?? raw.get(id)
    if (!cur) throw notFound(`Term ${id}`)
    const tax = this.taxonomy(ctx, cur._type)
    const terms = this.#terms(ctx, tax.name, 'drafts')
    const parent = input.parent === undefined ? parentOf(cur) : input.parent ? baseOf(input.parent) : null
    if (parent && !tax.taxonomy?.hierarchical) throw new SepareError(422, 'not_hierarchical', `${tax.name} is a flat taxonomy; terms cannot have a parent`)
    // 0.37 (K1): the move core is shared with page trees (src/tree/service.ts).
    return moveWithin(this.app, ctx, { ...input, id, type: tax.name, cur, docs: terms, parent, sort: this.#sortKey(ctx), noun: 'term', cycleCode: 'term_cycle', depthCode: 'max_depth' })
  }

  // ------------------------------------------------------------------ import / export

  /**
   * Bulk create/update by code, slug or id. Accepts CSV text or JSON rows. Columns: code, slug, title (or
   * title.<locale>), description(.<locale>), parent (parent code, slug or id), order, plus extra scalar fields.
   * Rows with errors are reported; nothing is written while there are errors unless `skipErrors` is set.
   */
  import(ctx: Ctx, name: string, input: { csv?: string; rows?: Obj[]; dryRun?: boolean; publish?: boolean; skipErrors?: boolean }): ImportReport {
    const tax = this.taxonomy(ctx, name)
    const locales = ctx.project.settings.i18n.languages.map((l) => l.id)
    const defaultLocale = ctx.project.settings.i18n.defaultLanguage
    const localized = !!tax.fields.find((f) => f.name === 'title')?.localized
    const hierarchical = !!tax.taxonomy?.hierarchical
    const custom = new Map(tax.fields.filter((f) => !['title', 'slug', 'code', 'description', 'parent', 'order', 'mergedInto'].includes(f.name)).map((f) => [f.name, f]))
    const errors: ImportIssue[] = [], warnings: ImportIssue[] = []
    // TES-584: terms a review rule covers are imported as drafts unless the caller asks to publish them.
    const publish = input.publish ?? (can(ctx.access, 'content:publish', ctx.ds.name) && !this.app.reviews.covering(ctx, tax.name).length)
    if (publish && !can(ctx.access, 'content:publish', ctx.ds.name)) throw forbidden('content:publish')
    assertDatasetWritable(this.app.admin, ctx.project.id, ctx.ds.name) // TES-744: 409 dataset_frozen like every write (dry runs too)

    // 1. Rows → term inputs.
    let records: { row: number; rec: Obj }[]
    if (typeof input.csv === 'string') {
      const { header, records: recs } = csvRecords(input.csv)
      if (!header.length) throw new SepareError(400, 'bad_request', 'CSV is empty', { hint: 'First row: code,slug,title,parent' })
      for (const h of header) {
        const [base, loc] = splitCol(h)
        if (!['id', 'code', 'slug', 'title', 'description', 'parent', 'order'].includes(base) && !custom.has(base)) warnings.push({ row: 1, column: h, message: `Unknown column "${h}" is ignored` })
        else if (loc && !locales.includes(loc)) errors.push({ row: 1, column: h, message: `Unknown locale "${loc}" (project locales: ${locales.join(', ')})` })
      }
      records = recs.map((rec, i) => ({ row: i + 2, rec }))
    } else if (Array.isArray(input.rows)) records = input.rows.map((rec, i) => ({ row: i + 1, rec: isObj(rec) ? rec : {} }))
    else throw new SepareError(400, 'bad_request', 'Send { csv: "<text>" } or { rows: [{ code, slug, title, parent }] }')
    if (records.length > 5000) throw new SepareError(413, 'too_large', 'At most 5000 terms per import')

    interface Planned { row: number; id: string | null; existing: Doc | null; data: Obj; parentKey: string | null; title: string }
    const raw = this.app.store.load(ctx.ds)
    const resolve = termResolver(() => raw.values(), defaultLocale)
    const planned: Planned[] = []
    const fileKeys = new Map<string, number>() // code/slug/id → planned index
    const usedIds = new Set([...raw.keys()].map(baseOf))
    for (const { row, rec } of records) {
      const rowErr = (column: string | undefined, message: string) => errors.push({ row, column, message })
      const data: Obj = {}
      const title: Obj = {}
      const description: Obj = {}
      let parentKey: string | null = null
      let id: string | null = null
      for (const [col, v] of Object.entries(rec)) {
        if (v === undefined || v === null || v === '') continue
        const [base, loc] = splitCol(col)
        if (base === 'title' || base === 'description') {
          const target = base === 'title' ? title : description
          if (isObj(v)) Object.assign(target, v)
          else target[loc ?? defaultLocale] = String(v)
        } else if (base === 'code') data.code = String(v)
        else if (base === 'slug') data.slug = { _type: 'slug', current: termSlug(String(isObj(v) ? v.current : v)) }
        else if (base === 'id') id = baseOf(String(v))
        else if (base === 'parent') parentKey = isObj(v) ? String(v._ref ?? v.code ?? v.slug ?? '') : String(v)
        else if (base === 'order') {
          const n = Number(v)
          if (Number.isFinite(n)) data.order = n
          else rowErr(col, `order must be a number, got "${v}"`)
        } else if (custom.has(base)) {
          const f = custom.get(base)!
          const cv = coerce(f, v)
          if (cv === undefined) rowErr(col, `Cannot read "${v}" as ${f.type}`)
          else data[base] = f.localized && !isObj(cv) ? { [loc ?? defaultLocale]: cv } : cv
        }
      }
      for (const k of Object.keys(title)) if (!locales.includes(k)) rowErr(`title.${k}`, `Unknown locale "${k}"`)
      if (Object.keys(title).length) data.title = localized ? title : title[defaultLocale] ?? Object.values(title)[0]
      if (Object.keys(description).length) data.description = localized ? description : description[defaultLocale] ?? Object.values(description)[0]
      // Match an existing term: explicit id, then code, then slug. TES-744: a row with only a title matches by the slug
      // the title generates (as the term's own slug was made), so a title-only CSV updates instead of duplicating.
      const keys = [id, data.code as string | undefined, (data.slug as Obj | undefined)?.current as string | undefined].filter((k): k is string => !!k)
      const sentTitle = String(localeValue(data.title, defaultLocale, defaultLocale) ?? '')
      const byTitle = !keys.length && sentTitle ? slugKey(sentTitle) : ''
      if (byTitle && resolve(name, byTitle)) keys.push(byTitle)
      const existingId = keys.map((k) => resolve(name, k)).find(Boolean) ?? null
      const existing = existingId ? raw.get(draftOf(existingId)) ?? raw.get(existingId) ?? null : null
      // Localized values merge into the existing locale map, so a file with only some locales never drops the others.
      if (existing) for (const [k, val] of Object.entries(data)) if (isObj(val) && !val._type && isObj(existing[k]) && !existing[k]._type) data[k] = { ...existing[k], ...val }
      const titleText = String(localeValue(data.title ?? existing?.title, defaultLocale, defaultLocale) ?? '')
      if (!existing && !titleText) rowErr('title', 'Title is required for new terms')
      if (parentKey && !hierarchical) rowErr('parent', `${name} is a flat taxonomy; remove the parent column`)
      for (const k of keys) {
        if (fileKeys.has(k)) rowErr(k === data.code ? 'code' : 'slug', `"${k}" appears twice in this file (also row ${planned[fileKeys.get(k)!].row})`)
      }
      const p: Planned = { row, id: existingId, existing, data, parentKey, title: titleText }
      for (const k of keys) fileKeys.set(k, planned.length)
      if (!existing && titleText) {
        // Readable, stable ids for new terms: <taxonomy>-<code|slug|title>.
        const stem = `${name}-${slugBase(String(data.code ?? (data.slug as Obj | undefined)?.current ?? titleText)) || 'term'}`.slice(0, 100) // TES-750: ids stay ASCII
        let nid = stem
        for (let n = 2; usedIds.has(nid); n++) nid = `${stem}-${n}`
        usedIds.add(nid)
        p.id = nid
        fileKeys.set(nid, planned.length)
        if (!data.slug) fileKeys.set(slugKey(titleText), planned.length)
      }
      planned.push(p)
    }
    // 2. Parents: a key from this file, or an existing term.
    for (const p of planned) {
      if (!p.parentKey) continue
      const inFile = fileKeys.get(p.parentKey) ?? fileKeys.get(slugKey(p.parentKey))
      const pid = inFile !== undefined ? planned[inFile].id : resolve(name, p.parentKey)
      if (!pid) errors.push({ row: p.row, column: 'parent', message: `Parent "${p.parentKey}" is neither in this file nor an existing ${name} term` })
      else if (pid === p.id) errors.push({ row: p.row, column: 'parent', message: 'A term cannot be its own parent' })
      else p.data.parent = { _type: 'reference', _ref: pid }
    }

    // 3. Plan mutations.
    const badRows = new Set(errors.map((e) => e.row))
    const rows: ImportRowReport[] = []
    const mutations: Mutation[] = []
    const rowOfDoc = new Map<string, number>()
    for (const p of planned) {
      const report: ImportRowReport = { row: p.row, action: 'skip', id: p.id, code: p.data.code as string | undefined, slug: (p.data.slug as Obj | undefined)?.current as string | undefined, title: p.title, parent: (p.data.parent as Obj | undefined)?._ref as string ?? null }
      rows.push(report)
      if (badRows.has(p.row) || !p.id) continue
      if (!p.existing) {
        report.action = 'create'
        const docId = publish ? p.id : draftOf(p.id)
        mutations.push({ createOrReplace: { ...p.data, _id: docId, _type: name } })
        rowOfDoc.set(docId, p.row)
        continue
      }
      const versions = [raw.get(p.id), raw.get(draftOf(p.id))].filter((d): d is Doc => !!d)
      const changed = versions.some((v) => Object.entries(p.data).some(([k, val]) => JSON.stringify(normalizeCmp(v[k])) !== JSON.stringify(normalizeCmp(val))))
      if (!changed) { report.action = 'unchanged'; continue }
      report.action = 'update'
      if (publish) {
        for (const v of versions) { mutations.push({ patch: { id: v._id, set: p.data } }); rowOfDoc.set(v._id, p.row) }
      } else {
        const base = raw.get(draftOf(p.id)) ?? raw.get(p.id)!
        mutations.push({ createOrReplace: { ...stripSystem(base), ...p.data, _id: draftOf(p.id), _type: name } })
        rowOfDoc.set(draftOf(p.id), p.row)
      }
    }
    const count = (a: ImportRowReport['action']) => rows.filter((r) => r.action === a).length
    const report: ImportReport = { dryRun: !!input.dryRun, transactionId: null, created: count('create'), updated: count('update'), unchanged: count('unchanged'), skipped: count('skip'), rows, errors, warnings }
    // TES-744: a real run that writes nothing because of errors is an error (it answered 200 with dryRun: true).
    if (errors.length && !input.skipErrors) {
      if (input.dryRun) return report
      throw importFailed(report, errors)
    }
    if (!mutations.length) return report
    // 4. Run through the pipeline (dry run for previews): validation errors are mapped back to rows.
    try {
      const r = this.app.content.mutate(ctx, mutations, { dryRun: input.dryRun, strict: true })
      report.transactionId = input.dryRun ? null : r.transactionId
      for (const v of r.validation) for (const w of v.warnings as { path: string; message: string; code: string }[]) {
        if (w.code !== 'missing_translation') warnings.push({ row: rowOfDoc.get(v.id) ?? 0, column: w.path, message: w.message })
      }
    } catch (e) {
      // TES-744: only validation is a row's problem; a frozen dataset, a lock or a permission is the request's (its own status).
      if (!(e instanceof SepareError) || e.code !== 'validation_failed') throw e
      const details = Array.isArray(e.details) ? (e.details as { documentId?: string; path?: string; message: string }[]) : []
      if (details.length) for (const d of details) errors.push({ row: rowOfDoc.get(d.documentId ?? '') ?? 0, column: d.path, message: d.message })
      else errors.push({ row: 0, message: e.message })
      report.dryRun = true
      report.transactionId = null
      for (const r of rows) if (errors.some((x) => x.row === r.row)) r.action = 'skip'
      report.created = count('create'); report.updated = count('update'); report.skipped = count('skip')
      if (!input.dryRun) { report.dryRun = false; report.created = 0; report.updated = 0; throw importFailed(report, errors) }
    }
    return report
  }

  /** Terms as CSV (spreadsheet friendly, one column per locale) or JSON, depth-first in display order. */
  export(ctx: Ctx, name: string, opts: { format?: 'csv' | 'json'; perspective?: 'drafts' | 'published' } = {}) {
    const { taxonomy, terms } = this.tree(ctx, name, { perspective: opts.perspective })
    const locales = ctx.project.settings.i18n.languages.map((l) => l.id)
    const t = this.taxonomy(ctx, name)
    const localized = !!t.fields.find((f) => f.name === 'title')?.localized
    const byId = new Map(terms.map((x) => [x.id, x]))
    const parentKey = (id: string | null) => { const p = id ? byId.get(id) : undefined; return p ? p.code ?? p.slug ?? p.id : '' }
    const rows = terms.filter((x) => !x.mergedInto)
    if (opts.format === 'json') {
      const body = rows.map((x) => ({ id: x.id, code: x.code ?? undefined, slug: x.slug ?? undefined, title: x.title, description: x.description ?? undefined,
        ...(taxonomy.hierarchical ? { parent: parentKey(x.parent) || null } : {}), order: x.order ?? undefined, ...x.fields }))
      return { filename: `${name}.json`, contentType: 'application/json; charset=utf-8', body: JSON.stringify(body, null, 2) + '\n' }
    }
    const loc = (base: string) => (localized ? locales.map((l) => `${base}.${l}`) : [base])
    const header = ['code', 'slug', ...loc('title'), ...(taxonomy.hierarchical ? ['parent'] : []), ...loc('description'), 'order', ...taxonomy.fields]
    const records = rows.map((x) => {
      const r: Obj = { code: x.code, slug: x.slug, parent: parentKey(x.parent), order: x.order }
      for (const [base, v] of [['title', x.title], ['description', x.description]] as const) {
        if (localized) for (const l of locales) r[`${base}.${l}`] = isObj(v) ? v[l] : l === ctx.project.settings.i18n.defaultLanguage ? v : undefined
        else r[base] = localeValue(v, ctx.project.settings.i18n.defaultLanguage, ctx.project.settings.i18n.defaultLanguage)
      }
      for (const f of taxonomy.fields) r[f] = x.fields[f]
      return r
    })
    return { filename: `${name}.csv`, contentType: 'text/csv; charset=utf-8', body: '﻿' + toCsv(header, records) }
  }
}

/** "title.sk", "title_sk", "title:sk", "title (sk)" → ["title", "sk"]. */
function splitCol(col: string): [string, string | undefined] {
  const m = /^([a-zA-Z][a-zA-Z0-9_]*?)(?:[._:]([a-z]{2,3}(?:-[A-Za-z]{2,4})?)|\s*\(([a-z]{2,3})\))?$/.exec(col.trim())
  if (!m) return [col.trim().toLowerCase(), undefined]
  const base = ['id', 'code', 'slug', 'title', 'description', 'parent', 'order'].includes(m[1].toLowerCase()) ? m[1].toLowerCase() : m[1]
  return [base, m[2] ?? m[3]]
}

function coerce(f: FieldDef, v: unknown): unknown {
  if (typeof v !== 'string') return v
  switch (f.type) {
    case 'number': { const n = Number(v.replace(',', '.')); return Number.isFinite(n) ? n : undefined }
    case 'boolean': return /^(true|1|yes|y|ano|áno|x)$/i.test(v) ? true : /^(false|0|no|n|nie|ne)$/i.test(v) ? false : undefined
    default: return SCALAR.has(f.type) ? v : (() => { try { return JSON.parse(v) } catch { return undefined } })()
  }
}

const normalizeCmp = (v: unknown) => (isObj(v) && v._type === 'reference' ? v._ref : isObj(v) && v._type === 'slug' ? v.current : v)

function stripSystem(d: Obj): Obj {
  const { _rev: _r, _updatedAt: _u, _createdAt: _c, _originalId: _o, ...rest } = clone(d)
  return rest
}

/** Deep-rewrites `{_ref: from}` → `{_ref: to}`; arrays drop the duplicates this creates. */
function rewriteRefs(doc: Obj, from: string, to: string): { value: Obj; count: number } {
  let count = 0
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      let hit = false
      const mapped = v.map((x) => { const before = count; const y = walk(x); if (count !== before) hit = true; return y })
      if (!hit) return mapped
      const seen = new Set<string>()
      return mapped.filter((x) => {
        if (!isObj(x) || x._ref !== to || Object.keys(x).some((k) => !['_ref', '_type', '_key', '_weak'].includes(k))) return true
        if (seen.has(to)) return false
        seen.add(to)
        return true
      })
    }
    if (isObj(v)) {
      const out: Obj = {}
      for (const [k, x] of Object.entries(v)) out[k] = walk(x)
      if (out._ref === from) { out._ref = to; count++ }
      return out
    }
    return v
  }
  const value = walk(doc) as Obj
  return { value, count }
}

const services = new WeakMap<App, TaxonomyService>()
export function taxonomyService(app: App): TaxonomyService {
  let s = services.get(app)
  if (!s) services.set(app, (s = new TaxonomyService(app)))
  return s
}
