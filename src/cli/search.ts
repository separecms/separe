// TES-432: `separe search reindex|status` (server-only): rebuild the search index of a project's datasets, or show it.
// A running server picks up a rebuild from another process at once (the index is in the database).
import { parseArgs } from '../../sdk/cli/args.ts'
import type { App } from '../server/context.ts'
import { CliError, printError } from '../../sdk/cli/tty.ts'
import { str } from '../../sdk/cli/args.ts'
import { search } from '../search/service.ts'

const USAGE = `separe search reindex [--project <id>] [--dataset <name>] [--json]   rebuild the search index (every project and dataset without flags)
separe search status [--project <id>] [--json]                       the index of each dataset and the engine's features`

export async function searchCli(argv: string[]): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      project: { type: 'string' }, dataset: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } })
  } catch (e) { printError(e); console.error(USAGE); return 1 }
  const { values: v, positionals } = parsed
  const sub = positionals[0]
  if (v.help || (sub !== 'reindex' && sub !== 'status')) { console.log(USAGE); return v.help ? 0 : 1 }
  try {
    const { App: AppClass } = await import('../server/context.ts')
    const { loadConfig } = await import('../config.ts')
    const app = new AppClass(loadConfig())
    const out = sub === 'reindex' ? await reindexCli(app, { project: str(v.project), dataset: str(v.dataset) }) : statusCli(app, { project: str(v.project) })
    if (v.json) console.log(JSON.stringify(out, null, 2))
    else if (!out.length) console.log(`No projects in this data directory${sub === 'reindex' ? ': nothing to reindex' : ''}. Create one in the Studio, or the demo with separe seed.`)
    else if (sub === 'reindex') for (const r of out as Awaited<ReturnType<typeof reindexCli>>) console.log(`${r.project}/${r.dataset}: ${r.documents} documents, ${r.rows} rows in ${r.ms} ms`)
    else for (const p of out as ReturnType<typeof statusCli>) {
      console.log(`${p.project} (${p.engine}; typos: ${p.features.fuzzy}, words inside words: ${p.features.substring ? 'yes' : 'no'})${p.features.degraded ? `\n  ${p.features.degraded}` : ''}`)
      for (const d of p.datasets) console.log(`  ${d.dataset}: ${d.state}, ${d.documents} documents, ${d.rows} rows${d.builtAt ? `, built ${d.builtAt}` : ''}`)
    }
    return 0
  } catch (e) { printError(e); return 1 }
}

function projectsOf(app: App, project?: string) {
  const pid = project
  if (pid) {
    if (!app.admin.project(pid)) throw new CliError(`Unknown project ${pid}`, { code: 'not_found', hint: 'separe search status lists the projects' })
    return [app.project(pid)]
  }
  return app.admin.listProjects().map((p) => app.project(p.id))
}

export async function reindexCli(app: App, opts: { project?: string; dataset?: string }) {
  const svc = search(app)
  const out: { project: string; dataset: string; documents: number; rows: number; ms: number }[] = []
  const projects = projectsOf(app, opts.project)
  if (opts.dataset && projects.length !== 1) throw new CliError('--dataset needs --project', { code: 'bad_request', hint: USAGE })
  for (const project of projects) {
    const datasets = opts.dataset ? [app.dataset(project, opts.dataset)] : app.admin.datasets(project.id)
    for (const ds of datasets) out.push({ project: project.id, ...(await svc.reindex(project, ds)) })
  }
  return out
}

export function statusCli(app: App, opts: { project?: string }) {
  return projectsOf(app, opts.project).map((p) => ({ project: p.id, ...search(app).status(p) }))
}
