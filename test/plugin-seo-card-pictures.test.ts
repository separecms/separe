// What a share card looks like (plugins/seo/cards/render.js and its neighbours): picture tests of the built-in
// templates, the crop and the hotspot, scripts and emoji, text direction, long words, colours that can be read, the
// logo for its ground, a title instead of an id, and what the preview says about all of it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { defineOgTemplate, h } from '../sdk/og.js'
import { distance, shareCardCases } from './share-card-cases.ts'

const { BUILTIN_TEMPLATES } = await import('../plugins/seo/cards/templates.js' as string)
const { brandSlot, onAccent, templateVersion } = await import('../plugins/seo/cards/config.js' as string)
const { contrast, isColour, parseColour, readableOn } = await import('../plugins/seo/cards/colour.js' as string)
const { drawable, isRightToLeft, textOf } = await import('../plugins/seo/cards/text.js' as string)
const { drawnBy, fontsFor } = await import('../plugins/seo/cards/typefaces.js' as string)
const { frameOf, imageDataUrl } = await import('../plugins/seo/cards/pictures.js' as string)
const { SATORI_VERSION, renderCard, wordsOf } = await import('../plugins/seo/cards/render.js' as string)
const { templateWarnings } = await import('../plugins/seo/cards/check.js' as string)
const { byteCache } = await import('../plugins/seo/cards/memory.js' as string)

const SIZE = { width: 1200, height: 630 }
const THEME = { background: '#ffffff', text: '#111827', muted: '#4b5563', accent: '#2b3fd8', fallbackBackground: '#e5e7eb', headingFont: 'Inter', bodyFont: 'Inter' }
const themed = (theme: Record<string, string>) => ({ ...Object.fromEntries(Object.entries(theme).map(([k, v]) => [`theme.${k}`, v])), 'theme.onAccent': onAccent(theme) })
const draw = async (def: any, values: Record<string, string>, size = SIZE) => (await renderCard({ template: { name: def.name, def }, values: { ...themed(THEME), ...values }, size, format: 'png' })).bytes as Buffer

test('the renderer has one version everywhere: package.json, the Dockerfile, the install commands', () => {
  const read = (f: string) => readFileSync(join(import.meta.dirname, '..', f), 'utf8')
  assert.equal(JSON.parse(read('plugins/seo/package.json')).dependencies.satori, SATORI_VERSION)
  assert.match(read('Dockerfile'), new RegExp(`^ARG SATORI_VERSION=${SATORI_VERSION.replaceAll('.', '\\.')}$`, 'm'))
  for (const f of ['plugins/seo/README.md', 'plugins/seo/studio/cards/shared.js', 'plugins/seo/skills/seo/references/share-images.md', 'docs/guides/share-images.md', 'docs/reference/share-images.md', 'docs/self-hosting/deployment.md']) {
    const named = read(f).match(/npm install satori\S*?(?=[\s'`])/g) ?? []
    assert.ok(named.length && named.every((x) => x === `npm install satori@${SATORI_VERSION}`), `${f}: ${named}`)
  }
})

// ---------------------------------------------------------------- the built-in templates

// The tolerance: a channel may differ by 1.5 of 255 on average, and one pixel in 200 clearly (more than 48 of 255). The
// reference files are drawn on macOS at half the size: 0.3 to 0.8 and 0 % away from the same cards there, 0.3 to 1.0 and
// less than 0.1 % on Linux. A title two pixels lower is 1 % of the pixels. After a change that is meant:
//   node plugins/seo/scripts/build-references.mjs
const TOLERANCE = { mean: 1.5, off: 0.005 }

test('pictures: every built-in template looks like its reference', async () => {
  for (const c of await shareCardCases()) {
    const card = await renderCard({ template: { name: c.template, def: c.def ?? BUILTIN_TEMPLATES[c.template] }, values: { ...c.values, 'theme.onAccent': onAccent(c.theme) }, size: SIZE, format: 'jpeg' })
    const d = await distance(card.bytes, readFileSync(join(import.meta.dirname, 'fixtures/share-cards', `${c.name}.jpg`)))
    assert.ok(d.mean <= TOLERANCE.mean && d.off <= TOLERANCE.off, `${c.name}: ${JSON.stringify(d)}`)
    const meta = await sharp(card.bytes).metadata()
    assert.deepEqual([meta.format, meta.width, meta.height], ['jpeg', 1200, 630])
  }
})

test('pictures: the comparison sees a title that moved by two pixels', async () => {
  const c = (await shareCardCases()).find((x) => x.name === 'minimal-photo')!
  const def = JSON.parse(JSON.stringify(BUILTIN_TEMPLATES.minimal).replace('"marginTop":14', '"marginTop":16'))
  const d = await distance(await draw(def, c.values), readFileSync(join(import.meta.dirname, 'fixtures/share-cards/minimal-photo.jpg')))
  assert.ok(d.off > TOLERANCE.off, JSON.stringify(d))
})

// ---------------------------------------------------------------- crop and hotspot

/** A picture of four colours: red | green over blue | yellow. */
const quarters = async (width = 800, height = 400, orientation = 0) => {
  const px = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) px.set(y < height / 2 ? (x < width / 2 ? [220, 0, 0] : [0, 160, 0]) : (x < width / 2 ? [0, 0, 220] : [230, 220, 0]), (y * width + x) * 3)
  const img = sharp(px, { raw: { width, height, channels: 3 } })
  return orientation ? img.withMetadata({ orientation }).jpeg({ quality: 95 }).toBuffer() : img.png().toBuffer()
}
const bytesOf = (url: string) => Buffer.from(url.split(',')[1]!, 'base64')
const NAMES: [string, number[]][] = [['red', [220, 0, 0]], ['green', [0, 160, 0]], ['blue', [0, 0, 220]], ['yellow', [230, 220, 0]]]
async function colourAt(image: Buffer, x: number, y: number) {
  const { data, info } = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const i = (Math.floor(y * (info.height - 1)) * info.width + Math.floor(x * (info.width - 1))) * info.channels
  return NAMES.map(([n, c]) => [n, Math.hypot(...c.map((v, k) => v - data[i + k]!))] as const).sort((a, b) => a[1] - b[1])[0]![0]
}

test('a picture is cut to its box around the hotspot, inside the crop', async () => {
  const file = await quarters()
  const cut = async (box: any, value: any) => bytesOf(await imageDataUrl(file, { box, frame: frameOf(value, null) }))
  const square = { width: 200, height: 200 }
  const centre = await cut(square, null)
  assert.deepEqual([(await sharp(centre).metadata()).width, (await sharp(centre).metadata()).height], [200, 200])
  assert.deepEqual([await colourAt(centre, 0.1, 0.1), await colourAt(centre, 0.9, 0.9)], ['red', 'yellow']) // around the middle
  const right = await cut(square, { hotspot: { x: 0.9, y: 0.5, width: 0.1, height: 0.1 } })
  assert.deepEqual([await colourAt(right, 0.1, 0.1), await colourAt(right, 0.9, 0.9)], ['green', 'yellow'])
  const corner = await cut({ width: 300, height: 100 }, { crop: { left: 0.5, right: 0, top: 0, bottom: 0.5 } })
  assert.deepEqual([await colourAt(corner, 0.05, 0.05), await colourAt(corner, 0.95, 0.95)], ['green', 'green'])
  // Without a box (a template that shows the whole picture) only the crop counts.
  const whole = bytesOf(await imageDataUrl(file, { frame: frameOf({ crop: { left: 0, right: 0.5, top: 0.5, bottom: 0 } }, null) }))
  assert.deepEqual([(await sharp(whole).metadata()).width, await colourAt(whole, 0.05, 0.05), await colourAt(whole, 0.95, 0.95)], [400, 'blue', 'blue'])
  // A phone photo lies on its side in the file (EXIF): the crop is about the upright picture.
  const turned = await quarters(400, 800, 6) // shown 800 × 400: blue | red over yellow | green
  const upright = bytesOf(await imageDataUrl(turned, { box: square, frame: frameOf({ hotspot: { x: 0.1, y: 0.5, width: 0.1, height: 0.1 } }, null) }))
  assert.deepEqual([await colourAt(upright, 0.1, 0.1), await colourAt(upright, 0.1, 0.9)], ['blue', 'yellow'])
})

test('frameOf: the field first, else the file; nonsense is no frame', () => {
  const file = { crop: { left: 0.2, right: 0, top: 0, bottom: 0 }, hotspot: { x: 0.8, y: 0.5, width: 1, height: 1 } }
  assert.equal(frameOf(null, file).crop.left, 0.2)
  assert.equal(frameOf({ hotspot: { x: 0.1, y: 0.1 } }, file).crop.left, 0) // a field that sets one of them uses neither of the file's
  assert.equal(frameOf(null, null), null)
  assert.equal(frameOf({ crop: { left: 0.6, right: 0.6, top: 0, bottom: 0 } }, null), null)
  assert.equal(frameOf({ crop: { left: 'x' }, hotspot: { x: Infinity } }, null), null)
})

test('memory: the picture cache is bounded by size, least recently used first', () => {
  const c = byteCache(10)
  c.set('a', 'xxxx'); c.set('b', 'xxxx'); c.get('a'); c.set('c', 'xxxx')
  assert.deepEqual([c.get('a'), c.get('b'), c.get('c')], ['xxxx', undefined, 'xxxx'])
  c.set('huge', 'x'.repeat(11))
  assert.deepEqual([c.get('huge'), c.state()], [undefined, { items: 2, bytes: 8 }])
})

// ---------------------------------------------------------------- words

const leftOut = (s: string) => drawable(s, drawnBy(fontsFor(['Inter'], [], s)))

test('emoji are taken out whole, and the gap is closed', () => {
  assert.deepEqual(leftOut('Launch day 🚀 is here 🎉 for 👩‍💻'), { text: 'Launch day is here for', emoji: ['🚀', '🎉', '👩‍💻'], missing: [] })
  assert.deepEqual(leftOut('Family 👨‍👩‍👧‍👦, flags 🇸🇰 and 1️⃣ keys 👍🏽!').text, 'Family, flags and keys!')
  assert.deepEqual(leftOut('🎉🎉'), { text: '', emoji: ['🎉'], missing: [] })
  assert.deepEqual(leftOut('Copy ©️ and ™'), { text: 'Copy © and ™', emoji: [], missing: [] })
  assert.equal(leftOut('100 % : ok').text, '100 % : ok') // untouched when nothing is left out
  assert.equal(leftOut('zero\u200Bwidth and soft\u00ADhyphen').text, 'zerowidth and softhyphen')
  assert.equal([...textOf('🚀'.repeat(400))].length, 300) // cut between characters, never inside one
})

test('scripts: Greek, Cyrillic, Vietnamese, Hebrew and Thai ship with the plugin; what no font has is left out and named', () => {
  for (const s of ['Οδηγός για τη δημοσίευση', 'Ἀρχὴ ἥμισυ παντός', 'Как опубликовать страницу', 'Ґанок і їжак', 'Hướng dẫn xuất bản nội dung', 'איך לפרסם את העמוד', 'วิธีเผยแพร่หน้าแรก', 'Žltý kôň, ľadový medveď']) {
    for (const font of ['Inter', 'Source Serif 4', 'Funnel Display']) {
      const text = s.normalize('NFC')
      assert.deepEqual(drawable(text, drawnBy(fontsFor([font], [], text))), { text, emoji: [], missing: [] }, `${s} in ${font}`)
    }
  }
  assert.equal(leftOut('发布 2026').text, '') // a number alone is not the title
  assert.equal(leftOut('🚀 2026').text, '2026')
  assert.deepEqual(leftOut('Mixed 发布 title'), { text: 'Mixed title', emoji: [], missing: ['发', '布'] })
  assert.equal(leftOut('最初のページ').text, '')
  assert.equal(fontsFor(['Inter'], [], 'Latin only').length, 4) // a Latin card loads what it needs
})

const box = (props: Record<string, unknown> = {}) => defineOgTemplate({ name: 'one', root: h('div', { style: { display: 'flex', width: 600, height: 200, backgroundColor: '#ffffff' } }, h('div', { style: { display: 'block', width: '100%', fontSize: 40, color: '#000000', ...props } }, '{{title}}')) })
/** The columns of a card that have ink: `[first, last]` as a share of its width. */
async function ink(card: Buffer) {
  const { data, info } = await sharp(card).greyscale().raw().toBuffer({ resolveWithObject: true })
  let first = info.width, last = 0
  for (let i = 0; i < data.length; i += info.channels) if (data[i]! < 128) { const x = (i / info.channels) % info.width; first = Math.min(first, x); last = Math.max(last, x) }
  return [first / info.width, last / info.width] as const
}
const SMALL = { width: 600, height: 200 }

test('a long word breaks instead of running off the card; right-to-left text starts at the right', async () => {
  const [, end] = await ink(await draw(box(), { title: 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft' }, SMALL))
  assert.ok(end < 0.995, String(end))
  const latin = await ink(await draw(box(), { title: 'Hello' }, SMALL)), hebrew = await ink(await draw(box(), { title: 'שלום 2026' }, SMALL))
  assert.ok(latin[0] < 0.02 && latin[1] < 0.4, JSON.stringify(latin))
  assert.ok(hebrew[0] > 0.5 && hebrew[1] > 0.97, JSON.stringify(hebrew))
  const left = await ink(await draw(box({ textAlign: 'left' }), { title: 'שלום 2026' }, SMALL))
  assert.ok(left[0] < 0.02, JSON.stringify(left)) // what a template says stays
  assert.deepEqual(['2026: שלום', 'Hello שלום', 'كيف', '123'].map(isRightToLeft), [true, false, true, false])
})

test('no box is drawn for a character without a glyph: the card is the one without it', async () => {
  const [a, b] = await Promise.all([draw(box(), { title: 'Launch 🚀 发 day' }, SMALL), draw(box(), { title: 'Launch day' }, SMALL)])
  assert.ok(a.equals(b))
  // Nothing left of the title: the site's name, else the type's.
  const values = { title: '🎉', 'site.name': 'Coffee Co 🎉', 'type.title': 'Post', ...themed(THEME) }
  assert.equal(wordsOf(values).values.title, 'Coffee Co')
  assert.equal(wordsOf({ ...values, 'site.name': '' }).values.title, 'Post')
})

// ---------------------------------------------------------------- colours and the logo

test('colours: every notation is read, and the text on a ground can be read', () => {
  assert.deepEqual(['#2b3fd8', '#2b3fd880', 'rgb(43 63 216 / 50%)', 'rgba(43, 63, 216, 0.5)', 'hsl(233 69% 51%)'].map((c) => parseColour(c)!.map((v: number) => Math.round(v / 4))), Array(5).fill([11, 16, 54]))
  assert.deepEqual([parseColour('RebeccaPurple'), parseColour('#fff'), parseColour('notacolour')], [[102, 51, 153], [255, 255, 255], null])
  assert.deepEqual([isColour('transparent'), isColour('notacolour')], [true, false])
  assert.equal(Math.round(contrast('#000', 'white')), 21)
  assert.equal(readableOn('#2b3fd8', ['#ffffff', '#111827']), '#ffffff')
  assert.equal(onAccent({ ...THEME, accent: '#ffd400' }), '#111827') // white on yellow cannot be read
  assert.equal(onAccent({ ...THEME, accent: '#ffd400', text: '#fffbe6' }), '#111827') // neither can the theme's text
  for (const accent of ['#ffd400', '#2b3fd8', '#ffffff', '#000000', 'hsl(120 60% 50%)', 'tomato']) assert.ok(contrast(accent, onAccent({ ...THEME, accent })) >= 3, accent)
})

test('the logo for dark backgrounds is chosen by what is behind the logo', () => {
  const brand = { logo: { url: 'l' }, logoDark: { url: 'd' }, mark: { url: 'm' } }
  const slot = (def: any, theme = {}, image = true) => brandSlot(brand, { ...THEME, ...theme }, { def }, image)
  assert.deepEqual([slot(BUILTIN_TEMPLATES.standard), slot(BUILTIN_TEMPLATES.split), slot(BUILTIN_TEMPLATES.split, { accent: 'gold' }), slot(BUILTIN_TEMPLATES.banner)], ['logo', 'logoDark', 'logo', 'logo'])
  assert.equal(slot(BUILTIN_TEMPLATES.standard, { background: 'hsl(230 40% 10%)' }), 'logoDark')
  const own = (style: any) => ({ root: h('div', { style }, h('div', { $if: 'image', style: { backgroundColor: '#ffffff' } }, h('img', { src: '{{logo}}' })), h('img', { $unless: 'image', src: '{{logo}}' })) })
  assert.deepEqual([slot(own({ backgroundColor: '#0b0b14' })), slot(own({ backgroundColor: '#0b0b14' }), {}, false)], ['logo', 'logoDark'])
  assert.equal(brandSlot(null, THEME, null), '')
})

// ---------------------------------------------------------------- what a template cannot do

test('template warnings: unknown properties, fonts and colours are named with their path; the card is still drawn', async () => {
  const warn = async (style: any) => { const def = defineOgTemplate({ name: 'w', root: h('div', { style: { display: 'flex', width: 1200, height: 630, ...style } }, '{{title}}') }); return { def, list: await templateWarnings({ project: { id: 'p' } }, { name: 'w', type: 'post', def, version: templateVersion(def) }) } }
  assert.deepEqual((await warn({ fontFamily: '{{theme.headingFont}}', color: '{{theme.text}}', zIndex: 2 })).list, [])
  const { def, list } = await warn({ scrollBehavior: 'smooth', fontFamily: 'Papyrus, sans-serif', color: 'notacolour', width: '12zz' })
  assert.deepEqual(list.map((w: any) => w.path), ['scrollBehavior', 'fontFamily', 'color', ''].map((k) => `post.options.og.template${k && `.root.props.style.${k}`}`))
  assert.match(list[3].message, /12zz.*width/)
  assert.ok(list.every((w: any) => w.message && w.hint))
  assert.ok((await draw(def, { title: 'Still a card' })).length > 1000)
  const broken = await warn({ backgroundImage: 'element(#a)' })
  assert.match(broken.list.at(-1)!.message, /could not be rendered/)
})

// ---------------------------------------------------------------- the whole way: documents, addresses and the preview

delete process.env.SEPARE_CONFIG
const dir = mkdtempSync(join(tmpdir(), 'separe-card-pictures-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-pictures'
await app.plugins.loadFromEnv()
const http = createHttpApp(app)
test.after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let cookie = '', csrf = '', pid = '', reader = '', noRead = '', wide = ''
async function call(method: string, path: string, opts: { body?: unknown; token?: string | null; raw?: BodyInit; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (opts.token !== null) Object.assign(headers, { cookie, 'x-csrf-token': csrf })
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]!
  const bytes = Buffer.from(await res.arrayBuffer())
  let json: any = null
  try { json = JSON.parse(bytes.toString()) } catch { /* a picture */ }
  return { status: res.status, json, bytes, headers: res.headers }
}
const act = async (actions: unknown[]) => { const r = await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions } }); assert.equal(r.status, 200, r.bytes.toString()) }
const create = (id: string, type: string, attributes: Record<string, unknown>) => ({ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, slug: { current: id }, ...attributes } })
const publish = (id: string) => ({ actionType: 'sanity.action.document.publish', publishedId: id })
const img = (ref: string, extra = {}) => ({ _type: 'image', asset: { _type: 'reference', _ref: ref }, ...extra })
const info = async (id: string) => (await call('GET', `/plugins/seo/${pid}/cards/info?id=${id}`, { token: null })).json
const preview = (id: string, q = '', token: string | null = reader) => call('GET', `/plugins/seo/${pid}/cards/preview?id=${id}${q}`, { token })

test('setup', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-pictures', email: 'o@test.dev', password: 'password1234', projectName: 'Pictures' } })
  csrf = s.json.csrfToken; pid = s.json.project.id
  const fields = [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }]
  const own = defineOgTemplate({ name: 'own', root: h('div', { style: { display: 'flex', width: 1200, height: 630, scrollBehavior: 'smooth' } }, '{{title}}') })
  const types = [{ name: 'post', type: 'document', title: 'Article', featuredImage: true, fields }, { name: 'note', type: 'document', fields, options: { og: { template: JSON.parse(JSON.stringify(own)), theme: { accent: 'kobalt' } } } }, { name: 'lead', type: 'document', visibility: 'private', fields }]
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types } } })).status, 200)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }], defaultLanguage: 'en', permalinks: { post: { pattern: '/blog/{slug}' } } } } })).status, 200)
  assert.equal((await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Coffee Co', url: 'https://coffee.test' }] } })).status, 200)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'seo.images': true } } })).status, 200)
  reader = app.admin.createToken({ projectId: pid, label: 'reader', permissions: ['content:read'] }).secret
  noRead = app.admin.createToken({ projectId: pid, label: 'forms', permissions: ['content:create'] }).secret
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?filename=q.png`, { raw: new Uint8Array(await quarters(1600, 400)) as unknown as BodyInit, headers: { 'content-type': 'image/png' } })
  wide = up.json.document._id
  await act([
    create('plain', 'post', { title: 'Plain', featuredImage: img(wide) }), publish('plain'),
    create('hot', 'post', { title: 'Plain', featuredImage: img(wide, { hotspot: { _type: 'sanity.imageHotspot', x: 0.95, y: 0.5, width: 0.1, height: 0.1 } }) }), publish('hot'),
    create('untitled', 'post', {}), publish('untitled'),
    create('party', 'post', { title: 'Launch 🚀 发布 day' }), publish('party'),
    create('l1', 'lead', { title: 'A person 🎉' }),
  ])
})

test('the hotspot of a document decides what the card shows, and a new one is a new address', async () => {
  const [plain, hot] = [await info('plain'), await info('hot')]
  assert.notEqual(plain.v, hot.v)
  const card = async (i: any) => { const r = await call('GET', i.url.replace('http://cms.test', ''), { token: null }); assert.equal(r.status, 200); return r.bytes }
  // Standard shows the picture on the right 520 px.
  assert.deepEqual([await colourAt(await card(plain), 0.6, 0.1), await colourAt(await card(hot), 0.6, 0.1)], ['red', 'green'])
  // The file's own hotspot (the media library) counts for documents that set none.
  assert.equal((await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ patch: { id: wide, set: { hotspot: { _type: 'sanity.imageHotspot', x: 0.05, y: 0.5, width: 0.1, height: 0.1 } } } }] } })).status, 200)
  assert.notEqual((await info('plain')).v, plain.v)
  assert.equal((await info('hot')).v, hot.v)
})

test('a document without a title shows the name of the website, never its id', async () => {
  const i = await info('untitled')
  assert.equal(i.alt, 'Coffee Co')
  const p = (await preview('untitled', '&json=1')).json
  assert.equal(p.plan.values.title, 'Coffee Co')
  assert.equal(p.plan.photo, null)
  assert.match(JSON.stringify((await preview('plain', '&json=1')).json.plan.photo), /image-/, 'the original photo of the card')
  assert.deepEqual(p.notes.map((n: any) => [n.path, n.code]), [['title', 'no_title']])
})

test('the preview says what the card leaves out, only to those who may read the document', async () => {
  const p = (await preview('party', '&json=1')).json
  assert.deepEqual(p.notes.map((n: any) => [n.path, n.code, n.characters]), [['title', 'emoji_left_out', ['🚀']], ['title', 'characters_left_out', ['发', '布']]])
  assert.match(p.notes[1].hint, /Noto Sans SC/)
  const mcp = await call('POST', `/mcp?toolsets=core,seo`, { token: reader, headers: { accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'seo_card_preview', arguments: { id: 'party' } } } })
  assert.match(mcp.bytes.toString(), /emoji_left_out/)
  assert.equal((await preview('party', '&json=1', null)).status, 401)
  assert.equal((await preview('party', '&json=1', noRead)).status, 403)
  assert.equal((await preview('l1', '&json=1', null)).status, 401)
  assert.equal((await call('GET', `/plugins/seo/${pid}/cards/preview?id=l1&json=1`)).json.error.code, 'seo_private_type')
})

test('the overview lists what a code template and the theme get wrong', async () => {
  const { issues } = (await call('GET', `/plugins/seo/${pid}/cards/templates`, { token: reader })).json
  assert.ok(issues.some((i: any) => i.path === 'note.options.og.template.root.props.style.scrollBehavior'), JSON.stringify(issues))
  assert.ok(issues.some((i: any) => i.path === 'note.options.og.theme.accent' && /black/.test(i.message)))
})
