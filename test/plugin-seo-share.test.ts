// What a network gets for a page (plugins/seo/server/share.js, cards/stamp.js): the metadata's ETag follows everything
// that changes a card's address, cards carry the cache tags of their document, a private dataset names no picture, the
// Studio's previews read the same answer as the website, and a template nobody defines is reported.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { CdnPurger } from '../src/cache/purge.ts'

const plugin = (file: string) => import(new URL(`../plugins/seo/${file}`, import.meta.url).href)
const { sharePictures } = await plugin('server/picture.js')
const { resolvePage } = await plugin('studio/lib/meta.js')

delete process.env.SEPARE_CONFIG
const dir = mkdtempSync(join(tmpdir(), 'separe-plugin-share-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-share'
await app.plugins.loadFromEnv()
const http = createHttpApp(app)
test.after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let cookie = '', csrf = '', pid = '', reader = '', noRead = '', imageId = ''
async function call(method: string, path: string, opts: { body?: unknown; token?: string | null; raw?: BodyInit; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (opts.token !== null) Object.assign(headers, { cookie, 'x-csrf-token': csrf })
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any = null
  try { json = JSON.parse(text) } catch { /* a picture */ }
  return { status: res.status, json, text, headers: res.headers }
}
const act = async (actions: unknown[], dataset = 'production') => { const r = await call('POST', `/p/${pid}/v1/data/actions/${dataset}`, { body: { actions } }); assert.equal(r.status, 200, r.text) }
const create = (id: string, type: string, attributes: Record<string, unknown>) => ({ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } })
const publish = (id: string) => ({ actionType: 'sanity.action.document.publish', publishedId: id })
const img = (ref: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: ref } })
const configure = (options: Record<string, unknown>) => app.plugins.configure(pid, 'seo', { options })
const part = async (name: string, on: boolean) => assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { [`seo.${name}`]: on } } })).status, 200)
const share = async (q: string, token?: string | null) => call('GET', `/plugins/seo/${pid}/share?${q}`, { token })
const upload = async (dataset = 'production', color = '#7a4a2a') => {
  const png = await sharp({ create: { width: 800, height: 500, channels: 3, background: color } }).png().toBuffer()
  const r = await call('POST', `/p/${pid}/v1/assets/images/${dataset}?filename=a.png`, { raw: new Uint8Array(png) as unknown as BodyInit, headers: { 'content-type': 'image/png' } })
  assert.equal(r.status, 201, r.text)
  return r.json.document._id as string
}

const field = (name: string, type: string) => ({ name, type })
const types = (seo: boolean) => [
  { name: 'post', type: 'document', featuredImage: true, fields: [field('title', 'string'), field('slug', 'slug'), ...(seo ? [field('seo', 'seo')] : [])] },
  { name: 'plain', type: 'document', fields: [field('title', 'string'), field('slug', 'slug'), ...(seo ? [field('seo', 'seo')] : [])], options: { og: false } },
  { name: 'lead', type: 'document', visibility: 'private', fields: [field('title', 'string'), field('slug', 'slug')] },
]
const deploy = async (seo = true) => { const r = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: types(seo) }, force: true } }); assert.equal(r.status, 200, r.text) }

test('setup', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-share', email: 'o@test.dev', password: 'password1234', projectName: 'Share' } })
  csrf = s.json.csrfToken; pid = s.json.project.id
  await deploy()
  assert.equal((await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }], defaultLanguage: 'en', permalinks: { post: { pattern: '/blog/{slug}' }, plain: { pattern: '/{slug}' } } } } })).status, 200)
  assert.equal((await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Coffee Co', url: 'https://coffee.test' }] } })).status, 200)
  await part('images', true)
  reader = app.admin.createToken({ projectId: pid, label: 'reader', permissions: ['content:read'] }).secret
  noRead = app.admin.createToken({ projectId: pid, label: 'forms', permissions: ['content:create'] }).secret
  imageId = await upload()
  await act([
    create('brew', 'post', { title: 'Brewing', slug: { current: 'brew' }, featuredImage: img(imageId) }), publish('brew'),
    create('own', 'post', { title: 'Own picture', slug: { current: 'own' }, seo: { ogImage: img(imageId) } }), publish('own'),
    create('about', 'plain', { title: 'About', slug: { current: 'about' } }), publish('about'),
    create('l1', 'lead', { title: 'A person', slug: { current: 'l1' } }), publish('l1'),
  ])
})

test('the ETag of /meta follows the Brand and the installed fonts: an old one never answers 304 with an old card', async () => {
  const get = (etag?: string) => call('GET', `/plugins/seo/${pid}/meta?id=brew`, { token: null, headers: etag ? { 'if-none-match': etag } : {} })
  const first = await get()
  const etag = first.headers.get('etag')!
  assert.equal((await get(etag)).status, 304, 'nothing changed')
  const svg = { raw: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 50"><rect width="200" height="50" fill="#f00"/></svg>') as unknown as BodyInit, headers: { 'content-type': 'image/svg+xml' } }
  assert.equal((await call('PUT', `/v1/projects/${pid}/brand/logo`, svg)).status, 200)
  const branded = await get(etag)
  assert.equal(branded.status, 200, 'a new Brand logo is a new card')
  assert.notEqual(branded.json.openGraph.images[0].url, first.json.openGraph.images[0].url)
  const etag2 = branded.headers.get('etag')!
  assert.equal((await get(etag2)).status, 304)
  // An installed font (its files are part of the card): the store of the plugin, as seo_card_font writes it.
  app.plugins.data.set(pid, 'seo', 'googleFonts', { Lora: { family: 'Lora', files: { production: [] } } })
  assert.equal((await get(etag2)).status, 200, 'a font installed again is a new card')
  app.plugins.data.delete(pid, 'seo', 'googleFonts')
  // With Share images off no card is named, and the Brand is no part of the answer.
  await part('images', false)
  const off = (await get()).headers.get('etag')!
  assert.equal((await call('DELETE', `/v1/projects/${pid}/brand/logo`)).status, 200)
  assert.equal((await get(off)).status, 304)
  await part('images', true)
})

test('a card and its info carry the tags of its document and type, the ones a publish, an unpublish and a delete purge', async () => {
  const info = await call('GET', `/plugins/seo/${pid}/cards/info?id=brew`, { token: null })
  const card = await call('GET', info.json.url.replace('http://cms.test', ''), { token: null })
  const purged = CdnPurger.tagsFor({ scope: 'tags' } as never, pid, 'production', [{ _id: 'brew', _type: 'post' }])
  for (const r of [info, card]) {
    const tags = r.headers.get('cache-tag')!.split(',')
    for (const t of purged.filter((x) => /:(doc|type):/.test(x))) assert.ok(tags.includes(t), `${t} in ${tags}`)
    assert.ok(tags.includes(`separe:${pid}:seo-cards`))
  }
})

test('the Studio shows the picture /meta gives: the card, the own picture, an image, nothing', async () => {
  const meta = async (id: string) => (await call('GET', `/plugins/seo/${pid}/meta?id=${id}`, { token: null })).json
  const s = (await share('id=brew')).json
  assert.equal(s.image.from, 'card')
  assert.equal(s.image.url, (await meta('brew')).openGraph.images[0].url, 'a document without unpublished changes: the live address')
  assert.equal(s.x.url, s.image.url)
  assert.match(s.image.preview, /\/cards\/preview\?id=brew&/)
  assert.equal((await call('GET', s.image.preview)).headers.get('content-type'), 'image/jpeg')
  const own = (await share('id=own')).json
  assert.deepEqual([own.image.from, own.image.url], ['own', (await meta('own')).openGraph.images[0].url])
  assert.equal(own.image.preview, own.image.url)
  assert.equal((await share('id=about')).json.image, null)
  // A draft shows what the network gets once it is published; the live page keeps its picture.
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'brew', patch: { set: { title: 'Brewing, revised' } } }])
  const draft = (await share('id=brew')).json
  assert.notEqual(draft.image.url, s.image.url)
  assert.equal(draft.title, 'Brewing, revised')
  assert.equal((await share('id=brew&perspective=published')).json.image.url, s.image.url)
  await act([publish('brew')])
  assert.equal((await meta('brew')).openGraph.images[0].url, draft.image.url, 'published: the address the draft showed')
  // A document that was never published has a picture to preview too.
  await act([create('fresh', 'post', { title: 'Fresh', slug: { current: 'fresh' } })])
  assert.equal((await share('id=fresh')).json.image.from, 'card')
  assert.equal((await call('GET', `/plugins/seo/${pid}/meta?id=fresh`, { token: null })).status, 404)
})

test('a photo goes to networks as 1200 × 630, cut by its crop and focal point; structured data names the photo itself', () => {
  const ctx = (mode?: string) => ({ project: { settings: { media: mode ? { transforms: { mode } } : {} } } })
  const photo = { url: 'https://cms.test/images/p/production/abc-3000x2000.jpg', width: 3000, height: 2000, alt: 'Harbour' }
  const cut = sharePictures(ctx())
  const at = (value: object, image: object = photo, asset: object = {}) => cut({ asset: { _ref: 'x' }, ...value }, image, asset)
  assert.deepEqual(at({}), { url: `${photo.url}?rect=0,213,3000,1575&w=1200&h=630&fit=crop&fm=jpg&q=85`, width: 1200, height: 630, type: 'image/jpeg', alt: 'Harbour' })
  // The focal point of the field, else the one of the file in the media library.
  const top = { hotspot: { x: 0.5, y: 0.1, width: 0.2, height: 0.2 } }
  assert.match(at(top).url, /rect=0,0,3000,1575&/)
  assert.equal(at({}, photo, top).url, at(top).url)
  assert.match(at({ crop: { left: 0.5, top: 0, right: 0, bottom: 0 } }).url, /rect=1500,\d+,1500,788&/)
  // A small photo keeps its pixels; one that fits, an SVG and a signed address stay as they are.
  assert.deepEqual([at({}, { url: 'https://cms.test/images/p/production/s-600x600.webp', width: 600, height: 600 })].map((i) => [i.width, i.height]), [[600, 315]])
  for (const same of [{ url: 'https://cms.test/images/p/production/f-1200x630.png', width: 1200, height: 630 }, { url: 'https://cms.test/images/p/production/v-3000x2000.svg', width: 3000, height: 2000 },
    { ...photo, url: `${photo.url}?exp=1&sig=2` }]) assert.equal(at({}, same), same)
  // Visitors of a "presets only" project may not ask for a size.
  assert.equal(sharePictures(ctx('presets'))({ asset: { _ref: 'x' } }, photo, {}), photo)
  const m = resolvePage({ kind: 'document', doc: { _id: 'a', _type: 'post', title: 'A', mainImage: { _type: 'image', asset: { _ref: 'image-abc-3000x2000-jpg' } }, seo: { jsonLd: [{ _key: 'j', _type: 'seoJsonLd', preset: 'Product' }] } }, type: 'post',
    url: 'https://coffee.test/a', assets: { 'image-abc-3000x2000-jpg': photo }, sharePicture: cut })
  assert.deepEqual([m.openGraph.images[0].width, m.twitter.images[0]], [1200, m.openGraph.images[0].url])
  assert.deepEqual(m.jsonLd.find((n: any) => n['@type'] === 'Product').image, [photo.url])
})

test('the address of an own picture answers a JPEG of the size the metadata names', async () => {
  const og = (await call('GET', `/plugins/seo/${pid}/meta?id=own`, { token: null })).json.openGraph.images[0]
  const res = await call('GET', og.url.replace('http://cms.test', ''), { token: null })
  assert.equal(res.status, 200)
  assert.ok(Math.abs(og.width / og.height - 1200 / 630) < 0.1, `${og.width} × ${og.height}`)
  assert.equal(res.headers.get('content-type'), 'image/jpeg')
})

test('with the search part off the card is the only picture', async () => {
  await deploy(false) // the part's field types go with it
  await part('search', false)
  assert.deepEqual([(await share('id=brew')).json.image.from, (await share('id=about')).json.image], ['card', null])
  assert.equal((await share('id=own')).json.image.from, 'card')
  assert.equal((await share('id=missing')).status, 404)
  assert.equal((await share('id=l1')).status, 422, 'private types have no picture')
  await part('search', true)
  await deploy()
})

test('denied: no session, no content:read, a private type, a missing document', async () => {
  assert.equal((await share('id=brew', null)).status, 401)
  assert.equal((await share('id=brew', noRead)).status, 403)
  assert.equal((await share('id=brew', reader)).status, 200)
  assert.equal((await share('id=l1', reader)).status, 404)
  assert.equal((await share('id=l1')).status, 404)
  assert.equal((await share('id=missing')).status, 404)
  assert.equal((await share('')).status, 400)
})

test('a private dataset names no picture, neither a card nor an own one, and says why', async () => {
  assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'inside', visibility: 'private' } })).status, 201)
  const picture = await upload('inside', '#2a4a7a')
  await act([
    create('brew', 'post', { title: 'Brewing', slug: { current: 'brew' }, featuredImage: img(picture) }), publish('brew'),
    create('own', 'post', { title: 'Own', slug: { current: 'own' }, seo: { ogImage: img(picture) } }), publish('own'),
  ], 'inside')
  for (const id of ['brew', 'own']) {
    const m = (await call('GET', `/plugins/seo/${pid}/meta?id=${id}&dataset=inside`, { token: reader })).json
    assert.deepEqual([m.openGraph.images, m.twitter.images, m.noPicture.reason], [[], [], 'private_dataset'])
    const s = (await share(`id=${id}&dataset=inside`)).json
    assert.deepEqual([s.image, s.x, s.noPicture.reason], [null, null, 'private_dataset'])
    assert.match(s.noPicture.message, /inside is private/)
  }
  const info = (await call('GET', `/plugins/seo/${pid}/cards/info?id=brew&dataset=inside`, { token: reader })).json
  assert.deepEqual([info.covered, info.reason, info.url], [false, 'private_dataset', undefined])
  // The preview for the team is drawn, and the analysis asks for no share picture.
  assert.equal((await call('GET', `/plugins/seo/${pid}/cards/preview?id=brew&dataset=inside`)).headers.get('content-type'), 'image/jpeg')
  const a = (await call('GET', `/plugins/seo/${pid}/analyze?id=brew&dataset=inside`)).json
  assert.ok(!a.checks.some((c: any) => c.id === 'social-image'))
  assert.ok(!a.suggestions.some((o: any) => /ogImage$/.test(o.path)))
  assert.equal((await call('GET', `/plugins/seo/${pid}/meta?id=brew&dataset=inside`, { token: null })).status, 401)
  assert.equal((await call('GET', `/plugins/seo/${pid}/meta?id=brew`, { token: null })).json.noPicture, undefined)
})

test('a template nobody defines is reported wherever the type shows, and the card is still drawn', async () => {
  // An option saved while the template existed: the schema that brought it is gone.
  const store = app.project(pid).settings.plugins!.seo as any
  app.admin.updateProject(pid, { settings: { plugins: { ...app.project(pid).settings.plugins, seo: { ...store, options: { ...store.options, typeTemplates: [{ type: 'post', template: 'gone' }] } } } } } as never)
  const s = (await share('id=brew')).json
  assert.deepEqual([s.problem.code, s.problem.template, s.image.from], ['unknown_template', 'gone', 'card'])
  assert.match(s.problem.hint, /standard/)
  assert.equal((await call('GET', `/plugins/seo/${pid}/cards/info?id=brew`, { token: null })).json.problem.template, 'gone')
  const o = (await call('GET', `/plugins/seo/${pid}/cards/templates`)).json
  assert.equal(o.types.find((t: any) => t.type === 'post').problem.template, 'gone')
  assert.ok(o.issues.some((i: any) => /Unknown template "gone"/.test(i.message)))
  configure({ typeTemplates: null })
  assert.equal((await share('id=brew')).json.problem, undefined)
})
