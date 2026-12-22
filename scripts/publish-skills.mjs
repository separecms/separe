#!/usr/bin/env node
// Mirrors the client skills to separecms/separe-skills (no dependencies besides git). See CONTRIBUTING.md → Release
// process. The main repository is the single source of truth: skills are written and tested in skills/, and this
// script generates the mirror. Nobody edits separe-skills by hand.
//
//   node scripts/publish-skills.mjs --dry-run [--out dir] [--against dir | --no-fetch]
//     Builds the tree into --out (default: a temporary folder), validates it and prints a diff summary against the
//     current mirror (a read-only clone; --against compares with a local folder, --no-fetch with nothing).
//
//   node scripts/publish-skills.mjs --push [--repo <git URL>] [--allow-untagged]
//     Clones the mirror, replaces its content with the built tree, commits "Sync from separe vX.Y.Z", tags vX.Y.Z and
//     pushes with your git credentials. Refuses when this checkout has no tag vX.Y.Z (release first) or the mirror
//     already has the tag (tags are never moved). It never changes the repository's visibility.
//
// The tree: skills/<name>/ (client skills only, docs links pointing at the docs of this version on GitHub, the
// separe-version range stamped), README.md, LICENSE (MIT, skills/LICENSE) and skills.json. Layout and frontmatter follow the Agent Skills
// format and the `skills` CLI (npx skills add separecms/separe-skills), which discovers skills/<name>/SKILL.md.
// TES-344: the mirror is also a plugin (like sanity-io/agent-toolkit): .claude-plugin/{plugin,marketplace}.json
// (`/plugin marketplace add separecms/separe-skills`, `/plugin install separe@separe-skills`), .cursor-plugin/ and
// .codex-plugin/ manifests, .mcp.json (the instance URL from SEPARE_MCP_URL) and commands/*.md (slash commands, from
// agent-plugin/commands in this repository).
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { loadSkills, parseSkill, renderSkillFile, minVersionOf, stampedRange, SKILLS_DIR, SKILLS_REPO, SOURCE_REPO, VERSION_RANGE_RE } from '../src/skills/index.ts'
import { markdownHeadings } from '../src/lib/markdown.ts'
import { VERSION } from '../src/version.ts'

const ROOT = resolve(import.meta.dirname, '..')
export const REPO_URL = `https://github.com/${SKILLS_REPO}.git`
const DOCS_URL = `https://github.com/${SOURCE_REPO}/blob/v${VERSION}/`
/** TES-344: the slash commands of the plugin (agent-plugin/commands/*.md). */
export const COMMANDS_DIR = join(ROOT, 'agent-plugin', 'commands')
/** The plugin's name (`/plugin install separe@separe-skills`) and the marketplace's. */
export const PLUGIN_NAME = 'separe'
export const MARKETPLACE_NAME = 'separe-skills'
/** The MCP server of the plugin: an instance URL the user sets (Claude Code expands ${VAR:-default}). */
export const MCP_URL_VAR = 'SEPARE_MCP_URL'
const MCP_DEFAULT = 'http://localhost:4400/mcp'

/** "Design and change … repository - defineType/…" → the part before the first " - " (a one-line summary). */
const summaryOf = (description) => description.split(/ - |\. Use when/)[0].replace(/\.$/, '')

/** Every file under a folder, relative and posix, skipping .git. */
export function filesUnder(dir) {
  const out = []
  const walk = (rel) => {
    for (const name of readdirSync(join(dir, rel)).sort()) {
      if (name === '.git') continue
      const r = rel ? `${rel}/${name}` : name
      if (statSync(join(dir, r)).isDirectory()) walk(r)
      else out.push(r)
    }
  }
  if (existsSync(dir)) walk('')
  return out
}

/** The command names (`separe`, `separe-deploy-schema`, …) of agent-plugin/commands. */
const COMMANDS = existsSync(COMMANDS_DIR) ? readdirSync(COMMANDS_DIR).filter((f) => f.endsWith('.md')).sort().map((f) => f.slice(0, -3)) : []

function readme(skills, range) {
  const rows = skills.map((s) => `| [\`${s.name}\`](skills/${s.name}/SKILL.md) | ${summaryOf(s.description)}. |`).join('\n')
  return `# Separe skills

Agent skills for building websites and plugins on [Separe](https://github.com/${SOURCE_REPO}), the self-hosted content platform and headless CMS that works like Sanity. They use the open [Agent Skills](https://agentskills.io) format, so Claude Code, Cursor, Codex and other coding agents can load them.

> [!IMPORTANT]
> **Do not edit this repository.** It is generated from [\`skills/\`](https://github.com/${SOURCE_REPO}/tree/v${VERSION}/skills) in [${SOURCE_REPO}](https://github.com/${SOURCE_REPO}) by \`scripts/publish-skills.mjs\` at every Separe release, and every change made here is overwritten. Open issues and pull requests in the main repository.

## Install

\`\`\`bash
npx skills add ${SKILLS_REPO}                              # pick skills and agents interactively
npx skills add ${SKILLS_REPO} --skill separe-best-practices # one skill
npx skills add ${SKILLS_REPO}@v${VERSION}                     # pinned to a Separe version
\`\`\`

In a repository that already depends on the \`separe\` package, the CLI installs the same skills without network access, matching the installed version:

\`\`\`bash
npx separe agents skills                      # from the package, into .claude/skills
npx separe agents                             # the skills and the Separe MCP server for the coding agents
\`\`\`

## Plugin (Claude Code, Cursor, Codex)

This repository is also a plugin with the skills, slash commands and the Separe MCP server, like Sanity's agent toolkit:

\`\`\`text
/plugin marketplace add ${SKILLS_REPO}
/plugin install ${PLUGIN_NAME}@${MARKETPLACE_NAME}
\`\`\`

Commands: ${COMMANDS.map((c) => `\`/${c}\``).join(', ')}. The MCP server is your own Separe instance: set \`${MCP_URL_VAR}\` (default \`${MCP_DEFAULT}\`) before starting the agent, or run \`npx separe agents mcp --url <your server>\`, which adds it to Claude Code, Cursor, VS Code, Codex and others with OAuth. Cursor reads \`.cursor-plugin/\`, Codex \`.codex-plugin/\`.

## Skills

These are **client skills**: for a coding agent working in a website or plugin repository. They need no MCP connection; where they reach the Separe server (a schema deploy, a webhook test), they use the \`separe\` CLI or HTTP with a token the user provides.

| Skill | Use it for |
|---|---|
${rows}

Agents connected to a Separe server over MCP (editing content, administration, translations, media, automations) get the **server skills** from the server itself, as MCP resources \`separe://skill/<name>\` and at \`GET /v1/skills\`. They are not mirrored here.

## Version compatibility

Tags follow Separe: \`v${VERSION}\` here is generated from Separe \`v${VERSION}\`. This version of the skills targets the \`separe\` package \`${range}\`; each \`SKILL.md\` states its own range in \`metadata.separe-version\`, and its documentation links point at the docs of the same version. Install the tag that matches your \`separe\` version (\`npx separe agents skills --from github\` does that for you). \`skills.json\` lists the skills with their ranges for tools.

## Links

- [Separe](https://github.com/${SOURCE_REPO}): the server, Studio, SDK, CLI, first-party plugins and the server skills.
- [Ecosystem](${DOCS_URL}docs/getting-started/ecosystem.md): which repository, package, skill and agent surface to use.
- [Connect an agent](${DOCS_URL}docs/getting-started/connect-an-agent.md): MCP and the skills.

## Support and contact

- Bugs and ideas: [open an issue](https://github.com/${SOURCE_REPO}/issues/new/choose) in ${SOURCE_REPO}, where the skills are written.
- Questions and feedback: [separe@separe.dev](mailto:separe@separe.dev).
- News and releases: [@separecms on X](https://x.com/separecms).

## License

[MIT](LICENSE) © 2026 Jan Horecny
`
}

/**
 * Builds the separe-skills tree into `outDir` (its content is replaced; a .git folder is kept). Returns the skills,
 * the files written and any validation problems (an empty list means the tree is publishable).
 */
export function buildSkillsTree(outDir, { skillsDir = SKILLS_DIR } = {}) {
  mkdirSync(outDir, { recursive: true })
  for (const name of readdirSync(outDir)) if (name !== '.git') rmSync(join(outDir, name), { recursive: true, force: true })
  const skills = loadSkills(skillsDir).filter((s) => s.audience === 'client')
  if (!skills.length) throw new Error('No client skills (metadata.audience: client) in skills/')
  const min = skills.map((s) => minVersionOf(s.frontmatter)).sort(compareVersions)[0]
  const range = stampedRange(min)
  for (const s of skills) {
    for (const f of s.files) {
      const target = join(outDir, 'skills', s.name, ...f.split('/'))
      mkdirSync(join(target, '..'), { recursive: true })
      if (f.endsWith('.md')) writeFileSync(target, renderSkillFile(s.name, f, skillsDir, { links: 'github' }))
      else cpSync(join(skillsDir, s.name, ...f.split('/')), target)
    }
  }
  writeFileSync(join(outDir, 'README.md'), readme(skills, range))
  cpSync(join(SKILLS_DIR, 'LICENSE'), join(outDir, 'LICENSE')) // MIT: the client skills are not under the server's AGPL (LICENSING.md)
  const index = {
    name: 'separe-skills',
    version: VERSION,
    separe: range,
    source: { repository: `https://github.com/${SOURCE_REPO}`, ref: `v${VERSION}`, path: 'skills' },
    install: `npx skills add ${SKILLS_REPO}`,
    skills: skills.map((s) => ({ name: s.name, description: s.description, path: `skills/${s.name}`, separeVersion: stampedRange(minVersionOf(s.frontmatter)), files: s.files })),
  }
  writeFileSync(join(outDir, 'skills.json'), JSON.stringify(index, null, 2) + '\n')
  writePlugin(outDir, skills)
  return { skills: skills.map((s) => s.name), range, files: filesUnder(outDir), problems: validateTree(outDir) }
}

const AUTHOR = { name: 'Jan Horecny', url: `https://github.com/${SOURCE_REPO}` }
const KEYWORDS = ['separe', 'cms', 'headless-cms', 'sanity-alternative', 'groq', 'structured-content', 'mcp', 'agent-skills']
const DESCRIPTION = 'Separe plugin: agent skills, slash commands and the MCP server of your Separe instance (the self-hosted content platform and headless CMS that works like Sanity).'
const json = (v) => JSON.stringify(v, null, 2) + '\n'

/** TES-344: plugin manifests, .mcp.json and the slash commands, next to skills/ (the plugin root is the repository root). */
function writePlugin(outDir, skills) {
  const common = { name: PLUGIN_NAME, version: VERSION, description: DESCRIPTION, author: AUTHOR, homepage: `https://github.com/${SKILLS_REPO}`, repository: `https://github.com/${SKILLS_REPO}`, license: 'MIT', keywords: KEYWORDS }
  const mkdir = (d) => mkdirSync(join(outDir, d), { recursive: true })
  // Claude Code: https://code.claude.com/docs/en/plugin-marketplaces (marketplace.json: name, owner, plugins[{ name, source }]).
  mkdir('.claude-plugin')
  writeFileSync(join(outDir, '.claude-plugin', 'plugin.json'), json(common))
  const entry = { name: PLUGIN_NAME, source: './', description: DESCRIPTION, version: VERSION, homepage: common.homepage, repository: common.repository, license: 'MIT', keywords: KEYWORDS, author: AUTHOR, category: 'cms' }
  writeFileSync(join(outDir, '.claude-plugin', 'marketplace.json'), json({ name: MARKETPLACE_NAME, owner: AUTHOR, metadata: { description: 'Separe skills, commands and MCP server for coding agents.', version: VERSION }, plugins: [entry] }))
  // Cursor: https://cursor.com/docs/reference/plugins (variables are substituted into ${VAR} placeholders).
  mkdir('.cursor-plugin')
  writeFileSync(join(outDir, '.cursor-plugin', 'plugin.json'), json({
    ...common, displayName: 'Separe', logo: 'assets/logo.svg', skills: './skills/', commands: './commands/',
    mcpServers: { separe: { type: 'http', url: `\${${MCP_URL_VAR}}` } },
    variables: { type: 'object', properties: { [MCP_URL_VAR]: { type: 'string', description: `The MCP endpoint of your Separe server, e.g. https://cms.example.com/mcp (default ${MCP_DEFAULT})`, default: MCP_DEFAULT } }, required: [MCP_URL_VAR] },
  }))
  writeFileSync(join(outDir, '.cursor-plugin', 'marketplace.json'), json({ name: MARKETPLACE_NAME, owner: AUTHOR, metadata: { description: 'Separe skills, commands and MCP server for coding agents.', version: VERSION }, plugins: [{ ...entry, source: './' }] }))
  // Codex: https://developers.openai.com/plugins/build/plugins (.codex-plugin/plugin.json with skills and mcpServers).
  mkdir('.codex-plugin')
  writeFileSync(join(outDir, '.codex-plugin', 'plugin.json'), json({
    ...common, skills: './skills/', mcpServers: './.mcp.json',
    interface: {
      displayName: 'Separe', shortDescription: 'Build websites on Separe, the self-hosted CMS that works like Sanity',
      longDescription: 'Schema as code, GROQ queries, typegen and framework integrations for websites on Separe, plus the MCP server of your own Separe instance for content and administration.',
      developerName: 'Jan Horecny', category: 'Productivity', capabilities: ['Interactive', 'Read', 'Write'], websiteURL: `https://github.com/${SOURCE_REPO}`,
      defaultPrompt: ['Connect this website to my Separe server and model a blog', 'Add an SEO object to every page type and deploy the schema', 'Review this repository against the Separe best practices'],
      logo: './assets/logo.svg',
    },
  }))
  // MCP server: Claude Code expands ${VAR:-default} in url (https://code.claude.com/docs/en/mcp).
  writeFileSync(join(outDir, '.mcp.json'), json({ mcpServers: { separe: { type: 'http', url: `\${${MCP_URL_VAR}:-${MCP_DEFAULT}}` } } }))
  mkdir('assets')
  cpSync(join(ROOT, 'brand', 'mark.svg'), join(outDir, 'assets', 'logo.svg'))
  mkdir('commands')
  const list = skills.map((s) => `- \`${s.name}\`: ${summaryOf(s.description)}.`).join('\n')
  for (const c of COMMANDS) writeFileSync(join(outDir, 'commands', `${c}.md`), readFileSync(join(COMMANDS_DIR, `${c}.md`), 'utf8').replace('<!-- skills -->', list))
}

export function compareVersions(a, b) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i]
  return 0
}

const anchorsCache = new Map()
function anchorsOf(file) {
  if (!anchorsCache.has(file)) anchorsCache.set(file, new Set(markdownHeadings(readFileSync(file, 'utf8').replace(/^(```|~~~)[\s\S]*?^\1/gm, '')).map((h) => h.anchor)))
  return anchorsCache.get(file)
}

/** Checks a built tree: frontmatter, audience, version ranges, links (into this checkout's docs), README and index. */
export function validateTree(dir) {
  const problems = []
  const skillsRoot = join(dir, 'skills')
  const names = existsSync(skillsRoot) ? readdirSync(skillsRoot).filter((n) => statSync(join(skillsRoot, n)).isDirectory()).sort() : []
  if (!names.length) problems.push('skills/ holds no skill folders')
  const readmeText = existsSync(join(dir, 'README.md')) ? readFileSync(join(dir, 'README.md'), 'utf8') : ''
  if (!readmeText) problems.push('README.md is missing')
  if (!readmeText.includes(`npx skills add ${SKILLS_REPO}`)) problems.push('README.md lacks the install command')
  if (!/Do not edit this repository/.test(readmeText)) problems.push('README.md lacks the "do not edit" note')
  if (!existsSync(join(dir, 'LICENSE')) || !/MIT License[\s\S]*2026 Jan Horecny/.test(readFileSync(join(dir, 'LICENSE'), 'utf8'))) problems.push('LICENSE (MIT, © 2026 Jan Horecny) is missing')
  let index = null
  try { index = JSON.parse(readFileSync(join(dir, 'skills.json'), 'utf8')) } catch { problems.push('skills.json is missing or invalid') }
  if (index && JSON.stringify(index.skills?.map((s) => s.name)) !== JSON.stringify(names)) problems.push('skills.json does not list exactly the skill folders')
  if (index && index.version !== VERSION) problems.push(`skills.json version ${index.version} is not ${VERSION}`)
  // TES-344: the plugin files.
  const manifest = (f) => { try { return JSON.parse(readFileSync(join(dir, f), 'utf8')) } catch { problems.push(`${f} is missing or invalid`); return null } }
  const claude = manifest('.claude-plugin/plugin.json'), market = manifest('.claude-plugin/marketplace.json'), cursor = manifest('.cursor-plugin/plugin.json'), codex = manifest('.codex-plugin/plugin.json'), mcp = manifest('.mcp.json')
  manifest('.cursor-plugin/marketplace.json')
  for (const [f, m] of [['.claude-plugin/plugin.json', claude], ['.cursor-plugin/plugin.json', cursor], ['.codex-plugin/plugin.json', codex]]) {
    if (m && (m.name !== PLUGIN_NAME || m.version !== VERSION)) problems.push(`${f}: name must be ${PLUGIN_NAME} and version ${VERSION}`)
  }
  if (market && (market.name !== MARKETPLACE_NAME || !market.owner?.name || market.plugins?.[0]?.name !== PLUGIN_NAME || market.plugins?.[0]?.source !== './')) problems.push('.claude-plugin/marketplace.json: needs name, owner and the plugin entry { name: separe, source: ./ }')
  if (mcp && !String(mcp.mcpServers?.separe?.url ?? '').includes(MCP_URL_VAR)) problems.push(`.mcp.json: the separe server must read its URL from ${MCP_URL_VAR}`)
  if (!existsSync(join(dir, 'assets', 'logo.svg'))) problems.push('assets/logo.svg is missing')
  for (const c of COMMANDS) {
    const f = join(dir, 'commands', `${c}.md`)
    if (!existsSync(f)) { problems.push(`commands/${c}.md is missing`); continue }
    const text = readFileSync(f, 'utf8')
    if (!/^---\ndescription: .+\n---\n/.test(text)) problems.push(`commands/${c}.md: needs frontmatter with a description`)
    if (text.includes('<!-- skills -->')) problems.push(`commands/${c}.md: the skills list was not filled in`)
  }
  for (const name of names) {
    const file = join(skillsRoot, name, 'SKILL.md')
    if (!existsSync(file)) { problems.push(`skills/${name}: no SKILL.md`); continue }
    let parsed
    try { parsed = parseSkill(readFileSync(file, 'utf8')) } catch (e) { problems.push(`skills/${name}/SKILL.md: ${e.message}`); continue }
    const fm = parsed.frontmatter
    if (fm.name !== name) problems.push(`skills/${name}/SKILL.md: name "${fm.name}" must match the folder`)
    if (fm.metadata?.audience !== 'client') problems.push(`skills/${name}/SKILL.md: metadata.audience must be client`)
    const range = fm.metadata?.['separe-version'] ?? ''
    const m = /^>=(\d+\.\d+\.\d+) <(\d+\.\d+\.\d+)$/.exec(range)
    if (!m || !VERSION_RANGE_RE.test(range)) problems.push(`skills/${name}/SKILL.md: separe-version "${range}" is not a stamped range like ">=0.20.0 <0.21.0"`)
    else if (compareVersions(m[1], VERSION) > 0 || compareVersions(VERSION, m[2]) >= 0) problems.push(`skills/${name}/SKILL.md: separe-version "${range}" does not include ${VERSION}`)
    if (!readmeText.includes(`\`${name}\``)) problems.push(`README.md does not list ${name}`)
    for (const f of filesUnder(join(skillsRoot, name)).filter((x) => x.endsWith('.md'))) {
      const text = readFileSync(join(skillsRoot, name, f), 'utf8').replace(/^(```|~~~)[\s\S]*?^\1/gm, '')
      for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (target.startsWith('separe://')) { problems.push(`skills/${name}/${f}: ${target} only works over MCP`); continue }
        if (target.startsWith(DOCS_URL)) {
          const [path, anchor] = target.slice(DOCS_URL.length).split('#')
          const abs = join(ROOT, ...path.split('/'))
          if (!existsSync(abs)) problems.push(`skills/${name}/${f}: ${target} is not a page of this version`)
          else if (anchor && !anchorsOf(abs).has(anchor)) problems.push(`skills/${name}/${f}: no heading #${anchor} in ${path}`)
          continue
        }
        if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue
        const local = join(skillsRoot, name, ...f.split('/').slice(0, -1), ...target.split('#')[0].split('/'))
        if (!local.startsWith(join(skillsRoot, name) + sep) || !existsSync(local)) problems.push(`skills/${name}/${f}: relative link ${target} leaves the skill or is missing`)
      }
    }
  }
  return problems
}

/** Files added, changed (with line counts) and removed between two trees. */
export function diffTrees(before, after) {
  const a = new Set(before ? filesUnder(before) : []), b = new Set(filesUnder(after))
  const out = { added: [], changed: [], removed: [], unchanged: 0 }
  const lines = (dir, f) => readFileSync(join(dir, f), 'utf8').split('\n')
  for (const f of [...b].sort()) {
    if (!a.has(f)) { out.added.push({ file: f, lines: lines(after, f).length }); continue }
    const x = lines(before, f), y = lines(after, f)
    if (x.join('\n') === y.join('\n')) { out.unchanged++; continue }
    const count = new Map()
    for (const l of x) count.set(l, (count.get(l) ?? 0) + 1)
    let plus = 0
    for (const l of y) { const c = count.get(l) ?? 0; if (c) count.set(l, c - 1); else plus++ }
    const minus = [...count.values()].reduce((n, c) => n + c, 0)
    out.changed.push({ file: f, plus, minus })
  }
  for (const f of [...a].sort()) if (!b.has(f)) out.removed.push({ file: f })
  return out
}

export function formatDiff(d, label) {
  const rows = [
    ...d.added.map((x) => `  + ${x.file} (${x.lines} lines)`),
    ...d.changed.map((x) => `  ~ ${x.file} (+${x.plus} −${x.minus})`),
    ...d.removed.map((x) => `  - ${x.file}`),
  ]
  return `Diff against ${label}: ${d.added.length} added, ${d.changed.length} changed, ${d.removed.length} removed, ${d.unchanged} unchanged\n${rows.join('\n') || '  (no changes)'}`
}

function git(args, opts = {}) {
  const r = spawnSync('git', args, { encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, ...opts })
  if (r.status !== 0 && !opts.allowFail) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || r.error?.message || '').trim()}`)
  return r
}

/** Clones the mirror (or returns null when it cannot be reached). */
function cloneMirror(repo, depth) {
  const dir = mkdtempSync(join(tmpdir(), 'separe-skills-mirror-'))
  const r = git(['clone', '--quiet', ...(depth ? ['--depth', '1'] : []), repo, dir], { allowFail: true })
  if (r.status !== 0) { rmSync(dir, { recursive: true, force: true }); return { dir: null, error: (r.stderr || '').trim().split('\n').at(-1) } }
  return { dir, error: null }
}

/** Publishes: clone, replace, commit, tag, push. Returns what it did. */
export function pushMirror({ repo = REPO_URL, allowUntagged = false, log = console.log } = {}) {
  const tag = `v${VERSION}`
  if (!allowUntagged && !git(['-C', ROOT, 'tag', '-l', tag]).stdout.trim()) throw new Error(`This checkout has no tag ${tag}: cut the Separe release first (or pass --allow-untagged)`)
  const { dir, error } = cloneMirror(repo, false)
  if (!dir) throw new Error(`Could not clone ${repo}: ${error}`)
  try {
    if (git(['-C', dir, 'tag', '-l', tag]).stdout.trim()) throw new Error(`${repo} already has ${tag}; tags are never moved. Release a new Separe version to publish changes.`)
    git(['-C', dir, 'checkout', '--quiet', '-B', 'main'])
    // The mirror's commits carry the identity of this checkout (its own git config), not the machine's global one.
    for (const key of ['user.name', 'user.email']) {
      const value = git(['-C', ROOT, 'config', key], { allowFail: true }).stdout.trim()
      if (value) git(['-C', dir, 'config', key, value])
    }
    const built = buildSkillsTree(dir)
    if (built.problems.length) throw new Error(`The built tree is invalid:\n${built.problems.map((p) => `  ${p}`).join('\n')}`)
    git(['-C', dir, 'add', '-A'])
    const sha = git(['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { allowFail: true }).stdout.trim()
    git(['-C', dir, 'commit', '--quiet', '--allow-empty', '-m', `Sync from separe ${tag}`, '-m', `Generated by scripts/publish-skills.mjs from ${SOURCE_REPO}@${sha || tag}. Do not edit this repository by hand.`])
    git(['-C', dir, 'tag', '-a', tag, '-m', `Separe skills ${VERSION}`])
    git(['-C', dir, 'push', '--quiet', 'origin', 'main', '--follow-tags'])
    log(`Pushed ${built.skills.length} skill(s) to ${repo} (main, tag ${tag}).`)
    return { tag, skills: built.skills, files: built.files }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

function main(argv) {
  const args = argv.slice(2)
  const flag = (n) => { const i = args.indexOf(n); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v }
  const has = (n) => { const i = args.indexOf(n); if (i < 0) return false; args.splice(i, 1); return true }
  if (has('--help') || has('-h')) {
    console.log('Usage: node scripts/publish-skills.mjs --dry-run [--out dir] [--against dir | --no-fetch]\n       node scripts/publish-skills.mjs --push [--repo <git URL>] [--allow-untagged]')
    return 0
  }
  const repo = flag('--repo') ?? REPO_URL
  const out = flag('--out')
  const against = flag('--against')
  const dryRun = has('--dry-run'), push = has('--push'), noFetch = has('--no-fetch'), allowUntagged = has('--allow-untagged')
  if (args.length) { console.error(`Unknown arguments: ${args.join(' ')}`); return 1 }
  if (dryRun === push) { console.error('Pass exactly one of --dry-run or --push.'); return 1 }
  if (push) { pushMirror({ repo, allowUntagged }); return 0 }

  const dir = resolve(out ?? mkdtempSync(join(tmpdir(), `separe-skills-${VERSION}-`)))
  const built = buildSkillsTree(dir)
  console.log(`separe-skills v${VERSION}: ${built.skills.length} client skill(s) (${built.skills.join(', ')}), targets separe ${built.range}`)
  console.log(`Built ${built.files.length} file(s) in ${dir}:`)
  for (const f of built.files) console.log(`  ${f}`)
  let base = null, label = 'an empty repository', cleanup = () => {}
  if (against) { base = resolve(against); label = base }
  else if (!noFetch) {
    const c = cloneMirror(repo, true)
    if (c.dir) { base = c.dir; label = `${repo} (default branch)`; cleanup = () => rmSync(c.dir, { recursive: true, force: true }) }
    else label = `an empty repository (${repo} not reachable: ${c.error})`
  }
  try { console.log(`\n${formatDiff(diffTrees(base, dir), label)}`) } finally { cleanup() }
  if (built.problems.length) { console.error(`\n${built.problems.length} problem(s):\n${built.problems.map((p) => `  ${p}`).join('\n')}`); return 1 }
  console.log('\nValid. Nothing was pushed (dry run). Publish with: node scripts/publish-skills.mjs --push')
  return 0
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  try { process.exitCode = main(process.argv) } catch (e) { console.error(`publish-skills: ${e.message}`); process.exitCode = 1 }
}
