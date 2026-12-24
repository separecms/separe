// WS-G: `separe embeds refresh` (TES-179: re-resolve stale embed previews; run it from cron).
import { parseArgs } from '../../sdk/cli/args.ts'
import type { App } from '../server/context.ts'
import { systemCtx } from '../dataops/core.ts'
import { refreshEmbeds } from '../media/embed-refresh.ts'
import { fieldServices } from '../server/routes/fields.ts'
import { CliError, printError } from '../../sdk/cli/tty.ts'
import { str, numberFlag } from '../../sdk/cli/args.ts'
import { unknownProject } from './local.ts'
import { helpText } from './help.ts'

export async function embedsCli(argv: string[]): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      project: { type: 'string' }, dataset: { type: 'string' }, 'older-than-days': { type: 'string' }, limit: { type: 'string' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } })
  } catch (e) { printError(e); return 1 }
  const { values: v, positionals } = parsed
  if (v.help || positionals[0] !== 'refresh') { console.log(helpText('embeds')); return v.help ? 0 : 1 }
  try {
    const { App: AppClass } = await import('../server/context.ts')
    const { loadConfig } = await import('../config.ts')
    const app = new AppClass(loadConfig())
    const r = await refreshEmbedsCli(app, { project: str(v.project), dataset: str(v.dataset), olderThanDays: numberFlag(v['older-than-days'], '--older-than-days', { integer: false }), limit: numberFlag(v.limit, '--limit'), dryRun: !!v['dry-run'] })
    console.log(JSON.stringify(r, null, 2))
    return r.failed.length ? 1 : 0
  } catch (e) { printError(e); return 1 }
}

export async function refreshEmbedsCli(app: App, opts: { project?: string; dataset?: string; olderThanDays?: number; limit?: number; dryRun?: boolean }) {
  const pid = opts.project
  if (!pid || !app.admin.project(pid)) { const u = pid ? unknownProject(app, pid, 'separe embeds refresh --project <id>; separe embeds --help shows the options') : { message: 'Pass --project <id>', hint: 'separe embeds refresh --project <id>; separe embeds --help shows the options' }; throw new CliError(u.message, { code: 'bad_request', hint: u.hint }) }
  const project = app.project(pid)
  const ds = app.dataset(project, opts.dataset)
  return refreshEmbeds(app, systemCtx(app, project, ds, 'embeds-refresh'), { olderThanDays: opts.olderThanDays, limit: opts.limit, dryRun: !!opts.dryRun }, { resolver: fieldServices.embed })
}
