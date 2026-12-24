// AA (0.21): the CLI's local mode, and the door to the engine. Without --url, a command opens this machine's data
// directory and runs the server's own code in-process; typegen from a schema file and schema code need the engine
// (GROQ, schema validation). All of that is the server (AGPL), so command
// modules never import it: they ask localServer() or localEngine() for it. The server CLI (src/cli.ts: `separe-server`,
// and `npm run separe` in a checkout) registers it by importing src/cli/local-server.ts; the client CLI of the separe
// package (./client.ts) does not, so there the same commands work against a server over HTTP and explain the rest.
// scripts/pack.mjs follows the runtime imports of the client CLI and fails when one reaches src/; `import type` below
// adds nothing at runtime.
import type * as LocalServer from '../../src/cli/local-server.ts'
import { CliError } from './tty.ts'

export type LocalServerModules = typeof LocalServer

let registered: LocalServerModules | undefined

/** Called once by ./local-server.ts when it is imported. */
export function registerLocalServer(modules: LocalServerModules): void { registered = modules }

/** True when the server's code is loaded (the server CLI), false in the client CLI of the separe package. */
export const hasLocalServer = (): boolean => registered !== undefined

/** The hint for a command that needs a server: target one over HTTP, or use the server CLI. */
export const SERVER_HINT = 'Target a running server with --url <server> --project <id> --token <token> (or SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_TOKEN), or run it where the server is installed: npx separe-server … (npm install @separecms/server, or the Docker image).'

/** The hint for a command that needs the engine on this machine (typegen from a schema file, schema code). */
export const ENGINE_HINT = 'Install the server package next to separe: npm install --save-dev @separecms/server (AGPL-3.0-only; the separe command then runs the full CLI), or use the Docker image.'

/**
 * The server modules for a local command. `what` names the command for the error the client CLI prints, e.g.
 * "separe schema without --url": it works on this machine's data, which needs @separecms/server.
 */
export function localServer(what: string): LocalServerModules {
  if (registered) return registered
  // A command that goes remote only with --url got here with SEPARE_URL set: naming the variable would send the reader in a circle.
  const url = process.env.SEPARE_URL
  const hint = url && / without --url$/.test(what) ? `This command does not read SEPARE_URL: add --url ${url} and --project <id>, or run it where the server is installed: npx separe-server …` : SERVER_HINT
  throw new CliError(`${what} works on this machine's data directory, which needs the Separe server`, { code: 'server_only', hint })
}

/**
 * The engine for a command that computes on this machine (typegen from separe.config.ts or a schema file). `what` names what was asked, `instead` the way that needs no engine ("Run it against the server: …").
 */
export function localEngine(what: string, instead?: string): LocalServerModules {
  if (registered) return registered
  throw new CliError(`${what} needs the Separe engine, which is part of @separecms/server (the separe package is the MIT client)`, { code: 'server_only', hint: instead ? `${instead} Or: ${ENGINE_HINT}` : ENGINE_HINT })
}
