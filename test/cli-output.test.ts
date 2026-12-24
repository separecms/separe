// TES-977: what the commands print. The table and the counts of the kit, one JSON document on standard output with
// --json, errors on standard error, and flags that would do nothing.
import '../src/cli/local-server.ts' // the server in-process, as separe-server has it
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { minute, reflow, spellCounts, table } from '../sdk/cli/layout.ts'
import { CliError, printError, takeGlobalFlags } from '../sdk/cli/tty.ts'
import { dataopsCli } from '../sdk/cli/dataops.ts'
import { documentsCli } from '../sdk/cli/documents.ts'
import { firewallCli } from '../sdk/cli/firewall.ts'
import { schemaCli } from '../sdk/cli/schema.ts'
import { serverBackupCli } from '../src/cli/server-backup.ts'
import { instanceCli } from '../src/cli/instance.ts'
import { databaseCli } from '../src/cli/database.ts'
import { setInstanceModules } from '../src/modules.ts'
import { securityHarness } from './security-helpers.ts'
import { flat, inProcess, withEnv } from './cli-helpers.ts'

const h = await securityHarness()
const dir = mkdtempSync(join(tmpdir(), 'separe-cli-output-'))
after(() => { h.cleanup(); rmSync(dir, { recursive: true, force: true }) })
/** As the two CLIs start a command: the global flags are read first (--json decides how an error looks). */
const cli = (fn: (argv: string[]) => Promise<number>, ...argv: string[]) => withEnv({ SEPARE_DATA_DIR: h.app.config.dataDir, NO_COLOR: '1' }, () => inProcess(() => fn(takeGlobalFlags(argv) ?? argv)))
const dataset = (argv: string[]) => dataopsCli('dataset', argv), backup = (argv: string[]) => dataopsCli('backup', argv), migration = (argv: string[]) => dataopsCli('migration', argv)
const documents = (argv: string[]) => documentsCli(argv)
const parsed = (r: { code: number; out: string; all: string }) => { assert.equal(r.code, 0, r.all); return JSON.parse(r.out) }
const refused = (r: { code: number; out: string; err: string; all: string }, code: string) => {
  assert.notEqual(r.code, 0, r.all)
  assert.equal(r.out, '', 'nothing on standard output')
  assert.equal(JSON.parse(r.err).error.code, code)
}

test('table: text columns give up room first, so ids, addresses and dates stay whole', () => {
  const rows = [['on', 'Weekly editorial digest of the team', '2026-12-28 07:00 UTC', 'dig_k6jztnc7v6ggd1knrb68'], ['off', 'Daily', '-', 'dig_56qye4d1j2mp6ydq07dr']]
  const header = ['STATE', 'NAME', 'NEXT RUN', 'ID']
  for (const width of [66, 80, 100]) {
    const lines = table(rows, { header, width, indent: 0 }).split('\n')
    for (const l of lines) assert.ok(l.length <= width, `${width}: ${l}`)
    assert.match(lines[1], /2026-12-28 07:00 UTC {2}dig_k6jztnc7v6ggd1knrb68$/, `${width}`)
  }
  assert.match(table(rows, { header, width: 80, indent: 0 }), /Weekly[^\n]*… {2}2026/)
  assert.match(table(rows, { header, width: Infinity }), /Weekly editorial digest of the team/, 'piped: whole cells')
  // Too narrow for the ids: cut at the edge, still one line per row.
  assert.deepEqual(table(rows, { header, width: 40, indent: 0 }).split('\n').filter((l) => l.length > 40), [])
  assert.equal(minute('2026-12-28T07:00:12.345Z'), '2026-12-28 07:00')
  assert.equal(minute(null), '')
})

test('spellCounts: "2 error(s)" of a server message is written out; a URL and an agreeing verb are left', () => {
  assert.equal(spellCounts('2 error(s)'), '2 errors')
  assert.equal(spellCounts('1 error(s) in the file'), '1 error in the file')
  assert.equal(spellCounts('3 invalid entry(s)'), '3 invalid entries')
  assert.equal(spellCounts('1 row(s) are invalid'), '1 row(s) are invalid')
  assert.equal(spellCounts('Only http(s) addresses'), 'Only http(s) addresses')
  const lines: string[] = []
  printError(new CliError('Schema has 2 problem(s)', { hint: 'Fix 1 path(s)' }), { print: (l) => lines.push(l) })
  assert.match(lines.join('\n'), /^✖ Schema has 2 problems\n {2}Next: Fix 1 path$/m)
})

test('reflow: the indented details under a ✓ line keep their own lines', () => {
  const text = '✓ Made a one-time link for a@example.com\n  Open it, choose a password, then sign in:\n  https://cms.example.com/admin/reset#ticket=abc'
  for (const w of [80, 100]) assert.equal(reflow(text, w), text)
  for (const l of reflow(text, 44).split('\n').filter((x) => !x.includes('https:'))) assert.ok(l.length <= 44, l)
})

test('--dry-run is refused where a command has no dry run, and nothing happens', async () => {
  const snap = parsed(await cli(backup, 'create', '--project', h.pid, '--json'))
  refused(await cli(backup, 'delete', snap.id, '--project', h.pid, '--dry-run', '--yes', '--json'), 'bad_flag')
  refused(await cli(backup, 'prune', '--project', h.pid, '--keep-last', '1', '--dry-run', '--yes', '--json'), 'bad_flag')
  assert.deepEqual(parsed(await cli(backup, 'list', '--project', h.pid, '--json')).map((s: { id: string }) => s.id), [snap.id], 'the snapshot is still there')
  refused(await cli(serverBackupCli, 'create', '--dry-run', '--json'), 'bad_flag')
  assert.deepEqual(parsed(await cli(serverBackupCli, 'list', '--json')), [])
  refused(await cli(instanceCli, 'off', 'forms', '--dry-run', '--json'), 'bad_flag')
  refused(await cli(databaseCli, 'rebuild-search', '--dry-run', '--json'), 'bad_flag')
  const text = await cli(dataset, 'export', '--project', h.pid, '--dry-run')
  assert.match(flat(text.err), /✖ separe dataset export does not take --dry-run Next: --dry-run is for dataset import, dataset promote/)
})

test('dataset, backup and documents --json: one JSON document, also where a file is written or something is removed', async () => {
  const file = join(dir, 'site.tar.gz')
  const exported = parsed(await cli(dataset, 'export', '--project', h.pid, '--out', file, '--json'))
  assert.ok(existsSync(file))
  assert.equal(exported.bytes, readFileSync(file).length)
  assert.ok(exported.file.endsWith('site.tar.gz'))
  assert.ok(Array.isArray(exported.datasets))

  const snap = parsed(await cli(backup, 'create', '--project', h.pid, '--json'))
  const shown = parsed(await cli(backup, 'show', snap.id, '--project', h.pid, '--out', join(dir, 'snap.tar.gz'), '--json'))
  assert.deepEqual(Object.keys(shown), ['id', 'file', 'bytes'])
  assert.equal(parsed(await cli(backup, 'delete', snap.id, '--project', h.pid, '--yes', '--json')).deleted.id, snap.id)
  const added = parsed(await cli(backup, 'schedule', 'add', '--name', 'Nightly', '--cron', '0 3 * * *', '--project', h.pid, '--json'))
  assert.deepEqual(parsed(await cli(backup, 'schedule', 'remove', added.id, '--project', h.pid, '--json')), { removed: { id: added.id } })
  refused(await cli(backup, 'schedule', '--project', h.pid, '--json'), 'bad_request')
  refused(await cli(backup, 'targets', 'nope', '--project', h.pid, '--json'), 'unknown_command')

  const v = parsed(await cli(documents, 'validate', '--project', h.pid, '--json'))
  assert.deepEqual(Object.keys(v), ['valid', 'documents', 'errors'])
  assert.deepEqual([v.valid, v.errors], [true, []])
  refused(await cli(dataset, 'list', '--project', 'nope', '--json'), 'not_found')
  refused(await cli(dataset, 'list', '--nope', '--json'), 'unknown_flag')
})

test('migration run --json: the object of one dataset, one document for several', async () => {
  const file = join(import.meta.dirname, 'fixtures', 'migrations', 'shout-titles.js')
  await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'second' } })
  const names = parsed(await cli(dataset, 'list', '--project', h.pid, '--json')).map((d: { name: string }) => d.name) as string[]
  const one = parsed(await cli(migration, 'run', file, '--project', h.pid, '--datasets', names[0], '--dry-run', '--json'))
  assert.ok(!('datasets' in one))
  assert.ok(names.length > 1, 'the project has two datasets')
  const all = parsed(await cli(migration, 'run', file, '--project', h.pid, '--datasets', names.join(','), '--dry-run', '--json'))
  assert.deepEqual(Object.keys(all), ['datasets'])
  assert.equal(all.datasets.length, names.length)
  assert.deepEqual(Object.keys(all.datasets[0]), Object.keys(one))
})

test('schema pull --json: the facts of the file, or the code as a field', async () => {
  const deployed = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  assert.ok(deployed.status < 300, deployed.text)
  const out = join(dir, 'schema.ts')
  let text = ''
  const pull = async (...argv: string[]) => { text = ''; const r = await cli((a) => schemaCli(a, (s) => { text += s }), 'pull', '--project', h.pid, '--format', 'ts', '--json', ...argv); return parsed({ ...r, out: text }) }
  const written = await pull('--out', out)
  assert.deepEqual([written.file, written.format, written.types], [out, 'ts', 1])
  assert.ok(Number.isInteger(written.version))
  const code = await pull()
  assert.equal(code.file, null)
  assert.equal(code.code, readFileSync(out, 'utf8'))
})

test('firewall --json: a block is stored, and update-lists prints its report', async () => {
  setInstanceModules(h.app, { firewall: true } as never)
  const blocked = parsed(await cli(firewallCli, 'block', '203.0.113.7', '--json'))
  assert.equal(blocked.plan.target, '203.0.113.7')
  // A second process reads the ban from the database: with --json it was only in the memory of the first.
  assert.ok(parsed(await cli(firewallCli, '--json')).bans.some((b: { target: string }) => b.target === '203.0.113.7'))
  parsed(await cli(firewallCli, 'unblock', '203.0.113.7', '--json'))
  assert.ok(!parsed(await cli(firewallCli, '--json')).bans.some((b: { target: string }) => b.target === '203.0.113.7'))
  assert.deepEqual(parsed(await cli(firewallCli, 'update-lists', '--json')), { dryRun: false, changed: false })
  refused(await cli(firewallCli, 'block', '--json'), 'bad_request')
})

test('piped text: a summary with ✓, plural counts, no colour codes, 80 columns', async () => {
  for (const r of [
    await cli(backup, 'create', '--project', h.pid, '--label', 'Kit'),
    await cli(backup, 'list', '--project', h.pid),
    await cli(documents, 'validate', '--project', h.pid),
    await cli(instanceCli, 'on', 'forms'),
    await cli(serverBackupCli, 'create'),
  ]) {
    assert.equal(r.code, 0, r.all)
    assert.doesNotMatch(r.all, /\x1b|\(s\)/)
  }
  const on = await cli(instanceCli, 'on', 'forms')
  assert.match(on.out, /^✓ Turned on forms\./)
  const status = await cli(databaseCli, 'status')
  assert.equal(status.code, 0, status.all)
  for (const l of status.out.split('\n')) assert.ok(l.length <= 80 || /\S{40}|separe(-server)? database /.test(l), l)
})
