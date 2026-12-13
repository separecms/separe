// SPDX-License-Identifier: MIT

// TES-814: the one help page of both CLIs. Every `separe <command> --help` (and `separe-server <command> --help`) is
// rendered here from its definition in ./help-pages.ts: the title, then the sections Usage, Options, Examples and
// Advanced, always in that order, with the same headings and spacing, and the one-line Target last (TES-818). No
// command writes its help text by hand. The options every command takes (--url, --project, --token, --dataset,
// --config, --json, --dry-run, --yes, --no-color) are printed once, by `separe --help`.
//
//   Documents: query, write and validate content        the title (bold on a colour terminal)
//     One transaction per command. …                    about: paragraphs under the title
//
//   Usage
//     separe documents get <id> [<id> …]               a synopsis (the command in the brand colour); a long one
//         [--dataset <name>]                           continues four columns further in,
//       fetch documents by id                          what it does, two columns in
//
//   Options
//     --dataset <name>   the dataset (default …)       two columns; a long flag gets a line of its own
//
//   Examples
//     separe documents get post-1                      command lines to copy, never wrapped
//
//   Advanced
//     --from <folder>    a local copy (maintainers)    rescue and maintainer flags, out of the first screen
//
//   Target: the server of separe.config.ts, …        what the command talks to, one line
//
// Every body line sits two columns under its heading. Pure text layout on top of ./layout.ts; colour only on a colour
// terminal (tty.ts decides), never in piped output.
import { wrap } from './layout.ts'
import { HELP_PAGES } from './help-pages.ts'
import { colorOnStdout, outWidth, renamed, sgr, tint } from './tty.ts'

/** Who sees a row or a paragraph: the server CLI only (`separe-server`, local mode) or the client CLI only (`separe`). */
export type HelpAudience = 'server' | 'client'
/** A row of Usage or Options: the synopsis (or the flag), what it does, and who sees it (both when absent). */
export type HelpRow = readonly [string, string?, HelpAudience?]
/** A paragraph of the about text or of Target, for one audience or both. */
export type HelpText = string | readonly [string, HelpAudience]

export interface HelpPage {
  /** One line: what the command is for. */
  title: string
  /** Paragraphs under the title: what to know before running it (each starts on a line of its own). */
  about?: readonly HelpText[]
  usage: readonly HelpRow[]
  options?: readonly HelpRow[]
  /** Command lines to copy (never wrapped). */
  examples?: readonly HelpText[]
  /** TES-818: maintainer and rescue flags, in a section of their own at the end. */
  advanced?: readonly HelpRow[]
  /** What the command talks to: a server over HTTP, this machine's data directory, files. One short sentence per audience. */
  target: readonly HelpText[]
  /** The fields that differ in the client CLI (`separe`, the separe package), when tagging rows is not enough. */
  client?: Partial<Omit<HelpPage, 'client'>>
}

/** The section headings, in their order (Target is one line after them: `Target: …`). */
export const HELP_SECTIONS = ['Usage', 'Options', 'Examples', 'Advanced'] as const

let audience: HelpAudience = 'server'
/** The client CLI (sdk/cli/client.ts) sets `client`: its pages leave out what only the server CLI runs. */
export function setHelpAudience(a: HelpAudience): void { audience = a }
export const helpAudience = (): HelpAudience => audience

/** The width a help page is laid out for: the terminal's columns between 60 and 110, 80 when piped. */
export const helpPageWidth = (): number => Math.max(60, Math.min(110, outWidth()))

export interface RenderHelpOptions {
  width?: number
  color?: boolean
  audience?: HelpAudience
  /** Values for `%name%` placeholders (runtime facts: a default file, the version, a list of checks). */
  vars?: Record<string, string>
  /** The name filter (separe → separe-server) applied before the layout. */
  rename?: (text: string) => string
}

const USAGE_INDENT = 2, USAGE_HANG = 6, SUMMARY_INDENT = 4, BODY = 2
/** The options column: at most this far in, and never past half the width. */
const OPTION_MAX_COL = 28

/** The page as text: the layout of every help page of both CLIs. */
export function renderHelp(page: HelpPage, opts: RenderHelpOptions = {}): string {
  const who = opts.audience ?? audience
  const p: HelpPage = who === 'client' && page.client ? { ...page, ...page.client } : page
  const width = opts.width ?? helpPageWidth()
  const color = opts.color ?? false
  const vars = opts.vars ?? {}
  const rename = opts.rename ?? ((s: string) => s)
  const fill = (s: string) => rename(s.replace(/%([a-zA-Z]+)%/g, (m, k: string) => vars[k] ?? m))
  const keepRow = (r: HelpRow): boolean => !r[2] || r[2] === who
  const keep = (t: HelpText): boolean => typeof t === 'string' || t[1] === who
  const text = (x: HelpText) => fill(typeof x === 'string' ? x : x[0])
  const bold = (s: string) => (color ? `\x1b[1m${s}\x1b[22m` : s)
  const brand = (s: string) => (color ? `${sgr('brand')}${s}\x1b[39m` : s)

  const out: string[] = [bold(wrap(fill(p.title), width, 0, BODY))]
  const about = (p.about ?? []).filter(keep).map(text)
  for (const a of about) out.push(wrap(a, width, BODY, BODY))

  const section = (heading: (typeof HELP_SECTIONS)[number], lines: string[]) => { if (lines.length) out.push('', bold(heading), ...lines) }

  section('Usage', p.usage.filter(keepRow).flatMap(([synopsis, summary]) => {
    const s = fill(synopsis)
    // The command words (`separe schema diff|deploy|pull`) in the brand colour: the part before the first argument.
    const cmd = /^(?:npx )?separe(?:-server)? [a-z][\w-]*(?: [a-z][\w-]*(?:\|[a-z][\w-]*)*)*/.exec(s)?.[0] ?? ''
    const lines = [wrap(brand(cmd) + s.slice(cmd.length), width, USAGE_INDENT, USAGE_HANG)]
    if (summary) lines.push(wrap(fill(summary), width, SUMMARY_INDENT, SUMMARY_INDENT))
    return lines
  }))

  const optionRows = (rows: readonly HelpRow[] | undefined) => (rows ?? []).filter(keepRow).map(([flag, what]) => [fill(flag), fill(what ?? '')] as const)
  const options = optionRows(p.options), advanced = optionRows(p.advanced)
  const maxCol = Math.min(OPTION_MAX_COL, Math.floor(width / 2))
  const fits = [...options, ...advanced].map(([f]) => f.length).filter((n) => BODY + n + 2 <= maxCol)
  const col = fits.length ? BODY + Math.max(...fits) + 2 : BODY + 4
  const optionLines = (rows: (readonly [string, string])[]) => rows.map(([flag, what]) => {
    if (!what) return wrap(flag, width, BODY, BODY + 4)
    if (BODY + flag.length + 2 <= col) return `${' '.repeat(BODY)}${flag.padEnd(col - BODY)}${wrap(what, width, col, col).slice(col)}`
    return `${wrap(flag, width, BODY, BODY + 4)}\n${wrap(what, width, col, col)}`
  })
  section('Options', optionLines(options))
  section('Examples', (p.examples ?? []).filter(keep).map((e) => `${' '.repeat(BODY)}${text(e)}`))
  section('Advanced', optionLines(advanced))
  const target = p.target.filter(keep).map(text).join(' ')
  if (target) out.push('', wrap(`${bold('Target:')} ${target}`, width, 0, BODY))
  return out.join('\n')
}

const pages: Record<string, HelpPage> = { ...HELP_PAGES }
/** Adds pages to helpText: the server CLI's own (src/cli/help.ts), which the separe package does not carry. */
export function registerHelpPages(more: Record<string, HelpPage>): void { Object.assign(pages, more) }

/**
 * The help page of `id` (a command, or `backup server`, `doctor --url`) for this CLI: laid out for the terminal (80
 * columns when piped), coloured on a colour terminal (URLs too), with this process's name (separe or separe-server).
 */
export function helpText(id: string, vars?: Record<string, string>, opts: { width?: number; color?: boolean } = {}): string {
  const page = pages[id]
  if (!page) throw new Error(`No help page for "${id}" (sdk/cli/help-pages.ts, src/cli/help-pages.ts)`)
  const color = opts.color ?? colorOnStdout()
  // URLs in the brand colour, like every other output of the CLI (tint leaves text without colour unchanged).
  return tint(renderHelp(page, { vars, width: opts.width, color, rename: (s) => renamed(s) }), color)
}
