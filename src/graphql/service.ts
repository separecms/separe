// The GraphQL API: one operation from its text to the response. Parse, limits, validation against the caller's schema,
// one GROQ query through ContentService.queryCached (access, perspectives, budgets and the cache are the query API's),
// and the library's execution over the result.
import type { DocumentNode, FragmentDefinitionNode, GraphQLError, GraphQLFieldResolver, GraphQLOutputType, OperationDefinitionNode } from 'graphql'
import { SepareError } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { Perspective } from '../store/types.ts'
import { TYPE_KEY, loadGraphql, type Lib } from './build.ts'
import { callerSchema, type CallerSchema } from './access.ts'
import { compileOperation, FIELD_KEY, MAX_COMPILED } from './compile.ts'
import { checkDocument, checkDocumentSize } from './limits.ts'

export interface GraphqlRequest { query?: unknown; variables?: unknown; operationName?: unknown }
export interface Prepared { document: DocumentNode; introspects: boolean }
export interface GraphqlAnswer { body: string; cacheTags: string[]; ms: number; status: string; /** The operation reads the schema; the answer is not cached. */ introspects: boolean }

const MAX_DOCUMENTS = 100
const SCHEMA_HINT = 'Check the operation against the schema: GET the same address with /schema, or run separe graphql schema'

/** What a syntax or validation error says, in the form of the GraphQL specification. */
const plain = (e: GraphQLError) => ({ message: e.message, ...(e.locations?.length ? { locations: e.locations.map((l) => ({ line: l.line, column: l.column })) } : {}) })
const invalid = (code: string, errors: readonly GraphQLError[], hint: string) => new SepareError(400, code, errors[0].message, { details: { errors: errors.map(plain) }, hint })

/**
 * The document checked against the caller's schema; kept per schema, so a repeated operation is checked once. The check
 * of a new one is work the anonymous budget pays (`beforeEvaluate`), also when its result turns out to be cached: the
 * library compares fields of the same name in pairs, which takes longer than many queries.
 */
function prepare(g: Lib, s: CallerSchema, source: string, hideNames: boolean, beforeEvaluate?: () => void): Prepared {
  const hit = s.documents.get(source)
  if (hit) { s.documents.delete(source); s.documents.set(source, hit); return hit }
  checkDocumentSize(source)
  beforeEvaluate?.()
  let document: DocumentNode
  try { document = g.parse(source, { maxLexicalTokens: 5_000, maxComments: 500 }) } catch (e) {
    throw invalid('graphql_syntax_error', [e as GraphQLError], 'Fix the syntax of the GraphQL document at the location above')
  }
  const other = document.definitions.find((d) => d.kind === 'OperationDefinition' && d.operation !== 'query')
  if (other) throw new SepareError(400, 'graphql_read_only', 'The GraphQL API reads content only: it has no mutations and no subscriptions', { hint: 'Write with POST /p/<project>/v1/data/mutate/<dataset> or the SDK, and follow changes with GET /p/<project>/v1/data/live/<dataset> or a webhook' })
  const { introspects } = checkDocument(document)
  const errors = g.validate(s.schema, document, g.specifiedRules, { maxErrors: 20, hideSuggestions: hideNames })
  if (errors.length) throw invalid('graphql_invalid_query', errors, SCHEMA_HINT)
  const p = { document, introspects }
  s.documents.set(source, p)
  if (s.documents.size > MAX_DOCUMENTS) s.documents.delete(s.documents.keys().next().value!)
  return p
}

export interface RunOptions {
  /** May the caller read the schema? Without it introspection is refused and errors suggest no names. */
  readsSchema: boolean
  /** Uncached work of callers without a token (the anonymous query budget): called before it, once or more, and may refuse it. */
  beforeEvaluate?: () => void
  anonymous: boolean
}

export function runGraphql(g: Lib, app: App, ctx: Ctx, input: GraphqlRequest, perspective: Perspective, opts: RunOptions): GraphqlAnswer {
  if (typeof input.query !== 'string' || !input.query.trim()) throw new SepareError(400, 'bad_request', 'query is required (a GraphQL document)', { hint: 'Send { "query": "{ __typename }", "variables": {} } as JSON, or ?query= in the address' })
  if (input.variables !== undefined && input.variables !== null && !isObj(input.variables)) throw new SepareError(400, 'graphql_invalid_variables', 'variables must be an object', { hint: 'Send { "variables": { "name": "value" } }; in an address, as JSON' })
  if (input.operationName !== undefined && input.operationName !== null && typeof input.operationName !== 'string') throw new SepareError(400, 'bad_request', 'operationName must be a string', { hint: 'Send the name of one operation of the document, or leave it out' })
  app.content.viewFor(ctx, perspective) // refuses what the query API refuses, before a word about the schema
  const s = callerSchema(g, app, ctx)
  const p = prepare(g, s, input.query, !opts.readsSchema, opts.beforeEvaluate)
  if (p.introspects && !opts.readsSchema) throw introspectionRefused()

  const operations = p.document.definitions.filter((d): d is OperationDefinitionNode => d.kind === 'OperationDefinition')
  const node = input.operationName ? operations.find((o) => o.name?.value === input.operationName) : operations.length === 1 ? operations[0] : undefined
  if (!node) throw new SepareError(400, 'graphql_invalid_query', input.operationName ? `The document has no operation "${input.operationName}"` : 'The document has several operations', { hint: 'Send operationName with the name of the operation to run' })
  const variables = g.getVariableValues(s.schema, node.variableDefinitions ?? [], (input.variables ?? {}) as Obj, { maxErrors: 20, hideSuggestions: !opts.readsSchema })
  if (variables.errors) throw invalid('graphql_invalid_variables', variables.errors, 'Send every variable with the type the operation declares')
  const fragments = new Map(p.document.definitions.filter((d): d is FragmentDefinitionNode => d.kind === 'FragmentDefinition').map((d) => [d.name.value, d]))
  const { groq, params } = compileOperation(g, s.schema, s.model, { node, fragments }, variables.variableValues)

  const execute = (rootValue: unknown): string => {
    const result = g.executeSync({ schema: s.schema, document: p.document, rootValue, variableValues: (input.variables ?? {}) as Obj, operationName: input.operationName as string | undefined, fieldResolver: resolver(g), hideSuggestions: !opts.readsSchema })
    if (result.errors?.length) throw invalid('graphql_invalid_query', result.errors, SCHEMA_HINT)
    return JSON.stringify({ data: result.data })
  }
  if (!groq) {
    if (p.introspects) opts.beforeEvaluate?.()
    return { body: execute({}), cacheTags: [], ms: 0, status: 'BYPASS', introspects: p.introspects }
  }
  const r = app.content.queryCached(ctx, groq, params, perspective, { beforeEvaluate: opts.beforeEvaluate, anonymous: opts.anonymous, maxLength: MAX_COMPILED, keepsResponse: true })
  const answer = { cacheTags: r.payload.cacheTags, ms: r.ms, status: r.status, introspects: p.introspects }
  // A cached result has its response with it, so an operation that is sent again costs neither. Another text with the
  // same query (spaces, another order of fields) makes a response of its own, which the anonymous budget pays.
  const key = JSON.stringify([input.query, input.operationName ?? null, input.variables ?? null])
  const hit = responses.get(r.payload)
  if (hit?.schema === s && hit.key === key) return { ...answer, body: hit.body }
  if (r.status === 'HIT' || p.introspects) opts.beforeEvaluate?.()
  const body = execute(r.result ?? JSON.parse(r.payload.resultJson))
  if (!p.introspects) responses.set(r.payload, { schema: s, key, body })
  return { ...answer, body }
}

/** The last response made of a cached query result; it goes when the result leaves the query cache. */
const responses = new WeakMap<object, { schema: CallerSchema; key: string; body: string }>()

export const introspectionRefused = () => new SepareError(401, 'graphql_introspection_disabled', 'The schema of this project is not public', {
  hint: 'Send a token that may read content, or turn on Public API description (settings.exposeSchema) in Settings › API › Connections. Queries work without it',
})

/** The schema of the caller as SDL, and what of the content model it leaves out. */
export async function graphqlSchemaOf(app: App, ctx: Ctx, perspective: Perspective) {
  const g = await loadGraphql()
  app.content.viewFor(ctx, perspective)
  const s = callerSchema(g, app, ctx)
  return { sdl: g.printSchema(s.schema) + '\n', warnings: s.model.warnings }
}

let resolverOf: { g: Lib; fn: GraphQLFieldResolver<unknown, unknown> } | undefined
/**
 * Reads a field of the query's result by its response name. A stored value of another shape than the schema says (a
 * type that changed after the document was written) reads as null, so one old document never fails a list.
 */
function resolver(g: Lib): GraphQLFieldResolver<unknown, unknown> {
  if (resolverOf?.g === g) return resolverOf.fn
  const shape = (v: unknown, t: GraphQLOutputType): unknown => {
    if (g.isNonNullType(t)) {
      const x = shape(v, t.ofType)
      return x === null && g.isListType(t.ofType) ? [] : x
    }
    if (v === null || v === undefined) return null
    if (g.isListType(t)) return Array.isArray(v) ? v.map((x) => shape(x, t.ofType)).filter((x) => x !== null) : null
    if (g.isObjectType(t)) return isObj(v) && v[TYPE_KEY] === t.name ? v : null
    if (g.isAbstractType(t)) return isObj(v) && typeof v[TYPE_KEY] === 'string' ? v : null
    switch (t.name) {
      case 'JSON': return v
      case 'Float': return typeof v === 'number' && Number.isFinite(v) ? v : null
      case 'Int': return typeof v === 'number' && Math.abs(v) < 2 ** 31 ? Math.round(v) : null
      case 'Boolean': return typeof v === 'boolean' ? v : null
      default: return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null
    }
  }
  const fn: GraphQLFieldResolver<unknown, unknown> = (source, _args, _ctx, info) => shape((source as Obj)[`${FIELD_KEY}${info.path.key}`], info.returnType)
  resolverOf = { g, fn }
  return fn
}
