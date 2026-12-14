// SPDX-License-Identifier: MIT

// AA (0.21): `separe doctor` in a website or plugin repository (the client CLI), and `separe doctor --url <server>` on a
// server: checks the way from this machine to a running Separe server, with nothing but HTTP. The server's own
// checks (database, storage, email, backups) are `separe doctor` where the server is installed (src/cli/doctor.ts).
//   separe doctor [--url <server>] [--project <id>] [--token <token>] [--dataset <name>] [--json]
// Exit code 1 when a check fails (with --strict also on warnings).
import { parseArgs } from './args.ts'
import type { CheckResult, DoctorArea } from '../../src/setup/doctor-checks.ts'
import { c, sym, out as ttyOut, setColor, pad, banner, printError, reflow, outWidth, tint, plural } from './tty.ts'
import { str } from './args.ts'
import { siteRemote, remoteJson, loadSiteConfig, type FetchLike } from './remote.ts'
import { VERSION } from './version.ts'
import { helpText } from './help.ts'

/** TES-811: URLs in the brand colour (the lines are wrapped where they are printed). */
const out = (line = '') => ttyOut(tint(line))

export interface RemoteDoctorReport {
  ok: boolean
  version: string
  url?: string
  project?: string
  summary: Record<CheckResult['status'], number>
  checks: CheckResult[]
}

/** TES-750: each remote check's area, the ids the server's own doctor groups its checks by (DOCTOR_AREAS). */
const REMOTE_AREAS: Record<string, DoctorArea> = { config: 'configuration', server: 'network', version: 'version', project: 'configuration', query: 'database', project_host: 'network' }

/** The checks, in order: config, server, version, project, query, project_host. Each later one is skipped when its input is missing. */
export async function runRemoteDoctor(values: Record<string, unknown>, deps: { fetch?: FetchLike; cwd?: string; env?: Record<string, string | undefined> } = {}): Promise<RemoteDoctorReport> {
  const checks: CheckResult[] = []
  const add = (id: string, title: string, status: CheckResult['status'], message: string, hint?: string, details?: Record<string, unknown>) => { checks.push({ id, title, area: REMOTE_AREAS[id], status, message, ...(hint ? { hint } : {}), ...(details ? { details } : {}) }) }

  // 1. The site config: optional, but when it exists it must load (it names the server and the project).
  let cfg: Awaited<ReturnType<typeof loadSiteConfig>>
  try {
    cfg = await loadSiteConfig(values, deps.cwd ?? process.cwd())
    if (cfg) add('config', 'Site config', 'ok', `${cfg.file}${cfg.config.schema ? ' (with a schema)' : ''}`)
    else add('config', 'Site config', 'skip', 'No separe.config.* here (flags and environment variables only)')
  } catch (e) {
    add('config', 'Site config', 'fail', (e as Error).message, (e as { hint?: string }).hint)
  }
  const remote = siteRemote(values, cfg, { read: true, env: deps.env, fetch: deps.fetch })

  // 2. The server answers /healthz.
  let serverVersion: string | undefined
  if (!remote) add('server', 'Server', 'fail', 'No server URL', 'Pass --url <server>, set SEPARE_URL, or api.url in separe.config.ts')
  else {
    try {
      const h = await remoteJson<{ ok?: boolean; database?: string; version?: string }>(remote, 'GET', '/healthz')
      serverVersion = h.version
      const engine = h.database === 'sqlite' ? 'SQLite' : h.database === 'postgres' ? 'PostgreSQL' : h.database ?? 'unknown'
      if (h.ok) add('server', 'Server', 'ok', `${remote.url} (Separe ${h.version ?? '?'}, ${engine} database)`)
      else add('server', 'Server', 'fail', `${remote.url} answers but is not healthy`, 'Run `separe doctor` on the server')
    } catch (e) {
      add('server', 'Server', 'fail', (e as Error).message, (e as { hint?: string }).hint ?? 'Check the URL and that the server runs')
    }
  }

  // 3. The separe package and the server are the same minor version (the SDK and the API change together).
  const minor = (v: string) => v.split('.').slice(0, 2).join('.')
  if (!serverVersion) add('version', 'Versions', 'skip', `separe ${VERSION} (server version unknown)`)
  else if (minor(serverVersion) === minor(VERSION)) add('version', 'Versions', 'ok', `separe ${VERSION} and server ${serverVersion}`)
  else add('version', 'Versions', 'warn', `separe ${VERSION} talks to server ${serverVersion}`, `Install the matching client: npm install separe@${minor(serverVersion)}`)

  // 4. The project exists and the token may read it.
  const project = remote?.project
  if (!remote || !serverVersion) add('project', 'Project', 'skip', 'Needs a reachable server')
  else if (!project) add('project', 'Project', 'warn', 'No project', 'Pass --project <id>, set SEPARE_PROJECT_ID, or projectId in separe.config.ts')
  else {
    try {
      const s = await remoteJson<{ version?: number; owner?: string; schema?: { types?: unknown[] } }>(remote, 'GET', `/v1/projects/${encodeURIComponent(project)}/schema`, { authHint: 'Reading the project needs a token with content:read' })
      add('project', 'Project', 'ok', `${project}: schema version ${s.version ?? '?'}, ${plural(s.schema?.types?.length ?? 0, 'type')}, owner ${s.owner ?? '?'}${remote.token ? '' : ' (no token)'}`)
    } catch (e) {
      const err = e as { status?: number; message: string; hint?: string }
      add('project', 'Project', 'fail', err.message, err.hint ?? (err.status === 404 ? 'Check the project id' : undefined))
    }
  }

  // 5. A GROQ query on the dataset (what a website does on every request).
  const dataset = str(values.dataset) ?? (deps.env ?? process.env).SEPARE_DATASET ?? 'production'
  if (checks.at(-1)?.status !== 'ok' || !remote || !project) add('query', 'Query', 'skip', 'Needs a readable project')
  else {
    try {
      const r = await remoteJson<{ result?: unknown; ms?: number }>(remote, 'POST', `/p/${encodeURIComponent(project)}/v1/data/query/${encodeURIComponent(dataset)}`, { body: { query: 'count(*)', perspective: 'published' } })
      add('query', 'Query', 'ok', `${dataset}: ${plural(Number(r.result), 'published document')}`)
    } catch (e) {
      add('query', 'Query', 'fail', `${dataset}: ${(e as Error).message}`, (e as { hint?: string }).hint ?? 'A private dataset needs a token with content:read')
    }
  }

  // 6. TES-417: the project host (<projectId>.<base>/v1/…), when the server has a base domain. The same query through it.
  if (checks.at(-1)?.status !== 'ok' || !remote || !project) add('project_host', 'Project host', 'skip', 'Needs a working query')
  else {
    try {
      const info = await remoteJson<{ api?: { projectHost?: { origin: string; url: string } | null } }>(remote, 'GET', `/v1/projects/${encodeURIComponent(project)}`)
      const host = info.api?.projectHost
      if (!host) add('project_host', 'Project host', 'skip', 'The server has no base domain (project hosts are off)')
      else {
        try {
          const r = await remoteJson<{ result?: unknown }>({ ...remote, url: host.origin }, 'POST', `/v1/data/query/${encodeURIComponent(dataset)}`, { body: { query: 'count(*)', perspective: 'published' } })
          add('project_host', 'Project host', 'ok', `${host.url} answers (${plural(Number(r.result), 'published document')}); websites may use createClient({ useProjectHostname: true })`)
        } catch (e) {
          add('project_host', 'Project host', 'warn', `${host.url}: ${(e as Error).message}`, 'Check the wildcard DNS record of the base domain and its certificate (separe doctor on the server); the site address keeps working')
        }
      }
    } catch (e) {
      add('project_host', 'Project host', 'skip', `Not checked: ${(e as Error).message}`)
    }
  }

  const summary = { ok: 0, warn: 0, fail: 0, skip: 0 } as Record<CheckResult['status'], number>
  for (const ch of checks) summary[ch.status]++
  return { ok: summary.fail === 0, version: VERSION, ...(remote ? { url: remote.url } : {}), ...(project ? { project } : {}), summary, checks }
}

export async function remoteDoctorCli(argv: string[], deps: { fetch?: FetchLike; cwd?: string } = {}): Promise<number> {
  let v: Record<string, string | boolean | undefined>
  try {
    v = parseArgs({ args: argv, strict: true, allowPositionals: false, options: {
      help: { type: 'boolean', short: 'h' }, json: { type: 'boolean' }, strict: { type: 'boolean' }, 'no-color': { type: 'boolean' },
      url: { type: 'string' }, project: { type: 'string' }, token: { type: 'string' }, dataset: { type: 'string' }, config: { type: 'string' },
    } }).values as Record<string, string | boolean | undefined>
  } catch (e) { printError(e); return 2 }
  if (v.help) { console.log(helpText('doctor --url')); return 0 }
  if (v['no-color']) setColor(false)
  const report = await runRemoteDoctor(v, deps)
  const failed = report.summary.fail > 0 || (!!v.strict && report.summary.warn > 0)
  if (v.json) { console.log(JSON.stringify(report, null, 2)); return failed ? 1 : 0 }
  const where = `remote${report.url ? ` · ${report.url}` : ''}`
  printChecks(report, `doctor · ${where}`, `separe ${report.version} · ${where}`)
  return failed ? 1 : 0
}

/**
 * TES-750: a doctor report in the terminal, the same for `separe doctor` on a server (src/cli/doctor.ts) and the
 * remote one: the banner, one line per check (the hint under it when it warns or fails), the summary.
 */
export function printChecks(report: { version: string; checks: CheckResult[]; summary: Record<CheckResult['status'], number> }, title: string, plain: string): void {
  out('')
  out(banner(report.version, title, { compact: true }) ?? `  ${c.bold('Separe doctor')} ${c.dim(plain)}`)
  out('')
  const w = Math.max(...report.checks.map((x) => x.title.length))
  const icon = (s: CheckResult['status']) => (s === 'ok' ? sym.ok() : s === 'warn' ? sym.warn() : s === 'fail' ? sym.fail() : sym.skip())
  for (const ch of report.checks) {
    const msg = ch.status === 'fail' ? c.red(ch.message) : ch.status === 'warn' ? c.yellow(ch.message) : ch.status === 'skip' ? c.dim(ch.message) : ch.message
    // TES-811: wrapped to the terminal, the message and the hint under the message column
    out(reflow(`  ${icon(ch.status)} ${pad(c.bold(ch.title), w)}  ${msg}`, outWidth()))
    if (ch.hint && (ch.status === 'warn' || ch.status === 'fail')) out(reflow(`    ${' '.repeat(w)}  ${c.dim('→ ' + ch.hint)}`, outWidth()))
  }
  const s = report.summary
  out('')
  out(`  ${s.fail ? c.red(c.bold(`${s.fail} failed`)) : c.green(c.bold('No failures'))}${c.dim(` · ${s.ok} ok · ${s.warn} warning${s.warn === 1 ? '' : 's'} · ${s.skip} skipped`)}`)
  out('')
}
