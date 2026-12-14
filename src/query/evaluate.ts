// GROQ-lite evaluator. Runs over an in-memory dataset snapshot provided by the store.
import type { Node } from './parser.ts'
import { QueryError } from './lexer.ts'
import { groqAncestors, groqDescendants, groqPath } from '../taxonomy/hierarchy.ts'
import { visibleItems } from '../schema/pagebuilder.ts'
import { localeValue, translationOf, translationsOf } from './i18n.ts' // WS-C
import { linkHref } from '../schema/fields/shared/link.ts' // WS-L
import { parseDate } from '../schema/fields/shared/values.ts' // TES-613
import { toGeo, latLng, geoDistance, geoContains, geoIntersects, geoWork } from './geo.ts' // TES-021
import { changedAny, changedOnly, type DeltaContext } from './delta.ts' // TES-021
import { imageUrl } from './image-url.ts' // TES-296
import { imageAlt } from './image-alt.ts' // OO
import { videoSrc, videoPoster, videoTracks } from './video.ts' // TES-386
import { isoInZone } from './zone.ts' // 0.93 (TES-482)
import { eachRef, isObj, stableStringify, type Obj } from '../lib/json.ts'
import { IncrementalMiss, patchList, type ViewDelta } from './views.ts' // TES-735

export type Doc = Record<string, unknown> & { _id: string; _type: string }

export interface DatasetView {
  all(): Doc[]
  byType(type: string): Doc[]
  byId(id: string): Doc | undefined
}

export interface EvalEnv {
  data: DatasetView
  params: Record<string, unknown>
  now: string
  /** 0.93 (TES-482): the project's time zone (IANA), for separe::now(); unset: UTC. */
  timeZone?: string | null
  /** Used by separe::locale() as the fallback locale. */
  defaultLocale?: string
  /** WS-C: per-locale fallback chains, e.g. { sk: ["cs", "en"] } (tried before defaultLocale). */
  fallbacks?: Record<string, string[]>
  /** WS-K: separe::url(ref, $lang, $site?) — the current path of a routed document (null when it has none). */
  urlOf?: (ref: unknown, lang: unknown, site?: unknown) => string | null
  /** WS-S (TES-216): evaluation budget (steps + elements produced); exceeding it fails the query. */
  budget?: { left: number; limit: number }
  /**
   * TES-021: `$identity` and `identity()`: the id of the principal running the query (null for anonymous readers).
   * Undefined where no principal is bound (internal evaluation): `$identity` is then null.
   */
  identity?: string | null
  /**
   * TES-483: `->` on a user reference ({ _type: "userRef", id }): the public profile of that person, or null. Unset
   * where no profile source is bound (the client-side evaluator, the profiles module off): the reference stays null.
   */
  userProfile?: (userId: string) => Doc | null
  /** TES-021: before()/after()/delta::* — only set where a change is evaluated (webhook filters and projections). */
  delta?: DeltaContext
}

/** Charge `n` units against the query budget. */
function charge(env: EvalEnv, n: number) {
  const b = env.budget
  if (!b) return
  b.left -= n
  if (b.left < 0) throw new QueryError(`Query is too expensive (more than ${b.limit.toLocaleString('en')} evaluation steps). Filter by _type/_id first, add a slice like [0...100], or avoid nested *[...] per result.${BUILD_NOTES.get(env) ?? ''}`, -1, 'query_too_expensive')
}

/**
 * TES-570: the indexes a view builds lazily for filters (the value, reverse-reference and token indexes below) are the
 * server's work, shared by every later query of that dataset version. A build is not charged to the query that
 * triggers it; the query is charged for its lookups and for the candidates it reads. A build runs to the end inside
 * the request that needs it, before any other request is served (evaluation is synchronous), so queries that arrive
 * meanwhile find the index built and never start a second build of it. What bounds builds instead of the budget:
 *  - each index is built at most once per view (one dataset version, perspective and read scope);
 *  - a view holds at most MATCH_INDEXES token and EQ_INDEXES value indexes; past them, queries scan;
 *  - the token indexes of a view may take INDEX_BUILD_FACTOR times the query budget in all (documents read plus
 *    words; about 14 bytes of heap each): a build that would pass it stops, the view remembers the refusal, so that
 *    index is not tried again for the dataset version, and the query scans, charged as usual (when the scan runs over
 *    the budget, the error says that the index was not built). A stopped build counts too, so the work and memory of
 *    all token builds of a view stay within the allowance;
 *  - anonymous callers pay the time of a build from their network's query time (TES-601, src/server/routes/data.ts).
 * A token or reference index is built on its second use in a view, or on the first when the documents it covers are
 * at least INDEX_FIRST_USE_DOCS: the scan it replaces costs about as much as building it (and a `match` scan of
 * 500,000 articles runs over the default budget). Value indexes wait for the second use (see eqLookup).
 */
const INDEX_BUILD_FACTOR = 4
const INDEX_FIRST_USE_DOCS = 10_000
const EQ_INDEXES = 32
const BUILD_NOTES = new WeakMap<EvalEnv, string>()
let indexBuilds = 0
/** Test hook: the number of indexes built so far in this process. */
export function indexBuildCount(): number { return indexBuilds }
const buildNow = (uses: number, docs: number): boolean => uses >= 2 || docs >= INDEX_FIRST_USE_DOCS
/** The steps the token index builds of one view may take: INDEX_BUILD_FACTOR times the query's budget (no budget: no limit). */
const buildLimit = (env: EvalEnv): number => (env.budget ? env.budget.limit * INDEX_BUILD_FACTOR : Infinity)

interface Scope { value: unknown; parent: Scope | null }

export function evaluate(node: Node, env: EvalEnv): unknown {
  return ev(node, { value: null, parent: null }, env)
}

/** Evaluate with `@` bound to `value` and `^`, `^.^`… bound to `parents` (innermost first). */
export function evaluateIn(node: Node, env: EvalEnv, value: unknown, parents: unknown[] = []): unknown {
  let scope: Scope | null = null
  for (let i = parents.length - 1; i >= 0; i--) scope = { value: parents[i], parent: scope }
  return ev(node, { value, parent: scope }, env)
}

function ev(n: Node, s: Scope, env: EvalEnv): unknown {
  charge(env, 1)
  switch (n.t) {
    case 'lit': return n.v
    case 'everything': { const all = env.data.all(); charge(env, all.length); return all }
    case 'this': return s.value
    case 'parent': {
      let cur: Scope | null = s
      for (let i = 0; i < n.n && cur; i++) cur = cur.parent
      return cur ? cur.value : null
    }
    case 'param': {
      if (n.name === 'identity' && (env.identity !== undefined || !('identity' in env.params))) return env.identity ?? null // TES-021: bound by the server
      if (!(n.name in env.params)) throw Object.assign(new QueryError(`Missing parameter $${n.name}`), { reason: { kind: 'missing_param' as const, name: n.name } })
      return env.params[n.name]
    }
    case 'attr': {
      const base = n.base === null ? s.value : ev(n.base, s, env)
      return getAttr(base, n.name)
    }
    case 'array': {
      const out: unknown[] = []
      for (const it of n.items) {
        const v = ev(it.e, s, env)
        if (it.spread) { if (Array.isArray(v)) { charge(env, v.length); for (const x of v) out.push(x) } } // not push(...v): a large list overflows the stack as arguments
        else out.push(v)
      }
      return out
    }
    case 'object': return project(n, s, env)
    case 'project': {
      const base = ev(n.base, s, env)
      if (Array.isArray(base)) return base.map((el) => project(n.obj, { value: el, parent: s }, env))
      if (isObj(base)) return project(n.obj, { value: base, parent: s }, env)
      return null
    }
    case 'filter': {
      if (OPTIMIZE && n.base.t === 'everything') { const hit = correlatedFilter(n, s, env); if (hit) return hit }
      const c = n.base.t === 'everything' ? indexedCandidates(n.cond, s, env) : null
      const base = c ? c.docs : ev(n.base, s, env)
      if (!Array.isArray(base)) return null
      if (c) charge(env, base.length)
      return base.filter((el) => evCond(n.cond, c?.known ?? null, { value: el, parent: s }, env) === true)
    }
    case 'element': {
      if (OPTIMIZE && n.base.t === 'filter') {
        // WS-X: `*[cond][i]` stops at the (i+1)th match instead of filtering everything.
        const idx = constNum(n.index, env)
        if (idx !== undefined && Number.isInteger(idx) && idx >= 0) {
          const first = filterFirst(n.base, s, env, idx + 1)
          if (first !== undefined) return first === null ? null : first[idx] ?? null
        }
      }
      if (OPTIMIZE && n.base.t === 'order') {
        const idx = constNum(n.index, env)
        if (idx !== undefined && Number.isInteger(idx) && idx >= 0) {
          const top = orderTop(n.base, s, env, idx + 1)
          if (top !== undefined) return top === null ? null : top[idx] ?? null
        }
      }
      const base = ev(n.base, s, env)
      const idx = ev(n.index, s, env)
      if (!Array.isArray(base) || typeof idx !== 'number') return null
      const i = idx < 0 ? base.length + idx : idx
      return base[i] ?? null
    }
    case 'slice': {
      if (OPTIMIZE && n.base.t === 'filter') {
        // WS-X: `*[cond][a...b]` without order stops after b matches (a page of a filter used to filter everything).
        const from = constNum(n.from, env)
        const to = constNum(n.to, env)
        if (from !== undefined && to !== undefined && from >= 0 && Number.isInteger(from) && Number.isInteger(to) && to >= 0) {
          const end = n.inclusive ? to + 1 : to
          const first = filterFirst(n.base, s, env, end)
          if (first !== undefined) return first === null ? null : first.slice(from, end)
        }
      }
      if (OPTIMIZE && n.base.t === 'order') {
        const from = constNum(n.from, env)
        const to = constNum(n.to, env)
        if (from !== undefined && to !== undefined && from >= 0 && Number.isInteger(to) && to >= 0) {
          const top = orderTop(n.base, s, env, n.inclusive ? to + 1 : to)
          if (top !== undefined) return top === null ? null : top.slice(from, n.inclusive ? to + 1 : to)
        }
      }
      const base = ev(n.base, s, env)
      const from = ev(n.from, s, env)
      const to = ev(n.to, s, env)
      if (!Array.isArray(base) || typeof from !== 'number' || typeof to !== 'number') return null
      // TES-616: negative bounds count from the end before the inclusive end moves by one (`[0..-1]` is the whole
      // array; `slice(0, -1 + 1)` was empty).
      const start = from < 0 ? base.length + from : from
      const end = (to < 0 ? base.length + to : to) + (n.inclusive ? 1 : 0)
      return base.slice(Math.max(0, start), Math.max(0, end))
    }
    case 'flat': {
      const base = ev(n.base, s, env)
      if (!Array.isArray(base)) return null
      charge(env, base.length)
      return base.flatMap((v) => (Array.isArray(v) ? v : [v]))
    }
    case 'deref': {
      const base = ev(n.base, s, env)
      if (Array.isArray(base)) return base.map((v) => deref(v, env))
      return deref(base, env)
    }
    case 'order': {
      if (OPTIMIZE) { const hit = sortedFilter(n, s, env, Infinity); if (hit) return hit }
      const base = ev(n.base, s, env)
      if (!Array.isArray(base)) return null
      charge(env, base.length * Math.max(1, Math.ceil(Math.log2(base.length + 1))))
      const keyed = base.map((el) => ({ el, keys: n.terms.map((t) => ev(t.e, { value: el, parent: s }, env)) }))
      keyed.sort((a, b) => compareKeys(n, a.keys, b.keys))
      return keyed.map((k) => k.el)
    }
    case 'not': {
      const v = ev(n.e, s, env)
      return typeof v === 'boolean' ? !v : null
    }
    case 'neg': {
      const v = ev(n.e, s, env)
      return typeof v === 'number' ? -v : null
    }
    case 'score': {
      // TES-021: like GROQ's score(): every element gets `_score` (its previous _score plus the scoring expressions);
      // nothing is removed or reordered (follow with `| order(_score desc)`, filter with `[_score > 0]`).
      const base = ev(n.base, s, env)
      if (!Array.isArray(base)) return null
      charge(env, base.length * n.args.length)
      return base.map((el) => {
        if (!isObj(el)) return el
        let total = typeof el._score === 'number' ? el._score : 0
        for (const a of n.args) total += scoreOf(a, { value: el, parent: s }, env)
        return { ...el, _score: total }
      })
    }
    case 'tuple': throw new QueryError('A tuple (a, b) is only valid as a delta::changedAny() / delta::changedOnly() selector')
    case 'pair': throw new QueryError('"=>" is only valid inside select() and as a conditional projection (cond => { ... })')
    case 'bin': return binary(n.op, n.l, n.r, s, env)
    case 'call': return call(n.name, n.args, s, env)
  }
}

/** A number known without evaluating anything that could throw or depend on scope (literal or given param). */
function constNum(n: Node, env: EvalEnv): number | undefined {
  const v = n.t === 'lit' ? n.v : n.t === 'param' && n.name in env.params ? env.params[n.name]
    : n.t === 'neg' && n.e.t === 'lit' && typeof n.e.v === 'number' ? -n.e.v : undefined
  return typeof v === 'number' ? v : undefined
}

type OrderNode = Node & { t: 'order' }
function compareKeys(n: OrderNode, a: unknown[], b: unknown[]): number {
  for (let i = 0; i < n.terms.length; i++) {
    const c = compareForOrder(a[i], b[i])
    if (c !== 0) return n.terms[i].desc ? -c : c
  }
  return 0
}

/**
 * WS-X: the first `k` matches of a filter, in scan order: the same as filtering everything and slicing. Returns null
 * when the base is not an array (like the filter itself).
 */
function filterFirst(n: Extract<Node, { t: 'filter' }>, s: Scope, env: EvalEnv, k: number): unknown[] | null | undefined {
  const c = n.base.t === 'everything' ? indexedCandidates(n.cond, s, env) : null
  const base = c ? c.docs : ev(n.base, s, env)
  if (!Array.isArray(base)) return null
  const out: unknown[] = []
  if (k <= 0) return out
  let i = 0
  for (; i < base.length && out.length < k; i++) {
    const el = base[i]
    if (evCond(n.cond, c?.known ?? null, { value: el, parent: s }, env) === true) out.push(el)
  }
  if (c) charge(env, i)
  return out
}

/**
 * TES-194: the first `k` elements of `order(...)` without sorting everything: a bounded insertion list ordered by
 * (sort keys, original position), which is exactly what the stable full sort produces. Returns undefined when a
 * full sort is cheaper (large k), null when the base is not an array (like `order` itself).
 */
function orderTop(n: OrderNode, s: Scope, env: EvalEnv, k: number): unknown[] | null | undefined {
  const hit = sortedFilter(n, s, env, k) // TES-757
  if (hit) return hit
  const base = ev(n.base, s, env)
  if (!Array.isArray(base)) return null
  if (k === 0 || k > 256 || k * 8 > base.length) {
    charge(env, base.length * Math.max(1, Math.ceil(Math.log2(base.length + 1)))) // as `order` does (WS-S budget)
    const keyed = base.map((el) => ({ el, keys: n.terms.map((t) => ev(t.e, { value: el, parent: s }, env)) }))
    keyed.sort((a, b) => compareKeys(n, a.keys, b.keys))
    return keyed.map((x) => x.el)
  }
  charge(env, base.length * Math.max(1, Math.ceil(Math.log2(k + 1))))
  const best: { el: unknown; keys: unknown[]; i: number }[] = []
  for (let i = 0; i < base.length; i++) {
    const el = base[i]
    const keys = n.terms.map((t) => ev(t.e, { value: el, parent: s }, env))
    if (best.length === k) {
      const worst = best[k - 1]
      const c = compareKeys(n, keys, worst.keys)
      if (c >= 0) continue // equal keys: the earlier element wins (stable)
    }
    // Insert after every element that sorts before or equal (equal keys keep scan order).
    let lo = 0, hi = best.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (compareKeys(n, best[mid].keys, keys) <= 0) lo = mid + 1
      else hi = mid
    }
    best.splice(lo, 0, { el, keys, i })
    if (best.length > k) best.pop()
  }
  return best.map((x) => x.el)
}

// TES-757: sorted indexes. `*[_type == "post" && …] | order(publishedAt desc)[0...20]` evaluated the sort keys of every
// document of the type on each query, and after a write no cached result or index spared that. A view keeps, per type
// and order terms that read the document alone (its fields, literals, operators, a few pure functions: no `->`,
// parameters, `^`, sub-queries or now()), the type's documents sorted by those terms, ties in scan order (exactly what
// the stable sort of the filtered list gives). Built on the second use (whatever the size: one top-k scan costs less
// than a build, so a view used once never builds), not charged to the query (TES-570), at most SORTED_INDEXES per view, and carried over writes by carryIndexes: the changed documents
// leave and come at their sorted places. The query walks the list, runs its filter on each element (charged) and stops
// when the page is full. Filters that other indexes narrow (a value, a reference, a word) or that read `^` keep their
// own path: their candidates are few.
interface SortedIndex { type: string; node: OrderNode; els: Doc[]; keys: unknown[][] }
const sortedIndexes = new WeakMap<DatasetView, Map<string, SortedIndex | number | false>>()
const SORTED_INDEXES = 8
const DOC_CALLS = new Set(['defined', 'coalesce', 'count', 'length', 'lower', 'upper'])
const DOC_OPS = new Set(['+', '-', '*', '/', '%', '**', '==', '!=', '<', '<=', '>', '>=', '&&', '||'])
/** The expression reads the element alone (no scope, parameters, data, clock or locale). */
function docLocal(n: Node): boolean {
  switch (n.t) {
    case 'lit': case 'this': return true
    case 'attr': return n.base === null || docLocal(n.base)
    case 'not': case 'neg': return docLocal(n.e)
    case 'bin': return DOC_OPS.has(n.op) && docLocal(n.l) && docLocal(n.r)
    case 'call': return DOC_CALLS.has(n.name) && n.args.every(docLocal)
    case 'array': return n.items.every((it) => !it.spread && docLocal(it.e))
    default: return false
  }
}
const sortKeyOf = new WeakMap<OrderNode, string | null>()
/** The index key of an order's terms (null: a term reads more than the element). */
function sortKey(n: OrderNode): string | null {
  let k = sortKeyOf.get(n)
  if (k === undefined) sortKeyOf.set(n, (k = n.terms.every((t) => docLocal(t.e)) ? JSON.stringify(n.terms) : null))
  return k
}
/** An env for sort keys (they read the element alone: docLocal). */
const keyEnv = (data: DatasetView): EvalEnv => ({ data, params: {}, now: '' })
const keysOf = (n: OrderNode, d: Doc, env: EvalEnv) => n.terms.map((t) => ev(t.e, { value: d, parent: null }, env))

/**
 * TES-757: the first `k` elements of `*[cond] | order(…)` through the view's sorted index of the type `cond` names, or
 * null when the query is not of that shape or the index is not built (yet).
 */
function sortedFilter(n: OrderNode, s: Scope, env: EvalEnv, k: number): Doc[] | null {
  if (n.base.t !== 'filter' || n.base.base.t !== 'everything') return null
  const key = sortKey(n)
  if (key === null) return null
  const cond = n.base.cond
  const hint = findHint(cond, s, env)
  if (!hint?.type || hint.type.length !== 1 || correlated(cond) || findEq(cond, s, env) || findRefs(cond, s, env) || findRefIn(cond, s, env) || findMatch(cond, s, env)) return null
  const view = env.data
  const type = hint.type[0]
  let perView = sortedIndexes.get(view)
  if (!perView) sortedIndexes.set(view, (perView = new Map()))
  const ikey = `${type}\0${key}`
  let cur = perView.get(ikey)
  if (cur === false) return null
  if (cur === undefined || typeof cur === 'number') {
    const uses = (cur ?? 0) + 1
    const docs = view.byType(type)
    if (uses < 2) { perView.set(ikey, uses); return null }
    let built = 0
    for (const v of perView.values()) if (typeof v === 'object') built++
    if (built >= SORTED_INDEXES) return null
    const kenv = keyEnv(view)
    let keyed: { el: Doc; keys: unknown[]; i: number }[]
    try { keyed = docs.map((el, i) => ({ el, keys: keysOf(n, el, kenv), i })) } catch { perView.set(ikey, false); return null }
    keyed.sort((a, b) => compareKeys(n, a.keys, b.keys) || a.i - b.i)
    indexBuilds++
    perView.set(ikey, (cur = { type, node: n, els: keyed.map((x) => x.el), keys: keyed.map((x) => x.keys) }))
  }
  const out: Doc[] = []
  let i = 0
  for (; i < cur.els.length && out.length < k; i++) {
    const el = cur.els[i]
    if (evCond(cond, null, { value: el, parent: s }, env) === true) out.push(el)
  }
  charge(env, i)
  return out
}

/** TES-757: a sorted index after a change of its type: `removed` leave, `added` come at their sorted places (in place). */
function patchSorted(ix: SortedIndex, removed: Doc[], added: Doc[], order: (d: Doc) => number, env: EvalEnv): void {
  if (removed.length > 32) {
    const gone = new Set(removed)
    const els: Doc[] = [], keys: unknown[][] = []
    ix.els.forEach((d, i) => { if (!gone.has(d)) { els.push(d); keys.push(ix.keys[i]) } })
    ix.els = els; ix.keys = keys
  } else for (const d of removed) { const i = ix.els.indexOf(d); if (i >= 0) { ix.els.splice(i, 1); ix.keys.splice(i, 1) } }
  if (!added.length) return
  // Sorted by the terms, ties by the position in the store's order (the scan order of the view).
  const cmp = (ak: unknown[], a: Doc, bk: unknown[], b: Doc) => compareKeys(ix.node, ak, bk) || order(a) - order(b)
  const fresh = added.map((el) => ({ el, keys: keysOf(ix.node, el, env) })).sort((a, b) => cmp(a.keys, a.el, b.keys, b.el))
  if (fresh.length <= 32) {
    for (const f of fresh) {
      let lo = 0, hi = ix.els.length
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cmp(ix.keys[mid], ix.els[mid], f.keys, f.el) <= 0) lo = mid + 1; else hi = mid }
      ix.els.splice(lo, 0, f.el); ix.keys.splice(lo, 0, f.keys)
    }
    return
  }
  const els: Doc[] = [], keys: unknown[][] = []
  let j = 0
  for (let i = 0; i < ix.els.length; i++) {
    while (j < fresh.length && cmp(fresh[j].keys, fresh[j].el, ix.keys[i], ix.els[i]) < 0) { els.push(fresh[j].el); keys.push(fresh[j].keys); j++ }
    els.push(ix.els[i]); keys.push(ix.keys[i])
  }
  for (; j < fresh.length; j++) { els.push(fresh[j].el); keys.push(fresh[j].keys) }
  ix.els = els; ix.keys = keys
}

function getAttr(base: unknown, name: string): unknown {
  if (Array.isArray(base)) return base.map((el) => getAttr(el, name))
  if (isObj(base) && Object.hasOwn(base, name)) return base[name] ?? null
  return null
}

function deref(v: unknown, env: EvalEnv): unknown {
  if (isObj(v) && v._type === 'userRef' && typeof v.id === 'string') return env.userProfile?.(v.id) ?? null // TES-483
  if (!isObj(v) || typeof v._ref !== 'string') return null
  return env.data.byId(v._ref) ?? null
}

function project(obj: Node & { t: 'object' }, s: Scope, env: EvalEnv): Obj {
  const out: Obj = {}
  for (const entry of obj.entries) {
    if ('spread' in entry) {
      const v = ev(entry.spread, s, env)
      if (isObj(v)) Object.assign(out, v)
    } else if ('cond' in entry) { // TES-021: conditional projection
      if (ev(entry.cond, s, env) !== true) continue
      const v = ev(entry.then, s, env)
      if (isObj(v)) Object.assign(out, v)
    } else {
      out[entry.key] = ev(entry.e, s, env)
    }
  }
  return out
}

/**
 * TES-739: top-level `&&` conjuncts of a filter whose value on a candidate is known without evaluating them, with a
 * check that gives the same answer as the evaluation would, for the candidates the indexes returned:
 *  - a `match` the token index answered exactly: true (TES-570: the query pays for its candidates, not for their
 *    words once more);
 *  - the `_type == "x"` / `_type in [...]` conjunct that chose the type lists: the candidate's `_type` is one of them;
 *  - the `path == value` conjunct of the value index (`author._ref == ^._id`, once per row of a rollup): the path's
 *    value is the primitive (equal() of a primitive is `===`).
 * Each check reads a property or two where the evaluation walks the tree of the conjunct, per candidate: a rollup of a
 * view runs its filter on every related document of every row.
 */
type Known = Map<Node, (el: unknown) => boolean>

/**
 * A filter's condition on one candidate. `known`: conjuncts with a direct check (above). Without `known`, the plain
 * evaluation.
 */
function evCond(n: Node, known: Known | null, s: Scope, env: EvalEnv): unknown {
  if (!known) return ev(n, s, env)
  const check = known.get(n)
  if (check) { charge(env, 1); return check(s.value) }
  if (n.t !== 'bin' || n.op !== '&&') return ev(n, s, env)
  charge(env, 1)
  const l = evCond(n.l, known, s, env)
  if (l === false) return false
  const r = evCond(n.r, known, s, env)
  if (r === false) return false
  return l === true && r === true ? true : null
}

const always = () => true
/** The direct check of `_type == "x"` / `_type in [...]` (getAttr: an own property, null when missing). */
const typeCheck = (types: string[]): ((el: unknown) => boolean) => {
  if (types.length === 1) { const t = types[0]; return (el) => isObj(el) && Object.hasOwn(el, '_type') && el._type === t }
  const set = new Set(types)
  return (el) => isObj(el) && Object.hasOwn(el, '_type') && set.has(el._type as string)
}
/** The direct check of `path == value` for a primitive value (getAttr along the path, then equal()). */
const eqCheck = (eq: EqHint): ((el: unknown) => boolean) => {
  const { path, value } = eq
  return (el) => {
    let v: unknown = el
    for (const seg of path) v = getAttr(v, seg)
    return v === value
  }
}

/**
 * The candidates of `*[cond]`: through the type/id index when the filter has a top-level `_type == "x"` / `_id == "x"`
 * conjunct, and the value, reference and token indexes below. `known`: the conjuncts with a direct check.
 */
function indexedCandidates(cond: Node, s: Scope, env: EvalEnv): { docs: Doc[]; known?: Known } {
  const docs = candidates(cond, s, env)
  return Array.isArray(docs) ? { docs } : docs
}
function candidates(cond: Node, s: Scope, env: EvalEnv): Doc[] | { docs: Doc[]; known?: Known } {
  const hint = findHint(cond, s, env)
  if (hint?.id) {
    const d = env.data.byId(hint.id)
    return d ? [d] : []
  }
  const typed = (docs: Doc[], extra?: [Node, (el: unknown) => boolean]): { docs: Doc[]; known?: Known } => {
    if (!OPTIMIZE || (!hint?.type && !extra)) return { docs }
    const known: Known = new Map()
    if (hint?.type && hint.node) known.set(hint.node, typeCheck(hint.type))
    if (extra) known.set(extra[0], extra[1])
    return { docs, known }
  }
  // TES-194: an equality conjunct on a plain path (`slug.current == $slug`) narrows the candidates through a value
  // index of this view. The filter still runs on every candidate, so the index only has to return a superset in
  // the original order, which it does (buckets are filled in scan order).
  const eq = OPTIMIZE ? findEq(cond, s, env) : null
  if (eq) {
    const types = hint?.type ?? null
    const parts = types ? types.map((t) => eqLookup(env.data, t, eq)) : [eqLookup(env.data, null, eq)]
    if (parts.every((p) => p !== null)) return typed(parts.length === 1 ? parts[0]! : parts.flat() as Doc[], [eq.node, eqCheck(eq)])
  }
  // WS-X: a top-level `references($id)` conjunct narrows the candidates through a reverse-reference index of this
  // view (built on the second use, like the equality index). A superset in scan order: the filter still runs.
  const refs = OPTIMIZE ? findRefs(cond, s, env) ?? findRefIn(cond, s, env) : null
  if (refs) {
    const types = hint?.type ?? null
    const parts = types ? types.map((t) => refLookup(env.data, t, refs)) : [refLookup(env.data, null, refs)]
    if (parts.every((p) => p !== null)) return typed(parts.length === 1 ? parts[0]! : parts.flat() as Doc[])
  }
  // TES-289: a top-level `<path or [paths]> match $q` conjunct narrows the candidates through a token index of this
  // view (built as buildNow() says, like the reference index): the documents that contain every term,
  // in scan order. The filter still runs the other conjuncts on each candidate and is charged per candidate (WS-Y).
  const m = OPTIMIZE ? findMatch(cond, s, env) : null
  if (m) {
    const types = hint?.type ?? null
    const parts = types ? types.map((t) => matchLookup(env.data, t, m, env)) : [matchLookup(env.data, null, m, env)]
    // The token index answers the `match` conjunct exactly: the documents of those types whose text has every term.
    if (parts.every((p) => p !== null)) return typed(parts.length === 1 ? parts[0]! : parts.flat() as Doc[], [m.node, always])
  }
  if (hint?.type) return typed(hint.type.flatMap((t) => env.data.byType(t)))
  return env.data.all()
}

interface MatchHint { key: string; paths: string[][]; array: boolean; terms: Term[]; node: Node }

/** A top-level `path match $q` / `[path, path] match $q` conjunct with a literal or parameter pattern. */
function findMatch(n: Node, s: Scope, env: EvalEnv): MatchHint | null {
  if (n.t === 'bin' && n.op === '&&') return findMatch(n.l, s, env) ?? findMatch(n.r, s, env)
  if (n.t !== 'bin' || n.op !== 'match') return null
  if (n.r.t !== 'lit' && n.r.t !== 'param') return null
  if (n.r.t === 'param' && !(n.r.name in env.params)) return null
  let paths: string[][]
  let array = false
  if (n.l.t === 'attr') { const p = plainPath(n.l); if (!p) return null; paths = [p] }
  else if (n.l.t === 'array' && n.l.items.length && n.l.items.every((it) => !it.spread)) {
    const ps = n.l.items.map((it) => plainPath(it.e))
    if (ps.some((p) => !p)) return null
    paths = ps as string[][]; array = true
  } else return null
  const pats = strings(ev(n.r, s, env))
  const terms: Term[] = []
  for (const p of pats) for (const t of patternTerms(p, env)) terms.push(t)
  // No pattern: `match` is null for every document. Patterns without terms match every text: nothing to narrow.
  if (!pats.length) return { key: '', paths, array, terms: [], node: n }
  if (!terms.length) return null
  return { key: `${array ? '[' : ''}${paths.map((p) => p.join('.')).join(',')}`, paths, array, terms, node: n }
}

/**
 * Token indexes per view (TES-289): token -> documents containing it, in scan order. Built as buildNow() says, at most
 * MATCH_INDEXES per view, outside the query budget but within buildLimit() for all of them (TES-570). `false`: the build
 * was refused (too large) and is not tried again in this view.
 */
interface TokenIndex {
  byToken: Map<string, Doc[]>; sorted?: string[]
  /** The scan position of each document; a carried index (TES-735) orders by the view's `order` instead. */
  pos?: Map<Doc, number>; order?: (d: Doc) => number
  /** What the index covers (TES-735: carryIndexes patches it). */
  type: string | null; paths: string[][]; array: boolean
}
const MATCH_INDEXES = 8
const tokenIndexes = new WeakMap<DatasetView, Map<string, TokenIndex | number | false>>()
/** The steps the token builds of a view have taken (finished or stopped). */
const tokenSpent = new WeakMap<DatasetView, number>()
function matchLookup(view: DatasetView, type: string | null, m: MatchHint, env: EvalEnv): Doc[] | null {
  if (!m.terms.length) return []
  let perView = tokenIndexes.get(view)
  if (!perView) tokenIndexes.set(view, (perView = new Map()))
  const key = `${type ?? '*'}\0${m.key}`
  let cur = perView.get(key)
  if (cur === false) { noteRefused(env, m, type, view); return null }
  if (cur === undefined || typeof cur === 'number') {
    const uses = (cur ?? 0) + 1
    const docs = type === null ? view.all() : view.byType(type)
    if (!buildNow(uses, docs.length)) { perView.set(key, uses); return null }
    let built = 0
    for (const v of perView.values()) if (typeof v === 'object') built++
    if (built >= MATCH_INDEXES) return null
    const spent = tokenSpent.get(view) ?? 0
    const { index, steps } = buildTokenIndex(docs, m, buildLimit(env) - spent, type)
    tokenSpent.set(view, spent + steps)
    if (!index) { perView.set(key, false); noteRefused(env, m, type, view); return null }
    perView.set(key, (cur = index))
  }
  return termCandidates(cur, m.terms, env)
}

/**
 * The token index of `docs` for the paths of `m` and the steps it took (documents plus words); no index when it would
 * take more than `limit` steps (the steps are then those taken before it stopped).
 */
function buildTokenIndex(docs: Doc[], m: MatchHint, limit: number, type: string | null): { index: TokenIndex | null; steps: number } {
  const byToken = new Map<string, Doc[]>()
  const pos = new Map<Doc, number>()
  let steps = docs.length
  if (steps > limit) return { index: null, steps: 0 }
  let i = 0
  for (const d of docs) {
    pos.set(d, i++)
    // The text matchText() sees: the strings of the value (an array of paths: the string items of the array).
    const value = m.array ? m.paths.map((p) => pathValue(d, p)) : pathValue(d, m.paths[0])
    let seen: Set<string> | undefined
    for (const text of strings(value)) {
      const toks = tokens(text)
      steps += toks.length
      if (steps > limit) return { index: null, steps }
      for (const t of toks) {
        if ((seen ??= new Set()).has(t)) continue
        seen.add(t)
        let l = byToken.get(t)
        if (!l) byToken.set(t, (l = []))
        l.push(d)
      }
    }
  }
  indexBuilds++
  return { index: { byToken, pos, type, paths: m.paths, array: m.array }, steps }
}

/** TES-570: a refused build is named in the budget error of the scan that replaces it. */
function noteRefused(env: EvalEnv, m: MatchHint, type: string | null, view: DatasetView) {
  const paths = m.paths.map((p) => p.join('.')).join(', ')
  const n = (type === null ? view.all() : view.byType(type)).length
  BUILD_NOTES.set(env, ` The word index for ${m.array ? `[${paths}]` : paths} match over ${n.toLocaleString('en')} ${type === null ? 'documents' : `"${type}" documents`} was not built: the word indexes of this dataset version may take ${buildLimit(env).toLocaleString('en')} steps (documents and words) in all, and this one needs more, so the query scanned them.`)
}

function pathValue(d: Doc, path: string[]): unknown {
  let v: unknown = d
  for (const seg of path) v = getAttr(v, seg)
  return v
}

/** Documents that contain every term (prefix terms: any token starting with it), in scan order. */
function termCandidates(idx: TokenIndex, terms: Term[], env: EvalEnv): Doc[] {
  const lists: Doc[][] = []
  for (const t of terms) {
    if (!t.prefix) { lists.push(idx.byToken.get(t.term) ?? []); continue }
    const sorted = (idx.sorted ??= [...idx.byToken.keys()].sort())
    let lo = 0, hi = sorted.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < t.term) lo = mid + 1; else hi = mid }
    const union = new Set<Doc>()
    for (let j = lo; j < sorted.length && sorted[j].startsWith(t.term); j++) {
      const l = idx.byToken.get(sorted[j])!
      charge(env, l.length)
      for (const d of l) union.add(d)
    }
    lists.push([...union].sort(rankBy(idx)))
  }
  lists.sort((a, b) => a.length - b.length)
  if (!lists[0].length) return []
  if (lists.length === 1) return lists[0]
  const rest = lists.slice(1).map((l) => new Set(l))
  return lists[0].filter((d) => rest.every((r) => r.has(d)))
}

/**
 * TES-482: a path into an enclosing scope (`^._id`, `^.^.author._ref`). Inside `*[…]` the scope the filter runs in is
 * `^`, so its value is known before the scan: a filter that compares with it (the other side of a relation,
 * `*[_type == "post" && author._ref == ^._id]`, once per row of a list) can use the indexes like a parameter.
 */
function isOuterPath(n: Node): boolean {
  if (n.t !== 'attr' || n.base === null) return false
  let cur: Node = n
  while (cur.t === 'attr' && cur.base !== null) cur = cur.base
  return cur.t === 'parent'
}
/** The value of an outer path for the candidates of a filter evaluated in scope `s` (their `^` is `s`). */
const outerValue = (n: Node, s: Scope, env: EvalEnv): unknown => ev(n, { value: null, parent: s }, env)

/**
 * TES-739: correlated sub-filters, once per view. A rollup is `*[_type == "post" && author._ref == ^._id && …]` for
 * every row of a database view, and a view that filters and sorts by it asks for it two or three times per row (the
 * filter, the order and the page's columns), on every request. The matches of such a filter depend only on the view
 * (one dataset version, perspective and read scope: views are immutable), the condition and the values of its outer
 * paths and parameters, when the condition reads nothing else: the candidate's own fields, literals, operators and
 * the functions in PURE_CALLS (no `->`, sub-queries, `match`, now(), identity or locale functions, which read more
 * than the candidate). Those are kept per view, keyed by the condition's text and those values, so each is evaluated
 * once per dataset version. A hit is charged its candidates, as a scan of them would be at least.
 */
const PURE_CALLS = new Set(['defined', 'coalesce', 'count', 'length', 'lower', 'upper', 'references'])
/**
 * What one view keeps, over every condition: one unit per entry plus one per matching document it holds (about 8 MB
 * of references at most). A key is a row of a view; `*[_type == "post" && _id != ^._id]` per post would hold the
 * dataset per row, so the matches count, not only the keys. Past it, filters are evaluated as usual.
 */
const CORRELATED_MAX = 1_000_000
interface Correlated { text: string; outers: Node[]; params: string[] }
const correlatedInfo = new WeakMap<Node, Correlated | null>()
const correlatedCache = new WeakMap<DatasetView, { entries: number; byCond: Map<string, Map<string, { docs: Doc[]; candidates: number }>> }>()

/** The condition reads only the candidate, outer paths (at least one) and parameters: its parts, or null. */
function correlated(cond: Node): Correlated | null {
  const known = correlatedInfo.get(cond)
  if (known !== undefined) return known
  const outers: Node[] = []
  const params = new Set<string>()
  const pure = (n: Node): boolean => {
    switch (n.t) {
      case 'lit': case 'this': return true
      case 'attr':
        if (isOuterPath(n)) { outers.push(n); return true }
        return n.base === null || pure(n.base)
      case 'param': if (n.name === 'identity') return false; params.add(n.name); return true
      case 'bin': return n.op !== 'match' && !(n.op === 'in' && n.r.t === 'call') && pure(n.l) && pure(n.r)
      case 'not': case 'neg': return pure(n.e)
      case 'array': return n.items.every((it) => pure(it.e))
      case 'call': return PURE_CALLS.has(n.name) && n.args.every(pure)
      default: return false
    }
  }
  const info = pure(cond) && outers.length ? { text: JSON.stringify(cond), outers, params: [...params] } : null
  correlatedInfo.set(cond, info)
  return info
}

/** `*[cond]` through the per-view cache when the condition is correlated (above); undefined: evaluate as usual. */
function correlatedFilter(n: Extract<Node, { t: 'filter' }>, s: Scope, env: EvalEnv): Doc[] | undefined {
  const info = correlated(n.cond)
  if (!info) return undefined
  const outer: unknown[] = []
  for (const o of info.outers) { const v = outerValue(o, s, env); if (!isPrim(v)) return undefined; outer.push(v) }
  const params: unknown[] = []
  for (const p of info.params) { if (!(p in env.params)) return undefined; params.push(env.params[p]) }
  let perView = correlatedCache.get(env.data)
  if (!perView) correlatedCache.set(env.data, (perView = { entries: 0, byCond: new Map() }))
  let byKey = perView.byCond.get(info.text)
  const key = `${JSON.stringify(outer)}\u0001${params.length ? stableStringify(params) : ''}`
  const hit = byKey?.get(key)
  if (hit) { charge(env, hit.candidates); return hit.docs.slice() }
  const c = indexedCandidates(n.cond, s, env)
  charge(env, c.docs.length)
  const docs = c.docs.filter((el) => evCond(n.cond, c.known ?? null, { value: el, parent: s }, env) === true)
  if (perView.entries + 1 + docs.length <= CORRELATED_MAX) {
    if (!byKey) perView.byCond.set(info.text, (byKey = new Map()))
    byKey.set(key, { docs, candidates: c.docs.length })
    perView.entries += 1 + docs.length
  }
  return docs.slice()
}

/** The ids of a top-level `references(…)` conjunct whose arguments are literals, parameters or outer paths (`^._id`). */
function findRefs(n: Node, s: Scope, env: EvalEnv): string[] | null {
  if (n.t === 'bin' && n.op === '&&') return findRefs(n.l, s, env) ?? findRefs(n.r, s, env)
  if (n.t !== 'call' || n.name !== 'references' || !n.args.length) return null
  for (const a of n.args) {
    if (a.t !== 'lit' && a.t !== 'param' && a.t !== 'array' && !isOuterPath(a)) return null
    if (a.t === 'param' && !(a.name in env.params)) return null
    if (a.t === 'array' && !a.items.every((it) => !it.spread && (it.e.t === 'lit' || (it.e.t === 'param' && it.e.name in env.params)))) return null
  }
  const ids = n.args.map((a) => (isOuterPath(a) ? outerValue(a, s, env) : ev(a, s, env))).flat()
  return ids.every((x) => typeof x === 'string') ? ids as string[] : null
}

/** `a.b[]._ref`: `_ref` values read from the candidate itself (attributes and `[]` only, no `->`). */
function ownRefPath(n: Node): boolean {
  if (n.t !== 'attr' || n.name !== '_ref' || n.base === null) return false
  let cur: Node | null = n.base
  while (cur && (cur.t === 'attr' || cur.t === 'flat')) cur = cur.base
  return cur === null
}

/**
 * TES-482: the id of a top-level `<id> in <path>[]._ref` conjunct (the other side of an array of references:
 * `*[_type == "page" && ^._id in related[]._ref]`), with a literal, a parameter or an outer path as the id. Every
 * match holds that id in a `_ref`, so the reverse-reference index returns a superset.
 */
function findRefIn(n: Node, s: Scope, env: EvalEnv): string[] | null {
  if (n.t === 'bin' && n.op === '&&') return findRefIn(n.l, s, env) ?? findRefIn(n.r, s, env)
  if (n.t !== 'bin' || n.op !== 'in' || !ownRefPath(n.r)) return null
  const a = n.l
  if (a.t !== 'lit' && !(a.t === 'param' && a.name in env.params) && !isOuterPath(a)) return null
  const v = isOuterPath(a) ? outerValue(a, s, env) : ev(a, s, env)
  return typeof v === 'string' ? [v] : null
}

interface RefIndex { byRef: Map<string, Doc[]>; pos?: Map<Doc, number>; order?: (d: Doc) => number; type: string | null }
const refIndexes = new WeakMap<DatasetView, Map<string, RefIndex | number>>()
/** Compare two documents of an index by scan position (see TokenIndex.pos). */
const rankBy = (idx: { pos?: Map<Doc, number>; order?: (d: Doc) => number }) => {
  const rank = idx.pos ? (d: Doc) => idx.pos!.get(d)! : idx.order!
  return (a: Doc, b: Doc) => rank(a) - rank(b)
}
function refLookup(view: DatasetView, type: string | null, ids: string[]): Doc[] | null {
  let perView = refIndexes.get(view)
  if (!perView) refIndexes.set(view, (perView = new Map()))
  const key = type ?? '*'
  let cur = perView.get(key)
  if (cur === undefined || typeof cur === 'number') {
    const uses = (cur ?? 0) + 1
    const docs = type === null ? view.all() : view.byType(type)
    if (!buildNow(uses, docs.length)) { perView.set(key, uses); return null }
    // TES-570: one pass over the type's documents, not charged to the query (see buildNow).
    const byRef = new Map<string, Doc[]>()
    const pos = new Map<Doc, number>()
    let i = 0
    for (const d of docs) {
      pos.set(d, i++)
      const seen = new Set<string>()
      eachRef(d, (r) => { seen.add(r._ref) })
      for (const r of seen) { let l = byRef.get(r); if (!l) byRef.set(r, (l = [])); l.push(d) }
    }
    indexBuilds++
    perView.set(key, (cur = { byRef, pos, type }))
  }
  if (ids.length === 1) return cur.byRef.get(ids[0]) ?? []
  const out = new Set<Doc>()
  for (const id of ids) for (const d of cur.byRef.get(id) ?? []) out.add(d)
  return [...out].sort(rankBy(cur))
}

type Prim = string | number | boolean | null
/** `outer`: the value is an outer path's (a correlated filter, run once per row: TES-739). */
interface EqHint { path: string[]; value: Prim; node: Node; outer: boolean }
const isPrim = (v: unknown): v is Prim => v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && !Number.isNaN(v))

/** `@`-rooted attribute path (`a.b.c`), or null. */
function plainPath(n: Node): string[] | null {
  const out: string[] = []
  let cur: Node = n
  while (cur.t === 'attr') {
    out.unshift(cur.name)
    if (cur.base === null) return out
    cur = cur.base
  }
  return null
}

function findEq(n: Node, s: Scope, env: EvalEnv): EqHint | null {
  if (n.t === 'bin' && n.op === '&&') return findEq(n.l, s, env) ?? findEq(n.r, s, env)
  if (n.t !== 'bin' || n.op !== '==') return null
  for (const [a, b] of [[n.l, n.r], [n.r, n.l]] as const) {
    const outer = isOuterPath(b) // TES-482: `author._ref == ^._id`
    if (b.t !== 'lit' && b.t !== 'param' && !outer) continue
    const path = plainPath(a)
    if (!path || (path.length === 1 && (path[0] === '_type' || path[0] === '_id'))) continue
    if (b.t === 'param' && !(b.name in env.params)) return null
    const v = outer ? outerValue(b, s, env) : ev(b, s, env)
    if (isPrim(v)) return { path, value: v, node: n, outer }
  }
  return null
}

// Value indexes per view: views are immutable snapshots (replaced on every content change), so a WeakMap is safe.
// TES-735: after a commit, carryIndexes() hands a view's indexes, patched, to its next version.
// An index is built on the second lookup of the same (type, path) in a view (a one-off query just scans: at 500,000
// documents the build takes several times the scan), at most EQ_INDEXES per view, in one pass over the type's
// documents that is not charged to the query (TES-570). TES-739: a lookup with an outer path's value (`author._ref ==
// ^._id`) builds it on the first use: such a filter runs once per row of the list around it, so the first row's scan
// would only be the first of many.
interface EqIndex { type: string | null; path: string[]; values: Map<Prim, Doc[]> }
const eqIndexes = new WeakMap<DatasetView, Map<string, EqIndex | number>>()
const eqBuilt = new WeakMap<DatasetView, number>()
function eqLookup(view: DatasetView, type: string | null, eq: EqHint): Doc[] | null {
  let perView = eqIndexes.get(view)
  if (!perView) eqIndexes.set(view, (perView = new Map()))
  const key = `${type ?? '*'}\0${eq.path.join('.')}`
  const cur = perView.get(key)
  if (cur === undefined || typeof cur === 'number') {
    const uses = (cur ?? 0) + 1
    if (uses < 2 && !eq.outer) { perView.set(key, uses); return null }
    const docs = type === null ? view.all() : view.byType(type)
    const built = eqBuilt.get(view) ?? 0
    if (built >= EQ_INDEXES) return null
    eqBuilt.set(view, built + 1)
    indexBuilds++
    const idx = new Map<Prim, Doc[]>()
    for (const d of docs) {
      const v = eqKey(d, eq.path)
      if (v === undefined) continue // arrays and objects never equal a primitive (see equal())
      let l = idx.get(v)
      if (!l) idx.set(v, (l = []))
      l.push(d)
    }
    perView.set(key, { type, path: eq.path, values: idx })
    return idx.get(eq.value) ?? []
  }
  return cur.values.get(eq.value) ?? []
}

/** The primitive a value index files a document under (undefined: none). */
function eqKey(d: Doc, path: string[]): Prim | undefined {
  let v: unknown = d
  for (const seg of path) v = getAttr(v, seg)
  return isPrim(v) ? v : undefined
}

/**
 * TES-735: hand the indexes a view built (value, reverse-reference and word indexes, and the uses counted towards
 * them) to its next version, patched with what changed (advanceView: `delta`, and `order`, the position of an element
 * of the new view). The old view keeps none: it belongs to a generation that is over. Each index then holds what a
 * build on the new view would hold, in the same order, so a write does not cost the next reads their indexes.
 */
export function carryIndexes(from: DatasetView, to: DatasetView, delta: ViewDelta, order: (d: Doc) => number): void {
  if (from === to) return
  const of = (type: string | null) => {
    if (type === null) return delta
    return { removed: delta.removed.filter((d) => d._type === type), added: delta.added.filter((d) => d._type === type) }
  }
  // Taken from the old view first: if a patch fails (IncrementalMiss), the old view builds its indexes again.
  const eq = eqIndexes.get(from), built = eqBuilt.get(from), refs = refIndexes.get(from), words = tokenIndexes.get(from), spent = tokenSpent.get(from), sorted = sortedIndexes.get(from)
  eqIndexes.delete(from); eqBuilt.delete(from); refIndexes.delete(from); tokenIndexes.delete(from); tokenSpent.delete(from); sortedIndexes.delete(from)
  if (sorted) {
    // TES-757: a key that cannot be computed for a new document drops that index (the query sorts as before).
    const env = keyEnv(to)
    for (const [k, ix] of sorted) {
      if (typeof ix !== 'object' || !ix) continue
      const c = of(ix.type)
      try { patchSorted(ix, c.removed, c.added, order, env) } catch (e) { if (e instanceof IncrementalMiss) throw e; sorted.delete(k) }
    }
    sortedIndexes.set(to, sorted)
  }
  if (eq) {
    for (const ix of eq.values()) {
      if (typeof ix === 'number') continue
      const c = of(ix.type)
      patchBuckets(ix.values, c.removed, c.added, (d) => { const v = eqKey(d, ix.path); return v === undefined ? [] : [v] }, order)
    }
    eqIndexes.set(to, eq)
    if (built !== undefined) eqBuilt.set(to, built)
  }
  if (refs) {
    for (const ix of refs.values()) {
      if (typeof ix === 'number') continue
      const c = of(ix.type)
      patchBuckets(ix.byRef, c.removed, c.added, (d) => { const seen = new Set<string>(); eachRef(d, (r) => { seen.add(r._ref) }); return seen }, order)
      ix.pos = undefined
      ix.order = order
    }
    refIndexes.set(to, refs)
  }
  if (words) {
    for (const ix of words.values()) {
      if (typeof ix !== 'object' || !ix) continue
      const c = of(ix.type)
      const keys = (d: Doc) => {
        const value = ix.array ? ix.paths.map((p) => pathValue(d, p)) : pathValue(d, ix.paths[0])
        const seen = new Set<string>()
        for (const text of strings(value)) for (const t of tokens(text)) seen.add(t)
        return seen
      }
      if (patchBuckets(ix.byToken, c.removed, c.added, keys, order)) ix.sorted = undefined
      ix.pos = undefined
      ix.order = order
    }
    tokenIndexes.set(to, words)
    if (spent !== undefined) tokenSpent.set(to, spent)
  }
}

/** Move `removed` out of and `added` into the buckets their keys name; true when a bucket appeared or went away. */
function patchBuckets<K>(buckets: Map<K, Doc[]>, removed: Doc[], added: Doc[], keysOf: (d: Doc) => Iterable<K>, order: (d: Doc) => number): boolean {
  if (!removed.length && !added.length) return false
  const touched = new Map<K, { out: Doc[]; in: Doc[] }>()
  const at = (k: K) => { let t = touched.get(k); if (!t) touched.set(k, (t = { out: [], in: [] })); return t }
  for (const d of removed) for (const k of keysOf(d)) at(k).out.push(d)
  for (const d of added) for (const k of keysOf(d)) at(k).in.push(d)
  let keysChanged = false
  for (const [k, t] of touched) {
    const before = buckets.get(k)
    const l = patchList(before ?? [], t.out, t.in, order)
    if (l.length) buckets.set(k, l)
    else buckets.delete(k)
    if (!before !== !l.length) keysChanged = true
  }
  return keysChanged
}

/** Test hook: turn the TES-194 index and top-k shortcuts off (differential tests compare both paths). */
export function setQueryOptimizations(on: boolean): boolean { const prev = OPTIMIZE; OPTIMIZE = on; return prev }
let OPTIMIZE = true

/** `node`: the conjunct the type list or id comes from (TES-739: its direct check, see Known). */
function findHint(n: Node, s: Scope, env: EvalEnv): { type?: string[]; id?: string; node?: Node } | null {
  if (n.t === 'bin' && n.op === '&&') return findHint(n.l, s, env) ?? findHint(n.r, s, env)
  if (n.t === 'bin' && n.op === '==' && n.l.t === 'attr' && n.l.base === null) {
    if (n.r.t !== 'lit' && n.r.t !== 'param') return null
    const v = ev(n.r, s, env)
    if (typeof v !== 'string') return null
    if (n.l.name === '_type') return { type: [v], node: n }
    if (n.l.name === '_id') return { id: v, node: n }
  }
  if (n.t === 'bin' && n.op === 'in' && n.l.t === 'attr' && n.l.base === null && n.l.name === '_type') {
    if (n.r.t !== 'array' && n.r.t !== 'param') return null
    const v = ev(n.r, s, env)
    // TES-615: each type once (`_type in ["post", "post"]` read the post index twice and returned every post twice)
    if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return { type: [...new Set(v as string[])], node: n }
  }
  return null
}

/** TES-614: arrays and objects compare by value; object keys in any order (stored objects come from many writers). */
function equal(a: unknown, b: unknown): boolean {
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b
  return stableStringify(a) === stableStringify(b)
}

/** `array::unique`: the first of each value, compared as equal() does (TES-614: objects with keys in any order are one value). */
function uniqueValues(a: unknown[]): unknown[] {
  const seen = new Set<string>()
  const out: unknown[] = []
  for (const x of a) {
    const k = x !== null && typeof x === 'object' ? `o${stableStringify(x)}` : `p${JSON.stringify(x)}`
    if (!seen.has(k)) { seen.add(k); out.push(x) }
  }
  return out
}

function compare(a: unknown, b: unknown): number | null {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
  return null
}

const typeRank = (v: unknown): number =>
  typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : typeof v === 'boolean' ? 2 : v == null ? 4 : 3

function compareForOrder(a: unknown, b: unknown): number {
  const c = compare(a, b)
  if (c !== null) return c
  return typeRank(a) - typeRank(b)
}

function binary(op: string, ln: Node, rn: Node, s: Scope, env: EvalEnv): unknown {
  if (op === '&&') {
    const l = ev(ln, s, env)
    if (l === false) return false
    const r = ev(rn, s, env)
    if (r === false) return false
    return l === true && r === true ? true : null
  }
  if (op === '||') {
    const l = ev(ln, s, env)
    if (l === true) return true
    const r = ev(rn, s, env)
    if (r === true) return true
    return l === false && r === false ? false : null
  }
  const l = ev(ln, s, env)
  const r = ev(rn, s, env)
  switch (op) {
    case '==': return equal(l, r)
    case '!=': return !equal(l, r)
    case '<': { const c = compare(l, r); return c === null ? null : c < 0 }
    case '<=': { const c = compare(l, r); return c === null ? null : c <= 0 }
    case '>': { const c = compare(l, r); return c === null ? null : c > 0 }
    case '>=': { const c = compare(l, r); return c === null ? null : c >= 0 }
    case 'in':
      if (rn.t === 'call' && rn.name === 'path') return typeof l === 'string' && typeof r === 'string' ? pathGlob(r).test(l) : null // TES-710
      return Array.isArray(r) ? inList(l, r, rn, env) : null
    case 'match': return matchText(l, r, env)
    case '+':
      if (typeof l === 'number' && typeof r === 'number') return l + r
      if (typeof l === 'string' && typeof r === 'string') return l + r
      if (Array.isArray(l) && Array.isArray(r)) { charge(env, l.length + r.length); return [...l, ...r] }
      if (isObj(l) && isObj(r)) return { ...l, ...r }
      return null
  }
  if (typeof l !== 'number' || typeof r !== 'number') return null
  switch (op) {
    case '-': return l - r
    case '*': return l * r
    case '/': return r === 0 ? null : l / r
    case '%': return r === 0 ? null : l % r
    case '**': return l ** r
  }
  throw new QueryError(`Unknown operator ${op}`)
}

/**
 * TES-710: `x in path("drafts.**")`, a glob over dot-separated ids as in GROQ: `*` is one segment (no dots), `**` any
 * characters. path() itself is its pattern string; `in` matches against it when its right side is a path() call.
 */
const PATH_GLOBS = new Map<string, RegExp>()
function pathGlob(pattern: string): RegExp {
  let re = PATH_GLOBS.get(pattern)
  if (re) return re
  let src = ''
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] !== '*') src += pattern[i].replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    else if (pattern[i + 1] === '*') { src += '.*'; i++ }
    else src += '[^.]*'
  }
  re = new RegExp(`^${src}$`)
  if (PATH_GLOBS.size < 256) PATH_GLOBS.set(pattern, re)
  return re
}

/**
 * `l in r`. A list given as a parameter (`_id in $ids`) is the same array for every element a filter visits: from
 * IN_SET_MIN items on, its primitives go into a Set once per query run, and each test is a lookup instead of a scan of the
 * list (10,000 documents against 2,000 ids were 20 million comparisons per query). Items that are not primitives
 * (arrays, objects) are still compared one by one, as equal() does.
 */
const IN_SET_MIN = 16
interface InSet { prims: Set<Prim>; rest: unknown[]; length: number }
/** Per evaluation (the env of one query run), so a caller that changes its list between two runs is not served a stale Set. */
const IN_SETS = new WeakMap<EvalEnv, Map<unknown[], InSet>>()
function inList(l: unknown, r: unknown[], rn: Node, env: EvalEnv): boolean {
  if (rn.t !== 'param' || r.length < IN_SET_MIN || r !== env.params[rn.name]) return r.some((x) => equal(l, x))
  let sets = IN_SETS.get(env)
  if (!sets) IN_SETS.set(env, (sets = new Map()))
  let set = sets.get(r)
  if (!set || set.length !== r.length) {
    charge(env, r.length)
    set = { prims: new Set(), rest: [], length: r.length }
    // NaN stays out of the Set: it equals nothing (a Set would find it).
    for (const x of r) { if (isPrim(x)) set.prims.add(x); else set.rest.push(x) }
    sets.set(r, set)
  }
  if (isPrim(l)) return set.prims.has(l)
  return set.rest.some((x) => equal(l, x))
}

// TES-194: tokenizing is the main cost of `match` over many documents; tokens are memoized per string (bounded).
const WORDS = new Map<string, string[]>()
const tokens = (v: string): string[] => v.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
const words = (v: string): string[] => {
  let w = WORDS.get(v)
  if (w) return w
  w = tokens(v)
  if (v.length <= 512) { if (WORDS.size >= 50_000) WORDS.clear(); WORDS.set(v, w) }
  return w
}

// WS-Y (Y-01): `match` and score() used to compare every pattern term with every token, uncharged: a 50 KB $q against
// a long text kept an anonymous query busy for seconds. Patterns are parsed once (memoized), the text is indexed once
// per evaluation (token -> occurrences), exact terms are looked up and only prefix terms scan; all of it is charged.
interface Term { term: string; prefix: boolean }
const PATTERNS = new Map<string, Term[]>()
function patternTerms(p: string, env: EvalEnv): Term[] {
  let t = PATTERNS.get(p)
  if (!t) {
    t = []
    for (const part of p.split(/\s+/)) {
      if (!part) continue
      const term = words(part.replace(/\*/g, ''))[0]
      if (term) t.push({ term, prefix: part.endsWith('*') })
    }
    // Only short patterns are kept (as for WORDS): 2,000 long ones a client chose would be gigabytes.
    if (p.length <= 512) { if (PATTERNS.size >= 2000) PATTERNS.clear(); PATTERNS.set(p, t) }
  }
  charge(env, t.length)
  return t
}
function textIndex(texts: string[], env: EvalEnv): Map<string, number> {
  const idx = new Map<string, number>()
  for (const x of texts) {
    const w = words(x)
    charge(env, w.length)
    for (const t of w) idx.set(t, (idx.get(t) ?? 0) + 1)
  }
  return idx
}
/** Occurrences of one term in the indexed text (prefix terms scan the distinct tokens, charged). */
function occurrences(idx: Map<string, number>, t: Term, env: EvalEnv, stopAtFirst: boolean): number {
  if (!t.prefix) return idx.get(t.term) ?? 0
  charge(env, idx.size)
  let n = 0
  for (const [tok, c] of idx) if (tok.startsWith(t.term)) { n += c; if (stopAtFirst) return n }
  return n
}
const strings = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string')

function matchText(l: unknown, r: unknown, env: EvalEnv): boolean | null {
  const pats = strings(r)
  if (!pats.length) return null
  const texts = strings(l)
  // Every pattern term must match a token; "foo*" is a prefix match.
  let idx: Map<string, number> | undefined
  return pats.every((p) => patternTerms(p, env).every((t) => occurrences(idx ??= textIndex(texts, env), t, env, true) > 0))
}

/** Relevance of a `match` for score(): occurrences of the pattern's terms in the text (0 when nothing matches). */
function matchScore(l: unknown, r: unknown, env: EvalEnv): number {
  const pats = strings(r)
  if (!pats.length) return 0
  const idx = textIndex(strings(l), env)
  let n = 0
  for (const p of pats) for (const t of patternTerms(p, env)) n += occurrences(idx, t, env, false)
  return n
}

/** TES-021: the score of one score() argument: match relevance, boost(pred, n) × n, || and && add up, any other predicate 1 when true. */
function scoreOf(n: Node, s: Scope, env: EvalEnv): number {
  charge(env, 1)
  if (n.t === 'call' && n.name === 'boost') {
    if (n.args.length !== 2) throw new QueryError('boost() takes a predicate and a number: boost(title match $q, 3)')
    const w = ev(n.args[1], s, env)
    if (typeof w !== 'number' || !(w >= 0)) throw new QueryError('boost(): the weight must be a number of 0 or more')
    return w * scoreOf(n.args[0], s, env)
  }
  if (n.t === 'bin' && (n.op === '||' || n.op === '&&')) return scoreOf(n.l, s, env) + scoreOf(n.r, s, env)
  if (n.t === 'bin' && n.op === 'match') return matchScore(ev(n.l, s, env), ev(n.r, s, env), env)
  return ev(n, s, env) === true ? 1 : 0
}

function ptText(v: unknown): string | null {
  const blocks = Array.isArray(v) ? v : isObj(v) ? [v] : null
  if (!blocks) return null
  return blocks
    .filter((b) => isObj(b) && b._type === 'block' && Array.isArray(b.children))
    .map((b) => ((b as Obj).children as Obj[]).map((c) => (typeof c.text === 'string' ? c.text : '')).join(''))
    .join('\n\n')
}

function hasRef(v: unknown, ids: Set<string>): boolean {
  if (Array.isArray(v)) return v.some((x) => hasRef(x, ids))
  if (!isObj(v)) return false
  if (typeof v._ref === 'string' && ids.has(v._ref)) return true
  for (const k in v) if (hasRef(v[k], ids)) return true
  return false
}

function call(name: string, argNodes: Node[], s: Scope, env: EvalEnv): unknown {
  if (name === 'select') {
    for (const a of argNodes) {
      if (a.t === 'pair') {
        if (ev(a.l, s, env) === true) return ev(a.r, s, env)
      } else return ev(a, s, env)
    }
    return null
  }
  if (name === 'defined') return ev(argNodes[0], s, env) != null
  // TES-021: delta-GROQ. The selector argument is a path, evaluated against before() and after(), not in the scope.
  if (name.startsWith('delta::') || name === 'before' || name === 'after') {
    const d = env.delta
    if (!d) throw new QueryError(`${name}() is only available in webhook filters and projections, where a change is evaluated`)
    if (name === 'before') return d.before
    if (name === 'after') return d.after
    if (name === 'delta::operation') return d.operation
    if (name === 'delta::changedAny' || name === 'delta::changedOnly') {
      if (argNodes.length !== 1) throw new QueryError(`${name}() takes one selector, e.g. ${name}(title) or ${name}((title, slug))`)
      const evalIn = (node: Node, value: unknown) => ev(node, { value, parent: s }, env)
      return name === 'delta::changedAny' ? changedAny(argNodes[0], d, evalIn) : changedOnly(argNodes[0], d, evalIn)
    }
    throw Object.assign(new QueryError(`Unknown function ${name}()`), { reason: { kind: 'unknown_function' as const, name } })
  }
  if (name === 'boost') throw new QueryError('boost() is only valid inside score(): *[...] | score(boost(title match $q, 3))')
  if (name === 'coalesce') {
    for (const a of argNodes) { const v = ev(a, s, env); if (v != null) return v }
    return null
  }
  const args = argNodes.map((a) => ev(a, s, env))
  const [a, b] = args
  switch (name) {
    case 'count': return Array.isArray(a) ? a.length : null
    case 'length': return typeof a === 'string' || Array.isArray(a) ? a.length : null
    case 'references': {
      const ids = new Set(args.flat().filter((x): x is string => typeof x === 'string'))
      return hasRef(s.value, ids)
    }
    case 'lower': return typeof a === 'string' ? a.toLowerCase() : null
    case 'upper': return typeof a === 'string' ? a.toUpperCase() : null
    case 'string': return a == null ? null : typeof a === 'object' ? null : String(a)
    case 'now': return env.now
    case 'separe::now': return isoInZone(env.now, env.timeZone) // 0.93 (TES-482): now() in the project's time zone
    case 'identity': return env.identity ?? null // TES-021
    // TES-021: geo::* (planar contains/intersects on lng/lat, great-circle distance in metres)
    case 'geo': return toGeo(a)
    case 'geo::latLng': return latLng(a, b)
    case 'geo::distance': return geoDistance(a, b)
    // WS-Y (Y-02): contains/intersects compare every edge with every edge; charge that before computing it.
    case 'geo::contains': case 'geo::intersects': {
      const ga = toGeo(a), gb = toGeo(b)
      if (!ga || !gb) return null
      charge(env, geoWork(ga, gb))
      return name === 'geo::contains' ? geoContains(ga, gb) : geoIntersects(ga, gb)
    }
    case 'round': {
      if (typeof a !== 'number') return null
      const p = typeof b === 'number' ? 10 ** b : 1
      return Math.round(a * p) / p
    }
    case 'dateTime': {
      if (typeof a !== 'string') return null
      const t = parseDate(a) // TES-613: "2026-02-30" is null, not March 2
      return Number.isNaN(t) ? null : new Date(t).toISOString()
    }
    case 'pt::text': return ptText(a)
    case 'separe::locale':
      // Localized value for $lang, then its fallback chain (WS-C), then the default locale (or first available value).
      return localeValue(a, b, env)
    case 'separe::translation': return translationOf(a, b, env.data, env) // WS-C
    case 'separe::translations': return translationsOf(a, env.data) // WS-C
    case 'separe::url': return env.urlOf ? env.urlOf(a, b, args[2]) : null // WS-K
    // WS-L: a link field's URL (internal → the target's URL via separe::url, file → its asset URL).
    case 'separe::href': return linkHref(a, b, {
      documentUrl: (ref, lang) => (env.urlOf ? env.urlOf(ref, lang, args[2]) : null),
      assetUrl: (ref) => { const d = env.data.byId(ref); return typeof d?.url === 'string' ? d.url : null },
    })
    // TES-296: an image URL with crop and hotspot applied (the SDK image builder's URL for the dereferenced field).
    case 'separe::imageUrl': return imageUrl(a, b, env.data)
    // OO: the field's alt, else the asset's alt text in $lang (with fallbacks), else its default alt text.
    case 'separe::imageAlt': return imageAlt(a, b, env.data, env)
    // TES-386: a video field's source URL, poster URL and <track> list (the SDK's resolveVideo over the dereferenced assets).
    case 'separe::videoSrc': return videoSrc(a, env.data)
    case 'separe::videoPoster': return videoPoster(a, b, env.data)
    case 'separe::videoTracks': return videoTracks(a, b, env.data)
    case 'separe::visible': {
      // WS-G: items that are not `_hidden` and inside their `_visibleFrom`/`_visibleUntil` window at now() (or at `b`).
      if (!Array.isArray(a)) return null
      const at = typeof b === 'string' && !Number.isNaN(Date.parse(b)) ? b : env.now
      return visibleItems(a, at)
    }
    // WS-H taxonomies: hierarchy helpers over the current perspective (parent index memoized per view).
    case 'separe::descendants': return groqDescendants(env.data, a)
    case 'separe::ancestors': return groqAncestors(env.data, a)
    case 'separe::path': return groqPath(env.data, a, b, args[2], env.defaultLocale)
    case 'path': return typeof a === 'string' ? a : null // TES-710: the glob is applied by `in`
    case 'string::startsWith': return typeof a === 'string' && typeof b === 'string' ? a.startsWith(b) : null
    case 'string::split': if (typeof a === 'string') charge(env, a.length); return typeof a === 'string' && typeof b === 'string' ? a.split(b) : null
    case 'array::join':
      return Array.isArray(a) && typeof b === 'string' ? a.filter((x) => x != null).map(String).join(b) : null
    case 'array::compact': return Array.isArray(a) ? a.filter((x) => x != null) : null
    case 'array::unique': if (Array.isArray(a)) charge(env, a.length); return Array.isArray(a) ? uniqueValues(a) : null
    case 'math::sum': case 'math::avg': case 'math::min': case 'math::max': {
      if (!Array.isArray(a)) return null
      const nums = a.filter((x): x is number => typeof x === 'number')
      if (!nums.length) return name === 'math::sum' ? 0 : null
      if (name === 'math::sum') return nums.reduce((x, y) => x + y, 0)
      if (name === 'math::avg') return nums.reduce((x, y) => x + y, 0) / nums.length
      // A loop, not Math.min(...nums): a large list overflows the stack as arguments.
      let best = nums[0]
      for (const x of nums) if (name === 'math::min' ? x < best : x > best) best = x
      return best
    }
  }
  throw Object.assign(new QueryError(`Unknown function ${name}()`), { reason: { kind: 'unknown_function' as const, name } })
}
