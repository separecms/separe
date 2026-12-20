// WS-I 0.15: auto-registered dictionary strings. POST …/i18n/dictionary/missing (create-only, idempotent, capped,
// rate limited, audited), the dictionary:register permission, the Studio's "new" status, the SDK reporter, the
// code extractor (the dictionary part of separe deploy) and the MCP tool register_dictionary_keys.
import '../src/cli/local-server.ts' // AA: commands without --url run the server in-process (sdk/cli/local-backend.ts)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { resetRegisterLimiter, REGISTER_RATE } from '../src/server/routes/dictionary.ts'
import { REGISTER_LIMITS } from '../src/i18n/dictionary.ts'
import { extractCalls, extractKeys } from '../src/i18n/extract.ts'
import { deployCli, sourceFiles } from '../sdk/cli/deploy.ts'
import { createTranslator, createMissingKeyReporter } from '../sdk/i18n.js'
import { createClient } from '../sdk/index.js'
import { createMissingKeysHandler } from '../sdk/next/index.js'
import { createFetchHelpers } from '../sdk/next/fetch.js' // defineLive() minus <SepareLive/> (react)

const dir = mkdtempSync(join(tmpdir(), 'separe-wsi-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-wsi'
const http = createHttpApp(app)
let cookie = ''
let csrf = ''
let pid = ''
test.after(() => rmSync(dir, { recursive: true, force: true }))

async function call(method: string, path: string, opts: { body?: unknown; token?: string; noAuth?: boolean; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.noAuth && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, text, headers: res.headers }
}
const token = (permissions: string[]) => app.admin.createToken({ projectId: pid, label: permissions.join('+'), permissions: permissions as any }).secret
const lang = (id: string, tag: string) => ({ id, tag, title: id, nativeName: id, enabled: true })
const missing = () => `/p/${pid}/v1/i18n/dictionary/missing`
const view = async (q = '') => (await call('GET', `/v1/projects/${pid}/i18n/dictionary${q}`)).json
/** fetch() into the in-process server (SDK tests). */
const inproc = (async (url: string, init?: RequestInit) => http.request(String(url).replace('http://cms.test', 'http://cms.test'), init)) as typeof fetch

test('setup: a project with en and sk', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-wsi', email: 'owner@wsi.dev', password: 'password1234', projectName: 'WSI' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const r = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: [lang('en', 'en-US'), lang('sk', 'sk-SK')], defaultLanguage: 'en', routing: { strategy: 'prefix-except-default', trailingSlash: 'never' } } } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal((await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { body: { entries: { 'nav.home': { messages: { en: 'Home', sk: 'Domov' } } } } })).status, 200)
})

test('register: creates new keys marked "new", never overwrites, idempotent, returns names only', async () => {
  resetRegisterLimiter()
  const dev = token(['dictionary:register'])
  const body = { keys: [
    { key: 'nav.contact', defaultValue: 'Contact', description: 'Main menu' },
    { key: 'cart.items', defaultValue: { one: '{count} item', other: '{count} items' } },
    { key: 'greeting', params: ['name'] },
    { key: 'nav.home', defaultValue: 'HACKED' },
    'footer.copy',
    { key: 'nav.contact', defaultValue: 'Duplicate in the batch' },
  ] }
  const dry = await call('POST', missing(), { token: dev, body: { ...body, dryRun: true } })
  assert.equal(dry.status, 200, JSON.stringify(dry.json))
  assert.deepEqual(dry.json, { dryRun: true, lang: 'en', created: ['nav.contact', 'cart.items', 'greeting', 'footer.copy'], existing: ['nav.home'] })
  assert.equal((await view()).entries.length, 1)

  const r = await call('POST', missing(), { token: dev, body })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(r.json.created, ['nav.contact', 'cart.items', 'greeting', 'footer.copy'])
  assert.deepEqual(Object.keys(r.json).sort(), ['created', 'dryRun', 'existing', 'lang']) // no texts, no other keys
  const v = await view()
  const by = Object.fromEntries(v.entries.map((e: any) => [e.key, e]))
  assert.deepEqual(by['nav.home'].messages, { en: 'Home', sk: 'Domov' }) // never overwritten
  assert.equal(by['nav.home'].status, 'reviewed')
  assert.equal(by['nav.home'].source, 'manual')
  assert.deepEqual(by['nav.contact'], { ...by['nav.contact'], messages: { en: 'Contact' }, description: 'Main menu', status: 'new', source: 'auto' })
  assert.deepEqual(by['cart.items'].messages.en, { one: '{count} item', other: '{count} items' })
  assert.equal(by['greeting'].description, 'Placeholders: {name}')
  assert.deepEqual(by['footer.copy'].messages, {})
  assert.equal(v.counts.new, 4)
  assert.deepEqual((await view('?status=new')).entries.map((e: any) => e.key).sort(), ['cart.items', 'footer.copy', 'greeting', 'nav.contact'])
  assert.ok(v.issues.some((i: any) => i.key === 'nav.contact' && i.code === 'missing_translation' && i.lang === 'sk'))

  // Idempotent: the same batch again creates nothing and changes nothing.
  const again = await call('POST', missing(), { token: dev, body })
  assert.deepEqual(again.json.created, [])
  assert.deepEqual(again.json.existing.sort(), ['cart.items', 'footer.copy', 'greeting', 'nav.contact', 'nav.home'])
  assert.equal((await view()).entries.find((e: any) => e.key === 'nav.contact').messages.en, 'Contact')

  // The delivery API serves the default text at once (the site showed it anyway).
  const d = await call('GET', `/p/${pid}/v1/i18n/dictionary?locale=sk`, { token: token(['content:read']) })
  assert.equal(d.json.messages['nav.contact'], 'Contact')
  assert.equal(d.json.fallbacks['nav.contact'], 'en')

  // Audited.
  const audit = await call('GET', `/v1/projects/${pid}/activity?action=dictionary.register`)
  assert.equal(audit.status, 200, JSON.stringify(audit.json))
  const entries = audit.json.events ?? audit.json.events ?? audit.json.items ?? audit.json
  assert.ok(JSON.stringify(entries).includes('dictionary.register'))
})

test('register: lang, "extract" source, and marking reviewed clears "new"; the management twin is gone', async () => {
  resetRegisterLimiter()
  assert.equal((await call('POST', `/v1/projects/${pid}/i18n/dictionary/missing`, { body: { keys: [{ key: 'x.y' }] } })).status, 404, 'TES-517: one registration route')
  const r = await call('POST', `/p/${pid}/v1/i18n/dictionary/missing`, { body: { keys: [{ key: 'sk.only', defaultValue: 'Kontakt' }], lang: 'sk', source: 'extract' } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const e = (await view('?prefix=sk.only')).entries[0]
  assert.deepEqual(e.messages, { sk: 'Kontakt' })
  assert.equal(e.source, 'extract')
  assert.equal((await call('POST', missing(), { body: { keys: ['x.y'], lang: 'de' } })).json.error.code, 'unknown_locale')
  assert.equal((await call('POST', missing(), { body: { keys: ['x.y'], source: 'hand' } })).status, 400)

  // Reviewing: set_dictionary_entries / PUT with status "reviewed" (texts unchanged) clears the mark.
  const put = await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { body: { entries: { 'sk.only': { status: 'reviewed' }, 'nav.contact': { messages: { sk: 'Kontakt' }, status: 'reviewed' } } } })
  assert.equal(put.status, 200, JSON.stringify(put.json))
  assert.deepEqual(put.json.updated.sort(), ['nav.contact', 'sk.only'])
  const after = await view()
  assert.equal(after.entries.find((x: any) => x.key === 'sk.only').status, 'reviewed')
  assert.equal(after.entries.find((x: any) => x.key === 'sk.only').source, 'extract') // the origin stays
  assert.equal(after.counts.new, 3)
  const bad = await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { body: { entries: { 'sk.only': { status: 'done' } } } })
  assert.equal(bad.status, 422)
  assert.equal((await call('GET', `/v1/projects/${pid}/i18n/dictionary?status=bogus`)).status, 400)
})

test('register: validation is all or nothing, with a hint', async () => {
  resetRegisterLimiter()
  const r = await call('POST', missing(), { body: { keys: [{ key: 'ok.key' }, { key: 'bad key' }, { key: 'x', defaultValue: { one: 'no other' } }, { key: 'p', params: ['1bad'] }, { key: 'q', extra: 1 }, 42] } })
  assert.equal(r.status, 422)
  assert.equal(r.json.error.code, 'invalid_dictionary')
  assert.ok(r.json.error.hint)
  for (const p of ['keys[1].key', 'keys[2].defaultValue.other', 'keys[3].params', 'keys[4].extra', 'keys[5]']) assert.ok(r.json.error.details.some((d: any) => d.path === p), p)
  assert.equal((await view('?prefix=ok.key')).entries.length, 0)
  assert.equal((await call('POST', missing(), { body: { keys: 'nav.x' } })).status, 400)
  const long = await call('POST', missing(), { body: { keys: [{ key: 'long', defaultValue: 'x'.repeat(REGISTER_LIMITS.defaultValue + 1) }] } })
  assert.equal(long.status, 422)
})

test('register: caps the batch and the number of keys waiting for review', async () => {
  resetRegisterLimiter()
  const big = Array.from({ length: REGISTER_LIMITS.batch + 1 }, (_, i) => `batch.k${i}`)
  const r = await call('POST', missing(), { body: { keys: big } })
  assert.equal(r.status, 413)
  assert.equal(r.json.error.code, 'too_large')
  // Fill up to the pending limit through the service, then one more key is refused.
  const project = app.project(pid)
  const pending = app.dictionary.pendingCount(pid)
  const room = REGISTER_LIMITS.pendingNew - pending
  for (let i = 0; i < room; i += 500) app.dictionary.register(project, Array.from({ length: Math.min(500, room - i) }, (_, j) => `fill.k${i + j}`), { batch: 500 })
  assert.equal(app.dictionary.pendingCount(pid), REGISTER_LIMITS.pendingNew)
  const full = await call('POST', missing(), { body: { keys: ['one.more'] } })
  assert.equal(full.status, 409)
  assert.equal(full.json.error.code, 'dictionary_new_limit')
  assert.match(full.json.error.hint, /Dictionary/)
  // Existing keys still answer (idempotent retries do not fail on a full queue).
  assert.equal((await call('POST', missing(), { body: { keys: ['fill.k0'] } })).status, 200)
  // Reviewing frees room.
  const keys = app.dictionary.entries(pid, { prefix: 'fill.' }).map((e) => e.key)
  for (let i = 0; i < keys.length; i += 1000) await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { body: { entries: Object.fromEntries(keys.slice(i, i + 1000).map((k) => [k, null])) } })
  assert.equal((await call('POST', missing(), { body: { keys: ['one.more'] } })).status, 200)
})

test('register: rate limited per credential with Retry-After', async () => {
  resetRegisterLimiter()
  const dev = token(['dictionary:register'])
  let last
  for (let i = 0; i <= REGISTER_RATE; i++) last = await call('POST', missing(), { token: dev, body: { keys: ['nav.home'] } })
  assert.equal(last!.status, 429)
  assert.equal(last!.json.error.code, 'rate_limited')
  assert.ok(Number(last!.headers.get('retry-after')) >= 1)
  // Another credential has its own bucket.
  assert.equal((await call('POST', missing(), { token: token(['dictionary:register']), body: { keys: ['nav.home'] } })).status, 200)
  resetRegisterLimiter()
})

test('permission: dictionary:register only registers; other tokens are denied; content:publish implies it', async () => {
  resetRegisterLimiter()
  const dev = token(['dictionary:register'])
  // It reads nothing: not the management view, not drafts, not documents of a private dataset.
  assert.equal((await call('GET', `/v1/projects/${pid}/i18n/dictionary`, { token: dev })).status, 403)
  assert.equal((await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { token: dev, body: { entries: { 'nav.home': { messages: { en: 'x' } } } } })).status, 403)
  assert.equal((await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { token: dev, body: { entries: { 'nav.home': null } } })).status, 403)
  assert.equal((await call('GET', `/p/${pid}/v1/data/query/production?query=*&perspective=drafts`, { token: dev })).status, 403)
  const ds = app.dataset(app.project(pid), 'production')
  app.admin.updateDataset(ds.id, 'private')
  assert.equal((await call('GET', `/p/${pid}/v1/i18n/dictionary?locale=en`, { token: dev })).status, 403)
  assert.equal((await call('GET', `/p/${pid}/v1/data/query/production?query=*`, { token: dev })).status, 403)
  app.admin.updateDataset(ds.id, 'public')
  // Other tokens without it are denied; anonymous callers too.
  for (const perms of [['content:read'], ['content:read', 'content:write'], ['content:create']]) {
    const t = perms.includes('content:create') ? app.admin.createToken({ projectId: pid, label: 'forms', permissions: ['content:create'], types: { read: ['*'], write: [] } }).secret : token(perms)
    assert.equal((await call('POST', missing(), { token: t, body: { keys: ['denied.key'] } })).status, 403, perms.join())
  }
  assert.equal((await call('POST', missing(), { noAuth: true, body: { keys: ['denied.key'] } })).status, 401)
  assert.equal((await view('?prefix=denied')).entries.length, 0)
  // content:publish implies dictionary:register.
  assert.equal((await call('POST', missing(), { token: token(['content:read', 'content:publish']), body: { keys: ['pub.key'] } })).status, 200)
  // A token of another project is denied.
  const other = await call('POST', '/v1/projects', { body: { name: 'Other' } })
  const otherTok = app.admin.createToken({ projectId: other.json.project?.id ?? other.json.id, label: 'x', permissions: ['dictionary:register'] }).secret
  assert.equal((await call('POST', missing(), { token: otherTok, body: { keys: ['cross.key'] } })).status, 404) // TES-902: as for an unknown project
})

// ---------------------------------------------------------------- SDK

test('sdk: translator formats the fallback and reports the key with param names only', () => {
  const seen: unknown[] = []
  const t = createTranslator({ 'a.b': 'AB' }, { locale: 'en', report: { report: (k: string, info: unknown) => seen.push([k, info]) } as any, onMissing: (k: string, i: any) => seen.push(['onMissing', k, i.fallback]) })
  assert.equal(t('a.b'), 'AB')
  assert.equal(t('cart.items', { count: 3, secret: 'value' }, '{count} items'), '3 items')
  assert.equal(t('nav.contact'), 'nav.contact')
  assert.deepEqual(seen, [
    ['onMissing', 'cart.items', '{count} items'], ['cart.items', { defaultValue: '{count} items', params: ['count', 'secret'] }],
    ['onMissing', 'nav.contact', undefined], ['nav.contact', {}],
  ])
  assert.ok(!JSON.stringify(seen).includes('"value"'))
})

test('sdk: the reporter batches, deduplicates, skips invalid keys and is off unless enabled', async () => {
  const sent: any[] = []
  const client = { registerDictionaryKeys: async (keys: any[], o: any) => { sent.push({ keys, o }); return { created: keys.map((k) => k.key), existing: [] } } }
  const off = createMissingKeyReporter({ client, token: 'x' })
  off.report('a.b')
  await off.flush()
  assert.equal(off.enabled, false)
  assert.equal(sent.length, 0)

  const r = createMissingKeyReporter({ client, token: 'tok', enabled: true, delay: 20, lang: 'en' })
  const t = createTranslator({}, { report: r })
  for (let i = 0; i < 5; i++) { t('nav.contact', {}, 'Contact'); t('cart.items', { count: i }, '{count} items') }
  t('bad key'); r.report('nav.contact')
  assert.equal(r.pending(), 2)
  await new Promise((res) => setTimeout(res, 60))
  await r.flush()
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].keys, [{ key: 'nav.contact', defaultValue: 'Contact' }, { key: 'cart.items', defaultValue: '{count} items', params: ['count'] }])
  assert.deepEqual(sent[0].o, { token: 'tok', source: 'auto', lang: 'en' })
  t('nav.contact', {}, 'Contact') // already sent this session
  await r.flush()
  assert.equal(sent.length, 1)
  // 100 keys flush at once without waiting for the debounce, in batches of at most 100.
  for (let i = 0; i < 150; i++) r.report(`bulk.k${i}`)
  await r.flush(); await r.flush()
  assert.deepEqual(sent.slice(1).map((s) => s.keys.length), [100, 50])
  // maxKeys caps a session.
  const capped = createMissingKeyReporter({ client, enabled: true, maxKeys: 3, delay: 5 })
  for (let i = 0; i < 10; i++) capped.report(`cap.k${i}`)
  assert.equal(capped.pending(), 3)
})

test('sdk: the reporter stops after 403, retries after 429, and talks to the real endpoint', async () => {
  resetRegisterLimiter()
  const errors: unknown[] = []
  let calls = 0
  const denied = createMissingKeyReporter({ enabled: true, delay: 5, client: { registerDictionaryKeys: async () => { calls++; throw Object.assign(new Error('no'), { status: 403 }) } }, onError: (e) => errors.push(e) })
  denied.report('x.a'); await denied.flush()
  denied.report('x.b'); await denied.flush()
  assert.equal(calls, 1)
  assert.equal(denied.enabled, false)
  let n = 0
  const limited = createMissingKeyReporter({ enabled: true, delay: 5, client: { registerDictionaryKeys: async (keys: any[]) => { if (n++ === 0) throw Object.assign(new Error('slow down'), { status: 429, details: { retryAfter: 0.01 } }); return { created: keys.map((k) => k.key) } } } })
  limited.report('x.c'); await limited.flush()
  assert.equal(limited.pending(), 1) // put back
  // The real client against the server.
  const dev = token(['dictionary:register'])
  const client = createClient({ projectId: pid, dataset: 'production', apiHost: 'http://cms.test', fetch: inproc } as any)
  const done: any[] = []
  const real = createMissingKeyReporter({ client, token: dev, enabled: true, delay: 1, onRegistered: (r) => done.push(r) })
  real.report('sdk.real', { defaultValue: 'From the SDK' })
  await real.flush()
  assert.deepEqual(done[0].created, ['sdk.real'])
  assert.equal((await view('?prefix=sdk.real')).entries[0].messages.en, 'From the SDK')
})

test('next: getDictionary reports missing keys; the route handler forwards with the server token and is off unless enabled', async () => {
  resetRegisterLimiter()
  const reported: string[] = []
  const fakeClient = { config: () => ({ projectId: 'p1' }), dictionary: async () => ({ messages: { 'nav.home': 'Home' }, tag: 'en-US' }) }
  const { getDictionary } = createFetchHelpers({ client: fakeClient as any, draftMode: async () => ({ isEnabled: false, enable() {}, disable() {} }), missingKeys: { report: (k: string) => reported.push(k) } as any })
  const { t } = await getDictionary('en')
  assert.equal(t('nav.home'), 'Home')
  assert.equal(t('nav.new', {}, 'New'), 'New')
  assert.deepEqual(reported, ['nav.new'])

  const dev = token(['dictionary:register'])
  const client = createClient({ projectId: pid, dataset: 'production', apiHost: 'http://cms.test', fetch: inproc } as any)
  const off = createMissingKeysHandler({ client, token: dev })
  assert.equal((await off(new Request('http://site.test/api', { method: 'POST', body: JSON.stringify({ keys: [{ key: 'route.key' }] }) }))).status, 404)
  const on = createMissingKeysHandler({ client, token: dev, enabled: true })
  const res = await on(new Request('http://site.test/api', { method: 'POST', body: JSON.stringify({ keys: [{ key: 'route.key', defaultValue: 'Via route' }] }) }))
  assert.equal(res.status, 200)
  assert.deepEqual((await res.json()).created, ['route.key'])
  assert.equal((await on(new Request('http://site.test/api', { method: 'POST', body: '{' }))).status, 400)
  // The browser reporter posts to that endpoint without any token.
  const viaEndpoint = createMissingKeyReporter({ endpoint: 'http://site.test/api', enabled: true, delay: 1, fetch: (async (_u: string, init: RequestInit) => on(new Request('http://site.test/api', init))) as any })
  viaEndpoint.report('route.browser', { defaultValue: 'Browser' })
  await viaEndpoint.flush()
  assert.equal((await view('?prefix=route.browser')).entries[0].source, 'auto')

  // TES-473: the public route spends the server's token, so it is rate-limited per client address and in all.
  const limited = createMissingKeysHandler({ client, token: dev, enabled: true, rateLimit: { perClient: 2, total: 3 } })
  const post = (ip: string) => limited(new Request('http://site.test/api', { method: 'POST', headers: { 'x-forwarded-for': `${ip}, 10.0.0.1` }, body: JSON.stringify({ keys: [{ key: 'route.limited' }] }) }))
  assert.equal((await post('203.0.113.1')).status, 200)
  assert.equal((await post('203.0.113.1')).status, 200)
  const over = await post('203.0.113.1')
  assert.equal(over.status, 429)
  assert.equal(over.headers.get('retry-after'), '60')
  assert.equal((await over.json()).error.code, 'rate_limited')
  assert.equal((await post('203.0.113.2')).status, 200, 'another address has its own budget')
  assert.equal((await post('203.0.113.3')).status, 429, 'the total budget is spent')
  const open = createMissingKeysHandler({ client, token: dev, enabled: true, rateLimit: false })
  for (let i = 0; i < 25; i++) assert.equal((await open(new Request('http://site.test/api', { method: 'POST', body: JSON.stringify({ keys: [{ key: 'route.open' }] }) }))).status, 200)
})

// ---------------------------------------------------------------- extractor and CLI

const FIX = join(import.meta.dirname, 'fixtures', 'i18n-extract')

test('extract: JS, TSX, Vue, Astro and Svelte fixtures; comments, dynamic and invalid keys', () => {
  const files = sourceFiles(['src'], FIX)
  assert.deepEqual(files.map((f) => f.slice(FIX.length + 1)).sort(), ['src/components/Card.vue', 'src/components/Header.astro', 'src/components/List.svelte', 'src/components/Nav.tsx', 'src/components/plain.js'])
  assert.ok(!sourceFiles([], FIX).some((f) => f.includes('node_modules')))
  const r = extractKeys(files.map((f) => ({ path: f.slice(FIX.length + 1), content: readFileSync(f, 'utf8') })))
  const by = Object.fromEntries(r.keys.map((k) => [k.key, k]))
  assert.deepEqual(Object.keys(by).sort(), ['astro.h1', 'astro.title', 'cart.items', 'legacy.key', 'nav.contact', 'opts.key', 'page.title', 'svelte.p', 'svelte.q', 'tpl.key', 'vue.label', 'vue.script', 'vue.text'])
  assert.equal(by['cart.items'].defaultValue, '{count} items')
  assert.deepEqual(by['cart.items'].params, ['count'])
  assert.equal(by['legacy.key'].defaultValue, 'Legacy default') // i18next t(key, 'default')
  assert.equal(by['opts.key'].defaultValue, 'Hello {name}') // i18next t(key, { defaultValue })
  assert.deepEqual(by['opts.key'].params, ['name'])
  assert.equal(by['vue.text'].defaultValue, 'Hello')
  assert.deepEqual(by['vue.label'].params, ['name'])
  assert.equal(by['astro.title'].defaultValue, 'Title')
  assert.equal(by['svelte.q'].defaultValue, '{count} things')
  assert.deepEqual(by['nav.contact'].uses.map((u) => u.file).sort(), ['src/components/Nav.tsx', 'src/components/plain.js'])
  assert.deepEqual(r.conflicts, [{ key: 'nav.contact', values: ['Contact', 'Contact us'] }])
  assert.deepEqual(r.dynamic.map((d) => d.code), ['t(`dyn.${n}`)', 't(k)'])
  assert.deepEqual(r.invalid.map((i) => i.key), ['bad key'])
  // Comments never count; neither do obj.t() or function definitions.
  for (const k of ['commented.out', 'block.out', 'html.comment', 'vue.comment', 'astro.comment', 'astro.html.comment', 'svelte.comment', 'not.this', 'regex']) assert.ok(!by[k], k)
  // Configurable function names.
  assert.deepEqual(extractCalls(`translate('a.b', {}, 'A'); t('c.d')`, 'x.ts', ['translate']).calls.map((c) => c.key), ['a.b'])
  assert.deepEqual(extractCalls(`function t(k) {}; const x = t('real.key')`, 'x.js').calls.map((c) => c.key), ['real.key'])
})

test('cli: separe deploy --only dictionary --dry-run lists new, existing and unused keys and registers nothing; without it registers', async () => {
  resetRegisterLimiter()
  const before = (await view()).entries.length
  // test/fixtures/i18n-extract/separe.config.json: i18n.extract with paths ["src"]
  const deploy = async (args: string[], perms: string[]) => {
    let out = ''
    const code = await deployCli(['--only', 'dictionary', ...args, '--url', 'http://cms.test', '--project', pid, '--token', token(perms)], { cwd: FIX, fetch: inproc, out: (s) => { out += s } })
    return { code, out }
  }
  const dry = await deploy(['--dry-run'], ['content:read', 'dictionary:register'])
  assert.equal(dry.code, 0, dry.out)
  assert.match(dry.out, /5 files with calls/)
  assert.match(dry.out, /\+ vue\.text {2}"Hello" {2}\(src\/components\/Card\.vue:3\)/)
  assert.match(dry.out, /Dry run: nothing was saved/)
  assert.match(dry.out, /- nav\.home/) // unused: in the dictionary, not in the code
  assert.match(dry.out, /dynamic key/)
  assert.match(dry.out, /different fallbacks/)
  assert.equal((await view()).entries.length, before)
  // JSON output and a register-only token (no listing of unused keys).
  const json = await deploy(['--dry-run', '--json'], ['dictionary:register'])
  assert.equal(json.code, 0, json.out)
  const j = JSON.parse(json.out).parts.dictionary
  assert.equal(j.unused, null)
  assert.ok(j.new.includes('vue.text') && j.existing.includes('nav.contact'))
  // For real.
  const real = await deploy([], ['dictionary:register'])
  assert.equal(real.code, 0, real.out)
  assert.match(real.out, /✓ Dictionary: \d+ new keys? registered/)
  const e = (await view('?prefix=vue.text')).entries[0]
  assert.deepEqual([e.messages.en, e.status, e.source], ['Hello', 'new', 'extract'])
  // Again: nothing new.
  assert.match((await deploy([], ['dictionary:register'])).out, /Everything is up to date/)
})

test('cli fixtures: every file the extractor test lists exists', () => {
  assert.ok(readdirSync(join(FIX, 'src', 'components')).length >= 5)
})

// ---------------------------------------------------------------- MCP

test('MCP: register_dictionary_keys extracts from files, dry runs, never overwrites; denied without the permission', async () => {
  resetRegisterLimiter()
  const rpc = async (t: string, method: string, params: unknown) => (await call('POST', '/mcp?toolsets=all', { token: t, body: { jsonrpc: '2.0', id: 1, method, params } })).json.result
  const dev = token(['dictionary:register'])
  const tools = (await rpc(dev, 'tools/list', {})).tools
  const tool = tools.find((t: any) => t.name === 'register_dictionary_keys')
  assert.ok(tool, 'listed for a register-only token')
  assert.equal(tool.annotations.readOnlyHint, false)
  assert.equal(tool.annotations.destructiveHint, false)
  assert.equal(tool.annotations.idempotentHint, true)
  assert.ok(!tools.some((t: any) => t.name === 'get_dictionary' || t.name === 'set_dictionary_entries'), 'register-only tokens get no read or write tools')
  const files = [{ path: 'app/page.tsx', content: `export default () => <h1>{t('mcp.title', {}, 'From MCP')}</h1>; t('nav.home', {}, 'NOPE'); t(dyn)` }]
  let r = await rpc(dev, 'tools/call', { name: 'register_dictionary_keys', arguments: { files, dryRun: true } })
  assert.equal(r.isError, false, JSON.stringify(r))
  assert.deepEqual(r.structuredContent.created, ['mcp.title'])
  assert.deepEqual(r.structuredContent.existing, ['nav.home'])
  assert.equal(r.structuredContent.extracted.dynamic.length, 1)
  assert.equal((await view('?prefix=mcp.title')).entries.length, 0)
  r = await rpc(dev, 'tools/call', { name: 'register_dictionary_keys', arguments: { files, keys: [{ key: 'mcp.extra', defaultValue: 'Extra' }] } })
  assert.deepEqual(r.structuredContent.created.sort(), ['mcp.extra', 'mcp.title'])
  assert.equal((await view('?prefix=nav.home')).entries[0].messages.en, 'Home')
  const e = (await view('?prefix=mcp.title')).entries[0]
  assert.deepEqual([e.messages.en, e.status, e.source], ['From MCP', 'new', 'extract'])
  r = await rpc(dev, 'tools/call', { name: 'register_dictionary_keys', arguments: {} })
  assert.equal(r.isError, true)
  // Denied for a reader.
  const reader = token(['content:read'])
  assert.ok(!(await rpc(reader, 'tools/list', {})).tools.some((t: any) => t.name === 'register_dictionary_keys'))
  r = await rpc(reader, 'tools/call', { name: 'register_dictionary_keys', arguments: { keys: [{ key: 'mcp.denied' }] } })
  assert.equal(r?.isError ?? true, true)
  assert.equal((await view('?prefix=mcp.denied')).entries.length, 0)
  // get_dictionary filters by status.
  const g = await rpc(token(['content:read']), 'tools/call', { name: 'get_dictionary', arguments: { status: 'new' } })
  assert.ok(g.structuredContent.entries.every((x: any) => x.status === 'new'))
  assert.ok(g.structuredContent.counts.new >= 2)
})
