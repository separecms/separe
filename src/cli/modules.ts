// TES-517 (B12): `separe modules list | on | off` on the server (opens the database in SEPARE_DATA_DIR or
// SEPARE_DATABASE_URL; a running server picks a change up within seconds). The way to switch a module without the
// Studio, for example to turn the firewall off when a rule locked everyone out:
//   docker compose exec separe separe-server modules off firewall
// Agents elsewhere use the MCP tools get_instance_status and update_settings { scope: "instance", section: "modules" }.
import { parseArgs } from '../../sdk/cli/args.ts'
import { printError, CliError, formatHelp, printTable } from '../../sdk/cli/tty.ts'

const HELP = `Modules: the optional parts of this server (Server admin › Modules & plugins)

  separe modules list [--json]
  separe modules on <module> [<module> …] [--json]
  separe modules off <module> [<module> …] [--json]

  on, off   for the whole server. An organization or a project can still turn a module off for itself.
            off firewall is the way out when a firewall rule locked everyone out of the Studio.
            The magic link is a sign-in method: separe sign-in on|off magic_link.

Runs on the server. A running server picks the change up within a few seconds.`

export async function modulesCli(argv: string[]): Promise<number> {
  let v: Record<string, string | boolean | undefined>, pos: string[]
  try {
    ({ values: v, positionals: pos } = parseArgs({ args: argv, allowPositionals: true, strict: true, options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } }))
  } catch (e) { printError(e); return 2 }
  const sub = pos[0]
  if (v.help || !sub) { console.log(formatHelp(HELP)); return v.help ? 0 : 1 }
  if (!['list', 'on', 'off'].includes(sub)) { printError(new CliError(`Unknown command: separe modules ${sub}`, { code: 'unknown_command', hint: `separe modules --help shows the subcommands and options` })); return 1 }
  if (sub !== 'list' && pos.length < 2) { printError(new CliError(`separe modules ${sub} needs a module name`, { code: 'bad_request', hint: `separe modules --help shows the subcommands and options` })); return 2 }

  const { checkModuleChanges, moduleStates, setInstanceModules, MODULE_INFO, MODULES } = await import('../modules.ts')
  // TES-531: an unknown name gets a hint for this command, not the HTTP API's ("Send { modules: … }").
  const unknown = sub === 'list' ? [] : pos.slice(1).filter((m) => !(MODULES as readonly string[]).includes(m))
  if (unknown.length) {
    printError(new CliError(`Unknown module: ${unknown.join(', ')}`, { code: 'unknown_module', details: { allowed: [...MODULES] },
      hint: `Modules: ${MODULES.join(', ')}. Example: separe-server modules ${sub} ${MODULES[0]} (separe-server modules list shows each one's state)` }), { json: !!v.json })
    return 1
  }
  // The magic link has one switch: separe-server sign-in (the same guard and audit entry as Server admin › Sign-in methods).
  if (sub !== 'list' && pos.includes('magic_link')) {
    printError(new CliError('The magic link is a sign-in method: switch it with separe sign-in', { code: 'bad_request',
      hint: `separe-server sign-in ${sub} magic_link (separe-server sign-in list shows the sign-in methods)` }), { json: !!v.json })
    return 1
  }
  const { loadConfig } = await import('../config.ts')
  const { App } = await import('../server/context.ts')
  const app = new App(loadConfig())
  try {
    if (sub !== 'list') {
      const changes = checkModuleChanges(Object.fromEntries(pos.slice(1).map((m) => [m, sub === 'on'])))
      setInstanceModules(app, changes)
      app.activity.record({ action: 'instance.modules', actor: { kind: 'system', id: 'cli', label: 'separe modules' }, details: { changes } })
    }
    const modules = moduleStates(app)
    if (v.json) console.log(JSON.stringify({ modules }, null, 2))
    // TES-811: one table: column widths from the content, the state in the status colours
    else printTable(modules.map((m) => [m.enabled ? 'on' : 'off', m.name, MODULE_INFO[m.name].title, m.source === 'default' ? 'default' : 'set for the server']), { header: ['STATE', 'MODULE', 'WHAT', 'SET BY'], status: [0] })
    return 0
  } catch (e) {
    printError(e)
    return 1
  } finally {
    ;(app.admin.db as unknown as { flush?: () => void }).flush?.()
    app.admin.db.close()
  }
}
