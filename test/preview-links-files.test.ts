// TES-979: preview links that share files of the media library. What the link opens (its files, private ones included)
// and what it never opens (another file, another project, a file made private since, a deleted one, anything once it is
// revoked, expired or sharing is off); the ordinary addresses stay closed; view only; downloads, ranges and the ZIP;
// headers and caching; who may share private files; agents ask a person.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'

const trust = process.env.SEPARE_TRUSTED_PROXIES
process.env.SEPARE_TRUSTED_PROXIES = 'loopback'
const { securityHarness } = await import('./security-helpers.ts')
const { activityEvents } = await import('./activity-helpers.ts')
const { previewLinks, PREVIEW_LINK_LIMITS } = await import('../src/preview-links/service.ts')
const { ZIP_LIMITS } = await import('../src/preview-links/files.ts')

const h = await securityHarness()
const { app, call, pid } = h
after(() => { if (trust === undefined) delete process.env.SEPARE_TRUSTED_PROXIES; else process.env.SEPARE_TRUSTED_PROXIES = trust; h.cleanup() })

const V = `/v1/projects/${pid}`, L = `${V}/preview-links`, A = `/p/${pid}/v1/assets`
const as = (m: { cookie: string; csrf: string }) => ({ cookie: m.cookie, csrf: m.csrf })
let visitor = 0
const open = (url: string, headers: Record<string, string> = {}, method = 'GET') =>
  call(method, url.replace('http://cms.test', ''), { anonymous: true, headers: { 'x-forwarded-for': `198.51.${++visitor % 250}.${(visitor * 7) % 250}`, ...headers } })
/** The raw answer (bytes and headers) of a visitor's request. */
const bytes = async (url: string, headers: Record<string, string> = {}) => {
  const r = await h.http.request(url.startsWith('http') ? url : `http://cms.test${url}`, { headers: { host: 'cms.test', 'x-forwarded-for': `203.0.${++visitor % 250}.9`, ...headers } })
  return { status: r.status, headers: r.headers, body: Buffer.from(await r.arrayBuffer()) }
}
const png = (color: string, w = 40, hgt = 30) => sharp({ create: { width: w, height: hgt, channels: 3, background: color } }).png().toBuffer()
const pdf = (text: string) => Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R>>endobj\n% ${text}\ntrailer<</Root 1 0 R>>\n%%EOF`)
const upload = async (kind: 'images' | 'files', data: Buffer, name: string, q = '') => {
  const r = await call('POST', `${A}/${kind}/production?filename=${encodeURIComponent(name)}${q}`, { raw: new Uint8Array(data) })
  assert.equal(r.status, 201, r.text)
  return r.json.document as { _id: string; url: string; title?: string }
}
const share = async (body: Record<string, unknown>, opts: Record<string, unknown> = {}) => {
  const r = await call('POST', L, { ...opts, body })
  assert.equal(r.status, 201, r.text)
  return r.json as { link: any; url: string }
}
const get = async (id: string) => (await call('GET', `${L}/${id}`)).json.link
const visibility = async (id: string, to: string) => { const r = await call('POST', `${A}/production/bulk`, { body: { action: 'update', ids: [id], visibility: to } }); assert.equal(r.status, 200, r.text) }
const remove = async (id: string) => { const r = await call('DELETE', `${A}/production/${id}`); assert.equal(r.status, 200, r.text) }

let hero: Awaited<ReturnType<typeof upload>>, contract: typeof hero, notes: typeof hero, outside: typeof hero
const pdfBytes = pdf('the contract')
const heroBytes = await png('#0a0', 3000, 2000)

test('setup', async () => {
  hero = await upload('images', heroBytes, 'hero.png')
  contract = await upload('files', pdfBytes, 'Zmluva & návrh.pdf', '&visibility=private')
  notes = await upload('files', Buffer.from('plain words'), 'notes.txt')
  outside = await upload('images', await png('#a00'), 'not-shared-SECRET.png', '&visibility=private')
  const t = await call('PATCH', `${A}/production/${contract._id}`, { body: { title: 'INTERNAL-TITLE', tags: ['INTERNAL-TAG'] } })
  assert.equal(t.status, 200, t.text)
})

test('input: a fixed list of 1 to 100 files, one kind of target, only files that exist and are the caller\'s to read', async () => {
  const bad = async (body: Record<string, unknown>, status = 400, code = 'invalid_preview_link') => { const r = await call('POST', L, { body }); assert.deepEqual([r.status, r.json.error.code], [status, code], r.text); assert.ok(r.json.error.hint) }
  await bad({ files: [] })
  await bad({ files: 'image-x' })
  await bad({ files: [hero._id, 7] })
  await bad({ files: Array.from({ length: PREVIEW_LINK_LIMITS.files + 1 }, (_, i) => `image-${i}`) })
  await bad({ files: [hero._id], document: 'story' })
  await bad({ files: [hero._id], allowDownload: 'yes' })
  await bad({ files: ['image-0000000000000000000000000000000000000000-1x1-png'] }, 404, 'not_found')
  const privateUpload = await upload('files', pdf('a form upload'), 'form.pdf', '&private=1')
  await bad({ files: [privateUpload._id] }, 404, 'not_found') // a file outside the library
  const { link } = await share({ files: [hero._id, hero._id, notes._id] })
  assert.deepEqual([link.files.shared, link.files.ids], [2, [hero._id, notes._id]])
})

let main: { link: any; url: string }
test('the page: each file by name, type and size; nothing else of it, of other files or of the project', async () => {
  main = await share({ files: [hero._id, contract._id, notes._id], label: 'FOR-WHOM' })
  assert.deepEqual(main.link.target, { kind: 'files', id: hero._id, type: 'separe.imageAsset', title: 'hero.png and 2 more' })
  assert.deepEqual([main.link.files.shared, main.link.files.count, main.link.files.private, main.link.allowDownload, main.link.downloadCount], [3, 3, 1, true, 0])
  const r = await open(main.url)
  assert.equal(r.status, 200)
  for (const s of ['3 files', 'hero.png', 'Zmluva &amp; návrh.pdf', 'notes.txt', 'PNG · ', 'PDF · ', 'Download all']) assert.ok(r.text.includes(s), s)
  for (const s of ['INTERNAL-', 'FOR-WHOM', 'SECRET', hero._id, contract._id, hero._id.split('-')[1], pid, '<script', '/admin', '/images/', '/files/']) assert.ok(!r.text.includes(s), `the page leaks ${s}`)
  assert.equal(r.headers.get('cache-control'), 'no-store')
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer')
  assert.match(r.headers.get('x-robots-tag')!, /noindex/)
  assert.match(r.headers.get('content-security-policy')!, /default-src 'none'/)
  // One file on its own page, and none that is not in the link.
  const two = await open(`${main.url}/2`)
  assert.equal(two.status, 200)
  assert.match(two.text, /← All 3 files/)
  assert.match(two.text, /Previous/)
  for (const n of ['0', '4', '01', hero._id, outside._id, 'all.zip']) assert.equal((await open(`${main.url}/${encodeURIComponent(n)}`)).status, 404, n)
  assert.equal((await get(main.link.id)).openCount, 2, 'two pages opened')
})

test('the bytes: previews are made here, the original downloads under its name, a private file opens only through the link', async () => {
  const thumb = await bytes(`${main.url}/file/1?size=thumb`)
  assert.deepEqual([thumb.status, thumb.headers.get('content-type')], [200, 'image/webp'])
  assert.equal((await sharp(thumb.body).metadata()).width, 480)
  assert.equal(thumb.headers.get('cache-control'), 'private, no-cache')
  assert.equal((await bytes(`${main.url}/file/1?size=thumb`, { 'if-none-match': thumb.headers.get('etag')! })).status, 304)
  assert.equal((await sharp((await bytes(`${main.url}/file/1?w=3000&fm=png`)).body).metadata()).width, 1800, 'no size of the visitor\'s choice')
  const dl = await bytes(`${main.url}/file/2?dl=1`)
  assert.equal(dl.status, 200)
  assert.deepEqual(dl.body, pdfBytes)
  assert.match(dl.headers.get('content-disposition')!, /^attachment; filename="Zmluva _ n_vrh\.pdf"; filename\*=UTF-8''Zmluva%20%26%20n%C3%A1vrh\.pdf$/)
  for (const [k, v] of [['cache-control', 'private, no-store'], ['x-content-type-options', 'nosniff'], ['referrer-policy', 'no-referrer'], ['x-frame-options', 'DENY'], ['access-control-allow-origin', null], ['cache-tag', null]] as const) assert.equal(dl.headers.get(k), v, k)
  assert.match(dl.headers.get('x-robots-tag')!, /noindex/)
  // A PDF opens in the browser from the link's own page only, as on /files.
  assert.equal((await bytes(`${main.url}/file/2`, { 'sec-fetch-site': 'same-origin' })).headers.get('content-disposition'), 'inline')
  assert.match((await bytes(`${main.url}/file/2`)).headers.get('content-disposition')!, /^attachment/)
  // The private file through its ordinary address, and one that is not in the link.
  assert.notEqual((await bytes(contract.url.replace(/\?.*$/, ''))).status, 200)
  for (const n of ['0', '4', '-1', '1.5', outside._id, contract._id, '..%2F2']) assert.equal((await bytes(`${main.url}/file/${n}`)).status, 404, n)
})

test('downloads are counted: a file, an archive, not a view, a HEAD or the rest of a resumed download', async () => {
  const { link, url } = await share({ files: [hero._id, contract._id] })
  const count = async () => { await new Promise((r) => setTimeout(r, 30)); return (await get(link.id)).downloadCount }
  await bytes(`${url}/file/1?size=thumb`); await open(`${url}/file/1?dl=1`, {}, 'HEAD')
  assert.equal(await count(), 0)
  await bytes(`${url}/file/2?dl=1`)
  const part = await bytes(`${url}/file/2?dl=1`, { range: 'bytes=10-19' })
  assert.deepEqual([part.status, part.body.toString()], [206, pdfBytes.subarray(10, 20).toString()])
  assert.equal(await count(), 1)
  const zip = await bytes(`${url}/file/all.zip`)
  assert.deepEqual([zip.status, zip.headers.get('content-type'), zip.headers.get('cache-control')], [200, 'application/zip', 'private, no-store'])
  assert.equal(zip.body.readUInt32LE(0), 0x04034b50)
  assert.ok(zip.body.includes(pdfBytes) && zip.body.includes(heroBytes) && zip.body.includes(Buffer.from('Zmluva & návrh.pdf')))
  assert.equal(await count(), 2)
  // Archives at once: at most two of one link, and a finished one gives its place back.
  const at = async () => h.http.request(`${url}/file/all.zip`, { headers: { host: 'cms.test' } })
  const [a, b] = [await at(), await at()]
  const c = await at()
  assert.equal(c.status, 503); assert.ok(c.headers.get('retry-after'))
  await a.body!.cancel(); await b.arrayBuffer()
  await new Promise((r) => setTimeout(r, 30))
  assert.equal((await bytes(`${url}/file/all.zip`)).status, 200)
  assert.ok(ZIP_LIMITS.running >= ZIP_LIMITS.perLink)
})

test('view only: the page shows the files and offers no download; the original of an image is not handed out', async () => {
  const { link, url } = await share({ files: [hero._id, contract._id, notes._id], allowDownload: false })
  assert.equal(link.allowDownload, false)
  const page = await open(url)
  assert.ok(!page.text.includes('dl=1') && !page.text.includes('all.zip') && page.text.includes('View only.'))
  for (const p of ['1?dl=1', '2?dl=1', '3?dl=1', 'all.zip', '3']) assert.equal((await bytes(`${url}/file/${p}`)).status, 403, p)
  assert.equal((await bytes(`${url}/file/1`)).headers.get('content-type'), 'image/webp')
  const direct = await bytes(`${url}/file/2`)
  assert.deepEqual([direct.status, direct.headers.get('location')], [302, `${new URL(url).pathname}/2`])
  // Changing the choice applies to the link that is out.
  const on = await call('PATCH', `${L}/${link.id}`, { body: { allowDownload: true } })
  assert.equal(on.json.link.allowDownload, true, on.text)
  assert.equal((await bytes(`${url}/file/3?dl=1`)).body.toString(), 'plain words')
})

test('a file made private since leaves the page; one that was shared private stays; a deleted one leaves for good', async () => {
  const one = await upload('images', await png('#123'), 'later-private.png'), two = await upload('images', await png('#456'), 'two.png'), three = await upload('images', await png('#789'), 'three.png', '&visibility=private')
  const { link, url } = await share({ files: [one._id, two._id, three._id] })
  await visibility(one._id, 'private')
  const p = await open(url)
  assert.ok(!p.text.includes('later-private') && p.text.includes('2 files') && p.text.includes('three.png'))
  assert.equal((await bytes(`${url}/file/1?dl=1`)).status, 404)
  assert.equal((await bytes(`${url}/file/3?dl=1`)).status, 200, 'the numbers of the others stay')
  assert.deepEqual((await get(link.id)).files, { shared: 3, count: 2, private: 1, ids: [two._id, three._id] })
  await visibility(one._id, 'public')
  assert.equal((await bytes(`${url}/file/1?dl=1`)).status, 200)
  await remove(two._id)
  assert.equal((await bytes(`${url}/file/2?dl=1`)).status, 404)
  const again = await upload('images', await png('#456'), 'two.png')
  assert.equal(again._id, two._id, 'the same bytes have the same id')
  assert.equal((await bytes(`${url}/file/2?dl=1`)).status, 404, 'a new upload is not the file that was shared')
  await remove(one._id); await remove(three._id)
  assert.equal((await open(url)).status, 410)
  const ended = await get(link.id)
  assert.deepEqual([ended.status, ended.revokedReason], ['revoked', 'target_deleted'])
})

test('revoked, expired, sharing off, another project: page, previews, download and ZIP all stop at once', async () => {
  const paths = ['', '/1', '/file/1?size=thumb', '/file/2?dl=1', '/file/all.zip']
  const { link, url } = await share({ files: [hero._id, contract._id] })
  const etag = (await bytes(`${url}/file/1?size=thumb`)).headers.get('etag')!
  for (const p of paths) assert.equal((await bytes(url + p)).status, 200, `valid: ${p}`)
  assert.equal((await bytes(`${url}/file/1?size=thumb`, { 'if-none-match': etag })).status, 304)
  const all = async (status: number, what: string) => {
    for (const p of paths) assert.equal((await bytes(url + p)).status, status, `${what}: ${p}`)
    assert.equal((await bytes(`${url}/file/1?size=thumb`, { 'if-none-match': etag })).status, status, `${what}: a kept preview`)
  }
  await call('PATCH', `${L}/settings`, { body: { share: 'nobody' } })
  await all(404, 'nobody')
  await call('PATCH', `${L}/settings`, { body: { share: null } })
  app.admin.db.prepare('UPDATE preview_links SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), link.id)
  await all(410, 'expired')
  assert.equal((await call('PATCH', `${L}/${link.id}`, { body: { expiresInDays: 1 } })).status, 200)
  assert.equal((await bytes(`${url}/file/2?dl=1`)).status, 200)
  assert.equal((await call('DELETE', `${L}/${link.id}`)).status, 200)
  await all(410, 'revoked')
  // Another project's file is unknown here, and the routes of the bytes say nothing about links of documents.
  const other = await call('POST', '/v1/projects', { body: { name: 'Other' } })
  const elsewhere = await call('POST', `/v1/projects/${other.json.project.id}/preview-links`, { body: { files: [hero._id] } })
  assert.deepEqual([elsewhere.status, elsewhere.json.error.code], [404, 'not_found'])
  assert.equal((await bytes(`/preview/${'B'.repeat(43)}/file/1`)).status, 404)
})

test('who shares: preview:share, and private files only by someone who sees them; the list hides links with a file the caller may not read', async () => {
  const viewer = await h.member('files-viewer@sec.test', 'viewer'), editor = await h.member('files-editor@sec.test', 'editor')
  assert.equal((await call('POST', L, { ...as(viewer), body: { files: [hero._id] } })).status, 403)
  const limited = await call('POST', `${V}/tokens`, { body: { label: 'public media only', permissions: ['content:read', 'preview:share'], types: { read: ['*'], write: [] } } })
  assert.equal(limited.status, 201, limited.text)
  const token = limited.json.secret ?? limited.json.token?.secret ?? limited.json.token
  const no = await call('POST', L, { token, body: { files: [hero._id, contract._id] } })
  assert.deepEqual([no.status, no.json.error.code], [404, 'not_found'], 'a private file is unknown to it')
  assert.equal((await call('POST', L, { token, body: { files: [hero._id] } })).status, 201)
  const byEditor = await share({ files: [contract._id], label: 'editor' }, as(editor))
  const labels = (await call('GET', L, { token })).json.links.map((l: any) => l.label)
  assert.ok(!labels.includes('editor') && !labels.includes('FOR-WHOM'), 'no link with a private file')
  assert.equal((await call('GET', `${L}/${byEditor.link.id}`, { token })).status, 404)
  const found = (await call('GET', `${L}?file=${contract._id}`)).json.links.map((l: any) => l.id)
  assert.ok(found.includes(byEditor.link.id) && found.includes(main.link.id))
  // The one who shared it leaves: the link stops, as every preview link does.
  assert.equal((await bytes(`${byEditor.url}/file/1?dl=1`)).status, 200)
  const uid = app.admin.userByEmail('files-editor@sec.test')!.id
  assert.equal((await call('DELETE', `${V}/members/${uid}`)).status, 200)
  assert.equal((await bytes(`${byEditor.url}/file/1?dl=1`)).status, 410)
})

test('the activity log counts private files and never names them', async () => {
  const events = JSON.stringify(await activityEvents(app, { action: 'preview_link.created' } as never))
  assert.ok(events.includes('3 files') && events.includes('a private file'))
  assert.ok(!events.includes('Zmluva'), 'the name of a private file is not in the log')
})

test('a private dataset: its files count as private and open through the link', async () => {
  const ds = await call('POST', `${V}/datasets`, { body: { name: 'inside', visibility: 'private' } })
  assert.equal(ds.status, 201, ds.text)
  const up = await call('POST', `${A}/images/inside?filename=in.png`, { raw: new Uint8Array(await png('#abc')) })
  const { link, url } = await share({ dataset: 'inside', files: [up.json.document._id] })
  assert.equal(link.files.private, 1)
  assert.equal((await bytes(`${url}/file/1?dl=1`)).status, 200)
})

test('limits: valid links of the same selection', async () => {
  const f = await upload('images', await png('#fed'), 'many.png')
  for (let i = 0; i < PREVIEW_LINK_LIMITS.perTarget; i++) await share({ files: [f._id, hero._id] })
  const r = await call('POST', L, { body: { files: [f._id, hero._id] } })
  assert.deepEqual([r.status, r.json.error.code], [409, 'too_many_preview_links'])
  await share({ files: [f._id] })
})

test('agents: a link of private files waits for a person, over the tool and call_api, also when it is widened; !media.public lets it act', async () => {
  const PERMS = ['content:read', 'content:write', 'content:publish', 'assets:write', 'preview:share'] as never
  const GRANT = { types: { read: ['*', 'separe.privateMedia'], write: [] } }
  const token = await h.token(PERMS, GRANT as never)
  const tool = async (t: string, name: string, args: unknown) => {
    const r = (await call('POST', '/mcp?toolsets=all', { token: t, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result
    return r.structuredContent ?? JSON.parse(r.content[0].text)
  }
  const free = await tool(token, 'create_preview_link', { files: [hero._id] })
  assert.ok(free.url, JSON.stringify(free))
  const before = previewLinks(app).list(app.project(pid), h.app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! }, pid)).length
  const held = JSON.stringify(await tool(token, 'create_preview_link', { files: [hero._id, contract._id] }))
  assert.match(held, /approv|waits/i, held)
  assert.ok(!held.includes('/preview/'))
  const viaApi = JSON.stringify(await tool(token, 'call_api', { method: 'POST', path: L, body: { files: [contract._id] } }))
  assert.match(viaApi, /approv|waits/i, viaApi)
  const wider = JSON.stringify(await tool(token, 'update_preview_link', { id: main.link.id, expiresInDays: 20 }))
  assert.match(wider, /approv|waits/i, wider)
  const narrower = await tool(token, 'update_preview_link', { id: main.link.id, allowDownload: false })
  assert.equal(narrower.link?.allowDownload, false, JSON.stringify(narrower))
  assert.match(JSON.stringify(await tool(token, 'call_api', { method: 'PATCH', path: `${L}/${main.link.id}`, body: { allowDownload: true } })), /approv|waits/i)
  assert.equal(previewLinks(app).list(app.project(pid), h.app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! }, pid)).length, before, 'nothing was made')
  // An admin lets this agent do it on its own; a token that may not see private files gets the same 404 as for no file.
  const trusted = await h.token(PERMS, { ...GRANT, policy: { requireApproval: ['!media.public'] } } as never)
  const made = await tool(trusted, 'create_preview_link', { files: [contract._id], allowDownload: false })
  assert.deepEqual([made.link?.files.private, made.link?.allowDownload], [1, false], JSON.stringify(made))
  const blind = await h.token(PERMS, { types: { read: ['*'], write: [] } } as never)
  assert.match(JSON.stringify(await tool(blind, 'create_preview_link', { files: [contract._id] })), /not_found/)
})
