// WS-S S-41: bypass attempts against the WS-P SVG sanitizer (src/media/svg.ts). The sanitizer re-serializes from an
// allow-list; whatever an attacker sends, the output must not run script, navigate, or fetch anything external.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sanitizeSvg } from '../src/media/svg.ts'

const enc = (s: string) => new TextEncoder().encode(s)
const wrap = (inner: string, rootAttrs = '') => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="10" height="10"${rootAttrs}>${inner}</svg>`
/** Sanitize; a 415 (rejected as malformed) is as safe as a clean result. */
function clean(svg: string): string | null {
  try { return sanitizeSvg(enc(svg)).svg } catch (e: any) { if (e.code === 'invalid_svg') return null; throw e }
}
function assertSafe(out: string | null, label: string) {
  if (out === null) return
  const lower = out.toLowerCase()
  assert.doesNotMatch(lower, /<script|<foreignobject|<iframe|<embed|<object|<html|<body|<a[\s>]/, `${label}: dangerous element\n${out}`)
  assert.doesNotMatch(lower, /\son[a-z]+\s*=/, `${label}: event handler\n${out}`)
  assert.doesNotMatch(lower, /javascript:|vbscript:|data:text\/html|data:image\/svg/, `${label}: dangerous URL\n${out}`)
  assert.doesNotMatch(lower, /(href|xlink:href)="(?!#)(?!data:image\/(png|jpe?g|gif|webp);base64,)/, `${label}: external href\n${out}`)
  assert.doesNotMatch(lower, /url\((?!#)/, `${label}: external url()\n${out}`)
  assert.doesNotMatch(lower, /@import|expression\(|-moz-binding|behavior:|image-set\(/, `${label}: CSS fetch/script\n${out}`)
  assert.doesNotMatch(lower, /<!doctype|<!entity|<\?xml-stylesheet/, `${label}: declarations\n${out}`)
  assert.doesNotMatch(lower, /attributename="(on|href|xlink:href|style)/, `${label}: animation of a dangerous attribute\n${out}`)
}

const VECTORS: [string, string][] = [
  ['plain script', wrap('<script>alert(1)</script>')],
  ['mixed-case script', wrap('<ScRiPt>alert(1)</ScRiPt>')],
  ['svg-prefixed script', wrap('<svg:script xmlns:svg="http://www.w3.org/2000/svg">alert(1)</svg:script>')],
  ['other prefix bound to SVG ns', wrap('<x:script xmlns:x="http://www.w3.org/2000/svg">alert(1)</x:script>')],
  ['default ns switched to XHTML', wrap('<g xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script><img src="x" onerror="alert(1)"/></g>')],
  ['foreignObject html', wrap('<foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><iframe src="javascript:alert(1)"/></body></foreignObject>')],
  ['CDATA script', wrap('<script><![CDATA[alert(1)]]></script>')],
  ['CDATA closing a tag in text', wrap('<text><![CDATA[</text><script>alert(1)</script>]]></text>')],
  ['onload root', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" width="1" height="1"/>'],
  ['slash before attribute', '<svg/onload=alert(1) xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>'],
  ['event handler mixed case', wrap('<rect OnClIcK="alert(1)" width="1" height="1"/>')],
  ['namespaced event handler', wrap('<rect x:onclick="alert(1)" xmlns:x="http://www.w3.org/2000/svg"/>')],
  ['use href data:svg', wrap('<use href="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+"/>')],
  ['use xlink:href external', wrap('<use xlink:href="https://evil.example/x.svg#a"/>')],
  ['image href javascript', wrap('<image href="javascript:alert(1)" width="1" height="1"/>')],
  ['image href with entity-encoded javascript', wrap('<image href="&#x6a;avascript:alert(1)"/>')],
  ['image href with tab in scheme', wrap('<image href="java&#x09;script:alert(1)"/>')],
  ['image external http', wrap('<image href="http://evil.example/track.png"/>')],
  ['a href javascript', wrap('<a href="javascript:alert(1)"><text>x</text></a>')],
  ['a xlink:href mixed case', wrap('<A XLINK:HREF="javascript:alert(1)"><text>x</text></A>')],
  ['set attributeName href', wrap('<a><set attributeName="href" to="javascript:alert(1)"/><text>x</text></a>')],
  ['animate xlink:href', wrap('<use href="#x"><animate attributeName="xlink:href" values="data:image/svg+xml,&lt;svg onload=alert(1)&gt;"/></use>')],
  ['animate attributeName entity-encoded', wrap('<use href="#x"><animate attributeName="hr&#101;f" to="#y"/></use>')],
  ['set onclick', wrap('<rect><set attributeName="onclick" to="alert(1)"/></rect>')],
  ['style expression and javascript url', wrap('<style>rect{width:expression(alert(1));background:url(javascript:alert(1))}</style>')],
  ['style @import', wrap('<style>@import "https://evil.example/x.css";</style>')],
  ['style escaped url', wrap('<style>rect{fill:\\75 rl(https://evil.example/t)}</style>')],
  ['style escaped @import', wrap('<style>@\\69mport "https://evil.example/x.css";</style>')],
  ['style image-set string', wrap('<style>rect{background:image-set("https://evil.example/t.png" 1x)}</style>')],
  ['style unterminated url at end', wrap('<style>rect{fill:url(https://evil.example/t</style>')],
  ['style attribute url', wrap('<rect style="fill:url(https://evil.example/t)"/>')],
  ['style closing tag in CDATA', wrap('<style><![CDATA[</style><script>alert(1)</script>]]></style>')],
  ['presentation attribute url', wrap('<rect fill="url(https://evil.example/t)" filter="url( \'//evil.example/f\' )"/>')],
  ['presentation attribute escaped url', wrap('<rect fill="\\75 rl(https://evil.example/t)"/>')],
  ['xml-stylesheet PI', '<?xml-stylesheet href="https://evil.example/x.xsl" type="text/xsl"?>' + wrap('')],
  ['DOCTYPE entity expansion', '<!DOCTYPE svg [<!ENTITY x "<script>alert(1)</script>">]>' + wrap('<text>&x;</text>')],
  ['external entity', '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>' + wrap('<text>&xxe;</text>')],
  ['encoded tag in text', wrap('<text>&lt;script&gt;alert(1)&lt;/script&gt;</text>')],
  ['xml:base', wrap('<g xml:base="javascript:alert(1)//"><use href="#a"/></g>')],
  ['iframe via unknown element', wrap('<iframe src="javascript:alert(1)"></iframe>')],
  ['handler hidden by quote tricks', wrap('<rect x=\'"\' onclick="alert(1)"/>')],
  ['unterminated tag', wrap('<rect onclick="alert(1)"')],
  ['nested svg with handler', wrap('<svg onload="alert(1)"><rect/></svg>')],
  ['feImage external', wrap('<filter id="f"><feImage href="https://evil.example/x.png"/></filter>')],
  ['UTF-16 encoded script', ''],
]

test('SVG sanitizer: every bypass vector comes out harmless (or is rejected)', () => {
  for (const [label, svg] of VECTORS) {
    if (!svg) continue
    assertSafe(clean(svg), label)
  }
  // UTF-16 with BOM.
  const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(wrap('<script>alert(1)</script><rect onclick="x"/>'), 'utf16le')])
  try { assertSafe(sanitizeSvg(new Uint8Array(u16)).svg, 'utf-16') } catch (e: any) { assert.equal(e.code, 'invalid_svg') }
})

test('SVG sanitizer keeps legitimate content', () => {
  const out = clean(wrap('<defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/></linearGradient></defs><rect fill="url(#g)" width="10" height="10"/><use href="#g"/><style>rect{fill:url(#g)}</style><image href="data:image/png;base64,iVBORw0KGgo=" width="1" height="1"/>'))!
  assert.match(out, /fill="url\(#g\)"/)
  assert.match(out, /<use href="#g"\/>/)
  assert.match(out, /url\(#g\)/)
  assert.match(out, /data:image\/png;base64/)
})
