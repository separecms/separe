// TES-690: the name a person typed. `separe-server` (the package's bin, the Docker image) and `separe` (the client,
// which hands server commands over to this CLI) run the same commands, and every help text and hint is written with
// `separe <command>`. Started as `separe-server`, the output says `separe-server <command>`, so a copied line runs.
import { basename } from 'node:path'
import { CLI_COMMANDS } from '../../sdk/cli/commands.ts'
import { setNameFilter } from '../../sdk/cli/tty.ts'

export type CliName = 'separe' | 'separe-server'

/** `separe-server` for the packaged server CLI (its bin or `cli.js`); `separe` for the client and the TypeScript sources. */
export function invokedName(script: string = process.argv[1] ?? ''): CliName {
  const name = basename(script)
  return name === 'separe-server' || name === 'cli.js' ? 'separe-server' : 'separe'
}

const COMMAND = new RegExp(`(npx )?(?<![\\w./@-])separe (?=(${CLI_COMMANDS.map((c) => c.name).join('|')}|--help)(?![\\w-]))`, 'g')
/** TES-747: the website-side commands. `npx separe <one of them>` stays: the separe package is installed with the server. */
const CLIENT = new Set(CLI_COMMANDS.filter((c) => c.client).map((c) => c.name))

/**
 * `separe <command>` in a help text, a usage line or a hint, with the name the CLI was started as. A website-side
 * command written as `npx separe <command>` (login, schema, typegen, mcp …) keeps the name the docs use.
 */
export const asInvoked = (text: string, name: CliName = invokedName()): string =>
  name === 'separe' ? text : text.replace(COMMAND, (m, npx: string | undefined, command: string) => (npx && CLIENT.has(command) ? m : `${npx ?? ''}${name} `))
    .replace(/Unknown command: separe /g, `Unknown command: ${name} `)

/** Commands whose standard output is data (documents, API responses, generated files): it is never rewritten. */
const DATA_COMMANDS = new Set(['serve', 'documents', 'api', 'dataset', 'typegen', 'schema', 'project', 'routes', 'firewall', 'automations', 'i18n', 'skills'])

/**
 * Makes this process print its own name: errors and hints (stderr) always, standard output for help and for the
 * commands that print text for a person. Never with --json. A command that prints data keeps its output as it is,
 * except its own "Unknown command" answer (with the help under it), which is never data.
 */
export function printAsInvoked(cmd: string, args: string[], name: CliName = invokedName()): void {
  if (name === 'separe') return
  const fix = (x: unknown) => (typeof x === 'string' ? asInvoked(x, name) : x)
  const text = cmd === 'help' || args.includes('--help') || args.includes('-h') || (!DATA_COMMANDS.has(cmd) && !args.includes('--json'))
  const fixOut = (x: unknown) => (text || (typeof x === 'string' && x.startsWith('Unknown command: separe ')) ? fix(x) : x)
  // TES-811: the kit renames before it wraps, so the longer name never pushes a line past the edge.
  setNameFilter({ err: (s) => asInvoked(s, name), ...(text ? { out: (s: string) => asInvoked(s, name) } : {}) })
  // console.log and console.error write through these, so one wrapper per stream covers every way of printing.
  const err = process.stderr.write.bind(process.stderr) as (...a: unknown[]) => boolean
  process.stderr.write = ((first: unknown, ...rest: unknown[]) => err(fix(first), ...rest)) as typeof process.stderr.write
  const out = process.stdout.write.bind(process.stdout) as (...a: unknown[]) => boolean
  process.stdout.write = ((first: unknown, ...rest: unknown[]) => out(fixOut(first), ...rest)) as typeof process.stdout.write
}
