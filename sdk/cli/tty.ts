// SPDX-License-Identifier: MIT

// WS-O (onboarding): a small terminal UI for `separe init` and `separe doctor`, on node:readline only.
// Colours follow NO_COLOR, FORCE_COLOR and --no-color, and are off when stdout is not a terminal. Prompts read from
// a terminal (hidden input for secrets) or, when stdin is piped, one answer per line (tests and scripts).
import { createInterface } from 'node:readline'
import { stdin, stdout, stderr } from 'node:process'
import { caretLines, outputWidth, reflow as layoutReflow, report, spellCounts, table, wrap, type ReportSection } from './layout.ts'

// TES-811: the output kit (wrap, label rows, tables, plurals) for both CLIs.
export { ANSI_RE, PIPED_WIDTH, caretLines, cutTo, hangingIndent, labelRows, minute, outputWidth, plural, report, spellCounts, table, visible, wrap, type ReportSection } from './layout.ts'

/**
 * TES-811: a rewrite of the words before the layout. separe-server sets it so its own name is in the text before it is
 * wrapped (a longer name added after the layout would push lines past the edge). `out` is for standard output (help,
 * reports), `err` for standard error (errors and hints).
 */
const nameFilter = { out: (s: string) => s, err: (s: string) => s }
export function setNameFilter(f: { out?: (s: string) => string; err?: (s: string) => string }): void {
  if (f.out) nameFilter.out = f.out
  if (f.err) nameFilter.err = f.err
}
/** `text` after the name filter of standard output (or of `stream`): for text laid out by its own code (help pages). */
export const renamed = (text: string, stream: 'out' | 'err' = 'out'): string => nameFilter[stream](text)
/** layout.ts reflow() after the name filter of standard output (or of `stream`). */
export const reflow = (text: string, width?: number, stream: 'out' | 'err' = 'out'): string => layoutReflow(nameFilter[stream](text), width)

/**
 * Whether to colour a stream: FORCE_COLOR=1..3 forces colour (also into a pipe: screenshots, CI logs that render ANSI);
 * otherwise only a terminal gets colour, and not with NO_COLOR, FORCE_COLOR=0 or TERM=dumb.
 */
export function colorEnabled(isTTY: boolean | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '' && env.FORCE_COLOR !== '0' && env.FORCE_COLOR !== 'false') return true
  return !!isTTY && !env.NO_COLOR && env.FORCE_COLOR !== '0' && env.FORCE_COLOR !== 'false' && env.TERM !== 'dumb'
}
let colorOn = colorEnabled(stdout.isTTY)
let errColorOn = colorEnabled(stderr.isTTY)
export function setColor(on: boolean) { colorOn = on; errColorOn = on }

/** TES-977: whether this run was asked for JSON (`--json`): printError() then prints every error as JSON, see takeGlobalFlags(). */
let jsonRun = false

/**
 * TES-747: `--no-color` is a global flag: every command takes it, also one that declares no options of its own. Removes
 * it from `argv` in place (up to a `--`) and turns colour off; a command that lists the flag itself sees colour off.
 * TES-977: it notes `--json` too and leaves it in `argv`, so the errors raised before a command has read its flags (an
 * unknown command, a mistyped flag, a server-only command) are JSON as well.
 */
export function takeGlobalFlags(argv: string[]): string[] {
  const end = argv.indexOf('--')
  jsonRun = (end < 0 ? argv : argv.slice(0, end)).includes('--json')
  for (let i = (end < 0 ? argv.length : end) - 1; i >= 0; i--) if (argv[i] === '--no-color') { argv.splice(i, 1); setColor(false) }
  return argv
}

/**
 * The brand palette for terminals (brand/build.mjs ANSI, brand/tokens.json ansi.roles): per role the ANSI 16 SGR code,
 * the xterm-256 index and the truecolor hex, each for dark and light backgrounds. Dark is the default; COLORFGBG with
 * a light background (7 or 15) picks the light set. test/brand.test.ts keeps these in sync with tokens.json.
 */
export const PALETTE = {
  brand: { ansi16: 94, dark: [147, '#AFC0FF'], light: [26, '#2B3FD8'] },
  accent: { ansi16: 34, dark: [69, '#6E80F5'], light: [17, '#141E6B'] },
  success: { ansi16: 32, dark: [78, '#6FCF97'], light: [29, '#0F7B47'] },
  warning: { ansi16: 33, dark: [215, '#F0B65A'], light: [94, '#9A5800'] },
  error: { ansi16: 31, dark: [210, '#F2867A'], light: [160, '#C8261C'] },
  muted: { ansi16: 90, dark: [146, '#A3A9C6'], light: [59, '#545A70'] },
} as const
export type Role = keyof typeof PALETTE

/** Colour depth: 24 (COLORTERM=truecolor/24bit or FORCE_COLOR=3), 8 (a 256-colour TERM or FORCE_COLOR=2), else 4. */
export function colorDepth(env: NodeJS.ProcessEnv = process.env): 4 | 8 | 24 {
  if (env.FORCE_COLOR === '3' || /^(truecolor|24bit)$/i.test(env.COLORTERM ?? '')) return 24
  if (env.FORCE_COLOR === '2' || /256/.test(env.TERM ?? '')) return 8
  return 4
}
const lightBackground = (env: NodeJS.ProcessEnv = process.env) => /(^|;)(7|15)$/.test(env.COLORFGBG ?? '')

/** The SGR sequence that opens `role` at the given depth (exported for tests). */
export function sgr(role: Role, depth = colorDepth(), light = lightBackground()): string {
  const p = PALETTE[role]
  const [i256, hex] = light ? p.light : p.dark
  if (depth === 24) { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); return `\x1b[38;2;${r};${g};${b}m` }
  if (depth === 8) return `\x1b[38;5;${i256}m`
  return `\x1b[${p.ansi16}m`
}
const paint = (role: Role, on: () => boolean) => (s: string) => (on() ? `${sgr(role)}${s}\x1b[39m` : s)
/** Whether stdout gets colour (after --no-color); for commands that style more than status glyphs. */
export const colorOnStdout = () => colorOn
const sgrPair = (open: number, close: number) => (s: string) => (colorOn ? `\x1b[${open}m${s}\x1b[${close}m` : s)
const role = (r: Role) => paint(r, () => colorOn)

/** Styles for stdout. red, green, yellow and gray are the brand's error, success, warning and muted colours. */
export const c = {
  bold: sgrPair(1, 22), dim: sgrPair(2, 22), italic: sgrPair(3, 23), underline: sgrPair(4, 24),
  brand: role('brand'), accent: role('accent'), success: role('success'), warning: role('warning'), error: role('error'), muted: role('muted'),
  red: role('error'), green: role('success'), yellow: role('warning'), gray: role('muted'),
  /** A URL: brand colour, underlined. */
  link: (s: string) => (colorOn ? `${sgr('brand')}\x1b[4m${s}\x1b[24m\x1b[39m` : s),
}

/**
 * TES-811: the status glyphs of both CLIs, one each: ✓ success, ! warning, ✖ error, – skipped. Every command prints
 * these (through `sym`, success() or plain text that tint() colours), never ✔ ✗ or ✘.
 */
export const GLYPHS = { ok: '✓', warn: '!', fail: '✖', skip: '–' } as const
/** The one failure glyph of the CLI (errors, failed checks, invalid files). */
export const FAIL_GLYPH = GLYPHS.fail

export const sym = {
  ok: () => c.success(GLYPHS.ok), warn: () => c.warning(GLYPHS.warn), fail: () => c.error(GLYPHS.fail), skip: () => c.muted(GLYPHS.skip), arrow: () => c.brand('›'), dot: () => c.muted('·'),
}

/** TES-811: the one success line: `✓ <what happened, in the past tense>`, the glyph in the brand's success colour. */
export const success = (text: string): string => `${sym.ok()} ${text}`

/** The width stdout is laid out for: the terminal's columns, or 80 when it is not a terminal. */
export const outWidth = (): number => outputWidth(stdout.columns, stdout.isTTY)
/** The width stderr is laid out for (errors, notices). */
export const errWidth = (): number => outputWidth(stderr.columns, stderr.isTTY)

/** Text that is JSON (a value a command prints for scripts): never wrapped or coloured. */
const isJson = (text: string): boolean => {
  const t = text.trim()
  if (!/^[[{"\-\d]|^(true|false|null)$/.test(t)) return false
  try { JSON.parse(t); return true } catch { return false }
}

/**
 * TES-811: the default line printer of the commands: the text wrapped to the terminal (80 columns when piped) with
 * hanging indents, its status glyphs and URLs coloured on a colour terminal. JSON passes through unchanged.
 */
export const say = (text = ''): void => { console.log(isJson(text) ? text : tint(reflow(text, outWidth()), colorOn)) }
/**
 * TES-977: the answer of a command on stdout: `data` as one JSON document with `--json`, else the text for a person
 * (say(): wrapped, coloured) or what `human` prints itself (a table, a report).
 */
export function answer(json: unknown, data: unknown, human: string | (() => void)): void {
  if (json) console.log(JSON.stringify(data, null, 2))
  else if (typeof human === 'string') say(human)
  else human()
}
/** say() for standard error. */
export const sayErr = (text = ''): void => { console.error(isJson(text) ? text : tint(reflow(text, errWidth(), 'err'), errColorOn)) }

/**
 * TES-811: a side note on standard error, muted, one line (an email the command sent, a file it read): never mixed into
 * the answer on stdout.
 */
export const notice = (text: string): void => { console.error(errColorOn ? `${sgr('muted')}${text}\x1b[39m` : text) }

/** TES-811: a secret printed once (a new token): alone on its line, in the accent colour the brand keeps for it. */
export const secretLine = (secret: string, indent = 2): string => `${' '.repeat(indent)}${colorOn ? `${sgr('accent')}${secret}\x1b[39m` : secret}`

/**
 * TES-811: the colour of a status word in a table cell: on, active and ok in the success colour; off, expired and
 * never muted; revoked, failed and error in the error colour; pending and warning in the warning colour.
 */
export function statusCell(word: string): string {
  const w = word.trim().toLowerCase()
  if (['on', 'active', 'ok', 'valid', 'applied', 'yes', 'enabled', 'installed'].includes(w)) return c.success(word)
  if (['off', 'expired', 'never', 'no', 'disabled', 'unused', '-', '–'].includes(w)) return c.muted(word)
  if (['revoked', 'failed', 'error', 'broken', 'missing'].includes(w)) return c.error(word)
  if (['pending', 'warning', 'outdated', 'expiring'].includes(w)) return c.warning(word)
  return word
}

/**
 * TES-814: a report in sections on stdout (layout.ts report()): the headings in bold and URLs in the brand colour on a
 * colour terminal, laid out for the terminal (80 columns when piped), with this process's name in the commands.
 */
export function printReport(sections: ReportSection[], print: (text: string) => void = (t) => console.log(t)): void {
  const named = sections.map((s) => ({ heading: s.heading, rows: s.rows.map(([l, v]) => [l, renamed(v)] as [string, string]) }))
  print(tint(report(named, { width: outWidth(), heading: c.bold }), colorOn))
}

/** TES-811: a table for stdout: a muted header row, status words coloured, rows cut with … at the terminal's edge. */
export function printTable(rows: string[][], opts: { header?: string[]; status?: number[]; indent?: number; print?: (line: string) => void } = {}): void {
  // Cut at the edge of a terminal only: piped output (grep, a file) keeps whole rows.
  const text = table(rows, { header: opts.header, indent: opts.indent ?? 0, width: stdout.isTTY ? outWidth() : Infinity, style: (cell, col, row) => (row < 0 ? c.muted(cell) : opts.status?.includes(col) ? statusCell(cell) : cell) })
  ;(opts.print ?? ((l: string) => console.log(l)))(text)
}

/**
 * Colours the status glyph that starts a line (after indentation) the same way in every command: ✓ ✔ success,
 * ! warning, ✖ error, – skipped, and a leading "hint:" muted; URLs in the brand colour, underlined. Text without
 * colour, and JSON (text that starts with { or [), is returned unchanged, so piped output, --json and tests see exactly
 * what the command printed.
 */
export function tint(text: string, on = colorOn): string {
  if (!on || /^\s*[[{]/.test(text)) return text // JSON (--json) stays byte-exact, even with FORCE_COLOR
  const glyph: Record<string, Role> = { '✓': 'success', '✔': 'success', '!': 'warning', [FAIL_GLYPH]: 'error', '–': 'muted', 'hint:': 'muted' }
  return text
    .replace(/^([ \t]*)(✓|✔|!|✖|–|hint:)(?= )/gm, (_, ws: string, g: string) => `${ws}${sgr(glyph[g])}${g}\x1b[39m`)
    // URLs in the brand colour, underlined (trailing sentence punctuation stays outside). A URL that is coloured
    // already (text tinted twice: a help page printed through say()) is left as it is (TES-814).
    // Quotes and brackets inside a URL (a query: ?query=*[_type=="post"]) belong to it; at its end they do not.
    .replace(/(?<!\x1b\[4m)\bhttps?:\/\/[^\s<>`\x1b]+?(?=[.,;:!?)\]"'`]*(?:\s|$|\x1b))/gm, (u) => `${sgr('brand')}\x1b[4m${u}\x1b[24m\x1b[39m`)
}
/** Default writers for commands: stdout and stderr with tinted status glyphs when that stream is a colour terminal. */
export const writeOut = (s: string) => { stdout.write(tint(s, colorOn)) }
export const writeErr = (s: string) => { stderr.write(tint(s, errColorOn)) }

/**
 * The mark in half blocks, generated from the mark's geometry by brand/build.mjs (terminalMark, brand/tokens.json
 * terminal.mark; test/brand.test.ts keeps them equal): a 12 × 12 grid over the 24-unit ink box, so the 6-unit band is
 * three cells, the table four and the gap between them one. One colour, the brand role: sky on a dark terminal,
 * cobalt on a light one.
 */
export const LOGO = [
  '  ▄▄████▄▄',
  ' ███▀▀▀▀███',
  '███      ███',
  '███ ▄██▄ ███',
  '███ ▀██▀ ███',
  '███      ███',
] as const
/** The two-line mark for command headers (doctor, login, serve), hinted by hand like a favicon: arch and table. */
export const LOGO_COMPACT = ['▄▀▀▀▄', '█ ● █'] as const

/** Whether a decorative banner may print: stdout is a terminal that is not TERM=dumb. Never in piped output. */
export const bannerAllowed = (isTTY = stdout.isTTY, env: NodeJS.ProcessEnv = process.env) => !!isTTY && env.TERM !== 'dumb'

/** What Separe is, under the claim: the claim never stands alone (brand/README.md). */
const CLAIM = "For what you publish. And what you don't."
const CATEGORY = 'Open-source content platform and headless CMS'

/**
 * The banner: the mark beside the name, version and a subtitle, only on a terminal (never in piped output; callers
 * skip it with --json). Returns null when it may not print. `compact` is two lines for command headers; the full logo
 * is six (help, init, create-separe).
 *
 *     ▄▄████▄▄
 *    ███▀▀▀▀███
 *   ███      ███   Separe 0.38.0
 *   ███ ▄██▄ ███   For what you publish. And what you don't.
 *   ███ ▀██▀ ███   Open-source content platform and headless CMS
 *   ███      ███
 */
export function banner(version: string, subtitle = CLAIM, opts: { compact?: boolean; isTTY?: boolean; color?: boolean } = {}): string | null {
  if (!bannerAllowed(opts.isTTY ?? stdout.isTTY)) return null
  // TES-811: without colour (NO_COLOR, --no-color) the mark would be solid blocks: the one-line title instead.
  if (!(opts.color ?? colorOn)) return `  Separe ${version} · ${subtitle === CLAIM ? CATEGORY : subtitle}`
  const title = `${c.bold('Separe')} ${c.muted(version)}`
  if (opts.compact) return [`  ${c.brand(LOGO_COMPACT[0])}  ${title}`, `  ${c.brand(LOGO_COMPACT[1])}  ${c.muted(subtitle)}`].join('\n')
  const text: Record<number, string> = { 2: title, 3: c.muted(subtitle), 4: subtitle === CLAIM ? c.muted(CATEGORY) : '' }
  return LOGO.map((l, i) => `  ${c.brand(l)}${text[i] ? `${' '.repeat(12 - l.length)}   ${text[i]}` : ''}`).join('\n')
}

/**
 * Help text on a colour terminal: the command of each usage line (`separe schema diff|deploy|pull`,
 * `npx separe-server init`) in the brand colour and unindented headings that end in a colon in bold. Without colour
 * the text is returned unchanged.
 */
export function styleHelp(text: string, on = colorOn): string {
  if (!on) return text
  return text
    .replace(/^( {0,2})((?:npx )?separe(?:-server)? [a-z][\w-]*(?: [a-z][\w-]*(?:\|[a-z][\w-]*)*)?)/gm, (_, ws: string, cmd: string) => `${ws}${sgr('brand')}${cmd}\x1b[39m`)
    .replace(/^([A-Z][^\n]*:)$/gm, (h: string) => `\x1b[1m${h}\x1b[22m`)
    // TES-811: the title line of a command's help ("Documents", "API tokens") in bold
    .replace(/^([A-Z][^\n:]{0,60})(?=\n\n)/, (h: string) => (/ {2}/.test(h) ? h : `\x1b[1m${h}\x1b[22m`))
}

/**
 * TES-811: a command's help page, the same way in both CLIs: wrapped to the terminal (80 columns when piped) with the
 * descriptions under their column, the commands of the usage lines in the brand colour and the title in bold.
 */
export function formatHelp(text: string, width = outWidth(), on = colorOn): string {
  return styleHelp(reflow(text, width), on)
}

/** Visible width of a string without ANSI codes. */
export const width = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '').length
export const pad = (s: string, n: number) => s + ' '.repeat(Math.max(0, n - width(s)))

export function out(line = '') { stdout.write(line + '\n') }
export function err(line = '') { process.stderr.write(line + '\n') }

/** "  Step 2/9  Database" */
export function step(n: number, total: number, title: string, subtitle?: string) {
  out('')
  out(`  ${c.brand(c.bold(`${n}/${total}`))}  ${c.bold(title)}${subtitle ? `  ${c.dim(subtitle)}` : ''}`)
}

/**
 * TES-313: the one error type of the CLI commands. Remote calls (sdk/cli/remote.ts) throw it with the server's status,
 * code, hint and details; flag helpers (sdk/cli/args.ts) throw it for bad input. printError() prints it.
 */
export class CliError extends Error {
  status?: number
  code?: string
  hint?: string
  details?: unknown
  constructor(message: string, extra: { status?: number; code?: string; hint?: string; details?: unknown; cause?: unknown } = {}) {
    super(message, extra.cause === undefined ? undefined : { cause: extra.cause })
    this.name = 'CliError'
    this.status = extra.status
    this.code = extra.code
    this.hint = extra.hint
    this.details = extra.details
  }
}

/**
 * An error message without the advice node:util parseArgs adds to every unknown flag (how to pass a positional that
 * starts with "-"): noise for someone who mistyped --dry-run.
 */
export const flagMessage = (message: unknown): string => String(message).replace(/\. To specify a positional argument starting with a '-'[\s\S]*$/, '')

type ErrorLike = { message: string; status?: number; code?: string; hint?: string; details?: unknown }

/** How many entries of an error's details are printed (the rest is counted); `--json` prints them all. */
const DETAIL_LINES = 20
/** A detail line longer than this is cut (an object printed as JSON, a long message). */
const DETAIL_WIDTH = 300

type DetailIssue = { documentId?: unknown; path?: unknown; keyedPath?: unknown; code?: unknown; message?: unknown; hint?: unknown; level?: unknown }
const scalar = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '')
const cut = (s: string): string => (s.length > DETAIL_WIDTH ? `${s.slice(0, DETAIL_WIDTH - 1)}…` : s)

/**
 * One line per entry of a list of details (TES-702): `path: message (code)` for validation issues, with the issue's
 * hint on a line of its own under it (TES-811), the value itself for strings, compact JSON for anything else. The
 * document id leads when the list spans several documents.
 */
function detailLines(list: unknown[]): string[] {
  const docs = new Set(list.map((i) => (i && typeof i === 'object' ? scalar((i as DetailIssue).documentId) : '')).filter(Boolean))
  const lines = list.slice(0, DETAIL_LINES).flatMap((raw) => {
    if (!raw || typeof raw !== 'object') return cut(scalar(raw) || String(JSON.stringify(raw)))
    const i = raw as DetailIssue
    const message = scalar(i.message)
    if (!message) return cut(JSON.stringify(raw))
    const path = scalar(i.path) || scalar(i.keyedPath)
    const where = [docs.size > 1 ? scalar(i.documentId) : '', path].filter(Boolean).join(' ')
    const code = scalar(i.code)
    const hint = scalar(i.hint)
    // The message is cut on its own, so the code after it always shows.
    const part = (t: string) => (t.length > DETAIL_WIDTH / 2 ? `${t.slice(0, DETAIL_WIDTH / 2 - 1)}…` : t)
    const first = `${i.level === 'warning' ? '! ' : ''}${where ? `${where}: ` : ''}${part(message)}${code ? ` (${code})` : ''}`
    return hint ? [first, `    hint: ${cut(hint)}`] : [first]
  })
  if (list.length > DETAIL_LINES) lines.push(`… and ${list.length - DETAIL_LINES} more (--json prints them all)`)
  return lines
}

/**
 * The JSON form of an error, the same in every command: `{ error: { code, message, status?, hint?, details? } }`. The
 * message is the sentence alone (no "400 code:" prefix); `status` is the HTTP status of a server's answer.
 */
export function errorJson(e: unknown): { error: { code: string; message: string; status?: number; hint?: string; details?: unknown } } {
  const x = (e && typeof e === 'object' ? e : { message: String(e) }) as ErrorLike
  return { error: { code: x.code ?? 'error', message: flagMessage(x.message), ...(typeof x.status === 'number' ? { status: x.status } : {}), ...(x.hint ? { hint: x.hint } : {}), ...(x.details !== undefined ? { details: x.details } : {}) } }
}

/** A detail value as text: scalars as they are, a list of scalars joined, anything else compact JSON. */
const detailValue = (v: unknown): string => {
  if (Array.isArray(v) && v.every((i) => i === null || typeof i !== 'object')) return v.map(String).join(', ')
  return scalar(v) || (v === null ? 'null' : cut(JSON.stringify(v) ?? String(v)))
}

/**
 * TES-811, TES-818: print an error the same way in every command, the sentence first and the next step after it:
 *
 *     ✖ Unexpected "]" (at 11)
 *         *[_type == ]{title}                   (a query error: the query with a caret under the position)
 *                    ^
 *       Next: GROQ-lite example: …              (the hint: what to run or do next)
 *       query_parse_error · HTTP 400            (muted, last: the stable code, and the status of a server's answer)
 *
 * The details come between the sentence and Next: validation issues one per line, document ids, other details as
 * `key: value` lines (at most 20; --json prints them all). Lines are wrapped to the terminal with a hanging indent.
 * With `json` (default: the run has `--json`, takeGlobalFlags()) the error goes to `print` as errorJson(), unchanged.
 * `print` defaults to standard error.
 */
export function printError(e: unknown, opts: { print?: (line: string) => void; json?: boolean; width?: number } = {}): void {
  const print = opts.print ?? ((line: string) => console.error(tint(line, errColorOn)))
  const on = !opts.print && errColorOn
  const muted = (s: string) => (on ? `${sgr('muted')}${s}\x1b[39m` : s)
  const width = opts.width ?? errWidth()
  const x = (e && typeof e === 'object' ? e : { message: String(e) }) as ErrorLike
  if (opts.json ?? jsonRun) { print(JSON.stringify(errorJson(x), null, 2)); return }
  print(wrap(nameFilter.err(`${FAIL_GLYPH} ${spellCounts(flagMessage(x.message))}`), width, 0, 2))
  const code = x.code && x.code !== 'error' ? x.code : ''
  const line = (l: string) => print(reflow(`  ${l}`, width, 'err'))
  const d = x.details as { issues?: unknown; ids?: unknown; errors?: unknown; query?: unknown; pos?: unknown } | unknown[] | null | undefined
  if (Array.isArray(d)) for (const l of detailLines(d)) line(l)
  else if (d && typeof d === 'object') {
    const rest: Record<string, unknown> = { ...d }
    if (Array.isArray(d.issues)) {
      delete rest.issues
      for (const i of (d.issues as { level?: string; path?: string; code?: string; message: string; hint?: string }[]).slice(0, 30)) {
        line(`${i.level === 'warning' ? '!' : FAIL_GLYPH} ${i.path || '(root)'}  ${i.code ? `${i.code}: ` : ''}${i.message}`)
        if (i.hint) print(reflow(`      hint: ${i.hint}`, width, 'err'))
      }
    }
    if (Array.isArray(d.errors)) { delete rest.errors; for (const l of detailLines(d.errors)) line(l) }
    if (Array.isArray(d.ids)) { delete rest.ids; line(`${(d.ids as string[]).slice(0, 10).join(', ')}${d.ids.length > 10 ? ', …' : ''}`) }
    // A query error: the query and a caret under the position, instead of the raw details.
    if (typeof d.query === 'string' && typeof d.pos === 'number') {
      delete rest.query; delete rest.pos
      for (const l of caretLines(d.query, d.pos, { width, indent: 4 })) print(l)
    }
    const keys = Object.keys(rest)
    for (const k of keys.slice(0, DETAIL_LINES)) line(muted(`${k}: ${detailValue(rest[k])}`))
    if (keys.length > DETAIL_LINES) line(`… and ${keys.length - DETAIL_LINES} more (--json prints them all)`)
  }
  if (x.hint) print(wrap(nameFilter.err(`  Next: ${spellCounts(x.hint)}`), width, 2, 8))
  if (code || typeof x.status === 'number') print(muted(`  ${[code, typeof x.status === 'number' ? `HTTP ${x.status}` : ''].filter(Boolean).join(' · ')}`))
}

export class Cancelled extends Error { constructor() { super('Cancelled'); this.name = 'Cancelled' } }

export interface Choice<T extends string> { value: T; label: string; hint?: string }

/**
 * Prompts. On a terminal each prompt uses its own readline (hidden prompts use raw mode); with piped stdin, all of
 * stdin is read once and answered line by line, so `printf 'a\nb\n' | separe init` works.
 */
export class Prompter {
  #lines: string[] | null = null
  #piped = !stdin.isTTY

  async #pipedLine(): Promise<string> {
    if (!this.#lines) {
      const chunks: Buffer[] = []
      for await (const chunk of stdin) chunks.push(chunk as Buffer)
      this.#lines = Buffer.concat(chunks).toString('utf8').split(/\r?\n/)
    }
    if (!this.#lines.length) throw new Cancelled()
    return this.#lines.shift()!
  }

  async #line(prompt: string): Promise<string> {
    if (this.#piped) { stdout.write(prompt); const l = await this.#pipedLine(); stdout.write(c.dim(l) + '\n'); return l }
    const rl = createInterface({ input: stdin, output: stdout, terminal: true })
    return new Promise<string>((resolve, reject) => {
      let done = false
      rl.on('SIGINT', () => { done = true; rl.close(); stdout.write('\n'); reject(new Cancelled()) })
      rl.on('close', () => { if (!done) reject(new Cancelled()) })
      rl.question(prompt, (a) => { done = true; rl.close(); resolve(a) })
    })
  }

  async #hidden(prompt: string): Promise<string> {
    if (this.#piped) { stdout.write(prompt); const l = await this.#pipedLine(); stdout.write(c.dim('•'.repeat(Math.min(l.length, 12))) + '\n'); return l }
    stdout.write(prompt)
    return new Promise<string>((resolve, reject) => {
      let value = ''
      const wasRaw = stdin.isRaw
      stdin.setRawMode(true)
      stdin.resume()
      stdin.setEncoding('utf8')
      const finish = (fn: () => void) => { stdin.removeListener('data', onData); stdin.setRawMode(wasRaw); stdin.pause(); fn() }
      const onData = (chunk: string) => {
        for (const ch of chunk) {
          if (ch === '\r' || ch === '\n') { stdout.write('\n'); finish(() => resolve(value)); return }
          if (ch === '\u0003') { stdout.write('\n'); finish(() => reject(new Cancelled())); return } // Ctrl-C
          if (ch === '\u0004' && !value) { stdout.write('\n'); finish(() => reject(new Cancelled())); return } // Ctrl-D
          if (ch === '\u007f' || ch === '\b') { if (value) { value = value.slice(0, -1); stdout.write('\b \b') } continue }
          if (ch === '\u0015') { stdout.write('\b \b'.repeat(value.length)); value = ''; continue } // Ctrl-U
          if (ch < ' ') continue
          value += ch
          stdout.write('•')
        }
      }
      stdin.on('data', onData)
    })
  }

  /** A text answer. `def` is shown in brackets and used for an empty answer; `validate` returns an error message. */
  async text(question: string, opts: { def?: string; hint?: string; validate?: (v: string) => string | null | Promise<string | null>; optional?: boolean } = {}): Promise<string> {
    if (opts.hint) out(`     ${c.dim(opts.hint)}`)
    for (;;) {
      const a = (await this.#line(`  ${c.brand('?')} ${question}${opts.def ? ` ${c.dim(`[${opts.def}]`)}` : opts.optional ? ` ${c.dim('[skip]')}` : ''} `)).trim()
      const v = a || opts.def || ''
      if (!v && !opts.optional) { out(`    ${sym.fail()} ${c.red('Required')}`); continue }
      const e = v && opts.validate ? await opts.validate(v) : null
      if (e) { out(`    ${sym.fail()} ${c.red(e)}`); if (this.#piped && !a) throw new Error(e); continue }
      return v
    }
  }

  /** Hidden input (passwords, API keys). */
  async secret(question: string, opts: { validate?: (v: string) => string | null | Promise<string | null>; optional?: boolean; hint?: string } = {}): Promise<string> {
    if (opts.hint) out(`     ${c.dim(opts.hint)}`)
    for (;;) {
      const v = (await this.#hidden(`  ${c.brand('?')} ${question}${opts.optional ? ` ${c.dim('[skip]')}` : ''} `)).trim()
      if (!v && opts.optional) return ''
      if (!v) { out(`    ${sym.fail()} ${c.red('Required')}`); continue }
      const e = opts.validate ? await opts.validate(v) : null
      if (e) { out(`    ${sym.fail()} ${c.red(e)}`); continue }
      return v
    }
  }

  async confirm(question: string, def = true): Promise<boolean> {
    for (;;) {
      const a = (await this.#line(`  ${c.brand('?')} ${question} ${c.dim(def ? '[Y/n]' : '[y/N]')} `)).trim().toLowerCase()
      if (!a) return def
      if (['y', 'yes', 'a', 'ano'].includes(a)) return true
      if (['n', 'no', 'nie', 'ne'].includes(a)) return false
      out(`    ${sym.fail()} ${c.red('Answer y or n')}`)
    }
  }

  /** One of a few choices: answer with the number or the value. */
  async select<T extends string>(question: string, choices: Choice<T>[], def?: T): Promise<T> {
    out(`  ${c.brand('?')} ${question}`)
    const w = Math.max(...choices.map((ch) => width(ch.label)))
    choices.forEach((ch, i) => out(`     ${c.brand(String(i + 1))}  ${pad(ch.value === def ? c.bold(ch.label) : ch.label, w)}${ch.hint ? `  ${c.dim(ch.hint)}` : ''}`))
    const di = def ? choices.findIndex((ch) => ch.value === def) + 1 : 0
    for (;;) {
      const a = (await this.#line(`    ${c.dim(`Choose 1-${choices.length}`)}${di ? ` ${c.dim(`[${di}]`)}` : ''} `)).trim().toLowerCase()
      if (!a && def) return def
      const n = Number(a)
      if (Number.isInteger(n) && n >= 1 && n <= choices.length) return choices[n - 1].value
      const byValue = choices.find((ch) => ch.value.toLowerCase() === a || ch.label.toLowerCase() === a)
      if (byValue) return byValue.value
      out(`    ${sym.fail()} ${c.red(`Type a number from 1 to ${choices.length}`)}`)
    }
  }

  /** Several choices: comma-separated numbers or values; empty = `def`. */
  async multi<T extends string>(question: string, choices: Choice<T>[], def: T[] = []): Promise<T[]> {
    out(`  ${c.brand('?')} ${question}`)
    const w = Math.max(...choices.map((ch) => width(ch.label)))
    choices.forEach((ch, i) => out(`     ${c.brand(String(i + 1))}  ${pad(ch.label, w)}${ch.hint ? `  ${c.dim(ch.hint)}` : ''}`))
    for (;;) {
      const a = (await this.#line(`    ${c.dim('Numbers separated by commas, or Enter for')} ${c.dim(def.length ? `[${def.map((d) => choices.findIndex((ch) => ch.value === d) + 1).join(',')}]` : '[none]')} `)).trim().toLowerCase()
      if (!a) return def
      if (a === 'none' || a === '0') return []
      const picked: T[] = []
      let bad = ''
      for (const part of a.split(/[,\s]+/).filter(Boolean)) {
        const n = Number(part)
        const ch = Number.isInteger(n) && n >= 1 && n <= choices.length ? choices[n - 1] : choices.find((x) => x.value.toLowerCase() === part)
        if (!ch) { bad = part; break }
        if (!picked.includes(ch.value)) picked.push(ch.value)
      }
      if (bad) { out(`    ${sym.fail()} ${c.red(`Unknown choice "${bad}"`)}`); continue }
      return picked
    }
  }
}

/** Run an async check with a spinner on a terminal ("  ⠋ Testing the connection…" → "  ✓ …"). */
export async function withSpinner<T>(label: string, fn: () => Promise<T>): Promise<T> {
  if (!stdout.isTTY) return fn()
  const frames = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
  let i = 0
  const t = setInterval(() => stdout.write(`\r    ${c.brand(frames[i++ % frames.length])} ${c.dim(label)}`), 80)
  try { return await fn() } finally { clearInterval(t); stdout.write('\r\x1b[2K') }
}

/**
 * TES-811: one phase of a long command ("Seeding the Demo site…"), on standard error and only on a terminal: a spinner
 * while it runs, then its final state, `✓ <done>` (or `✖ <label>` when it throws), on a line of its own. Piped output
 * and --json show nothing of it. `done` may use the result ("Made 196 image sizes").
 */
export async function withProgress<T>(label: string, fn: () => Promise<T>, done?: string | ((r: T) => string), opts: { isTTY?: boolean; indent?: number } = {}): Promise<T> {
  if (!(opts.isTTY ?? stderr.isTTY) || process.env.TERM === 'dumb') return fn()
  const ind = ' '.repeat(opts.indent ?? 2)
  const frames = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
  const paintErr = (r: Role, s: string) => (errColorOn ? `${sgr(r)}${s}\x1b[39m` : s)
  let i = 0
  const draw = () => stderr.write(`\r\x1b[2K${ind}${paintErr('brand', frames[i++ % frames.length])} ${label}…`)
  draw()
  const t = setInterval(draw, 80)
  try {
    const r = await fn()
    clearInterval(t)
    stderr.write(`\r\x1b[2K${ind}${paintErr('success', GLYPHS.ok)} ${typeof done === 'function' ? done(r) : done ?? label}\n`)
    return r
  } catch (e) {
    clearInterval(t)
    stderr.write(`\r\x1b[2K${ind}${paintErr('error', GLYPHS.fail)} ${label}\n`)
    throw e
  }
}

/**
 * AA (0.21): drop Node warnings the CLI expects: `ExperimentalWarning` (node:sqlite; the server's bin passes
 * --disable-warning=ExperimentalWarning, the client CLI runs it in-process) and MODULE_TYPELESS_PACKAGE_JSON (a site's
 * separe.config.ts in a package.json without "type": "module", e.g. a fresh create-next-app). Other warnings pass.
 */
export function quietCliWarnings(): void {
  const emit = process.emitWarning.bind(process) as (...a: unknown[]) => void
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const o = rest[0]
    const type = typeof o === 'string' ? o : (o as { type?: string } | undefined)?.type ?? (warning instanceof Error ? warning.name : undefined)
    const code = typeof o === 'object' && o ? (o as { code?: string }).code : typeof rest[1] === 'string' ? rest[1] : (warning as { code?: string })?.code
    if (type === 'ExperimentalWarning' || code === 'MODULE_TYPELESS_PACKAGE_JSON') return
    emit(warning, ...rest)
  }) as typeof process.emitWarning
}

