// 0.21 (WS-W): manifest listing detail (tools, network.purposes, instanceOnlyOptions, llm, test) and the first-party
// author. The `separe` GitHub account (without "cms") is a stranger's; our org is `separecms`: bundled manifests point to github.com/separecms/separe.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { checkManifest } from '../src/plugins/manifest.ts'

const PLUGINS = join(import.meta.dirname, '..', 'plugins')
const manifests = readdirSync(PLUGINS).map((d) => join(PLUGINS, d, 'manifest.json')).filter((f) => existsSync(f))
const base = (extra: Record<string, unknown> = {}) => ({
  manifestVersion: 1, name: 'probe', version: '1.0.0', title: 'Probe', description: 'A probe', compatibility: { separe: '>=0.18.0', pluginApi: 2 },
  options: [{ name: 'endpoint', type: 'url' }, { name: 'limit', type: 'number' }], ...extra,
})

test('no bundled manifest or package.json links to the github.com/separe organization', () => {
  assert.ok(manifests.length >= 4)
  for (const d of readdirSync(PLUGINS)) {
    for (const f of ['manifest.json', 'package.json']) {
      const file = join(PLUGINS, d, f)
      if (!existsSync(file)) continue
      const text = readFileSync(file, 'utf8')
      for (const m of text.matchAll(/github\.com\/([A-Za-z0-9_.-]+)/g)) assert.equal(m[1], 'separecms', `${d}/${f} links to github.com/${m[1]}`)
    }
  }
})

test('first-party manifests: author Jan Horecny with an https link, and they validate without warnings', () => {
  for (const name of ['seo', 'geo', 'ai-assets']) {
    const m = JSON.parse(readFileSync(join(PLUGINS, name, 'manifest.json'), 'utf8'))
    assert.deepEqual(m.author, { name: 'Jan Horecny', url: 'https://github.com/separecms/separe' }, name)
    assert.equal(JSON.parse(readFileSync(join(PLUGINS, name, 'package.json'), 'utf8')).author, 'Jan Horecny', name)
    assert.deepEqual(checkManifest(m), { errors: [], warnings: [] }, name)
    // Every MCP tool the manifest lists has a human title.
    for (const t of m.provides.mcpTools ?? []) assert.ok(m.tools?.[t]?.title, `${name}: ${t} has no title`)
  }
})

test('author.url: only https is shown (a warning otherwise)', () => {
  assert.match(checkManifest(base({ author: { name: 'X', url: 'http://x.test' } })).warnings.join(), /author\.url should be an https URL/)
  assert.deepEqual(checkManifest(base({ author: { name: 'X', url: 'https://x.test' } })).warnings, [])
})

test('tools, network.purposes, instanceOnlyOptions, llm and test are validated', () => {
  assert.deepEqual(checkManifest(base({ tools: { probe_run: { title: 'Run', description: 'Runs' } }, llm: 'optional', instanceOnlyOptions: ['limit'],
    network: { outbound: true, hosts: ['api.example.com'], optionHosts: ['endpoint'], purposes: { 'api.example.com': 'The API', endpoint: 'A gateway' } },
    test: { route: 'GET /plugins/probe/:pid/status', title: 'Check' } })), { errors: [], warnings: [] })
  const bad = checkManifest(base({ tools: { probe_run: { description: 'no title' } }, llm: 'maybe', instanceOnlyOptions: ['nope'],
    network: { hosts: ['api.example.com'], purposes: { 'api.example.com': 7 } }, test: { route: 'POST /plugins/probe/:pid/run' } })).errors.join(' | ')
  for (const re of [/tools must map/, /llm must be/, /instanceOnlyOptions names unknown option\(s\): nope/, /network\.purposes must map/, /test\.route must be a GET route/]) assert.match(bad, re)
  assert.match(checkManifest(base({ test: { route: 'GET /plugins/other/:pid/status' } })).errors.join(), /test\.route must be under \/plugins\/probe\//)
  assert.match(checkManifest(base({ network: { hosts: ['a.example.com'], purposes: { 'b.example.com': 'x' } } })).warnings.join(), /network\.purposes names b\.example\.com/)
  assert.match(checkManifest(base({ provides: { mcpTools: ['probe_a'] }, tools: { probe_b: { title: 'B' } } })).warnings.join(), /tools describes probe_b/)
})

test('TES-471: the compatibility.separe minimum of each first-party plugin covers the core features it uses', () => {
  // The oldest Separe with each feature (docs/reference/plugin-api.md, "Later Separe versions add to API 2"). A feature
  // a plugin checks for before using it (`typeof api.clientIp === 'function'`) is optional and not listed here.
  const FEATURES: { since: string; what: string; uses: (m: any, src: string) => boolean }[] = [
    { since: '0.20.0', what: 'ctx.schema / ctx.llm.action', uses: (_m, s) => /ctx\.schema\b|\.llm\.action\(/.test(s) },
    { since: '0.30.0', what: 'ctx.siteOptions / calls', uses: (m, s) => /ctx\.siteOptions\b/.test(s) || Array.isArray(m.calls) },
    { since: '0.32.0', what: 'ctx.actor.label / DataTable / Sheet', uses: (_m, s) => /actor\??\.label|\bDataTable\b|\bSheetContent\b|useTableState/.test(s) },
    { since: '0.44.0', what: 'typeOptions / ctx.cacheDir / ctx.publicUrl', uses: (_m, s) => /\btypeOptions\b|ctx\.cacheDir|ctx\.publicUrl/.test(s) },
    { since: '0.54.0', what: 'PrivateBadge / useStructureTypes / routedTypes', uses: (_m, s) => /PrivateBadge|PrivateIcon|useStructureTypes|TypeTreeList|routedTypes/.test(s) },
    { since: '0.55.0', what: "permission: 'public'", uses: (_m, s) => /api\.context\([^)]*'public'/.test(s) },
    { since: '0.58.0', what: 'manifest settings screens', uses: (m) => Array.isArray(m.settings) },
    { since: '0.59.0', what: 'manifest about / settings preview / settingsPreview', uses: (m, s) => m.about !== undefined || (Array.isArray(m.settings) && m.settings.some((p: any) => p?.preview !== undefined)) || /\bsettingsPreview\b/.test(s) },
  ]
  const num = (v: string) => v.split('.').map(Number).reduce((a, x) => a * 1000 + x, 0)
  const sources = (dir: string): string => readdirSync(dir, { withFileTypes: true }).map((e) => {
    if (e.name === 'node_modules' || e.name.startsWith('.')) return ''
    const p = join(dir, e.name)
    return e.isDirectory() ? sources(p) : /\.(js|mjs|jsx)$/.test(e.name) ? readFileSync(p, 'utf8') : ''
  }).join('\n')
  for (const file of manifests) {
    const m = JSON.parse(readFileSync(file, 'utf8'))
    const min = /^>=(\d+\.\d+\.\d+)/.exec(m.compatibility?.separe ?? '')?.[1]
    assert.ok(min, `${m.name}: compatibility.separe starts with ">=x.y.z"`)
    const src = sources(join(file, '..'))
    for (const f of FEATURES) if (f.uses(m, src)) assert.ok(num(min!) >= num(f.since), `${m.name} uses ${f.what} (Separe ${f.since}) but declares ${m.compatibility.separe}`)
  }
})
