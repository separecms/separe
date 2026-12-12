// A CLI command's entry function in this process, with its output captured. src/cli.ts passes the code such a function
// returns to process.exit, so a test that only checks a refusal, a help text or an exit code calls the function instead
// of spawning `separe-server` (about half a second to a second per process). Keep one spawn per command group to prove
// the wiring, and spawn wherever the behaviour is about processes (locks, recovery, a second process on the data).
export interface InProcessResult { code: number; out: string; err: string; all: string }

export async function inProcess(fn: () => Promise<number>): Promise<InProcessResult> {
  const out: string[] = [], err: string[] = [], all: string[] = []
  const { log, error, warn } = console
  const write = process.stderr.write
  const to = (lines: string[]) => (...a: unknown[]) => { const l = a.join(' '); lines.push(l); all.push(l) }
  console.log = to(out)
  console.error = console.warn = to(err)
  // tty.ts err() and printError write to stderr directly; stdout stays untouched (the test runner reports on it).
  process.stderr.write = ((t: string) => { const l = String(t).replace(/\n$/, ''); err.push(l); all.push(l); return true }) as typeof process.stderr.write
  try {
    const code = await fn()
    return { code, out: out.join('\n'), err: err.join('\n'), all: all.join('\n') }
  } finally { Object.assign(console, { log, error, warn }); process.stderr.write = write }
}

/**
 * Runs `fn` with these environment variables set (undefined removes one), then restores them. For a command that reads
 * its data directory from the environment, as a spawned one would; the tests of one file run one after the other.
 */
export async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  const set = (v: Record<string, string | undefined>) => { for (const [k, x] of Object.entries(v)) { if (x === undefined) delete process.env[k]; else process.env[k] = x } }
  set(vars)
  try { return await fn() } finally { set(saved) }
}

/**
 * TES-811: CLI output is wrapped to the terminal (80 columns in tests, where stdout is not one) with a hanging indent.
 * The text with every line break and its indentation turned into one space, to match a sentence wherever it wrapped.
 */
export const flat = (text: string): string => text.replace(/\n[ \t]*/g, ' ')
