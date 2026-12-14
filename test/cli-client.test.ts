// AA (0.21): the client CLI of the separe package (sdk/cli/client.ts). It runs website and plugin commands against a
// server over HTTP, explains server commands instead of running them, and never loads server code (scripts/pack.mjs
// and test/packages.test.ts check the package; here the checkout's TypeScript runs as a separate process, without
// src/cli/local-server.ts, exactly as in the package).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLI_COMMANDS, clientCommands, clientHelp, cliHelp, helpTable, helpWidth, wrapText } from '../sdk/cli/commands.ts'
import { VERSION } from '../src/version.ts'
import { runRemoteDoctor } from '../sdk/cli/doctor-remote.ts'
import { securityHarness } from './security-helpers.ts'
import { flat } from './cli-helpers.ts'

const ROOT = join(import.meta.dirname, '..')
const cwd = mkdtempSync(join(tmpdir(), 'separe-client-')) // no separe.config, no .env, no @separecms/server here
after(() => rmSync(cwd, { recursive: true, force: true }))
const env = { ...process.env, SEPARE_URL: '', SEPARE_PROJECT_ID: '', SEPARE_TOKEN: '', SEPARE_READ_TOKEN: '', SEPARE_ENV_FILE: 'none', NO_COLOR: '1' }
const client = (...args: string[]) => {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'sdk/cli/client.ts'), ...args], { cwd, env, encoding: 'utf8' })
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr }
}

test('separe --help, help and --version exit 0; the help lists client commands, then the server ones', () => {
  for (const a of ['--help', '-h', 'help']) {
    const r = client(a)
    assert.equal(r.code, 0, `${a}: ${r.all}`)
    // TES-818: grouped (Connect, Code, Content, Data), one line per command, the shared flags once.
    for (const c of clientCommands()) assert.match(r.out, new RegExp(`^  ${c.name}\\b`, 'm'), `help lists ${c.name}`)
    for (const g of ['Connect', 'Code', 'Content', 'Data']) assert.match(r.out, new RegExp(`^${g}$`, 'm'))
    assert.match(r.out.replace(/\s+/g, ' '), /Every command: --url --project --token/)
    assert.match(r.out.replace(/\s+/g, ' '), /Server commands \(init, serve, instance/)
    assert.match(r.out.replace(/\s+/g, ' '), /npx separe-server <command>/)
  }
  assert.equal(client('--version').out.trim(), VERSION)
})

test('TES-380: help wraps to the width with a hanging indent and never back to column 0', () => {
  assert.equal(helpWidth(undefined), 80, 'TES-811: piped: 80 columns')
  assert.equal(helpWidth(200), 110, 'capped at 110')
  assert.equal(helpWidth(40), 60, 'at least 60')
  // wrapText: the first line after `first` spaces, the rest after `rest`; TES-811: a long word is never broken (it
  // gets a line of its own); ANSI is not counted.
  assert.equal(wrapText('aaa bbb ccc ddd', 9, 2, 4), '  aaa bbb\n    ccc\n    ddd')
  assert.equal(wrapText('abcdefghijkl', 8, 2, 2), '  abcdefghijkl')
  const red = '\x1b[31mred\x1b[39m'
  assert.equal(wrapText(`${red} ${red} ${red}`, 9, 0, 0), `${red} ${red}\n${red}`, 'escape codes take no columns')
  // helpTable: the description column hugs the longest usage that fits (here 12, at most maxCol); wrapped lines align
  // under it, and a usage too long for the left column puts its description on the next line.
  const rows: [string, string][] = [['separe a', 'one two three four five six seven eight'], ['separe a-very-long-command [--with flags]', 'short'], ['Heading', '']]
  const t = helpTable(rows, 40, 20)
  assert.equal(t, [
    '  separe a  one two three four five six',
    '            seven eight',
    '  separe a-very-long-command [--with',
    '      flags]',
    '            short',
    '  Heading',
  ].join('\n'))
  for (const w of [60, 80, 100, 110]) {
    for (const [name, text] of [['separe', clientHelp(w)], ['separe-server', cliHelp(w)]] as const) {
      const lines = text.split('\n')
      assert.deepEqual(lines.filter((l) => l.length > w), [], `${name} help fits ${w} columns`)
      // Only the title, the group headings and the closing lines start at column 0; nothing wraps back there.
      const own = /^(Connect|Code|Content|Data|Start|Website and code|Server|Every command:|Server commands|separe <command> --help)/
      assert.deepEqual(lines.filter((l, i) => i > 0 && /^\S/.test(l) && !own.test(l)), [], `${name} at ${w}: no wrapped text at column 0`)
    }
  }
})

test('every client command answers --help with exit 0', () => {
  for (const c of clientCommands()) {
    const args = c.name === 'demo' ? ['demo', 'website', '--help'] : [c.name, '--help']
    const r = client(...args)
    assert.equal(r.code, 0, `separe ${args.join(' ')}: ${r.all}`)
    assert.ok(r.out.trim().length > 40, `separe ${args.join(' ')} prints its options`)
  }
})

test('server commands and subcommands say where they run (exit 1, code server_only)', () => {
  const server = CLI_COMMANDS.filter((c) => !c.client).map((c) => c.name)
  assert.ok(server.includes('init') && server.includes('serve') && server.includes('instance'))
  for (const name of ['init', 'serve', 'instance', 'users']) {
    const r = client(name)
    assert.equal(r.code, 1, name)
    assert.match(flat(r.err), new RegExp(`separe ${name} runs where the Separe server is installed`))
    assert.match(flat(r.err), /npm install @separecms\/server/)
    assert.match(flat(r.err), new RegExp(`Next: Run npx separe-server ${name} where`), 'TES-811: the hint leads with the one command to run')
  }
  for (const [cmd, sub] of [['documents', 'validate'], ['backup', 'server'], ['migration', 'run']]) {
    const r = client(cmd, sub)
    assert.equal(r.code, 1)
    assert.match(flat(r.err), new RegExp(`separe ${cmd} ${sub} runs where the Separe server is installed`))
  }
  const unknown = client('frobnicate')
  assert.equal(unknown.code, 1)
  assert.match(unknown.err, /Unknown command: separe frobnicate/)
})

test('local mode (no --url) needs the server: a clear message, not a crash', () => {
  const site = mkdtempSync(join(tmpdir(), 'separe-client-site-'))
  try {
    const schema = client('schema', 'diff')
    assert.equal(schema.code, 1)
    assert.match(schema.err, /needs the Separe server/)
    assert.match(schema.err, /--url <server>/)
    const cors = client('cors', 'list')
    assert.equal(cors.code, 1)
    assert.match(flat(cors.all), /No server: separe cors list needs the URL of your Separe server/)
    assert.match(flat(cors.all), /Next: Pass --url <server> --project <id>/)
    const typegen = client('typegen')
    assert.equal(typegen.code, 1)
    assert.match(typegen.all, /typegen needs a schema source/)
  } finally { rmSync(site, { recursive: true, force: true }) }
})

test('separe doctor (remote): health, versions, project and a query against a server', async () => {
  const h = await securityHarness()
  try {
    const fetch = ((url: string, init?: RequestInit) => h.http.request(url, init)) as (url: string, init?: RequestInit) => Promise<Response>
    const ok = await runRemoteDoctor({ url: 'http://cms.test', project: h.pid, token: await h.token(['content:read']) }, { fetch, cwd, env: {} })
    assert.deepEqual(ok.checks.map((c) => [c.id, c.status]), [['config', 'skip'], ['server', 'ok'], ['version', 'ok'], ['project', 'ok'], ['query', 'ok'], ['project_host', 'skip']]) // TES-417: no base domain on this server
    assert.equal(ok.ok, true)
    assert.deepEqual(ok.checks.map((c) => c.area), ['configuration', 'network', 'version', 'configuration', 'database', 'network']) // TES-750: grouped like the server's own doctor
    // The engine from /healthz's `database` (0.87 dropped `mode`): never "? mode".
    assert.match(ok.checks.find((c) => c.id === 'server')!.message, /^http:\/\/cms\.test \(Separe \d+\.\d+\.\d+[^,]*, (SQLite|PostgreSQL) database\)$/)
    assert.match(ok.checks.find((c) => c.id === 'query')!.message, /^production: \d+ published documents?$/)
    const denied = await runRemoteDoctor({ url: 'http://cms.test', project: 'nope' }, { fetch, cwd, env: {} })
    assert.equal(denied.checks.find((c) => c.id === 'project')?.status, 'fail')
    assert.equal(denied.checks.find((c) => c.id === 'query')?.status, 'skip')
    const none = await runRemoteDoctor({}, { cwd, env: {} })
    assert.equal(none.checks.find((c) => c.id === 'server')?.status, 'fail')
    assert.equal(none.ok, false)
  } finally { h.cleanup() }
})

test('a website .env.local, then .env, fill in the target (the environment wins)', () => {
  const site = mkdtempSync(join(tmpdir(), 'separe-client-env-'))
  try {
    writeFileSync(join(site, '.env.local'), 'SEPARE_URL=http://127.0.0.1:9\n')
    writeFileSync(join(site, '.env'), 'SEPARE_URL=http://127.0.0.1:8\nSEPARE_PROJECT_ID=from-env\n')
    const run = (extra: Record<string, string>) => {
      const e: Record<string, string | undefined> = { ...process.env, NO_COLOR: '1', ...extra }
      for (const k of ['SEPARE_URL', 'SEPARE_PROJECT_ID', 'SEPARE_TOKEN', 'SEPARE_READ_TOKEN', 'SEPARE_ENV_FILE']) if (!(k in extra)) delete e[k]
      const r = spawnSync(process.execPath, [join(ROOT, 'sdk/cli/client.ts'), 'doctor', '--json'], { cwd: site, env: e, encoding: 'utf8' })
      return JSON.parse(r.stdout) as { url?: string; project?: string }
    }
    assert.deepEqual([run({}).url, run({}).project], ['http://127.0.0.1:9', 'from-env'])
    assert.equal(run({ SEPARE_URL: 'http://127.0.0.1:7' }).url, 'http://127.0.0.1:7')
    assert.equal(run({ SEPARE_ENV_FILE: '.env' }).url, 'http://127.0.0.1:8')
  } finally { rmSync(site, { recursive: true, force: true }) }
})

// TES-495: the engine (type generator, schema code, ACF converter) is AGPL and not in the separe
// package. The client CLI asks the server, or says that the engine comes with @separecms/server.
test('TES-495: without the engine, typegen reads the deployed schema, schema pull asks the server for code, and the rest says what to install', async () => {
  const { spawn } = await import('node:child_process')
  const { createServer } = await import('node:http')
  const { readFileSync } = await import('node:fs')
  const seen: string[] = []
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`)
    req.resume()
    req.on('end', () => {
      if (req.url!.endsWith('/schema/typescript')) return res.end('// deployed types\n')
      if (req.url!.endsWith('/schema/code')) return res.end('// defineType code\n')
      res.setHeader('content-type', 'application/json')
      if (req.url!.endsWith('/schema')) return res.end(JSON.stringify({ version: 7, schema: { types: [{ name: 'post', type: 'document', fields: [] }, { name: 'seo', type: 'object', plugin: 'seo', fields: [] }] } }))
      if (req.url!.endsWith('/plugins')) return res.end(JSON.stringify({ plugins: [{ name: 'demo-plugin', version: '1.0.0', enabled: true }] }))
      res.statusCode = 404; res.end(JSON.stringify({ error: { code: 'not_found', message: 'nope' } }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const site = mkdtempSync(join(tmpdir(), 'separe-client-engine-'))
  const run = (args: string[], extra: Record<string, string> = {}) => new Promise<{ code: number | null; out: string; err: string }>((done) => {
    const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'sdk/cli/client.ts'), ...args], { cwd: site, env: { ...env, SEPARE_CLIENT_ONLY: '1', ...extra } })
    let out = '', err = ''
    p.stdout.on('data', (d) => { out += d })
    p.stderr.on('data', (d) => { err += d })
    p.on('close', (code) => done({ code, out, err: flat(err) })) // TES-811: errors are wrapped to 80 columns
  })
  try {
    // A code schema and no server to ask: the generator is not here.
    writeFileSync(join(site, 'separe.config.json'), JSON.stringify({ schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] }, plugins: [{ name: 'demo-plugin', version: '1.0.0' }] }))
    const alone = await run(['typegen'])
    assert.equal(alone.code, 1)
    assert.match(alone.err, /separe typegen from the schema in separe\.config\.\* needs the Separe engine, which is part of @separecms\/server/)
    assert.match(alone.err, /Next: Deploy the schema \(separe schema deploy\) and run typegen against the server.*npm install --save-dev @separecms\/server/)
    // With a server: its deployed schema, and a line that says so (stderr, so --out and pipes stay clean).
    const target = { SEPARE_URL: url, SEPARE_PROJECT_ID: 'p1' }
    const remote = await run(['typegen'], target)
    assert.equal(remote.code, 0, remote.err)
    assert.equal(remote.out, '// deployed types\n')
    assert.match(remote.err, /typegen: the types come from the schema deployed on http:\/\/127\.0\.0\.1:\d+ \(project p1\)\. Run separe schema deploy first/)
    assert.equal(seen.at(-1), 'GET /v1/projects/p1/schema/typescript')
    const file = await run(['typegen', '--schema', 'separe.config.json'], target)
    assert.equal(file.code, 1)
    assert.match(file.err, /separe typegen --schema needs the Separe engine/)
    // schema pull: JSON is the stored schema without plugin types; TypeScript code is written by the server.
    const json = await run(['schema', 'pull'], target)
    assert.equal(json.code, 0, json.err)
    assert.deepEqual(JSON.parse(json.out).types.map((t: { name: string }) => t.name), ['post'])
    const ts = await run(['schema', 'pull', '--out', 'schema.ts'], target)
    assert.equal(ts.code, 0, ts.err)
    assert.equal(readFileSync(join(site, 'schema.ts'), 'utf8'), '// defineType code\n')
    assert.ok(seen.includes('GET /v1/projects/p1/schema/code'))
    assert.match(ts.out, /Wrote schema version 7 \(1 types\) to schema\.ts/)
    // The plugins part of deploy compares the config's plugins by name and version without the server's plugin loader.
    const plugins = await run(['deploy', '--only', 'plugins', '--dry-run', '--json'], { ...target, SEPARE_TOKEN: 'developer-token' })
    assert.equal(plugins.code, 0, plugins.err + plugins.out)
    assert.deepEqual(JSON.parse(plugins.out).parts.plugins.declared, [{ name: 'demo-plugin', version: '1.0.0', source: 'inline:demo-plugin' }])
    assert.deepEqual(JSON.parse(plugins.out).parts.plugins.problems, [])
    // Engine-only commands name the server package.
    const acf = await run(['migration', 'import-acf', 'export.json'])
    assert.equal(acf.code, 1)
    assert.match(acf.err, /separe migration import-acf runs where the Separe server is installed/)
    // File mode is gone: --root is no option of any command.
    const routes = await run(['pull', 'routes', '--root', site])
    assert.equal(routes.code, 1)
    assert.match(routes.err, /--root/)
  } finally {
    server.close()
    rmSync(site, { recursive: true, force: true })
  }
})

test('TES-495: the client CLI loads no module of src/ (the engine is AGPL; the separe package is MIT)', () => {
  // Every module a client process loads while it runs its commands, recorded by a load hook.
  const script = `
    import { registerHooks } from 'node:module'
    const seen = []
    registerHooks({ load(url, context, nextLoad) { seen.push(url); return nextLoad(url, context) } })
    const { runClient } = await import(${JSON.stringify(join(ROOT, 'sdk/cli/client.ts'))})
    const quiet = () => {}
    Object.assign(console, { log: quiet, error: quiet, warn: quiet })
    process.stdout.write = () => true
    process.stderr.write = () => true
    for (const args of [['typegen'], ['typegen', '--schema', 'x.json'], ['schema', 'diff'], ['schema', 'pull'], ['skills', 'list'], ['routes', 'pull'], ['documents', 'query', '*'], ['doctor', '--json'], ['plugins', 'list'], ['structure', 'pull'], ['firewall', 'pull'], ['cors', 'list'], ['whoami']]) {
      try { await runClient(args) } catch { /* the commands have no server here */ }
    }
    process.stdout.write = quiet
    await import('node:fs').then((fs) => fs.writeFileSync(1, '@@' + JSON.stringify({ all: seen.length, src: seen.filter((u) => u.includes('/src/')), cli: seen.filter((u) => u.includes('/sdk/cli/')).length })))
  `
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { cwd, env: { ...env, SEPARE_CLIENT_ONLY: '1' }, encoding: 'utf8' })
  const result = JSON.parse(r.stdout.slice(r.stdout.lastIndexOf('@@') + 2) || 'null') as { all: number; src: string[]; cli: number } | null
  assert.ok(result, r.stderr)
  assert.ok(result.cli >= 15, `the commands loaded their modules (${result.cli} of sdk/cli)`)
  assert.deepEqual(result.src, [], 'modules of src/ loaded by the client CLI')
})

test('TES-495: the client CLI and the server sort JSON the same way (schema pull writes the same file from both)', async () => {
  const client = await import('../sdk/cli/json.ts')
  const server = await import('../src/lib/json.ts')
  const sample = { title: 'a', _type: 'post', _id: 'x', fields: [{ name: 'b', type: 'string', _key: 'k' }, { z: 1, a: [3, { y: null, _x: true }] }], Body: 1, body: 2 }
  for (const indent of [0, 2]) assert.equal(client.stableStringify(sample, indent), server.stableStringify(sample, indent))
  for (const v of [null, [], {}, 'x', new Map()]) assert.equal(client.isObj(v), server.isObj(v))
})
