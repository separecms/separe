// TES-746: hints, help texts and docs that send a person to a project settings screen ("Settings › Websites › Draft
// preview") name a section of the Studio's navigation (admin/src/lib/nav.ts), and a tab of it where the section has
// tabs. A renamed or moved screen fails here instead of in a first-time user's hands.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = join(import.meta.dirname, '..')

/** The project settings sections and their tabs, read from the Studio's navigation. */
function settingsNav(): Map<string, string[] | null> {
  const src = readFileSync(join(ROOT, 'admin/src/lib/nav.ts'), 'utf8')
  const block = src.slice(src.indexOf('export const SETTINGS_SECTIONS'), src.indexOf('export const SETTINGS_GROUPS'))
  const nav = new Map<string, string[] | null>()
  for (const m of block.matchAll(/\{ id: '[^']+', label: '([^']+)', icon:[^\n]*(?:\n\s+(?:\/\/[^\n]*\n\s+)*tabs: \[([^\]]*)\])?/g)) {
    nav.set(m[1], m[2] ? [...m[2].matchAll(/label: '([^']+)'/g)].map((t) => t[1]) : null)
  }
  return nav
}

const SKIP_DIRS = new Set(['node_modules', 'dist', 'releases', '.next', 'test', 'changes'])
function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || name.startsWith('.')) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) files(p, out)
    else if (/\.(ts|tsx|js|mjs|md|example)$/.test(name) && name !== 'CHANGELOG.md') out.push(p)
  }
  return out
}

// Screens of other products that a line names (Notion's export, Google Search Console, SendGrid, hosting platforms, a
// chat app's connectors), and the Settings of another Studio screen (a type in Schema, Server admin › Backups). The
// demo's product docs and support knowledge describe the settings of an invented invoicing app.
const OTHER = /Notion|Google|Search Console|SendGrid|Sender Authentication|API Keys|Event Webhook|Export all workspace|Users and permissions|Notifications|Connectors|Interoperability|Developer settings|Security ›|Schema|the type|Server admin|server backup|glossary|would like/i
const OTHER_FILES = /docs\/self-hosting\/(platforms\/|server-backups\.md)|CORE-NEEDS\.md|src\/cli\/seed\/use-cases\/(docs|agent-knowledge)\.ts/

test('every "Settings › …" pointer names a section of the Studio', () => {
  const nav = settingsNav()
  assert.ok(nav.get('Websites') === null && nav.get('API')?.includes('Tokens'), 'the navigation parses')
  const sections = [...nav.keys()].sort((a, b) => b.length - a.length)
  const bad: string[] = []
  for (const file of ['sdk', 'src', 'admin/src', 'plugins', 'docs', 'skills', 'examples/next-site'].flatMap((d) => files(join(ROOT, d)))) {
    if (OTHER_FILES.test(file)) continue
    const lines = readFileSync(file, 'utf8').split('\n')
    lines.forEach((line, i) => {
      for (const m of line.matchAll(/(?<![›→>] )(?<!\w )Settings (›|→) ([A-Z][^›→\n]*?)(?: (?:›|→) ([A-Z][\w&'/ -]*[\w)]))?(?=[).,:;'"`*\]]| \(| for| on| to| and| or| with| in| lists| has| shows| is| sets| turns| renders| restores|$)/g)) {
        if (OTHER.test(line) || /^\s*(\/\/|\*|\/\*)/.test(line)) continue // comments may keep history
        const section = sections.find((s) => m[2].startsWith(s))
        if (!section && !m[2].startsWith('Plugin settings')) bad.push(`${relative(ROOT, file)}:${i + 1}: ${m[0]}`)
      }
    })
  }
  assert.deepEqual(bad, [], `pointers to Studio screens that do not exist:\n${bad.join('\n')}`)
})
