// TES-582: `separe organizations sso` lists the organizations with single sign-on; `… sso off <organization>` turns it
// off on the server itself. It is the way back in when an organization requires single sign-on and its provider lets
// nobody in: whoever can run commands on the server is trusted with it (as with `separe instance on password`).
import { parseArgs } from '../../sdk/cli/args.ts'
import { CliError, printError, printTable, say, success } from '../../sdk/cli/tty.ts'
import { helpText } from './help.ts'

export async function organizationsCli(argv: string[]): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } })
  } catch (e) { printError(e, { json: argv.includes('--json') }); return 1 }
  const { values: v, positionals: [area, sub, name, ...more] } = parsed
  const json = !!v.json
  if (v.help || !area) { console.log(helpText('organizations')); return v.help ? 0 : 1 }
  const usage = 'separe organizations sso, or separe organizations sso off <organization>'
  if (area !== 'sso' || (sub !== undefined && sub !== 'off') || more.length) {
    printError(new CliError(`Unknown command: separe organizations ${[area, sub, name, ...more].filter(Boolean).join(' ')}`, { code: 'unknown_command', hint: usage }), { json })
    return 1
  }
  if (sub === 'off' && !name) { printError(new CliError('Name the organization', { code: 'bad_request', hint: 'separe organizations sso lists them; then separe organizations sso off <slug or id>' }), { json }); return 1 }
  const { App } = await import('../server/context.ts')
  const { loadConfig } = await import('../config.ts')
  let app: InstanceType<typeof App> | undefined
  try {
    app = new App(loadConfig())
    const orgs = app.identity.orgs
    const connections = app.sso.connections().map((c) => {
      const o = orgs.get(c.organizationId)
      return { organization: { id: c.organizationId, slug: o?.slug ?? null, name: o?.name ?? null }, enabled: c.enabled, required: c.required, issuer: (c.live ?? c.draft)?.issuer ?? null, domains: app!.sso.domains(c.id).filter((d) => d.verifiedAt).map((d) => d.domain) }
    })
    if (sub === undefined) {
      if (json) console.log(JSON.stringify({ connections }, null, 2))
      else if (!connections.length) say('No organization has single sign-on. An administrator sets it up in the Studio: Organization settings › Single sign-on')
      else printTable(connections.map((c) => [c.enabled ? 'on' : 'off', c.organization.slug ?? c.organization.id, c.required ? 'required' : '', c.issuer ?? 'not set up yet', c.domains.join(', ')]), { header: ['STATE', 'ORGANIZATION', 'REQUIRED', 'PROVIDER', 'DOMAINS'], status: [0] })
      return 0
    }
    const c = connections.find((x) => x.organization.id === name || x.organization.slug === name)
    if (!c) {
      const known = connections.map((x) => x.organization.slug ?? x.organization.id)
      throw new CliError(`No organization with single sign-on is called ${JSON.stringify(name)}`, { code: 'not_found', hint: known.length ? `One of: ${known.join(', ')}` : 'No organization on this server has single sign-on' })
    }
    const { turnOff } = await import('../auth/sso/settings.ts')
    const { noticesSent } = await import('../auth/sso/notices.ts')
    const { sessionsEnded } = turnOff(app, app.sso.ofOrganization(c.organization.id)!, null, 'cli')
    await Promise.race([noticesSent(), new Promise<void>((r) => setTimeout(r, 10_000).unref())]) // the administrators hear about it: at most 10 s
    const methods = (await import('../auth/sign-in-methods.ts')).signInStatus(app)
    const result = { organization: c.organization, changed: c.enabled || c.required, enabled: false, required: false, sessionsEnded }
    if (json) { console.log(JSON.stringify(result, null, 2)); return 0 }
    say(success(result.changed ? `Turned single sign-on of ${c.organization.name} off. A running server picks it up within seconds.` : `Single sign-on of ${c.organization.name} was off already`))
    say(`  People sign in with ${methods.password ? 'their password' : ''}${methods.password && methods.magicLink ? ' or ' : ''}${methods.magicLink ? 'a link by email' : ''}. The setup is kept: an administrator turns it on again in the Studio.`)
    if (methods.password) say('  Somebody without a password: separe-server users reset-link <address>')
    return 0
  } catch (e) { printError(e, { json }); return 1 } finally {
    if (app) {
      ;(app.admin.db as unknown as { flush?: () => void }).flush?.(); app.admin.db.close()
    }
  }
}
