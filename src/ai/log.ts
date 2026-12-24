// 0.37 (TES-372): the AI log: every LLM call of a project in `ai_calls`
// (000_baseline.sql), its request and response in `ai_call_bodies`, totals for usage pages and budgets, and
// the retention job (settings.ai.logRetentionDays). SQLite or Postgres: one SQL text in the SQLite dialect.
import type { DatabaseSync } from 'node:sqlite'
import type { App } from '../server/context.ts'
import type { Access, Principal } from '../auth/permissions.ts'
import { personOf } from '../auth/permissions.ts'
import type { LlmUsage } from './provider.ts'
import { actorOf } from '../activity/log.ts'
import { currentRequest } from '../identity/request.ts'
import { newId, nowIso } from '../lib/ids.ts'
import { stmt } from '../store/sqlite/db.ts'
import { likeEscape, LIKE_ESCAPE } from '../store/like.ts'
import { NONE, filtersSql, invalidFilterValue, numRange, rangeHint, rangeSql, type FilterGrammar, type Filters, type SqlDim, type SqlTerm } from '../lib/filters.ts'
import { normalizeAiSettings, readProjectAiSettings } from './settings.ts'
import { agentNameOf } from './agents.ts' // TES-966
import { ORGANIZATION_SETUP_ERROR, SETUP_CAUSES, SETUP_ERROR } from './provider-errors.ts'
import type { AiPayer } from './connection.ts'
import { isObj, parseJsonColumn } from '../lib/json.ts'
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

/** TES-517 (C5), TES-551: `saved_action` is a run of a saved AI action (src/ai/saved-actions.ts). TES-457: `transcribe` is speech to text (src/media/transcribe.ts). */
export type AiFeature = 'action' | 'assistant' | 'translate' | 'automation' | 'plugin' | 'saved_action' | 'transcribe' | /** TES-551 (M2): custom agents' background runs */ 'agent' | /** TES-551 (M5): the LLM judge of evals */ 'eval' | /** TES-819 (4): the AI summary of a digest (src/digest/summary.ts) */ 'digest'
export type AiCallStatus = 'ok' | 'error' | 'refused' | 'budget'
export const AI_CALL_STATUSES: AiCallStatus[] = ['ok', 'error', 'refused', 'budget']

/** One row of the AI log (the columns of decision 4b). Everything but projectId, feature and status is optional. */
export interface AiCallRecord {
  /** TES-781: null for a call of the instance-scope assistant (no project; Server admin › AI shows it as the server's). */
  projectId: string | null
  /** TES-819: the organization of a call without a project (an organization digest's summary); else the project's. */
  organizationId?: string | null
  /** The caller; the principal columns are taken from it (or from `principal`). */
  access?: Access | null
  /** The principal, when there is no Access (a string: an id of a system actor, e.g. "automation:<id>"). */
  principal?: Principal | string | null
  /** Overrides the actor label (e.g. "Alice via AI"). */
  principalLabel?: string | null
  feature: AiFeature | `plugin:${string}`
  /** The plugin that made the call (feature "plugin"; the feature is logged as plugin:<name>). */
  plugin?: string | null
  dataset?: string | null
  conversationId?: string | null
  messageId?: string | null
  automationRunId?: string | null
  /** TES-551: the agent, run and step of the call (agent runs; the assistant's turns are runs). */
  agentId?: string | null
  runId?: string | null
  stepSeq?: number | null
  /** The provider kind that answered (anthropic, openai, openrouter, ollama, ollama-cloud, openai-compatible, …). */
  provider?: string | null
  /** The Server admin › AI connection id that answered. */
  connectionId?: string | null
  /** TES-864: "organization" when the organization's connection answered (its money); left out or null: the server's. */
  paidBy?: AiPayer
  /** TES-864: the organization whose connection answered; else the project's (a call can end after its project moved away). */
  payerId?: string | null
  modelRequested?: string | null
  modelAnswered?: string | null
  /** True when a fallback answered (default: the answering model differs from the requested one). */
  fallback?: boolean
  usage?: (LlmUsage & { cachedTokens?: number }) | null
  latencyMs?: number | null
  status: AiCallStatus
  errorCode?: string | null
  errorMessage?: string | null
  /** Default: the X-Request-Id of the current request. */
  requestId?: string | null
  /** Small facts (action name, documents, image count); never prompt text. */
  details?: Record<string, unknown> | null
  /** Request and response: { system, messages, tools, response, … }. Capped at 256 KB; secrets are redacted. */
  bodies?: Record<string, unknown> | null
  ts?: string
}

export interface AiCall {
  /** TES-781: null for a call outside every project (the instance-scope assistant). */
  id: string; ts: string; projectId: string | null; organizationId: string | null; dataset: string | null
  principal: { kind: string; id: string | null; label: string | null; userId: string | null }
  feature: string; plugin: string | null; conversationId: string | null; messageId: string | null; automationRunId: string | null
  /** TES-551 */
  agentId: string | null; runId: string | null; stepSeq: number | null
  provider: string | null; connectionId: string | null; /** TES-864 */ paidBy: 'organization' | 'instance'; modelRequested: string | null; modelAnswered: string | null; fallback: boolean
  tokens: { input: number; output: number; cached: number }; costUsd: number | null; latencyMs: number | null
  status: AiCallStatus; errorCode: string | null; errorMessage: string | null; requestId: string | null
  details: Record<string, unknown> | null; hasBody: boolean
}

/**
 * The cost of a call: what the provider reported (OpenRouter) or the price of the model in Server admin › AI gave (the chain
 * fills `costUsd`), else null: unknown.
 */
export function costOfUsage(u: LlmUsage | null | undefined): number | null {
  return typeof u?.costUsd === 'number' && Number.isFinite(u.costUsd) ? u.costUsd : null
}

export const MAX_BODY_BYTES = 256 * 1024
const db = (app: App): DatabaseSync => app.admin.db
type Row = Record<string, any>
const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v))

// ------------------------------------------------------------------------------------------------ bodies
const SECRET_KEYS = /^(authorization|x-api-key|api[-_]?key|apikey|secret|password|token|access[-_]?token|refresh[-_]?token|cookie|set-cookie)$/i
const SECRET_VALUES = [/\bsk-[A-Za-z0-9_-]{12,}/g, /\bsk-ant-[A-Za-z0-9_-]{12,}/g, /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/g, /\bts[tuog]_[A-Za-z0-9_-]{12,}/g]

/** Redact secrets and images: keys named like secrets, key-shaped strings, and base64 image data (type and size kept). */
function scrub(v: unknown, depth = 0): unknown {
  if (depth > 40) return '[too deep]'
  if (typeof v === 'string') { let s = v; for (const re of SECRET_VALUES) s = s.replace(re, '[redacted]'); return s }
  if (Array.isArray(v)) return v.map((x) => scrub(x, depth + 1))
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    // An image ({ mediaType, data } or an OpenAI image_url data URL) is logged as its type and size.
    if (typeof o.mediaType === 'string' && typeof o.data === 'string') return { mediaType: o.mediaType, bytes: Math.floor(o.data.length * 3 / 4), data: '[image omitted]' }
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(o)) {
      if (SECRET_KEYS.test(k) && typeof x === 'string') { out[k] = '[redacted]'; continue }
      if (typeof x === 'string' && /^data:[a-z]+\/[a-z0-9.+-]+;base64,/i.test(x)) { out[k] = `[${x.slice(5, x.indexOf(';'))} data URL omitted, ${x.length} characters]`; continue }
      out[k] = scrub(x, depth + 1)
    }
    return out
  }
  return v
}

/** Shorten long strings (longest first) until the JSON fits; as a last resort keep the head of the JSON text. */
function capBody(body: unknown): { text: string; truncated: boolean } {
  let text = JSON.stringify(body) ?? 'null'
  if (Buffer.byteLength(text) <= MAX_BODY_BYTES) return { text, truncated: false }
  for (let limit = 64 * 1024; limit >= 256; limit = Math.floor(limit / 2)) {
    const cut = (v: unknown): unknown => typeof v === 'string' && v.length > limit ? `${v.slice(0, limit)}…[truncated ${v.length - limit} characters]`
      : Array.isArray(v) ? v.map(cut) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cut(x)])) : v
    text = JSON.stringify(cut(body))
    if (Buffer.byteLength(text) <= MAX_BODY_BYTES) return { text, truncated: true }
  }
  return { text: JSON.stringify({ truncated: true, head: text.slice(0, MAX_BODY_BYTES / 2) + '…[truncated]' }), truncated: true }
}

// ------------------------------------------------------------------------------------------------ writing
/** Who made a call, as the log stores it. */
function principalColumns(e: AiCallRecord): { kind: string; id: string | null; label: string | null; userId: string | null } {
  if (e.access?.agent?.via === 'automation') {
    return { kind: 'automation', id: e.access.agent.automation ?? e.access.author, label: e.principalLabel ?? e.access.agent.label ?? 'Automation', userId: null }
  }
  const p = e.access?.principal ?? (typeof e.principal === 'object' ? e.principal : null)
  if (p) {
    const a = actorOf((e.access ?? p) as never)
    return { kind: e.feature.startsWith('plugin') && a.kind === 'system' ? 'plugin' : a.kind, id: a.id, label: e.principalLabel ?? a.label, userId: personOf({ principal: p }) ?? (e.access?.agent?.userId ?? null) }
  }
  if (typeof e.principal === 'string') return { kind: e.principal.split(':')[0] || 'system', id: e.principal, label: e.principalLabel ?? null, userId: null }
  return { kind: 'system', id: null, label: e.principalLabel ?? null, userId: null }
}

// Calls are listed newest first by timestamp. Two calls in the same millisecond used to come back in random order
// (the id breaks the tie and ids are random), so this process never writes the same timestamp twice.
let lastTs = ''
function monotonicTs(): string {
  let t = nowIso()
  if (t <= lastTs) t = new Date(Date.parse(lastTs) + 1).toISOString()
  lastTs = t
  return t
}

/** Write one row of the AI log (and its body). Returns the call id. Never throws: logging must not break a call. */
export function recordAiUsage(app: App, e: AiCallRecord): string {
  const id = newId('aic')
  try {
    const ts = e.ts ?? monotonicTs()
    const who = principalColumns(e)
    const feature = e.feature === 'plugin' && e.plugin ? `plugin:${e.plugin}` : e.feature
    const plugin = e.plugin ?? (feature.startsWith('plugin:') ? feature.slice(7) : null)
    const u = e.usage ?? null
    const cost = e.status === 'ok' || e.status === 'error' ? costOfUsage(u) : null
    const fallback = e.fallback ?? (!!e.modelAnswered && !!e.modelRequested && e.modelAnswered !== e.modelRequested && !e.modelAnswered.startsWith(e.modelRequested))
    const requestId = e.requestId === undefined ? currentRequest().meta?.().requestId ?? null : e.requestId
    const organizationId = e.paidBy && e.payerId ? e.payerId : e.projectId ? app.admin.project(e.projectId)?.organizationId ?? null : e.organizationId ?? null
    stmt(db(app), `INSERT INTO ai_calls (id, ts, project_id, organization_id, dataset, principal_kind, principal_id, principal_label, user_id, feature, plugin,
      conversation_id, message_id, automation_run_id, provider, connection_id, model_requested, model_answered, fallback, tokens_in, tokens_out, tokens_cached,
      cost_usd, latency_ms, status, error_code, error_message, request_id, details, agent_id, run_id, step_seq, paid_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, ts, e.projectId, organizationId, e.dataset ?? null, who.kind, who.id, who.label, who.userId, feature, plugin,
      e.conversationId ?? null, e.messageId ?? null, e.automationRunId ?? null, e.provider ?? null, e.connectionId ?? null, e.modelRequested ?? null, e.modelAnswered ?? null,
      fallback ? 1 : 0, Math.max(0, Math.round(u?.inputTokens ?? 0)), Math.max(0, Math.round(u?.outputTokens ?? 0)), Math.max(0, Math.round(u?.cachedTokens ?? 0)),
      cost, e.latencyMs === undefined || e.latencyMs === null ? null : Math.round(e.latencyMs), e.status, e.errorCode ?? null, e.errorMessage ? e.errorMessage.slice(0, 1000) : null,
      requestId, e.details && Object.keys(e.details).length ? JSON.stringify(scrub(e.details)) : null, e.agentId ?? null, e.runId ?? null, e.stepSeq ?? null, e.paidBy ?? null)
    if (e.bodies) {
      const { text, truncated } = capBody(scrub(e.bodies))
      stmt(db(app), 'INSERT INTO ai_call_bodies (call_id, project_id, ts, body, bytes, truncated) VALUES (?,?,?,?,?,?)').run(id, e.projectId, ts, text, Buffer.byteLength(text), truncated ? 1 : 0)
    }
  } catch (err) {
    console.error('[separe] AI log write failed:', (err as Error).message)
  }
  return id
}

// ------------------------------------------------------------------------------------------------ reading
const toCall = (r: Row): AiCall => ({
  id: r.id, ts: r.ts, projectId: r.project_id ?? null, organizationId: r.organization_id ?? null, dataset: r.dataset ?? null,
  principal: { kind: r.principal_kind, id: r.principal_id ?? null, label: r.principal_label ?? null, userId: r.user_id ?? null },
  feature: r.feature, plugin: r.plugin ?? null, conversationId: r.conversation_id ?? null, messageId: r.message_id ?? null, automationRunId: r.automation_run_id ?? null,
  agentId: r.agent_id ?? null, runId: r.run_id ?? null, stepSeq: r.step_seq === null || r.step_seq === undefined ? null : Number(r.step_seq),
  provider: r.provider ?? null, connectionId: r.connection_id ?? null, paidBy: r.paid_by === 'organization' ? 'organization' : 'instance', modelRequested: r.model_requested ?? null, modelAnswered: r.model_answered ?? null, fallback: !!num(r.fallback),
  tokens: { input: num(r.tokens_in), output: num(r.tokens_out), cached: num(r.tokens_cached) }, costUsd: r.cost_usd === null || r.cost_usd === undefined ? null : Number(r.cost_usd),
  latencyMs: r.latency_ms === null || r.latency_ms === undefined ? null : Number(r.latency_ms), status: r.status, errorCode: r.error_code ?? null, errorMessage: r.error_message ?? null,
  requestId: r.request_id ?? null, details: parseJsonColumn<Record<string, unknown> | null>(r.details, null), hasBody: !!num(r.has_body),
})

/**
 * The dimensions of the AI log in the one filter grammar (src/lib/filters.ts): `<dim>=a,b`, `not.<dim>=…`, `(none)` for
 * no value, number ranges `a..b` for cost (USD) and latency (ms), and `q` for text. `project` only on the instance
 * routes: `(none)` there is the server's own calls (no project).
 */
export const AI_CALL_DIMS = ['project', 'feature', 'model', 'provider', 'user', 'agent', 'status', 'cost', 'latency', 'q'] as const
export type AiCallDim = (typeof AI_CALL_DIMS)[number]
/** The dimensions with values to suggest (facets); cost, latency and q take typed values. */
export const AI_FACET_DIMS = ['project', 'feature', 'model', 'provider', 'user', 'agent', 'status'] as const
export type AiFacetDim = (typeof AI_FACET_DIMS)[number]
/** Sort keys of the call list (default `time`, newest first). */
export const AI_CALL_SORTS = ['time', 'cost', 'latency', 'tokens'] as const
export type AiCallSort = (typeof AI_CALL_SORTS)[number]

/** Filters of the call list and the usage totals. `projectId` null = every project (instance views). */
export interface AiCallFilter {
  projectId?: string | null
  from?: string | null
  to?: string | null
  /** The dimension filters (feature, model, provider, user, agent, status, cost, latency, q; project on the instance). */
  dims?: Filters<AiCallDim>
  /** In-process shorthands of `dims` (one value each): `{ feature: 'translate' }`, `{ user: id }`. */
  feature?: string | null
  user?: string | null
  conversationId?: string | null
  /** An automation run or an agent run (run_…). */
  runId?: string | null
  /** false: the reader may not change the server's AI settings, so a text search does not match those causes. */
  causes?: boolean
}
/** The dimension filters of `f` with its shorthands folded in. */
const dimsOf = (f: AiCallFilter): Filters<AiCallDim> => ({
  ...f.dims,
  ...(f.feature ? { feature: { in: [f.feature], not: [] } } : {}),
  ...(f.user ? { user: { in: [f.user], not: [] } } : {}),
})

const nn = (col: string) => `COALESCE(${col}, '')`
/** Where each dimension is in ai_calls, and the values tested in their own way (every term is true or false, never NULL). */
const AI_DIM_SQL: Record<AiCallDim, SqlDim> = {
  project: { col: 'c.project_id' },
  feature: { col: 'c.feature', term: (v) => (v === 'plugin' ? { sql: "c.feature LIKE 'plugin:%'", nullSafe: true } : undefined) },
  model: { col: 'COALESCE(c.model_answered, c.model_requested)', term: (v) => (v === NONE ? undefined
    : { sql: `(${nn('c.model_answered')} = ? OR ${nn('c.model_requested')} = ? OR ${nn('c.connection_id')} || '/' || ${nn('c.model_answered')} = ?)`, args: [v, v, v], nullSafe: true }) },
  provider: { col: 'c.provider' },
  // A user id, principal id or (part of) the caller's label.
  user: { col: 'COALESCE(c.user_id, c.principal_id)', term: (v) => (v === NONE ? undefined
    : { sql: `(${nn('c.user_id')} = ? OR ${nn('c.principal_id')} = ? OR ${nn('c.principal_label')} LIKE ? ${LIKE_ESCAPE})`, args: [v, v, `%${likeEscape(v)}%`], nullSafe: true }) },
  agent: { col: 'c.agent_id' },
  status: { col: 'c.status' },
  cost: { col: 'c.cost_usd', term: (v) => rangeOf('c.cost_usd', v) },
  latency: { col: 'c.latency_ms', term: (v) => rangeOf('c.latency_ms', v) },
  // Text in the call's metadata (never in the prompt or response: readers of the log without admin do not see those).
  q: textDim('c.error_code', 'c.error_message'),
}
function textDim(code: string, message: string): SqlDim {
  const cols = ['c.id', 'c.feature', 'c.principal_label', 'c.model_answered', 'c.model_requested', 'c.provider', code, message, 'c.request_id', 'c.conversation_id', 'c.run_id']
  return { col: 'c.id', term: (v) => ({ sql: `(${cols.map((x) => `${nn(x)} LIKE ? ${LIKE_ESCAPE}`).join(' OR ')})`, args: cols.map(() => `%${likeEscape(v)}%`), nullSafe: true }) }
}
// TES-934: a cause about the server's account (the key, the credit, the model) is for instance admins. A project's
// administrators read "needs attention from an administrator" in their log, and searching it does not tell more.
const isCause = `c.error_code IN (${SETUP_CAUSES.map((x) => `'${x}'`).join(', ')})`
const Q_WITHOUT_CAUSES = textDim(`CASE WHEN ${isCause} THEN '${SETUP_ERROR.code}' ELSE c.error_code END`, `CASE WHEN ${isCause} THEN '${SETUP_ERROR.message}' ELSE c.error_message END`)
/** A call as somebody who may not change the AI settings reads it. */
export const withoutCause = (c: AiCall): AiCall => (SETUP_CAUSES.includes(c.errorCode ?? '') ? { ...c, errorCode: SETUP_ERROR.code, errorMessage: (c.paidBy === 'organization' ? ORGANIZATION_SETUP_ERROR : SETUP_ERROR).message } : c)

/** A number range on a nullable column: a call without the value (an unknown cost) is outside every range. */
const rangeOf = (col: string, v: string): SqlTerm => {
  const t = rangeSql(col, numRange(v)!)
  return { ...t, sql: `(${col} IS NOT NULL AND ${t.sql})`, nullSafe: true }
}

/** The grammar of the AI log's dimensions: statuses are a closed set, cost and latency are ranges. */
export const AI_CALL_GRAMMAR: FilterGrammar<AiCallDim> = {
  dims: AI_CALL_DIMS,
  check(dim, v) {
    if (dim === 'status' && !(AI_CALL_STATUSES as string[]).includes(v)) throw invalidFilterValue(dim, v, `status is one of ${AI_CALL_STATUSES.join(', ')} (comma-separated)`)
    if ((dim === 'cost' || dim === 'latency') && !numRange(v)) throw invalidFilterValue(dim, v, rangeHint(dim, dim === 'cost' ? 'US dollars' : 'milliseconds'))
    return v
  },
}

function where(f: AiCallFilter): { sql: string; params: unknown[] } {
  const w: string[] = []
  const p: unknown[] = []
  if (f.projectId) { w.push('c.project_id = ?'); p.push(f.projectId) }
  else w.push(notInTrash('c.project_id'))
  if (f.from) { w.push('c.ts >= ?'); p.push(f.from) }
  if (f.to) { w.push('c.ts <= ?'); p.push(f.to) }
  if (f.conversationId) { w.push('c.conversation_id = ?'); p.push(f.conversationId) }
  if (f.runId) { w.push('(c.run_id = ? OR c.automation_run_id = ?)'); p.push(f.runId, f.runId) }
  const d = filtersSql(dimsOf(f), AI_CALL_DIMS, (dim) => (dim === 'q' && f.causes === false ? Q_WITHOUT_CAUSES : AI_DIM_SQL[dim]), { nullable: true })
  w.push(...d.w); p.push(...d.a)
  return { sql: w.length ? `WHERE ${w.join(' AND ')}` : '', params: p }
}

/** ORDER BY of a sort: unknown values (no cost, no latency) last in both directions, then the newest first. */
function orderBy(sort: AiCallSort, order: 'asc' | 'desc'): string {
  const dir = order === 'asc' ? 'ASC' : 'DESC'
  if (sort === 'cost') return `(c.cost_usd IS NULL) ASC, c.cost_usd ${dir}, c.ts DESC, c.id DESC`
  if (sort === 'latency') return `(c.latency_ms IS NULL) ASC, c.latency_ms ${dir}, c.ts DESC, c.id DESC`
  if (sort === 'tokens') return `(c.tokens_in + c.tokens_out) ${dir}, c.ts DESC, c.id DESC`
  return `c.ts ${dir}, c.id ${dir}`
}

export function listAiCalls(app: App, f: AiCallFilter, page: { page: number; pageSize: number; sort?: AiCallSort; order?: 'asc' | 'desc' }): { calls: AiCall[]; total: number; page: number; pageSize: number; pages: number; sort: AiCallSort; order: 'asc' | 'desc' } {
  const { sql, params } = where(f)
  const sort = page.sort ?? 'time'
  const order = page.order ?? 'desc'
  const total = num((stmt(db(app), `SELECT COUNT(*) AS n FROM ai_calls c ${sql}`).get(...(params as never[])) as Row | undefined)?.n)
  const rows = stmt(db(app), `SELECT c.*, CASE WHEN b.call_id IS NULL THEN 0 ELSE 1 END AS has_body FROM ai_calls c LEFT JOIN ai_call_bodies b ON b.call_id = c.id ${sql} ORDER BY ${orderBy(sort, order)} LIMIT ? OFFSET ?`)
    .all(...(params as never[]), page.pageSize, (page.page - 1) * page.pageSize) as Row[]
  return { calls: rows.map(toCall), total, page: page.page, pageSize: page.pageSize, pages: Math.max(1, Math.ceil(total / page.pageSize)), sort, order }
}

/** One suggested value of a dimension: the value to filter by, how it reads (projects, people, agents) and its calls. */
export interface AiFacetValue { value: string; label: string | null; count: number; kind?: string | null }

/**
 * The values of the facet dimensions with their number of calls, each under the other filters (a dimension's own filter
 * is left out, so more of its values can be picked). `(none)` stands for no value: the server's own calls (project),
 * calls without a model, provider or agent.
 */
export function aiCallFacets(app: App, f: AiCallFilter, dims: readonly AiFacetDim[], limit: number): { facets: Partial<Record<AiFacetDim, AiFacetValue[]>>; total: number } {
  const facets: Partial<Record<AiFacetDim, AiFacetValue[]>> = {}
  const expr: Record<AiFacetDim, string> = {
    project: nn('c.project_id'), feature: 'c.feature', model: "COALESCE(c.model_answered, c.model_requested, '')", provider: nn('c.provider'),
    user: "COALESCE(c.user_id, c.principal_id, '')", agent: nn('c.agent_id'), status: 'c.status',
  }
  for (const dim of dims) {
    const { sql, params } = where({ ...f, feature: null, user: null, dims: { ...dimsOf(f), [dim]: undefined } })
    const extra = dim === 'user' ? ', MAX(c.principal_kind) AS kind, MAX(c.principal_label) AS label' : ''
    const rows = stmt(db(app), `SELECT ${expr[dim]} AS k, COUNT(*) AS n${extra} FROM ai_calls c ${sql} GROUP BY ${expr[dim]} ORDER BY n DESC, k ASC LIMIT ${Math.max(1, Math.min(100, limit))}`).all(...(params as never[])) as Row[]
    facets[dim] = rows.map((r) => {
      const value = (r.k as string) || NONE
      const label = value === NONE ? (dim === 'project' ? 'Server' : null)
        : dim === 'project' ? app.admin.project(value)?.name ?? null
        : dim === 'agent' ? nameOfAgent(stmt(db(app), 'SELECT slug, name, kind FROM ai_agents WHERE id = ?').get(value) as Row | undefined)
        : dim === 'user' ? (r.label ?? null) : null
      return { value, label, count: num(r.n), ...(dim === 'user' ? { kind: r.kind ?? null } : {}) }
    })
  }
  const { sql, params } = where(f)
  return { facets, total: num((stmt(db(app), `SELECT COUNT(*) AS n FROM ai_calls c ${sql}`).get(...(params as never[])) as Row | undefined)?.n) }
}

export function getAiCall(app: App, id: string): AiCall | null {
  const r = stmt(db(app), 'SELECT c.*, CASE WHEN b.call_id IS NULL THEN 0 ELSE 1 END AS has_body FROM ai_calls c LEFT JOIN ai_call_bodies b ON b.call_id = c.id WHERE c.id = ?').get(id) as Row | undefined
  return r ? toCall(r) : null
}

/** `causes: false` leaves out what a failed call tells about the server's account: the cause and the provider's own words (TES-934). */
export function getAiCallBody(app: App, id: string, o: { causes?: boolean } = {}): { body: unknown; bytes: number; truncated: boolean } | null {
  const r = stmt(db(app), 'SELECT body, bytes, truncated FROM ai_call_bodies WHERE call_id = ?').get(id) as Row | undefined
  const body = r ? parseJsonColumn<unknown | null>(r.body, null) ?? r.body : null
  const response = isObj(body) && isObj(body.response) ? body.response : null
  if (o.causes === false && response && isObj(response.error)) {
    const e = response.error
    delete e.answer
    if (SETUP_CAUSES.includes(String(e.code))) { e.code = SETUP_ERROR.code; e.message = SETUP_ERROR.message }
    if (Array.isArray(e.attempts)) for (const x of e.attempts) if (isObj(x) && SETUP_CAUSES.includes(String(x.code))) { x.code = SETUP_ERROR.code; x.message = SETUP_ERROR.message }
  }
  return r ? { body, bytes: num(r.bytes), truncated: !!num(r.truncated) } : null
}

/** TES-772: what each model call of a run cost, by its step (the run timeline): cost, tokens and latency of the calls with a step. */
export function callsOfRun(app: App, runId: string): Map<number, { costUsd: number | null; tokensIn: number; tokensOut: number; tokensCached: number; latencyMs: number | null }> {
  const rows = stmt(db(app), 'SELECT step_seq, cost_usd, tokens_in, tokens_out, tokens_cached, latency_ms FROM ai_calls WHERE run_id = ? AND step_seq IS NOT NULL').all(runId) as Row[]
  const out = new Map<number, { costUsd: number | null; tokensIn: number; tokensOut: number; tokensCached: number; latencyMs: number | null }>()
  for (const r of rows) {
    const seq = Number(r.step_seq)
    const cur = out.get(seq)
    const cost = r.cost_usd === null || r.cost_usd === undefined ? null : Number(r.cost_usd)
    out.set(seq, { costUsd: cur ? (cur.costUsd ?? 0) + (cost ?? 0) : cost, tokensIn: (cur?.tokensIn ?? 0) + num(r.tokens_in), tokensOut: (cur?.tokensOut ?? 0) + num(r.tokens_out),
      tokensCached: (cur?.tokensCached ?? 0) + num(r.tokens_cached), latencyMs: r.latency_ms === null || r.latency_ms === undefined ? cur?.latencyMs ?? null : Number(r.latency_ms) })
  }
  return out
}

/** TES-864: the calls one payer paid for: the organization, or (null) the server. */
const paidBySql = (payer: AiPayer) => (payer === 'organization' ? "paid_by = 'organization'" : 'paid_by IS NULL')

/** What a project spent since `since` (ISO) of one payer's money: the sum of cost_usd, and the number of calls (refused ones excluded). */
export function spendSince(app: App, projectId: string, since: string, payer: AiPayer): { usd: number; calls: number } {
  const r = stmt(db(app), `SELECT COALESCE(SUM(cost_usd), 0) AS usd, COUNT(*) AS n FROM ai_calls WHERE project_id = ? AND ts >= ? AND status <> 'refused' AND status <> 'budget' AND ${paidBySql(payer)}`).get(projectId, since) as Row | undefined
  return { usd: Math.round(num(r?.usd) * 1e6) / 1e6, calls: num(r?.n) }
}

/** TES-864: what an organization's own connection spent since `since`: every call it paid for, whichever project (also one in the trash or moved away) or digest made it. */
export function organizationSpendSince(app: App, organizationId: string, since: string): { usd: number; calls: number } {
  const r = stmt(db(app), `SELECT COALESCE(SUM(cost_usd), 0) AS usd, COUNT(*) AS n FROM ai_calls WHERE organization_id = ? AND ${paidBySql('organization')} AND ts >= ? AND status <> 'refused' AND status <> 'budget'`).get(organizationId, since) as Row | undefined
  return { usd: Math.round(num(r?.usd) * 1e6) / 1e6, calls: num(r?.n) }
}

/** Every project's spend since `since` (the instance views); with `payer`, of that payer's money only. */
export function spendByProjectSince(app: App, since: string, payer?: AiPayer): Map<string, { usd: number; calls: number }> {
  const rows = stmt(db(app), `SELECT project_id, COALESCE(SUM(cost_usd), 0) AS usd, COUNT(*) AS n FROM ai_calls WHERE ts >= ? AND status <> 'refused' AND status <> 'budget'${payer === undefined ? '' : ` AND ${paidBySql(payer)}`} AND ${notInTrash()} GROUP BY project_id`).all(since) as Row[]
  return new Map(rows.map((r) => [r.project_id as string, { usd: Math.round(num(r.usd) * 1e6) / 1e6, calls: num(r.n) }]))
}

const totalsSql = `COUNT(*) AS calls, COALESCE(SUM(c.tokens_in), 0) AS tin, COALESCE(SUM(c.tokens_out), 0) AS tout, COALESCE(SUM(c.tokens_cached), 0) AS tcached,
  COALESCE(SUM(c.cost_usd), 0) AS usd, SUM(CASE WHEN c.status = 'error' THEN 1 ELSE 0 END) AS errors,
  SUM(CASE WHEN c.status = 'refused' OR c.status = 'budget' THEN 1 ELSE 0 END) AS refused, COALESCE(SUM(c.latency_ms), 0) AS latency`
const totalsOf = (r: Row | undefined) => {
  const calls = num(r?.calls)
  const answered = calls - num(r?.refused)
  return { calls, tokensIn: num(r?.tin), tokensOut: num(r?.tout), tokensCached: num(r?.tcached), costUsd: Math.round(num(r?.usd) * 1e8) / 1e8, errors: num(r?.errors), refused: num(r?.refused),
    avgLatencyMs: answered > 0 ? Math.round(num(r?.latency) / answered) : null }
}

/** A period of 72 hours or less also has its totals by hour (a day's bars say little about the last 24 hours). */
const HOURLY_SPAN = 72 * 3_600_000

/**
 * Totals for a period: overall and by day, model, feature, user, conversation and project (instance views). `compare`
 * (another period, usually the one of the same length before) adds that period's totals under the same filters, and
 * a period of 72 hours or less adds `byHour`.
 */
export function aiUsage(app: App, f: AiCallFilter, opts: { compare?: { from: string; to: string; label: string } | null; now?: number } = {}) {
  const { sql, params } = where(f)
  const span = f.from ? (f.to ? Date.parse(f.to) : opts.now ?? Date.now()) - Date.parse(f.from) : Infinity
  const byHour = span <= HOURLY_SPAN
    ? (stmt(db(app), `SELECT substr(c.ts, 1, 13) AS k, ${totalsSql} FROM ai_calls c ${sql} GROUP BY substr(c.ts, 1, 13) ORDER BY k`).all(...(params as never[])) as Row[]).map((r) => ({ hour: `${r.k}:00:00Z`, ...totalsOf(r) }))
    : undefined
  const prev = opts.compare ? where({ ...f, from: opts.compare.from, to: opts.compare.to }) : null
  const previous = prev && opts.compare
    ? { from: opts.compare.from, to: opts.compare.to, label: opts.compare.label, total: totalsOf(stmt(db(app), `SELECT ${totalsSql} FROM ai_calls c ${prev.sql}`).get(...(prev.params as never[])) as Row | undefined) }
    : undefined
  const group = (expr: string, limit = 100) => (stmt(db(app), `SELECT ${expr} AS k, ${totalsSql} FROM ai_calls c ${sql} GROUP BY ${expr} ORDER BY usd DESC, calls DESC LIMIT ${limit}`).all(...(params as never[])) as Row[])
  const total = totalsOf(stmt(db(app), `SELECT ${totalsSql} FROM ai_calls c ${sql}`).get(...(params as never[])) as Row | undefined)
  const byDay = (stmt(db(app), `SELECT substr(c.ts, 1, 10) AS k, ${totalsSql} FROM ai_calls c ${sql} GROUP BY substr(c.ts, 1, 10) ORDER BY k`).all(...(params as never[])) as Row[])
    .map((r) => ({ day: r.k as string, ...totalsOf(r) }))
  const byModel = group("COALESCE(c.model_answered, c.model_requested, '')").map((r) => ({ model: (r.k as string) || null, ...totalsOf(r) }))
  const byFeature = group('c.feature').map((r) => ({ feature: r.k as string, ...totalsOf(r) }))
  const users = stmt(db(app), `SELECT COALESCE(c.user_id, c.principal_id, '') AS k, MAX(c.principal_kind) AS kind, MAX(c.principal_label) AS label, ${totalsSql} FROM ai_calls c ${sql}
    GROUP BY COALESCE(c.user_id, c.principal_id, '') ORDER BY usd DESC, calls DESC LIMIT 100`).all(...(params as never[])) as Row[]
  const byUser = users.map((r) => ({ id: (r.k as string) || null, kind: r.kind ?? null, label: r.label ?? null, ...totalsOf(r) }))
  const conv = where({ ...f })
  const byConversation = (stmt(db(app), `SELECT c.conversation_id AS k, MAX(c.principal_label) AS label, MIN(c.ts) AS first, MAX(c.ts) AS last, ${totalsSql} FROM ai_calls c
    ${conv.sql ? `${conv.sql} AND` : 'WHERE'} c.conversation_id IS NOT NULL GROUP BY c.conversation_id ORDER BY last DESC LIMIT 100`).all(...(conv.params as never[])) as Row[])
    .map((r) => ({ conversationId: r.k as string, label: r.label ?? null, first: r.first, last: r.last, ...totalsOf(r) }))
  const byProject = f.projectId ? undefined : group('c.project_id', 500).map((r) => ({ projectId: r.k as string, name: app.admin.project(r.k)?.name ?? null, ...totalsOf(r) }))
  return { total, cacheHitRatio: hitRatio(total.tokensCached, total.tokensIn), ...(previous ? { previous } : {}), byDay, ...(byHour ? { byHour } : {}), byModel, byFeature, byUser, byConversation, byAgent: agentUsage(app, f), ...(byProject ? { byProject } : {}) }
}

/** TES-551 (M3): the share of input tokens the provider served from its prompt cache (null without input tokens). */
const hitRatio = (cached: number, input: number) => (input > 0 ? Math.round((cached / input) * 1000) / 1000 : null)
/** Calls per agent read for their prefix versions (the newest ones of the period). */
const PREFIX_SCAN = 20_000

/**
 * TES-551 (M3, design §9.1): usage per AI agent (the built-in assistant and actions agents, custom agents): the totals,
 * the cache-hit ratio (cached ÷ input tokens) and the prefix versions of the period (ai_calls.details.prefixVersion,
 * src/ai/runtime/cache.ts), newest first with their calls and ratio. A drop in the ratio with a new prefix version
 * means the stable part of the prompt changed (an always-on instruction, the content model, a tool description).
 */
export function agentUsage(app: App, f: AiCallFilter) {
  const { sql, params } = where(f)
  const scoped = `${sql ? `${sql} AND` : 'WHERE'} c.agent_id IS NOT NULL`
  const rows = stmt(db(app), `SELECT c.agent_id AS k, MAX(c.project_id) AS pid, ${totalsSql} FROM ai_calls c ${scoped} GROUP BY c.agent_id ORDER BY usd DESC, calls DESC LIMIT 200`).all(...(params as never[])) as Row[]
  const prefixes = new Map<string, Map<string, { calls: number; tokensIn: number; tokensCached: number; first: string; last: string }>>()
  for (const r of stmt(db(app), `SELECT c.agent_id AS k, c.details AS d, c.ts AS ts, c.tokens_in AS tin, c.tokens_cached AS tc FROM ai_calls c ${scoped} ORDER BY c.ts DESC LIMIT ${PREFIX_SCAN}`).all(...(params as never[])) as Row[]) {
    const v = (parseJsonColumn<unknown | null>(r.d, null) as { prefixVersion?: unknown } | null)?.prefixVersion
    if (typeof v !== 'string' || !v) continue
    const m = prefixes.get(r.k) ?? new Map()
    prefixes.set(r.k, m)
    const e = m.get(v) ?? { calls: 0, tokensIn: 0, tokensCached: 0, first: r.ts, last: r.ts }
    e.calls++; e.tokensIn += num(r.tin); e.tokensCached += num(r.tc)
    if (r.ts < e.first) e.first = r.ts
    if (r.ts > e.last) e.last = r.ts
    m.set(v, e)
  }
  return rows.map((r) => {
    // TES-781: the instance-scope assistant has no ai_agents row (its id is "assistant", or "craft" in Craft).
    const agent = (stmt(db(app), 'SELECT slug, name, kind FROM ai_agents WHERE id = ?').get(r.k) as Row | undefined) ?? (r.k === 'assistant' ? { slug: 'assistant', name: 'Assistant', kind: 'assistant' } : r.k === 'craft' ? { slug: 'craft', name: 'Craft', kind: 'assistant' } : undefined)
    const t = totalsOf(r)
    const versions = [...(prefixes.get(r.k)?.entries() ?? [])].map(([prefixVersion, e]) => ({ prefixVersion, ...e, cacheHitRatio: hitRatio(e.tokensCached, e.tokensIn) }))
      .sort((a, b) => (a.last < b.last ? 1 : -1)).slice(0, 10)
    return { agentId: r.k as string, slug: agent?.slug ?? null, name: nameOfAgent(agent), kind: agent?.kind ?? null, ...t, cacheHitRatio: hitRatio(t.tokensCached, t.tokensIn), prefixVersions: versions }
  })
}

/** The name of an agent's row (the fixed one of a built-in agent), null without a row. */
const nameOfAgent = (r: Row | undefined): string | null => (r ? agentNameOf(r as { slug: string; kind: string; name: string }) : null)

// ------------------------------------------------------------------------------------------------ retention
/**
 * Delete calls (and bodies) older than each project's settings.ai.logRetentionDays. TES-781: the calls of the
 * instance-scope assistant (no project) keep the default retention. Returns the rows deleted.
 */
export function pruneAiLog(app: App, now = Date.now()): number {
  let deleted = 0
  const projects = (stmt(db(app), `SELECT DISTINCT project_id FROM ai_calls WHERE project_id IS NOT NULL AND ${notInTrash()}`).all() as Row[]).map((r) => r.project_id as string)
  const instanceCutoff = new Date(now - normalizeAiSettings(undefined).logRetentionDays * 86_400_000).toISOString()
  stmt(db(app), 'DELETE FROM ai_call_bodies WHERE project_id IS NULL AND ts < ?').run(instanceCutoff)
  deleted += num(stmt(db(app), 'DELETE FROM ai_calls WHERE project_id IS NULL AND ts < ?').run(instanceCutoff).changes)
  for (const pid of projects) {
    const days = readProjectAiSettings(app, pid).logRetentionDays
    const cutoff = new Date(now - days * 86_400_000).toISOString()
    stmt(db(app), 'DELETE FROM ai_call_bodies WHERE project_id = ? AND ts < ?').run(pid, cutoff)
    deleted += num(stmt(db(app), 'DELETE FROM ai_calls WHERE project_id = ? AND ts < ?').run(pid, cutoff).changes)
  }
  return deleted
}
