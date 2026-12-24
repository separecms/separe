// TES-828: the AI area of the Demo site has a history, so Settings › AI (Usage, Calls, Runs, Conversations, Agents)
// shows what a team that uses AI sees after two weeks. Nothing here calls a model: every row is written through the
// stores the real paths use (the AI log, the run store, the conversation store), with made-up token counts, costs at
// plausible prices and times relative to the seed (the stores stamp "now"; the times are moved back afterwards).
//
//   - The Researcher (a recipe agent: role viewer, it changes nothing) is turned on, with four runs over the last days:
//     three answered with a report (model calls, the documents it searched and read), one failed when the provider did
//     not answer in time. TES-844: two more runs of the demo admin: one paused (Resume or Take over on its page) and
//     one the demo admin took over, whose page lists the step it had planned next. TES-932: one more stopped at the
//     output limit in the middle of its answer: its page says so, and Continue goes on with it.
//   - One assistant conversation of the demo admin (demo@example.com) about SEO descriptions: two turns, the handbook
//     page the answer cites, and the posts it found.
//   - TES-1000: one Craft conversation of the demo admin: a page about workshops, with Craft's plan (one step done, one
//     that a developer has to do, one for the reader) and the draft it made (written through the content service).
//   - AI actions and translations of the team in the AI log: alt text, SEO fields, a summary, a release summary, a
//     translation into German, a call the provider refused with an error, and one of the translator, whose role may not
//     use AI (refused, no cost).
// Checked by test/demo-showcase.test.ts; listed in docs/getting-started/demo/what-the-demo-shows.md (Agents and AI).
import type { App } from '../../server/context.ts'
import type { User } from '../../store/types.ts'
import type { Ctx } from '../../content/service.ts'
import type { AgentTag } from '../../store/types.ts'
import { stmt } from '../../store/sqlite/db.ts'
import { resolveAccess } from '../../auth/permissions.ts'
import { moduleEnabled } from '../../modules.ts'
import { builtinAgent, listAgents } from '../../ai/agents.ts'
import { updateCustomAgent } from '../../ai/custom-agents.ts'
import { recordAiUsage, type AiCallRecord } from '../../ai/log.ts'
import { RunStore, type Run } from '../../ai/runtime/store.ts'
import { agentRunner, initialState, type LoopState } from '../../ai/runtime/runner.ts' // TES-844: pause and take over, as a person does
import { limitError } from '../../ai/runtime/turn-end.ts' // TES-932
import { ConversationStore, type Citation, type ProposalView, type StepView } from '../../ai/assistant/store.ts'
import { checkPlan, type AssistantSurface } from '../../ai/assistant/craft.ts' // TES-1000
import { studioPath } from '../../ai/knowledge.ts'
import { HANDBOOK_PAGES, handbookId } from './handbook-pages.ts'

/** The recipe agent the demo turns on: a viewer that reads and reports, so it is safe to be on in a demo. */
export const DEMO_AGENT_ON = 'researcher'
/** The tasks of the Researcher's runs, oldest first; the last one failed. */
export const DEMO_RESEARCH_TASKS = [
  'What do our handbook and posts say about alt text? List the facts with their sources.',
  'Which handbook pages are due for review next?',
  'Collect the facts for the newsletter: what we published lately.',
  'Compare what our posts say about structured content with the handbook page "Our two sites".',
] as const
/** TES-844: the demo admin's paused run of the Researcher, and the run the demo admin took over. */
export const DEMO_PAUSED_TASK = 'Which posts still link to the old pricing page?'
export const DEMO_TAKEN_OVER_TASK = 'Check the handbook page "Our two sites" against what the latest posts say.'
/** TES-932: the demo admin's run of the Researcher that stopped at the output limit before it was done. */
export const DEMO_STOPPED_TASK = 'List every claim in our last seven posts with its source, one table per post.'
/** The demo admin's assistant conversation (its first message is its title). */
export const DEMO_CONVERSATION = 'How long can an SEO description be?'
/** TES-1000: the demo admin's Craft conversation, and the draft page it made. */
export const DEMO_CRAFT_CONVERSATION = 'We run workshops for editors. Make a page about them, and a form for feedback after each one.'
export const DEMO_CRAFT_PAGE = 'workshops-for-editors'
/** The models the made-up history names (no model ran): the large one for agents and the assistant, the small one for actions. */
export const DEMO_MODELS = { large: 'demo-model', small: 'demo-model-mini' } as const
/** USD per million tokens (input, output): what the history's costs are computed with. */
const PRICE: Record<string, [number, number]> = { [DEMO_MODELS.large]: [3, 15], [DEMO_MODELS.small]: [0.15, 0.6] }

const DAY = 864e5
const iso = (ms: number) => new Date(ms).toISOString()
const cost = (model: string, input: number, output: number) => Math.round(((input * PRICE[model][0] + output * PRICE[model][1]) / 1e6) * 1e6) / 1e6

export interface AiHistory { agentId: string | null; runIds: string[]; conversationId: string | null; /** TES-1000 */ craftConversationId: string | null; calls: number }

/**
 * The AI history of the demo project. `byKey` are the demo people (src/cli/seed/people.ts); `now` anchors the times
 * (default: the time of the seed). Nothing is written while the AI module is off; the runs need the agents module too.
 * Idempotent: a project that has the conversation already is left as it is.
 */
export function seedAiHistory(app: App, o: { ctx: Ctx; owner: User; byKey: Record<string, User>; releaseId?: string | null; now?: number }): AiHistory {
  const pid = o.ctx.project.id
  const out: AiHistory = { agentId: null, runIds: [], conversationId: null, craftConversationId: null, calls: 0 }
  if (!moduleEnabled(app, 'ai', pid)) return out
  const conversations = new ConversationStore(app.admin.db)
  if (conversations.list({ projectId: pid, userId: o.owner.id }, { page: 1, pageSize: 50, offset: 0, sort: 'updated', order: 'desc' }).conversations.some((c) => c.title === DEMO_CONVERSATION)) return out
  const now = o.now ?? Date.now()
  const midnight = now - (now % DAY)
  /** A time `days` before the seed's day at hour:minute UTC (the team works 8 to 17 in Bratislava), never in the future. */
  const at = (days: number, hour: number, minute = 0) => Math.min(midnight - days * DAY + (hour * 60 + minute) * 60_000, now - 3_600_000)
  const person = (k: string) => o.byKey[k] ?? o.owner
  const runs = new RunStore(app.admin.db)
  const db = app.admin.db

  // ---------------------------------------------------------------- the AI log: actions and translations
  const call = (ts: number, who: User, e: Omit<AiCallRecord, 'projectId' | 'ts' | 'principal' | 'provider' | 'status'> & { status?: AiCallRecord['status']; model?: string; tokens?: [number, number] }) => {
    const model = e.model ?? DEMO_MODELS.small
    const [input, output] = e.tokens ?? [0, 0]
    const status = e.status ?? 'ok'
    recordAiUsage(app, {
      ...e, projectId: pid, ts: iso(ts), principal: { kind: 'user', user: who }, provider: 'demo', dataset: e.dataset ?? 'production', status, requestId: null,
      modelRequested: model, modelAnswered: status === 'ok' ? model : null,
      usage: status !== 'ok' ? null : { inputTokens: input, outputTokens: output, costUsd: cost(model, input, output) },
      details: { ...(e.details ?? {}), demo: true },
    })
    out.calls++
  }
  call(at(13, 8, 42), person('mira'), { feature: 'action', tokens: [1850, 64], latencyMs: 2100, details: { action: 'altText', documentId: 'hello-world' } })
  call(at(12, 13, 5), person('kenji'), { feature: 'action', tokens: [2420, 118], latencyMs: 2600, details: { action: 'seo', documentId: 'type-for-long-articles' } })
  call(at(11, 9, 30), person('mira'), { feature: 'translate', tokens: [3120, 2980], latencyMs: 9400, details: { sourceLocale: 'en', targetLocale: 'de', segments: 14 } })
  call(at(10, 10, 12), person('lena'), { feature: 'translate', status: 'refused', errorCode: 'ai_forbidden', errorMessage: 'Your role cannot use AI in this project', latencyMs: null, details: { sourceLocale: 'en', targetLocale: 'de', segments: 9 } })
  call(at(8, 14, 20), person('amara'), { feature: 'action', tokens: [4210, 160], latencyMs: 3300, details: { action: 'summarize', documentId: 'how-we-review-posts' } })
  // A provider error, then the same action again a minute later.
  call(at(6, 11, 2), person('kenji'), { feature: 'action', status: 'error', errorCode: 'agent_provider_rate_limited', errorMessage: 'The AI provider is busy and cannot take more requests right now', latencyMs: 30_000, details: { action: 'generate', documentId: 'plain-words-for-experts' } })
  call(at(6, 11, 4), person('kenji'), { feature: 'action', tokens: [2980, 410], latencyMs: 5200, details: { action: 'generate', documentId: 'plain-words-for-experts' } })
  call(at(4, 8, 55), person('mira'), { feature: 'action', tokens: [1790, 58], latencyMs: 1900, details: { action: 'altText', documentId: 'video-on-a-fast-website' } })
  if (o.releaseId) call(at(3, 15, 40), o.owner, { feature: 'action', model: DEMO_MODELS.large, tokens: [5600, 240], latencyMs: 6100, details: { purpose: 'release_summary', releaseId: o.releaseId, documents: 3 } })
  call(at(1, 9, 15), person('amara'), { feature: 'action', tokens: [2210, 96], latencyMs: 2300, details: { action: 'seo', documentId: 'summit-members-briefing' } })

  // ---------------------------------------------------------------- the runs' and the conversation's times
  /** Steps and model calls of one run on a clock of their own; `close` moves the run and its steps to those times. */
  const timeline = (run: Run, start: number, who: { principal: AiCallRecord['principal']; principalLabel: string; feature: 'agent' | 'assistant'; agentId: string; conversationId?: string; messageId?: string }, model: string = DEMO_MODELS.large) => {
    let t = start + 400
    const times: [number, number, number][] = []
    const callIds: string[] = []
    const totals = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: 0 }
    return {
      callIds, totals, get t() { return t },
      model(input: number, output: number, latencyMs: number, fail?: { code: string; message: string }) {
        const st = runs.startStep(run.id, 'model', model)
        const usd = fail ? 0 : cost(model, input, output)
        const id = recordAiUsage(app, { projectId: pid, ...who, provider: 'demo', dataset: 'production', runId: run.id, stepSeq: st.seq, ts: iso(t), requestId: null,
          modelRequested: model, modelAnswered: fail ? null : model, usage: fail ? null : { inputTokens: input, outputTokens: output, costUsd: usd }, latencyMs,
          status: fail ? 'error' : 'ok', errorCode: fail?.code ?? null, errorMessage: fail?.message ?? null, details: { demo: true } })
        out.calls++
        callIds.push(id)
        if (!fail) {
          runs.addUsage(run.id, { inputTokens: input, outputTokens: output, costUsd: usd })
          totals.inputTokens += input; totals.outputTokens += output; totals.costUsd = Math.round((totals.costUsd + usd) * 1e6) / 1e6
        }
        runs.finishStep(run.id, st.seq, fail ? { status: 'error', callId: id, error: fail.code } : { status: 'ok', callId: id })
        times.push([st.seq, t, t + latencyMs]); t += latencyMs + 120
      },
      tool(name: string, args: Record<string, unknown>, ms: number, detail: { summary: string; target: string }, resultChars: number) {
        const st = runs.startStep(run.id, 'tool', name, JSON.stringify(args))
        runs.finishStep(run.id, st.seq, { status: 'ok', resultChars, detail: { ...detail, read: true } })
        times.push([st.seq, t, t + ms]); t += ms + 80
        return { id: `call_${run.id.slice(-8)}_${st.seq}`, tool: name, args: JSON.stringify(args), status: 'ok' as const, summary: detail.summary, target: detail.target, read: true, ms }
      },
      close() {
        for (const [seq, a, b] of times) stmt(db, 'UPDATE ai_run_steps SET started_at = ?, finished_at = ? WHERE run_id = ? AND seq = ?').run(iso(a), iso(b), run.id, seq)
        stmt(db, 'UPDATE ai_runs SET created_at = ?, started_at = ?, finished_at = ?, updated_at = ?, active_ms = ? WHERE id = ?').run(iso(start), iso(start + 200), iso(t), iso(t), t - start, run.id)
      },
    }
  }

  // ---------------------------------------------------------------- the Researcher: on, with five runs
  const researcher = moduleEnabled(app, 'agents', pid) ? listAgents(app, pid).find((a) => a.slug === DEMO_AGENT_ON) : undefined
  if (researcher) {
    const ownerAccess = resolveAccess({ kind: 'user', user: o.owner }, pid, () => 'owner')
    if (!researcher.enabled) updateCustomAgent(app, ownerAccess, researcher, { enabled: true })
    const agent = listAgents(app, pid).find((a) => a.slug === DEMO_AGENT_ON) ?? researcher
    out.agentId = agent.id
    const who = { principal: `agent:${agent.id}`, principalLabel: agent.name, feature: 'agent' as const, agentId: agent.id }
    const page = (id: string) => HANDBOOK_PAGES.find((p) => p.id === id)?.title ?? id
    const research = (start: number, starter: User, task: string, work: (tl: ReturnType<typeof timeline>) => { answer: string; toolCalls: number } | { answer?: string; toolCalls?: number; error: { code: string; message: string; hint?: string; details?: unknown } }, state: Partial<LoopState> = {}, model: string = DEMO_MODELS.large) => {
      const run = runs.createQueued({ projectId: pid, dataset: 'production', trigger: 'studio', starter: `user:${starter.id}`, userId: starter.id, starterAs: { kind: 'user', id: starter.id }, state,
        agentId: agent.id, agentVersion: agent.version, task, autonomy: agent.autonomy, budgetUsd: 0.2, reservedUsd: 0 })
      const tl = timeline(run, start, who, model)
      const r = work(tl)
      const result = r.answer ? { answer: r.answer, proposals: [], writes: 0, toolCalls: r.toolCalls, model } : null
      if ('error' in r) runs.finishAny(run.id, 'failed', { error: r.error, ...(result ? { result } : {}) })
      else runs.finishAny(run.id, 'succeeded', { result })
      tl.close()
      out.runIds.push(run.id)
    }
    research(at(9, 9, 20), person('mira'), DEMO_RESEARCH_TASKS[0], (tl) => {
      tl.model(2100, 140, 2400)
      tl.tool('search_documents', { query: 'alt text' }, 310, { summary: '6 documents', target: '“alt text”' }, 2860)
      tl.tool('get_document', { id: handbookId('alt-text') }, 120, { summary: 'Found', target: page('alt-text') }, 5240)
      tl.tool('get_document', { id: 'how-we-label-ai-writing' }, 110, { summary: 'Found', target: 'How we label AI-assisted writing' }, 4120)
      tl.model(9800, 520, 7900)
      return { toolCalls: 3, answer: `Four facts, each with its source:\n\n1. Alt text says what an image shows, not what it is (handbook, ${handbookId('alt-text')}).\n2. Decorative images get an empty alt text, and the handbook has an example (${handbookId('alt-text')}).\n3. The ten most read posts were audited for alt text this autumn (the handbook's backlog of ${handbookId('alt-text')}).\n4. AI-written alt text is reviewed by a person before it is published (how-we-label-ai-writing).\n\nMissing: no post explains alt text for readers; the handbook is the only full source.` }
    })
    // The pages whose review is due first, as the handbook has them.
    const due = HANDBOOK_PAGES.filter((p) => p.reviewDue).sort((a, b) => String(a.reviewDue).localeCompare(String(b.reviewDue))).slice(0, 5)
    research(at(5, 13, 5), o.owner, DEMO_RESEARCH_TASKS[1], (tl) => {
      tl.model(1900, 120, 2100)
      tl.tool('query', { query: '*[_type == "handbook" && defined(reviewDue)] | order(reviewDue asc)[0...5]{ _id, title, reviewDue, owner }' }, 140, { summary: `${due.length} documents`, target: 'Handbook page' }, 1180)
      tl.model(3900, 330, 4300)
      return { toolCalls: 1, answer: `The ${due.length} handbook pages due for review next, the earliest first:\n\n${due.map((p) => `- ${p.title} (${p.reviewDue}, ${handbookId(p.id)})`).join('\n')}\n\nEach page names its owner (Owner). Nothing was changed.` }
    })
    research(at(2, 8, 35), person('kenji'), DEMO_RESEARCH_TASKS[2], (tl) => {
      tl.model(2000, 150, 2300)
      tl.tool('query', { query: '*[_type == "post"] | order(publishedAt desc)[0...7]{ _id, title, excerpt }' }, 160, { summary: '7 documents', target: 'Post' }, 3420)
      tl.tool('get_document', { id: 'live-content-summit-2026' }, 130, { summary: 'Found', target: 'Live: Content Summit 2026 in Bratislava' }, 6810)
      tl.tool('get_document', { id: 'separe-sessions-1' }, 120, { summary: 'Found', target: 'Separe Sessions 1: structured content in plain words' }, 3950)
      tl.model(12400, 610, 8800)
      return { toolCalls: 3, answer: 'I read the seven latest posts. For the newsletter: the live blog of the Content Summit in Bratislava (the biggest story), the first episode of Separe Sessions, and the photo story of the venue. Each has an excerpt that works as the newsletter text. Not covered: what comes in January.' }
    })
    research(at(1, 14, 50), person('mira'), DEMO_RESEARCH_TASKS[3], (tl) => {
      tl.model(2050, 130, 2200)
      tl.tool('search_documents', { query: 'structured content' }, 290, { summary: '4 documents', target: '“structured content”' }, 2410)
      tl.model(0, 0, 60_000, { code: 'agent_provider_timeout', message: 'The AI provider did not answer in time' })
      return { error: { code: 'agent_provider_timeout', message: 'The AI provider did not answer in time', hint: 'Try again, or ask for less at once' } }
    })

    // TES-932: stopped at the output limit in the middle of the third table. Its state is what the model had read and
    // written, so Continue (with a model connected) goes on with that table.
    const latest = (app.content.query(o.ctx, '*[_type == "post"] | order(publishedAt desc)[0...7]{ _id, title, excerpt }', {}, 'published').result ?? []) as { _id: string; title: string; excerpt?: string }[]
    const table = (p: { _id: string; title: string }, rows: string[]) => `**${p.title}** (${p._id})\n\n| Claim | Source |\n|---|---|\n${rows.join('\n')}`
    const partial = latest.slice(0, 2).map((p) => table(p, ['| The lead of the post | the post names no source |', '| The date it gives | the post\'s own date field |'])).join('\n\n') + (latest[2] ? `\n\n**${latest[2].title}** (${latest[2]._id})\n\n| Claim | Sou` : '')
    const q = { id: 'call_claims_1', name: 'query', arguments: { query: '*[_type == "post"] | order(publishedAt desc)[0...7]{ _id, title, excerpt }' } }
    research(at(1, 10, 25), o.owner, DEMO_STOPPED_TASK, (tl) => {
      tl.model(2100, 160, 2400)
      tl.tool('query', q.arguments, 170, { summary: `${latest.length} documents`, target: 'Post' }, JSON.stringify(latest).length)
      tl.model(5200, agent.limits.maxOutputTokens, 41_000)
      tl.model(5900, agent.limits.maxOutputTokens, 39_000)
      return { toolCalls: 1, answer: partial, error: limitError('output_tokens', agent.limits.maxOutputTokens) }
    }, { ...initialState(), round: 1, toolCalls: 1, answer: [partial], model: DEMO_MODELS.small, final: true, messages: [
      { role: 'assistant', content: '', toolCalls: [q] },
      { role: 'tool', toolCallId: q.id, name: q.name, content: JSON.stringify({ result: latest }) },
      { role: 'assistant', content: partial },
    ] }, DEMO_MODELS.small)

    // TES-844: the demo admin paused a run after its first search, and took over another one: its page lists the
    // document the agent meant to read next. Both through the runner, as the run page's buttons do (no model call).
    const started = (task: string, state: Record<string, unknown>, work: (tl: ReturnType<typeof timeline>) => void) => {
      const run = runs.createQueued({ projectId: pid, dataset: 'production', trigger: 'studio', starter: `user:${o.owner.id}`, userId: o.owner.id, starterAs: { kind: 'user', id: o.owner.id }, state,
        agentId: agent.id, agentVersion: agent.version, task, autonomy: agent.autonomy, budgetUsd: 0.2, reservedUsd: 0 })
      const tl = timeline(run, Date.now() - 600_000, who)
      work(tl)
      tl.close()
      stmt(db, 'UPDATE ai_runs SET finished_at = NULL WHERE id = ?').run(run.id) // still active: the runner ends it
      out.runIds.push(run.id)
      return run
    }
    const paused = started(DEMO_PAUSED_TASK, {}, (tl) => {
      tl.model(1800, 90, 1900)
      tl.tool('search_documents', { query: 'pricing' }, 260, { summary: '3 documents', target: '“pricing”' }, 1940)
    })
    agentRunner(app).pause(ownerAccess, paused.id)
    const next = { id: 'call_sites_1', name: 'get_document', arguments: { id: handbookId('our-sites') } }
    const taken = started(DEMO_TAKEN_OVER_TASK, { messages: [], pending: [next], round: 1, toolCalls: 1, writes: 0, answer: ['The five latest posts name both sites; next I read the handbook page.'], model: 'demo-model', final: false, proposals: [] }, (tl) => {
      tl.model(1700, 110, 2000)
      tl.tool('query', { query: '*[_type == "post"] | order(publishedAt desc)[0...5]{ _id, title, excerpt }' }, 150, { summary: '5 documents', target: 'Post' }, 2210)
    })
    agentRunner(app).takeOver(ownerAccess, taken.id)
  }

  // ---------------------------------------------------------------- the demo admin's conversations
  /** A conversation of the demo admin on one surface: its turns, each answer a run with its calls. */
  const talk = (surface: AssistantSurface, title: string) => {
    const agent = builtinAgent(app, pid, surface)
    const conv = conversations.create({ projectId: pid, userId: o.owner.id, agentId: agent.id, dataset: 'production', title, surface })
    const stamps: [string, number][] = []
    return { conv, agent,
      turn(start: number, question: string, work: (tl: ReturnType<typeof timeline>) => { answer: string; steps: StepView[]; citations: Citation[]; proposals?: ProposalView[] }) {
        const asked = conversations.addMessage({ conversationId: conv.id, role: 'user', content: question, steps: [], proposals: [], citations: [], transcript: [], inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: 0, callIds: [], model: null, error: null })
        stamps.push([asked.id, start])
        const messageId = `msg_${conv.id.slice(5, 17)}${stamps.length}`
        const run = runs.create({ projectId: pid, dataset: 'production', agentId: agent.id, agentVersion: agent.version, threadId: conv.id, trigger: 'studio', starter: `user:${o.owner.id}`, userId: o.owner.id, task: question, autonomy: agent.autonomy })
        const tl = timeline(run, start + 1000, { principal: { kind: 'user', user: o.owner }, principalLabel: `${o.owner.name || o.owner.email} via AI`, feature: 'assistant', agentId: agent.id, conversationId: conv.id, messageId })
        const r = work(tl), proposals = r.proposals ?? []
        conversations.addMessage({ id: messageId, conversationId: conv.id, role: 'assistant', content: r.answer, steps: r.steps, proposals, citations: r.citations, transcript: [],
          ...tl.totals, callIds: tl.callIds, model: DEMO_MODELS.large, error: null, runId: run.id })
        runs.finish(run.id, 'succeeded', { result: { messageId, proposals: proposals.map((p) => p.id), citations: r.citations.length } })
        tl.close()
        stamps.push([messageId, tl.t])
      },
      /** The stores stamp "now": the times are moved back once the turns are written. */
      close() {
        for (const [id, ts] of stamps) stmt(db, 'UPDATE ai_messages SET created_at = ? WHERE id = ?').run(iso(ts), id)
        stmt(db, 'UPDATE ai_threads SET created_at = ?, updated_at = ? WHERE id = ?').run(iso(stamps[0][1]), iso(stamps[stamps.length - 1][1]), conv.id)
      } }
  }
  const { conv, turn, close } = talk('assistant', DEMO_CONVERSATION)
  out.conversationId = conv.id
  const pageId = handbookId('titles-and-descriptions')
  const pageTitle = HANDBOOK_PAGES.find((p) => p.id === 'titles-and-descriptions')?.title ?? pageId
  const first = at(3, 10, 14)
  turn(first, DEMO_CONVERSATION, (tl) => {
    tl.model(6200, 90, 1900)
    const steps = [
      tl.tool('search_knowledge', { q: 'SEO description length' }, 240, { summary: '2 matches · 1 in the docs', target: '“SEO description length”' }, 1640),
      tl.tool('read_page', { id: pageId }, 90, { summary: 'Found', target: pageTitle }, 2380),
    ]
    tl.model(9100, 180, 3600)
    return { steps, citations: [{ id: pageId, dataset: 'production', type: 'handbook', title: pageTitle, path: studioPath(pid, 'production', 'handbook', pageId), breadcrumb: ['Writing'] }],
      answer: `Between 120 and 160 characters ([${pageTitle}](doc:${pageId})). Use the main search phrase once. If you have nothing better than the excerpt, leave it empty: the website then uses the excerpt. The SEO panel counts the characters as you type and warns at the limits.` }
  })
  // The posts the standing goal of the SEO reviewer finds too (the same filter), read at seed time.
  const short = (app.content.query(o.ctx, '*[_type == "post" && (!defined(seo.metaDescription) || length(seo.metaDescription) < 120)] | order(title asc){ _id, title }', {}, 'published').result ?? []) as { _id: string; title: string }[]
  turn(at(3, 10, 21), 'Which blog posts need a better one?', (tl) => {
    tl.model(9800, 70, 1700)
    const steps = [tl.tool('query', { query: '*[_type == "post" && (!defined(seo.metaDescription) || length(seo.metaDescription) < 120)]{ _id, title }' }, 130, { summary: `${short.length} document${short.length === 1 ? '' : 's'}`, target: 'Post' }, 90 + short.length * 70)]
    tl.model(10_400, 150 + short.length * 20, 3100)
    const list = short.slice(0, 5).map((d) => `- [${d.title}](doc:${d._id})`).join('\n')
    return { steps, citations: short.slice(0, 5).map((d) => ({ id: d._id, dataset: 'production', type: 'post', title: d.title, path: studioPath(pid, 'production', 'post', d._id) })),
      answer: short.length
        ? `${short.length === 1 ? 'One post has' : `${short.length} posts have`} no SEO description or one under 120 characters:\n\n${list}\n\nThe SEO reviewer's standing goal *Every blog post has an SEO description* checks the same, and can propose descriptions once the agent is on.`
        : 'Every blog post has an SEO description of at least 120 characters.' }
  })
  close()
  if (!moduleEnabled(app, 'craft', pid)) return out

  // ---------------------------------------------------------------- TES-1000: the demo admin's Craft conversation
  // It looked at the project, made a page as a draft, and left the form to a developer.
  const craft = talk('craft', DEMO_CRAFT_CONVERSATION)
  const tag: AgentTag = { kind: 'llm', action: 'assistant', userId: o.owner.id, via: 'studio', label: `${o.owner.name || o.owner.email} via AI`, agentId: craft.agent.id, agentName: craft.agent.name }
  const attributes = { title: { en: 'Workshops for editors' }, parent: { _type: 'reference', _ref: 'services' }, slug: { _type: 'slug', current: DEMO_CRAFT_PAGE }, sections: [
    { _type: 'hero', _key: 'hero', variant: 'centered', heading: { en: 'Workshops for editors' }, subheading: { en: 'Half a day with your own content: plan it, write it, publish it.' } },
    { _type: 'steps', _key: 'day', variant: 'steps', heading: { en: 'How the day goes' }, items: [
      { _type: 'step', _key: 'a', title: { en: 'Look at your site' }, text: { en: 'We go through three of your pages together.' } },
      { _type: 'step', _key: 'b', title: { en: 'Write' }, text: { en: 'Everyone rewrites one page of their own.' } },
      { _type: 'step', _key: 'c', title: { en: 'Review and publish' }, text: { en: 'You review each other and publish what is ready.' } }] },
    { _type: 'faq', _key: 'faq', variant: 'split', heading: { en: 'Before you come' }, items: [
      { _type: 'question', _key: 'a', question: { en: 'What do I bring?' }, answer: { en: 'A laptop and one page you want to improve.' } }] }] }
  craft.turn(at(2, 9, 5), DEMO_CRAFT_CONVERSATION, (tl) => {
    tl.model(11_800, 420, 4200)
    const steps = [
      tl.tool('get_schema', { type: 'page' }, 60, { summary: 'Page', target: 'Page' }, 4800),
      tl.tool('get_project_context', {}, 80, { summary: 'Found', target: 'Separe Demo' }, 5200),
      tl.tool('propose_create', { type: 'page', summary: 'A page about the workshops' }, 140, { summary: 'New page (4 fields)', target: 'Workshops for editors' }, 900),
      tl.tool('set_craft_plan', { title: 'Workshops for editors' }, 10, { summary: '1 of 3 steps done, 1 blocked', target: 'Workshops for editors' }, 420),
    ]
    tl.model(14_900, 310, 3900)
    app.content.actions(o.ctx, [{ actionType: 'create', type: 'page', id: DEMO_CRAFT_PAGE, attributes: { ...attributes, _sites: ['main'] } }] as never, { agent: tag })
    const proposal: ProposalView = { id: `prop_${craft.conv.id.slice(5, 17)}`, documentId: DEMO_CRAFT_PAGE, dataset: 'production', type: 'page', typeTitle: 'Page', title: 'Workshops for editors', created: true, status: 'applied', valid: true, errors: 0,
      summary: 'A page about the workshops: what they are, how the day goes and what to bring', changes: [
        { path: 'title', label: 'Title', before: null, after: 'Workshops for editors' }, { path: 'slug', label: 'Slug', before: null, after: DEMO_CRAFT_PAGE }, { path: 'parent', label: 'Parent', before: null, after: 'Services' }, { path: 'sections', label: 'Sections', before: null, after: '3 sections: Hero, Timeline, FAQ' }] }
    return { steps, citations: [], proposals: [proposal],
      answer: `The page [Workshops for editors](doc:${DEMO_CRAFT_PAGE}) is there as a draft under Services: an opening, the three parts of the day and one question people ask. I used the sections your other pages use.

**The feedback form needs your developer.** The content model of this project lives in the website's code, so I cannot add the form myself. It needs these fields: the date of the workshop, a rating from 1 to 5, what to do better, and an optional email.

I left out the dates and the price, because I do not know them. Next, tell me both and I add them to the page.` }
  })
  conversations.setPlan(craft.conv.id, checkPlan({ title: 'Workshops for editors', steps: [
    { id: 'page', title: 'A page that says what the workshops are', status: 'done', note: 'A draft with three sections' },
    { id: 'form', title: 'A form for feedback', status: 'blocked', note: 'A developer adds it to the code of the website' },
    { id: 'publish', title: 'Dates and price added, the page read and published', status: 'todo' }] }))
  craft.close()
  out.craftConversationId = craft.conv.id
  return out
}
