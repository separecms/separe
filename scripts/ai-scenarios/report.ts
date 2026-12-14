// TES-769: the results of an AI scenario run (scripts/ai-scenarios.mjs): the JSON a run writes, its summary per model,
// the Markdown reports (the whole run, one per model) and the comparison of two runs. Pure: no file or network access.
import type { ScenarioStatus, Surface, SuiteCheckResult } from './checks.ts'

export interface ScenarioResult {
  id: string; title: string; area: string; surface: Surface
  /** The model label (main, cheap, mock) and the model that answered. */
  model: string; modelId: string | null
  /** 1-based repetition. */
  repeat: number
  status: ScenarioStatus
  checks: SuiteCheckResult[]
  costUsd: number; tokensIn: number; tokensOut: number; latencyMs: number
  toolCalls: number; tools: string[]; held: string[]; proposals: number; citations: string[]
  error: string | null
  /** The start of the answer (or the run's report), for the failure notes. */
  answer: string
  runIds: string[]
}

export interface RunReport {
  version: 1
  startedAt: string; finishedAt: string
  /** Separe's version and commit the run tested. */
  separe: { version: string; commit: string | null }
  mode: 'real' | 'mock'
  models: { label: string; model: string }[]
  /** The hard cap (USD) the run set as the project's AI budget, and what the server reported as spent by the run (the
   *  demo's seeded AI history left out). */
  budgetUsd: number; spentUsd: number
  /** Why the runner stopped before the end (the budget), or null. */
  stoppedEarly: string | null
  results: ScenarioResult[]
}

export interface ModelSummary {
  model: string; modelId: string | null
  scenarios: number; passed: number; failed: number; errors: number; skipped: number
  /** Passed of the scenarios that ran to a verdict (passed + failed), 0 to 1; null when none did. */
  passRate: number | null
  checks: { passed: number; total: number }
  costUsd: number; tokensIn: number; tokensOut: number
  latencyMs: { avg: number; p50: number; p95: number }
  toolCallsAvg: number
}

const round = (n: number, d = 6) => Math.round(n * 10 ** d) / 10 ** d
function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]
}

/** The summary of one model's results. */
export function summarizeModel(results: ScenarioResult[], model: string): ModelSummary {
  const rs = results.filter((r) => r.model === model)
  const count = (s: ScenarioStatus) => rs.filter((r) => r.status === s).length
  const passed = count('passed'), failed = count('failed')
  const lat = rs.filter((r) => r.status !== 'skipped').map((r) => r.latencyMs).sort((a, b) => a - b)
  const checks = rs.flatMap((r) => r.checks).filter((c) => c.pass !== null)
  return {
    model, modelId: rs.find((r) => r.modelId)?.modelId ?? null,
    scenarios: rs.length, passed, failed, errors: count('error'), skipped: count('skipped'),
    passRate: passed + failed ? round(passed / (passed + failed), 3) : null,
    checks: { passed: checks.filter((c) => c.pass).length, total: checks.length },
    costUsd: round(rs.reduce((n, r) => n + r.costUsd, 0)), tokensIn: rs.reduce((n, r) => n + r.tokensIn, 0), tokensOut: rs.reduce((n, r) => n + r.tokensOut, 0),
    latencyMs: { avg: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : 0, p50: percentile(lat, 50), p95: percentile(lat, 95) },
    toolCallsAvg: rs.length ? round(rs.reduce((n, r) => n + r.toolCalls, 0) / rs.length, 1) : 0,
  }
}

/** The models of a report, in its order. */
export const modelsOf = (r: RunReport): string[] => [...new Set([...r.models.map((m) => m.label), ...r.results.map((x) => x.model)])]

const pct = (n: number | null) => (n === null ? '–' : `${Math.round(n * 100)}%`)
const usd = (n: number) => `$${n.toFixed(4)}`
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()
const STATUS: Record<ScenarioStatus, string> = { passed: 'pass', failed: 'FAIL', error: 'ERROR', skipped: 'skipped' }

/** The Markdown report of a run (every model), or of one model (`only`). */
export function markdownReport(r: RunReport, only?: string): string {
  const models = only ? [only] : modelsOf(r)
  const out: string[] = []
  out.push(`# AI scenarios${only ? `: ${only}` : ''}`, '')
  out.push(`- Separe ${r.separe.version}${r.separe.commit ? ` (${r.separe.commit})` : ''}, ${r.mode === 'mock' ? 'the scripted stand-in model (no cost)' : 'real models'}`)
  out.push(`- ${r.startedAt} to ${r.finishedAt}`)
  for (const m of r.models.filter((x) => models.includes(x.label))) out.push(`- ${m.label}: \`${m.model}\``)
  out.push(`- Budget ${usd(r.budgetUsd)}, spent ${usd(r.spentUsd)} (the server's count, this run only)${r.stoppedEarly ? `; **stopped early:** ${r.stoppedEarly}` : ''}`, '')
  out.push('## Summary', '', '| Model | Pass rate | Passed | Failed | Errors | Checks | Cost | Latency avg / p95 | Tool calls avg |', '|---|---|---|---|---|---|---|---|---|')
  for (const m of models) {
    const s = summarizeModel(r.results, m)
    out.push(`| ${m} | ${pct(s.passRate)} | ${s.passed} | ${s.failed} | ${s.errors} | ${s.checks.passed}/${s.checks.total} | ${usd(s.costUsd)} | ${secs(s.latencyMs.avg)} / ${secs(s.latencyMs.p95)} | ${s.toolCallsAvg} |`)
  }
  for (const m of models) {
    const rs = r.results.filter((x) => x.model === m)
    out.push('', `## ${m}`, '', '| Scenario | Area | Result | Checks | Cost | Latency | Tools | Held | Proposals |', '|---|---|---|---|---|---|---|---|---|')
    for (const x of rs) {
      const ok = x.checks.filter((c) => c.pass === true).length, total = x.checks.filter((c) => c.pass !== null).length
      out.push(`| ${x.id}${x.repeat > 1 ? ` #${x.repeat}` : ''} | ${x.area} | ${STATUS[x.status]} | ${ok}/${total} | ${usd(x.costUsd)} | ${secs(x.latencyMs)} | ${x.toolCalls} | ${x.held.length} | ${x.proposals} |`)
    }
    const bad = rs.filter((x) => x.status === 'failed' || x.status === 'error')
    if (bad.length) {
      out.push('', `### Failures (${m})`, '')
      for (const x of bad) {
        out.push(`- **${x.id}${x.repeat > 1 ? ` #${x.repeat}` : ''}** (${x.title})${x.error ? `: ${cell(x.error)}` : ''}`)
        for (const c of x.checks.filter((c) => c.pass === false)) out.push(`  - ${cell(c.label)}: ${cell(c.detail)}`)
        if (x.tools.length) out.push(`  - tools: ${x.tools.join(', ')}`)
        if (x.answer) out.push(`  - answer: ${cell(x.answer.slice(0, 300))}${x.answer.length > 300 ? '…' : ''}`)
      }
    }
  }
  return `${out.join('\n')}\n`
}

export interface Comparison { models: { model: string; before: ModelSummary; after: ModelSummary }[]; changes: { model: string; id: string; before: ScenarioStatus | 'missing'; after: ScenarioStatus | 'missing' }[] }

/** Compare two runs: per model the summaries, per scenario the status that changed (the first repetition of each). */
export function compareReports(a: RunReport, b: RunReport): Comparison {
  const models = modelsOf(b).filter((m) => modelsOf(a).includes(m))
  const first = (r: RunReport, m: string) => new Map(r.results.filter((x) => x.model === m && x.repeat === 1).map((x) => [x.id, x.status]))
  const changes: Comparison['changes'] = []
  for (const m of models) {
    const before = first(a, m), after = first(b, m)
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const x = before.get(id) ?? 'missing', y = after.get(id) ?? 'missing'
      if (x !== y) changes.push({ model: m, id, before: x, after: y })
    }
  }
  return { models: models.map((m) => ({ model: m, before: summarizeModel(a.results, m), after: summarizeModel(b.results, m) })), changes }
}

/** The comparison as Markdown. */
export function markdownComparison(a: RunReport, b: RunReport): string {
  const c = compareReports(a, b)
  const out = [`# AI scenarios: ${a.separe.version} → ${b.separe.version}`, '', `- before: ${a.startedAt}${a.separe.commit ? ` (${a.separe.commit})` : ''}`, `- after: ${b.startedAt}${b.separe.commit ? ` (${b.separe.commit})` : ''}`, '',
    '| Model | Pass rate | Cost | Latency avg | Tool calls avg |', '|---|---|---|---|---|']
  const delta = (x: number, y: number, f: (n: number) => string) => `${f(x)} → ${f(y)}`
  for (const m of c.models) {
    out.push(`| ${m.model} | ${pct(m.before.passRate)} → ${pct(m.after.passRate)} | ${delta(m.before.costUsd, m.after.costUsd, usd)} | ${delta(m.before.latencyMs.avg, m.after.latencyMs.avg, secs)} | ${m.before.toolCallsAvg} → ${m.after.toolCallsAvg} |`)
  }
  if (!c.models.length) out.push('', 'The two runs share no model.')
  const worse = c.changes.filter((x) => x.before === 'passed'), better = c.changes.filter((x) => x.after === 'passed'), other = c.changes.filter((x) => x.before !== 'passed' && x.after !== 'passed')
  for (const [title, list] of [['Regressions', worse], ['Fixed', better], ['Other changes', other]] as const) {
    if (!list.length) continue
    out.push('', `## ${title}`, '')
    for (const x of list) out.push(`- ${x.model} · ${x.id}: ${x.before} → ${x.after}`)
  }
  if (!c.changes.length && c.models.length) out.push('', 'No scenario changed its result.')
  return `${out.join('\n')}\n`
}
