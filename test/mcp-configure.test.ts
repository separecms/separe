// TES-344: `separe mcp configure` in a temporary HOME with fake client configs: it adds the server to the detected
// clients only, is idempotent, never touches other servers, reports a conflict instead of overwriting, skips files it
// cannot parse (JSONC), writes nothing on --dry-run, and uses the Claude Code CLI for its user config.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configureMcp, detectClients, parseClients } from '../sdk/cli/mcp-configure.ts'
import { agentsCli } from '../sdk/cli/agents.ts'

const root = mkdtempSync(join(tmpdir(), 'separe-mcp-configure-'))
test.after(() => rmSync(root, { recursive: true, force: true }))
const URL_ = 'https://cms.example.com/mcp'

function home(name: string) {
  const h = join(root, name)
  mkdirSync(h, { recursive: true })
  return { h, env: { HOME: h, XDG_CONFIG_HOME: join(h, '.config'), PATH: join(h, 'bin'), APPDATA: join(h, 'AppData') } }
}
const json = (f: string) => JSON.parse(readFileSync(f, 'utf8'))
const vscodeUser = (h: string) => process.platform === 'darwin' ? join(h, 'Library', 'Application Support', 'Code', 'User') : process.platform === 'win32' ? join(h, 'AppData', 'Code', 'User') : join(h, '.config', 'Code', 'User')

test('mcp configure: detects installed clients and adds the server next to the existing ones', () => {
  const { h, env } = home('a')
  mkdirSync(join(h, '.cursor'), { recursive: true })
  writeFileSync(join(h, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { github: { url: 'https://api.githubcopilot.com/mcp/' } }, other: 1 }))
  mkdirSync(join(h, '.codex'), { recursive: true })
  writeFileSync(join(h, '.codex', 'config.toml'), 'model = "o4"\n\n[mcp_servers.figma]\nurl = "https://mcp.figma.com/mcp"\n')
  mkdirSync(vscodeUser(h), { recursive: true })
  mkdirSync(join(h, '.gemini'), { recursive: true })
  assert.deepEqual(detectClients({ env }), ['cursor', 'vscode', 'codex', 'gemini'])

  const plan = configureMcp({ mcpUrl: URL_, env, dryRun: true })
  assert.deepEqual(plan.map((r) => r.status), ['planned', 'planned', 'planned', 'planned'])
  assert.equal(json(join(h, '.cursor', 'mcp.json')).mcpServers.separe, undefined, 'dry run writes nothing')
  assert.ok(!existsSync(join(vscodeUser(h), 'mcp.json')))

  const first = configureMcp({ mcpUrl: URL_, env })
  assert.deepEqual(first.map((r) => [r.client, r.status]), [['cursor', 'added'], ['vscode', 'added'], ['codex', 'added'], ['gemini', 'added']])
  const cursor = json(join(h, '.cursor', 'mcp.json'))
  assert.deepEqual(cursor.mcpServers.separe, { type: 'http', url: URL_ })
  assert.deepEqual(cursor.mcpServers.github, { url: 'https://api.githubcopilot.com/mcp/' }, 'other servers untouched')
  assert.equal(cursor.other, 1)
  assert.deepEqual(json(join(vscodeUser(h), 'mcp.json')).servers.separe, { type: 'http', url: URL_ })
  assert.deepEqual(json(join(h, '.gemini', 'settings.json')).mcpServers.separe, { httpUrl: URL_ })
  const toml = readFileSync(join(h, '.codex', 'config.toml'), 'utf8')
  assert.ok(toml.startsWith('model = "o4"\n\n[mcp_servers.figma]\nurl = "https://mcp.figma.com/mcp"\n'), 'existing lines kept as they were')
  assert.match(toml, /\n\[mcp_servers\.separe\]\nurl = "https:\/\/cms\.example\.com\/mcp"\n$/)
  if (process.platform !== 'win32') assert.equal(statSync(join(vscodeUser(h), 'mcp.json')).mode & 0o777, 0o600, 'new user files are private')

  // Idempotent.
  assert.deepEqual(configureMcp({ mcpUrl: URL_, env }).map((r) => r.status), ['unchanged', 'unchanged', 'unchanged', 'unchanged'])
  assert.equal(readFileSync(join(h, '.codex', 'config.toml'), 'utf8'), toml)
})

test('mcp configure: another URL under the same name is a conflict, --force replaces JSON entries, --name adds a second', () => {
  const { h, env } = home('b')
  mkdirSync(join(h, '.cursor'), { recursive: true })
  writeFileSync(join(h, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { separe: { url: 'https://old.example.com/mcp' } } }))
  mkdirSync(join(h, '.codex'), { recursive: true })
  writeFileSync(join(h, '.codex', 'config.toml'), '[mcp_servers.separe]\nurl = "https://old.example.com/mcp"\n')
  const r = configureMcp({ mcpUrl: URL_, env })
  assert.deepEqual(r.map((x) => x.status), ['conflict', 'conflict'])
  assert.equal(json(join(h, '.cursor', 'mcp.json')).mcpServers.separe.url, 'https://old.example.com/mcp')
  assert.equal(configureMcp({ mcpUrl: URL_, env, clients: ['cursor'], force: true })[0].status, 'updated')
  assert.equal(json(join(h, '.cursor', 'mcp.json')).mcpServers.separe.url, URL_)
  assert.equal(configureMcp({ mcpUrl: URL_, env, clients: ['codex'], force: true })[0].status, 'conflict', 'TOML is never rewritten')
  assert.equal(configureMcp({ mcpUrl: URL_, env, clients: ['codex'], name: 'separe-staging' })[0].status, 'added')
  assert.match(readFileSync(join(h, '.codex', 'config.toml'), 'utf8'), /\[mcp_servers\.separe-staging\]\nurl = "https:\/\/cms\.example\.com\/mcp"/)
  assert.throws(() => configureMcp({ mcpUrl: URL_, env, name: 'bad name' }), /Invalid server name/)
})

test('mcp configure: files with comments are skipped with the line to add by hand', () => {
  const { h, env } = home('c')
  mkdirSync(vscodeUser(h), { recursive: true })
  const text = '{\n  // my servers\n  "servers": {}\n}\n'
  writeFileSync(join(vscodeUser(h), 'mcp.json'), text)
  const [r] = configureMcp({ mcpUrl: URL_, env })
  assert.equal(r.status, 'skipped')
  assert.match(r.detail!, /add this under "servers" by hand/)
  assert.equal(readFileSync(join(vscodeUser(h), 'mcp.json'), 'utf8'), text)
})

test('mcp configure: Claude Code goes through its CLI (user scope) or .mcp.json (project scope)', () => {
  const { h, env } = home('d')
  mkdirSync(join(h, 'bin'), { recursive: true })
  writeFileSync(join(h, 'bin', process.platform === 'win32' ? 'claude.cmd' : 'claude'), '')
  writeFileSync(join(h, '.claude.json'), JSON.stringify({ mcpServers: { other: { url: 'x' } } }))
  const calls: string[][] = []
  const run = (cmd: string, args: string[]) => { calls.push([cmd, ...args]); return { status: 0, stdout: '', stderr: '' } }
  assert.deepEqual(detectClients({ env }), ['claude-code'])
  assert.equal(configureMcp({ mcpUrl: URL_, env, run, dryRun: true })[0].status, 'planned')
  assert.equal(calls.length, 0)
  const [r] = configureMcp({ mcpUrl: URL_, env, run })
  assert.equal(r.status, 'added')
  assert.deepEqual(calls, [['claude', 'mcp', 'add', '--transport', 'http', '--scope', 'user', 'separe', URL_]])
  // Already there with this URL: nothing runs.
  writeFileSync(join(h, '.claude.json'), JSON.stringify({ mcpServers: { separe: { type: 'http', url: URL_ } } }))
  assert.equal(configureMcp({ mcpUrl: URL_, env, run })[0].status, 'unchanged')
  assert.equal(calls.length, 1)
  // Project scope: the repository's .mcp.json (plus the other clients' project files).
  const cwd = join(root, 'repo')
  mkdirSync(cwd, { recursive: true })
  writeFileSync(join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { sanity: { type: 'http', url: 'https://mcp.sanity.io' } } }))
  const p = configureMcp({ mcpUrl: URL_, env, cwd, scope: 'project', clients: ['claude-code', 'cursor', 'vscode', 'codex'] })
  assert.deepEqual(p.map((x) => [x.client, x.status]), [['claude-code', 'added'], ['cursor', 'added'], ['vscode', 'added'], ['codex', 'skipped']])
  assert.deepEqual(json(join(cwd, '.mcp.json')).mcpServers, { sanity: { type: 'http', url: 'https://mcp.sanity.io' }, separe: { type: 'http', url: URL_ } })
  assert.deepEqual(json(join(cwd, '.vscode', 'mcp.json')).servers.separe, { type: 'http', url: URL_ })
})

test('agents mcp: the CLI wrapper (--url, --client, --dry-run, --json, exit codes)', async () => {
  const { h, env } = home('e')
  mkdirSync(join(h, '.cursor'), { recursive: true })
  let out = ''
  const print = (l: string) => { out += l + '\n' }
  assert.equal(await agentsCli(['mcp', '--url', 'https://cms.example.com/', '--dry-run', '--json'], { env, print }), 0)
  const plan = JSON.parse(out)
  assert.equal(plan.url, URL_)
  assert.equal(plan.mcp[0].status, 'planned')
  assert.ok(!existsSync(join(h, '.cursor', 'mcp.json')))
  out = ''
  assert.equal(await agentsCli(['mcp', '--url', 'https://cms.example.com', '--client', 'cursor,opencode'], { env, print }), 0)
  assert.match(out, /Cursor\s+added/)
  assert.deepEqual(json(join(h, '.config', 'opencode', 'opencode.json')).mcp.separe, { type: 'remote', url: URL_, enabled: true })
  assert.equal(await agentsCli(['mcp', '--client', 'emacs', '--url', 'https://cms.example.com'], { env, print: () => {} }), 1)
  assert.equal(await agentsCli(['mcp'], { env: { HOME: h }, print: () => {} }), 1, 'no URL and no login')
  assert.deepEqual(parseClients('claude,code'), ['claude-code', 'vscode'])
  assert.equal(parseClients('all')!.length, 7)
})

test('agents mcp: a repository gets its project as the default (--scope project, separe.config, --project) (TES-446)', async () => {
  const { h, env } = home('repo-default')
  const cwd = join(root, 'repo-default-site')
  mkdirSync(cwd, { recursive: true })
  writeFileSync(join(cwd, 'separe.config.json'), JSON.stringify({ projectId: 'acmesite' }))
  let out = ''
  const print = (l: string) => { out += l + '\n' }
  assert.equal(await agentsCli(['mcp', '--url', 'https://cms.example.com', '--scope', 'project', '--client', 'claude-code,cursor', '--json'], { env, print, cwd }), 0)
  const r = JSON.parse(out)
  assert.equal(r.url, `${URL_}?project=acmesite`)
  assert.equal(r.projectFrom, 'config')
  assert.equal(json(join(cwd, '.mcp.json')).mcpServers.separe.url, `${URL_}?project=acmesite`)
  assert.equal(json(join(cwd, '.cursor', 'mcp.json')).mcpServers.separe.url, `${URL_}?project=acmesite`)
  // --project wins; the user scope never reads the repository's config.
  out = ''
  assert.equal(await agentsCli(['mcp', '--url', 'https://cms.example.com', '--scope', 'project', '--project', 'other1', '--client', 'cursor', '--force', '--dry-run', '--json'], { env, print, cwd }), 0)
  assert.equal(JSON.parse(out).url, `${URL_}?project=other1`)
  out = ''
  mkdirSync(join(h, '.cursor'), { recursive: true })
  assert.equal(await agentsCli(['mcp', '--url', 'https://cms.example.com', '--client', 'cursor', '--dry-run', '--json'], { env, print, cwd }), 0)
  assert.equal(JSON.parse(out).url, URL_)
  assert.equal(await agentsCli(['mcp', '--url', 'https://cms.example.com', '--project', 'bad id!', '--client', 'cursor'], { env, print: () => {}, cwd }), 1)
})

test('TES-875: --scope project writes only for the agents this repository uses; --client all writes every one', async () => {
  const { h, env } = home('project-detect')
  // Config folders left in the home (Cursor, Gemini, OpenCode, VS Code) do not count for the repository.
  for (const d of ['.cursor', '.gemini', join('.config', 'opencode'), join('.config', 'Code', 'User'), '.codex']) mkdirSync(join(h, d), { recursive: true })
  const cwd = join(root, 'project-detect-site')
  mkdirSync(cwd, { recursive: true })
  const linux = { env, cwd, platform: 'linux' as const }
  assert.deepEqual(detectClients({ ...linux, scope: 'project' }), ['codex'], 'only Codex (no project config: reported as skipped)')
  assert.deepEqual(configureMcp({ mcpUrl: URL_, ...linux, scope: 'project', dryRun: true }).map((r) => [r.client, r.status]), [['codex', 'skipped']])
  // The repository's own config, or the program on PATH, makes it count.
  mkdirSync(join(cwd, '.vscode'))
  mkdirSync(join(h, 'bin'), { recursive: true })
  writeFileSync(join(h, 'bin', 'claude'), '#!/bin/sh\n', { mode: 0o755 })
  assert.deepEqual(detectClients({ ...linux, scope: 'project' }), ['claude-code', 'vscode', 'codex'])
  const plan = configureMcp({ mcpUrl: URL_, ...linux, scope: 'project', dryRun: true })
  assert.deepEqual(plan.map((r) => [r.client, r.status]), [['claude-code', 'planned'], ['vscode', 'planned'], ['codex', 'skipped']])
  assert.ok(!existsSync(join(cwd, '.cursor')) && !existsSync(join(cwd, 'opencode.json')), 'nothing for the agents the repository does not use')
  // The user scope keeps detecting by the home's config folders.
  assert.deepEqual(detectClients({ ...linux }), ['claude-code', 'cursor', 'vscode', 'codex', 'gemini', 'opencode'])
  // --client all writes for every agent with a project config.
  let out = ''
  assert.equal(await agentsCli(['mcp', '--url', 'https://cms.example.com', '--scope', 'project', '--client', 'all', '--dry-run', '--json'], { env, cwd, print: (l) => { out += l + '\n' } }), 0)
  assert.deepEqual(JSON.parse(out).mcp.filter((r: { status: string }) => r.status === 'planned').map((r: { client: string }) => r.client), ['claude-code', 'cursor', 'vscode', 'gemini', 'opencode'])
})
