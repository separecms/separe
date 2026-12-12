// 0.17: `separe users create` (was `separe create-user`): a user in the database (SEPARE_DATA_DIR or
// SEPARE_DATABASE_URL). Useful when the setup token is lost or to script an install.
import { parseArgs } from '../../sdk/cli/args.ts'
import { CliError, printError, formatHelp, say, success } from '../../sdk/cli/tty.ts'
import { str } from '../../sdk/cli/args.ts'

const HELP = `Users

  separe users create --email <address> --password <at least 10 characters> [--name <text>] [--admin] [--json]
      a user in the database; --admin makes it an instance admin. --json prints
      { "user": { "id", "email", "name", "instanceAdmin" }, "signInUrl" }
  separe users reset-link <address> [--json]
      print a one-time link (24 hours) that sets the account's password: the way back in for an
      account without a password, after separe sign-in on password`

export async function usersCli(argv: string[]): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      email: { type: 'string' }, password: { type: 'string' }, name: { type: 'string' }, admin: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } })
  } catch (e) { printError(e, { json: argv.includes('--json') }); return 1 }
  const { values: v, positionals } = parsed
  if (v.help || !positionals[0]) { console.log(formatHelp(HELP)); return v.help ? 0 : 1 }
  if (positionals[0] === 'reset-link') return resetLink(positionals[1], !!v.json)
  if (positionals[0] !== 'create') { printError(new CliError(`Unknown command: separe users ${positionals[0]}`, { code: 'unknown_command', hint: 'separe users create|reset-link; separe users --help shows the options' }), { json: !!v.json }); return 1 }
  try {
    const email = str(v.email)?.trim().toLowerCase(), password = str(v.password)
    if (!email || !password) throw new CliError('Pass --email and --password', { code: 'bad_request', hint: 'separe users create --email a@b.c --password <at least 10 characters> [--name] [--admin]' })
    const { App } = await import('../server/context.ts')
    const { loadConfig } = await import('../config.ts')
    // TES-673: the checks, the activity entry and the new-admin notice of POST /v1/instance/users (src/identity/accounts.ts):
    // a real address, one user per address, password sign-in on, a password of at least 10 characters.
    const { checkNewAccount, createAccount } = await import('../identity/accounts.ts')
    const { SepareError } = await import('../lib/errors.ts')
    // Refused before the database is opened, in the command line's words.
    const { isEmail } = await import('../email/mailer.ts')
    const { checkPassword } = await import('../identity/service.ts')
    if (!isEmail(email)) throw new CliError(`${JSON.stringify(email)} is not an email address`, { code: 'bad_request', hint: 'Pass --email <address>, e.g. --email you@example.com' })
    try { checkPassword(password) } catch (e) { throw new CliError((e as Error).message, { code: 'bad_request', hint: 'Pass --password <at least 10 characters>' }) }
    const app = new App(loadConfig())
    let checked: ReturnType<typeof checkNewAccount>
    try { checked = checkNewAccount(app, { email, password }) } catch (e) {
      // The same error codes as the route, with the hint of the command line.
      const hint = e instanceof SepareError ? { password_sign_in_disabled: 'Turn it on first: separe-server sign-in on password', user_exists: 'Use another address. A lost password: "Forgot password?" on the sign-in page, or an instance admin sets one in the Studio (Server admin › Users)' }[e.code] : undefined
      throw e instanceof SepareError && hint ? new CliError(e.code === 'user_exists' ? `A user with the email ${email} exists already` : e.message, { code: e.code, hint }) : e
    }
    const { user, noticed } = await createAccount(app, { email: checked.email, password: checked.password!, name: str(v.name), isInstanceAdmin: !!v.admin,
      actor: { kind: 'system', id: 'cli', label: 'separe users' }, by: 'The server command line (separe-server users create)' })
    await Promise.race([noticed, new Promise<void>((r) => setTimeout(r, 10_000).unref())]) // the other instance admins hear about a new one: at most 10 s, the process ends right after
    const signIn = `${app.config.publicUrl}/admin/`
    // TES-811: --json for scripts and agents
    if (v.json) { console.log(JSON.stringify({ user: { id: user.id, email: user.email, name: user.name ?? null, instanceAdmin: !!user.isInstanceAdmin }, signInUrl: signIn }, null, 2)); return 0 }
    say(success(`Created ${user.email} (${user.id})${user.isInstanceAdmin ? ' as instance admin' : ''}`))
    say(`  Sign in: ${signIn}${user.isInstanceAdmin ? '' : '\n  The user sees no project yet: an admin adds them to a project or an organization in the Studio (Members)'}`)
    return 0
  } catch (e) { printError(e, { json: !!v.json }); return 1 }
}

/**
 * TES-537: a one-time password link printed on the server, for an account that cannot sign in otherwise (no password,
 * and email or sign-in links do not work). Password sign-in must be on: run `separe sign-in on password` first.
 */
async function resetLink(address: string | undefined, json: boolean): Promise<number> {
  const { App } = await import('../server/context.ts')
  const { loadConfig } = await import('../config.ts')
  let app: InstanceType<typeof App> | undefined
  try {
    const email = String(address ?? '').trim().toLowerCase()
    if (!email) throw new CliError('Name the account: separe users reset-link <address>', { code: 'bad_request', hint: 'e.g. separe-server users reset-link admin@example.com' })
    app = new App(loadConfig())
    const { passwordSignInEnabled } = await import('../auth/sign-in-methods.ts')
    if (!passwordSignInEnabled(app)) throw new CliError('Password sign-in is off on this server, so a password link would not work', { code: 'password_sign_in_disabled', hint: 'Turn it on first: separe-server sign-in on password' })
    const u = app.admin.userByEmail(email)
    if (!u) throw new CliError(`No account has the address ${email}`, { code: 'not_found', hint: 'Check the address, or create an instance admin: separe-server users create --email <address> --password <…> --admin' })
    if (u.status === 'disabled') throw new CliError(`${email} is disabled`, { code: 'account_disabled', hint: 'An instance admin enables it in Server admin › Users first' })
    const r = await app.identity.adminResetLink(u, { kind: 'system', id: 'cli', label: 'separe users reset-link' }, false)
    if (json) console.log(JSON.stringify({ email: u.email, url: r.url, expiresAt: r.expiresAt }, null, 2))
    else say(`${success(`Made a one-time link for ${u.email} (until ${r.expiresAt})`)}\n  Open it, choose a password, then sign in:\n  ${r.url}`)
    return 0
  } catch (e) { printError(e, { json }); return 1 } finally {
    if (app) { ;(app.admin.db as unknown as { flush?: () => void }).flush?.(); app.admin.db.close() }
  }
}
