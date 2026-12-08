// TES-419: every plugin has its own version (manifest.json), CHANGELOG.md and changelog fragments.
//  - the bump rules (Added / Changed / Removed → minor, Fixed / Security → patch);
//  - scripts/release.mjs assembles plugin fragments into the plugin's CHANGELOG.md, bumps manifest.json and
//    package.json, lists the plugins in the Separe section and prints the git rm (temp dirs, no repository writes);
//  - scripts/check-plugin-versions.mjs: the consistency rules and the "changed since the last tag without a fragment"
//    gate, in a temporary git repository; the repository's own plugins pass the consistency rules;
//  - the changelog over HTTP (catalog flag, details, GET /v1/plugins/:name/changelog and its denial) and MCP.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import { bumpLevel, bumpVersion, compareVersions, fragmentFiles, latestVersion, setJsonVersion, bumpPackageText, planPluginRelease, release, pluginChangelogHeader } from '../scripts/release.mjs'
import { checkPlugins, ignoredPluginPath } from '../scripts/check-plugin-versions.mjs'
import { parseChangelog } from '../src/plugins/changelog.ts'
import { securityHarness } from './security-helpers.ts'

const root = join(import.meta.dirname, '..')
const tmp = mkdtempSync(join(tmpdir(), 'separe-plugin-versions-'))
after(() => rmSync(tmp, { recursive: true, force: true }))

const put = (dir: string, files: Record<string, string>) => {
  for (const [p, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), text) }
}
const manifest = (name: string, version: string, extra: Record<string, unknown> = {}) => JSON.stringify({ manifestVersion: 1, name, version, title: name.toUpperCase(), description: 'd', compatibility: { separe: '>=0.1.0', pluginApi: 2 }, ...extra }, null, 2) + '\n'
const changelog = (name: string, version: string) => `${pluginChangelogHeader(name)}\n## [${version}] - 2026-11-01\n\n### Added\n- Initial release.\n`
const frag = (text: string, name = 'f.md') => ({ name, text })

test('bump rules: Added / Changed / Removed → minor, Fixed / Security → patch', () => {
  assert.equal(bumpLevel([frag('### Fixed\n- a\n')]), 'patch')
  assert.equal(bumpLevel([frag('### Security\n- a\n'), frag('### Fixed\n- b\n')]), 'patch')
  assert.equal(bumpLevel([frag('### Fixed\n- a\n'), frag('### Added\n- b\n')]), 'minor')
  assert.equal(bumpLevel([frag('### Changed\n- a\n')]), 'minor')
  assert.equal(bumpLevel([frag('### Removed\n- the old option\n')]), 'minor')
  assert.equal(bumpLevel([frag('### Changed\n- the option `x` is now `y`\n'), frag('### Fixed\n- b\n')]), 'minor')
  assert.equal(bumpLevel([frag('## WS-J: heading only\n')]), null)
  assert.equal(bumpLevel([]), null)
  assert.equal(bumpVersion('1.2.3', 'patch'), '1.2.4')
  assert.equal(bumpVersion('1.2.3', 'minor'), '1.3.0')
  assert.throws(() => bumpVersion('1.2.3', 'major' as never), /unknown bump level/)
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0)
  assert.equal(compareVersions('2.0.0', '2.0.0'), 0)
  assert.equal(latestVersion('# C\n\n## [Unreleased]\n\n## [1.2.0] - 2026-11-02\n\n## [1.1.0] - 2026-11-01\n'), '1.2.0')
  assert.equal(latestVersion('# C\n\n## [Unreleased]\n'), null)
})

test('plugin package.json versions are set without pinning the separe peer range', () => {
  const pkg = JSON.stringify({ name: 'separe-plugin-x', version: '1.0.0', peerDependencies: { separe: '>=0.31.0' } }, null, 2) + '\n'
  assert.deepEqual(JSON.parse(setJsonVersion(pkg, '1.1.0')), { name: 'separe-plugin-x', version: '1.1.0', peerDependencies: { separe: '>=0.31.0' } })
  assert.equal(JSON.parse(bumpPackageText(pkg, '0.44.0')).peerDependencies.separe, '0.44.0', 'the Separe packages still pin their own')
})

test('release() assembles plugin fragments, bumps manifest and package.json, lists the plugins and prints the git rm', () => {
  const site = join(tmp, 'release')
  put(site, {
    'CHANGELOG.md': '# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-11-01\n\n### Added\n- first\n',
    'package.json': '{\n  "name": "separe",\n  "version": "0.1.0"\n}\n',
    'changes/core.md': 'Summary: core thing.\n\n### Added\n- Core thing in detail.\n',
    // minor: Added + Fixed; package.json follows
    'plugins/alpha/manifest.json': manifest('alpha', '1.0.0'), 'plugins/alpha/index.js': 'export default {}\n',
    'plugins/alpha/package.json': JSON.stringify({ name: 'separe-plugin-alpha', version: '1.0.0', peerDependencies: { separe: '>=0.1.0' } }, null, 2) + '\n',
    'plugins/alpha/CHANGELOG.md': changelog('alpha', '1.0.0'),
    'plugins/alpha/changes/a.md': '## WS-J: Alpha\n\n### Added\n- A new route (WS-J).\n',
    'plugins/alpha/changes/b.md': '### Fixed\n- A crash.\n',
    // patch
    'plugins/beta/manifest.json': manifest('beta', '2.3.4'), 'plugins/beta/CHANGELOG.md': changelog('beta', '2.3.4'),
    'plugins/beta/changes/fix.md': '### Security\n- Escape the title.\n',
    // minor: a removal
    'plugins/gamma/manifest.json': manifest('gamma', '1.4.0'), 'plugins/gamma/CHANGELOG.md': changelog('gamma', '1.4.0'),
    'plugins/gamma/changes/x.md': '### Removed\n- The `foo` option.\n',
    // a new plugin: released at its manifest version, gets a CHANGELOG.md
    'plugins/delta/manifest.json': manifest('delta', '1.0.0'), 'plugins/delta/changes/initial.md': '### Added\n- Initial release.\n',
    // bumped by hand above the computed version: kept, with a warning
    'plugins/eps/manifest.json': manifest('eps', '3.0.0'), 'plugins/eps/CHANGELOG.md': changelog('eps', '1.0.0'),
    'plugins/eps/changes/y.md': '### Added\n- y\n',
    // no fragments: untouched
    'plugins/quiet/manifest.json': manifest('quiet', '1.0.0'), 'plugins/quiet/CHANGELOG.md': changelog('quiet', '1.0.0'),
  })
  const quietBefore = readFileSync(join(site, 'plugins/quiet/CHANGELOG.md'), 'utf8')

  // A dry run writes nothing and still returns every plan.
  const dry = release(site, '0.2.0', { date: '2026-11-20', dryRun: true })
  assert.deepEqual(dry.plugins.map((p: any) => [p.name, p.before, p.version, p.level]), [
    ['alpha', '1.0.0', '1.1.0', 'minor'], ['beta', '2.3.4', '2.3.5', 'patch'], ['delta', null, '1.0.0', 'first'], ['eps', '1.0.0', '3.0.0', 'minor'], ['gamma', '1.4.0', '1.5.0', 'minor'],
  ])
  assert.equal(JSON.parse(readFileSync(join(site, 'plugins/alpha/manifest.json'), 'utf8')).version, '1.0.0')
  assert.equal(existsSync(join(site, 'plugins/delta/CHANGELOG.md')), false)
  assert.ok(dry.warnings.some((w: string) => /plugins\/eps: manifest\.json is at 3\.0\.0, above the computed 1\.1\.0/.test(w)))

  const r = release(site, '0.2.0', { date: '2026-11-20' })
  const alpha = readFileSync(join(site, 'plugins/alpha/CHANGELOG.md'), 'utf8')
  assert.match(alpha, /## \[Unreleased\]\n\n## \[1\.1\.0\] - 2026-11-20\n\n### Added\n- A new route\.\n\n### Fixed\n- A crash\.\n\n## \[1\.0\.0\] - 2026-11-01/)
  assert.equal(JSON.parse(readFileSync(join(site, 'plugins/alpha/manifest.json'), 'utf8')).version, '1.1.0')
  assert.deepEqual(JSON.parse(readFileSync(join(site, 'plugins/alpha/package.json'), 'utf8')).peerDependencies, { separe: '>=0.1.0' })
  assert.equal(JSON.parse(readFileSync(join(site, 'plugins/alpha/package.json'), 'utf8')).version, '1.1.0')
  assert.equal(JSON.parse(readFileSync(join(site, 'plugins/beta/manifest.json'), 'utf8')).version, '2.3.5')
  assert.equal(JSON.parse(readFileSync(join(site, 'plugins/gamma/manifest.json'), 'utf8')).version, '1.5.0')
  assert.match(readFileSync(join(site, 'plugins/delta/CHANGELOG.md'), 'utf8'), /^# Changelog: DELTA\n[\s\S]*## \[Unreleased\]\n\n## \[1\.0\.0\] - 2026-11-20\n\n### Added\n- Initial release\.\n$/)
  assert.equal(readFileSync(join(site, 'plugins/quiet/CHANGELOG.md'), 'utf8'), quietBefore)
  // The Separe section lists the plugins with links; the fragments stay on disk until the printed git rm.
  const log = readFileSync(join(site, 'CHANGELOG.md'), 'utf8')
  assert.match(log, /## \[0\.2\.0\] - 2026-11-20\n\n### Added\n- Core thing\.\n\n### Plugins\n- \*\*ALPHA\*\* \(`alpha`\) 1\.0\.0 → 1\.1\.0 \(\[changelog\]\(https:\/\/github\.com\/separecms\/separe\/blob\/v0\.2\.0\/plugins\/alpha\/CHANGELOG\.md\)\)\n/)
  assert.match(log, /- \*\*DELTA\*\* \(`delta`\) 1\.0\.0, first release/)
  // The detailed notes carry the fragment's body and the same plugin list.
  assert.match(readFileSync(join(site, 'docs/releases/0.2.0.md'), 'utf8'), /## Added\n- Core thing in detail\.\n\n## Plugins\n- \*\*ALPHA\*\*/)
  assert.ok(existsSync(join(site, 'plugins/alpha/changes/a.md')))
  const rm = r.commands.find((c: string) => c.startsWith('git rm '))!
  for (const f of ['changes/core.md', 'plugins/alpha/changes/a.md', 'plugins/alpha/changes/b.md', 'plugins/delta/changes/initial.md']) assert.ok(rm.includes(f), f)
  const add = r.commands.find((c: string) => c.startsWith('git add '))!
  for (const f of ['plugins/alpha/CHANGELOG.md', 'plugins/alpha/manifest.json', 'plugins/alpha/package.json', 'plugins/delta/CHANGELOG.md']) assert.ok(add.includes(f), f)
  assert.ok(!add.includes('plugins/delta/manifest.json'), 'a first release keeps its manifest version')
  // --notes prints the Plugins list with the rest of the section.
  const notes = execFileSync(process.execPath, [join(root, 'scripts/release.mjs'), '--root', site, '--notes', '0.2.0'], { encoding: 'utf8' })
  assert.match(notes, /### Plugins\n- \*\*ALPHA\*\*/)
})

test('plugin-only releases, and a plugin problem stops the release before anything is written', () => {
  const site = join(tmp, 'plugin-only')
  put(site, {
    'CHANGELOG.md': '# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-11-01\n\n### Added\n- first\n',
    'package.json': '{\n  "name": "separe",\n  "version": "0.1.0"\n}\n',
    'plugins/alpha/manifest.json': manifest('alpha', '1.0.0'), 'plugins/alpha/CHANGELOG.md': changelog('alpha', '1.0.0'),
    'plugins/alpha/changes/fix.md': '### Fixed\n- x\n',
  })
  const r = release(site, '0.1.1', { date: '2026-11-21', dryRun: true })
  assert.equal(r.section, '## [0.1.1] - 2026-11-21\n\n### Plugins\n- **ALPHA** (`alpha`) 1.0.0 → 1.0.1 ([changelog](https://github.com/separecms/separe/blob/v0.1.1/plugins/alpha/CHANGELOG.md))\n\n[Detailed notes for 0.1.1](docs/releases/0.1.1.md)\n')
  put(site, { 'plugins/broken/index.js': 'export default {}\n', 'plugins/broken/changes/x.md': '### Added\n- x\n' })
  const before = readFileSync(join(site, 'CHANGELOG.md'), 'utf8')
  assert.throws(() => release(site, '0.1.1', { date: '2026-11-21' }), /plugins\/broken: changes\/ has fragments but the plugin has no manifest\.json/)
  assert.equal(readFileSync(join(site, 'CHANGELOG.md'), 'utf8'), before)
  assert.equal(readFileSync(join(site, 'plugins/alpha/CHANGELOG.md'), 'utf8'), changelog('alpha', '1.0.0'))
  assert.equal(planPluginRelease(site, 'alpha', '2026-11-21')!.version, '1.0.1')
})

// ------------------------------------------------------------------------------------------------ the gate
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@test.dev', '-c', 'user.name=T', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

test('the gate: plugin files changed since the last release tag need a fragment; docs, tests and changelogs do not', () => {
  const repo = join(tmp, 'gate')
  put(repo, {
    'README.md': '# r\n', 'CHANGELOG.md': '# Changelog\n\n## [Unreleased]\n', 'package.json': '{\n  "name": "separe",\n  "version": "0.1.0"\n}\n',
    'plugins/alpha/manifest.json': manifest('alpha', '1.0.0'), 'plugins/alpha/CHANGELOG.md': changelog('alpha', '1.0.0'),
    'plugins/alpha/index.js': "import { readFileSync } from 'node:fs'\nconst manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))\nexport default { name: 'alpha', version: manifest.version }\n",
    'plugins/alpha/lib/a.js': 'export const a = 1\n',
    'plugins/beta/manifest.json': manifest('beta', '1.0.0'), 'plugins/beta/CHANGELOG.md': changelog('beta', '1.0.0'),
    'plugins/separe.config.mjs': 'export default {}\n',
  })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'init'); git(repo, 'tag', '-a', 'v0.1.0', '-m', 'v0.1.0')
  assert.deepEqual(checkPlugins(repo).errors, [])

  // Not behaviour: README, CHANGELOG, tests, the instance config next to the plugins.
  put(repo, { 'plugins/alpha/README.md': '# Alpha\n', 'plugins/alpha/lib/a.test.js': 'x\n', 'plugins/alpha/test/fixture.json': '{}\n', 'plugins/separe.config.mjs': 'export default { plugins: [] }\n' })
  assert.deepEqual(checkPlugins(repo).errors, [])

  // A code change (committed or not) without a fragment fails and names the plugin and the fix.
  put(repo, { 'plugins/alpha/lib/a.js': 'export const a = 2\n' })
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'change')
  let r = checkPlugins(repo)
  assert.equal(r.errors.length, 1)
  assert.equal(r.errors[0].plugin, 'alpha')
  assert.match(r.errors[0].message, /^plugins\/alpha: 1 file changed since v0\.1\.0 \(lib\/a\.js\) but plugins\/alpha\/changes\/ has no fragment$/)
  assert.match(r.errors[0].fix, /plugins\/alpha\/changes\/<topic>\.md/)
  assert.deepEqual(checkPlugins(repo, { since: 'HEAD' }).errors, [], '--since moves the baseline')
  assert.deepEqual(checkPlugins(repo, { since: false }).errors, [], 'since: false checks consistency only')
  const cli = () => { try { return { code: 0, out: execFileSync(process.execPath, [join(root, 'scripts/check-plugin-versions.mjs'), '--root', repo], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) } } catch (e: any) { return { code: e.status, out: String(e.stderr) } } }
  const failed = cli()
  assert.equal(failed.code, 1)
  assert.match(failed.out, /plugins\/alpha: 1 file changed[\s\S]*fix: Add plugins\/alpha\/changes\/<topic>\.md/)

  // With a fragment it passes; a broken fragment is reported.
  put(repo, { 'plugins/alpha/changes/a.md': '### Fixed\n- a is 2\n' })
  assert.deepEqual(checkPlugins(repo).errors, [])
  assert.equal(cli().code, 0)
  put(repo, { 'plugins/alpha/changes/b.md': 'loose text\n' })
  assert.match(checkPlugins(repo).errors.map((e) => e.message).join('\n'), /plugins\/alpha: fragment: changes\/b\.md: text before the first ### section/)
  rmSync(join(repo, 'plugins/alpha/changes/b.md'))

  // After the release (manifest and CHANGELOG at the new version, fragments removed) it passes before the tag exists.
  release(repo, '0.2.0', { date: '2026-11-20' })
  rmSync(join(repo, 'plugins/alpha/changes'), { recursive: true })
  assert.equal(JSON.parse(readFileSync(join(repo, 'plugins/alpha/manifest.json'), 'utf8')).version, '1.0.1')
  assert.deepEqual(checkPlugins(repo).errors, [])

  // A new plugin (untracked) needs a fragment too; with one, its missing CHANGELOG.md is fine.
  put(repo, { 'plugins/og/manifest.json': manifest('og', '1.0.0'), 'plugins/og/index.js': 'export default {}\n' })
  assert.deepEqual(checkPlugins(repo).errors.map((e) => e.plugin), ['og', 'og'])
  put(repo, { 'plugins/og/changes/initial.md': '### Added\n- Initial release.\n' })
  assert.deepEqual(checkPlugins(repo).errors, [])
})

test('the gate: one version source per plugin', () => {
  const dir = join(tmp, 'consistency')
  put(dir, {
    'plugins/hard/manifest.json': manifest('hard', '1.0.0'), 'plugins/hard/CHANGELOG.md': changelog('hard', '1.0.0'),
    'plugins/hard/index.js': "export default definePlugin({\n  name: 'hard',\n  version: '1.0.0',\n})\n",
    'plugins/pkg/manifest.json': manifest('pkg', '1.0.0'), 'plugins/pkg/CHANGELOG.md': changelog('pkg', '1.0.0'), 'plugins/pkg/package.json': '{ "version": "0.9.0" }\n',
    'plugins/bump/manifest.json': manifest('bump', '1.1.0'), 'plugins/bump/CHANGELOG.md': changelog('bump', '1.0.0'),
    'plugins/low/manifest.json': manifest('low', '0.9.0'), 'plugins/low/CHANGELOG.md': changelog('low', '1.0.0'),
    'plugins/none/index.js': 'export default {}\n',
    'plugins/named/manifest.json': manifest('other', '1.0.0'), 'plugins/named/CHANGELOG.md': changelog('named', '1.0.0'),
    'plugins/nolog/manifest.json': manifest('nolog', '1.0.0'),
    'plugins/nounrel/manifest.json': manifest('nounrel', '1.0.0'), 'plugins/nounrel/CHANGELOG.md': '# C\n\n## [1.0.0] - 2026-11-01\n\n### Added\n- x\n',
  })
  const errors = checkPlugins(dir, { since: false }).errors.map((e) => e.message)
  const has = (re: RegExp) => assert.ok(errors.some((m) => re.test(m)), `${re}\n${errors.join('\n')}`)
  has(/plugins\/hard: index\.js hard-codes the version/)
  has(/plugins\/pkg: package\.json version 0\.9\.0 differs from manifest\.json 1\.0\.0/)
  has(/plugins\/bump: manifest\.json is at 1\.1\.0 but CHANGELOG\.md's newest version is 1\.0\.0, and there is no fragment/)
  has(/plugins\/low: manifest\.json is at 0\.9\.0, below CHANGELOG\.md's newest version 1\.0\.0/)
  has(/plugins\/none: has no manifest\.json/)
  has(/plugins\/named: manifest\.json "name" is "other", not the folder name "named"/)
  has(/plugins\/nolog: has no CHANGELOG\.md/)
  has(/plugins\/nounrel: CHANGELOG\.md has no "## \[Unreleased\]" heading/)
  assert.equal(ignoredPluginPath('changes/x.md'), true)
  assert.equal(ignoredPluginPath('studio/index.js'), false)
  assert.equal(ignoredPluginPath('skills/seo/SKILL.md'), false, 'skills ship behaviour for agents')
})

test("the repository's plugins: a manifest version, a changelog at that version and no hard-coded versions", () => {
  const r = checkPlugins(root, { since: false })
  assert.deepEqual(r.errors, [])
  assert.ok(r.plugins.includes('seo') && r.plugins.includes('seo-insights'))
  for (const name of r.plugins) {
    const m = JSON.parse(readFileSync(join(root, 'plugins', name, 'manifest.json'), 'utf8'))
    // A new plugin has no changelog yet: its fragments start it at the next release (CONTRIBUTING § Plugin changelogs).
    if (!existsSync(join(root, 'plugins', name, 'CHANGELOG.md'))) { assert.ok(fragmentFiles(join(root, 'plugins', name, 'changes')).length, `${name}: no CHANGELOG.md and no fragment`); continue }
    const log = parseChangelog(readFileSync(join(root, 'plugins', name, 'CHANGELOG.md'), 'utf8'))
    assert.equal(log.latest, m.version, name)
  }
})

test('parseChangelog: entries newest first; an empty [Unreleased] is left out', () => {
  const log = parseChangelog('# Changelog: X\n\nIntro text.\n\n## [Unreleased]\n\n## [1.1.0] - 2026-11-20\n\n### Added\n- b\n\n## [1.0.0] - 2026-11-01\n\n### Added\n- a\n')
  assert.equal(log.intro, 'Intro text.')
  assert.equal(log.latest, '1.1.0')
  assert.deepEqual(log.entries, [{ version: '1.1.0', date: '2026-11-20', markdown: '### Added\n- b' }, { version: '1.0.0', date: '2026-11-01', markdown: '### Added\n- a' }])
  assert.deepEqual(parseChangelog('# C\n\n## [Unreleased]\n### Fixed\n- by hand\n').entries, [{ version: 'Unreleased', date: null, markdown: '### Fixed\n- by hand' }])
})

// ------------------------------------------------------------------------------------------------ HTTP and MCP
test('the version and changelog over HTTP and MCP; anonymous callers are refused', async () => {
  const h = await securityHarness({ publicUrl: 'http://localhost:4497' })
  try {
    const cat = await h.call('GET', '/v1/plugins/catalog')
    const seo = cat.json.plugins.find((p: any) => p.name === 'seo')
    const seoVersion = JSON.parse(readFileSync(join(root, 'plugins/seo/manifest.json'), 'utf8')).version
    assert.equal(seo.version, seoVersion)
    assert.equal(seo.changelog, true)
    assert.equal(cat.json.plugins.find((p: any) => p.name === 'ai-assets').changelog, true, 'bundled, not installed: still listed')

    const d = await h.call('GET', '/v1/instance/plugins/seo')
    assert.equal(d.status, 200, d.text)
    assert.equal(d.json.changelog.latest, seoVersion)
    assert.equal(d.json.changelog.entries[0].version, seoVersion)
    assert.match(d.json.changelog.entries.at(-1).markdown, /Initial release/)

    const reader = await h.token(['content:read'])
    const r = await h.call('GET', '/v1/plugins/seo/changelog', { token: reader })
    assert.equal(r.status, 200, 'any signed-in principal reads the changelog')
    assert.equal(r.json.name, 'seo')
    assert.equal(r.json.version, seoVersion)
    assert.ok(r.json.entries.length >= 1)
    const anon = await h.call('GET', '/v1/plugins/seo/changelog', { anonymous: true })
    assert.equal(anon.status, 401)
    const missing = await h.call('GET', '/v1/plugins/no-such-plugin/changelog', { token: reader })
    assert.equal(missing.status, 404)
    assert.match(missing.json.error.hint, /changelog: true/)

    // MCP: list_plugin_catalog has the version and the flag; get_plugin the entries.
    const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'versions' } })).json.secret as string
    const tool = async (name: string, args: Record<string, unknown>) => {
      const res = (await h.call('POST', '/mcp?toolsets=all', { token: pat, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json
      return JSON.parse(res.result.content[0].text)
    }
    const listed = await tool('list_plugin_catalog', { name: 'seo' })
    assert.deepEqual([listed.plugins[0].version, listed.plugins[0].changelog], [seoVersion, true])
    const got = await tool('get_plugin', { name: 'seo' })
    assert.equal(got.changelog.entries[0].version, seoVersion) // the newest entry; detail: true has every one (0.121)
  } finally { h.cleanup() }
})
