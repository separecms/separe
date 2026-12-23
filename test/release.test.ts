// Release tooling: scripts/release.mjs (changelog assembly, version bumps) and the single version source.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { stripAttribution, parseFragment, buildSection, insertSection, sectionOf, bumpPackageText, release, PACKAGE_MANIFESTS, SDK_VERSION_FILE, bumpReadmeText, parseSummary, buildSummary, releasePage, addToReleasesIndex, releasesIndexHeader, absoluteLinks, rebaseLinks, fragmentLinkResolver, brokenLinks, bumpLevel, parseModuleTag, moduleTagProblems, moduleEntries, fragmentFiles } from '../scripts/release.mjs'
import { MODULES } from '../src/modules.ts'
import { VERSION } from '../src/version.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

const root = join(import.meta.dirname, '..')
const tmp = mkdtempSync(join(tmpdir(), 'separe-release-'))
test.after(() => rmSync(tmp, { recursive: true, force: true }))

test('workstream attribution is removed', () => {
  assert.equal(stripAttribution("- One mechanism with WS-D's token allow-list."), '- One mechanism with the token allow-list.')
  assert.equal(stripAttribution('- Emails through the WS-B mailer (`notify`).'), '- Emails through the mailer (`notify`).')
  assert.equal(stripAttribution('- Write-only tokens (WS-D `allowedTypes`).'), '- Write-only tokens (`allowedTypes`).')
  assert.equal(stripAttribution('- Sites (WS-C) and roles.'), '- Sites and roles.')
  assert.equal(stripAttribution('- WS-D OAuth consent uses roles.'), '- OAuth consent uses roles.')
  assert.equal(stripAttribution('- Plain line, TES-040.'), '- Plain line, TES-040.')
})

test('fragments are grouped by section in Keep a Changelog order', () => {
  const a = '## [0.2.0] – WS-A: Plugins\n\n### Changed\n- a changed\n\n### Added\n- a added\n  - nested\n'
  const b = '### Security\n- b security\n\n### Fixed\n- b fixed\n### Added\n- b added\n'
  assert.deepEqual(parseFragment(a).sections, { Changed: ['- a changed'], Added: ['- a added', '  - nested'] })
  const { section, warnings } = buildSection('1.2.3', '2026-11-20', [{ name: 'A.md', text: a }, { name: 'B.md', text: b }])
  assert.deepEqual(warnings, [])
  assert.equal(section, '## [1.2.3] - 2026-11-20\n\n### Added\n- a added\n  - nested\n- b added\n\n### Changed\n- a changed\n\n### Fixed\n- b fixed\n\n### Security\n- b security\n')
  assert.match(buildSection('1.0.0', 'd', [{ name: 'x.md', text: 'loose line\n' }]).warnings[0], /before the first ### section/)
  assert.throws(() => buildSection('1.0.0', 'd', [{ name: 'x.md', text: '## only a heading\n' }]), /No changelog entries/)
})

test('the section goes under [Unreleased]; notes are extracted per version', () => {
  const log = '# Changelog\n\nIntro.\n\n## [Unreleased]\n\n### Fixed\n- manual entry\n\n## [0.1.0] - 2026-11-06\n\n### Added\n- first\n'
  const { section } = buildSection('0.2.0', '2026-11-20', [{ name: 'A.md', text: '### Added\n- new\n' }], '\n### Fixed\n- manual entry\n')
  const next = insertSection(log, '0.2.0', section)
  assert.equal(next, '# Changelog\n\nIntro.\n\n## [Unreleased]\n\n## [0.2.0] - 2026-11-20\n\n### Added\n- new\n\n### Fixed\n- manual entry\n\n## [0.1.0] - 2026-11-06\n\n### Added\n- first\n')
  assert.throws(() => insertSection(next, '0.2.0', section), /already has/)
  assert.equal(sectionOf(next, '0.2.0'), '### Added\n- new\n\n### Fixed\n- manual entry\n')
  assert.equal(sectionOf(next, '0.1.0'), '### Added\n- first\n')
  assert.equal(sectionOf(next, '9.9.9'), null)
})

test('fragment summaries: the Summary: block, kinds and the short section', () => {
  const frag = '## WS-B: Audio\n\nSummary:\n- Added: **Audio field:** upload audio\n  with chapters.\n- Changed: `appliesTo` lists the types.\n- the default kind is the first section.\n\n### Changed\n- Details (WS-B).\n'
  const s = parseSummary(frag)
  assert.equal(s.found, true)
  assert.deepEqual(s.entries, [
    { kind: 'Added', text: '**Audio field:** upload audio with chapters.' },
    { kind: 'Changed', text: '`appliesTo` lists the types.' },
    { kind: 'Changed', text: 'The default kind is the first section.' },
  ])
  assert.deepEqual(s.rejected, [])
  assert.deepEqual(parseFragment(frag).sections, { Changed: ['- Details.'] }, 'the summary is not part of the detailed notes')
  assert.deepEqual(parseFragment(frag).warnings, [])
  assert.deepEqual(parseSummary('Summary: one line.\n\n### Fixed\n- x\n').entries, [{ kind: 'Fixed', text: 'One line.' }])
  assert.equal(parseSummary('### Fixed\n- x\n').found, false)
  const short = buildSummary('1.0.0', '2026-12-01', [{ name: 'b.md', text: frag }, { name: 'c.md', text: 'Summary:\n- Security: tokens are hashed ([details](#security)).\n\n### Security\n- x\n' }])
  assert.equal(short, '## [1.0.0] - 2026-12-01\n\n### Added\n- **Audio field:** upload audio with chapters.\n\n### Changed\n- `appliesTo` lists the types.\n- The default kind is the first section.\n\n### Security\n- Tokens are hashed ([details](docs/releases/1.0.0.md#security)).\n\n[Detailed notes for 1.0.0](docs/releases/1.0.0.md)\n')
  assert.throws(() => buildSummary('1.0.0', 'd', [{ name: 'a.md', text: '### Added\n- x\n' }, { name: 'b.md', text: 'Summary:\n\n### Added\n- x\n' }]), /a\.md, b\.md: no "Summary:" block/)
})

test('Breaking: comes first in the summary and needs upgrade notes; Deprecated: stops the release', () => {
  const breaking = { name: 'rename.md', text: 'Summary:\n- Breaking: `types` is now `appliesTo`.\n- Added: a new option.\n\n### Upgrade notes\n- Rename `types` to `appliesTo` in the schema, then deploy it.\n\n### Changed\n- x\n\n### Added\n- y\n' }
  const bold = { name: 'bold.md', text: 'Summary:\n- **Breaking:** the prefix changed.\n\n### Upgrade notes\n- Update the prefix.\n\n### Changed\n- x\n' }
  const noNotes = { name: 'bare.md', text: 'Summary:\n- Breaking: the route is gone.\n\n### Removed\n- x\n' }
  const deprecated = { name: 'old.md', text: 'Summary:\n- Deprecated: the `x` option.\n\n### Changed\n- x\n' }
  assert.deepEqual(parseSummary(breaking.text).entries, [{ kind: 'Breaking', text: '`types` is now `appliesTo`.' }, { kind: 'Added', text: 'A new option.' }])
  assert.deepEqual(parseSummary(bold.text).entries, [{ kind: 'Breaking', text: 'The prefix changed.' }])
  assert.equal(buildSummary('1.0.0', 'd', [breaking]), '## [1.0.0] - d\n\n### Breaking\n- `types` is now `appliesTo`.\n\n### Added\n- A new option.\n\n[Detailed notes for 1.0.0](docs/releases/1.0.0.md)\n')
  // The detailed notes start with the upgrade notes, and a fragment with them asks for a minor version.
  assert.match(buildSection('1.0.0', 'd', [breaking]).section, /^## \[1\.0\.0\] - d\n\n### Upgrade notes\n- Rename `types`.*\n\n### Added\n- y\n\n### Changed\n- x\n$/)
  assert.deepEqual(parseFragment(breaking.text).warnings, [])
  assert.equal(bumpLevel([{ name: 'n.md', text: '### Upgrade notes\n- x\n\n### Fixed\n- y\n' }]), 'minor')
  // A bullet without a kind never becomes Breaking, also when the upgrade notes are the first section.
  assert.deepEqual(parseSummary('Summary:\n- something.\n\n### Upgrade notes\n- x\n').entries, [{ kind: 'Changed', text: 'Something.' }])
  assert.throws(() => buildSummary('1.0.0', 'd', [noNotes]), /bare\.md: a "Breaking:" summary bullet without upgrade notes/)
  assert.deepEqual(parseSummary(deprecated.text).rejected, ['Deprecated: the `x` option.'])
  assert.throws(() => buildSummary('1.0.0', 'd', [deprecated]), /old\.md: .*unknown summary kind/)
  // The whole release stops before anything is written.
  for (const f of [noNotes, deprecated]) {
    const dir = join(tmp, `rejected-${f.name}`)
    mkdirSync(join(dir, 'changes'), { recursive: true })
    writeFileSync(join(dir, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n')
    writeFileSync(join(dir, 'changes', f.name), f.text)
    assert.throws(() => release(dir, '0.2.0', { date: '2026-12-01' }), /unknown summary kind|without upgrade notes/)
    assert.equal(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8'), '# Changelog\n\n## [Unreleased]\n')
  }
  // A ### Deprecated section is not a section: kept under Changed, with a warning.
  assert.match(parseFragment('### Deprecated\n- x\n', 'd.md').warnings[0], /unknown section "### Deprecated"/)
})

test('TES-974: the upgrade notes of several fragments each get their title as a heading; one without a title stops the release', () => {
  const f = (name: string, title: string, notes: string) => ({ name, text: `${title}Summary:\n- Breaking: x.\n\n### Upgrade notes\n${notes}\n\n### Changed\n- x\n` })
  const secrets = f('secrets.md', '## Automation secrets (WS-B)\n\n', '- Set them in the Studio.')
  const chat = f('chat.md', 'Module: chat\n\n## Google Chat links\n\n', '- **Who links again.** Everyone.\n\n```md\n## not a title\n```')
  const own = f('own.md', '', '#### Bookmarks\n\n- Change them.\n\n#### Links\n\n- Change them too.')
  const bare = f('bare.md', '', '- Do this:\n\n```md\n## not a title\n```')
  const notes = (...all: { name: string; text: string }[]) => buildSection('1.0.0', 'd', all).section.split('### Upgrade notes\n')[1].split('\n\n### Changed')[0]
  assert.equal(notes(secrets, own, chat), '#### Automation secrets\n\n- Set them in the Studio.\n\n#### Bookmarks\n\n- Change them.\n\n#### Links\n\n- Change them too.\n\n'
    + '#### Google Chat links\n\n- **Who links again.** Everyone.\n\n```md\n## not a title\n```')
  // One block needs no heading, and a fragment without upgrade notes needs no title.
  assert.ok(notes(bare).startsWith('- Do this:'))
  assert.ok(notes(bare, { name: 'fix.md', text: 'Summary:\n- Fixed: y.\n\n### Fixed\n- y\n' }).startsWith('- Do this:'))
  assert.throws(() => buildSection('1.0.0', 'd', [secrets, bare]), /^Error: bare\.md: upgrade notes without a title\. 2 fragments .*"## <what changed>"/)
  // The page has them one level up, and the release stops before it writes anything.
  const dir = join(tmp, 'untitled-notes')
  mkdirSync(join(dir, 'changes'), { recursive: true })
  writeFileSync(join(dir, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n')
  writeFileSync(join(dir, 'package.json'), '{ "version": "0.1.0" }\n')
  for (const x of [secrets, bare]) writeFileSync(join(dir, 'changes', x.name), x.text)
  assert.throws(() => release(dir, '0.2.0', { date: '2026-12-01' }), /bare\.md: upgrade notes without a title/)
  assert.ok(!existsSync(join(dir, 'docs')))
  writeFileSync(join(dir, 'changes', 'bare.md'), `## Do this\n\n${bare.text}`)
  release(dir, '0.2.0', { date: '2026-12-01' })
  assert.match(readFileSync(join(dir, 'docs/releases/0.2.0.md'), 'utf8'), /\n## Upgrade notes\n### Do this\n\n- Do this:[\s\S]*\n### Automation secrets\n\n- Set them/)
})

test('detailed notes: links rebased into docs/releases, the index newest first, absolute links for GitHub', () => {
  const md = '### Added\n- [Guide](docs/guides/a.md#x), [contributing](CONTRIBUTING.md), [site](https://x.dev), [here](#y), `[code](docs/a.md)`\n\n```md\n[fenced](docs/b.md)\n```\n#### Details\n- ![img](docs/images/a.png)\n'
  assert.equal(releasePage('2.0.0', '2026-12-01', md).split('\n').slice(8).join('\n'),
    '## Added\n- [Guide](../guides/a.md#x), [contributing](../../CONTRIBUTING.md), [site](https://x.dev), [here](#y), `[code](docs/a.md)`\n\n```md\n[fenced](docs/b.md)\n```\n### Details\n- ![img](../images/a.png)\n')
  assert.equal(rebaseLinks('[a](docs/gone.md#x) [b](docs/moved.md#old)', '', 'docs/releases', (p, a) => (p === 'docs/gone.md' ? null : { path: 'docs/guides/moved.md', anchor: undefined })), 'a [b](../guides/moved.md)')
  let index = addToReleasesIndex(releasesIndexHeader('2026-12-01'), '1.0.0', '2026-11-01')
  index = addToReleasesIndex(index, '1.1.0', '2026-12-01')
  assert.match(addToReleasesIndex('---\nupdated: 2026-01-01\n---\n\n| Release | Date |\n|---|---|\n', '2.0.0', '2026-12-24'), /^---\nupdated: 2026-12-24\n/, 'the index is dated with the release')
  assert.match(index, /\| \[Separe 1\.1\.0\]\(1\.1\.0\.md\) \| 2026-12-01 \|\n\| \[Separe 1\.0\.0\]\(1\.0\.0\.md\) \| 2026-11-01 \|/)
  assert.throws(() => addToReleasesIndex(index, '1.0.0', 'd'), /already lists/)
  assert.equal(absoluteLinks('- [g](docs/guides/a.md#x) [w](https://x) `[c](docs/c.md)`\n\n[Detailed notes for 1.0.0](docs/releases/1.0.0.md)\n', '1.0.0'),
    '- [g](https://github.com/separecms/separe/blob/v1.0.0/docs/guides/a.md#x) [w](https://x) `[c](docs/c.md)`\n\n[Detailed notes for 1.0.0](https://github.com/separecms/separe/blob/main/docs/releases/1.0.0.md)\n')
})

test('the repository: --notes prints the short section of a released version with the link to its detailed notes', () => {
  const out = execFileSync(process.execPath, [join(root, 'scripts/release.mjs'), '--notes', '0.54.0'], { encoding: 'utf8' })
  assert.match(out, /^### Added\n- \*\*Notion-style pages:\*\*/)
  assert.match(out, /\n\[Detailed notes for 0\.54\.0\]\(https:\/\/github\.com\/separecms\/separe\/blob\/main\/docs\/releases\/0\.54\.0\.md\)\n$/)
  assert.ok(out.split(/\s+/).length < 600, 'the short section stays short')
  // Every released version has its detailed notes page, listed in the index.
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
  const index = readFileSync(join(root, 'docs/releases/README.md'), 'utf8')
  for (const [, v] of changelog.matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)) {
    assert.ok(existsSync(join(root, `docs/releases/${v}.md`)), v)
    assert.ok(index.includes(`](${v}.md)`), v)
    assert.ok(sectionOf(changelog, v)!.includes(`](docs/releases/${v}.md)`), v)
  }
})

test('TES-479: fragment links from the root, the fragment folder or the release page all land on the right file', () => {
  const files = new Set(['docs/guides/webhooks.md', 'docs/reference/webhooks.md', 'CONTRIBUTING.md', 'README.md', 'docs/README.md', 'examples/next-site/README.md'])
  const fix = fragmentLinkResolver((p: string) => files.has(p), ['', 'changes', 'docs/releases'])
  // The 0.57.0 fragment linked from the release page (../guides/…); that became ../../../guides/….
  const md = [
    '- [root](docs/guides/webhooks.md#creating-a-webhook)', '- [fragment folder](../docs/reference/webhooks.md#fields)',
    '- [release page](../guides/webhooks.md#creating-a-webhook)', '- [dot](./docs/guides/webhooks.md) [contributing](CONTRIBUTING.md) [example](examples/next-site/README.md)',
    '- [readme](README.md) [docs index from the fragment folder](../docs/README.md) [anchor](#changed) [web](https://separe.dev/x)', '- [missing](../guides/nope.md)',
  ].join('\n')
  assert.equal(rebaseLinks(md, '', 'docs/releases', fix), [
    '- [root](../guides/webhooks.md#creating-a-webhook)', '- [fragment folder](../reference/webhooks.md#fields)',
    '- [release page](../guides/webhooks.md#creating-a-webhook)', '- [dot](../guides/webhooks.md) [contributing](../../CONTRIBUTING.md) [example](../../examples/next-site/README.md)',
    '- [readme](../../README.md) [docs index from the fragment folder](../README.md) [anchor](#changed) [web](https://separe.dev/x)', '- [missing](../../../guides/nope.md)',
  ].join('\n'))
  // The same links in the short changelog at the root.
  assert.equal(rebaseLinks('[a](../guides/webhooks.md) [b](../docs/README.md) [c](docs/guides/webhooks.md#x)', '', '', fix), '[a](docs/guides/webhooks.md) [b](docs/README.md) [c](docs/guides/webhooks.md#x)')
})

test('TES-479: brokenLinks finds missing files, links out of the repository and missing headings', () => {
  const disk: Record<string, string> = { 'docs/guides/a.md': '# A\n\n## Setup\n\n```md\n## Fenced\n```\n<a id="legacy"></a>\n', 'docs/guides': '' }
  const read = (p: string) => disk[p] ?? null
  const page = '# Notes\n\n## Changed\n\n- [ok](../guides/a.md#setup) [dir](../guides) [self](#changed) [legacy](../guides/a.md#legacy) [web](https://x.dev/#a)\n' +
    '- [gone](../guides/b.md) [out](../../../guides/a.md) [heading](../guides/a.md#fenced) [self-gone](#added) `[code](nope.md)`\n\n[ref]: ../guides/c.md\n'
  assert.deepEqual(brokenLinks(page, 'docs/releases/1.0.0.md', read), [
    'docs/releases/1.0.0.md: ../guides/b.md (file not found)',
    'docs/releases/1.0.0.md: ../../../guides/a.md (points outside the repository)',
    'docs/releases/1.0.0.md: ../guides/a.md#fenced (no heading #fenced in docs/guides/a.md)',
    'docs/releases/1.0.0.md: #added (no heading #added in docs/releases/1.0.0.md)',
    'docs/releases/1.0.0.md: ../guides/c.md (file not found)',
  ])
})

test('TES-479: release() rebases every link form and refuses to write notes with a broken link', () => {
  const site = join(tmp, 'links')
  mkdirSync(join(site, 'changes'), { recursive: true })
  mkdirSync(join(site, 'docs/guides'), { recursive: true })
  writeFileSync(join(site, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-01-01\n- First.\n')
  writeFileSync(join(site, 'docs/guides/webhooks.md'), '# Webhooks\n\n## Creating a webhook\n')
  writeFileSync(join(site, 'changes/review.md'), 'Summary:\n- Fixed: **Webhooks** ([guide](../guides/webhooks.md#creating-a-webhook), [details](#fixed)).\n\n### Fixed\n' +
    '- Root [a](docs/guides/webhooks.md#creating-a-webhook), fragment folder [b](../docs/guides/webhooks.md), release page [c](../guides/webhooks.md#creating-a-webhook).\n')
  const r = release(site, '1.1.0', { date: '2026-12-01' })
  assert.match(r.page.text, /Root \[a\]\(\.\.\/guides\/webhooks\.md#creating-a-webhook\), fragment folder \[b\]\(\.\.\/guides\/webhooks\.md\), release page \[c\]\(\.\.\/guides\/webhooks\.md#creating-a-webhook\)\./)
  assert.match(r.section, /\[guide\]\(docs\/guides\/webhooks\.md#creating-a-webhook\), \[details\]\(docs\/releases\/1\.1\.0\.md#fixed\)/)
  // A link that names no file, or a heading the target lacks, stops the release before anything is written.
  writeFileSync(join(site, 'changes/review.md'), 'Summary:\n- Fixed: x ([guide](docs/guides/webhooks.md#nope)).\n\n### Fixed\n- See [gone](../guides/gone.md) and [ok](docs/guides/webhooks.md).\n')
  const before = readFileSync(join(site, 'CHANGELOG.md'), 'utf8')
  assert.throws(() => release(site, '1.2.0', { date: '2026-12-02' }), (e: Error) => {
    assert.match(e.message, /^2 broken link\(s\) in the release notes; nothing was written:\n/)
    assert.match(e.message, /docs\/releases\/1\.2\.0\.md: \.\.\/\.\.\/\.\.\/guides\/gone\.md \(points outside the repository\)/)
    assert.match(e.message, /CHANGELOG\.md: docs\/guides\/webhooks\.md#nope \(no heading #nope in docs\/guides\/webhooks\.md\)/)
    return true
  })
  assert.equal(readFileSync(join(site, 'CHANGELOG.md'), 'utf8'), before)
  assert.ok(!existsSync(join(site, 'docs/releases/1.2.0.md')))
  // Plugin fragments: links from the root, plugins/<name>/changes/ or plugins/<name>/ land in its CHANGELOG.md.
  writeFileSync(join(site, 'changes/review.md'), 'Summary:\n- Fixed: x.\n\n### Fixed\n- x.\n')
  mkdirSync(join(site, 'plugins/seo/changes'), { recursive: true })
  writeFileSync(join(site, 'plugins/seo/manifest.json'), '{ "name": "seo", "title": "SEO", "version": "1.0.0" }\n')
  writeFileSync(join(site, 'plugins/seo/CHANGELOG.md'), '# Changelog: SEO\n\n## [Unreleased]\n\n## [1.0.0] - 2026-01-01\n- First.\n')
  writeFileSync(join(site, 'plugins/seo/changes/crumbs.md'), '### Fixed\n- [a](../../../docs/guides/webhooks.md#creating-a-webhook) [b](docs/guides/webhooks.md) [c](../../docs/guides/webhooks.md)\n')
  // A guide that quotes the plugin's manifest follows the new version (0.58.0 left the plugin tutorial behind).
  const quote = (v: string) => `# Tutorial\n\n<!-- tutorial-file: plugins/seo/manifest.json -->\n\`\`\`json\n{\n  "name": "seo",\n  "version": "${v}"\n}\n\`\`\`\n\n<!-- tutorial-file: plugins/other/manifest.json -->\n\`\`\`json\n{\n  "version": "1.0.0"\n}\n\`\`\`\n`
  mkdirSync(join(site, 'docs/extending'), { recursive: true })
  writeFileSync(join(site, 'docs/extending/plugins.md'), quote('1.0.0'))
  const p = release(site, '1.2.0', { date: '2026-12-02' })
  assert.equal(readFileSync(join(site, 'docs/extending/plugins.md'), 'utf8'), quote('1.0.1').replace(/"1\.0\.1"\n\}\n```\n$/, '"1.0.0"\n}\n```\n'))
  assert.ok(p.plugins[0].paths.includes('docs/extending/plugins.md'))
  assert.match(readFileSync(join(site, 'plugins/seo/CHANGELOG.md'), 'utf8'), /- \[a\]\(\.\.\/\.\.\/docs\/guides\/webhooks\.md#creating-a-webhook\) \[b\]\(\.\.\/\.\.\/docs\/guides\/webhooks\.md\) \[c\]\(\.\.\/\.\.\/docs\/guides\/webhooks\.md\)\n/)
  assert.equal(p.plugins[0].version, '1.0.1')
})

test('version bumps keep the file formatting', () => {
  const pkg = '{\n  "name": "x",\n  "version": "0.1.0",\n  "dependencies": {\n    "y": "^1.0.0"\n  }\n}'
  assert.equal(bumpPackageText(pkg, '0.2.0'), pkg.replace('0.1.0', '0.2.0'))
  const lock = JSON.stringify({ name: 'x', version: '0.1.0', lockfileVersion: 3, packages: { '': { name: 'x', version: '0.1.0' }, 'node_modules/y': { version: '1.0.0' } } }, null, 2) + '\n'
  const bumped = JSON.parse(bumpPackageText(lock, '0.2.0'))
  assert.equal(bumped.version, '0.2.0')
  assert.equal(bumped.packages[''].version, '0.2.0')
  assert.equal(bumped.packages['node_modules/y'].version, '1.0.0')
  const odd = '{ "name": "x",\n  "version": "0.1.0" }'
  assert.equal(bumpPackageText(odd, '0.2.0'), '{ "name": "x",\n  "version": "0.2.0" }')
  // AA: our own packages are pinned to the release; other dependencies keep their ranges.
  const server = JSON.parse(bumpPackageText(JSON.stringify({ name: '@separecms/server', version: '0.1.0', dependencies: { separe: '0.1.0', hono: '^4.0.0' } }, null, 2) + '\n', '0.2.0'))
  assert.deepEqual(server.dependencies, { separe: '0.2.0', hono: '^4.0.0' })
})

test('release() on a copy of the repository files; fragments are kept; CLI dry run and --notes', () => {
  const site = join(tmp, 'repo')
  mkdirSync(join(site, 'changes'), { recursive: true })
  mkdirSync(join(site, 'admin'), { recursive: true })
  for (const f of ['CHANGELOG.md', 'package.json', 'package-lock.json', 'admin/package.json', ...PACKAGE_MANIFESTS, SDK_VERSION_FILE]) { mkdirSync(join(site, f, '..'), { recursive: true }); writeFileSync(join(site, f), readFileSync(join(root, f))) }
  writeFileSync(join(site, 'changes/README.md'), '# Fragments\n')
  mkdirSync(join(site, 'docs/guides'), { recursive: true })
  writeFileSync(join(site, 'docs/guides/x.md'), '# X\n\n## Setup\n')
  writeFileSync(join(site, 'changes/A-x.md'), '## [0.2.0] – WS-A: X\n\nSummary:\n- Added: **X:** a thing.\n\n### Added\n- **X:** a thing (WS-A), see [the guide](docs/guides/x.md#setup).\n')
  writeFileSync(join(site, 'changes/k-routing.md'), '## WS-K: Routing\n\nSummary: routing for sites.\n\n### Added\n- Routing.\n')
  const r = release(site, '9.0.0', { date: '2026-12-01' })
  assert.deepEqual(r.files, ['changes/A-x.md', 'changes/k-routing.md'])
  assert.ok(r.commands.some((c) => c.startsWith('git tag -a v9.0.0')))
  assert.ok(r.commands.includes('git rm changes/A-x.md changes/k-routing.md'))
  assert.ok(existsSync(join(site, 'changes/A-x.md')), 'fragments are not deleted')
  const log = readFileSync(join(site, 'CHANGELOG.md'), 'utf8')
  // Two levels: the summaries in CHANGELOG.md with a link to the detailed notes, the bodies in docs/releases/9.0.0.md.
  assert.match(log, /## \[Unreleased\]\n\n## \[9\.0\.0\] - 2026-12-01\n\n### Added\n- \*\*X:\*\* a thing\.\n- Routing for sites\.\n\n\[Detailed notes for 9\.0\.0\]\(docs\/releases\/9\.0\.0\.md\)\n\n## \[\d+\.\d+\.\d+\]/) // the previous release section follows, whatever the repo's CHANGELOG holds
  const page = readFileSync(join(site, 'docs/releases/9.0.0.md'), 'utf8')
  assert.equal(page, '---\nupdated: 2026-12-01\n---\n\n# Separe 9.0.0\n\nReleased 2026-12-01. The short summary is in the [changelog](../../CHANGELOG.md); every release is listed under [Releases](README.md).\n\n## Added\n- **X:** a thing, see [the guide](../guides/x.md#setup).\n- Routing.\n')
  assert.match(readFileSync(join(site, 'docs/releases/README.md'), 'utf8'), /\| Release \| Date \|\n\|---\|---\|\n\| \[Separe 9\.0\.0\]\(9\.0\.0\.md\) \| 2026-12-01 \|\n/)
  assert.ok(r.commands.some((c) => c.startsWith('git add CHANGELOG.md docs/releases/9.0.0.md docs/releases/README.md')))
  for (const f of ['package.json', 'package-lock.json', 'admin/package.json', ...PACKAGE_MANIFESTS]) assert.equal(JSON.parse(readFileSync(join(site, f), 'utf8')).version, '9.0.0', f)
  // AA: one version for every package; the server pins the client to it; pack is a step of the release.
  assert.deepEqual(r.bumped.map((b) => b.path).filter((p) => p.startsWith('packages/')), PACKAGE_MANIFESTS)
  assert.equal(JSON.parse(readFileSync(join(site, 'packages/server/package.json'), 'utf8')).dependencies.separe, '9.0.0')
  // TES-361: the SDK's own version constant (X-Separe-Client: separe-js/<version>) follows, and is committed.
  assert.match(readFileSync(join(site, SDK_VERSION_FILE), 'utf8'), /export const SDK_VERSION = '9\.0\.0'/)
  assert.ok(r.commands.some((c) => c.startsWith('git add') && c.includes(SDK_VERSION_FILE)))
  assert.ok(r.commands.some((c) => c.startsWith('node scripts/pack.mjs')))
  assert.throws(() => release(site, '9.0.0'), /already has/)
  assert.throws(() => release(site, 'v1'), /semantic version/)

  const cli = (...args: string[]) => execFileSync(process.execPath, [join(root, 'scripts/release.mjs'), '--root', site, ...args], { encoding: 'utf8' })
  assert.equal(cli('--notes', 'v9.0.0'), '### Added\n- **X:** a thing.\n- Routing for sites.\n\n[Detailed notes for 9.0.0](https://github.com/separecms/separe/blob/main/docs/releases/9.0.0.md)\n')
  const before = readFileSync(join(site, 'CHANGELOG.md'), 'utf8')
  const dry = cli('9.1.0', '--dry-run', '--date', '2026-12-02')
  assert.match(dry, /--- CHANGELOG\.md\n\n## \[9\.1\.0\] - 2026-12-02\n[\s\S]*--- docs\/releases\/9\.1\.0\.md\n\n---\nupdated: 2026-12-02\n---\n\n# Separe 9\.1\.0\n[\s\S]*dry run/)
  assert.equal(readFileSync(join(site, 'CHANGELOG.md'), 'utf8'), before, 'dry run writes nothing')
  assert.ok(!existsSync(join(site, 'docs/releases/9.1.0.md')), 'dry run writes no page')
  // A fragment without a summary stops the release with the fix.
  writeFileSync(join(site, 'changes/no-summary.md'), '### Fixed\n- Something.\n')
  assert.throws(() => release(site, '9.1.0', { dryRun: true }), /no-summary\.md: no "Summary:" block\. Start each fragment with "Summary:"/)
  assert.throws(() => cli('9.1.0', '--dry-run'), /no "Summary:" block/)
})

test('one version source: package.json → /healthz and MCP serverInfo', async () => {
  assert.equal(VERSION, JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version)
  const app = new App(loadConfig({ dataDir: join(tmp, 'data'), publicUrl: 'http://cms.test' }))
  app.setupToken = 'setup-v'
  const http = createHttpApp(app)
  const health = await (await http.request('http://cms.test/healthz')).json() as { ok: boolean; version: string }
  assert.deepEqual([health.ok, health.version], [true, VERSION])
  const setup = await http.request('http://cms.test/v1/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ setupToken: 'setup-v', email: 'o@test.dev', password: 'password1234', projectName: 'V' }) })
  const s = await setup.json() as { project: { id: string }; csrfToken: string }
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]
  const tok = await (await http.request(`http://cms.test/v1/projects/${s.project.id}/tokens`, { method: 'POST',
    headers: { cookie, 'x-csrf-token': s.csrfToken, 'content-type': 'application/json' }, body: JSON.stringify({ label: 'mcp', permissions: ['content:read'] }) })).json() as { secret: string }
  const init = await (await http.request('http://cms.test/mcp', { method: 'POST', headers: { authorization: `Bearer ${tok.secret}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) })).json() as { result: { serverInfo: { version: string } } }
  assert.equal(init.result.serverInfo.version, VERSION)
})

test('the README release badge follows the release, and the README never names the version elsewhere', () => {
  const badge = '<img src="https://img.shields.io/badge/release-0.54.0-2B3FD8" alt="Release 0.54.0">'
  assert.equal(bumpReadmeText(`a\n  ${badge}\nb`, '0.80.0'), 'a\n  <img src="https://img.shields.io/badge/release-0.80.0-2B3FD8" alt="Release 0.80.0">\nb')
  assert.throws(() => bumpReadmeText('no badge', '1.0.0'), /no release badge/)
  const readme = readFileSync(join(root, 'README.md'), 'utf8')
  assert.match(readme, new RegExp(`badge/release-${VERSION.replace(/\./g, '\\.')}-`), 'the README badge names the current version')
  assert.doesNotMatch(readme.replace(/<img[^>]*badge\/release-[^>]*>/, ''), /current release is/i, 'no version in prose: it goes stale')
})

test('TES-753: a fragment names its modules with "Module:"; the tag leaves the summary and the body alone', () => {
  const frag = '## Notes\n\nModule: workspace, `ai`\n\nSummary:\n- Added: **Reminders.** One per note ([notes](#added)).\n\n### Added\n- Reminders.\n'
  const t = parseModuleTag(frag)
  assert.deepEqual([t.found, t.names, t.unknown], [true, ['workspace', 'ai'], []])
  assert.deepEqual(parseSummary(frag).entries, [{ kind: 'Added', text: '**Reminders.** One per note ([notes](#added)).' }])
  assert.deepEqual(parseFragment(frag, 'k.md'), { sections: { Added: ['- Reminders.'] }, warnings: [] }, 'no "text before the first ### section" warning')
  // After the summary, bold, plural: the same tag. A line under a ### section is body text, not a tag.
  assert.deepEqual(parseModuleTag('Summary:\n- x.\n\n**Modules:** forms\n\n### Fixed\n- x.\n').names, ['forms'])
  assert.equal(parseModuleTag('Summary:\n- x.\n\n### Fixed\n- x.\nModule: forms\n').found, false)
  assert.equal(parseModuleTag('Summary:\n- Module: forms got faster.\n\n### Fixed\n- x.\n').found, false, 'a bullet is not a tag')
  // Unknown and empty tags are problems; a fragment without one is fine.
  assert.deepEqual(moduleTagProblems([
    { name: 'a.md', text: 'Module: forms, seo\nSummary: x.\n\n### Fixed\n- x.\n' }, { name: 'n.md', text: 'Module: workspace.notes\nSummary: x.\n\n### Fixed\n- x.\n' }, { name: 'b.md', text: 'Module:\nSummary: x.\n\n### Fixed\n- x.\n' }, { name: 'c.md', text: 'Summary: x.\n\n### Fixed\n- x.\n' },
  ]), ['a.md: "seo" is not a module', 'n.md: "workspace.notes" is not a module', 'b.md: "Module:" names no module'])
  // The entries per module: the summary bullets, #anchors pointing into the release's notes.
  assert.deepEqual(moduleEntries([{ name: 'k.md', text: frag }, { name: 'c.md', text: 'Summary: x.\n\n### Fixed\n- x.\n' }], '1.2.0'), {
    workspace: [{ kind: 'Added', text: '**Reminders.** One per note ([notes](docs/releases/1.2.0.md#added)).' }],
    ai: [{ kind: 'Added', text: '**Reminders.** One per note ([notes](docs/releases/1.2.0.md#added)).' }],
  })
})

test('TES-753: every fragment in the repository names known modules, and no plugin fragment has a tag', () => {
  const fragments = fragmentFiles(join(root, 'changes')).map((f) => ({ name: `changes/${f}`, text: readFileSync(join(root, 'changes', f), 'utf8') }))
  assert.deepEqual(moduleTagProblems(fragments), [], `module names: ${MODULES.join(', ')}`)
  for (const name of readdirSync(join(root, 'plugins')).filter((d) => existsSync(join(root, 'plugins', d, 'changes')))) {
    for (const f of fragmentFiles(join(root, 'plugins', name, 'changes'))) assert.equal(parseModuleTag(readFileSync(join(root, 'plugins', name, 'changes', f), 'utf8')).found, false, `plugins/${name}/changes/${f}`)
  }
})

test('TES-753: release() writes the module and plugin indexes, keeps the module history and refuses an unknown module', () => {
  const site = join(tmp, 'modules')
  mkdirSync(join(site, 'changes'), { recursive: true })
  mkdirSync(join(site, 'docs/guides'), { recursive: true })
  writeFileSync(join(site, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-01-01\n- First.\n')
  writeFileSync(join(site, 'docs/guides/forms.md'), '# Forms\n\n## Intake\n')
  writeFileSync(join(site, 'changes/forms.md'), 'Module: forms\n\nSummary:\n- Added: **Intake limits** ([guide](docs/guides/forms.md#intake)).\n\n### Added\n- Limits.\n')
  writeFileSync(join(site, 'changes/other.md'), 'Summary:\n- Fixed: something else.\n\n### Fixed\n- x.\n')
  mkdirSync(join(site, 'plugins/seo/changes'), { recursive: true })
  writeFileSync(join(site, 'plugins/seo/manifest.json'), JSON.stringify({ name: 'seo', title: 'SEO', description: 'Search.', version: '1.0.0', builtin: true, about: { guide: 'guides/forms' } }, null, 2) + '\n')
  writeFileSync(join(site, 'plugins/seo/CHANGELOG.md'), '# Changelog: SEO\n\n## [Unreleased]\n\n## [1.0.0] - 2026-01-01\n### Added\n- First.\n')
  writeFileSync(join(site, 'plugins/seo/changes/x.md'), '### Fixed\n- A fix.\n')
  // A dry run plans the indexes and writes nothing.
  const dry = release(site, '1.1.0', { date: '2026-12-01', dryRun: true })
  assert.deepEqual(dry.indexes, ['docs/releases/modules.json', 'docs/releases/plugins.json'])
  assert.ok(!existsSync(join(site, 'docs/releases/modules.json')))
  const r = release(site, '1.1.0', { date: '2026-12-01' })
  assert.ok(r.commands[0].endsWith(' docs/releases/modules.json docs/releases/plugins.json'), r.commands[0])
  const modules = JSON.parse(readFileSync(join(site, 'docs/releases/modules.json'), 'utf8'))
  assert.deepEqual([modules.format, modules.kind, modules.version, modules.date], [1, 'modules', '1.1.0', '2026-12-01'])
  assert.deepEqual(modules.modules.map((m: { name: string }) => m.name), MODULES.filter((m) => !m.includes('.')))
  assert.deepEqual(modules.modules.find((m: { name: string }) => m.name === 'workspace').parts.map((p: { name: string; defaultOn: boolean }) => [p.name, p.defaultOn]), [['workspace.comments', false], ['workspace.discussions', true], ['workspace.notes', false]])
  const forms = modules.modules.find((m: { name: string }) => m.name === 'forms')
  assert.deepEqual(forms.changelog, [{ version: '1.1.0', date: '2026-12-01', notes: 'docs/releases/1.1.0.md', entries: [{ kind: 'Added', text: '**Intake limits** ([guide](docs/guides/forms.md#intake)).' }] }])
  assert.deepEqual(forms.docs, { page: 'guides/forms', path: 'docs/guides/forms.md', url: 'https://separe.dev/docs/guides/forms' })
  assert.ok(modules.modules.filter((m: { name: string }) => m.name !== 'forms').every((m: { changelog: unknown[] }) => m.changelog.length === 0))
  // The plugin index has the plugin's new version and changelog entry.
  const plugins = JSON.parse(readFileSync(join(site, 'docs/releases/plugins.json'), 'utf8'))
  assert.deepEqual(plugins.plugins.map((p: { name: string; version: string; origin: string }) => [p.name, p.version, p.origin]), [['seo', '1.0.1', 'builtin']])
  assert.deepEqual(plugins.plugins[0].changelog.map((e: { version: string }) => e.version), ['1.0.1', '1.0.0'])
  assert.equal(plugins.plugins[0].guide.path, 'docs/guides/forms.md')
  // The next release keeps the history: newest first.
  for (const f of ['forms.md', 'other.md']) rmSync(join(site, 'changes', f))
  rmSync(join(site, 'plugins/seo/changes/x.md'))
  writeFileSync(join(site, 'changes/again.md'), 'Modules: forms, workspace\nSummary:\n- Fixed: **Intake** answers faster.\n\n### Fixed\n- x.\n')
  release(site, '1.2.0', { date: '2026-12-08' })
  const next = JSON.parse(readFileSync(join(site, 'docs/releases/modules.json'), 'utf8'))
  const changelogOf = (n: string) => next.modules.find((m: { name: string }) => m.name === n).changelog.map((e: { version: string }) => e.version)
  assert.deepEqual([changelogOf('forms'), changelogOf('workspace')], [['1.2.0', '1.1.0'], ['1.2.0']])
  // An unknown module stops the release before anything is written, with the names to use.
  writeFileSync(join(site, 'changes/again.md'), 'Module: menus\nSummary:\n- Fixed: x.\n\n### Fixed\n- x.\n')
  const before = readFileSync(join(site, 'CHANGELOG.md'), 'utf8')
  assert.throws(() => release(site, '1.3.0', { date: '2026-12-09' }), /again\.md: "menus" is not a module\. "Module:" lists module names from MODULES in src\/modules\.ts without the parts of a module, separated by commas: ai, agents, .*A plugin is not a module/)
  assert.equal(readFileSync(join(site, 'CHANGELOG.md'), 'utf8'), before)
  // A plugin fragment has no Module: tag: the plugin's CHANGELOG.md is its changelog.
  writeFileSync(join(site, 'changes/again.md'), 'Summary:\n- Fixed: x.\n\n### Fixed\n- x.\n')
  writeFileSync(join(site, 'plugins/seo/changes/y.md'), 'Module: forms\n\n### Fixed\n- x.\n')
  assert.throws(() => release(site, '1.3.0', { date: '2026-12-09' }), /plugins\/seo\/changes\/y\.md: a plugin fragment has no "Module:" tag/)
})
