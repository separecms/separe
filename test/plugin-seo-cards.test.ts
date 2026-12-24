// 0.44 (TES-414): share images, a part of the SEO plugin (plugins/seo/cards): template checks and binding (separe/og), the typeOptions
// schema check at deploy, rendering (deterministic size and type), the disk cache (hits, new hash on change), the
// public card and info routes (private datasets refused), previews, the SEO plugin's share image order, MCP tools and
// the permission-denied paths.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { BUILTIN_PLUGINS } from '../src/plugins/builtin.ts'
import { datasetTag } from '../src/cache/http.ts'
import { sendsOut } from '../src/ai/runtime/taint.ts'
import { decideCall } from '../src/ai/autonomy.ts'
import { agents } from '../src/agent/index.ts'
import { bindOgTemplate, checkOgTemplate, checkOgTypeOptions, defineOgTemplate, fit, h, slot } from '../sdk/og.js'
import { jsx } from '../sdk/og-jsx-runtime.js'

const { BUILTIN_TEMPLATES } = await import('../plugins/seo/cards/templates.js' as string)
const { typeConfig, resolveTheme, mappingOf, checkTypeOption } = await import('../plugins/seo/cards/config.js' as string)
const { cardApplies: { appliesTo, appliesRows, withTypes } } = await import('../plugins/seo/studio/lib/applies.js' as string)
const { textOf } = await import('../plugins/seo/cards/text.js' as string)

// ---------------------------------------------------------------- separe/og: templates as data

test('separe/og: h() and the JSX runtime build plain data; components run at definition time', () => {
  const Badge = ({ children }: { children: unknown }) => h('span', { style: { color: '{{theme.accent}}' } }, children)
  const t = defineOgTemplate({ name: 'article', root: h('div', { style: { display: 'flex', fontSize: fit('title', [[0, 72], [40, 56]]) } }, h(Badge, null, slot('eyebrow')), h('img', { src: '{{image}}', $if: 'image', width: 100, height: 100 })) })
  assert.equal(t._og, 1)
  assert.deepEqual((t.root.props.children as any)[0], { type: 'span', props: { style: { color: '{{theme.accent}}' }, children: '{{eyebrow}}' } })
  assert.deepEqual(jsx('div', { children: ['a', null, ['b']] }), { type: 'div', props: { children: ['a', 'b'] } })
  assert.ok(JSON.parse(JSON.stringify(t)).root) // serializable: deployable with the schema
})

test('separe/og: checks name every problem with a path; templates cannot load URLs', () => {
  assert.throws(() => defineOgTemplate({ name: 'Bad Name', root: h('div', null) } as any), /name must match/)
  const issues = checkOgTemplate({
    name: 'x', size: { width: 50, height: 50 }, format: 'gif', theme: { accent: 'not a colour!', logo: 'https://evil.test/x.png' },
    root: h('div', { style: { backgroundImage: 'url(https://evil.test/a.png)', fontSize: { $fit: 'nope', steps: [] } } },
      h('img', { src: 'https://evil.test/b.png' }), h('script' as any, null), '{{secret}}'),
  })
  const paths = issues.map((i: any) => i.path)
  for (const p of ['size', 'format', 'theme.accent', 'theme.logo', 'root.props.style.backgroundImage', 'root.props.style.fontSize.$fit', 'root.props.style.fontSize.steps', 'root.props.children[0].props.src', 'root.props.children[1].type', 'root.props.children[2]']) assert.ok(paths.includes(p), `${p} in ${paths.join(', ')}`)
  for (const t of Object.values(BUILTIN_TEMPLATES)) assert.deepEqual(checkOgTemplate(t), [], (t as any).name)
  assert.deepEqual(checkOgTypeOptions({ template: 'split', title: 'title', prefer: 'image' }), [])
  assert.deepEqual(checkOgTypeOptions({ nope: 1, prefer: 'x', title: '' }).map((i: any) => i.path), ['nope', 'title', 'prefer'])
  assert.deepEqual(checkOgTypeOptions({ title: 'a[' }, { checkExpression: (e: string) => (e.includes('[') ? 'unclosed' : null) }), [{ path: 'title', message: 'Invalid expression: unclosed' }])
})

test('separe/og: binding interpolates values, drops $if elements, fits sizes and adds display: flex', () => {
  const root = h('div', { style: { color: '{{theme.text}}' } },
    h('div', { style: { fontSize: fit('title', [[0, 72], [10, 48]]) } }, '{{title}}'),
    h('img', { src: '{{image}}', $if: 'image' }),
    h('div', { $unless: 'image' }, 'no image'))
  const short = bindOgTemplate(root, { title: 'Hi', 'theme.text': '#111' }) as any
  assert.equal(short.props.style.color, '#111')
  assert.equal(short.props.style.display, 'flex')
  assert.equal(short.props.children[0].props.style.fontSize, 72)
  assert.equal(short.props.children.length, 2) // the img left out, "no image" kept
  const long = bindOgTemplate(root, { title: 'A much longer title', image: 'data:image/png;base64,AA' }) as any
  assert.equal(long.props.children[0].props.style.fontSize, 48)
  assert.equal(long.props.children[1].props.src, 'data:image/png;base64,AA')
  assert.equal(long.props.children.length, 2)
})

test('TES-605: a bound value cannot bring url() into a style, so the renderer never fetches a URL', async () => {
  const t = defineOgTemplate({ name: 'hostile', root: h('div', { style: { display: 'flex', width: '100%', height: '100%', backgroundImage: '{{eyebrow}}', color: '{{theme.accent}}', fontFamily: '{{theme.headingFont}}' } }, '{{title}}') })
  const bind = (eyebrow: string) => (bindOgTemplate(t.root, { title: 'Hi', eyebrow, 'theme.accent': '#2b3fd8', 'theme.headingFont': 'Inter' }) as any).props.style
  for (const bad of ['url(http://203.0.113.9/x.png)', 'URL ( "https://evil.test/a.png" )', 'linear-gradient(red, blue), url(//evil.test/b)', 'image-set("https://evil.test/c.png" 1x)', 'u\\72 l(https://evil.test/d.png)']) {
    const style = bind(bad)
    assert.equal(style.backgroundImage, undefined, bad)
    assert.equal(style.color, '#2b3fd8', 'the other styles stay')
  }
  // The template itself may not use image-set() or a CSS escape either (review).
  for (const bad of ['image-set("a.png" 1x)', 'u\\72 l(x)']) {
    assert.ok(checkOgTemplate({ name: 'bad', root: h('div', { style: { backgroundImage: bad } }) }).some((i: any) => i.path === 'root.props.style.backgroundImage'), bad)
  }
  assert.equal(bind('linear-gradient(red, blue)').backgroundImage, 'linear-gradient(red, blue)', 'a harmless value is kept')
  // The built-in templates bind every style they declare with ordinary values.
  const values = { title: 'A title', subtitle: 'Sub', eyebrow: 'News', image: 'data:image/png;base64,AA', logo: 'data:image/png;base64,AA', date: '1 May', 'site.name': 'Site', 'site.host': 'site.test', 'type.title': 'Post',
    'theme.background': '#ffffff', 'theme.text': '#111111', 'theme.muted': '#666666', 'theme.accent': '#2b3fd8', 'theme.fallbackBackground': '#eeeeee', 'theme.headingFont': 'Inter', 'theme.bodyFont': 'Inter', 'theme.logo': 'data:image/png;base64,AA', 'theme.fallbackImage': 'data:image/png;base64,AA' }
  // Every value is set, so only $unless subtrees are left out; every other style property must survive the binding.
  const keys = (n: any, out = new Set<string>(), skipUnless = false): Set<string> => {
    if (!n || typeof n !== 'object' || (skipUnless && n.props?.$unless)) return out
    for (const [k, v] of Object.entries(n.props?.style ?? {})) out.add(`${k}:${typeof v === 'string' ? v.replace(/\{\{[^}]+\}\}/g, '') : typeof v}`)
    for (const c of [n.props?.children ?? []].flat()) keys(c, out, skipUnless)
    return out
  }
  for (const b of Object.values(BUILTIN_TEMPLATES) as any[]) {
    const bound = [...keys(bindOgTemplate(b.root, values))].map((k) => k.split(':')[0])
    for (const k of keys(b.root, new Set(), true)) assert.ok(bound.includes(k.split(':')[0]), `${b.name}: ${k}`)
  }
  // End to end: Satori renders the hostile card without any request.
  const { renderCard, loadSatori } = await import('../plugins/seo/cards/render.js' as string)
  const { fontsFor } = await import('../plugins/seo/cards/typefaces.js' as string)
  const realFetch = globalThis.fetch
  const fetched: string[] = []
  globalThis.fetch = (async (u: unknown, init?: RequestInit) => {
    if (String(u).startsWith('data:')) return realFetch(u as string, init) // the renderer's own WebAssembly
    fetched.push(String(u)); throw new Error('no network in tests')
  }) as typeof fetch
  try {
    const out = await renderCard({ template: { name: 'hostile', def: t }, values: { title: 'Hi', eyebrow: 'url(http://203.0.113.9/x.png)', 'theme.accent': '#2b3fd8', 'theme.headingFont': 'Inter' }, size: { width: 300, height: 160 }, format: 'png' })
    assert.ok(out.bytes.length > 100)
    assert.deepEqual(fetched, [])
    // Control: the same style handed to Satori without the binding is fetched (what the check prevents).
    const satori = await loadSatori()
    await satori({ type: 'div', props: { style: { display: 'flex', width: 100, height: 100, backgroundImage: 'url(http://203.0.113.9/x.png)' }, children: 'x' } }, { width: 100, height: 100, fonts: fontsFor(['Inter', 'Inter'], []) }).catch(() => null)
    assert.deepEqual(fetched, ['http://203.0.113.9/x.png'])
  } finally { globalThis.fetch = realFetch }
})

// ---------------------------------------------------------------- config: precedence and sources

test('config: a template chosen for the type wins over the one of its schema; every other options.og wins over the settings, and the settings over the defaults', () => {
  const custom = defineOgTemplate({ name: 'brand', theme: { accent: '#ff0000' }, root: h('div', null, '{{title}}') })
  const post = { name: 'post', type: 'document', title: 'Post', featuredImage: { field: 'cover' }, fields: [{ name: 'title', type: 'string' }, { name: 'excerpt', type: 'text' }, { name: 'cover', type: 'image' }, { name: 'seo', type: 'seo' }], options: { og: { template: custom, eyebrow: 'category->title', theme: { background: '#000000' } } } }
  const page = { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'heroImage', type: 'image' }] }
  const author = { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] }
  const off = { name: 'legal', type: 'document', fields: [], options: { og: false } }
  const lead = { name: 'lead', type: 'document', visibility: 'private', fields: [] }
  const types = [post, page, author, off, lead]
  const settings = { i18n: { permalinks: { post: { pattern: '/blog/{slug}' }, page: { pattern: '/{slug}' }, legal: { pattern: '/legal/{slug}' } } } }
  const options = { template: 'minimal', typeTemplates: [{ type: 'page', template: 'banner' }], accent: '#00ff00', text: '#222222' }
  const p = typeConfig({ typeDef: post, types, options, settings })
  assert.equal(p.covered, true)
  assert.equal(p.reason, 'on_in_code')
  assert.deepEqual([p.template.name, p.template.source], ['brand', 'type']) // the schema's template beats the project's default
  const own = (template: string) => typeConfig({ typeDef: post, types, options: { ...options, typeTemplates: [{ type: 'post', template }] }, settings })
  assert.deepEqual([own('split').template.name, own('split').template.source, own('split').schemaTemplate], ['split', 'settings', 'brand'])
  assert.deepEqual(own('split').mapping.eyebrow, { expr: 'category->title', source: 'type' }) // the rest of options.og stays
  assert.deepEqual([own('gone').template.name, own('gone').template.source, own('gone').problem?.path], ['brand', 'type', 'typeTemplates']) // a deleted one: back to the schema's
  assert.deepEqual(p.mapping.title, { expr: 'title', source: 'default' })
  assert.deepEqual(p.mapping.subtitle, { expr: 'coalesce(seo.metaDescription, excerpt)', source: 'default' })
  assert.deepEqual(p.mapping.image, { expr: 'cover', source: 'default' }) // the featured image
  assert.deepEqual(p.mapping.eyebrow, { expr: 'category->title', source: 'type' })
  const th = resolveTheme({ siteOptions: options, template: p.template, typeOverrides: p.themeOverrides })
  assert.equal(th.theme.background, '#000000'); assert.equal(th.sources.background, 'type')
  assert.equal(th.theme.accent, '#ff0000'); assert.equal(th.sources.accent, 'template') // the template's theme beats the Studio's
  assert.equal(th.theme.text, '#222222'); assert.equal(th.sources.text, 'settings')
  assert.equal(th.sources.muted, 'default')
  assert.deepEqual(th.locked.sort(), ['accent', 'background'])
  const pg = typeConfig({ typeDef: page, types, options, settings })
  assert.deepEqual([pg.covered, pg.reason, pg.template.name, pg.template.source, pg.mapping.image.expr], [true, 'has_url', 'banner', 'settings', 'heroImage'])
  assert.deepEqual([typeConfig({ typeDef: author, types, options, settings }).covered, typeConfig({ typeDef: author, types, options, settings }).reason], [false, 'no_url'])
  assert.equal(typeConfig({ typeDef: author, types, options, settings }).mapping.title.expr, 'name')
  assert.deepEqual([typeConfig({ typeDef: off, types, options, settings }).covered, typeConfig({ typeDef: off, types, options, settings }).reason], [false, 'off_in_code'])
  assert.equal(typeConfig({ typeDef: lead, types, options: { cardTypes: { on: ['lead'] } }, settings }).reason, 'private_type') // never, even when listed
  assert.equal(typeConfig({ typeDef: page, types, options: { cardTypes: { off: ['page'] } }, settings }).reason, 'turned_off')
  assert.deepEqual([typeConfig({ typeDef: author, types, options: { cardTypes: { on: ['author'] } }, settings }).covered, typeConfig({ typeDef: author, types, options: { cardTypes: { on: ['author'] } }, settings }).reason], [true, 'turned_on'])
  assert.equal(typeConfig({ typeDef: off, types, options: { cardTypes: { on: ['legal'] } }, settings }).reason, 'off_in_code') // the code wins
  assert.equal(mappingOf(author).image, null)
  assert.equal(textOf({ en: 'Hello', sk: 'Ahoj' }, 'sk'), 'Ahoj')
  assert.equal(textOf([{ _type: 'block', children: [{ text: 'Rich ' }, { text: 'text' }] }], 'en'), 'Rich text')
  const conflict = checkTypeOption({ template: defineOgTemplate({ name: 'brand', root: h('div', null, 'other') }) }, { type: page, types, checkExpression: () => null })
  assert.match(conflict.map((i: any) => i.message).join(), /Type post defines another template named "brand"/)
  assert.match(checkTypeOption({ template: 'nope' }, { type: page, types, checkExpression: () => null })[0].message, /Unknown template "nope"/)
  // Private types never get cards, so options.og cannot turn them on (false is fine).
  assert.match(checkTypeOption(true, { type: lead, types, checkExpression: () => null }).map((i: any) => i.message).join(), /Private types never get share images/)
  assert.deepEqual(checkTypeOption(false, { type: lead, types, checkExpression: () => null }), [])
})

// One applies-to list for the card routes, previews, warming, seo_card_templates and the Studio.
test('applies to: private never, options.og wins, then the Studio list, then types with a URL; switching stores differences only', () => {
  const doc = (name: string, extra: Record<string, unknown> = {}) => ({ name, type: 'document', fields: [], ...extra })
  const types = [doc('post'), doc('page', { title: 'Page' }), doc('author'), doc('siteSettings', { singleton: 'perSite' }), doc('handbook', { visibility: 'private' }),
    doc('contact', { visibility: 'private', form: { enabled: true } }), doc('legal', { options: { og: false } }), doc('landing', { options: { og: { template: 'banner' } } }), { name: 'cta', type: 'object', fields: [] }]
  const settings = { i18n: { permalinks: { post: { pattern: '/blog/{slug}' } } }, sites: [{ id: 'b', i18n: { permalinks: { page: { pattern: '/{slug}' }, handbook: { pattern: '/h/{slug}' } } } }] }
  const at = (options: Record<string, unknown>) => Object.fromEntries(appliesRows(types, { options, settings }).map((r: any) => [r.type, `${r.on ? 'on' : 'off'}:${r.reason}:${r.source}`]))
  assert.deepEqual(at({}), { post: 'on:has_url:default', page: 'on:has_url:default', author: 'off:no_url:default', siteSettings: 'off:no_url:default', handbook: 'off:private_type:private', contact: 'off:private_type:private', legal: 'off:off_in_code:code', landing: 'on:on_in_code:code' })
  assert.deepEqual(at({ cardTypes: { on: ['author', 'handbook'], off: ['post', 'landing'] } }), { post: 'off:turned_off:settings', page: 'on:has_url:default', author: 'on:turned_on:settings', siteSettings: 'off:no_url:default', handbook: 'off:private_type:private', contact: 'off:private_type:private', legal: 'off:off_in_code:code', landing: 'on:on_in_code:code' })
  assert.equal(appliesTo(types[8], { settings }).reason, 'not_a_document_type')
  assert.deepEqual(withTypes({}, types, { post: false, author: true, page: true }, { settings }), { on: ['author'], off: ['post'] })
  assert.deepEqual(withTypes({ cardTypes: { on: ['author'], off: ['post'] } }, types, { post: null, author: null }, { settings }), { on: [], off: [] })
  const err = (changes: Record<string, unknown>) => { try { withTypes({}, types, changes, { settings }); return null } catch (e: any) { return e.code } }
  assert.deepEqual([err({ contact: true }), err({ landing: false }), err({ nope: true }), err({ contact: false })], ['private_type', 'type_locked', 'unknown_type', null])
})

// ---------------------------------------------------------------- server

delete process.env.SEPARE_CONFIG
const dir = mkdtempSync(join(tmpdir(), 'separe-plugin-og-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-og'
await app.plugins.loadFromEnv()
const http = createHttpApp(app)
test.after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let cookie = ''
let csrf = ''
let pid = ''
/** 0.121 (DUP-9): plugin options in-process; over HTTP the settings pages are the one write path (test/plugin-settings.test.ts). */
const putOptions = (name: string, options: Record<string, unknown>): { status: number; json: any; text: string } => {
  let r: { status: number; json: any }
  try { r = { status: 200, json: { plugin: app.plugins.configure(pid, name, { options }) } } } catch (e: any) { r = { status: e.status ?? 500, json: e.toJSON?.() ?? { error: { message: String(e) } } } }
  return { ...r, text: JSON.stringify(r.json) }
}
type Res = { status: number; json: any; text: string; headers: Headers; bytes: Uint8Array }
async function call(method: string, path: string, opts: { body?: unknown; token?: string | null; raw?: BodyInit; headers?: Record<string, string> } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (opts.token !== null) Object.assign(headers, { cookie, 'x-csrf-token': csrf })
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const bytes = new Uint8Array(await res.arrayBuffer())
  const text = new TextDecoder().decode(bytes)
  let json: any = text
  try { json = JSON.parse(text) } catch { /* binary or text */ }
  return { status: res.status, json, text, headers: res.headers, bytes }
}
const act = (actions: unknown[], dataset = 'production') => call('POST', `/p/${pid}/v1/data/actions/${dataset}`, { body: { actions } })
const create = (id: string, type: string, attributes: Record<string, unknown>) => ({ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } })
const publish = (id: string) => ({ actionType: 'sanity.action.document.publish', publishedId: id })
const edit = (id: string, set: Record<string, unknown>) => ({ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set } })
const mcp = async (token: string, method: string, params: unknown) => (await (await http.request('http://cms.test/mcp?toolsets=core,seo', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()) as any
let readToken = ''
let editorToken = ''
/**
 * 0.121 (DUP-9): seo_card_types switches types; every other option goes through the settings pages (templates, brand).
 * TES-856: seo_card_types is approval tier. A dry run answers at once; any other call waits for a person, so the helper
 * checks that it is held, has the owner approve it in Tasks, and returns what the approved call answered.
 */
let ogAdmin = ''
const ogTypes = async (args: Record<string, unknown>, token?: string) => {
  ogAdmin ||= app.admin.createToken({ projectId: pid, label: 'og-admin', permissions: ['admin'] }).secret
  const r = (await mcp(token ?? ogAdmin, 'tools/call', { name: 'seo_card_types', arguments: args })) as any
  if (r.error) return { ok: false, code: String(r.error.data?.code ?? r.error.message), json: r.error }
  const text = r.result.content?.[0]?.text ?? '{}'
  if (r.result.isError) return { ok: false, code: JSON.parse(text).error?.code, json: JSON.parse(text) }
  const out = r.result.structuredContent ?? JSON.parse(text)
  if (args.dryRun === true) { assert.notEqual(out.status, 'approval_required', 'a dry run runs at once'); return { ok: true, code: null, json: out } }
  assert.equal(out.status, 'approval_required', JSON.stringify(out))
  return approve(out.approval.id)
}
/** The owner approves a held call in Tasks; the outcome of the call that then ran (from the store: Tasks redacts `code`). */
async function approve(approvalId: string): Promise<{ ok: boolean; code: string | null; json: any }> {
  const d = await call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [`call:${approvalId}`], decision: 'approve' } })
  assert.equal(d.status, 200, d.text)
  assert.equal(d.json.ok, 1, d.text)
  const res = agents(app).credentials.approval(approvalId)!.result as any
  return res?.error ? { ok: false, code: res.error.code, json: res } : { ok: true, code: null, json: res }
}
const ogPage = (page: string, values: Record<string, unknown>, o: { token?: string; dryRun?: boolean } = {}) =>
  call('PUT', `/v1/projects/${pid}/plugins/seo/settings/${page}`, { ...(o.token ? { token: o.token } : {}), body: { values, ...(o.dryRun ? { dryRun: true } : {}) } })
let imageId = ''

const brand = defineOgTemplate({
  name: 'brand', title: 'Brand', theme: { accent: '#2b3fd8' },
  root: h('div', { style: { display: 'flex', flexDirection: 'column', width: 1200, height: 630, padding: 60, backgroundColor: '{{theme.background}}', color: '{{theme.text}}', fontFamily: '{{theme.headingFont}}' } },
    h('div', { $if: 'eyebrow', style: { fontSize: 24, color: '{{theme.accent}}' } }, '{{eyebrow}}'),
    h('div', { style: { fontSize: fit('title', [[0, 72], [40, 56]]), fontWeight: 700 } }, '{{title}}'),
    h('img', { src: '{{image}}', $if: 'image', width: 300, height: 200, style: { width: 300, height: 200, objectFit: 'cover' } })),
})

test('server: share images are built in and off until a project turns them on; the schema deploy checks options.og', async () => {
  assert.deepEqual(BUILTIN_PLUGINS.map((b) => b.name), ['seo', 'menus'])
  assert.deepEqual(app.plugins.loadErrors, [])
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-og', email: 'o@test.dev', password: 'password1234', projectName: 'Cards' } })
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const p = (await call('GET', `/v1/projects/${pid}/plugins/seo`)).json.plugin
  const part = p.parts.find((x: any) => x.name === 'images')
  assert.deepEqual([p.enabled, part.enabled, part.enabledByDefault], [true, false, false])
  assert.deepEqual(p.provides.typeOptions, ['seo', 'og'])
  assert.equal((await call('GET', `/plugins/seo/${pid}/cards/templates`)).status, 404) // plugin_disabled
  // A bad options.og fails the deploy with paths (the plugin's typeOptions check runs even before the project enables it).
  const bad = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }], options: { og: { template: 'nope', title: 'title[', prefer: 'x' } } },
  ] } } })
  assert.equal(bad.status, 422, JSON.stringify(bad.json))
  const paths = bad.json.error.details.map((d: any) => d.path)
  for (const p2 of ['types[0].options.og.template', 'types[0].options.og.title', 'types[0].options.og.prefer']) assert.ok(paths.includes(p2), `${p2} in ${paths}`)
  assert.ok(bad.json.error.details.every((d: any) => /\(plugin seo\)$/.test(d.message)))
  const ok = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'category', type: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'post', type: 'document', featuredImage: true, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'excerpt', type: 'text' }, { name: 'category', type: 'reference', to: [{ type: 'category' }] }, { name: 'seo', type: 'seo' }],
      options: { og: { template: JSON.parse(JSON.stringify(brand)), eyebrow: 'category->title' } } },
    { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'seo', type: 'seo' }] },
    { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }], options: { og: false } },
    { name: 'lead', type: 'document', title: 'Lead', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
  ] } } })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  const i18n = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }], defaultLanguage: 'en', permalinks: { post: { pattern: '/blog/{slug}' }, page: { pattern: '/{slug}' } } } } })
  assert.equal(i18n.status, 200, JSON.stringify(i18n.json))
  assert.equal((await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Coffee Co', url: 'https://coffee.test' }] } })).status, 200)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'seo.images': true } } })).status, 200)
  readToken = app.admin.createToken({ projectId: pid, label: 'reader', permissions: ['content:read'] }).secret
  editorToken = app.admin.createToken({ projectId: pid, label: 'editor', permissions: ['content:read', 'content:write'] }).secret
})

test('server: content with an image', async () => {
  const png = await sharp({ create: { width: 800, height: 500, channels: 3, background: '#7a4a2a' } }).png().toBuffer()
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?filename=beans.png`, { raw: new Uint8Array(png) as unknown as BodyInit, headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, JSON.stringify(up.json))
  imageId = up.json.document._id
  const r = await act([
    create('espresso', 'category', { title: 'Espresso' }), publish('espresso'),
    create('brew', 'post', { title: 'Coffee brewing at home: Žltý kôň', slug: { current: 'brew' }, excerpt: 'Fresh beans, hot water, patience.', category: { _type: 'reference', _ref: 'espresso' }, featuredImage: { _type: 'image', asset: { _type: 'reference', _ref: imageId } } }), publish('brew'),
    create('about', 'page', { title: 'About us', slug: { current: 'about' } }), publish('about'),
    create('manual', 'page', { title: 'Manual share image', slug: { current: 'manual' }, seo: { ogImage: { _type: 'image', asset: { _type: 'reference', _ref: imageId } } } }), publish('manual'),
    create('n1', 'note', { title: 'A note' }), publish('n1'),
  ])
  assert.equal(r.status, 200, JSON.stringify(r.json))
})

let firstUrl = ''
test('info and card: a stable URL per version; JPEG 1200 × 630; the second request is a cache hit', async () => {
  const info = await call('GET', `/plugins/seo/${pid}/cards/info?id=brew`, { token: null })
  assert.equal(info.status, 200, JSON.stringify(info.json))
  assert.equal(info.json.covered, true)
  assert.equal(info.json.template, 'brand')
  assert.equal(info.json.width, 1200); assert.equal(info.json.height, 630); assert.equal(info.json.mimeType, 'image/jpeg')
  assert.equal(info.json.alt, 'Coffee brewing at home: Žltý kôň – Coffee Co')
  assert.match(info.json.url, new RegExp(`^http://cms\\.test/plugins/seo/${pid}/card/production/brew\\.jpg\\?v=[0-9a-f]{16}$`))
  firstUrl = info.json.url
  const path = firstUrl.replace('http://cms.test', '')
  const t0 = Date.now()
  const card = await call('GET', path, { token: null })
  assert.equal(card.status, 200, card.text.slice(0, 300))
  assert.equal(card.headers.get('content-type'), 'image/jpeg')
  assert.equal(card.headers.get('x-separe-card'), 'miss')
  assert.equal(card.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  const meta = await sharp(Buffer.from(card.bytes)).metadata()
  assert.deepEqual([meta.format, meta.width, meta.height], ['jpeg', 1200, 630])
  assert.ok(card.bytes.length > 5_000 && card.bytes.length < 300_000, String(card.bytes.length))
  console.log(`# card: ${card.bytes.length} bytes, rendered in ${Date.now() - t0} ms`)
  const again = await call('GET', path, { token: null })
  assert.equal(again.headers.get('x-separe-card'), 'hit')
  assert.deepEqual(again.bytes, card.bytes) // deterministic
  const files = readdirSync(join(dir, 'cache', 'plugins', 'seo', pid))
  assert.deepEqual(files, [`${firstUrl.split('v=')[1]}.jpg`])
  // Without ?v= (or an old one) the project's cache settings apply, not immutable.
  const plain = await call('GET', path.split('?')[0], { token: null })
  assert.equal(plain.status, 200)
  assert.notEqual(plain.headers.get('cache-control'), 'public, max-age=31536000, immutable')
})

test('invalidation: a published change makes a new hash and a new file; drafts do not touch the public card', async () => {
  await act([edit('brew', { title: 'Coffee brewing, revised' })])
  assert.equal((await call('GET', `/plugins/seo/${pid}/cards/info?id=brew`, { token: null })).json.url, firstUrl) // the draft is not public
  await act([publish('brew')])
  await new Promise((r) => setTimeout(r, 300)) // onPublish warms the card in the background
  const info = await call('GET', `/plugins/seo/${pid}/cards/info?id=brew`, { token: null })
  assert.notEqual(info.json.url, firstUrl)
  const files = readdirSync(join(dir, 'cache', 'plugins', 'seo', pid))
  assert.ok(files.includes(`${info.json.v}.jpg`), `warmed on publish: ${files}`)
  assert.equal((await call('GET', info.json.url.replace('http://cms.test', ''), { token: null })).headers.get('x-separe-card'), 'hit')
  // A Studio settings change (the template's theme does not lock background) is a new hash too.
  assert.equal((await putOptions('seo', { background: '#fdf6e3' })).status, 200)
  const after = await call('GET', `/plugins/seo/${pid}/cards/info?id=brew`, { token: null })
  assert.notEqual(after.json.v, info.json.v)
})

test('coverage: types without a card answer covered: false and 404 on the card; private datasets 401', async () => {
  const note = await call('GET', `/plugins/seo/${pid}/cards/info?id=n1`, { token: null })
  assert.deepEqual([note.json.covered, note.json.reason, note.json.url], [false, 'off_in_code', undefined])
  const card = await call('GET', `/plugins/seo/${pid}/card/production/n1.jpg`, { token: null })
  assert.equal(card.status, 404); assert.equal(card.json.error.code, 'seo_no_card'); assert.ok(card.json.error.hint)
  assert.equal((await call('GET', `/plugins/seo/${pid}/card/production/missing.jpg`, { token: null })).status, 404)
  assert.equal((await call('GET', `/plugins/seo/${pid}/card/production/brew.gif`, { token: null })).status, 404)
  assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'secret', visibility: 'private' } })).status, 201)
  const priv = await call('GET', `/plugins/seo/${pid}/card/secret/brew.jpg`, { token: null })
  assert.equal(priv.status, 401, priv.text)
})

// TES-532, TES-982: a public document whose image is private gets a card without the image, drawn like a
// document without an image; /info and the card agree, and nobody gets 403 plugin_private_asset.
for (const [kind, query, color, x] of [['in private storage', 'private=1', '#2a7a4a', ''], ['of the media library', 'visibility=private', '#7a2a4a', '-lib']]) test(`a private image ${kind}: the card is drawn without it, like a document without an image`, async () => {
  const png = await sharp({ create: { width: 640, height: 400, channels: 3, background: color } }).png().toBuffer()
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?${query}&filename=secret.png`, { raw: new Uint8Array(png) as unknown as BodyInit, headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, JSON.stringify(up.json))
  const secret = up.json.document._id
  const img = (ref: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: ref } })
  const r = await act([
    create(`secret-img${x}`, 'post', { title: 'A post with a private image', slug: { current: `secret-img${x}` }, featuredImage: img(secret) }), publish(`secret-img${x}`),
    create(`no-img${x}`, 'post', { title: 'A post with a private image', slug: { current: `no-img${x}` } }), publish(`no-img${x}`),
  ])
  assert.equal(r.status, 200, JSON.stringify(r.json))
  // A private logo and fallback image in the settings are left out the same way.
  const before = (await call('GET', `/v1/projects/${pid}/plugins/seo`)).json.plugin.options ?? {}
  const put = await putOptions('seo', { logo: img(secret), fallbackImage: img(secret) })
  assert.equal(put.status, 200, put.text)
  for (const token of [null, readToken, undefined]) {
    const info = await call('GET', `/plugins/seo/${pid}/cards/info?id=secret-img${x}`, { token })
    assert.equal(info.status, 200, info.text)
    assert.equal(info.json.covered, true)
    const card = await call('GET', info.json.url.replace('http://cms.test', ''), { token })
    assert.equal(card.status, 200, card.text.slice(0, 300))
    assert.equal(card.headers.get('content-type'), 'image/jpeg')
    assert.notEqual(card.headers.get('x-separe-card'), 'incomplete', 'a left-out private image does not make the card incomplete')
  }
  // The same card as a document without an image (same values apart from the id: the same drawing).
  const prev = (id: string) => call('GET', `/plugins/seo/${pid}/cards/preview?id=${id}&perspective=published&json=1`)
  const [a, b] = [await prev(`secret-img${x}`), await prev(`no-img${x}`)]
  assert.equal(a.status, 200, a.text)
  assert.deepEqual([a.json.plan.image, b.json.plan.image], [b.json.plan.image, b.json.plan.image])
  const draw = async (id: string) => (await call('GET', `/plugins/seo/${pid}/cards/preview?id=${id}&perspective=published`)).bytes
  assert.deepEqual(await draw(`secret-img${x}`), await draw(`no-img${x}`))
  assert.equal(a.json.plan.image, null, 'no image at all: the private fallback image is left out too')
  assert.equal((await putOptions('seo', { logo: before.logo ?? null, fallbackImage: before.fallbackImage ?? null })).status, 200)
  // Publishing warms cards in the background: let that finish, so the next tests see a quiet disk cache.
  const files = () => readdirSync(join(dir, 'cache', 'plugins', 'seo', pid)).length
  for (let last = -1, n = files(); n !== last; last = n, n = files()) await new Promise((r) => setTimeout(r, 400))
})

// Private types never get share images: no card, no URL, no preview, and nothing turns them on.
test('private types: no card, no info URL, no preview; the Studio list and seo_card_types (approved by a person) cannot turn them on', async () => {
  assert.equal((await act([create('lead1', 'lead', { title: 'Secret lead', slug: { current: 'secret' } }), publish('lead1')])).status, 200)
  for (const token of [null, readToken]) assert.equal((await call('GET', `/plugins/seo/${pid}/cards/info?id=lead1`, { token })).status, 404) // they cannot read it
  const owner = await call('GET', `/plugins/seo/${pid}/cards/info?id=lead1`) // the owner may read it: still no card
  assert.deepEqual([owner.status, owner.json.covered, owner.json.reason, owner.json.url], [200, false, 'private_type', undefined])
  const card = await call('GET', `/plugins/seo/${pid}/card/production/lead1.jpg`)
  assert.equal(card.status, 404)
  const preview = await call('GET', `/plugins/seo/${pid}/cards/preview?id=lead1`)
  assert.equal(preview.status, 422, preview.text)
  assert.equal(preview.json.error.code, 'seo_private_type')
  const types = (await call('GET', `/plugins/seo/${pid}/cards/templates`)).json.types
  assert.deepEqual(['covered', 'source', 'reason'].map((k) => types.find((t: any) => t.type === 'lead')[k]), [false, 'private', 'private_type'])
  const on = await ogTypes({ types: { lead: true } })
  assert.deepEqual([on.ok, on.code], [false, 'seo_private_type'])
  const locked = await ogTypes({ types: { note: true } })
  assert.deepEqual([locked.ok, locked.code], [false, 'seo_type_locked'])
  // 0.121: the settings page refuses the same list (the plugin's checkOptions), so nothing can store it.
  const listed = await ogPage('templates', { cardTypes: { on: ['lead'] } })
  assert.deepEqual([listed.status, listed.json.error.code], [422, 'invalid_options'])
  assert.match(JSON.stringify(listed.json.error.details), /private/)
  assert.equal((await call('GET', `/plugins/seo/${pid}/cards/info?id=lead1`)).json.covered, false)
  // The schema cannot turn it on either.
  const schema = (await call('GET', `/v1/projects/${pid}/schema`)).json
  const own = (schema.schema ?? schema).types.filter((t: any) => !t.plugin)
  const bad = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: own.map((t: any) => (t.name === 'lead' ? { ...t, options: { og: true } } : t)) }, dryRun: true } })
  assert.equal(bad.status, 422, bad.text)
  assert.ok(bad.json.error.details.some((d: any) => d.path.endsWith('options.og') && /Private types never get share images/.test(d.message)))
})

test('applies to: switching a type off drops its cards and its info URL; seo_card_types types with a dry run', async () => {
  const dry = await ogTypes({ types: { page: false }, dryRun: true })
  assert.ok(dry.ok, JSON.stringify(dry.json))
  assert.deepEqual([dry.json.dryRun, dry.json.cardTypes, dry.json.types.find((t: any) => t.type === 'page').covered], [true, { on: [], off: ['page'] }, false])
  assert.equal((await call('GET', `/plugins/seo/${pid}/cards/info?id=about`, { token: null })).json.covered, true)
  assert.ok((await ogTypes({ types: { page: false } })).ok)
  const off = await call('GET', `/plugins/seo/${pid}/cards/info?id=about`, { token: null })
  assert.deepEqual([off.json.covered, off.json.reason, off.json.url], [false, 'turned_off', undefined])
  assert.equal((await call('GET', `/plugins/seo/${pid}/card/production/about.jpg`, { token: null })).status, 404)
  const back = await ogTypes({ types: { page: null } })
  assert.deepEqual(back.json.cardTypes, { on: [], off: [] })
  assert.equal((await call('GET', `/plugins/seo/${pid}/cards/info?id=about`, { token: null })).json.covered, true)
  assert.equal((await ogTypes({ types: { page: 'no' } })).code, 'bad_request')
  assert.equal((await ogTypes({ types: { page: null } }, readToken)).ok, false)
})

test('preview: drafts and unsaved theme tokens, never written to disk; content:read needed', async () => {
  await act([edit('about', { title: 'About us (draft)' })])
  const before = readdirSync(join(dir, 'cache', 'plugins', 'seo', pid)).length
  const img = await call('GET', `/plugins/seo/${pid}/cards/preview?id=about&theme=${encodeURIComponent(JSON.stringify({ accent: '#ff0066' }))}&template=minimal`, { token: readToken })
  assert.equal(img.status, 200, img.text.slice(0, 200))
  assert.equal(img.headers.get('content-type'), 'image/jpeg')
  assert.equal(readdirSync(join(dir, 'cache', 'plugins', 'seo', pid)).length, before)
  const json = await call('GET', `/plugins/seo/${pid}/cards/preview?id=about&json=1`, { token: readToken })
  assert.equal(json.json.plan.values.title, 'About us (draft)')
  assert.equal(json.json.plan.template.name, 'standard')
  assert.equal(json.json.plan.values['site.name'], 'Coffee Co')
  const named = await call('GET', `/plugins/seo/${pid}/cards/preview?id=about&json=1&siteName=${encodeURIComponent('Coffee Co Roastery')}`, { token: readToken })
  assert.equal(named.json.plan.values['site.name'], 'Coffee Co Roastery', 'an unsaved site name from the settings page wins')
  assert.equal(json.json.plan.values['site.host'], 'coffee.test')
  assert.equal((await call('GET', `/plugins/seo/${pid}/cards/preview?id=about&theme=${encodeURIComponent('{"accent":"javascript:x"}')}`, { token: readToken })).status, 400)
  assert.equal((await call('GET', `/plugins/seo/${pid}/cards/preview?id=about`, { token: null })).status, 401)
  assert.equal((await call('GET', `/plugins/seo/${pid}/cards/templates`, { token: null })).status, 401)
})

test('templates overview, regenerate and configure: permissions and dry runs', async () => {
  const o = await call('GET', `/plugins/seo/${pid}/cards/templates`, { token: readToken })
  assert.equal(o.status, 200)
  assert.equal(o.json.renderer.available, true)
  assert.deepEqual(o.json.templates.map((t: any) => `${t.name}:${t.source}`), ['standard:builtin', 'split:builtin', 'banner:builtin', 'minimal:builtin', 'brand:code'])
  const post = o.json.types.find((t: any) => t.type === 'post')
  assert.deepEqual([post.covered, post.template.name, post.template.source, post.mapping.eyebrow.expr], [true, 'brand', 'type', 'category->title'])
  assert.deepEqual(post.locked, ['accent'])
  assert.equal(o.json.types.find((t: any) => t.type === 'category').reason, 'no_url')
  assert.equal((await call('POST', `/plugins/seo/${pid}/cards/regenerate`, { token: readToken, body: { all: true } })).status, 403)
  const dry = await call('POST', `/plugins/seo/${pid}/cards/regenerate`, { body: { ids: ['brew', 'n1'], dryRun: true } })
  assert.equal(dry.status, 200, JSON.stringify(dry.json))
  assert.deepEqual(dry.json.render.map((r: any) => r.id), ['brew'])
  assert.deepEqual(dry.json.skipped, [{ id: 'n1', reason: 'off_in_code' }])
  const real = await call('POST', `/plugins/seo/${pid}/cards/regenerate`, { body: { all: true } })
  assert.equal(real.status, 200, JSON.stringify(real.json))
  assert.ok(!existsSync(join(dir, 'cache', 'plugins', 'seo', pid)) || readdirSync(join(dir, 'cache', 'plugins', 'seo', pid)).length === 0)
  assert.equal((await ogPage('brand', { accent: '#000' }, { token: editorToken })).status, 403)
  const cd = await ogPage('templates', { template: 'split' }, { dryRun: true })
  assert.equal(cd.status, 200, cd.text)
  assert.equal((await ogPage('templates', { nope: 1 })).status, 422)
  const set = await ogPage('templates', { typeTemplates: [{ type: 'page', template: 'minimal' }] })
  assert.equal(set.status, 200, JSON.stringify(set.json))
  assert.equal((await call('GET', `/plugins/seo/${pid}/cards/info?id=about`, { token: null })).json.template, 'minimal')
})

test('SEO: seo.ogImage → the card → the featured image; og:image width, height, type and alt', async () => {
  const meta = await call('GET', `/plugins/seo/${pid}/meta?id=brew&explain=1`, { token: null })
  assert.equal(meta.status, 200, JSON.stringify(meta.json))
  const og = meta.json.openGraph.images[0]
  assert.match(og.url, new RegExp(`/plugins/seo/${pid}/card/production/brew\\.jpg\\?v=`))
  assert.deepEqual([og.width, og.height, og.type, og.alt], [1200, 630, 'image/jpeg', 'Coffee brewing, revised – Coffee Co'])
  assert.deepEqual([meta.json.sources.ogImage.plugin, meta.json.sources.ogImage.label], ['seo', 'Share images › brand template'])
  assert.equal(meta.json.twitter.images[0], og.url)
  // The editor's own share image wins.
  const manual = await call('GET', `/plugins/seo/${pid}/meta?id=manual`, { token: null })
  assert.doesNotMatch(manual.json.openGraph.images[0].url, /plugins\/seo\/[^/]+\/card/)
  // prefer: "image" keeps a document's featured image; documents without one get the card.
  const types = (await call('GET', `/v1/projects/${pid}/schema`)).json
  const own = (types.schema ?? types).types.filter((t: any) => !t.plugin).map((t: any) => (t.name === 'post' ? { ...t, options: { og: { ...t.options.og, prefer: 'image' } } } : t))
  const dep = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: own } } })
  assert.equal(dep.status, 200)
  assert.deepEqual(dep.json.changes, [{ kind: 'type_options_changed', path: 'post', breaking: false }]) // options changes deploy (0.44)
  const pref = await call('GET', `/plugins/seo/${pid}/meta?id=brew&explain=1`, { token: null })
  assert.equal(pref.json.sources.ogImage.featured, true)
  assert.doesNotMatch(pref.json.openGraph.images[0].url, /plugins\/seo\/[^/]+\/card/)
  // With the plugin off, the SEO plugin is as before.
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'seo.images': false } } })).status, 200)
  const offMeta = await call('GET', `/plugins/seo/${pid}/meta?id=about`, { token: null })
  assert.deepEqual(offMeta.json.openGraph.images, [])
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'seo.images': true } } })).status, 200)
  const onMeta = await call('GET', `/plugins/seo/${pid}/meta?id=about`, { token: null })
  assert.match(onMeta.json.openGraph.images[0].url, /plugins\/seo\/[^/]+\/card/)
})

// TES-742: the analysis (Studio panel, seo_audit) counts the generated card like seo_meta does.
test('SEO analysis and seo_audit: the generated card is the share image, as in seo_meta', async () => {
  const share = (a: any) => a.checks.find((c: any) => c.id === 'social-image')
  // A page without any image and no site share image: the card.
  const about = await call('GET', `/plugins/seo/${pid}/analyze?id=about`, { token: readToken })
  assert.equal(about.status, 200, JSON.stringify(about.json))
  assert.deepEqual([share(about.json).status, share(about.json).source], ['good', 'card'])
  assert.match(share(about.json).message, /generated share card/)
  assert.ok(!about.json.suggestions.some((o: any) => /ogImage$/.test(o.path)), 'no suggestion to replace the card')
  // The Studio panel's context carries the card for its analysis.
  assert.deepEqual((await call('GET', `/plugins/seo/${pid}/context?id=about`, { token: readToken })).json.card?.prefer, 'card')
  // prefer: "image" (set on post by the test above): a document's featured image comes first, as in seo_meta.
  assert.equal(share((await call('GET', `/plugins/seo/${pid}/analyze?id=brew`, { token: readToken })).json).source, 'featured')
  // The agent path agrees.
  const audit = await mcp(readToken, 'tools/call', { name: 'seo_audit', arguments: { id: 'about' } })
  assert.ok(audit.result && !audit.result.isError, JSON.stringify(audit))
  assert.equal(share(audit.result.structuredContent ?? JSON.parse(audit.result.content[0].text)).source, 'card')
  // With the plugin off there is no card, and no share image at all.
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'seo.images': false } } })).status, 200)
  const off = share((await call('GET', `/plugins/seo/${pid}/analyze?id=about`, { token: readToken })).json)
  assert.deepEqual([off.status, off.message], ['improve', 'There is no share image for social networks.'])
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'seo.images': true } } })).status, 200)
})

// TES-742: a mapping that reads `$lang` (a taxonomy's preview title is `separe::locale(title, $lang)`) gets the card's language.
test('a card mapping with $lang plans and serves the card', async () => {
  const types = (await call('GET', `/v1/projects/${pid}/schema`)).json
  const own = (types.schema ?? types).types.filter((t: any) => !t.plugin).map((t: any) => (t.name === 'page' ? { ...t, options: { og: { title: 'separe::locale(title, $lang)' } } } : t))
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: own } } })).status, 200)
  const info = await call('GET', `/plugins/seo/${pid}/cards/info?id=about`, { token: null })
  assert.equal(info.status, 200, JSON.stringify(info.json))
  assert.equal(info.json.covered, true)
  assert.equal(info.json.alt, 'About us – Coffee Co')
  const meta = await call('GET', `/plugins/seo/${pid}/meta?id=about`, { token: null })
  assert.match(meta.json.openGraph.images[0].url, /plugins\/seo\/[^/]+\/card/)
  const back = own.map((t: any) => (t.name === 'page' ? { ...t, options: {} } : t))
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: back } } })).status, 200)
})

test('MCP: the share-image tools are listed with annotations; preview returns the image; denial without permission', async () => {
  const list = (await mcp(readToken, 'tools/list', {})).result.tools
  const names = list.filter((t: any) => t.name.startsWith('seo_card_')).map((t: any) => t.name).sort()
  assert.deepEqual(names, ['seo_card_preview', 'seo_card_templates']) // a reader sees only the read tools
  assert.equal(list.find((t: any) => t.name === 'seo_card_preview').annotations.readOnlyHint, true)
  // 0.121 (SIZE-8): seo_card_templates is short by default; one type, or every type with detail, in full.
  const short = (await mcp(readToken, 'tools/call', { name: 'seo_card_templates', arguments: {} })).result.structuredContent
  assert.ok(short.types.every((t: any) => !('mapping' in t) && 'covered' in t && 'reason' in t))
  assert.equal(short.googleFonts.suggested, undefined)
  const one = (await mcp(readToken, 'tools/call', { name: 'seo_card_templates', arguments: { type: 'post' } })).result.structuredContent
  assert.deepEqual([one.types.length, 'mapping' in one.types[0]], [1, true])
  const full = (await mcp(readToken, 'tools/call', { name: 'seo_card_templates', arguments: { detail: true } })).result.structuredContent
  assert.ok(full.types.every((t: any) => 'mapping' in t) && Array.isArray(full.googleFonts.suggested))
  assert.ok(JSON.stringify(short).length < JSON.stringify(full).length / 2)
  const r = (await mcp(readToken, 'tools/call', { name: 'seo_card_preview', arguments: { id: 'brew', perspective: 'published' } })).result
  assert.ok(!r.isError, JSON.stringify(r))
  const out = r.structuredContent
  assert.equal(out.image.mimeType, 'image/jpeg')
  // The picture is an image block, so a model sees it; the JSON does not repeat its bytes.
  assert.equal(out.image.base64, undefined)
  const block = r.content.find((x: any) => x.type === 'image')
  assert.deepEqual([block.mimeType, Buffer.from(block.data, 'base64').length], ['image/jpeg', out.bytes])
  const quiet = (await mcp(readToken, 'tools/call', { name: 'seo_card_preview', arguments: { id: 'brew', includeImage: false } })).result
  assert.deepEqual([quiet.content.length, quiet.structuredContent.image], [1, undefined])
  const denied = (await mcp(readToken, 'tools/call', { name: 'seo_card_regenerate', arguments: { all: true } })).result ?? (await mcp(readToken, 'tools/call', { name: 'seo_card_regenerate', arguments: { all: true } }))
  assert.ok(denied.isError || denied.error, JSON.stringify(denied))
  // Agents read which types get cards (seo_card_templates types[]) and switch them with seo_card_types.
  const admin = app.admin.createToken({ projectId: pid, label: 'og admin', permissions: ['admin'] }).secret
  const conf = (await mcp(admin, 'tools/list', {})).result.tools.find((t: any) => t.name === 'seo_card_types')
  assert.deepEqual([conf.annotations.destructiveHint, conf.annotations.idempotentHint], [false, true])
  assert.ok(conf.inputSchema.properties.types)
  const dry = (await mcp(admin, 'tools/call', { name: 'seo_card_types', arguments: { types: { category: true }, dryRun: true } })).result
  assert.ok(!dry.isError, JSON.stringify(dry))
  assert.deepEqual([dry.structuredContent.cardTypes, dry.structuredContent.types.find((t: any) => t.type === 'category').covered], [{ on: ['category'], off: [] }, true])
  // Without a dry run the call waits for a person (approval tier); approved, it still refuses a private type.
  const priv = await ogTypes({ types: { lead: true } }, admin)
  assert.deepEqual([priv.ok, priv.code], [false, 'seo_private_type'], JSON.stringify(priv.json))
  const prev = (await mcp(readToken, 'tools/call', { name: 'seo_card_preview', arguments: { id: 'lead1' } })).result
  assert.ok(prev.isError, JSON.stringify(prev)) // a reader cannot read it; the owner gets seo_private_type (REST test above)
})

// ---------------------------------------------------------------- Google Fonts (fetch stubbed: no network in tests)

const fonts = await import('../plugins/seo/cards/fonts.js' as string)
const woff = (w: number) => readFileSync(new URL(`../plugins/seo/cards/fonts/source-serif-4-latin-${w}-normal.woff`, import.meta.url))
const face = (family: string, weight: number, style = 'normal', url = `https://fonts.gstatic.com/s/${family.toLowerCase().replace(/ /g, '')}/v1/${weight}.ttf`, format = 'truetype') =>
  `@font-face {\n  font-family: '${family}';\n  font-style: ${style};\n  font-weight: ${weight};\n  src: url(${url}) format('${format}');\n}\n`

/** A fake Google Fonts: "Test Serif" has 400 and 700, "Test Display" only 400, "Down Font" fails; anything else is unknown. */
function fakeGoogle(log: { url: string; init: any }[]) {
  return async (url: string, init: any) => {
    log.push({ url, init })
    const u = new URL(url)
    if (u.hostname === 'fonts.gstatic.com') return new Response(woff(u.pathname.endsWith('/700.ttf') ? 700 : 400), { status: 200, headers: { 'content-type': 'font/ttf' } })
    const [family, axis] = (u.searchParams.get('family') ?? '').split(':wght@')
    const weights = (axis ?? '400').split(';').map(Number)
    if (family === 'Down Font') throw Object.assign(new Error('getaddrinfo ENOTFOUND fonts.googleapis.com'), { code: 'plugin_fetch_failed' })
    const has = family === 'Test Serif' ? [400, 700] : family === 'Test Display' ? [400] : []
    if (!weights.every((w) => has.includes(w))) return new Response('<!doctype html>', { status: 400 })
    return new Response(weights.map((w) => face(family, w)).join(''), { status: 200, headers: { 'content-type': 'text/css' } })
  }
}

test('TES-551: every share-image tool but seo_card_font is egress: false (rendering never goes online); a tainted run calls them without a person', () => {
  const token = app.admin.createToken({ projectId: pid, label: 'og-egress', permissions: ['admin'] }).token
  const tools = app.plugins.tools(app.project(pid)!, app.identity.access({ kind: 'token', token }, pid), '').filter((t) => /^seo_card_/.test(t.name))
  assert.deepEqual(tools.map((t) => t.name).sort(), ['seo_card_font', 'seo_card_preview', 'seo_card_regenerate', 'seo_card_template', 'seo_card_templates', 'seo_card_types'])
  for (const t of tools) {
    const out = t.name === 'seo_card_font'
    assert.equal(sendsOut(t, {}), out, t.name)
    const d = decideCall('auto', { name: t.name, group: 'plugins.tools', annotations: t.annotations, egress: sendsOut(t, {}) }, { tainted: true })
    assert.equal(d.kind === 'approval', out || t.name === 'seo_card_template', t.name) // it can delete a template
  }
})

test('google fonts: parsing the CSS API answer and picking the nearest weights', () => {
  const css = face('X', 400) + face('X', 400, 'italic') + face('X', 700, 'normal', 'https://evil.test/x.ttf') + face('X', 500, 'normal', 'https://fonts.gstatic.com/s/x/500.woff2', 'woff2') + face('X', 300)
  assert.deepEqual(fonts.parseFaces(css).map((f: any) => f.weight), [400, 300]) // italic, other hosts and WOFF2 are skipped
  const pick = (ws: number[]) => { const p = fonts.pickWeights(ws.map((weight) => ({ weight, url: String(weight) }))); return [p[400].weight, p[700].weight] }
  assert.deepEqual(pick([400, 700]), [400, 700])
  assert.deepEqual(pick([400]), [400, 400])
  assert.deepEqual(pick([300, 400, 500]), [400, 500])
  assert.deepEqual(pick([300, 900]), [300, 900])
  assert.ok(fonts.SUGGESTED_FONTS.length >= 40 && fonts.SUGGESTED_FONTS.every((f: any) => fonts.FAMILY.test(f.family)))
})

test('google fonts: install into the media library, use on cards, errors with hints, admin only', async () => {
  const log: { url: string; init: any }[] = []
  fonts.stubFontFetch(fakeGoogle(log))
  try {
    const path = `/plugins/seo/${pid}/cards/fonts/google`
    assert.equal((await call('POST', path, { token: editorToken, body: { family: 'Test Serif' } })).status, 403)
    assert.equal((await call('POST', path, { token: readToken, body: { family: 'Test Serif' } })).status, 403)
    assert.equal(log.length, 0, 'a denied caller never reaches Google')
    // A dry run asks the CSS API only.
    const dry = await call('POST', path, { body: { family: '  Test   Serif ', dryRun: true } })
    assert.equal(dry.status, 200, JSON.stringify(dry.json))
    assert.deepEqual([dry.json.dryRun, dry.json.family, dry.json.files.map((f: any) => f.from)], [true, 'Test Serif', [400, 700]])
    assert.ok(log.every((l) => l.url.startsWith('https://fonts.googleapis.com/css2?family=Test+Serif')))
    // Install: two font files in the media library, recorded for this dataset.
    const r = await call('POST', path, { body: { family: 'Test Serif' } })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.deepEqual(r.json.files.map((f: any) => f.weight), [400, 700])
    const assets = r.json.files.map((f: any) => f.asset)
    assert.equal(new Set(assets).size, 2)
    for (const id of assets) assert.match(id, /^file-/)
    const docs = (await call('POST', `/p/${pid}/v1/data/query/production`, { body: { query: '*[_id in $ids]{_id, mimeType, title}', params: { ids: assets } } })).json.result
    assert.deepEqual(docs.map((d: any) => d.title).sort(), ['Test Serif 400 (Google Fonts)', 'Test Serif 700 (Google Fonts)'])
    // Only the two Google hosts, with nothing but the family name: no cookies, no credentials.
    assert.ok(log.every((l) => ['fonts.googleapis.com', 'fonts.gstatic.com'].includes(new URL(l.url).hostname)), log.map((l) => l.url).join())
    assert.ok(log.every((l) => !Object.keys(l.init.headers ?? {}).some((k) => /cookie|authorization/i.test(k))))
    // Installing again reuses the same files.
    assert.deepEqual((await call('POST', path, { body: { family: 'Test Serif' } })).json.files.map((f: any) => f.asset), assets)
    // seo_card_templates lists it; a preview with it renders with its files (not Inter).
    const o = (await call('GET', `/plugins/seo/${pid}/cards/templates`, { token: readToken })).json
    const listed = o.googleFonts.installed.find((f: any) => f.family === 'Test Serif')
    assert.deepEqual([listed.inDataset, listed.weights, listed.assets.sort()], [true, { 400: 400, 700: 700 }, [...assets].sort()])
    assert.ok(o.googleFonts.suggested.length >= 40)
    const preview = async (font: string) => (await call('GET', `/plugins/seo/${pid}/cards/preview?id=about&template=minimal&theme=${encodeURIComponent(JSON.stringify({ headingFont: font, bodyFont: font }))}`, { token: readToken }))
    const serif = await preview('Test Serif')
    const inter = await preview('Inter')
    assert.equal(serif.status, 200, serif.text.slice(0, 200))
    assert.notDeepEqual(serif.bytes, inter.bytes)
    // A family with only 400: bold uses 400, and the answer says so. use: "heading" saves it.
    const display = await call('POST', path, { body: { family: 'Test Display', use: 'heading' } })
    assert.equal(display.status, 200, JSON.stringify(display.json))
    assert.deepEqual(display.json.substituted, [{ weight: 700, uses: 400 }])
    assert.match(display.json.note, /no 700 weight/)
    assert.equal(display.json.files[0].asset, display.json.files[1].asset)
    assert.equal(display.json.configured.options.headingFont, 'Test Display')
    // Errors: unknown family, network failure, a bad name, a bad use; bundled families need nothing.
    const unknown = await call('POST', path, { body: { family: 'Nope Sans' } })
    assert.deepEqual([unknown.status, unknown.json.error.code], [404, 'seo_font_unknown'])
    assert.match(unknown.json.error.hint, /fonts\.google\.com/)
    const down = await call('POST', path, { body: { family: 'Down Font' } })
    assert.deepEqual([down.status, down.json.error.code], [502, 'seo_font_unreachable'])
    assert.match(down.json.error.hint, /fonts\.googleapis\.com and fonts\.gstatic\.com/)
    assert.equal((await call('POST', path, { body: { family: 'url(http://x)' } })).status, 400)
    assert.equal((await call('POST', path, { body: {} })).status, 400)
    assert.equal((await call('POST', path, { body: { family: 'Test Serif', use: 'title' } })).status, 400)
    const before = log.length
    const bundled = await call('POST', path, { body: { family: 'Inter' } })
    assert.deepEqual([bundled.status, bundled.json.bundled, log.length], [200, true, before])
    // A theme font that is not installed is a problem in the settings, with the fix.
    assert.equal((await ogPage('brand', { bodyFont: 'Missing Grotesk' })).status, 200)
    const issue = (await call('GET', `/plugins/seo/${pid}/cards/templates`, { token: readToken })).json.issues.find((i: any) => i.path === 'bodyFont')
    assert.match(issue.message, /"Missing Grotesk" is not installed/)
    assert.match(issue.hint, /seo_card_font/)
    assert.equal((await ogPage('brand', { bodyFont: 'Inter', headingFont: 'Inter' })).status, 200)
    // MCP: admins get seo_card_font, annotated as reaching the outside world.
    const adminToken = app.admin.createToken({ projectId: pid, label: 'admin', permissions: ['admin'] }).secret
    const tool = (await mcp(adminToken, 'tools/list', {})).result.tools.find((t: any) => t.name === 'seo_card_font')
    assert.deepEqual([tool.annotations.openWorldHint, tool.annotations.destructiveHint, tool.annotations.idempotentHint], [true, false, true])
    const viaMcp = (await mcp(adminToken, 'tools/call', { name: 'seo_card_font', arguments: { family: 'Test Serif', dryRun: true } })).result
    assert.ok(!viaMcp.isError, JSON.stringify(viaMcp))
    assert.equal(viaMcp.structuredContent.family, 'Test Serif')
    const denied = await mcp(readToken, 'tools/call', { name: 'seo_card_font', arguments: { family: 'Test Serif' } })
    assert.ok(denied.error || denied.result?.isError, JSON.stringify(denied))
  } finally { fonts.stubFontFetch(null) }
})

// ---------------------------------------------------------------- 0.55 review

test('card URLs carry the site and the language of the card they were planned for', async () => {
  assert.equal((await call('PUT', `/v1/projects/${pid}/sites`, { body: {
    sites: [{ id: 'main', name: 'Coffee Co', url: 'https://coffee.test' }, { id: 'shop', name: 'Bean Shop', url: 'https://shop.test' }],
  } })).status, 200)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'de', title: 'Deutsch' }] } } })).status, 200)
  const bare = (await call('GET', `/plugins/seo/${pid}/cards/info?id=brew`, { token: null })).json
  assert.match(bare.url, /brew\.jpg\?v=[0-9a-f]{16}$/) // the document's own site and language: the URL stays bare
  // Another site: its name is on the card, so it is another version, and its URL says which site.
  const shop = (await call('GET', `/plugins/seo/${pid}/cards/info?id=brew&site=shop`, { token: null })).json
  assert.notEqual(shop.v, bare.v)
  assert.match(shop.alt, /Bean Shop$/)
  assert.match(shop.url, new RegExp(`brew\\.jpg\\?v=${shop.v}&site=shop$`))
  const card = await call('GET', shop.url.replace('http://cms.test', ''), { token: null })
  assert.equal(card.status, 200, card.text.slice(0, 200))
  assert.equal(card.headers.get('cache-control'), 'public, max-age=31536000, immutable') // the URL names the card it serves
  assert.ok(existsSync(join(dir, 'cache', 'plugins', 'seo', pid, `${shop.v}.jpg`)))
  // Another language of the project: the date is written in it, and the URL says so.
  const de = (await call('GET', `/plugins/seo/${pid}/cards/info?id=brew&lang=de`, { token: null })).json
  assert.notEqual(de.v, bare.v)
  assert.match(de.url, new RegExp(`brew\\.jpg\\?v=${de.v}&lang=de$`))
  assert.equal((await call('GET', de.url.replace('http://cms.test', ''), { token: null })).headers.get('cache-control'), 'public, max-age=31536000, immutable')
  // A language the project does not have is ignored: it is not a new card version (and render) per spelling.
  for (const lang of ['fr', 'en-US-u-nu-arab', 'x'.repeat(40)]) {
    const other = (await call('GET', `/plugins/seo/${pid}/cards/info?id=brew&lang=${lang}`, { token: null })).json
    assert.deepEqual([other.v, other.url], [bare.v, bare.url], lang)
  }
  assert.equal((await call('GET', bare.url.replace('http://cms.test', ''), { token: null })).status, 200)
  const files = readdirSync(join(dir, 'cache', 'plugins', 'seo', pid)).length
  assert.equal((await call('GET', `/plugins/seo/${pid}/card/production/brew.jpg?lang=tlh`, { token: null })).headers.get('x-separe-card'), 'hit')
  assert.equal(readdirSync(join(dir, 'cache', 'plugins', 'seo', pid)).length, files)
  // A document id that is not valid percent-encoding is a missing document, not a plugin failure.
  const failures = app.plugins.plugins.get('seo')!.health.failures
  const odd = await call('GET', `/plugins/seo/${pid}/card/production/%25zz.jpg`, { token: null })
  assert.equal(odd.status, 404, odd.text)
  assert.equal(app.plugins.plugins.get('seo')!.health.failures, failures)
})

test('TES-471: a card drawn while its image is unreadable is not cached; it is drawn again once the image is readable', async () => {
  const { blobLocalPath } = await import('../src/media/media.ts')
  const { renameSync } = await import('node:fs')
  const { resetIncompleteCards } = await import('../plugins/seo/cards/draw.js' as string)
  const png = await sharp({ create: { width: 640, height: 400, channels: 3, background: '#2a4a7a' } }).png().toBuffer()
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?filename=late.png`, { raw: new Uint8Array(png) as unknown as BodyInit, headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, JSON.stringify(up.json))
  const asset = up.json.document
  const file = (await blobLocalPath(app.blobs, app.blobKey(pid, asset.path)))!
  assert.ok(file && existsSync(file))
  renameSync(file, `${file}.away`) // the file is not readable (a storage hiccup, a sync that has not arrived)
  try {
    const r = await act([create('late', 'post', { title: 'Late image', slug: { current: 'late' }, featuredImage: { _type: 'image', asset: { _type: 'reference', _ref: asset._id } } }), publish('late')])
    assert.equal(r.status, 200, JSON.stringify(r.json))
    await app.plugins.idle()
    const info = (await call('GET', `/plugins/seo/${pid}/cards/info?id=late`, { token: null })).json
    const card = await call('GET', info.url.replace('http://cms.test', ''), { token: null })
    assert.equal(card.status, 200)
    assert.equal(card.headers.get('x-separe-card'), 'incomplete')
    assert.equal(card.headers.get('cache-control'), 'no-store', 'never kept by a CDN or a browser')
    assert.equal(card.headers.get('etag'), null)
    assert.ok(!existsSync(join(dir, 'cache', 'plugins', 'seo', pid, `${info.v}.jpg`)), 'not written to the disk cache')
  } finally { renameSync(`${file}.away`, file) }
  // The image is readable again: after the short hold the card is drawn with it and cached as usual.
  resetIncompleteCards()
  const info = (await call('GET', `/plugins/seo/${pid}/cards/info?id=late`, { token: null })).json
  const path = info.url.replace('http://cms.test', '')
  const fixed = await call('GET', path, { token: null })
  assert.equal(fixed.headers.get('x-separe-card'), 'miss')
  assert.equal(fixed.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  assert.ok(existsSync(join(dir, 'cache', 'plugins', 'seo', pid, `${info.v}.jpg`)))
  assert.equal((await call('GET', path, { token: null })).headers.get('x-separe-card'), 'hit')
})

test('TES-959: a card without a logo of its own has the project\'s Brand logo: never the organization\'s, the dark one on a dark surface, and a set logo wins', async () => {
  const svg = (fill: string) => ({ raw: new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 50"><rect width="200" height="50" fill="${fill}"/></svg>`) as unknown as BodyInit, headers: { 'content-type': 'image/svg+xml' } })
  const oid = app.project(pid).organizationId!
  const reset = () => assert.equal(putOptions('seo', { logo: null, background: null, sites: [] }).status, 200)
  const preview = async (q = '') => (await call('GET', `/plugins/seo/${pid}/cards/preview?id=about&json=1${q}`)).json
  /** The colour at the logo's place, top left of the card. */
  const pixel = async (q = '') => { const r = await call('GET', `/plugins/seo/${pid}/cards/preview?id=about${q}`); assert.equal(r.status, 200, r.text); return [...(await sharp(Buffer.from(r.bytes)).extract({ left: 100, top: 85, width: 1, height: 1 }).raw().toBuffer())] }
  const near = (a: number[], b: number[]) => assert.ok(a.every((x, i) => Math.abs(x - b[i]) < 25), `${a} is about ${b}`)
  reset()
  assert.equal((await call('PUT', `/v1/organizations/${oid}/brand/logo`, svg('#00ff00'))).status, 200)
  const before = await preview('&template=standard')
  assert.equal(before.plan.themeSources.logo, 'default', 'the organization\'s logo does not reach a public card')
  assert.equal((await call('PUT', `/v1/projects/${pid}/brand/logo`, svg('#ff0000'))).status, 200)
  assert.equal((await call('PUT', `/v1/projects/${pid}/brand/logoDark`, svg('#0000ff'))).status, 200)
  const own = await preview('&template=standard')
  assert.equal(own.plan.themeSources.logo, 'brand')
  assert.notEqual(own.v, before.v, 'a new logo is a new card')
  near(await pixel('&template=standard'), [255, 0, 0])
  near(await pixel(`&template=standard&theme=${encodeURIComponent('{"background":"#101010"}')}`), [0, 0, 255])
  // The public card draws it too, for a visitor without a session.
  const info = (await call('GET', `/plugins/seo/${pid}/cards/info?id=about`, { token: null })).json
  assert.equal((await call('GET', info.url.replace('http://cms.test', ''), { token: null })).status, 200)
  // A logo set for the cards, for all sites or for one, wins over the Brand.
  assert.equal(putOptions('seo', { logo: { _type: 'image', asset: { _type: 'reference', _ref: imageId } } }).status, 200)
  assert.equal((await preview('&template=standard')).plan.themeSources.logo, 'settings')
  reset()
  assert.equal(putOptions('seo', { sites: [{ site: 'main', logo: { _type: 'image', asset: { _type: 'reference', _ref: imageId } } }] }).status, 200)
  assert.equal((await preview('&template=standard')).plan.themeSources.logo, 'settings')
  reset()
  // Without the logos the mark stands in; without a brand the card has no logo, as before.
  for (const s of ['logo', 'logoDark']) await call('DELETE', `/v1/projects/${pid}/brand/${s}`)
  assert.equal((await preview('&template=standard')).v, before.v)
})

test('TES-982: a card drawn before its image turned private is not served again, under its old address either', async () => {
  const png = await sharp({ create: { width: 640, height: 400, channels: 3, background: '#8a1a5a' } }).png().toBuffer()
  const id = (await call('POST', `/p/${pid}/v1/assets/images/production?filename=soon.png`, { raw: new Uint8Array(png) as unknown as BodyInit, headers: { 'content-type': 'image/png' } })).json.document._id
  const r = await act([create('soon', 'post', { title: 'Soon private', slug: { current: 'soon' }, featuredImage: { _type: 'image', asset: { _type: 'reference', _ref: id } } }), publish('soon')])
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const info = async () => (await call('GET', `/plugins/seo/${pid}/cards/info?id=soon`, { token: null })).json
  const before = await info(), old = before.url.replace('http://cms.test', '')
  const drawn = await call('GET', old, { token: null })
  assert.equal(drawn.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  // The purge of the file's change names the dataset, and the card carries that tag.
  assert.ok((drawn.headers.get('cache-tag') ?? '').split(/[ ,]+/).includes(datasetTag(pid, 'production')), String(drawn.headers.get('cache-tag')))
  assert.equal((await call('POST', `/p/${pid}/v1/assets/production/bulk`, { body: { action: 'update', ids: [id], visibility: 'private' } })).status, 200)
  assert.notEqual((await info()).v, before.v)
  const again = await call('GET', old, { token: null })
  assert.equal(again.status, 200)
  assert.notDeepEqual(again.bytes, drawn.bytes, 'the card as it is now, without the picture')
  assert.notEqual(again.headers.get('cache-control'), 'public, max-age=31536000, immutable')
})
