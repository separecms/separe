#!/usr/bin/env node
// SPDX-License-Identifier: MIT

// AA (0.21): `separe`, the CLI of the separe package (websites, frontends and plugin repositories), like `sanity` for
// a Sanity project. It runs the website-side commands against a running server over HTTP: schema and Structure as
// code, typegen, skills, routes and firewall snapshots, documents, CORS and a remote doctor (the list and help lines
// are `client` in ./commands.ts). Server commands (init, serve, backups, …) say where they run instead.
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
import { CliError, printError, banner, styleHelp, quietCliWarnings, takeGlobalFlags } from './tty.ts'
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
    console.log(b ? `\n${b}\n\n${styleHelp(clientHelp().replace(/^Separe CLI[\s\S]*?\n\n/, ''))}` : styleHelp(clientHelp()))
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
  // A subcommand the client does not run (documents validate, routes rebuild, firewall lists): explain, unless help.
  const sub = rest.find((a) => !a.startsWith('-'))
  const all = CLI_COMMANDS.find((c) => c.name === cmd)!.subcommands
  if (sub && command.subcommands && all?.includes(sub) && !command.subcommands.includes(sub) && !rest.includes('--help') && !rest.includes('-h')) { printError(serverOnly(cmd, sub)); return 1 }
  switch (cmd) {
    case 'schema':
    case 'plugins': return (await import('./schema.ts')).schemaCli([cmd, ...rest])
    case 'typegen': return (await import('./typegen.ts')).typegenCli(rest)
    case 'skills': return (await import('./skills.ts')).skillsCli(rest)
    case 'login':
    case 'logout':
    case 'whoami':
    case 'mcp': return (await import('./login.ts')).loginCli(cmd, rest) // TES-344
    case 'routes': return (await import('./routes.ts')).routesCli(rest)
    case 'documents': return (await import('./documents.ts')).documentsCli(rest)
    case 'cors': return (await import('./cors.ts')).corsCli(rest)
    case 'media': return (await import('./media.ts')).mediaCli(rest) // TES-707
    case 'preview-links': return (await import('./preview-links.ts')).previewLinksCli(rest) // TES-561
    case 'project': return (await import('./project.ts')).projectCli(rest) // TES-535
    case 'firewall': return (await import('./firewall.ts')).firewallCli(rest)
    case 'doctor': return (await import('./doctor-remote.ts')).remoteDoctorCli(rest)
    case 'api': return (await import('./api.ts')).apiCli(rest) // TES-517
    case 'example': return (await import('./example.ts')).exampleCli(rest) // TES-780
  }
  printError(serverOnly(cmd))
  return 1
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
  if (cmd !== 'help' && cmd !== '--help' && cmd !== '-h' && cmd !== undefined) {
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

