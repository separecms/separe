// TES-463: developer-written regular expressions (schema `validation.regex`, condition `matches`, automation input
// `pattern`) run on content values, on public forms on values from anonymous visitors. One careless pattern
// (`^(a+)+$`) backtracks for minutes on a crafted value and stalls the whole process.
//
// Every such test runs in a separate V8 context (node:vm) with a time limit: a watchdog interrupts the match after
// TIME_LIMIT_MS (TIME_LIMIT_SLOW_MS for a pattern that timed out before), so the event loop is blocked for at most that
// long, and the caller reports `regex_timeout` instead of hanging. The syntax is JavaScript's, unchanged.
//
// Measured on an M-series Mac (Node 24): a native test is ~0.1 µs, a test through the context ~35 µs (the watchdog
// thread is the cost), so a document with 100 regex rules adds ~3.5 ms. Compiled patterns are cached in the context.
// A timeout is logged once per pattern.
//
// 0.59 review: one write can carry thousands of values for the same pattern (an array of strings, a long document),
// validated in one go, and each timed-out test still costs TIME_LIMIT_SLOW_MS: 10,000 crafted values held the event loop
// for a minute. After MAX_TIMEOUTS_PER_TURN timeouts of a pattern in one turn of the event loop, its further tests in
// that turn answer `timeout` at once (the write is refused anyway), so one write blocks for at most about 50 ms per
// pattern. The next turn (the next request) starts fresh, so other writes are not affected.
//
// 0.60 review: the watchdog measures wall-clock time, so on a loaded machine (the thread waits for a CPU for longer than
// the limit) an ordinary pattern such as /colou?r/ on a 9-character value was reported as `regex_timeout` and valid
// content was refused. Two changes, neither of which lets a catastrophic pattern run for longer on a healthy machine:
//
// 1. The limit is CPU time of this thread. When the watchdog fires, the thread's own CPU time (process.threadCpuUsage)
//    says whether the match really ran for that long. A match that was only waiting for a CPU is run again with a
//    doubled wall-clock budget, until it finishes, has used the limit in CPU time, or STARVED_WALL_FACTOR × the limit
//    of wall-clock time has passed. A catastrophic pattern burns CPU whenever it runs, so it stops at the first attempt
//    that got a CPU.
// 2. A pattern whose worst case is provably small for this value runs natively, without the context and the watchdog
//    (see `analysePattern`): no backreference, lookaround or quantified group, so the number of ways the backtracking
//    matcher can try is a polynomial in the value's length, computed from the pattern. Within NATIVE_STEPS per test and
//    NATIVE_STEPS_PER_TURN per turn of the event loop (so thousands of values in one write cannot add up), the test is
//    a plain RegExp.test: no clock is involved, so load cannot fail it. Everything else takes the sandbox.
import vm from 'node:vm'

/** Time limit of one test (ms of this thread's CPU time). Ordinary patterns finish in microseconds. */
export const TIME_LIMIT_MS = 25
/** Time limit for a pattern that timed out before: it can still match short values, it cannot stall the server. */
export const TIME_LIMIT_SLOW_MS = 5
/** After this many timeouts of one pattern in one turn of the event loop, its tests answer `timeout` without running. */
export const MAX_TIMEOUTS_PER_TURN = 5
/** A match that got no CPU (a loaded machine) is retried for at most this many times its limit of wall-clock time. */
export const STARVED_WALL_FACTOR = 20
/** A watchdog timeout counts as real when the attempt used at least this share of the limit in CPU time. */
const CPU_SHARE = 0.5
/**
 * Worst-case backtracking steps of one native test. Measured with 1,800 generated patterns on their worst values at
 * this budget: at most 0.6 ms a test, and 6 ms for the first test of a pattern (V8 interprets a regexp once before it
 * compiles it).
 */
export const NATIVE_STEPS = 2_000_000
/** Worst-case backtracking steps of all native tests in one turn of the event loop; beyond it the sandbox takes over. */
export const NATIVE_STEPS_PER_TURN = 50_000_000
/** Patterns with more unbounded quantifiers in one sequence than this always take the sandbox. */
const MAX_DEGREE = 3
const CACHE_MAX = 500

export type RegexOutcome = boolean | 'invalid' | 'timeout'

let context: vm.Context | null = null
let script: vm.Script | null = null
const slow = new Set<string>()
/** Timeouts per pattern in the current turn of the event loop (emptied by the setImmediate `turn()` schedules). */
const thisTurn = new Map<string, number>()
/** Worst-case steps of the native tests of the current turn. */
let nativeThisTurn = 0
let turnScheduled = false

function turn(): void {
  if (turnScheduled) return
  turnScheduled = true
  setImmediate(() => { turnScheduled = false; thisTurn.clear(); nativeThisTurn = 0 })
}

// ------------------------------------------------------------------------------------------------ static analysis

/**
 * What the analysis knows about a pattern that is safe to run natively: `paths` are the coefficients of a polynomial in
 * x = value length + 1 that bounds the number of ways the backtracking matcher can walk the pattern from one start
 * position, `size` the longest such walk in pattern items, `anchored` whether only one start position is tried.
 */
export interface PatternShape { paths: number[]; size: number; anchored: boolean }

const add = (a: number[], b: number[]): number[] => Array.from({ length: Math.max(a.length, b.length) }, (_, i) => (a[i] ?? 0) + (b[i] ?? 0))
function mul(a: number[], b: number[]): number[] {
  const out = new Array<number>(a.length + b.length - 1).fill(0)
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) out[i + j] += a[i] * b[j]
  while (out.length > 1 && out[out.length - 1] === 0) out.pop()
  return out
}

interface Quantifier { choices: number[]; repeat: number }
const QUANTIFIER = /^\{(\d{1,6})(?:(,)(\d{1,6})?)?\}/
const BRACES = /^\{\d*,?\d*\}/

/**
 * A conservative static check. Returns the shape of a pattern whose matching cost is bounded by a small polynomial, or
 * null for anything else: a backreference, a lookaround, a quantifier on a group (the source of exponential
 * backtracking, `(a+)+`), inline modifiers, the `v` flag (nested classes and string alternatives), more than MAX_DEGREE
 * unbounded quantifiers in a row, or syntax this small parser does not know. Null is never an error: the pattern then
 * runs in the sandbox with the time limit.
 *
 * Why the bound holds: without quantified groups every quantifier sits on one character matcher (a literal, a class, an
 * escape, the dot), so from one start position the matcher chooses a repeat count per quantifier (at most x for `*`, `+`
 * and `{m,}`, 2 for `?`, k - m + 1 for `{m,k}`) and a branch per alternation. Choices of a sequence multiply, branches
 * add. Each walk is at most `size` items long.
 */
export function analysePattern(pattern: string, flags = ''): PatternShape | null {
  if (flags.includes('v')) return null
  const n = pattern.length
  let i = 0
  let size = 0
  let topAlternation = false

  /** The quantifier at `i`: null when there is none, 'unsafe' for one this parser refuses. */
  function quantifier(): Quantifier | null | 'unsafe' {
    const c = pattern[i]
    let q: Quantifier | null = null
    if (c === '*' || c === '+') { i++; q = { choices: [0, 1], repeat: 1 } }
    else if (c === '?') { i++; q = { choices: [2], repeat: 1 } }
    else if (c === '{') {
      const head = pattern.slice(i, i + 20)
      const m = QUANTIFIER.exec(head)
      if (!m) return BRACES.test(head) ? 'unsafe' : null // numbers this parser does not read; else a literal brace
      i += m[0].length
      const min = Number(m[1])
      if (!m[2]) q = { choices: [1], repeat: Math.max(min, 1) }
      else if (m[3] === undefined) q = { choices: [0, 1], repeat: Math.max(min, 1) }
      else {
        const max = Number(m[3])
        if (max < min) return 'unsafe'
        q = { choices: [max - min + 1], repeat: Math.max(max, 1) }
      }
    }
    if (!q) return null
    if (pattern[i] === '?') i++ // lazy
    if (pattern[i] === '*' || pattern[i] === '+' || pattern[i] === '?') return 'unsafe'
    return q
  }

  function alternation(top: boolean): number[] | null {
    let sum: number[] = [0]
    let seq: number[] = [1]
    while (i < n) {
      const c = pattern[i]
      if (c === ')') {
        if (top) return null
        break
      }
      if (c === '|') { i++; sum = add(sum, seq); seq = [1]; if (top) topAlternation = true; continue }
      if (c === '(') {
        i++
        if (pattern[i] === '?') {
          if (pattern[i + 1] === ':') i += 2
          else if (pattern[i + 1] === '<' && pattern[i + 2] !== '=' && pattern[i + 2] !== '!') {
            const close = pattern.indexOf('>', i)
            if (close < 0) return null
            i = close + 1
          } else return null // a lookaround or inline modifiers
        }
        const inner = alternation(false)
        if (inner === null || pattern[i] !== ')') return null
        i++
        if (quantifier() !== null) return null // a quantified group
        seq = mul(seq, inner)
        if (seq.length - 1 > MAX_DEGREE) return null
        continue
      }
      let zeroWidth = false
      if (c === '[') {
        i++
        while (i < n && pattern[i] !== ']') i += pattern[i] === '\\' ? 2 : 1
        if (i >= n) return null
        i++
      } else if (c === '\\') {
        const e = pattern[i + 1]
        if (e === undefined || (e >= '1' && e <= '9') || e === 'k') return null // a backreference
        if ((e === 'p' || e === 'P' || e === 'u') && pattern[i + 2] === '{') {
          const close = pattern.indexOf('}', i)
          if (close < 0) return null
          i = close + 1
        } else i += 2
        zeroWidth = e === 'b' || e === 'B'
      } else if (c === '^' || c === '$') { i++; zeroWidth = true }
      else if (c === '*' || c === '+' || c === '?') return null
      else i++
      const q = quantifier()
      if (q === 'unsafe' || (q && zeroWidth)) return null
      size += q ? q.repeat : 1
      if (q) {
        seq = mul(seq, q.choices)
        if (seq.length - 1 > MAX_DEGREE) return null
      }
    }
    return add(sum, seq)
  }

  const paths = alternation(true)
  if (!paths || i < n || paths.some((c) => !Number.isFinite(c))) return null
  return { paths, size: size + 1, anchored: pattern[0] === '^' && !topAlternation && !flags.includes('m') }
}

/** The worst-case number of backtracking steps of a pattern of this shape on a value of this length. */
export function worstCaseSteps(shape: PatternShape, length: number): number {
  const x = length + 1
  let paths = 0
  for (let d = shape.paths.length - 1; d >= 0; d--) paths = paths * x + shape.paths[d]
  return (shape.anchored ? 1 : x) * paths * shape.size
}

interface Native { re: RegExp | null; shape: PatternShape | null }
const natives = new Map<string, Native>()

function native(pattern: string, flags: string, key: string): Native {
  let entry = natives.get(key)
  if (!entry) {
    let re: RegExp | null = null
    try { re = new RegExp(pattern, flags) } catch { /* invalid */ }
    entry = { re, shape: re ? analysePattern(pattern, flags) : null }
    if (natives.size >= CACHE_MAX) natives.clear()
    natives.set(key, entry)
  }
  return entry
}

// ------------------------------------------------------------------------------------------------ the sandbox

function sandbox(): { context: vm.Context; script: vm.Script } {
  if (!context || !script) {
    context = vm.createContext(Object.create(null), { name: 'separe-regex', codeGeneration: { strings: false, wasm: false } })
    vm.runInContext(`(() => {
      const cache = new Map()
      globalThis.test = function (p, f, s) {
        const k = f + '/' + p
        let re = cache.get(k)
        if (re === undefined) {
          try { re = new RegExp(p, f) } catch { re = null }
          if (cache.size >= ${CACHE_MAX}) cache.clear()
          cache.set(k, re)
        }
        if (re === null) return 'invalid'
        re.lastIndex = 0
        return re.test(s)
      }
    })()`, context)
    script = new vm.Script('test(p, f, s)', { filename: 'separe-regex' })
  }
  return { context, script }
}

/** CPU time of this thread in ms (Node 23.9+); the whole process on an older runtime, which only makes a timeout likelier. */
function cpuMs(): number {
  const threadCpuUsage = (process as { threadCpuUsage?: () => { user: number; system: number } }).threadCpuUsage
  const u = threadCpuUsage ? threadCpuUsage.call(process) : process.cpuUsage()
  return (u.user + u.system) / 1000
}

/**
 * Run the test in the context with `limit` ms of CPU time. The watchdog counts wall-clock time, so an attempt it
 * stopped is a timeout only when the thread really ran: otherwise (the machine is loaded and the thread waited) the
 * test runs again with a doubled wall-clock budget (never more than what is left of 2 × limit of CPU), for at most
 * STARVED_WALL_FACTOR × limit in total. The CPU a match can use is therefore under 2 × limit.
 */
function runWithCpuLimit(ctx: vm.Context, run: vm.Script, limit: number): unknown {
  let budget = limit, waited = 0, used = 0
  for (;;) {
    const before = cpuMs()
    try {
      return run.runInContext(ctx, { timeout: budget })
    } catch (e) {
      if ((e as { code?: string }).code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw e
      const attempt = cpuMs() - before
      used += attempt
      waited += budget
      if (attempt >= limit * CPU_SHARE || used >= limit || waited >= limit * STARVED_WALL_FACTOR) throw e
      // TES-689: an attempt can use as much CPU as its wall-clock budget, so the budget never passes what is left of
      // twice the limit: the total stays under 2 × limit however the earlier attempts were starved (a doubled budget
      // alone let a third attempt run for 4 × limit after two half-starved ones).
      budget = Math.max(1, Math.floor(Math.min(budget * 2, limit * 2 - used, limit * STARVED_WALL_FACTOR - waited))) // vm takes whole ms
    }
  }
}

/**
 * Test `value` against the developer pattern `pattern` with a time limit. `invalid` for a pattern that does not
 * compile, `timeout` when the match took too long (logged once per pattern), else the result.
 */
export function safeRegexTest(pattern: string, value: string, flags = ''): RegexOutcome {
  const key = `${flags}/${pattern}`
  if ((thisTurn.get(key) ?? 0) >= MAX_TIMEOUTS_PER_TURN) return 'timeout'
  const { re, shape } = native(pattern, flags, key)
  if (!re) return 'invalid'
  if (shape) {
    const steps = worstCaseSteps(shape, value.length)
    if (steps <= NATIVE_STEPS && nativeThisTurn + steps <= NATIVE_STEPS_PER_TURN) {
      turn()
      nativeThisTurn += steps
      re.lastIndex = 0
      return re.test(value)
    }
  }
  const { context: ctx, script: run } = sandbox()
  ctx.p = pattern; ctx.f = flags; ctx.s = value
  try {
    const r = runWithCpuLimit(ctx, run, slow.has(key) ? TIME_LIMIT_SLOW_MS : TIME_LIMIT_MS)
    return r === 'invalid' ? 'invalid' : r === true
  } catch (e) {
    if ((e as { code?: string }).code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw e
    turn()
    thisTurn.set(key, (thisTurn.get(key) ?? 0) + 1)
    if (!slow.has(key)) {
      if (slow.size >= CACHE_MAX) slow.clear()
      slow.add(key)
      console.warn(`[separe] regex_timeout: the pattern /${pattern.slice(0, 200)}/${flags} took longer than ${TIME_LIMIT_MS} ms on a ${value.length}-character value; simplify it (nested quantifiers such as (a+)+ backtrack exponentially)`)
    }
    return 'timeout'
  } finally {
    ctx.s = ''
  }
}

/** The hint of a `regex_timeout` issue. */
export const REGEX_TIMEOUT_HINT = 'Simplify the pattern: avoid nested quantifiers such as (a+)+ or (a|a)*, and anchor it; the value was not accepted'
