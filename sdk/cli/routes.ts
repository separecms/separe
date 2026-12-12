// SPDX-License-Identifier: MIT

// WS-K (TES-133): `separe routes pull | rebuild`.
//   separe routes pull --url http://cms --project <id> [--dataset production] [--site main] [--token t] [--out separe.routing.json]
//   separe routes rebuild [--project <id>]   re-sync the route index (previous paths) of every dataset
import { parseArgs } from './args.ts'
import { CliError, printError, formatHelp } from './tty.ts'
import { str, writeOut } from './args.ts'
import { siteRemote, remoteJson, remoteProject, loadSiteConfig } from './remote.ts'
import { localServer } from './local-backend.ts'

const HELP = `separe routes pull     write the public routing snapshot for the Next proxy (createSepareProxy)
    --url <cms> --project <id> [--dataset production] [--site <id>] [--token <t>] [--out separe.routing.json] [--config <file>]
                            default: separe.config.* (api.url, projectId), SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_READ_TOKEN or SEPARE_TOKEN
separe routes rebuild  re-sync the route index of every dataset [--project <id>]`

const NO_TARGET_HINT = 'SEPARE_URL and SEPARE_PROJECT_ID (also in .env.local or .env), or api.url and projectId in separe.config.ts'

export async function routesCli(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv
  const { values } = parseArgs({ args: rest, allowPositionals: true, strict: true, options: {
    url: { type: 'string' }, project: { type: 'string' }, dataset: { type: 'string' }, site: { type: 'string' }, token: { type: 'string' }, out: { type: 'string' }, config: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  } })
  if (values.help) { console.log(formatHelp(HELP)); return 0 }
  const out = (json: unknown) => writeOut(JSON.stringify(json, null, 2) + '\n', str(values.out), (l) => console.error(l))
  if (sub === 'pull') {
    let r
    try {
      r = siteRemote(values, await loadSiteConfig(values, process.cwd()), { read: true })
      if (!r) throw new CliError('No server: separe routes pull needs the URL of your Separe server', { code: 'bad_request', hint: `Pass --url <server> --project <id>, set ${NO_TARGET_HINT}. separe routes --help shows the options` })
      remoteProject(r, `Pass --project <id>, set ${NO_TARGET_HINT.replace('SEPARE_URL and ', '').replace('api.url and ', '')}`)
    } catch (e) { printError(e); return 1 }
    const dataset = str(values.dataset) ?? process.env.SEPARE_DATASET ?? 'production'
    try {
      out(await remoteJson(r, 'GET', `/p/${encodeURIComponent(r.project!)}/v1/routes/${encodeURIComponent(dataset)}/config`, { query: { site: str(values.site) } }))
      return 0
    } catch (e) { printError(e); return 1 }
  }
  if (sub === 'rebuild') {
    let server
    try { server = localServer('separe routes rebuild') } catch (e) { printError(e); return 1 }
    const { App, loadConfig } = server
    const app = new App(loadConfig())
    const pids = str(values.project) ? [str(values.project)!] : app.admin.listProjects().map((p) => p.id)
    for (const pid of pids) {
      const r = app.routes.syncProject(app.project(pid))
      for (const [ds, s] of Object.entries(r)) console.log(`${pid}/${ds}: ${s.added} added, ${s.removed} removed, ${s.previous} kept as previous paths (308)`)
    }
    return 0
  }
  console.log(formatHelp(HELP))
  return sub === '--help' || sub === '-h' || values.help ? 0 : 1 // TES-467: a bare group (or an unknown subcommand) exits 1
}
