// SPDX-License-Identifier: MIT

// `separe typegen`: TypeScript types for the schema (and, with --queries, for every defineQuery() result).
// The client CLI of the separe package asks a server for them (--url/--project, SEPARE_URL/SEPARE_PROJECT_ID; GET
// …/schema/typescript): the type generator is part of the engine (AGPL), which the MIT client does not contain.
// Where @separecms/server is installed (the server CLI), the sources are, in order: separe.config.* with `schema` in
// this directory (no running server, like `sanity typegen`), a remote server, --schema schema.json, or this
// machine's data directory (--project).
import { parseArgs } from './args.ts'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import type { SchemaDefinition } from '../../src/schema/types.ts'
import { scanFiles, DEFAULT_QUERY_GLOB } from './query-scan.ts'
import { str } from './args.ts'
import { CliError, printError, formatHelp, say, success, plural } from './tty.ts'
import { siteRemote, remoteFetch, loadSiteConfig, REMOTE_ENV } from './remote.ts'
import { localServer, localEngine, hasLocalServer } from './local-backend.ts'

export async function typegenCli(argv: string[]): Promise<number> {
  try { return await typegen(argv) } catch (e) { printError(e, { json: argv.includes('--json') }); return 1 }
}

export const TYPEGEN_HELP = `separe typegen [--out types.ts] [--queries "src/**/*.ts"]   TypeScript types for the schema and defineQuery() results
  Schema source, in order:
    separe.config.* with \`schema\` in this directory                where @separecms/server is installed (no running server needed)
    --url <server> --project <id> [--token <content:read token>]   default: the api block of separe.config.*, then
                                                                   SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_READ_TOKEN or SEPARE_TOKEN
    --schema schema.json                                           a schema file (separe schema pull --out schema.json; where @separecms/server is installed)
    --project <id>                                                 this machine's data directory (server CLI)
  The separe package alone reads the schema deployed on the server: run separe schema deploy first.
  --config <file>     the separe.config.* to read (default: found in this directory)
  --out <file>        write the types there (default: stdout)
  --queries <glob>    scan for defineQuery() and add result types (repeatable; quote the glob)
  --json              print the result as JSON: { "file", "source", "queries", "files", "issues" }, and
                      "typescript" (the types) without --out`

async function typegen(argv: string[]): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) { console.log(formatHelp(TYPEGEN_HELP)); return 0 }
  const { values } = parseArgs({
    args: argv, allowPositionals: true, strict: true,
    options: {
      project: { type: 'string' }, out: { type: 'string' }, schema: { type: 'string' },
      url: { type: 'string' }, token: { type: 'string' }, config: { type: 'string' },
      queries: { type: 'string', multiple: true }, // TES-019: typegen source globs for defineQuery()
      json: { type: 'boolean' }, // TES-811
    },
  })
  let types: string
  const out = str(values.out)
  // TES-019: --queries "<glob>" (repeatable) scans for defineQuery() and adds result types.
  const globs = values.queries === undefined ? null : ([] as unknown[]).concat(values.queries) as unknown[]
  if (globs?.some((g) => typeof g !== 'string' || g.startsWith('-'))) throw new CliError(`typegen: --queries needs a glob, e.g. --queries '${DEFAULT_QUERY_GLOB}' (quote it so the shell does not expand it)`, { code: 'bad_flag' })
  const found = globs ? scanFiles(globs as string[], { exclude: out ? [out] : [] }) : null
  const json = !!values.json
  if (!json) for (const i of found?.issues ?? []) console.error(`typegen: ${i.file}:${i.line}: ${i.message}`)
  let source: 'config' | 'server' | 'schema-file' | 'data-directory'
  const queries = found?.queries.map((q) => ({ name: q.name, query: q.query, source: `${q.file}:${q.line}` }))
  // TES-297: --url and --project fall back to SEPARE_URL and SEPARE_PROJECT_ID (from the environment or ./.env), so
  // package.json scripts need no shell expansion: `node --env-file=.env.local … typegen --queries 'lib/**/*.ts'`.
  // TES-313: the site config (--config, else separe.config.* in this directory) unless --schema names the source.
  const cfg = str(values.schema) ? undefined : await loadSiteConfig(values, process.cwd()).catch((e) => { throw new CliError(`typegen: ${e.message}`, { hint: e.hint }) })
  const projectArg = str(values.project) ?? (str(values.schema) ? undefined : cfg?.config.projectId ?? process.env[REMOTE_ENV.project])
  // 0.17: the local code schema first, like `sanity typegen`: separe.config.* with `schema` (no server needed).
  // --url / --project / --schema pick another source.
  const local = !str(values.url) && !str(values.project) ? cfg?.config : undefined
  const remote = str(values.schema) ? null : siteRemote(values, cfg, { read: true })
  // The type generator is engine code: here with @separecms/server, else on the server (the deployed schema).
  const FROM_SERVER = 'Deploy the schema (separe schema deploy) and run typegen against the server: --url <server> --project <id> (or SEPARE_URL, SEPARE_PROJECT_ID, or the api block of separe.config.ts).'
  if (local?.schema && (hasLocalServer() || !remote?.project)) {
    const { generateTypes, generateQueryTypes } = localEngine('separe typegen from the schema in separe.config.*', FROM_SERVER)
    const def = local.schema as SchemaDefinition
    const raw = (local as { locales?: unknown }).locales
    const locales = Array.isArray(raw) ? raw.map((l) => (typeof l === 'string' ? l : String((l as { id?: unknown }).id))) : []
    types = queries ? generateQueryTypes(def, locales, queries).typescript : generateTypes(def, locales)
    source = 'config'
  } else if (remote?.project) {
    source = 'server'
    if (local?.schema && !json) console.error(`typegen: the types come from the schema deployed on ${remote.url} (project ${remote.project}). Run separe schema deploy first when ${cfg!.file} changed.`)
    // Remote: GET /v1/projects/:pid/schema/typescript (POST …/typescript/queries with queries) with a content:read token
    const base = `/v1/projects/${encodeURIComponent(remote.project)}/schema/typescript`
    const res = queries ? await remoteFetch(remote, 'POST', `${base}/queries`, { body: { queries, file: true } }) : await remoteFetch(remote, 'GET', base, { headers: { accept: 'text/plain' } })
    types = queries ? ((await res.json()) as { typescript: string }).typescript : await res.text()
  } else if (str(values.schema)) {
    const { generateTypes, generateQueryTypes } = localEngine('separe typegen --schema', FROM_SERVER)
    const def = JSON.parse(readFileSync(resolve(str(values.schema)!), 'utf8'))
    const locales = ['en']
    types = queries ? generateQueryTypes(def, locales, queries).typescript : generateTypes(def, locales)
    source = 'schema-file'
  } else {
    source = 'data-directory'
    if (!projectArg && !hasLocalServer()) throw new CliError('typegen needs a schema source', { code: 'bad_request', hint: 'Pass --url <server> --project <id> (or set SEPARE_URL and SEPARE_PROJECT_ID, or the api block and projectId of separe.config.ts)' })
    const { App, loadConfig, generateTypes, generateQueryTypes } = localServer('separe typegen --project')
    const app = new App(loadConfig())
    const pid = projectArg
    if (!pid) throw new CliError('typegen --project <id> (or SEPARE_PROJECT_ID) [--url <server> (or SEPARE_URL)] | --schema schema.json', { code: 'bad_request' })
    const project = app.project(pid)
    const locales = project.settings.i18n.languages.map((l) => l.id), sites = (project.settings.sites ?? []).map((s) => s.id)
    types = queries ? generateQueryTypes(app.schemas.get(pid).def, locales, queries, { sites }).typescript : generateTypes(app.schemas.get(pid).def, locales, { sites })
  }
  // TES-310: `declare module "separe"` types client.forms.submit, but breaks type-checking where the package is not installed.
  if (!dependsOn(process.cwd(), 'separe')) types = types.replace(/\ndeclare module "separe" \{\n {2}interface SepareForms extends FormSubmissions \{\}\n\}\n/, '\n')
  if (out) writeFileSync(resolve(out), types)
  // TES-811: --json for scripts and agents (the stable shape is in TYPEGEN_HELP and docs/reference/cli/content.md)
  if (json) console.log(JSON.stringify({ file: out ?? null, source, queries: found?.queries.length ?? 0, files: found?.files ?? 0, issues: found?.issues ?? [], ...(out ? {} : { typescript: types }) }, null, 2))
  else if (out) say(success(`Wrote ${out}${found ? ` (${plural(found.queries.length, 'query', 'queries')} from ${plural(found.files, 'file')})` : ''}`))
  else process.stdout.write(types)
  return found?.issues.length ? 1 : 0
}

/** TES-310: does the project in `dir` (or a parent) depend on `pkg` (package.json dependencies, or installed)? */
function dependsOn(dir: string, pkg: string): boolean {
  for (let d = resolve(dir); ; d = resolve(d, '..')) {
    const file = join(d, 'package.json')
    if (existsSync(file)) {
      try {
        const j = JSON.parse(readFileSync(file, 'utf8'))
        if ([j.dependencies, j.devDependencies, j.peerDependencies].some((x) => x && pkg in x) || j.name === pkg) return true
      } catch { /* unreadable package.json: keep looking */ }
      if (existsSync(join(d, 'node_modules', pkg))) return true
    }
    if (resolve(d, '..') === d) return false
  }
}
