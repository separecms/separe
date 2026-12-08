// SPDX-License-Identifier: MIT

// TES-517 (B16): `separe api <METHOD> <path>`, like `gh api`: one command for every HTTP route, instead of a CLI
// command per route. Remote over HTTP in the CLI's one target order (sdk/cli/remote.ts), or, in the server CLI
// without --url, in-process on this machine's data directory as the instance admin (the same routes and checks).
import { readFileSync } from 'node:fs'
import { parseArgs, str, jsonArg, writeOut } from './args.ts'
import { CliError, printError } from './tty.ts'
import { siteRemote, remoteFetch, remoteProject, localApi, loadSiteConfig, type ApiTargetDeps } from './remote.ts'

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

const HELP = `Call the HTTP API

  separe api <METHOD> <path> [--data <JSON | @file.json | ->] [--query key=value …] [--out <file>] [--json]

  <METHOD>  GET, POST, PUT, PATCH or DELETE
  <path>    /v1/…  or  /p/…        an absolute route; {project} (or :projectId, :pid) stands for the project id
            members, email/messages a path without a leading slash is under /v1/projects/<project>/
            content routes (documents, queries, history, assets) are under /p/{project}/v1/: pass them absolute
  --data    the JSON body: inline, @file.json, or - to read standard input
  --query   a query parameter; repeat it (a ?query in the path works too)
  --out     write the answer to a file instead of standard output
  --json    print an error answer as the server's JSON ({ error: { code, message, details, hint } })

  The answer is printed as JSON (other content types as they come). An error answer exits 1 and prints
  the server's code, message, details (one line per validation issue) and hint.

Examples:
  separe api GET members
  separe api GET email/messages --query status=failed --query pageSize=20
  separe api PATCH automations/weekly-digest --data '{"enabled": true}'
  separe api GET /p/{project}/v1/data/integrity/production
  separe api GET /p/{project}/v1/data/history/production/documents/siteSettings
  separe api GET /v1/instance/users

Target: --url <server> --project <id> --token <token> (SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_TOKEN, the api block of
        separe.config.*, or the stored separe login); where the server is installed, without --url: this machine's
        data directory, as the instance admin.
Routes: docs/reference/http-api.md`

export interface ApiCliDeps extends ApiTargetDeps {
  cwd?: string
  /** Standard input for `--data -` (tests). */
  stdin?: () => string
  /** Where errors and the help after a wrong call go (default: standard error, so `separe api … > file` never hides them). */
  error?: (line: string) => void
}

/** `<path>` as typed → an absolute route and the query parameters written into it. */
export function apiPath(input: string, project: () => string): { path: string; query: Record<string, string> } {
  const [rawPath, search = ''] = input.split(/\?(.*)/s)
  const query = Object.fromEntries(new URLSearchParams(search))
  if (/^https?:\/\//i.test(rawPath)) throw new CliError('Pass a path, not a URL', { code: 'bad_request', hint: 'The server comes from --url (or SEPARE_URL): separe api GET /v1/… --url https://cms.example.com' })
  const id = () => encodeURIComponent(project())
  const path = rawPath.startsWith('/') ? rawPath.replace(/\{project\}|:projectId\b|:pid\b/g, id) : `/v1/projects/${id()}/${rawPath}`
  return { path: path.replace(/\/+$/, ''), query }
}

/**
 * 2026-12-02: the content routes (documents, assets, queries, history) live under /p/<project>/v1/, not under
 * /v1/projects/<project>/ where a relative path goes: a 404 for `data/…` names the absolute form.
 */
const CONTENT_AREAS = /^(data|assets|routes|structure|import|export)\//
export function contentRouteHint(input: string): string | undefined {
  if (input.startsWith('/') || !CONTENT_AREAS.test(input)) return undefined
  return `Content routes are under /p/<project>/v1/, not /v1/projects/<project>/: separe api GET /p/{project}/v1/${input.split('?')[0]} ({project} is replaced with the project id). Document history is /p/{project}/v1/data/history/<dataset>/documents/<id>; docs/reference/http-api.md lists the routes`
}

export async function apiCli(argv: string[], print: (line: string) => void = (l) => console.log(l), deps: ApiCliDeps = {}): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      url: { type: 'string' }, project: { type: 'string' }, token: { type: 'string' }, config: { type: 'string' },
      data: { type: 'string', short: 'd' }, query: { type: 'string', short: 'q', multiple: true }, out: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } })
  } catch (e) { printError(e, deps.error ? { print: deps.error } : {}); (deps.error ?? console.error)(`\n${HELP}`); return 1 }
  const { values: v, positionals } = parsed
  if (v.help || !positionals.length) { (v.help ? print : deps.error ?? console.error)(HELP); return v.help ? 0 : 1 }
  let close = () => {}
  try {
    const method = positionals[0].toUpperCase()
    if (!METHODS.includes(method) || positionals.length !== 2) throw new CliError('Usage: separe api <METHOD> <path>', { code: 'bad_request', hint: `METHOD is one of ${METHODS.join(', ')}; separe api --help shows examples` })
    const cwd = deps.cwd ?? process.cwd()
    const query: Record<string, string> = {}
    for (const pair of (v.query as string[] | undefined) ?? []) {
      const at = pair.indexOf('=')
      if (at < 1) throw new CliError(`--query ${pair}: expected key=value`, { code: 'bad_flag' })
      query[pair.slice(0, at)] = pair.slice(at + 1)
    }
    let body: unknown
    const data = str(v.data)
    if (data !== undefined) {
      if (method === 'GET') throw new CliError('A GET request has no body', { code: 'bad_request', hint: 'Pass parameters with --query key=value' })
      if (data === '-') {
        try { body = JSON.parse((deps.stdin ?? (() => readFileSync(0, 'utf8')))()) } catch (e) { throw new CliError(`Standard input is not valid JSON: ${(e as Error).message}`, { code: 'bad_request' }) }
      } else body = jsonArg(data, cwd, '--data')
    }
    const cfg = await loadSiteConfig(v, cwd)
    const remote = siteRemote(v, cfg, { local: !!deps.app, fetch: deps.fetch, read: method === 'GET' ? 'fallback' : false })
    let text: string
    if (remote) {
      const target = apiPath(positionals[1], () => remoteProject(remote, 'Pass --project, set projectId in separe.config.*, or SEPARE_PROJECT_ID'))
      text = await (await remoteFetch(remote, method, target.path, { body, query: { ...target.query, ...query } })).text()
    } else {
      const local = await localApi(v, cfg, deps, 'separe api without --url')
      close = local.close
      const target = apiPath(positionals[1], local.project)
      const answer = await local.request(method, target.path, body, { ...target.query, ...query })
      text = typeof answer === 'string' ? answer : JSON.stringify(answer ?? {})
    }
    let shown = text
    try { shown = JSON.stringify(JSON.parse(text), null, 2) + '\n' } catch { /* not JSON: as it came */ }
    if (str(v.out)) writeOut(shown, str(v.out)); else print(shown.replace(/\n$/, ''))
    return 0
  } catch (e) {
    const hint = e instanceof CliError && e.code === 'not_found' && e.status === 404 ? contentRouteHint(positionals[1] ?? '') : undefined
    if (hint && e instanceof CliError) e.hint = e.hint ? `${hint}. ${e.hint}` : hint
    printError(e, { ...(deps.error ? { print: deps.error } : {}), json: !!v.json })
    return 1
  } finally {
    close()
  }
}
