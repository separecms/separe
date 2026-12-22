// AA (0.21): the npm packages (scripts/pack.mjs, packages/*/package.json). `separe` is the client a website installs:
// plain JavaScript with types, zero dependencies and nothing from src/ (the engine is AGPL and ships in the server
// package; TES-495). `@separecms/server` is the server compiled to JavaScript and depends on `separe` for the SDK. One version for all. The packs below are built from this checkout
// with a stub Studio build, so the test needs no `npm run build:admin` and no network.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { build, checkLicense, checkSeparePackage, closure, codeOnly, importsOf, inSeparePackage, sdkSpecifier, spdxOf, CLIENT_PLUGIN_FILES, LICENSE_TEXTS, PACKAGES, SERVER_PACKAGES, type PackResult } from '../scripts/pack.mjs'

const root = join(import.meta.dirname, '..')
const manifest = (dir: string) => JSON.parse(readFileSync(join(root, 'packages', dir, 'package.json'), 'utf8'))
const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
/** LICENSING.md: the server is AGPL-3.0-only, the client side is MIT. */
const LICENSES: Record<string, string> = { separe: 'MIT', '@separecms/server': 'AGPL-3.0-only', 'create-separe': 'MIT' }
const text = (...p: string[]) => readFileSync(join(root, ...p), 'utf8')

describe('package manifests', () => {
  test('one version, metadata, the server pins the client', () => {
    for (const { dir, name } of PACKAGES) {
      const m = manifest(dir)
      assert.equal(m.name, name)
      assert.equal(m.version, rootPkg.version, `${name} has the repository version`)
      assert.equal(m.author, 'Jan Horecny')
      assert.equal(m.license, LICENSES[name], `${name} license (LICENSING.md)`)
      assert.equal(m.type, 'module')
      assert.equal(m.engines?.node, '>=24')
      assert.equal(m.repository?.url, 'git+https://github.com/separecms/separe.git')
      // @separecms/server ships the repository's own README.md, so it names no directory: npm resolves the relative
      // images and links of a README against repository.directory, and they live at the repository root.
      assert.equal(m.repository?.directory, dir === 'server' ? undefined : `packages/${dir}`)
      assert.equal(m.homepage, 'https://separe.dev')
      assert.equal(m.bugs?.url, 'https://github.com/separecms/separe/issues')
      assert.ok(m.keywords?.length >= 3 && m.description, `${name} has keywords and a description`)
      assert.ok(!m.private, `${name} is publishable`)
      assert.ok(Array.isArray(m.files) && m.files.length, `${name} whitelists its files`)
      for (const f of m.files) assert.ok(!/^(test|e2e|internal|data|examples|bench|changes|\.)/.test(f), `${name} files: ${f}`)
      if (name.startsWith('@')) assert.equal(m.publishConfig?.access, 'public', `${name} is a public scoped package`)
    }
    const separe = manifest('separe'), server = manifest('server')
    assert.deepEqual(separe.dependencies ?? {}, {}, 'separe has no runtime dependencies')
    for (const p of Object.keys(separe.peerDependencies ?? {})) assert.equal(separe.peerDependenciesMeta?.[p]?.optional, true, `peer ${p} is optional`)
    assert.equal(separe.peerDependencies?.hono, undefined, 'TES-528: hono is no peer of the client (only server plugins use it, and they run inside the server)')
    assert.equal(server.dependencies.separe, rootPkg.version, '@separecms/server depends on exactly this separe')
    assert.deepEqual(Object.keys(server.bin), ['separe-server'])
    assert.deepEqual(Object.keys(separe.bin), ['separe'])
  })

  test('the checkout exports the same subpaths as the separe package (plugins and tests import separe/… in the repo)', () => {
    const pub = manifest('separe').exports
    const { './package.json': _, ...published } = pub
    assert.deepEqual(Object.keys(rootPkg.exports), Object.keys(published))
    for (const [sub, target] of Object.entries(rootPkg.exports)) assert.deepEqual(published[sub], target, sub)
    // File mode and its reader are gone: neither package has ./local.
    assert.ok(!('./local' in pub), 'separe has no ./local')
    assert.ok(!('./manage' in pub), 'TES-647: no separe/manage (scripts use separe api or fetch)')
    assert.ok(!('./local' in manifest('server').exports), '@separecms/server has no ./local')
  })

  test('every server SDK import maps to a separe entry point', () => {
    const exp = manifest('separe').exports
    assert.equal(sdkSpecifier('sdk/schema.js', exp), 'separe/schema')
    assert.equal(sdkSpecifier('sdk/webhooks.js', exp), 'separe/webhooks')
    assert.throws(() => sdkSpecifier('sdk/next/revalidate.js', exp), /react-server condition only/) // TES-496
    assert.equal(sdkSpecifier('sdk/stega.js', exp), 'separe') // re-exported by sdk/index.js
    assert.throws(() => sdkSpecifier('sdk/internal/http.js', exp), /does not export/)
    assert.throws(() => sdkSpecifier('sdk/cli/tty.js', exp), /the server package ships its own copy/)
  })
})

describe('licenses (LICENSING.md)', () => {
  test('the repository is AGPL-3.0-only; the client parts carry their own MIT LICENSE', () => {
    assert.equal(rootPkg.license, 'AGPL-3.0-only')
    assert.match(text('LICENSE'), LICENSE_TEXTS['AGPL-3.0-only'])
    assert.ok(text('LICENSE').includes('END OF TERMS AND CONDITIONS'), 'the whole AGPL text')
    for (const dir of ['sdk', 'packages/separe', 'packages/create-separe', 'skills', 'examples/next-site', 'examples/plugins/color-palette', 'examples/plugins/automation-step-example', 'examples/plugins/blocks-kit']) {
      assert.match(text(dir, 'LICENSE'), LICENSE_TEXTS.MIT, `${dir}/LICENSE is MIT, (c) Jan Horecny`)
      assert.ok(text('LICENSING.md').includes(`\`${dir}/\``), `LICENSING.md lists ${dir}/`)
    }
    assert.ok(!existsSync(join(root, 'packages', 'server', 'LICENSE')), '@separecms/server takes the root LICENSE (AGPL) at pack time')
    for (const f of ['LICENSING.md', 'TRADEMARKS.md', 'CLA.md']) assert.ok(manifest('server').files.includes(f), `@separecms/server ships ${f}`)
    assert.ok(!manifest('server').files.includes('TODO.md'), '@separecms/server does not ship TODO.md')
    for (const [file, license] of [['admin/package.json', 'AGPL-3.0-only'], ['e2e/package.json', 'AGPL-3.0-only'], ['plugins/seo/package.json', 'AGPL-3.0-only'], ['examples/next-site/package.json', 'MIT']]) assert.equal(JSON.parse(text(file)).license, license, file)
  })

  test('first-party plugins are AGPL-3.0-only; of the example plugins three are MIT; package.json agrees with the manifest', () => {
    const mit = new Set(['color-palette', 'automation-step-example', 'blocks-kit'])
    for (const dir of ['plugins', 'examples/plugins']) {
      for (const name of readdirSync(join(root, dir))) {
        if (!existsSync(join(root, dir, name, 'manifest.json'))) continue
        const m = JSON.parse(text(dir, name, 'manifest.json'))
        const isMit = dir === 'examples/plugins' && mit.has(name)
        assert.equal(m.license, isMit ? 'MIT' : 'AGPL-3.0-only', `${dir}/${name}/manifest.json`)
        assert.equal(existsSync(join(root, dir, name, 'LICENSE')), isMit, `${dir}/${name}/LICENSE: only the MIT example plugins have their own`)
        if (existsSync(join(root, dir, name, 'package.json'))) assert.equal(JSON.parse(text(dir, name, 'package.json')).license, m.license, `${dir}/${name}/package.json`)
        // TES-517: the examples are not in the server's catalog (it lists plugins/ only), and none says firstParty.
        if (dir === 'examples/plugins') assert.ok(m.firstParty !== true && m.builtin !== true, `${dir}/${name}: examples are not first-party`)
      }
    }
    assert.deepEqual(readdirSync(join(root, 'examples/plugins')).sort(), ['automation-step-example', 'blocks-kit', 'color-palette', 'reading-time'])
    for (const name of mit) assert.ok(!existsSync(join(root, 'plugins', name)), `plugins/${name} moved to examples/plugins`)
    assert.ok(!existsSync(join(root, 'plugins', 'reading-time')), 'plugins/reading-time moved to examples/plugins')
  })

  test('client skills say license: MIT; server skills ship under the server license', () => {
    for (const name of readdirSync(join(root, 'skills'))) {
      if (!existsSync(join(root, 'skills', name, 'SKILL.md'))) continue
      const front = text('skills', name, 'SKILL.md').split('\n---')[0]
      const client = /^\s+audience:\s*client/m.test(front)
      assert.equal(/^license:\s*MIT$/m.test(front), client, `skills/${name}: license: MIT exactly when metadata.audience is client`)
    }
  })

  test('checkLicense: the LICENSE file must be the licence package.json names', () => {
    const dir = mkdtempSync(join(tmpdir(), 'separe-license-'))
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', license: 'AGPL-3.0-only' }))
      assert.throws(() => checkLicense(dir), /LICENSE file is missing/)
      writeFileSync(join(dir, 'LICENSE'), text('sdk', 'LICENSE'))
      assert.throws(() => checkLicense(dir), /is another licence/)
      writeFileSync(join(dir, 'LICENSE'), text('LICENSE'))
      checkLicense(dir)
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', license: 'MIT' }))
      assert.throws(() => checkLicense(dir), /is another licence/)
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', license: 'ISC' }))
      assert.throws(() => checkLicense(dir), /expected one of MIT, AGPL-3\.0-only/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('spdxOf reads the header within the first three lines', () => {
    assert.equal(spdxOf('#!/usr/bin/env node\n// SPDX-License-Identifier: MIT\nconst a = 1'), 'MIT')
    assert.equal(spdxOf('// a\n// b\n// c\n// SPDX-License-Identifier: MIT'), null)
  })
})

describe('module scan', () => {
  test('imports, not code samples in strings, templates or comments', () => {
    const code = [
      "import a from './a.js'; const re = /'/g",
      "// import b from './b.js'",
      "/* import c from './c.js' */",
      "const sample = `import { client } from '@/lib/separe'\nimport x from 'next/headers'`",
      "export { d } from './d.js'",
      "import './e.js'",
      "export * from \"./f.js\"",
      "const g = await import('./g.js')",
      "import {\n  h,\n  i,\n} from 'node:fs'",
      "const s = \"import j from './j.js'\"",
    ].join('\n')
    assert.deepEqual(importsOf(code).sort(), ['./a.js', './d.js', './e.js', './f.js', './g.js', 'node:fs'])
    assert.equal(codeOnly('a/*x\ny*/b').split('\n').length, 2, 'line numbers are kept')
  })

  test('the closure overlays bases and reports what it cannot find', () => {
    const dir = mkdtempSync(join(tmpdir(), 'separe-closure-'))
    try {
      mkdirSync(join(dir, 'a')); mkdirSync(join(dir, 'b'))
      writeFileSync(join(dir, 'a', 'x.js'), "import { y } from './y.js'\nimport 'hono'\n")
      writeFileSync(join(dir, 'b', 'y.js'), "export const y = 1\nexport * from './z.js'\n")
      writeFileSync(join(dir, 'b', 'z.js'), 'export const z = 2\n')
      assert.deepEqual(closure([join(dir, 'a'), join(dir, 'b')], ['x.js']), { files: ['x.js', 'y.js', 'z.js'], external: ['hono'] })
      assert.throws(() => closure(join(dir, 'a'), ['x.js']), /y\.js is imported but does not exist/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('packed tarballs', () => {
  let out: string
  let packs: Record<string, PackResult & { list: string[] }>
  before(() => {
    out = mkdtempSync(join(tmpdir(), 'separe-pack-'))
    const admin = join(out, 'admin-dist')
    mkdirSync(admin, { recursive: true })
    writeFileSync(join(admin, 'index.html'), '<!doctype html><title>Separe</title>')
    const r = build({ out: join(out, 'dist'), adminDist: admin, log: () => {} })
    packs = Object.fromEntries(r.results.map((p) => [p.name, { ...p, list: p.paths }]))
  })
  after(() => rmSync(out, { recursive: true, force: true }))

  test('three tarballs named <name>-<version>.tgz', () => {
    const v = rootPkg.version
    assert.deepEqual(Object.keys(packs), ['separe', '@separecms/server', 'create-separe'])
    assert.ok(packs.separe.tarball.endsWith(`separe-${v}.tgz`))
    assert.ok(packs['@separecms/server'].tarball.endsWith(`separe-server-${v}.tgz`))
    assert.ok(packs['create-separe'].tarball.endsWith(`create-separe-${v}.tgz`))
    for (const p of Object.values(packs)) assert.ok(existsSync(p.tarball))
  })

  test('separe: small, JavaScript with types, every export resolves, nothing from src/', () => {
    const p = packs.separe, files = new Set(p.list)
    // TES-495: 616 kB packed (2.0 MB unpacked, 244 files) while the package carried the engine compiled from src/;
    // 418 kB (1.3 MB, 166 files) without it. The budget leaves room for the SDK and the client skills to grow, not for
    // the engine to come back.
    // TES-518: 460 kB with the dashboard widget types. 0.94.1: 471 kB with the cache-tag type analysis (TES-607) and
    // the linear Portable Text scanners (TES-606). TES-811: 506 kB with the CLI output kit (sdk/cli/layout.ts); 520 kB
    // still fails if the engine (about +200 kB) comes back. TES-818: 528 kB with the data commands over HTTP
    // (sdk/cli/dataops.ts), deploy, pull and agents in the client; 560 kB still fails if the engine comes back.
    assert.ok(p.size < 560 * 1024, `separe packs to ${p.size} bytes (budget 560 kB)`)
    // TES-607: 1.40 MB unpacked with the type analysis of separeFetch's cache tags. TES-780: 1.52 MB with `separe example`
    // (its tar reader and the demo website's definition). TES-818: 1.66 MB with the data commands, deploy, pull and agents
    // in the client; 1.75 MB still fails if the engine comes back.
    assert.ok(p.unpackedSize < 1.75 * 1024 * 1024, `separe unpacks to ${p.unpackedSize} bytes (budget 1.75 MB)`)
    for (const f of files) {
      assert.ok(inSeparePackage(f), `${f} does not belong in separe (sdk/, the client skills and the GEO and SEO Next.js helpers only)`)
      assert.ok(!/^(lib|src)\//.test(f), `server module in separe: ${f}`)
      assert.ok(!f.startsWith('plugins/') || CLIENT_PLUGIN_FILES.includes(f), `plugin file in separe: ${f}`)
      assert.ok(!/\.(ts|mts|cts)$/.test(f) || /\.d\.(ts|mts)$/.test(f), `TypeScript source in separe: ${f}`)
    }
    for (const f of ['sdk/cli/client.js', 'sdk/cli/schema.js', 'sdk/cli/typegen.js', 'sdk/index.js', ...CLIENT_PLUGIN_FILES]) assert.ok(files.has(f), `separe has ${f}`)
    // The engine is not in the client: no GROQ evaluator, schema validator or type generator.
    for (const f of files) assert.ok(!/(^|\/)(evaluate|parser|lexer|validate|typegen-engine|local)\.js$/.test(f) || f === 'sdk/cli/typegen.js', `engine module in separe: ${f}`)
    const cliCode = [...files].filter((f) => f.startsWith('sdk/cli/')).map((f) => readFileSync(join(out, 'dist', 'separe', f), 'utf8')).join('\n')
    for (const name of ['runQuery', 'generateTypes(', 'function checkSchema', 'class SchemaIndex', 'buildRouteIndex']) assert.ok(!cliCode.includes(`function ${name}`) && !cliCode.includes(`export function ${name}`), `the client CLI defines ${name}`)
    const m = JSON.parse(readFileSync(join(out, 'dist', 'separe', 'package.json'), 'utf8'))
    for (const [sub, target] of Object.entries(m.exports as Record<string, string | Record<string, string>>)) {
      const t = typeof target === 'string' ? { default: target } : target
      if (t.default) assert.ok(files.has(t.default.slice(2)), `${sub} → ${t.default} is in the tarball`)
      if (t['react-server']) assert.ok(files.has(t['react-server'].slice(2)), `${sub} → ${t['react-server']} (react-server) is in the tarball`)
      if (sub !== './package.json') assert.ok(t.types && files.has(t.types.slice(2)), `${sub} has types (${t.types})`)
    }
    assert.ok(files.has(m.bin.separe), 'the separe bin is in the tarball')
    for (const s of ['separe-best-practices', 'separe-content-modeling', 'separe-migration']) assert.ok(files.has(`skills/${s}/SKILL.md`), `client skill ${s}`)
    assert.ok(files.has('skills/separe-best-practices/references/nextjs.md'), 'client skills ship with their references/') // TES-344
    assert.ok(!files.has('skills/separe-admin/SKILL.md'), 'server skills ship with @separecms/server')
    // No module of the package imports the server's dependencies.
    const dir = join(out, 'dist', 'separe')
    const g = closure(dir, [m.bin.separe, ...Object.values(m.exports as Record<string, string | Record<string, string>>).flatMap((t) => typeof t === 'string' ? [] : [t.default, t['react-server']]).filter((t): t is string => !!t && t.endsWith('.js')).map((t) => t.slice(2))])
    for (const s of g.external) assert.ok(!SERVER_PACKAGES.some((x) => s === x || s.startsWith(`${x}/`)), `separe imports ${s}`)
  })

  test('licenses: each tarball has the LICENSE its package.json names; the MIT client holds no AGPL file', () => {
    for (const { dir, name } of PACKAGES) {
      const staged = join(out, 'dist', dir)
      const m = JSON.parse(readFileSync(join(staged, 'package.json'), 'utf8'))
      assert.equal(m.license, LICENSES[name], name)
      assert.ok(packs[name].list.includes('LICENSE'), `${name} tarball has LICENSE`)
      assert.match(readFileSync(join(staged, 'LICENSE'), 'utf8'), LICENSE_TEXTS[LICENSES[name]], `${name}: LICENSE is ${LICENSES[name]}`)
    }
    for (const f of ['LICENSING.md', 'TRADEMARKS.md', 'CLA.md']) assert.ok(packs['@separecms/server'].list.includes(f), `@separecms/server has ${f}`)
    // TES-528: the MIT client CLI modules the server ships (sdk/cli/) carry their MIT licence (sdk/LICENSE).
    assert.ok(packs['@separecms/server'].list.some((f) => f.startsWith('sdk/cli/')), '@separecms/server ships sdk/cli/')
    assert.ok(packs['@separecms/server'].list.includes('sdk/LICENSE'), '@separecms/server has sdk/LICENSE')
    assert.match(readFileSync(join(out, 'dist', 'server', 'sdk', 'LICENSE'), 'utf8'), LICENSE_TEXTS.MIT, '@separecms/server sdk/LICENSE is MIT')
    // The only files the client takes from an AGPL directory are the four Next.js helpers of the GEO and SEO plugins,
    // each marked MIT in its source. Nothing from src/.
    const dir = join(out, 'dist', 'separe')
    const shared = packs.separe.list.filter((f) => !f.startsWith('sdk/') && !f.startsWith('skills/') && !['package.json', 'README.md', 'LICENSE'].includes(f))
    assert.deepEqual(shared.sort(), [...CLIENT_PLUGIN_FILES].sort())
    for (const f of shared) assert.equal(spdxOf(readFileSync(join(dir, f), 'utf8')), 'MIT', `${f}: SPDX-License-Identifier: MIT`)
    for (const f of packs.separe.list) if (f.endsWith('LICENSE')) assert.match(readFileSync(join(dir, f), 'utf8'), LICENSE_TEXTS.MIT, `separe/${f} is MIT`)
    // pack refuses a client that picked up a server module (even one that says MIT), another plugin file, or a
    // plugin helper without the header.
    const copy = join(out, 'separe-with-engine')
    cpSync(dir, copy, { recursive: true })
    mkdirSync(join(copy, 'lib', 'query'), { recursive: true })
    writeFileSync(join(copy, 'lib', 'query', 'index.js'), '// SPDX-License-Identifier: MIT\nexport const runQuery = () => null\n')
    assert.throws(() => checkSeparePackage(copy), /lib\/query\/index\.js does not belong in the separe package/)
    rmSync(join(copy, 'lib'), { recursive: true })
    checkSeparePackage(copy)
    mkdirSync(join(copy, 'plugins', 'seo', 'lib'), { recursive: true })
    writeFileSync(join(copy, 'plugins', 'seo', 'lib', 'bots.js'), '// SPDX-License-Identifier: MIT\nexport const x = 1\n')
    assert.throws(() => checkSeparePackage(copy), /plugins\/seo\/lib\/bots\.js does not belong in the separe package/)
    rmSync(join(copy, 'plugins', 'seo', 'lib'), { recursive: true })
    writeFileSync(join(copy, 'plugins', 'seo', 'next.js'), readFileSync(join(copy, 'plugins', 'seo', 'next.js'), 'utf8').replace(/^\/\/ SPDX-License-Identifier: MIT\n/, ''))
    assert.throws(() => checkSeparePackage(copy), /plugins\/seo\/next\.js has no "\/\/ SPDX-License-Identifier: MIT" line/)
  })

  test('the separe package works from node_modules: the SDK, the schema helpers and the CLI load as plain JS', () => {
    const site = join(out, 'site')
    mkdirSync(join(site, 'node_modules'), { recursive: true })
    const r0 = spawnSync('tar', ['-xzf', packs.separe.tarball, '-C', join(site, 'node_modules')])
    assert.equal(r0.status, 0)
    spawnSync('mv', [join(site, 'node_modules', 'package'), join(site, 'node_modules', 'separe')])
    writeFileSync(join(site, 'package.json'), '{ "type": "module" }')
    const m0 = JSON.parse(readFileSync(join(site, 'node_modules', 'separe', 'package.json'), 'utf8'))
    writeFileSync(join(site, 'check.mjs'), `
      import { createClient, defineQuery } from 'separe'
      import { defineType, defineField } from 'separe/schema'
      import { createImageUrlBuilder } from 'separe/image'
      const t = defineType({ name: 'post', type: 'document', fields: [defineField({ name: 'title', type: 'string' })] })
      let local = 'resolved'
      try { await import('separe/local') } catch (e) { local = e.code }
      console.log(JSON.stringify({ client: typeof createClient, q: defineQuery('*'), t: t.name, img: typeof createImageUrlBuilder, local }))
    `)
    const r = spawnSync(process.execPath, ['check.mjs'], { cwd: site, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout), { client: 'function', q: '*', t: 'post', img: 'function', local: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })

    // The CLI runs from the package, and says where the engine is when a command needs it (TES-495).
    const bin = join(site, 'node_modules', 'separe', m0.bin.separe)
    const cli = (...args: string[]) => spawnSync(process.execPath, [bin, ...args], { cwd: site, encoding: 'utf8', env: { ...process.env, SEPARE_CLIENT_ONLY: '1', SEPARE_ENV_FILE: 'none', SEPARE_URL: '', SEPARE_PROJECT_ID: '', SEPARE_TOKEN: '', SEPARE_READ_TOKEN: '', NO_COLOR: '1' } })
    assert.equal(cli('--version').stdout.trim(), rootPkg.version)
    writeFileSync(join(site, 'schema.json'), JSON.stringify({ types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] }))
    const tg = cli('typegen', '--schema', 'schema.json')
    assert.equal(tg.status, 1)
    assert.match(tg.stderr.replace(/\n\s*/g, ' '), /needs the Separe engine, which is part of @separecms\/server/) // TES-811: wrapped at 80 columns
    assert.match(tg.stderr, /npm install --save-dev @separecms\/server/)
    const acf = cli('migration', 'import-acf', 'x.json')
    assert.equal(acf.status, 1)
    assert.match(acf.stderr, /separe migration import-acf runs where the Separe server is installed/)

    // The types: a TypeScript consumer imports every entry point from node_modules (what a website's tsc does).
    const m = m0
    const subs = Object.keys(m.exports).filter((k) => k !== './package.json' && k !== './studio-env').map((k) => (k === '.' ? 'separe' : `separe/${k.slice(2)}`))
    writeFileSync(join(site, 'types.ts'), subs.map((s, i) => `import * as m${i} from '${s}'\nvoid m${i}`).join('\n') + '\n')
    writeFileSync(join(site, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'ES2023', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noEmit: true, skipLibCheck: true, types: [] }, files: ['types.ts'] }))
    const tsc = spawnSync(join(root, 'node_modules', '.bin', 'tsc'), ['-p', site], { encoding: 'utf8' })
    assert.equal(tsc.status, 0, `tsc on a consumer of the separe package:\n${tsc.stdout}${tsc.stderr}`)
  })

  test('@separecms/server: compiled JavaScript, migrations, Studio, docs; no tests or internal files', () => {
    const files = new Set(packs['@separecms/server'].list)
    for (const f of ['sdk/cli/local-backend.js', 'sdk/cli/schema.js', 'src/query/evaluate.js', 'src/schema/typegen.js']) assert.ok(files.has(f), `@separecms/server has ${f}`)
    for (const f of ['src/cli.js', 'src/main.js', 'src/store/sqlite/migrations/000_baseline.sql', 'src/store/postgres/migrations/000_baseline.sql', 'admin/dist/index.html', 'docs/README.md', 'skills/separe-admin/SKILL.md', 'plugins/seo/index.js', 'README.md', 'CHANGELOG.md', 'LICENSE', 'LICENSING.md']) assert.ok(files.has(f), `@separecms/server has ${f}`)
    for (const f of files) {
      assert.ok(!/\.ts$/.test(f) || /\.d\.ts$/.test(f), `TypeScript in @separecms/server: ${f}`)
      assert.ok(!/^(test|e2e|internal|data|examples|bench|changes)\//.test(f), `${f} does not belong in @separecms/server`)
      assert.ok(!f.startsWith('sdk/') || f.startsWith('sdk/cli/') || f === 'sdk/LICENSE', `${f}: the SDK comes from the separe package (only the CLI modules and their licence are copied)`)
      // 0.59 review: the open work list (security decisions included) is not published.
      assert.notEqual(f, 'TODO.md', 'TODO.md does not belong in @separecms/server')
    }
    const cli = readFileSync(join(out, 'dist', 'server', 'src', 'cli.js'), 'utf8')
    assert.match(cli, /^#!\/usr\/bin\/env -S node --disable-warning=ExperimentalWarning/)
    const schemaCode = readFileSync(join(out, 'dist', 'server', 'src', 'plugins', 'config.js'), 'utf8')
    assert.match(schemaCode, /from 'separe\/schema'/, 'SDK imports point at the separe package')
    assert.doesNotMatch(schemaCode, /from ['"](\.\.\/)+sdk\/(?!cli\/)/)
    assert.match(schemaCode, /from '\.\.\/\.\.\/sdk\/cli\/config\.js'/, 'the CLI modules shared with the client are the package\'s own copy')
    assert.match(readFileSync(join(out, 'dist', 'server', 'sdk', 'cli', 'schema.js'), 'utf8'), /from 'separe\/schema'/)
  })

  test('@separecms/server: the demo config loads from node_modules without examples/ (SEPARE_CONFIG=node_modules/@separecms/server/plugins/separe.config.mjs)', () => {
    const site = join(out, 'server-site')
    const nm = join(site, 'node_modules')
    mkdirSync(join(nm, '@separecms'), { recursive: true })
    for (const [pack, dest] of [[packs.separe.tarball, join(nm, 'separe')], [packs['@separecms/server'].tarball, join(nm, '@separecms', 'server')]] as const) {
      const tmp = mkdtempSync(join(out, 'x-'))
      assert.equal(spawnSync('tar', ['-xzf', pack, '-C', tmp]).status, 0)
      assert.equal(spawnSync('mv', [join(tmp, 'package'), dest]).status, 0)
    }
    assert.ok(!existsSync(join(nm, '@separecms', 'server', 'examples')), 'no examples/ in the package')
    writeFileSync(join(site, 'package.json'), '{ "type": "module" }')
    writeFileSync(join(site, 'check.mjs'), `
      const m = await import('./node_modules/@separecms/server/plugins/separe.config.mjs')
      console.log(JSON.stringify(m.default.plugins.map((p) => typeof p.use === 'string' ? p.use : (p.use ?? p).name)))
    `)
    const r = spawnSync(process.execPath, ['check.mjs'], { cwd: site, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout), ['builtin:seo', 'seo-insights'], 'blocks-kit (examples/) is left out')
  })

  test('create-separe: the script only', () => {
    assert.deepEqual([...packs['create-separe'].list].sort(), ['LICENSE', 'index.mjs', 'package.json'])
  })
})
