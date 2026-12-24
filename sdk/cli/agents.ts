// SPDX-License-Identifier: MIT

// TES-818: `separe agents [mcp|skills]`: connect the coding agents on this machine to a Separe server.
//   separe agents                 both: <server>/mcp in every agent found (./mcp-configure.ts) and the client skills
//   separe agents mcp             only the MCP server (TES-344, TES-446: --scope project, the repository's projectId)
//   separe agents skills [name …] only the skills (TES-270): this package's client skills, plus (TES-327) the skills of
//                                 the plugins that are on in a known server (--url, SEPARE_URL or the only stored login)
//   separe agents --list          what it would install: the skills and the agents found; nothing is written
// Only the URL is written into an agent's config: each agent signs in with OAuth once per server.
import { resolve } from 'node:path'
import { parseArgs, str } from './args.ts'
import { CliError, printError, writeOut, writeErr, reflow, outWidth, printTable, plural } from './tty.ts'
import { configureMcp, detectClients, parseClients, MCP_CLIENTS, type ConfigureResult } from './mcp-configure.ts'
import { installSkills, listSkills, writeSkill, SKILLS_REPO, type InstallResult } from './skills-lib.ts'
import { resolveSkillsSource, listServerPluginSkills, fetchPluginSkill, firstSentence, minorOf, type PluginSkillInfo, type SkillsSource } from './skills.ts'
import { instanceOf, defaultProject } from './login.ts'
import { storedLogin, listLogins, type FetchLike } from './credentials.ts'
import { resolveRemote, type Remote } from './remote.ts'
import { unknownSubcommand } from './commands.ts'
import { helpText } from './help.ts'
import { VERSION } from './version.ts'

export interface AgentsDeps { env?: Record<string, string | undefined>; cwd?: string; fetch?: FetchLike; print?: (line: string) => void }

export async function agentsCli(argv: string[], deps: AgentsDeps = {}): Promise<number> {
  const env = deps.env ?? process.env
  const cwd = deps.cwd ?? process.cwd()
  const print = deps.print ?? ((l: string) => writeOut(reflow(l, outWidth()) + '\n'))
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      url: { type: 'string' }, client: { type: 'string' }, scope: { type: 'string' }, project: { type: 'string' }, dir: { type: 'string' }, name: { type: 'string' },
      from: { type: 'string' }, list: { type: 'boolean' }, force: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } })
  } catch (e) { printError(e, { print: (l) => writeErr(`${l}\n`) }); return 1 }
  const { values: v, positionals } = parsed
  if (v.help) { print(helpText('agents', { repository: SKILLS_REPO })); return 0 }
  const json = !!v.json
  const fail = (e: unknown) => { const x = e as Error & { hint?: string; code?: string }; printError(x instanceof CliError ? x : new CliError(x.message, { code: x.code, hint: x.hint }), json ? { json: true, print } : { print: (l) => writeErr(`${l}\n`) }); return 1 }
  const [sub, ...names] = positionals
  if (sub && sub !== 'mcp' && sub !== 'skills') return fail(new CliError(unknownSubcommand('agents', sub).message, unknownSubcommand('agents', sub)))
  if (names.length && sub !== 'skills') return fail(new CliError('Skill names go with separe agents skills', { code: 'bad_request', hint: `separe agents skills ${names.join(' ')}` }))
  const doMcp = sub !== 'skills'
  const doSkills = sub !== 'mcp'
  const scope = str(v.scope) ?? 'user'
  if (scope !== 'user' && scope !== 'project') return fail(new CliError(`--scope is user or project (got "${scope}")`, { code: 'bad_flag', hint: 'separe agents --scope project (the repository\'s files)' }))
  const dryRun = !!v['dry-run'] || !!v.list
  let source: SkillsSource | undefined
  try {
    // The server: needed for MCP; for skills it only adds its plugins' skills.
    const server = knownServer(v, env, doMcp)
    const report: { url?: string; project?: string | null; projectFrom?: 'flag' | 'config'; mcp?: ConfigureResult[]; skills?: (InstallResult | { name: string; status: 'planned'; plugin?: string })[]; dir?: string; warnings: string[] } = { warnings: [] }
    if (doMcp) {
      const issuer = storedLogin(server!, env)?.issuer ?? server!
      // TES-446: a repository's connection defaults to its project: --project, else projectId of separe.config.* (project scope).
      const project = await defaultProject(str(v.project), scope, cwd)
      if (project.id && !/^[A-Za-z0-9_-]{1,64}$/.test(project.id)) throw new CliError(`"${project.id}" is not a project id`, { code: 'bad_request', hint: 'Project ids are letters, digits, - and _ (the Studio shows them under Settings › General)' })
      report.url = `${issuer}/mcp${project.id ? `?project=${encodeURIComponent(project.id)}` : ''}`
      report.project = project.id ?? null
      if (project.from) report.projectFrom = project.from
      report.mcp = configureMcp({ mcpUrl: report.url, name: str(v.name), scope, clients: str(v.client) === 'all' ? [...MCP_CLIENTS] : parseClients(str(v.client)), dryRun, force: !!v.force, env, cwd })
    }
    if (doSkills) {
      const dir = resolve(cwd, str(v.dir) ?? '.claude/skills')
      report.dir = dir
      if (str(v.from)) source = resolveSkillsSource(str(v.from)!)
      if (source?.mirroredFrom && minorOf(source.mirroredFrom) !== minorOf(VERSION)) report.warnings.push(`The skills were mirrored from separe ${source.mirroredFrom}, but this package is ${VERSION}: update the package, or pass the matching copy with --from`)
      let plugin: PluginSkillInfo[] = []
      let remote: Remote | null = null
      if (server && !str(v.from)) {
        remote = resolveRemote({ values: { url: server }, envOrder: { url: [], token: ['SEPARE_TOKEN'] }, env, fetch: deps.fetch })
        try { plugin = remote ? await listServerPluginSkills(remote) : [] } catch (e) { report.warnings.push(`The plugin skills of ${server} could not be listed: ${(e as Error).message}`) }
      }
      const packaged = source ? null : listSkills().filter((s) => s.audience === 'client')
      const pluginNames = names.filter((n) => plugin.some((s) => s.name === n))
      const coreNames = names.filter((n) => !pluginNames.includes(n))
      const pick = plugin.filter((s) => !names.length || pluginNames.includes(s.name))
      if (dryRun) {
        const core = packaged ? packaged.filter((s) => !coreNames.length || coreNames.includes(s.name)).map((s) => s.name) : coreNames
        report.skills = [...core.map((name) => ({ name, status: 'planned' as const })), ...pick.map((s) => ({ name: s.name, status: 'planned' as const, plugin: s.plugin }))]
      } else {
        const results: InstallResult[] = names.length && !coreNames.length ? [] : installSkills(dir, { names: coreNames, force: !!v.force, audience: source ? 'all' : 'client', ...(source ? { dir: source.dir, raw: true } : {}) })
        for (const s of pick) {
          if (results.some((r) => r.name === s.name)) continue // a core skill of that name wins
          results.push(writeSkill(dir, s, await fetchPluginSkill(remote!, s), !!v.force))
        }
        report.skills = results
      }
      if (v.list && !json) {
        const rows = [...(packaged ?? []).map((s) => [s.name, 'separe', firstSentence(s.description)]), ...plugin.map((s) => [s.name, `plugin ${s.plugin}`, firstSentence(s.description)])]
        if (rows.length) { print('Skills'); printTable(rows, { header: ['SKILL', 'FROM', 'WHAT IT IS FOR'], print: (l) => print(l) }) }
      }
    }
    if (json) { print(JSON.stringify({ dryRun, scope, ...report }, null, 2)); return exitOf(report) }
    if (v.list && doMcp) {
      const found = detectClients({ env, cwd, scope })
      print(`\nAgents found: ${found.length ? found.join(', ') : 'none'}${found.length ? '' : ' (name one with --client; all: every agent)'}`)
    }
    if (report.mcp) printConfigure(report.mcp, print, report.project ?? undefined, scope)
    if (report.skills && !v.list) {
      for (const r of report.skills) print(`${r.status === 'skipped' ? '✖' : r.status === 'planned' ? '→' : '✓'} skill ${r.name}${r.plugin ? ` (plugin ${r.plugin})` : ''}: ${r.status}${'reason' in r && r.reason ? ` (${r.reason})` : ''}`)
      if (!dryRun) print(`\n${report.skills.some((r) => r.status === 'skipped') ? '!' : '✓'} ${plural(report.skills.filter((r) => r.status === 'installed' || r.status === 'updated').length, 'skill')} written to ${report.dir}${source ? ` from ${source.label}` : ''}`)
    }
    for (const w of report.warnings) writeErr(`! ${w}\n`)
    if (dryRun) print('\nNothing was written.')
    else if (report.mcp?.some((r) => r.status === 'added' || r.status === 'updated')) print('\nEach agent asks you to sign in to Separe (OAuth) the first time it uses the server.')
    return exitOf(report)
  } catch (e) {
    return fail(e)
  } finally {
    source?.cleanup()
  }
}

const exitOf = (r: { mcp?: ConfigureResult[]; skills?: { status: string }[] }) => r.mcp?.some((x) => x.status === 'conflict') || r.skills?.some((x) => x.status === 'skipped') ? 1 : 0

/** The server: --url, SEPARE_URL or the only stored login. Required for MCP; for skills, none means no plugin skills. */
function knownServer(v: { url?: unknown }, env: Record<string, string | undefined>, required: boolean): string | null {
  if (required) return instanceOf(v, env)
  if (typeof v.url === 'string' && v.url) return instanceOf(v, env)
  if (env.SEPARE_URL) return instanceOf(v, env)
  const all = listLogins(env)
  return all.length === 1 ? all[0].url : null
}

function printConfigure(results: ConfigureResult[], print: (l: string) => void, project?: string, scope = 'user') {
  if (!results.length) {
    // TES-875: the project scope writes only for the agents this repository uses (their config here, or their program).
    print(scope === 'project'
      ? 'No coding agent found for this repository (no .mcp.json, .cursor, .vscode, .gemini or opencode.json here, and no claude, cursor, code, gemini or opencode program). Name one with --client, or --client all for every agent.'
      : 'No coding agent found (Claude Code, Cursor, VS Code, Codex CLI, Gemini CLI, OpenCode, Windsurf). Name one with --client, or --client all.')
    return
  }
  if (project) print(`Default project: ${project}. Tools act there unless the agent names another project.`)
  const mark = { added: '✓', updated: '✓', unchanged: '·', planned: '→', conflict: '✖', skipped: '!' } as const
  for (const r of results) print(`${mark[r.status]} ${r.label.padEnd(12)} ${r.status.padEnd(9)} ${r.target}${r.detail ? `\n    ${r.detail}` : ''}`)
}
