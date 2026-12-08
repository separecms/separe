// TES-551 (M5): an optional trace export of the AI log over OTLP/HTTP with JSON (design §11.1), with plain fetch through
// the SSRF guard. Off by default; an instance admin turns it on in Server admin › AI (Trace export) (GET|PUT
// /v1/instance/ai/telemetry; MCP: get_settings / update_settings { scope: "instance", section: "telemetry" }).
//
// Every row of ai_calls becomes one span (kind CLIENT) named "<operation> <model>", with the OpenTelemetry GenAI
// attributes (gen_ai.operation.name, gen_ai.provider.name, gen_ai.request.model, gen_ai.response.model,
// gen_ai.usage.input_tokens, gen_ai.usage.output_tokens, gen_ai.usage.cache_read.input_tokens, gen_ai.agent.id,
// gen_ai.conversation.id, error.type) and separe.* ones (project, dataset, feature, run, step, cost). The calls of one
// agent run share a trace id (derived from the run id). No content: prompts, answers and tool arguments stay in the AI
// log for admins, as the conventions recommend. The conventions are in Development status, so the mapping lives here only.
//
// The job sends what was logged since the last export, oldest first, at most 500 calls per request, every 15 seconds.
// A failing endpoint is retried; after 20 failures in a row the batch is dropped (counted in the state) so the export
// does not stall forever. Turning the export on starts at that moment: nothing older is sent.
//
// Several server processes on one database export once: a pass first takes the named lease `ai-trace-export`
// (scheduler_leases, src/store/leases.ts) and reads the cursor only while it holds it, so one process at a time sends
// and moves the cursor. The holder keeps the lease while it runs (each pass renews it); another process takes over
// when it stops (the job's stop releases it) or dies (the lease runs out, or at once on the same host).
import { createHash, randomUUID } from 'node:crypto'
import type { App } from '../../server/context.ts'
import type { Principal } from '../../auth/permissions.ts'
import { principalKey } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'
import { nowIso } from '../../lib/ids.ts'
import { isObj } from '../../lib/json.ts'
import { seal, unseal } from '../../lib/secrets.ts'
import { allowPrivateNetwork, assertPublicUrl, guardedFetch } from '../../lib/outbound.ts'
import { stmt } from '../../store/sqlite/db.ts'
import { acquireLease, holderId, releaseLease } from '../../store/leases.ts'
import { VERSION } from '../../version.ts'

const KEY = 'ai.telemetry'
const STATE_KEY = 'ai.telemetry.state'
export const EXPORT_BATCH = 500
const MAX_FAILURES = 20
/** The lease one exporting process holds (longer than a pass: the request times out after 10 seconds). */
export const EXPORT_LEASE = 'ai-trace-export'
const LEASE_MS = 60_000
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'content-type', 'connection', 'transfer-encoding'])

interface Stored { enabled: boolean; endpoint: string | null; serviceName: string; headers: Record<string, string>; updatedAt: string | null; updatedBy: string | null }
export interface TelemetryState { cursor: { ts: string; id: string } | null; lastExportAt: string | null; lastOk: boolean | null; lastStatus: number | null; lastError: string | null; failures: number; exported: number; dropped: number }

const DEFAULTS: Stored = { enabled: false, endpoint: null, serviceName: 'separe', headers: {}, updatedAt: null, updatedBy: null }
const emptyState = (): TelemetryState => ({ cursor: null, lastExportAt: null, lastOk: null, lastStatus: null, lastError: null, failures: 0, exported: 0, dropped: 0 })

const stored = (app: App): Stored => ({ ...DEFAULTS, ...(app.admin.settings.get<Partial<Stored>>(KEY) ?? {}) })
const stateOf = (app: App): TelemetryState => ({ ...emptyState(), ...(app.admin.settings.get<Partial<TelemetryState>>(STATE_KEY) ?? {}) })
const saveState = (app: App, s: TelemetryState) => app.admin.settings.set(STATE_KEY, s)
/** The state as stored now (no cache): the export reads the cursor another process may have moved a moment ago. */
const freshState = (app: App): TelemetryState => {
  const raw = app.admin.settings.raw(STATE_KEY, { fresh: true })
  let v: Partial<TelemetryState> = {}
  try { v = raw ? JSON.parse(raw) : {} } catch { /* a broken row starts over */ }
  return { ...emptyState(), ...v }
}

/** The settings as the API shows them: header names and whether each is set, never the values. */
export function telemetryView(app: App) {
  const s = stored(app)
  return {
    settings: { enabled: s.enabled, endpoint: s.endpoint, serviceName: s.serviceName, headers: Object.keys(s.headers).map((name) => ({ name, set: true })) },
    state: stateOf(app), updatedAt: s.updatedAt, updatedBy: s.updatedBy,
    conventions: { name: 'OpenTelemetry GenAI semantic conventions', status: 'development', content: false },
  }
}

const invalid = (field: string, message: string, hint?: string) => new SepareError(400, 'invalid_telemetry_settings', `${field}: ${message}`, { details: { field }, hint: hint ?? 'docs/guides/ai-evals.md#trace-export lists the fields' })

/**
 * Change the settings: { enabled?, endpoint?, serviceName?, headers?: { "<name>": "<value>" | null } }. The endpoint is
 * an http(s) URL of an OTLP/HTTP traces receiver (…/v1/traces); a private address is refused unless the server allows
 * private networks. dryRun checks and saves nothing.
 */
export async function updateTelemetry(app: App, body: unknown, actor: Principal, o: { dryRun?: boolean } = {}) {
  const by = principalKey(actor)
  if (!isObj(body)) throw invalid('body', 'must be an object')
  const unknown = Object.keys(body).filter((k) => !['enabled', 'endpoint', 'serviceName', 'headers', 'dryRun'].includes(k))
  if (unknown.length) throw invalid(unknown[0], 'unknown field (enabled, endpoint, serviceName, headers)')
  const cur = stored(app)
  const next: Stored = { ...cur, headers: { ...cur.headers } }
  if (body.enabled !== undefined) { if (typeof body.enabled !== 'boolean') throw invalid('enabled', 'must be true or false'); next.enabled = body.enabled }
  if (body.endpoint !== undefined) {
    if (body.endpoint === null || body.endpoint === '') next.endpoint = null
    else {
      if (typeof body.endpoint !== 'string') throw invalid('endpoint', 'must be a URL')
      let u: URL
      try { u = new URL(body.endpoint) } catch { throw invalid('endpoint', 'is not a URL', 'For example https://otel.example.com/v1/traces') }
      if (u.protocol !== 'https:' && u.protocol !== 'http:') throw invalid('endpoint', 'must be http(s)')
      if (u.username || u.password) throw invalid('endpoint', 'must not hold credentials', 'Send them as a header (headers: { "Authorization": "…" })')
      if (!allowPrivateNetwork(app.config.publicUrl)) await assertPublicUrl(u)
      next.endpoint = u.toString()
    }
  }
  if (body.serviceName !== undefined) {
    if (typeof body.serviceName !== 'string' || !body.serviceName.trim() || body.serviceName.length > 100) throw invalid('serviceName', 'must be 1 to 100 characters')
    next.serviceName = body.serviceName.trim()
  }
  if (body.headers !== undefined) {
    if (!isObj(body.headers)) throw invalid('headers', 'must be { "<name>": "<value>" | null }')
    for (const [name, value] of Object.entries(body.headers)) {
      if (!HEADER_NAME.test(name) || FORBIDDEN_HEADERS.has(name.toLowerCase())) throw invalid(`headers.${name}`, 'is not a header you can set')
      if (value === null) { delete next.headers[name]; continue }
      if (typeof value !== 'string' || !value || value.length > 4000 || /[\r\n]/.test(value)) throw invalid(`headers.${name}`, 'must be a value of one line')
      next.headers[name] = seal(value)
    }
    if (Object.keys(next.headers).length > 10) throw invalid('headers', 'at most 10')
  }
  if (next.enabled && !next.endpoint) throw invalid('endpoint', 'is required to turn the export on', 'Set endpoint to the OTLP/HTTP traces URL of your collector, for example https://otel.example.com/v1/traces')
  if (o.dryRun) return { dryRun: true, ...viewOf(next, stateOf(app)) }
  next.updatedAt = nowIso(); next.updatedBy = by
  app.admin.settings.set(KEY, next)
  // Turned on: start now (nothing older is sent).
  if (next.enabled && !cur.enabled) { const st = stateOf(app); st.cursor = latestCursor(app) ?? { ts: nowIso(), id: '' }; st.failures = 0; saveState(app, st) }
  app.activity.record({ action: 'instance.ai_telemetry_updated', category: 'settings', actor,
    target: { type: 'instance', id: 'ai.telemetry', label: 'AI trace export' }, details: { enabled: next.enabled, endpoint: next.endpoint ? new URL(next.endpoint).host : null, headers: Object.keys(next.headers) } })
  return telemetryView(app)
}
const viewOf = (s: Stored, st: TelemetryState) => ({ settings: { enabled: s.enabled, endpoint: s.endpoint, serviceName: s.serviceName, headers: Object.keys(s.headers).map((name) => ({ name, set: true })) }, state: st })

function latestCursor(app: App): { ts: string; id: string } | null {
  const r = stmt(app.admin.db, 'SELECT ts, id FROM ai_calls ORDER BY ts DESC, id DESC LIMIT 1').get() as { ts: string; id: string } | undefined
  return r ? { ts: String(r.ts), id: String(r.id) } : null
}

// ------------------------------------------------------------------------------------------------ the mapping

type Attr = { key: string; value: { stringValue?: string; intValue?: string; doubleValue?: number; boolValue?: boolean } }
const sAttr = (key: string, v: unknown): Attr[] => (v === null || v === undefined || v === '' ? [] : [{ key, value: { stringValue: String(v) } }])
const iAttr = (key: string, v: unknown): Attr[] => (v === null || v === undefined ? [] : [{ key, value: { intValue: String(Math.round(Number(v) || 0)) } }])
const dAttr = (key: string, v: unknown): Attr[] => (v === null || v === undefined ? [] : [{ key, value: { doubleValue: Number(v) } }])
const hex = (s: string, n: number) => createHash('sha256').update(s).digest('hex').slice(0, n)
const nanos = (ms: number) => `${BigInt(Math.round(ms)) * 1_000_000n}`

/** One AI log row as an OTLP span (no content). */
export function spanOf(r: Record<string, unknown>) {
  const end = Date.parse(String(r.ts))
  const start = end - (Number(r.latency_ms) || 0)
  const model = (r.model_answered ?? r.model_requested ?? '') as string
  const op = r.feature === 'transcribe' ? 'generate_content' : 'chat'
  const ok = r.status === 'ok'
  return {
    traceId: hex(r.run_id ? `run:${r.run_id}` : r.conversation_id ? `conv:${r.conversation_id}:${r.message_id ?? r.id}` : `call:${r.id}`, 32),
    spanId: hex(`span:${r.id}`, 16),
    name: model ? `${op} ${model}` : op,
    kind: 3,
    startTimeUnixNano: nanos(start), endTimeUnixNano: nanos(end),
    attributes: [
      ...sAttr('gen_ai.operation.name', op), ...sAttr('gen_ai.provider.name', r.provider), ...sAttr('gen_ai.request.model', r.model_requested), ...sAttr('gen_ai.response.model', r.model_answered),
      ...iAttr('gen_ai.usage.input_tokens', r.tokens_in), ...iAttr('gen_ai.usage.output_tokens', r.tokens_out), ...iAttr('gen_ai.usage.cache_read.input_tokens', r.tokens_cached),
      ...sAttr('gen_ai.agent.id', r.agent_id), ...sAttr('gen_ai.conversation.id', r.conversation_id),
      ...(ok ? [] : sAttr('error.type', r.error_code ?? r.status)),
      ...sAttr('separe.project.id', r.project_id), ...sAttr('separe.dataset', r.dataset), ...sAttr('separe.feature', r.feature), ...sAttr('separe.call.id', r.id),
      ...sAttr('separe.run.id', r.run_id), ...iAttr('separe.run.step', r.step_seq), ...dAttr('separe.cost_usd', r.cost_usd), ...(Number(r.fallback) ? [{ key: 'separe.fallback', value: { boolValue: true } }] : []),
    ],
    status: ok ? { code: 1 } : { code: 2, message: String(r.error_code ?? r.status) },
  }
}

/** The OTLP/HTTP JSON body of a batch of spans. */
export function payloadOf(serviceName: string, spans: unknown[]) {
  return { resourceSpans: [{ resource: { attributes: [...sAttr('service.name', serviceName), ...sAttr('service.version', VERSION), ...sAttr('telemetry.sdk.name', 'separe')] },
    scopeSpans: [{ scope: { name: 'separe.ai', version: VERSION }, spans }] }] }
}

async function post(app: App, s: Stored, body: unknown): Promise<{ ok: boolean; status: number | null; error: string | null }> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  for (const [k, v] of Object.entries(s.headers)) { const plain = unseal(v); if (plain !== null) headers[k] = plain }
  try {
    const res = await guardedFetch(s.endpoint!, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) }, allowPrivateNetwork(app.config.publicUrl))
    const text = await res.text().catch(() => '')
    return { ok: res.status >= 200 && res.status < 300, status: res.status, error: res.status >= 300 ? `HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}` : null }
  } catch (e) {
    return { ok: false, status: null, error: (e as Error).message.slice(0, 300) }
  }
}

/** Send one test span (POST /v1/instance/ai/telemetry/test): nothing of the AI log, a span named "separe test". */
export async function testTelemetry(app: App) {
  const s = stored(app)
  if (!s.endpoint) throw new SepareError(409, 'telemetry_not_configured', 'No endpoint is set', { hint: 'PUT /v1/instance/ai/telemetry { "endpoint": "https://…/v1/traces" } first' })
  const now = Date.now()
  const started = Date.now()
  const r = await post(app, s, payloadOf(s.serviceName, [{ traceId: hex(`test:${now}`, 32), spanId: hex(`test-span:${now}`, 16), name: 'separe test', kind: 3, startTimeUnixNano: nanos(now - 1), endTimeUnixNano: nanos(now),
    attributes: [...sAttr('gen_ai.operation.name', 'chat'), ...sAttr('separe.test', 'true')], status: { code: 1 } }]))
  return { ...r, ms: Date.now() - started }
}

/** This process's lease holder per App (a test may run two Apps, two "processes", on one database). */
const holders = new WeakMap<App, string>()
const holderOf = (app: App): string => { let h = holders.get(app); if (!h) holders.set(app, (h = holderId(`otel-${randomUUID().slice(0, 8)}`))); return h }
/** The pass of an App that is still going (a second call in the same process waits for nothing and sends nothing). */
const running = new WeakSet<App>()

/** Give the export lease up (the job's stop), so another process takes over at its next pass. */
export function releaseTelemetryLease(app: App) {
  const h = holders.get(app)
  if (h) { try { releaseLease(app.admin.db, EXPORT_LEASE, h) } catch { /* database closed */ } }
}

/**
 * One export pass: the calls since the cursor, one request. Returns how many spans went out. Only the process that
 * holds the export lease sends; the others answer 0.
 */
export async function exportOnce(app: App): Promise<number> {
  const s = stored(app)
  if (!s.enabled || !s.endpoint) return 0
  if (running.has(app)) return 0
  if (!acquireLease(app.admin.db, EXPORT_LEASE, holderOf(app), LEASE_MS)) return 0
  running.add(app)
  try { return await exportHeld(app, s) } finally { running.delete(app) }
}

async function exportHeld(app: App, s: Stored): Promise<number> {
  const st = freshState(app)
  if (!st.cursor) { st.cursor = latestCursor(app) ?? { ts: nowIso(), id: '' }; saveState(app, st); return 0 }
  const rows = stmt(app.admin.db, `SELECT id, ts, project_id, dataset, feature, provider, model_requested, model_answered, fallback, tokens_in, tokens_out, tokens_cached, cost_usd, latency_ms,
    status, error_code, conversation_id, message_id, agent_id, run_id, step_seq FROM ai_calls WHERE ts > ? OR (ts = ? AND id > ?) ORDER BY ts, id LIMIT ?`).all(st.cursor.ts, st.cursor.ts, st.cursor.id, EXPORT_BATCH) as Record<string, unknown>[]
  if (!rows.length) return 0
  const r = await post(app, s, payloadOf(s.serviceName, rows.map(spanOf)))
  const last = rows[rows.length - 1]
  const next = freshState(app) // the settings may have changed meanwhile
  next.lastExportAt = nowIso(); next.lastOk = r.ok; next.lastStatus = r.status; next.lastError = r.error
  if (r.ok) { next.cursor = { ts: String(last.ts), id: String(last.id) }; next.failures = 0; next.exported += rows.length }
  else if (++next.failures >= MAX_FAILURES) { next.cursor = { ts: String(last.ts), id: String(last.id) }; next.failures = 0; next.dropped += rows.length }
  saveState(app, next)
  return r.ok ? rows.length : 0
}

/** The export job (main.ts): every 15 seconds while turned on. */
export function startTelemetryExport(app: App) {
  return app.jobs.every('ai-trace-export', { intervalMs: 15_000, firstMs: 15_000, run: async () => { if (stored(app).enabled) await exportOnce(app) }, stop: () => releaseTelemetryLease(app) })
}
