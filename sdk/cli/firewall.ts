// WS-F (TES-269), TES-767, TES-818: `separe firewall` on this server's data (the server's own code, like Server admin ›
// Firewall). The website rule snapshot for withSepareFirewall is `separe pull firewall` (./deploy.ts).
//   separe firewall                         the curated lists in use, their public sources and every ban of every scope
//   separe firewall block <address|range> [--duration 1h|24h|7d|permanent] [--scope instance|<project>] [--reason …] [--mode enforce|monitor] [--dry-run]
//   separe firewall unblock <address|range> [--scope instance|<project>] [--dry-run]
//   separe firewall update-lists [--file lists.json | --reset | --sources <ids|none>] [--dry-run] [--force]
import { parseArgs } from './args.ts'
import { resolve } from 'node:path'
import { CliError, FAIL_GLYPH, answer, minute, plural, printError, printTable, renamed, say, success } from './tty.ts'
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
    const info = fw.listsInfo() as { version?: string; source?: string; names?: Record<string, number> }
    answer(values.json, { lists: info, sources: sources.sources, custom: sources.custom, bans }, () => {
      say(`Lists ${info.version ?? '?'} (${info.source ?? 'builtin'})${info.names ? `: ${Object.entries(info.names).map(([n, c]) => `${n} ${c}`).join(', ')}` : ''}`)
      say(`  Lists URL: ${sources.custom.url ?? 'not set (SEPARE_FIREWALL_LISTS_URL)'}`)
      say('\nPublic sources')
      printTable(sources.sources.map((x) => [x.enabled ? 'on' : 'off', x.id, x.homepage, x.licence]), { header: ['STATE', 'SOURCE', 'HOMEPAGE', 'LICENCE'], status: [0], indent: 2 })
      say(bans.length ? `\nBans (${bans.length})` : '\nNo bans')
      if (bans.length) printTable(bans.map((b) => [b.target, b.scope, b.until ? minute(b.until) : '', String(b.hits), b.auto ? 'auto-ban' : 'manual', b.reason]), { header: ['TARGET', 'SCOPE', 'UNTIL', 'HITS', 'KIND', 'REASON'], indent: 2 })
    })
    return 0
  }
  // update-lists
  const opts = { dryRun: !!values['dry-run'], force: !!values.force, by: 'cli' }
  const picked = [values.file, values.reset, values.sources].filter((x) => x !== undefined && x !== false).length
  if (picked > 1) { printError(new CliError('--file, --reset and --sources do not go together', { code: 'bad_request', hint: 'separe firewall update-lists --sources ai-robots-txt --dry-run' })); return 1 }
  try {
    const report = await updateLists(fw, values, opts, actor)
    answer(values.json, report, () => printUpdate(report))
    return 0
  } catch (e) {
    printError(e)
    return 1
  }
}

type Fw = import('../../src/firewall/index.ts').Firewall

type Lists = ReturnType<Fw['applyListsDocument']>
type Check = Awaited<ReturnType<Fw['checkLists']>>
type Diff = Record<string, { added: (string | { pattern: string })[]; removed: unknown[] }>

/** What `update-lists` did, or with --dry-run would do (its --json). The parts that did not run are left out. */
interface UpdateReport {
  dryRun: boolean
  /** Whether lists or sources changed (with --dry-run: would change). */
  changed: boolean
  /** The lists of the file, the lists URL or the release. */
  lists?: Lists
  /** The public sources chosen with --sources. */
  sources?: string[]
  /** What the check of the public sources found. */
  check?: Check
  /** The entries per list that came from the public sources. */
  applied?: Record<string, number>
}

async function updateLists(fw: Fw, values: Record<string, string | boolean | undefined>, opts: { dryRun: boolean; force: boolean; by: string }, actor: { kind: 'system'; id: null; label: string }): Promise<UpdateReport> {
  const report: UpdateReport = { dryRun: opts.dryRun, changed: false }
  const file = str(values.file)
  if (file || values.reset || (!values.sources && fw.listSources().custom.configured)) {
    const doc = file ? readJsonFile(resolve(file), file) : undefined
    report.lists = values.reset ? fw.resetLists(opts) : file ? fw.applyListsDocument(doc, { source: 'file', by: 'cli' }, opts) : await fw.updateListsFromUrl(opts)
    report.changed = report.lists.changed
    if (report.changed && !opts.dryRun) fw.syncShared() // tell other processes at once when the shared backend is on
    if (file || values.reset) return report
  }
  // The public sources: --sources chooses them (stored), then they are checked and merged.
  const ids = str(values.sources)
  if (ids !== undefined) {
    const chosen = ids === 'none' ? [] : ids.split(',').map((x) => x.trim()).filter(Boolean)
    const before = fw.listSources().selected
    report.sources = opts.dryRun ? chosen : fw.setListSources(chosen, { by: 'cli', actor }).selected
    report.changed ||= [...before].sort().join() !== [...report.sources].sort().join()
    if (ids === 'none' || opts.dryRun) return report
  } else if (!fw.listSources().selected.length) return report
  report.check = await fw.checkLists({ by: 'cli', actor })
  report.changed ||= !report.check.upToDate
  if (opts.dryRun || report.check.upToDate) return report
  report.applied = (await fw.applyLists({ checkId: report.check.id, by: 'cli', actor })).lists.added ?? {}
  fw.syncShared()
  return report
}

const PICKED_UP = 'A running server picks them up within a minute.'
const counts = (x: Record<string, number>): string => Object.entries(x).map(([n, c]) => `${n} ${c}`).join(', ')

/** What changes per list, a line each. */
function printDiff(diff: Diff): void {
  for (const [name, d] of Object.entries(diff)) {
    const some = d.added.slice(0, 5).map((x) => (typeof x === 'string' ? x : x.pattern)).join(', ')
    say(`  ${name}: +${d.added.length} -${d.removed.length}${some ? ` (added ${some}${d.added.length > 5 ? ', …' : ''})` : ''}`)
  }
}

function printUpdate(r: UpdateReport): void {
  const { lists, sources, check } = r
  if (lists) {
    say(!lists.changed ? `The lists are unchanged (${lists.lists.version})` : r.dryRun ? `Dry run: would activate lists ${lists.lists.version} (${lists.lists.source})` : success(`Activated lists ${lists.lists.version} (${lists.lists.source}). ${PICKED_UP}`))
    printDiff(lists.diff)
  }
  if (sources) say(r.dryRun ? `Dry run: the sources would be ${sources.join(', ') || 'none'}` : success(`Sources: ${sources.join(', ') || 'none'}`))
  if (check) {
    say(check.upToDate ? 'The lists are up to date' : `Check ${check.id}: ${plural(Object.values(check.counts).reduce((n, x) => n + x.added + x.removed, 0), 'change')}`)
    for (const s of check.sources) {
      const v = s.version ? ` ${s.version.etag ?? s.version.sha256.slice(0, 12)}` : ''
      const skipped = counts(s.skipped)
      say(`  ${s.error ? FAIL_GLYPH : '✓'} ${s.id}${v}: ${s.error ? `failed (${s.error.message}); keeps ${plural(s.kept, 'entry', 'entries')}` : `${s.total} in the source, ${s.merged} new`}${skipped ? `; skipped: ${skipped}` : ''}`)
    }
    if (check.custom) say(`  Lists URL: ${check.custom.status}${check.custom.version ? ` (${check.custom.version})` : ''}`)
    printDiff(check.diff)
  }
  if (r.applied) say(success(`Applied the entries of the sources: ${counts(r.applied)}. ${PICKED_UP}`))
  if (!lists && !sources && !check) say(`No public sources are chosen and no lists URL is set: nothing to update.\nNext: ${renamed('separe firewall update-lists', 'err')} --sources ai-robots-txt,crawler-user-agents`)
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
    // Stored and announced before the answer, in every form of it (--json too).
    if (!input.dryRun) { firewall(app).flushBans(); firewall(app).syncShared() }
    if (values.json) { answer(true, r, ''); return 0 }
    const done = (did: string, would: string, what: string) => say(r.dryRun ? `Dry run: would ${would} ${what}` : success(`${did} ${what}`))
    if (sub === 'block') {
      const b = r as Awaited<ReturnType<typeof blockClient>>
      done('Blocked', 'block', `${b.plan.target} in ${b.plan.scope}${b.plan.until ? ` until ${minute(b.plan.until)} UTC` : ' (blocked-clients rule)'}`)
      say(`  Last 24 hours: ${plural(b.preview.securityEvents, 'security event')}${b.preview.requests !== null ? `, ${plural(b.preview.requests, 'logged request')}` : ''}`)
      if ('warning' in b && b.warning) say(`! ${b.warning}`)
    } else {
      const u = r as ReturnType<typeof unblockClient>
      done('Lifted', 'lift', `${[u.plan.ban ? 'the ban' : null, u.plan.rule ? 'the permanent block' : null].filter(Boolean).join(' and ')} of ${u.plan.target} in ${u.plan.scope}`)
    }
    if (!input.dryRun) say('  A running server picks the change up within a minute (with SEPARE_FIREWALL_SHARED=sqlite at once; a ban by this command is otherwise read on its next start).')
    return 0
  } catch (e) { printError(e); return 1 }
}
