// TES-270: the agent skills in skills/ stay true to the product. This test fails when a skill
//  - has missing or invalid frontmatter (Agent Skills format),
//  - names an MCP tool that is not in the registry,
//  - runs a `separe` CLI command, subcommand or flag that does not exist,
//  - links to a docs page or heading that does not exist.
// It also covers the distribution paths (MCP resources, HTTP, llms.txt, `separe skills install`) and checks that
// examples/next-site/separe.schema.ts still matches the demo schema of `separe seed`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname, posix } from 'node:path'
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { createHttpApp } from '../src/server/http.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { catalogFor, handleMcp } from '../src/mcp/server.ts'
import { CLI_COMMANDS, clientCommands } from '../sdk/cli/commands.ts'
import { MODULES } from '../src/modules.ts'
import { loadSkills, parseSkill, installSkills, renderSkillFile, minVersionOf, stampedRange, audienceOf, SKILLS_DIR } from '../src/skills/index.ts'
import { VERSION } from '../src/version.ts'
import { headingsOf } from '../src/server/routes/docs.ts'
import { docFrontMatter } from '../src/lib/markdown.ts'
import { agentsCli } from '../sdk/cli/agents.ts'
import { apiRecipes, recipePath } from './api-recipes.ts'
import { needsConfirm, parseCall } from '../src/mcp/api.ts'
import { routeFor } from '../src/mcp/dispatch.ts'
import { routeBoundary } from '../src/auth/agent-boundaries.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const ROOT = resolve(import.meta.dirname, '..')
const EXPECTED = ['separe-admin', 'separe-automations', 'separe-best-practices', 'separe-content-modeling', 'separe-content-ops', 'separe-craft', 'separe-i18n', 'separe-media', 'separe-migration']
/** The audience split (docs/getting-started/ecosystem.md): client skills work in a repository without MCP. */
const CLIENT = ['separe-best-practices', 'separe-content-modeling', 'separe-migration']
const SERVER = EXPECTED.filter((n) => !CLIENT.includes(n))
const ECOSYSTEM_LINE = /^> \*\*Audience:\*\* (client|server) skill[^\n]*\[Ecosystem\]\((?:\.\.\/)+docs\/getting-started\/ecosystem\.md\)/m

const dir = mkdtempSync(join(tmpdir(), 'separe-skills-'))
const { app, seeded } = await seededDemo({ dataDir: dir })
// run_agent_action only exists with an LLM: a provider that is never called.
;(await import('../src/agent/index.ts')).agents(app).setProvider({ name: 'fake', model: 'fake-1', complete: async () => { throw new Error('not called') } } as never)
const pid = seeded.project.id
const http = createHttpApp(app)
test.after(() => rmSync(dir, { recursive: true, force: true }))

const skills = loadSkills()
const admin = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
const ownerAccess = resolveAccess({ kind: 'user', user: admin }, pid, () => undefined)
const TOOLS = new Set(catalogFor(app, app.project(pid), ownerAccess).map((t) => t.name))

// ------------------------------------------------------------------------------------------------ source facts

const srcFiles = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? srcFiles(join(d, e.name)) : e.name.endsWith('.ts') ? [join(d, e.name)] : [])
const SRC = [...srcFiles(join(ROOT, 'src')), ...srcFiles(join(ROOT, 'sdk/cli'))].map((f) => ({ f, text: readFileSync(f, 'utf8') }))
/** snake_case string literals the server uses (error and validation codes, statuses), minus tool names. */
const toolDefs = new Set(SRC.flatMap(({ text }) => [...text.matchAll(/\bname:\s*'([a-z][a-z0-9_]*)'/g)].map((m) => m[1])))
const CODES = new Set(SRC.flatMap(({ text }) => [...text.matchAll(/'([a-z][a-z0-9]*(?:_[a-z0-9]+)+)'/g)].map((m) => m[1])).filter((c) => !toolDefs.has(c)))
for (const m of MODULES) CODES.add(m) // a module's definition has a `name` like a tool's (mcp_servers)
/** Every `--flag` any CLI module declares to parseArgs. */
const cliSources = [join(ROOT, 'src/cli.ts'), ...['src/cli', 'sdk/cli'].flatMap((d) => readdirSync(join(ROOT, d)).filter((f) => f.endsWith('.ts')).map((f) => join(ROOT, d, f)))].map((f) => readFileSync(f, 'utf8'))
const FLAGS = new Set(cliSources.flatMap((t) => [...t.matchAll(/'?([a-z][a-z-]*)'?:\s*\{\s*type:\s*'(?:string|boolean)'/g)].map((m) => m[1])))
/** The flags of the host command's `upgrade` (scripts/install.sh, host_command_script), read from its `case` patterns. */
const HOST_UPGRADE_FLAGS = new Set(((/^upgrade\(\) \{\n[\s\S]*?^\}$/m.exec(readFileSync(join(ROOT, 'scripts/install.sh'), 'utf8'))?.[0] ?? '').match(/^\s+-[^\s()]*(?: \| -[^\s()]*)*\)/gm) ?? [])
  .flatMap((pattern) => [...pattern.matchAll(/--([a-z][a-z-]*)/g)].map((m) => m[1])))

/** Inline code spans and fenced code lines of a Markdown body. */
function codeOf(md: string): { inline: string[]; lines: string[] } {
  const lines: string[] = []
  const prose: string[] = []
  let fence = false
  for (const l of md.split('\n')) {
    if (/^\s*(```|~~~)/.test(l)) { fence = !fence; continue }
    ;(fence ? lines : prose).push(l)
  }
  const inline = [...prose.join('\n').matchAll(/`([^`\n]+)`/g)].map((m) => m[1])
  return { inline, lines: [...lines, ...inline] }
}

/** Every Markdown file of a skill (SKILL.md body and references/), as { file, text } with the frontmatter removed. */
const mdFiles = (s: { name: string; files: string[]; body: string }) => s.files.filter((f) => f.endsWith('.md'))
  .map((file) => ({ file, text: file === 'SKILL.md' ? s.body : readFileSync(join(SKILLS_DIR, s.name, file), 'utf8') }))

// ------------------------------------------------------------------------------------------------ the skill set

test('skills: the planned set exists, each with valid Agent Skills frontmatter', () => {
  assert.deepEqual(skills.map((s) => s.name), EXPECTED)
  for (const s of skills) {
    assert.equal(s.frontmatter.name, s.name)
    assert.ok(s.description.length >= 120, `${s.name}: description should say what it does and when to use it`)
    assert.match(s.description, /\bUse when\b/, `${s.name}: description needs trigger phrases ("Use when …")`)
    assert.ok(s.body.split('\n').length < 500, `${s.name}: keep SKILL.md under 500 lines; move detail into references/`)
    assert.match(s.body, /^# /m, `${s.name}: body needs a title`)
  }
})

test('skills: frontmatter parser rejects what agents cannot load', () => {
  const ok = '---\nname: a-skill\ndescription: Does a thing. Use when x.\nmetadata:\n  version: "1"\n---\n# A\n'
  assert.equal(parseSkill(ok).frontmatter.metadata?.version, '1')
  const bad: [string, RegExp][] = [
    ['# no frontmatter', /missing YAML frontmatter/],
    ['---\nname: A_Skill\ndescription: x\n---\n', /name must be/],
    ['---\nname: a\n---\n', /description is required/],
    ['---\nname: a\ndescription: x\ncolour: red\n---\n', /unknown key "colour"/],
    ['---\nname: a\ndescription: >\n  folded\n---\n', /single-line/],
    [`---\nname: a\ndescription: ${'x'.repeat(1025)}\n---\n`, /max 1024/],
  ]
  for (const [md, re] of bad) assert.throws(() => parseSkill(md), re, md.slice(0, 40))
  // audience lives in metadata (the spec allows no other top-level keys); client skills need a version range
  const fm = (meta: string) => parseSkill(`---\nname: a\ndescription: x\nmetadata:\n${meta}---\n# A\n`).frontmatter
  assert.equal(audienceOf(fm('  audience: server\n'), true), 'server')
  assert.equal(audienceOf(fm('  audience: client\n  separe-version: ">=0.20.0"\n'), true), 'client')
  assert.equal(audienceOf(fm('  plugin: seo\n')), 'server', 'plugin skills default to server')
  assert.throws(() => audienceOf(fm('  plugin: seo\n'), true), /metadata.audience must be client or server/)
  assert.throws(() => audienceOf(fm('  audience: browser\n'), true), /metadata.audience/)
  assert.throws(() => audienceOf(fm('  audience: client\n'), true), /separe-version/)
  assert.throws(() => audienceOf(fm('  audience: client\n  separe-version: "0.20"\n'), true), /separe-version/)
  assert.equal(stampedRange('0.20.0', '0.20.3'), '>=0.20.0 <0.21.0')
  assert.equal(stampedRange('0.19.0', '0.21.0'), '>=0.19.0 <0.22.0')
  assert.equal(stampedRange('1.2.0', '1.4.1'), '>=1.2.0 <2.0.0')
})

test('skills: the audience split, a version range on client skills, and the ecosystem link in every skill', () => {
  assert.deepEqual(skills.filter((s) => s.audience === 'client').map((s) => s.name), CLIENT)
  assert.deepEqual(skills.filter((s) => s.audience === 'server').map((s) => s.name), SERVER)
  for (const s of skills) {
    const m = ECOSYSTEM_LINE.exec(s.body)
    assert.ok(m, `${s.name}: needs the "> **Audience:** … [Ecosystem](…/docs/getting-started/ecosystem.md)" line under the title`)
    assert.equal(m![1], s.audience, `${s.name}: the audience line says ${m![1]}, metadata says ${s.audience}`)
    if (s.audience !== 'client') continue
    const min = minVersionOf(s.frontmatter)!
    const [a, b] = [min, VERSION].map((v) => v.split('.').map(Number))
    const cmp = a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
    assert.ok(cmp <= 0, `${s.name}: separe-version ${min} is newer than this package (${VERSION})`)
    assert.ok(s.body.includes(`\`separe >=${min}\``), `${s.name}: the audience line states the targeted version as \`separe >=${min}\``)
    assert.ok(s.frontmatter.compatibility && /separe/.test(s.frontmatter.compatibility), `${s.name}: compatibility names the separe package`)
    assert.match(s.body, /npm install separe|`separe` package|the separe package/, `${s.name}: says how to get the package`)
  }
})

test('skills: the structure (TES-344): Global Rules, a version requirement, a trigger-rich description, an index of references/', () => {
  const problems: string[] = []
  for (const s of skills) {
    if (!/^## Global Rules$/m.test(s.body)) problems.push(`${s.name}: needs a "## Global Rules" section (the hard rules an agent must not break)`)
    if (!minVersionOf(s.frontmatter)) problems.push(`${s.name}: needs metadata.separe-version (the lowest Separe version it is written for, like ">=0.22.0")`)
    if (s.description.length > 1024) problems.push(`${s.name}: description is longer than 1024 characters`)
    const refs = s.files.filter((f) => f.startsWith('references/'))
    for (const f of s.files) if (f !== 'SKILL.md' && !/^references\/[a-z0-9]+(-[a-z0-9]+)*\.md$/.test(f)) problems.push(`${s.name}: ${f} is not allowed (only SKILL.md and references/<kebab-case>.md)`)
    // Progressive disclosure: SKILL.md stays an index; every reference is listed in it, and every listed one exists.
    const linked = new Set([...s.body.matchAll(/\]\((references\/[^)#\s]+)/g)].map((m) => m[1]))
    for (const r of refs) if (!linked.has(r)) problems.push(`${s.name}: ${r} is an orphan (link it from the Quick Reference in SKILL.md)`)
    for (const l of linked) if (!refs.includes(l)) problems.push(`${s.name}: SKILL.md links ${l}, which does not exist`)
    if (refs.length && !/^## Quick Reference$/m.test(s.body)) problems.push(`${s.name}: a skill with references/ needs a "## Quick Reference" index`)
    if (refs.length && s.body.split(/\s+/).length > 1500) problems.push(`${s.name}: SKILL.md has ${s.body.split(/\s+/).length} words; keep the index short and move detail into references/`)
    for (const r of refs) {
      const text = readFileSync(join(SKILLS_DIR, s.name, r), 'utf8')
      if (!/^# \S/.test(text)) problems.push(`${s.name}/${r}: must start with a "# " title`)
      if (/^---\n/.test(text)) problems.push(`${s.name}/${r}: references have no frontmatter`)
      if (text.split('\n').length > 500) problems.push(`${s.name}/${r}: over 500 lines; split it`)
    }
  }
  assert.deepEqual(problems, [])
})

test('skills: client skills need no MCP (no tools, toolsets, call_api or MCP-only links)', () => {
  const problems: string[] = []
  for (const s of skills.filter((x) => x.audience === 'client')) {
    for (const { file, text } of mdFiles(s)) {
      for (const code of codeOf(text).inline) {
        const id = code.trim()
        if (TOOLS.has(id) && /_/.test(id)) problems.push(`${s.name}/${file}: names the MCP tool \`${id}\``)
      }
      if (/toolsets?=|\/mcp\?|separe:\/\//.test(text)) problems.push(`${s.name}/${file}: uses an MCP URL, toolset or resource`)
    }
  }
  assert.deepEqual(problems, [])
})

test('skills: every MCP tool a skill names is in the registry', () => {
  assert.ok(TOOLS.has('query') && TOOLS.has('upsert_type') && TOOLS.has('run_agent_action') && TOOLS.has('create_project'), 'catalog incomplete')
  const problems: string[] = []
  for (const s of skills) {
    let tools = 0
    for (const { file, text } of mdFiles(s)) {
      for (const code of codeOf(text).inline) {
        const id = code.trim()
        if (TOOLS.has(id)) { tools++; continue }
        if (!/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(id)) continue // not shaped like a tool name
        if (!CODES.has(id)) problems.push(`${s.name}/${file}: \`${id}\` is not an MCP tool in the registry (nor a code the server uses)`)
      }
    }
    if (!tools && s.audience === 'server') problems.push(`${s.name}: names no MCP tool`)
  }
  assert.deepEqual(problems, [])
})

test('skills: every separe CLI command, subcommand and flag exists', () => {
  const problems: string[] = []
  const byName = new Map(CLI_COMMANDS.map((c) => [c.name, c]))
  for (const s of skills) {
    for (const raw of mdFiles(s).flatMap(({ text }) => codeOf(text).lines)) {
      const line = raw.replace(/separe(-server)? -- /g, 'separe$1 ').replace(/#.*$/, '')
      // `separe <cmd>` and `separe-server <cmd>`: both CLIs dispatch the commands of CLI_COMMANDS.
      for (const m of line.matchAll(/(?:^|[\s`(])separe(?:-server)? ([a-z][a-z-]*)(?=\s|$|`)((?:\s+[^\s|;&]+)*)/g)) {
        const cmd = byName.get(m[1])
        if (!cmd) { problems.push(`${s.name}: unknown command "${m[0].trim().split(/\s+/).slice(0, 2).join(' ').replace(/^[`(]/, '')}"`); continue }
        const args = m[2].trim().split(/\s+/).filter(Boolean)
        const sub = args[0]
        if (cmd.subcommands && sub && /^[a-z]/.test(sub) && !cmd.subcommands.includes(sub)) problems.push(`${s.name}: unknown subcommand "separe ${m[1]} ${sub}"`)
        // TES-775: `sudo separe-server upgrade` on a Docker server is the install script's host command, with its own flags.
        const host = m[1] === 'upgrade' && /(?:^|[\s`(])sudo separe-server upgrade\b/.test(line)
        for (const a of args) {
          const f = /^--([a-z][a-z-]*)/.exec(a)
          if (f && !FLAGS.has(f[1]) && !(host && HOST_UPGRADE_FLAGS.has(f[1]))) problems.push(`${s.name}: unknown flag --${f[1]} in "${raw.trim()}"`)
        }
      }
    }
  }
  assert.deepEqual(problems, [])
})

test('skills: the CLI command list matches what the CLI dispatches', () => {
  const cli = readFileSync(join(ROOT, 'src/cli.ts'), 'utf8')
  for (const c of CLI_COMMANDS) {
    assert.ok(cli.includes(`case '${c.name}'`), `sdk/cli/commands.ts lists "${c.name}" but src/cli.ts does not dispatch it`)
    for (const sub of c.subcommands ?? []) assert.ok(cliSources.some((t) => t.includes(`'${sub}'`)), `"separe ${c.name} ${sub}" is listed but no CLI module handles '${sub}'`)
  }
  for (const m of cli.matchAll(/case '([a-z-]+)':/g)) if (m[1] !== 'help') assert.ok(CLI_COMMANDS.some((c) => c.name === m[1]), `src/cli.ts dispatches "${m[1]}" but sdk/cli/commands.ts does not list it`)
  // AA: the client CLI of the separe package dispatches every command it lists, with subcommands the server has.
  const client = readFileSync(join(ROOT, 'sdk/cli/client.ts'), 'utf8')
  for (const c of clientCommands()) {
    assert.ok(client.includes(`case '${c.name}'`), `"${c.name}" is a client command but sdk/cli/client.ts does not dispatch it`)
    const server = CLI_COMMANDS.find((x) => x.name === c.name)!
    for (const sub of c.subcommands ?? []) assert.ok(server.subcommands?.includes(sub), `client subcommand "${c.name} ${sub}" is not a subcommand of the server CLI`)
  }
  // TES-721: the CLI reference is an index (docs/reference/cli.md) and its pages (docs/reference/cli/*.md).
  const cliDir = join(ROOT, 'docs/reference/cli')
  const reference = [join(ROOT, 'docs/reference/cli.md'), ...readdirSync(cliDir).filter((f) => f.endsWith('.md')).map((f) => join(cliDir, f))].map((f) => readFileSync(f, 'utf8')).join('\n')
  for (const c of CLI_COMMANDS) assert.ok(reference.includes(`separe ${c.name}`) || reference.includes(`\`${c.name}\``), `docs/reference/cli.md and its pages do not mention "${c.name}"`)
})

test('skills: every relative link resolves to an existing file and heading', () => {
  const problems: string[] = []
  for (const s of skills) {
    for (const file of s.files.filter((f) => f.endsWith('.md'))) {
      const md = readFileSync(join(SKILLS_DIR, s.name, file), 'utf8').replace(/^(```|~~~)[\s\S]*?^\1/gm, '')
      for (const m of md.matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = m[1]
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue
        const [path, anchor] = target.split('#')
        const abs = path ? resolve(SKILLS_DIR, s.name, dirname(file), path) : join(SKILLS_DIR, s.name, file)
        if (!existsSync(abs)) { problems.push(`${s.name}/${file}: ${target} does not exist`); continue }
        if (path && !abs.startsWith(join(ROOT, 'docs') + '/') && !abs.startsWith(SKILLS_DIR + '/')) problems.push(`${s.name}/${file}: ${target} points outside docs/ and skills/ (agents cannot read it)`)
        if (anchor && abs.endsWith('.md') && !headingsOf(readFileSync(abs, 'utf8')).some((h) => h.anchor === anchor)) problems.push(`${s.name}/${file}: no heading #${anchor} in ${path || file}`)
      }
    }
  }
  assert.deepEqual(problems, [])
})

// ------------------------------------------------------------------------------------------------ distribution

test('distribution: served copies rewrite docs links to separe://docs and add the footer', () => {
  for (const s of skills) {
    const text = renderSkillFile(s.name)
    assert.ok(!text.includes('](../'), `${s.name}: a relative link survived rendering`)
    assert.ok(text.startsWith(`---\nname: ${s.name}\n`))
    assert.match(text, /separe:\/\/docs\//)
    assert.match(text, /_Separe \d+\.\d+\.\d+ skill\./)
  }
})

test('distribution: repository copies of client skills link to the docs of this version and carry the stamped range', () => {
  for (const s of skills.filter((x) => x.audience === 'client')) {
    const text = renderSkillFile(s.name, 'SKILL.md', SKILLS_DIR, { links: 'github' })
    const range = stampedRange(minVersionOf(s.frontmatter)!)
    assert.ok(!text.includes('](../') && !text.includes('separe://'), `${s.name}: only GitHub links`)
    assert.match(text, new RegExp(`\\]\\(https://github\\.com/separecms/separe/blob/v${VERSION.replace(/\./g, '\\.')}/docs/getting-started/ecosystem\\.md\\)`))
    assert.ok(text.includes(`  separe-version: "${range}"\n`), `${s.name}: frontmatter range`)
    assert.ok(text.includes(`\`separe ${range}\``), `${s.name}: body range`)
    assert.equal(parseSkill(text).frontmatter.metadata?.['separe-version'], range)
    assert.match(text, /mirrored to \[separecms\/separe-skills\]/)
  }
})

const rpc = async (method: string, params?: unknown) => {
  const r = await handleMcp(app, ownerAccess, { jsonrpc: '2.0', id: 1, method, params })
  return (r.json as any)
}

test('distribution: MCP resources list and read every skill and the docs pages they link to', async () => {
  const list = (await rpc('resources/list')).result.resources as { uri: string; mimeType: string; description?: string }[]
  for (const name of EXPECTED) {
    const r = list.find((x) => x.uri === `separe://skill/${name}`)
    assert.ok(r && r.mimeType === 'text/markdown' && r.description, name)
  }
  const templates = (await rpc('resources/templates/list')).result.resourceTemplates.map((t: { uriTemplate: string }) => t.uriTemplate)
  assert.ok(templates.includes('separe://skill/{name}') && templates.includes('separe://docs/{path}'))
  const read = await rpc('resources/read', { uri: 'separe://skill/separe-content-ops' })
  assert.match(read.result.contents[0].text, /^---\nname: separe-content-ops/)
  // Every separe://docs link in every served skill is readable over MCP.
  const links = new Set(EXPECTED.flatMap((n) => [...renderSkillFile(n).matchAll(/\]\((separe:\/\/docs\/[^)#]+)/g)].map((m) => m[1])))
  assert.ok(links.size >= 10)
  for (const uri of links) {
    const r = await rpc('resources/read', { uri })
    // The file as written: front matter with the page's date, then the Markdown.
    const page = docFrontMatter(r.result?.contents?.[0]?.text ?? '')
    assert.ok(page.body.startsWith('#') && /^\d{4}-\d{2}-\d{2}$/.test(page.updated ?? ''), `${uri}: ${JSON.stringify(r.error ?? r).slice(0, 200)}`)
  }
  assert.equal((await rpc('resources/read', { uri: 'separe://skill/nope' })).error.code, -32002)
  for (const uri of ['separe://docs/../package.json', 'separe://docs/../src/cli.ts', 'separe://docs/missing.md']) assert.equal((await rpc('resources/read', { uri })).error.code, -32002, uri)
})

test('distribution (TES-344): references/ are MCP resources and HTTP files, linked as separe://skill/… in served copies', async () => {
  const list = (await rpc('resources/list')).result.resources as { uri: string }[]
  const refs = skills.flatMap((s) => s.files.filter((f) => f.startsWith('references/')).map((f) => `separe://skill/${s.name}/${f}`))
  assert.ok(refs.includes('separe://skill/separe-admin/references/project-settings.md'))
  assert.ok(refs.includes('separe://skill/separe-best-practices/references/nextjs.md'))
  for (const uri of refs) assert.ok(list.some((r) => r.uri === uri), `${uri} is listed`)
  const read = await rpc('resources/read', { uri: 'separe://skill/separe-admin/references/project-settings.md' })
  assert.match(read.result.contents[0].text, /^# /)
  const index = renderSkillFile('separe-admin', 'SKILL.md', SKILLS_DIR, { served: true })
  assert.match(index, /\]\(separe:\/\/skill\/separe-admin\/references\/project-settings\.md\)/)
  assert.ok(!/\]\(references\//.test(index), 'no relative skill links in a served copy')
  assert.match(renderSkillFile('separe-admin'), /\]\(references\/project-settings\.md\)/, 'installed copies keep relative links (the files sit next to each other)')
  const http1 = await http.request('http://cms.test/v1/skills/separe-best-practices/files/references/nextjs.md')
  assert.equal(http1.status, 200)
  assert.match(await http1.text(), /^# /)
  // Installs copy every reference.
  const target = join(dir, 'refs-install')
  installSkills(target, { names: ['separe-best-practices'] })
  for (const f of skills.find((s) => s.name === 'separe-best-practices')!.files) assert.ok(existsSync(join(target, 'separe-best-practices', f)), f)
})

test('distribution: write-only tokens read no skills over MCP', async () => {
  const tok = app.admin.createToken({ projectId: pid, label: 'w', permissions: ['content:create'], types: { read: ['*'], write: ['lead'] }, createdBy: admin.id })
  const access = resolveAccess({ kind: 'token', token: tok.token }, pid, () => undefined)
  const r = await handleMcp(app, access, { jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'separe://skill/separe-media' } })
  assert.equal((r.json as any).error.code, -32003)
})

test('distribution: GET /v1/skills is public and serves Markdown', async () => {
  const res = await http.request('http://cms.test/v1/skills')
  assert.equal(res.status, 200)
  const body = await res.json() as { version: string; skills: { name: string; url: string; uri: string }[] }
  // The seed loads the built-in plugins (TES-354: the demo's site settings use the SEO plugin's seoSite type), so their
  // skills follow the core ones. TES-555: and Blocks kit, the example plugin of the demo config, which the seed uses.
  assert.deepEqual(body.skills.map((s) => s.name), [...EXPECTED, 'seo', 'menus', 'blocks-kit'])
  assert.equal(body.skills[0].url, `http://cms.test/v1/skills/${EXPECTED[0]}`)
  const one = await http.request('http://cms.test/v1/skills/separe-best-practices')
  assert.equal(one.status, 200)
  assert.match(one.headers.get('content-type')!, /^text\/markdown/)
  const oneText = await one.text()
  assert.match(oneText, /^---\nname: separe-best-practices/)
  // TES-903: docs links point at the server's public pages, which any agent can open.
  assert.match(oneText, /\]\(http:\/\/cms\.test\/llms\/[^)]+\.md/)
  assert.ok(!oneText.includes('](separe://docs/'), 'no separe://docs links over HTTP')
  const page = oneText.match(/\]\((http:\/\/cms\.test\/llms\/[^)#]+)/)![1]
  assert.equal((await http.request(page)).status, 200, page)
  const missing = await http.request('http://cms.test/v1/skills/nope')
  assert.equal(missing.status, 404)
  assert.equal(((await missing.json()) as any).error.code, 'skill_not_found')
  const traversal = await http.request('http://cms.test/v1/skills/separe-best-practices/files/..%2F..%2Fpackage.json')
  assert.equal(traversal.status, 404)
})

test('distribution: /llms.txt (instance and project) and describe_api list the skills', async () => {
  const inst = await (await http.request('http://cms.test/llms.txt')).text()
  const proj = await (await http.request(`http://cms.test/p/${pid}/v1/llms.txt`, { headers: { authorization: `Bearer ${seeded.readToken}` } })).text()
  for (const text of [inst, proj]) {
    assert.match(text, /## Skills/)
    // TES-875: the instance /llms.txt is slim: each skill as a link to its Markdown with the first sentence.
    const entry = (n: string) => (text === inst ? `- [${n}](http://cms.test/v1/skills/${n}): ` : `- ${n}: `)
    for (const n of EXPECTED) assert.ok(text.includes(entry(n)), n)
    const serverAt = text.indexOf('### Server skills'), clientAt = text.indexOf('### Client skills')
    assert.ok(serverAt > 0 && clientAt > serverAt)
    for (const n of CLIENT) assert.ok(text.indexOf(entry(n)) > clientAt, `${n} is listed under client skills`)
    assert.match(text, /npx skills add separecms\/separe-skills/)
  }
  assert.match(inst, /Ecosystem: http:\/\/cms\.test\/llms\/getting-started\/ecosystem\.md/)
  // /llms-full.txt has the skills with their whole descriptions.
  const full = await (await http.request('http://cms.test/llms-full.txt')).text()
  for (const n of EXPECTED) assert.ok(full.includes(`- ${n}: `), n)
  assert.ok(!inst.includes('internal/ARCHITECTURE.md'))
})

test('distribution: separe skills install copies skills and never overwrites edits without --force', async () => {
  const target = join(dir, 'site', '.claude', 'skills')
  const first = installSkills(target)
  assert.deepEqual(first.map((r) => r.status), EXPECTED.map(() => 'installed'))
  const file = join(target, 'separe-media', 'SKILL.md')
  assert.equal(readFileSync(file, 'utf8'), renderSkillFile('separe-media'), 'server skills keep separe://docs links')
  assert.equal(readFileSync(join(target, 'separe-best-practices', 'SKILL.md'), 'utf8'), renderSkillFile('separe-best-practices', 'SKILL.md', SKILLS_DIR, { links: 'github' }), 'client skills link to GitHub')
  assert.deepEqual(installSkills(target).map((r) => r.status), EXPECTED.map(() => 'unchanged'))
  assert.deepEqual(installSkills(join(dir, 'site2'), { audience: 'client' }).map((r) => r.name), CLIENT)
  assert.deepEqual(installSkills(join(dir, 'site3'), { audience: 'server' }).map((r) => r.name), SERVER)
  writeFileSync(file, 'local edit')
  const again = installSkills(target, { names: ['separe-media'] })
  assert.equal(again[0].status, 'skipped')
  assert.equal(readFileSync(file, 'utf8'), 'local edit')
  assert.equal(installSkills(target, { names: ['separe-media'], force: true })[0].status, 'updated')
  assert.throws(() => installSkills(target, { names: ['nope'] }), /Unknown skill/)

  // The CLI wrapper (TES-818: separe agents skills): exit codes and output. No server here: no plugin skills.
  const noServer = { ...process.env, SEPARE_URL: '', SEPARE_CONFIG_DIR: join(dir, 'no-logins') }
  const agents = (args: string[], print: (s: string) => void = () => {}) => agentsCli(args, { print, env: noServer })
  let out = ''
  writeFileSync(file, 'local edit')
  assert.equal(await agents(['skills', 'separe-media', '--dir', target], (s) => { out += s }), 1)
  assert.match(out, /skipped/)
  out = ''
  assert.equal(await agents(['skills', '--list'], (s) => { out += s + '\n' }), 0)
  for (const n of CLIENT) assert.match(out, new RegExp(`^${n} +separe `, 'm'))
  assert.equal(await agents(['frobnicate']), 1)
  // Without names the CLI installs the client skills only (server skills are served by the server over MCP).
  const fresh = join(dir, 'site4')
  out = ''
  assert.equal(await agents(['skills', '--dir', fresh, '--json'], (s) => { out += s }), 0)
  assert.deepEqual(JSON.parse(out).skills.map((r: { name: string }) => r.name), CLIENT)
  assert.ok(!existsSync(join(fresh, 'separe-admin')))
  assert.equal(await agents(['skills', '--ref', 'v1.0.0', '--dir', fresh]), 1, 'no --ref: --from takes a folder or a git URL')
})

test('distribution: install copies references/ files of a skill and rewrites their links too', () => {
  const src = join(dir, 'skills-src')
  mkdirSync(join(src, 'demo-skill', 'references'), { recursive: true })
  writeFileSync(join(src, 'demo-skill', 'SKILL.md'), '---\nname: demo-skill\ndescription: Demo. Use when testing.\nmetadata:\n  audience: server\n---\n# Demo\nSee [ref](references/more.md).\n')
  writeFileSync(join(src, 'demo-skill', 'references', 'more.md'), '# More\n[Docs](../../../docs/README.md)\n')
  const out = join(dir, 'out')
  installSkills(out, { dir: src })
  assert.match(readFileSync(join(out, 'demo-skill', 'references', 'more.md'), 'utf8'), /\]\(separe:\/\/docs\/README\.md\)/)
  assert.match(readFileSync(join(out, 'demo-skill', 'SKILL.md'), 'utf8'), /\]\(references\/more\.md\)/)
  assert.equal(posix.normalize('references/../SKILL.md'), 'SKILL.md')
})

// ------------------------------------------------------------------------------------------------ the example

test('example: examples/next-site/separe.config.ts matches the seeded demo schema (schema diff reports no changes)', async () => {
  // The example imports 'separe/schema', 'separe/forms', 'separe/og', 'separe/dashboard' and 'separe/structure' (its own dependency); point them at this checkout's SDK.
  const sdk: Record<string, string> = Object.fromEntries(['schema', 'forms', 'og', 'dashboard', 'structure'].map((e) => [`separe/${e}`, pathToFileURL(join(ROOT, `sdk/${e}.js`)).href]))
  const hooks = registerHooks({ resolve: (spec, ctx, next) => sdk[spec] ? { url: sdk[spec], shortCircuit: true } : next(spec, ctx) })
  process.env.SEPARE_PROJECT_ID = pid
  try {
    const { loadConfigFile } = await import('../src/plugins/config.ts')
    const cfg = await loadConfigFile(join(ROOT, 'examples/next-site/separe.config.ts'))
    assert.equal(cfg.config.projectId, pid)
    // What `separe schema deploy` sends: the code's types as they are.
    const plan = app.schemas.save(pid, cfg.config.schema as never, { author: 'test', dryRun: true, via: 'code' })
    assert.deepEqual(plan.changes, [], 'the example schema drifted from src/cli/seed.ts: re-pull it with `separe schema pull`')
    // TES-733: its Structure is the one the seed saved (a deploy without one would set the default Structure).
    const { DEMO_STRUCTURE } = await import('../src/cli/seed.ts')
    assert.deepEqual(cfg.config.structure, JSON.parse(JSON.stringify(DEMO_STRUCTURE)), 'examples/next-site/separe.structure.ts drifted from DEMO_STRUCTURE in src/cli/seed.ts')
    // TES-725: and its dashboard is the one the seed deployed (src/cli/seed/dashboard.ts).
    const { Dashboards, projectPlace } = await import('../src/dashboards/service.ts')
    const { DEMO_DASHBOARD } = await import('../src/cli/seed/dashboard.ts')
    assert.deepEqual(cfg.config.dashboard, DEMO_DASHBOARD, 'examples/next-site/separe.dashboard.ts drifted from src/cli/seed/dashboard.ts')
    const known = new Set(new Dashboards(app).known('project').map((d) => d.id))
    const served = { tabs: DEMO_DASHBOARD.tabs.map((t) => ({ ...t, sections: t.sections.map((s) => ({ ...s, widgets: s.widgets.filter((w) => known.has(w.widget)) })) })) } // the plugins this server loads
    const { systemAccess } = await import('../src/dataops/core.ts')
    const dashboard = new Dashboards(app).deploy(projectPlace(app, systemAccess(pid)), served, { dryRun: true })
    assert.deepEqual([dashboard.error, dashboard.changed, dashboard.changes], [undefined, false, []], JSON.stringify(dashboard))
  } finally {
    hooks.deregister()
    delete process.env.SEPARE_PROJECT_ID
  }
  const pkg = JSON.parse(readFileSync(join(ROOT, 'examples/next-site/package.json'), 'utf8'))
  assert.match(pkg.scripts['schema:diff'], /schema diff$/)
  assert.match(pkg.scripts['schema:deploy'], /schema deploy$/)
})

// ------------------------------------------------------------------------------------------------ plugin skills (TES-323)

const PLUGIN_SKILLS = readdirSync(join(ROOT, 'plugins')).filter((p) => existsSync(join(ROOT, 'plugins', p, 'skills')))
  .flatMap((p) => readdirSync(join(ROOT, 'plugins', p, 'skills')).filter((n) => existsSync(join(ROOT, 'plugins', p, 'skills', n, 'SKILL.md'))).map((name) => ({ plugin: p, name, dir: join(ROOT, 'plugins', p, 'skills') })))

/** Code strings of a plugin's own source (its error and status codes), so plugin skills may name them. */
const pluginCodes = (plugin: string) => {
  const files: string[] = []
  const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.name === 'node_modules') continue; if (e.isDirectory()) walk(join(d, e.name)); else if (e.name.endsWith('.js')) files.push(join(d, e.name)) } }
  walk(join(ROOT, 'plugins', plugin))
  return new Set(files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/'([a-z][a-z0-9]*(?:_[a-z0-9]+)+)'/g)].map((m) => m[1])))
}

test('plugin skills: valid frontmatter, named after the plugin, only tools of core or the plugin, links into docs/', () => {
  assert.deepEqual(PLUGIN_SKILLS.map((s) => s.name).sort(), ['ai-assets', 'menus', 'seo', 'seo-insights'])
  const problems: string[] = []
  for (const s of PLUGIN_SKILLS) {
    const { frontmatter, body: main } = parseSkill(readFileSync(join(s.dir, s.name, 'SKILL.md'), 'utf8'))
    const refs = join(s.dir, s.name, 'references')
    const files = [{ at: join(s.dir, s.name), text: main }, ...(existsSync(refs) ? readdirSync(refs).map((f) => ({ at: refs, text: readFileSync(join(refs, f), 'utf8') })) : [])]
    const body = files.map((f) => f.text).join('\n')
    assert.equal(frontmatter.name, s.name)
    assert.ok(s.name === s.plugin || s.name.startsWith(`${s.plugin}-`), `${s.name}: a plugin skill is named after its plugin`)
    assert.ok(frontmatter.description.length >= 120 && /\bUse when\b/.test(frontmatter.description), `${s.name}: description`)
    assert.equal(frontmatter.metadata?.audience, 'server', `${s.name}: plugin skills are server skills (metadata.audience: server)`)
    assert.ok(ECOSYSTEM_LINE.test(main), `${s.name}: needs the audience line with the ecosystem link`)
    // Plugin tools are allowed in plugin skills: their manifests list them (a skill may mention another plugin's tool
    // for when that plugin is on too, e.g. SEO pointing at AI Assets for alt text).
    const own = new Set<string>(PLUGIN_SKILLS.flatMap((x) => JSON.parse(readFileSync(join(ROOT, 'plugins', x.plugin, 'manifest.json'), 'utf8')).provides?.mcpTools ?? []))
    const codes = pluginCodes(s.plugin)
    let tools = 0
    for (const code of codeOf(body).inline) {
      const id = code.trim()
      if (TOOLS.has(id) || own.has(id)) { tools++; continue }
      if (!/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(id)) continue
      if (!CODES.has(id) && !codes.has(id)) problems.push(`${s.name}: \`${id}\` is neither an MCP tool of core or a plugin nor a code they use`)
    }
    if (!tools) problems.push(`${s.name}: names no MCP tool`)
    for (const { at, text } of files) for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const [path, anchor] = m[1].split('#')
      if (/^[a-z][a-z0-9+.-]*:/i.test(m[1]) || !path) continue
      const abs = resolve(at, path)
      if (existsSync(abs) && abs.startsWith(join(s.dir, s.name) + '/')) continue
      if (!existsSync(abs) || !abs.startsWith(join(ROOT, 'docs') + '/')) { problems.push(`${s.name}: ${m[1]} is not a docs page`); continue }
      if (anchor && !headingsOf(readFileSync(abs, 'utf8')).some((h) => h.anchor === anchor)) problems.push(`${s.name}: no heading #${anchor} in ${path}`)
    }
  }
  assert.deepEqual(problems, [])
})

test('plugin skills: served at /v1/skills and as MCP resources only where the plugin is on', async () => {
  await app.plugins.register(['builtin:seo', join(ROOT, 'plugins/ai-assets/index.js')])
  const res = await http.request('http://cms.test/v1/skills')
  const body = await res.json() as { skills: { name: string; plugin?: string }[] }
  assert.deepEqual(body.skills.filter((s) => s.plugin).map((s) => [s.name, s.plugin]), [['seo', 'seo'], ['menus', 'menus'], ['blocks-kit', 'blocks-kit'], ['ai-assets', 'ai-assets']])
  assert.deepEqual(body.skills.filter((s) => !s.plugin).map((s) => s.name), EXPECTED) // core skills first, unchanged
  const seo = await (await http.request('http://cms.test/v1/skills/seo')).text()
  assert.match(seo, /^---\nname: seo\n/)
  assert.match(seo, /\]\(http:\/\/cms\.test\/llms\/guides\/seo\.md\)/, 'docs links of in-repo plugin skills are rewritten (TES-903: to the public pages)')
  // MCP: listed and readable in a project where the plugin is on; gone once the project turns it off.
  const uris = async () => ((await rpc('resources/list')).result.resources as { uri: string }[]).map((r) => r.uri)
  assert.ok((await uris()).includes('separe://skill/menus'))
  assert.match((await rpc('resources/read', { uri: 'separe://skill/menus' })).result.contents[0].text, /^---\nname: menus/)
  app.plugins.switchProject(pid, { menus: false })
  assert.ok(!(await uris()).includes('separe://skill/menus'))
  assert.equal((await rpc('resources/read', { uri: 'separe://skill/menus' })).error.code, -32002)
  app.plugins.switchProject(pid, { menus: true })
  // The instance switch hides a plugin's skills from /v1/skills too.
  const { setInstancePlugins } = await import('../src/plugins/enablement.ts')
  setInstancePlugins(app, { 'ai-assets': false })
  const after = await (await http.request('http://cms.test/v1/skills')).json() as { skills: { name: string }[] }
  assert.ok(!after.skills.some((s) => s.name === 'ai-assets'))
  setInstancePlugins(app, { 'ai-assets': true })
})

test('TES-327: separe agents skills adds the skills of the plugins that are on in a known server', async () => {
  const fetch = (u: string, i?: RequestInit) => Promise.resolve(http.request(u, i))
  const target = join(dir, 'site-plugins')
  const env = { ...process.env, SEPARE_URL: '', SEPARE_CONFIG_DIR: join(dir, 'no-logins') }
  const agents = (args: string[], print: (s: string) => void = () => {}) => agentsCli(args, { print, env, fetch })
  let out = ''
  // Plugin skills come in whatever their audience; without names the package's client skills come too.
  assert.equal(await agents(['skills', '--url', 'http://cms.test', '--dir', target, '--json'], (s) => { out += s }), 0)
  const results = JSON.parse(out).skills as { name: string; status: string; plugin?: string }[]
  assert.deepEqual(results.filter((r) => r.plugin).map((r) => [r.name, r.plugin, r.status]), [['seo', 'seo', 'installed'], ['menus', 'menus', 'installed'], ['blocks-kit', 'blocks-kit', 'installed'], ['ai-assets', 'ai-assets', 'installed']])
  assert.deepEqual(results.filter((r) => !r.plugin).map((r) => r.name), CLIENT)
  // An installed copy sits next to its references, so its links to them are relative.
  assert.equal(readFileSync(join(target, 'seo', 'SKILL.md'), 'utf8'), (await (await http.request('http://cms.test/v1/skills/seo')).text()).replaceAll('](separe://skill/seo/', ']('))
  assert.ok(existsSync(join(target, 'seo', 'references', 'ai-visibility.md')))
  // Names pick plugin skills too; a second run is unchanged; a local edit is kept unless --force.
  out = ''
  assert.equal(await agents(['skills', 'seo', '--url', 'http://cms.test', '--dir', target, '--json'], (s) => { out += s }), 0)
  assert.deepEqual(JSON.parse(out).skills.map((r: { name: string; status: string }) => [r.name, r.status]), [['seo', 'unchanged']])
  writeFileSync(join(target, 'seo', 'SKILL.md'), 'local edit')
  assert.equal(await agents(['skills', 'seo', '--url', 'http://cms.test', '--dir', target]), 1)
  assert.equal(readFileSync(join(target, 'seo', 'SKILL.md'), 'utf8'), 'local edit')
  assert.equal(await agents(['skills', 'seo', '--url', 'http://cms.test', '--dir', target, '--force']), 0)
  // --list names the plugin; a plugin that is off for the instance is not offered.
  const { setInstancePlugins } = await import('../src/plugins/enablement.ts')
  setInstancePlugins(app, { 'ai-assets': false })
  out = ''
  assert.equal(await agents(['skills', '--list', '--url', 'http://cms.test'], (s) => { out += s + '\n' }), 0)
  assert.match(out, /^seo +plugin seo /m)
  assert.doesNotMatch(out, /ai-assets/)
  setInstancePlugins(app, { 'ai-assets': true })
  // MCP needs a server: without one, a clear error and exit 1.
  assert.equal(await agents(['mcp', '--dry-run']), 1)
  // Links to the skill's own files (separe://skill/<name>/<file> when served) become relative again in the copy.
  const { fetchPluginSkill } = await import('../sdk/cli/skills.ts')
  const served: Record<string, string> = {
    'http://x.test/v1/skills/demo': 'See [a](separe://skill/demo/references/a.md#top) and [docs](separe://docs/guides/seo.md).',
    'http://x.test/v1/skills/demo/files/references/b.md': 'Back to [a](separe://skill/demo/references/a.md).',
  }
  const files = await fetchPluginSkill({ url: 'http://x.test', tokenFrom: '', fetch: async (u) => new Response(served[u] ?? 'missing', { status: served[u] ? 200 : 404 }) },
    { name: 'demo', description: '', audience: 'server', plugin: 'demo', files: ['SKILL.md', 'references/b.md'] })
  assert.deepEqual(files.map((f) => f.text), ['See [a](references/a.md#top) and [docs](separe://docs/guides/seo.md).', 'Back to [a](a.md).'])
})

test('bulk action names in the skills are the ones src/content/bulk.ts knows (TES-551 review)', async () => {
  const { BULK_ACTIONS } = await import('../src/content/bulk.ts')
  const known = new Set<string>(BULK_ACTIONS)
  const md = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? md(join(d, e.name)) : e.name.endsWith('.md') ? [join(d, e.name)] : [])
  const files = md(join(ROOT, 'skills'))
  const bad: string[] = []
  for (const f of files) {
    for (const line of readFileSync(f, 'utf8').split('\n').filter((l) => l.includes('run_bulk_action') || l.includes('/data/bulk/'))) {
      for (const m of line.matchAll(/`(run[A-Z][A-Za-z]*|add[A-Z][A-Za-z]*|set[A-Z][A-Za-z]*)`/g)) if (!known.has(m[1])) bad.push(`${f.slice(ROOT.length + 1)}: ${m[1]}`)
    }
  }
  assert.deepEqual(bad, [], `bulk actions unknown to src/content/bulk.ts (${BULK_ACTIONS.join(', ')})`)
  const ops = readFileSync(join(ROOT, 'skills/separe-content-ops/SKILL.md'), 'utf8')
  for (const a of BULK_ACTIONS) assert.match(ops, new RegExp('`' + a + '`'), `separe-content-ops names the bulk action ${a}`)
})

test('TES-893: every call_api recipe of the skills is a call an agent can make as written', () => {
  const recipes = apiRecipes()
  assert.ok(recipes.length > 50, `${recipes.length} recipes`)
  const bad: string[] = []
  for (const { file, text, call } of recipes) {
    const at = (why: string) => bad.push(`${file}: ${why}: ${text}`)
    if (!SERVER.some((n) => file.startsWith(`skills/${n}/`))) at('call_api needs MCP, so recipes belong to server skills')
    const extra = Object.keys(call).filter((k) => !['method', 'path', 'query', 'body', 'dryRun', 'confirm'].includes(k))
    if (extra.length) at(`call_api takes no ${extra.join(', ')}`)
    const path = recipePath(call.path, pid)
    const route = routeFor(app, call.method, path)
    if (!route) { at('no such route'); continue }
    const parsed = parseCall({ ...call, path })
    if (routeBoundary(app, call.method, path, call.body)?.tier === 'studio') at('Studio only')
    if (call.method === 'GET') continue
    if (route.dryRun !== (call.dryRun === true)) at(route.dryRun ? 'the route has a dry run: write "dryRun": true' : 'the route has no dry run')
    if (needsConfirm(parsed) !== (call.confirm === true)) at(needsConfirm(parsed) ? 'the call needs "confirm": true' : 'the call needs no confirm')
  }
  assert.deepEqual(bad, [])
})
