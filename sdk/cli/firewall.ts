// WS-F (TES-269), TES-767, TES-818: `separe firewall` on this server's data (the server's own code, like Server admin ›
// Firewall). The website rule snapshot for withSepareFirewall is `separe pull firewall` (./deploy.ts).
//   separe firewall                         the curated lists in use, their public sources and every ban of every scope
//   separe firewall block <address|range> [--duration 1h|24h|7d|permanent] [--scope instance|<project>] [--reason …] [--mode enforce|monitor] [--dry-run]
//   separe firewall unblock <address|range> [--scope instance|<project>] [--dry-run]
//   separe firewall update-lists [--file lists.json | --reset | --sources <ids|none>] [--dry-run] [--force]
import { parseArgs } from './args.ts'
import { resolve } from 'node:path'
import { CliError, printError } from './tty.ts'
import { str, readJsonFile } from './args.ts'
import { localServer } from './local-backend.ts'
import { unknownSubcommand } from './commands.ts'
import { helpText } from './help.ts'

export const FIREWALL_SUBCOMMANDS = ['block', 'unblock', 'update-lists']

export async function firewallCli(argv: string[]): Promise<number> {
  let values: Record<string, string | boolean | undefined>, positionals: string[]
  try {
    ({ values, positionals } = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      file: { type: 'string' }, reset: { type: 'boolean' }, sources: { type: 'string' }, 'dry-run': { type: 'boolean' }, force: { type: 'boolean' },
      duration: { type: 'string' }, scope: { type: 'string' }, reason: { type: 'string' }, mode: { type: 'string' }, json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    } }))
  } catch (e) { printError(e); return 2 }
  if (values.help) { console.log(helpText('firewall')); return 0 }
  const [sub, ...rest] = positionals
  if (sub && !FIREWALL_SUBCOMMANDS.includes(sub)) { const u = unknownSubcommand('firewall', sub); printError(new CliError(u.message, u)); return 1 }
  if (sub === 'block' || sub === 'unblock') return blockCli(sub, rest, values)
  let server
  try { server = localServer(`separe firewall${sub ? ` ${sub}` : ''}`) } catch (e) { printError(e); return 1 }
  const { App, loadConfig, firewall, allBans } = server
  const app = new App(loadConfig())
  const fw = firewall(app)
  const actor = { kind: 'system' as const, id: null, label: 'cli' }
  if (!sub) {
    const sources = fw.listSources()
    const bans = allBans(app)
    if (values.json) { console.log(JSON.stringify({ lists: fw.listsInfo(), sources: sources.sources, custom: sources.custom, bans }, null, 2)); return 0 }
    const info = fw.listsInfo() as { version?: string; source?: string; names?: Record<string, number> }
    console.log(`Lists ${info.version ?? '?'} (${info.source ?? 'builtin'})${info.names ? `: ${Object.entries(info.names).map(([n, c]) => `${n} ${c}`).join(', ')}` : ''}`)
    for (const x of sources.sources) console.log(`  ${x.enabled ? 'on ' : 'off'}  ${x.id.padEnd(20)} ${x.licence}  ${x.homepage}`)
    console.log(`  Lists URL: ${sources.custom.url ?? 'not set (SEPARE_FIREWALL_LISTS_URL)'}`)
    console.log(bans.length ? `\nBans (${bans.length})` : '\nNo bans')
    for (const b of bans) console.log(`  ${b.target.padEnd(24)} ${b.scope.padEnd(12)} until ${b.until}  ${String(b.hits).padStart(6)} hits  ${b.auto ? 'auto-ban' : 'manual'}: ${b.reason}`)
    return 0
  }
  // update-lists
  const opts = { dryRun: !!values['dry-run'], force: !!values.force, by: 'cli' }
  const picked = [values.file, values.reset, values.sources].filter((x) => x !== undefined && x !== false).length
  if (picked > 1) { printError(new CliError('--file, --reset and --sources do not go together', { code: 'bad_request', hint: 'separe firewall update-lists --sources ai-robots-txt --dry-run' })); return 1 }
  try {
    const file = str(values.file)
    if (file || values.reset || (!values.sources && fw.listSources().custom.configured)) {
      const doc = file ? readJsonFile(resolve(file), file) : undefined
      const r = values.reset ? fw.resetLists(opts) : file ? fw.applyListsDocument(doc, { source: 'file', by: 'cli' }, opts) : await fw.updateListsFromUrl(opts)
      for (const [name, d] of Object.entries(r.diff)) console.log(`  ${name}: +${d.added.length} -${d.removed.length}${d.added.length ? `  (added ${d.added.slice(0, 5).join(', ')}${d.added.length > 5 ? ', …' : ''})` : ''}`)
      if (!r.changed) console.log(`Lists unchanged (${r.lists.version})`)
      else console.log(`${r.dryRun ? 'Dry run: would activate' : 'Active:'} lists ${r.lists.version} (${r.lists.source})${r.dryRun ? '' : '. A running server picks them up within a minute'}`)
      if (r.changed && !r.dryRun) fw.syncShared() // tell other processes at once when the shared backend is on
      if (file || values.reset) return 0
    }
    // The public sources: --sources chooses them (stored), then they are checked and merged.
    const ids = str(values.sources)
    if (ids !== undefined) {
      if (opts.dryRun) console.log(`Dry run: the sources would be ${ids === 'none' ? 'none' : ids}`)
      else {
        const r = fw.setListSources(ids === 'none' ? [] : ids.split(',').map((x) => x.trim()).filter(Boolean), { by: 'cli', actor })
        console.log(`Sources: ${r.selected.join(', ') || 'none'}`)
      }
    }
    if (!fw.listSources().selected.length && ids === undefined) {
      if (!fw.listSources().custom.configured) console.log('No public sources are chosen and no lists URL is set: nothing to update. Next: separe firewall update-lists --sources ai-robots-txt,crawler-user-agents')
      return 0
    }
    if (ids === 'none' || (ids !== undefined && opts.dryRun)) return 0
    const check = await fw.checkLists({ by: 'cli', actor })
    printCheck(check)
    if (opts.dryRun || check.upToDate) return 0
    const r = await fw.applyLists({ checkId: check.id, by: 'cli', actor })
    console.log(`Applied: ${Object.entries(r.lists.added ?? {}).map(([n, c]) => `${n} ${c}`).join(', ')} entries from sources. A running server picks them up within a minute`)
    fw.syncShared()
    return 0
  } catch (e) {
    printError(e)
    return 1
  }
}

type Fw = import('../../src/firewall/index.ts').Firewall

function printCheck(c: Awaited<ReturnType<Fw['checkLists']>>) {
  for (const s of c.sources) {
    const v = s.version ? ` ${s.version.etag ?? s.version.sha256.slice(0, 12)}` : ''
    const skipped = Object.entries(s.skipped).map(([r, n]) => `${r} ${n}`).join(', ')
    console.log(`  ${s.id}${v}: ${s.error ? `failed (${s.error.message}); keeps ${s.kept} entries` : `${s.total} in the source, ${s.merged} new`}${skipped ? `; skipped: ${skipped}` : ''}`)
  }
  if (c.custom) console.log(`  lists URL: ${c.custom.status}${c.custom.version ? ` (${c.custom.version})` : ''}`)
  for (const [name, d] of Object.entries(c.diff)) console.log(`  ${name}: +${d.added.length} -${d.removed.length}${d.added.length ? `  (added ${d.added.slice(0, 5).map((x) => x.pattern).join(', ')}${d.added.length > 5 ? ', …' : ''})` : ''}`)
  console.log(c.upToDate ? 'The lists are up to date' : `Check ${c.id}: ${Object.values(c.counts).reduce((n, x) => n + x.added + x.removed, 0)} changes`)
}

/** TES-767: block and unblock on this machine's data (the server's own code, like Server admin › Live traffic). */
async function blockCli(sub: 'block' | 'unblock', positionals: string[], values: Record<string, unknown>): Promise<number> {
  let server
  try { server = localServer(`separe firewall ${sub}`) } catch (e) { printError(e); return 1 }
  const { App, loadConfig, firewall, blockClient, unblockClient, blockInput } = server
  const app = new App(loadConfig())
  try {
    const target = positionals[0]
    if (!target) { printError(new CliError(`separe firewall ${sub} needs an address or a range`, { code: 'bad_request', hint: `separe firewall ${sub} 203.0.113.7${sub === 'block' ? ' --duration 24h --reason "scraper"' : ''}` })); return 1 }
    const input = blockInput(app, { target, scope: values.scope, ...(sub === 'block' ? { duration: values.duration, reason: values.reason, mode: values.mode } : {}), dryRun: !!values['dry-run'] }, { duration: sub === 'block' })
    const cli = { kind: 'anonymous' } as const // the server CLI: recorded as the system (cli)
    const r = sub === 'block' ? await blockClient(app, input, cli) : unblockClient(app, input, cli)
    if (values.json) { console.log(JSON.stringify(r, null, 2)); return 0 }
    if (sub === 'block') {
      const b = r as Awaited<ReturnType<typeof blockClient>>
      console.log(`${b.dryRun ? 'Dry run: would block' : 'Blocked'} ${b.plan.target} in ${b.plan.scope}${b.plan.until ? ` until ${b.plan.until}` : ' (blocked-clients rule)'}`)
      console.log(`  last 24 hours: ${b.preview.securityEvents} security events${b.preview.requests !== null ? `, ${b.preview.requests} logged requests` : ''}`)
      if ('warning' in b && b.warning) console.log(`  ${b.warning}`)
    } else {
      const u = r as ReturnType<typeof unblockClient>
      console.log(`${u.dryRun ? 'Dry run: would lift' : 'Lifted'} ${[u.plan.ban ? 'the ban' : null, u.plan.rule ? 'the permanent block' : null].filter(Boolean).join(' and ')} of ${u.plan.target} in ${u.plan.scope}`)
    }
    if (!input.dryRun) { firewall(app).flushBans(); firewall(app).syncShared() }
    if (!input.dryRun) console.log('A running server picks the change up within a minute (with SEPARE_FIREWALL_SHARED=sqlite at once; a ban by this command is otherwise read on its next start)')
    return 0
  } catch (e) { printError(e); return 1 }
}
