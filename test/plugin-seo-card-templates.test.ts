// Share card templates made in the Studio or by an agent, cards for the pages that are no document, new addresses on
// request and the one save of the Share images page (plugins/seo/cards/library.js, pages.js, redraw.js, settings.js):
// who may do what, what is never drawn, and what happens when two people work at once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

delete process.env.SEPARE_CONFIG
const dir = mkdtempSync(join(tmpdir(), 'separe-plugin-card-templates-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-cards'
await app.plugins.loadFromEnv()
const http = createHttpApp(app)
test.after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let cookie = '', csrf = '', pid = '', reader = '', editor = '', admin = ''
async function call(method: string, path: string, opts: { body?: unknown; token?: string | null; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (opts.token !== null) Object.assign(headers, { cookie, 'x-csrf-token': csrf })
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]!
  const text = await res.text()
  let json: any = null
  try { json = JSON.parse(text) } catch { /* a picture */ }
  return { status: res.status, json, text, headers: res.headers }
}
const act = async (actions: unknown[]) => { const r = await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions } }); assert.equal(r.status, 200, r.text) }
const live = (id: string, type: string, attributes: Record<string, unknown>) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, slug: { current: id }, ...attributes } },
  { actionType: 'sanity.action.document.publish', publishedId: id },
]
const cards = (path: string) => `/plugins/seo/${pid}/cards/${path}`
const put = (name: string, body: unknown, token?: string) => call('PUT', cards(`templates/${name}`), { body, token })
const overview = async () => (await call('GET', cards('templates'))).json
const values = async (id: string, q = '', token?: string) => (await call('GET', cards(`preview?id=${id}&json=1${q}`), { token })).json
const address = async (id: string) => (await call('GET', cards(`info?id=${id}`), { token: null })).json.url as string
const redraw = (body: unknown, token?: string) => call('POST', cards('regenerate'), { body, token })
const code = (r: { json: any }) => r.json?.error?.code
const layout = (...middle: unknown[]) => ({ image: { place: 'none' }, ground: 'background', top: [{ block: 'logo' }], middle: [{ block: 'title', size: 'm', lines: 3 }, ...middle], bottom: [] })
const price = layout({ block: 'field', field: 'price', before: 'From ' })

const f = (name: string, type: string, more = {}) => ({ name, type, ...more })
const types = (without: string[] = []) => [
  { name: 'home', type: 'document', title: 'Homes', fields: [f('title', 'string'), f('slug', 'slug'), f('price', 'number', { options: { append: '€' }, hidden: { field: 'onRequest', op: '==', value: true } }), f('onRequest', 'boolean'), f('margin', 'number', { visibility: 'private' }), f('agent', 'reference', { weak: true, to: [{ type: 'person' }] })].filter((x) => !without.includes(x.name)) },
  { name: 'note', type: 'document', title: 'Notes', fields: [f('title', 'string'), f('slug', 'slug')] },
  { name: 'person', type: 'document', title: 'People', visibility: 'private', fields: [f('name', 'string')] },
]
const deploy = async (without: string[] = []) => { const r = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: types(without) }, force: true } }); assert.equal(r.status, 200, r.text) }

test('setup', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-cards', email: 'o@test.dev', password: 'password1234', projectName: 'Cards' } })
  csrf = s.json.csrfToken; pid = s.json.project.id
  await deploy()
  const i18n = { languages: [{ id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }], defaultLanguage: 'en', permalinks: { home: { pattern: '/homes/{slug}', archive: true }, note: { pattern: '/notes/{slug}' } }, pathnames: { '/search': '/search', '/shop/{category}': '/shop/{category}' } }
  const r = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n } })
  assert.equal(r.status, 200, r.text)
  const sites = [{ id: 'main', name: 'Homes Co', url: 'https://homes.test' }, { id: 'second', name: 'Second Homes', url: 'https://second.test' }]
  assert.equal((await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites } })).status, 200)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'seo.images': true } } })).status, 200)
  const token = (label: string, permissions: string[]) => app.admin.createToken({ projectId: pid, label, permissions: permissions as never }).secret
  reader = token('reader', ['content:read']); editor = token('editor', ['content:read', 'content:create', 'content:update', 'content:publish']); admin = token('admin', ['admin'])
  await act([
    ...live('p1', 'person', { name: 'Secret Person' }),
    ...live('villa', 'home', { title: 'Villa', price: 420000, margin: 77, agent: { _type: 'reference', _ref: 'p1', _weak: true } }),
    ...live('castle', 'home', { title: 'Castle', price: 9999999, onRequest: true }),
    ...live('n1', 'note', { title: 'A note' }),
  ])
})

test('a template is checked, saved one at a time, and only by an admin', async () => {
  for (const token of [reader, editor]) assert.equal((await put('price', { layout: price }, token)).status, 403)
  assert.equal((await call('PUT', cards('templates/price'), { body: { layout: price }, token: null })).status, 401)
  assert.equal((await call('DELETE', cards('templates/price'), { token: editor })).status, 403)
  for (const bad of [{ layout: { middle: [{ block: 'photo' }] } }, { layout: { middle: [{ block: 'text', text: 'x'.repeat(200) }] } }, { layout: { middle: [{ block: 'text', text: '{{field.margin}}' }] } }, { layout: { middle: [{ block: 'text', text: { a: 1 } }] } }, { layout: { image: { place: 'right', src: 'https://evil.test/a.png' }, middle: [] } }, {}]) {
    const r = await put('price', bad)
    assert.deepEqual([r.status, code(r)], [422, 'seo_invalid_template'], JSON.stringify(bad))
  }
  assert.equal(code(await put('standard', { layout: price })), 'seo_invalid_template', 'a built-in keeps its name')
  assert.equal((await put('price', { title: 'Price', layout: price, dryRun: true })).json.created, true)
  assert.equal((await overview()).templates.some((t: any) => t.name === 'price'), false, 'a dry run saves nothing')
  const made = await put('price', { title: 'Price', layout: price, revision: null })
  assert.deepEqual([made.status, made.json.created, made.json.pages], [200, true, 0], made.text)
  const row = (await overview()).templates.find((t: any) => t.name === 'price')
  assert.deepEqual([row.source, row.title, row.revision, row.layout], ['studio', 'Price', made.json.template.revision, price])
  assert.equal(code(await put('price', { layout: price, revision: null })), 'seo_template_exists')
})

test('a Field block draws the field with its unit; private and hidden fields and private documents never', async () => {
  const drawn = await values('villa', '&template=price')
  assert.equal(drawn.plan.values['field.price'], '420,000 €')
  assert.equal((await values('castle', '&template=price')).plan.values['field.price'], '', 'price on request: the field is hidden on this document')
  const offered = (await overview()).types.find((t: any) => t.type === 'home').fields.map((x: any) => x.name)
  assert.ok(offered.includes('price') && !offered.includes('margin'), String(offered))
  // Written by hand, by an agent, or into the options directly: a private field is not drawn, whoever looks.
  const sly = layout({ block: 'field', field: 'margin' }, { block: 'field', field: 'agent' })
  const r = await values('villa', `&layout=${encodeURIComponent(JSON.stringify(sly))}`)
  assert.deepEqual([r.plan.values['field.margin'], r.plan.values['field.agent']], ['', ''])
  assert.ok(!JSON.stringify(r).includes('Secret Person') && !JSON.stringify(r.plan.values).includes('77'))
  assert.ok(r.notes.some((n: any) => n.code === 'field_not_shown'), JSON.stringify(r.notes))
  const saved = await put('sly', { layout: sly, dryRun: true })
  assert.ok(saved.json.warnings.some((w: any) => /margin/.test(w.message)), saved.text)
})

test('a template used by a type: the card changes, other cards keep their address, a rename redraws nothing', async () => {
  const [villa, note] = [await address('villa'), await address('n1')]
  const set = await call('PUT', cards('settings'), { body: { project: { typeTemplates: [{ type: 'home', template: 'price' }] }, base: { project: {} } } })
  assert.equal(set.status, 200, set.text)
  assert.notEqual(await address('villa'), villa)
  assert.equal(await address('n1'), note)
  const now = await address('villa')
  const before = (await overview()).templates.find((t: any) => t.name === 'price')
  assert.deepEqual([before.usedBy.count, before.usedBy.types[0].title], [2, 'Homes'])
  const renamed = await put('price', { title: 'Price tag', revision: before.revision })
  assert.deepEqual([renamed.status, renamed.json.pages], [200, 0], renamed.text)
  assert.equal(await address('villa'), now)
  const changed = await put('price', { layout: layout({ block: 'field', field: 'price' }), dryRun: true })
  assert.equal(changed.json.pages, 2, 'says how many live pages change')
  const stale = await put('price', { title: 'Mine', revision: before.revision })
  assert.deepEqual([stale.status, code(stale), stale.json.error.details.template.title], [409, 'seo_template_changed', 'Price tag'])
})

test('a field the type lost: the card is drawn without it and the page says so', async () => {
  await deploy(['price'])
  const o = await overview()
  assert.ok(o.issues.some((i: any) => i.path === 'cardTemplates.price' && /price/.test(i.message) && /Homes/.test(i.message)), JSON.stringify(o.issues))
  assert.equal((await call('GET', (await address('villa')).replace('http://cms.test', ''), { token: null })).headers.get('content-type'), 'image/jpeg')
  await deploy()
  assert.deepEqual((await overview()).issues, [])
})

test('deleting a template in use sends its rows back to the default; a name nobody defines is said', async () => {
  const dry = await call('DELETE', cards('templates/price?dryRun=1'))
  assert.deepEqual([dry.json.dryRun, dry.json.pages, dry.json.usedBy.types.length], [true, 2, 1], dry.text)
  assert.equal((await call('DELETE', cards('templates/price?revision=nope'))).status, 409)
  assert.equal((await call('DELETE', cards('templates/price'))).status, 200)
  const o = await overview()
  assert.deepEqual(o.issues, [])
  assert.equal(o.types.find((t: any) => t.type === 'home').template.name, 'standard')
  assert.equal(code(await call('DELETE', cards('templates/price'))), 'seo_unknown_template')
})

test('one save: only the changed settings are written, a colleague’s are kept, a real conflict is refused by name', async () => {
  app.plugins.configure(pid, 'seo', { options: { sites: [{ site: 'main', extraRobots: 'Disallow: /x' }] } })
  const base = (await overview()).settings
  for (const token of [reader, editor]) assert.equal((await call('PUT', cards('settings'), { body: { project: { accent: '#111111' } }, token })).status, 403)
  const mine = await call('PUT', cards('settings'), { body: { project: { accent: '#aa0000' }, sites: { main: { accent: '#00aa00' } }, base } })
  assert.equal(mine.status, 200, mine.text)
  assert.deepEqual([mine.json.settings.project.accent, mine.json.settings.sites.main.accent], ['#aa0000', '#00aa00'])
  const main = (app.project(pid)!.settings.plugins as any)?.seo
  assert.ok(JSON.stringify(main ?? app.plugins.options(app.project(pid)!, 'seo')).includes('Disallow: /x'), 'the website keeps its other settings')
  // A colleague with the page from before: another key is fine, the same key is refused and named.
  assert.equal((await call('PUT', cards('settings'), { body: { project: { cardSiteName: 'Homes' }, base } })).status, 200)
  const clash = await call('PUT', cards('settings'), { body: { project: { accent: '#0000aa' }, sites: { main: { accent: '#0000bb' } }, base } })
  assert.deepEqual([clash.status, code(clash), clash.json.error.details.changed], [409, 'seo_settings_changed', ['accent', 'sites.main.accent']])
  assert.equal((await overview()).settings.project.accent, '#aa0000')
  assert.equal((await call('PUT', cards('settings'), { body: { project: { nope: 1 }, base } })).status, 400)
  assert.equal((await call('PUT', cards('settings'), { body: { sites: { gone: { accent: '#fff' } }, base } })).status, 404)
  const back = await call('PUT', cards('settings'), { body: { project: { accent: null, cardSiteName: null }, sites: { main: { accent: null } }, base: (await overview()).settings } })
  assert.deepEqual([back.json.settings.project.accent, back.json.settings.sites.main], [undefined, {}])
})

test('the preview draws with unsaved settings as a save would, and stores nothing', async () => {
  const before = (await overview()).settings
  const seen = async (settings: unknown, q = '') => (await call('GET', cards(`preview?id=villa&json=1${q}&settings=${encodeURIComponent(JSON.stringify(settings))}`), { token: reader })).json
  const saved = await values('villa')
  const tried = await seen({ project: { cardSiteName: 'All homes', accent: '#aa0000', typeTemplates: [{ type: 'home', template: 'split' }] }, sites: { second: { accent: '#00aa00' } } })
  assert.deepEqual([tried.plan.values['site.name'], tried.plan.theme.accent, tried.plan.template.name], ['All homes', '#aa0000', 'split'])
  assert.equal((await seen({ project: { accent: '#aa0000' }, sites: { second: { accent: '#00aa00' } } }, '&site=second')).plan.theme.accent, '#00aa00', 'a website’s own value wins there')
  assert.equal((await seen({ project: { accent: null, cardSiteName: null } })).plan.theme.accent, '#2b3fd8', 'nothing set is the default again')
  assert.equal(saved.plan.image, (await call('GET', cards('preview?id=villa&json=1&picture=none'))).json.plan.image, 'without a picture of its own nothing changes')
  assert.deepEqual((await overview()).settings, before)
  const bad = (settings: string) => call('GET', cards(`preview?id=villa&settings=${encodeURIComponent(settings)}`))
  for (const x of ['{', '[]', '{"project":{"robots":1}}', '{"project":{"accent":"url(http://x)"}}', '{"sites":{"nobody":{}}}', `{"project":{"cardSiteName":"${'x'.repeat(25_000)}"}}`]) assert.ok([400, 404].includes((await bad(x)).status), x.slice(0, 40))
})

test('a project that gets its first websites keeps the look it had, and a website can have its own', async () => {
  const first = pid
  const r = await call('POST', '/v1/projects', { body: { name: 'One day more sites' } })
  pid = r.json.project?.id ?? r.json.id
  try {
    await deploy()
    assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'seo.images': true } } })).status, 200)
    await act(live('villa', 'home', { title: 'Villa', price: 1 }))
    const save = (body: unknown) => call('PUT', cards('settings'), { body })
    assert.equal((await save({ project: { accent: '#123456', cardSiteName: 'Before' } })).status, 200)
    assert.equal(code(await save({ sites: { main: { accent: '#654321' } } })), 'seo_unknown_site')
    const look = async (q = '') => { const { plan } = await values('villa', q); return [plan.theme.accent, plan.values['site.name']] }
    assert.deepEqual(await look(), ['#123456', 'Before'])
    assert.equal((await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Main', url: 'https://main.test' }, { id: 'second', name: 'Second', url: 'https://second-site.test' }] } })).status, 200)
    assert.deepEqual([await look('&site=main'), await look('&site=second')], [['#123456', 'Before'], ['#123456', 'Before']])
    assert.equal((await save({ sites: { second: { accent: '#654321', cardSiteName: 'Second only' } } })).status, 200)
    assert.deepEqual([await look('&site=main'), await look('&site=second')], [['#123456', 'Before'], ['#654321', 'Second only']])
  } finally { pid = first }
})

test('redraw: a page, a type and a website get an address they never had; the wide ones say how many pages change', async () => {
  const seen = new Set<string>()
  const fresh = async (id: string) => { const u = await address(id); assert.ok(!seen.has(u), `${id} is back at ${u}`); seen.add(u); return u }
  await fresh('villa'); await fresh('castle')
  const note = await address('n1')
  assert.equal((await redraw({ ids: ['villa'] }, reader)).status, 403)
  const one = await redraw({ ids: ['villa'] }, editor)
  assert.deepEqual([one.status, one.json.pages, one.json.rendered[0].url], [200, 1, await fresh('villa')], one.text)
  assert.ok(seen.has(await address('castle')), 'only this page')
  const etag = (await call('GET', `/plugins/seo/${pid}/meta?id=castle`, { token: null })).headers.get('etag')!
  const dry = await redraw({ type: 'home', dryRun: true }, editor)
  assert.deepEqual([dry.json.dryRun, dry.json.pages], [true, 2])
  assert.ok(seen.has(await address('castle')), 'a dry run changes nothing')
  assert.equal((await redraw({ type: 'home' }, editor)).json.pages, 2)
  await fresh('villa'); await fresh('castle')
  assert.equal((await call('GET', `/plugins/seo/${pid}/meta?id=castle`, { token: null, headers: { 'if-none-match': etag } })).status, 200, 'websites hear of it')
  assert.equal(await address('n1'), note)
  assert.equal((await redraw({ site: 'main', dryRun: true }, editor)).json.pages, 3)
  assert.equal((await redraw({ site: 'main' }, editor)).status, 200)
  await fresh('villa'); await fresh('castle'); assert.notEqual(await address('n1'), note)
  await redraw({ ids: ['villa'] }, editor); await fresh('villa')
  assert.deepEqual([code(await redraw({}, editor)), code(await redraw({ type: 'home', site: 'main' }, editor)), code(await redraw({ type: 'person' }, editor)), code(await redraw({ type: 'gone' }, editor)), code(await redraw({ site: 'gone' }, editor))],
    ['bad_request', 'bad_request', 'seo_no_card', 'seo_unknown_type', 'seo_unknown_site'])
  // A person or token who may publish some types only cannot redraw the others.
  const notes = app.admin.createToken({ projectId: pid, label: 'notes', permissions: ['content:read', 'content:publish'], types: { read: ['*'], write: ['note'] } } as never).secret
  assert.equal((await redraw({ type: 'home' }, notes)).status, 403)
  assert.equal((await redraw({ site: 'main' }, notes)).status, 403)
})

test('lists and app pages: no card unless switched on; the texts are the page’s own; an address names a known page only', async () => {
  const meta = async (path: string) => (await call('GET', `/plugins/seo/${pid}/meta?path=${path}`, { token: null })).json
  assert.deepEqual((await meta('/homes')).openGraph.images, [])
  assert.equal((await call('GET', `/plugins/seo/${pid}/card-page/production/archive.jpg?name=home`, { token: null })).status, 404)
  const pages = (await overview()).pages
  assert.deepEqual(pages.map((p: any) => [p.page, p.path, p.covered]).sort(), [['app:/search', '/search', false], ['archive:home', '/homes', false], ['start', '/', false]], 'a pattern with a parameter is no single page')
  assert.equal((await call('PUT', cards('settings'), { body: { project: { cardPages: [{ page: 'app:/shop/{category}' }] }, base: {} } })).status, 422)
  assert.equal((await call('PUT', cards('settings'), { body: { project: { cardPages: [{ page: 'archive:home', template: 'minimal' }, { page: 'app:/search' }] }, base: {} } })).status, 200)
  const og = (await meta('/homes')).openGraph.images[0]
  assert.match(og.url, /\/card-page\/production\/archive\.jpg\?v=\w+&name=home&site=main&lang=en$/)
  const card = await call('GET', og.url.replace('http://cms.test', ''), { token: null })
  assert.deepEqual([card.status, card.headers.get('content-type'), card.headers.get('cache-control')], [200, 'image/jpeg', 'public, max-age=31536000, immutable'])
  const tried = (await call('GET', cards('preview?page=archive:home&json=1'))).json.plan
  assert.deepEqual([tried.template.name, tried.values.title], ['minimal', (await meta('/homes')).openGraph.title])
  assert.match((await meta('/search')).openGraph.images[0].url, /app\.jpg\?v=\w+&name=%2Fsearch/)
  for (const q of ['archive.jpg?name=note', 'archive.jpg?name=person', 'app.jpg?name=/nope', 'start.jpg', 'other.jpg']) assert.equal((await call('GET', `/plugins/seo/${pid}/card-page/production/${q}`, { token: null })).status, 404, q)
  const again = await redraw({ page: 'archive:home', site: 'main' }, editor)
  assert.equal(again.status, 200, again.text)
  assert.equal((await meta('/homes')).openGraph.images[0].url, again.json.rendered[0].url)
  assert.notEqual(again.json.rendered[0].url, og.url)
  await call('PUT', cards('settings'), { body: { project: { cardPages: [{ page: 'app:/old' }] }, base: (await overview()).settings } })
  assert.ok((await overview()).issues.some((i: any) => i.path === 'cardPages.app:/old'))
  await call('PUT', cards('settings'), { body: { project: { cardPages: null }, base: (await overview()).settings } })
})

test('the settings file carries the templates; a hand-written one that is not valid is refused', async () => {
  await put('price', { title: 'Price', layout: price })
  await call('PUT', cards('settings'), { body: { project: { typeTemplates: [{ type: 'home', template: 'price' }] }, base: {} } })
  const file = (await call('GET', `/v1/projects/${pid}/settings-file`)).json
  assert.ok(JSON.stringify(file).includes('"cardTemplates"'))
  const bad = JSON.parse(JSON.stringify(file).replace('"block":"field"', '"block":"photo"'))
  assert.notEqual((await call('PUT', `/v1/projects/${pid}/settings-file?dryRun=true`, { body: bad })).status, 200)
  await call('DELETE', cards('templates/price'))
  const back = await call('PUT', `/v1/projects/${pid}/settings-file`, { body: file })
  assert.equal(back.status, 200, back.text)
  assert.equal((await overview()).types.find((t: any) => t.type === 'home').template.name, 'price')
})

test('MCP: seo_card_template needs an admin and, without a dry run, a person; seo_card_preview draws an unsaved layout', async () => {
  const mcp = async (token: string, name: string, args: unknown) => (await call('POST', `/mcp?project=${pid}`, { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json
  const denied = await mcp(editor, 'seo_card_template', { name: 'agent', layout: price })
  assert.ok(denied.error || denied.result.isError, JSON.stringify(denied))
  const dry = (await mcp(admin, 'seo_card_template', { name: 'agent', title: 'Agent', layout: price, dryRun: true })).result
  assert.deepEqual([dry.isError, dry.structuredContent.created, dry.structuredContent.pages], [false, true, 0], JSON.stringify(dry))
  const held = (await mcp(admin, 'seo_card_template', { name: 'agent', title: 'Agent', layout: price })).result
  assert.equal((await overview()).templates.some((t: any) => t.name === 'agent'), false, `waits for a person: ${JSON.stringify(held).slice(0, 300)}`)
  const seen = (await mcp(reader, 'seo_card_preview', { id: 'villa', layout: price })).result
  assert.equal(seen.content[1].type, 'image')
  assert.equal(seen.structuredContent.plan.values['field.price'], '420,000 €')
  assert.ok((await mcp(reader, 'seo_card_preview', { id: 'villa', layout: { middle: [{ block: 'photo' }] } })).result.isError)
})

test('redraw keeps to a limit on changes: pages inside it, never a type, a website, a page without a document or everything', async () => {
  await act(live('barn', 'home', { title: 'Barn', price: 1 }))
  const limited = (label: string, writeScope: { filter: string | null; fields: string[] | null; locales?: string[] }) => app.admin.createToken({ projectId: pid, label, permissions: ['content:read', 'content:write', 'content:publish'], writeScope: { locales: null, ...writeScope } }).secret
  const barns = limited('barns', { filter: 'title == "Barn"', fields: null })
  const before = await address('villa')
  for (const dryRun of [true, false]) {
    for (const body of [{ ids: ['villa'] }, { ids: ['barn', 'villa'] }, { type: 'home' }, { site: 'main' }, { all: true }, { page: 'archive:home', site: 'main' }]) {
      const r = await redraw({ ...body, dryRun }, barns)
      assert.deepEqual([r.status, code(r)], [403, 'seo_document_out_of_scope'], `${JSON.stringify(body)}: ${r.text}`)
    }
  }
  const viaMcp = (await call('POST', `/mcp?project=${pid}`, { token: barns, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'seo_card_regenerate', arguments: { ids: ['villa'] } } } })).json
  assert.equal(viaMcp.result.structuredContent.error.code, 'seo_document_out_of_scope', JSON.stringify(viaMcp))
  assert.equal(await address('villa'), before, 'the address of a page outside the limit stays')
  const own = await redraw({ ids: ['barn'] }, barns)
  assert.deepEqual([own.status, own.json?.pages], [200, 1], own.text)
  // A draft that left the limit counts as outside, like for a write.
  await act([{ actionType: 'sanity.action.document.edit', draftId: 'drafts.barn', publishedId: 'barn', patch: { set: { title: 'Not a barn' } } }])
  assert.equal(code(await redraw({ ids: ['barn'] }, barns)), 'seo_document_out_of_scope')
  // A limit on fields alone covers every document; no limit is as before.
  assert.equal((await redraw({ type: 'home', dryRun: true }, limited('texts', { filter: null, fields: ['title'] }))).status, 200)
  // Who may change nothing at all redraws nothing.
  for (const w of [{ filter: null, fields: [] }, { filter: null, fields: null, locales: [] }]) for (const body of [{ ids: ['villa'] }, { all: true }]) assert.equal(code(await redraw({ ...body, dryRun: true }, limited('nothing', w))), 'seo_document_out_of_scope')
  assert.equal((await redraw({ all: true, dryRun: true }, editor)).status, 200)
})
