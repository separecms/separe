// SPDX-License-Identifier: MIT

// TES-270: `separe skills list | install` copies the agent skills (skills/<name>/SKILL.md) into a repository,
// e.g. .claude/skills for Claude Code. No server is needed: the skills come from this package, or with `--from github`
// from the separe-skills mirror (scripts/publish-skills.mjs). TES-327: `--plugins` adds the skills of the plugins that
// are on in a Separe server (GET /v1/skills, --url or SEPARE_URL). Exit codes: 0 ok · 1 error or a skill was skipped
// (exists and differs).
import { parseArgs } from './args.ts'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { installSkills, listSkills, writeSkill, AUDIENCES, SKILLS_REPO, type InstallResult, type SkillAudience } from './skills-lib.ts'
import { remoteFetch, remoteJson, resolveRemote, type FetchLike, type Remote } from './remote.ts'
import { VERSION } from './version.ts'
import { CliError, writeOut, writeErr, printError, reflow, outWidth, formatHelp, printTable, plural } from './tty.ts'

const USAGE = `Usage:
  separe skills list [--audience client|server|all] [--plugins [--url <server>]] [--json]
  separe skills install [name ...] [--dir .claude/skills] [--audience client|server|all] [--force] [--json]
                        [--from package|github|<git URL or folder>] [--ref v${VERSION}] [--plugins [--url <server>]]

  --dir       where to install (default .claude/skills; Cursor, Codex and others: any folder their agent reads)
  --audience  which skills to install without names (default client: the skills for a website or plugin
              repository; server: the skills for agents connected over MCP; all: both)
  --from      package (default): the skills of this separe package, no network
              github: the mirror ${SKILLS_REPO} at --ref (git and your GitHub credentials)
              a git URL or a local folder with skills/<name>/SKILL.md
  --ref       tag or branch of --from github or a git URL (default v${VERSION}, the mirror of this version)
  --force     overwrite skills that exist and differ (local edits are lost)
  --plugins   also the skills of the plugins that are on in a Separe server (GET /v1/skills; every audience; names
              pick them too). The server: --url, else SEPARE_URL; a stored separe login is used when there is one

Client skills link to the docs of this version on GitHub; server skills to separe://docs/… (read over MCP).
Every Separe server also serves the skills: MCP resources separe://skill/<name> and GET /v1/skills.
The same client skills install with the skills CLI: npx skills add ${SKILLS_REPO}`

/** The first sentence of a description (up to the first ". " or the end). */
const firstSentence = (text: string): string => /^.*?[.!?](?=\s|$)/.exec(text.trim())?.[0] ?? text.trim()

/** Where `--from` skills live: a folder with skills/<name>/SKILL.md, cloned when needed. */
export interface SkillsSource { dir: string; label: string; mirroredFrom?: string; cleanup(): void }

/** Resolves `--from github | <git URL> | <folder>` to a local skills folder. Clones with git (no other dependency). */
export function resolveSkillsSource(from: string, ref = `v${VERSION}`, git = 'git'): SkillsSource {
  const local = resolve(from)
  if (from !== 'github' && existsSync(join(local, 'skills')) && statSync(join(local, 'skills')).isDirectory()) { // a checkout or an unpacked tree
    return { dir: join(local, 'skills'), label: local, mirroredFrom: mirrorVersion(local), cleanup() {} }
  }
  const url = from === 'github' ? `https://github.com/${SKILLS_REPO}.git` : existsSync(local) ? local : from
  // The source is someone else's repository: a value that starts with "-" would be read by git as an option
  // (--upload-pack=<command>), and a symbolic link in it would copy a file of this machine into the repository.
  if (url.startsWith('-') || ref.startsWith('-')) throw Object.assign(new Error(`--from and --ref cannot start with "-" (got ${url.startsWith('-') ? url : ref})`), { hint: 'Pass a git URL or a folder: --from https://github.com/acme/skills.git --ref main' })
  const tmp = mkdtempSync(join(tmpdir(), 'separe-skills-src-'))
  const r = spawnSync(git, ['-c', 'core.symlinks=false', 'clone', '--quiet', '--depth', '1', '--branch', ref, '--', url, tmp], { encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  if (r.status !== 0) {
    rmSync(tmp, { recursive: true, force: true })
    const why = (r.stderr || r.error?.message || '').trim().split('\n').at(-1)
    throw Object.assign(new Error(`Could not clone ${url} at ${ref}: ${why}`), { hint: `Check the ref (--ref main for the latest mirror) and your git access to ${from === 'github' ? SKILLS_REPO : url} (gh auth setup-git configures GitHub credentials for git). Without network: --from package.` })
  }
  return { dir: join(tmp, 'skills'), label: `${url}#${ref}`, mirroredFrom: mirrorVersion(tmp), cleanup: () => rmSync(tmp, { recursive: true, force: true }) }
}

/** The separe version a separe-skills tree was mirrored from (its skills.json), if any. */
function mirrorVersion(root: string): string | undefined {
  try { return (JSON.parse(readFileSync(join(root, 'skills.json'), 'utf8')) as { version?: string }).version } catch { return undefined }
}

const minorOf = (v: string) => v.split('.').slice(0, 2).join('.')

export interface PluginSkillInfo { name: string; description: string; audience: SkillAudience; plugin: string; files: string[] }

/** TES-327: the skills of the plugins that are on in a Separe server (GET /v1/skills lists them with `plugin`). */
export async function listServerPluginSkills(r: Remote): Promise<PluginSkillInfo[]> {
  const body = await remoteJson<{ skills?: { name?: unknown; description?: unknown; audience?: unknown; plugin?: unknown; files?: unknown }[] }>(r, 'GET', '/v1/skills')
  return (Array.isArray(body.skills) ? body.skills : []).filter((s) => typeof s.plugin === 'string' && typeof s.name === 'string').map((s) => ({
    name: s.name as string, description: String(s.description ?? ''), audience: s.audience === 'client' ? 'client' : 'server', plugin: s.plugin as string,
    files: Array.isArray(s.files) ? s.files.filter((f): f is string => typeof f === 'string' && f.endsWith('.md')) : ['SKILL.md'],
  }))
}

/**
 * The Markdown files of a plugin skill as the server serves them, with links to the skill's own files
 * (`separe://skill/<name>/<file>`, for agents reading over MCP) made relative again for a copy in a repository.
 */
export async function fetchPluginSkill(r: Remote, s: PluginSkillInfo): Promise<{ file: string; text: string }[]> {
  const out: { file: string; text: string }[] = []
  for (const file of s.files) {
    const path = file === 'SKILL.md' ? `/v1/skills/${encodeURIComponent(s.name)}` : `/v1/skills/${encodeURIComponent(s.name)}/files/${file.split('/').map(encodeURIComponent).join('/')}`
    const text = await (await remoteFetch(r, 'GET', path, { headers: { accept: 'text/markdown' } })).text()
    const own = `](separe://skill/${s.name}/`
    out.push({ file, text: text.split(own).map((part, i) => {
      if (i === 0) return part
      const end = part.search(/[)#\s]/)
      const target = end < 0 ? part : part.slice(0, end)
      return `](${posix.relative(posix.dirname(file), target) || target}${end < 0 ? '' : part.slice(end)}`
    }).join('') })
  }
  return out
}

/** The server of `--plugins`: --url, else SEPARE_URL (a stored login of that server adds its token). */
function pluginsRemote(values: Record<string, unknown>, fetchImpl?: FetchLike): Remote {
  const r = resolveRemote({ values, envOrder: { url: ['SEPARE_URL'], token: ['SEPARE_TOKEN'] }, fetch: fetchImpl })
  if (!r) throw new CliError('--plugins needs a Separe server', { code: 'bad_request', hint: 'Pass --url https://cms.example.com (or set SEPARE_URL): the skills of the plugins that are on there are installed' })
  return r
}

export async function skillsCli(argv: string[], out: (s: string) => void = writeOut, deps: { fetch?: FetchLike } = {}): Promise<number> {
  const print = (s = '') => out(reflow(s, outWidth()) + '\n') // TES-811: wrapped to the terminal
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: { dir: { type: 'string' }, force: { type: 'boolean' }, json: { type: 'boolean' }, audience: { type: 'string' }, from: { type: 'string' }, ref: { type: 'string' }, plugins: { type: 'boolean' }, url: { type: 'string' }, help: { type: 'boolean', short: 'h' } } })
  } catch (e) { printError(e, { print: (l) => writeErr(`${l}\n`) }); return 1 }
  const { values, positionals } = parsed
  const [sub, ...names] = positionals
  if (values.help || !sub) { print(formatHelp(USAGE)); return values.help ? 0 : 1 }
  const audience = values.audience ?? (sub === 'list' ? 'all' : 'client')
  if (audience !== 'all' && !(AUDIENCES as readonly string[]).includes(audience)) { printError(new CliError(`--audience must be client, server or all (got "${audience}")`, { code: 'bad_flag', hint: 'separe skills list --audience client' }), { print: (l) => writeErr(`${l}\n`) }); return 1 }
  let source: SkillsSource | undefined
  try {
    if (values.url && !values.plugins) throw new CliError('--url goes with --plugins', { code: 'bad_request', hint: 'separe skills install --plugins --url https://cms.example.com' })
    const remote = values.plugins ? pluginsRemote(values, deps.fetch) : null
    const pluginSkills = remote ? await listServerPluginSkills(remote) : []
    if (sub === 'list') {
      const skills = [...listSkills().filter((s) => audience === 'all' || s.audience === audience), ...pluginSkills]
      if (values.json) print(JSON.stringify(skills, null, 2))
      // TES-811: one row per skill, the first sentence of its description (the whole one with --json), cut at the edge
      else printTable(skills.map((s) => [s.name, s.audience, `${'plugin' in s ? `(plugin ${s.plugin}) ` : ''}${firstSentence(s.description)}`]), { header: ['SKILL', 'AUDIENCE', 'WHAT IT IS FOR'], print: (l) => out(`${l}\n`) })
      return 0
    }
    if (sub === 'install') {
      const from = values.from ?? 'package'
      if (from !== 'package') source = resolveSkillsSource(from, values.ref)
      else if (values.ref) throw Object.assign(new Error('--ref needs --from github or a git URL'), { hint: 'The package skills are the ones of this version.' })
      const dir = resolve(values.dir ?? '.claude/skills')
      // Names may pick plugin skills (with --plugins); the others go to the package's (or --from) skills.
      const pluginNames = names.filter((n) => pluginSkills.some((s) => s.name === n))
      const coreNames = names.filter((n) => !pluginNames.includes(n))
      const results: InstallResult[] = names.length && !coreNames.length ? [] : installSkills(dir, { names: coreNames, force: values.force, audience: audience as SkillAudience | 'all', ...(source ? { dir: source.dir, raw: true } : {}) })
      for (const s of pluginSkills.filter((x) => !names.length || pluginNames.includes(x.name))) {
        if (results.some((r) => r.name === s.name)) continue // a core skill of that name wins
        results.push(writeSkill(dir, s, await fetchPluginSkill(remote!, s), values.force))
      }
      const warning = source?.mirroredFrom && minorOf(source.mirroredFrom) !== minorOf(VERSION) ? `skills mirrored from separe ${source.mirroredFrom}, but this package is ${VERSION}: pass --ref v${VERSION}, or update the package` : undefined
      if (values.json) print(JSON.stringify({ dir, from: source?.label ?? 'package', ...(warning ? { warning } : {}), results }, null, 2))
      else {
        for (const r of results) print(`${r.status === 'skipped' ? '✖' : '✓'} ${r.status.padEnd(9)} ${r.name}${r.plugin ? ` (plugin ${r.plugin})` : ''}${r.reason ? `: ${r.reason}` : ''}`)
        if (!results.length) print(`No ${audience} skills in ${source?.label ?? 'this package'}.`)
        print(`\n${plural(results.filter((r) => r.status === 'installed' || r.status === 'updated').length, 'skill')} written to ${dir}${source ? ` from ${source.label}` : ''}`)
        if (warning) print(`! ${warning}`)
      }
      return results.some((r) => r.status === 'skipped') ? 1 : 0
    }
    printError(new CliError(`Unknown command: separe skills ${sub}`, { code: 'unknown_command', hint: `separe skills --help shows the subcommands and options` }), { print: (l) => writeErr(`${l}\n`) })
    return 1
  } catch (e) {
    printError(e, { print: (l) => writeErr(`${l}\n`) })
    return 1
  } finally {
    source?.cleanup()
  }
}
