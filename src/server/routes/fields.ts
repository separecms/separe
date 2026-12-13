// WS-L field types: the registry (GET /v1/field-types), oEmbed resolution for embed fields, address search for
// geopoint fields. (0.17: the ACF converter is CLI only: `separe migration import-acf`.) Every route authenticates; outbound fetches are rate limited and SSRF-guarded.
import { allowWhilePaused } from '../read-only.ts' // TES-460
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { SepareError, unauthorized } from '../../lib/errors.ts'
import { describeFieldTypeDef, listFieldTypes, FIELD_CATEGORIES } from '../../schema/fields/index.ts'
import { EmbedResolver } from '../../media/embed.ts'
import { Geocoder } from '../../media/geocode.ts'
import { geocodeSettings, describeGeocodeSettings, updateGeocodeSettings } from '../../media/geocode-settings.ts' // TES-655
import { refreshEmbeds } from '../../media/embed-refresh.ts' // WS-G (TES-179)
import { describeEmbedSettings, describeInstanceEmbedSettings, metaToken, setInstanceEmbedSettings, setProjectEmbedSettings } from '../../media/embed-settings.ts' // TES-388
import { RateLimiter, perMinute } from '../../lib/rate-limit.ts'
import { principalKey } from '../../auth/permissions.ts'
import { type Env, type Http, type Helpers, queryInt } from './shared.ts'

/** Shared per process (tests replace the fetchers). */
export const fieldServices = { embed: new EmbedResolver(), geocode: new Geocoder(), limits: new RateLimiter() }

const EMBED_PER_MINUTE = 60
const GEOCODE_PER_MINUTE = 30

function limit(key: string, max: number, what: string) {
  const d = fieldServices.limits.take(key, perMinute(max))
  if (!d.ok) throw new SepareError(429, 'rate_limited', `Too many ${what} requests; try again in ${d.retryAfter} s`, { headers: { 'Retry-After': String(d.retryAfter) } })
}

/** Who is calling (user id or token id); anonymous callers are rejected. */
function caller(c: Context<Env>): string {
  const p = c.get('principal')
  if (p.kind !== 'user' && p.kind !== 'token') throw unauthorized()
  return principalKey(p)!
}

export function registerFields(http: Http, app: App, h: Helpers) {
  const { access, need, body, bool } = h
  const dry = (c: Context<Env>, b: { dryRun?: unknown }) => b.dryRun === true || bool(c.req.query('dryRun'))

  http.get('/v1/field-types', (c) => {
    caller(c)
    const category = c.req.query('category')
    const types = listFieldTypes().filter((t) => !category || t.category === category).map(describeFieldTypeDef)
    c.header('Cache-Control', 'private, max-age=60')
    return c.json({ categories: FIELD_CATEGORIES, fieldTypes: types })
  })

  http.post('/v1/projects/:pid/embed/resolve', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:write')
    limit(`embed:${a.projectId}`, EMBED_PER_MINUTE, 'embed')
    const b = await body<{ url?: unknown; providers?: unknown; fresh?: unknown }>(c)
    const providers = Array.isArray(b.providers) ? b.providers.filter((x): x is string => typeof x === 'string') : undefined
    // 0.43 (TES-394): fresh asks the provider again (the Studio's Refresh, resolve_embed fresh: true); still rate-limited above.
    const r = await fieldServices.embed.resolve(b.url, { providers, fresh: b.fresh === true, metaToken: metaToken(app, a.projectId).token }) // TES-388
    c.header('Cache-Control', 'private, no-store')
    return c.json(r)
  })
  allowWhilePaused(http, 'POST', '/v1/projects/:pid/embed/resolve') // TES-460: answers while saving is paused

  // TES-388: the Meta app token for Instagram and Facebook embeds (write-only; src/media/embed-settings.ts).
  http.get('/v1/projects/:pid/embed/settings', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    c.header('Cache-Control', 'private, no-store')
    return c.json(describeEmbedSettings(app, a.projectId))
  })
  http.patch('/v1/projects/:pid/embed/settings', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body<{ metaToken?: unknown; dryRun?: unknown }>(c)
    const r = setProjectEmbedSettings(app, a.projectId, b, dry(c, b))
    if (!r.dryRun && 'metaToken' in b) app.activity.record({ action: b.metaToken ? 'project.embed_token_set' : 'project.embed_token_removed', projectId: a.projectId, actor: a, target: { type: 'project', id: a.projectId }, details: { provider: 'meta' } })
    return c.json(r)
  })
  http.get('/v1/instance/embed/settings', (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(describeInstanceEmbedSettings(app))
  })
  http.patch('/v1/instance/embed/settings', async (c) => {
    h.instanceAdmin(c)
    const b = await body<{ metaToken?: unknown; dryRun?: unknown }>(c)
    const r = setInstanceEmbedSettings(app, b, dry(c, b))
    if (!r.dryRun && 'metaToken' in b) app.activity.record({ action: b.metaToken ? 'instance.embed_token_set' : 'instance.embed_token_removed', actor: c.get('principal'), target: { type: 'embeds', id: 'instance' }, details: { provider: 'meta' } })
    return c.json(r)
  })

  // TES-655: the address search of map fields (Server admin › Site address › Address search; src/media/geocode-settings.ts).
  http.get('/v1/instance/geocode', (c) => {
    h.instanceAdmin(c)
    return c.json(describeGeocodeSettings(app))
  })
  http.patch('/v1/instance/geocode', async (c) => {
    h.instanceAdmin(c)
    const b = await body<Record<string, unknown>>(c)
    const r = updateGeocodeSettings(app, b, dry(c, b))
    if (!r.dryRun && r.changed) app.activity.record({ action: 'instance.geocode_updated', actor: c.get('principal'), target: { type: 'geocode', id: 'instance' }, details: { enabled: r.settings.enabled, url: r.settings.url } })
    return c.json(r)
  })

  // WS-G (TES-179): re-resolve embed previews older than olderThanDays (default 30) or never resolved; dryRun reports.
  http.post('/v1/projects/:pid/embeds/refresh', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:write')
    const b = await body<{ dataset?: unknown; ids?: unknown; olderThanDays?: unknown; limit?: unknown; dryRun?: unknown }>(c)
    const project = app.project(a.projectId)
    const ds = app.dataset(project, typeof b.dataset === 'string' ? b.dataset : undefined)
    need(a, 'content:write', ds.name)
    if (b.ids !== undefined && (!Array.isArray(b.ids) || b.ids.some((x) => typeof x !== 'string'))) throw new SepareError(400, 'bad_request', 'ids must be an array of document ids')
    for (const k of ['olderThanDays', 'limit'] as const) if (b[k] !== undefined && typeof b[k] !== 'number') throw new SepareError(400, 'bad_request', `${k} must be a number`)
    const r = await refreshEmbeds(app, { project, ds, access: a }, { ids: b.ids as string[] | undefined, olderThanDays: b.olderThanDays as number | undefined, limit: b.limit as number | undefined, dryRun: b.dryRun === true || bool(c.req.query('dryRun')) },
      { resolver: fieldServices.embed, take: () => fieldServices.limits.take(`embed:${a.projectId}`, perMinute(EMBED_PER_MINUTE)) })
    return c.json(r)
  })

  http.get('/v1/geocode', async (c) => {
    const who = caller(c)
    limit(`geocode:${who}`, GEOCODE_PER_MINUTE, 'address search')
    const r = await fieldServices.geocode.search(c.req.query('q'), { limit: queryInt(c.req.query('limit'), { def: 5, max: 10 }), lang: c.req.query('lang') }, geocodeSettings(app))
    c.header('Cache-Control', 'private, max-age=3600')
    return c.json(r)
  })
}
