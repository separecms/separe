// Project API (/p/:pid/v<version>): query, documents, mutations, actions, validation, history, assets, self-description.
import { exceptionOf } from '../../inbox/document-reviews.ts' // TES-584
import { freezeBy, withHeldFreeze } from '../../content/freeze.ts' // TES-531
import { localeList } from '../../content/i18n.ts'
import { uploadLimit } from '../../media/settings.ts' // QQ
import { noteTypes } from '../../analytics/collector.ts' // TES-361
import { runActions } from '../../releases/actions.ts'
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { SepareError, unauthorized, forbidden, notFound, badRequest } from '../../lib/errors.ts'
import { can } from '../../auth/permissions.ts'
import type { Perspective } from '../../store/types.ts'
import type { Ctx } from '../../content/service.ts'
import { agentGuide } from '../../mcp/resources.ts'
import { type Env, type Http, type Helpers, queryInt } from './shared.ts'
import { parsePerspective } from '../../releases/perspective.ts' // TES-010
import { publicSchema, publicForms, canReadPrivate, privateTypes } from '../../content/visibility.ts'
import { readRefusal } from '../../content/views.ts' // TES-450
import { scopeReads } from '../../auth/permissions.ts' // C15 // WS-I
import { applyCacheHeaders, surrogateKeys } from '../../cache/http.ts' // TES-196
import { typeTag, docTag } from '../../cache/tags.ts' // R-07: project-scoped tags
import { etagOf } from '../../cache/query-cache.ts'
import { sniff, extensionFor } from '../../media/detect.ts' // WS-P
import { matchesAccept } from '../../media/kinds.ts' // WS-P
import { mediaLibrary } from '../../media/library.ts' // TES-545
import { formatBytes } from '../../schema/fields/shared/values.ts' // TES-233
import { groupRevisions, historySettings } from '../../content/retention.ts' // WS-R (TES-014)
import { upsertDocuments } from '../../content/upsert.ts' // TES-488
import { importCsv } from '../../dataops/csv.ts' // TES-489
import { changedFields, HISTORY_ROWS, revisionDiff, withPrevious } from '../../content/revision-diff.ts' // TES-482 (N4)
import { scanIntegrity, checkDocument, checkBodies, cleanUp } from '../../content/integrity.ts' // TES-514
import { runBulk } from '../../content/bulk.ts' // TES-533
import { parseVisibility } from '../../media/visibility.ts' // TES-982
import { assetFolders } from '../../media/folders.ts' // TES-546
import { CostBucket, networkKey } from '../../lib/rate-limit.ts' // TES-601
import { clientIp } from '../../identity/request.ts'

/**
 * TES-601: the time anonymous callers may spend on queries the cache does not answer, per network (an IPv4 address or
 * an IPv6 /64) across the instance: 10 s at once, refilled at 100 ms a second (6 s a minute). Cache hits cost nothing;
 * signed-in callers and tokens that read the dataset are not limited. One uncached query costs at most the evaluation
 * budget (SEPARE_QUERY_BUDGET, about 0.25 to 1 s), so a network gets roughly a tenth of one core.
 *
 * The time runs from before the query is parsed, so parse errors are charged too, and every miss or error costs at
 * least `minMissMs` (review): the parse, the view, the cache key, the response and the HTTP work around them take
 * about 0.3 to 1 ms that the evaluation time does not show. 2 ms makes a network's unique cheap queries cost 50 a second
 * at most once its burst is gone (5,000 at once), and their results go to the cache's anonymous segment (a quarter of
 * it), which never pushes out results stored for tokens and sessions (src/cache/query-cache.ts).
 */
export const ANONYMOUS_QUERY_BUDGET = { burstMs: 10_000, refillMsPerSecond: 100, minMissMs: 2 }
const queryBudgets = new WeakMap<App, CostBucket>()
/** The anonymous query budget of one server (tests move its clock and reset it). */
export function anonymousQueryBudget(app: App): CostBucket {
  let b = queryBudgets.get(app)
  if (!b) queryBudgets.set(app, (b = new CostBucket(ANONYMOUS_QUERY_BUDGET.burstMs, ANONYMOUS_QUERY_BUDGET.refillMsPerSecond)))
  return b
}

const queryRateLimited = (retryAfter: number) => new SepareError(429, 'query_rate_limited', `This network used its time for uncached queries without a token (${ANONYMOUS_QUERY_BUDGET.burstMs / 1000} s, refilled at ${ANONYMOUS_QUERY_BUDGET.refillMsPerSecond} ms a second)`, {
  details: { retryAfter, budgetMs: ANONYMOUS_QUERY_BUDGET.burstMs, refillMsPerSecond: ANONYMOUS_QUERY_BUDGET.refillMsPerSecond },
  hint: `Wait ${retryAfter} s. Repeated queries are answered from the cache and cost nothing; a website's server should query with a read token, which this limit does not apply to`,
  headers: { 'Retry-After': String(retryAfter) },
})

/**
 * Meters one lookup of an anonymous request. `run(fn)` calls `fn` with the gate to pass as `beforeEvaluate`: on a cache
 * miss the gate refuses an empty budget (429). A hit costs nothing; a miss or an error (a parse error too) costs the
 * time since `run` began, at least `minMissMs`. With an empty budget, an error is answered with the 429 as well.
 */
function queryMeter(budget: CostBucket, key: string) {
  return <T>(fn: (gate: () => void) => T): T => {
    const t0 = performance.now()
    const empty = !budget.check(key).ok
    let missed = false
    const gate = () => { missed = true; if (empty) throw queryRateLimited(budget.check(key).retryAfter) }
    const charge = () => budget.charge(key, Math.max(ANONYMOUS_QUERY_BUDGET.minMissMs, performance.now() - t0))
    let out: T
    try { out = fn(gate) } catch (e) {
      if (e instanceof SepareError && e.code === 'query_rate_limited') throw e
      charge()
      if (empty) throw queryRateLimited(budget.check(key).retryAfter)
      throw e
    }
    if (missed) charge()
    return out
  }
}

export function registerData(http: Http, app: App, h: Helpers) {
  const { access, need, body, bool } = h
  // ---------------------------------------------------------------- project data API
  const p = http.scope({ base: '/p/:pid/:ver' })
  const { pctx } = h

  const runQuery = async (c: Context<Env>, input: { query?: string; params?: Record<string, unknown>; perspective?: unknown; resultSourceMap?: boolean; visibility?: unknown }) => {
    const callerCtx = pctx(c)
    if (typeof input.query !== 'string' || !input.query) throw badRequest('query is required (a GROQ-lite string)', { example: '*[_type == "post"][0...10]{title}' })
    // TES-010: published | drafts | raw | release:<id> | a stack ("<id>,drafts" or ["<id>", "drafts"]).
    const perspective: Perspective = parsePerspective(input.perspective)
    // TES-601 (review): `visibility: "public"` evaluates the query as an anonymous caller would (the public view of the
    // published perspective) whoever asks. A website's server sends its token with it (separeFetch outside draft mode):
    // the token identifies the caller (no anonymous budget), and what the token may read beyond the public view never
    // reaches a public page.
    if (input.visibility !== undefined && input.visibility !== null && input.visibility !== 'public') throw badRequest('visibility must be "public" (or left out)', undefined, 'Send visibility "public" to read what an anonymous caller reads, or leave it out')
    const publicView = input.visibility === 'public'
    if (publicView && perspective !== 'published') throw badRequest('visibility "public" reads the published perspective only', undefined, 'Leave out perspective (or send "published") with visibility "public"')
    const caller = callerCtx.access
    // Final review: the public view is the published perspective with the visibility an anonymous reader gets (no
    // private types, no private documents). Whether the dataset may be read at all is the caller's: a token that reads a
    // private dataset gets the public view of it (a members-only site), so the dataset is treated as public here.
    const readsDataset = caller.principal.kind !== 'anonymous' && can(caller, 'content:read', callerCtx.ds.name)
    if (publicView && !readsDataset && caller.principal.kind !== 'anonymous' && callerCtx.ds.visibility !== 'public') throw forbidden('content:read')
    const ctx: Ctx = publicView
      ? { ...callerCtx, ds: readsDataset ? { ...callerCtx.ds, visibility: 'public' } : callerCtx.ds, access: app.identity.access({ kind: 'anonymous' }, callerCtx.project.id) }
      : callerCtx
    if (publicView) c.header('Separe-Visibility', 'public') // the SDK checks that the server applied it (an older one ignores the field)
    const anonymous = ctx.access.principal.kind === 'anonymous'
    if (anonymous) {
      if (ctx.ds.visibility !== 'public') throw readRefusal.privateDataset(ctx.ds.name)
      if (perspective !== 'published') throw readRefusal.drafts()
    } else if (!can(ctx.access, 'content:read', ctx.ds.name)) {
      if (!(ctx.ds.visibility === 'public' && perspective === 'published')) throw forbidden('content:read')
    }
    // TES-195/196: cached evaluation, strong ETag (304 on If-None-Match), public caching only for anonymous reads of
    // the published perspective of public datasets; everything else is private, no-store.
    // TES-601: anonymous evaluations (cache misses) spend the network's query budget; hits are free. Principals that
    // read the dataset through its public view (a write-only token) are metered the same way, and their results go
    // to the cache's anonymous segment (review). A token that reads the dataset is never metered, public view or not.
    const metered = caller.principal.kind === 'anonymous' || !can(caller, 'content:read', ctx.ds.name)
    const meter = metered ? queryMeter(anonymousQueryBudget(app), networkKey(clientIp(c))) : <T>(fn: (gate?: () => void) => T) => fn(undefined)
    const r = meter((beforeEvaluate) => app.content.queryCached(ctx, input.query!, input.params ?? {}, perspective, { beforeEvaluate, anonymous: metered }))
    const shared = caller.principal.kind === 'anonymous' && perspective === 'published' && ctx.ds.visibility === 'public' && (c.req.method === 'GET' || c.req.method === 'HEAD')
    // Cache status and timing only for readers: a HIT turning into a MISS would tell anonymous callers that the
    // dataset changed (e.g. a private form submission), which the content-hash ETag deliberately does not.
    // WS-S: a private write must not show as a cache miss to a reader that sees the type but not its private content
    // (a token without the grant). A type outside its read list entirely (a custom role's) is not seen at all (as on 0.70).
    const reader = canReadPrivate(ctx.access, ctx.ds.name) && [...privateTypes(app.schemas.get(ctx.project.id))].every((t) => app.content.canReadType(ctx, t, 'private') || !scopeReads(ctx.access, t))
      && !app.content.hiddenIn(ctx).size // TES-556: nor a write to a restricted document the caller is not invited to
    if (reader) c.header('Server-Timing', `query;dur=${r.ms};desc="${r.status}"`)
    // TES-009: a content source map for visual editing (an extra evaluation; the response gets its own ETag).
    const withMap = input.resultSourceMap === true
    const etag = withMap ? r.payload.etag.replace(/"$/, '-sm"') : r.payload.etag
    const notModified = applyCacheHeaders(c, { shared, settings: ctx.project.settings, etag, status: reader ? r.status : undefined,
      tags: shared ? surrogateKeys(ctx.project.id, ctx.ds.name, r.payload.cacheTags) : undefined })
    if (notModified) return notModified
    let map = ''
    if (withMap) {
      // WS-X: cached with the result (it is a second evaluation of the query); null when it exceeds the budget.
      map = `,"resultSourceMap":${meter((beforeEvaluate) => app.content.sourceMapJson(ctx, input.query!, input.params ?? {}, perspective, { beforeEvaluate, anonymous: metered }))}`
    }
    const body = `{"query":${JSON.stringify(input.query)},"result":${r.payload.resultJson}${map},"ms":${r.payload.ms},"cacheTags":${r.payload.tagsJson}}`
    return c.body(body, 200, { 'content-type': 'application/json' })
  }

  p.get('/data/query/:dataset', (c) => {
    const url = new URL(c.req.url)
    const params: Record<string, unknown> = {}
    for (const [k, v] of url.searchParams) {
      if (!k.startsWith('$')) continue
      try { params[k.slice(1)] = JSON.parse(v) } catch { params[k.slice(1)] = v }
    }
    return runQuery(c, { query: url.searchParams.get('query') ?? undefined, params, perspective: url.searchParams.get('perspective') ?? undefined, resultSourceMap: bool(url.searchParams.get('resultSourceMap') ?? undefined), visibility: url.searchParams.get('visibility') ?? undefined })
  })
  p.post('/data/query/:dataset', { whilePaused: true, whileReadOnly: true }, async (c) => runQuery(c, await body(c)))

  /** The documents of `ids` the caller may read (GET and POST /data/doc). */
  const readDocs = (c: Context<Env>, ids: string[]) => {
    const ctx = pctx(c)
    const anonymous = ctx.access.principal.kind === 'anonymous'
    const readAll = !anonymous && can(ctx.access, 'content:read', ctx.ds.name)
    if (!readAll && ctx.ds.visibility !== 'public') throw readRefusal.privateDataset(ctx.ds.name, ctx.access)
    // WS-I: non-readers go through the public view (no drafts, no private types, no private assets).
    const docs = app.content.documentsFor(ctx, ids).filter((d) => d && (readAll || !d._id.startsWith('drafts.')))
    noteTypes(c, docs.map((d) => d!._type)) // TES-361: analytics records the document types a request read
    return { ctx, anonymous, docs }
  }
  // TES-473: the same read for a list too long for a URL (the SDK's getDocuments falls back to it). Never cached.
  p.post('/data/doc/:dataset', { whilePaused: true }, async (c) => {
    const b = await body(c)
    const ids = (b as { ids?: unknown }).ids
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string' && x)) throw badRequest('ids must be an array of document ids', { example: { ids: ['post-1', 'drafts.post-2'] } })
    if (ids.length > 100) throw new SepareError(400, 'bad_request', `At most 100 ids per request, got ${ids.length}`, { hint: 'Split the list into requests of 100 ids (the SDK\'s getDocuments does)' })
    const { docs } = readDocs(c, ids as string[])
    c.header('Cache-Control', 'private, no-store')
    return c.json({ documents: docs })
  })
  p.get('/data/doc/:dataset/:ids', (c) => {
    const ids = c.req.param('ids').split(',').filter(Boolean).slice(0, 100)
    const { ctx, anonymous, docs } = readDocs(c, ids)
    // TES-196: same caching rules as queries; tags name the documents and their types.
    const body = JSON.stringify({ documents: docs })
    const tags = [...new Set(docs.flatMap((d) => [typeTag(ctx.project.id, d!._type), docTag(ctx.project.id, d!._id)]))]
    const shared = anonymous && ctx.ds.visibility === 'public'
    const notModified = applyCacheHeaders(c, { shared, settings: ctx.project.settings, etag: etagOf(`${app.schemas.get(ctx.project.id).version}\0${c.req.param('ids')}`, body, ''), tags: shared ? surrogateKeys(ctx.project.id, ctx.ds.name, tags) : undefined })
    if (notModified) return notModified
    return c.body(body, 200, { 'content-type': 'application/json' })
  })
  p.get('/data/info/:dataset/:id', (c) => {
    const ctx = pctx(c); need(ctx.access, 'content:read', ctx.ds.name)
    return c.json(app.content.documentInfo(ctx, c.req.param('id')))
  })
  // TES-482: what links here, with how (a field, a mention or a link in rich text with its snippet, a relation page
  // property). Read through the caller's own view, like a query: anonymous callers get the public view of a public
  // dataset (the same answer as *[references($id)]); a target the caller may not read is 404.
  p.get('/data/backlinks/:dataset/:id', (c) => {
    const ctx = pctx(c)
    const q = c.req.query()
    const answer = app.content.backlinks(ctx, c.req.param('id'), { perspective: q.perspective, types: q.types, limit: q.limit, cursor: q.cursor, includeTree: q.includeTree, kind: q.kind })
    noteTypes(c, answer.backlinks.map((b) => b.type))
    c.header('Cache-Control', 'private, no-store')
    return c.json(answer)
  })
  // TES-911: the relation graph of a dataset: by type, by document, around one type or one document, with findings.
  // For callers with content:read only (it reads the whole dataset); everything goes through the caller's own view.
  p.get('/data/graph/:dataset', (c) => {
    const ctx = pctx(c); need(ctx.access, 'content:read', ctx.ds.name)
    const q = c.req.query()
    const answer = app.content.relationGraph(ctx, { by: q.by, id: q.id, depth: q.depth, focus: q.focus, types: q.types, kinds: q.kinds, perspective: q.perspective, limit: q.limit, findings: q.findings })
    noteTypes(c, answer.documents ? [...new Set(answer.documents.map((d) => d.type))] : [])
    c.header('Cache-Control', 'private, no-store')
    return c.json(answer)
  })
  /**
   * The context of a write route: anonymous callers get 401, and TES-743 (F10) a caller with no permission in the
   * project at all gets its refusal before the body is read, so no type name, validation message or document id of the
   * project reaches it (the HTTP error handler then answers as for an unknown project, src/auth/project-boundary.ts).
   */
  const writerCtx = (c: Context<Env>): Ctx => {
    const ctx = pctx(c)
    if (ctx.access.principal.kind === 'anonymous') throw unauthorized()
    if (!ctx.access.perms.size) throw forbidden('content:write')
    return ctx
  }
  p.post('/data/mutate/:dataset', { dryRun: true }, async (c) => {
    const ctx = writerCtx(c)
    const b = await body(c)
    const q = c.req.query()
    const run = () => app.content.mutate(ctx, b.mutations, { dryRun: bool(q.dryRun) || b.dryRun, strict: q.strict !== undefined ? bool(q.strict) : b.strict,
      transactionId: b.transactionId, returnDocuments: bool(q.returnDocuments), keepCreatedAt: bool(q.keepCreatedAt) || b.keepCreatedAt === true, personEdits: true, review: exceptionOf(b) }) // 0.29: imports by admins; TES-560
    // TES-531: the writes of an operation freeze this caller holds (separe-server migration run --url) pass that freeze.
    const held = c.req.header('x-separe-freeze')
    return c.json(held ? withHeldFreeze(app.admin, ctx.project.id, ctx.ds.name, held, freezeBy(ctx.access), run) : run())
  })
  p.post('/data/actions/:dataset', { dryRun: true }, async (c) => {
    const ctx = writerCtx(c)
    const b = await body(c)
    // 0.17: Sanity's action names and shapes, plus release and version actions (src/releases/actions.ts).
    // TES-560: a person's edit sent here (the Studio's editor) is a review of the document's AI content; nothing else is.
    return c.json(runActions(app, ctx, b.actions, { dryRun: !!b.dryRun || bool(c.req.query('dryRun')), strict: b.strict, returnDocuments: b.returnDocuments, personEdits: true, review: exceptionOf(b) }))
  })
  // TES-533: one action on many documents (src/content/bulk.ts): publish, unpublish, trash, addToRelease, setField,
  // runAction; per-document outcomes, each document through the write pipeline on its own. dryRun first.
  p.post('/data/bulk/:dataset', { dryRun: true }, async (c) => {
    const ctx = writerCtx(c)
    const b = await body(c)
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw badRequest('Body: { "ids": [...], "action": "publish" | "unpublish" | "trash" | "addToRelease" | "setField" | "runAction", "params"?, "dryRun"? }')
    return c.json(await runBulk(app, ctx, { ids: b.ids, action: b.action, params: b.params, dryRun: b.dryRun === true || bool(c.req.query('dryRun')) }))
  })
  // TES-488: create or update documents matched by a unique field (src/content/upsert.ts), from JSON documents or, TES-489,
  // CSV text (column mapping, references by a unique field; src/dataops/csv.ts). 0.121 (HTTP-11): one route for both.
  p.post('/data/upsert/:dataset', { dryRun: true }, async (c) => {
    const ctx = writerCtx(c)
    const b = await body(c)
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw badRequest('Body: { "type", "documents": [...] | "csv": "<CSV text>", "matchBy"?, "publish"?, "dryRun"?, "skipErrors"? } (csv also "mapping"?, "references"?, "lang"?)')
    const dryRun = b.dryRun === true || bool(c.req.query('dryRun'))
    if (b.csv !== undefined) {
      if (b.documents !== undefined) throw badRequest('Pass documents or csv, not both', undefined, 'documents: JSON field values; csv: CSV text with a header row')
      return c.json(importCsv(app, ctx, { ...b, dryRun }))
    }
    return c.json(upsertDocuments(app, ctx, { type: b.type, matchBy: b.matchBy, documents: b.documents, publish: b.publish === true, dryRun, skipErrors: b.skipErrors === true }))
  })
  p.post('/data/validate/:dataset', { whilePaused: true, whileReadOnly: true }, async (c) => {
    const ctx = pctx(c); need(ctx.access, 'content:read', ctx.ds.name)
    const b = await body(c)
    let docs: Record<string, unknown>[] = b.documents ?? []
    if (!Array.isArray(docs) || docs.some((d) => !d || typeof d !== 'object' || Array.isArray(d))) throw badRequest('documents must be an array of documents', undefined, '{ "documents": [{ "_type": "post", "title": "Hello" }] }')
    if (b.ids !== undefined && b.ids !== null && (!Array.isArray(b.ids) || b.ids.some((id: unknown) => typeof id !== 'string'))) throw badRequest('ids must be an array of document ids', undefined, '{ "ids": ["post-1", "drafts.post-2"] }')
    if (docs.length + (b.ids?.length ?? 0) > 1000) throw new SepareError(413, 'too_large', 'At most 1000 documents per validation request', { hint: 'Validate in batches of up to 1000 documents; GET /data/issues/<dataset> lists the stored validation issues of the whole dataset' })
    if (b.ids) docs = docs.concat(app.content.getDocuments(ctx, b.ids).filter(Boolean) as any)
    if (b.query) { const r = app.content.query(ctx, b.query, b.params ?? {}, 'raw').result; docs = docs.concat(Array.isArray(r) ? r : r ? [r] : []) }
    return c.json({ results: app.content.validateDocs(ctx, docs, { forPublish: b.forPublish !== false }) })
  })
  // TES-514: data integrity (src/content/integrity.ts). What stored documents hold that the schema does not describe:
  // the report of a dataset or a type (paged), one document, documents as given (the Studio editor), and the clean-up.
  // Reads need content:read and answer through the caller's own view; the clean-up needs content:write (published
  // versions: content:publish) and writes through ContentService.mutate, one transaction per stored version.
  p.get('/data/integrity/:dataset', (c) => {
    const ctx = pctx(c); need(ctx.access, 'content:read', ctx.ds.name)
    const q = c.req.query()
    const report = scanIntegrity(app.content, ctx, { type: q.type, kinds: q.kinds, limit: q.limit, cursor: q.cursor, details: q.details, values: q.values })
    noteTypes(c, report.documents.map((d) => d.type))
    c.header('Cache-Control', 'private, no-store')
    return c.json(report)
  })
  p.get('/data/integrity/:dataset/:id', (c) => {
    const ctx = pctx(c); need(ctx.access, 'content:read', ctx.ds.name)
    const q = c.req.query()
    const r = checkDocument(app.content, ctx, c.req.param('id'), { values: q.values, kinds: q.kinds })
    noteTypes(c, [r.type])
    c.header('Cache-Control', 'private, no-store')
    return c.json(r)
  })
  p.post('/data/integrity/:dataset/check', { whilePaused: true }, async (c) => {
    const ctx = pctx(c); need(ctx.access, 'content:read', ctx.ds.name)
    const b = await body(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(checkBodies(app.content, ctx, b.documents, { moveTargets: b.moveTargets, values: b.values }))
  })
  p.post('/data/integrity/:dataset/clean', { dryRun: true }, async (c) => {
    const ctx = writerCtx(c)
    need(ctx.access, 'content:write', ctx.ds.name)
    const b = await body(c)
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw badRequest('Body: { "ids" | "type", "kinds", "paths"?, "move"?, "versions"?, "limit"?, "cursor"?, "dryRun"? }')
    const r = cleanUp(app.content, ctx, { ...b, dryRun: b.dryRun === true || bool(c.req.query('dryRun')) })
    // The documents are content events of their own (document.edited); this is the one summary of the clean-up.
    if (!r.dryRun && r.cleaned) app.activity.record({ action: 'data_integrity.cleaned', projectId: ctx.project.id, dataset: ctx.ds.name, target: r.type ? { type: 'type', id: r.type } : { type: 'document', id: r.documents[0]?.documentId },
      details: { kinds: r.kinds, versions: r.versions, cleaned: r.cleaned, skipped: r.skipped, fixes: r.fixes, fixesByKind: r.fixesByKind }, actor: ctx.access })
    return c.json(r)
  })
  p.get('/data/issues/:dataset', (c) => { const ctx = pctx(c); need(ctx.access, 'content:read', ctx.ds.name); return c.json(app.content.issues(ctx)) })
  p.get('/data/history/:dataset/documents/:id', (c) => {
    const ctx = pctx(c); need(ctx.access, 'content:read', ctx.ds.name)
    app.content.assertReadable(ctx, c.req.param('id'))
    const rev = c.req.query('revision')
    if (rev) {
      const doc = app.store.revision(ctx.ds, c.req.param('id'), rev)
      // TES-450: the snapshot itself must be readable. An id used again by another type, or a revision from the time
      // the document was private, was returned to a reader whose scope only covers the document as it is now.
      if (!doc || !app.content.canRead(ctx, doc)) throw notFound('Revision')
      return c.json({ document: app.content.redact(ctx, doc) }) // TES-858: private fields only for content:private-fields
    }
    // TES-950: each row names the revision before it (`previous`), also when that one is past the limit.
    const revisions = withPrevious(app.store.history(ctx.ds, c.req.param('id'), HISTORY_ROWS)).slice(0, queryInt(c.req.query('limit'), { def: 50, max: 200 }))
    // WS-R (TES-014): ?group=1 also returns `groups`: consecutive edits by one author within the project's window
    // (settings.history.groupWindowMinutes, default 10; ?groupWindow=<minutes> overrides, 0 = no grouping).
    if (!bool(c.req.query('group'))) return c.json({ revisions })
    const gw = c.req.query('groupWindow')
    const minutes = gw !== undefined && gw !== '' ? Number(gw) : historySettings(ctx.project.settings).groupWindowMinutes
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > 1440) throw badRequest('groupWindow must be a number of minutes between 0 and 1440')
    return c.json({ revisions, groupWindowMinutes: minutes, groups: groupRevisions(revisions, minutes * 60_000) })
  })
  // TES-482 (N4): two versions compared field by field, rich text by block and word. ?from=<rev> (required),
  // ?to=<rev> (default: the current version), ?changed=1 lists only the changed fields.
  p.get('/data/history/:dataset/documents/:id/diff', (c) => {
    const ctx = pctx(c); need(ctx.access, 'content:read', ctx.ds.name)
    app.content.assertReadable(ctx, c.req.param('id'))
    return c.json(revisionDiff(app.content, ctx, c.req.param('id'), c.req.query('from') ?? '', c.req.query('to') || null, { onlyChanged: bool(c.req.query('changed')) }))
  })
  // TES-950: only the names of the changed fields, for several pairs of revisions at once (the rows of a history list).
  p.get('/data/history/:dataset/documents/:id/changes', (c) => {
    const ctx = pctx(c); need(ctx.access, 'content:read', ctx.ds.name)
    app.content.assertReadable(ctx, c.req.param('id'))
    return c.json({ changes: changedFields(app.content, ctx, c.req.param('id'), (c.req.query('pairs') ?? '').split(',').filter(Boolean)) })
  })

  // assets
  const upload = (kind: 'image' | 'file') => async (c: Context<Env>) => {
    const ctx = pctx(c)
    need(ctx.access, 'assets:write', ctx.ds.name)
    // QQ: the project's limit (settings.media.maxImageMb / maxFileMb), capped by the instance; the hint names the setting.
    const limit = uploadLimit(ctx.project.settings.media, kind, kind === 'image' ? app.config.maxImageBytes : app.config.maxFileBytes)
    if (Number(c.req.header('content-length') ?? 0) > limit.bytes) throw new SepareError(413, 'too_large', `Upload too large (the limit is ${Math.round(limit.bytes / 1048576)} MB)`, { hint: limit.hint })
    // TES-233: optional per-field limit (a field's options.maxSize, in bytes), checked before and after reading.
    const fieldMax = c.req.query('maxSize') ? Math.floor(Number(c.req.query('maxSize'))) : undefined
    if (fieldMax !== undefined && !(fieldMax > 0)) throw badRequest('maxSize must be a positive number of bytes')
    const tooLarge = (size: number) => new SepareError(413, 'asset_too_large', `The file is ${formatBytes(size)}; this field accepts at most ${formatBytes(fieldMax!)}`, {
      details: { size, maxSize: fieldMax }, hint: 'Upload a smaller file (compress or resize it first)' })
    const declared = Number(c.req.header('content-length') ?? 0)
    if (fieldMax && !(c.req.header('content-type') ?? '').startsWith('multipart/form-data') && declared > fieldMax) throw tooLarge(declared)
    let bytes: Uint8Array
    let filename = c.req.query('filename')
    const ct = c.req.header('content-type') ?? ''
    if (ct.startsWith('multipart/form-data')) {
      const form = await c.req.formData()
      const file = form.get('file')
      if (!(file instanceof File)) throw badRequest('multipart upload needs a "file" field')
      bytes = new Uint8Array(await file.arrayBuffer())
      filename ??= file.name
    } else bytes = new Uint8Array(await c.req.arrayBuffer())
    if (fieldMax && bytes.byteLength > fieldMax) throw tooLarge(bytes.byteLength)
    // WS-P (TES-221): optional accept list (a field's options.accept), checked against the sniffed type.
    const acceptList = c.req.query('accept')
    if (acceptList && bytes.byteLength) {
      const mimeType = sniff(bytes, filename)
      if (!matchesAccept({ mimeType, extension: extensionFor(mimeType, filename), originalFilename: filename }, acceptList)) {
        throw new SepareError(415, 'asset_type_not_accepted', `${mimeType} is not accepted here (accepted: ${acceptList})`, { details: { mimeType, accept: acceptList }, hint: 'Upload a file of an accepted type' })
      }
    }
    const folder = assetFolders(app).uploadTarget(ctx, c.req.query('folder')) // TES-546: 404 before the file is stored
    const visibility = parseVisibility(c.req.query('visibility')) // TES-982
    const r = assetFolders(app).place(ctx, await app.uploadAsset(ctx, bytes, { kind, filename, title: c.req.query('title'), altText: c.req.query('altText'), private: bool(c.req.query('private')), folder, visibility }), folder)
    return c.json(r, r.deduplicated ? 200 : 201)
  }
  p.post('/assets/images/:dataset', upload('image'))
  p.post('/assets/files/:dataset', upload('file'))
  p.post('/assets/import/:dataset', async (c) => {
    const ctx = pctx(c)
    const b = await body(c)
    if (!b.url) throw badRequest('url is required')
    const folder = assetFolders(app).uploadTarget(ctx, b.folder) // TES-546
    return c.json(assetFolders(app).place(ctx, await app.importAsset(ctx, b.url, { ...b, folder, visibility: parseVisibility(b.visibility) }), folder), 201)
  })
  p.delete('/assets/:dataset/:assetId', { dryRun: true }, async (c) => {
    // TES-545: a library file goes with its earlier versions; a private file (a form upload) on its own. dryRun for both.
    const r = await mediaLibrary(app).delete(pctx(c), c.req.param('assetId'), { force: bool(c.req.query('force')), dryRun: bool(c.req.query('dryRun')) })
    return c.json({ ok: true, deleted: r.deleted, versions: r.versions, dryRun: r.dryRun })
  })

  // self-description for agents
  p.get('/llms.txt', (c) => {
    const project = app.project(c.req.param('pid')!)
    const a = access(c, project.id)
    // TES-747: an agent that fetched the guide without a token learns how to send one.
    if (!project.settings.exposeSchema && a.principal.kind === 'anonymous') throw unauthorized('Authentication required', `Send a project token (Authorization: Bearer tsk_…; create one in Settings › API › Tokens or with separe-server tokens create --project ${project.id} --role viewer), or read separe://${project.id}/llms.txt over an authenticated MCP connection`)
    if (!project.settings.exposeSchema) need(a, 'content:read')
    // WS-I: anonymous (exposeSchema) readers never see private types or their field definitions.
    // TES-531 (4), intended: a project reader with content:read gets the whole schema, private types included, even
    // without a types.read grant. A grant guards private documents (personal data), not the model: the same reader
    // gets the whole schema from GET /v1/projects/:pid/schema, get_schema and separe://schema, and needs it for typegen
    // and the website's form code. Only the anonymous view hides the names and fields of private types.
    const full = canReadPrivate(a, project.settings.defaultDataset)
    const schema = full ? app.schemas.get(project.id) : publicSchema(app.schemas.get(project.id))
    return c.text(agentGuide(app, project, schema))
  })
  p.get('/schema.json', (c) => {
    const project = app.project(c.req.param('pid')!)
    const a = access(c, project.id)
    if (!project.settings.exposeSchema) need(a, 'content:read')
    const full = canReadPrivate(a, project.settings.defaultDataset)
    const s = full ? app.schemas.get(project.id) : publicSchema(app.schemas.get(project.id))
    const forms = publicForms(app.schemas.get(project.id), `${app.config.publicUrl}/p/${project.id}/v1`)
    return c.json({ version: s.version, locales: localeList(project.settings), defaultLocale: project.settings.i18n.defaultLanguage, types: s.def.types, ...(forms.length ? { forms } : {}) })
  })


}
