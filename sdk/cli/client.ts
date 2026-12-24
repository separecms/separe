#!/usr/bin/env node
// SPDX-License-Identifier: MIT

// AA (0.21): `separe`, the CLI of the separe package (websites, frontends and plugin repositories), like `sanity` for
// a Sanity project. It runs the website-side commands against a running server over HTTP: deploy and pull, schema
// and Structure as code, typegen, agents, documents, media, CORS, datasets, backups and a remote doctor (the list and
// help lines are `client` in ./commands.ts). Server commands (init, serve, instance, …) say where they run instead.
// Where @separecms/server is installed next to it (a server project), `separe` hands every command to the full server
// CLI, so `npx separe init` and `npx separe serve` keep working there.
// This module and everything it imports at runtime must stay free of server code (src/ is AGPL, this package is MIT):
// scripts/pack.mjs follows its imports and fails on any module of src/. Local mode and the engine (typegen from a
// schema file, schema code) go through ./local-backend.ts, which only the server CLI fills.
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CLI_COMMANDS, clientCommands, clientHelp, unknownCommand } from './commands.ts'
import { CliError, printError, banner, styleHelp, quietCliWarnings, takeGlobalFlags, tint, reflow, outWidth } from './tty.ts'
import { VERSION } from './version.ts'
import { setHelpAudience } from './help.ts'

/** The server CLI of @separecms/server when it is installed where `separe` runs (resolved from the working directory). */
export function findServerCli(cwd = process.cwd()): string | null {
  try {
    const pkgFile = createRequire(join(cwd, 'noop.js')).resolve('@separecms/server/package.json')
    const bin = (JSON.parse(readFileSync(pkgFile, 'utf8')) as { bin?: Record<string, string> }).bin?.['separe-server']
    const file = bin ? join(dirname(pkgFile), bin) : null
    return file && existsSync(file) ? file : null
  } catch { return null }
}

/** The message for a server command (or subcommand) in the client CLI. */
export function serverOnly(cmd: string, sub?: string): CliError {
  const what = `separe ${cmd}${sub ? ` ${sub}` : ''}`
  // TES-811: the hint leads with the one command to run; the other ways follow in a few words.
  return new CliError(`${what} runs where the Separe server is installed; this is the separe package (website and plugin commands)`, {
    code: 'server_only',
    hint: `Run npx separe-server ${cmd}${sub ? ` ${sub}` : ''} where @separecms/server is installed (npm install @separecms/server; a new server: npm create separe; or the Docker image)`,
  })
}

/** Runs one client command; resolves with the exit code. */
export async function runClient(argv: string[]): Promise<number> {
  const [cmd = 'help', ...rest] = argv
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    const b = cmd === 'help' && !rest.length ? banner(VERSION) : null
    // TES-818: the start screen (a terminal only): where commands go, the stored login, and the one next step.
    console.log(b ? `\n${b}\n\n${tint(reflow(await startBlock(), outWidth()))}\n\n${styleHelp(clientHelp().replace(/^Separe CLI[\s\S]*?\n\n/, ''))}` : styleHelp(clientHelp()))
    return 0
  }
  if (cmd === '--version' || cmd === '-v' || cmd === 'version') { console.log(VERSION); return 0 }
  const command = clientCommands().find((c) => c.name === cmd)
  if (!command) {
    if (CLI_COMMANDS.some((c) => c.name === cmd)) { printError(serverOnly(cmd)); return 1 }
    const { message, hint } = unknownCommand(cmd)
    printError(new CliError(message, { code: 'unknown_command', hint }))
    return 1
  }
  // A subcommand the client does not run (documents validate, backup targets, migration run): explain, unless help.
  const sub = rest.find((a) => !a.startsWith('-'))
  const all = CLI_COMMANDS.find((c) => c.name === cmd)!.subcommands
  if (sub && command.subcommands && all?.includes(sub) && !command.subcommands.includes(sub) && !rest.includes('--help') && !rest.includes('-h')) { printError(serverOnly(cmd, sub)); return 1 }
  switch (cmd) {
    case 'schema': return (await import('./schema.ts')).schemaCli(rest)
    case 'deploy': return (await import('./deploy.ts')).deployCli(rest) // TES-818
    case 'pull': return (await import('./deploy.ts')).pullCli(rest) // TES-818
    case 'typegen': return (await import('./typegen.ts')).typegenCli(rest)
    case 'graphql': return (await import('./graphql.ts')).graphqlCli(rest) // TES-756
    case 'agents': return (await import('./agents.ts')).agentsCli(rest) // TES-818
    case 'login':
    case 'logout':
    case 'whoami': return (await import('./login.ts')).loginCli(cmd, rest) // TES-344
    case 'documents': return (await import('./documents.ts')).documentsCli(rest)
    case 'cors': return (await import('./cors.ts')).corsCli(rest)
    case 'digest': return (await import('./digest.ts')).digestCli(rest) // TES-819
    case 'media': return (await import('./media.ts')).mediaCli(rest) // TES-705
    case 'doctor': return (await import('./doctor-remote.ts')).remoteDoctorCli(rest)
    case 'api': return (await import('./api.ts')).apiCli(rest) // TES-517
    case 'demo': if (rest[0] === 'website') return (await import('./example.ts')).exampleCli(rest.slice(1)); break // TES-780
    case 'dataset':
    case 'backup':
    case 'migration': return (await import('./dataops.ts')).dataopsCli(cmd, rest) // TES-818: over HTTP
  }
  printError(serverOnly(cmd))
  return 1
}

/** TES-818: the first block of the start screen: the target (server, project, dataset) and the stored login, or how to connect. */
export async function startBlock(env: Record<string, string | undefined> = process.env, cwd = process.cwd()): Promise<string> {
  const { loadSiteConfig } = await import('./remote.ts')
  const { listLogins, storedLogin } = await import('./credentials.ts')
  let config: { api?: { url?: string }; projectId?: string; dataset?: string } | undefined
  try { config = (await loadSiteConfig({}, cwd))?.config } catch { /* a config that does not load: doctor says why */ }
  const logins = listLogins(env)
  const server = env.SEPARE_URL ?? config?.api?.url ?? (logins.length === 1 ? logins[0].url : undefined)
  if (!server) return '  Not connected yet.\n  Next:     separe login --url https://cms.example.com\n  Or:       npm create separe (a new server)'
  const project = env.SEPARE_PROJECT_ID ?? config?.projectId
  const login = storedLogin(server, env)
  return [
    `  Server:   ${server}`,
    `  Project:  ${project ?? 'not set (projectId in separe.config.ts, or SEPARE_PROJECT_ID)'}${project ? `, dataset ${env.SEPARE_DATASET ?? config?.dataset ?? 'production'}` : ''}`,
    `  Login:    ${login ? (login.user?.email ?? 'stored') : env.SEPARE_TOKEN ? 'a token (SEPARE_TOKEN)' : 'none'}`,
    `  Next:     ${!login && !env.SEPARE_TOKEN ? `separe login --url ${server}` : project ? 'separe deploy --dry-run' : 'separe whoami (lists your projects)'}`,
  ].join('\n')
}

/** The `separe` bin: hand over to the server CLI when it is installed here, else run the client command. */
export async function main(argv = process.argv.slice(2)): Promise<void> {
  const server = process.env.SEPARE_CLIENT_ONLY ? null : findServerCli()
  quietCliWarnings()
  if (server) {
    await import(pathToFileURL(server).href) // it reads process.argv itself and exits
    return
  }
  takeGlobalFlags(argv) // TES-747: --no-color on every command (the server CLI above takes it itself)
  setHelpAudience('client') // TES-814: help pages leave out what only the server CLI runs
  const cmd = argv[0]
  if (cmd !== 'help' && cmd !== '--help' && cmd !== '-h') { // TES-818: bare `separe` too, for the start screen
    // SEPARE_URL, SEPARE_TOKEN, …: a website's ./.env.local, then ./.env (the first value wins, like Next.js); or only
    // SEPARE_ENV_FILE (`none` turns loading off). The environment itself always wins. The server CLI reads the same
    // files for these commands (src/setup/load-env.ts).
    ;(await import('./env-file.ts')).loadSiteEnvFiles()
  }
  let code: number
  try { code = await runClient(argv) } catch (e) { printError(e); code = 1 }
  // Wait for stdout to drain (pipes are asynchronous on macOS), so the printed output is never cut off.
  process.stdout.write('', () => process.exit(process.exitCode || code))
}

if (import.meta.main) await main()

