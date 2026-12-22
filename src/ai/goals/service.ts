// TES-773 (first cut): standing goals of custom AI agents, in dry-run mode. A goal is a plain statement ("every product
// has a description") with a deterministic check (./check.ts) that finds the documents missing it. A check writes a
// report: which documents miss the goal, what the agent would do (the plan) and what that would cost (the estimate).
// It never writes content and never calls a model. A person (or their agent connection) can then run the fixes: a
// normal run of the agent (src/ai/runtime/runner.ts) at autonomy suggest, handed the documents, whose changes are
// proposals that wait in Tasks; every check of a run (budgets, limits, kill switches, the starter's access) holds.
//
// When goals are checked:
//   - on their schedule (the shape of an automation's schedule trigger, src/automations/time.ts), by the worker job
//     ai-goal-checks, and after matching events (a document published, an asset uploaded) heard by a commit listener
//     that only marks the goal (`pending_since`); the job checks it, at most once per GOALS.minGapMs;
//   - only while the goal is on (off by default), its agent is on and no kill switch or module stops agents; a due
//     check that is skipped moves on to its next time without a report;
//   - on demand (POST …/goals/:goal/check, MCP check_ai_goal), on or off, at most once per GOALS.manualGapMs.
//
// Goals are managed like their agent: project admins, never an agent's own credential (403 self_modification), only
// while the agents module is on (hard rule 10: hidden while it is off).
//
// TES-773: modes and more events. A goal's `mode` says what an automatic check (schedule or event) does when it finds
// documents that miss the goal:
//   dry_run   only the report (the default)
//   propose   it also starts the fixes as proposals (autonomy suggest)
//   act       it also starts the fixes at the agent's own autonomy and trust (the floor and the ask-first list hold)
// A mode that starts runs records who set it (act_by): the runs start as that person, with every check of a run (they
// must still cover the agent and may use AI); a fix run of the goal that is still active is not started twice. Each
// automatic check that finds documents records ai.goal.issues_found (the Inbox tells the goal's creator) and marks the
// project's goals that listen to goal.issues_found. More events: form.submitted (a new submission of a form type).
import type { App } from '../../server/context.ts'
import type { Access } from '../../auth/permissions.ts'
import type { Ctx } from '../../content/service.ts'
import type { Doc } from '../../query/index.ts'
import { assertCan, can, inDatasetScope, principalKey } from '../../auth/permissions.ts'
import { SepareError, clientError } from '../../lib/errors.ts'
import { nowIso } from '../../lib/ids.ts'
import { isObj } from '../../lib/json.ts'
import { baseOf } from '../../lib/names.ts'
import { moduleEnabled, requireModule } from '../../modules.ts'
import { prepareQuery } from '../../query/index.ts'
import { ASSET_TYPES } from '../../schema/builtins.ts'
import { isDocI18n } from '../../schema/i18n.ts'
import type { SchemaIndex } from '../../schema/builtins.ts'
import type { TypeDef } from '../../schema/types.ts'
import { nextScheduleFire } from '../../automations/time.ts'
import { getAgent, agentOfProject, type AgentProfile } from '../agents.ts'
import { agentAccess, agentTokenOf, parseRef, refAccess } from '../custom-agents.ts'
import { agentsStopped } from '../kill.ts'
import { estimateCost, plainText } from '../estimate.ts'
import { agentRunner, MAX_RUN_DOCUMENTS } from '../runtime/runner.ts'
import type { RunStatus } from '../runtime/store.ts'
import { stopOf } from '../runtime/turn-end.ts' // TES-932
import { MAX_GOAL_RULES, MAX_RULE_DAYS, goalRuleOps, joinRules, ruleCondition, ruleCounts, ruleNeedsValue, type GoalRule, type GoalRuleOp } from './rules.ts'
import { ViewService } from '../../views/service.ts'
import type { FilterKind } from '../../query/filter-ops.ts'
import { GoalStore, type Goal, type GoalEvent, type GoalFields, type GoalMode, type GoalSchedule, type GoalSpec, type GoalTrigger, type Report } from './store.ts'
import { GOAL_CHECK_KINDS, runCheck } from './check.ts'

export { GOAL_CHECK_KINDS }
export const GOAL_EVENTS = ['document.published', 'asset.uploaded', 'form.submitted', 'goal.issues_found'] as const
export const GOAL_MODES = ['dry_run', 'propose', 'act'] as const // TES-773
/** Tunables (tests change them). */
export const GOALS = {
  /** Checks after events and on a schedule come at most this often per goal. */
  minGapMs: 15 * 60_000,
  /** A check on demand at most this often per goal. */
  manualGapMs: 10_000,
  /** The worker's tick. */
  tickMs: 60_000,
  /** Goals one tick checks at most. */
  perTick: 20,
  /** Goals per agent. */
  perAgent: 10,
  /** Reports kept per goal (and every report whose fixes ran). */
  reportsKept: 20,
  /** Documents a report keeps. */
  reportDocuments: 200,
  /** Documents of a report summary (the agent page). */
  sample: 5,
  /** A schedule's everyMinutes at least. */
  minEveryMinutes: 60,
}
/** The estimate's basis: what one fix run is assumed to read and write. */
const PROMPT_CHARS = 12_000
const TOKENS_PER_DOCUMENT = 300

const FIELDS = ['title', 'check', 'fix', 'dataset', 'schedule', 'events', 'enabled', 'mode']
const READ_ONLY = ['id', 'agent', 'goal', 'actBy', 'nextCheckAt', 'lastCheckedAt', 'pending', 'createdAt', 'updatedAt', 'lastReport', 'dryRun']
const store = (app: App) => new GoalStore(app.admin.db)
const bad = (field: string, message: string, hint?: string) => new SepareError(400, 'invalid_ai_goal', `${field}: ${message}`, { details: { field },
  hint: hint ?? 'docs/guides/custom-agents.md#standing-goals lists the fields of a goal' })
const goalNotFound = (id: string, agent: AgentProfile) => new SepareError(404, 'ai_goal_not_found', `No goal ${JSON.stringify(id)} of the ${agent.name} agent`, {
  hint: `GET /v1/projects/${agent.projectId}/ai/agents/${agent.slug}/goals (MCP list_ai_goals { agent: "${agent.slug}" }) lists them` })

// ------------------------------------------------------------------------------------------------ access

/** Goals are managed by project admins, never by an agent's own credential, only for custom agents, with the agents module on. */
function assertManager(app: App, access: Access, agent: AgentProfile) {
  requireModule(app, 'agents', access.projectId)
  if (agentTokenOf(access)) throw new SepareError(403, 'self_modification', 'An AI agent cannot manage standing goals', { hint: 'A person (or another credential) sets the goals an agent works toward' })
  assertCan(access, 'admin')
  if (agent.kind !== 'custom') throw new SepareError(422, 'ai_agent_not_runnable', `The built-in ${agent.name} agent has no standing goals`, { hint: 'Standing goals belong to custom agents (the agents module)' })
}

/** Readers: project admins (a report names documents the agent can read). */
export function assertGoalReader(app: App, access: Access, agent: AgentProfile) {
  requireModule(app, 'agents', access.projectId)
  if (!can(access, 'admin')) throw new SepareError(403, 'forbidden', 'Standing goals and their reports are for project admins', { details: { required: 'admin' }, hint: 'Ask a project admin of this project' })
  if (agent.kind !== 'custom') throw new SepareError(422, 'ai_agent_not_runnable', `The built-in ${agent.name} agent has no standing goals`, { hint: 'Standing goals belong to custom agents (the agents module)' })
}

// ------------------------------------------------------------------------------------------------ validation

/** The next scheduled check: the schedule's next time, never sooner than GOALS.minGapMs from now. */
export function nextCheck(schedule: GoalSchedule | null, now: number): string | null {
  if (!schedule) return null
  let next = nextScheduleFire(schedule, now)
  if (next !== null && next < now + GOALS.minGapMs) next = nextScheduleFire(schedule, now + GOALS.minGapMs - 1)
  return next === null ? null : new Date(next).toISOString()
}

function checkTypes(app: App, projectId: string, v: unknown, kind: string): string[] | undefined {
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v) || v.length > 20 || v.some((x) => typeof x !== 'string')) throw bad('check.types', 'must be a list of at most 20 document types', 'For example ["product"]; leave it out for every type')
  const schema = app.schemas.get(projectId)
  const known = new Set([...schema.documentTypes().map((t) => t.name), ...ASSET_TYPES])
  const unknown = (v as string[]).filter((t) => !known.has(t))
  if (unknown.length) throw bad('check.types', `unknown document type ${unknown[0]}`, `Types: ${schema.documentTypes().map((t) => t.name).join(', ')}`)
  if (kind === 'translations') {
    const flat = (v as string[]).filter((t) => !isDocI18n(schema.get(t)))
    if (flat.length) throw bad('check.types', `${flat[0]} is not translated document by document`, 'A translations check reads types with i18n: "document"')
  }
  return v.length ? [...new Set(v as string[])] : undefined
}

/**
 * TES-935: rules picked from the schema, checked and compiled to the filter the check runs. Every type the goal names
 * must have the fields (the filter is one text for all of them); a localized field is its value in the project's
 * default language.
 */
function readRules(app: App, projectId: string, v: Record<string, unknown>, types: string[] | undefined): Extract<GoalSpec, { kind: 'query' }> {
  const match = v.match ?? 'any'
  if (match !== 'any' && match !== 'all') throw bad('check.match', 'must be any or all', 'any: a document misses the goal when one of the rules holds; all: when every rule holds')
  const list = v.rules
  if (!Array.isArray(list) || !list.length || list.length > MAX_GOAL_RULES) throw bad('check.rules', `must be a list of 1 to ${MAX_GOAL_RULES} rules { field, op, value? }`, 'For example [{ "field": "description", "op": "empty" }]')
  if (!types?.length) throw bad('check.types', 'is required with rules: the fields are looked up in it', 'For example ["product"]')
  const schema = app.schemas.get(projectId)
  const lang = JSON.stringify(app.project(projectId).settings.i18n.defaultLanguage)
  const views = new ViewService(app)
  const conditions: string[] = []
  const rules = list.map((x, i): GoalRule => {
    const at = `check.rules[${i}]`
    if (!isObj(x)) throw bad(at, 'must be { field, op, value? }')
    const extra = Object.keys(x).find((k) => !['field', 'op', 'value'].includes(k))
    if (extra) throw bad(`${at}.${extra}`, 'unknown field (field, op, value)')
    let rule: GoalRule | null = null
    const texts = new Set<string>()
    for (const name of types) {
      const t = schema.get(name)
      const f = t ? ruleField(views, schema, t, x.field) : `${name} is a file type`
      if (typeof f === 'string') throw bad(`${at}.field`, f, 'A field path of every type the goal names (seo.title), _updatedAt or _createdAt. Anything else fits a filter: { "kind": "query", "filter": "…" }')
      const ops = goalRuleOps(f)
      if (!ops.includes(x.op as GoalRuleOp)) throw bad(`${at}.op`, `must be one of ${ops.join(', ')} for ${name}.${f.field}`)
      const op = x.op as GoalRuleOp
      rule = { field: f.field, op, ...(ruleNeedsValue(op) ? { value: ruleValue(at, op, f, x.value) } : {}) }
      texts.add(ruleCondition({ kind: f.kind, path: f.path, expr: f.expr.replaceAll('$lang', lang) }, rule))
    }
    if (texts.size > 1) throw bad(`${at}.field`, `${String(x.field)} is not the same kind of field in ${types.join(', ')}`, 'Make one goal per type')
    conditions.push([...texts][0])
    return rule!
  })
  const filter = joinRules(conditions, match)
  try { prepareQuery(filter) } catch (e) { throw bad('check.rules', `do not make a filter: ${(e as Error).message}`, 'Use fewer rules, or shorter values without control characters') }
  return { kind: 'query', filter, types, rules, ...(rules.length > 1 ? { match } : {}) }
}

type RuleField = { field: string; kind: FilterKind; path: string; expr: string; list?: { value: string | number }[] }
/** A field a rule can use (stored values only: a computed field's formula may change after the filter was written). */
function ruleField(views: ViewService, schema: SchemaIndex, t: TypeDef, field: unknown): RuleField | string {
  const r = views.resolve(schema, t, field)
  if (typeof r === 'string') return r
  if (r.computed || r.kind === 'inverse' || r.kind === 'status' || r.field === '_sites') return `"${r.field}" has no stored value a rule can check`
  const kind = r.kind === 'person' || r.kind === 'persons' ? 'other' as const : r.kind
  const path = r.path ?? r.expr!
  return { field: r.field, kind, path, expr: kind === 'other' && isLocalizedPath(schema, t, r.field) ? `separe::locale(${path}, $lang)` : r.expr!, ...(r.list ? { list: r.list } : {}) }
}
/** Is the field at this path (or an object on the way to it) localized field by field? */
function isLocalizedPath(schema: SchemaIndex, t: TypeDef, path: string): boolean {
  let fields = t.fields
  for (const p of path.split('.')) {
    const f = fields?.find((x) => x.name === p)
    if (!f) return false
    if (f.localized) return true
    fields = (f.fields ?? schema.get(f.type)?.fields) as typeof fields
  }
  return false
}
function ruleValue(at: string, op: GoalRuleOp, f: RuleField, v: unknown): string | number {
  const counts = ruleCounts(op)
  if (counts) {
    const max = counts === 'days' ? MAX_RULE_DAYS : 100_000
    if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > max) throw bad(`${at}.value`, `must be a whole number of ${counts}, 1 to ${max.toLocaleString('en')}`)
    return v as number
  }
  if (f.kind === 'number' || (f.list && typeof f.list[0]?.value === 'number')) {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(`${at}.value`, 'must be a number')
  } else if (typeof v !== 'string' || !v.trim() || v.length > 200) throw bad(`${at}.value`, 'must be a text of 1 to 200 characters')
  if ((f.kind === 'date' || f.kind === 'datetime') && Number.isNaN(Date.parse(v as string))) throw bad(`${at}.value`, 'must be a date, for example "2026-01-31"')
  if (f.list && !f.list.some((x) => x.value === v)) throw bad(`${at}.value`, `is not a value of ${f.field}`, `Values: ${f.list.slice(0, 20).map((x) => x.value).join(', ')}`)
  return v as string | number
}

/** Check a goal's `check`. `prev`: the stored one; rules that come back unchanged keep their filter, whatever the schema became since. */
function readSpec(app: App, projectId: string, v: unknown, prev?: GoalSpec): GoalSpec {
  if (!isObj(v)) throw bad('check', 'must be { kind, filter?, types? }', 'For example { "kind": "query", "types": ["product"], "rules": [{ "field": "description", "op": "empty" }] }')
  const extra = Object.keys(v).filter((k) => !['kind', 'filter', 'types', 'rules', 'match'].includes(k))
  if (extra.length) throw bad(`check.${extra[0]}`, 'unknown field (kind, types, rules, match, filter)')
  const kind = v.kind
  if (!(GOAL_CHECK_KINDS as readonly unknown[]).includes(kind)) {
    throw bad('check.kind', `must be one of ${GOAL_CHECK_KINDS.join(', ')}`, 'query: rules (or a GROQ-lite filter) true for each document that misses the goal; validation: documents with validation errors; references: documents that reference missing documents; translations: outdated or missing translations')
  }
  const was = prev?.kind === 'query' && prev.rules ? prev : null
  if (was && JSON.stringify([was.rules, was.match ?? 'any', was.types]) === JSON.stringify([v.rules, v.match ?? 'any', v.types]) && (v.filter === undefined || v.filter === was.filter)) return was
  const types = checkTypes(app, projectId, v.types, kind as string)
  if (kind === 'query' && v.rules !== undefined && v.rules !== null) {
    const spec = readRules(app, projectId, v, types)
    // The filter comes back with a goal that was read and sent again; another one would be dropped without a word.
    if (v.filter !== undefined && v.filter !== null && v.filter !== spec.filter && v.filter !== was?.filter) throw bad('check.filter', 'cannot be set together with rules: the rules write it', 'Send rules, or a filter without rules')
    return spec
  }
  if (v.rules !== undefined && v.rules !== null) throw bad('check.rules', `only a query check has rules (this is ${String(kind)})`)
  if (v.match !== undefined && v.match !== null) throw bad('check.match', 'goes with rules')
  if (kind === 'query') {
    const filter = typeof v.filter === 'string' ? v.filter.trim() : ''
    if (!filter || filter.length > 2000) throw bad('check.filter', 'must be a GROQ-lite filter of 1 to 2,000 characters, true for a document that misses the goal', 'For example "!defined(description) || length(description) < 50"')
    try { prepareQuery(filter) } catch (e) { throw bad('check.filter', `does not parse: ${(e as Error).message}`, 'Write the filter as inside *[…], for example "!defined(seo.description)"') }
    return { kind, filter, ...(types ? { types } : {}) }
  }
  if (v.filter !== undefined && v.filter !== null && v.filter !== '') throw bad('check.filter', `only a query check has a filter (this is ${String(kind)})`)
  return { kind: kind as Exclude<GoalSpec['kind'], 'query'>, ...(types ? { types } : {}) }
}

function readSchedule(v: unknown): GoalSchedule | null {
  if (v === undefined || v === null) return null
  if (!isObj(v)) throw bad('schedule', 'must be null or { cron, timezone? } or { everyMinutes }', 'For example { "cron": "0 7 * * *", "timezone": "Europe/Bratislava" } (every day at 07:00)')
  const extra = Object.keys(v).filter((k) => !['cron', 'everyMinutes', 'timezone'].includes(k))
  if (extra.length) throw bad(`schedule.${extra[0]}`, 'unknown field (cron, everyMinutes, timezone)')
  if ((v.cron === undefined) === (v.everyMinutes === undefined)) throw bad('schedule', 'needs cron or everyMinutes (one of them)')
  if (v.everyMinutes !== undefined && (typeof v.everyMinutes !== 'number' || !Number.isInteger(v.everyMinutes) || v.everyMinutes < GOALS.minEveryMinutes || v.everyMinutes > 43_200)) {
    throw bad('schedule.everyMinutes', `must be a whole number of minutes from ${GOALS.minEveryMinutes} to 43,200 (30 days)`, 'A goal is checked at most once an hour on a schedule; events check it sooner')
  }
  if (v.cron !== undefined && (typeof v.cron !== 'string' || !v.cron.trim())) throw bad('schedule.cron', 'must be a cron expression', 'Five fields, e.g. "0 7 * * 1" (Mondays 07:00)')
  if (v.timezone !== undefined && typeof v.timezone !== 'string') throw bad('schedule.timezone', 'must be an IANA time zone name')
  const s: GoalSchedule = { ...(v.cron !== undefined ? { cron: (v.cron as string).trim() } : { everyMinutes: v.everyMinutes as number }), ...(v.timezone ? { timezone: v.timezone as string } : {}) }
  nextScheduleFire(s, Date.now()) // 422 invalid_cron / invalid_timezone with their hints
  return s
}

/** Check a goal's fields (`prev`: the goal it changes). */
export function validateGoal(app: App, agent: AgentProfile, b: Record<string, unknown>, prev: Goal | null, access?: Access): GoalFields {
  const unknown = Object.keys(b).filter((k) => !FIELDS.includes(k) && !READ_ONLY.includes(k))
  if (unknown.length) throw bad(unknown[0], `unknown field (fields: ${FIELDS.join(', ')})`)
  const has = (k: string) => k in b && b[k] !== undefined
  const title = has('title') ? (typeof b.title === 'string' ? b.title.trim() : '') : prev?.title ?? ''
  if (!title || title.length > 200) throw bad('title', 'must be the goal in plain words, 1 to 200 characters', 'For example "Every product has a description and alt texts"')
  const spec = has('check') ? readSpec(app, agent.projectId, b.check, prev?.spec) : prev?.spec
  if (!spec) throw bad('check', 'is required: what finds the documents that miss the goal', 'For example { "kind": "query", "types": ["product"], "rules": [{ "field": "description", "op": "empty" }] }')
  const fix = has('fix') ? b.fix : prev?.fix ?? ''
  if (typeof fix !== 'string' || fix.length > 2000) throw bad('fix', 'must be a text of at most 2,000 characters: how the agent fixes a document')
  let dataset = prev?.dataset ?? null
  if (has('dataset') || b.dataset === null) {
    dataset = b.dataset === null || b.dataset === '' ? null : typeof b.dataset === 'string' ? b.dataset : ''
    if (dataset !== null) {
      const known = app.admin.datasets(agent.projectId).map((d) => d.name)
      if (!known.includes(dataset)) throw bad('dataset', `unknown dataset ${JSON.stringify(dataset)}`, `Datasets: ${known.join(', ')} (null: the project's default)`)
      const acc = agentAccess(app, agent)
      if (acc && !inDatasetScope(acc, dataset)) throw bad('dataset', `the agent cannot work in ${dataset}`, 'Pick a dataset of the agent\'s scope, or widen the agent\'s datasets')
    }
  }
  const schedule = has('schedule') || b.schedule === null ? readSchedule(b.schedule) : prev?.schedule ?? null
  let events: GoalEvent[] = prev?.events ?? []
  if (has('events')) {
    if (!Array.isArray(b.events) || b.events.some((e) => !(GOAL_EVENTS as readonly unknown[]).includes(e))) throw bad('events', `must be a list of ${GOAL_EVENTS.join(', ')}`, 'For example ["document.published"]; [] for none')
    events = [...new Set(b.events as GoalEvent[])]
  }
  const enabled = has('enabled') ? b.enabled : prev?.enabled ?? false
  if (typeof enabled !== 'boolean') throw bad('enabled', 'must be true or false')
  const same = prev && JSON.stringify(prev.schedule) === JSON.stringify(schedule) && prev.enabled === enabled
  const nextCheckAt = !enabled || !schedule ? null : same && prev!.nextCheckAt ? prev!.nextCheckAt : nextCheck(schedule, Date.now())
  // TES-773: a mode that starts runs starts them as the person who set it (they need ai:use now; every run checks again).
  const mode = (has('mode') ? b.mode : prev?.mode ?? 'dry_run') as GoalMode
  if (!(GOAL_MODES as readonly unknown[]).includes(mode)) throw bad('mode', `must be one of ${GOAL_MODES.join(', ')}`, 'dry_run: reports only; propose: also starts the fixes as proposals; act: also starts the fixes at the agent\'s own autonomy')
  let actBy = mode === 'dry_run' ? null : prev?.actBy ?? null
  if (mode !== 'dry_run' && (mode !== prev?.mode || !actBy) && access) {
    if (!can(access, 'ai:use') && !(access.principal.kind === 'user' && access.principal.user.isInstanceAdmin)) {
      throw new SepareError(403, 'ai_forbidden', `Mode ${mode} starts runs as you, and you may not use AI in this project`, { details: { required: 'ai:use' }, hint: 'Keep mode dry_run, or ask a project admin to add your role to the AI roles (Settings › AI)' })
    }
    actBy = principalKey(access.principal)
  }
  return { title, spec, fix: fix.trim(), dataset, schedule, events, enabled, nextCheckAt, mode, actBy }
}

// ------------------------------------------------------------------------------------------------ views

/** TES-932: the fix run a report led to, with how it ended; when it stopped at a limit and was continued, the run that goes on with it. */
function fixRunOf(app: App, r: Report): { id: string; status: RunStatus; stopped: ReturnType<typeof stopOf> } | null {
  const runs = agentRunner(app).runs
  let run = r.fixRunId ? runs.get(r.fixRunId) : null
  for (let next = run && stopOf(run) ? runs.continuation(run.id) : null; next; next = stopOf(next) ? runs.continuation(next.id) : null) run = next
  return run ? { id: run.id, status: run.status, stopped: stopOf(run) } : null
}
const reportSummary = (app: App, r: Report) => ({
  id: r.id, trigger: r.trigger, status: r.status, examined: r.examined, missing: r.missing, sample: r.data.documents.slice(0, GOALS.sample),
  error: r.data.error, plan: r.data.plan, estimate: r.data.estimate, fixRunId: r.fixRunId, fixRun: fixRunOf(app, r), createdAt: r.createdAt, autoFix: r.data.autoFix ?? null,
})
export const reportView = (app: App, r: Report) => ({ ...reportSummary(app, r), goalId: r.goalId, dataset: r.data.dataset, ms: r.data.ms, documents: r.data.documents, truncated: r.data.truncated, fix: r.data.fix ?? null, sample: undefined })

export function goalView(app: App, g: Goal, agent: AgentProfile, last: Report | null) {
  return {
    id: g.id, agent: { id: agent.id, slug: agent.slug, name: agent.name }, title: g.title, check: g.spec, fix: g.fix, dataset: g.dataset, schedule: g.schedule, events: g.events,
    enabled: g.enabled, mode: g.mode, nextCheckAt: g.nextCheckAt, lastCheckedAt: g.lastCheckedAt, pending: !!g.pendingSince, createdAt: g.createdAt, updatedAt: g.updatedAt,
    lastReport: last ? reportSummary(app, last) : null,
  }
}

// ------------------------------------------------------------------------------------------------ the listener's cache

/** The goals of a project that listen to events, kept a short while (a commit in a project without one makes no query). */
const listening = new WeakMap<App, Map<string, { at: number; goals: Goal[] }>>()
const LISTEN_TTL_MS = 30_000
function listeningGoals(app: App, projectId: string): Goal[] {
  let m = listening.get(app)
  if (!m) listening.set(app, (m = new Map()))
  const hit = m.get(projectId)
  if (hit && Date.now() - hit.at < LISTEN_TTL_MS) return hit.goals
  const goals = store(app).listening(projectId)
  m.set(projectId, { at: Date.now(), goals })
  return goals
}
const forget = (app: App, projectId: string) => { listening.get(app)?.delete(projectId) }

// ------------------------------------------------------------------------------------------------ CRUD

export function listGoals(app: App, access: Access, agent: AgentProfile) {
  assertGoalReader(app, access, agent)
  const goals = store(app).ofAgent(agent.id)
  const last = store(app).latest(goals.map((g) => g.id))
  return { goals: goals.map((g) => goalView(app, g, agent, last.get(g.id) ?? null)), modes: [...GOAL_MODES], max: GOALS.perAgent }
}

export function getGoal(app: App, access: Access, agent: AgentProfile, id: string) {
  assertGoalReader(app, access, agent)
  const g = store(app).get(agent.projectId, id)
  if (!g || g.agentId !== agent.id) throw goalNotFound(id, agent)
  const reports = store(app).reports(g.id, 10)
  return { goal: goalView(app, g, agent, reports[0] ?? null), reports: reports.map((r) => reportSummary(app, r)) }
}

export function createGoal(app: App, access: Access, agent: AgentProfile, body: Record<string, unknown>, opts: { dryRun?: boolean } = {}) {
  assertManager(app, access, agent)
  const f = validateGoal(app, agent, body, null, access)
  if (store(app).countOf(agent.id) >= GOALS.perAgent) {
    throw new SepareError(422, 'ai_goal_limit', `The ${agent.name} agent has ${GOALS.perAgent} standing goals, the most an agent has`, { details: { max: GOALS.perAgent }, hint: 'Delete a goal it no longer needs, or give the goal to another agent' })
  }
  if (opts.dryRun) {
    const now = nowIso()
    return { goal: goalView(app, { id: '(new)', projectId: agent.projectId, agentId: agent.id, ...f, lastCheckedAt: null, pendingSince: null, createdBy: principalKey(access.principal), createdAt: now, updatedAt: now }, agent, null), created: true, dryRun: true }
  }
  const g = store(app).insert(agent.projectId, agent.id, f, principalKey(access.principal))
  forget(app, agent.projectId)
  app.activity.record({ action: 'ai.goal_created', category: 'settings', projectId: agent.projectId, actor: access, target: { type: 'ai_goal', id: g.id, label: g.title },
    summary: `Gave the ${agent.name} agent the goal "${g.title}"${g.enabled ? '' : ' (off)'}`, details: { agent: agent.slug, goal: g.id, check: g.spec.kind, enabled: g.enabled, mode: g.mode } })
  return { goal: goalView(app, g, agent, null), created: true }
}

function goalOf(app: App, agent: AgentProfile, id: string): Goal {
  const g = store(app).get(agent.projectId, id)
  if (!g || g.agentId !== agent.id) throw goalNotFound(id, agent)
  return g
}

export function updateGoal(app: App, access: Access, agent: AgentProfile, id: string, body: Record<string, unknown>, opts: { dryRun?: boolean } = {}) {
  assertManager(app, access, agent)
  const g = goalOf(app, agent, id)
  const f = validateGoal(app, agent, body, g, access)
  const was: Record<string, unknown> = { title: g.title, check: g.spec, fix: g.fix, dataset: g.dataset, schedule: g.schedule, events: g.events, enabled: g.enabled, mode: g.mode }
  const now: Record<string, unknown> = { title: f.title, check: f.spec, fix: f.fix, dataset: f.dataset, schedule: f.schedule, events: f.events, enabled: f.enabled, mode: f.mode }
  const changed = FIELDS.filter((k) => JSON.stringify(was[k]) !== JSON.stringify(now[k]))
  const last = store(app).reports(g.id, 1)[0] ?? null
  if (!changed.length || opts.dryRun) {
    return { goal: goalView(app, { ...g, title: f.title, spec: f.spec, fix: f.fix, dataset: f.dataset, schedule: f.schedule, events: f.events, enabled: f.enabled, nextCheckAt: f.nextCheckAt, mode: f.mode, actBy: f.actBy }, agent, last), changed, ...(opts.dryRun ? { dryRun: true } : {}) }
  }
  const saved = store(app).update(g, f)
  forget(app, agent.projectId)
  app.activity.record({ action: 'ai.goal_updated', category: 'settings', projectId: agent.projectId, actor: access, target: { type: 'ai_goal', id: g.id, label: saved.title },
    summary: `Changed the goal "${saved.title}" of the ${agent.name} agent (${changed.join(', ')})`, details: { agent: agent.slug, goal: g.id, fields: changed, enabled: saved.enabled, mode: saved.mode } })
  return { goal: goalView(app, saved, agent, last), changed }
}

export function deleteGoal(app: App, access: Access, agent: AgentProfile, id: string, opts: { dryRun?: boolean } = {}) {
  assertManager(app, access, agent)
  const g = goalOf(app, agent, id)
  const reports = store(app).reports(g.id, 1000).length
  if (opts.dryRun) return { deleted: false, dryRun: true, goal: goalView(app, g, agent, null), reports }
  store(app).delete(g.id)
  forget(app, agent.projectId)
  app.activity.record({ action: 'ai.goal_deleted', category: 'settings', projectId: agent.projectId, actor: access, target: { type: 'ai_goal', id: g.id, label: g.title },
    summary: `Deleted the goal "${g.title}" of the ${agent.name} agent`, details: { agent: agent.slug, goal: g.id, reports } })
  return { deleted: true, goal: { id: g.id, title: g.title }, reports }
}

export function getReport(app: App, access: Access, agent: AgentProfile, goalId: string, reportId: string) {
  assertGoalReader(app, access, agent)
  const g = goalOf(app, agent, goalId)
  const r = store(app).report(agent.projectId, reportId)
  if (!r || r.goalId !== g.id) {
    throw new SepareError(404, 'ai_goal_report_not_found', `No report ${JSON.stringify(reportId)} of this goal`, { hint: `GET …/ai/agents/${agent.slug}/goals/${g.id} lists its newest reports (MCP list_ai_goals { agent, goal })` })
  }
  return { report: reportView(app, r), goal: goalView(app, g, agent, null) }
}

// ------------------------------------------------------------------------------------------------ the check and its report

/** How many documents one fix run is handed: the agent's writes per run, at most MAX_RUN_DOCUMENTS. */
const batchOf = (agent: AgentProfile) => Math.max(1, Math.min(MAX_RUN_DOCUMENTS, agent.limits.maxWritesPerRun || 1))

/** The task of a fix run: the goal, how to fix, and that it proposes. */
export function fixTask(g: Pick<Goal, 'title' | 'fix'>, mode: 'propose' | 'act' = 'propose'): string {
  return [
    `Standing goal: "${g.title}".`,
    g.fix || 'Change each document you were handed so it meets the goal.',
    mode === 'act'
      ? 'A check found that the documents you were handed miss this goal. Change each one so it meets the goal (edit_document) and change nothing else. When a document needs facts you cannot know, say so in your report instead of guessing.'
      : 'A check found that the documents you were handed miss this goal. Propose a change for each one (propose_edit) and change nothing else. When a document needs facts you cannot know, say so in your report instead of guessing.',
    `Work in few rounds, your steps are limited: read all the documents in one round (every get_document call at once), then ${mode === 'act' ? 'change' : 'propose'} every document in the next round (one call per document, all at once), then report.`,
  ].join('\n')
}

/** Why the fixes cannot run now (the agent off, a kill switch, its budget), or null. */
function fixBlocked(app: App, agent: AgentProfile): { code: string; message: string; hint?: string } | null {
  const stopped = agentsStopped(app, agent.projectId)
  if (stopped) return { code: stopped.code, message: stopped.message, ...(stopped.hint ? { hint: stopped.hint } : {}) }
  if (!agent.enabled) return { code: 'ai_agent_disabled', message: `The ${agent.name} agent is turned off`, hint: 'Turn the agent on to run the fixes' }
  const spend = agentRunner(app).agentSpend(agent)
  if (spend.remainingUsd !== null && spend.remainingUsd < agent.limits.maxRunUsd) {
    return { code: 'ai_budget_exceeded', message: `The ${agent.name} agent has ${spend.remainingUsd.toFixed(2)} USD left of its budget; a run reserves ${agent.limits.maxRunUsd.toFixed(2)}`, hint: `It resets at ${spend.resetsAt.replace('T', ' ').slice(0, 16)} UTC, or a project admin raises the agent's budget` }
  }
  return null
}

function planOf(app: App, agent: AgentProfile, g: Goal, missing: number) {
  const batch = batchOf(agent)
  const documents = Math.min(missing, batch)
  const blocked = missing ? fixBlocked(app, agent) : null
  const act = g.mode === 'act'
  const what = `${agent.name} would get ${missing > batch ? `the first ${documents} of ${missing} documents` : missing === 1 ? 'the document' : `the ${missing} documents`}`
  return {
    autonomy: act ? agent.autonomy : 'suggest' as const, batch, documents, runs: Math.ceil(missing / batch), task: fixTask(g, act ? 'act' : 'propose'),
    summary: missing
      ? act
        ? `${what} and change ${missing === 1 ? 'it' : 'each one'} at its own autonomy (${agent.autonomy}): what it may not do alone waits in the Inbox.${missing > batch ? ` ${Math.ceil(missing / batch)} runs would cover all of them.` : ''}`
        : `${what} and propose a change for ${missing === 1 ? 'it' : 'each one'}. Nothing is written: every proposal waits in the Inbox for a person.${missing > batch ? ` ${Math.ceil(missing / batch)} runs would cover all of them.` : ''}`
      : 'Every document meets the goal: nothing to do.',
    canFix: missing > 0 && !blocked, blocked,
  }
}

function estimateOf(app: App, agent: AgentProfile, ctx: Ctx | null, ids: string[]) {
  if (!ctx || !ids.length) return null
  const docs = app.store.load(ctx.ds)
  const chars = ids.reduce((n, id) => n + plainText(docs.get(`drafts.${id}`) ?? docs.get(id) ?? null).length, 0)
  const steps = ids.length + 2
  const e = estimateCost(app, agent.projectId, { inputChars: steps * PROMPT_CHARS + 2 * chars, outputTokens: ids.length * TOKENS_PER_DOCUMENT, maxOutputTokens: Math.min(steps * agent.limits.maxOutputTokens, ids.length * 2000),
    basis: `one run on ${ids.length} document${ids.length === 1 ? '' : 's'}: ${steps} model calls with about 3,000 tokens of prompt and tools each, each document's text read twice, about ${TOKENS_PER_DOCUMENT} tokens written per document` })
  return { ...e, capUsd: agent.limits.maxRunUsd }
}

/** Check a goal now and store its report. Never writes content, never calls a model. */
export function checkGoal(app: App, agent: AgentProfile, g: Goal, trigger: GoalTrigger): Report {
  const t0 = performance.now()
  const project = app.project(g.projectId)
  const dsName = g.dataset ?? project.settings.defaultDataset
  let ctx: Ctx | null = null
  let result = { examined: 0, missing: 0, documents: [] as { id: string; type: string; title: string; why?: string }[] }
  let error: { code: string; message: string; hint?: string } | null = null
  try {
    const acc = agentAccess(app, agent)
    if (!acc) throw new SepareError(409, 'ai_agent_credential_missing', `The ${agent.name} agent has no credential`, { hint: 'A project admin saves the agent again, which creates a new one' })
    if (!app.admin.dataset(g.projectId, dsName) || !inDatasetScope(acc, dsName)) throw new SepareError(403, 'forbidden', `The ${agent.name} agent cannot read dataset ${dsName}`, { hint: 'Pick a dataset of the agent\'s scope for the goal' })
    ctx = { project, ds: app.dataset(project, dsName), access: acc }
    result = runCheck(app, ctx, g.spec, GOALS.reportDocuments)
  } catch (e) {
    const ce = clientError(e, `goal ${g.id}`)
    error = { code: ce.code, message: ce.message, ...(ce.hint ? { hint: ce.hint } : {}) }
  }
  const plan = error ? null : planOf(app, agent, g, result.missing)
  const estimate = error ? null : estimateOf(app, agent, ctx, result.documents.slice(0, batchOf(agent)).map((d) => d.id))
  const ms = Math.round(performance.now() - t0)
  return store(app).addReport({ goalId: g.id, projectId: g.projectId, trigger, status: error ? 'error' : 'ok', examined: result.examined, missing: result.missing,
    data: { documents: result.documents, truncated: result.missing > result.documents.length, plan, estimate, error, dataset: dsName, ms } }, GOALS.reportsKept)
}

/**
 * TES-935: what a check would find, before a goal is saved (the goal form, MCP check_ai_goal { check }): the checked
 * check with its compiled filter, the counts and the first documents. Nothing is stored and no model is called. For
 * the people who read the goal's reports: project admins, whose access is never limited to some types or datasets.
 */
export function tryCheck(app: App, access: Access, agent: AgentProfile, body: Record<string, unknown>) {
  assertManager(app, access, agent)
  const extra = Object.keys(body).find((k) => !['check', 'dataset'].includes(k))
  if (extra) throw bad(extra, 'unknown field (check, dataset)')
  const spec = readSpec(app, agent.projectId, body.check)
  const project = app.project(agent.projectId)
  const dsName = typeof body.dataset === 'string' && body.dataset ? body.dataset : project.settings.defaultDataset
  const acc = agentAccess(app, agent)
  if (!acc) throw new SepareError(409, 'ai_agent_credential_missing', `The ${agent.name} agent has no credential`, { hint: 'A project admin saves the agent again, which creates a new one' })
  if (!app.admin.dataset(agent.projectId, dsName) || !inDatasetScope(acc, dsName) || !inDatasetScope(access, dsName)) throw bad('dataset', `cannot be read by you and the ${agent.name} agent`)
  const r = runCheck(app, { project, ds: app.dataset(project, dsName), access: acc }, spec, GOALS.sample)
  return { check: spec, dataset: dsName, ...r }
}

/** A check on demand (HTTP, MCP): project admins, on or off, at most once per GOALS.manualGapMs. */
export function checkGoalNow(app: App, access: Access, agent: AgentProfile, id: string) {
  assertManager(app, access, agent)
  const g = goalOf(app, agent, id)
  const since = g.lastCheckedAt ? Date.now() - Date.parse(g.lastCheckedAt) : Infinity
  if (since >= 0 && since < GOALS.manualGapMs) { // a time ahead of this clock (another process's) does not hold it
    throw new SepareError(429, 'ai_goal_check_rate_limited', 'This goal was checked a moment ago', { details: { lastCheckedAt: g.lastCheckedAt, retryAfterMs: GOALS.manualGapMs },
      hint: `Wait ${Math.ceil(GOALS.manualGapMs / 1000)} seconds, or read its newest report (GET …/goals/${g.id})` })
  }
  store(app).checked(g.id, nowIso())
  const r = checkGoal(app, agent, g, 'manual')
  app.activity.record({ action: 'ai.goal_checked', category: 'agents', projectId: agent.projectId, actor: access, target: { type: 'ai_goal', id: g.id, label: g.title },
    summary: `Checked the goal "${g.title}" of the ${agent.name} agent: ${r.status === 'error' ? 'the check failed' : `${r.missing} of ${r.examined} miss it`}`, details: { agent: agent.slug, goal: g.id, report: r.id, missing: r.missing } })
  return { report: reportView(app, r), goal: goalView(app, store(app).get(g.projectId, g.id)!, agent, r) }
}

// ------------------------------------------------------------------------------------------------ the fixes

/**
 * Run the fixes of a report as proposals: a run of the agent at autonomy suggest, handed the report's documents (the
 * first batch, or `documents` among them) that still exist and that the caller can read. 409 when the report has
 * nothing to fix or its fixes already ran; the run's own checks (ai:use, the starter covers the agent, budgets, limits,
 * kill switches) answer as for any run.
 */
export function fixGoal(app: App, access: Access, agent: AgentProfile, id: string, body: Record<string, unknown>) {
  assertManager(app, access, agent)
  const g = goalOf(app, agent, id)
  const extra = Object.keys(body).filter((k) => !['report', 'documents'].includes(k))
  if (extra.length) throw new SepareError(400, 'bad_request', `Unknown field ${extra[0]} (report, documents)`, { hint: '{ "report": "<report id>" } (default: the newest), "documents": [ids of the report] (default: the first batch)' })
  const report = typeof body.report === 'string' ? store(app).report(agent.projectId, body.report) : store(app).reports(g.id, 1)[0] ?? null
  if (!report || report.goalId !== g.id) {
    if (typeof body.report === 'string') throw new SepareError(404, 'ai_goal_report_not_found', `No report ${JSON.stringify(body.report)} of this goal`, { hint: 'The goal lists its newest reports' })
    throw new SepareError(409, 'ai_goal_not_checked', 'The goal has no report yet', { hint: `Check it first: POST …/goals/${g.id}/check (MCP check_ai_goal)` })
  }
  if (report.fixRunId) throw new SepareError(409, 'ai_goal_fix_started', 'The fixes of this report already ran', { details: { runId: report.fixRunId }, hint: 'Follow that run (its proposals wait in the Inbox), or check the goal again for a new report' })
  if (report.status !== 'ok' || !report.missing) throw new SepareError(409, 'ai_goal_nothing_to_fix', report.status === 'ok' ? 'Every document met the goal in this report' : 'The check of this report failed', { hint: 'Check the goal again for a new report' })
  const project = app.project(agent.projectId)
  const ds = app.dataset(project, report.data.dataset)
  const ctx: Ctx = { project, ds, access }
  const raw = app.store.load(ds)
  const readable = (rid: string) => { const d: Doc | undefined = raw.get(`drafts.${rid}`) ?? raw.get(rid); return !!d && app.content.canRead(ctx, d) }
  let ids = report.data.documents.map((d) => d.id)
  if (body.documents !== undefined) {
    if (!Array.isArray(body.documents) || body.documents.some((x) => typeof x !== 'string')) throw new SepareError(400, 'bad_request', 'documents must be a list of document ids of the report')
    const wanted = new Set((body.documents as string[]).map(baseOf))
    const outside = [...wanted].filter((x) => !ids.includes(x))
    if (outside.length) throw new SepareError(422, 'ai_goal_document_not_in_report', `Document ${outside[0]} is not in this report`, { hint: 'Pick documents the report lists' })
    ids = ids.filter((x) => wanted.has(x))
  }
  ids = ids.filter(readable).slice(0, batchOf(agent))
  if (!ids.length) throw new SepareError(409, 'ai_goal_nothing_to_fix', 'None of the report\'s documents exists any more or you can read it', { hint: 'Check the goal again for a new report' })
  const run = startFixes(app, access, agent, g, report, ids, { mode: 'propose', auto: false })
  return { run: { id: run.id, status: run.status, autonomy: run.autonomy, documents: ids }, report: reportView(app, store(app).report(agent.projectId, report.id)!) }
}

/** Start one fix run of a report (a person's click, or the goal's mode after an automatic check). */
function startFixes(app: App, access: Access, agent: AgentProfile, g: Goal, report: Report, ids: string[], o: { mode: 'propose' | 'act'; auto: boolean }) {
  const run = agentRunner(app).startRun(access, { agent: agent.id, task: fixTask(g, o.mode), documents: ids, dataset: report.data.dataset, ...(o.mode === 'propose' ? { autonomy: 'suggest' as const } : {}),
    ...(o.auto ? { trigger: 'schedule' as const } : {}), origin: { kind: 'goal', goalId: g.id, reportId: report.id, mode: o.mode } })
  store(app).setFix(report, run.id, { by: principalKey(access.principal) ?? 'unknown', at: nowIso(), documents: ids.length, ...(o.auto ? { auto: true } : {}) })
  app.activity.record({ action: 'ai.goal_fix_started', category: 'agents', projectId: agent.projectId, actor: access, target: { type: 'ai_goal', id: g.id, label: g.title },
    summary: `Started the fixes of the goal "${g.title}"${o.mode === 'act' ? '' : ' as proposals'} (${ids.length} document${ids.length === 1 ? '' : 's'})${o.auto ? ', by its mode' : ''}`,
    details: { agent: agent.slug, goal: g.id, report: report.id, runId: run.id, documents: ids, mode: o.mode, auto: o.auto } })
  return run
}

/**
 * TES-773: after an automatic check (schedule or event) found documents that miss the goal: the activity entry
 * ai.goal.issues_found, the goals that listen to goal.issues_found marked, and (mode propose or act) the fixes of the
 * first batch started as the person who set the mode. A failure to start is kept in the report (data.autoFix).
 */
function afterCheck(app: App, agent: AgentProfile, g: Goal, r: Report) {
  if (r.status !== 'ok' || !r.missing) return
  app.activity.record({ action: 'ai.goal.issues_found', category: 'agents', projectId: g.projectId, dataset: r.data.dataset, target: { type: 'ai_goal', id: g.id, label: g.title },
    summary: `The goal "${g.title}" of the ${agent.name} agent: ${r.missing} document${r.missing === 1 ? '' : 's'} miss it`,
    details: { agentId: agent.id, goalId: g.id, reportId: r.id, count: r.missing, title: g.title, mode: g.mode } })
  const others = listeningGoals(app, g.projectId).filter((x) => x.id !== g.id && x.events.includes('goal.issues_found')).map((x) => x.id)
  if (others.length) store(app).markPending(others, nowIso())
  if (g.mode === 'dry_run') return
  const note = (code: string, message: string) => { const cur = store(app).report(g.projectId, r.id); if (cur) store(app).setAutoFix(cur, { code, message }) }
  // One fix run of the goal at a time: a run of an earlier report that is still active holds the next.
  const active = store(app).reports(g.id, GOALS.reportsKept).some((x) => ['queued', 'running', 'waiting'].includes(fixRunOf(app, x)?.status ?? ''))
  if (active) return note('ai_goal_fix_active', 'The fixes of an earlier report are still running')
  const ref = parseRef(g.actBy)
  const access = ref ? refAccess(app, ref, g.projectId) : null
  if (!access) return note('ai_goal_owner_missing', 'The person who set the goal\'s mode can no longer start runs here: set the mode again')
  // A run of the goal's mode is the person's run: they must still be allowed to use AI (an automation's run is not).
  if (!can(access, 'ai:use') && !(access.principal.kind === 'user' && access.principal.user.isInstanceAdmin)) return note('ai_forbidden', 'The person who set the goal\'s mode may no longer use AI in this project')
  try {
    const project = app.project(g.projectId)
    const ds = app.dataset(project, r.data.dataset)
    const raw = app.store.load(ds)
    const ctx: Ctx = { project, ds, access }
    const ids = r.data.documents.map((d) => d.id).filter((id) => { const d: Doc | undefined = raw.get(`drafts.${id}`) ?? raw.get(id); return !!d && app.content.canRead(ctx, d) }).slice(0, batchOf(agent))
    if (!ids.length) return note('ai_goal_nothing_to_fix', 'None of the documents can be read as the person who set the mode')
    startFixes(app, access, agent, g, r, ids, { mode: g.mode, auto: true })
  } catch (e) {
    const ce = clientError(e, `goal ${g.id} fixes`)
    note(ce.code, ce.message)
  }
}

// ------------------------------------------------------------------------------------------------ events and the worker

/**
 * The commit listener (src/server/context.ts): a published document of a goal's types, or a new asset, marks the
 * goals of the dataset that listen to that event. After the commit; never fails the write.
 */
export function installAiGoals(app: App) {
  app.content.listen({ name: 'ai-goals', drafts: true, inTransaction: false, run: (ctx, write, events) => {
    const goals = listeningGoals(app, ctx.project.id)
    if (!goals.length || !moduleEnabled(app, 'agents', ctx.project.id)) return
    const published = events.filter((e) => e.op === 'published' && !ASSET_TYPES.has(String(e.doc._type))).map((e) => String(e.doc._type))
    const uploaded = write.upserts.some((d) => ASSET_TYPES.has(String(d._type)) && !(write.previous?.get(d._id)))
    // TES-773: a new submission of a form type (as the automations' form.submitted trigger sees it).
    const kinds = (write as { kinds?: Map<string, string> }).kinds
    const submitted = write.upserts.filter((d) => kinds?.get(d._id) === 'submit' && !write.previous?.get(d._id)).map((d) => String(d._type))
    if (!published.length && !uploaded && !submitted.length) return
    const ids = goals.filter((g) => {
      if ((g.dataset ?? ctx.project.settings.defaultDataset) !== ctx.ds.name) return false
      if (write.agent?.agentId === g.agentId) return false // its own writes never wake it
      const types = g.spec.types
      return (g.events.includes('document.published') && published.some((t) => !types?.length || types.includes(t)))
        || (g.events.includes('asset.uploaded') && uploaded)
        || (g.events.includes('form.submitted') && submitted.some((t) => !types?.length || types.includes(t)))
    }).map((g) => g.id)
    if (ids.length) store(app).markPending(ids, nowIso())
  } })
}

/** One pass of the worker: check the due goals (each claimed by one process). Returns the reports it wrote. */
export function goalTick(app: App, now = Date.now()): Report[] {
  const out: Report[] = []
  const st = store(app)
  const at = new Date(now).toISOString()
  for (const g of st.due(at, new Date(now - GOALS.minGapMs).toISOString(), GOALS.perTick)) {
    let next: string | null = null
    try { next = nextCheck(g.schedule, now) } catch { next = null }
    if (!st.claim(g, next, at)) continue // another process took it
    const project = app.admin.project(g.projectId)
    if (!project || project.archivedAt || app.admin.suspendedOrganization(project.id)) continue
    const agent = agentOfProject(app, g.projectId, g.agentId)
    // Skipped (moved on to its next time without a report) while the agent is off or a switch stops agents.
    if (!agent || agent.kind !== 'custom' || !agent.enabled || agentsStopped(app, g.projectId)) continue
    const trigger: GoalTrigger = g.nextCheckAt && g.nextCheckAt <= at ? 'schedule' : 'event'
    try {
      const r = checkGoal(app, agent, g, trigger)
      out.push(r)
      afterCheck(app, agent, g, r) // TES-773
    } catch (e) { console.error(`[separe] goal ${g.id} check failed:`, (e as Error).message) }
  }
  return out
}

/** Start the worker (main.ts). */
export function startAiGoalChecks(app: App): () => void {
  return app.jobs.every('ai-goal-checks', { intervalMs: GOALS.tickMs, firstMs: 30_000, module: 'agents', run: () => { goalTick(app) } })
}

/** An agent of the project by id or slug, for the routes (404 ai_agent_not_found). */
export const agentForGoals = (app: App, access: Access, id: string) => getAgent(app, access.projectId, id)
