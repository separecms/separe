// TES-463: developer patterns (validation.regex, condition `matches`, automation input `pattern`) run with a time
// limit, so a catastrophic pattern cannot stall the server on a public form submission or a document write.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { Worker } from 'node:worker_threads'
import { availableParallelism } from 'node:os'
import {
  safeRegexTest, analysePattern, worstCaseSteps, TIME_LIMIT_MS, TIME_LIMIT_SLOW_MS, MAX_TIMEOUTS_PER_TURN, STARVED_WALL_FACTOR, NATIVE_STEPS,
  NATIVE_STEPS_PER_TURN,
} from '../src/lib/safe-regex.ts'
import { checkJsonSchema } from '../src/automations/jsonschema.ts'

const CATASTROPHIC = '^(a+)+$'
const EVIL = `${'a'.repeat(40)}!`
/** CPU time of this thread in ms: the limits are CPU time, so the tight assertions do not depend on the machine's load. */
const cpu = (): number => { const u = process.threadCpuUsage(); return (u.user + u.system) / 1000 }
/** The longest a timed-out test may take in wall-clock time on a machine where the thread gets no CPU. */
const STARVED_MS = TIME_LIMIT_MS * STARVED_WALL_FACTOR
/** How long the load test hammers ordinary patterns (ms). */
const LOAD_MS = Number(process.env.SEPARE_REGEX_LOAD_MS ?? 2000)

test('ordinary patterns behave exactly as RegExp.test', () => {
  const cases: [string, string, string?][] = [
    ['^[a-z0-9-]+$', 'hello-world'], ['^[a-z0-9-]+$', 'Hello World'], ['\\d{3}', 'ab123'], ['^$', ''], ['colou?r', 'The color'],
    ['^\\p{Lu}', 'Ábc', 'u'], ['(?<year>\\d{4})-(?<m>\\d{2})', '2026-11'], ['^a.c$', 'a\nc'], ['^a.c$', 'a\nc', 's'], ['^ABC$', 'abc', 'i'],
    ['(\\w+)\\s\\1', 'hello hello'], ['^[^@\\s]+@[^@\\s]+$', 'me@example.com'], ['x', 'x'.repeat(100_000)],
  ]
  for (const [p, v, f = ''] of cases) assert.equal(safeRegexTest(p, v, f), new RegExp(p, f).test(v), `/${p}/${f} on ${JSON.stringify(v.slice(0, 20))}`)
  // The cached compiled pattern is reused across calls; a global flag never leaks lastIndex between calls.
  assert.equal(safeRegexTest('a', 'a', 'g'), true)
  assert.equal(safeRegexTest('a', 'a', 'g'), true)
  assert.equal(safeRegexTest('([a-', 'x'), 'invalid')
})

test('a catastrophic pattern times out instead of stalling, once logged, and later tests stay fast', () => {
  const warn = console.warn
  const logged: string[] = []
  console.warn = (m: string) => { logged.push(String(m)) }
  try {
    let t = performance.now(), c = cpu()
    assert.equal(safeRegexTest(CATASTROPHIC, EVIL), 'timeout')
    assert.ok(cpu() - c < TIME_LIMIT_MS * 2 + 20, `used ${cpu() - c} ms of CPU`)
    assert.ok(performance.now() - t < STARVED_MS + 500, `took ${performance.now() - t} ms`)
    t = performance.now(); c = cpu()
    assert.equal(safeRegexTest(CATASTROPHIC, EVIL), 'timeout')
    assert.ok(cpu() - c < TIME_LIMIT_SLOW_MS * 2 + 10, `a known slow pattern gets the shorter limit, used ${cpu() - c} ms of CPU`)
    assert.ok(performance.now() - t < TIME_LIMIT_SLOW_MS * STARVED_WALL_FACTOR + 500, `took ${performance.now() - t} ms`)
    assert.equal(logged.filter((m) => m.includes('regex_timeout')).length, 1, 'logged once per pattern')
    // The same pattern still answers short values.
    assert.equal(safeRegexTest(CATASTROPHIC, 'aaa'), true)
    assert.equal(safeRegexTest(CATASTROPHIC, 'aab'), false)
  } finally { console.warn = warn }
})

test('many crafted values in one go: the pattern stops running after a few timeouts, and the next turn starts fresh', async () => {
  await new Promise((r) => setImmediate(r)) // a fresh turn of the event loop
  const pattern = '^(b+)+$', evil = `${'b'.repeat(40)}!`
  const warn = console.warn
  console.warn = () => {}
  try {
    const t = performance.now(), c = cpu()
    for (let i = 0; i < 2000; i++) assert.equal(safeRegexTest(pattern, evil), 'timeout')
    const ms = performance.now() - t, used = cpu() - c
    // Without the limit: 2000 × TIME_LIMIT_SLOW_MS = 10 s of a blocked event loop.
    assert.ok(used < (TIME_LIMIT_MS + MAX_TIMEOUTS_PER_TURN * TIME_LIMIT_SLOW_MS) * 2 + 100, `2000 crafted values used ${Math.round(used)} ms of CPU`)
    assert.ok(ms < (TIME_LIMIT_MS + MAX_TIMEOUTS_PER_TURN * TIME_LIMIT_SLOW_MS) * STARVED_WALL_FACTOR + 500, `2000 crafted values took ${Math.round(ms)} ms`)
    // In the same turn the pattern is not run at all (the write is refused anyway); other patterns are not affected.
    assert.equal(safeRegexTest(pattern, 'bbb'), 'timeout')
    assert.equal(safeRegexTest('^b+$', 'bbb'), true)
    await new Promise((r) => setImmediate(r))
    assert.equal(safeRegexTest(pattern, 'bbb'), true, 'the next turn (the next request) runs it again')
    assert.equal(safeRegexTest(pattern, evil), 'timeout')
  } finally { console.warn = warn }
})

// ------------------------------------------------------------------------------------------------ 0.60 review: load
test('the static check: only patterns with a small polynomial worst case run natively', () => {
  // Native: character matchers with quantifiers, alternation, groups without a quantifier.
  for (const p of ['colou?r', '^[a-z0-9-]+$', '^[^@\\s]+@[^@\\s]+$', '\\d{3}', '^$', '^\\p{Lu}', '(?<year>\\d{4})-(?<m>\\d{2})', '^(?:cat|dog)s?$', 'a{2,5}b', '[\\]a]+', '\\u{1F600}+', 'x{']) {
    const flags = p.includes('\\p') || p.includes('\\u{') ? 'u' : ''
    new RegExp(p, flags)
    assert.ok(analysePattern(p, flags), `/${p}/ is safe`)
  }
  // Sandbox: anything that can backtrack exponentially, and anything the small parser does not know.
  for (const p of [CATASTROPHIC, '(a|a)*$', '(a|aa)+$', '(\\w+)\\s\\1', '(?<w>a)\\k<w>', '(?=a)a', '(?!a)b', '(?<=a)b', '(?<!a)b', '(?:ab)?c', '(ab){2}', '(?i:a)', 'a*a*a*a*b', '(a*)(a*)(a*)(a*)b', '\\b+a', 'a{1,9999999}', 'a{,3}']) {
    assert.equal(analysePattern(p), null, `/${p}/ takes the sandbox`)
  }
  assert.equal(analysePattern('[a-z&&[^aeiou]]+', 'v'), null, 'the v flag takes the sandbox')
  // The bound: choices multiply along a sequence, add over branches, times the start positions unless anchored.
  assert.deepEqual(analysePattern('^a+b?$'), { paths: [0, 2], size: 5, anchored: true })
  assert.deepEqual(analysePattern('a+|b'), { paths: [1, 1], size: 3, anchored: false })
  assert.equal(analysePattern('^a|b')!.anchored, false)
  assert.equal(analysePattern('^a', 'm')!.anchored, false)
  assert.equal(worstCaseSteps(analysePattern('^a+b?$')!, 9), 2 * 10 * 5)
  assert.equal(worstCaseSteps(analysePattern('a+')!, 9), 10 * 10 * 2)
  // The estimate is an upper bound of what V8 really does: the worst value within the budget finishes far below the
  // sandbox limit (measured: under a millisecond at the budget; CPU time, so the machine's load does not matter).
  for (const [p, value] of [['a*a*a*b', (n: number) => 'a'.repeat(n)], ['^.*,.*,.*$', (n: number) => `${','.repeat(n)}\n`], ['a+$', (n: number) => `${'a'.repeat(n)}!`]] as const) {
    const shape = analysePattern(p)!
    let n = 1
    while (worstCaseSteps(shape, n + 1) <= NATIVE_STEPS) n++
    const c = cpu()
    assert.equal(safeRegexTest(p, value(n)), false)
    assert.ok(cpu() - c < TIME_LIMIT_MS, `/${p}/ on ${n} characters used ${cpu() - c} ms of CPU`)
  }
})

test('a long value or many values for a native pattern: beyond the budget the sandbox takes over', async () => {
  await new Promise((r) => setImmediate(r))
  // One value beyond the budget of a single test: the same answer, through the sandbox.
  const long = `${'a'.repeat(3000)}!`
  assert.ok(worstCaseSteps(analysePattern('a+$')!, long.length) > NATIVE_STEPS)
  assert.equal(safeRegexTest('a+$', long), false)
  assert.equal(safeRegexTest('a+$', long.slice(0, -1)), true)
  // Thousands of worst-case values in one turn: the native share is capped, the rest runs with the time limit.
  const shape = analysePattern('c*c*c*d')!
  let n = 1
  while (worstCaseSteps(shape, n + 1) <= NATIVE_STEPS) n++
  const value = 'c'.repeat(n)
  const tests = Math.ceil(NATIVE_STEPS_PER_TURN / worstCaseSteps(shape, n)) + 50
  const c = cpu()
  for (let i = 0; i < tests; i++) assert.equal(safeRegexTest('c*c*c*d', value), false)
  assert.ok(cpu() - c < 1000, `${tests} worst-case values used ${Math.round(cpu() - c)} ms of CPU`)
})

test('under load (busy threads on every core) ordinary patterns never time out, catastrophic ones still stop', async () => {
  await new Promise((r) => setImmediate(r))
  // Three busy loops per core: this thread waits for a CPU for longer than the limit again and again, which is what
  // made /colou?r/ time out on a 9-character value when the limit was wall-clock time.
  const workers = Array.from({ length: availableParallelism() * 3 }, () => new Worker('for (;;) {}', { eval: true }))
  await Promise.all(workers.map((w) => new Promise((r) => w.once('online', r))))
  const warn = console.warn
  console.warn = () => {}
  try {
    // Native patterns and patterns that need the sandbox (a quantified group, a backreference, a lookahead).
    const ordinary: [string, string, boolean][] = [
      ['colou?r', 'The color', true], ['^[a-z0-9-]+$', 'hello-world', true], ['^[^@\\s]+@[^@\\s]+$', 'me@example.com', true],
      ['^(?:[a-z0-9]+-)*[a-z0-9]+$', 'a-slug-with-several-parts', true], ['^(?:[a-z0-9]+-)*[a-z0-9]+$', 'Not a slug', false],
      ['(\\w+)\\s\\1', 'hello hello', true], ['^(?=.*\\d)(?=.*[a-z]).{8,}$', 'passw0rdpassw0rd', true], ['^(\\+\\d{1,3})?[\\d ]{6,14}$', '+421 900 123 456', true],
    ]
    const until = performance.now() + LOAD_MS
    let tests = 0, starved = 0
    while (performance.now() < until) {
      for (const [p, v, expected] of ordinary) {
        const t = performance.now()
        const r = safeRegexTest(p, v)
        // A test that got no CPU for STARVED_WALL_FACTOR × the limit answers `timeout` by design (the cap that keeps a
        // starved catastrophic pattern from retrying forever). That depends on how loaded the machine is besides this
        // test, so it is allowed; a timeout before the cap is the 0.60 bug (a wall-clock limit) and fails.
        if (r === 'timeout' && performance.now() - t >= STARVED_MS) { starved++; continue }
        assert.equal(r, expected, `/${p}/ on ${JSON.stringify(v)} after ${tests} tests under load`)
      }
      tests += ordinary.length
      if (tests % 800 === 0) await new Promise((r) => setImmediate(r))
    }
    assert.ok(tests > 100)
    assert.ok(starved < tests / 2, `${starved} of ${tests} tests starved`)
    // A catastrophic pattern still stops: within the CPU limit, and within the starved wall-clock cap.
    await new Promise((r) => setImmediate(r))
    const pattern = '^(c+)+$', evil = `${'c'.repeat(40)}!`
    let t = performance.now(), c = cpu()
    assert.equal(safeRegexTest(pattern, evil), 'timeout')
    assert.ok(cpu() - c < TIME_LIMIT_MS * 2 + 20, `used ${cpu() - c} ms of CPU`)
    assert.ok(performance.now() - t < STARVED_MS + 1000, `took ${performance.now() - t} ms`)
    t = performance.now(); c = cpu()
    for (let i = 0; i < 2000; i++) assert.equal(safeRegexTest(pattern, evil), 'timeout')
    assert.ok(cpu() - c < MAX_TIMEOUTS_PER_TURN * TIME_LIMIT_SLOW_MS * 2 + 100, `2000 crafted values used ${cpu() - c} ms of CPU`)
    assert.ok(performance.now() - t < MAX_TIMEOUTS_PER_TURN * TIME_LIMIT_SLOW_MS * STARVED_WALL_FACTOR + 1000, `2000 crafted values took ${performance.now() - t} ms`)
    assert.equal(safeRegexTest('^c+$', 'ccc'), true)
  } finally {
    console.warn = warn
    await Promise.all(workers.map((w) => w.terminate()))
  }
})

test('automation input schemas: a pattern timeout is an issue, not a hang', () => {
  const issues = checkJsonSchema({ type: 'string', pattern: '^(x+)+$' }, `${'x'.repeat(40)}!`)
  assert.match(issues[0]?.message ?? '', /regex_timeout/)
  assert.deepEqual(checkJsonSchema({ type: 'string', pattern: '^\\d+$' }, '123'), [])
  assert.match(checkJsonSchema({ type: 'string', pattern: '^\\d+$' }, 'x')[0].message, /must match/)
})

// ------------------------------------------------------------------------------------------------ through the server
const dir = mkdtempSync(join(tmpdir(), 'separe-safe-regex-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-regex'
const http = createHttpApp(app)
test.after(() => rmSync(dir, { recursive: true, force: true }))
let cookie = '', csrf = '', pid = ''
async function call(method: string, path: string, body?: unknown, anon = false) {
  const headers: Record<string, string> = anon ? {} : { cookie, 'x-csrf-token': csrf }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}

test('setup: a schema with a catastrophic regex rule and condition', async () => {
  const s = await call('POST', '/v1/auth/setup', { setupToken: 'setup-regex', email: 'owner@regex.test', password: 'password1234', projectName: 'Regex' })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const r = await call('POST', `/v1/projects/${pid}/schema/deploy`, { schema: { types: [
    { name: 'item', type: 'document', fields: [
      { name: 'code', type: 'string', validation: { regex: CATASTROPHIC } },
      { name: 'slugish', type: 'string', validation: { regex: '^[a-z-]+$' } },
      { name: 'kind', type: 'string' },
      { name: 'extra', type: 'string', validation: { required: { field: 'kind', op: 'matches', value: CATASTROPHIC } } },
    ] },
    { name: 'signup', type: 'document', visibility: 'private', fields: [
      { name: 'email', type: 'email' },
      { name: 'code', type: 'string', validation: { regex: CATASTROPHIC } },
    ], form: { enabled: true } },
  ] } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
})

test('a document write with a catastrophic value is refused with regex_timeout, quickly', async () => {
  const create = (id: string, attributes: Record<string, unknown>) => call('POST', `/p/${pid}/v1/data/actions/production`, { actions: [
    { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'item', ...attributes } },
    { actionType: 'sanity.action.document.publish', publishedId: id },
  ] })
  const t = performance.now()
  const bad = await create('i1', { code: EVIL })
  assert.ok(performance.now() - t < 5000, `took ${performance.now() - t} ms`)
  assert.ok(bad.status >= 400 && bad.status < 500, JSON.stringify(bad.json))
  const all = JSON.stringify(bad.json)
  assert.match(all, /regex_timeout/)
  assert.match(all, /Simplify the pattern/)
  // In a condition too.
  const cond = await create('i2', { kind: EVIL })
  assert.match(JSON.stringify(cond.json), /regex_timeout/)
  // Normal values behave as before: a match passes, a mismatch is the usual `regex` issue.
  assert.equal((await create('i3', { code: 'aaa', slugish: 'ok-value' })).status, 200)
  const miss = await create('i4', { slugish: 'Not OK' })
  assert.ok(miss.status >= 400)
  assert.match(JSON.stringify(miss.json), /Must match \/\^\[a-z-\]\+\$\//)
  assert.ok(!JSON.stringify(miss.json).includes('regex_timeout'))
})

test('a public form submission with a catastrophic value is refused with regex_timeout, quickly', async () => {
  const t = performance.now()
  const r = await call('POST', `/p/${pid}/v1/forms/production/signup`, { email: 'a@b.co', code: EVIL }, true)
  assert.ok(performance.now() - t < 5000, `took ${performance.now() - t} ms`)
  assert.ok(r.status >= 400 && r.status < 500, JSON.stringify(r.json))
  assert.match(JSON.stringify(r.json), /regex_timeout/)
  const ok = await call('POST', `/p/${pid}/v1/forms/production/signup`, { email: 'a@b.co', code: 'aaaa' }, true)
  assert.equal(ok.status, 201, JSON.stringify(ok.json))
})
