// TES-009: content source maps. Maps values in a query result back to the document field they came from, so a website
// can mark rendered text (stega or data-separe attributes) and the Studio can open the right field on click.
//
// The evaluator is not instrumented: the map is derived from the result and the view the query ran on.
//  - The query runs once more with every projection extended by the `_id` and `_type` of the value it projects
//    (hidden keys), so `*[_type == "post"]{title}` still knows which document each object came from.
//  - An object with `_id` (+ `_type`) of a document in the view starts a document context.
//  - Keys and array items that line up with the document (same key, same `_key`, same index) map structurally.
//  - Other strings (renamed keys, `author->name`, `separe::locale(title, $lang)`) are found by value in the context
//    document, then in the documents it references. Computed strings (concatenations, functions) have no mapping.
import { evaluate, type DatasetView, type Doc, type EvalEnv } from './evaluate.ts'
import type { Node } from './parser.ts'
import { prepareQuery, queryBudget } from './index.ts'
import { eachRef, isObj, type Obj } from '../lib/json.ts'
import { formatResultPath } from '../../sdk/stega.js' // TES-315 (S6): the result-path format the SDK's stega encoder reads

interface SourceMapDocument { _id: string; _type: string }
interface SourceMapping { document: number; path: number }
export interface ResultSourceMap {
  documents: SourceMapDocument[]
  /** Field paths inside documents: `title`, `title.en`, `body[_key=="a1"].children[_key=="s1"].text`, `tags[2]`. */
  paths: string[]
  /** Result path (`$[0].title`, `$.author.name`, `$['odd key']`) → document + path indexes. */
  mappings: Record<string, SourceMapping>
}

type Seg = string | number | { key: string }

/** System keys that are not content (never mapped, never searched). */
const ID_KEY = '$$separe_id'
const TYPE_KEY = '$$separe_type'
const SYSTEM = new Set([ID_KEY, TYPE_KEY, '_id', '_type', '_rev', '_createdAt', '_updatedAt', '_originalId', '_key', '_ref', '_weak', '_strengthenOnPublish', '_sites', '_lang', '_translationOf', '_syncUnlinked'])
const MAX_MAPPINGS = 20_000

function formatDocPath(segs: Seg[]): string {
  let out = ''
  for (const s of segs) {
    if (typeof s === 'number') out += `[${s}]`
    else if (typeof s === 'string') out += out ? `.${s}` : s
    else out += `[_key==${JSON.stringify(s.key)}]`
  }
  return out
}

interface Ctx { doc: Doc; path: Seg[] | null; value: unknown }

/** String leaves of a document by value (memoized per document object; documents are immutable per generation). */
const leafIndex = new WeakMap<object, Map<string, Seg[][]>>()
function leavesOf(doc: Doc): Map<string, Seg[][]> {
  let idx = leafIndex.get(doc)
  if (idx) return idx
  idx = new Map()
  const walk = (v: unknown, path: Seg[], depth: number) => {
    if (depth > 24) return
    if (typeof v === 'string') {
      if (!v) return
      let l = idx!.get(v)
      if (!l) idx!.set(v, (l = []))
      if (l.length < 8) l.push(path)
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, [...path, isObj(x) && typeof x._key === 'string' ? { key: x._key } : i], depth + 1))
    } else if (isObj(v)) {
      for (const k in v) if (!SYSTEM.has(k)) walk(v[k], [...path, k], depth + 1)
    }
  }
  walk(doc, [], 0)
  leafIndex.set(doc, idx)
  return idx
}

function refsOf(doc: Doc): string[] {
  const out = new Set<string>()
  eachRef(doc, (r) => { out.add(r._ref) }, { maxDepth: 24, stop: () => out.size > 50 })
  return [...out]
}

const lastField = (segs: Seg[]): string | undefined => { for (let i = segs.length - 1; i >= 0; i--) if (typeof segs[i] === 'string') return segs[i] as string; return undefined }

export function buildSourceMap(result: unknown, view: DatasetView): ResultSourceMap {
  const documents: SourceMapDocument[] = []
  const docIndex = new Map<string, number>()
  const paths: string[] = []
  const pathIndex = new Map<string, number>()
  const mappings: Record<string, SourceMapping> = {}
  let count = 0

  const docOf = (v: unknown): Doc | undefined => {
    if (!isObj(v)) return undefined
    const id = typeof v[ID_KEY] === 'string' ? v[ID_KEY] : v._id
    const type = typeof v[TYPE_KEY] === 'string' ? v[TYPE_KEY] : v._type
    if (typeof id !== 'string') return undefined
    const d = view.byId(id) ?? (typeof v._originalId === 'string' ? view.byId(v._originalId) : undefined)
    return d && (typeof type !== 'string' || type === d._type) ? d : undefined
  }
  const map = (resultPath: (string | number)[], doc: Doc, path: Seg[]) => {
    if (!path.length || count >= MAX_MAPPINGS) return
    let di = docIndex.get(doc._id)
    if (di === undefined) { di = documents.length; documents.push({ _id: doc._id, _type: doc._type }); docIndex.set(doc._id, di) }
    const p = formatDocPath(path)
    let pi = pathIndex.get(p)
    if (pi === undefined) { pi = paths.length; paths.push(p); pathIndex.set(p, pi) }
    mappings[formatResultPath(resultPath)] = { document: di, path: pi }
    count++
  }
  /** Find a string by value: in the context document (preferring a path ending in `key`), then in referenced documents. */
  const search = (value: string, ctx: Ctx, key: string | undefined): { doc: Doc; path: Seg[] } | null => {
    const pick = (doc: Doc) => {
      const hits = leavesOf(doc).get(value)
      if (!hits?.length) return null
      return { doc, path: (key && hits.find((h) => lastField(h) === key)) || hits[0] }
    }
    const own = pick(ctx.doc)
    if (own) return own
    for (const id of refsOf(ctx.doc)) {
      const d = view.byId(id)
      const hit = d && pick(d)
      if (hit) return hit
    }
    return null
  }

  const walk = (v: unknown, rp: (string | number)[], ctx: Ctx | null, key: string | undefined, depth: number) => {
    if (depth > 64 || count >= MAX_MAPPINGS) return
    const doc = docOf(v)
    if (doc) ctx = { doc, path: [], value: doc }
    if (typeof v === 'string') {
      if (!ctx || !v) return
      if (ctx.path && ctx.value === v) return map(rp, ctx.doc, ctx.path)
      // A localized value picked by separe::locale() (or coalesce) from an aligned `{ en, sk }` object.
      if (ctx.path && isObj(ctx.value)) {
        const lang = Object.keys(ctx.value).find((k) => !k.startsWith('_') && (ctx!.value as Obj)[k] === v)
        if (lang) return map(rp, ctx.doc, [...ctx.path, lang])
      }
      const hit = search(v, ctx, key)
      if (hit) map(rp, hit.doc, hit.path)
      return
    }
    if (typeof v === 'number' || typeof v === 'boolean') {
      if (ctx?.path && ctx.value === v) map(rp, ctx.doc, ctx.path)
      return
    }
    if (Array.isArray(v)) {
      if (ctx?.path && ctx.path.length && Array.isArray(ctx.value)) map(rp, ctx.doc, ctx.path)
      v.forEach((item, i) => {
        let child: Ctx | null = ctx ? { doc: ctx.doc, path: null, value: undefined } : null
        if (ctx?.path && Array.isArray(ctx.value)) {
          const arr = ctx.value as unknown[]
          const k = isObj(item) && typeof item._key === 'string' ? item._key : null
          const at = k !== null ? arr.findIndex((x) => isObj(x) && x._key === k) : i
          if (at >= 0 && at < arr.length) child = { doc: ctx.doc, path: [...ctx.path, k !== null ? { key: k } : at], value: arr[at] }
        }
        walk(item, [...rp, i], child, key, depth + 1)
      })
      return
    }
    if (isObj(v)) {
      if (ctx?.path && ctx.path.length && isObj(ctx.value) && !docOf(v)) map(rp, ctx.doc, ctx.path)
      for (const k of Object.keys(v)) {
        if (SYSTEM.has(k)) continue
        let child: Ctx | null = ctx ? { doc: ctx.doc, path: null, value: undefined } : null
        if (ctx?.path && isObj(ctx.value) && Object.hasOwn(ctx.value, k)) child = { doc: ctx.doc, path: [...ctx.path, k], value: (ctx.value as Obj)[k] }
        walk(v[k], [...rp, k], child, k, depth + 1)
      }
    }
  }
  walk(result, [], null, undefined, 0)
  return { documents, paths, mappings }
}

/** A copy of the AST whose projections also return the projected value's `_id` and `_type` under hidden keys. */
function withIdentity(n: unknown): unknown {
  if (Array.isArray(n)) return n.map(withIdentity)
  if (!isObj(n)) return n
  const out: Obj = {}
  for (const k in n) out[k] = withIdentity(n[k])
  if (out.t === 'project' && isObj(out.obj) && Array.isArray(out.obj.entries)) {
    out.obj = { ...out.obj, entries: [...out.obj.entries, { key: ID_KEY, e: { t: 'attr', base: null, name: '_id' } }, { key: TYPE_KEY, e: { t: 'attr', base: null, name: '_type' } }] }
  }
  return out
}
const augmented = new WeakMap<Node, Node>()

/**
 * The source map of `query` over `view`: evaluates the query once more with identity-carrying projections (same
 * params, env and evaluation budget as the query itself) and maps the result. Result paths match the plain result.
 */
export function sourceMapFor(query: string, view: DatasetView, params: Record<string, unknown>, env: Omit<EvalEnv, 'data' | 'params' | 'now' | 'budget'> = {}): ResultSourceMap {
  const { ast } = prepareQuery(query)
  let aug = augmented.get(ast)
  if (!aug) augmented.set(ast, (aug = withIdentity(ast) as Node))
  const limit = queryBudget()
  const result = evaluate(aug, { ...env, data: view, params, now: new Date().toISOString(), budget: limit > 0 ? { left: limit, limit } : undefined })
  return buildSourceMap(result, view)
}
