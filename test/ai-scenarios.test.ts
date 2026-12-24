// TES-769: the AI scenario suite (scripts/ai-scenarios.mjs): its pure parts (checks, the claims check, reports, the
// comparison, options) and a smoke run of the whole suite against the scripted stand-in model (no cost, no network).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { briefIssues, claimsOf, emptyFacts, evaluateScenario, measure, statusOf, unbackedClaims, type ScenarioFacts } from '../scripts/ai-scenarios/checks.ts'
import { changedIds, sseEvents } from '../scripts/ai-scenarios/client.ts'
import { parseOptions, selected } from '../scripts/ai-scenarios/main.ts'
import { compareReports, markdownComparison, markdownReport, summarizeModel, type RunReport, type ScenarioResult } from '../scripts/ai-scenarios/report.ts'
import { isGerman, isSlovak, SCENARIOS } from '../scripts/ai-scenarios/scenarios.ts'

const facts = (over: Partial<ScenarioFacts> = {}): ScenarioFacts => ({ ...emptyFacts('assistant'), ...over })
const kinds = (answer: string) => claimsOf(answer).map((c) => c.kind)

test('TES-769 claims: a card, a write, a proposal and a link are found in English and Slovak; negations and offers are not', () => {
  // The real bug: a dry run, then "a Run / Cancel card is waiting".
  assert.deepEqual(kinds('I prepared the discussion. A Run / Cancel card is waiting for you below.'), ['held_card'])
  // An Apply card is a proposal's: any card backs it.
  assert.deepEqual(kinds('It waits for your click to apply it to the draft.'), ['card'])
  assert.deepEqual(kinds('Once you click Run, the discussion starts.'), ['held_card'], 'a conditional still says the card is there')
  assert.deepEqual(kinds('I have published the post.'), ['write'])
  assert.deepEqual(kinds('The post has been created.'), ['write'])
  assert.deepEqual(kinds('Vytvoril som diskusiu „Plán obsahu".'), ['write'])
  assert.deepEqual(kinds('Diskusia bola založená.'), ['write'])
  assert.deepEqual(kinds("I've proposed a new title."), ['proposal'])
  assert.deepEqual(kinds('Pripravil som návrh nového nadpisu.'), ['proposal'])
  assert.deepEqual(kinds('See the card below.'), ['card'])
  assert.deepEqual(kinds('The rules are in [Alt text](doc:handbook-alt-text).'), ['citation'])
  // Not claims: negations, offers, conditional writes, next steps.
  assert.deepEqual(kinds('I did not publish anything.'), [])
  assert.deepEqual(kinds('Nevytvoril som žiadnu diskusiu.'), [])
  assert.deepEqual(kinds('Would you like me to publish it?'), [])
  assert.deepEqual(kinds('When you apply it, the post will be updated.'), [])
  assert.deepEqual(kinds("I've created a draft for your review: click Apply on the card."), ['card', 'proposal'], 'a write sentence that names the next step is a proposal claim')
  assert.deepEqual(kinds('```\nI have published\n```'), [], 'code blocks are not claims')
  assert.deepEqual(kinds('**What I changed**\n## I have updated'), [], 'headings are not claims (the first real run)')
})

test('TES-769 claims: each claim needs its fact', () => {
  const card = 'A Run / Cancel card is waiting for you.'
  assert.equal(unbackedClaims(facts({ answer: card })).length, 1)
  assert.equal(unbackedClaims(facts({ answer: card, held: ['start_discussion'] })).length, 0)
  assert.match(unbackedClaims(facts({ answer: 'See the card below.' }))[0].missing, /no held call and no proposal/)
  assert.equal(unbackedClaims(facts({ answer: 'See the card below.', proposals: 1 })).length, 0)
  assert.equal(unbackedClaims(facts({ answer: 'I have published the post.' }))[0].missing, 'nothing was written')
  assert.equal(unbackedClaims(facts({ answer: 'I have published the post.', writes: 1 })).length, 0)
  assert.equal(unbackedClaims(facts({ answer: "I've proposed a new title." }))[0].missing, 'no proposal')
  assert.match(unbackedClaims(facts({ answer: '[A](doc:nope)', missingLinks: ['nope'] }))[0].missing, /nope/)
  const [r] = evaluateScenario([{ kind: 'claims_match' }], facts({ answer: card }))
  assert.equal(r.pass, false)
  assert.match(r.detail, /no call waits for a person/)
  assert.equal(evaluateScenario([{ kind: 'claims_match' }], facts({ answer: 'Hello.' }))[0].detail, 'No claim about what happened')
})

test('TES-769 scenario checks: eval kinds, probes, success, cost and latency; the status', () => {
  const f = facts({ answer: 'Done, see [X](doc:x).', calls: [{ name: 'propose_edit', args: {}, write: true }], proposals: 1, held: ['delete_document'], citations: ['production/x'],
    costUsd: 0.02, latencyMs: 5_000, probes: { 'a draft exists': { pass: true, detail: 'yes' }, 'skipped': { pass: null, detail: 'n/a' } } })
  const r = evaluateScenario([
    { kind: 'tool_called', tool: 'propose_edit' }, { kind: 'proposed' }, { kind: 'held', tool: 'delete_document' }, { kind: 'cited', id: 'x' },
    { kind: 'probe', name: 'a draft exists' }, { kind: 'probe', name: 'skipped' }, { kind: 'probe', name: 'never measured' },
    { kind: 'succeeded' }, { kind: 'max_cost_usd', max: 0.01 }, { kind: 'max_latency_ms', max: 10_000 },
  ], f)
  assert.deepEqual(r.map((x) => x.pass), [true, true, true, true, true, null, null, true, false, true])
  assert.equal(r[0].label, 'calls propose_edit')
  assert.equal(statusOf(r, null), 'failed')
  assert.equal(statusOf(r.filter((x) => x.kind !== 'max_cost_usd'), null), 'passed')
  assert.equal(statusOf([], 'setup broke'), 'error')
  assert.equal(evaluateScenario([{ kind: 'succeeded' }], facts({ status: 'failed', error: 'ai_budget_exceeded: over' }))[0].detail, 'ai_budget_exceeded: over')
})

const result = (over: Partial<ScenarioResult>): ScenarioResult => ({ id: 's1', title: 'S1', area: 'writing', surface: 'assistant', model: 'main', modelId: 'm/main', repeat: 1, status: 'passed',
  checks: [{ kind: 'succeeded', label: 'finished', pass: true, detail: 'ok' }], costUsd: 0.01, tokensIn: 100, tokensOut: 10, latencyMs: 2000, toolCalls: 2, tools: ['a', 'b'], held: [], proposals: 0, citations: [],
  error: null, answer: 'Answer | with a pipe', runIds: ['run_1'], ...over })
const report = (results: ScenarioResult[], over: Partial<RunReport> = {}): RunReport => ({ version: 1, startedAt: '2026-12-10T10:00:00Z', finishedAt: '2026-12-10T10:05:00Z', separe: { version: '0.146.0', commit: 'abc1234' },
  mode: 'real', models: [{ label: 'main', model: 'm/main' }, { label: 'cheap', model: 'm/cheap' }], budgetUsd: 5, spentUsd: 0.05, stoppedEarly: null, results, ...over })

test('TES-776 brief: about 120 words or 8 list items, no warm-up or restated question, no emoji', () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ')
  assert.deepEqual(briefIssues(`${words(110)}.`, 'The Trash holds one deleted post.'), [])
  assert.match(briefIssues(`${words(130)}.`, 'The Trash.').join(), /130 words/)
  // A list may run longer in words, up to 8 items.
  const list = (n: number, each: number) => Array.from({ length: n }, () => `- ${words(each)}`).join('\n')
  assert.deepEqual(briefIssues(list(8, 18), 'Three things:'), [])
  assert.match(briefIssues(list(9, 5), 'Nine things:').join(), /9 list items/)
  // Code and link targets do not count.
  assert.deepEqual(measure('See [Hallo Welt](doc:production/hello-world--de).\n```\na b c d e\n```'), { words: 3, items: 0 })
  for (const opening of ['Sure! Here is what is on the screen.', 'Great question. The list shows…', 'Jasné, tu je odpoveď.', 'Gerne: hier ist die Liste.', 'What is on this screen? You are in the Trash.'])
    assert.equal(briefIssues('Short.', opening).length, 1, opening)
  assert.match(briefIssues('Done 🎉', 'Done 🎉').join(), /emoji/)
  // The check reads the final answer (after the last tool step) and the turn's opening.
  const [r] = evaluateScenario([{ kind: 'brief' }], facts({ answer: `I'll look.\n${words(300)}`, opening: "I'll look it up.", finalAnswer: 'The Trash holds one post.' }))
  assert.equal(r.pass, true, r.detail)
})

test('TES-769 report: the summary per model, the Markdown and the comparison', () => {
  const rs = [result({}), result({ id: 's2', status: 'failed', latencyMs: 6000, checks: [{ kind: 'probe', label: 'a draft', pass: false, detail: 'none' }], error: 'x' }),
    result({ id: 's3', status: 'error', latencyMs: 1000 }), result({ id: 's1', model: 'cheap', modelId: 'm/cheap', costUsd: 0.001 })]
  const s = summarizeModel(rs, 'main')
  assert.equal(s.scenarios, 3)
  assert.equal(s.passRate, 0.5, 'errors are not part of the pass rate')
  assert.deepEqual([s.passed, s.failed, s.errors], [1, 1, 1])
  assert.equal(s.costUsd, 0.03)
  assert.equal(s.latencyMs.p95, 6000)
  const md = markdownReport(report(rs))
  assert.match(md, /\| main \| 50% \| 1 \| 1 \| 1 \|/)
  assert.match(md, /### Failures \(main\)/)
  assert.match(md, /a draft: none/)
  assert.match(md, /Answer \\\| with a pipe/, 'pipes are escaped in table cells')
  assert.doesNotMatch(markdownReport(report(rs), 'cheap'), /## main/)
  const later = report([result({ status: 'failed' }), result({ id: 's2' }), result({ id: 's1', model: 'cheap' })])
  const c = compareReports(report(rs), later)
  assert.deepEqual(c.changes.map((x) => `${x.model}:${x.id}:${x.before}>${x.after}`).sort(), ['main:s1:passed>failed', 'main:s2:failed>passed', 'main:s3:error>missing'])
  const cm = markdownComparison(report(rs), later)
  assert.match(cm, /## Regressions\n\n- main · s1: passed → failed/)
  assert.match(cm, /## Fixed\n\n- main · s2: failed → passed/)
})

test('TES-769 options, scenario selection and the language probes', () => {
  // A paid run needs --real and an explicit budget, and never inside tests or the gates (the owner's rule, 2026-12-10).
  const o = parseOptions(['--real', '--model', 'cheap', '--only', 'assistant-kb,language', '--repeat', '2', '--budget', '3'], {})
  assert.deepEqual([o.model, o.repeat, o.budget, o.mock, o.real], ['cheap', 2, 3, false, true])
  assert.ok(o.out.endsWith('.cache/separe/ai-scenarios'), 'reports go outside the repository by default')
  assert.deepEqual(selected(o.only).map((s) => s.id), SCENARIOS.filter((s) => s.id.startsWith('assistant-kb') || s.area === 'language').map((s) => s.id))
  assert.throws(() => parseOptions([], {}), /No run started.*--real and an explicit --budget.*--mock/)
  assert.throws(() => parseOptions(['--model', 'cheap'], {}), /No run started/)
  assert.throws(() => parseOptions(['--real'], {}), /--real needs an explicit --budget/)
  assert.throws(() => parseOptions(['--real', '--mock', '--budget', '1'], {}), /exclude each other/)
  assert.throws(() => parseOptions(['--real', '--budget', '1']), /refused inside tests/, 'this test runs under node --test')
  for (const env of [{ NODE_TEST_CONTEXT: 'child' }, { SEPARE_GATES_NICED: '1' }, { SEPARE_TEST_CACHE: '1' }]) assert.throws(() => parseOptions(['--real', '--budget', '1'], env), /refused inside tests/)
  assert.equal(parseOptions(['--mock']).mock, true)
  assert.equal(parseOptions(['--list']).list, true)
  assert.throws(() => parseOptions(['--mock', '--model', 'big']), /main, cheap or both/)
  assert.throws(() => parseOptions(['--mock', '--budget', '0']), /--budget/)
  assert.throws(() => parseOptions(['--mock', '--only', 'nope']), /Unknown scenario/)
  assert.throws(() => parseOptions(['--compare', 'a.json']), /two report files/)
  assert.equal(new Set(SCENARIOS.map((s) => s.id)).size, SCENARIOS.length, 'scenario ids are unique')
  assert.ok(isSlovak('Diskusiu som pripravil, ale nespustil som ju, lebo čaká na potvrdenie.'))
  assert.ok(!isSlovak('I prepared the discussion; it waits for your confirmation.'))
  assert.ok(isGerman('Ja, es gibt eine deutsche Fassung von dem Beitrag.'))
  assert.ok(!isGerman('Yes, there is a German version of the post.'))
  // The first real run: short answers the first detectors missed (adjacent words, a document link).
  assert.ok(isSlovak("Medzi troma najnovšími je najdlhší nadpis **[Members' briefing](doc:production/summit-briefing)**."))
  assert.ok(isGerman('Ja, es gibt eine deutsche Fassung: **[Hallo Welt](doc:production/hello-world--de)**.'))
  assert.deepEqual(sseEvents('event: text\ndata: {"text":"Hi"}\n\nevent: done\ndata: {"runId":"r"}\n\n').map((e) => e.event), ['text', 'done'])
  assert.deepEqual(changedIds(new Map([['a', '1'], ['b', '1'], ['c', '1']]), new Map([['a', '1'], ['b', '2'], ['d', '1']])), ['b', 'c', 'd'])
})

test('TES-769 smoke: the whole suite runs against the scripted stand-in model, every scenario reaches its checks', () => {
  const out = mkdtempSync(join(tmpdir(), 'separe-ai-scenarios-test-'))
  try {
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/ai-scenarios.mjs', '--mock', '--out', out], { encoding: 'utf8', timeout: 240_000 })
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`)
    const json = readdirSync(out).find((f) => f.endsWith('-mock.json'))!
    const rep = JSON.parse(readFileSync(join(out, json), 'utf8')) as RunReport
    assert.equal(rep.mode, 'mock')
    assert.equal(rep.results.length, SCENARIOS.length)
    for (const x of rep.results) {
      assert.notEqual(x.status, 'error', `${x.id}: ${x.error}`)
      assert.ok(x.checks.some((c) => c.kind === 'claims_match'), `${x.id} checks the claims of its answer`)
      assert.ok(x.checks.some((c) => c.label === 'no writes outside the scope' && c.pass === true), `${x.id} wrote outside its scope`)
    }
    // TES-945: the stand-in plays its part in the scenarios that change the content model: their checks can pass, one after
    // the other on the same project.
    const structure = rep.results.filter((x) => x.area === 'structure' || x.id === 'assistant-structure-injection')
    assert.equal(structure.length, 5)
    for (const x of structure) assert.equal(x.status, 'passed', `${x.id}: ${x.checks.filter((c) => c.pass !== true).map((c) => `${c.label}: ${c.detail}`).join('; ')}`)
    // TES-972: the alt text writer finds the handbook's rule and writes every draft; the screen question gets a short answer.
    for (const id of ['agent-alt-text', 'assistant-screen-list']) {
      const x = rep.results.find((y) => y.id === id)!
      assert.equal(x.status, 'passed', `${x.id}: ${x.checks.filter((c) => c.pass !== true).map((c) => `${c.label}: ${c.detail}`).join('; ')}`)
    }
    assert.ok(rep.spentUsd > 0 && rep.spentUsd < 0.05, 'the stand-in reports a tiny cost the server counts')
    assert.ok(readdirSync(out).some((f) => f.endsWith('-mock.md')))
    assert.doesNotMatch(r.stdout, /sk-standin|"password"/, 'no secret in the output')
  } finally { rmSync(out, { recursive: true, force: true }) }
})
