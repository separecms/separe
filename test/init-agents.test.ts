// TES-818: `separe init` sets up the server only; its next steps name `separe agents`, which adds the MCP server and the
// skills to the coding agents (test/mcp-configure.test.ts). Runs the CLI with a temp HOME.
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

test('init: no coding-agent files; the next steps name separe agents; the agent flags are refused', () => {
  const home = join(tmp, 'home')
  mkdirSync(join(home, '.cursor'), { recursive: true })
  const dir = join(tmp, 'site')
  mkdirSync(dir, { recursive: true })
  const base = ['init', '--yes', '--json', '--port', '4597', '--no-test', '--public-url', 'http://localhost:4597']

  const done = cli(base, dir, home)
  assert.equal(done.code, 0, done.err)
  assert.equal(done.json.agents, undefined)
  assert.ok(!existsSync(join(dir, '.claude')) && !existsSync(join(home, '.cursor', 'mcp.json')))
  assert.ok(done.json.next.some((n: string) => n.includes('npx separe agents --url http://localhost:4597')), JSON.stringify(done.json.next))

  for (const flag of ['--agent-skills', '--mcp']) assert.equal(cli(base.concat('--dry-run', flag), dir, home).code, 1, flag)
})
