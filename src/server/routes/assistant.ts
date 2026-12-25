// 0.37 (A1, TES-373): the AI assistant (Studio side panel) and its conversations.
//
//   GET    /p/:pid/:ver/ai/assistant/status                    can the caller use it here (name, reason, canPropose, limits, TES-777 personas)
//   POST   /p/:pid/:ver/ai/assistant/:dataset                  one turn, streamed as SSE (conversation, context, text, tool, proposal, plan, call, done, error); { continueAfter } continues after a decided call;
//                                                               { location } says where the person is in the Studio (TES-776)
//   POST   /p/:pid/:ver/ai/assistant/:dataset/proposals/:id/apply|discard   a proposal of the caller's conversation
//   POST   /p/:pid/:ver/ai/assistant/:dataset/proposals/:id/undo            undo an applied schema change (TES-945; the person)
//   POST   /p/:pid/:ver/ai/assistant/:dataset/proposals/:id/request         send a schema change to Tasks (TES-456)
//   POST   /p/:pid/:ver/ai/assistant/:dataset/calls/:id/run|cancel          a held tool call of the caller's conversation (2026-11-24)
//   GET    /p/:pid/:ver/ai/assistant/conversations             the caller's conversations; ?all=1 every user's (project admins)
//   GET    /p/:pid/:ver/ai/assistant/conversations/:id         one conversation (owner; project admins read-only, recorded)
//   PATCH  /p/:pid/:ver/ai/assistant/conversations/:id         rename (owner), or { mode }: ask | do (TES-945; the person)
//   DELETE /p/:pid/:ver/ai/assistant/conversations/:id         delete (owner)
//   GET    /v1/instance/ai/conversations[/:id]                 every conversation, both scopes (instance admins; reads recorded)
//
// TES-1000: the surface, in both scopes: the assistant's panel (default) or Craft (module craft, src/ai/assistant/craft.ts).
// ?surface=craft on status and on the lists, { surface: "craft" } in the body of a new conversation's first turn, and
// PATCH …/conversations/:id { surface: "craft" } to move one's own conversation to Craft (the person, one way).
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
//
// TES-770, both scopes (project: /p/:pid/:ver/ai/assistant/…, instance: /v1/ai/assistant/…), for the person signed in:
//
//   POST   …/:dataset/attachments  (instance: …/attachments)   upload a file for the next message (image, PDF, text; private, the owner's)
//   GET    …/:dataset/attachments/:id                          the file (its owner only)
//   DELETE …/:dataset/attachments/:id                          remove an upload not sent yet
//   POST   …/:dataset/transcribe  (instance: …/transcribe)     a spoken message as text (multipart file, language?); nothing is stored (TES-1000)
//   POST   …/:dataset/memory  (instance: …/memory)             "Remember this?": save as personal, project or instance instruction, or suggest it
//   POST   …/:dataset/memory/:id/undo  (instance: …/memory/:id/undo)  undo a save of this conversation
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Ctx } from '../../content/service.ts'
import type { Access, Principal } from '../../auth/permissions.ts'
import { can, isSuperadmin, personOf as userBehind } from '../../auth/permissions.ts'
import { SepareError, unauthorized } from '../../lib/errors.ts'
import { assistant, assistantStatus, MAX_MESSAGE_CHARS, type AssistantEvent, type AssistantPause, type TurnRequest } from '../../ai/assistant/service.ts'
import { instanceAgent, instanceRole, instanceStatus, instanceToolbox, personOf } from '../../ai/assistant/instance.ts'
import { CONVERSATION_SORTS, type Conversation } from '../../ai/assistant/store.ts'
import { assertMode, mayDoIt, readMode } from '../../ai/assistant/mode.ts' // TES-945
import { assertSurface, surfaceOf, type AssistantSurface, type CraftPlan } from '../../ai/assistant/craft.ts' // TES-1000
import { parseLocation } from '../../ai/assistant/location.ts'
import { parseRunRef } from '../../ai/assistant/run-context.ts' // TES-770
import { readPaging, pageInfo, refuseOffsetPaging } from '../../lib/paging.ts' // TES-539
import { builtinAgent } from '../../ai/agents.ts' // TES-551
import { instancePersonas, personaRow, personasAt, pickPersona, type PersonaView } from '../../ai/personas.ts' // TES-777
import { checkApiVersion, type Env, type Http, type Helpers } from './shared.ts'
import { assistantGate } from '../../ai/assistant/service.ts'
import { instanceGate } from '../../ai/assistant/instance.ts'
import { assistantAttachments, attachmentTooLarge, ATTACHMENT_LIMITS, MAX_ATTACHMENT_BYTES, type AttachmentView } from '../../ai/assistant/attachments.ts'
import { memoryBody, memoryOptions, memoryText, saveMemory, undoMemory, type MemoryWho } from '../../ai/assistant/memory.ts'
import { DOCS_DATASET, type Citation, type MemoryCard } from '../../ai/assistant/store.ts'
import { attachmentSupport } from '../../ai/provider.ts'
import { recordingTooLarge, transcribeVoice, voiceLanguage, voiceStatus, VOICE_LIMITS, type VoicePlace } from '../../ai/assistant/voice.ts' // TES-1000
import { attachmentUpload } from './comments.ts'
import { assetSecurityHeaders } from '../../media/media.ts'
import { createReadStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { inDatasetScope } from '../../auth/permissions.ts'
import { outsideProjectsClosed } from '../../auth/sso/reach.ts' // TES-582
import { sseFrame } from '../sse.ts'
import { callErrorFor, storedErrorFor } from '../../ai/provider-errors.ts'

const isoOrNull = (v: string | undefined, name: string): string | undefined => {
  if (!v) return undefined
  const t = Date.parse(v)
  if (Number.isNaN(t)) throw new SepareError(400, 'bad_request', `${name} must be a date (ISO 8601)`, { hint: `e.g. ${name}=2026-11-01` })
  return new Date(t).toISOString()
}

export function registerAssistant(http: Http, app: App, h: Helpers) {
  const svc = assistant(app)

  /** The signed-in person behind a request (not an agent credential, a token or "see as"): attachments and memory are theirs. */
  const personOnly = (p: Principal, what: string) => {
    if (p.kind !== 'user' || p.agent || p.seeAs) throw new SepareError(403, 'human_required', `${what} is for a person signed in to the Studio; agents and tokens cannot`, { hint: 'Agents send text in their own messages over MCP' })
    return p
  }
  /** TES-1000: status.voice: can the caller speak here, and for how long; else why not (the assistant's own reason first). */
  const voiceFor = (p: Principal, st: { available: true } | { available: false; reason: { code: string; message: string; hint?: string } }, place: VoicePlace) => {
    if (!st.available) return { available: false as const, reason: st.reason }
    try { personOnly(p, 'Speaking to the assistant') } catch (e) { const x = e as SepareError; return { available: false as const, reason: { code: x.code, message: x.message, ...(x.hint ? { hint: x.hint } : {}) } } }
    return voiceStatus(app, place)
  }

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
  /**
   * TES-770: a citation as this reader may see it: a document they cannot read now (another dataset, a private type,
   * deleted) shows as unavailable, without its title or id. Docs pages are public. null reader: an instance admin's audit.
   */
  /** TES-770: `[Title](doc:<dataset>/<id>)` (or `doc:<id>`) of a citation the reader cannot open → `[unavailable document](doc:unavailable)`. */
  const hideLinks = (text: string, gone: Citation[]) => text.replace(/\[([^\]]*)\]\(doc:([^)\s]+)\)/g, (all, _t: string, ref: string) => {
    const r = decodeURIComponent(ref)
    return gone.some((g) => r === `${g.dataset}/${g.id}` || r === g.id) ? '[unavailable document](doc:unavailable)' : all
  })
  const citationsFor = (a: Access | null) => {
    const loaded = new Map<string, Map<string, Record<string, unknown>> | null>()
    return (ct: Citation): Citation => {
      if (ct.dataset === DOCS_DATASET || !a) return ct
      const hidden: Citation = { id: '', dataset: '', type: '', title: '', path: '', unavailable: true }
      if (!inDatasetScope(a, ct.dataset) || !can(a, 'content:read', ct.dataset, ct.type) || !app.admin.dataset(a.projectId, ct.dataset)) return hidden
      const project = app.project(a.projectId)
      const ds = app.dataset(project, ct.dataset)
      if (!loaded.has(ct.dataset)) loaded.set(ct.dataset, app.store.load(ds) as unknown as Map<string, Record<string, unknown>>)
      const raw = loaded.get(ct.dataset)!
      const base = ct.id.replace(/^drafts\./, '')
      const doc = raw?.get(ct.id) ?? raw?.get(`drafts.${base}`) ?? raw?.get(base)
      if (!doc || !app.content.canRead({ project, ds, access: a }, doc as never)) return hidden
      return ct
    }
  }
  // TES-551 (W-G2): each answer with its run's summary (counts only), so the panel shows it without opening the steps.
  // TES-770: each question with its attachments; each citation as the reader may see it.
  const messagesOf = (cv: Conversation, reader: Access | null, person: Principal, own: boolean) => {
    const id = cv.id
    const files = assistantAttachments(app).ofConversation(id)
    const shown = svc.shownCalls(cv, reader, person, own) // TES-933: the held calls in words, for this reader
    const cite = citationsFor(reader)
    return svc.store.messages(id).map(({ transcript: _t, ...stored }) => {
      const m = stored.error ? { ...stored, error: storedErrorFor(stored.error, person) } : stored
      let out = m.steps.some((s) => s.held) ? { ...m, steps: m.steps.map((s) => (s.held ? { ...s, held: shown(s.held) } : s)) } : m
      if (m.citations.length) {
        const cited = m.citations.map(cite)
        // TES-770: the answer's own link to a document the reader cannot open now loses its text too (the title).
        const gone = m.citations.filter((_ct, i) => cited[i].unavailable)
        const content = gone.length ? hideLinks(m.content, gone) : m.content
        out = { ...out, content, citations: cited }
      }
      if (m.role === 'assistant' && m.runId) return { ...out, runSummary: svc.runSummary(m.runId) }
      const att = files.get(m.id)
      return att ? { ...out, attachments: att } : out
    })
  }
  /**
   * TES-1000: the surface a list shows: the asked one; a person's own list without it is the panel's; an audit list
   * without it holds both (undefined). A person's list of Craft is not there while the module is off.
   */
  const listedSurface = (c: Context<Env>, audit: boolean, projectId?: string): AssistantSurface | undefined => {
    const s = surfaceOf(c.req.query('surface'))
    if (audit) return s
    assertSurface(app, s ?? 'assistant', projectId)
    return s ?? 'assistant'
  }
  /** TES-539: page, pageSize (default 50, max 200), sort and order, like every list. */
  const page = (c: Context<Env>) => { refuseOffsetPaging(c.req.query()); return readPaging(c.req.query(), { sorts: CONVERSATION_SORTS, maxPageSize: 200 }) }
  /** Owner, or a project / instance admin reading for audit (recorded as ai.conversation_viewed). */
  const readConversation = (c: Context<Env>, a: { principal: Principal }, cv: Conversation, scope: 'project' | 'instance', reader: Access | null = null) => {
    const me = userBehind(a)
    const own = me !== null && cv.userId === me
    if (!own) {
      app.activity.record({ action: 'ai.conversation_viewed', category: 'agents', projectId: cv.projectId, actor: c.get('principal'), target: { type: 'conversation', id: cv.id, label: 'Assistant conversation' },
        summary: `Viewed an assistant conversation of ${userOf(cv.userId).email || cv.userId} (${scope} audit)`, details: { conversationId: cv.id, owner: cv.userId, scope } })
    }
    c.header('Cache-Control', 'private, no-store')
    return { conversation: row(cv, true, true), readOnly: !own, messages: messagesOf(cv, reader, a.principal, own) }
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
    const surface = surfaceOf(c.req.query('surface')) ?? 'assistant'
    const agent = builtinAgent(app, a.projectId, surface) // TES-551: the assistant agent; TES-1000: or Craft's
    const base = { surface, name: agent.name, agentId: agent.id, ...personasOf(personasAt(app, { projectId: a.projectId }), userBehind(a), a.projectId), canPropose: can(a, 'content:write', ctx.ds.name), canDoIt: can(a, 'content:write', ctx.ds.name) && mayDoIt(a), canAudit: can(a, 'admin'), limits: { stepsPerTurn: agent.limits.maxSteps, messageChars: MAX_MESSAGE_CHARS, messagesPerMinute: svc.rateLimit } }
    c.header('Cache-Control', 'private, no-store')
    const st = assistantStatus(app, a, surface)
    // TES-770: what "Remember this?" may do here (before a chat reads untrusted input) and what the model can read.
    const extra = { memory: { options: memoryOptions({ kind: 'project', projectId: a.projectId, principal: a.principal, access: a }, false) }, attachments: attachmentsInfo(st.available ? () => assistantGate(app, a, surface).provider : null), voice: voiceFor(a.principal, st, { access: a, dataset: ctx.ds.name }) }
    return c.json(st.available ? { available: true, ...base, ...extra, tools: svc.toolNames(ctx, surface), model: st.model } : { available: false, ...base, ...extra, reason: st.reason, ...(st.paused ? { paused: st.paused } : {}) })
  })

  // ---------------------------------------------------------------------------------------------- conversations
  http.get('/p/:pid/:ver/ai/assistant/conversations', (c) => {
    const a = projectAccess(c)
    const all = h.bool(c.req.query('all'))
    // TES-770: a person's own agent (a personal or OAuth connection, MCP call_api) lists that person's conversations.
    const me = userBehind(a)
    if (all) h.need(a, 'admin')
    else if (!me) throw new SepareError(403, 'forbidden', 'Only people have their own assistant conversations', { hint: 'Connect as yourself (a personal agent token or an OAuth connection) to list your conversations; project admins list every conversation with ?all=1' })
    const pg = page(c)
    svc.sweep(a.projectId)
    const user = all ? c.req.query('user') || undefined : me!
    const r = svc.store.list({ projectId: a.projectId, userId: user, surface: listedSurface(c, all, a.projectId), model: c.req.query('model') || undefined, from: isoOrNull(c.req.query('from'), 'from'), to: isoOrNull(c.req.query('to'), 'to'), q: c.req.query('q') || undefined }, pg)
    c.header('Cache-Control', 'private, no-store')
    return c.json({ conversations: r.conversations.map((cv) => row(cv, all)), ...pageInfo(pg, r.total) })
  })
  /**
   * TES-1000: a person's own conversation in Craft is not open while the module is off (404 module_disabled; kept, and
   * its owner can still delete it). An admin's audit reads it either way.
   */
  const openToOwner = (cv: Conversation) => assertSurface(app, cv.surface, cv.projectId ?? undefined)
  /** "Open in Craft": the person moves their own conversation from the panel (never an agent, a token or "see as"; one way). */
  const moveToCraft = (cv: Conversation, p: Principal, actor: Access | Principal) => {
    personOnly(p, 'Moving a conversation to Craft')
    assertSurface(app, 'craft', cv.projectId ?? undefined)
    if (cv.surface === 'craft') return
    svc.store.moveToCraft(cv.id, cv.projectId ? builtinAgent(app, cv.projectId, 'craft').id : instanceAgent('craft').id)
    app.activity.record({ action: 'ai.conversation_moved', category: 'agents', projectId: cv.projectId, actor, target: { type: 'conversation', id: cv.id, label: 'Assistant conversation' },
      summary: 'Opened an assistant conversation in Craft', details: { conversationId: cv.id, from: 'assistant', to: 'craft' } })
  }
  /** The surface a PATCH names: "craft", or 400 / 409 (a Craft conversation does not go back). */
  const targetSurface = (v: unknown, cv: Conversation): AssistantSurface | undefined => {
    const s = surfaceOf(v)
    if (s === 'assistant' && cv.surface === 'craft') throw new SepareError(409, 'conversation_surface', 'A conversation in Craft does not move back to the assistant\'s panel', { details: { conversationId: cv.id, surface: cv.surface }, hint: 'Go on with it in Craft, or start a new conversation in the panel' })
    return s
  }
  const projectConversation = (c: Context<Env>, a: Access) => {
    const cv = svc.store.get(c.req.param('id')!)
    const me = userBehind(a) // TES-770: the person, or their own agent
    if (!cv || cv.projectId !== a.projectId) throw new SepareError(404, 'not_found', 'Conversation not found', { hint: 'GET …/ai/assistant/conversations lists yours (project admins: ?all=1; MCP list_ai_runs { kind: "conversation" })' })
    return { cv, own: me !== null && cv.userId === me }
  }
  http.get('/p/:pid/:ver/ai/assistant/conversations/:id', (c) => {
    const a = projectAccess(c)
    const { cv, own } = projectConversation(c, a)
    if (!own && !can(a, 'admin')) throw new SepareError(404, 'not_found', 'Conversation not found', { hint: 'GET …/ai/assistant/conversations lists yours (project admins: ?all=1; MCP list_ai_runs { kind: "conversation" })' }) // other people's conversations do not exist for members
    if (own && !can(a, 'admin')) openToOwner(cv)
    return c.json(readConversation(c, a, cv, 'project', a))
  })
  http.patch('/p/:pid/:ver/ai/assistant/conversations/:id', async (c) => {
    const a = projectAccess(c)
    const { cv, own } = projectConversation(c, a)
    if (!own) throw new SepareError(404, 'not_found', 'Conversation not found', { hint: 'GET …/ai/assistant/conversations lists yours (project admins: ?all=1; MCP list_ai_runs { kind: "conversation" })' })
    const b = await h.body(c).catch(() => ({}))
    // TES-945: Ask or Do it: the person in the Studio only (not their agent, a token or "see as").
    const mode = readMode(b?.mode)
    if (mode) assertMode(a, mode)
    const surface = targetSurface(b?.surface, cv) // TES-1000
    if (surface !== 'craft') openToOwner(cv)
    if (b?.title === undefined ? !mode && !surface : typeof b.title !== 'string' || !b.title.trim()) throw new SepareError(400, 'bad_request', 'title, mode or surface is required', { hint: 'Send { "title": "…" }, { "mode": "ask" | "do" } or { "surface": "craft" }' })
    if (surface === 'craft') moveToCraft(cv, a.principal, a)
    if (mode && mode !== cv.mode) {
      svc.store.setMode(cv.id, mode)
      app.activity.record({ action: 'ai.assistant_mode_changed', category: 'agents', projectId: a.projectId, actor: a, target: { type: 'conversation', id: cv.id, label: 'Assistant conversation' },
        summary: mode === 'do' ? 'Let the assistant make safe changes without a click' : 'Set the assistant to ask before every change', details: { conversationId: cv.id, mode } })
    }
    if (typeof b?.title === 'string') svc.store.rename(cv.id, b.title.trim())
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
    if (!b || typeof b !== 'object') throw new SepareError(400, 'bad_request', `Send a JSON body { message, conversationId?, ${documents ? 'documentId?, ' : ''}location?, persona?, surface?, run? }`)
    if (b.conversationId !== undefined && b.conversationId !== null && typeof b.conversationId !== 'string') throw new SepareError(400, 'bad_request', 'conversationId must be a string')
    if (b.documentId !== undefined && b.documentId !== null && (!documents || typeof b.documentId !== 'string')) {
      throw new SepareError(400, 'bad_request', documents ? 'documentId must be a string' : 'documentId belongs to a project\'s assistant', { hint: documents ? undefined : 'POST /p/<project>/v1/ai/assistant/<dataset> asks with an open document' })
    }
    if (b.continueAfter !== undefined && b.continueAfter !== null && typeof b.continueAfter !== 'string') throw new SepareError(400, 'bad_request', 'continueAfter must be a call id')
    const location = parseLocation(b.location) // TES-776: 400 invalid_location for a wrong shape, unknown keys or over a cap
    const run = parseRunRef(b.run) // TES-770: Continue in chat (400 invalid_run)
    if (b.persona !== undefined && b.persona !== null && typeof b.persona !== 'string') throw new SepareError(400, 'bad_request', 'persona must be a persona id', { hint: 'GET …/ai/assistant/status lists the personas' })
    const mode = readMode(b.mode) // TES-945
    return { conversationId: b.conversationId ?? null, ...(mode ? { mode } : {}), message: typeof b.message === 'string' ? b.message : '', documentId: b.documentId ?? null, location, persona: b.persona || null, surface: surfaceOf(b.surface) ?? null, attachments: b.attachments ?? null,
      continueAfter: typeof b.continueAfter === 'string' ? b.continueAfter : null, requestId: c.get('requestId') ?? null, run, ...(documents && b.assets !== undefined ? { assets: b.assets } : {}) }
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
          send({ type: 'error', ...callErrorFor(e, c.get('principal'), 'assistant answer') })
        } finally {
          c.req.raw.signal?.removeEventListener('abort', onAbort)
          try { controller.close() } catch { /* already closed */ }
        }
      },
      cancel() { abort.abort() },
    })
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-store, no-transform', 'x-accel-buffering': 'no', vary: 'Authorization, Cookie' } })
  }
  /**
   * TES-815: a turn as one JSON answer (`?format=json`: MCP ask_assistant, scripts): the same turn, its events collected
   * into the answer, the citations, the proposals and the calls that wait for the person, the new title and the usage.
   * The checks before the first event are plain errors as in the stream; a failure later is `error` in the answer.
   */
  const jsonTurn = async (c: Context<Env>, start: (signal: AbortSignal) => AsyncGenerator<AssistantEvent>) => {
    const abort = new AbortController()
    const onAbort = () => abort.abort()
    c.req.raw.signal?.addEventListener('abort', onAbort)
    const out = { conversationId: '', surface: 'assistant' as AssistantSurface, title: '', created: false, answer: '', citations: [] as Citation[], proposals: [] as unknown[], waiting: [] as unknown[], steps: [] as { name: string; status: string; summary?: string }[],
      context: null as unknown, plan: undefined as CraftPlan | undefined, usage: null as unknown, model: null as string | null, tainted: false, messageId: null as string | null, runId: null as string | null, error: null as { code: string; message: string; hint?: string } | null }
    let started = false
    try {
      for await (const e of start(abort.signal)) {
        started = true
        if (e.type === 'conversation') Object.assign(out, { conversationId: e.id, surface: e.surface, title: e.title, created: e.created })
        else if (e.type === 'text') out.answer += e.text
        else if (e.type === 'tool' && e.status !== 'running') out.steps.push({ name: e.name, status: e.status, ...(e.summary ? { summary: e.summary } : {}) })
        else if (e.type === 'proposal') out.proposals.push(e.proposal)
        else if (e.type === 'call') out.waiting.push({ stepId: e.stepId, ...e.call })
        else if (e.type === 'plan') out.plan = e.plan
        else if (e.type === 'context') out.context = e.context
        else if (e.type === 'title') out.title = e.title
        else if (e.type === 'error') out.error = { code: e.code, message: e.message, ...(e.hint ? { hint: e.hint } : {}) }
        else if (e.type === 'done') Object.assign(out, { citations: e.citations, usage: e.usage, model: e.model, tainted: e.tainted, messageId: e.messageId, runId: e.runId })
      }
    } catch (e) {
      if (!started) throw e
      out.error = callErrorFor(e, c.get('principal'), 'assistant answer')
    } finally {
      c.req.raw.signal?.removeEventListener('abort', onAbort)
    }
    c.header('Cache-Control', 'private, no-store')
    return c.json(out)
  }
  http.post('/p/:pid/:ver/ai/assistant/:dataset', async (c) => {
    const a = projectAccess(c)
    const ctx = ctxOf(c, a, c.req.param('dataset'))
    const b = await turnBody(c, true)
    const json = c.req.query('format') === 'json'
    if (c.req.query('format') !== undefined && !json) throw new SepareError(400, 'bad_request', 'format must be json', { hint: 'Leave format out for the event stream, or send ?format=json for one JSON answer' })
    // TES-815: media assets of the dataset as attachments (MCP ask_assistant): through the upload's checks, as the person's.
    const assets = (b as { assets?: unknown }).assets
    if (assets !== undefined && assets !== null) {
      if (!Array.isArray(assets) || assets.some((x) => typeof x !== 'string' || !x)) throw new SepareError(400, 'bad_request', 'assets must be a list of asset ids', { hint: 'Send { "assets": ["image-…", "file-…"] } (list_assets finds them)' })
      const sent = (Array.isArray(b.attachments) ? b.attachments.length : 0) + assets.length
      if (sent > ATTACHMENT_LIMITS.perMessage) throw new SepareError(400, 'ai_attachment_limit', `At most ${ATTACHMENT_LIMITS.perMessage} files on one message`, { details: { max: ATTACHMENT_LIMITS.perMessage, sent }, hint: 'Send the rest with the next message' })
      const person = userBehind(a)
      if (!person) throw new SepareError(403, 'forbidden', 'Attachments belong to a person', { hint: 'Connect as yourself (a personal agent token or an OAuth connection)' })
      const { provider } = assistantGate(app, a) // the turn asks for Craft's own switch
      const ids: string[] = []
      // A turn refused before it starts (a foreign conversation, the rate limit) leaves no waiting uploads behind.
      const drop = async () => { for (const id of ids) await assistantAttachments(app).remove(id, person, a.projectId).catch(() => undefined) }
      try {
        for (const id of assets as string[]) ids.push((await assistantAttachments(app).fromAsset({ ctx, assetId: id, userId: person, provider })).id)
        b.attachments = [...(Array.isArray(b.attachments) ? b.attachments : []), ...ids]
        return await (json ? jsonTurn : sseTurn)(c, (signal) => svc.turn({ ...b, ctx, signal }))
      } catch (e) { await drop(); throw e }
    }
    return (json ? jsonTurn : sseTurn)(c, (signal) => svc.turn({ ...b, ctx, signal }))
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
      return c.json(await svc.decide(ctx, b.conversationId, c.req.param('id')!, decision, { force: b.force === true, ...(decision === 'apply' && b.paths !== undefined ? { paths: b.paths } : {}) }))
    })
  }

  // 2026-11-24 (assistant tools): the person's click on a held call: Run (it runs once, with their access) or Cancel.
  for (const decision of ['run', 'cancel'] as const) {
    http.post(`/p/:pid/:ver/ai/assistant/:dataset/calls/:id/${decision}`, async (c) => {
      const a = projectAccess(c)
      const ctx = ctxOf(c, a, c.req.param('dataset'))
      const b = await h.body(c).catch(() => ({}))
      if (typeof b?.conversationId !== 'string') throw new SepareError(400, 'bad_request', 'conversationId is required', { hint: 'Send { "conversationId": "conv_…" }' })
      // TES-931: the proposed changes to apply before the call ("Apply and publish").
      if (b.apply !== undefined && (!Array.isArray(b.apply) || b.apply.length > 50 || b.apply.some((x: unknown) => typeof x !== 'string'))) throw new SepareError(400, 'bad_request', 'apply must list proposal ids', { hint: 'Send { "conversationId": "conv_…", "apply": ["<proposal id>"] }' })
      return c.json(await svc.decideCall(ctx, b.conversationId, c.req.param('id')!, decision, null, b.apply))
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

  // TES-945: undo a schema change applied in the caller's conversation (409 schema_undo_loses_content without confirm).
  http.post('/p/:pid/:ver/ai/assistant/:dataset/proposals/:id/undo', async (c) => {
    const a = projectAccess(c)
    const ctx = ctxOf(c, a, c.req.param('dataset'))
    h.need(a, 'schema:write')
    const b = await h.body(c).catch(() => ({}))
    if (typeof b?.conversationId !== 'string') throw new SepareError(400, 'bad_request', 'conversationId is required', { hint: 'Send { "conversationId": "conv_…" }' })
    return c.json(await svc.undo(ctx, b.conversationId, c.req.param('id')!, { confirm: b.confirm === true }))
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
    const r = svc.store.list({ projectId: scope === 'instance' ? null : project, scope: scope === 'project' ? 'project' : undefined, userId: c.req.query('user') || undefined, surface: surfaceOf(c.req.query('surface')), model: c.req.query('model') || undefined,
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
  /** The person signed in (401 anonymous; 403 tokens and agent credentials: the assistant is the Studio's), in a session that opens all of theirs (TES-582). */
  const personAt = (c: Context<Env>) => {
    const p = c.get('principal')
    if (p.kind === 'anonymous') throw unauthorized()
    const person = personOf(p), closed = outsideProjectsClosed(app, person.user)
    if (closed) throw closed
    return person
  }
  const notYours = () => new SepareError(404, 'not_found', 'Conversation not found', { hint: 'GET /v1/ai/assistant/conversations lists your conversations outside projects' })
  const instanceConversation = (c: Context<Env>) => {
    const p = personAt(c)
    const cv = svc.store.get(c.req.param('id')!)
    if (!cv || cv.projectId !== null || cv.userId !== p.user.id) throw notYours()
    return { p, cv }
  }
  http.get('/v1/ai/assistant/status', { module: 'core' }, (c) => {
    const p = c.get('principal')
    if (p.kind === 'anonymous') throw unauthorized()
    const surface = surfaceOf(c.req.query('surface')) ?? 'assistant'
    const st = { surface, ...instanceStatus(app, p, surface) }
    // TES-934: without a model an instance admin can set one up here, and everyone keeps reading what they asked before.
    const user = p.kind === 'user' && !p.agent ? p : null
    const paused = user && !st.available && st.reason.code === 'llm_not_configured' && (isSuperadmin(p) || svc.store.list({ projectId: null, userId: user.user.id }, readPaging({ pageSize: '1' }, { sorts: CONVERSATION_SORTS, maxPageSize: 200 })).total > 0)
      ? { reason: 'model', until: null, period: null, canChange: isSuperadmin(p) } satisfies AssistantPause : null
    const tools = user && st.available ? instanceToolbox(app, user, instanceRole(app, user), surface) : null
    c.header('Cache-Control', 'private, no-store')
    return c.json({ ...st, ...(paused ? { paused } : {}), ...(tools ? { tools: [...tools.own, ...tools.mcp].map((t) => t.name) } : {}), ...personasOf(instancePersonas(app), p.kind === 'user' ? p.user.id : null, null), canPropose: false, canAudit: isSuperadmin(p), limits: { stepsPerTurn: instanceAgent(surface).limits.maxSteps, messageChars: MAX_MESSAGE_CHARS, messagesPerMinute: svc.rateLimit },
      memory: { options: memoryOptions({ kind: 'instance', projectId: null, principal: p, access: null }, false) }, attachments: attachmentsInfo(st.available ? () => instanceGate(app, p, surface).provider : null), voice: voiceFor(p, st, { principal: p }) })
  })
  http.get('/v1/ai/assistant/conversations', { module: 'core' }, (c) => {
    const p = personAt(c)
    const pg = page(c)
    svc.sweep(null)
    const r = svc.store.list({ projectId: null, userId: p.user.id, surface: listedSurface(c, false), model: c.req.query('model') || undefined, from: isoOrNull(c.req.query('from'), 'from'), to: isoOrNull(c.req.query('to'), 'to'), q: c.req.query('q') || undefined }, pg)
    c.header('Cache-Control', 'private, no-store')
    return c.json({ conversations: r.conversations.map((cv) => row(cv, false)), ...pageInfo(pg, r.total) })
  })
  http.get('/v1/ai/assistant/conversations/:id', { module: 'core' }, (c) => {
    const { p, cv } = instanceConversation(c)
    openToOwner(cv)
    return c.json(readConversation(c, { principal: p }, cv, 'instance'))
  })
  http.patch('/v1/ai/assistant/conversations/:id', { module: 'core' }, async (c) => {
    const { p, cv } = instanceConversation(c)
    const b = await h.body(c).catch(() => ({}))
    const surface = targetSurface(b?.surface, cv) // TES-1000
    if (surface !== 'craft') openToOwner(cv)
    if (b?.title === undefined ? !surface : typeof b.title !== 'string' || !b.title.trim()) throw new SepareError(400, 'bad_request', 'title or surface is required', { hint: 'Send { "title": "…" } or { "surface": "craft" }' })
    if (surface === 'craft') moveToCraft(cv, p, p)
    if (typeof b?.title === 'string') svc.store.rename(cv.id, b.title.trim())
    return c.json({ conversation: row(svc.store.get(cv.id)!, false) })
  })
  http.delete('/v1/ai/assistant/conversations/:id', { module: 'core' }, (c) => {
    const { p, cv } = instanceConversation(c)
    svc.store.delete(cv.id)
    app.activity.record({ action: 'ai.conversation_deleted', projectId: null, actor: p, target: { type: 'conversation', id: cv.id } })
    return c.json({ ok: true })
  })
  http.post('/v1/ai/assistant', { moduleCheck: 'route' }, async (c) => {
    const p = personAt(c)
    const b = await turnBody(c, false)
    return sseTurn(c, (signal) => svc.instanceTurn({ ...b, principal: p, signal }))
  })
  for (const decision of ['run', 'cancel'] as const) {
    http.post(`/v1/ai/assistant/calls/:id/${decision}`, { module: 'core' }, async (c) => {
      const p = personAt(c)
      const b = await h.body(c).catch(() => ({}))
      if (typeof b?.conversationId !== 'string') throw new SepareError(400, 'bad_request', 'conversationId is required', { hint: 'Send { "conversationId": "conv_…" }' })
      return c.json(await svc.decideInstanceCall(p, b.conversationId, c.req.param('id')!, decision))
    })
  }

  // ---------------------------------------------------------------------------------------------- attachments (TES-770)
  const sendFile = async (c: Context<Env>, v: AttachmentView, path: string) => {
    const inline = c.req.query('dl') === undefined && v.kind === 'image'
    const ascii = v.name.replace(/[^\x20-\x7e]|["\\]/g, '_')
    return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { status: 200, headers: {
      'content-type': v.mime, ...assetSecurityHeaders(v.mime), 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer',
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"`, 'content-length': String(statSync(path).size),
    } })
  }
  const upload = async (c: Context<Env>, userId: string, projectId: string | null, provider: Parameters<typeof attachmentSupport>[0]) => {
    const { bytes, filename } = await attachmentUpload(c, { max: MAX_ATTACHMENT_BYTES, tooLarge: attachmentTooLarge })
    return c.json({ attachment: await assistantAttachments(app).upload({ userId, projectId, bytes, name: filename, provider }) }, 201)
  }
  http.post('/p/:pid/:ver/ai/assistant/:dataset/attachments', async (c) => {
    const a = projectAccess(c)
    ctxOf(c, a, c.req.param('dataset'))
    const p = personOnly(a.principal, 'Attaching a file to the assistant')
    return upload(c, p.user.id, a.projectId, assistantGate(app, a).provider)
  })
  http.get('/p/:pid/:ver/ai/assistant/:dataset/attachments/:id', async (c) => {
    const a = projectAccess(c)
    ctxOf(c, a, c.req.param('dataset'))
    const p = personOnly(a.principal, 'An attachment of the assistant')
    const f = await assistantAttachments(app).file(c.req.param('id')!, p.user.id, a.projectId)
    return sendFile(c, f.row, f.path)
  })
  http.delete('/p/:pid/:ver/ai/assistant/:dataset/attachments/:id', async (c) => {
    const a = projectAccess(c)
    ctxOf(c, a, c.req.param('dataset'))
    const p = personOnly(a.principal, 'An attachment of the assistant')
    await assistantAttachments(app).remove(c.req.param('id')!, p.user.id, a.projectId)
    return c.json({ ok: true })
  })
  // TES-1000: speaking to the assistant: the recording goes to the Transcription model and nowhere else. A part of the
  // assistant, not of Craft: the panel has it too. Only a person at the Studio speaks; an agent sends text.
  const speech = async (c: Context<Env>, place: VoicePlace, slot: Access | Principal) => {
    const { bytes } = await attachmentUpload(c, { max: VOICE_LIMITS.bytes, tooLarge: recordingTooLarge })
    // The form was read once above; Hono keeps it. A recording sent as the body itself names its language in the query.
    const form = (c.req.header('content-type') ?? '').startsWith('multipart/form-data') ? await c.req.formData() : null
    const language = voiceLanguage(form?.get('language') ?? c.req.query('language'))
    svc.takeSlot(slot)
    c.header('Cache-Control', 'private, no-store')
    return c.json(await transcribeVoice(app, place, { bytes, language, signal: c.req.raw.signal }))
  }
  http.post('/p/:pid/:ver/ai/assistant/:dataset/transcribe', async (c) => {
    const a = projectAccess(c)
    const ctx = ctxOf(c, a, c.req.param('dataset'))
    personOnly(a.principal, 'Speaking to the assistant')
    assistantGate(app, a)
    return speech(c, { access: a, dataset: ctx.ds.name }, a)
  })
  http.post('/v1/ai/assistant/transcribe', { moduleCheck: 'route' }, async (c) => {
    const p = personOnly(personAt(c), 'Speaking to the assistant')
    instanceGate(app, p)
    return speech(c, { principal: p }, p)
  })
  http.post('/v1/ai/assistant/attachments', { moduleCheck: 'route' }, async (c) => {
    const p = personOnly(personAt(c), 'Attaching a file to the assistant')
    return upload(c, p.user.id, null, instanceGate(app, p).provider)
  })
  http.get('/v1/ai/assistant/attachments/:id', { module: 'core' }, async (c) => {
    const p = personOnly(personAt(c), 'An attachment of the assistant')
    const f = await assistantAttachments(app).file(c.req.param('id')!, p.user.id, null)
    return sendFile(c, f.row, f.path)
  })
  http.delete('/v1/ai/assistant/attachments/:id', { module: 'core' }, async (c) => {
    const p = personOnly(personAt(c), 'An attachment of the assistant')
    await assistantAttachments(app).remove(c.req.param('id')!, p.user.id, null)
    return c.json({ ok: true })
  })

  // ---------------------------------------------------------------------------------------------- "Remember this?" (TES-770)
  /** The person's own conversation in this scope (404 otherwise). */
  const myConversation = (b: Record<string, unknown>, userId: string, projectId: string | null) => {
    const cv = typeof b.conversationId === 'string' ? svc.store.get(b.conversationId) : null
    if (!cv || cv.userId !== userId || cv.projectId !== projectId) throw new SepareError(404, 'not_found', 'Conversation not found', { hint: 'Send the conversationId of your own conversation here' })
    return cv
  }
  /** The card a click answers (messageId and stepId), updated on its step so the chat shows it after a reload. */
  const updateCard = (cv: Conversation, b: Record<string, unknown>, patch: (m: MemoryCard) => MemoryCard) => {
    if (typeof b.messageId !== 'string' || typeof b.stepId !== 'string') return null
    const m = svc.store.message(b.messageId)
    const step = m && m.conversationId === cv.id ? m.steps.find((x) => x.id === b.stepId && x.memory) : null
    if (!m || !step?.memory) throw new SepareError(404, 'not_found', 'This card is not part of the conversation', { hint: 'Leave messageId and stepId out to save without a card' })
    step.memory = patch(step.memory)
    svc.store.updateMessage(m.id, { steps: m.steps })
    return step.memory
  }
  const remember = async (c: Context<Env>, who: MemoryWho, userId: string) => {
    const b = memoryBody(await h.body(c).catch(() => null))
    const cv = myConversation(b, userId, who.projectId)
    if (b.target === 'dismiss') return c.json({ card: updateCard(cv, b, (m) => ({ ...m, status: 'dismissed' })) })
    const { title, body } = memoryText(b)
    const run = svc.store.messages(cv.id).filter((m) => m.role === 'assistant' && m.runId).pop()
    const saved = saveMemory(app, who, { conversationId: cv.id, runId: run?.runId ?? null, target: b.target, title, body, tainted: svc.runs.threadTainted(cv.id) })
    const card = updateCard(cv, b, (m) => ({ ...m, status: 'saved', saved: { target: saved.target, instructionId: saved.instructionId, status: saved.status, at: saved.at } }))
    return c.json({ saved, card }, 201)
  }
  const forget = async (c: Context<Env>, who: MemoryWho, userId: string) => {
    const b = memoryBody(await h.body(c).catch(() => null))
    const cv = myConversation(b, userId, who.projectId)
    const r = undoMemory(app, who, { conversationId: cv.id, instructionId: c.req.param('id') })
    const card = updateCard(cv, b, (m) => { const { saved: _s, ...rest } = m; return { ...rest, status: 'pending' } })
    return c.json({ ...r, card })
  }
  http.post('/p/:pid/:ver/ai/assistant/:dataset/memory', async (c) => {
    const a = projectAccess(c)
    ctxOf(c, a, c.req.param('dataset'))
    const p = personOnly(a.principal, 'Saving a memory from a chat')
    return remember(c, { kind: 'project', projectId: a.projectId, principal: p, access: a }, p.user.id)
  })
  http.post('/p/:pid/:ver/ai/assistant/:dataset/memory/:id/undo', async (c) => {
    const a = projectAccess(c)
    ctxOf(c, a, c.req.param('dataset'))
    const p = personOnly(a.principal, 'Undoing a memory from a chat')
    return forget(c, { kind: 'project', projectId: a.projectId, principal: p, access: a }, p.user.id)
  })
  http.post('/v1/ai/assistant/memory', { module: 'core' }, async (c) => {
    const p = personOnly(personAt(c), 'Saving a memory from a chat')
    return remember(c, { kind: 'instance', projectId: null, principal: p, access: null }, p.user.id)
  })
  http.post('/v1/ai/assistant/memory/:id/undo', { module: 'core' }, async (c) => {
    const p = personOnly(personAt(c), 'Undoing a memory from a chat')
    return forget(c, { kind: 'instance', projectId: null, principal: p, access: null }, p.user.id)
  })
}

/**
 * TES-770: what the chat may attach here: images when the model sees them, PDFs and text files whenever there is a
 * model. TES-815: `pdfAs` says how a PDF reaches it: `file` (the model reads PDF files) or `text` (its extracted text).
 */
function attachmentsInfo(provider: (() => Parameters<typeof attachmentSupport>[0]) | null) {
  let can: { images: boolean; pdf: boolean; pdfAs: 'file' | 'text' | null } = { images: false, pdf: false, pdfAs: null }
  try { if (provider) { const s = attachmentSupport(provider()); can = { images: s.images, pdf: true, pdfAs: s.pdf === 'native' ? 'file' : 'text' } } } catch { /* no model: nothing to attach */ }
  return { ...can, text: !!provider, limits: { perMessage: ATTACHMENT_LIMITS.perMessage, imageBytes: ATTACHMENT_LIMITS.imageBytes, pdfBytes: ATTACHMENT_LIMITS.pdfBytes, textBytes: ATTACHMENT_LIMITS.textBytes } }
}
