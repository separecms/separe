// SPDX-License-Identifier: MIT

// WS-O (onboarding): a small terminal UI for `separe init` and `separe doctor`, on node:readline only.
// Colours follow NO_COLOR, FORCE_COLOR and --no-color, and are off when stdout is not a terminal. Prompts read from
// a terminal (hidden input for secrets) or, when stdin is piped, one answer per line (tests and scripts).
import { createInterface } from 'node:readline'
import { stdin, stdout, stderr } from 'node:process'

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

/**
 * TES-747: `--no-color` is a global flag: every command takes it, also one that declares no options of its own. Removes
 * it from `argv` in place (up to a `--`) and turns colour off; a command that lists the flag itself sees colour off.
 */
export function takeGlobalFlags(argv: string[]): string[] {
  const end = argv.indexOf('--')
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
const wrap = (open: number, close: number) => (s: string) => (colorOn ? `\x1b[${open}m${s}\x1b[${close}m` : s)
const role = (r: Role) => paint(r, () => colorOn)

/** Styles for stdout. red, green, yellow and gray are the brand's error, success, warning and muted colours. */
export const c = {
  bold: wrap(1, 22), dim: wrap(2, 22), italic: wrap(3, 23), underline: wrap(4, 24),
  brand: role('brand'), accent: role('accent'), success: role('success'), warning: role('warning'), error: role('error'), muted: role('muted'),
  red: role('error'), green: role('success'), yellow: role('warning'), gray: role('muted'),
  /** A URL: brand colour, underlined. */
  link: (s: string) => (colorOn ? `${sgr('brand')}\x1b[4m${s}\x1b[24m\x1b[39m` : s),
}

/** The one failure glyph of the CLI (errors, failed checks, invalid files). */
export const FAIL_GLYPH = '✖'

export const sym = {
  ok: () => c.success('✓'), warn: () => c.warning('!'), fail: () => c.error(FAIL_GLYPH), skip: () => c.muted('–'), arrow: () => c.brand('›'), dot: () => c.muted('·'),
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
    // URLs in the brand colour, underlined (trailing sentence punctuation stays outside)
    .replace(/\bhttps?:\/\/[^\s<>"'`)\]]+?(?=[.,;:!?]*(?:\s|$|[)\]"'`]))/gm, (u) => `${sgr('brand')}\x1b[4m${u}\x1b[24m\x1b[39m`)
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

/**
 * The banner: the mark beside the name, version and a subtitle, only on a terminal (never in piped output; callers
 * skip it with --json). Returns null when it may not print. `compact` is two lines for command headers; the full logo
 * is six (help, init, create-separe).
 *
 *     ▄▄████▄▄
 *    ███▀▀▀▀███
 *   ███      ███   Separe 0.38.0
 *   ███ ▄██▄ ███   The headless CMS for every editor, AI agent and developer.
 *   ███ ▀██▀ ███
 *   ███      ███
 */
export function banner(version: string, subtitle = 'The headless CMS for every editor, AI agent and developer.', opts: { compact?: boolean; isTTY?: boolean } = {}): string | null {
  if (!bannerAllowed(opts.isTTY ?? stdout.isTTY)) return null
  const title = `${c.bold('Separe')} ${c.muted(version)}`
  if (opts.compact) return [`  ${c.brand(LOGO_COMPACT[0])}  ${title}`, `  ${c.brand(LOGO_COMPACT[1])}  ${c.muted(subtitle)}`].join('\n')
  const text: Record<number, string> = { 2: title, 3: c.muted(subtitle) }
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
    .replace(/^( {2})((?:npx )?separe(?:-server)? [a-z][\w-]*(?: [a-z][\w-]*(?:\|[a-z][\w-]*)*)?)/gm, (_, ws: string, cmd: string) => `${ws}${sgr('brand')}${cmd}\x1b[39m`)
    .replace(/^([A-Z][^\n]*:)$/gm, (h: string) => `\x1b[1m${h}\x1b[22m`)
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
 * One line per entry of a list of details (TES-702): `path: message (code) · hint` for validation issues, the value
 * itself for strings, compact JSON for anything else. The document id leads when the list spans several documents.
 */
function detailLines(list: unknown[]): string[] {
  const docs = new Set(list.map((i) => (i && typeof i === 'object' ? scalar((i as DetailIssue).documentId) : '')).filter(Boolean))
  const lines = list.slice(0, DETAIL_LINES).map((raw) => {
    if (!raw || typeof raw !== 'object') return cut(scalar(raw) || String(JSON.stringify(raw)))
    const i = raw as DetailIssue
    const message = scalar(i.message)
    if (!message) return cut(JSON.stringify(raw))
    const path = scalar(i.path) || scalar(i.keyedPath)
    const where = [docs.size > 1 ? scalar(i.documentId) : '', path].filter(Boolean).join(' ')
    const code = scalar(i.code)
    const hint = scalar(i.hint)
    return cut(`${i.level === 'warning' ? '! ' : ''}${where ? `${where}: ` : ''}${message}${code ? ` (${code})` : ''}${hint ? ` · ${hint}` : ''}`)
  })
  if (list.length > DETAIL_LINES) lines.push(`… and ${list.length - DETAIL_LINES} more (--json prints them all)`)
  return lines
}

/**
 * Print an error the same way in every command: `✖ message`, then the details compactly (validation issues one per
 * line, document ids, field errors; at most 20 lines), then `  hint: …`. With `json` the error goes to `print` as
 * `{ error: { code, message, hint, details } }` instead. `print` defaults to console.error.
 */
export function printError(e: unknown, opts: { print?: (line: string) => void; json?: boolean } = {}): void {
  const print = opts.print ?? ((line: string) => console.error(tint(line, errColorOn)))
  const x = (e && typeof e === 'object' ? e : { message: String(e) }) as ErrorLike
  if (opts.json) {
    print(JSON.stringify({ error: { code: x.code ?? 'error', message: x.message, ...(x.hint ? { hint: x.hint } : {}), ...(x.details !== undefined ? { details: x.details } : {}) } }, null, 2))
    return
  }
  print(`${FAIL_GLYPH} ${flagMessage(x.message)}`)
  const d = x.details as { issues?: unknown; ids?: unknown; errors?: unknown } | unknown[] | null | undefined
  if (Array.isArray(d)) for (const l of detailLines(d)) print(`  ${l}`)
  else if (d && typeof d === 'object') {
    let shown = false
    if (Array.isArray(d.issues)) {
      shown = true
      for (const i of (d.issues as { level?: string; path?: string; code?: string; message: string; hint?: string }[]).slice(0, 30)) {
        print(`  ${i.level === 'warning' ? '!' : FAIL_GLYPH} ${i.path || '(root)'}  ${i.code ? `${i.code}: ` : ''}${i.message}${i.hint ? `\n      hint: ${i.hint}` : ''}`)
      }
    }
    if (Array.isArray(d.errors)) { shown = true; for (const l of detailLines(d.errors)) print(`  ${l}`) }
    if (Array.isArray(d.ids)) { shown = true; print(`  ${(d.ids as string[]).slice(0, 10).join(', ')}${d.ids.length > 10 ? ', …' : ''}`) }
    if (!shown && Object.keys(d).length) print(`  details: ${cut(JSON.stringify(d))}`)
  }
  if (x.hint) print(`  hint: ${x.hint}`)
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

