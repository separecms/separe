// SPDX-License-Identifier: MIT

// TES-756: `separe graphql schema`: the project's GraphQL schema as text, for editors and code generators. The server
// makes it (GET /p/:projectId/v1/data/graphql/:dataset/schema); without --url the server CLI runs the same route on this
// machine's data directory, like separe api.
import { parseArgs, str, writeOut } from './args.ts'
import { CliError, printError } from './tty.ts'
import { siteRemote, remoteFetch, remoteProject, localApi, loadSiteConfig, type ApiTargetDeps } from './remote.ts'
import { helpText } from './help.ts'

export interface GraphqlCliDeps extends ApiTargetDeps {
  cwd?: string
  /** Where errors, warnings and notes go (default: standard error, so `separe graphql schema > file` holds the schema only). */
  error?: (line: string) => void
}

interface SchemaAnswer { sdl: string; warnings: { message: string }[] }

export async function graphqlCli(argv: string[], print: (line: string) => void = (l) => console.log(l), deps: GraphqlCliDeps = {}): Promise<number> {
  const note = deps.error ?? ((l: string) => console.error(l))
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      url: { type: 'string' }, project: { type: 'string' }, token: { type: 'string' }, config: { type: 'string' }, dataset: { type: 'string' },
      out: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } })
  } catch (e) { printError(e, { print: note }); return 1 }
  const { values: v, positionals } = parsed
  if (v.help || !positionals.length) { (v.help ? print : note)(helpText('graphql')); return v.help ? 0 : 1 }
  let close = () => {}
  try {
    if (positionals[0] !== 'schema' || positionals.length > 1) throw new CliError(`Unknown command: separe graphql ${positionals.join(' ')}`, { code: 'unknown_command', hint: 'separe graphql schema prints the schema' })
    const cfg = await loadSiteConfig(v, deps.cwd ?? process.cwd())
    const dataset = str(v.dataset) ?? cfg?.config.dataset ?? process.env.SEPARE_DATASET ?? 'production'
    const path = (project: string) => `/p/${encodeURIComponent(project)}/v1/data/graphql/${encodeURIComponent(dataset)}/schema`
    const remote = siteRemote(v, cfg, { local: !!deps.app, fetch: deps.fetch, read: 'fallback' })
    let answer: SchemaAnswer
    if (remote) {
      answer = await (await remoteFetch(remote, 'GET', path(remoteProject(remote, 'Pass --project, set projectId in separe.config.*, or SEPARE_PROJECT_ID')), { query: { format: 'json' } })).json() as SchemaAnswer
    } else {
      const local = await localApi(v, cfg, deps, 'separe graphql schema without --url')
      close = local.close
      answer = await local.request('GET', path(local.project()), undefined, { format: 'json' }) as SchemaAnswer
    }
    const out = str(v.out), { sdl, warnings } = answer
    if (out) writeOut(`${sdl.trimEnd()}\n`, out, v.json ? () => {} : note)
    if (v.json) { print(JSON.stringify({ file: out ?? null, dataset, warnings, ...(out ? {} : { sdl }) }, null, 2)); return 0 }
    for (const w of warnings) note(`Left out: ${w.message}`)
    if (!out) print(sdl.trimEnd())
    return 0
  } catch (e) {
    printError(e, { print: note, json: !!v.json })
    return 1
  } finally {
    close()
  }
}
