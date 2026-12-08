// WS-K 0.5 (TES-247): the UI dictionary (docs/guides/localization.md#ui-dictionary).
//   GET    /v1/projects/:pid/i18n/dictionary                ?q=&prefix=   entries + languages + issues (content:read)
//   PUT    /v1/projects/:pid/i18n/dictionary                { entries: { key: { messages, description? } | null }, replace?, dryRun? } (content:publish)
//                                                           (0.121: the one write; null deletes a key, `missing` lists keys that were not there)
//   GET    /v1/projects/:pid/i18n/dictionary/types          TypeScript: DictionaryKey + DictionaryParams (content:read)
//   GET    /p/:pid/:ver/i18n/dictionary                     ?locale=sk&prefix=   delivery: resolved with fallbacks, cached + ETagged
// WS-I 0.15: missing-key registration (i18next saveMissing), for websites in development and `separe i18n extract`:
//   POST   /p/:pid/:ver/i18n/dictionary/missing             { keys: [{ key, defaultValue?, description?, params? }], source?, lang?, dryRun? }
//          (dictionary:register; content:publish implies it. TES-517: the only registration route; the management twin is gone)
// Registration creates new keys only (status "new"), never changes an existing one, answers with key names the caller
// sent (created / existing) and nothing else, and is rate limited per credential.
// The delivery endpoint is public when the project's default dataset is public (like /p/:pid/v1/sites); otherwise it
// needs a token with content:read. Changes purge the CDN tag `separe:<projectId>:dictionary` and send a webhook (src/i18n/notify.ts).
import { Hono, type Context } from 'hono'
import { createHash } from 'node:crypto'
import type { App } from '../context.ts'
import type { Project } from '../../store/types.ts'
import { SepareError, badRequest, unauthorized } from '../../lib/errors.ts'
import { publicCacheControl, PRIVATE_CACHE_CONTROL, etagMatches } from '../../cache/http.ts'
import { projectTag, projectScoped } from '../../cache/tags.ts'
import { announceChange } from '../../i18n/notify.ts'
import { RateLimiter, perMinute } from '../../lib/rate-limit.ts'
import { principalKey, type Access } from '../../auth/permissions.ts'
import type { Env, Http, Helpers } from './shared.ts'

import { checkApiVersion } from './shared.ts'
export function dictionaryView(app: App, project: Project, q: { q?: string; prefix?: string; status?: string } = {}) {
  const i18n = project.settings.i18n!
  if (q.status !== undefined && q.status !== '' && q.status !== 'new' && q.status !== 'reviewed') throw badRequest('status is "new" or "reviewed"')
  const entries = app.dictionary.entries(project.id, { q: q.q, prefix: q.prefix, status: (q.status || undefined) as 'new' | 'reviewed' | undefined })
  return {
    languages: i18n.languages.map((l) => ({ id: l.id, tag: l.tag, title: l.title, nativeName: l.nativeName, enabled: l.enabled })),
    defaultLanguage: i18n.defaultLanguage,
    entries,
    issues: app.dictionary.issues(project, entries),
    /** WS-I 0.15: keys waiting for review (auto-registered, not yet marked reviewed). */
    counts: { new: app.dictionary.pendingCount(project.id) },
  }
}

/** WS-I 0.15: requests per minute and credential for missing-key registration. */
export const REGISTER_RATE = 30
const registerLimiter = new RateLimiter()

/**
 * WS-I 0.15: register missing keys (POST …/i18n/dictionary/missing and the MCP tool register_dictionary_keys).
 * Needs dictionary:register. Rate limited per credential and project; audited; announces the change like other writes.
 */
export function registerMissingKeys(app: App, project: Project, a: Access, b: { keys?: unknown; source?: unknown; lang?: unknown; dryRun?: unknown }, batch?: number) {
  if (!b || typeof b !== 'object') throw badRequest('Body must be { "keys": [{ "key": "nav.contact", "defaultValue": "Contact" }] }')
  const who = principalKey(a.principal) ?? 'anonymous'
  const d = registerLimiter.take(`${project.id}:${who}`, perMinute(REGISTER_RATE))
  if (!d.ok) {
    throw new SepareError(429, 'rate_limited', `Missing-key registration is limited to ${REGISTER_RATE} requests per minute`, {
      details: { retryAfter: d.retryAfter }, headers: { 'Retry-After': String(d.retryAfter) }, hint: 'Batch keys (up to 100 per request); the SDK reporter debounces and deduplicates for you',
    })
  }
  if (b.source !== undefined && b.source !== 'auto' && b.source !== 'extract') throw badRequest('source is "auto" (reported at runtime) or "extract" (found in source code)')
  if (b.lang !== undefined && typeof b.lang !== 'string') throw badRequest('lang is a language id, e.g. "en"')
  const r = app.dictionary.register(project, b.keys, { source: b.source as 'auto' | 'extract' | undefined, lang: b.lang as string | undefined, dryRun: b.dryRun === true, author: a.author ?? null, batch })
  if (!r.dryRun && r.created.length) {
    announceChange(app, project, 'dictionary', app.admin.datasets(project.id))
    try { app.activity.record({ action: 'dictionary.register', projectId: project.id, target: { type: 'dictionary', id: r.created.length === 1 ? r.created[0] : '' }, details: { source: b.source ?? 'auto', lang: r.lang, created: r.created.slice(0, 100) }, actor: a }) } catch { /* audit is best effort */ }
  }
  return r
}

/** Test hook: forget rate-limit buckets. */
export function resetRegisterLimiter() { registerLimiter.reset() }

export function setDictionary(app: App, project: Project, b: { entries?: unknown; replace?: unknown; dryRun?: unknown }, a: Access) {
  if (!b || typeof b.entries !== 'object' || b.entries === null || Array.isArray(b.entries)) {
    throw badRequest('Body must be { "entries": { "nav.contact": { "messages": { "en": "Contact", "sk": "Kontakt" }, "description"?: "Main menu" } } }')
  }
  const r = app.dictionary.set(project, b.entries as Record<string, never>, { replace: b.replace === true, dryRun: b.dryRun === true, author: a.author ?? null, actor: a })
  if (!r.dryRun && (r.created.length || r.updated.length || r.deleted.length)) announceChange(app, project, 'dictionary', app.admin.datasets(project.id))
  return r
}

export function registerDictionary(http: Http, app: App, h: Helpers) {
  const { access, need, body, bool } = h

  http.get('/v1/projects/:pid/i18n/dictionary', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    return c.json(dictionaryView(app, app.project(a.projectId), { q: c.req.query('q'), prefix: c.req.query('prefix'), status: c.req.query('status') }))
  })
  http.get('/v1/projects/:pid/i18n/dictionary/types', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    return c.body(app.dictionary.typegen(a.projectId), 200, { 'content-type': 'text/plain; charset=utf-8' })
  })
  http.put('/v1/projects/:pid/i18n/dictionary', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:publish')
    const b = await body(c)
    return c.json(setDictionary(app, app.project(a.projectId), { ...b, dryRun: b.dryRun === true || bool(c.req.query('dryRun')) }, a))
  })

  // ---------------------------------------------------------------- delivery
  const p = new Hono<Env>()
  p.get('/i18n/dictionary', (c: Context<Env>) => {
    const ver = c.req.param('ver')
    checkApiVersion(ver)
    const project = app.project(c.req.param('pid')!)
    const a = app.identity.access(c.get('principal'), project.id)
    const ds = app.admin.dataset(project.id, project.settings.defaultDataset)
    const anonymous = a.principal.kind === 'anonymous'
    const open = ds?.visibility === 'public'
    if (!open) {
      if (anonymous) throw unauthorized('The project\'s default dataset is private; send a token with content:read')
      need(a, 'content:read')
    }
    const i18n = project.settings.i18n!
    const locale = c.req.query('locale') || c.req.query('lang') || ''
    const prefix = c.req.query('prefix') || undefined
    if (locale && !i18n.languages.some((l) => l.id === locale)) {
      throw new SepareError(422, 'unknown_locale', `Unknown locale "${locale}"`, { hint: `Languages: ${i18n.languages.map((l) => l.id).join(', ')}` })
    }
    // ETag over the dictionary content, the fallback settings and the request.
    const key = createHash('sha1').update(JSON.stringify([locale, prefix ?? '', i18n.fallbacks ?? {}, i18n.defaultLanguage])).digest('hex').slice(0, 10)
    const etag = `W/"dict-${app.dictionary.etag(project.id)}-${key}"`
    c.header('Vary', 'Authorization, Cookie', { append: true })
    c.header('ETag', etag)
    const shared = anonymous && open
    c.header('Cache-Control', shared ? publicCacheControl(project.settings) : PRIVATE_CACHE_CONTROL)
    if (shared) {
      const tags = [projectTag(project.id), projectScoped(project.id, 'dictionary')] // R-07: project-scoped
      c.header('Cache-Tag', tags.join(','))
      c.header('Surrogate-Key', tags.join(' '))
    }
    if (etagMatches(c.req.header('if-none-match'), etag)) return c.body(null, 304)
    if (locale) {
      const lang = i18n.languages.find((l) => l.id === locale)!
      return c.json({ ...app.dictionary.resolve(project, locale, { prefix }), tag: lang.tag, dir: lang.dir ?? 'ltr' })
    }
    return c.json({
      languages: i18n.languages.filter((l) => l.enabled).map((l) => l.id), defaultLanguage: i18n.defaultLanguage,
      entries: Object.fromEntries(app.dictionary.entries(project.id, { prefix }).map((e) => [e.key, e.messages])),
    })
  })
  // WS-I 0.15: missing-key registration, for the SDK's missing-key reporter (createMissingKeyReporter) and `separe i18n extract`.
  p.post('/i18n/dictionary/missing', async (c: Context<Env>) => {
    const ver = c.req.param('ver')
    checkApiVersion(ver)
    const a = access(c, c.req.param('pid')!); need(a, 'dictionary:register')
    const b = await body(c)
    return c.json(registerMissingKeys(app, app.project(a.projectId), a, { ...b, dryRun: b.dryRun === true || bool(c.req.query('dryRun')) }))
  })
  http.route('/p/:pid/:ver', p)
}
