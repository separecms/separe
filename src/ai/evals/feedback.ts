// TES-551 (M5): feedback on AI answers (design §11.2): thumbs up or down, with an optional note, on an assistant answer
// (messageId) or an agent run (runId). One rating per person (or credential) and answer; rating null takes it back.
// Who may: an assistant answer only by the person whose conversation it is; a run by whoever may read it (its starter
// and project admins). Admins read the project's feedback (GET …/ai/feedback) and turn a run into an eval case.
import type { App } from '../../server/context.ts'
import type { Access } from '../../auth/permissions.ts'
import { can, principalKey } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'
import { stmt } from '../../store/sqlite/db.ts'
import { agentRunner } from '../runtime/runner.ts'
import { listAgents } from '../agents.ts'
import { promptUser } from '../memory.ts'
import { evalStore, type Feedback } from './store.ts'

export const MAX_FEEDBACK_COMMENT = 1_000

export interface FeedbackInput { messageId?: unknown; runId?: unknown; rating?: unknown; comment?: unknown }

const notFound = (what: string, id: string) => new SepareError(404, 'not_found', `${what} ${id} not found`, { hint: what === 'Run' ? 'GET …/ai/runs lists the runs you may read' : 'Rate an answer of your own assistant conversation' })

/** The answer a rating is for: its target key, run, message, thread and agent; 404 for one the caller may not rate. */
function targetOf(app: App, access: Access, input: FeedbackInput) {
  const pid = access.projectId
  if (typeof input.messageId === 'string' && input.messageId) {
    const m = stmt(app.admin.db, `SELECT m.id, m.role, m.run_id, t.id AS thread_id, t.user_id, t.agent_id, t.project_id FROM ai_messages m JOIN ai_threads t ON t.id = m.conversation_id WHERE m.id = ?`).get(input.messageId) as Record<string, unknown> | undefined
    // An assistant conversation is its person's: nobody else rates (or learns of) its answers.
    if (!m || m.project_id !== pid || m.user_id !== promptUser(access) || m.role !== 'assistant') throw notFound('Answer', input.messageId)
    return { target: `message:${m.id}`, runId: m.run_id ? String(m.run_id) : null, messageId: String(m.id), threadId: String(m.thread_id), agentId: m.agent_id ? String(m.agent_id) : null }
  }
  if (typeof input.runId === 'string' && input.runId) {
    const run = agentRunner(app).runs.get(input.runId)
    if (!run || run.projectId !== pid || (principalKey(access.principal) !== run.starter && !can(access, 'admin'))) throw notFound('Run', input.runId)
    return { target: `run:${run.id}`, runId: run.id, messageId: null, threadId: run.threadId, agentId: run.agentId }
  }
  throw new SepareError(400, 'bad_request', 'messageId or runId is required', { hint: 'Rate an assistant answer ({ "messageId": "…" }) or an agent run ({ "runId": "…" })' })
}

/** Rate an answer (or take the rating back with rating null). */
export function addFeedback(app: App, access: Access, input: FeedbackInput): { feedback: ReturnType<typeof feedbackView> | null; removed?: true } {
  if (access.principal.kind === 'anonymous') throw new SepareError(401, 'unauthorized', 'Sign in to rate an answer')
  const t = targetOf(app, access, input)
  const key = principalKey(access.principal)!
  const store = evalStore(app)
  if (input.rating === null) {
    store.deleteFeedback(access.projectId, t.target, key)
    return { feedback: null, removed: true }
  }
  if (input.rating !== 'up' && input.rating !== 'down') throw new SepareError(400, 'bad_request', 'rating must be "up", "down" or null', { hint: 'null takes your rating back' })
  if (input.comment !== undefined && input.comment !== null && typeof input.comment !== 'string') throw new SepareError(400, 'bad_request', 'comment must be a text')
  const comment = typeof input.comment === 'string' ? input.comment.trim() : ''
  if (comment.length > MAX_FEEDBACK_COMMENT) throw new SepareError(400, 'bad_request', `comment: at most ${MAX_FEEDBACK_COMMENT} characters`)
  const f = store.upsertFeedback({ projectId: access.projectId, ...t, principal: key, userId: promptUser(access), rating: input.rating, comment: comment || null })
  app.activity.record({ action: 'ai.feedback_added', category: 'agents', projectId: access.projectId, actor: access, target: { type: t.runId && !t.messageId ? 'ai_run' : 'ai_message', id: t.runId ?? t.messageId ?? t.target, label: 'AI answer' },
    summary: `Rated an AI answer ${f.rating === 'up' ? 'helpful' : 'not helpful'}`, details: { target: t.target, rating: f.rating, comment: !!f.comment } })
  return { feedback: feedbackView(app, f) }
}

/** The public shape: the agent by slug, who rated it (a name, never a key of someone else for non-admins). */
export function feedbackView(app: App, f: Feedback, agents?: Map<string, { slug: string; name: string }>) {
  const a = f.agentId ? (agents ?? new Map(listAgents(app, f.projectId).map((x) => [x.id, { slug: x.slug, name: x.name }]))).get(f.agentId) : null
  const u = f.userId ? app.admin.userById(f.userId) : null
  return { id: f.id, target: f.target, runId: f.runId, messageId: f.messageId, threadId: f.threadId, agent: a ? { id: f.agentId, slug: a.slug, name: a.name } : null,
    rating: f.rating, comment: f.comment, by: u ? (u.name || u.email) : f.principal.startsWith('token:') ? 'API token' : null, createdAt: f.createdAt, updatedAt: f.updatedAt }
}

/** The project's feedback (admins), newest first, with counts. */
export function listFeedback(app: App, projectId: string, q: { rating?: string | null; agentId?: string | null; limit?: number }) {
  const agents = new Map(listAgents(app, projectId).map((x) => [x.id, { slug: x.slug, name: x.name }]))
  return { feedback: evalStore(app).listFeedback(projectId, q).map((f) => feedbackView(app, f, agents)), counts: evalStore(app).feedbackCounts(projectId) }
}

/** The caller's own ratings in a thread (the assistant panel) or of one run (its page). */
export function myFeedback(app: App, access: Access, q: { threadId?: string; runId?: string }) {
  const key = principalKey(access.principal)
  if (!key) return { feedback: [] }
  const rows = evalStore(app).listFeedback(access.projectId, { principal: key, ...(q.threadId ? { threadId: q.threadId } : {}), ...(q.runId ? { runId: q.runId } : {}), limit: 500 })
  return { feedback: rows.filter((f) => !q.runId || f.target === `run:${q.runId}`).map((f) => ({ messageId: f.messageId, runId: f.runId, rating: f.rating, comment: f.comment })) }
}
