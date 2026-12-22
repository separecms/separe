// WS-G (TES-179): re-resolve stale embed values. An embed stores the oEmbed preview it was saved with (title, thumbnail
// with its size, html, fetchedAt); providers change those over time. This finds embed values older than a threshold (or
// without a preview), resolves them again through the SSRF-guarded resolver and writes the new preview where the value
// lives: the draft in place, the published document in place (needs content:publish; otherwise it is skipped and
// reported). Each document is its own transaction, so one failure never blocks the rest. Used by POST …/embeds/refresh,
// MCP call_api POST /v1/projects/<project>/embeds/refresh and `separe embeds refresh` (cron). 0.43 (TES-394): the thumbnail stays the provider's URL
// with its size, replaced by the new answer's (never copied into the media library).
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import type { EmbedResolver, EmbedValue } from './embed.ts'
import { can } from '../auth/permissions.ts'
import { SepareError, clientError } from '../lib/errors.ts'
import { metaToken } from './embed-settings.ts' // TES-388
import { embedProviderName, isSocialProvider } from '../../sdk/embed.js'
import { IDENT } from '../lib/names.ts'

interface RefreshOptions {
  /** Embeds fetched longer ago than this are stale (default 30). 0 = every embed. */
  olderThanDays?: number
  /** Only these document ids (base ids; drafts and published versions are both looked at). */
  ids?: string[]
  /** At most this many embeds are resolved per call (default 25, max 200); the rest is reported as `remaining`. */
  limit?: number
  dryRun?: boolean
}

interface RefreshDeps {
  resolver: Pick<EmbedResolver, 'resolve'>
  /** Rate limit per resolved URL; false stops the run (the rest is reported as remaining). */
  take?: () => { ok: boolean; retryAfter?: number }
  now?: () => number
}

interface Found { docId: string; path: string; value: Record<string, unknown> }

/** TES-392: social snapshot fields a refresh keeps when the new answer lacks them (the thumbnail is kept with its size, below). */
const SNAPSHOT = ['authorName', 'authorHandle', 'authorUrl', 'text', 'publishedAt', 'postId'] as const
/** 0.43 (TES-394): the thumbnail and its size travel together: a new URL never keeps the old size. */
const THUMB = ['thumbnailUrl', 'thumbnailWidth', 'thumbnailHeight'] as const
const KEYS = ['provider', 'title', 'authorName', 'authorHandle', 'authorUrl', 'text', 'publishedAt', 'postId', ...THUMB, 'html', 'width', 'height', 'fetchedAt'] as const

/** Every embed value in a document with its patch path (`body[_key=="k"].video`, `gallery[2]`). */
function findEmbeds(doc: Doc): Found[] {
  const out: Found[] = []
  const walk = (v: unknown, path: string) => {
    if (Array.isArray(v)) {
      v.forEach((el, i) => {
        const key = el && typeof el === 'object' && typeof (el as Record<string, unknown>)._key === 'string' ? (el as Record<string, unknown>)._key as string : null
        walk(el, `${path}${key && /^[A-Za-z0-9_-]+$/.test(key) ? `[_key=="${key}"]` : `[${i}]`}`)
      })
      return
    }
    if (!v || typeof v !== 'object') return
    const o = v as Record<string, unknown>
    if (o._type === 'embed' && typeof o.url === 'string' && path) { out.push({ docId: doc._id, path, value: o }); return }
    for (const [k, x] of Object.entries(o)) {
      if (k.startsWith('_') || !IDENT.test(k)) continue
      walk(x, path ? `${path}.${k}` : k)
    }
  }
  walk(doc, '')
  return out
}

export function isStale(value: Record<string, unknown>, olderThanDays: number, now: number): boolean {
  const at = typeof value.fetchedAt === 'string' ? Date.parse(value.fetchedAt) : NaN
  if (Number.isNaN(at)) return true
  if (!value.title && !value.html && !value.thumbnailUrl) return true // never resolved (saved as a bare URL)
  return now - at >= olderThanDays * 864e5
}

export async function refreshEmbeds(app: App, ctx: Ctx, opts: RefreshOptions, deps: RefreshDeps) {
  if (!can(ctx.access, 'content:write', ctx.ds.name)) throw new SepareError(403, 'forbidden', 'Missing permission: content:write', { details: { required: 'content:write' } })
  const schema = app.schemas.get(ctx.project.id)
  // TES-173: a schema object type named "embed" wins over the field type; its values are not oEmbed previews.
  if (schema.def.types.some((t) => t.name === 'embed')) {
    return { dryRun: !!opts.dryRun, scanned: 0, stale: 0, refreshed: [], failed: [], skipped: [], remaining: 0, note: 'This project defines its own "embed" object type; there are no oEmbed values to refresh' }
  }
  const days = opts.olderThanDays ?? 30
  if (!Number.isFinite(days) || days < 0) throw new SepareError(400, 'bad_request', 'olderThanDays must be 0 or more')
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? 25)), 200)
  const now = (deps.now ?? Date.now)()
  const mayPublish = can(ctx.access, 'content:publish', ctx.ds.name)
  const token = metaToken(app, ctx.project.id).token // TES-388: Instagram and Facebook
  const wanted = opts.ids?.length ? new Set(opts.ids.map((id) => id.replace(/^drafts\./, ''))) : null
  const docs = app.content.viewFor(ctx, 'raw').all().filter((d) => !String(d._type).startsWith('separe.') && (!wanted || wanted.has(d._id.replace(/^drafts\./, ''))))

  const stale: Found[] = []
  const skipped: { id: string; path: string; reason: string }[] = []
  for (const d of docs) {
    for (const f of findEmbeds(d)) {
      if (!isStale(f.value, days, now)) continue
      if (!d._id.startsWith('drafts.') && !mayPublish) { skipped.push({ id: d._id, path: f.path, reason: 'published document: needs content:publish' }); continue }
      stale.push(f)
    }
  }
  const refreshed: { id: string; path: string; url: string; title?: string }[] = []
  const failed: { id: string; path: string; url: string; error: { code: string; message: string } }[] = []
  const patches = new Map<string, Record<string, unknown>>()
  let done = 0
  let retryAfter: number | undefined
  const resolved = new Map<string, Promise<{ embed: EmbedValue; partial?: true; warning?: { code: string; message: string } }>>() // a URL used in a draft and its published version is fetched once
  for (const f of stale) {
    const url = f.value.url as string
    if (!resolved.has(url)) {
      if (resolved.size >= limit) break
      const t = deps.take?.()
      if (t && !t.ok) { retryAfter = t.retryAfter; break }
      resolved.set(url, deps.resolver.resolve(url, { fresh: true, metaToken: token }))
    }
    done++
    try {
      const { embed, partial, warning } = await resolved.get(url)!
      // TES-392: the network refused the server; keep a stored snapshot instead of a thinner link card (a bare URL takes it).
      const has = (k: string) => f.value[k] !== undefined && f.value[k] !== ''
      if (partial && ['title', 'text', 'authorName', 'html', 'thumbnailUrl'].some(has)) { failed.push({ id: f.docId, path: f.path, url, error: { code: warning?.code ?? 'embed_provider_refused', message: warning?.message ?? 'The provider refused the request' } }); continue }
      const next: Record<string, unknown> = { _type: 'embed', ...(f.value._key ? { _key: f.value._key } : {}), url }
      for (const k of KEYS) if ((embed as EmbedValue)[k] !== undefined) next[k] = (embed as EmbedValue)[k]
      // TES-392: networks stop sending fields (Meta's author and caption, TikTok's caption); a refresh never erases what
      // the stored snapshot has. The generic "<Network> post" title gives way to the stored one too.
      if (isSocialProvider(embed.provider)) {
        for (const k of SNAPSHOT) if (next[k] === undefined && has(k)) next[k] = f.value[k]
        if (next.thumbnailUrl === undefined && has('thumbnailUrl')) for (const k of THUMB) if (has(k)) next[k] = f.value[k]
        if (next.title === `${embedProviderName(embed.provider)} post` && has('title')) next.title = f.value.title
      }
      ;(patches.get(f.docId) ?? patches.set(f.docId, {}).get(f.docId)!)[f.path] = next
      refreshed.push({ id: f.docId, path: f.path, url, ...(embed.title ? { title: embed.title } : {}) })
    } catch (e) {
      const err = e instanceof SepareError ? { code: e.code, message: e.message } : { code: 'embed_failed', message: clientError(e, 'embed refresh').message } // WS-Y (Y-08)
      failed.push({ id: f.docId, path: f.path, url, error: err })
    }
  }
  // One transaction per document: a conflict or validation problem in one never blocks the others.
  if (!opts.dryRun) {
    for (const [id, set] of patches) {
      try { app.content.mutate(ctx, [{ patch: { id, set } } as never], { strict: false, review: { exempt: true } }) } catch (e) {
        const err = e instanceof SepareError ? { code: e.code, message: e.message } : { code: 'internal_error', message: clientError(e, 'embed refresh').message } // WS-Y (Y-08)
        for (const r of refreshed.filter((x) => x.id === id)) failed.push({ id, path: r.path, url: r.url, error: err })
        for (let i = refreshed.length - 1; i >= 0; i--) if (refreshed[i].id === id) refreshed.splice(i, 1)
      }
    }
  }
  return {
    dryRun: !!opts.dryRun, scanned: docs.length, stale: stale.length + skipped.length, refreshed, failed, skipped,
    remaining: Math.max(0, stale.length - done), ...(retryAfter ? { retryAfter } : {}),
    ...(stale.length - done > 0 ? { hint: 'Call again to refresh the rest (each call resolves at most `limit` embeds)' } : {}),
  }
}
