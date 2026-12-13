// The CLI's handling of things it does not control: file names from a server or a cloned repository (agents skills),
// values that become git or shell arguments, and the package manager create-separe runs.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync, symlinkSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { writeSkill, installSkills } from '../src/skills/index.ts'
import { resolveSkillsSource } from '../sdk/cli/skills.ts'
import { agentsCli } from '../sdk/cli/agents.ts'
import { configureMcp, SHELL_SAFE_URL } from '../sdk/cli/mcp-configure.ts'

const ROOT = join(import.meta.dirname, '..')
const tmp = mkdtempSync(join(tmpdir(), 'separe-cli-hardening-'))
after(() => rmSync(tmp, { recursive: true, force: true }))
const SKILL = (name: string) => `---\nname: ${name}\ndescription: A test skill that is used when the tests run.\nmetadata:\n  audience: client\n  separe-version: ">=0.20.0"\n---\n\n# ${name}\n`

test('agents skills: a skill file outside its folder is refused, and nothing is written', () => {
  const dir = join(tmp, 'traversal', 'skills')
  const skill = { name: 'acme', audience: 'client' as const, plugin: 'acme' }
  for (const file of ['../evil.md', '../../evil.md', 'a/../../evil.md', '/etc/evil.md', '..\\evil.md', 'a\\..\\..\\evil.md', 'C:\\evil.md', '', '.', 'x\0.md']) {
    assert.throws(() => writeSkill(dir, skill, [{ file: 'SKILL.md', text: SKILL('acme') }, { file, text: 'pwned' }]), /outside the skill folder/, JSON.stringify(file))
  }
  assert.throws(() => writeSkill(dir, { ...skill, name: '../acme' }, [{ file: 'SKILL.md', text: 'x' }]), /Invalid skill name/)
  assert.ok(!existsSync(join(tmp, 'traversal')), 'the check runs before the first write')
  // The ordinary case still works, sub-folders included.
  const r = writeSkill(dir, skill, [{ file: 'SKILL.md', text: SKILL('acme') }, { file: 'references/./topic.md', text: 'ok' }])
  assert.equal(r.status, 'installed')
  assert.equal(readFileSync(join(dir, 'acme', 'references', 'topic.md'), 'utf8'), 'ok')
})

test('agents skills --from: a value git would read as an option is refused before git runs', async () => {
  const calls = join(tmp, 'git-calls')
  const fakeGit = join(tmp, 'fake-git.sh')
  writeFileSync(fakeGit, `#!/bin/sh\necho called >> "${calls}"\nexit 1\n`, { mode: 0o755 })
  assert.throws(() => resolveSkillsSource('--upload-pack=touch /tmp/pwned', 'main', fakeGit), /cannot start with "-"/)
  assert.throws(() => resolveSkillsSource('https://example.com/skills.git', '--upload-pack=x', fakeGit), /cannot start with "-"/)
  assert.ok(!existsSync(calls), 'git never ran')
  // Through the CLI: exit 1 with the message, not a crash.
  const out: string[] = []
  assert.equal(await agentsCli(['skills', '--from=--upload-pack=x', '--dir', join(tmp, 'never')], { print: (s) => out.push(s), env: { ...process.env, SEPARE_URL: '', SEPARE_CONFIG_DIR: join(tmp, 'no-logins') } }), 1)
  assert.ok(!existsSync(join(tmp, 'never')))
})

test('agents skills --from <git repository>: a symbolic link in it does not copy a local file into the project', { skip: process.platform === 'win32' }, () => {
  const secret = join(tmp, 'secret.txt')
  writeFileSync(secret, 'PRIVATE KEY')
  const repo = join(tmp, 'skills-repo')
  mkdirSync(join(repo, 'skills', 'linked', 'references'), { recursive: true })
  writeFileSync(join(repo, 'skills', 'linked', 'SKILL.md'), SKILL('linked'))
  symlinkSync(secret, join(repo, 'skills', 'linked', 'references', 'notes.md'))
  const git = (...a: string[]) => { const r = spawnSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr) }
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'skills')
  // `file://` makes git clone it like a remote repository (a plain path is used as a folder, without git).
  const source = resolveSkillsSource(`file://${repo}`, 'main')
  try {
    const target = join(tmp, 'linked-target')
    installSkills(target, { dir: source.dir, raw: true, audience: 'all' })
    const copied = readdirSync(join(target, 'linked'), { recursive: true }).filter((f) => String(f).endsWith('.md')).map((f) => readFileSync(join(target, 'linked', String(f)), 'utf8')).join('\n')
    assert.ok(!copied.includes('PRIVATE KEY'), 'the link is checked out as text (its target path), never followed')
  } finally { source.cleanup() }
})

test('agents mcp on Windows: a URL the shell would interpret never reaches claude.cmd', () => {
  for (const ok of ['https://cms.example.com/mcp', 'http://localhost:4400/mcp?project=my-site_1', 'https://[::1]:4400/mcp']) assert.ok(SHELL_SAFE_URL.test(ok), ok)
  for (const bad of ['https://cms.example.com/a&calc.exe&/mcp', 'https://cms.example.com/mcp|more', 'https://x/%PATH%/mcp', 'https://x/mcp"x', 'https://x/mcp x', 'https://x/mcp^', 'https://x/mcp>out', 'file:///c:/x', 'https://x/(a)/mcp', 'https://x/mcp;x', "https://x/mcp'", 'https://x/mcp!x', 'https://x/mcp`x`', 'https://x/$(x)/mcp']) assert.ok(!SHELL_SAFE_URL.test(bad), bad)

  const h = join(tmp, 'win-home')
  mkdirSync(join(h, 'bin'), { recursive: true })
  writeFileSync(join(h, 'bin', 'claude.cmd'), '')
  const env = { HOME: h, PATH: join(h, 'bin') }
  const calls: string[][] = []
  const run = (cmd: string, args: string[]) => { calls.push([cmd, ...args]); return { status: 0, stdout: '', stderr: '' } }
  // The issuer comes from the server's OAuth metadata (separe login --mcp): a hostile one cannot run a command.
  const [refused] = configureMcp({ mcpUrl: 'https://cms.example.com/a&calc.exe&/mcp', clients: ['claude-code'], env, run, platform: 'win32' })
  assert.equal(refused.status, 'skipped')
  assert.match(refused.detail!, /Windows shell/)
  assert.equal(calls.length, 0, 'claude was not started')
  const [added] = configureMcp({ mcpUrl: 'https://cms.example.com/mcp?project=site', clients: ['claude-code'], env, run, platform: 'win32' })
  assert.equal(added.status, 'added')
  assert.equal(calls.length, 1)
})

test('create-separe: only npm, pnpm, yarn or bun is ever run as the package manager', () => {
  const create = join(ROOT, 'packages', 'create-separe', 'index.mjs')
  const marker = join(tmp, 'pm-ran')
  const evil = join(tmp, 'evil-pm.sh')
  writeFileSync(evil, `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 })
  const bad = spawnSync(process.execPath, [create, join(tmp, 'site-a'), '--package-manager', evil], { encoding: 'utf8' })
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /--package-manager must be npm, pnpm, yarn or bun/)
  assert.ok(!existsSync(marker) && !existsSync(join(tmp, 'site-a')), 'nothing ran and nothing was written')
  // An unknown tool in npm_config_user_agent (the tool that started `create`) falls back to npm.
  const other = spawnSync(process.execPath, [create, join(tmp, 'site-b'), '--no-install'], { encoding: 'utf8', env: { ...process.env, npm_config_user_agent: `${evil}/1.0` } })
  assert.equal(other.status, 0, other.stderr)
  assert.match(other.stdout, /\n\s+npm install\n/)
  // TES-473: --package-manager (or --from) without a value is an error, not the default package manager.
  for (const args of [['--package-manager'], ['--package-manager', '--no-install'], ['--from']]) {
    const r = spawnSync(process.execPath, [create, join(tmp, 'site-c'), ...args], { encoding: 'utf8' })
    assert.equal(r.status, 1, args.join(' '))
    assert.match(r.stderr, new RegExp(`${args[0]} needs a value`))
    assert.ok(!existsSync(join(tmp, 'site-c')), 'nothing was written')
  }
})

test('separe package: marked free of side effects, so a browser bundle keeps only what it imports', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'packages', 'separe', 'package.json'), 'utf8'))
  // The SDK (sdk/, plugins/*/next.js) is pure ESM; sdk/cli/ is the CLI, which Node runs unbundled. TES-496: the stubs
  // of the server-only Next.js entry points throw at import, which a bundler must keep.
  assert.deepEqual(manifest.sideEffects, ['./sdk/cli/**', './sdk/next/*-stub.js', './sdk/next/server-only.js'])
  // Holds only while no SDK module is imported for its side effects alone.
  const sdk = join(ROOT, 'sdk')
  for (const f of readdirSync(sdk, { recursive: true }).map(String).filter((f) => /\.(js|ts)$/.test(f) && !f.endsWith('.d.ts') && !/^cli[\\/]/.test(f))) {
    assert.doesNotMatch(readFileSync(join(sdk, f), 'utf8'), /^import\s+['"]/m, `sdk/${f} has a side-effect-only import`)
  }
})
