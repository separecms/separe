#!/usr/bin/env node
// AA (0.21): builds the three npm packages from this checkout and packs them (no publishing; that is the owner's step,
// CONTRIBUTING.md#release-process). No dependencies besides the repository's own TypeScript compiler.
//
//   node scripts/pack.mjs [--out dist] [--json]
//
//   separe          the client SDK (sdk/*.js + .d.ts, every website entry point) and the client CLI `separe`
//                   (sdk/cli/*.ts). Plain JavaScript: Node does not strip types inside node_modules, so the CLI is
//                   compiled with tsc (tsconfig.build.json). Zero runtime dependencies and nothing from src/: the
//                   engine (GROQ, schema validation, typegen) is the server's (the check below and
//                   test/packages.test.ts fail on any module of src/, and on any plugin file but the Next.js helpers).
//   @separecms/server  the server compiled to JavaScript (src/**/*.js at the same paths, so every path the server reads
//                   at runtime stays valid), migrations, first-party plugins, docs for Help, skills, the built Studio
//                   (admin/dist: run `npm run build:admin` first). Its SDK imports point at the separe package; the
//                   CLI modules it shares with the client (sdk/cli/) are its own compiled copy.
//   create-separe   `npm create separe`: packages/create-separe as it is.
//
// Licenses (LICENSING.md): separe and create-separe are MIT (packages/<dir>/LICENSE), @separecms/server is
// AGPL-3.0-only (the root LICENSE, with LICENSING.md, TRADEMARKS.md and CLA.md). checkLicense fails when a staged
// package's LICENSE file and `license` field disagree, and checkSeparePackage when the MIT client holds anything but
// sdk/, the client skills and CLIENT_PLUGIN_FILES (which must carry `SPDX-License-Identifier: MIT`).
//
// The manifests (name, exports, bin, files, dependencies, metadata) are packages/<dir>/package.json; this script
// copies what they describe into <out>/<dir>/ and runs `npm pack` there, so `files` is applied by npm itself.
// Output: <out>/separe-<v>.tgz, <out>/separe-server-<v>.tgz, <out>/create-separe-<v>.tgz.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, relative, resolve, sep } from 'node:path'
import { spawnSync } from 'node:child_process'

export const ROOT = resolve(import.meta.dirname, '..')
const read = (p) => readFileSync(p, 'utf8')
const json = (p) => JSON.parse(read(p))
const toPosix = (p) => p.split(sep).join('/')

/** The packages, in dependency order. `dir` is packages/<dir> (manifest) and <out>/<dir> (staged tree). */
export const PACKAGES = [
  { dir: 'separe', name: 'separe' },
  { dir: 'server', name: '@separecms/server' },
  { dir: 'create-separe', name: 'create-separe' },
]

/**
 * Repository paths the build reads (besides admin/dist and node_modules). The Dockerfile's pack stage copies exactly
 * these and .dockerignore allows them (scripts/check-docker-context.mjs checks both).
 */
export const INPUTS = ['package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.build.json', 'packages', 'scripts/pack.mjs', 'src', 'sdk', 'plugins', 'docs', 'skills', 'brand', 'LICENSE', 'README.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'AGENTS.md', 'LICENSING.md', 'TRADEMARKS.md', 'CLA.md', 'THIRD-PARTY-NOTICES.md']

/**
 * The only files of the AGPL directories (src/, plugins/) in the MIT separe package: the Next.js helpers of the GEO and
 * SEO plugins (separe/next/geo, separe/next/seo) and of the Menus plugin (separe/next/menus). They run in a website, call the plugin's HTTP routes and import
 * nothing from the plugin; each carries `SPDX-License-Identifier: MIT` (LICENSING.md#file-headers). Nothing of src/.
 */
export const CLIENT_PLUGIN_FILES = ['plugins/geo/next.js', 'plugins/geo/next.d.ts', 'plugins/seo/next.js', 'plugins/seo/next.d.ts', 'plugins/menus/next.js', 'plugins/menus/next.d.ts']
/** What the separe package may hold: sdk/ (the SDK and the client CLI), the client skills, CLIENT_PLUGIN_FILES, its own top-level files. */
export const inSeparePackage = (f) => f.startsWith('sdk/') || f.startsWith('skills/') || CLIENT_PLUGIN_FILES.includes(f) || ['package.json', 'README.md', 'LICENSE'].includes(f)
/** Packages the separe package must never import (the server's dependencies and drivers). */
export const SERVER_PACKAGES = ['hono', '@hono/node-server', 'sharp', 'pg', 'node:sqlite']

// ------------------------------------------------------------------------------------------------ module graph

/**
 * The code with comments, template literals and regular expression literals blanked out (newlines kept), and string
 * literals kept. Enough of a tokenizer for module specifiers: code samples in templates and comments are not imports.
 */
export function codeOnly(code) {
  let out = '', i = 0, prev = ''
  const n = code.length
  while (i < n) {
    const ch = code[i], next = code[i + 1]
    if (ch === '/' && next === '/') { while (i < n && code[i] !== '\n') i++; continue }
    if (ch === '/' && next === '*') { const end = code.indexOf('*/', i + 2); const stop = end < 0 ? n : end + 2; out += code.slice(i, stop).replace(/[^\n]/g, ' '); i = stop; continue }
    if (ch === "'" || ch === '"') { let j = i + 1; while (j < n && code[j] !== ch && code[j] !== '\n') j += code[j] === '\\' ? 2 : 1; out += code.slice(i, j + 1); i = j + 1; prev = ch; continue }
    if (ch === '`') { // template literal, with nested ${ … } expressions (blanked as well: no imports live there)
      let j = i + 1, depth = 0
      while (j < n) {
        if (code[j] === '\\') { j += 2; continue }
        if (depth === 0 && code[j] === '`') break
        if (code[j] === '$' && code[j + 1] === '{') { depth++; j += 2; continue }
        if (depth > 0 && code[j] === '}') depth--
        j++
      }
      out += code.slice(i, j + 1).replace(/[^\n]/g, ' '); i = j + 1; prev = '`'; continue
    }
    if (ch === '/' && (/[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || prev === '' || /\b(return|typeof|case|in|of|delete|void|throw|new)$/.test(out.trimEnd()))) {
      let j = i + 1, cls = false // a regular expression literal
      while (j < n && code[j] !== '\n') { if (code[j] === '\\') { j += 2; continue } if (code[j] === '[') cls = true; else if (code[j] === ']') cls = false; else if (code[j] === '/' && !cls) break; j++ }
      out += ' '.repeat(j + 1 - i); i = j + 1; prev = ')'; continue
    }
    out += ch
    if (!/\s/.test(ch)) prev = ch
    i++
  }
  return out
}

/** Import specifiers of a JavaScript module: static imports and re-exports, side-effect imports, literal import(). */
export function importsOf(code) {
  const out = new Set()
  const text = codeOnly(code)
  for (const m of text.matchAll(/(?:^|[;}\n])\s*(?:import|export)\s[^'";]*?\sfrom\s*['"]([^'"]+)['"]/g)) out.add(m[1])
  for (const m of text.matchAll(/(?:^|[;}\n])\s*import\s*['"]([^'"]+)['"]/g)) out.add(m[1])
  for (const m of text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) out.add(m[1])
  return [...out]
}

/**
 * The runtime closure of `entries`: every relative module they import, transitively. Paths are relative to the
 * bases, which overlay each other (the first one that has the file wins). Bare specifiers are collected in
 * `external`. A relative import that exists in no base throws.
 */
export function closure(bases, entries) {
  bases = [bases].flat()
  const files = new Set(), external = new Set()
  const visit = (rel) => {
    if (files.has(rel)) return
    const base = bases.find((b) => existsSync(join(b, rel)))
    if (!base) throw new Error(`pack: ${rel} is imported but does not exist in ${bases.join(' or ')}`)
    files.add(rel)
    if (!/\.(m?js)$/.test(rel)) return
    const abs = join(base, rel)
    for (const spec of importsOf(read(abs))) {
      if (spec.startsWith('.')) visit(toPosix(relative(base, resolve(dirname(abs), spec))))
      else external.add(spec)
    }
  }
  for (const e of entries) visit(e)
  return { files: [...files].sort(), external: [...external].sort() }
}

// ------------------------------------------------------------------------------------------------ helpers

// node_modules never ships: a plugin's own dependencies (plugins/og: satori) are installed next to the package (Dockerfile).
function copy(from, to) { mkdirSync(dirname(to), { recursive: true }); cpSync(from, to, { recursive: true, filter: (src) => !src.split(/[\\/]/).includes('node_modules') }) }

/** Every file under `dir` (relative, posix), skipping junk. */
function walk(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === '.DS_Store' || name === 'node_modules') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, base, out)
    else out.push(toPosix(relative(base, p)))
  }
  return out
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts })
  if (r.status !== 0) throw new Error(`pack: ${cmd} ${args.join(' ')} failed (exit ${r.status}):\n${(r.stdout ?? '') + (r.stderr ?? '')}`.trim())
  return r.stdout
}

/** The audience of a skill folder (metadata.audience in SKILL.md). */
const audienceOf = (skillDir) => /^\s+audience:\s*(\S+)/m.exec(read(join(skillDir, 'SKILL.md')))?.[1]

/**
 * The separe package's subpath for an SDK file the server imports (`sdk/schema.js` → `separe/schema`). Files that are
 * not an entry point of their own are reached through the root entry when sdk/index.js re-exports all of them.
 */
export function sdkSpecifier(file, exportsMap) {
  for (const [sub, target] of Object.entries(exportsMap)) {
    const t = typeof target === 'string' ? target : target.default
    if (t === `./${file}`) return sub === '.' ? 'separe' : `separe/${sub.slice(2)}`
    // TES-496: separe/next, separe/next/live and separe/next/revalidate are the real modules under react-server only;
    // the server runs in plain Node, where the same specifier loads the stub that throws.
    if (typeof target === 'object' && target['react-server'] === `./${file}`) throw new Error(`pack: the server imports ${file}, which the separe package exports under the react-server condition only (Next.js server code); plain Node would load its stub`)
  }
  if (file.startsWith('sdk/cli/')) throw new Error(`pack: ${file} is a module of the client CLI: the server package ships its own copy (sdk/cli/), so the import stays relative`)
  const index = read(join(ROOT, 'sdk', 'index.js'))
  const base = file.replace(/^sdk\//, './')
  if (new RegExp(`^export \\* from '${base.replace(/[.]/g, '\\.')}'`, 'm').test(index)) return 'separe'
  throw new Error(`pack: the server imports ${file}, which the separe package does not export (add an entry point or re-export it from sdk/index.js)`)
}

// ------------------------------------------------------------------------------------------------ build

export function build({ out = join(ROOT, 'dist'), adminDist = join(ROOT, 'admin', 'dist'), log = console.log } = {}) {
  const version = json(join(ROOT, 'package.json')).version
  const manifests = Object.fromEntries(PACKAGES.map((p) => [p.dir, json(join(ROOT, 'packages', p.dir, 'package.json'))]))
  for (const p of PACKAGES) {
    const m = manifests[p.dir]
    if (m.name !== p.name) throw new Error(`pack: packages/${p.dir}/package.json is named ${m.name}, expected ${p.name}`)
    if (m.version !== version) throw new Error(`pack: packages/${p.dir}/package.json is ${m.version}, the repository is ${version} (node scripts/release.mjs bumps every package)`)
  }
  if (manifests.server.dependencies?.separe !== version) throw new Error(`pack: @separecms/server must depend on separe ${version} exactly, not ${manifests.server.dependencies?.separe}`)
  if (!existsSync(join(adminDist, 'index.html'))) throw new Error(`pack: the Studio is not built (${relative(ROOT, adminDist) || adminDist}). Run npm run build:admin first.`)

  rmSync(out, { recursive: true, force: true })
  const emit = join(out, '.emit')
  log('tsc: compiling src/ and sdk/cli/ to JavaScript (tsconfig.build.json)')
  run(join(ROOT, 'node_modules', '.bin', 'tsc'), ['-p', join(ROOT, 'tsconfig.build.json'), '--outDir', emit], { cwd: ROOT })

  // ---------------------------------------------------------------- separe
  const sepDir = join(out, 'separe')
  // The hand-written SDK (JavaScript with types) as it is; the client CLI (sdk/cli/*.ts) compiled.
  const sdkFiles = walk(join(ROOT, 'sdk')).filter((f) => !/\.(ts|mts)$/.test(f.replace(/\.d\.ts$/, '')))
  for (const f of sdkFiles) copy(join(ROOT, 'sdk', f), join(sepDir, 'sdk', f))
  const cliFiles = walk(join(emit, 'sdk', 'cli'))
  for (const f of cliFiles) copy(join(emit, 'sdk', 'cli', f), join(sepDir, 'sdk', 'cli', f))
  // The client CLI's runtime closure stays inside sdk/: an import of src/ would put engine code (AGPL) into the MIT
  // package. Commands that need the engine ask sdk/cli/local-backend.ts for it (filled by the server CLI only).
  const emitted = closure([emit, ROOT], ['sdk/cli/client.js'])
  const outside = emitted.files.filter((f) => !f.startsWith('sdk/'))
  if (outside.length) throw new Error(`pack: the client CLI (sdk/cli/client.ts) imports ${outside.join(', ')}. The separe package is MIT and holds nothing from src/ (AGPL, LICENSING.md): reach server code through localServer() or localEngine() in sdk/cli/local-backend.ts, or use an HTTP route`)
  // separe/next/geo, separe/next/seo and separe/next/menus live with their plugins (TES-354, TES-727): self-contained website helpers.
  for (const entry of CLIENT_PLUGIN_FILES.filter((f) => f.endsWith('.js'))) {
    const extra = closure(ROOT, [entry]).files.filter((f) => f !== entry && !f.startsWith('sdk/'))
    if (extra.length) throw new Error(`pack: ${entry} ships in the MIT separe package and must not import other plugin or server files (${extra.join(', ')})`)
  }
  for (const f of CLIENT_PLUGIN_FILES) copy(join(ROOT, f), join(sepDir, f))
  // Client skills (websites and plugin repositories); server skills ship with @separecms/server.
  for (const name of readdirSync(join(ROOT, 'skills'))) {
    const d = join(ROOT, 'skills', name)
    if (statSync(d).isDirectory() && audienceOf(d) === 'client') copy(d, join(sepDir, 'skills', name))
  }
  copy(join(ROOT, 'packages', 'separe', 'README.md'), join(sepDir, 'README.md'))
  copy(join(ROOT, 'packages', 'separe', 'LICENSE'), join(sepDir, 'LICENSE')) // MIT: the client is not under the server's AGPL (LICENSING.md)
  writeFileSync(join(sepDir, 'package.json'), JSON.stringify(manifests.separe, null, 2) + '\n')
  checkSeparePackage(sepDir)

  // ---------------------------------------------------------------- @separecms/server
  const srvDir = join(out, 'server')
  const exportsMap = manifests.separe.exports
  let rewritten = 0
  for (const f of walk(join(emit, 'src'))) {
    let code = read(join(emit, 'src', f))
    // SDK imports (../../sdk/schema.js) go to the separe package (separe/schema): one copy of the SDK per install.
    // The CLI modules shared with the client (../../sdk/cli/tty.js) stay relative: the copy below.
    code = code.replace(/(['"])((?:\.\.\/)+)sdk\/([^'"]+)\1/g, (whole, q, ups, file) => {
      const target = posix.normalize(posix.join('src', posix.dirname(f), ups, 'sdk', file))
      if (target !== `sdk/${file}` || file.startsWith('cli/')) return whole
      rewritten++
      return `${q}${sdkSpecifier(`sdk/${file}`, exportsMap)}${q}`
    })
    mkdirSync(dirname(join(srvDir, 'src', f)), { recursive: true })
    writeFileSync(join(srvDir, 'src', f), code)
  }
  // The server's own copy of the CLI modules it shares with the client (MIT code in an AGPL package). A second copy on
  // purpose: the server CLI registers its engine in its copy of local-backend.js, and paths relative to the module
  // (../../skills, ../../package.json) resolve inside @separecms/server. Their SDK imports (../schema.js) go to separe.
  for (const f of cliFiles) {
    const code = read(join(emit, 'sdk', 'cli', f)).replace(/(['"])\.\.\/([^'"]+\.js)\1/g, (whole, q, file) => { rewritten++; return `${q}${sdkSpecifier(`sdk/${file}`, exportsMap)}${q}` })
    mkdirSync(dirname(join(srvDir, 'sdk', 'cli', f)), { recursive: true })
    writeFileSync(join(srvDir, 'sdk', 'cli', f), code)
  }
  // TES-528: those modules are MIT (sdk/LICENSE) inside an AGPL package; their licence travels with them.
  copy(join(ROOT, 'sdk', 'LICENSE'), join(srvDir, 'sdk', 'LICENSE'))
  for (const f of walk(join(ROOT, 'src')).filter((x) => !x.endsWith('.ts'))) copy(join(ROOT, 'src', f), join(srvDir, 'src', f)) // migrations, templates
  for (const d of ['plugins', 'docs', 'skills', 'brand']) copy(join(ROOT, d), join(srvDir, d))
  // TES-327: first-party plugins import SDK modules relatively in the repository (../../../sdk/portable-text.js); in
  // @separecms/server they import the separe package like the server does.
  for (const f of walk(join(srvDir, 'plugins')).filter((x) => x.endsWith('.js'))) {
    const code = read(join(srvDir, 'plugins', f))
    const next = code.replace(/(['"])((?:\.\.\/)+)sdk\/([^'"]+)\1/g, (whole, q, ups, file) => {
      if (posix.normalize(posix.join('plugins', posix.dirname(f), ups, 'sdk', file)) !== `sdk/${file}`) return whole
      rewritten++
      return `${q}${sdkSpecifier(`sdk/${file}`, exportsMap)}${q}`
    })
    if (next !== code) writeFileSync(join(srvDir, 'plugins', f), next)
  }
  rmSync(join(srvDir, 'brand', 'tools'), { recursive: true, force: true }); rmSync(join(srvDir, 'brand', 'build.mjs'), { force: true })
  copy(adminDist, join(srvDir, 'admin', 'dist'))
  // The Help page shows the top-level Markdown files the docs link to (src/server/routes/docs.ts TOP_LEVEL).
  for (const f of ['README.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'AGENTS.md', 'LICENSING.md', 'TRADEMARKS.md', 'CLA.md', 'THIRD-PARTY-NOTICES.md', 'LICENSE']) copy(join(ROOT, f), join(srvDir, f)) // never TODO.md: the open work list (security decisions included) is not for a published package
  writeFileSync(join(srvDir, 'package.json'), JSON.stringify(manifests.server, null, 2) + '\n')
  const srvEntries = [manifests.server.bin['separe-server'], ...Object.values(manifests.server.exports).flatMap((t) => (typeof t === 'string' ? [] : [t.default])).filter((t) => t?.endsWith('.js')).map((t) => t.replace(/^\.\//, ''))]
  for (const t of Object.values(manifests.server.exports).flatMap((t) => (typeof t === 'string' ? [] : Object.values(t)))) if (!existsSync(join(srvDir, t))) throw new Error(`pack: @separecms/server exports ${t}, which is missing`)
  const srv = closure(srvDir, srvEntries)
  const unknown = srv.external.filter((s) => !s.startsWith('node:') && !Object.keys(manifests.server.dependencies).some((d) => s === d || s.startsWith(`${d}/`)))
  if (unknown.length) throw new Error(`pack: @separecms/server imports packages it does not depend on: ${unknown.join(', ')}`)
  if (walk(join(srvDir, 'src')).some((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))) throw new Error('pack: TypeScript in @separecms/server/src (Node does not strip types in node_modules)')

  // ---------------------------------------------------------------- create-separe
  const csDir = join(out, 'create-separe')
  copy(join(ROOT, 'packages', 'create-separe'), csDir) // with its own LICENSE (MIT)
  for (const p of PACKAGES) checkLicense(join(out, p.dir))

  // ---------------------------------------------------------------- npm pack
  const results = []
  for (const p of PACKAGES) {
    // npm up to 11 prints a list with one entry; npm 12 prints an object keyed by the package name.
    const packed = JSON.parse(run('npm', ['pack', join(out, p.dir), '--pack-destination', out, '--json', '--silent'], { cwd: out }))
    const r = Array.isArray(packed) ? packed[0] : Object.values(packed)[0]
    if (!r?.filename) throw new Error(`pack: npm pack printed no entry for ${p.dir}`)
    // npm names a scoped package's tarball <scope>-<name>-<v>.tgz (separecms-server-<v>.tgz); the Dockerfile, the
    // upgrade command and the docs use separe-server-<v>.tgz, so the server tarball keeps that name.
    let filename = r.filename
    if (r.name === '@separecms/server') { filename = `separe-server-${r.version}.tgz`; renameSync(join(out, r.filename), join(out, filename)) }
    results.push({ name: r.name, version: r.version, tarball: join(out, filename), size: r.size, unpackedSize: r.unpackedSize, files: r.entryCount, paths: r.files.map((x) => x.path) })
  }
  rmSync(emit, { recursive: true, force: true })
  return { version, out, rewritten, results, client: { cli: cliFiles.length, external: emitted.external } }
}

/** The licence texts by SPDX id: how a LICENSE file of that licence starts. */
export const LICENSE_TEXTS = { MIT: /^MIT License\n\nCopyright \(c\) \d{4} Jan Horecny\n/, 'AGPL-3.0-only': /^\s*GNU AFFERO GENERAL PUBLIC LICENSE\n\s*Version 3, 19 November 2007\n/ }
/** The SPDX line of a source file (within its first three lines), or null. */
export const spdxOf = (code) => /SPDX-License-Identifier:\s*(\S+)/.exec(code.split('\n', 3).join('\n'))?.[1] ?? null

/** Fails when a staged package's LICENSE file is missing or is not the licence its package.json names. */
export function checkLicense(dir) {
  const { name, license } = json(join(dir, 'package.json'))
  const re = LICENSE_TEXTS[license]
  if (!re) throw new Error(`pack: ${name} has the license "${license}"; expected one of ${Object.keys(LICENSE_TEXTS).join(', ')} (LICENSING.md)`)
  if (!existsSync(join(dir, 'LICENSE')) || !re.test(read(join(dir, 'LICENSE')))) throw new Error(`pack: ${name} is ${license}, but its LICENSE file is missing or is another licence (LICENSING.md)`)
}

/**
 * Fails when the staged separe package holds anything but the client (sdk/, the client skills, CLIENT_PLUGIN_FILES):
 * a module of src/ or another plugin file (AGPL), a server dependency, TypeScript or a dangling import.
 */
export function checkSeparePackage(dir) {
  const files = walk(dir)
  const problems = []
  for (const f of files) {
    if (!inSeparePackage(f)) problems.push(`${f} does not belong in the separe package: it holds sdk/ (the client), the client skills and the Next.js helpers of the GEO and SEO plugins. src/ and plugins/ are AGPL-3.0-only and ship in @separecms/server (LICENSING.md)`)
    if (/\.(ts|mts|cts)$/.test(f) && !/\.d\.(ts|mts)$/.test(f)) problems.push(`TypeScript source ${f} (Node does not strip types in node_modules)`)
  }
  // The plugin files in this MIT package say so themselves: shipping a file of an AGPL directory is a licensing
  // decision, never a side effect of an import (LICENSING.md#file-headers).
  for (const f of files) if (CLIENT_PLUGIN_FILES.includes(f) && spdxOf(read(join(dir, f))) !== 'MIT') problems.push(`${f} has no "// SPDX-License-Identifier: MIT" line (LICENSING.md#file-headers)`)
  const manifest = json(join(dir, 'package.json'))
  if (manifest.license !== 'MIT') problems.push(`license ${manifest.license} (the client is MIT)`)
  if (Object.keys(manifest.dependencies ?? {}).length) problems.push(`runtime dependencies ${Object.keys(manifest.dependencies).join(', ')}`)
  const entries = [...Object.values(manifest.exports).flatMap((t) => (typeof t === 'string' ? [t] : Object.values(t))).filter((t) => /\.m?js$/.test(t)), ...Object.values(manifest.bin)].map((t) => t.replace(/^\.\//, ''))
  for (const e of entries) if (!existsSync(join(dir, e))) problems.push(`entry ${e} is missing`)
  const g = closure(dir, entries.filter((e) => existsSync(join(dir, e))))
  const peers = Object.keys(manifest.peerDependencies ?? {})
  for (const s of g.external) {
    if (SERVER_PACKAGES.some((p) => s === p || s.startsWith(`${p}/`))) problems.push(`imports ${s}`)
    else if (!s.startsWith('node:') && !peers.some((p) => s === p || s.startsWith(`${p}/`))) problems.push(`imports ${s}, which is not a peer dependency`)
  }
  for (const f of g.files) if (!inSeparePackage(f)) problems.push(`an entry point imports ${f}`)
  if (problems.length) throw new Error(`pack: the separe package is not clean:\n  ${problems.join('\n  ')}`)
}

function main(argv) {
  const args = argv.slice(2)
  if (args.includes('--help')) { console.log('Usage: node scripts/pack.mjs [--out dist] [--json]   (run npm run build:admin first)'); return 0 }
  const i = args.indexOf('--out')
  const out = resolve(i >= 0 ? args[i + 1] : join(ROOT, 'dist'))
  const asJson = args.includes('--json')
  const r = build({ out, log: asJson ? () => {} : console.log })
  if (asJson) { console.log(JSON.stringify(r, null, 2)); return 0 }
  const kb = (n) => `${(n / 1024).toFixed(1)} kB`
  console.log(`\nPacked ${r.version} into ${relative(process.cwd(), r.out) || '.'}/ (server SDK imports pointed at separe: ${r.rewritten})`)
  for (const p of r.results) console.log(`  ${relative(process.cwd(), p.tarball).padEnd(36)} ${kb(p.size).padStart(10)} packed  ${kb(p.unpackedSize).padStart(10)} unpacked  ${String(p.files).padStart(5)} files`)
  console.log(`\nInstall from the tarballs (before the packages are on npm):\n  npm install ${relative(process.cwd(), r.results[0].tarball)}                      # a website\n  npm install ${relative(process.cwd(), r.results[0].tarball)} ${relative(process.cwd(), r.results[1].tarball)}   # a server`)
  return 0
}

if (import.meta.main) {
  try { process.exitCode = main(process.argv) } catch (e) { console.error(e.message); process.exitCode = 1 }
}
