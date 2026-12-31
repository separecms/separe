// TES-862: scripts/check-docs-manual.mjs, the shape of the user manual (docs/manual/) and its links to the technical docs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { MAX_WORDS, manualProblems } from '../scripts/check-docs-manual.mjs'
import { docsIndex } from '../src/server/routes/docs.ts'

const DOCS = resolve(import.meta.dirname, '../docs')
const technical = '# Releases\n\nAbout releases.\n\nIn the Studio: [Publish together](../manual/together.md).\n'
const page = (middle: string, last = 'For developers and admins: [Releases](../guides/releases.md).') => `---\nupdated: 2026-12-22\n---\n\n# Publish together\n\nEverything goes live at once.\n\n${middle}\n\n${last}\n`
const check = (md: string, back: string | null = technical) => manualProblems('manual/together.md', md, (p) => (p === 'guides/releases.md' ? back : null))

test('a page in the right shape passes', () => {
  assert.deepEqual(check(page('Only admins and owners can do this.\n\n1. Click **Publish now**.\n2. See [Schedule](schedule_a_post.md).')), [])
})

test('the last line, the technical page and its link back are required', () => {
  assert.match(check(page('Text.', 'The end.'))[0], /ends with the line/)
  assert.match(check(page('Text.', 'For developers and admins: [Schedule](schedule.md).'))[0], /at least one technical page/)
  assert.match(check(page('Text.'), null)[0], /does not exist/)
  assert.match(check(page('Text.'), '# Releases\n\nAbout releases, see [the manual](../manual/together.md).\n')[0], /does not link back: add "In the Studio: \[Publish together\]\(\.\.\/manual\/together\.md\)\."/)
})

test('code, API paths, tool names, error codes and long pages are refused', () => {
  for (const bad of ['Run `separe`.', '```\nx\n```', '    indented code', 'Open /v1/docs.', 'It calls publish_release.', 'It answers validation_failed.', 'Ask over MCP.']) {
    assert.equal(check(page(bad)).length >= 1, true, bad)
  }
  assert.deepEqual(check(page('Open **API**, then **MCP servers**.')), [], 'a label of the Studio in bold')
  assert.match(check(page('Click **publish_release**.'))[0], /technical word/)
  assert.match(check(page('word '.repeat(MAX_WORDS + 1)))[0], /at most 700/)
  assert.match(manualProblems('manual/together.md', page('Text.').replace('\nEverything goes live at once.\n', '\n- a list\n'), () => technical)[0], /starts with the title/)
})

test('roles are real roles', () => {
  assert.deepEqual(check(page('Everybody except viewers can do this.')), [])
  assert.deepEqual(check(page('Editors, developers, admins and owners can publish.')), [])
  assert.match(check(page('Only publishers can do this.'))[0], /"publishers", which does not exist/)
  assert.match(check(page('Editors, moderators and owners can do this.'))[0], /"moderators"/)
})

test('every page of the manual passes and is in the first section of the docs index, in a group', () => {
  const read = (p: string) => readFileSync(join(DOCS, p), 'utf8')
  const files = readdirSync(join(DOCS, 'manual')).filter((f) => f.endsWith('.md')).map((f) => `manual/${f}`)
  for (const f of files) assert.deepEqual(manualProblems(f, read(f), read), [], f)
  const [first] = docsIndex()
  assert.equal(first.id, 'using-the-studio') // the Help screen puts this section first (admin/src/screens/help/HelpPage.tsx)
  assert.deepEqual(first.pages.map((p) => p.path).sort(), files.sort())
  assert.ok(first.pages.every((p) => p.group && p.summary))
})
