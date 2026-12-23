// TES-830: the brand of organizations and projects (src/branding/brand.ts, docs/guides/branding.md): image checks and
// storage (SVG through the sanitizer, raster as WebP, PNG copies and favicons), the routes with their denials, the
// display name on the settings PATCH, the fallback from a project to its organization, the views and lists that
// carry it, emails, imports, and the agent boundary (the brand is Studio only; agents read it with get_settings).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { prepareIncomingSettings } from '../src/dataops/core.ts'
import { activityEvents } from './activity-helpers.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const oid = app.admin.project(pid)!.organizationId
const P = `/v1/projects/${pid}`
const O = `/v1/organizations/${oid}`

const png = async (w: number, hgt: number, color = '#2b3fd8') => new Uint8Array(await sharp({ create: { width: w, height: hgt, channels: 4, background: color } }).png().toBuffer())
const svg = (w: number, hgt: number, extra = '') => new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${hgt}"><rect width="${w}" height="${hgt}" fill="#2b3fd8"/>${extra}</svg>`)
const put = (path: string, bytes: Uint8Array, o: { cookie?: string; csrf?: string; token?: string } = {}) => call('PUT', path, { raw: bytes as BodyInit, headers: { 'content-type': 'application/octet-stream' }, ...o })
const fileOf = (url: string) => url.replace(/^https?:\/\/[^/]+/, '')

test('a project logo (SVG): sanitized and stored, served public and immutable with its PNG copy', async () => {
  const r = await put(`${P}/brand/logo`, svg(200, 40, '<script>alert(1)</script>'))
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.changed, true)
  assert.equal(r.json.image.format, 'svg')
  const logo = r.json.brand.logo
  assert.match(logo.url, /\/v1\/brand\/[A-Za-z0-9_-]{24}\.svg$/)
  const served = await call('GET', fileOf(logo.url), { anonymous: true })
  assert.equal(served.status, 200)
  assert.equal(served.headers.get('content-type'), 'image/svg+xml')
  assert.match(served.headers.get('cache-control') ?? '', /immutable/)
  assert.ok(!served.text.includes('<script'), 'the sanitizer removed the script')
  const pngRes = await h.http.request(`http://cms.test${fileOf(logo.png)}`)
  assert.equal(pngRes.headers.get('content-type'), 'image/png')
  const meta = await sharp(new Uint8Array(await pngRes.arrayBuffer())).metadata()
  assert.equal(meta.height, 96)
  assert.equal(meta.width, 480)
  // The project view and the stored settings name the file.
  const view = (await call('GET', P)).json
  assert.equal(view.brand.logo.url, logo.url)
  assert.equal(view.brand.effective.from.logo, 'project')
  assert.match(view.project.settings.brand.logo, /\.svg$/)
})

test('a raster mark: stored as WebP without metadata, with 32 px and 180 px favicons', async () => {
  const r = await put(`${P}/brand/mark`, await png(128, 128))
  assert.equal(r.status, 200, r.text)
  const mark = r.json.brand.mark
  assert.match(mark.url, /\.webp$/)
  const webp = await h.http.request(`http://cms.test${fileOf(mark.url)}`)
  assert.equal(webp.headers.get('content-type'), 'image/webp')
  const m = await sharp(new Uint8Array(await webp.arrayBuffer())).metadata()
  assert.equal(m.format, 'webp')
  assert.equal(m.exif, undefined)
  for (const [u, n] of [[mark.icon32, 32], [mark.icon180, 180]] as const) {
    const res = await h.http.request(`http://cms.test${fileOf(u)}`)
    const meta = await sharp(new Uint8Array(await res.arrayBuffer())).metadata()
    assert.deepEqual([meta.format, meta.width, meta.height], ['png', n, n])
  }
})

test('image checks: square mark, sizes, 1 MB, the accepted formats; a dry run stores nothing', async () => {
  const notSquare = await put(`${P}/brand/mark`, await png(128, 100))
  assert.equal(notSquare.status, 400)
  assert.equal(notSquare.json.error.code, 'invalid_brand_image')
  assert.equal(notSquare.json.error.details.rule, 'square')
  assert.ok(notSquare.json.error.hint)
  assert.equal((await put(`${P}/brand/mark`, await png(48, 48))).json.error.details.rule, 'min_size')
  assert.equal((await put(`${P}/brand/mark`, svg(100, 120))).json.error.details.rule, 'square')
  assert.equal((await put(`${P}/brand/logo`, await png(200, 20))).json.error.details.rule, 'min_height')
  assert.equal((await put(`${P}/brand/logo`, await png(5000, 100))).json.error.details.rule, 'max_size')
  const big = new Uint8Array(1024 * 1024 + 1)
  assert.equal((await put(`${P}/brand/logo`, big)).status, 413)
  const gif = new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 3, background: '#000' } }).gif().toBuffer())
  const unsupported = await put(`${P}/brand/logo`, gif)
  assert.equal(unsupported.status, 415)
  assert.equal(unsupported.json.error.code, 'unsupported_media_type')
  assert.equal((await put(`${P}/brand/logo`, new TextEncoder().encode('not an image'))).status, 415)
  assert.equal((await put(`${P}/brand/banner`, svg(10, 10))).status, 404)
  const before = (await call('GET', P)).json.brand.logoDark
  const dry = await call('PUT', `${P}/brand/logoDark?dryRun=1`, { raw: svg(300, 60), headers: { 'content-type': 'image/svg+xml' } })
  assert.equal(dry.status, 200)
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual([dry.json.image.width, dry.json.image.height], [300, 60])
  assert.equal((await call('GET', P)).json.brand.logoDark, before)
})

test('the display name goes through the settings PATCH; images cannot change there', async () => {
  const r = await call('PATCH', P, { body: { settings: { brand: { name: 'Acme Web' } } } })
  assert.equal(r.status, 200, r.text)
  const view = (await call('GET', P)).json
  assert.equal(view.brand.name, 'Acme Web')
  assert.ok(view.brand.logo, 'the images stay')
  const tooLong = await call('PATCH', P, { body: { settings: { brand: { name: 'x'.repeat(25) } } } })
  assert.equal(tooLong.status, 400)
  const image = await call('PATCH', P, { body: { settings: { brand: { logo: 'AAAAAAAAAAAAAAAAAAAAAAAA.svg' } } } })
  assert.equal(image.status, 400)
  assert.match(image.json.error.hint, /brand\/<logo \| logoDark \| mark>/)
  // Repeating the stored file names (a form that sends what it read) is fine.
  const same = await call('PATCH', P, { body: { settings: { brand: { ...view.project.settings.brand, name: 'Acme' } } } })
  assert.equal(same.status, 200, same.text)
  assert.equal((await call('GET', P)).json.brand.name, 'Acme')
})

test('denials: an editor and a read token cannot change the project brand; organization members and developers cannot change the organization\'s', async () => {
  const editor = await h.member('editor@brand.test', 'editor')
  const s = { cookie: editor.cookie, csrf: editor.csrf }
  assert.equal((await put(`${P}/brand/logo`, svg(100, 40), s)).status, 403)
  assert.equal((await call('DELETE', `${P}/brand/logo`, s)).status, 403)
  const token = await h.token(['content:read'])
  assert.equal((await put(`${P}/brand/mark`, await png(64, 64), { token })).status, 403)
  // The editor is a member of the organization through the project: no organization brand for them.
  const o = await put(`${O}/brand/logo`, svg(100, 40), s)
  assert.ok([403, 404].includes(o.status), `${o.status}`)
  assert.ok([403, 404].includes((await call('DELETE', `${O}/brand/logo`, s)).status))
  // Anonymous: no change, but the files themselves are public.
  assert.equal((await put(`${P}/brand/logo`, svg(100, 40), { cookie: '', csrf: '' })).status, 401)
  assert.equal((await call('GET', '/v1/brand/not-a-file', { anonymous: true })).status, 404)
})

test('the organization brand: administrators set it; projects without their own fall back to it', async () => {
  const r = await put(`${O}/brand/mark`, svg(64, 64))
  assert.equal(r.status, 200, r.text)
  assert.equal((await call('PATCH', O, { body: { settings: { brand: { name: 'Org' } } } })).status, 200)
  const org = (await call('GET', O)).json.organization
  assert.equal(org.brand.name, 'Org')
  assert.ok(org.brand.mark)
  // A second project of the organization has no brand: the organization's shows.
  const p2 = (await call('POST', '/v1/projects', { body: { name: 'Second', organizationId: oid } })).json.project.id as string
  const v2 = (await call('GET', `/v1/projects/${p2}`)).json.brand
  assert.equal(v2.mark, null)
  assert.equal(v2.effective.mark.url, org.brand.mark.url)
  assert.equal(v2.effective.from.mark, 'organization')
  assert.equal(v2.effective.name, 'Org')
  // The first project keeps its own.
  const v1 = (await call('GET', P)).json.brand
  assert.equal(v1.effective.from.mark, 'project')
  // Lists carry the effective brand: /v1/auth/me, /v1/projects, /v1/organizations.
  const me = (await call('GET', '/v1/auth/me')).json
  assert.equal(me.projects.find((x: { id: string }) => x.id === p2).brand.mark.url, org.brand.mark.url)
  assert.equal(me.organizations.find((x: { id: string }) => x.id === oid).brand.name, 'Org')
  assert.ok((await call('GET', '/v1/projects')).json.projects.find((x: { id: string }) => x.id === pid).brand.logo)
  assert.equal((await call('GET', '/v1/organizations')).json.organizations.find((x: { id: string }) => x.id === oid).brand.name, 'Org')
  // The activity log names each change.
  assert.ok(activityEvents(app, { action: 'organization.brand_updated' }).some((e) => e.details?.slot === 'mark'))
  assert.ok(activityEvents(app, { projectId: pid, action: 'project.brand_updated' }).length >= 2)
})

test('emails sent for a project: the name and logo are the brand (the PNG copy), and values an older version stored win until they are removed', () => {
  const b = app.email.brand(pid)
  assert.equal(b.name, 'Acme')
  assert.match(b.logoUrl ?? '', /\/v1\/brand\/[A-Za-z0-9_-]+\.png$/)
  app.email.store.saveSettings(pid, { branding: { name: 'Stored name', logoUrl: 'https://cdn.example.com/l.png' } }, {}, null)
  assert.deepEqual([app.email.brand(pid).name, app.email.brand(pid).logoUrl], ['Stored name', 'https://cdn.example.com/l.png'])
  app.email.store.saveSettings(pid, {}, {}, null)
  assert.deepEqual(app.email.brand(pid), b)
})

test('DELETE clears a slot and removes its files; an import keeps the images and takes the name', async () => {
  const logo = (await call('GET', P)).json.brand.logo
  const r = await call('DELETE', `${P}/brand/logo`)
  assert.equal(r.status, 200)
  assert.equal(r.json.changed, true)
  assert.equal(r.json.brand.logo, null)
  assert.equal((await call('GET', fileOf(logo.url), { anonymous: true })).status, 404)
  assert.equal((await call('GET', fileOf(logo.png), { anonymous: true })).status, 404)
  assert.equal((await call('DELETE', `${P}/brand/logo`)).json.changed, false)
  const current = app.project(pid).settings
  const warnings: string[] = []
  const next = prepareIncomingSettings(current as never, { ...current, brand: { name: 'Imported', mark: 'BBBBBBBBBBBBBBBBBBBBBBBB.webp' } }, warnings)
  const brand = next.brand as { name?: string; mark?: string }
  assert.equal(brand.name, 'Imported')
  assert.equal(brand.mark, current.brand!.mark)
  assert.ok(warnings.some((w) => w.includes('settings.brand')))
})

test('agents: the brand is Studio only (update_settings section brand and the image routes refuse; set_brand_image is not a tool)', async () => {
  const token = await h.token(['admin'])
  let id = 0
  const rpc = async (method: string, params: Record<string, unknown>) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++id, method, params } })).json
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = await rpc('tools/call', { name, arguments: args })
    const text = r.result?.content?.[0]?.text
    let data: any
    try { data = JSON.parse(text) } catch { data = text }
    return { ok: !r.result?.isError && !r.error, data, raw: r }
  }
  const nameBefore = (await call('GET', P)).json.brand?.name ?? app.admin.project(pid)!.name
  const list = (await rpc('tools/list', {})).result.tools as { name: string }[]
  assert.ok(!list.some((x) => x.name === 'set_brand_image'), 'set_brand_image is not a tool')
  const gone = await tool('set_brand_image', { slot: 'logo', remove: true })
  assert.equal(gone.raw.error?.data?.code, 'unknown_tool', JSON.stringify(gone.raw))
  // update_settings section brand: studio_only with the Studio address; nothing changes.
  const named = await tool('update_settings', { section: 'brand', value: { name: 'Agent' } })
  assert.equal(named.ok, false)
  assert.equal(named.data.error.code, 'studio_only', JSON.stringify(named.data))
  assert.match(named.data.error.details.url, new RegExp(`/admin/p/${pid}/production/settings/general$`))
  assert.equal((await tool('update_settings', { section: 'brand', value: { logo: 'x' } })).ok, false)
  // The image routes refuse the token too; a person uploads in the Studio (the tests above).
  const up = await put(`${P}/brand/logo`, await png(320, 80), { token })
  assert.equal(up.status, 403, up.text)
  assert.equal(up.json.error.code, 'studio_only')
  assert.match(up.json.error.details.url, /\/settings\/general$/)
  assert.equal((await call('DELETE', `${P}/brand/logo`, { token })).json.error?.code, 'studio_only')
  // Reads stay open.
  const read = await tool('get_settings', { section: 'brand' })
  assert.ok(read.ok, JSON.stringify(read.data))
  assert.equal(read.data.name ?? null, nameBefore ?? null)
  assert.notEqual(read.data.name, 'Agent')
  // A read token gets neither.
  const reader = await h.token(['content:read'])
  const denied = (await call('POST', '/mcp?toolsets=all', { token: reader, body: { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: 'update_settings', arguments: { section: 'brand', value: { name: 'Reader' } } } } })).json
  assert.ok(denied.error || denied.result?.isError)
})
