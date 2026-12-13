// The separe-skills mirror (scripts/publish-skills.mjs): the tree it builds, its validation, the diff summary, a push
// to a local bare repository (never the network), and `separe skills install --from` reading that mirror back.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { buildSkillsTree, validateTree, diffTrees, formatDiff, pushMirror, filesUnder } from '../scripts/publish-skills.mjs'
import { loadSkills, parseSkill, stampedRange } from '../src/skills/index.ts'
import { agentsCli } from '../sdk/cli/agents.ts'
import { VERSION } from '../src/version.ts'

const ROOT = resolve(import.meta.dirname, '..')
const CLIENT = loadSkills().filter((s) => s.audience === 'client').map((s) => s.name)
const tmp = mkdtempSync(join(tmpdir(), 'separe-publish-'))
test.after(() => rmSync(tmp, { recursive: true, force: true }))
// Commits in the throwaway repositories need an identity; never touch the user's git config.
Object.assign(process.env, { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' })
/** TES-344: the plugin files the mirror carries next to skills/. */
const COMMANDS = ['separe', 'separe-deploy-schema', 'separe-review', 'separe-typegen']
const PLUGIN_FILES = ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', '.cursor-plugin/plugin.json', '.cursor-plugin/marketplace.json', '.codex-plugin/plugin.json', '.mcp.json', 'assets/logo.svg', ...COMMANDS.map((c) => `commands/${c}.md`)]
const git = (...args: string[]) => { const r = spawnSync('git', args, { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim() }

test('build: the tree holds the client skills, README, LICENSE and skills.json, and validates', () => {
  const out = join(tmp, 'tree')
  const built = buildSkillsTree(out)
  assert.deepEqual(built.problems, [])
  assert.deepEqual(built.skills, CLIENT)
  assert.ok(CLIENT.length >= 3 && !CLIENT.includes('separe-admin'), 'only client skills are mirrored')
  const skillFiles = loadSkills().filter((s) => s.audience === 'client').flatMap((s) => s.files.map((f) => `skills/${s.name}/${f}`))
  assert.deepEqual([...built.files].sort(), ['LICENSE', 'README.md', 'skills.json', ...PLUGIN_FILES, ...skillFiles].sort())
  for (const n of CLIENT) {
    const { frontmatter } = parseSkill(readFileSync(join(out, 'skills', n, 'SKILL.md'), 'utf8'))
    assert.equal(frontmatter.name, n)
    assert.equal(frontmatter.metadata?.audience, 'client')
    assert.match(frontmatter.metadata?.['separe-version'] ?? '', /^>=\d+\.\d+\.\d+ <\d+\.\d+\.\d+$/)
  }
  const readme = readFileSync(join(out, 'README.md'), 'utf8')
  assert.match(readme, /npx skills add separecms\/separe-skills/)
  assert.match(readme, /Do not edit this repository/)
  assert.match(readme, /https:\/\/github\.com\/separecms\/separe\b/)
  assert.ok(readme.includes(`v${VERSION}`) && readme.includes(built.range))
  for (const n of CLIENT) assert.ok(readme.includes(`[\`${n}\`](skills/${n}/SKILL.md)`), n)
  assert.match(readFileSync(join(out, 'LICENSE'), 'utf8'), /MIT License[\s\S]*Copyright \(c\) 2026 Jan Horecny/)
  const index = JSON.parse(readFileSync(join(out, 'skills.json'), 'utf8'))
  assert.equal(index.version, VERSION)
  assert.equal(index.separe, built.range)
  assert.equal(built.range, stampedRange(built.range.slice(2).split(' ')[0]))
  assert.deepEqual(index.skills.map((s: { name: string }) => s.name), CLIENT)
  // A rebuild into the same folder replaces it (a stale skill disappears) and keeps .git.
  mkdirSync(join(out, '.git')); mkdirSync(join(out, 'skills', 'old-skill'))
  buildSkillsTree(out)
  assert.ok(existsSync(join(out, '.git')) && !existsSync(join(out, 'skills', 'old-skill')))
})

test('plugin (TES-344): Claude Code, Cursor and Codex manifests, .mcp.json and the slash commands', () => {
  const out = join(tmp, 'plugin')
  buildSkillsTree(out)
  const j = (f: string) => JSON.parse(readFileSync(join(out, f), 'utf8'))
  const claude = j('.claude-plugin/plugin.json')
  assert.equal(claude.name, 'separe')
  assert.equal(claude.version, VERSION)
  assert.equal(claude.license, 'MIT')
  const market = j('.claude-plugin/marketplace.json')
  assert.equal(market.name, 'separe-skills')
  assert.equal(market.owner.name, 'Jan Horecny')
  assert.deepEqual(market.plugins.map((p: { name: string; source: string }) => [p.name, p.source]), [['separe', './']])
  const cursor = j('.cursor-plugin/plugin.json')
  assert.equal(cursor.skills, './skills/')
  assert.equal(cursor.mcpServers.separe.url, '${SEPARE_MCP_URL}')
  assert.ok(cursor.variables.properties.SEPARE_MCP_URL)
  const codex = j('.codex-plugin/plugin.json')
  assert.equal(codex.skills, './skills/')
  assert.equal(codex.mcpServers, './.mcp.json')
  assert.equal(codex.interface.displayName, 'Separe')
  assert.deepEqual(j('.mcp.json'), { mcpServers: { separe: { type: 'http', url: '${SEPARE_MCP_URL:-http://localhost:4400/mcp}' } } })
  const readme = readFileSync(join(out, 'README.md'), 'utf8')
  assert.match(readme, /\/plugin marketplace add separecms\/separe-skills/)
  assert.match(readme, /\/plugin install separe@separe-skills/)
  for (const c of COMMANDS) {
    const text = readFileSync(join(out, 'commands', `${c}.md`), 'utf8')
    assert.match(text, /^---\ndescription: .{20,}\n---\n\n# /, c)
    assert.ok(readme.includes(`\`/${c}\``), `README lists /${c}`)
  }
  const orientation = readFileSync(join(out, 'commands', 'separe.md'), 'utf8')
  for (const n of CLIENT) assert.ok(orientation.includes(`\`${n}\``), `/separe lists ${n}`)
  // A broken manifest is reported.
  writeFileSync(join(out, '.mcp.json'), '{"mcpServers":{}}')
  assert.ok(validateTree(out).some((p) => /\.mcp\.json/.test(p)))
})

test('plugin (TES-344): the slash commands name only real separe commands, flags and MCP tools', async () => {
  const { CLI_COMMANDS } = await import('../sdk/cli/commands.ts')
  const cliSources = [join(ROOT, 'src/cli.ts'), ...['src/cli', 'sdk/cli'].flatMap((d) => readdirSync(join(ROOT, d)).filter((f) => f.endsWith('.ts')).map((f) => join(ROOT, d, f)))].map((f) => readFileSync(f, 'utf8'))
  const FLAGS = new Set(cliSources.flatMap((t) => [...t.matchAll(/'?([a-z][a-z-]*)'?:\s*\{\s*type:\s*'(?:string|boolean)'/g)].map((m) => m[1])))
  const { CORE_TOOLS } = await import('../src/mcp/server.ts')
  const problems: string[] = []
  for (const c of COMMANDS) {
    const text = readFileSync(join(ROOT, 'agent-plugin', 'commands', `${c}.md`), 'utf8')
    for (const m of text.matchAll(/separe ([a-z][a-z-]*)((?:\s+[^\s|;&`]+)*)/g)) {
      const cmd = CLI_COMMANDS.find((x) => x.name === m[1])
      if (!cmd) { if (!['skills', 'plugin', 'instance', 'documentation', 'server', 'mcp-server'].includes(m[1]) && /npx separe/.test(text.slice(Math.max(0, m.index! - 4), m.index! + 6))) problems.push(`${c}: unknown command separe ${m[1]}`); continue }
      const args = m[2].trim().split(/\s+/).filter(Boolean)
      if (cmd.subcommands && args[0] && /^[a-z]/.test(args[0]) && !cmd.subcommands.includes(args[0])) problems.push(`${c}: unknown subcommand separe ${m[1]} ${args[0]}`)
      for (const a of args) { const f = /^--([a-z][a-z-]*)/.exec(a); if (f && !FLAGS.has(f[1])) problems.push(`${c}: unknown flag --${f[1]}`) }
    }
    for (const m of text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)) if (!CORE_TOOLS.includes(m[1])) problems.push(`${c}: \`${m[1]}\` is not a core MCP tool`)
  }
  assert.deepEqual(problems, [])
})

test('validate: catches MCP-only links, missing pages, wrong ranges and a missing license', () => {
  const out = join(tmp, 'broken')
  buildSkillsTree(out)
  const file = join(out, 'skills', CLIENT[0], 'SKILL.md')
  const text = readFileSync(file, 'utf8')
  writeFileSync(file, text
    .replace(/separe-version: "[^"]+"/, 'separe-version: ">=0.1.0 <0.2.0"')
    .concat(`\n[a](separe://docs/README.md) [b](https://github.com/separecms/separe/blob/v${VERSION}/docs/nope.md) [c](../other/SKILL.md)\n`))
  rmSync(join(out, 'LICENSE'))
  const problems = validateTree(out).join('\n')
  assert.match(problems, /does not include/)
  assert.match(problems, /only works over MCP/)
  assert.match(problems, /nope\.md is not a page of this version/)
  assert.match(problems, /leaves the skill/)
  assert.match(problems, /LICENSE/)
})

test('diff: counts added, changed and removed files', () => {
  const a = join(tmp, 'a'), b = join(tmp, 'b')
  buildSkillsTree(a); buildSkillsTree(b)
  assert.equal(diffTrees(a, b).unchanged, filesUnder(b).length)
  writeFileSync(join(a, 'README.md'), readFileSync(join(a, 'README.md'), 'utf8').replace('# Separe skills', '# Old title\nextra'))
  writeFileSync(join(a, 'stale.md'), 'x')
  rmSync(join(a, 'skills.json'))
  const d = diffTrees(a, b)
  assert.deepEqual(d.added.map((x) => x.file), ['skills.json'])
  assert.deepEqual(d.removed.map((x) => x.file), ['stale.md'])
  assert.deepEqual(d.changed, [{ file: 'README.md', plus: 1, minus: 2 }])
  assert.match(formatDiff(d, 'x'), /1 added, 1 changed, 1 removed/)
  assert.equal(diffTrees(null, b).added.length, filesUnder(b).length)
})

test('dry run: the script builds, validates and prints the tree without pushing', () => {
  const out = join(tmp, 'dry')
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'scripts/publish-skills.mjs'), '--dry-run', '--no-fetch', '--out', out], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, new RegExp(`separe-skills v${VERSION.replace(/\./g, '\\.')}: ${CLIENT.length} client skill`))
  assert.match(r.stdout, /Diff against an empty repository: \d+ added/)
  assert.match(r.stdout, /Nothing was pushed/)
  assert.equal(spawnSync(process.execPath, [join(ROOT, 'scripts/publish-skills.mjs')], { encoding: 'utf8' }).status, 1, 'needs --dry-run or --push')
})

test('push: commits and tags a local bare mirror once; install --from reads it back', async () => {
  const bare = join(tmp, 'mirror.git')
  git('init', '--quiet', '--bare', '--initial-branch=main', bare)
  const logs: string[] = []
  const r = pushMirror({ repo: bare, allowUntagged: true, log: (s) => logs.push(s) })
  assert.deepEqual(r.skills, CLIENT)
  assert.match(logs[0], /Pushed/)
  assert.equal(git('--git-dir', bare, 'log', '-1', '--format=%s', 'main'), `Sync from separe v${VERSION}`)
  assert.equal(git('--git-dir', bare, 'tag', '-l', `v${VERSION}`), `v${VERSION}`)
  assert.throws(() => pushMirror({ repo: bare, allowUntagged: true, log: () => {} }), /already has v/, 'tags are never moved')

  // separe agents skills --from <git repository>: the mirrored copies (the default branch), byte for byte.
  const skills = (args: string[], print: (s: string) => void = () => {}) => agentsCli(['skills', ...args], { print, env: { ...process.env, SEPARE_URL: '', SEPARE_CONFIG_DIR: join(tmp, 'no-logins') } })
  const site = join(tmp, 'site', '.claude', 'skills')
  let out = ''
  assert.equal(await skills(['--from', bare, '--dir', site, '--json'], (s) => { out += s }), 0)
  const res = JSON.parse(out)
  assert.deepEqual(res.skills.map((x: { name: string; status: string }) => [x.name, x.status]), CLIENT.map((n) => [n, 'installed']))
  assert.ok(!res.warning)
  const clone = join(tmp, 'clone')
  git('clone', '--quiet', bare, clone)
  for (const n of CLIENT) assert.equal(readFileSync(join(site, n, 'SKILL.md'), 'utf8'), readFileSync(join(clone, 'skills', n, 'SKILL.md'), 'utf8'))
  // A plain folder needs no git.
  const folder = join(tmp, 'tree-copy')
  buildSkillsTree(folder)
  const index = JSON.parse(readFileSync(join(folder, 'skills.json'), 'utf8'))
  writeFileSync(join(folder, 'skills.json'), JSON.stringify({ ...index, version: '0.1.0' }))
  out = ''
  assert.equal(await skills(['--from', folder, '--dir', join(tmp, 'site2'), '--json'], (s) => { out += s }), 0)
  assert.match(JSON.parse(out).warnings.join('\n'), /mirrored from separe 0\.1\.0/)
})

test('ecosystem: the page lists every entry point of the separe package, every package, and every core skill with its kind', () => {
  const page = readFileSync(join(ROOT, 'docs/getting-started/ecosystem.md'), 'utf8')
  // AA (TES-338): the entry points of the published client package (packages/separe/package.json).
  const exports = Object.keys(JSON.parse(readFileSync(join(ROOT, 'packages/separe/package.json'), 'utf8')).exports).filter((k) => k !== './package.json').map((k) => k === '.' ? 'separe' : `separe/${k.slice(2)}`)
  for (const dir of ['separe', 'server', 'create-separe']) {
    const name = JSON.parse(readFileSync(join(ROOT, 'packages', dir, 'package.json'), 'utf8')).name
    assert.ok(page.includes(`| \`${name}\` |`), `docs/getting-started/ecosystem.md: list the package ${name} under "npm packages"`)
  }
  for (const e of exports) assert.ok(page.includes(`| \`${e}\` |`), `docs/getting-started/ecosystem.md: add the entry point ${e} to "Entry points of separe"`)
  const surfaces = page.slice(page.indexOf('## Agent surfaces'), page.indexOf('## Which agent uses what'))
  for (const s of loadSkills()) {
    const row = surfaces.split('\n').find((l) => l.includes(`\`${s.name}\``))
    assert.ok(row?.startsWith(`| **${s.audience === 'client' ? 'Client' : 'Server'} skills** |`), `${s.name} is listed under ${s.audience} skills on the Ecosystem page`)
  }
})
