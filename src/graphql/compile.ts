// The GraphQL API: an operation as one GROQ-lite query. Every selected field is an entry of a projection, a list is a
// filter with a slice, a reference is `->`, so the whole operation runs once through the query API's read path: one
// view of the caller, one evaluation budget, one cache entry, and no query per item of a list.
//
// The result has the response names as keys ("f:title") and the GraphQL type of each object ("#t"); the library then
// builds the response from it (src/graphql/service.ts).
import type { FieldNode, FragmentDefinitionNode, GraphQLObjectType, GraphQLSchema, OperationDefinitionNode, SelectionSetNode } from 'graphql'
import { SepareError } from '../lib/errors.ts'
import type { Obj } from '../lib/json.ts'
import { TYPE_KEY, type Lib } from './build.ts'
import { GRAPHQL_LIMITS, tooComplex } from './limits.ts'
import { MAX_LIST, typeIn, window, DEFAULT_LIST, type DocumentModel, type GFilter, type Model, type Out, type Read, type RootField } from './model.ts'

export const FIELD_KEY = 'f:'
/** The longest GROQ text an operation may become. */
export const MAX_COMPILED = 200_000
/** What a stored list, and a list of references without `limit`, count for in the cost: their length is not known before the query. */
const ASSUMED = 10

type Variables = Parameters<Lib['getArgumentValues']>[2]
export interface Operation { node: OperationDefinitionNode; fragments: ReadonlyMap<string, FragmentDefinitionNode> }

const invalidArgument = (field: string, name: string, message: string, hint: string) => new SepareError(400, 'graphql_invalid_argument', `${field}(${name}): ${message}`, { details: { field, argument: name }, hint })

export function compileOperation(g: Lib, schema: GraphQLSchema, m: Model, op: Operation, variables: Variables): { groq: string; params: Obj } {
  const params: Obj = {}
  const names = new Map<string, string>()
  const param = (v: unknown): string => {
    const key = JSON.stringify(v) ?? 'null'
    let n = names.get(key)
    if (!n) { n = `p${names.size}`; names.set(key, n); params[n] = v }
    return `$${n}`
  }
  let cost = 0
  let length = 0
  const spend = (n: number) => {
    cost += n
    if (cost > GRAPHQL_LIMITS.cost) throw tooComplex('cost', `The operation may read more than ${GRAPHQL_LIMITS.cost.toLocaleString('en-US')} values (its fields times the items of its lists)`, 'Set a smaller "limit" on the lists, above all on the lists inside lists, or ask for fewer fields')
  }
  const grown = (s: string): string => {
    length += s.length
    if (length > MAX_COMPILED * 4) throw tooComplex('fields', 'The operation is too large as a query', 'Ask for the fields the page shows, and split a large page into several requests')
    return s
  }
  const args = (parent: string, node: FieldNode) => {
    const def = (schema.getType(parent) as GraphQLObjectType).getFields()[node.name.value]
    let a: Record<string, unknown>
    try { a = g.getArgumentValues(def, node, variables) } catch (e) {
      throw new SepareError(400, 'graphql_invalid_query', (e as Error).message, { hint: 'Check the arguments against the schema (GET …/schema)' })
    }
    checkArguments(node.name.value, a)
    return a
  }
  const included = (node: { directives?: readonly unknown[] }): boolean => {
    if (!node.directives?.length) return true
    const skip = g.getDirectiveValues(g.GraphQLSkipDirective, node as never, variables)
    if (skip?.if === true) return false
    return g.getDirectiveValues(g.GraphQLIncludeDirective, node as never, variables)?.if !== false
  }
  const applies = (condition: string, object: string): boolean => condition === object || m.objects.get(object)?.implements === condition || !!m.unions.get(condition)?.members.some((x) => x.object === object)

  /** The fields an object of the type `object` has in these selections, by response name. */
  const collect = (sets: readonly (SelectionSetNode | undefined)[], object: string): Map<string, FieldNode[]> => {
    const out = new Map<string, FieldNode[]>()
    const seen = new Set<string>()
    const walk = (set: SelectionSetNode) => {
      for (const s of set.selections) {
        if (!included(s)) continue
        if (s.kind === 'Field') {
          const key = s.alias?.value ?? s.name.value
          const l = out.get(key)
          if (l) l.push(s); else out.set(key, [s])
        } else if (s.kind === 'InlineFragment') {
          if (!s.typeCondition || applies(s.typeCondition.name.value, object)) walk(s.selectionSet)
        } else if (!seen.has(s.name.value)) {
          seen.add(s.name.value)
          const f = op.fragments.get(s.name.value)
          if (f && applies(f.typeCondition.name.value, object)) walk(f.selectionSet)
        }
      }
    }
    for (const s of sets) if (s) walk(s)
    return out
  }

  /** The projection of one object: `{"#t": "Post", "f:title": …}`. `times`: how many of them the cost counts. */
  const entries = (object: string, sets: readonly (SelectionSetNode | undefined)[], outer: Read, times: number): string => {
    const o = m.objects.get(object)!
    const r = o.document ? { ...outer, oneLanguage: !!o.oneLanguage } : outer
    const out = [`"${TYPE_KEY}": ${JSON.stringify(object)}`]
    const fields = collect(sets, object)
    spend(times * Math.max(1, fields.size))
    for (const [key, nodes] of fields) {
      const f = o.fields.get(nodes[0].name.value)
      if (!f) continue // __typename: the library knows it
      const a = f.args ? args(object, nodes[0]) : {}
      const explicit = nodes[0].arguments?.some((x) => x.name.value === 'limit')
      const items = f.type.k === 'list' ? (f.args === 'page' || (f.args === 'window' && explicit) ? Number(a.limit) : ASSUMED) : 1
      out.push(`"${FIELD_KEY}${key}": ${project(f.type, f.read(r, a), nodes.map((n) => n.selectionSet), r, times * items)}`)
    }
    return grown(`{${out.join(', ')}}`)
  }
  const project = (type: Out, value: string, sets: readonly (SelectionSetNode | undefined)[], r: Read, times: number): string => {
    if (type.k === 'list') return project(type.of, value, sets, r, times)
    if (type.k === 'scalar') return value
    if (type.k === 'union') {
      const u = m.unions.get(type.name)!
      return `${value}{${u.members.map((x) => `${typeIn(x.types)} => ${entries(x.object, sets, r, Math.max(1, times / u.members.length))}`).join(', ')}}`
    }
    const document = m.objects.get(type.name)!.document
    // A reference that leads to a document of another type than the schema names has no "#t", which reads as null.
    return document ? `${value}{${typeIn([document])} => ${entries(type.name, sets, r, times)}}` : `${value}${entries(type.name, sets, r, times)}`
  }

  const filter = (field: string, f: GFilter, ops: Record<string, unknown>, r: Read): string[] => {
    const e = f.expr(r)
    const OPS: Record<string, string> = { eq: '==', ne: '!=', gt: '>', gte: '>=', lt: '<', lte: '<=', match: 'match', in: 'in' }
    return Object.entries(ops).map(([k, v]) => {
      if (k === 'has') return `${param(v)} in ${e}`
      if (v === null) {
        if (k === 'eq' || k === 'ne') return `${e} ${OPS[k]} null`
        throw invalidArgument('where', field, `${k} cannot be null`, 'Leave the condition out, or use eq: null for "has no value"')
      }
      if (k === 'in' && (v as unknown[]).length > MAX_LIST) throw invalidArgument('where', field, `in takes at most ${MAX_LIST} values`, `Split the list into requests of ${MAX_LIST}`)
      return `${e} ${OPS[k]} ${param(v)}`
    })
  }
  const root = (f: RootField, d: DocumentModel, node: FieldNode, sets: readonly (SelectionSetNode | undefined)[]): string => {
    const a = args('Query', node)
    const r: Read = { locale: a.locale != null ? param(a.locale) : 'null', site: a.site != null ? param(a.site) : 'null', oneLanguage: d.i18n, param }
    const where = [typeIn([d.type])]
    if (a.site != null) where.push(`${r.site} in _sites`)
    const type: Out = { k: 'object', name: f.object }
    const inLanguage = (doc: string) => `${doc}{"d": coalesce(separe::translation(@, ${r.locale}), @)}.d`
    switch (f.kind) {
      case 'one': {
        const doc = `*[${[...where, `_id == ${param(a.id)}`].join(' && ')}][0]`
        return project(type, d.i18n && a.locale != null ? inLanguage(doc) : doc, sets, r, 1)
      }
      case 'single': {
        const doc = `*[${where.join(' && ')}][0]`
        return project(type, d.i18n ? inLanguage(doc) : doc, sets, r, 1)
      }
      case 'bySlug': {
        if (d.i18n && a.locale != null) where.push(`_lang == ${r.locale}`)
        return project(type, `*[${[...where, `${d.slug!(r)} == ${param(a.slug)}`].join(' && ')}][0]`, sets, r, 1)
      }
    }
    if (d.i18n && a.locale != null) where.push(`_lang == ${r.locale}`)
    for (const [k, ops] of Object.entries((a.where ?? {}) as Record<string, Record<string, unknown> | null>)) if (ops) where.push(...filter(k, d.filters.get(k)!, ops, r))
    if (f.kind === 'count') { spend(1); return `count(*[${where.join(' && ')}])` }
    const order = ((a.orderBy ?? []) as string[]).map((o) => { const i = o.lastIndexOf('_'); return `${d.orders.get(o.slice(0, i))!(r)} ${o.slice(i + 1).toLowerCase()}` })
    if (!order.length) order.push('_createdAt desc')
    return project(type, `*[${where.join(' && ')}] | order(${[...order, '_id asc'].join(', ')})[${window(a, DEFAULT_LIST)}]`, sets, r, Number(a.limit))
  }

  const out: string[] = []
  for (const [key, nodes] of collect([op.node.selectionSet], 'Query')) {
    const f = m.roots.get(nodes[0].name.value)
    if (!f) continue // __typename, __schema, __type
    out.push(`"${FIELD_KEY}${key}": ${root(f, m.documents.get(f.object)!, nodes[0], nodes.map((n) => n.selectionSet))}`)
  }
  const groq = out.length ? `{${out.join(', ')}}` : ''
  if (groq.length > MAX_COMPILED) throw tooComplex('fields', 'The operation is too large as a query', 'Ask for the fields the page shows, and split a large page into several requests')
  return { groq, params }
}

function checkArguments(field: string, a: Record<string, unknown>): void {
  const whole = (name: string, min: number, max: number) => {
    const v = a[name]
    if (v === undefined || (v === null && name !== 'limit' && name !== 'offset')) return
    if (typeof v !== 'number' || v < min || v > max) throw invalidArgument(field, name, `must be from ${min} to ${max.toLocaleString('en-US')}`, name === 'limit' ? `A list returns at most ${MAX_LIST} items: read the next ones with "offset"` : `Send a number from ${min} to ${max}`)
  }
  whole('limit', 1, MAX_LIST)
  whole('offset', 0, 1_000_000)
  whole('width', 1, 10_000)
  whole('height', 1, 10_000)
  whole('quality', 1, 100)
  if (typeof a.preset === 'string' && !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(a.preset)) throw invalidArgument(field, 'preset', 'is not a preset name', 'Use the name of a preset from Settings › Media, such as "card"')
  if (Array.isArray(a.orderBy) && a.orderBy.length > 5) throw invalidArgument(field, 'orderBy', 'takes at most 5 fields', 'Order by the fields that matter first')
}
