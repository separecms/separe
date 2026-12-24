// The behaviour of both CLIs for a person at a terminal: --help never runs the command, a mistyped command is an error
// with a suggestion, user errors are one plain line with the next step (never a stack trace), exit codes are right, and
// reading commands work with what a website has (no token for a public dataset, or only SEPARE_READ_TOKEN).
// The CLIs run as separate processes from the TypeScript sources, as a user runs them.
import '../src/cli/local-server.ts' // TES-818: the data commands (sdk/cli/dataops.ts) run locally through it
import { describe, test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtempSync, rmSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { suggestCommands, unknownCommand, clientCommands, cliHelp, clientHelp } from '../sdk/cli/commands.ts'
import { siteRemote } from '../sdk/cli/remote.ts'
import { documentsCli } from '../sdk/cli/documents.ts'
import { flagMessage } from '../sdk/cli/tty.ts'
import { inProcess, flat } from './cli-helpers.ts'
import { pullCli } from '../sdk/cli/deploy.ts'
import { schemaCli } from '../sdk/cli/schema.ts'
import { apiCli } from '../sdk/cli/api.ts'
import { typegenCli } from '../sdk/cli/typegen.ts'
import { dataopsCli } from '../sdk/cli/dataops.ts'
import { upgradeCli } from '../src/cli/upgrade.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'

const ROOT = join(import.meta.dirname, '..')
const tmp = mkdtempSync(join(tmpdir(), 'separe-cli-ux-'))
after(() => rmSync(tmp, { recursive: true, force: true }))
const dataDir = join(tmp, 'data')
const baseEnv = { ...process.env, SEPARE_URL: '', SEPARE_PROJECT_ID: '', SEPARE_TOKEN: '', SEPARE_READ_TOKEN: '', SEPARE_ENV_FILE: 'none', NO_COLOR: '1', SEPARE_DATA_DIR: dataDir, SEPARE_PUBLIC_URL: '', HOME: tmp }
const run = (file: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, file), ...args], { cwd: tmp, env: { ...baseEnv, ...env }, encoding: 'utf8', timeout: 60_000 })
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr }
}
const server = (args: string[], env?: Record<string, string>) => run('src/cli.ts', args, env)
const serverAsync = (args: string[], env: Record<string, string>) => new Promise<{ code: number | string | null; out: string; err: string; all: string }>((done) => {
  execFile(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'src/cli.ts'), ...args], { cwd: tmp, env: { ...baseEnv, ...env }, encoding: 'utf8', timeout: 170_000 },
    (e, out, err) => done({ code: e ? (e.code ?? null) : 0, out, err, all: out + err }))
})
const client = (args: string[], env?: Record<string, string>) => run('sdk/cli/client.ts', args, { SEPARE_CLIENT_ONLY: '1', ...env })
const noStack = (text: string) => assert.doesNotMatch(text, /\n\s+at .+\(?(file:|node:)/, `no stack trace in:\n${text}`)

// The one full seed takes about as long as everything else here: it runs beside the other tests, which go one at a time
// (some of them replace the console of this process).
describe('the CLIs at a terminal', { concurrency: 2 }, () => {
test('demo: a project someone named Demo site is not the demo; the existing admin is kept; a second run adds nothing', { timeout: 180_000 }, async () => {
  // An admin and a project of their own that has the demo's name (TES-922: the demo is known by what the seed recorded,
  // never by a name). The run below is the one spawned seed of the suite (the wiring); the runs after it add nothing.
  const dir = join(tmp, 'seed-data')
  let app = new App(loadConfig({ dataDir: dir }))
  const owner = app.admin.createUser({ email: 'owner@seed.test', name: 'Owner', isInstanceAdmin: true })
  const id = app.admin.createProject({ name: 'Demo site', ownerId: owner.id }).id
  app.admin.db.close()
  // TES-811: --json, the shape scripts and agents read (fields are only added); the text summary is the same data.
  // SEPARE_IMAGE_CACHE_MB: a small image cache ends the WebP step after the first sizes; all of them are 50 s of CPU.
  const second = await serverAsync(['demo', '--json'], { SEPARE_DATA_DIR: dir, SEPARE_IMAGE_CACHE_MB: '2', XDG_CACHE_HOME: join(tmp, 'no-cache') }) // TES-550: never this machine's demo media cache
  assert.equal(second.code, 0, second.all)
  const j = JSON.parse(second.out)
  assert.deepEqual(Object.keys(j), ['project', 'database', 'organization', 'admin', 'organizations', 'useCases', 'tokens', 'urls', 'images', 'earlier', 'kept'])
  assert.deepEqual(j.kept, [])
  assert.equal(j.project.name, 'Demo site')
  assert.match(j.project.id, /^\w+$/)
  assert.ok(['sqlite', 'postgres'].includes(j.database), j.database)
  assert.equal(j.organization, null)
  assert.deepEqual(Object.keys(j.tokens), ['agent', 'read', 'browser', 'forms', 'export'])
  for (const t of Object.values(j.tokens)) assert.match(t as string, /^tsk_/)
  assert.deepEqual(Object.keys(j.urls), ['studio', 'api'])
  assert.ok(j.urls.api.endsWith(`/p/${j.project.id}/v1`))
  assert.deepEqual(Object.keys(j.images), ['webp', 'avifPending', 'seconds'])
  assert.ok(j.images.webp > 0, 'the first WebP sizes are made')
  // The project that only has the name (the text output says it is left as it is).
  assert.deepEqual(j.earlier, [id])
  // A second seed creates no demo admin and prints no login (was demo-docs "a second seed keeps the existing admin").
  assert.equal(j.admin, null)
  assert.doesNotMatch(second.err, /Seeding|✓/, 'no progress lines in piped output')
  app = new App(loadConfig({ dataDir: dir }))
  assert.deepEqual(app.admin.listUsers().filter((u) => u.isInstanceAdmin).map((u) => u.email), ['owner@seed.test'])
  const projects = app.admin.listProjects().map((p) => p.id)
  app.admin.db.close()
  // TES-922: once more: the Demo site and the use-case projects are kept, nothing is made, no token is printed.
  const third = await serverAsync(['demo', '--json'], { SEPARE_DATA_DIR: dir, XDG_CACHE_HOME: join(tmp, 'no-cache') })
  assert.equal(third.code, 0, third.all)
  const k = JSON.parse(third.out)
  assert.deepEqual(Object.keys(k), Object.keys(j))
  assert.deepEqual([k.project, k.tokens, k.admin, k.useCases, k.earlier, k.images.webp], [j.project, null, null, [], [], 0])
  assert.deepEqual(k.kept.map((p: { projectId: string }) => p.projectId).sort(), [j.project.id, ...j.useCases.map((u: { projectId: string }) => u.projectId)].sort())
  const text = await serverAsync(['demo'], { SEPARE_DATA_DIR: dir, XDG_CACHE_HOME: join(tmp, 'no-cache') })
  assert.equal(text.code, 0, text.all)
  assert.match(text.out, /The demo is here already\. Nothing was added or changed\./)
  assert.match(text.out.replace(/\s+/g, ' '), /Kept: Demo site \(\w+\), .*Nothing in them was changed\. .*Start over: stop the server, move .* away(, point SEPARE_DATABASE_URL at an empty database)? and run separe demo again/)
  assert.doesNotMatch(text.all, /tsk_/)
  app = new App(loadConfig({ dataDir: dir }))
  assert.deepEqual(app.admin.listProjects().map((p) => p.id), projects)
  app.admin.db.close()
})

describe('everything but the seed', { concurrency: 1 }, () => {
test('suggestCommands: typos, names from other tools, and a subcommand without its group', () => {
  assert.deepEqual(suggestCommands('demi'), ['demo'])
  assert.deepEqual(suggestCommands('schem'), ['schema'])
  assert.deepEqual(suggestCommands('docter'), ['doctor'])
  assert.deepEqual(suggestCommands('restore'), ['backup restore'])
  assert.deepEqual(suggestCommands('start'), ['serve'])
  assert.deepEqual(suggestCommands('user'), ['users create', 'users'])
  assert.deepEqual(suggestCommands('migrations')[0], 'database status')
  // TES-818: the commands of earlier releases suggest the command that does their job now (no alias runs them).
  assert.deepEqual(suggestCommands('seed'), ['demo'])
  assert.deepEqual(suggestCommands('site-address'), ['instance address'])
  assert.deepEqual(suggestCommands('schema owner'), ['schema diff'])
  assert.ok(!suggestCommands('migrate-store').includes('storage move'), 'no names from before the launch')
  assert.ok(suggestCommands('export').includes('dataset export'))
  assert.deepEqual(suggestCommands('frobnicate'), [], 'nothing close: no guess')
  assert.ok(suggestCommands('pull').length <= 3, 'at most three')
  // A name for a command the list does not have is not suggested (a list without `serve`).
  assert.deepEqual(suggestCommands('start', clientCommands()), [])
  assert.equal(unknownCommand('demi').hint, 'separe demo (separe --help lists the commands)')
  assert.equal(unknownCommand('frobnicate').hint, 'separe --help lists the commands')
})

test('the help summaries carry no internal ids', () => {
  for (const text of [cliHelp(100), clientHelp(100)]) assert.doesNotMatch(text, /TES-\d+|\(0\.\d+\)/)
})

test('separe-server: an unknown command is an error with a suggestion, not the help with exit code 0', () => {
  const typo = server(['demi'])
  assert.equal(typo.code, 1)
  assert.equal(typo.out, '', 'nothing on stdout')
  // TES-818: the message, the runnable next step, then the code.
  assert.match(typo.err, /✖ Unknown command: separe demi\n {2}Next: separe demo \(separe --help lists the commands\)\n {2}unknown_command\n/)
  // A subcommand without its group (`restore`) and a name with nothing close (`frobnicate`) are the same branch of
  // src/cli.ts with other hints: suggestCommands and unknownCommand (the first test) check those hints.
  for (const h of [['--help'], ['-h'], []]) { // `help` itself: the TES-473 test below
    const r = server(h)
    assert.equal(r.code, 0, h.join(' '))
    assert.match(r.out, /^ {2}init {2,}set up this server/m)
  }
})

test('help, --version, a command\'s --help, a flag error of serve and an unknown command never load the server', () => {
  // The server's modules take about half a second to load; src/cli.ts imports them only for a command that runs.
  // SQLite on every engine: under the loader hooks below, the Postgres adapter's worker thread waits on the blocked main
  // thread and the command hangs; the test is about which modules load, not about the database.
  const loaded = (args: string[]) => {
    const script = `
      import { registerHooks } from 'node:module'
      import { writeSync } from 'node:fs'
      const seen = []
      registerHooks({ load(url, context, nextLoad) { seen.push(url); return nextLoad(url, context) } })
      process.on('exit', () => writeSync(1, '@@' + JSON.stringify(seen.filter((u) => /[/]src[/](server|content)[/]|[/]src[/]store[/](sqlite|postgres)[/]|local-server/.test(u)))))
      process.argv = [process.execPath, 'cli.ts', ...${JSON.stringify(args)}]
      await import(${JSON.stringify(join(ROOT, 'src/cli.ts'))})`
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { cwd: tmp, env: { ...baseEnv, SEPARE_DATA_DIR: join(tmp, 'loaded-data'), SEPARE_DATABASE_URL: '' }, encoding: 'utf8', timeout: 60_000 })
    return JSON.parse(r.stdout.slice(r.stdout.lastIndexOf('@@') + 2)) as string[]
  }
  for (const args of [['help'], ['--version'], ['sede'], ['serve', '--bogus'], ['database', '--help'], ['instance', '--help']]) assert.deepEqual(loaded(args), [], args.join(' '))
  assert.ok(loaded(['instance']).length > 0, 'a command that runs loads them')
})

test('separe: an unknown command suggests the nearest one', () => {
  const r = client(['schem'])
  assert.equal(r.code, 1)
  assert.match(r.err, /Unknown command: separe schem\n {2}Next: separe schema /)
})

test('demo --organization reaches the seed: without an admin it stops with a hint and seeds nothing; without a name it is an error', () => {
  // The flag once parsed as `true` and the plain demo was seeded (demo logins on a real server): the wiring is checked here.
  const dir = join(tmp, 'seed-org-data')
  const r = server(['demo', '--organization', 'Demo'], { SEPARE_DATA_DIR: dir, XDG_CACHE_HOME: join(tmp, 'no-cache') })
  assert.notEqual(r.code, 0, r.all)
  assert.match(r.all, /no admin yet/)
  assert.doesNotMatch(r.all, /Seeded project|password "demo"|tsk_/)
  const bare = server(['demo', '--organization'], { SEPARE_DATA_DIR: dir })
  assert.notEqual(bare.code, 0, bare.all)
  assert.doesNotMatch(bare.all, /Seeded project|tsk_/)
})

test('serve, demo and demo website --help print help and run nothing: no data directory, no project, no server', () => {
  const dir = join(tmp, 'help-data')
  for (const cmd of ['serve', 'demo', 'demo website']) {
    for (const flag of ['--help', '-h']) {
      const r = server([...cmd.split(' '), flag], { SEPARE_DATA_DIR: dir })
      assert.equal(r.code, 0, `${cmd} ${flag}: ${r.all}`)
      assert.match(r.out, new RegExp(`^\\S.*\\n[\\s\\S]*\\nUsage\\n {2}separe ${cmd}`)) // TES-814: the title, then Usage
      assert.equal(r.err, '')
    }
  }
  assert.match(server(['demo', '--photos', '--help'], { SEPARE_DATA_DIR: dir }).out, /--photos/, 'also after another flag')
  assert.ok(!existsSync(dir), 'the data directory was never opened')
})

test('file mode is gone: separe dev is an unknown command that suggests serve, and serve refuses --root', () => {
  const dev = server(['dev'])
  assert.equal(dev.code, 1)
  assert.match(dev.err, /Unknown command: separe dev\n {2}Next: separe serve /)
  const root = server(['serve', '--root', 'x'])
  assert.equal(root.code, 1)
  assert.match(root.err, /Unknown flag --root/)
  for (const r of [dev, root]) noStack(r.all)
})

test('serve: a port in use is one line with the fix, not an unhandled error event', async () => {
  const blocker = createServer()
  const port = await new Promise<number>((res) => blocker.listen(0, '127.0.0.1', () => res((blocker.address() as { port: number }).port)))
  try {
    const r = server(['serve'], { SEPARE_PORT: String(port), SEPARE_HOST: '127.0.0.1', SEPARE_DATA_DIR: join(tmp, 'port-data') })
    assert.equal(r.code, 1)
    assert.match(r.err, new RegExp(`✖ Separe cannot start: port ${port} is already in use\\n {2}Next: `))
    assert.match(flat(r.err), new RegExp(`Next: .*SEPARE_PORT=${port + 1} separe serve`))
    noStack(r.all)
  } finally { blocker.close() }
})

test('users create: the rules of the Studio (email, password length, one user per address) and what to do next', () => {
  const create = (...a: string[]) => server(['users', 'create', ...a])
  const bad = create('--email', 'notanemail', '--password', 'long-enough-password')
  assert.equal(bad.code, 1)
  assert.match(bad.err, /✖ "notanemail" is not an email address/)
  const short = create('--email', 'a@example.com', '--password', 'short')
  assert.equal(short.code, 1)
  assert.match(short.err, /✖ Password must be at least 10 characters/)
  assert.ok(!existsSync(dataDir) || !readdirSync(dataDir).length, 'refused before the database is opened')
  const ok = create('--email', 'Jana@Example.com', '--password', 'long-enough-password', '--admin')
  assert.equal(ok.code, 0, ok.all)
  assert.match(ok.out, /✓ Created jana@example\.com \(usr_\w+\) as instance admin\n {2}Sign in: http:\/\/localhost:\d+\/admin\//)
  const again = create('--email', 'jana@example.com', '--password', 'long-enough-password')
  assert.equal(again.code, 1)
  assert.match(again.err, /✖ A user with the email jana@example\.com exists already\n {2}Next: [\s\S]*\n {2}user_exists\n/)
  assert.doesNotMatch(again.err, /UNIQUE constraint/)
  const app = new App(loadConfig({ dataDir }))
  assert.equal(app.admin.listUsers().length, 1)
  app.admin.db.close()
})

test('an error a command does not catch is one line; --project names the projects of the data directory', () => {
  const r = server(['backup', 'list', '--project', 'nope'])
  assert.equal(r.code, 1)
  // TES-811, TES-818: the sentence, the details as key: value lines, the next step (wrapped under itself), the code last.
  assert.match(r.err, /^✖ Project nope not found\n( {2}project: nope\n)?( {2}Next: .*\n( {8}\S.*\n)*)? {2}not_found · HTTP 404\n$/)
  noStack(r.all)
  // Two projects: the error lists each id with its name.
  const app = new App(loadConfig({ dataDir }))
  const owner = app.admin.listUsers()[0]
  const a = app.admin.createProject({ name: 'Shop', ownerId: owner.id }), b = app.admin.createProject({ name: 'Blog', ownerId: owner.id })
  app.admin.db.close()
  const list = server(['backup', 'list'])
  assert.equal(list.code, 1)
  assert.match(list.err, /✖ This data directory has 2 projects: pass --project <id>\n {2}Next: Projects: [\s\S]*\n {2}bad_request · HTTP 400\n/)
  assert.ok(flat(list.err).includes(`${a.id} (Shop)`) && flat(list.err).includes(`${b.id} (Blog)`), list.err)
})

test('pull routes and pull firewall without a server say what is missing', () => {
  for (const part of ['routes', 'firewall']) {
    const none = client(['pull', part])
    assert.equal(none.code, 1)
    assert.match(none.err, new RegExp(`^✖ No server: separe pull ${part} needs the URL of your Separe server\\n {2}Next: Pass --url <server> --project <id>`))
    const noProject = client(['pull', part, '--url', 'http://127.0.0.1:9'])
    assert.equal(noProject.code, 1)
    assert.match(noProject.err, /^✖ No project: remote mode needs --project\n {2}Next: Pass --project/)
  }
})

test('an unknown flag is reported without parseArgs\' advice about positionals', () => {
  assert.equal(flagMessage("Unknown option '--dry-run'. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- \"--dry-run\""), "Unknown option '--dry-run'")
  assert.equal(flagMessage('Something else. To be kept.'), 'Something else. To be kept.')
  for (const r of [client(['agents', 'skills', '--bogus']), server(['users', 'create', '--bogus']), server(['doctor', '--bogus'])]) {
    assert.notEqual(r.code, 0)
    assert.match(r.err, /Unknown flag --bogus\n/)
    assert.doesNotMatch(r.err, /To specify a positional argument/)
  }
})

test('separe-server doctor --url runs the remote checks; --remote is no flag', () => {
  const r = server(['doctor', '--url', 'http://127.0.0.1:9', '--project', 'p1', '--json'])
  assert.equal(r.code, 1)
  const report = JSON.parse(r.out)
  assert.equal(report.url, 'http://127.0.0.1:9')
  assert.equal(report.checks.find((c: { id: string }) => c.id === 'server').status, 'fail')
  const old = server(['doctor', '--remote'])
  assert.notEqual(old.code, 0)
  assert.match(old.err, /Unknown flag --remote/)
})

test('tokens create: --organizations is the one flag for organizations, personal and instance tokens alike', () => {
  const personal = server(['tokens', 'create', '--personal', '--email', 'nobody@example.com', '--organizations', 'org1'])
  assert.notEqual(personal.code, 0)
  assert.match(personal.all, /No active user nobody@example.com/)
  const old = server(['tokens', 'create', '--personal', '--email', 'nobody@example.com', '--organization', 'org1'])
  assert.match(old.err, /Unknown flag --organization\b/)
})

test('TES-467: strict flags everywhere: an unknown flag is an error with the closest flag; serve, dev and demo too', async () => {
  const typo = server(['backup', 'prune', '--keep-lst', '3'])
  assert.equal(typo.code, 1)
  assert.match(typo.err, /✖ Unknown flag --keep-lst\n {2}Next: Did you mean --keep-last\?/)
  // Every command refuses an unknown flag before anything runs; serve and demo are parsed by src/cli.ts itself.
  for (const args of [['pull', 'routes', '--dryrun'], ['firewall', 'block', '--bogus'], ['demo', '--photo'], ['serve', '--bogus']]) {
    const r = server(args)
    assert.notEqual(r.code, 0, args.join(' '))
    assert.match(r.err, /Unknown flag --/, args.join(' '))
    noStack(r.all)
    if (args[0] === 'demo') assert.match(r.err, /Did you mean --photos\?/)
  }
  // Commands that print the flag error themselves and return 1.
  for (const [name, fn] of [['api', () => apiCli(['GET', 'members', '--bogus'])], ['typegen', () => typegenCli(['--bogus'])]] as const) {
    const r = await inProcess(fn)
    assert.equal(r.code, 1, name)
    assert.match(r.all, /Unknown flag --bogus/, name)
    noStack(r.all)
  }
  const missing = await inProcess(() => dataopsCli('dataset', ['export', '--out']))
  assert.equal(missing.code, 1)
  assert.match(missing.all, /--out needs a value/)
})

test('TES-473: one help name rule: help and messages name commands `separe <command>`; separe-server only in a line that runs it (npx)', async () => {
  const help = server(['help'])
  assert.equal(help.code, 0)
  for (const [name, r] of [['help', { code: help.code, all: help.out }], ['upgrade --help', await inProcess(() => upgradeCli(['--help']))], ['backup server --help', await inProcess(() => dataopsCli('backup', ['server', '--help']))], ['backup --help', await inProcess(() => dataopsCli('backup', ['--help']))]] as const) {
    assert.equal(r.code, 0, name)
    assert.doesNotMatch(r.all, /(?<!npx )separe-server [a-z]/, `${name}:\n${r.all}`)
  }
  // The source of the server CLI's own help and messages follows it too (comments and npx lines aside).
  for (const f of ['src/cli/upgrade.ts', 'src/cli/server-backup.ts', 'sdk/cli/doctor-remote.ts']) {
    const code = readFileSync(join(import.meta.dirname, '..', f), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n')
    assert.doesNotMatch(code, /(?<!npx )separe-server (?!-)[a-z]/, f)
  }
})

test('TES-467: one exit code for command groups: bare or unknown subcommand 1, --help 0', async () => {
  const groups: Record<string, (argv: string[]) => Promise<number>> = {
    pull: (a) => pullCli(a), schema: (a) => schemaCli(a), backup: (a) => dataopsCli('backup', a), migration: (a) => dataopsCli('migration', a),
  }
  for (const [g, cli] of Object.entries(groups)) {
    assert.equal((await inProcess(() => cli([]))).code, 1, `${g} without a subcommand`)
    assert.equal((await inProcess(() => cli(['nosuchsub']))).code, 1, `${g} nosuchsub`)
    assert.equal((await inProcess(() => cli(['--help']))).code, 0, `${g} --help`)
  }
  // src/cli.ts exits with the code the group returns, both ways.
  assert.equal(server(['backup', 'nosuchsub']).code, 1)
  assert.equal(server(['instance', '--help']).code, 0)
})

test('token order: reading commands take SEPARE_READ_TOKEN; schema and structure fall back to it', () => {
  const both = { SEPARE_URL: 'http://cms.test', SEPARE_PROJECT_ID: 'p1', SEPARE_READ_TOKEN: 'read', SEPARE_TOKEN: 'write' }
  const readOnly = { SEPARE_URL: 'http://cms.test', SEPARE_PROJECT_ID: 'p1', SEPARE_READ_TOKEN: 'read' }
  assert.equal(siteRemote({}, undefined, { env: both, read: 'fallback' })!.token, 'write', 'the write token wins where a command may write')
  assert.equal(siteRemote({}, undefined, { env: readOnly, read: 'fallback' })!.token, 'read', 'a website with only its read token can still pull and diff')
  assert.equal(siteRemote({}, undefined, { env: readOnly })!.token, undefined, 'a writing command never takes the read token')
  assert.match(siteRemote({}, undefined, { env: readOnly, read: 'fallback' })!.tokenFrom, /--token or SEPARE_TOKEN or SEPARE_READ_TOKEN/)
})

test('documents query and get: a public dataset needs no token; a private one answers with the hint', async () => {
  const calls: { url: string; auth: string | null }[] = []
  const fetch = async (url: string, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get('authorization')
    calls.push({ url, auth })
    if (url.includes('/query/staging')) return Response.json({ error: { code: 'unauthorized', message: 'Dataset "staging" is private; send a token', hint: 'Send Authorization: Bearer <token>' } }, { status: 401 })
    return Response.json(url.includes('/doc/') ? { documents: [{ _id: 'a' }] } : { result: 7 })
  }
  const lines: string[] = []
  const print = (l: string) => lines.push(l)
  const target = ['--url', 'http://cms.test', '--project', 'p1']
  assert.equal(await documentsCli(['query', 'count(*)', ...target], print, { fetch, cwd: tmp }), 0)
  assert.deepEqual(lines, ['7'])
  assert.equal(calls[0].auth, null, 'no token was sent, and none was asked for')
  assert.equal(await documentsCli(['get', 'a', ...target], print, { fetch, cwd: tmp }), 0)
  lines.length = 0
  assert.equal(await documentsCli(['query', 'count(*)', '--dataset', 'staging', ...target], print, { fetch, cwd: tmp, error: print }), 1) // TES-705: errors go to standard error
  assert.match(lines.join('\n'), /✖ Dataset "staging" is private; send a token\n {2}Next: [\s\S]*\n {2}unauthorized · HTTP 401/)
  assert.match(flat(lines.join('\n')), /Next: .*content:read: pass --token, or set SEPARE_READ_TOKEN or SEPARE_TOKEN/)
  assert.doesNotMatch(lines.join('\n'), /Authorization: Bearer/, 'TES-531: the CLI\'s hint wins over the server\'s HTTP-shaped one on a 401')
  // A specific 401 keeps the server's hint (a revoked instance token, an orphaned login): only the generic one is replaced.
  const specific = async (url: string) => Response.json({ error: { code: 'invalid_token', message: 'This instance token was revoked', hint: 'An instance admin creates a new one under Server admin › API' } }, { status: 401 })
  lines.length = 0
  assert.equal(await documentsCli(['query', 'count(*)', '--dataset', 'staging', '--token', 'tsi_x', ...target], print, { fetch: specific as never, cwd: tmp, error: print }), 1)
  assert.match(lines.join('\n'), /Next: An instance admin creates a new one under Server admin › API/)
  // With a token it is sent.
  assert.equal(await documentsCli(['query', 'count(*)', '--token', 'tsk_x', ...target], print, { fetch, cwd: tmp }), 0)
  assert.equal(calls.at(-1)!.auth, 'Bearer tsk_x')
})

test('init without a terminal and without answers: cancelled with the way to run it unattended', () => {
  const dir = join(tmp, 'init')
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'src/cli.ts'), 'init', '--dir', dir], { cwd: tmp, env: baseEnv, encoding: 'utf8', input: '', timeout: 60_000 })
  assert.equal(r.status, 130)
  assert.match(r.stdout, /Cancelled\. Nothing was written\.\n.*separe init --yes/)
  assert.ok(!existsSync(join(dir, '.env')))
})

// TES-690: findings of the first install on a server without projects.
test('TES-690: started as separe-server, help and hints name separe-server; data output is left alone', async () => {
  const { asInvoked, invokedName } = await import('../src/cli/invoked.ts')
  assert.equal(invokedName('/app/node_modules/.bin/separe-server'), 'separe-server')
  assert.equal(invokedName('/app/node_modules/@separecms/server/src/cli.js'), 'separe-server')
  assert.equal(invokedName('/app/node_modules/.bin/separe'), 'separe')
  assert.equal(invokedName('/repo/src/cli.ts'), 'separe')
  assert.equal(asInvoked('Unknown command: separe nope\n  Next: separe --help lists the commands', 'separe-server'), 'Unknown command: separe-server nope\n  Next: separe-server --help lists the commands')
  assert.equal(asInvoked('with separe init --project <name>, or separe demo', 'separe-server'), 'with separe-server init --project <name>, or separe-server demo')
  // Not a command of the CLI, a package name or already the full name: unchanged.
  for (const same of ['npm create separe my-cms', 'the separe package', 'npx separe-server doctor', 'import from separe/schema']) assert.equal(asInvoked(same, 'separe-server'), same)
  assert.equal(asInvoked('separe demo', 'separe'), 'separe demo')
  // TES-747: `npx separe <website command>` keeps the docs' name (the separe package comes with the server); a server
  // command after npx takes the started name.
  assert.equal(asInvoked('deploy changes with npx separe login, then npx separe schema deploy', 'separe-server'), 'deploy changes with npx separe login, then npx separe schema deploy')
  assert.equal(asInvoked('run npx separe demo, then separe login', 'separe-server'), 'run npx separe demo, then separe-server login', 'demo website runs in the client, so npx separe demo keeps its name')
  assert.equal(asInvoked('run npx separe init, then separe login', 'separe-server'), 'run npx separe-server init, then separe-server login')
  // A real process under the name separe-server.
  const { symlinkSync } = await import('node:fs')
  const bin = join(tmp, 'separe-server')
  symlinkSync(join(ROOT, 'src/cli.ts'), bin)
  const as = (args: string[]) => { const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', bin, ...args], { cwd: tmp, env: { ...baseEnv, SEPARE_DATA_DIR: join(tmp, 'data-690') }, encoding: 'utf8', timeout: 60_000 }); return { code: r.status, out: r.stdout, all: r.stdout + r.stderr } }
  assert.match(as(['--help']).out, /^separe-server <command> --help shows its options/m)
  const none = as(['nope'])
  assert.equal(none.code, 1)
  assert.match(none.all, /Unknown command: separe-server nope/)
  // No projects: database status still answers (the schema migrations, the database, an empty search index).
  const status = as(['database', 'status', '--json'])
  assert.equal(status.code, 0, status.all)
  assert.ok(JSON.parse(status.out).migrations, status.out)
  // backup server verify without an id: an error with a hint while there is none, then the newest archive.
  const empty = as(['backup', 'server', 'verify'])
  assert.equal(empty.code, 1)
  assert.match(empty.all, /No server backups to verify[\s\S]*separe-server backup server create/)
  assert.equal(as(['backup', 'server', 'create']).code, 0)
  const verified = as(['backup', 'server', 'verify'])
  assert.equal(verified.code, 0, verified.all)
  assert.match(verified.all, /Verifying the newest archive, bkr_/)
  assert.match(verified.out, /^✓ The archive bkr_\w+ is whole: /)
  // TES-691: doctor writes to standard output directly, and a data command still names itself in its own error.
  const doctor = as(['doctor'])
  assert.match(doctor.out, /separe-server init/)
  assert.doesNotMatch(doctor.out, /`separe init/)
  assert.match(as(['project', 'nope']).all, /Unknown command: separe-server project nope[\s\S]*separe-server project list/) // TES-698: list is a command now
})

test('TES-747: --no-color is a global flag: demo, serve and client commands take it; a misspelled flag is still refused', () => {
  for (const r of [server(['demo', '--no-color', '--help']), server(['serve', '--help', '--no-color']), client(['pull', '--no-color', '--help'])]) {
    assert.equal(r.code, 0, r.all)
    assert.doesNotMatch(r.all, /Unknown flag/)
    assert.doesNotMatch(r.all, /\x1b\[/, 'no colour')
  }
  const refused = server(['demo', '--no-colour'])
  assert.equal(refused.code, 1)
  assert.match(refused.all, /Unknown flag --no-colour/)
})

// TES-746: `npx separe …` in a server directory hands over to the server CLI; both read ./.env.local, then ./.env, for
// the website-side commands, and the hints say where they looked. Server commands read only the .env.
test('TES-746: both CLIs read ./.env.local then ./.env for client commands; serve and doctor keep the .env', async () => {
  const { readsSiteEnv } = await import('../sdk/cli/commands.ts')
  for (const yes of [['schema', 'diff'], ['typegen'], ['documents', 'query', '*'], ['whoami'], ['login'], ['doctor', '--url', 'http://x'], ['deploy'], ['pull', 'settings'], ['agents'], ['demo', 'website'], ['backup', 'list', '--url', 'http://x']]) assert.equal(readsSiteEnv(yes), true, yes.join(' '))
  for (const no of [['serve'], ['demo'], ['doctor'], ['backup', 'server', 'create'], ['backup', 'list'], ['documents', 'validate'], ['init'], ['users', 'list'], ['instance']]) assert.equal(readsSiteEnv(no), false, no.join(' '))
  const dir = join(tmp, 'site-env')
  const { mkdirSync, writeFileSync } = await import('node:fs')
  mkdirSync(dir, { recursive: true })
  const port = await new Promise<number>((res) => { const s = createServer().listen(0, () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)) }) })
  const env: Record<string, string | undefined> = { ...baseEnv, SEPARE_ENV_FILE: undefined, SEPARE_URL: undefined, SEPARE_PORT: undefined, PORT: undefined, SEPARE_DATA_DIR: join(dir, 'data') }
  const at = (file: string, args: string[], extra: Record<string, string> = {}) => { const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, file), ...args], { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8', timeout: 60_000 }); return { code: r.status, all: r.stdout + r.stderr } }
  // No URL anywhere: the hint names the files it read.
  for (const file of ['src/cli.ts', 'sdk/cli/client.ts']) {
    const none = at(file, ['whoami'], { SEPARE_CLIENT_ONLY: '1' })
    assert.equal(none.code, 1)
    assert.match(flat(none.all), /No server[\s\S]*SEPARE_URL is read from the environment, \.\/\.env\.local and \.\/\.env/, `${file}: ${none.all}`)
  }
  // .env.local wins over .env, in both CLIs.
  writeFileSync(join(dir, '.env.local'), `SEPARE_URL=http://127.0.0.1:${port}\nSEPARE_PORT=notaport\n`)
  writeFileSync(join(dir, '.env'), 'SEPARE_URL=http://127.0.0.1:1\n')
  for (const file of ['src/cli.ts', 'sdk/cli/client.ts']) {
    const r = at(file, ['whoami'], { SEPARE_CLIENT_ONLY: '1' })
    assert.match(r.all, new RegExp(`http://127\\.0\\.0\\.1:${port}`), `${file}: ${r.all}`) // the URL of .env.local, not .env's
  }
  // The server's own checks never read .env.local (SEPARE_PORT there is not this server's port).
  const doctor = at('src/cli.ts', ['doctor', '--only', 'config', '--json'])
  const check = JSON.parse(doctor.all.slice(doctor.all.indexOf('{'))).checks[0]
  assert.notEqual(check.status, 'fail', doctor.all)
  assert.doesNotMatch(JSON.stringify(check), /notaport/)
  // A 401 without a token names the files too.
  const { remoteFetch } = await import('../sdk/cli/remote.ts')
  const { loadSiteEnvFiles } = await import('../sdk/cli/env-file.ts')
  loadSiteEnvFiles({ SEPARE_ENV_FILE: 'none' }, dir)
  const e401 = await remoteFetch({ url: 'http://cms.test', tokenFrom: '--token or SEPARE_TOKEN, or run separe login', fetch: async () => Response.json({ error: { code: 'unauthorized', message: 'Authentication required' } }, { status: 401 }) }, 'GET', '/v1/x').then(() => null, (e) => e)
  assert.match(e401.hint, /Pass --token or SEPARE_TOKEN, or run separe login \(variables are read from the environment\)/)
  loadSiteEnvFiles({}, dir)
  const again = await remoteFetch({ url: 'http://cms.test', tokenFrom: '--token or SEPARE_TOKEN, or run separe login', fetch: async () => Response.json({ error: { code: 'unauthorized', message: 'Authentication required' } }, { status: 401 }) }, 'GET', '/v1/x').then(() => null, (e) => e)
  assert.match(again.hint, /variables are read from the environment, \.\/\.env\.local and \.\/\.env/)
})
})
})
