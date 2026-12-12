// SPDX-License-Identifier: MIT

// 0.17: `separe cors list | add | remove`, like `sanity cors`: the browser origins allowed to call the project's API.
// Remote over HTTP (/v1/projects/:projectId/cors, an admin token) or local on this machine's data directory, as the
// instance admin (the same routes, run in-process).
import { parseArgs } from './args.ts'
import type { App } from '../../src/server/context.ts'
import { CliError, printError, formatHelp, say } from './tty.ts'
import { apiTarget, loadSiteConfig, type CliApi } from './remote.ts'

export const CORS_SUBCOMMANDS = ['list', 'add', 'remove']

const HELP = `CORS origins

  separe cors list [--json]
  separe cors add <origin> [--credentials]       e.g. https://www.example.com, or * for any origin
  separe cors remove <origin|id>

Target: --url <cms> --project <id> --token <admin token> (else the api block of separe.config.*, then SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_TOKEN)
        or local: --project <id> on this machine's data directory (as the instance admin).`

interface Origin { id: string; origin: string; allowCredentials: boolean }

export async function corsCli(argv: string[], print: (line: string) => void = say, deps: { app?: App; fetch?: (url: string, init?: RequestInit) => Promise<Response>; cwd?: string } = {}): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      url: { type: 'string' }, project: { type: 'string' }, token: { type: 'string' }, config: { type: 'string' },
      credentials: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } })
  } catch (e) { printError(e, { print }); return 1 }
  const { values: v, positionals } = parsed
  const [sub, arg] = positionals
  if (v.help || !sub) { print(formatHelp(HELP)); return v.help ? 0 : 1 }
  if (!CORS_SUBCOMMANDS.includes(sub)) { printError(new CliError(`Unknown command: separe cors ${sub}`, { code: 'unknown_command', hint: `separe cors --help shows the subcommands and options` }), { print }); return 1 }
  let api: CliApi | undefined
  try {
    api = await apiTarget(v, await loadSiteConfig(v, deps.cwd ?? process.cwd()), deps, { tokenHint: 'CORS origins need an admin token of the project', command: `separe cors ${sub}` })
    const show = (origins: Origin[]) => {
      if (v.json) print(JSON.stringify(origins, null, 2))
      else print(origins.length ? origins.map((o) => `${o.origin.padEnd(40)} ${o.allowCredentials ? 'credentials  ' : '             '}${o.id}`).join('\n') : `No CORS origins in ${api!.label}`)
    }
    if (sub === 'list') { show((await api.call<{ origins: Origin[] }>('GET', '/cors')).origins); return 0 }
    if (!arg) throw new CliError(`Usage: separe cors ${sub} <origin${sub === 'remove' ? '|id' : ''}>`, { code: 'bad_request' })
    if (sub === 'add') {
      const origin = arg.replace(/\/+$/, '')
      const r = await api.call<{ origins: Origin[] }>('POST', '/cors', { origin, allowCredentials: !!v.credentials })
      if (v.json) show(r.origins); else print(`✓ Added ${origin}${v.credentials ? ' (with credentials)' : ''}`)
      return 0
    }
    const all = (await api.call<{ origins: Origin[] }>('GET', '/cors')).origins
    const match = all.filter((o) => o.id === arg || o.origin === arg.replace(/\/+$/, ''))
    if (!match.length) throw new CliError(`No CORS origin ${arg}`, { code: 'not_found', hint: 'separe cors list shows the origins and their ids' })
    for (const o of match) await api.call('DELETE', `/cors/${encodeURIComponent(o.id)}`)
    print(`✓ Removed ${match.map((o) => o.origin).join(', ')}`)
    return 0
  } catch (e) {
    printError(e, { print })
    return 1
  } finally {
    api?.close()
  }
}
