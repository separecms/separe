// TES-756 (module `graphql`): a read-only GraphQL API next to the GROQ query route, for the same callers with the same
// perspectives, limits and cache (src/graphql/).
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { badRequest } from '../../lib/errors.ts'
import { can } from '../../auth/permissions.ts'
import { applyCacheHeaders, surrogateKeys } from '../../cache/http.ts'
import { etagOf } from '../../cache/query-cache.ts'
import { loadGraphql } from '../../graphql/build.ts'
import { graphqlSchemaOf, introspectionRefused, runGraphql, type GraphqlRequest } from '../../graphql/service.ts'
import type { Env, Helpers, Http } from './shared.ts'
import { readContext, readerOf } from './read-context.ts'

export function registerGraphql(http: Http, app: App, h: Helpers) {
  const p = http.scope({ base: '/p/:pid/:ver' })
  const { pctx, body } = h
  /** The model is public with settings.exposeSchema, else for callers that read content (as schema.json and llms.txt). */
  const readsSchema = (c: Context<Env>) => { const a = pctx(c); return a.project.settings.exposeSchema === true || (a.access.principal.kind !== 'anonymous' && can(a.access, 'content:read', a.ds.name)) }

  const run = async (c: Context<Env>, input: GraphqlRequest & { perspective?: unknown; visibility?: unknown }) => {
    const { ctx, caller, perspective, metered, meter } = readContext(c, app, pctx(c), input)
    const g = await loadGraphql()
    const r = meter((beforeEvaluate) => runGraphql(g, app, ctx, input, perspective, { readsSchema: readsSchema(c), beforeEvaluate, anonymous: metered }))
    const get = c.req.method === 'GET' || c.req.method === 'HEAD'
    const shared = !r.introspects && caller.principal.kind === 'anonymous' && perspective === 'published' && ctx.ds.visibility === 'public' && get
    const reader = readerOf(app, ctx)
    if (reader) c.header('Server-Timing', `query;dur=${r.ms};desc="${r.status}"`)
    const notModified = applyCacheHeaders(c, { shared, settings: ctx.project.settings, etag: etagOf('graphql', r.body, ''), status: reader ? r.status : undefined,
      tags: shared ? surrogateKeys(ctx.project.id, ctx.ds.name, r.cacheTags) : undefined })
    return notModified ?? c.body(r.body, 200, { 'content-type': 'application/json' })
  }
  /** GraphQL clients can set the address, not the body: `perspective` and `visibility` are read from both. */
  const fromUrl = (c: Context<Env>) => ({ perspective: c.req.query('perspective'), visibility: c.req.query('visibility') })

  p.get('/data/graphql/:dataset', (c) => {
    const q = c.req.query()
    let variables: unknown
    if (q.variables) { try { variables = JSON.parse(q.variables) } catch { throw badRequest('variables must be JSON', undefined, 'Encode the variables as JSON in the address, or send the operation with POST') } }
    return run(c, { query: q.query, variables, operationName: q.operationName || undefined, ...fromUrl(c) })
  })
  p.post('/data/graphql/:dataset', { whilePaused: true, whileReadOnly: true }, async (c) => {
    const b = await body(c)
    if (Array.isArray(b)) throw badRequest('One operation per request', undefined, 'Send { "query": "…", "variables": {} }; one operation can read several lists')
    const url = fromUrl(c)
    return run(c, { ...b, perspective: b.perspective ?? url.perspective, visibility: b.visibility ?? url.visibility })
  })
  p.get('/data/graphql/:dataset/schema', async (c) => {
    const { ctx, perspective } = readContext(c, app, pctx(c), fromUrl(c))
    if (!readsSchema(c)) throw introspectionRefused()
    const r = await graphqlSchemaOf(app, ctx, perspective)
    c.header('Cache-Control', 'private, no-store')
    const format = c.req.query('format') ?? 'sdl'
    if (format === 'json') return c.json(r)
    if (format !== 'sdl') throw badRequest('format must be sdl or json', undefined, 'sdl is the schema as text; json has it as "sdl", with what was left out as "warnings"')
    return c.text(r.sdl)
  })
}
