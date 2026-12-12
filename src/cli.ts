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
import { banner, styleHelp, formatHelp, quietCliWarnings, printError, CliError, takeGlobalFlags, notice, say, withProgress, errWidth, cutTo, plural } from '../sdk/cli/tty.ts'
import { VERSION } from './version.ts'
import { printAsInvoked, invokedName } from './cli/invoked.ts'
import { adoptSecretKeyFile } from './setup/secret-key.ts'

takeGlobalFlags(process.argv) // TES-747: --no-color on every command (seed and serve too)
const [first = 'help', ...rest] = process.argv.slice(2)
const cmd = first === '--help' || first === '-h' ? 'help' : first
printAsInvoked(cmd, rest) // TES-690: started as separe-server, help and hints say separe-server <command>
quietCliWarnings() // AA: no node:sqlite ExperimentalWarning, no MODULE_TYPELESS_PACKAGE_JSON for a site's separe.config.ts
const { values } = parseArgs({
  args: rest, allowPositionals: true, strict: false,
  options: {
    'media-cache': { type: 'string' }, 'fetch-media': { type: 'boolean' }, organization: { type: 'string' }, refresh: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  },
})
// TES-467: serve and seed are parsed here, so their flags are checked here too: an unknown flag is an error.
const OWN_FLAGS: Record<string, Record<string, { type: 'string' | 'boolean'; short?: string }>> = {
  serve: { help: { type: 'boolean', short: 'h' } },
  seed: { 'media-cache': { type: 'string' }, 'fetch-media': { type: 'boolean' }, organization: { type: 'string' }, refresh: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } }, // TES-811: --json
}
if (OWN_FLAGS[cmd]) { try { parseFlags({ args: rest, allowPositionals: false, options: OWN_FLAGS[cmd] }) } catch (e) { printError(e, { json: rest.includes('--json') }); process.exit(1) } }

// serve and seed are dispatched here, so their --help is too: it must never start a server or seed a project.
const HELP: Record<string, string> = {
  serve: `separe serve     start the server (SQLite or Postgres, many projects and users)

  The Studio is at <address>/admin/, the API at /v1 and MCP at /mcp. Ctrl+C stops the server.
  Settings come from the environment and from ./.env (separe init writes it):
    SEPARE_PORT (4400), SEPARE_HOST (0.0.0.0), SEPARE_DATA_DIR (./data), SEPARE_PUBLIC_URL, SEPARE_DATABASE_URL (Postgres)

  First time: separe init sets the instance up, separe seed adds the demo project, separe doctor checks the setup.
  Reference: docs/reference/configuration.md`,
  seed: `Demo site

  separe seed [--fetch-media] [--media-cache <dir|off>] [--organization <name> [--refresh [--dry-run]]] [--json]
      create the Demo site: schema, content, images and settings for every feature

  --organization <name>   the demo next to real projects: the Demo site in a new organization of this name, owned by
                          the instance's admin. Nothing outside that organization changes, the demo people get a
                          random password (they cannot sign in), existing accounts are never changed, and no token
                          is printed.
  --refresh               with --organization: bring that organization's Demo site to the current demo content. The
                          documents and files of the seed are reset to the seed (a document deleted by hand comes
                          back); documents made by hand, form submissions, settings and the files the Demo site has
                          stay. Accounts, members and roles are never changed. A safety snapshot is taken first.
  --dry-run               with --refresh: show what would change, change nothing
  --json                  print the result as JSON: the project, the logins, the tokens and the image sizes (with
                          --refresh: what changed); errors as { "error": { "code", "message", "hint" } }

  --fetch-media           download the demo's real photos and videos from Pexels into the cache first (about 77 MB,
                          once; later runs keep what is there), then seed with them
  --media-cache <dir>     the demo media cache: real photos and videos from Pexels instead of the drawn pictures
                          (default ~/.cache/separe/demo-media when it is there). off: the drawn pictures only.
                          Without --fetch-media the seed never downloads anything.

  Prints the demo logins (demo@example.com / demo on a new instance) and tokens. They are for local use only.
  Every run creates another Demo site project; delete the data directory (SEPARE_DATA_DIR, ./data) to start over.
  Then start the server: separe serve
  Guide: docs/getting-started/demo.md`,
}

// One-shot commands use the key file the server generated when SEPARE_SECRET_KEY is unset (stored credentials,
// signed URLs). Servers create it in start(); init and doctor read it themselves.
if (!['serve', 'init', 'doctor', 'upgrade', 'help'].includes(cmd) && !(HELP[cmd] && values.help)) { try { adoptSecretKeyFile(loadConfig()) } catch { /* the command reports configuration errors */ } }

if (HELP[cmd] && values.help) { console.log(formatHelp(HELP[cmd])); process.exit(0) }

if (cmd === 'serve') { const b = banner(VERSION, 'Starting the server', { compact: true }); if (b) console.log(`\n${b}\n`) }
if (cmd === 'serve' && loadedEnv) console.log(`  Config: ${loadedEnv.file} (${loadedEnv.keys.length} variable${loadedEnv.keys.length === 1 ? '' : 's'})`) // WS-O

if (cmd === '--version' || cmd === '-v' || cmd === 'version') { console.log(VERSION); process.exit(0) } // AA

// The server's modules (about half a second to load) only for a command that runs: help, --version, a command's
// --help, a flag error of serve or seed (above) and an unknown command answer without them. Importing
// src/cli/local-server.ts registers them for the commands that work without --url (AA, sdk/cli/local-backend.ts).
const asksForHelp = rest.includes('--help') || rest.includes('-h')
if (cmd !== 'help' && !asksForHelp && CLI_COMMANDS.some((c) => c.name === cmd)) await import('./cli/local-server.ts')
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
  case 'init': process.exit(await (await import('./cli/init.ts')).initCli(rest)) // WS-O: setup wizard
  case 'doctor': process.exit(await (await import('./cli/doctor.ts')).doctorCli(rest)) // WS-O: health checks
  case 'site-address': process.exit(await (await import('./cli/site-address.ts')).siteAddressCli(rest)) // TES-396: show, check, set
  case 'modules': process.exit(await (await import('./cli/modules.ts')).modulesCli(rest)) // TES-517: list, on, off
  case 'sign-in': process.exit(await (await import('./cli/sign-in.ts')).signInCli(rest)) // TES-537: list, on, off (on password: the way back in)
  case 'upgrade': process.exit(await (await import('./cli/upgrade.ts')).upgradeCli(rest)) // TES-355: npm installs; prints the steps elsewhere
  case 'seed': {
    const { seed } = await import('./cli/seed.ts')
    const { App } = await import('./server/context.ts')
    // TES-724: --refresh needs --organization; --dry-run needs --refresh (a plain seed has nothing to preview).
    const json = !!values.json // TES-811
    if (values.refresh && values.organization === undefined) fail('--refresh needs --organization', 'separe-server seed --organization "<the demo organization>" --refresh')
    if (values['dry-run'] && !values.refresh) fail('--dry-run goes with --refresh', 'separe-server seed --organization "<the demo organization>" --refresh --dry-run')
    const app = new App(loadConfig())
    const earlier = app.admin.listProjects().filter((p) => p.name === 'Demo site')
    // TES-550: the demo media cache when it is there; --media-cache off draws every picture. TES-654: --fetch-media fills it first.
    const cacheFlag = str(values['media-cache'])
    if (values['fetch-media'] && cacheFlag === 'off') fail('--fetch-media and --media-cache off do not go together', 'Leave out --media-cache off to seed with the photos, or --fetch-media to seed with the drawn pictures')
    const { defaultDemoMediaDir, fetchDemoMediaForSeed } = await import('./cli/demo-media.ts')
    const cacheDir = cacheFlag === 'off' ? undefined : resolve(cacheFlag ?? defaultDemoMediaDir())
    if (values['fetch-media'] && cacheDir) await fetchDemoMediaForSeed(cacheDir)
    // A flag the table above does not name parses as `true` (strict: false): never seed the plain demo by mistake.
    if (values.organization !== undefined && typeof values.organization !== 'string') fail('--organization needs a name', 'separe-server seed --organization "Demo"')
    const organization = str(values.organization)
    if (values.refresh && organization !== undefined) {
      const { refreshDemo, printRefresh } = await import('./cli/seed-refresh.ts')
      const refreshed = await withProgress('Refreshing the Demo site', () => refreshDemo(app, { organization, dryRun: !!values['dry-run'], mediaCache: cacheDir }), values['dry-run'] ? 'Compared the Demo site with the seed' : 'Refreshed the Demo site')
      if (json) console.log(JSON.stringify(refreshed, null, 2)); else printRefresh(refreshed)
      break
    }
    const seeded = await withProgress('Seeding the Demo site', () => seed(app, { mediaCache: cacheDir, ...(organization !== undefined || json ? { quiet: true } : {}), ...(organization !== undefined ? { organization } : {}) }), 'Seeded the Demo site')
    if (organization !== undefined && !json) say(`\nSeeded project "${seeded.project.name}" (${seeded.project.id}) in the new organization "${organization.trim()}".\n  The demo people cannot sign in. Create tokens for it in the Studio (Settings › API › Tokens).\n`)
    // TES-707: the demo's images leave the seed warm. The seed makes the WebP sizes and the plain URLs' renditions with
    // every core (an AVIF request is answered with the WebP of its size until its AVIF exists, so no visitor waits for a
    // transform), and leaves the AVIF sizes to the server, which makes them in the background after it starts.
    const { imageWarm } = await import('./media/warm.ts')
    const { setTransformLimits } = await import('./media/media.ts')
    const { systemCtx } = await import('./dataops/core.ts')
    const cores = (await import('node:os')).availableParallelism()
    setTransformLimits({ concurrency: cores + 1, burst: cores + 1, threads: 1 }) // background work takes every core but one slot
    const t0 = Date.now()
    let made = 0, handedOver = 0
    await withProgress('Making the image sizes', async () => {
      for (const ds of app.admin.datasets(seeded.project.id)) {
        const ctx = systemCtx(app, seeded.project, ds)
        const items = imageWarm(app).publishedImages(ctx)
        made += (await imageWarm(app).warm(ctx, items, { wait: true, formats: ['webp'] })).made ?? 0
        handedOver += imageWarm(app).handOver(ctx, items)
      }
    }, () => `Made ${plural(made, 'WebP image size')}`)
    const seconds = Math.round((Date.now() - t0) / 100) / 10
    const again = earlier.length && organization === undefined ? earlier.map((p) => p.id) : []
    if (json) { console.log(JSON.stringify(seedJson(seeded, { organization, made, handedOver, seconds, earlier: again, database: app.database, publicUrl: app.config.publicUrl }), null, 2)); break }
    say(`  Images:        ${made} WebP sizes made in ${seconds.toFixed(1)} s; the server makes the AVIF sizes of ${handedOver} images after it starts\n`)
    if (again.length) say(`\n  Note: this data directory already had a Demo site (${again.join(', ')}); this run added another one.\n  To start over with one demo, stop the server, delete ${app.config.dataDir} and seed again.`)
    break
  }
  case 'users': process.exit(await (await import('./cli/users.ts')).usersCli(rest)) // 0.17: was create-user
  case 'tokens': process.exit(await (await import('./cli/tokens.ts')).tokensCli(rest)) // 0.17: was token
  case 'embeds': process.exit(await (await import('./cli/embeds.ts')).embedsCli(rest)) // WS-G (TES-179)
  case 'search': process.exit(await (await import('./cli/search.ts')).searchCli(rest)) // TES-432
  case 'typegen': process.exit(await (await import('../sdk/cli/typegen.ts')).typegenCli(rest)) // moved to sdk/cli/typegen.ts (AA)
  case 'documents': process.exit(await (await import('../sdk/cli/documents.ts')).documentsCli(rest)) // 0.17: validate, query, get
  // WS-A (TES-002): schema as code + plugins
  case 'schema':
  case 'plugins': {
    const { schemaCli } = await import('../sdk/cli/schema.ts')
    process.exit(await schemaCli([cmd, ...rest]))
  }
  case 'routes': process.exit(await (await import('../sdk/cli/routes.ts')).routesCli(rest)) // WS-K
  case 'skills': process.exit(await (await import('../sdk/cli/skills.ts')).skillsCli(rest)) // TES-270
  case 'login':
  case 'logout':
  case 'whoami':
  case 'mcp': process.exit(await (await import('../sdk/cli/login.ts')).loginCli(cmd, rest)) // TES-344
  case 'firewall': process.exit(await (await import('../sdk/cli/firewall.ts')).firewallCli(rest)) // WS-F (TES-269)
  case 'database': process.exit(await (await import('./cli/database.ts')).databaseCli(rest)) // TES-460: maintenance (status, optimize, analyze, check, vacuum, reindex)
  case 'storage': process.exit(await (await import('./cli/storage.ts')).storageCli(rest)) // 0.17: storage move (was migrate to-files|from-files, migrate-store)
  case 'automations': process.exit(await (await import('./cli/automations.ts')).automationsCli(rest)) // TES-281 (WS-M)
  case 'i18n': process.exit(await (await import('./cli/i18n.ts')).i18nCli(rest)) // WS-I 0.15: separe i18n extract
  case 'cors': process.exit(await (await import('../sdk/cli/cors.ts')).corsCli(rest)) // 0.17
  case 'media': process.exit(await (await import('../sdk/cli/media.ts')).mediaCli(rest)) // TES-707
  case 'preview-links': process.exit(await (await import('../sdk/cli/preview-links.ts')).previewLinksCli(rest)) // TES-561
  case 'project': { // TES-535: settings as code (the client's part); TES-698: create and list on the server
    const sub = rest.find((a) => !a.startsWith('-'))
    if (sub === 'settings') process.exit(await (await import('../sdk/cli/project.ts')).projectCli(rest))
    process.exit(await (await import('./cli/project.ts')).projectServerCli(rest))
  }
  case 'api': process.exit(await (await import('../sdk/cli/api.ts')).apiCli(rest)) // TES-517: every route, remote or local
  case 'example': process.exit(await (await import('../sdk/cli/example.ts')).exampleCli(rest)) // TES-780: the demo's website
  // 0.17: data ops grouped like Sanity's CLI (src/cli/dataops.ts)
  case 'dataset': process.exit(await (await import('./cli/dataops.ts')).dataopsCli('dataset', rest))
  case 'backup': process.exit(await (await import('./cli/dataops.ts')).dataopsCli('backup', rest))
  case 'migration': process.exit(await (await import('./cli/dataops.ts')).dataopsCli('migration', rest))
  case 'help': {
    // `separe` with no arguments (and `separe help`): the banner on a terminal, the plain list when piped. TES-811:
    // never on --help, in both CLIs.
    const b = first === '--help' || first === '-h' ? null : banner(VERSION)
    console.log(b ? `\n${b}\n\n${styleHelp(cliHelp().replace(/^Separe CMS\n\n/, ''))}` : styleHelp(cliHelp()))
    // TES-747: `npx separe` in a server directory runs this CLI too; say that both names are one CLI, and which name
    // the docs give the server commands, so `separe init` here and `separe-server init` there do not look like two tools.
    if (invokedName() === 'separe') console.log('\nThe same commands run as separe-server <command>, the name the docs use for the server commands (init, serve, seed, doctor, backup …).\nWebsite commands (login, schema, typegen, mcp …) are written separe <command>.')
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
function stopOnSignals({ stop, server }: { stop: () => void; server: { once(event: 'error', fn: (e: NodeJS.ErrnoException) => void): unknown } }) {
  // The port is taken (or may not be bound): one plain line with the fix instead of Node's unhandled 'error' event.
  server.once('error', (e) => {
    stop()
    if (e.code === 'EADDRINUSE') portInUse()
    if (e.code === 'EACCES') fail(`Separe cannot start: no permission to listen on port ${env.raw('SEPARE_PORT') ?? env.raw('PORT') ?? env.str('SEPARE_PORT', {})}`, 'Ports below 1024 need root. Pick another one, e.g. SEPARE_PORT=4400 (in .env or the environment)')
    failWith(e)
  })
  const shutdown = (sig: string) => { console.log(`  ${sig}: shutting down`); stop(); process.exit(0) }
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

/**
 * TES-811: `separe seed --json`. The shape (stable; fields are only added): the project, the database, the instance
 * admin's login when this run created it, the organizations, the tokens (not with --organization, which prints none),
 * the image sizes and the earlier Demo sites of this data directory.
 */
function seedJson(seeded: Awaited<ReturnType<typeof import('./cli/seed.ts').seed>>, o: { organization?: string; made: number; handedOver: number; seconds: number; earlier: string[]; database: string; publicUrl: string }) {
  return {
    project: { id: seeded.project.id, name: seeded.project.name },
    database: o.database,
    organization: o.organization !== undefined ? { name: o.organization.trim() } : null,
    admin: seeded.admin,
    organizations: seeded.organizations,
    tokens: o.organization !== undefined ? null : { agent: seeded.agentToken, read: seeded.readToken, browser: seeded.browserToken, forms: seeded.formsToken, export: seeded.exportToken },
    urls: { studio: `${o.publicUrl}/admin/`, api: `${o.publicUrl}/p/${seeded.project.id}/v1` },
    images: { webp: o.made, avifPending: o.handedOver, seconds: o.seconds },
    earlier: o.earlier,
  }
}
