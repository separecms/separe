// 0.37 (TES-372): the AI log (internal/PLAN-0.37.md decision 4b): every LLM call of a project in `ai_calls`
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
import { normalizeAiSettings, readProjectAiSettings } from './settings.ts'
import { parseJsonColumn } from '../lib/json.ts'

/** TES-517 (C5), TES-551: `saved_action` is a run of a saved AI action (src/ai/saved-actions.ts). TES-457: `transcribe` is speech to text (src/media/transcribe.ts). */
export type AiFeature = 'action' | 'assistant' | 'translate' | 'automation' | 'plugin' | 'saved_action' | 'transcribe' | /** TES-551 (M2): custom agents' background runs */ 'agent' | /** TES-551 (M5): the LLM judge of evals */ 'eval'
export type AiCallStatus = 'ok' | 'error' | 'refused' | 'budget'
export const AI_CALL_STATUSES: AiCallStatus[] = ['ok', 'error', 'refused', 'budget']

/** One row of the AI log (the columns of decision 4b). Everything but projectId, feature and status is optional. */
export interface AiCallRecord {
  /** TES-781: null for a call of the instance-scope assistant (no project; Server admin › AI shows it as the server's). */
  projectId: string | null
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
  /** The provider kind that answered (anthropic, openai, openrouter, openai-compatible, …). */
  provider?: string | null
  /** The Server admin › AI connection id that answered. */
  connectionId?: string | null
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
  provider: string | null; connectionId: string | null; modelRequested: string | null; modelAnswered: string | null; fallback: boolean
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
    const organizationId = e.projectId ? app.admin.project(e.projectId)?.organizationId ?? null : null
    stmt(db(app), `INSERT INTO ai_calls (id, ts, project_id, organization_id, dataset, principal_kind, principal_id, principal_label, user_id, feature, plugin,
      conversation_id, message_id, automation_run_id, provider, connection_id, model_requested, model_answered, fallback, tokens_in, tokens_out, tokens_cached,
      cost_usd, latency_ms, status, error_code, error_message, request_id, details, agent_id, run_id, step_seq) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, ts, e.projectId, organizationId, e.dataset ?? null, who.kind, who.id, who.label, who.userId, feature, plugin,
      e.conversationId ?? null, e.messageId ?? null, e.automationRunId ?? null, e.provider ?? null, e.connectionId ?? null, e.modelRequested ?? null, e.modelAnswered ?? null,
      fallback ? 1 : 0, Math.max(0, Math.round(u?.inputTokens ?? 0)), Math.max(0, Math.round(u?.outputTokens ?? 0)), Math.max(0, Math.round(u?.cachedTokens ?? 0)),
      cost, e.latencyMs === undefined || e.latencyMs === null ? null : Math.round(e.latencyMs), e.status, e.errorCode ?? null, e.errorMessage ? e.errorMessage.slice(0, 1000) : null,
      requestId, e.details && Object.keys(e.details).length ? JSON.stringify(scrub(e.details)) : null, e.agentId ?? null, e.runId ?? null, e.stepSeq ?? null)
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
  provider: r.provider ?? null, connectionId: r.connection_id ?? null, modelRequested: r.model_requested ?? null, modelAnswered: r.model_answered ?? null, fallback: !!num(r.fallback),
  tokens: { input: num(r.tokens_in), output: num(r.tokens_out), cached: num(r.tokens_cached) }, costUsd: r.cost_usd === null || r.cost_usd === undefined ? null : Number(r.cost_usd),
  latencyMs: r.latency_ms === null || r.latency_ms === undefined ? null : Number(r.latency_ms), status: r.status, errorCode: r.error_code ?? null, errorMessage: r.error_message ?? null,
  requestId: r.request_id ?? null, details: parseJsonColumn<Record<string, unknown> | null>(r.details, null), hasBody: !!num(r.has_body),
})

/** Filters of the call list and the usage totals. `projectId` null = every project (instance views). */
export interface AiCallFilter {
  projectId?: string | null
  from?: string | null
  to?: string | null
  feature?: string | null
  model?: string | null
  /** A user id, principal id or (substring of) a principal label. */
  user?: string | null
  status?: string | null
  conversationId?: string | null
  automationRunId?: string | null
}

function where(f: AiCallFilter): { sql: string; params: unknown[] } {
  const w: string[] = []
  const p: unknown[] = []
  if (f.projectId) { w.push('c.project_id = ?'); p.push(f.projectId) }
  if (f.from) { w.push('c.ts >= ?'); p.push(f.from) }
  if (f.to) { w.push('c.ts <= ?'); p.push(f.to) }
  if (f.feature) {
    const list = f.feature.split(',').map((s) => s.trim()).filter(Boolean)
    const parts = list.map((x) => (x === 'plugin' ? "c.feature LIKE 'plugin:%'" : 'c.feature = ?'))
    w.push(`(${parts.join(' OR ')})`); p.push(...list.filter((x) => x !== 'plugin'))
  }
  if (f.model) { w.push('(c.model_answered = ? OR c.model_requested = ? OR c.connection_id || \'/\' || c.model_answered = ?)'); p.push(f.model, f.model, f.model) }
  if (f.user) { w.push(`(c.user_id = ? OR c.principal_id = ? OR c.principal_label LIKE ? ${LIKE_ESCAPE})`); p.push(f.user, f.user, `%${likeEscape(f.user)}%`) }
  if (f.status) { const list = f.status.split(',').filter(Boolean); w.push(`c.status IN (${list.map(() => '?').join(',')})`); p.push(...list) }
  if (f.conversationId) { w.push('c.conversation_id = ?'); p.push(f.conversationId) }
  if (f.automationRunId) { w.push('c.automation_run_id = ?'); p.push(f.automationRunId) }
  return { sql: w.length ? `WHERE ${w.join(' AND ')}` : '', params: p }
}

export function listAiCalls(app: App, f: AiCallFilter, page: { page: number; pageSize: number }): { calls: AiCall[]; total: number; page: number; pageSize: number; pages: number } {
  const { sql, params } = where(f)
  const total = num((stmt(db(app), `SELECT COUNT(*) AS n FROM ai_calls c ${sql}`).get(...(params as never[])) as Row | undefined)?.n)
  const rows = stmt(db(app), `SELECT c.*, CASE WHEN b.call_id IS NULL THEN 0 ELSE 1 END AS has_body FROM ai_calls c LEFT JOIN ai_call_bodies b ON b.call_id = c.id ${sql} ORDER BY c.ts DESC, c.id DESC LIMIT ? OFFSET ?`)
    .all(...(params as never[]), page.pageSize, (page.page - 1) * page.pageSize) as Row[]
  return { calls: rows.map(toCall), total, page: page.page, pageSize: page.pageSize, pages: Math.max(1, Math.ceil(total / page.pageSize)) }
}

export function getAiCall(app: App, id: string): AiCall | null {
  const r = stmt(db(app), 'SELECT c.*, CASE WHEN b.call_id IS NULL THEN 0 ELSE 1 END AS has_body FROM ai_calls c LEFT JOIN ai_call_bodies b ON b.call_id = c.id WHERE c.id = ?').get(id) as Row | undefined
  return r ? toCall(r) : null
}

export function getAiCallBody(app: App, id: string): { body: unknown; bytes: number; truncated: boolean } | null {
  const r = stmt(db(app), 'SELECT body, bytes, truncated FROM ai_call_bodies WHERE call_id = ?').get(id) as Row | undefined
  return r ? { body: parseJsonColumn<unknown | null>(r.body, null) ?? r.body, bytes: num(r.bytes), truncated: !!num(r.truncated) } : null
}

/** What a project spent since `since` (ISO): the sum of cost_usd, and the number of calls (refused ones excluded). */
export function spendSince(app: App, projectId: string, since: string): { usd: number; calls: number } {
  const r = stmt(db(app), "SELECT COALESCE(SUM(cost_usd), 0) AS usd, COUNT(*) AS n FROM ai_calls WHERE project_id = ? AND ts >= ? AND status <> 'refused' AND status <> 'budget'").get(projectId, since) as Row | undefined
  return { usd: Math.round(num(r?.usd) * 1e6) / 1e6, calls: num(r?.n) }
}

/** Every project's spend since `since` (the instance views). */
export function spendByProjectSince(app: App, since: string): Map<string, { usd: number; calls: number }> {
  const rows = stmt(db(app), "SELECT project_id, COALESCE(SUM(cost_usd), 0) AS usd, COUNT(*) AS n FROM ai_calls WHERE ts >= ? AND status <> 'refused' AND status <> 'budget' GROUP BY project_id").all(since) as Row[]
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

/** Totals for a period: overall and by day, model, feature, user, conversation and project (instance views). */
export function aiUsage(app: App, f: AiCallFilter) {
  const { sql, params } = where(f)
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
  return { total, cacheHitRatio: hitRatio(total.tokensCached, total.tokensIn), byDay, byModel, byFeature, byUser, byConversation, byAgent: agentUsage(app, f), ...(byProject ? { byProject } : {}) }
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
    // TES-781: the instance-scope assistant has no ai_agents row (its id is "assistant").
    const agent = (stmt(db(app), 'SELECT slug, name, kind FROM ai_agents WHERE id = ?').get(r.k) as Row | undefined) ?? (r.k === 'assistant' ? { slug: 'assistant', name: 'Assistant', kind: 'assistant' } : undefined)
    const t = totalsOf(r)
    const versions = [...(prefixes.get(r.k)?.entries() ?? [])].map(([prefixVersion, e]) => ({ prefixVersion, ...e, cacheHitRatio: hitRatio(e.tokensCached, e.tokensIn) }))
      .sort((a, b) => (a.last < b.last ? 1 : -1)).slice(0, 10)
    return { agentId: r.k as string, slug: agent?.slug ?? null, name: agent?.name ?? null, kind: agent?.kind ?? null, ...t, cacheHitRatio: hitRatio(t.tokensCached, t.tokensIn), prefixVersions: versions }
  })
}

// ------------------------------------------------------------------------------------------------ retention
/**
 * Delete calls (and bodies) older than each project's settings.ai.logRetentionDays. TES-781: the calls of the
 * instance-scope assistant (no project) keep the default retention. Returns the rows deleted.
 */
export function pruneAiLog(app: App, now = Date.now()): number {
  let deleted = 0
  const projects = (stmt(db(app), 'SELECT DISTINCT project_id FROM ai_calls WHERE project_id IS NOT NULL').all() as Row[]).map((r) => r.project_id as string)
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
