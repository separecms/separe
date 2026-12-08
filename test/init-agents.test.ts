// TES-344: `separe init --agent-skills --mcp` (opt-in): the skills go into <dir>/.claude/skills and the MCP server
// into the coding agents found under HOME; --dry-run plans both and writes neither. Runs the CLI with a temp HOME.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = resolve(import.meta.dirname, '..')
const CLI = join(ROOT, 'src', 'cli.ts')
const tmp = mkdtempSync(join(tmpdir(), 'separe-init-agents-'))
after(() => rmSync(tmp, { recursive: true, force: true }))

function cli(args: string[], cwd: string, home: string) {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { cwd, encoding: 'utf8', env: { PATH: '', HOME: home, XDG_CONFIG_HOME: join(home, '.config'), NO_COLOR: '1' }, timeout: 60_000 })
  return { code: r.status, json: (() => { try { return JSON.parse(r.stdout) } catch { return null } })(), err: r.stderr }
}

test('init: --agent-skills and --mcp are opt-in, planned on --dry-run and done otherwise', () => {
  const home = join(tmp, 'home')
  mkdirSync(join(home, '.cursor'), { recursive: true })
  const dir = join(tmp, 'site')
  mkdirSync(dir, { recursive: true })
  const base = ['init', '--yes', '--json', '--port', '4597', '--no-test', '--public-url', 'http://localhost:4597']

  const none = cli(base.concat('--dry-run'), dir, home)
  assert.equal(none.code, 0, none.err)
  assert.equal(none.json.agents, undefined, 'nothing without the flags')

  const plan = cli(base.concat('--dry-run', '--agent-skills', '--mcp'), dir, home)
  assert.equal(plan.code, 0, plan.err)
  assert.ok(plan.json.agents.skills.every((s: { status: string }) => s.status === 'planned'))
  assert.deepEqual(plan.json.agents.mcp.map((m: { client: string; status: string }) => [m.client, m.status]), [['cursor', 'planned']])
  assert.ok(!existsSync(join(dir, '.claude')) && !existsSync(join(home, '.cursor', 'mcp.json')))

  const done = cli(base.concat('--agent-skills', '--mcp'), dir, home)
  assert.equal(done.code, 0, done.err)
  assert.ok(existsSync(join(dir, '.claude', 'skills', 'separe-best-practices', 'SKILL.md')))
  assert.ok(existsSync(join(dir, '.claude', 'skills', 'separe-admin', 'SKILL.md')), 'server skills too: the server directory is where agents administer it')
  assert.deepEqual(JSON.parse(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8')).mcpServers.separe, { type: 'http', url: 'http://localhost:4597/mcp' })
  assert.ok(done.json.next.some((n: string) => n.includes('separe mcp configure')))
})
