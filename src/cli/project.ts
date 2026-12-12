// TES-698: `separe-server project create | list`, the server side of `separe project` (settings stays in
// sdk/cli/project.ts, the client CLI's part). On this machine's data directory, in-process as the instance admin (the
// same route and checks as POST /v1/projects), or with --url and --token on a running server, where the token must be
// one that may create projects there (an organization token, or a personal token of an organization administrator or
// developer; a project token never can).
import { parseArgs, str } from '../../sdk/cli/args.ts'
import { CliError, printError, formatHelp, printTable, plural, success, say } from '../../sdk/cli/tty.ts'
import { serverRemote, remoteJson, remoteToken, localApi, type ApiTargetDeps } from '../../sdk/cli/remote.ts'

export const PROJECT_SERVER_SUBCOMMANDS = ['create', 'list']

const HELP = `Projects

  separe project create <name> [--dataset <name>] [--organization <id>] [--json]
  separe project list [--archived include|only] [--json]
  separe project settings pull|diff|push   project settings as code (separe project settings --help)

  create   a new, empty project with its first dataset (default production). It goes into your only
           organization; name one with --organization when the server has several (separe project list
           shows each project's organization). Prints the project id and the next steps.
  list     the projects, with their organization and whether they are archived

Target: this machine's data directory, as the instance admin (SEPARE_DATA_DIR, SEPARE_DATABASE_URL); or a running
        server with --url <server> --token <token>: an organization token (tsg_…) or a personal token of an
        organization administrator or developer. A project token cannot create projects.
Guide: docs/guides/projects.md#new-projects`

interface ProjectRow { id: string; name: string; archivedAt?: string | null; organization?: { id: string; name: string } | null; settings?: { defaultDataset?: string } }

export async function projectServerCli(argv: string[], print: (line: string) => void = say, deps: ApiTargetDeps = {}): Promise<number> {
  let v: Record<string, unknown>, pos: string[]
  try {
    ({ values: v, positionals: pos } = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      url: { type: 'string' }, token: { type: 'string' }, dataset: { type: 'string' }, organization: { type: 'string' },
      archived: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } }))
  } catch (e) { printError(e); return 2 }
  const [sub, ...args] = pos
  if (v.help || !sub) { (v.help ? print : console.error)(formatHelp(HELP)); return v.help ? 0 : 1 }
  const json = !!v.json
  let close = () => {}
  try {
    if (!PROJECT_SERVER_SUBCOMMANDS.includes(sub)) throw new CliError(`Unknown command: separe project ${sub}`, { code: 'unknown_command', hint: 'separe project create <name>, separe project list, or separe project settings pull|diff|push' })
    const want = sub === 'create' ? 1 : 0
    if (args.length !== want) {
      throw new CliError(sub === 'create' ? (args.length ? `Unexpected argument: ${args[1]}` : 'separe project create needs the project\'s name') : `Unexpected argument: ${args[0]}`,
        { code: 'bad_request', hint: sub === 'create' ? 'separe project create "Acme website" [--dataset production] (quote a name with spaces)' : 'separe project list [--json]' })
    }
    // The one request the subcommand makes, remote or local.
    const remote = serverRemote(v, { fetch: deps.fetch })
    let request: <T>(method: string, path: string, body?: unknown, query?: Record<string, string | undefined>) => Promise<T>
    let label: string
    if (remote) {
      remoteToken(remote, 'Creating and listing projects on a server needs an organization token (tsg_…) or a personal token of an organization administrator or developer')
      request = (method, path, body, query) => remoteJson(remote, method, path, { body, query })
      label = remote.url
    } else {
      const local = await localApi(v, undefined, deps, `separe project ${sub} without --url`)
      close = local.close
      request = (method, path, body, query) => local.request(method, path, body, query)
      label = 'this server'
    }

    if (sub === 'list') {
      const archived = str(v.archived)
      if (archived && archived !== 'include' && archived !== 'only') throw new CliError('--archived is include or only', { code: 'bad_flag', hint: 'separe project list --archived include' })
      const r = await request<{ projects: ProjectRow[]; archivedCount?: number }>('GET', '/v1/projects', undefined, { archived })
      if (json) { print(JSON.stringify(r, null, 2)); return 0 }
      if (!r.projects.length) { print(`No projects on ${label}. Create one: separe project create "<name>"`); return 0 }
      const any = r.projects.some((p) => p.archivedAt)
      printTable(r.projects.map((p) => [p.id, p.name, p.organization?.name ?? '', ...(any ? [p.archivedAt ? 'archived' : ''] : [])]), { header: ['ID', 'NAME', 'ORGANIZATION', ...(any ? ['STATE'] : [])], print })
      if (!archived && r.archivedCount) print(`\n${plural(r.archivedCount, 'archived project')} not shown: --archived include`)
      return 0
    }

    const body: Record<string, unknown> = { name: args[0] }
    if (str(v.dataset)) body.dataset = str(v.dataset)
    if (str(v.organization)) body.organizationId = str(v.organization)
    let r: { project: ProjectRow }
    try { r = await request('POST', '/v1/projects', body) } catch (e) {
      // The route's hint names the HTTP field; on the command line it is a flag.
      const x = e as { code?: string; details?: { organizations?: { id: string; name: string }[] } }
      if (x?.code === 'organization_required') {
        const orgs = x.details?.organizations ?? []
        throw new CliError('Name the organization: this server has several', { code: 'organization_required', details: x.details,
          hint: `Pass --organization <id>: ${orgs.map((o) => `${o.id} (${o.name})`).join(', ') || 'GET /v1/organizations lists them'}` })
      }
      throw e
    }
    const p = r.project
    const dataset = p.settings?.defaultDataset ?? str(v.dataset) ?? 'production'
    const steps = [
      remote
        ? `A token for the website or an agent: Settings › API › Tokens in the Studio, or POST /v1/projects/${p.id}/tokens`
        : `A token for the website or an agent: separe-server tokens create --project ${p.id} --role developer --label "Website"`,
      `The content model: set projectId: '${p.id}' in the website's separe.config.ts and run separe schema deploy (or let an agent model it over MCP)`,
      `The Studio: ${remote ? `${remote.url}/admin/` : '/admin/ on this server'}, then pick the project`,
    ]
    if (json) { print(JSON.stringify({ project: p, next: steps }, null, 2)); return 0 }
    print(success(`Created project ${p.name} (${p.id}) with the dataset ${dataset}${p.organization ? ` in ${p.organization.name}` : ''}`))
    print('\nNext:')
    for (const s of steps) print(`  ${s}`)
    return 0
  } catch (e) {
    printError(e, json ? { print, json } : {})
    return 1
  } finally {
    close()
  }
}
