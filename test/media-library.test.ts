// WS-P: media library. Content sniffing, SVG sanitization (malicious samples), PDF metadata, audio/video probing,
// list filters / paging / date ranges, detail and usage, metadata updates, replace semantics, bulk actions, ZIP,
// thumbnails, permissions and the MCP media tools.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { sniff, extensionFor, zipEntries } from '../src/media/detect.ts'
import { sanitizeSvg } from '../src/media/svg.ts'
import { pdfInfo, pdfDate } from '../src/media/pdf.ts'
import { probeMedia } from '../src/media/probe.ts'
import { parseExif } from '../src/media/exif.ts'
import { kindOf, matchesAccept } from '../src/media/kinds.ts'
import { zipStream } from '../src/media/zip.ts'
import { parseDateBound } from '../src/media/library.ts'
import { ACTIVE_CONTENT_CSP } from '../src/media/media.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-media-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-media'
const http = createHttpApp(app)
let cookie = ''
let csrf = ''
test.after(() => rmSync(dir, { recursive: true, force: true }))

interface Res { status: number; json: any; text: string; headers: Headers; bytes: Uint8Array }
async function call(method: string, path: string, opts: { body?: unknown; token?: string; raw?: BodyInit; headers?: Record<string, string>; noAuth?: boolean } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.noAuth && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const bytes = new Uint8Array(await res.arrayBuffer())
  const text = new TextDecoder().decode(bytes)
  let json: any
  try { json = JSON.parse(text) } catch { json = undefined }
  return { status: res.status, json, text, headers: res.headers, bytes }
}
const enc = (s: string) => new TextEncoder().encode(s)
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  return { isError: !!res.isError, data: JSON.parse(res.content[0].text) }
}

// ---------------------------------------------------------------- fixtures
function pdf(opts: { pages?: number; title?: string; js?: boolean; objStm?: number } = {}) {
  const n = opts.pages ?? 3
  const kids = Array.from({ length: n }, (_, i) => `${10 + i} 0 R`).join(' ')
  const parts = ['%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', `1 0 obj\n<< /Type /Catalog /Pages 2 0 R${opts.js ? ' /OpenAction << /S /JavaScript /JS (app.alert\\(1\\)) >>' : ''} >>\nendobj\n`,
    `2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${n} >>\nendobj\n`]
  for (let i = 0; i < n; i++) parts.push(`${10 + i} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n`)
  parts.push(`6 0 obj\n<< ${opts.title ?? '/Title (Annual \\(report\\) 2026)'} /Author <FEFF00C1006E006E0061> /CreationDate (D:20260102120000+01'00') /Producer (Hand made) >>\nendobj\n`)
  if (opts.objStm) {
    const body = Buffer.from(`20 0 << /Type /Pages /Kids [10 0 R] /Count ${opts.objStm} >>`, 'latin1')
    const z = deflateSync(body)
    parts.push(`7 0 obj\n<< /Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /Length ${z.length} >>\nstream\n`)
    return Buffer.concat([Buffer.from(parts.join(''), 'latin1'), z, Buffer.from('\nendstream\nendobj\ntrailer\n<< /Root 1 0 R /Info 6 0 R >>\n%%EOF\n', 'latin1')])
  }
  parts.push('trailer\n<< /Root 1 0 R /Info 6 0 R >>\n%%EOF\n')
  return Buffer.from(parts.join(''), 'latin1')
}
function wav(seconds: number, rate = 8000) {
  const data = rate * seconds
  const b = Buffer.alloc(44 + data)
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8, 'latin1'); b.write('fmt ', 12, 'latin1')
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34)
  b.write('data', 36, 'latin1'); b.writeUInt32LE(data, 40)
  return b
}
function box(type: string, ...children: Buffer[]) { const body = Buffer.concat(children); const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]) }
function mp4(seconds: number, w: number, h: number) {
  const mvhd = Buffer.alloc(100); mvhd.writeUInt32BE(1000, 12); mvhd.writeUInt32BE(seconds * 1000, 16)
  const tkhd = Buffer.alloc(84); tkhd.writeUInt32BE(w * 65536, 76); tkhd.writeUInt32BE(h * 65536, 80)
  const ftyp = Buffer.concat([Buffer.from('isom', 'latin1'), Buffer.alloc(4), Buffer.from('isomiso2mp41', 'latin1')])
  return Buffer.concat([box('ftyp', ftyp), box('moov', box('mvhd', mvhd), box('trak', box('tkhd', tkhd)))])
}
const png = (w: number, h: number, color = '#3366ff') => sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer()

// ---------------------------------------------------------------- pure modules
test('sniffing: types come from the bytes, never from the name', async () => {
  assert.equal(sniff(await png(4, 4), 'x.pdf'), 'image/png')
  assert.equal(sniff(pdf(), 'x.png'), 'application/pdf')
  assert.equal(sniff(wav(1), 'a.mp3'), 'audio/wav')
  assert.equal(sniff(mp4(2, 64, 32)), 'video/mp4')
  assert.equal(sniff(Buffer.from('fLaC\0\0\0\x22', 'latin1')), 'audio/flac')
  assert.equal(sniff(Buffer.from([0x1f, 0x8b, 8, 0])), 'application/gzip')
  assert.equal(sniff(enc('{"a": [1, 2]}'), 'data.txt'), 'application/json')
  assert.equal(sniff(enc('a,b\n1,2\n'), 'table.csv'), 'text/csv')
  assert.equal(sniff(enc('# Title\n\ntext'), 'readme.md'), 'text/markdown')
  assert.equal(sniff(enc('plain words'), 'notes.pdf'), 'text/plain')
  assert.equal(sniff(enc('<!DOCTYPE html><html><script>alert(1)</script></html>'), 'page.txt'), 'text/html')
  assert.equal(sniff(enc('<?xml version="1.0"?><note>x</note>'), 'n.svg'), 'application/xml')
  // An SVG behind a long prolog is still an SVG (and goes through the sanitizer).
  assert.equal(sniff(enc(`<?xml version="1.0"?>\n<!-- ${'x'.repeat(5000)} -->\n<!DOCTYPE svg [ <!ENTITY a "b"> ]>\n<svg xmlns="http://www.w3.org/2000/svg"/>`)), 'image/svg+xml')
  assert.equal(sniff(new Uint8Array([0, 1, 2, 3, 0, 9])), 'application/octet-stream')
  // Office documents: ZIP central directory entries.
  const zdir = mkdtempSync(join(tmpdir(), 'separe-zip-'))
  mkdirSync(join(zdir, 'word'))
  writeFileSync(join(zdir, 'ct.xml'), '<Types/>'); writeFileSync(join(zdir, 'word', 'doc.xml'), '<w:document/>')
  const chunks: Buffer[] = []
  for await (const c of zipStream([{ name: '[Content_Types].xml', path: join(zdir, 'ct.xml') }, { name: 'word/document.xml', path: join(zdir, 'word', 'doc.xml') }])) chunks.push(c)
  const docx = Buffer.concat(chunks)
  assert.deepEqual(zipEntries(docx), ['[Content_Types].xml', 'word/document.xml'])
  assert.equal(sniff(docx, 'x.zip'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  rmSync(zdir, { recursive: true, force: true })
  // A client name never upgrades unknown bytes to an active or known type.
  assert.equal(extensionFor('application/octet-stream', 'evil.svg'), 'bin')
  assert.equal(extensionFor('application/octet-stream', 'evil.html'), 'bin')
  assert.equal(extensionFor('application/octet-stream', 'model.glb'), 'glb')
  assert.equal(extensionFor('text/html', 'x.txt'), 'html')
})

test('kinds and accept lists', () => {
  assert.equal(kindOf('image/svg+xml'), 'vector')
  assert.equal(kindOf('image/webp'), 'image')
  assert.equal(kindOf('application/pdf'), 'pdf')
  assert.equal(kindOf('application/vnd.openxmlformats-officedocument.wordprocessingml.document'), 'document')
  assert.equal(kindOf('text/csv'), 'document')
  assert.equal(kindOf('application/zip'), 'archive')
  assert.equal(kindOf('font/woff2'), 'other')
  assert.ok(matchesAccept({ mimeType: 'video/mp4' }, 'video/*'))
  assert.ok(matchesAccept({ mimeType: 'application/pdf', extension: 'pdf' }, 'image/*, .pdf'))
  assert.ok(!matchesAccept({ mimeType: 'image/png' }, 'application/pdf'))
  assert.ok(matchesAccept({ mimeType: 'image/png' }, ''))
})

test('SVG sanitizer: malicious samples', () => {
  const samples: [string, RegExp[]][] = [
    ['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><rect width="10" height="10"/></svg>', [/onload/i, /script/i, /alert/]],
    ['<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><iframe xmlns="http://www.w3.org/1999/xhtml" src="javascript:alert(1)"/></foreignObject></svg>', [/foreignObject/i, /iframe/i, /javascript/i]],
    ['<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="javascript:alert(1)"><rect width="5" height="5"/></a></svg>', [/javascript/i, /<a[\s>]/]],
    ['<svg xmlns="http://www.w3.org/2000/svg"><use href="https://evil.example/sprite.svg#x"/><image href="http://evil.example/track.png"/></svg>', [/evil/]],
    ['<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+"/></svg>', [/data:image\/svg/]],
    ['<svg xmlns="http://www.w3.org/2000/svg"><style>@import url(https://evil.example/x.css); rect { fill: url(https://evil.example/f) }</style><rect style="background:url(//evil.example/b)"/></svg>', [/evil/, /@import/]],
    ['<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd"><!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;">]><svg xmlns="http://www.w3.org/2000/svg"><text>&xxe;&lol2;</text></svg>', [/ENTITY/, /passwd/, /lol/, /DOCTYPE/]],
    ['<svg xmlns="http://www.w3.org/2000/svg"><a><set attributeName="href" to="javascript:alert(1)"/></a><animate attributeName="onclick" values="alert(1)"/></svg>', [/<set/, /<animate/, /javascript/]],
    ['<svg xmlns="http://www.w3.org/2000/svg"><script><![CDATA[alert(1)]]></script><html:script xmlns:html="http://www.w3.org/1999/xhtml">alert(2)</html:script></svg>', [/script/i, /alert/]],
    ['<svg xmlns="http://www.w3.org/2000/svg"><rect xml:base="https://evil.example/" fill="url(https://evil.example/#g)" onmouseover="x()"/></svg>', [/evil/, /onmouseover/, /xml:base/]],
    ['<svg xmlns="http://www.w3.org/2000/svg"><rect><handler xmlns:ev="http://www.w3.org/2001/xml-events" ev:event="load">alert(1)</handler></rect></svg>', [/handler/, /alert/]],
  ]
  for (const [src, banned] of samples) {
    const r = sanitizeSvg(enc(src))
    for (const re of banned) assert.doesNotMatch(r.svg, re, `${src}\n→ ${r.svg}`)
    assert.match(r.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
    assert.ok(r.report.changed)
  }
  // Clean files keep their content: links are unwrapped, internal references and inline raster images stay.
  const ok = sanitizeSvg(enc('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 200 100"><defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/></linearGradient></defs><a href="https://example.com"><rect width="10" height="10" fill="url(#g)"/></a><use xlink:href="#g"/><image href="data:image/png;base64,iVBORw0KGgo="/><text x="1">a &amp; b &lt; c</text></svg>'))
  assert.match(ok.svg, /<linearGradient id="g">/)
  assert.match(ok.svg, /fill="url\(#g\)"/)
  assert.match(ok.svg, /xlink:href="#g"/)
  assert.match(ok.svg, /data:image\/png;base64/)
  assert.match(ok.svg, /a &amp; b &lt; c/)
  assert.match(ok.svg, /<rect width="10"/)
  assert.deepEqual([ok.width, ok.height], [200, 100])
  assert.deepEqual([sanitizeSvg(enc('<svg width="2in" height="48pt"/>')).width, sanitizeSvg(enc('<svg width="2in" height="48pt"/>')).height], [192, 64])
  assert.deepEqual([sanitizeSvg(enc('<svg/>')).width, sanitizeSvg(enc('<svg/>')).height], [0, 0])
  assert.throws(() => sanitizeSvg(enc('<html><body>no svg</body></html>')), /no <svg> root/)
  // Broken markup is rejected, not repaired.
  for (const bad of ['<svg><rect></svg>', '<svg><g>', '<svg><!-- open', '<svg><rect width="1"', '<svg></g></svg>']) assert.throws(() => sanitizeSvg(enc(bad)), /Malformed SVG/, bad)
})

test('PDF metadata: pages, info dictionary, object streams, active content', () => {
  const a = pdfInfo(pdf())
  assert.equal(a.pages, 3)
  assert.equal(a.version, '1.7')
  assert.equal(a.title, 'Annual (report) 2026')
  assert.equal(a.author, 'Ánna')
  assert.equal(a.producer, 'Hand made')
  assert.equal(a.createdAt, '2026-01-02T11:00:00.000Z')
  assert.equal(a.hasJavaScript, false)
  assert.equal(pdfInfo(pdf({ objStm: 12 })).pages, 12)
  assert.equal(pdfInfo(pdf({ js: true })).hasJavaScript, true)
  assert.equal(pdfDate("D:20240501"), '2024-05-01T00:00:00.000Z')
  assert.deepEqual(pdfInfo(Buffer.from('%PDF-1.4 garbage')).pages, undefined)
})

test('audio/video probing from container headers', () => {
  assert.deepEqual(probeMedia(wav(3), 'audio/wav'), { duration: 3, codec: 'pcm' }) // audio-field: the audio codec too
  assert.deepEqual(probeMedia(mp4(42, 1280, 720), 'video/mp4'), { duration: 42, width: 1280, height: 720 })
  const flac = Buffer.alloc(42); flac.write('fLaC', 0, 'latin1'); flac[4] = 0x80
  // 44100 Hz (0x0AC44 << 4 bits), 441000 samples = 10 s
  flac[18] = 0x0a; flac[19] = 0xc4; flac[20] = 0x40; flac[21] = 0x00; flac.writeUInt32BE(441000, 22)
  assert.deepEqual(probeMedia(flac, 'audio/flac'), { duration: 10, codec: 'flac' })
  assert.deepEqual(probeMedia(Buffer.from('junk'), 'video/mp4'), {})
})

test('EXIF summary and date bounds', async () => {
  const jpg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#888' } }).jpeg()
    .withExif({ IFD0: { Make: 'Canon', Model: 'EOS R5' }, IFD2: { DateTimeOriginal: '2025:06:01 10:20:30', ISOSpeedRatings: '200' } }).toBuffer()
  const ex = parseExif((await sharp(jpg).metadata()).exif)
  assert.equal(ex?.make, 'Canon')
  assert.equal(ex?.model, 'EOS R5')
  assert.equal(ex?.takenAt, '2025-06-01T10:20:30')
  assert.equal(parseDateBound('2026-11-06', false), Date.parse('2026-11-06T00:00:00Z'))
  assert.equal(parseDateBound('2026-11-06', true), Date.parse('2026-11-06T23:59:59.999Z'))
  assert.throws(() => parseDateBound('last week', false), /Invalid date/)
})

// ---------------------------------------------------------------- HTTP API
let pid = ''
let writer = '' // content:read + content:write + content:publish + assets:write
let reader = '' // content:read only (viewer)
let otherDs = '' // assets:write on "staging" only
const ids: Record<string, string> = {}

test('setup: project, schema, tokens', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-media', email: 'owner@media.dev', password: 'password1234', projectName: 'Media' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const schema = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }, { name: 'gallery', type: 'array', of: [{ type: 'image' }] }, { name: 'brochure', type: 'file', options: { accept: 'application/pdf' } }] },
  ] } } })
  assert.equal(schema.status, 200, schema.text)
  assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status, 201)
  const mk = async (permissions: string[], datasets?: string[]) => (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: `t-${permissions.length}`, permissions, datasets } })).json.secret
  writer = await mk(['content:read', 'content:write', 'content:publish', 'assets:write'])
  reader = await mk(['content:read'])
  otherDs = await mk(['content:read', 'assets:write'], ['staging'])
})

test('uploads: SVG is sanitized and served safely, PDF and audio get metadata, accept lists apply', async () => {
  const evil = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32" onload="alert(1)"><script>alert(1)</script><rect width="64" height="32" fill="#f00"/></svg>'
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?filename=logo.svg`, { token: writer, raw: evil, headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, up.text)
  const svg = up.json.document
  ids.svg = svg._id
  assert.match(svg._id, /^image-[a-f0-9]{40}-64x32-svg$/)
  assert.equal(svg.mimeType, 'image/svg+xml')
  assert.deepEqual(svg.metadata.sanitized.removedElements, ['script'])
  const served = await call('GET', new URL(svg.url).pathname, { noAuth: true })
  assert.equal(served.headers.get('content-security-policy'), ACTIVE_CONTENT_CSP)
  assert.equal(served.headers.get('x-content-type-options'), 'nosniff')
  assert.doesNotMatch(served.text, /script|onload/)
  // The same SVG through the files endpoint: sanitized too, and the files route adds the CSP.
  const asFile = await call('POST', `/p/${pid}/v1/assets/files/production?filename=icon.svg`, { token: writer, raw: evil })
  assert.equal(asFile.status, 201)
  assert.equal((await call('GET', new URL(asFile.json.document.url).pathname, { noAuth: true })).headers.get('content-security-policy'), ACTIVE_CONTENT_CSP)
  ids.svgFile = asFile.json.document._id

  const p = await call('POST', `/p/${pid}/v1/assets/files/production?filename=report.pdf`, { token: writer, raw: pdf({ pages: 4 }) })
  assert.equal(p.status, 201)
  assert.equal(p.json.document.metadata.pages, 4)
  assert.equal(p.json.document.metadata.pdf.title, 'Annual (report) 2026')
  ids.pdf = p.json.document._id
  const a = await call('POST', `/p/${pid}/v1/assets/files/production?filename=beep.wav`, { token: writer, raw: wav(2) })
  assert.equal(a.json.document.metadata.duration, 2)
  ids.wav = a.json.document._id
  // A text file served from the CDN is sandboxed.
  const t = await call('POST', `/p/${pid}/v1/assets/files/production?filename=notes.txt`, { token: writer, raw: 'plain text, really <b>not html</b>' })
  ids.txt = t.json.document._id
  const tr = await call('GET', new URL(t.json.document.url).pathname, { noAuth: true })
  assert.match(tr.headers.get('content-type')!, /^text\/plain/)
  assert.match(tr.headers.get('content-security-policy')!, /sandbox/)
  const dl = await call('GET', `${new URL(p.json.document.url).pathname}?dl=${encodeURIComponent('Výroční zpráva.pdf')}`, { noAuth: true })
  assert.match(dl.headers.get('content-disposition')!, /^attachment; filename="V_ro_n_ zpr_va.pdf"; filename\*=UTF-8''V%C3%BDro%C4%8Dn%C3%AD%20zpr%C3%A1va\.pdf$/)

  const refused = await call('POST', `/p/${pid}/v1/assets/files/production?filename=x.png&accept=${encodeURIComponent('application/pdf')}`, { token: writer, raw: await png(4, 4) })
  assert.equal(refused.status, 415)
  assert.equal(refused.json.error.code, 'asset_type_not_accepted')

  for (const [name, w, color] of [['a.png', 100, '#ff0000'], ['b.png', 300, '#00ff00'], ['c.png', 200, '#0000ff']] as const) {
    const r = await call('POST', `/p/${pid}/v1/assets/images/production?filename=${name}`, { token: writer, raw: await png(w, 50, color) })
    ids[name] = r.json.document._id
  }
  // Uploaded by the session user, not the token: the uploader filter separates them.
  const mine = await call('POST', `/p/${pid}/v1/assets/images/production?filename=owner.png`, { raw: await png(10, 10, '#123456'), headers: { 'content-type': 'image/png' } })
  assert.equal(mine.status, 201)
  ids.owner = mine.json.document._id
})

test('list: filters, facets, sort, paging and date ranges', async () => {
  const L = async (qs: string, token = reader) => call('GET', `/p/${pid}/v1/assets/production?${qs}`, { token })
  const all = await L('')
  assert.equal(all.status, 200, all.text)
  assert.equal(all.json.total, 9)
  assert.equal(all.headers.get('cache-control'), 'private, no-store')
  assert.equal(all.json.facets.kinds.vector, 2)
  assert.equal(all.json.facets.kinds.pdf, 1)
  assert.equal(all.json.facets.kinds.audio, 1)
  assert.equal(all.json.facets.kinds.document, 1)
  assert.equal(all.json.facets.kinds.image, 4)
  assert.equal(all.json.facets.usage.unused, 9)
  assert.equal((await L('kind=image,vector')).json.total, 6)
  assert.equal((await L('kind=pdf')).json.assets[0]._id, ids.pdf)
  assert.equal((await L('mime=audio/*')).json.assets[0]._id, ids.wav)
  assert.equal((await L('q=report')).json.assets[0]._id, ids.pdf)
  assert.equal((await L('accept=' + encodeURIComponent('image/*'))).json.total, 6)
  const bySize = await L('kind=image&sort=size&order=asc')
  assert.deepEqual(bySize.json.assets.map((a: any) => a.originalFilename).slice(0, 1), ['owner.png'])
  const largest = await L('kind=image&sort=size')
  assert.equal(largest.json.order, 'desc', 'size: largest first by default')
  assert.deepEqual(largest.json.assets.map((a: any) => a.originalFilename), [...bySize.json.assets.map((a: any) => a.originalFilename)].reverse())
  const byName = await L('kind=image&sort=name')
  assert.equal(byName.json.order, 'asc', 'name: A–Z by default')
  assert.deepEqual(byName.json.assets.map((a: any) => a.originalFilename), ['a.png', 'b.png', 'c.png', 'owner.png'])
  assert.deepEqual((await L('kind=image&sort=name&order=desc')).json.assets.map((a: any) => a.originalFilename), ['owner.png', 'c.png', 'b.png', 'a.png'])
  const newest = await L('')
  assert.deepEqual([newest.json.sort, newest.json.order, newest.json.page, newest.json.pageSize], ['created', 'desc', 1, 20])
  // TES-539: paging is page / pageSize with total and pages, like every other list.
  const p1 = await L('sort=name&pageSize=4')
  assert.deepEqual([p1.json.assets.length, p1.json.page, p1.json.pageSize, p1.json.total, p1.json.pages], [4, 1, 4, 9, 3])
  assert.equal(p1.json.nextOffset, undefined)
  const p3 = await L('sort=name&pageSize=4&page=3')
  assert.equal(p3.json.assets.length, 1)
  assert.deepEqual([...p1.json.assets, ...(await L('sort=name&pageSize=4&page=2')).json.assets, ...p3.json.assets].map((a: any) => a._id).sort(), all.json.assets.map((a: any) => a._id).sort())
  assert.equal((await L('pageSize=1000')).json.pageSize, 200, 'capped at 200')
  for (const bad of ['sort=newest', 'sort=size-asc', 'order=up', 'page=0', 'pageSize=x']) assert.equal((await L(bad)).status, 400, bad)
  // Dates: today (UTC day) has everything, tomorrow and yesterday nothing; ISO bounds work too.
  const today = new Date().toISOString().slice(0, 10)
  const day = (d: number) => new Date(Date.now() + d * 86400e3).toISOString().slice(0, 10)
  assert.equal((await L(`from=${today}&to=${today}`)).json.total, 9)
  assert.equal((await L(`from=${day(1)}`)).json.total, 0)
  assert.equal((await L(`to=${day(-1)}`)).json.total, 0)
  assert.equal((await L(`from=${encodeURIComponent(new Date(Date.now() - 3600e3).toISOString())}`)).json.total, 9)
  assert.equal((await L('from=yesterday')).status, 400)
  assert.equal((await L('kind=photo')).json.error.code, 'bad_request')
  // Uploader: the token's uploads vs the owner's.
  const ups = all.json.facets.uploaders
  assert.equal(ups.length, 2)
  const owner = ups.find((u: any) => u.kind === 'user')
  assert.equal(owner.name, 'owner@media.dev')
  assert.equal(owner.count, 1)
  const ownerOnly = await L(`uploader=${owner.id}`)
  assert.deepEqual(ownerOnly.json.assets.map((a: any) => a._id), [ids.owner])
  assert.equal(ownerOnly.json.assets[0].uploadedBy.name, 'owner@media.dev')
  assert.equal(ownerOnly.json.assets[0].kind, 'image')
})

test('list and detail: permissions', async () => {
  assert.equal((await call('GET', `/p/${pid}/v1/assets/production`, { noAuth: true })).status, 401)
  assert.equal((await call('GET', `/p/${pid}/v1/assets/production/${ids.pdf}`, { noAuth: true })).status, 401)
  assert.equal((await call('GET', `/p/${pid}/v1/assets/production`, { token: otherDs })).status, 403)
  assert.equal((await call('GET', `/p/${pid}/v1/assets/staging`, { token: otherDs })).status, 200)
  assert.equal((await call('GET', `/p/${pid}/v1/assets/staging`, { noAuth: true })).status, 404) // TES-743
  // The viewer can read but not edit, replace, tag, delete or set thumbnails.
  assert.equal((await call('PATCH', `/p/${pid}/v1/assets/production/${ids.pdf}`, { token: reader, body: { title: 'x' } })).status, 403)
  assert.equal((await call('POST', `/p/${pid}/v1/assets/production/${ids.pdf}/replace`, { token: reader, raw: pdf({ pages: 1 }) })).status, 403)
  assert.equal((await call('POST', `/p/${pid}/v1/assets/production/bulk`, { token: reader, body: { action: 'update', ids: [ids.pdf], addTags: ['x'] } })).status, 403)
  assert.equal((await call('POST', `/p/${pid}/v1/assets/production/bulk`, { token: reader, body: { action: 'delete', ids: [ids.pdf] } })).status, 403)
  assert.equal((await call('DELETE', `/p/${pid}/v1/assets/production/${ids.pdf}`, { token: reader })).status, 403)
  assert.equal((await call('PUT', `/p/${pid}/v1/assets/production/${ids.pdf}/thumbnail`, { token: reader, raw: await png(4, 4) })).status, 403)
  assert.equal((await call('PATCH', `/p/${pid}/v1/assets/production/${ids.pdf}`, { token: otherDs, body: { title: 'x' } })).status, 403)
  assert.equal((await call('GET', `/p/${pid}/v1/assets/production/image-nope`, { token: reader })).status, 404)
})

test('update metadata: fields, normalization, per-locale alt text', async () => {
  const r = await call('PATCH', `/p/${pid}/v1/assets/production/${ids['a.png']}`, { token: writer, body: {
    title: '  Red square ', altText: 'A red square', altTextI18n: { de: 'Ein rotes Quadrat', fr: '' }, tags: ['Red', 'red', 'shape'],
    creditLine: 'Photo: Test', source: { name: 'Unsplash', url: 'https://unsplash.com/x' }, license: 'CC BY 4.0', description: 'desc',
  } })
  assert.equal(r.status, 200, r.text)
  const a = r.json.asset
  assert.equal(a.title, 'Red square')
  assert.deepEqual(a.altTextI18n, { de: 'Ein rotes Quadrat' })
  assert.deepEqual(a.tags, ['Red', 'shape'])
  assert.deepEqual(a.source, { name: 'Unsplash', url: 'https://unsplash.com/x' })
  assert.equal(a.license, 'CC BY 4.0')
  assert.equal((await call('PATCH', `/p/${pid}/v1/assets/production/${ids['a.png']}`, { token: writer, body: { mimeType: 'text/html' } })).json.error.code, 'invalid_asset_field')
  assert.equal((await call('PATCH', `/p/${pid}/v1/assets/production/${ids['a.png']}`, { token: writer, body: { source: { url: 'javascript:alert(1)' } } })).json.error.code, 'invalid_asset_field')
  assert.equal((await call('PATCH', `/p/${pid}/v1/assets/production/${ids['a.png']}`, { token: writer, body: { tags: 'nope' } })).status, 400)
  // Plain mutations on asset ids are normalized the same way, and non-editable fields are ignored.
  const m = await call('POST', `/p/${pid}/v1/data/mutate/production`, { token: writer, body: { mutations: [{ patch: { id: ids['b.png'], set: { title: ' Green ', size: 1, tags: ['a', 'A'] } } }] } })
  assert.equal(m.status, 200, m.text)
  const b = (await call('GET', `/p/${pid}/v1/assets/production/${ids['b.png']}`, { token: reader })).json.asset
  assert.equal(b.title, 'Green')
  assert.deepEqual(b.tags, ['a'])
  assert.notEqual(b.size, 1)
})

test('detail: usage, URLs, history, EXIF location only for editors', async () => {
  const jpg = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#888' } }).jpeg()
    .withExif({ IFD0: { Make: 'Canon', Model: 'EOS R5' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '50/1 5/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '14/1 25/1 0/1' } }).toBuffer()
  // WS-S (S-39): by default the location is removed from the original on upload; only a GPS-free summary remains.
  const stripped = await call('POST', `/p/${pid}/v1/assets/images/production?filename=camera-stripped.jpg`, { token: writer, raw: jpg })
  const sd = await call('GET', `/p/${pid}/v1/assets/production/${stripped.json.document._id}`, { token: writer })
  assert.equal(sd.json.exif.make, 'Canon')
  assert.equal(sd.json.exif.gps, undefined)
  // A project that keeps originals (settings.media.metadata "keep") shows the location to editors only.
  assert.equal((await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { media: { metadata: 'keep' } } } })).status, 200)
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?filename=camera.jpg`, { token: writer, raw: jpg })
  // (The setting stays on for the rest of this file: later tests replace this original with its exact bytes.)
  await call('DELETE', `/p/${pid}/v1/assets/production/${stripped.json.document._id}`, { token: writer })
  ids.jpg = up.json.document._id
  const act = await call('POST', `/p/${pid}/v1/data/actions/production`, { token: writer, body: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'Hello', cover: ids.jpg, brochure: { _type: 'file', asset: { _type: 'reference', _ref: ids.pdf } } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'p1' },
    { actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'Hello (draft)' } } },
  ] } })
  assert.equal(act.status, 200, act.text)
  const d = await call('GET', `/p/${pid}/v1/assets/production/${ids.jpg}`, { token: writer })
  assert.equal(d.status, 200, d.text)
  assert.equal(d.json.kind, 'image')
  assert.equal(d.json.usage.count, 1)
  assert.deepEqual(d.json.usage.documents[0], { id: 'p1', type: 'post', typeTitle: 'post', title: 'Hello (draft)', draft: true, published: true })
  assert.match(d.json.urls.presets.thumbnail, /\?w=400&h=400&fit=crop&auto=format$/)
  assert.equal(d.json.exif.make, 'Canon')
  assert.ok(Math.abs(d.json.exif.gps.lat - 50.0833) < 0.001)
  assert.ok(d.json.history.length >= 1)
  assert.equal(d.json.history.at(-1).kind, 'upload')
  const v = await call('GET', `/p/${pid}/v1/assets/production/${ids.jpg}?history=0`, { token: reader })
  assert.equal(v.json.exif.gps, undefined)
  assert.equal(v.json.exifLocationHidden, true)
  assert.equal(v.json.history, undefined)
  const f = await call('GET', `/p/${pid}/v1/assets/production/${ids.pdf}`, { token: reader })
  assert.match(f.json.urls.download, /\?dl=report\.pdf$/)
  assert.equal((await call('GET', `/p/${pid}/v1/assets/production?usage=used`, { token: reader })).json.total, 2)
})

test('TES-230: default hotspot and crop on image assets (validation, presets, MCP, permissions)', async () => {
  const png = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: '#0a0' } }).png().toBuffer()
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?filename=wide.png`, { token: writer, raw: png })
  assert.equal(up.status, 201, up.text)
  const id = up.json.document._id
  const at = `/p/${pid}/v1/assets/production/${id}`
  const r = await call('PATCH', at, { token: writer, body: { hotspot: { x: 0.5, y: 0.4, width: 0.3, height: 0.3 }, crop: { top: 0, bottom: 0.1, left: 0, right: 0 } } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.asset.hotspot, { x: 0.5, y: 0.4, width: 0.3, height: 0.3 })
  // Presets use the same rectangles as the SDK (test/sdk.test.ts: rect=0,10,2400,1260 for 1200×630).
  const d = await call('GET', at, { token: reader })
  assert.equal(d.json.urls.presets.social, `${d.json.asset.url}?rect=0,10,2400,1260&w=1200&h=630&fit=crop&fm=jpg`)
  assert.equal(d.json.urls.presets.thumbnail, `${d.json.asset.url}?rect=480,0,1440,1440&w=400&h=400&fit=crop&auto=format`)
  assert.equal(d.json.urls.presets.medium, `${d.json.asset.url}?rect=0,0,2400,1440&w=1200&auto=format&fit=max`)
  assert.equal(d.json.urls.original, `${d.json.asset.url}?original=1`) // the original stays uncropped (QQ: ?original=1; the plain URL is optimized)
  assert.equal(d.json.urls.optimized, d.json.asset.url)
  // GROQ sees the defaults on the dereferenced asset.
  const q = await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent(`*[_id == "${id}"][0]{hotspot, crop}`)}`, { token: reader })
  assert.deepEqual(q.json.result.crop, { top: 0, bottom: 0.1, left: 0, right: 0 })
  // Validation: out-of-range values, empty crops, file assets.
  for (const body of [{ hotspot: { x: 2, y: 0.5 } }, { hotspot: 'centre' }, { crop: { left: 0.6, right: 0.5 } }, { crop: { top: -0.1 } }]) {
    const bad = await call('PATCH', at, { token: writer, body })
    assert.equal(bad.status, 400, JSON.stringify(body))
    assert.equal(bad.json.error.code, 'invalid_asset_field')
    assert.ok(bad.json.error.hint)
  }
  const onFile = await call('PATCH', `/p/${pid}/v1/assets/production/${ids.pdf}`, { token: writer, body: { hotspot: { x: 0.5, y: 0.5 } } })
  assert.equal(onFile.json.error.code, 'invalid_asset_field')
  // Denied: read-only tokens, other datasets.
  assert.equal((await call('PATCH', at, { token: reader, body: { hotspot: null } })).status, 403)
  assert.equal((await call('PATCH', at, { token: otherDs, body: { hotspot: null } })).status, 403)
  // MCP: update_assets sets and clears them.
  const m = await tool(writer, 'update_assets', { ids: [id], set: { hotspot: { x: 0.25, y: 0.25, width: 0.2, height: 0.2 }, crop: null } })
  assert.equal(m.isError, false, JSON.stringify(m.data))
  assert.deepEqual(m.data.asset.hotspot, { x: 0.25, y: 0.25, width: 0.2, height: 0.2 })
  assert.equal(m.data.asset.crop, undefined)
  const cleared = await call('PATCH', at, { token: writer, body: { hotspot: null } })
  assert.equal(cleared.json.asset.hotspot, undefined)
  assert.match((await call('GET', at, { token: reader })).json.urls.presets.thumbnail, /\?w=400&h=400&fit=crop&auto=format$/)
  assert.equal((await call('DELETE', at, { token: writer })).status, 200)
})

test('TES-233: options.maxSize is enforced on upload (?maxSize) and by validation', async () => {
  const cur = (await call('GET', `/v1/projects/${pid}/schema`)).json.schema
  const types = [...cur.types.filter((t: any) => t.name !== 'limited'), { name: 'limited', type: 'document', fields: [
    { name: 'photo', type: 'image', options: { maxSize: 2000 } }, { name: 'doc', type: 'file', options: { maxSize: 2000 } },
    { name: 'photos', type: 'array', of: [{ type: 'image', options: { maxSize: 2000 } }], options: { layout: 'grid' } },
  ] }]
  const put = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types } } })
  assert.equal(put.status, 200, put.text)
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [...types.slice(0, -1), { name: 'bad', type: 'document', fields: [{ name: 'p', type: 'image', options: { maxSize: 'big' } }] }] } } })).status, 422)
  const big = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#000', noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).png().toBuffer()
  assert.ok(big.length > 2000)
  // Upload with the field's limit: refused with a machine-readable error before anything is stored.
  const refused = await call('POST', `/p/${pid}/v1/assets/images/production?filename=big.png&maxSize=2000`, { token: writer, raw: big })
  assert.equal(refused.status, 413)
  assert.equal(refused.json.error.code, 'asset_too_large')
  assert.equal(refused.json.error.details.maxSize, 2000)
  assert.ok(refused.json.error.hint)
  const form = new FormData()
  form.set('file', new Blob([big], { type: 'image/png' }), 'big.png')
  const multi = await call('POST', `/p/${pid}/v1/assets/images/production?maxSize=2000`, { token: writer, raw: form })
  assert.equal(multi.json.error.code, 'asset_too_large')
  assert.equal((await call('POST', `/p/${pid}/v1/assets/images/production?maxSize=-1`, { token: writer, raw: big })).status, 400)
  // Without the limit the upload works; a document that uses the asset fails validation with asset_too_large.
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?filename=big.png`, { token: writer, raw: big })
  assert.equal(up.status, 201, up.text)
  const small = await call('POST', `/p/${pid}/v1/assets/images/production?filename=small.png&maxSize=2000`, { token: writer, raw: await sharp({ create: { width: 4, height: 4, channels: 3, background: '#f00' } }).png().toBuffer() })
  assert.equal(small.status, 201, small.text)
  const v = await call('POST', `/p/${pid}/v1/data/validate/production`, { token: writer, body: { documents: [{ _id: 'lim1', _type: 'limited', photo: up.json.document._id, photos: [small.json.document._id, up.json.document._id] }] } })
  assert.equal(v.status, 200, v.text)
  const issues = v.json.results[0].errors.filter((i: any) => i.code === 'asset_too_large')
  assert.deepEqual(issues.map((i: any) => i.path).sort(), ['photo.asset', 'photos[1].asset'])
  assert.match(issues[0].message, /at most 2 KB/)
  const ok = await call('POST', `/p/${pid}/v1/data/validate/production`, { token: writer, body: { documents: [{ _id: 'lim2', _type: 'limited', photo: small.json.document._id }] } })
  assert.equal(ok.json.results[0].errors.length, 0, JSON.stringify(ok.json.results[0].errors))
  // Agents see the limit in the schema digest.
  assert.match((await call("GET", `/p/${pid}/v1/llms.txt`, { token: reader })).text, /image ≤2 KB/)
})

test('replace: new asset, inherited metadata, references repointed (scope all and drafts)', async () => {
  const dry = await call('POST', `/p/${pid}/v1/assets/production/${ids.jpg}/replace?dryRun=1`, { token: writer, raw: await png(80, 60, '#abcdef') })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual(dry.json.documents.map((x: any) => x.id).sort(), ['drafts.p1', 'p1'])
  assert.equal(dry.json.aspectRatioChanged, false)
  // Identical bytes are refused.
  const jpgDoc = (await call('GET', `/p/${pid}/v1/assets/production/${ids.jpg}`, { token: writer })).json.asset
  const same = await call('GET', `${new URL(jpgDoc.url).pathname}?original=1`, { noAuth: true })
  assert.equal((await call('POST', `/p/${pid}/v1/assets/production/${ids.jpg}/replace`, { token: writer, raw: Buffer.from(same.bytes) })).json.error.code, 'replace_same_file')
  // Files cannot replace images.
  assert.equal((await call('POST', `/p/${pid}/v1/assets/production/${ids.jpg}/replace`, { token: writer, raw: pdf() })).status, 415)

  await call('PATCH', `/p/${pid}/v1/assets/production/${ids.jpg}`, { token: writer, body: { altText: 'Camera test', tags: ['camera'] } })
  const r = await call('POST', `/p/${pid}/v1/assets/production/${ids.jpg}/replace?filename=camera-v2.png&deleteOld=1`, { token: writer, raw: await png(80, 60, '#abcdef') })
  assert.equal(r.status, 201, r.text)
  const next = r.json.asset
  assert.equal(next.altText, 'Camera test')
  assert.deepEqual(next.tags, ['camera'])
  assert.equal(next.replaces, undefined, 'TES-545: deleteOld removed the old file, and the chain closes over it')
  assert.equal(next.originalFilename, 'camera-v2.png')
  assert.equal(r.json.deletedOld, true)
  const refs = await call('GET', `/p/${pid}/v1/data/query/production?perspective=raw&query=${encodeURIComponent('*[_type == "post"]{_id, "ref": cover.asset._ref}')}`, { token: writer })
  assert.deepEqual(refs.json.result.map((x: any) => x.ref), [next._id, next._id])
  assert.equal((await call('GET', `/p/${pid}/v1/assets/production/${ids.jpg}`, { token: writer })).status, 404)

  // scope "drafts": published stays, a draft carries the new file; the old asset is kept and marked.
  await call('POST', `/p/${pid}/v1/data/actions/production`, { token: writer, body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'p2', attributes: { _type: 'post', title: 'Two', gallery: [{ _type: 'image', _key: 'k1', asset: { _type: 'reference', _ref: ids['c.png'] } }] } }, { actionType: 'sanity.action.document.publish', publishedId: 'p2' }] } })
  const r2 = await call('POST', `/p/${pid}/v1/assets/production/${ids['c.png']}/replace?scope=drafts&deleteOld=1`, { token: writer, raw: await png(200, 50, '#0000fe') })
  assert.equal(r2.status, 201, r2.text)
  assert.equal(r2.json.deletedOld, false)
  const p2 = await call('GET', `/p/${pid}/v1/data/query/production?perspective=raw&query=${encodeURIComponent('*[_id in ["p2", "drafts.p2"]]{_id, "ref": gallery[0].asset._ref}')}`, { token: writer })
  const byId = Object.fromEntries(p2.json.result.map((x: any) => [x._id, x.ref]))
  assert.equal(byId.p2, ids['c.png'])
  assert.equal(byId['drafts.p2'], r2.json.newId)
  assert.equal((await call('GET', `/p/${pid}/v1/assets/production/${ids['c.png']}`, { token: writer })).json.replacedBy, r2.json.newId)
  // A token that cannot publish cannot repoint published documents.
  const drafter = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'drafter', permissions: ['content:read', 'content:write', 'assets:write'] } })).json.secret
  const denied = await call('POST', `/p/${pid}/v1/assets/production/${next._id}/replace`, { token: drafter, raw: await png(80, 60, '#0000fd') })
  assert.equal(denied.status, 403, denied.text)
  // TES-547: refused before the upload, so no file is left behind; the hint names scope "drafts".
  assert.equal(denied.json.error.details.required, 'content:publish')
  assert.match(denied.json.error.hint, /scope "drafts"/)
  const ok = await call('POST', `/p/${pid}/v1/assets/production/${next._id}/replace?scope=drafts`, { token: drafter, raw: await png(80, 60, '#0000fd') })
  assert.equal(ok.status, 201, ok.text)
  assert.deepEqual(ok.json.documents.map((x: any) => x.id), ['drafts.p1'])
})

test('bulk update of tags, bulk delete with usage check, ZIP download', async () => {
  const tag = await call('POST', `/p/${pid}/v1/assets/production/bulk`, { token: writer, body: { action: 'update', ids: [ids.pdf, ids.wav], addTags: ['press'] } })
  assert.equal(tag.status, 200, tag.text)
  assert.equal((await call('GET', `/p/${pid}/v1/assets/production?tag=press`, { token: reader })).json.total, 2)
  await call('POST', `/p/${pid}/v1/assets/production/bulk`, { token: writer, body: { action: 'update', ids: [ids.wav], removeTags: ['PRESS'] } })
  assert.equal((await call('GET', `/p/${pid}/v1/assets/production?tag=press`, { token: reader })).json.total, 1)
  // One way to tag: update's addTags and removeTags (no separate tag and untag actions).
  const old = await call('POST', `/p/${pid}/v1/assets/production/bulk`, { token: writer, body: { action: 'tag', ids: [ids.wav], tags: ['x'] } })
  assert.equal(old.status, 400)
  assert.match(old.json.error.hint, /addTags/)

  const zip = await call('POST', `/p/${pid}/v1/assets/production/zip`, { token: reader, body: { ids: [ids.pdf, ids.wav, ids.txt] } })
  assert.equal(zip.status, 200)
  assert.equal(zip.headers.get('content-type'), 'application/zip')
  assert.deepEqual(zipEntries(zip.bytes), ['report.pdf', 'beep.wav', 'notes.txt'])

  const del = await call('POST', `/p/${pid}/v1/assets/production/bulk`, { token: writer, body: { action: 'delete', ids: [ids.pdf, ids.txt] } })
  assert.deepEqual(del.json.deleted, [ids.txt])
  assert.deepEqual(del.json.blocked, [{ id: ids.pdf, referencedBy: ['p1'] }])
  assert.equal((await call('GET', `/p/${pid}/v1/assets/production/${ids.txt}`, { token: reader })).status, 404)
})

test('thumbnails: re-encoded WebP for file assets, served from the CDN', async () => {
  const t = await call('PUT', `/p/${pid}/v1/assets/production/${ids.wav}/thumbnail?duration=5`, { token: writer, raw: await png(1200, 900) })
  assert.equal(t.status, 200, t.text)
  const thumb = t.json.asset.metadata.thumbnail
  assert.deepEqual([thumb.width, thumb.height], [640, 480])
  assert.equal(t.json.asset.metadata.duration, 2) // the server's value is kept
  const served = await call('GET', new URL(thumb.url).pathname, { noAuth: true })
  assert.equal(served.headers.get('content-type'), 'image/webp')
  assert.equal(sniff(served.bytes), 'image/webp')
  assert.equal((await call('PUT', `/p/${pid}/v1/assets/production/${ids.wav}/thumbnail`, { token: writer, raw: enc('<svg/>') })).status, 415)
  assert.equal((await call('PUT', `/p/${pid}/v1/assets/production/${ids['a.png']}/thumbnail`, { token: writer, raw: await png(4, 4) })).status, 400)
})

test('MCP media tools', async () => {
  // TES-546: the folder tools are tested in test/media-folders.test.ts.
  const names = (r: Res) => r.json.result.tools.filter((t: any) => /^(list|get|update|replace|delete)_asset/.test(t.name) && !t.name.includes('folder')).map((t: any) => t.name).sort()
  const listed = await call('POST', '/mcp?toolsets=all', { token: reader, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.deepEqual(names(listed), ['get_asset', 'list_assets']) // write tools are hidden from a read-only token
  const all = await call('POST', '/mcp?toolsets=all', { token: writer, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.deepEqual(names(all), ['delete_assets', 'get_asset', 'list_assets', 'replace_asset', 'update_assets']) // TES-542; 0.121: one update_assets
  const byName = Object.fromEntries(all.json.result.tools.map((t: any) => [t.name, t]))
  assert.equal(byName.list_assets.annotations.readOnlyHint, true)
  assert.equal(byName.update_assets.annotations.destructiveHint, true)
  assert.equal(byName.replace_asset.annotations.destructiveHint, true)
  assert.ok(byName.replace_asset.inputSchema.properties.confirm)

  const today = new Date().toISOString().slice(0, 10)
  const l = await tool(reader, 'list_assets', { kind: ['pdf', 'audio'], from: today, to: today, sort: 'name' })
  assert.equal(l.isError, false, JSON.stringify(l.data))
  assert.deepEqual(l.data.assets.map((a: any) => a.filename), ['beep.wav', 'report.pdf'])
  assert.equal(l.data.assets[1].pages, 4)
  assert.equal(l.data.assets[0].duration, 2)
  assert.equal((await tool(reader, 'list_assets', { from: '2000-01-01', to: '2000-12-31' })).data.total, 0)
  // TES-539: page / pageSize / sort / order; the old offset and limit are unknown arguments now.
  const pg = await tool(reader, 'list_assets', { kind: ['pdf', 'audio'], sort: 'name', order: 'desc', pageSize: 1, page: 2 })
  assert.deepEqual([pg.data.assets.map((a: any) => a.filename), pg.data.page, pg.data.pageSize, pg.data.total, pg.data.pages, pg.data.sort, pg.data.order], [['beep.wav'], 2, 1, 2, 2, 'name', 'desc'])
  for (const old of [{ offset: 1 }, { limit: 1 }]) assert.equal((await tool(reader, 'list_assets', old)).isError, true, JSON.stringify(old))
  // TES-648: the 0.2 alias kind "file" is gone (an unknown kind); "image" still means raster and vector.
  assert.equal((await tool(reader, 'list_assets', { kind: 'file' })).isError, true)
  const g = await tool(reader, 'get_asset', { id: ids.pdf })
  assert.equal(g.data.usage.documents[0].id, 'p1')
  assert.equal(g.data.asset.metadata.lqip, undefined)
  assert.equal((await tool(reader, 'update_assets', { ids: [ids.pdf], set: { title: 'x' } })).isError, true)
  const u = await tool(writer, 'update_assets', { ids: [ids.wav], set: { altText: null, title: 'Beep', tags: ['sound'] } })
  assert.equal(u.data.asset.title, 'Beep')
  const noConfirm = await tool(writer, 'replace_asset', { id: ids.pdf, source: { base64: pdf({ pages: 9 }).toString('base64') } })
  assert.equal(noConfirm.data.error.code, 'confirmation_required')
  const dry = await tool(writer, 'replace_asset', { id: ids.pdf, source: { base64: pdf({ pages: 9 }).toString('base64') }, dryRun: true })
  assert.deepEqual(dry.data.documents.map((d: any) => d.id).sort(), ['drafts.p1', 'p1'])
  const rep = await tool(writer, 'replace_asset', { id: ids.pdf, source: { base64: pdf({ pages: 9 }).toString('base64'), filename: 'report-2.pdf' }, confirm: true })
  assert.equal(rep.isError, false, JSON.stringify(rep.data))
  assert.equal(rep.data.asset.pages, 9)
  const brochure = await call('GET', `/p/${pid}/v1/data/query/production?perspective=raw&query=${encodeURIComponent('*[_id == "p1"][0].brochure.asset._ref')}`, { token: writer })
  assert.equal(brochure.json.result, rep.data.newId)
  // Deleting goes through call_api (DELETE needs confirm); the route keeps its reference check.
  const del = (id: string) => tool(writer, 'call_api', { method: 'DELETE', path: `/p/${pid}/v1/assets/production/${id}`, confirm: true })
  assert.equal((await tool(writer, 'call_api', { method: 'DELETE', path: `/p/${pid}/v1/assets/production/${ids.wav}` })).data.error.code, 'confirmation_required')
  const used = await del(rep.data.newId)
  assert.equal(used.data.error.code, 'reference_integrity')
  assert.equal((await del(ids.wav)).isError, false)
})
