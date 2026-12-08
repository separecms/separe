// 0.31 (TES-356): plugin icons: a lucide name or a relative .svg file in the plugin, sanitized and inlined as a data URL.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkManifest } from '../src/plugins/manifest.ts'
import { checkIconSvg, iconFormProblem, ICON_MAX_BYTES, resolvePluginIcon } from '../src/plugins/icon.ts'
import { securityHarness } from './security-helpers.ts'

const ROOT = join(import.meta.dirname, '..')
const ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h16"/></svg>'
const enc = (s: string) => new TextEncoder().encode(s)
const decode = (url: string) => Buffer.from(url.replace(/^data:image\/svg\+xml;base64,/, ''), 'base64').toString('utf8')
const tmp = mkdtempSync(join(tmpdir(), 'separe-icons-'))
after(() => rmSync(tmp, { recursive: true, force: true }))

const manifest = (icon: unknown) => ({ manifestVersion: 1, name: 'probe', version: '1.0.0', title: 'Probe', description: 'A probe', compatibility: { separe: '>=0.18.0', pluginApi: 2 }, icon })

test('manifest icon: a lucide name or a relative .svg path inside the plugin', () => {
  for (const ok of ['Search', 'file-text', './icon.svg', 'icon.svg', 'assets/icon.svg']) assert.deepEqual(checkManifest(manifest(ok)), { errors: [], warnings: [] }, ok)
  for (const bad of ['../icon.svg', './a/../../icon.svg', '/etc/icon.svg', 'https://evil.test/icon.svg', 'data:image/svg+xml,<svg/>', './icon.png', 'C:\\icon.svg', 'file:///icon.svg']) {
    assert.match(checkManifest(manifest(bad)).errors.join(), /icon must be a lucide icon name .* or a relative path to an \.svg file/, bad)
  }
  assert.match(checkManifest(manifest('not a name!')).warnings.join(), /is not a lucide icon name/)
  assert.match(checkManifest(manifest(7)).errors.join(), /icon must be a string/)
  assert.deepEqual(iconFormProblem('Rocket'), {})
})

test('a plain stroke icon is accepted and inlined as a base64 SVG data URL', () => {
  const r = checkIconSvg(enc(ICON), './icon.svg')
  assert.equal(r.warning, undefined)
  assert.equal(r.icon, './icon.svg')
  assert.match(r.iconUrl!, /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/)
  assert.match(decode(r.iconUrl!), /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"[^>]* viewBox="0 0 24 24"/)
})

test('unsafe or malformed icons are refused (default icon, a warning)', () => {
  const cases: [string, RegExp][] = [
    [ICON.replace('</svg>', '<script>alert(1)</script></svg>'), /<script>/],
    [ICON.replace('<svg ', '<svg onload="alert(1)" '), /onload=/],
    [ICON.replace('<path d="M4 12h16"/>', '<use href="https://evil.test/sprite.svg#a"/>'), /external reference/],
    [ICON.replace('<path d="M4 12h16"/>', '<image href="https://evil.test/track.png" width="1" height="1"/>'), /external reference/],
    [ICON.replace('<path d="M4 12h16"/>', '<path d="M4 12h16" style="fill:url(https://evil.test/x)"/>'), /external reference/],
    [ICON.replace('<path d="M4 12h16"/>', '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>'), /foreignObject/],
    [ICON.replace('<path d="M4 12h16"/>', '<a href="javascript:alert(1)"><path d="M4 12h16"/></a>'), /<a>/],
    [ICON.replace('</svg>', ''), /Malformed SVG/],
    ['<html><body>not svg</body></html>', /no <svg> root|not used/],
    [ICON.replace(' viewBox="0 0 24 24"', ''), /needs a viewBox/],
    [ICON.replace('</svg>', `<!--${'x'.repeat(ICON_MAX_BYTES)}--></svg>`), /over the 8192-byte limit/],
  ]
  for (const [svg, re] of cases) {
    const r = checkIconSvg(enc(svg), './icon.svg')
    assert.equal(r.iconUrl, null, svg.slice(0, 120))
    assert.match(r.warning ?? '', /^icon \.\/icon\.svg was not used: /)
    assert.match(r.warning!, re, svg.slice(0, 120))
  }
})

test('icon files: missing, outside the plugin folder (.., symlink) and lucide names', () => {
  const dir = join(tmp, 'plugin')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(tmp, 'secret.svg'), ICON)
  writeFileSync(join(dir, 'icon.svg'), ICON)
  symlinkSync(join(tmp, 'secret.svg'), join(dir, 'link.svg'))
  assert.match(resolvePluginIcon('./icon.svg', dir).iconUrl!, /^data:image\/svg\+xml;base64,/)
  assert.deepEqual(resolvePluginIcon('Search', dir), { icon: 'Search', iconUrl: null })
  assert.deepEqual(resolvePluginIcon(undefined, dir), { icon: null, iconUrl: null })
  assert.match(resolvePluginIcon('./missing.svg', dir).warning!, /does not exist/)
  assert.match(resolvePluginIcon('./link.svg', dir).warning!, /outside the plugin folder/)
  assert.equal(resolvePluginIcon('../secret.svg', dir).iconUrl, null)
  assert.match(resolvePluginIcon('../secret.svg', dir).warning!, /relative path to an \.svg file inside the plugin/)
  assert.match(resolvePluginIcon('./icon.svg', null).warning!, /plugin folder is unknown/)
  assert.match(resolvePluginIcon(new URL('https://evil.test/icon.svg'), dir).warning!, /must be a file URL/)
  assert.match(resolvePluginIcon(pathToFileURL(join(dir, 'icon.svg')), null).iconUrl!, /^data:/)
})

const FIRST_PARTY = ['plugins/seo', 'plugins/geo', 'plugins/ai-assets', 'plugins/seo-insights', 'examples/plugins/reading-time', 'examples/plugins/color-palette',
  'examples/plugins/automation-step-example', 'e2e/support/plugins/pt-blocks-example', 'e2e/support/plugins/studio-points-example']

test('every plugin in the repository has its own icon.svg that passes the check, and no two are alike', () => {
  const seen = new Map<string, string>()
  for (const d of FIRST_PARTY) {
    const file = join(ROOT, d, 'icon.svg')
    assert.ok(existsSync(file), `${d}/icon.svg`)
    const bytes = readFileSync(file)
    const r = checkIconSvg(bytes, './icon.svg')
    assert.equal(r.warning, undefined, `${d}: ${r.warning}`)
    const text = bytes.toString('utf8')
    assert.match(text, /viewBox="0 0 24 24"/, d)
    assert.match(text, /stroke-width="2"/, d)
    assert.ok(!seen.has(text), `${d} has the same icon as ${seen.get(text)}`)
    seen.set(text, d)
    const manifestFile = join(ROOT, d, 'manifest.json')
    if (existsSync(manifestFile)) assert.equal(JSON.parse(readFileSync(manifestFile, 'utf8')).icon, './icon.svg', d)
    else assert.match(readFileSync(join(ROOT, d, 'index.js'), 'utf8'), /icon: new URL\('\.\/icon\.svg', import\.meta\.url\)/, d)
  }
})

test('the catalog and the project plugin list carry the custom icon; a refused icon falls back with a warning', async () => {
  const good = join(tmp, 'good'), bad = join(tmp, 'bad'), withManifest = join(tmp, 'manifested')
  for (const d of [good, bad, withManifest]) mkdirSync(d, { recursive: true })
  writeFileSync(join(good, 'icon.svg'), ICON)
  writeFileSync(join(bad, 'icon.svg'), ICON.replace('<svg ', '<svg onload="alert(1)" '))
  writeFileSync(join(withManifest, 'icon.svg'), ICON.replace('M4 12h16', 'M12 4v16'))
  writeFileSync(join(withManifest, 'manifest.json'), JSON.stringify({ ...manifest('./icon.svg'), name: 'icon-manifest' }))
  writeFileSync(join(withManifest, 'index.js'), "export default { name: 'icon-manifest', version: '1.0.0', title: 'Icon manifest' }\n")
  const h = await securityHarness({}, { plugins: [
    { name: 'icon-good', version: '1.0.0', title: 'Good icon', icon: pathToFileURL(join(good, 'icon.svg')) },
    { name: 'icon-bad', version: '1.0.0', title: 'Bad icon', icon: pathToFileURL(join(bad, 'icon.svg')) },
    { name: 'icon-lucide', version: '1.0.0', title: 'Lucide icon', icon: 'Rocket' },
    join(withManifest, 'index.js'),
  ] })
  try {
    assert.deepEqual(h.app.plugins.loadErrors, [])
    const cat = (await h.call('GET', '/v1/plugins/catalog')).json.plugins as any[]
    const by = (n: string) => cat.find((p) => p.name === n)
    assert.equal(by('icon-good').icon, './icon.svg')
    assert.match(by('icon-good').iconUrl, /^data:image\/svg\+xml;base64,/)
    assert.equal(decode(by('icon-good').iconUrl).includes('M4 12h16'), true)
    assert.equal(by('icon-bad').iconUrl, null)
    assert.ok(by('icon-bad').warnings.some((w: string) => /icon \.\/icon\.svg was not used: .*onload=/.test(w)), by('icon-bad').warnings.join())
    assert.deepEqual([by('icon-lucide').icon, by('icon-lucide').iconUrl], ['Rocket', null])
    assert.equal(decode(by('icon-manifest').iconUrl).includes('M12 4v16'), true)
    // First-party plugins, loaded (seo) or only bundled (ai-assets), show their own icon.
    for (const n of ['seo', 'ai-assets']) assert.match(by(n)?.iconUrl ?? '', /^data:image\/svg\+xml;base64,/, n)
    const raw = (await h.call('GET', '/v1/plugins/catalog')).text
    assert.ok(!raw.includes(tmp) && !raw.includes(ROOT), 'no absolute paths in the catalog')
    const list = (await h.call('GET', `/v1/projects/${h.pid}/plugins`)).json.plugins as any[]
    assert.match(list.find((p) => p.name === 'icon-good').iconUrl, /^data:image\/svg\+xml;base64,/)
    assert.equal(list.find((p) => p.name === 'icon-bad').iconUrl, null)
    // MCP: agents get the declared icon, not the data URL.
    const token = await h.token(['content:read', 'admin'])
    const r = (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_plugin_catalog', arguments: { name: 'icon-good' } } } })).json
    const data = JSON.parse(r.result.content[0].text)
    assert.equal(data.plugins[0].icon, './icon.svg')
    assert.equal('iconUrl' in data.plugins[0], false)
  } finally { h.cleanup() }
})
