// SPDX-License-Identifier: MIT

// TES-313: the flag helpers every CLI command shares. Bad input throws CliError (printed by printError() in tty.ts),
// so every command reports a wrong flag the same way.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs as nodeParseArgs } from 'node:util'
import { CliError } from './tty.ts'
import { distance } from './commands.ts'

type ParseConfig = NonNullable<Parameters<typeof nodeParseArgs>[0]>

/**
 * TES-467: the one flag parser of the CLI commands: node's parseArgs, always strict. A flag the command does not know is
 * an error (exit 1) that names the closest flag it has, so a typo such as `--dryrun` never runs the real thing; a flag
 * that needs a value and has none says so. Commands pass the same config as to node's parseArgs.
 */
export function parseArgs<T extends ParseConfig>(config: T): ReturnType<typeof nodeParseArgs<T & { strict: true }>> {
  try {
    return nodeParseArgs({ ...config, strict: true }) as never
  } catch (e) {
    const err = e as { code?: string; message: string }
    const options = Object.entries(config.options ?? {}) as [string, { short?: string; type: string }][]
    if (err.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
      const flag = /'(-[^']*)'/.exec(err.message)?.[1] ?? ''
      const name = flag.replace(/^-+/, '').split('=')[0]
      // TES-811: a command without JSON output says so, instead of a near-miss flag or silence.
      if (name === 'json') throw new CliError('This command has no JSON output: --json is not one of its flags', { code: 'unknown_flag', hint: 'Leave out --json; the commands with JSON output are listed in docs/reference/cli.md (Output for scripts and agents)' })
      const near = options.map(([n]) => ({ n, d: distance(name.toLowerCase(), n) })).filter((x) => x.d <= (x.n.length <= 4 ? 1 : 2)).sort((a, b) => a.d - b.d)[0]?.n
      throw new CliError(`Unknown flag ${flag || err.message}`, { code: 'unknown_flag', hint: near ? `Did you mean --${near}? --help lists the flags` : '--help lists the flags of this command' })
    }
    if (err.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
      const flag = /'(--?[\w-]+)/.exec(err.message)?.[1] ?? ''
      const def = options.find(([n, o]) => `--${n}` === flag || (o.short && `-${o.short}` === flag))
      // A string flag at the end, or followed by another flag (`--out --json`): its value is missing.
      if (def && def[1].type === 'string' && /argument missing|ambiguous/.test(err.message)) throw new CliError(`${flag} needs a value`, { code: 'bad_flag', hint: `Pass ${flag} <value> (a value that starts with - as ${flag}=<value>); --help lists the flags` })
      throw new CliError(err.message.replace(/\.$/, ''), { code: 'bad_flag', hint: '--help lists the flags of this command' })
    }
    if (err.code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') throw new CliError(err.message.split('. ')[0], { code: 'bad_flag', hint: '--help shows how to call this command' })
    throw e
  }
}

/**
 * TES-561: the one check for flags that only some subcommands take, before anything is called. `flags` maps each such
 * flag to the subcommands that take it; a flag given to another subcommand is a CliError (`bad_flag`) whose hint names
 * the subcommands that take it, or `hints[flag]` when that says more.
 */
export function refuseFlags(values: Record<string, unknown>, command: string, sub: string, flags: Record<string, readonly string[]>, hints: Record<string, string> = {}): void {
  for (const [flag, subs] of Object.entries(flags)) {
    const given = values[flag]
    if (given === undefined || given === false || subs.includes(sub)) continue
    throw new CliError(`separe ${command} ${sub} does not take --${flag}`, { code: 'bad_flag', hint: hints[flag] ?? `--${flag} is for ${subs.map((s) => `${command} ${s}`).join(', ')}; separe ${command} --help lists the flags` })
  }
}

/** A non-empty string flag value, else undefined (parseArgs with `strict: false` can hand over booleans). */
export const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

/** A comma-separated list flag, also when repeated (`--types a,b` or `--types a --types b`). */
export function list(v: unknown): string[] | undefined {
  const parts = (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string')
    .flatMap((x) => x.split(',')).map((x) => x.trim()).filter(Boolean)
  return parts.length ? [...new Set(parts)] : undefined
}

/** The one `--datasets` parser: `--datasets a,b`, `--datasets a --datasets b`, or `--dataset a`; undefined when neither is given. */
export function datasetsFlag(values: Record<string, unknown>): string[] | undefined {
  return list(values.datasets) ?? (str(values.dataset) ? [str(values.dataset)!] : undefined)
}

/**
 * TES-312: a number flag. Undefined when the flag is absent; a CliError when the value is not a number, is negative
 * (or below `min`), above `max`, or not a whole number when `integer` (the default).
 */
export function numberFlag(v: unknown, name: string, opts: { min?: number; max?: number; integer?: boolean } = {}): number | undefined {
  if (v === undefined) return undefined
  const min = opts.min ?? 0, integer = opts.integer ?? true
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  const ok = Number.isFinite(n) && (!integer || Number.isInteger(n)) && n >= min && (opts.max === undefined || n <= opts.max)
  if (!ok) {
    const range = opts.max !== undefined ? `from ${min} to ${opts.max}` : `of at least ${min}`
    throw new CliError(`${name} must be a ${integer ? 'whole number' : 'number'} ${range}, got ${JSON.stringify(typeof v === 'string' ? v : String(v))}`, { code: 'bad_flag', hint: `Pass ${name} <n>, e.g. ${name} ${Math.max(min, 1)}` })
  }
  return n
}

/**
 * TES-473: the file an `--out` flag names, ready to write: a missing folder on the way is created; a folder (an existing
 * one, or a path ending in `/`) gets `defaultName` inside it, or a CliError when the command has no default name.
 */
export function outPath(file: string, defaultName?: string): string {
  let abs = resolve(file)
  const folder = /[/\\]$/.test(file) || (existsSync(abs) && statSync(abs).isDirectory())
  if (folder) {
    if (!defaultName) throw new CliError(`--out ${file} is a folder; name the file to write`, { code: 'bad_flag', hint: `e.g. --out ${join(file, 'out.json')}` })
    abs = join(abs, defaultName)
  }
  try { mkdirSync(dirname(abs), { recursive: true }) } catch (e) {
    throw new CliError(`Cannot create the folder ${dirname(abs)} for --out: ${(e as Error).message}`, { code: 'bad_flag', hint: 'Pass a path in a folder you can write to' })
  }
  return abs
}

/** `--out <file>`: write the text there (and tell stderr), or to stdout without the flag. */
export function writeOut(text: string, file: string | undefined, note: (line: string) => void = (l) => process.stderr.write(l + '\n')): void {
  if (file) { writeFileSync(outPath(file), text); note(`Wrote ${file}`) } else process.stdout.write(text)
}

/** Read and parse a JSON file; a CliError names the file when it is missing or not JSON. */
export function readJsonFile(file: string, what = file): unknown {
  let text: string
  try { text = readFileSync(file, 'utf8') } catch (e) { throw new CliError(`Cannot read ${what}: ${(e as Error).message}`) }
  try { return JSON.parse(text) } catch (e) { throw new CliError(`${what} is not valid JSON: ${(e as Error).message}`) }
}

/** A JSON flag value: inline JSON, `@file.json`, or the path of an existing `.json` file (relative to `cwd`). */
export function jsonArg(x: string, cwd: string, what: string): unknown {
  const file = x.startsWith('@') ? resolve(cwd, x.slice(1)) : x.endsWith('.json') && existsSync(resolve(cwd, x)) ? resolve(cwd, x) : null
  if (file) return readJsonFile(file, what)
  try { return JSON.parse(x) } catch (e) { throw new CliError(`${what} is not valid JSON: ${(e as Error).message}`, { hint: 'Pass JSON, a .json file or @file' }) }
}
