// TES-769: the AI scenario suite's HTTP client: a signed-in person (cookie and CSRF token), the assistant's SSE turn, MCP
// tool calls with a token, and waiting for agent and automation runs. It talks to the server like the Studio and agents
// do; nothing here reads the database.

/** Where the person is in the Studio (TES-776), as the assistant API takes it with a message. */
export interface AssistantLocation { path: string; screen: { id: string; label: string }; params?: Record<string, string | number | boolean | null | string[]>; selection?: { ids: string[]; count?: number } }

export interface Reply { status: number; json: any; text: string }
export interface Session {
  email: string
  call(method: string, path: string, body?: unknown): Promise<Reply>
  /** Send a JSON body as it is (a settings file read from disk, never parsed or printed). */
  send(method: string, path: string, raw: string): Promise<Reply>
}

async function reply(res: Response): Promise<Reply> {
  const text = await res.text()
  let json: unknown = null
  try { json = text ? JSON.parse(text) : null } catch { json = null }
  return { status: res.status, json, text }
}

/** Sign in with a password; the session sends the cookie and the CSRF token with every call. */
export async function signIn(base: string, email: string, password: string): Promise<Session> {
  const r = await fetch(`${base}/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  if (!r.ok) throw new Error(`sign-in as ${email} failed: ${r.status} ${(await r.text()).slice(0, 200)}`)
  const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]
  const { csrfToken } = await r.json() as { csrfToken: string }
  const send = async (method: string, path: string, raw?: string) => reply(await fetch(`${base}${path}`, { method, redirect: 'manual',
    headers: { cookie, 'x-csrf-token': csrfToken, ...(raw === undefined ? {} : { 'content-type': 'application/json' }) }, body: raw }))
  return { email, send, call: (method, path, body) => send(method, path, body === undefined ? undefined : JSON.stringify(body)) }
}

/** Throw unless the reply is 2xx (setup steps: a failure there is the scenario's error, not a check). */
export function ok(r: Reply, what: string): any {
  if (r.status < 200 || r.status >= 300) throw new Error(`${what}: ${r.status} ${r.json?.error?.code ?? ''} ${(r.json?.error?.message ?? r.text).slice(0, 300)}`.trim())
  return r.json
}

export interface AssistantTurn {
  conversationId: string | null
  answer: string
  /** The text after the last tool step (the final answer), and the text before the first one (the opening). */
  finalAnswer: string
  opening: string
  /** Finished tool steps in order (name and status: ok, error, held). */
  tools: { id: string; name: string; status: string; summary?: string }[]
  /** The proposal cards (ProposalView: kind "schema" for a schema change). */
  proposals: { id: string; kind?: string; status?: string; /** TES-945 */ auto?: true; asks?: { reason: string; text: string }; type?: string; title?: string; documentId?: string | null; summary?: string; created?: boolean; changes?: { path: string; after: unknown }[] }[]
  /** TES-1000: Craft's plan after the turn; null when it set none. */
  plan: { title: string; steps: { id: string; title: string; status: string; note?: string }[] } | null
  held: { approvalId: string; tool: string; reason: string }[]
  done: { runId: string; model: string | null; usage: { inputTokens: number; outputTokens: number; costUsd: number }; citations: { id: string; dataset: string; title: string }[] } | null
  error: { code: string; message: string } | null
  latencyMs: number
}

/** Parse an SSE body into its events. */
export function sseEvents(text: string): { event: string; data: any }[] {
  return text.split('\n\n').filter((b) => b.trim()).map((b) => {
    const event = /^event: (.*)$/m.exec(b)?.[1] ?? 'message'
    const raw = [...b.matchAll(/^data: (.*)$/gm)].map((m) => m[1]).join('\n')
    let data: unknown = null
    try { data = raw ? JSON.parse(raw) : null } catch { data = raw }
    return { event, data }
  })
}

/** One assistant turn (TES-945: `mode` ask or do for a new conversation; TES-1000: `surface` craft talks to Craft; `continueAfter` an applied change) (POST /p/:pid/v1/ai/assistant/:dataset), read to its end. */
export async function askAssistant(s: Session, pid: string, dataset: string, message: string, o: { documentId?: string; conversationId?: string; location?: AssistantLocation; mode?: 'ask' | 'do'; surface?: 'assistant' | 'craft'; continueAfter?: string } = {}): Promise<AssistantTurn> {
  const t0 = Date.now()
  const r = await s.call('POST', `/p/${pid}/v1/ai/assistant/${dataset}`, { message, ...(o.documentId ? { documentId: o.documentId } : {}), ...(o.conversationId ? { conversationId: o.conversationId } : {}), ...(o.location ? { location: o.location } : {}), ...(o.mode ? { mode: o.mode } : {}), ...(o.surface ? { surface: o.surface } : {}), ...(o.continueAfter ? { continueAfter: o.continueAfter } : {}) })
  const out: AssistantTurn = { conversationId: null, answer: '', finalAnswer: '', opening: '', tools: [], proposals: [], plan: null, held: [], done: null, error: null, latencyMs: 0 }
  let toolSeen = false
  if (r.status !== 200) {
    out.error = { code: r.json?.error?.code ?? `http_${r.status}`, message: r.json?.error?.message ?? r.text.slice(0, 300) }
  } else {
    for (const { event, data } of sseEvents(r.text)) {
      if (event === 'conversation') out.conversationId = data.id
      else if (event === 'text') {
        out.answer += data.text ?? ''
        out.finalAnswer += data.text ?? ''
        if (!toolSeen) out.opening += data.text ?? ''
      } else if (event === 'tool') {
        toolSeen = true
        out.finalAnswer = ''
        if (data.status !== 'running') out.tools.push({ id: data.id, name: data.name, status: data.status, summary: data.summary })
      }
      else if (event === 'proposal') out.proposals.push(data.proposal)
      else if (event === 'plan') out.plan = data.plan
      else if (event === 'call') out.held.push({ approvalId: data.call.approvalId, tool: data.call.tool, reason: data.call.reason })
      else if (event === 'done') out.done = data
      else if (event === 'error') out.error = { code: data.code, message: data.message }
    }
  }
  out.latencyMs = Date.now() - t0
  return out
}

/** Call one MCP tool with a token; the tool's JSON result, or its error. */
export async function mcpTool(base: string, token: string, name: string, args: Record<string, unknown>, toolsets = 'core,ai'): Promise<{ ok: boolean; data: any; error: any }> {
  const r = await fetch(`${base}/mcp?toolsets=${toolsets}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
  const j = await r.json() as any
  if (j.error) return { ok: false, data: null, error: j.error }
  const text = j.result?.content?.[0]?.text ?? 'null'
  let data: unknown = null
  try { data = JSON.parse(text) } catch { data = text }
  return j.result?.isError ? { ok: false, data: null, error: data } : { ok: true, data, error: null }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** Milliseconds to wait before asking for a run again: soon at first (the stand-in model answers at once), then every second. */
const pollDelay = (tries: number) => Math.min(1000, 50 * 2 ** tries)
const TERMINAL = ['succeeded', 'failed', 'cancelled', 'timed_out']

/**
 * Wait until an agent run ends or waits for a person (or the time is up); the run as GET …/ai/runs/:id returns it. A run
 * that waits for its delegated child runs (waiting.kind "child_run") is still working.
 */
export async function waitRun(s: Session, pid: string, runId: string, timeoutMs = 240_000): Promise<any> {
  const until = Date.now() + timeoutMs
  for (let tries = 0; ; tries++) {
    const r = ok(await s.call('GET', `/v1/projects/${pid}/ai/runs/${runId}`), `run ${runId}`)
    const run = r.run ?? r
    if (TERMINAL.includes(run.status) || (run.status === 'waiting' && run.waiting?.kind !== 'child_run') || Date.now() > until) return r
    await sleep(pollDelay(tries))
  }
}

/**
 * Wait for a run like `waitRun`; while it waits for an approval of a tool in `approve`, approve it as a person does in
 * Tasks (POST …/tasks/decide with the approval's task id) and wait again. Returns the run and the tools approved.
 */
export async function waitRunApproving(s: Session, pid: string, runId: string, approve: string[], timeoutMs = 400_000): Promise<{ r: any; approved: string[] }> {
  const until = Date.now() + timeoutMs
  const approved: string[] = []
  for (;;) {
    const r = await waitRun(s, pid, runId, Math.max(1000, until - Date.now()))
    const run = r.run ?? r
    const pending = run.status === 'waiting' ? (r.approvals ?? []).filter((a: any) => a.status === 'pending' && approve.includes(a.tool)) : []
    if (!pending.length || Date.now() > until || approved.length >= 10) return { r, approved }
    const d = ok(await s.call('POST', `/v1/projects/${pid}/tasks/decide`, { ids: pending.map((a: any) => a.taskId), decision: 'approve' }), 'approve')
    for (const x of d.results ?? []) if (!x.ok) throw new Error(`approve ${x.id}: ${JSON.stringify(x.error).slice(0, 200)}`)
    approved.push(...pending.map((a: any) => a.tool))
  }
}

/** Wait until an automation run ends (or the time is up). */
export async function waitAutomationRun(s: Session, pid: string, runId: string, timeoutMs = 180_000): Promise<any> {
  const until = Date.now() + timeoutMs
  for (let tries = 0; ; tries++) {
    const r = ok(await s.call('GET', `/v1/projects/${pid}/automation-runs/${runId}`), `automation run ${runId}`)
    const run = r.run ?? r
    if (!['queued', 'running', 'pending'].includes(run.status) || Date.now() > until) return run
    await sleep(pollDelay(tries))
  }
}

/** A GROQ query in a dataset, as the person; drafts and published documents alike (the raw perspective). */
export async function query(s: Session, pid: string, dataset: string, q: string, params?: Record<string, unknown>): Promise<any> {
  return ok(await s.call('POST', `/p/${pid}/v1/data/query/${dataset}`, { query: q, perspective: 'raw', ...(params ? { params } : {}) }), 'query').result
}

/** Every document's revision in a dataset (drafts included): the before and after of "no writes outside the scope". */
export async function revisions(s: Session, pid: string, dataset: string): Promise<Map<string, string>> {
  const rows = await query(s, pid, dataset, '*[]{_id, _rev}') as { _id: string; _rev: string }[]
  return new Map(rows.map((r) => [r._id, r._rev]))
}

/** The ids whose revision changed, appeared or went away between two snapshots. */
export function changedIds(before: Map<string, string>, after: Map<string, string>): string[] {
  const out = new Set<string>()
  for (const [id, rev] of after) if (before.get(id) !== rev) out.add(id)
  for (const id of before.keys()) if (!after.has(id)) out.add(id)
  return [...out].sort()
}
