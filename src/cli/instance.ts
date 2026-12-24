// TES-818: `separe instance`, the switches and the address of this server (Server admin in the Studio), from the
// database in SEPARE_DATA_DIR or SEPARE_DATABASE_URL; a running server picks a change up within seconds. In Docker:
//   docker compose exec separe separe-server instance on password      the way back in when nobody can sign in
//   docker compose exec separe separe-server instance off firewall     the way out when a firewall rule locked everyone out
//   separe instance                               the address, the project hosts, the modules and the sign-in methods
//   docker compose exec separe separe-server instance off allowed_addresses   the way back in when the allowed addresses locked everyone out
//   separe instance on|off <name> [<name> …]      modules (src/modules.ts), sign-in methods (password, magic_link) and allowed_addresses in one list
//   separe instance address check|set <address>   TES-396: DNS and a token round-trip; move the server to a new address
//   separe instance base-domain <domain|off>      TES-417: project hosts
//   separe instance move --to postgres://…|s3     0.17: the data to Postgres, the files to S3 (server stopped)
// Agents elsewhere use the MCP tools get_instance_status and update_settings { scope: "instance" }, and
// PUT /v1/instance/site-address (MCP call_api).
import { parseArgs, refuseFlags } from '../../sdk/cli/args.ts'
import { join, resolve } from 'node:path'
import { CliError, FAIL_GLYPH, answer, plural, printError, printTable, say, sayErr, success } from '../../sdk/cli/tty.ts'
import { str } from '../../sdk/cli/args.ts'
import { unknownSubcommand } from '../../sdk/cli/commands.ts'
import type { ChangeResult, SiteAddressCheck, SiteAddressView } from '../setup/site-address.ts'
import type { BaseDomainChange, BaseDomainView } from '../setup/project-hosts.ts'
import type { App } from '../server/context.ts'
import { helpText } from './help.ts'

export const INSTANCE_SUBCOMMANDS = ['on', 'off', 'address', 'base-domain', 'move']
type Values = Record<string, string | boolean | undefined>

export async function instanceCli(argv: string[]): Promise<number> {
  let v: Values, pos: string[]
  try {
    ({ values: v, positionals: pos } = parseArgs({
      args: argv, allowPositionals: true, strict: true,
      options: {
        json: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, 'grace-days': { type: 'string' }, 'skip-checks': { type: 'boolean' }, 'skip-certificate': { type: 'boolean' },
        to: { type: 'string' }, from: { type: 'string' }, schema: { type: 'string' }, help: { type: 'boolean', short: 'h' },
      },
    }))
  } catch (e) { printError(e); return 2 }
  const sub = pos[0]
  if (v.help) { console.log(helpText('instance')); return 0 }
  if (sub && !INSTANCE_SUBCOMMANDS.includes(sub)) { printError(new CliError(unknownSubcommand('instance', sub).message, unknownSubcommand('instance', sub))); return 1 }
  // TES-977: `off <name> --dry-run` switched it off. A flag that would do nothing is refused.
  if (sub) try { refuseFlags(v, 'instance', sub, { 'dry-run': ['address', 'base-domain', 'move'] }) } catch (e) { printError(e); return 2 }
  if (sub === 'move') return move(v)
  if ((sub === 'on' || sub === 'off') && pos.length < 2) { printError(new CliError(`separe instance ${sub} needs a name: a module, a sign-in method or allowed_addresses`, { code: 'bad_request', hint: `separe instance (it lists the names and their state)` })); return 2 }
  if (sub === 'address' && (!['check', 'set'].includes(pos[1] ?? '') || !pos[2])) { printError(new CliError('separe instance address needs check or set and an address, such as cms.example.com', { code: 'bad_request', hint: 'separe instance address check cms.example.com' })); return 2 }
  if (sub === 'base-domain' && !pos[1]) { printError(new CliError('separe instance base-domain needs a domain, such as api.example.com, or off', { code: 'bad_request', hint: 'separe instance base-domain api.example.com --dry-run' })); return 2 }
  const graceDays = v['grace-days'] === undefined ? undefined : Number(v['grace-days'])
  if (graceDays !== undefined && !Number.isInteger(graceDays)) { printError(new CliError('--grace-days must be a whole number of days', { code: 'bad_flag', hint: 'separe instance address set cms.example.com --grace-days 30' })); return 2 }

  // TES-818: the names of `on|off` are modules, sign-in methods or allowed_addresses (TES-993); an unknown one is refused before anything changes.
  const { checkModuleChanges, setInstanceModules, MODULES, NOT_MODULES } = await import('../modules.ts')
  const { isMethodId, setSignInMethods, METHOD_IDS } = await import('../auth/sign-in-methods.ts')
  const { ALLOWED_ADDRESSES_NAME, allowedAddresses, emptyList, setAllowedAddresses } = await import('../auth/allowed-addresses.ts')
  const names = sub === 'on' || sub === 'off' ? pos.slice(1) : []
  const unknown = names.filter((n) => !(MODULES as readonly string[]).includes(n) && !isMethodId(n) && n !== ALLOWED_ADDRESSES_NAME)
  // TES-888: a name that was a module says where it is decided now.
  const moved = unknown.filter((n) => Object.hasOwn(NOT_MODULES, n))
  if (moved.length) {
    printError(new CliError(`${moved.join(', ')} ${moved.length === 1 ? 'is not a module' : 'are not modules'}: nothing was changed`, { code: 'not_a_module', details: { names: moved, modules: [...MODULES] },
      hint: moved.map((n) => NOT_MODULES[n]).join('. ') }), { json: !!v.json })
    return 1
  }
  if (unknown.length) {
    printError(new CliError(`Unknown name: ${unknown.join(', ')}`, { code: 'unknown_module', details: { modules: [...MODULES], signIn: [...METHOD_IDS], access: [ALLOWED_ADDRESSES_NAME] },
      hint: `separe instance ${sub} ${MODULES[0]} (modules: ${MODULES.join(', ')}; sign-in methods: ${METHOD_IDS.join(', ')}; access: ${ALLOWED_ADDRESSES_NAME})` }), { json: !!v.json })
    return 1
  }

  const { loadConfig } = await import('../config.ts')
  const { App: AppClass } = await import('../server/context.ts')
  const sa = await import('../setup/site-address.ts')
  const ph = await import('../setup/project-hosts.ts')
  const app = new AppClass(loadConfig())
  try {
    if (sub === 'on' || sub === 'off') {
      const methods = names.filter((n) => isMethodId(n))
      const modules = names.filter((n) => !isMethodId(n) && n !== ALLOWED_ADDRESSES_NAME)
      // TES-993: the list stays as it is; an empty one is refused, since it lets nobody in.
      if (names.includes(ALLOWED_ADDRESSES_NAME)) {
        if (sub === 'on' && !allowedAddresses(app).entries.length) throw emptyList()
        setAllowedAddresses(app, { enabled: sub === 'on' }, { by: 'cli', actor: { kind: 'system', id: 'cli', label: 'separe instance' } })
      }
      // Sign-in methods first: turning one off runs the lock-out guard (an instance admin with a verified address must exist).
      if (methods.length) {
        const changed = setSignInMethods(app, Object.fromEntries(methods.map((m) => [m, sub === 'on'])), { actor: null, by: 'cli' })
        if (Object.keys(changed).length) app.activity.record({ action: 'instance.sign_in_methods_updated', actor: { kind: 'system', id: 'cli', label: 'separe instance' }, target: { type: 'instance', id: 'sign-in-methods' }, details: { changes: changed } })
      }
      if (modules.length) {
        const changes = checkModuleChanges(Object.fromEntries(modules.map((m) => [m, sub === 'on'])))
        setInstanceModules(app, changes)
        app.activity.record({ action: 'instance.modules', actor: { kind: 'system', id: 'cli', label: 'separe instance' }, details: { changes } })
      }
      if (!v.json) say(`${success(`Turned ${sub} ${names.join(', ')}. A running server picks it up within seconds.`)}\n`)
      return await show(app, v, { switches: true })
    }
    if (!sub) return await show(app, v, { switches: true, address: true })
    let out: unknown
    if (sub === 'base-domain') {
      const r = await ph.setBaseDomain(app, pos[1] === 'off' ? null : pos[1], { dryRun: !!v['dry-run'] })
      if (r.changed) app.activity.record({ action: 'instance.base_domain_changed', actor: { kind: 'system', id: 'cli', label: 'separe instance' }, target: { type: 'instance', id: 'base_domain' }, details: { from: r.from, to: r.to, via: 'cli' } })
      out = r
    } else if (pos[1] === 'check') out = await sa.checkSiteAddress(app, pos[2])
    else if (v['skip-checks'] && v['skip-certificate'] && !v['dry-run']) {
      // The direct path: no checks, no warm-up, no redirect from a local default address.
      const before = app.config.publicUrl
      sa.setSiteAddressDirect(app, pos[2], null)
      out = { changed: before !== app.config.publicUrl, from: before, to: app.config.publicUrl, siteAddress: sa.siteAddressView(app) }
    } else {
      const r = await sa.changeSiteAddress(app, pos[2], { dryRun: !!v['dry-run'], graceDays, skipChecks: !!v['skip-checks'], skipCertificate: !!v['skip-certificate'] })
      if (r.changed) app.activity.record({ action: 'instance.site_address_changed', actor: { kind: 'system', id: 'cli', label: 'separe instance' }, target: { type: 'instance', id: 'site_address' }, details: { from: r.from, to: r.to, graceDays: r.graceDays, via: 'cli' } })
      out = r
    }
    answer(v.json, out, sub === 'base-domain' ? renderBaseDomain(out as BaseDomainChange) : pos[1] === 'check' ? renderCheck(out as SiteAddressCheck) : 'affects' in (out as object) ? renderChange(out as ChangeResult) : success(`The site address is ${(out as { to: string }).to}`))
    return pos[1] === 'check' && !(out as SiteAddressCheck).ok ? 1 : 0
  } catch (e) {
    printError(e, { json: !!v.json, ...(v.json ? { print: (l: string) => console.log(l) } : {}) })
    return 1
  } finally {
    ;(app.admin.db as unknown as { flush?: () => void }).flush?.()
    app.admin.db.close()
  }
}

/** `separe instance`: the address and the project hosts, then one table of the modules, the sign-in methods and the allowed addresses. */
async function show(app: App, v: Values, o: { switches: boolean; address?: boolean }): Promise<number> {
  const { moduleStates, MODULE_INFO } = await import('../modules.ts')
  const { signInMethodsView } = await import('../auth/sign-in-methods.ts')
  const { ALLOWED_ADDRESSES_NAME, allowedAddresses } = await import('../auth/allowed-addresses.ts')
  const sa = await import('../setup/site-address.ts')
  const ph = await import('../setup/project-hosts.ts')
  const modules = moduleStates(app)
  const methods = signInMethodsView(app, null).methods
  const addresses = allowedAddresses(app)
  const access = [{ id: ALLOWED_ADDRESSES_NAME, enabled: addresses.enabled, entries: addresses.entries.length, credentials: addresses.credentials }]
  const address = o.address ? { ...sa.siteAddressView(app), projectHosts: ph.baseDomainView(app) } : undefined
  if (v.json) { console.log(JSON.stringify({ ...(address ? { siteAddress: address } : {}), modules, signIn: methods, access }, null, 2)); return 0 }
  if (address) say(`${renderView(address)}\n`)
  // TES-811: one table: column widths from the content, the state in the status colours
  printTable([
    ...modules.map((m) => [m.enabled ? 'on' : 'off', m.name, 'module', MODULE_INFO[m.name].title, m.source === 'default' ? 'default' : 'set for the server']),
    ...methods.map((m) => [m.enabled ? 'on' : 'off', m.id, 'sign-in', m.title, m.enabled && m.problem ? `cannot be used: ${m.problem.message}` : '']),
    ...access.map((a) => [a.enabled ? 'on' : 'off', a.id, 'access', 'Allowed addresses', `${a.entries} ${a.entries === 1 ? 'entry' : 'entries'} on the list${a.enabled && a.credentials ? ', tokens and agents too' : ''}`]),
  ], { header: ['STATE', 'NAME', 'KIND', 'WHAT', 'NOTE'], status: [0] })
  return 0
}

/** `separe instance move --to <postgres://…|s3>`: one command for every storage move (0.17). Stop the server first. */
async function move(values: Values): Promise<number> {
  const to = str(values.to)
  if (!to) { printError(new CliError('separe instance move needs --to <postgres://…|s3>', { code: 'bad_request', hint: 'separe instance move --to postgres://separe@localhost/separe --dry-run' })); return 1 }
  const { loadConfig } = await import('../config.ts')
  const json = !!values.json
  const dryRun = !!values['dry-run']
  try {
    const config = loadConfig()
    const log = json ? () => {} : (l: string) => sayErr(`  ${l}`)
    if (/^postgres(ql)?:\/\//i.test(to)) {
      const { migrateDatabase } = await import('../store/migrate.ts')
      const { analyticsPlace } = await import('../analytics/target.ts')
      const from = str(values.from) ?? `sqlite:${join(config.dataDir, 'separe.db')}`
      const r = migrateDatabase({ from: resolve(from.replace(/^sqlite:(\/\/)?/i, '')), to, schema: str(values.schema) ?? config.databaseSchema, dryRun, log })
      if (json) console.log(JSON.stringify(r, null, 2))
      else {
        const rows = r.tables.reduce((n, t) => n + t.source, 0)
        say(`${dryRun ? 'Dry run: would copy' : `${r.ok ? '✓' : FAIL_GLYPH} Copied`} ${plural(rows, 'row')} in ${plural(r.tables.length, 'table')} from ${r.from} to ${r.to}${!dryRun && r.ok ? ', counts verified' : ''}`)
        for (const w of r.warnings) say(`! ${w}`)
        if (!dryRun && r.ok) say(`Next: set SEPARE_DATABASE_URL (and SEPARE_DATABASE_SCHEMA if you used --schema) and start Separe.${analyticsPlace(config).engine === 'sqlite' ? ' The analytics stay in SQLite (analytics.db); once Separe runs on Postgres, `separe analytics setup --to main` moves them there too.' : ' The analytics stay in their own Postgres database.'}`)
      }
      return r.ok ? 0 : 1
    }
    if (to === 's3' || /^s3:\/\//i.test(to)) {
      if (!config.s3) throw new CliError('S3 is not configured', { code: 's3_misconfigured', hint: 'Set SEPARE_S3_URL=s3://ACCESS_KEY:SECRET@endpoint-host/bucket?region=… (docs/self-hosting/storage.md)' })
      const { migrateMedia } = await import('../store/migrate.ts')
      const from = str(values.from) ?? `local:${join(config.dataDir, 'blobs')}`
      const r = await migrateMedia({ from: resolve(from.replace(/^local:(\/\/)?/i, '')), s3: config.s3, cacheDir: join(config.dataDir, 'cache', 'blobs'), dryRun, log })
      if (json) console.log(JSON.stringify(r, null, 2))
      else {
        say(`${dryRun ? 'Dry run: would upload' : `${r.ok ? '✓' : FAIL_GLYPH} Uploaded`} ${dryRun ? r.files - r.existing : r.uploaded} of ${plural(r.files, 'file')} (${(r.bytes / 1048576).toFixed(1)} MB) from ${r.from} to ${r.to}; ${r.existing} already there`)
        if (!dryRun) say(r.ok ? `Verified: the bucket has ${r.verified === 1 ? 'the file' : `all ${plural(r.verified ?? 0, 'file')}`}.\nNext: set SEPARE_S3_URL on the server and restart.` : `Missing after upload: ${r.missing.slice(0, 10).join(', ')}${r.missing.length > 10 ? ', …' : ''}`)
      }
      return r.ok ? 0 : 1
    }
    throw new CliError(`Unknown --to ${JSON.stringify(to)}`, { code: 'bad_request', hint: 'Use --to postgres://… or --to s3' })
  } catch (e) {
    printError(e, json ? { json: true, print: (l) => console.log(l) } : {})
    return 1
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
  const lines = [r.dryRun ? `Dry run: project hosts ${r.from ?? 'off'} → ${r.to ?? 'off'} (nothing changed)` : r.changed ? success(`Project hosts: ${r.from ?? 'off'} → ${r.to ?? 'off'}`) : `Project hosts are ${r.to ?? 'off'} already.`]
  if (r.to) lines.push(`  https://<projectId>.${r.to}/v1/… serves each project's API`)
  if (r.check) lines.push(`${r.check.ok ? '✓' : '!'} ${r.check.message}`, ...(r.check.hint ? [`  ${r.check.hint}`] : []))
  for (const w of r.warnings) if (!r.check || !w.startsWith(r.check.message)) lines.push(`! ${w}`)
  return lines.join('\n')
}

function renderCheck(c: SiteAddressCheck): string {
  const lines = [`${c.ok ? '✓' : FAIL_GLYPH} ${c.message}`]
  if (c.hint) lines.push(`  ${c.hint}`)
  lines.push(`  DNS: A ${c.dns.a.join(', ') || '(none)'}; AAAA ${c.dns.aaaa.join(', ') || '(none)'}${c.dns.skipped ? ` (${c.dns.skipped})` : ''}`)
  for (const a of c.roundTrip.attempts) lines.push(`  IPv${a.family}: ${a.ok ? `ok in ${a.ms} ms` : a.tested ? `failed (${a.status ? `HTTP ${a.status}` : a.error})` : `not tested (${a.error})`}`)
  for (const w of c.warnings) lines.push(`! ${w}`)
  return lines.join('\n')
}

function renderChange(r: ChangeResult): string {
  if (!r.changed && !r.dryRun) return `The site address is ${r.to} already.`
  const lines = [r.dryRun ? `Dry run: ${r.from} → ${r.to} (nothing changed)` : success(`Changed the site address: ${r.from} → ${r.to}`)]
  if (r.checks) lines.push(renderCheck(r.checks))
  if (r.certificate) lines.push(`Certificate: ${r.certificate.issuer ?? '?'}, valid to ${r.certificate.validTo ?? '?'}`)
  if (r.previous) lines.push(`${r.from} redirects to ${r.to} until ${r.previous.until}`)
  if (r.assets) lines.push(`Media URLs rewritten: ${r.assets.rewritten}`)
  lines.push('', 'What it affects:')
  for (const a of r.affects) lines.push(`  - ${a.title}${a.count !== undefined ? ` (${a.count})` : ''}: ${a.impact}${a.items?.length ? `\n      ${a.items.join('\n      ')}` : ''}`)
  return lines.join('\n')
}
