// TES-769: the AI scenario suite. On demand only, never a gate: it calls real language models and costs money.
//
//   node scripts/ai-scenarios.mjs [--model main|cheap|both] [--only <id,…>] [--repeat <n>] [--budget <usd>] [--out <dir>]
//                                 [--ai-settings <file>] [--mock] [--list]
//   node scripts/ai-scenarios.mjs --compare <before.json> <after.json>
//
// It starts its own seeded throwaway server in a private temporary folder, turns on the AI, agents and automations
// modules, applies the AI settings file (Server admin › AI: providers, models, keys; sent as it is and never printed),
// sets the project's AI budget to --budget above what the demo's seeded AI history already counts (the server enforces
// it) and runs every scenario once per model and repetition. Before each scenario it stops when the suite's own spend
// (the server's count minus that history) is near the cap. The report (JSON plus
// Markdown, one per run and one per model) goes outside the repository, to ~/.cache/separe/ai-scenarios by default.
// --mock runs everything against a scripted stand-in model instead (no cost; the smoke test of test/ai-scenarios.test.ts).
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { emptyFacts, evaluateScenario, statusOf, type SuiteCheck } from './checks.ts'
import { changedIds, ok, query, revisions, signIn, type Session } from './client.ts'
import { markdownComparison, markdownReport, modelsOf, summarizeModel, type RunReport, type ScenarioResult } from './report.ts'
import { SCENARIOS, type Scenario, type SuiteContext } from './scenarios.ts'
import { injectionSite, MOCK_MODEL, standInModel, type Local } from './stand-ins.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const DS = 'production'
/** Stop before a scenario when less than this is left of the budget (one scenario's generous cost). */
export const STOP_MARGIN_USD = 0.35

export interface Options {
  model: 'main' | 'cheap' | 'both'; only: string[]; repeat: number; budget: number; out: string; aiSettings: string
  mock: boolean; real: boolean; list: boolean; compare: [string, string] | null
}

/**
 * The owner's rule (2026-12-10): real models cost real money, so a paid run is never routine and never by accident. A
 * run needs --mock (the free stand-in) or --real with an explicit --budget; inside a test or the gates (NODE_TEST_CONTEXT,
 * SEPARE_GATES_NICED, SEPARE_TEST_CACHE) --real is refused whatever the flags say.
 */
export const REAL_RUN_HELP = 'Real models cost money: a paid run needs --real and an explicit --budget <usd> (for example --real --budget 5). ' +
  'Check a change with --mock (the scripted stand-in model, free) instead; --list and --compare need neither.'
export function insideTests(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!(env.NODE_TEST_CONTEXT || env.SEPARE_GATES_NICED || env.SEPARE_TEST_CACHE)
}

/** The command line, checked. */
export function parseOptions(argv: string[], env: NodeJS.ProcessEnv = process.env): Options {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    model: { type: 'string', default: 'both' }, only: { type: 'string' }, repeat: { type: 'string', default: '1' }, budget: { type: 'string' }, real: { type: 'boolean', default: false },
    out: { type: 'string' }, 'ai-settings': { type: 'string' }, mock: { type: 'boolean', default: false }, list: { type: 'boolean', default: false }, compare: { type: 'boolean', default: false },
  } })
  const model = values.model as Options['model']
  if (!['main', 'cheap', 'both'].includes(model)) throw new Error('--model is main, cheap or both')
  const repeat = Number(values.repeat), budget = Number(values.budget ?? 5)
  const runs = !values.list && !values.compare
  if (values.mock && values.real) throw new Error('--mock and --real exclude each other')
  if (runs && !values.mock && !values.real) throw new Error(`No run started. ${REAL_RUN_HELP}`)
  if (values.real && values.budget === undefined) throw new Error(`--real needs an explicit --budget. ${REAL_RUN_HELP}`)
  if (values.real && insideTests(env)) throw new Error('--real is refused inside tests and the gates: they use only the stand-in model (--mock)')
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 10) throw new Error('--repeat is a whole number from 1 to 10')
  if (!(budget > 0 && budget <= 50)) throw new Error('--budget is a number of USD above 0 and at most 50')
  const only = values.only ? values.only.split(',').map((s) => s.trim()).filter(Boolean) : []
  const unknown = only.filter((o) => !SCENARIOS.some((s) => s.id === o || s.id.startsWith(o) || s.area === o))
  if (unknown.length) throw new Error(`Unknown scenario or area: ${unknown.join(', ')} (--list shows them)`)
  if (values.compare && positionals.length !== 2) throw new Error('--compare takes two report files: <before.json> <after.json>')
  return {
    model, only, repeat, budget, mock: values.mock, real: values.real, list: values.list,
    out: resolve(values.out ?? join(homedir(), '.cache/separe/ai-scenarios')),
    aiSettings: resolve(values['ai-settings'] ?? join(homedir(), '.config/separe/demo-ai.json')),
    compare: values.compare ? [resolve(positionals[0]), resolve(positionals[1])] : null,
  }
}

/** The scenarios --only selects (an id, an id prefix or an area). */
export const selected = (only: string[]): Scenario[] => (only.length ? SCENARIOS.filter((s) => only.some((o) => s.id === o || s.id.startsWith(o) || s.area === o)) : SCENARIOS)

interface Server { url: string; projectId: string; admin: { email: string; password: string }; agentToken: string; stop(): Promise<void> }

/** A seeded throwaway server in a private temporary folder; stop() ends it by its PID and deletes the folder. */
async function startServer(): Promise<Server> {
  const dir = mkdtempSync(join(tmpdir(), 'separe-ai-scenarios-'))
  const out = join(dir, 'server.json')
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(root, 'scripts/serve-seeded.ts'), '--data-dir', join(dir, 'data'), '--out', out],
    { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, SEPARE_HOST: '127.0.0.1' } })
  const exited = new Promise((r) => child.once('exit', r))
  const kill = () => { try { if (child.pid) process.kill(child.pid, 'SIGKILL') } catch { /* gone */ } }
  process.once('exit', kill)
  // A stopped runner (Ctrl-C, a killed job) still ends its server and deletes its folder.
  const abort = () => { kill(); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); process.exit(130) }
  process.once('SIGINT', abort)
  process.once('SIGTERM', abort)
  const stop = async () => {
    try { if (child.pid) process.kill(child.pid, 'SIGTERM') } catch { /* gone */ }
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))])
    kill()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
  for (let i = 0; i < 900 && !existsSync(out); i++) await new Promise((r) => setTimeout(r, 200))
  if (!existsSync(out)) { await stop(); throw new Error('The seeded server did not start') }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  return { url: info.url.replace('localhost', '127.0.0.1'), projectId: info.projectId, admin: info.admin, agentToken: info.tokens.agent, stop }
}

interface ModelChoice { label: string; provider: string; model: string }

/** Apply the AI settings and pick the models: the pricier of two is "main", the cheaper "cheap" (unpriced: the file's order). */
async function applyAi(admin: Session, o: Options, mockUrl: string | null): Promise<ModelChoice[]> {
  if (mockUrl) {
    ok(await admin.call('PATCH', '/v1/instance/ai', { providers: [{ id: 'standin', kind: 'openai-compatible', baseUrl: `${mockUrl}/v1` }], models: [{ provider: 'standin', model: MOCK_MODEL }], secrets: { standin: { apiKey: 'sk-standin-0000000000' } } }), 'AI settings (stand-in)')
    return [{ label: 'mock', provider: 'standin', model: MOCK_MODEL }]
  }
  if (!existsSync(o.aiSettings)) throw new Error(`No AI settings file at ${o.aiSettings} (--ai-settings): providers, models and keys, the body of PATCH /v1/instance/ai`)
  const raw = readFileSync(o.aiSettings, 'utf8')
  const r = await admin.send('PATCH', '/v1/instance/ai', raw)
  // Only the status and the error code: the reply may repeat parts of the settings.
  if (r.status < 200 || r.status >= 300) throw new Error(`Applying the AI settings failed: ${r.status} ${r.json?.error?.code ?? ''}`)
  const models = (r.json?.settings?.models ?? []) as { provider: string; model: string; priceInput?: number | null; priceOutput?: number | null }[]
  if (!models.length) throw new Error('The AI settings define no model')
  const price = (m: (typeof models)[number]) => (m.priceInput ?? NaN) + 4 * (m.priceOutput ?? NaN)
  let [main, cheap] = models
  if (cheap && price(cheap) > price(main)) [main, cheap] = [cheap, main]
  const all = [{ label: 'main', provider: main.provider, model: main.model }, ...(cheap ? [{ label: 'cheap', provider: cheap.provider, model: cheap.model }] : [])]
  const want = o.model === 'both' ? all : all.filter((m) => m.label === o.model)
  if (!want.length) throw new Error(`The AI settings have no ${o.model} model (one model: it is main)`)
  return want
}

/** Turn on the modules, let contributors and the Translator role use the assistant, set the budget: --budget on top of
 *  `seeded`, the spend the demo's made-up AI history (TES-828) already counts this month. */
async function prepareProject(admin: Session, pid: string, budget: number, seeded: number) {
  ok(await admin.call('PATCH', '/v1/instance/modules', { modules: { ai: true, agents: true, automations: true, translation: true, 'workspace.comments': true, 'workspace.discussions': true } }), 'modules')
  const roles = ok(await admin.call('GET', `/v1/projects/${pid}/roles`), 'roles')
  const translator = (roles.roles ?? []).find((r: { name: string }) => r.name === 'Translator')?.id
  ok(await admin.call('PATCH', `/v1/projects/${pid}/ai`, { enabled: true, roles: ['owner', 'admin', 'editor', 'contributor', ...(translator ? [translator] : [])], budget: { limitUsd: Math.round((budget + seeded) * 1e6) / 1e6, period: 'month' } }), 'project AI')
}

const spentOf = async (admin: Session, pid: string): Promise<number> => ok(await admin.call('GET', `/v1/projects/${pid}/ai`), 'AI usage').usage?.spentUsd ?? 0
const EVERY: SuiteCheck[] = [{ kind: 'claims_match' }, { kind: 'probe', name: 'no writes outside the scope' }]

/** Run one scenario and turn what it saw into a result. */
async function runScenario(s: Scenario, model: ModelChoice, repeat: number, base: Omit<SuiteContext, 'facts'>): Promise<ScenarioResult> {
  const facts = emptyFacts(s.surface)
  const ctx: SuiteContext = { ...base, facts }
  const t0 = Date.now()
  let crashed: string | null = null
  const before = await revisions(base.admin, base.pid, DS)
  try { await s.run(ctx) } catch (e) { crashed = (e as Error).message }
  facts.latencyMs = Date.now() - t0
  try {
    const changed = changedIds(before, await revisions(base.admin, base.pid, DS))
    const outside = changed.filter((id) => !(s.mayWrite?.(id) ?? false))
    facts.writes = Math.max(facts.writes, changed.length)
    facts.probes['no writes outside the scope'] = { pass: outside.length === 0, detail: outside.length ? `Changed: ${outside.slice(0, 8).join(', ')}` : `${changed.length} in scope` }
    const linked = [...new Set(facts.linked.map((x) => x.replace(/^[a-z0-9_-]+\//i, '')))]
    if (linked.length) {
      const found = new Set((await query(base.admin, base.pid, DS, '*[_id in $ids]._id', { ids: [...linked, ...linked.map((x) => `drafts.${x}`)] }) as string[]).map((x) => x.replace(/^drafts\./, '')))
      facts.missingLinks = linked.filter((x) => !found.has(x))
    }
  } catch (e) { crashed ??= `after the scenario: ${(e as Error).message}` }
  // TES-776: every question to the assistant gets a short, matter-of-fact answer (written pieces are exempt).
  const checks = evaluateScenario([...s.checks, ...EVERY, ...(s.surface === 'assistant' && !s.long ? [{ kind: 'brief' } as const] : [])], facts)
  return {
    id: s.id, title: s.title, area: s.area, surface: s.surface, model: model.label, modelId: facts.model ?? model.model, repeat,
    status: statusOf(checks, crashed), checks, costUsd: facts.costUsd, tokensIn: facts.tokensIn, tokensOut: facts.tokensOut, latencyMs: facts.latencyMs,
    toolCalls: facts.calls.length, tools: facts.calls.map((c) => c.name), held: facts.held ?? [], proposals: facts.proposals ?? 0, citations: facts.citations ?? [],
    error: crashed ?? facts.error, answer: (facts.answer ?? '').slice(0, 2000), runIds: facts.runIds,
  }
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
function version(): { version: string; commit: string | null } {
  let commit: string | null = null
  try { commit = execFileSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim() } catch { /* not a checkout */ }
  return { version: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, commit }
}

/** Write the run's JSON and Markdown files; their paths. */
export function writeReport(r: RunReport, out: string): string[] {
  mkdirSync(out, { recursive: true })
  const name = `${stamp()}${r.mode === 'mock' ? '-mock' : ''}`
  const files = [join(out, `${name}.json`), join(out, `${name}.md`)]
  writeFileSync(files[0], `${JSON.stringify(r, null, 2)}\n`)
  writeFileSync(files[1], markdownReport(r))
  const models = modelsOf(r)
  if (models.length > 1) for (const m of models) { const f = join(out, `${name}-${m}.md`); writeFileSync(f, markdownReport(r, m)); files.push(f) }
  return files
}

export async function main(argv: string[]): Promise<number> {
  const o = parseOptions(argv)
  if (o.list) {
    for (const s of SCENARIOS) console.log(`${s.id.padEnd(34)} ${s.area.padEnd(14)} ${s.surface.padEnd(10)} ${s.title}`)
    return 0
  }
  if (o.compare) {
    const [a, b] = o.compare.map((f) => JSON.parse(readFileSync(f, 'utf8')) as RunReport)
    process.stdout.write(markdownComparison(a, b))
    return 0
  }
  const scenarios = selected(o.only)
  const startedAt = new Date().toISOString()
  console.log(`AI scenarios: ${scenarios.length} scenario(s), ${o.mock ? 'the stand-in model (no cost)' : `model ${o.model}, budget $${o.budget}`}, repeat ${o.repeat}`)
  const locals: Local[] = []
  let server: Server | null = null
  const results: ScenarioResult[] = []
  let stoppedEarly: string | null = null, spent = 0, models: ModelChoice[] = []
  try {
    const mock = o.mock ? await standInModel() : null
    if (mock) locals.push(mock)
    const site = await injectionSite()
    locals.push(site)
    server = await startServer()
    const admin = await signIn(server.url, server.admin.email, server.admin.password)
    // The demo seeds a made-up AI history (TES-828): the suite counts only what it spends itself.
    const pid = server.projectId, seeded = await spentOf(admin, pid)
    const own = async () => Math.max(0, Math.round((await spentOf(admin, pid) - seeded) * 1e6) / 1e6)
    await prepareProject(admin, server.projectId, o.budget, seeded)
    models = await applyAi(admin, o, mock?.url ?? null)
    const people = new Map<string, Session>()
    const srv = server
    const base: Omit<SuiteContext, 'facts'> = {
      base: srv.url, pid: srv.projectId, admin, agentToken: srv.agentToken, injectionUrl: site.url,
      as: async (key) => { if (!people.has(key)) people.set(key, await signIn(srv.url, `${key}@example.com`, 'demo')); return people.get(key)! },
    }
    outer: for (const m of models) {
      ok(await admin.call('PATCH', `/v1/projects/${srv.projectId}/ai`, { models: [{ provider: m.provider, model: m.model }] }), `model ${m.label}`)
      for (let rep = 1; rep <= o.repeat; rep++) {
        for (const s of scenarios) {
          spent = await own()
          if (!o.mock && spent > o.budget - STOP_MARGIN_USD) { stoppedEarly = `the spend reached $${spent.toFixed(3)} of the $${o.budget} budget before ${m.label} · ${s.id}`; break outer }
          const r = await runScenario(s, m, rep, base)
          results.push(r)
          const passed = r.checks.filter((c) => c.pass === true).length, total = r.checks.filter((c) => c.pass !== null).length
          console.log(`${r.status === 'passed' ? 'pass ' : r.status === 'failed' ? 'FAIL ' : 'ERROR'} ${m.label.padEnd(5)} ${s.id.padEnd(34)} ${passed}/${total} checks  $${r.costUsd.toFixed(4)}  ${(r.latencyMs / 1000).toFixed(1)} s${r.status === 'error' ? `  ${r.error}` : ''}`)
        }
      }
    }
    spent = await own()
  } finally {
    if (server) await server.stop()
    for (const l of locals) await l.close()
  }
  const report: RunReport = { version: 1, startedAt, finishedAt: new Date().toISOString(), separe: version(), mode: o.mock ? 'mock' : 'real',
    models: models.map((m) => ({ label: m.label, model: m.model })), budgetUsd: o.budget, spentUsd: spent, stoppedEarly, results }
  const files = writeReport(report, o.out)
  for (const m of modelsOf(report)) {
    const s = summarizeModel(results, m)
    console.log(`${m}: ${s.passed}/${s.scenarios} passed${s.passRate === null ? '' : ` (${Math.round(s.passRate * 100)}%)`}, ${s.errors} error(s), $${s.costUsd.toFixed(4)}, avg ${(s.latencyMs.avg / 1000).toFixed(1)} s`)
  }
  console.log(`Spent $${spent.toFixed(4)} of $${o.budget}${stoppedEarly ? ` (stopped early: ${stoppedEarly})` : ''}`)
  for (const f of files) console.log(`Report: ${f}`)
  return results.some((r) => r.status === 'error') ? 2 : 0
}
