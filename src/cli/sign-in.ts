// TES-537: `separe sign-in list | on | off` on the server: the sign-in methods of Server admin › Sign-in methods, from the
// database in SEPARE_DATA_DIR or SEPARE_DATABASE_URL (a running server picks a change up within seconds). The way back
// in when nobody can sign in (magic-link-only and the email transport broke):
//   docker compose exec separe separe-server sign-in on password
// Turning a method on always works here. Turning one off runs the same lock-out guard as the Studio, with one
// difference: there is no person making the change, so an active instance admin with a verified address must exist.
import { parseArgs } from '../../sdk/cli/args.ts'
import { printError, CliError, formatHelp } from '../../sdk/cli/tty.ts'

const HELP = `Sign-in methods: how people sign in to this server (Server admin › Sign-in methods)

  separe sign-in list [--json]
  separe sign-in on <method> [<method> …] [--json]
  separe sign-in off <method> [<method> …] [--json]

  Methods: password (email and password), magic_link (a sign-in link by email).

  on password   the way back in when nobody can sign in: password sign-in works again for everyone, with
                the passwords they had. Docker: docker compose exec separe separe-server sign-in on password
  off           refused while it would lock people out (password off needs the magic link on, an email
                transport that delivers, a delivered test email and an instance admin with a verified address).

Runs on the server. A running server picks the change up within a few seconds.`

export async function signInCli(argv: string[]): Promise<number> {
  let v: Record<string, string | boolean | undefined>, pos: string[]
  try {
    ({ values: v, positionals: pos } = parseArgs({ args: argv, allowPositionals: true, strict: true, options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } }))
  } catch (e) { printError(e); return 2 }
  const sub = pos[0]
  if (v.help || !sub) { console.log(formatHelp(HELP)); return v.help ? 0 : 1 }
  if (!['list', 'on', 'off'].includes(sub)) { printError(new CliError(`Unknown command: separe sign-in ${sub}`, { code: 'unknown_command', hint: `separe sign-in --help shows the subcommands and options` })); return 1 }
  if (sub !== 'list' && pos.length < 2) { printError(new CliError(`separe sign-in ${sub} needs a method: password or magic_link`, { code: 'bad_request', hint: `separe sign-in --help shows the subcommands and options` })); return 2 }

  const { METHOD_IDS, isMethodId, setSignInMethods, signInMethodsView } = await import('../auth/sign-in-methods.ts')
  const unknown = sub === 'list' ? [] : pos.slice(1).filter((m) => !isMethodId(m))
  if (unknown.length) {
    printError(new CliError(`Unknown sign-in method: ${unknown.join(', ')}`, { code: 'unknown_method', details: { allowed: [...METHOD_IDS] },
      hint: `Methods: ${METHOD_IDS.join(', ')}. Example: separe-server sign-in on password (separe-server sign-in list shows each one's state)` }), { json: !!v.json })
    return 1
  }
  const { loadConfig } = await import('../config.ts')
  const { App } = await import('../server/context.ts')
  const app = new App(loadConfig())
  try {
    if (sub !== 'list') {
      const changes = Object.fromEntries(pos.slice(1).map((m) => [m, sub === 'on']))
      const changed = setSignInMethods(app, changes, { actor: null, by: 'cli' })
      if (Object.keys(changed).length) app.activity.record({ action: 'instance.sign_in_methods_updated', actor: { kind: 'system', id: 'cli', label: 'separe sign-in' }, target: { type: 'instance', id: 'sign-in-methods' }, details: { changes: changed } })
    }
    const view = signInMethodsView(app, null)
    if (v.json) console.log(JSON.stringify({ methods: view.methods }, null, 2))
    else for (const m of view.methods) console.log(`${m.enabled ? 'on ' : 'off'}  ${m.id.padEnd(11)} ${m.title}${m.enabled && m.problem ? ` (cannot be used: ${m.problem.message})` : ''}`)
    return 0
  } catch (e) {
    printError(e, { json: !!v.json })
    return 1
  } finally {
    ;(app.admin.db as unknown as { flush?: () => void }).flush?.()
    app.admin.db.close()
  }
}
