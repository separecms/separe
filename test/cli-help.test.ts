// TES-814: one help page for every command of both CLIs, rendered by sdk/cli/help.ts from sdk/cli/help-pages.ts (the
// client CLI's commands) and src/cli/help-pages.ts (the server-only ones): the title, then Usage, Options, Examples and
// Advanced in that order, every body line two columns under its heading, and (TES-818) the one-line Target last.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { CLI_COMMANDS, clientCommands } from '../sdk/cli/commands.ts'
import { HELP_PAGES as CLIENT_PAGES } from '../sdk/cli/help-pages.ts'
import { SERVER_HELP_PAGES } from '../src/cli/help-pages.ts'
import { renderHelp, HELP_SECTIONS, type HelpPage } from '../sdk/cli/help.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ANSI = /\x1b\[[0-9;]*m/g
const SECTIONS: readonly string[] = HELP_SECTIONS

/** Every `--flag` a CLI module declares to parseArgs (as test/skills.test.ts reads them). */
const sources = [join(ROOT, 'src/cli.ts'), ...['src/cli', 'sdk/cli'].flatMap((d) => readdirSync(join(ROOT, d)).filter((f) => f.endsWith('.ts')).map((f) => join(ROOT, d, f)))].map((f) => readFileSync(f, 'utf8'))
const FLAGS = new Set(sources.flatMap((t) => [...t.matchAll(/'?([a-z][a-z0-9-]*)'?:\s*\{\s*type:\s*'(?:string|boolean)'/g)].map((m) => m[1])))

const HELP_PAGES: Record<string, HelpPage> = { ...CLIENT_PAGES, ...SERVER_HELP_PAGES }
const pages = Object.entries(HELP_PAGES)
const both = (p: HelpPage) => [renderHelp(p, { audience: 'server', width: 80 }), renderHelp(p, { audience: 'client', width: 80 })]

test('every command of both CLIs has a help page, and every page belongs to a command', () => {
  for (const c of CLI_COMMANDS) assert.ok(HELP_PAGES[c.name], `no help page for ${c.name}`)
  // The separe package carries the pages of the client CLI's commands only; the server-only ones stay in src/.
  for (const id of Object.keys(CLIENT_PAGES)) assert.ok(CLI_COMMANDS.find((c) => c.name === id.split(' ')[0])?.client, `${id}: a server-only command, its page belongs in src/cli/help-pages.ts`)
  for (const id of Object.keys(SERVER_HELP_PAGES)) assert.ok(!CLI_COMMANDS.find((c) => c.name === id.split(' ')[0])?.client, `${id}: in the client CLI, its page belongs in sdk/cli/help-pages.ts`)
  for (const id of Object.keys(HELP_PAGES)) assert.ok(CLI_COMMANDS.some((c) => c.name === id.split(' ')[0]), `${id}: no such command`)
  // The usage lines of a page are its own command's.
  for (const [id, p] of pages) {
    const name = id.split(' ')[0]
    for (const [synopsis] of [...p.usage, ...(p.client?.usage ?? [])]) assert.match(synopsis, new RegExp(`^separe ${name}( |$)`), `${id}: ${synopsis}`)
  }
})

test('one layout: the title, then the sections in their order, every body line two columns in', () => {
  for (const [id, p] of pages) {
    assert.ok(p.title.length <= 58 && !p.title.endsWith('.'), `${id}: a short title without a full stop`)
    for (const text of both(p)) {
      const lines = text.split('\n')
      assert.match(lines[0], /^\S/, `${id}: the title at column 0`)
      const target = lines.findIndex((l) => l.startsWith('Target: '))
      const headings = lines.filter((l) => /^\S/.test(l) && !l.startsWith('Target: ')).slice(1)
      assert.deepEqual(headings, SECTIONS.filter((s) => headings.includes(s)), `${id}: sections in the order ${SECTIONS.join(', ')}`)
      assert.ok(headings.includes('Usage'), `${id}: Usage is always there`)
      // TES-818: the target is one line (wrapped two columns in) after the last section, never a section of its own.
      assert.ok(target > 0 && lines.slice(target + 1).every((l) => !l || /^ {2}\S/.test(l)), `${id}: the Target line comes last`)
      for (const [i, l] of lines.entries()) {
        if (!l || i === 0 || i === target || SECTIONS.includes(l)) continue
        assert.match(l, /^ {2}\S| {4,}\S/, `${id}: "${l}" is indented under its heading`)
      }
      // One blank line before each heading and before the Target line, nowhere else.
      for (const [i, l] of lines.entries()) if (!l) assert.ok(SECTIONS.includes(lines[i + 1]) || i + 1 === target, `${id}: a blank line only before a heading`)
    }
  }
})

test('help pages fit the width they are laid out for (commands to copy aside), and are plain without colour', () => {
  for (const w of [60, 80, 110]) {
    for (const [id, p] of pages) {
      for (const audience of ['server', 'client'] as const) {
        const text = renderHelp(p, { audience, width: w })
        const examples = new Set((p.examples ?? []).map((e) => `  ${typeof e === 'string' ? e : e[0]}`))
        // A word longer than the line (a URL, an s3:// address) stays whole and may run past the edge.
        const over = text.split('\n').filter((l) => l.length > w && !examples.has(l) && !l.trim().split(/\s+/).some((word) => word.length > w / 2))
        assert.deepEqual(over, [], `${id} (${audience}) at ${w} columns`)
        assert.doesNotMatch(text, ANSI)
      }
    }
  }
  // With colour: the title and the headings in bold, the command of a usage line in the brand colour; nothing else changes.
  const coloured = renderHelp(HELP_PAGES.cors, { color: true, width: 80 })
  assert.equal(coloured.replace(ANSI, ''), renderHelp(HELP_PAGES.cors, { width: 80 }))
  assert.match(coloured, /^\x1b\[1mCORS origins/)
  assert.match(coloured, /\n\x1b\[1mUsage\x1b\[22m\n {2}\x1b\[[0-9;]+msepare cors list\x1b\[39m\n/)
})

test('every flag a help page names is a flag of a CLI command', () => {
  for (const [id, p] of pages) {
    for (const text of both(p)) {
      for (const m of text.matchAll(/(?<![\w-])--([a-z][a-z0-9-]*)/g)) assert.ok(FLAGS.has(m[1]) || m[1] === 'help', `${id}: --${m[1]} is no flag of any command`)
    }
  }
})

test('the client CLI leaves out what only the server CLI runs', () => {
  const server = renderHelp(HELP_PAGES.documents, { audience: 'server', width: 80 })
  const client = renderHelp(HELP_PAGES.documents, { audience: 'client', width: 80 })
  assert.match(server, /separe documents validate/)
  assert.doesNotMatch(client, /separe documents validate|this machine's data directory/)
  assert.match(renderHelp(HELP_PAGES.doctor, { audience: 'client', width: 80 }), /separe doctor --url <server>/)
  // Runtime values fill their placeholders; the name filter runs before the layout.
  const filled = renderHelp(HELP_PAGES['demo website'], { vars: { dir: 'separe-demo-website', origin: 'http://localhost:3000', repository: 'separecms/separe' }, width: 80, rename: (s) => s.replace(/\bsepare (?=demo)/g, 'separe-server ') })
  assert.match(filled, /\(separe-demo-website\)/)
  assert.match(filled, /^ {2}separe-server demo website/m)
  assert.doesNotMatch(filled, /%[a-z]+%/)
  // TES-818: maintainer flags are in Advanced, after the examples.
  assert.match(filled, /\nExamples\n[\s\S]*\nAdvanced\n {2}--ref <tag>/)
})

test('both CLIs print the pages: separe-server <command> --help and separe <command> --help', () => {
  const env = { ...process.env, SEPARE_URL: '', SEPARE_PROJECT_ID: '', SEPARE_TOKEN: '', SEPARE_ENV_FILE: 'none', NO_COLOR: '1', SEPARE_CLIENT_ONLY: '1' }
  const run = (file: string, args: string[]) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, file), ...args], { env, encoding: 'utf8' })
  const server = run('src/cli.ts', ['tokens', '--help'])
  assert.equal(server.status, 0, server.stderr)
  assert.match(server.stdout, /^API tokens\n[\s\S]*\nUsage\n {2}separe tokens create --project <id>[\s\S]*\nOptions\n[\s\S]*\nExamples\n[\s\S]*\nTarget: this machine's server/)
  const client = run('sdk/cli/client.ts', ['documents', '--help'])
  assert.equal(client.status, 0, client.stderr)
  assert.match(client.stdout, /^Documents: [\s\S]*\nUsage\n {2}separe documents query/)
  assert.doesNotMatch(client.stdout, /documents validate/, 'the client CLI does not run validate')
  for (const c of clientCommands()) assert.ok(CLIENT_PAGES[c.name], c.name)
})
