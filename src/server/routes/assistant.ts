// 0.37 (A1, TES-373): the AI assistant (Studio side panel) and its conversations.
//
//   GET    /p/:pid/:ver/ai/assistant/status                    can the caller use it here (name, reason, canPropose, limits, TES-777 personas)
//   POST   /p/:pid/:ver/ai/assistant/:dataset                  one turn, streamed as SSE (conversation, context, text, tool, proposal, call, done, error); { continueAfter } continues after a decided call;
//                                                               { location } says where the person is in the Studio (TES-776)
//   POST   /p/:pid/:ver/ai/assistant/:dataset/proposals/:id/apply|discard   a proposal of the caller's conversation
//   POST   /p/:pid/:ver/ai/assistant/:dataset/proposals/:id/request         send a schema change to Tasks (TES-456)
//   POST   /p/:pid/:ver/ai/assistant/:dataset/calls/:id/run|cancel          a held tool call of the caller's conversation (2026-11-24)
//   GET    /p/:pid/:ver/ai/assistant/conversations             the caller's conversations; ?all=1 every user's (project admins)
//   GET    /p/:pid/:ver/ai/assistant/conversations/:id         one conversation (owner; project admins read-only, recorded)
//   PATCH  /p/:pid/:ver/ai/assistant/conversations/:id         rename (owner)
//   DELETE /p/:pid/:ver/ai/assistant/conversations/:id         delete (owner)
//   GET    /v1/instance/ai/conversations[/:id]                 every conversation, both scopes (instance admins; reads recorded)
//
// TES-781: the same assistant outside every project (the instance scope), for the person signed in:
//
//   GET    /v1/ai/assistant/status                             can the caller use it outside projects (name, role, reason, limits, personas)
//   POST   /v1/ai/assistant                                    one turn, streamed as SSE (the same events and body, without documentId)
//   POST   /v1/ai/assistant/calls/:id/run|cancel               a held tool call of the caller's instance conversation
//   GET    /v1/ai/assistant/conversations                      the caller's instance conversations
//   GET    /v1/ai/assistant/conversations/:id                  one of them (owner)
//   PATCH  /v1/ai/assistant/conversations/:id                  rename (owner)
//   DELETE /v1/ai/assistant/conversations/:id                  delete (owner)
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Ctx } from '../../content/service.ts'
import type { Access, Principal } from '../../auth/permissions.ts'
import { can, isSuperadmin } from '../../auth/permissions.ts'
import { SepareError, unauthorized } from '../../lib/errors.ts'
import { assistant, assistantStatus, MAX_STEPS, MAX_MESSAGE_CHARS, type AssistantEvent, type TurnRequest } from '../../ai/assistant/service.ts'
import { instanceStatus, personOf } from '../../ai/assistant/instance.ts'
import { CONVERSATION_SORTS, type Conversation } from '../../ai/assistant/store.ts'
import { parseLocation } from '../../ai/assistant/location.ts'
import { readPaging, pageInfo, refuseOffsetPaging } from '../../lib/paging.ts' // TES-539
import { builtinAgent } from '../../ai/agents.ts' // TES-551
import { instancePersonas, personaRow, personasAt, pickPersona, type PersonaView } from '../../ai/personas.ts' // TES-777
import { checkApiVersion, type Env, type Http, type Helpers } from './shared.ts'
import { sseFrame } from '../sse.ts'

const isoOrNull = (v: string | undefined, name: string): string | undefined => {
  if (!v) return undefined
  const t = Date.parse(v)
  if (Number.isNaN(t)) throw new SepareError(400, 'bad_request', `${name} must be a date (ISO 8601)`, { hint: `e.g. ${name}=2026-11-01` })
  return new Date(t).toISOString()
}

export function registerAssistant(http: Http, app: App, h: Helpers) {
  const svc = assistant(app)

  const projectAccess = (c: Context<Env>): Access => {
    checkApiVersion(c.req.param('ver'))
    const project = app.project(c.req.param('pid')!)
    const a = h.access(c, project.id)
    if (a.principal.kind === 'anonymous') throw unauthorized()
    h.need(a, 'content:read') // members only: a principal without access to the project has no conversations in it
    return a
  }
  const ctxOf = (c: Context<Env>, a: Access, dsName?: string): Ctx => {
    const project = app.project(a.projectId)
    const ds = app.dataset(project, dsName || undefined)
    if (a.datasets && !a.datasets.includes(ds.name)) throw new SepareError(403, 'forbidden', `Missing permission: dataset:${ds.name}`, { details: { datasets: a.datasets } })
    h.need(a, 'content:read', ds.name)
    return { project, ds, access: a }
  }
  const userOf = (id: string) => { const u = app.admin.userById(id); return u ? { id: u.id, email: u.email, name: u.name ?? '' } : { id, email: '', name: '' } }
  /** 0.43 (TES-378): lists carry where the summary ends, one conversation also its text. */
  const row = (cv: Conversation, withUser: boolean, withSummary = false) => {
    const { projectId: _p, userId, summary, ...rest } = cv
    return { ...rest, projectId: cv.projectId, summary: summary ? { throughSeq: summary.throughSeq, at: summary.at, ...(withSummary ? { text: summary.text } : {}) } : null, ...(withUser ? { user: userOf(userId) } : {}) }
  }
  // TES-551 (W-G2): each answer with its run's summary (counts only), so the panel shows it without opening the steps.
  const messagesOf = (id: string) => svc.store.messages(id).map(({ transcript: _t, ...m }) => (m.role === 'assistant' && m.runId ? { ...m, runSummary: svc.runSummary(m.runId) } : m))
  /** TES-539: page, pageSize (default 50, max 200), sort and order, like every list. */
  const page = (c: Context<Env>) => { refuseOffsetPaging(c.req.query()); return readPaging(c.req.query(), { sorts: CONVERSATION_SORTS, maxPageSize: 200 }) }
  /** Owner, or a project / instance admin reading for audit (recorded as ai.conversation_viewed). */
  const readConversation = (c: Context<Env>, a: { principal: Principal }, cv: Conversation, scope: 'project' | 'instance') => {
    const me = a.principal.kind === 'user' ? a.principal.user.id : null
    const own = me !== null && cv.userId === me
    if (!own) {
      app.activity.record({ action: 'ai.conversation_viewed', category: 'agents', projectId: cv.projectId, actor: c.get('principal'), target: { type: 'conversation', id: cv.id, label: 'Assistant conversation' },
        summary: `Viewed an assistant conversation of ${userOf(cv.userId).email || cv.userId} (${scope} audit)`, details: { conversationId: cv.id, owner: cv.userId, scope } })
    }
    c.header('Cache-Control', 'private, no-store')
    return { conversation: row(cv, true, true), readOnly: !own, messages: messagesOf(cv.id) }
  }

  /**
   * TES-777: what the chat's picker shows: the personas that are on here, the default of the place and this person's
   * (their last choice, else the default): a new conversation starts with it.
   */
  const personasOf = (view: PersonaView, userId: string | null, projectId: string | null) => ({
    personas: view.personas.filter((p) => p.enabled).map(personaRow),
    defaultPersona: view.default,
    persona: pickPersona(view, { last: userId ? svc.store.lastPersona(userId, projectId) : null }).id,
  })

  // ---------------------------------------------------------------------------------------------- status (TES-551: the prompt is POST /v1/projects/:pid/ai/prompt/preview)
  http.get('/p/:pid/:ver/ai/assistant/status', (c) => {
    const a = projectAccess(c)
    const ctx = ctxOf(c, a, c.req.query('dataset'))
    const agent = builtinAgent(app, a.projectId, 'assistant') // TES-551: the assistant agent
    const base = { name: agent.name, agentId: agent.id, ...personasOf(personasAt(app, { projectId: a.projectId }), a.principal.kind === 'user' ? a.principal.user.id : null, a.projectId), canPropose: can(a, 'content:write', ctx.ds.name), canAudit: can(a, 'admin'), limits: { stepsPerTurn: MAX_STEPS, messageChars: MAX_MESSAGE_CHARS, messagesPerMinute: svc.rateLimit } }
    c.header('Cache-Control', 'private, no-store')
    const st = assistantStatus(app, a)
    return c.json(st.available ? { available: true, ...base, model: st.model } : { available: false, ...base, reason: st.reason })
  })

  // ---------------------------------------------------------------------------------------------- conversations
  http.get('/p/:pid/:ver/ai/assistant/conversations', (c) => {
    const a = projectAccess(c)
    const all = h.bool(c.req.query('all'))
    if (all) h.need(a, 'admin')
    else if (a.principal.kind !== 'user') throw new SepareError(403, 'forbidden', 'Only people have their own assistant conversations', { hint: 'Project admins list every conversation with ?all=1' })
    const pg = page(c)
    svc.sweep(a.projectId)
    const user = all ? c.req.query('user') || undefined : (a.principal as { user: { id: string } }).user.id
    const r = svc.store.list({ projectId: a.projectId, userId: user, model: c.req.query('model') || undefined, from: isoOrNull(c.req.query('from'), 'from'), to: isoOrNull(c.req.query('to'), 'to'), q: c.req.query('q') || undefined }, pg)
    c.header('Cache-Control', 'private, no-store')
    return c.json({ conversations: r.conversations.map((cv) => row(cv, all)), ...pageInfo(pg, r.total) })
  })
  const projectConversation = (c: Context<Env>, a: Access) => {
    const cv = svc.store.get(c.req.param('id')!)
    const me = a.principal.kind === 'user' ? a.principal.user.id : null
    if (!cv || cv.projectId !== a.projectId) throw new SepareError(404, 'not_found', 'Conversation not found', { hint: 'GET …/ai/assistant/conversations lists yours (project admins: ?all=1; MCP list_ai_runs { kind: "conversation" })' })
    return { cv, own: me !== null && cv.userId === me }
  }
  http.get('/p/:pid/:ver/ai/assistant/conversations/:id', (c) => {
    const a = projectAccess(c)
    const { cv, own } = projectConversation(c, a)
    if (!own && !can(a, 'admin')) throw new SepareError(404, 'not_found', 'Conversation not found', { hint: 'GET …/ai/assistant/conversations lists yours (project admins: ?all=1; MCP list_ai_runs { kind: "conversation" })' }) // other people's conversations do not exist for members
    return c.json(readConversation(c, a, cv, 'project'))
  })
  http.patch('/p/:pid/:ver/ai/assistant/conversations/:id', async (c) => {
    const a = projectAccess(c)
    const { cv, own } = projectConversation(c, a)
    if (!own) throw new SepareError(404, 'not_found', 'Conversation not found', { hint: 'GET …/ai/assistant/conversations lists yours (project admins: ?all=1; MCP list_ai_runs { kind: "conversation" })' })
    const b = await h.body(c).catch(() => ({}))
    if (typeof b?.title !== 'string' || !b.title.trim()) throw new SepareError(400, 'bad_request', 'title is required', { hint: 'Send { "title": "…" }' })
    svc.store.rename(cv.id, b.title.trim())
    return c.json({ conversation: row(svc.store.get(cv.id)!, false) })
  })
  http.delete('/p/:pid/:ver/ai/assistant/conversations/:id', (c) => {
    const a = projectAccess(c)
    const { cv, own } = projectConversation(c, a)
    if (!own) throw new SepareError(404, 'not_found', 'Conversation not found', { hint: 'GET …/ai/assistant/conversations lists yours (project admins: ?all=1; MCP list_ai_runs { kind: "conversation" })' })
    svc.store.delete(cv.id)
    app.activity.record({ action: 'ai.conversation_deleted', projectId: a.projectId, actor: a, target: { type: 'conversation', id: cv.id } })
    return c.json({ ok: true })
  })

  // ---------------------------------------------------------------------------------------------- a turn (SSE)
  /** The body of a turn, checked (both scopes; the instance scope has no open document). */
  const turnBody = async (c: Context<Env>, documents: boolean): Promise<Omit<TurnRequest, 'signal'>> => {
    const b = await h.body(c).catch(() => null)
    if (!b || typeof b !== 'object') throw new SepareError(400, 'bad_request', `Send a JSON body { message, conversationId?, ${documents ? 'documentId?, ' : ''}location?, persona? }`)
    if (b.conversationId !== undefined && b.conversationId !== null && typeof b.conversationId !== 'string') throw new SepareError(400, 'bad_request', 'conversationId must be a string')
    if (b.documentId !== undefined && b.documentId !== null && (!documents || typeof b.documentId !== 'string')) {
      throw new SepareError(400, 'bad_request', documents ? 'documentId must be a string' : 'documentId belongs to a project\'s assistant', { hint: documents ? undefined : 'POST /p/<project>/v1/ai/assistant/<dataset> asks with an open document' })
    }
    if (b.continueAfter !== undefined && b.continueAfter !== null && typeof b.continueAfter !== 'string') throw new SepareError(400, 'bad_request', 'continueAfter must be a call id')
    const location = parseLocation(b.location) // TES-776: 400 invalid_location for a wrong shape, unknown keys or over a cap
    if (b.persona !== undefined && b.persona !== null && typeof b.persona !== 'string') throw new SepareError(400, 'bad_request', 'persona must be a persona id', { hint: 'GET …/ai/assistant/status lists the personas' })
    return { conversationId: b.conversationId ?? null, message: typeof b.message === 'string' ? b.message : '', documentId: b.documentId ?? null, location, persona: b.persona || null,
      continueAfter: typeof b.continueAfter === 'string' ? b.continueAfter : null, requestId: c.get('requestId') ?? null }
  }
  /** A turn as SSE: the checks (access, AI gate, rate limit, conversation) run before the first event, so their errors are plain JSON. */
  const sseTurn = async (c: Context<Env>, start: (signal: AbortSignal) => AsyncGenerator<AssistantEvent>) => {
    const abort = new AbortController()
    const onAbort = () => abort.abort()
    c.req.raw.signal?.addEventListener('abort', onAbort)
    const it = start(abort.signal)[Symbol.asyncIterator]()
    let first: IteratorResult<AssistantEvent>
    try { first = await it.next() } catch (e) { c.req.raw.signal?.removeEventListener('abort', onAbort); throw e }
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (e: AssistantEvent) => { const { type, ...data } = e; try { controller.enqueue(sseFrame(type, data)) } catch { abort.abort() } }
        try {
          if (!first.done) send(first.value)
          for (let r = await it.next(); !r.done; r = await it.next()) send(r.value)
        } catch (e) {
          const se = e as SepareError
          send({ type: 'error', code: se.code ?? 'internal_error', message: se.message ?? 'The assistant failed', ...(se.hint ? { hint: se.hint } : {}) })
        } finally {
          c.req.raw.signal?.removeEventListener('abort', onAbort)
          try { controller.close() } catch { /* already closed */ }
        }
      },
      cancel() { abort.abort() },
    })
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-store, no-transform', 'x-accel-buffering': 'no', vary: 'Authorization, Cookie' } })
  }
  http.post('/p/:pid/:ver/ai/assistant/:dataset', async (c) => {
    const a = projectAccess(c)
    const ctx = ctxOf(c, a, c.req.param('dataset'))
    const b = await turnBody(c, true)
    return sseTurn(c, (signal) => svc.turn({ ...b, ctx, signal }))
  })

  for (const decision of ['apply', 'discard'] as const) {
    http.post(`/p/:pid/:ver/ai/assistant/:dataset/proposals/:id/${decision}`, async (c) => {
      const a = projectAccess(c)
      const ctx = ctxOf(c, a, c.req.param('dataset'))
      // TES-456: a document proposal needs content:write, a schema change schema:write to apply (decide checks which one
      // applies); a reader dismisses their own schema proposal.
      if (decision === 'apply' && !can(a, 'schema:write')) h.need(a, 'content:write', ctx.ds.name)
      else h.need(a, 'content:read', ctx.ds.name)
      const b = await h.body(c).catch(() => ({}))
      if (typeof b?.conversationId !== 'string') throw new SepareError(400, 'bad_request', 'conversationId is required', { hint: 'Send { "conversationId": "conv_…" }' })
      return c.json(await svc.decide(ctx, b.conversationId, c.req.param('id')!, decision, { force: b.force === true }))
    })
  }

  // 2026-11-24 (assistant tools): the person's click on a held call: Run (it runs once, with their access) or Cancel.
  for (const decision of ['run', 'cancel'] as const) {
    http.post(`/p/:pid/:ver/ai/assistant/:dataset/calls/:id/${decision}`, async (c) => {
      const a = projectAccess(c)
      const ctx = ctxOf(c, a, c.req.param('dataset'))
      const b = await h.body(c).catch(() => ({}))
      if (typeof b?.conversationId !== 'string') throw new SepareError(400, 'bad_request', 'conversationId is required', { hint: 'Send { "conversationId": "conv_…" }' })
      return c.json(await svc.decideCall(ctx, b.conversationId, c.req.param('id')!, decision))
    })
  }

  // TES-456 review: a schema change the requester cannot apply goes to Tasks for people with schema:write.
  http.post('/p/:pid/:ver/ai/assistant/:dataset/proposals/:id/request', async (c) => {
    const a = projectAccess(c)
    const ctx = ctxOf(c, a, c.req.param('dataset'))
    h.need(a, 'content:read', ctx.ds.name)
    const b = await h.body(c).catch(() => ({}))
    if (typeof b?.conversationId !== 'string') throw new SepareError(400, 'bad_request', 'conversationId is required', { hint: 'Send { "conversationId": "conv_…" }' })
    return c.json(svc.sendToTasks(ctx, b.conversationId, c.req.param('id')!))
  })

  // ---------------------------------------------------------------------------------------------- instance audit
  // TES-781: ?scope=instance lists only the conversations outside projects (projectId null, projectName null); a
  // project's (?project=<id>) or every conversation of both scopes without either.
  http.get('/v1/instance/ai/conversations', (c) => {
    h.instanceAdmin(c)
    const project = c.req.query('project') || undefined
    const scope = c.req.query('scope') || undefined
    if (scope !== undefined && scope !== 'instance' && scope !== 'project') throw new SepareError(400, 'bad_request', 'scope must be instance or project', { hint: 'Leave scope out for every conversation' })
    if (project && scope === 'instance') throw new SepareError(400, 'bad_request', 'project and scope=instance exclude each other', { hint: 'Pass one of them' })
    if (project && !app.admin.project(project)) throw new SepareError(404, 'not_found', `Project ${project} not found`, { hint: 'GET /v1/projects (MCP list_projects) lists the project ids' })
    const pg = page(c)
    for (const p of project ? [{ id: project }] : app.admin.listProjects()) svc.sweep(p.id)
    if (!project) svc.sweep(null)
    const r = svc.store.list({ projectId: scope === 'instance' ? null : project, scope: scope === 'project' ? 'project' : undefined, userId: c.req.query('user') || undefined, model: c.req.query('model') || undefined,
      from: isoOrNull(c.req.query('from'), 'from'), to: isoOrNull(c.req.query('to'), 'to'), q: c.req.query('q') || undefined }, pg)
    const names = new Map(app.admin.listProjects().map((p) => [p.id, p.name]))
    c.header('Cache-Control', 'private, no-store')
    return c.json({ conversations: r.conversations.map((cv) => ({ ...row(cv, true), projectName: cv.projectId ? names.get(cv.projectId) ?? cv.projectId : null })), ...pageInfo(pg, r.total) })
  })
  http.get('/v1/instance/ai/conversations/:id', (c) => {
    h.instanceAdmin(c)
    const cv = svc.store.get(c.req.param('id'))
    if (!cv) throw new SepareError(404, 'not_found', 'Conversation not found', { hint: 'GET …/ai/assistant/conversations lists yours (project admins: ?all=1; MCP list_ai_runs { kind: "conversation" })' })
    return c.json(readConversation(c, { principal: c.get('principal') }, cv, 'instance'))
  })

  // ---------------------------------------------------------------------------------------------- instance scope (TES-781)
  /** The person signed in (401 anonymous; 403 tokens and agent credentials: the assistant is the Studio's). */
  const personAt = (c: Context<Env>) => {
    const p = c.get('principal')
    if (p.kind === 'anonymous') throw unauthorized()
    return personOf(p)
  }
  const notYours = () => new SepareError(404, 'not_found', 'Conversation not found', { hint: 'GET /v1/ai/assistant/conversations lists your conversations outside projects' })
  const instanceConversation = (c: Context<Env>) => {
    const p = personAt(c)
    const cv = svc.store.get(c.req.param('id')!)
    if (!cv || cv.projectId !== null || cv.userId !== p.user.id) throw notYours()
    return { p, cv }
  }
  http.get('/v1/ai/assistant/status', (c) => {
    const p = c.get('principal')
    if (p.kind === 'anonymous') throw unauthorized()
    const st = instanceStatus(app, p)
    c.header('Cache-Control', 'private, no-store')
    return c.json({ ...st, ...personasOf(instancePersonas(app), p.kind === 'user' ? p.user.id : null, null), canPropose: false, canAudit: isSuperadmin(p), limits: { stepsPerTurn: MAX_STEPS, messageChars: MAX_MESSAGE_CHARS, messagesPerMinute: svc.rateLimit } })
  })
  http.get('/v1/ai/assistant/conversations', (c) => {
    const p = personAt(c)
    const pg = page(c)
    svc.sweep(null)
    const r = svc.store.list({ projectId: null, userId: p.user.id, model: c.req.query('model') || undefined, from: isoOrNull(c.req.query('from'), 'from'), to: isoOrNull(c.req.query('to'), 'to'), q: c.req.query('q') || undefined }, pg)
    c.header('Cache-Control', 'private, no-store')
    return c.json({ conversations: r.conversations.map((cv) => row(cv, false)), ...pageInfo(pg, r.total) })
  })
  http.get('/v1/ai/assistant/conversations/:id', (c) => {
    const { p, cv } = instanceConversation(c)
    return c.json(readConversation(c, { principal: p }, cv, 'instance'))
  })
  http.patch('/v1/ai/assistant/conversations/:id', async (c) => {
    const { cv } = instanceConversation(c)
    const b = await h.body(c).catch(() => ({}))
    if (typeof b?.title !== 'string' || !b.title.trim()) throw new SepareError(400, 'bad_request', 'title is required', { hint: 'Send { "title": "…" }' })
    svc.store.rename(cv.id, b.title.trim())
    return c.json({ conversation: row(svc.store.get(cv.id)!, false) })
  })
  http.delete('/v1/ai/assistant/conversations/:id', (c) => {
    const { p, cv } = instanceConversation(c)
    svc.store.delete(cv.id)
    app.activity.record({ action: 'ai.conversation_deleted', projectId: null, actor: p, target: { type: 'conversation', id: cv.id } })
    return c.json({ ok: true })
  })
  http.post('/v1/ai/assistant', async (c) => {
    const p = personAt(c)
    const b = await turnBody(c, false)
    return sseTurn(c, (signal) => svc.instanceTurn({ ...b, principal: p, signal }))
  })
  for (const decision of ['run', 'cancel'] as const) {
    http.post(`/v1/ai/assistant/calls/:id/${decision}`, async (c) => {
      const p = personAt(c)
      const b = await h.body(c).catch(() => ({}))
      if (typeof b?.conversationId !== 'string') throw new SepareError(400, 'bad_request', 'conversationId is required', { hint: 'Send { "conversationId": "conv_…" }' })
      return c.json(await svc.decideInstanceCall(p, b.conversationId, c.req.param('id')!, decision))
    })
  }
}
