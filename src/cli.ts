#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// separe <command>: the list is sdk/cli/commands.ts (help, skills maintenance test); dispatch is below.
import { loadedEnv } from './setup/load-env.ts' // WS-O: first, so .env values are in process.env before any module reads them
import { unwritableDataDir } from './setup/run-as.ts' // TES-529: second; as root with SEPARE_RUN_AS it switches to that user on import
import { env } from './config.ts'
import { parseArgs } from 'node:util'
import { parseArgs as parseFlags } from '../sdk/cli/args.ts'
import { resolve } from 'node:path'
import { loadConfig } from './config.ts'
import type { start } from './main.ts'
import { cliHelp, unknownCommand, CLI_COMMANDS } from '../sdk/cli/commands.ts'
import { str } from '../sdk/cli/args.ts'
import { banner, styleHelp, quietCliWarnings, printError, CliError, takeGlobalFlags, notice, outWidth, reflow, say, success, tint, printReport, withProgress, errWidth, cutTo, plural } from '../sdk/cli/tty.ts'
import { VERSION } from './version.ts'
import { helpText } from './cli/help.ts'
import { printAsInvoked } from './cli/invoked.ts'
import { adoptSecretKeyFile } from './setup/secret-key.ts'

takeGlobalFlags(process.argv) // TES-747: --no-color on every command (seed and serve too)
const [first = 'help', ...rest] = process.argv.slice(2)
const cmd = first === '--help' || first === '-h' ? 'help' : first
printAsInvoked(cmd, rest) // TES-690: started as separe-server, help and hints say separe-server <command>
quietCliWarnings() // AA: no node:sqlite ExperimentalWarning, no MODULE_TYPELESS_PACKAGE_JSON for a site's separe.config.ts
// TES-818: `demo website` is the example's command (sdk/cli/example.ts); `demo` alone seeds the Demo site here.
const demoWebsite = cmd === 'demo' && rest[0] === 'website'
const { values, positionals: demoArgs } = parseArgs({
  args: rest, allowPositionals: true, strict: false,
  options: {
    photos: { type: 'boolean' }, organization: { type: 'string' }, refresh: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  },
})
// TES-467: serve and demo are parsed here, so their flags are checked here too: an unknown flag is an error.
const OWN_FLAGS: Record<string, Record<string, { type: 'string' | 'boolean'; short?: string }>> = {
  serve: { help: { type: 'boolean', short: 'h' } },
  demo: { photos: { type: 'boolean' }, organization: { type: 'string' }, refresh: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } }, // TES-811: --json
}
if (OWN_FLAGS[cmd] && !demoWebsite) { try { parseFlags({ args: rest, allowPositionals: false, options: OWN_FLAGS[cmd] }) } catch (e) { printError(e, { json: rest.includes('--json') }); process.exit(1) } }

// serve and demo are dispatched here, so their --help is too: it must never start a server or seed a project.
const OWN_HELP = new Set(['serve', 'demo'])

// One-shot commands use the key file the server generated when SEPARE_SECRET_KEY is unset (stored credentials,
// signed URLs). Servers create it in start(); init and doctor read it themselves.
if (!['serve', 'init', 'doctor', 'upgrade', 'updater', 'help'].includes(cmd) && !(OWN_HELP.has(cmd) && values.help && !demoWebsite)) { try { adoptSecretKeyFile(loadConfig()) } catch { /* the command reports configuration errors */ } }

if (OWN_HELP.has(cmd) && values.help && !demoWebsite) { console.log(helpText(cmd)); process.exit(0) }

if (cmd === 'serve') { const b = banner(VERSION, 'Starting the server', { compact: true }); if (b) console.log(`\n${b}\n`) }
if (cmd === 'serve' && loadedEnv) console.log(`  Config: ${loadedEnv.file} (${loadedEnv.keys.length} variable${loadedEnv.keys.length === 1 ? '' : 's'})`) // WS-O

if (cmd === '--version' || cmd === '-v' || cmd === 'version') { console.log(VERSION); process.exit(0) } // AA

// The server's modules (about half a second to load) only for a command that runs: help, --version, a command's
// --help, a flag error of serve or demo (above) and an unknown command answer without them. Importing
// src/cli/local-server.ts registers them for the commands that work without --url (AA, sdk/cli/local-backend.ts).
const asksForHelp = rest.includes('--help') || rest.includes('-h')
if (cmd !== 'help' && cmd !== 'updater' && !asksForHelp && CLI_COMMANDS.some((c) => c.name === cmd)) await import('./cli/local-server.ts') // TES-775: the updater loads no server module
// TES-811: a one-shot command is not the server log: an email it sends (the security notice of a new token, with the
// log transport of a local server) is one muted line on stderr, not the whole message before the command's answer.
if (cmd !== 'serve' && cmd !== 'help' && !asksForHelp && CLI_COMMANDS.some((c) => c.name === cmd)) {
  ;(await import('./email/mailer.ts')).setEmailLogLine((m) => notice(cutTo(`  Email to ${m.to.join(', ')}: ${m.subject}`, errWidth())))
}

try {
switch (cmd) {
  case 'serve':
    { // TES-529: a volume this user cannot write to (mounted as root, started with --user): say so before anything fails on it
      const dir = unwritableDataDir(loadConfig().dataDir)
      if (dir) fail(`Separe cannot start: ${dir} is not writable by uid ${process.getuid?.() ?? '?'}`, `Give it to this user (chown -R ${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000} ${dir}), or start the Docker image as root without --user: it gives ${dir} to its user itself (docs/self-hosting/deployment.md#docker)`)
    }
    stopOnSignals(await startOrExplain({}))
    break
  case 'init': await done(await (await import('./cli/init.ts')).initCli(rest)) // WS-O: setup wizard
  case 'doctor': await done(await (await import('./cli/doctor.ts')).doctorCli(rest)) // WS-O: health checks
  case 'instance': await done(await (await import('./cli/instance.ts')).instanceCli(rest)) // TES-818: address, modules, sign-in, storage
  case 'upgrade': await done(await (await import('./cli/upgrade.ts')).upgradeCli(rest)) // TES-355: npm installs; prints the steps elsewhere
  case 'demo': {
    if (demoWebsite) await done(await (await import('../sdk/cli/example.ts')).exampleCli(rest.slice(1))) // TES-780: the demo's website
    const { seed, seedMissingUseCases, useCaseRow } = await import('./cli/seed.ts')
    const { App } = await import('./server/context.ts')
    // TES-724: --refresh needs --organization; --dry-run needs --refresh (a plain demo has nothing to preview).
    const json = !!values.json // TES-811
    if (demoArgs.length) fail(`Unknown command: separe demo ${demoArgs[0]}`, 'separe demo (the Demo site) or separe demo website (its Next.js website)')
    if (values.refresh && values.organization === undefined) fail('--refresh needs --organization', 'separe demo --organization "<the demo organization>" --refresh')
    if (values['dry-run'] && !values.refresh) fail('--dry-run goes with --refresh', 'separe demo --organization "<the demo organization>" --refresh --dry-run')
    const app = new App(loadConfig())
    // TES-550: the demo media cache when it is there (else drawn pictures). TES-654, TES-818: --photos fills it first.
    const { defaultDemoMediaDir, fetchDemoMediaForSeed } = await import('./cli/demo-media.ts')
    const cacheDir = resolve(defaultDemoMediaDir())
    // A flag the table above does not name parses as `true` (strict: false): never seed the plain demo by mistake.
    if (values.organization !== undefined && typeof values.organization !== 'string') fail('--organization needs a name', 'separe demo --organization "Demo"')
    const organization = str(values.organization)
    if (values.refresh && organization !== undefined) {
      const { refreshDemo, printRefresh } = await import('./cli/seed-refresh.ts')
      const refreshed = await withProgress('Refreshing the demo projects', () => refreshDemo(app, { organization, dryRun: !!values['dry-run'], mediaCache: cacheDir }), values['dry-run'] ? 'Compared the demo projects with the seed' : 'Refreshed the demo projects', { indent: 0 })
      if (json) console.log(JSON.stringify(refreshed, null, 2)); else printRefresh(refreshed)
      break
    }
    // TES-922: what an earlier plain demo made stays as it is, and only what is missing is added. A project that only
    // shares a name with the demo is not one of them (src/cli/seed/made.ts).
    const { demoProjects, DEMO_SITE } = await import('./cli/seed/made.ts')
    const { USE_CASES } = await import('./cli/seed/use-cases/index.ts')
    const kept = organization === undefined ? await demoProjects(app) : []
    const site = kept.find((p) => p.key === DEMO_SITE)
    const missing = USE_CASES.map((u) => u.key).filter((key) => !kept.some((p) => p.key === key))
    const earlier = app.admin.listProjects().filter((p) => p.name === 'Demo site')
    if (values.photos && !(site && !missing.length)) await fetchDemoMediaForSeed(cacheDir)
    if (site) {
      const useCases = missing.length ? await withProgress('Adding the missing demo projects', () => seedMissingUseCases(app, { demoSiteId: site.projectId, only: missing }), 'Added the missing demo projects', { indent: 0 }) : []
      const images = useCases.length ? await warmImages(app, useCases.map((u) => u.projectId)) : { made: 0, handedOver: 0, seconds: 0 }
      if (json) { console.log(JSON.stringify(demoJson({ project: { id: site.projectId, name: site.name }, admin: null, organizations: { demo: { id: app.project(site.projectId).organizationId }, acme: null }, useCases, tokens: null, kept, ...images, earlier: [], database: app.database, publicUrl: app.config.publicUrl }), null, 2)); break }
      say(success(useCases.length ? `Added ${plural(useCases.length, 'missing demo project')}; the demo projects that were here stay as they are.` : 'The demo is here already. Nothing was added or changed.'))
      say()
      printReport([
        { heading: 'Demo projects', rows: [...(useCases.length ? [['Added:', useCases.map((u) => `${u.name} (${u.projectId})`).join(', ')] as [string, string]] : []), keptRow(kept)] },
        { heading: 'Next', rows: [['Studio:', `${app.config.publicUrl}/admin/`], ['Tokens:', 'a token is shown only when it is made. Make new ones in the Studio (Settings › API › Tokens).'], startFresh(app)] },
      ])
      break
    }
    const seeded = await withProgress('Seeding the Demo site', () => seed(app, { mediaCache: cacheDir, quiet: true, ...(kept.length ? { useCases: missing } : {}), ...(organization !== undefined ? { organization } : {}) }), 'Seeded the Demo site', { indent: 0 })
    const { made, handedOver, seconds } = await warmImages(app, [seeded.project.id, ...seeded.useCases.map((u) => u.projectId)])
    const again = earlier.length && organization === undefined ? earlier.map((p) => p.id) : []
    if (json) { console.log(JSON.stringify(demoJson({
      project: { id: seeded.project.id, name: seeded.project.name }, organization, admin: seeded.admin, organizations: seeded.organizations, useCases: seeded.useCases, kept,
      tokens: organization !== undefined ? null : { agent: seeded.agentToken, read: seeded.readToken, browser: seeded.browserToken, forms: seeded.formsToken, export: seeded.exportToken },
      made, handedOver, seconds, earlier: again, database: app.database, publicUrl: app.config.publicUrl }), null, 2)); break }
    // TES-814: the seed's summary in sections, with the image sizes under Demo content.
    const images: [string, string] = ['Images:', `${made} WebP sizes made in ${seconds.toFixed(1)} s; the server makes the AVIF sizes of ${handedOver} images after it starts`]
    if (organization === undefined) {
      say(success(`Seeded project "${seeded.project.name}" (${seeded.project.id}) on ${app.database === 'postgres' ? 'Postgres' : 'SQLite'}.`))
      say()
      printReport(seeded.summary.map((sec) => sec.heading === 'Demo content' ? { ...sec, rows: [...sec.rows, images, ...(kept.length ? [keptRow(kept), startFresh(app)] : [])] } : sec))
    } else {
      say(success(`Seeded project "${seeded.project.name}" (${seeded.project.id}) in the new organization "${organization.trim()}".`))
      say()
      printReport([{ heading: 'Demo content', rows: [['Sign in:', 'the demo people cannot sign in. Create tokens for it in the Studio (Settings › API › Tokens).'], ...(seeded.useCases.length ? [useCaseRow(seeded.useCases)] : []), images] }])
    }
    if (again.length) say(`\n! ${again.length === 1 ? 'A project' : `${again.length} projects`} named "Demo site" (${again.join(', ')}) ${again.length === 1 ? 'was' : 'were'} here already and ${again.length === 1 ? 'is' : 'are'} not known as the demo's: left as ${again.length === 1 ? 'it is' : 'they are'}.`)
    break
  }
  case 'users': await done(await (await import('./cli/users.ts')).usersCli(rest)) // 0.17: was create-user
  case 'organizations': await done(await (await import('./cli/organizations.ts')).organizationsCli(rest)) // TES-582
  case 'tokens': await done(await (await import('./cli/tokens.ts')).tokensCli(rest)) // 0.17: was token
  case 'embeds': await done(await (await import('./cli/embeds.ts')).embedsCli(rest)) // WS-G (TES-179)
  case 'typegen': await done(await (await import('../sdk/cli/typegen.ts')).typegenCli(rest)) // moved to sdk/cli/typegen.ts (AA)
  case 'graphql': await done(await (await import('../sdk/cli/graphql.ts')).graphqlCli(rest)) // TES-756: schema
  case 'documents': await done(await (await import('../sdk/cli/documents.ts')).documentsCli(rest)) // 0.17: validate, query, get
  case 'schema': await done(await (await import('../sdk/cli/schema.ts')).schemaCli(rest)) // WS-A (TES-002): diff, deploy, pull
  case 'deploy': await done(await (await import('../sdk/cli/deploy.ts')).deployCli(rest)) // TES-818: schema, settings, automations, dictionary, plugins
  case 'pull': await done(await (await import('../sdk/cli/deploy.ts')).pullCli(rest)) // TES-818: settings, automations, routes, firewall
  case 'agents': await done(await (await import('../sdk/cli/agents.ts')).agentsCli(rest)) // TES-818: MCP and skills for coding agents
  case 'login':
  case 'logout':
  case 'whoami': await done(await (await import('../sdk/cli/login.ts')).loginCli(cmd as 'login' | 'logout' | 'whoami', rest)) // TES-344
  case 'firewall': await done(await (await import('../sdk/cli/firewall.ts')).firewallCli(rest)) // WS-F (TES-269)
  case 'updater': await done(await (await import('./cli/updater.ts')).updaterCli(rest)) // TES-775: the opt-in updater service (serve, status)
  case 'analytics': await done(await (await import('./cli/analytics.ts')).analyticsCli(rest)) // TES-995: SQLite or Postgres
  case 'database': await done(await (await import('./cli/database.ts')).databaseCli(rest)) // TES-460: status, maintenance, search index
  case 'cors': await done(await (await import('../sdk/cli/cors.ts')).corsCli(rest)) // 0.17
  case 'digest': await done(await (await import('../sdk/cli/digest.ts')).digestCli(rest)) // TES-819
  case 'media': await done(await (await import('../sdk/cli/media.ts')).mediaCli(rest)) // TES-705: upload
  case 'project': await done(await (await import('./cli/project.ts')).projectServerCli(rest)) // TES-698: create and list
  case 'api': await done(await (await import('../sdk/cli/api.ts')).apiCli(rest)) // TES-517: every route, remote or local
  // 0.17: data ops grouped like Sanity's CLI (sdk/cli/dataops.ts; TES-818: the client CLI runs them over HTTP)
  case 'dataset':
  case 'backup':
  case 'migration': await done(await (await import('../sdk/cli/dataops.ts')).dataopsCli(cmd as 'dataset' | 'backup' | 'migration', rest))
  case 'help': {
    // `separe` with no arguments (and `separe help`): the banner on a terminal, the plain list when piped. TES-811:
    // never on --help, in both CLIs.
    const b = first === '--help' || first === '-h' ? null : banner(VERSION)
    // TES-818: the start screen (a terminal only): whether this directory has a setup, and the one next step.
    console.log(b ? `\n${b}\n\n${tint(reflow(startBlock(), outWidth()))}\n\n${styleHelp(cliHelp().replace(/^Separe CMS\n\n/, ''))}` : styleHelp(cliHelp()))
    break
  }
  default: { // a typo or a name from another tool: say so and suggest, never the whole list with exit code 0
    const { message, hint } = unknownCommand(cmd)
    printError(new CliError(message, { code: 'unknown_command', hint }))
    process.exit(1)
  }
}
} catch (e) { failWith(e) }

// One-shot commands end here. Exit explicitly, so a timer or handle a module left open never keeps the process alive.
// Servers never reach this line. Wait for stdout to drain first (pipes are asynchronous on macOS), so the printed
// output is never cut off.
if (cmd !== 'serve') process.stdout.write('', () => process.exit(process.exitCode ?? 0))

/** Exits once standard output is written: a pipe takes large output (separe api, documents query) asynchronously. */
async function done(code: number): Promise<never> {
  await new Promise<void>((r) => process.stdout.write('', () => r()))
  process.exit(code)
}

/** TES-818: the start screen's first block: a setup here (./.env) means serve, none means init or the demo. */
function startBlock(): string {
  if (loadedEnv) return `  This directory has a setup (${loadedEnv.file}).\n  Next:     separe serve\n  Studio:   ${loadConfig().publicUrl}/admin/`
  return '  No setup in this directory yet.\n  Next:     separe init\n  Try it:   separe demo, then separe serve'
}

/** WS-O: configuration errors at start (a weak setup token, a bad database URL) print the message and the fix, not a stack. */
async function startOrExplain(overrides: Parameters<typeof start>[0]) {
  try { return await (await import('./main.ts')).start(overrides) } catch (e) {
    const err = e as { code?: string; message: string; hint?: string }
    if (!err.code) throw e
    if (err.code === 'EADDRINUSE') portInUse()
    console.error(`\n  Separe cannot start: ${err.message}${err.hint ? `\n  Fix: ${err.hint}` : ''}\n  Check the whole setup with \`separe doctor\`.\n`)
    process.exit(1)
  }
}

/** Clean shutdown on SIGTERM/SIGINT. Required as PID 1 in a container, where signals without a handler are ignored. */
function stopOnSignals({ stop, server }: { stop: () => Promise<void>; server: { once(event: 'error', fn: (e: NodeJS.ErrnoException) => void): unknown } }) {
  // The port is taken (or may not be bound): one plain line with the fix instead of Node's unhandled 'error' event.
  server.once('error', (e) => {
    void stop()
    if (e.code === 'EADDRINUSE') portInUse()
    if (e.code === 'EACCES') fail(`Separe cannot start: no permission to listen on port ${env.raw('SEPARE_PORT') ?? env.raw('PORT') ?? env.str('SEPARE_PORT', {})}`, 'Ports below 1024 need root. Pick another one, e.g. SEPARE_PORT=4400 (in .env or the environment)')
    failWith(e)
  })
  const shutdown = (sig: string) => { console.log(`  ${sig}: shutting down`); void stop().finally(() => process.exit(0)) }
  process.once('SIGTERM', () => shutdown('SIGTERM'))
  process.once('SIGINT', () => shutdown('SIGINT'))
}

function portInUse(): never {
  const { port } = loadConfig()
  fail(`Separe cannot start: port ${port} is already in use`, `Another server (maybe Separe itself) listens there. Stop it, or start this one on another port: SEPARE_PORT=${port + 1} separe ${cmd} (or SEPARE_PORT in .env)`)
}

function fail(msg: string, hint?: string): never {
  printError(new CliError(msg, { hint }), { json: !!values.json })
  process.exit(1)
}

/**
 * An error a command did not handle itself. One with a code (SepareError, CliError, a file-system error) is the
 * user's to fix: the message and the hint. Anything else is a bug: keep the stack.
 */
function failWith(e: unknown): never {
  const err = e as { code?: unknown; message?: string }
  if (err && typeof err === 'object' && typeof err.code === 'string' && err.message) printError(e)
  else console.error(e)
  process.exit(1)
}

type DemoApp = InstanceType<typeof import('./server/context.ts').App>

/**
 * TES-707: the demo's images leave the seed warm. The seed makes the WebP sizes and the plain URLs' renditions with
 * every core (an AVIF request is answered with the WebP of its size until its AVIF exists, so no visitor waits for a
 * transform), and leaves the AVIF sizes to the server, which makes them in the background after it starts.
 */
async function warmImages(app: DemoApp, projectIds: string[]): Promise<{ made: number; handedOver: number; seconds: number }> {
  const { imageWarm } = await import('./media/warm.ts')
  const { setTransformLimits } = await import('./media/media.ts')
  const { systemCtx } = await import('./dataops/core.ts')
  const cores = (await import('node:os')).availableParallelism()
  setTransformLimits({ concurrency: cores + 1, burst: cores + 1, threads: 1 }) // background work takes every core but one slot
  const t0 = Date.now()
  let made = 0, handedOver = 0
  await withProgress('Making the image sizes', async () => {
    for (const project of projectIds.map((id) => app.project(id))) for (const ds of app.admin.datasets(project.id)) {
      const ctx = systemCtx(app, project, ds)
      const items = imageWarm(app).publishedImages(ctx)
      made += (await imageWarm(app).warm(ctx, items, { wait: true, formats: ['webp'] })).made ?? 0
      handedOver += imageWarm(app).handOver(ctx, items)
    }
  }, () => `Made ${plural(made, 'WebP image size')}`, { indent: 0 })
  return { made, handedOver, seconds: Math.round((Date.now() - t0) / 100) / 10 }
}

/** TES-922: what a second run of the demo left alone, and how to get a new demo instead. */
function keptRow(kept: import('./cli/seed/made.ts').DemoProject[]): [string, string] {
  return ['Kept:', `${kept.map((p) => `${p.name} (${p.projectId})`).join(', ')}. Nothing in ${kept.length === 1 ? 'it' : 'them'} was changed.`]
}
function startFresh(app: DemoApp): [string, string] {
  return ['Start over:', `stop the server, move ${app.config.dataDir} away${app.database === 'postgres' ? ', point SEPARE_DATABASE_URL at an empty database' : ''} and run separe demo again. Your own projects on this server stay behind in that folder too.`]
}

/**
 * TES-811: `separe demo --json`. The shape (stable; fields are only added): the Demo site, the database, the instance
 * admin's login when this run created it, the organizations, the use-case projects this run made, the tokens (null with
 * --organization, which prints none, and when the Demo site was here already), the image sizes, the projects named
 * "Demo site" that are not the demo's, and the demo projects that were here and stay as they are (`kept`, TES-922).
 */
function demoJson(o: { project: { id: string; name: string }; organization?: string; admin: unknown; organizations: unknown; useCases: unknown[]; tokens: Record<string, string> | null; made: number; handedOver: number; seconds: number; earlier: string[]; kept: import('./cli/seed/made.ts').DemoProject[]; database: string; publicUrl: string }) {
  return {
    project: o.project,
    database: o.database,
    organization: o.organization !== undefined ? { name: o.organization.trim() } : null,
    admin: o.admin,
    organizations: o.organizations,
    useCases: o.useCases,
    tokens: o.tokens,
    urls: { studio: `${o.publicUrl}/admin/`, api: `${o.publicUrl}/p/${o.project.id}/v1` },
    images: { webp: o.made, avifPending: o.handedOver, seconds: o.seconds },
    earlier: o.earlier,
    kept: o.kept,
  }
}
