// SPDX-License-Identifier: MIT

// WS-F (TES-269): `separe firewall pull | lists`; TES-767: `block | unblock | bans` (this server's data).
//   separe firewall pull --url http://cms --project <id> [--token <read token>] [--out separe.firewall.json]
//   separe firewall lists [show]
//   separe firewall lists update [--file lists.json | --reset | --from-sources] [--dry-run] [--force]
//   separe firewall lists sources [show | set <id,…|none>] (WS-R)
//   separe firewall block <address|range> [--duration 1h|24h|7d|permanent] [--scope instance|<project>] [--reason …] [--mode enforce|monitor] [--dry-run]
//   separe firewall unblock <address|range> [--scope instance|<project>] [--dry-run]
//   separe firewall bans                    every ban of every scope, with its hits
import { parseArgs } from './args.ts'
import { resolve } from 'node:path'
import { CliError, printError, formatHelp } from './tty.ts'
import { str, readJsonFile, writeOut } from './args.ts'
import { siteRemote, remoteJson, remoteToken, remoteProject, projectPath, loadSiteConfig } from './remote.ts'
import { localServer } from './local-backend.ts'

const HELP = `separe firewall pull          write the website rule snapshot for withSepareFirewall (bundle it with a static or edge site)
    --url <cms> --project <id> [--token <read token>] [--out separe.firewall.json] [--config <file>]
                                default: separe.config.* (api.url, projectId), SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_READ_TOKEN or SEPARE_TOKEN
separe firewall lists          the curated user-agent lists in use (version, source, sizes)
separe firewall lists update   update the curated lists on this server's database
    [--file lists.json]         a lists document (default: download SEPARE_FIREWALL_LISTS_URL)
    [--reset]                   back to the lists built into this release
    [--from-sources]            download the selected public sources and merge them (--dry-run shows the diff)
    [--dry-run] [--force]       show the change only / accept a version that is not newer
separe firewall lists sources  the public sources (ai-robots-txt, crawler-user-agents), the last check and apply
separe firewall lists sources set <ids|none>   choose sources, comma separated: ai-robots-txt,crawler-user-agents
separe firewall block <address|range>   stop a client on this server: a ban (anonymous requests refused) or a permanent rule
    [--duration 1h|24h|7d|permanent]    default 24h; permanent adds it to the blocked-clients rule of the scope
    [--scope instance|<project id>]     default instance (every project)
    [--reason <text>] [--mode enforce|monitor] [--dry-run]   --mode turns the scope's firewall on when it is off
separe firewall unblock <address|range> [--scope …] [--dry-run]   lift the ban and the permanent block
separe firewall bans           every ban of every scope: target, reason, until, hits`

export async function firewallCli(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, strict: true, options: {
    url: { type: 'string' }, project: { type: 'string' }, token: { type: 'string' }, out: { type: 'string' }, config: { type: 'string' },
    file: { type: 'string' }, reset: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, force: { type: 'boolean' }, 'from-sources': { type: 'boolean' },
    duration: { type: 'string' }, scope: { type: 'string' }, reason: { type: 'string' }, mode: { type: 'string' }, json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  } })
  if (values.help) { console.log(formatHelp(HELP)); return 0 }

  if (sub === 'pull') {
    let r
    try {
      r = siteRemote(values, await loadSiteConfig(values, process.cwd()), { read: true })
      if (!r) throw new CliError('No server: separe firewall pull needs the URL of your Separe server', { code: 'bad_request', hint: 'Pass --url <server> --project <id> --token <read token>, set SEPARE_URL, SEPARE_PROJECT_ID and SEPARE_READ_TOKEN (also in .env.local or .env), or api.url and projectId in separe.config.ts. separe firewall --help shows the options' })
      remoteProject(r, 'Pass --project <id>, set SEPARE_PROJECT_ID, or projectId in separe.config.ts')
    } catch (e) { printError(e); return 1 }
    try {
      remoteToken(r, 'firewall pull needs a read token of the project')
      const snap = await remoteJson<{ version?: string; mode?: string; listsVersion?: string; rules?: unknown[] }>(r, 'GET', projectPath(r, '/firewall/snapshot'))
      if (!snap || !Array.isArray(snap.rules)) throw new CliError('firewall pull: the response is not a firewall snapshot')
      const file = str(values.out)
      writeOut(JSON.stringify(snap, null, 2) + '\n', file, () => {})
      console.error(`${file ? `Wrote ${file}: ` : ''}mode ${snap.mode}, ${snap.rules.length} website ${snap.rules.length === 1 ? 'rule' : 'rules'}, lists ${snap.listsVersion}, snapshot ${snap.version}`)
      return 0
    } catch (e) { printError(e); return 1 }
  }

  if (sub === 'block' || sub === 'unblock' || sub === 'bans') return blockCli(sub, positionals, values)

  if (sub === 'lists') {
    const action = positionals[0] ?? 'show'
    if (action !== 'show' && action !== 'update' && action !== 'sources') { console.error(formatHelp(HELP)); return 1 }
    let server
    try { server = localServer(`separe firewall lists ${action}`) } catch (e) { printError(e); return 1 }
    const { App, loadConfig, firewall } = server
    const fw = firewall(new App(loadConfig()))
    if (action === 'show') { console.log(JSON.stringify(fw.listsInfo(), null, 2)); return 0 }
    const actor = { kind: 'system' as const, id: null, label: 'cli' }
    if (action === 'sources') return listSourcesCli(fw, positionals.slice(1), actor)
    const opts = { dryRun: !!values['dry-run'], force: !!values.force, by: 'cli' }
    if (values['from-sources']) {
      if (values.file || values.reset) { console.error('--from-sources cannot be combined with --file or --reset'); return 1 }
      try {
        const check = await fw.checkLists({ by: 'cli', actor })
        printCheck(check)
        if (opts.dryRun || check.upToDate) return 0
        const r = await fw.applyLists({ checkId: check.id, by: 'cli', actor })
        console.log(`Applied: ${Object.entries(r.lists.added ?? {}).map(([n, c]) => `${n} ${c}`).join(', ')} entries from sources. A running server picks them up within a minute`)
        fw.syncShared()
        return 0
      } catch (e) { printError(e); return 1 }
    }
    try {
      const file = str(values.file)
      const doc = file ? readJsonFile(resolve(file), file) : undefined
      const r = values.reset ? fw.resetLists(opts) : file ? fw.applyListsDocument(doc, { source: 'file', by: 'cli' }, opts) : await fw.updateListsFromUrl(opts)
      for (const [name, d] of Object.entries(r.diff)) console.log(`  ${name}: +${d.added.length} -${d.removed.length}${d.added.length ? `  (added ${d.added.slice(0, 5).join(', ')}${d.added.length > 5 ? ', …' : ''})` : ''}`)
      if (!r.changed) console.log(`Lists unchanged (${r.lists.version})`)
      else console.log(`${r.dryRun ? 'Dry run: would activate' : 'Active:'} lists ${r.lists.version} (${r.lists.source})${r.dryRun ? '' : '. A running server picks them up within a minute'}`)
      if (r.changed && !r.dryRun) fw.syncShared() // tell other processes at once when the shared backend is on
      return 0
    } catch (e) {
      printError(e)
      return 1
    }
  }
  console.log(formatHelp(HELP))
  return sub === '--help' || sub === '-h' || values.help ? 0 : 1 // TES-467: a bare group (or an unknown subcommand) exits 1
}

type Fw = import('../../src/firewall/index.ts').Firewall
type Actor = { kind: 'system'; id: null; label: string }

function listSourcesCli(fw: Fw, args: string[], actor: Actor): number {
  const [sub = 'show', ids] = args
  try {
    if (sub === 'set') {
      if (!ids) { console.error('Usage: separe firewall lists sources set <ai-robots-txt,crawler-user-agents | none>'); return 1 }
      const list = ids === 'none' ? [] : ids.split(',').map((x) => x.trim()).filter(Boolean)
      const r = fw.setListSources(list, { by: 'cli', actor })
      console.log(`Sources: ${r.selected.join(', ') || 'none'}. Run separe firewall lists update --from-sources --dry-run to see the change`)
      return 0
    }
    if (sub !== 'show') { console.error(formatHelp(HELP)); return 1 }
    const r = fw.listSources()
    for (const s of r.sources) console.log(`${s.enabled ? '[x]' : '[ ]'} ${s.id.padEnd(20)} ${s.licence}  ${s.homepage}`)
    console.log(`Custom lists URL: ${r.custom.url ?? 'not set (SEPARE_FIREWALL_LISTS_URL)'}`)
    if (r.lastCheck) console.log(`Last check: ${r.lastCheck.checkedAt}${r.lastCheck.upToDate ? ', up to date' : ''}`)
    if (r.applied) console.log(`Last apply: ${r.applied.appliedAt}${r.applied.appliedBy ? ` by ${r.applied.appliedBy}` : ''} (${Object.entries(r.applied.added).map(([n, c]) => `${n} +${c}`).join(', ')})`)
    return 0
  } catch (e) { printError(e); return 1 }
}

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

/** TES-767: block, unblock and list bans on this machine's data (the server's own code, like Server admin › Live traffic). */
async function blockCli(sub: 'block' | 'unblock' | 'bans', positionals: string[], values: Record<string, unknown>): Promise<number> {
  let server
  try { server = localServer(`separe firewall ${sub}`) } catch (e) { printError(e); return 1 }
  const { App, loadConfig, firewall, blockClient, unblockClient, blockInput, allBans } = server
  const app = new App(loadConfig())
  try {
    if (sub === 'bans') {
      const bans = allBans(app)
      if (values.json) { console.log(JSON.stringify({ bans }, null, 2)); return 0 }
      if (!bans.length) { console.log('No bans'); return 0 }
      for (const b of bans) console.log(`${b.target.padEnd(24)} ${b.scope.padEnd(12)} until ${b.until}  ${String(b.hits).padStart(6)} hits  ${b.auto ? 'auto-ban' : 'manual'}: ${b.reason}`)
      return 0
    }
    const target = positionals[0]
    if (!target) { console.error(`Usage: separe firewall ${sub} <address|range> [--scope instance|<project>]${sub === 'block' ? ' [--duration 1h|24h|7d|permanent] [--reason …]' : ''} [--dry-run]`); return 1 }
    const input = blockInput(app, { target, scope: values.scope, ...(sub === 'block' ? { duration: values.duration, reason: values.reason, mode: values.mode } : {}), dryRun: !!values['dry-run'] }, { duration: sub === 'block' })
    const cli = { kind: 'anonymous' } as const // the server CLI: recorded as the system (cli)
    const r = sub === 'block' ? blockClient(app, input, cli) : unblockClient(app, input, cli)
    if (values.json) { console.log(JSON.stringify(r, null, 2)); return 0 }
    if (sub === 'block') {
      const b = r as ReturnType<typeof blockClient>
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
