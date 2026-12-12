// TES-396 (0.42): `separe site-address show | check | set` on the server (opens the database in SEPARE_DATA_DIR or
// SEPARE_DATABASE_URL; a running server picks a change up within 10 seconds). In Docker:
//   docker compose exec separe separe-server site-address set cms.example.com --dry-run
// Agents elsewhere use the MCP tool get_instance_status, and PUT /v1/instance/site-address (MCP call_api).
import { parseArgs } from '../../sdk/cli/args.ts'
import { CliError, printError, formatHelp } from '../../sdk/cli/tty.ts'
import type { ChangeResult, SiteAddressCheck, SiteAddressView } from '../setup/site-address.ts'
import type { BaseDomainChange, BaseDomainView } from '../setup/project-hosts.ts'

const HELP = `Site address: the address of this server (Studio at <address>/admin/, API at /v1, MCP at /mcp)

  separe site-address show [--json]
  separe site-address check <address> [--json]
  separe site-address set <address> [--dry-run] [--grace-days 30] [--skip-checks] [--skip-certificate] [--json]
  separe site-address base-domain <domain | off> [--dry-run] [--json]

  check   DNS and a token round-trip on port 80 through the address; names the cause when it fails
  set     checks, gets the certificate (Caddy, on demand), switches; the old address redirects (301) for
          --grace-days. --dry-run lists what the change affects and runs the checks without changing anything.
          --skip-checks and --skip-certificate store the address directly (the installer uses both before the
          first start).
  base-domain   project hosts: https://<projectId>.<domain>/v1/… serves each project's API (like Sanity's
          <projectId>.api.sanity.io). Needs a wildcard DNS record *.<domain>; --dry-run checks it. off turns them off.

Runs on the server. A running server picks the change up within 10 seconds.
Locked while SEPARE_PUBLIC_URL is set in the environment (.env): remove it and restart to change the address here.
Guides: docs/self-hosting/site-address.md, docs/self-hosting/project-hosts.md`

export async function siteAddressCli(argv: string[]): Promise<number> {
  let v: Record<string, string | boolean | undefined>, pos: string[]
  try {
    ({ values: v, positionals: pos } = parseArgs({
      args: argv, allowPositionals: true, strict: true,
      options: { json: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, 'grace-days': { type: 'string' }, 'skip-checks': { type: 'boolean' }, 'skip-certificate': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
    }))
  } catch (e) { printError(e); return 2 }
  const sub = pos[0]
  if (v.help || !sub) { console.log(formatHelp(HELP)); return v.help ? 0 : 1 } // TES-467: a bare group (or an unknown subcommand) exits 1
  if (!['show', 'check', 'set', 'base-domain'].includes(sub)) { printError(new CliError(`Unknown command: separe site-address ${sub}`, { code: 'unknown_command', hint: `separe site-address --help shows the subcommands and options` })); return 1 }
  if (sub !== 'show' && !pos[1]) { printError(new CliError(`separe site-address ${sub} needs ${sub === 'base-domain' ? 'a domain, such as api.example.com, or off' : 'an address, such as cms.example.com'}`, { code: 'bad_request', hint: `separe site-address --help shows the subcommands and options` })); return 2 }
  const graceDays = v['grace-days'] === undefined ? undefined : Number(v['grace-days'])
  if (graceDays !== undefined && !Number.isInteger(graceDays)) { console.error('--grace-days must be a whole number of days'); return 2 }

  const { loadConfig } = await import('../config.ts')
  const { App } = await import('../server/context.ts')
  const sa = await import('../setup/site-address.ts')
  const ph = await import('../setup/project-hosts.ts') // TES-417
  const app = new App(loadConfig())
  try {
    let out: unknown
    if (sub === 'show') out = { ...sa.siteAddressView(app), projectHosts: ph.baseDomainView(app) }
    else if (sub === 'base-domain') {
      const r = await ph.setBaseDomain(app, pos[1] === 'off' ? null : pos[1], { dryRun: !!v['dry-run'] })
      if (r.changed) app.activity.record({ action: 'instance.base_domain_changed', actor: { kind: 'system', id: 'cli', label: 'separe site-address' }, target: { type: 'instance', id: 'base_domain' }, details: { from: r.from, to: r.to, via: 'cli' } })
      out = r
    }
    else if (sub === 'check') out = await sa.checkSiteAddress(app, pos[1])
    else if (v['skip-checks'] && v['skip-certificate'] && !v['dry-run']) {
      // The direct path: no checks, no warm-up, no redirect from a local default address.
      const before = app.config.publicUrl
      sa.setSiteAddressDirect(app, pos[1], null)
      out = { changed: before !== app.config.publicUrl, from: before, to: app.config.publicUrl, siteAddress: sa.siteAddressView(app) }
    } else {
      const r = await sa.changeSiteAddress(app, pos[1], { dryRun: !!v['dry-run'], graceDays, skipChecks: !!v['skip-checks'], skipCertificate: !!v['skip-certificate'] })
      if (r.changed) app.activity.record({ action: 'instance.site_address_changed', actor: { kind: 'system', id: 'cli', label: 'separe site-address' }, target: { type: 'instance', id: 'site_address' }, details: { from: r.from, to: r.to, graceDays: r.graceDays, via: 'cli' } })
      out = r
    }
    if (v.json) console.log(JSON.stringify(out, null, 2))
    else console.log(sub === 'show' ? renderView(out as SiteAddressView & { projectHosts: BaseDomainView }) : sub === 'base-domain' ? renderBaseDomain(out as BaseDomainChange) : sub === 'check' ? renderCheck(out as SiteAddressCheck) : 'affects' in (out as object) ? renderChange(out as ChangeResult) : `Site address: ${(out as { to: string }).to}`)
    return sub === 'check' && !(out as SiteAddressCheck).ok ? 1 : 0
  } catch (e) {
    if (v.json) console.log(JSON.stringify((e as { toJSON?: () => unknown }).toJSON?.() ?? { error: { code: 'error', message: (e as Error).message } }, null, 2))
    else printError(e)
    return 1
  } finally {
    ;(app.admin.db as unknown as { flush?: () => void }).flush?.()
    app.admin.db.close()
  }
}

function renderView(s: SiteAddressView & { projectHosts: BaseDomainView }): string {
  return [
    `Site address: ${s.url} (${s.source === 'env' ? 'locked: SEPARE_PUBLIC_URL' : s.source === 'stored' ? 'setting' : 'default'})`,
    ...(s.lockHint ? [`  ${s.lockHint}`] : []),
    ...(s.previous ? [`Previous:     ${s.previous.url} (${s.previous.redirecting ? `redirects until ${s.previous.until}` : 'no longer redirected'})`] : []),
    ...(s.pending ? [`Pending:      ${s.pending.url} (since ${s.pending.since})`] : []),
    ...(s.mediaUrl ? [`Media:        ${s.mediaUrl}`] : []),
    ...(s.serverIps.length ? [`Server IPs:   ${s.serverIps.join(', ')}`] : []),
    `Certificates: ${s.tls.onDemand ? 'Caddy, on demand' : 'your proxy'}${s.tls.staging ? ' (Let\'s Encrypt staging)' : ''}`,
    `Project hosts: ${s.projectHosts.pattern ? `${s.projectHosts.pattern}/v1 (setting)` : 'off'}`,
  ].join('\n')
}

function renderBaseDomain(r: BaseDomainChange): string {
  const lines = [r.dryRun ? `Dry run: project hosts ${r.from ?? 'off'} → ${r.to ?? 'off'} (nothing changed)` : r.changed ? `Project hosts: ${r.from ?? 'off'} → ${r.to ?? 'off'}` : `Project hosts are ${r.to ?? 'off'} already.`]
  if (r.to) lines.push(`  https://<projectId>.${r.to}/v1/… serves each project's API`)
  if (r.check) lines.push(`${r.check.ok ? 'ok   ' : 'warn '} ${r.check.message}`, ...(r.check.hint ? [`      ${r.check.hint}`] : []))
  for (const w of r.warnings) if (!r.check || !w.startsWith(r.check.message)) lines.push(`warn  ${w}`)
  return lines.join('\n')
}

function renderCheck(c: SiteAddressCheck): string {
  const lines = [`${c.ok ? 'ok   ' : 'fail '} ${c.message}`]
  if (c.hint) lines.push(`      ${c.hint}`)
  lines.push(`      DNS: A ${c.dns.a.join(', ') || '(none)'}; AAAA ${c.dns.aaaa.join(', ') || '(none)'}${c.dns.skipped ? ` (${c.dns.skipped})` : ''}`)
  for (const a of c.roundTrip.attempts) lines.push(`      IPv${a.family}: ${a.ok ? `ok in ${a.ms} ms` : a.tested ? `failed (${a.status ? `HTTP ${a.status}` : a.error})` : `not tested (${a.error})`}`)
  for (const w of c.warnings) lines.push(`warn  ${w}`)
  return lines.join('\n')
}

function renderChange(r: ChangeResult): string {
  if (!r.changed && !r.dryRun) return `The site address is ${r.to} already.`
  const lines = [r.dryRun ? `Dry run: ${r.from} → ${r.to} (nothing changed)` : `Changed: ${r.from} → ${r.to}`]
  if (r.checks) lines.push(renderCheck(r.checks))
  if (r.certificate) lines.push(`Certificate: ${r.certificate.issuer ?? '?'}, valid to ${r.certificate.validTo ?? '?'}`)
  if (r.previous) lines.push(`${r.from} redirects to ${r.to} until ${r.previous.until}`)
  if (r.assets) lines.push(`Media URLs rewritten: ${r.assets.rewritten}`)
  lines.push('', 'What it affects:')
  for (const a of r.affects) lines.push(`  - ${a.title}${a.count !== undefined ? ` (${a.count})` : ''}: ${a.impact}${a.items?.length ? `\n      ${a.items.join('\n      ')}` : ''}`)
  return lines.join('\n')
}
