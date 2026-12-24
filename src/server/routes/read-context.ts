// What the read routes of the query API (GROQ and GraphQL) share: which perspective and which view a request reads, who
// is refused before anything runs, and the anonymous query budget. One place, so both answer the same caller alike.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { SepareError, forbidden, badRequest } from '../../lib/errors.ts'
import { can, scopeReads, type Access } from '../../auth/permissions.ts'
import type { Perspective } from '../../store/types.ts'
import type { Ctx } from '../../content/service.ts'
import { parsePerspective } from '../../releases/perspective.ts'
import { canReadPrivate, privateTypes } from '../../content/visibility.ts'
import { readRefusal } from '../../content/views.ts'
import { CostBucket, networkKey } from '../../lib/rate-limit.ts'
import { clientIp } from '../../identity/request.ts'
import type { Env } from './shared.ts'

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

export interface ReadContext {
  /** Whose view the query reads: the caller, or an anonymous reader with `visibility: "public"`. */
  ctx: Ctx
  caller: Access
  perspective: Perspective
  /** The caller does not read the dataset itself, so its uncached work spends the anonymous budget. */
  metered: boolean
  meter<T>(fn: (gate?: () => void) => T): T
}

/** Resolves what a read request reads, or refuses it. */
export function readContext(c: Context<Env>, app: App, callerCtx: Ctx, input: { perspective?: unknown; visibility?: unknown }): ReadContext {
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
  return { ctx, caller, perspective, metered, meter }
}

// Cache status and timing only for readers: a HIT turning into a MISS would tell anonymous callers that the
// dataset changed (e.g. a private form submission), which the content-hash ETag deliberately does not.
// WS-S: a private write must not show as a cache miss to a reader that sees the type but not its private content
// (a token without the grant). A type outside its read list entirely (a custom role's) is not seen at all (as on 0.70).
export function readerOf(app: App, ctx: Ctx): boolean {
  return canReadPrivate(ctx.access, ctx.ds.name) && [...privateTypes(app.schemas.get(ctx.project.id))].every((t) => app.content.canReadType(ctx, t, 'private') || !scopeReads(ctx.access, t))
    && !app.content.hiddenIn(ctx).size // TES-556: nor a write to a restricted document the caller is not invited to
}
