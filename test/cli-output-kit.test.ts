// TES-811: the CLI output kit (sdk/cli/layout.ts, sdk/cli/tty.ts) shared by `separe` and `separe-server`: word wrap
// with hanging indents, tables, plurals, the caret of a query error, the error layout, the glyphs, and the --json
// shapes of the commands that create or change something.
import '../src/cli/local-server.ts' // the engine in-process, as separe-server has it (typegen --schema)
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { wrap, reflow, hangingIndent, isCommandLine, labelRows, table, cutTo, plural, caretLines, outputWidth, PIPED_WIDTH } from '../sdk/cli/layout.ts'
import { CliError, GLYPHS, success, errorJson, printError, tint, banner, statusCell, formatHelp, setNameFilter, reflow as kitReflow } from '../sdk/cli/tty.ts'
import { parseArgs } from '../sdk/cli/args.ts'
import { securityHarness } from './security-helpers.ts'
import { inProcess, withEnv } from './cli-helpers.ts'
import { tokensCli } from '../src/cli/tokens.ts'
import { usersCli } from '../src/cli/users.ts'
import { typegenCli } from '../sdk/cli/typegen.ts'

const fits = (text: string, width: number) => text.split('\n').filter((l) => l.length > width)
const words = 'The quick brown fox jumps over the lazy dog and keeps running through the long grass of the meadow until evening comes'

test('wrap: on word boundaries at 40, 80 and 100 columns, with the first and the hanging indent; never inside a word', () => {
  for (const w of [40, 80, 100]) {
    const text = wrap(words, w, 2, 6)
    assert.deepEqual(fits(text, w), [], `fits ${w}`)
    assert.equal(text.replace(/\s+/g, ' ').trim(), words, 'every word, in order, none broken')
    const lines = text.split('\n')
    assert.ok(lines[0].startsWith('  The'))
    for (const l of lines.slice(1)) assert.match(l, /^ {6}\S/, 'continuation lines hang at 6')
  }
  // A word longer than the room keeps whole: moved left to end at the edge, or left on its line when it is wider.
  const url = 'https://cms.example.com/p/abc123/v1/data/query/production'
  assert.equal(wrap(`see ${url}`, 40, 0, 10), `see ${url}`, 'wider than the whole line: stays on its line')
  assert.deepEqual(wrap(`see ${url.slice(0, 38)}`, 40, 0, 10).split('\n'), ['see', `  ${url.slice(0, 38)}`])
  assert.equal(wrap('abcdefghijkl', 8, 2, 2), '  abcdefghijkl', 'a lone long word is never broken')
  // Colour codes take no columns.
  const red = '\x1b[31mred\x1b[39m'
  assert.equal(wrap(`${red} ${red} ${red}`, 9), `${red} ${red}\n${red}`)
})

test('outputWidth: the terminal at least 40 columns; 80 when piped or unknown', () => {
  assert.equal(PIPED_WIDTH, 80)
  assert.equal(outputWidth(120, true), 120)
  assert.equal(outputWidth(20, true), 40)
  assert.equal(outputWidth(120, false), 80)
  assert.equal(outputWidth(undefined, true), 80)
})

test('reflow: label rows, two columns, glyph lines and usage lines hang under their text; commands and JSON stay whole', () => {
  assert.deepEqual(hangingIndent('  hint: do this and that'), { at: 8, hang: 8 })
  assert.deepEqual(hangingIndent('  --json        print JSON'), { at: 16, hang: 16 })
  assert.deepEqual(hangingIndent('✓ Created the token'), { at: 2, hang: 2 })
  assert.deepEqual(hangingIndent('  separe seed [--json]'), { at: 2, hang: 6 })
  // A sentence with a colon is not a label (at most three words before it).
  assert.deepEqual(hangingIndent('      create the Demo site: schema and content'), { at: 6, hang: 6 })
  for (const w of [40, 80, 100]) {
    const hint = reflow(`  hint: ${words}`, w)
    assert.deepEqual(fits(hint, w), [])
    for (const l of hint.split('\n').slice(1)) assert.match(l, /^ {8}\S/)
    const row = reflow(`  Agent token:   ${words}`, w)
    for (const l of row.split('\n').slice(1)) assert.match(l, /^ {17}\S/)
    const glyph = reflow(`✖ ${words}`, w)
    for (const l of glyph.split('\n').slice(1)) assert.match(l, /^ {2}\S/)
  }
  // A help table's description written for a wide terminal (hand-wrapped) is joined and wrapped again at the width.
  const help = '  --refresh     bring the demo up to date with the seed. The documents of\n                the seed are reset; documents made by hand stay.\n  --json        print JSON'
  assert.equal(reflow(help, 60), [
    '  --refresh     bring the demo up to date with the seed. The',
    '                documents of the seed are reset; documents',
    '                made by hand stay.',
    '  --json        print JSON',
  ].join('\n'))
  // Commands to copy are never wrapped; a usage synopsis is.
  const cmd = '    claude mcp add --transport http separe http://localhost:4400/mcp --header "Authorization: Bearer tsk_x"'
  assert.equal(isCommandLine(cmd), true)
  assert.equal(reflow(cmd, 60), cmd)
  assert.equal(isCommandLine('                 separe-server tokens create --project abc --role developer'), true)
  assert.equal(isCommandLine('  separe demo [--photos] [--json]'), false)
  // JSON and lines that fit are left exactly as they are.
  const json = JSON.stringify({ message: words }, null, 2)
  assert.equal(reflow(json, 40), json)
  assert.equal(reflow('short\n\n  lines', 40), 'short\n\n  lines')
})

test('labelRows, table, cutTo, plural and caretLines', () => {
  assert.equal(labelRows([['Scope:', 'read'], ['Expires:', 'never']]), '  Scope:    read\n  Expires:  never')
  const rows = [['itk_1', 'active', 'Ops'], ['itk_22', 'revoked', 'A label that is far too long for the room left']]
  const t = table(rows, { header: ['ID', 'STATUS', 'LABEL'], width: 40, indent: 0 })
  assert.deepEqual(t.split('\n'), [
    'ID      STATUS   LABEL',
    'itk_1   active   Ops',
    'itk_22  revoked  A label that is far to…',
  ])
  assert.deepEqual(fits(t, 40), [], 'a row is cut at the edge, never wrapped')
  const styled = table([['a', 'on']], { header: ['X', 'STATE'], width: 40, style: (cell, col, row) => (row >= 0 && col === 1 ? `<${cell}>` : cell) })
  assert.match(styled, /<on>/)
  assert.equal(cutTo('abcdefghij', 6), 'abcde…')
  assert.equal(cutTo('abc', 6), 'abc')
  assert.equal(plural(1, 'project'), '1 project')
  assert.equal(plural(2, 'project'), '2 projects')
  assert.equal(plural(0, 'entry', 'entries'), '0 entries')
  assert.equal(plural(12345, 'document'), '12,345 documents')
  assert.deepEqual(caretLines('*[_type == ]{title}', 11), ['    *[_type == ]{title}', '               ^'])
  assert.deepEqual(caretLines('*[_type == "post"]\n| order(x', 27), ['    | order(x', '            ^'], 'the line that holds the position')
  const [line, caret] = caretLines(`*[${'a'.repeat(200)} == ]`, 150, { width: 40 })
  assert.ok(line.length <= 40 && line.includes('…'), line)
  assert.equal(line[caret.length - 1], 'a', 'the caret is under the position')
  assert.equal(caret.trim(), '^')
})

test('the glyphs and the success line are the same in both CLIs; colour only adds escape codes', () => {
  assert.deepEqual(GLYPHS, { ok: '✓', warn: '!', fail: '✖', skip: '–' })
  assert.equal(success('Created the token').replace(/\x1b\[[0-9;]*m/g, ''), '✓ Created the token')
  const text = '✓ Deployed\n  ! careful\n  ✖ broken\n  – skipped'
  assert.equal(tint(text, false), text, 'NO_COLOR: unchanged')
  assert.equal(tint(text, true).replace(/\x1b\[[0-9;]*m/g, ''), text)
  assert.equal((tint(text, true).match(/\x1b\[[0-9;]*m/g) ?? []).length, 8, 'each glyph opened and closed')
  // NO_COLOR: the banner is the one-line title, not solid blocks.
  assert.equal(banner('1.0.0', 'doctor', { isTTY: true, color: false }), '  Separe 1.0.0 · doctor')
  assert.equal(statusCell('revoked').replace(/\x1b\[[0-9;]*m/g, ''), 'revoked')
  // A help page: wrapped, the title kept, nothing past the width.
  const page = formatHelp(`Tokens\n\n  separe tokens create --project <id> [--label <text>] [--role <role>] [--datasets <names>] [--json]\n      create a token\n\n  --json    ${words}`, 60, false)
  assert.deepEqual(fits(page, 60), [])
  assert.match(page, /^Tokens\n\n {2}separe tokens create --project <id> \[--label <text>\]\n {6}\[--role <role>\] \[--datasets <names>\] \[--json\]\n {6}create a token\n/)
})

test('the name filter renames before the layout, so the longer name never pushes a line past the edge', () => {
  try {
    setNameFilter({ out: (s) => s.replace(/\bsepare (?=tokens)/g, 'separe-server ') })
    const text = kitReflow(`  hint: ${'word '.repeat(10)}separe tokens list --instance shows the ids`, 60)
    assert.deepEqual(fits(text, 60), [])
    assert.match(text, /separe-server tokens/)
  } finally { setNameFilter({ out: (s) => s }) }
})

test('printError: the sentence first, readable details, the next step, the code and status muted last; --json has fields', () => {
  const lines: string[] = []
  const e = new CliError('Query failed: expected an expression', { code: 'query_parse_error', status: 400, hint: 'GROQ-lite example: *[_type == "post"]{title}', details: { query: '*[_type == ]{title}', pos: 11, dataset: 'production', allowed: ['a', 'b'] } })
  printError(e, { print: (l) => lines.push(l), width: 80 })
  assert.deepEqual(lines, [
    '✖ Query failed: expected an expression',
    '    *[_type == ]{title}',
    '               ^',
    '  dataset: production',
    '  allowed: a, b',
    '  Next: GROQ-lite example: *[_type == "post"]{title}',
    '  query_parse_error · HTTP 400',
  ])
  // Long messages and hints wrap under themselves.
  lines.length = 0
  printError(new CliError(words, { hint: words }), { print: (l) => lines.push(l), width: 40 })
  const all = lines.join('\n')
  assert.deepEqual(fits(all, 40), [])
  assert.match(all, /^✖ The quick[^\n]*\n {2}\S/)
  assert.match(all, /\n {2}Next: The quick[^\n]*\n {8}\S/)
  // A plain Error: the message alone, no code line.
  lines.length = 0
  printError(new Error('boom'), { print: (l) => lines.push(l) })
  assert.deepEqual(lines, ['✖ boom'])
  // --json: no "400 code:" prefix; code, status, hint and details are fields.
  assert.deepEqual(errorJson(e), { error: { code: 'query_parse_error', message: 'Query failed: expected an expression', status: 400, hint: 'GROQ-lite example: *[_type == "post"]{title}', details: { query: '*[_type == ]{title}', pos: 11, dataset: 'production', allowed: ['a', 'b'] } } })
  assert.deepEqual(errorJson(new Error('boom')), { error: { code: 'error', message: 'boom' } })
})

test('--json on a command without JSON output is an error that says so, with a hint', () => {
  const e = (() => { try { parseArgs({ args: ['--json'], options: { help: { type: 'boolean' } } }); return null } catch (x) { return x as CliError } })()
  assert.ok(e instanceof CliError)
  assert.equal(e.code, 'unknown_flag')
  assert.match(e.message, /has no JSON output/)
  assert.match(e.hint!, /Leave out --json/)
})

// The --json shapes of the commands that create or change something. Scripts and agents read them: fields are only added.
const h = await securityHarness()
after(() => h.cleanup())
const cli = (fn: (argv: string[]) => Promise<number>, ...argv: string[]) => withEnv({ SEPARE_DATA_DIR: h.app.config.dataDir, NO_COLOR: '1' }, () => inProcess(() => fn(argv)))
const parsed = (r: { code: number; out: string; all: string }) => { assert.equal(r.code, 0, r.all); return JSON.parse(r.out) }

test('tokens create --json: the project, personal and instance shapes; tokens revoke --json; the text puts the secret last', async () => {
  const project = parsed(await cli(tokensCli, 'create', '--project', h.pid, '--label', 'Kit', '--role', 'editor', '--json'))
  assert.deepEqual(Object.keys(project), ['token', 'mcp'])
  assert.deepEqual(Object.keys(project.token), ['id', 'label', 'kind', 'project', 'secret', 'role', 'permissions', 'datasets', 'writeScope', 'expiresAt'])
  assert.deepEqual([project.token.kind, project.token.project, project.token.label, project.token.role, project.token.datasets], ['project', h.pid, 'Kit', 'editor', null])
  assert.match(project.token.secret, /^tsk_/)
  assert.deepEqual(Object.keys(project.mcp), ['url', 'claudeCode'])
  assert.ok(project.mcp.claudeCode.includes(project.token.secret))

  const personal = parsed(await cli(tokensCli, 'create', '--personal', '--email', 'owner@sec.test', '--label', 'Mine', '--json'))
  assert.deepEqual(Object.keys(personal.token), ['id', 'label', 'kind', 'secret', 'scope', 'organizations', 'datasets', 'projectDatasets', 'permissions', 'writeScope', 'expiresAt'])
  assert.equal(personal.token.kind, 'personal')

  const instance = parsed(await cli(tokensCli, 'create', '--instance', '--scope', 'read', '--label', 'Reader', '--json'))
  assert.equal(instance.token.kind, 'instance')
  assert.equal(instance.token.scope, 'read')
  assert.match(instance.token.secret, /^tsi_/)
  for (const k of ['id', 'label', 'prefix', 'expiresAt']) assert.ok(k in instance.token, k)
  assert.deepEqual(parsed(await cli(tokensCli, 'revoke', '--instance', instance.token.id, '--json')), { revoked: { id: instance.token.id, label: 'Reader' } })
  const listed = parsed(await cli(tokensCli, 'list', '--instance', '--json'))
  assert.equal(listed.tokens.find((t: { id: string }) => t.id === instance.token.id).status, 'revoked')

  // Text: one success line, the facts, the connect command, and the secret last, alone on its line.
  const text = await cli(tokensCli, 'create', '--project', h.pid, '--label', 'Shown')
  assert.equal(text.code, 0, text.all)
  const lines = text.out.trimEnd().split('\n')
  assert.match(lines[0], /^✓ Created the API token "Shown" in project \w+$/)
  assert.match(text.out, /The token, shown once \(copy it now; it is not shown again\):/)
  assert.match(lines.at(-1)!, /^ {2}tsk_\S+$/)
  // Errors: the JSON error object with --json; an unknown subcommand is one error, not the help.
  const bad = await cli(tokensCli, 'create', '--project', 'nope', '--json')
  assert.equal(bad.code, 1)
  assert.equal(JSON.parse(bad.err).error.code, 'bad_request')
  const unknown = await cli(tokensCli, 'frobnicate')
  assert.equal(unknown.code, 1)
  assert.match(unknown.err, /^✖ Unknown command: separe tokens frobnicate\n {2}Next: [\s\S]*\n {2}unknown_command\n?$/)
  assert.doesNotMatch(unknown.all, /--expires-days/, 'not the whole help')
})

test('tokens create with a write limit: project and personal tokens, refused where it cannot work', async () => {
  const create = (...argv: string[]) => cli(tokensCli, 'create', ...argv, '--json'), P = ['--project', h.pid], ME = ['--personal', '--email', 'owner@sec.test']
  const code = async (...argv: string[]) => { const r = await create(...argv); assert.equal(r.code, 1, r.all); return JSON.parse(r.err).error.code }
  const project = parsed(await create(...P, '--role', 'editor', '--write-locales', 'de,fr', '--write-fields', 'title', '--write-filter', 'team == "north"'))
  const limit = { filter: 'team == "north"', fields: ['title'], locales: ['de', 'fr'] }
  assert.deepEqual(project.token.writeScope, limit); assert.deepEqual(h.app.admin.tokens(h.pid).find((t) => t.id === project.token.id)!.writeScope, limit)
  const personal = parsed(await create(...ME, '--write-locales', 'de'))
  assert.deepEqual(personal.token.writeScope, { filter: null, fields: null, locales: ['de'] }); assert.ok(!personal.token.permissions.includes('admin'), 'no administration with a limit')
  const text = await cli(tokensCli, 'create', ...P, '--write-fields', 'title,nope'); assert.match(text.out, /May change: +the fields title, nope/); assert.match(text.err, /No document type has the field/)
  assert.equal(await code(...P, '--role', 'admin', '--write-fields', 'title'), 'write_scope_not_available'); assert.equal(await code(...ME, '--permissions', 'admin', '--write-fields', 'title'), 'write_scope_not_available')
  assert.equal(await code(...P, '--write-filter', 'owner.id == identity()'), 'invalid_write_filter'); assert.equal(await code(...P, '--write-filter', 'team =='), 'invalid_write_filter')
  assert.equal(await code(...P, '--write-fields', ''), 'bad_flag'); assert.equal(await code('--instance', '--scope', 'read', '--write-locales', 'de'), 'bad_flag')
})

test('users create --json: the user and the sign-in address', async () => {
  const r = parsed(await cli(usersCli, 'create', '--email', 'Kit@Example.com', '--password', 'long-enough-password', '--name', 'Kit', '--json'))
  assert.deepEqual(Object.keys(r), ['user', 'signInUrl'])
  assert.deepEqual(Object.keys(r.user), ['id', 'email', 'name', 'instanceAdmin'])
  assert.deepEqual([r.user.email, r.user.name, r.user.instanceAdmin], ['kit@example.com', 'Kit', false])
  assert.match(r.signInUrl, /\/admin\//)
  const again = await cli(usersCli, 'create', '--email', 'kit@example.com', '--password', 'long-enough-password', '--json')
  assert.equal(again.code, 1)
  assert.equal(JSON.parse(again.err).error.code, 'user_exists')
})

test('typegen --json: the file, the source, the query counts and the issues; the types without --out', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-kit-typegen-'))
  try {
    const schema = join(dir, 'schema.json')
    writeFileSync(schema, JSON.stringify({ types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] }))
    const r = parsed(await cli(typegenCli, '--schema', schema, '--json'))
    assert.deepEqual(Object.keys(r), ['file', 'source', 'queries', 'files', 'issues', 'typescript'])
    assert.deepEqual([r.file, r.source, r.queries, r.files, r.issues], [null, 'schema-file', 0, 0, []])
    assert.match(r.typescript, /post/i)
    const out = join(dir, 'types.ts')
    const written = parsed(await cli(typegenCli, '--schema', schema, '--out', out, '--json'))
    assert.deepEqual(Object.keys(written), ['file', 'source', 'queries', 'files', 'issues'])
    assert.equal(written.file, out)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
