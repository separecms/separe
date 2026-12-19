// SPDX-License-Identifier: MIT

// TES-344: `separe agents mcp` adds the Separe MCP server (<instance>/mcp) to the coding agents on this machine,
// like `sanity mcp configure`. Only the URL is written: every supported client does OAuth (dynamic client
// registration + PKCE) against the server on first use, so no secret ever lands in a config file.
//
//   Claude Code   user: `claude mcp add --transport http --scope user <name> <url>` (its CLI owns ~/.claude.json)
//                 project: .mcp.json
//   Cursor        user: ~/.cursor/mcp.json · project: .cursor/mcp.json            { mcpServers: { name: { type, url } } }
//   VS Code       user: <Code user dir>/mcp.json · project: .vscode/mcp.json       { servers: { name: { type, url } } }
//   Codex CLI     user: $CODEX_HOME/config.toml (~/.codex) · no project scope     [mcp_servers.name] url = "…"
//   Gemini CLI    user: ~/.gemini/settings.json · project: .gemini/settings.json  { mcpServers: { name: { httpUrl } } }
//   OpenCode      user: ~/.config/opencode/opencode.json · project: opencode.json { mcp: { name: { type: remote, url } } }
//   Windsurf      user: ~/.codeium/windsurf/mcp_config.json                       { mcpServers: { name: { serverUrl } } }
//
// Rules: a client is configured only when it is installed (its config folder exists, or --client names it; --client all
// names every one). TES-875: with --scope project, which writes into the repository, a client counts as installed only
// when the repository already has its project config, or its program is on PATH (macOS: or its app is installed); a
// config folder left in the home is not enough. Other
// servers in a file are never touched; an entry of the same name with another URL is a conflict (left alone unless
// --force); files that are not plain JSON (comments) are skipped with the line to add by hand; --dry-run writes nothing.
// This module stays free of server code (the separe package ships it).
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, delimiter } from 'node:path'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'

export type McpScope = 'user' | 'project'
export type McpClientId = 'claude-code' | 'cursor' | 'vscode' | 'codex' | 'gemini' | 'opencode' | 'windsurf'
export const MCP_CLIENTS: McpClientId[] = ['claude-code', 'cursor', 'vscode', 'codex', 'gemini', 'opencode', 'windsurf']

export interface ConfigureOptions {
  /** The MCP endpoint, e.g. https://cms.example.com/mcp */
  mcpUrl: string
  /** Server name in the client configs (default "separe"). */
  name?: string
  scope?: McpScope
  /** Configure these clients (default: every detected one). */
  clients?: McpClientId[]
  dryRun?: boolean
  /** Replace an entry of the same name that points elsewhere. */
  force?: boolean
  /** The environment (HOME, XDG_CONFIG_HOME, APPDATA, CODEX_HOME, PATH). */
  env?: Record<string, string | undefined>
  /** The operating system (default: this one; tests). */
  platform?: NodeJS.Platform
  /** The project folder for --scope project. */
  cwd?: string
  /** Runs the Claude Code CLI (tests replace it). */
  run?: (cmd: string, args: string[]) => { status: number | null; stdout: string; stderr: string }
}

export interface ConfigureResult {
  client: McpClientId
  label: string
  scope: McpScope
  /** The file written, or the command run (Claude Code, user scope). */
  target: string
  status: 'added' | 'updated' | 'unchanged' | 'conflict' | 'skipped' | 'planned'
  detail?: string
}

interface Ctx { home: string; env: Record<string, string | undefined>; cwd: string; platform: NodeJS.Platform }

const LABELS: Record<McpClientId, string> = { 'claude-code': 'Claude Code', cursor: 'Cursor', vscode: 'VS Code', codex: 'Codex CLI', gemini: 'Gemini CLI', opencode: 'OpenCode', windsurf: 'Windsurf' }

function vscodeUserDir(x: Ctx): string {
  if (x.platform === 'darwin') return join(x.home, 'Library', 'Application Support', 'Code', 'User')
  if (x.platform === 'win32') return join(x.env.APPDATA || join(x.home, 'AppData', 'Roaming'), 'Code', 'User')
  return join(x.env.XDG_CONFIG_HOME || join(x.home, '.config'), 'Code', 'User')
}
const xdg = (x: Ctx) => x.env.XDG_CONFIG_HOME || join(x.home, '.config')

/** The JSON shape each client uses: the map that holds the servers and the entry for one URL. */
interface JsonClient {
  kind: 'json'
  /** The folder whose existence means "installed". */
  home(x: Ctx): string
  user(x: Ctx): string
  project?(x: Ctx): string
  key: string
  entry(url: string): Record<string, unknown>
  /** The URL inside an existing entry. */
  urlOf(e: Record<string, unknown>): unknown
}

const JSON_CLIENTS: Record<Exclude<McpClientId, 'claude-code' | 'codex'>, JsonClient> = {
  cursor: { kind: 'json', home: (x) => join(x.home, '.cursor'), user: (x) => join(x.home, '.cursor', 'mcp.json'), project: (x) => join(x.cwd, '.cursor', 'mcp.json'), key: 'mcpServers', entry: (url) => ({ type: 'http', url }), urlOf: (e) => e.url },
  vscode: { kind: 'json', home: vscodeUserDir, user: (x) => join(vscodeUserDir(x), 'mcp.json'), project: (x) => join(x.cwd, '.vscode', 'mcp.json'), key: 'servers', entry: (url) => ({ type: 'http', url }), urlOf: (e) => e.url },
  gemini: { kind: 'json', home: (x) => join(x.home, '.gemini'), user: (x) => join(x.home, '.gemini', 'settings.json'), project: (x) => join(x.cwd, '.gemini', 'settings.json'), key: 'mcpServers', entry: (url) => ({ httpUrl: url }), urlOf: (e) => e.httpUrl ?? e.url },
  opencode: { kind: 'json', home: (x) => join(xdg(x), 'opencode'), user: (x) => join(xdg(x), 'opencode', 'opencode.json'), project: (x) => join(x.cwd, 'opencode.json'), key: 'mcp', entry: (url) => ({ type: 'remote', url, enabled: true }), urlOf: (e) => e.url },
  windsurf: { kind: 'json', home: (x) => join(x.home, '.codeium', 'windsurf'), user: (x) => join(x.home, '.codeium', 'windsurf', 'mcp_config.json'), key: 'mcpServers', entry: (url) => ({ serverUrl: url }), urlOf: (e) => e.serverUrl ?? e.url },
}

const codexHome = (x: Ctx) => x.env.CODEX_HOME || join(x.home, '.codex')
const claudeJson = (x: Ctx) => join(x.home, '.claude.json')

/** Is the program on PATH? */
function onPath(cmd: string, x: Ctx): boolean {
  const exts = x.platform === 'win32' ? ['.cmd', '.exe', ''] : ['']
  return (x.env.PATH ?? '').split(delimiter).filter(Boolean).some((d) => exts.some((e) => existsSync(join(d, cmd + e))))
}

/** Clients that look installed on this machine (for --scope project: used in this repository, see usedHere). */
export function detectClients(opts: { env?: Record<string, string | undefined>; cwd?: string; scope?: McpScope; platform?: NodeJS.Platform } = {}): McpClientId[] {
  const x = ctxOf(opts)
  return MCP_CLIENTS.filter((id) => (opts.scope === 'project' ? usedHere(id, x) : installed(id, x)))
}

function installed(id: McpClientId, x: Ctx): boolean {
  if (id === 'claude-code') return onPath('claude', x) || existsSync(claudeJson(x)) || existsSync(join(x.home, '.claude'))
  if (id === 'codex') return existsSync(codexHome(x)) || onPath('codex', x)
  return existsSync(JSON_CLIENTS[id].home(x))
}

/** TES-875: the program and the macOS app of each client with a project config. */
const PROGRAMS: Partial<Record<McpClientId, { bin: string; app?: string }>> = {
  'claude-code': { bin: 'claude' }, cursor: { bin: 'cursor', app: 'Cursor.app' }, vscode: { bin: 'code', app: 'Visual Studio Code.app' },
  gemini: { bin: 'gemini' }, opencode: { bin: 'opencode' },
}
/** The repository files that show a client is used here (its project config, or its folder). */
const PROJECT_MARKS: Partial<Record<McpClientId, string[]>> = {
  'claude-code': ['.mcp.json', '.claude'], cursor: ['.cursor'], vscode: ['.vscode'], gemini: ['.gemini'], opencode: ['opencode.json', '.opencode'],
}
/**
 * TES-875: is the client used in this repository (--scope project)? Its project config or folder is in the repository,
 * or its program is on PATH, or (macOS) its app is installed. Clients without a project config (Codex CLI, Windsurf)
 * count as for the user scope, so the result says to use --scope user.
 */
function usedHere(id: McpClientId, x: Ctx): boolean {
  const prog = PROGRAMS[id]
  if (!prog) return installed(id, x)
  if ((PROJECT_MARKS[id] ?? []).some((f) => existsSync(join(x.cwd, f)))) return true
  if (onPath(prog.bin, x)) return true
  return x.platform === 'darwin' && !!prog.app && [join('/Applications', prog.app), join(x.home, 'Applications', prog.app)].some((a) => existsSync(a))
}

function ctxOf(opts: { env?: Record<string, string | undefined>; cwd?: string; platform?: NodeJS.Platform }): Ctx {
  const env = opts.env ?? process.env
  return { env, home: env.HOME || env.USERPROFILE || homedir(), cwd: opts.cwd ?? process.cwd(), platform: opts.platform ?? process.platform }
}

/** Writes `text` atomically, keeping the file's mode (new files: 0600 in the user's home, 0644 in a project). */
function writeAtomic(file: string, text: string, scope: McpScope) {
  mkdirSync(dirname(file), { recursive: true })
  const mode = existsSync(file) ? statSync(file).mode & 0o777 : scope === 'user' ? 0o600 : 0o644
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  writeFileSync(tmp, text, { mode })
  renameSync(tmp, file)
  if (process.platform !== 'win32') chmodSync(file, mode)
}

/** Adds the entry to a JSON config file without touching anything else in it. */
function configureJson(c: JsonClient, id: McpClientId, file: string, o: Required<Pick<ConfigureOptions, 'mcpUrl' | 'name'>> & ConfigureOptions, scope: McpScope): ConfigureResult {
  const base = { client: id, label: LABELS[id], scope, target: file }
  let data: Record<string, any> = {}
  if (existsSync(file)) {
    const text = readFileSync(file, 'utf8')
    if (text.trim()) {
      try { data = JSON.parse(text) } catch {
        return { ...base, status: 'skipped', detail: `not plain JSON (comments?); add this under "${c.key}" by hand: ${JSON.stringify({ [o.name]: c.entry(o.mcpUrl) })}` }
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) return { ...base, status: 'skipped', detail: 'the file is not a JSON object' }
    }
  }
  const servers = data[c.key]
  if (servers !== undefined && (typeof servers !== 'object' || servers === null || Array.isArray(servers))) return { ...base, status: 'skipped', detail: `"${c.key}" is not an object` }
  const existing = servers?.[o.name]
  let status: ConfigureResult['status'] = 'added'
  if (existing) {
    if (c.urlOf(existing) === o.mcpUrl) return { ...base, status: 'unchanged' }
    if (!o.force) return { ...base, status: 'conflict', detail: `"${o.name}" already points at ${String(c.urlOf(existing))}; pass --name <other> to add another server, or --force to replace it` }
    status = 'updated'
  }
  if (o.dryRun) return { ...base, status: 'planned', detail: `${status === 'updated' ? 'replace' : 'add'} "${c.key}.${o.name}": ${JSON.stringify(c.entry(o.mcpUrl))}` }
  data[c.key] = { ...(servers ?? {}), [o.name]: c.entry(o.mcpUrl) }
  writeAtomic(file, JSON.stringify(data, null, 2) + '\n', scope)
  return { ...base, status }
}

const tomlString = (s: string) => JSON.stringify(s) // a TOML basic string has JSON's escapes for this alphabet

/** Codex: appends a [mcp_servers.<name>] table; never rewrites existing lines. */
function configureCodex(file: string, o: Required<Pick<ConfigureOptions, 'mcpUrl' | 'name'>> & ConfigureOptions): ConfigureResult {
  const base = { client: 'codex' as const, label: LABELS.codex, scope: 'user' as const, target: file }
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const header = new RegExp(`^\\[mcp_servers\\.(?:${o.name.replace(/[-]/g, '\\-')}|"${o.name}")\\]\\s*$`, 'm')
  const m = header.exec(text)
  if (m) {
    const rest = text.slice(m.index + m[0].length)
    const section = rest.slice(0, /^\[/m.exec(rest)?.index ?? rest.length)
    const url = /^\s*url\s*=\s*"([^"]*)"/m.exec(section)?.[1]
    if (url === o.mcpUrl) return { ...base, status: 'unchanged' }
    return { ...base, status: 'conflict', detail: `[mcp_servers.${o.name}] already exists${url ? ` (url ${url})` : ''}; edit ${file} by hand or pass --name <other>` }
  }
  const block = `${text && !text.endsWith('\n') ? '\n' : ''}${text ? '\n' : ''}[mcp_servers.${o.name}]\nurl = ${tomlString(o.mcpUrl)}\n`
  if (o.dryRun) return { ...base, status: 'planned', detail: `append ${block.trim().replace(/\n/g, ' · ')}` }
  writeAtomic(file, text + block, 'user')
  return { ...base, status: 'added', detail: `sign in with: codex mcp login ${o.name}` }
}

/** A URL that is safe as a bare cmd.exe argument: no quotes, spaces or shell operators. */
export const SHELL_SAFE_URL = /^https?:\/\/[A-Za-z0-9._~:/?#[\]@=,+-]+$/

/** Claude Code, user scope: its own CLI (it owns ~/.claude.json, which it rewrites while running). */
function configureClaudeUser(x: Ctx, o: Required<Pick<ConfigureOptions, 'mcpUrl' | 'name'>> & ConfigureOptions): ConfigureResult {
  const args = ['mcp', 'add', '--transport', 'http', '--scope', 'user', o.name, o.mcpUrl]
  const base = { client: 'claude-code' as const, label: LABELS['claude-code'], scope: 'user' as const, target: `claude ${args.join(' ')}` }
  let existing: unknown
  try { existing = (JSON.parse(readFileSync(claudeJson(x), 'utf8')) as { mcpServers?: Record<string, { url?: string }> }).mcpServers?.[o.name] } catch { /* no file yet */ }
  const url = (existing as { url?: string } | undefined)?.url
  if (existing && url === o.mcpUrl) return { ...base, status: 'unchanged' }
  if (existing && !o.force) return { ...base, status: 'conflict', detail: `"${o.name}" already points at ${url ?? 'another server'}; pass --name <other>, or --force to replace it` }
  if (!onPath('claude', x)) return { ...base, status: 'skipped', detail: `the claude CLI is not on PATH; run: claude ${args.join(' ')}` }
  if (o.dryRun) return { ...base, status: 'planned', detail: existing ? `claude mcp remove --scope user ${o.name}, then add` : undefined }
  // On Windows `claude` is claude.cmd, which only runs through cmd.exe: the URL (the issuer a server reports, a
  // project id) then becomes part of a command line, so anything cmd.exe would interpret (& | < > ^ % " …) is refused.
  if (x.platform === 'win32' && !SHELL_SAFE_URL.test(o.mcpUrl)) return { ...base, status: 'skipped', detail: 'the URL has characters the Windows shell would interpret; add it in Claude Code yourself (claude mcp add --transport http)' }
  const run = o.run ?? ((cmd: string, a: string[]) => { const r = spawnSync(cmd, a, { encoding: 'utf8', env: x.env as NodeJS.ProcessEnv, shell: x.platform === 'win32' }); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? r.error?.message ?? '' } })
  if (existing) run('claude', ['mcp', 'remove', '--scope', 'user', o.name])
  const r = run('claude', args)
  if (r.status !== 0) return { ...base, status: 'skipped', detail: `claude mcp add failed: ${(r.stderr || r.stdout).trim().split('\n').at(-1) ?? ''}` }
  return { ...base, status: existing ? 'updated' : 'added', detail: 'sign in from Claude Code with /mcp' }
}

/** Configures the chosen (or detected) clients. Never throws for one client; each gets a result. */
export function configureMcp(opts: ConfigureOptions): ConfigureResult[] {
  const x = ctxOf(opts)
  const o = { ...opts, name: opts.name ?? 'separe', scope: opts.scope ?? 'user' }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(o.name)) throw Object.assign(new Error(`Invalid server name "${o.name}"`), { hint: 'Use letters, digits, - and _ (default: separe)' })
  const chosen = opts.clients?.length ? opts.clients : MCP_CLIENTS.filter((id) => (o.scope === 'project' ? usedHere(id, x) : installed(id, x)))
  const out: ConfigureResult[] = []
  for (const id of chosen) {
    const label = LABELS[id]
    if (o.scope === 'project') {
      if (id === 'claude-code') { out.push(configureJson({ kind: 'json', home: () => x.cwd, user: () => '', key: 'mcpServers', entry: (url) => ({ type: 'http', url }), urlOf: (e) => e.url }, id, join(x.cwd, '.mcp.json'), o, 'project')); continue }
      const c = id === 'codex' ? undefined : JSON_CLIENTS[id]
      if (!c?.project) { out.push({ client: id, label, scope: 'project', target: '-', status: 'skipped', detail: `${label} has no project-level MCP config; use --scope user` }); continue }
      out.push(configureJson(c, id, c.project(x), o, 'project'))
      continue
    }
    if (id === 'claude-code') out.push(configureClaudeUser(x, o))
    else if (id === 'codex') out.push(configureCodex(join(codexHome(x), 'config.toml'), o))
    else out.push(configureJson(JSON_CLIENTS[id], id, JSON_CLIENTS[id].user(x), o, 'user'))
  }
  return out
}

/** "claude-code,cursor" | "all" → client ids; throws on unknown names. */
export function parseClients(v: string | undefined): McpClientId[] | undefined {
  if (!v) return undefined
  const list = v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).map((s) => (s === 'claude' ? 'claude-code' : s === 'code' || s === 'vs-code' ? 'vscode' : s))
  if (list.includes('all')) return [...MCP_CLIENTS]
  const bad = list.filter((s) => !(MCP_CLIENTS as string[]).includes(s))
  if (bad.length) throw Object.assign(new Error(`Unknown client(s): ${bad.join(', ')}`), { hint: `Clients: ${MCP_CLIENTS.join(', ')}, or all` })
  return list as McpClientId[]
}
