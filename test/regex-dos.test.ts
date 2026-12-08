// 0.94.1: untrusted bytes and HTML are scanned in linear time (TES-593 PDF metadata, TES-594 XMP credit, TES-595 SVG
// styles, TES-599 form-from-HTML, TES-600 embed pages, TES-606 Portable Text to Markdown), and per-address limits key
// IPv6 by its /64 (TES-598). Each payload below took seconds (or hours) with the old regexes; each now runs in a few
// milliseconds. The time limits are generous on purpose (slow CI machines): they catch a quadratic scan, not a slow one.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import { pdfInfo } from '../src/media/pdf.ts'
import { readCredit } from '../src/media/credit.ts'
import { sanitizeSvg } from '../src/media/svg.ts'
import { fieldsFromHtml } from '../src/forms/html.ts'
import { EmbedResolver } from '../src/media/embed.ts'
import { networkKey } from '../src/lib/rate-limit.ts'
import { ipGroup } from '../src/auth/magic-link.ts'
import { searchLimitKey } from '../src/server/routes/search.ts'
import { elements, replaceDelimited, startTags } from '../src/lib/scan.ts'
import { toMarkdown } from '../sdk/portable-text.js'

const LIMIT_MS = 1500
function timed<T>(label: string, f: () => T): T {
  const s = performance.now()
  const out = f()
  const ms = performance.now() - s
  assert.ok(ms < LIMIT_MS, `${label} took ${ms.toFixed(0)} ms`)
  return out
}
const latin1 = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'))

test('TES-593: PDF metadata of crafted files is read in linear time', () => {
  // Was 6.7 s for 36 KB (cubic XMP title regex); 360 KB here.
  const xmp = timed('pdf xmp', () => pdfInfo(latin1('%PDF-1.4\n' + '<dc:title><rdf:li>'.repeat(20_000))))
  assert.equal(xmp.version, '1.4')
  assert.equal(xmp.title, undefined)
  // /Kids [ and /Title ( loops looked up a dictionary per match (quadratic).
  timed('pdf kids', () => pdfInfo(latin1('%PDF-1.4\n<<' + '/Kids['.repeat(100_000))))
  timed('pdf kids without a dictionary', () => pdfInfo(latin1('%PDF-1.4\n' + '/Kids['.repeat(100_000))))
  timed('pdf title', () => pdfInfo(latin1('%PDF-1.4\n<<' + '/Title('.repeat(100_000))))
  timed('pdf object streams', () => pdfInfo(latin1('%PDF-1.5\n' + '<< /Type /ObjStm /Filter /FlateDecode >>\nstream\n'.repeat(20_000))))
  // The same payload inside a compressed object stream: a 1 KB upload, 3.6 MB of inflated text.
  const inner = deflateSync(Buffer.from('<dc:title><rdf:li>'.repeat(200_000), 'latin1'), { level: 9 })
  const objstm = Buffer.concat([Buffer.from(`%PDF-1.5\n1 0 obj\n<< /Type /ObjStm /Filter /FlateDecode /Length ${inner.length} >>\nstream\n`, 'latin1'), inner, Buffer.from('\nendstream\nendobj\n', 'latin1')])
  timed('pdf inflated xmp', () => pdfInfo(new Uint8Array(objstm)))
})

test('TES-593: normal PDFs keep their page count, info and XMP title', () => {
  const pdf = [
    '%PDF-1.7',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R >> endobj',
    '4 0 obj << /Type /Page /Parent 2 0 R >> endobj',
    '5 0 obj << /Title (Annual \\(2026\\) report) /Author <FEFF004A0061006E> /Producer (Writer) /CreationDate (D:20260102030405Z) >> endobj',
    'trailer << /Root 1 0 R /Info 5 0 R >>',
  ].join('\n')
  const info = pdfInfo(latin1(pdf))
  assert.equal(info.pages, 2)
  assert.equal(info.title, 'Annual (2026) report')
  assert.equal(info.author, 'Jan')
  assert.equal(info.producer, 'Writer')
  assert.equal(info.createdAt, '2026-01-02T03:04:05.000Z')
  // The info dictionary inside a compressed object stream (PDF 1.5+).
  const body = Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 7 >> << /Title (Packed) >>', 'latin1')
  const z = deflateSync(body)
  const packed = Buffer.concat([Buffer.from(`%PDF-1.5\n9 0 obj\n<< /Type /ObjStm /N 2 /First 0 /Filter /FlateDecode /Length ${z.length} >>\nstream\n`, 'latin1'), z, Buffer.from('\nendstream\nendobj\n', 'latin1')])
  const p = pdfInfo(new Uint8Array(packed))
  assert.equal(p.pages, 7)
  assert.equal(p.title, 'Packed')
  // XMP title when there is no info dictionary.
  const x = pdfInfo(latin1('%PDF-1.6\n<x:xmpmeta><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Caf&amp;e <b>bold</b></rdf:li></rdf:Alt></dc:title></x:xmpmeta>'))
  assert.equal(x.title, 'Caf&e bold')
})

test('TES-594: XMP credit is read in linear time, and normal XMP still gives the credit', () => {
  // Was 2.8 s for 516 KB of unclosed <dc:creator>.
  const xmp = Buffer.from('<x:xmpmeta>' + '<dc:creator>'.repeat(43_000))
  assert.deepEqual(timed('xmp unclosed', () => readCredit({ xmp })), {})
  timed('xmp attributes', () => readCredit({ xmp: Buffer.from('dc:creator="'.repeat(43_000)) }))
  timed('xmp tags in a value', () => readCredit({ xmp: Buffer.from('<dc:creator>' + '<<'.repeat(30_000) + '</dc:creator>') }))
  const normal = Buffer.from(`<x:xmpmeta><rdf:RDF><rdf:Description photoshop:Credit="Agency &amp; Co">
    <dc:creator><rdf:Seq><rdf:li>Jane   Doe</rdf:li></rdf:Seq></dc:creator>
    <dc:rights><rdf:Alt><rdf:li xml:lang="x-default">© 2026 Jane</rdf:li></rdf:Alt></dc:rights>
    <dc:description><rdf:Alt><rdf:li xml:lang="x-default">A <i>harbour</i> at dawn</rdf:li></rdf:Alt></dc:description>
  </rdf:Description></rdf:RDF></x:xmpmeta>`)
  assert.deepEqual(readCredit({ xmp: normal }), { creator: 'Jane Doe', copyright: '© 2026 Jane', credit: 'Agency & Co', caption: 'A harbour at dawn' })
  // XMP beyond 64 KB is not read.
  assert.deepEqual(readCredit({ xmp: Buffer.from(' '.repeat(70_000) + '<dc:creator>Late</dc:creator>') }), {})
})

const svgWith = (style: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style>${style}</style><rect width="1" height="1" style="${style.replace(/"/g, "'")}"/></svg>`)

test('TES-595: SVG styles with many unclosed url( or comments are sanitized in linear time', () => {
  // Was 47 s for 400 KB of "url(".
  const r = timed('svg url(', () => sanitizeSvg(svgWith('url('.repeat(100_000))))
  assert.ok(!/url\(/i.test(r.svg), 'no url( survives')
  timed('svg quoted url(', () => sanitizeSvg(svgWith('url("'.repeat(100_000))))
  timed('svg url( and spaces', () => sanitizeSvg(svgWith('url(' + ' '.repeat(400_000) + 'x')))
  timed('svg comments', () => sanitizeSvg(svgWith('/*'.repeat(100_000))))
})

test('TES-595: the SVG sanitizer output is unchanged, and oversized styles are refused', () => {
  const r = sanitizeSvg(svgWith('a{fill:url( "#g" )} b{fill:URL(http://evil.test/x)} /* c */ d{background:url(\'data:image/png;base64,AAAA\')} e{x:url(#a'))
  const style = /<style>([\s\S]*?)<\/style>/.exec(r.svg)![1]
  // The raster data URL passes the url() pass and is then neutralized by the unterminated-url( pass, as before.
  assert.equal(style, "a{fill:url(#g)} b{fill:none}  d{background:none('data:image/png;base64,AAAA')} e{x:none(#a")
  assert.equal(r.report.externalReferences, 6) // three in the <style>, three in the style attribute
  assert.match(sanitizeSvg(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect fill="url(#p)" stroke="url(http://x.test)"/></svg>')).svg, /fill="url\(#p\)" stroke="none"/)
  assert.throws(() => sanitizeSvg(svgWith('a{}'.repeat(800_000))), (e: { code?: string }) => e.code === 'invalid_svg')
})

test('review: <style> text split by comments, CDATA, instructions or elements is sanitized as a whole', () => {
  const style = (inner: string) => /<style>([\s\S]*?)<\/style>/.exec(sanitizeSvg(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><style>${inner}</style></svg>`)).svg)![1]
  assert.equal(style('rect{fill:u<!-- x -->rl(https://evil.example/p.svg#g)}'), 'rect{fill:none}')
  assert.equal(style('rect{fill:u<![CDATA[rl(https://evil.example/p.svg#g)]]>}'), 'rect{fill:none}')
  assert.equal(style('@imp<?x?>ort "https://evil.example/a.css";'), '')
  assert.equal(style('rect{fill:u<a>rl(https://evil.example/p.png)</a>}'), 'rect{fill:u}') // elements inside <style> are dropped
  assert.equal(style('a{fill:url(#g)}<![CDATA[ b{fill:red} ]]>'), 'a{fill:url(#g)} b{fill:red} ')
})

test('review: an unterminated url( in a presentation attribute is neutralized', () => {
  const svg = sanitizeSvg(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect fill="url(https://evil.example/p.svg#g" stroke="url(#ok)"/></svg>'))
  assert.match(svg.svg, /fill="none\(https:\/\/evil\.example\/p\.svg#g" stroke="url\(#ok\)"/)
})

test('review: PDF object streams after long whitespace, comments or an overlong /Length are still read', () => {
  const js = deflateSync(Buffer.from('1 0 << /S /JavaScript /JS (app.alert(1)) >>'))
  const stream = (gap: string, data: Buffer, length = data.length) => Buffer.concat([Buffer.from(`5 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${length} >>${gap}stream\n`), data, Buffer.from('\nendstream\nendobj\n')])
  const pdf = (...parts: Buffer[]) => new Uint8Array(Buffer.concat([Buffer.from('%PDF-1.5\n'), ...parts]))
  assert.equal(pdfInfo(pdf(stream('\n' + ' '.repeat(200) + '\n', js))).hasJavaScript, true)
  assert.equal(pdfInfo(pdf(stream('\n%' + 'x'.repeat(200) + '\n', js))).hasJavaScript, true)
  const benign = deflateSync(Buffer.from('1 0 << /Title (x) >>'))
  const second = stream('\n', js)
  assert.equal(pdfInfo(pdf(stream('\n', benign, benign.length + second.length - 30), second)).hasJavaScript, true)
  // Streams over the inflate limit count toward the budget: 300 of them (2.4 MB) no longer take most of a second.
  const bomb = deflateSync(Buffer.alloc(8 * 1048576 + 1024), { level: 9 })
  timed('pdf inflate bombs', () => pdfInfo(pdf(...Array.from({ length: 300 }, () => stream('\n', bomb)))))
})

test('TES-599: pasted form HTML with unclosed tags is read in linear time', () => {
  // Was 6.5 s for 180 KB of "<label a=\"".
  timed('label', () => fieldsFromHtml('<label a="'.repeat(18_000)))
  timed('input', () => fieldsFromHtml('<input a="'.repeat(18_000)))
  timed('labels without an end', () => fieldsFromHtml('<label>x'.repeat(25_000)))
  timed('JSX braces', () => fieldsFromHtml('<input a={ '.repeat(18_000)))
  const f = fieldsFromHtml(`<form action="/send"><label for="e">Your email</label><input id="e" type="email" name="email" required>
    <label>Topic <select name="topic"><option value="a">A</option><option>B</option></select></label>
    <input type="checkbox" name="agree" required><textarea name="msg" maxLength={500}></textarea></form>`)
  assert.equal(f.action, '/send')
  assert.deepEqual(f.fields, [
    { name: 'email', type: 'email', required: true, title: 'Your email' },
    { name: 'topic', type: 'select', options: ['a', 'B'], title: 'Topic A B' },
    { name: 'agree', type: 'boolean', required: true, consent: true, title: 'I agree that my details are stored to answer my request.' },
    { name: 'msg', type: 'text', max: 500 },
  ])
})

test('TES-600: embed pages with unclosed tags are read in linear time, and metadata is still found', async () => {
  const page = (html: string) => new EmbedResolver(async () => ({ bytes: new TextEncoder().encode(html), contentType: 'text/html' }))
  const og = '<meta property="og:title" content="The &amp; title"><meta property=og:image content=https://img.test/a.png>'
  for (const junk of ['<meta '.repeat(150_000), '<title'.repeat(150_000), '<script type="application/ld+json">'.repeat(25_000), '<meta ' + 'a'.repeat(600_000)]) {
    const s = performance.now()
    const r = await page(og + junk).resolve('https://www.linkedin.com/posts/someone_activity-1')
    assert.ok(performance.now() - s < LIMIT_MS, `embed page took ${(performance.now() - s).toFixed(0)} ms`)
    assert.equal(r.embed.thumbnailUrl, 'https://img.test/a.png')
  }
  const ld = await page('<title>Fallback</title><script type="application/ld+json">{"@type":"SocialMediaPosting","author":{"name":"Ann"},"articleBody":"Hello"}</script>')
    .resolve('https://www.linkedin.com/posts/someone_activity-2')
  assert.equal(ld.embed.authorName, 'Ann')
  assert.equal(ld.embed.text, 'Hello')
})

test('TES-606: Markdown of marked spans with long whitespace runs is linear', () => {
  const block = (text: string, marks: string[]) => [{ _type: 'block', _key: 'b', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's', text, marks }] }]
  // Was 2.8 s for 80 K characters.
  assert.equal(timed('strong', () => toMarkdown(block('a' + ' \t'.repeat(100_000) + 'b', ['strong']))).length, 200_006)
  timed('code', () => toMarkdown(block('a' + ' '.repeat(200_000) + 'b', ['code'])))
  timed('line breaks', () => toMarkdown(block('x' + '\n'.repeat(100_000) + '# y', [])))
  assert.equal(toMarkdown(block('  bold  ', ['strong'])), '**bold**')
  assert.equal(toMarkdown(block(' a `b` ', ['code'])), '`` a `b` ``')
  assert.equal(toMarkdown(block('x\n  # y\n12. z', [])), 'x  \n  \\# y  \n12\\. z')
})

test('scan helpers match the regexes they replace', () => {
  for (const s of ['a<b>c<>d<e', '<<x>>', 'no tags', '<a><b', '>x<']) {
    assert.equal(replaceDelimited(s, ' '), s.replace(/<[^>]*>/g, ' '))
    assert.equal(replaceDelimited(s, '', '<', '>', true), s.replace(/<[^>]+>/g, ''))
  }
  const html = '<A HREF=x>one</a><abbr>no</abbr><a>two</A><a>open'
  assert.deepEqual([...elements(html, 'a')].map((e) => e.inner), [...html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => m[1]))
  assert.deepEqual([...startTags('<meta a=1><metas><META b>', 'meta')].map((t) => t.attrs), [' a=1', ' b'])
})

test('TES-598: per-address limits key IPv6 by its /64', () => {
  assert.equal(networkKey('2001:db8:1:2::1'), networkKey('2001:db8:1:2:ffff:ffff:ffff:fffe'))
  assert.notEqual(networkKey('2001:db8:1:2::1'), networkKey('2001:db8:1:3::1'))
  assert.equal(networkKey('::ffff:192.0.2.7'), '192.0.2.7')
  assert.equal(networkKey('192.0.2.7'), '192.0.2.7')
  assert.equal(networkKey('local'), 'local')
  // IPv6 forms that carry one IPv4 client each are keyed per client (review).
  assert.equal(networkKey('64:ff9b::1.2.3.4'), '1.2.3.4')
  assert.notEqual(networkKey('64:ff9b::1.2.3.4'), networkKey('64:ff9b::5.6.7.8'))
  assert.equal(networkKey('::5.6.7.8'), '5.6.7.8')
  assert.equal(networkKey('2001:0:4136:e378:8000:63bf:3fff:fdd2'), '192.0.2.45') // Teredo: the client's address, inverted
  assert.notEqual(networkKey('64:ff9b:1::1.2.3.4'), networkKey('64:ff9b:1::5.6.7.8'))
  assert.notEqual(networkKey('fe80::1%en0'), networkKey('fe80::2%en0'))
  assert.equal(networkKey('::1'), '::/64')
  // One helper behind search, magic links and the rest.
  assert.equal(searchLimitKey('2001:db8:1:2::9'), networkKey('2001:db8:1:2::1'))
  assert.equal(ipGroup('2001:db8:1:2::9'), networkKey('2001:db8:1:2::1'))
})
