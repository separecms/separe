// 2026-12-10: the one shape of a health check (src/setup/doctor-checks.ts): every check has a title, an area and a guide
// that exists; a result that warns or fails says why it matters and what fixes it; the commands of a hint are listed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { CHECKS, DOCTOR_AREAS, DOCTOR_CHECKS, backupsScreenLabel, commandsOf, describeCheck, type CheckResult } from '../src/setup/doctor-checks.ts'
import { runDoctor } from '../src/setup/doctor.ts'
import { markdownHeadings } from '../src/lib/markdown.ts'
import { upgradeHint } from '../src/updates/install.ts'

const ROOT = resolve(import.meta.dirname, '..')

test('every check has a title, a known area and a guide page with its anchor', () => {
  assert.deepEqual(DOCTOR_CHECKS, Object.keys(CHECKS))
  for (const [id, c] of Object.entries(CHECKS)) {
    assert.ok(c.title && c.why.endsWith('.'), id)
    assert.ok((DOCTOR_AREAS as string[]).includes(c.area), `${id}: area ${c.area}`)
    const [file, anchor] = c.docs.split('#')
    assert.ok(existsSync(resolve(ROOT, file)), `${id}: ${file}`)
    if (anchor) assert.ok(markdownHeadings(readFileSync(resolve(ROOT, file), 'utf8')).some((h) => h.anchor === anchor), `${id}: ${c.docs}`)
  }
  // Every area has at least one check.
  for (const a of DOCTOR_AREAS) assert.ok(Object.values(CHECKS).some((c) => c.area === a), a)
})

test('the commands of a hint: its command spans, or the whole hint when it is one', () => {
  assert.deepEqual(commandsOf('Add one in Settings › Data › Backups, or `separe backup schedule add --project <id>` (docs/x.md)'), ['separe backup schedule add --project <id>'])
  assert.deepEqual(commandsOf('chmod 600 /srv/cms/.env'), ['chmod 600 /srv/cms/.env'])
  assert.deepEqual(commandsOf('Use `openssl rand -base64 32`. Changing it makes `SEPARE_SECRET_KEY` …'), ['openssl rand -base64 32'])
  assert.deepEqual(commandsOf('Separe needs Node.js 24 or newer (it runs TypeScript directly): https://nodejs.org'), [])
  assert.deepEqual(commandsOf('npx separe-server upgrade --dry-run, then npx separe-server upgrade (notes: x)'), [])
})

test('TES-775: the version check names the host command of an install by the script, and Health lists its steps to copy', () => {
  const cfg = { dataDir: '/data' }
  const notes = 'https://github.com/separecms/separe/releases/tag/v0.31.0'
  const host = upgradeHint({ method: 'docker', dir: '/srv/separe', installer: true, hostCommand: 'separe-server' }, '0.31.0', notes, cfg)
  assert.equal(host, `\`sudo separe-server upgrade --version v0.31.0\`, then \`sudo separe-server doctor\` (notes: ${notes})`)
  assert.deepEqual(commandsOf(host), ['sudo separe-server upgrade --version v0.31.0', 'sudo separe-server doctor'])
  // Without the host command: the script's curl line (with the folder) and docker compose exec.
  const fallback = upgradeHint({ method: 'docker', dir: '/srv/separe', installer: true }, '0.31.0', notes, cfg)
  assert.deepEqual(commandsOf(fallback), ['curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --version v0.31.0 --dir /srv/separe', 'cd /srv/separe && sudo docker compose exec separe separe-server doctor'])
  assert.equal(upgradeHint({ method: 'npm', dir: '/opt/separe' }, '0.31.0', notes, cfg), `\`npx separe-server upgrade --dry-run\`, then \`npx separe-server upgrade\` (notes: ${notes})`)
  assert.deepEqual(commandsOf(upgradeHint({ method: 'npm', dir: '/opt/separe' }, '0.31.0', notes, cfg)), ['npx separe-server upgrade --dry-run', 'npx separe-server upgrade'], 'TES-791: each step is a command to copy')
})

test('a problem says why it matters and links the screen that fixes it; a pass does not', () => {
  const warn: CheckResult = { id: 'backups', title: 'Backups', status: 'warn', message: 'No snapshot schedule for "A", "B"', hint: 'Add one, or `separe backup schedule add --project <id>`', details: { projects: ['p1', 'p2'], names: { p1: 'A', p2: 'B' } } }
  const d = describeCheck(warn)
  assert.equal(d.area, 'backups')
  assert.equal(d.docs, 'docs/self-hosting/backups-and-migration.md')
  assert.match(d.why!, /Snapshot schedules/)
  assert.deepEqual(d.screen, { label: 'Server admin › Backups › Projects', path: '/instance/backups/projects' })
  assert.deepEqual(d.links, [{ label: 'A', path: '/p/p1/settings/data/backups' }, { label: 'B', path: '/p/p2/settings/data/backups' }])
  assert.deepEqual(d.commands, ['separe backup schedule add --project <id>'])
  assert.equal(describeCheck({ ...warn, details: { projects: ['p1'] } }).screen?.path, '/p/p1/settings/data/backups')
  // TES-791: the hint and the button name the same screen.
  assert.equal(backupsScreenLabel(1), describeCheck({ ...warn, details: { projects: ['p1'] } }).screen?.label)
  assert.equal(backupsScreenLabel(2), d.screen?.label)
  const ok = describeCheck({ id: 'backups', title: 'Backups', status: 'ok', message: 'Every project has a snapshot schedule (2)' })
  assert.equal(ok.area, 'backups')
  assert.equal(ok.why, undefined)
  assert.equal(ok.screen, undefined)
  assert.deepEqual(describeCheck({ id: 'file_moves', title: 'File visibility moves', status: 'fail', message: 'x' }).call, { label: 'Retry now', method: 'POST', path: '/v1/instance/file-moves/retry' })
})

test('the report: every check carries its area, and the areas come in display order', async () => {
  const r = await runDoctor({ offline: true, only: ['node', 'config', 'studio'], env: { SEPARE_DATA_DIR: resolve(ROOT, '.tmp/doctor-checks-none') } })
  assert.deepEqual(r.areas.map((a) => a.id), DOCTOR_AREAS)
  assert.ok(r.checks.length > 0)
  for (const c of r.checks) { assert.equal(c.area, CHECKS[c.id as keyof typeof CHECKS].area, c.id); assert.ok(c.docs, c.id) }
})
