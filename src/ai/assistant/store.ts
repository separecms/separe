// 0.37 (A1, TES-373): assistant conversations in the admin database (000_baseline.sql: ai_threads, ai_messages). Per
// user and project; the routes decide who may read what (the owner, or project / instance admins read-only for audit).
// TES-551: a conversation is a thread of the assistant agent (agent_id); each answer records the run that made it
// (run_id), and its proposals live in the one proposal store (src/ai/proposals.ts).
import type { TaintView } from '../runtime/taint-view.ts'
import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { nowIso } from '../../lib/ids.ts'
import { likeEscape, LIKE_ESCAPE } from '../../store/like.ts'
import type { ChatMessage } from '../provider.ts'
import type { Paging } from '../../lib/paging.ts'
import { proposalStore, type StoredProposal } from '../proposals.ts'
import type { SchemaCard } from '../schema-change.ts'
import { parseJsonColumn, num } from '../../lib/json.ts'
import type { Asks, AssistantMode } from './mode.ts'
import { storedPlan, type AssistantSurface, type CraftPlan } from './craft.ts'
import type { StoredLocation } from './location.ts'
import type { CallCheck } from '../../agent/call-check.ts'
import type { CallPreview } from '../../agent/call-preview.ts'
import { notInTrash } from '../../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

type Row = Record<string, any>

/**
 * One tool call of an answer. 2026-11-24 (assistant tools): `title` is the tool's title; a call that changes something
 * waits for the person (status "held", `held` is its card); a load_tools step records the conversation's loaded toolsets
 * after it (`toolsets`, oldest first: the state the next turn starts from).
 */
export interface StepView { id: string; tool: string; title?: string; args: string; status: 'running' | 'ok' | 'error' | 'held'; summary?: string; held?: HeldCall; toolsets?: string[]
  /** TES-770: what the step's card names (the document it read, the words it searched). */
  target?: string
  /** TES-770: the call only read (its policy facts): consecutive reads show as one line. */
  read?: boolean
  /** TES-770: how long the call took, in milliseconds. */
  ms?: number
  /** TES-770: the call's input and output as its card shows them (src/ai/runtime/step-detail.ts). */
  input?: string
  output?: string
  /** TES-770: a "Remember this?" card the assistant offered (src/ai/assistant/memory.ts). */
  memory?: MemoryCard }
/**
 * TES-770: "Remember this?" in the chat. The assistant suggests something to remember (propose_instruction); nothing is
 * saved until the person clicks one of `options`, which the server computed from their access and the run's taint.
 */
export interface MemoryCard {
  title: string; body: string; reason?: string
  /** The level the assistant suggested: the person's own preferences, or an instruction for everyone here. */
  level: 'user' | 'project' | 'instance'
  /** The run had read untrusted input when it suggested this: the card warns, and no direct save for everyone is offered. */
  tainted: boolean
  options: MemoryTarget[]
  status: 'pending' | 'saved' | 'dismissed'
  saved?: { target: MemoryTarget; instructionId: string; status: 'active' | 'pending'; at: string }
  /** What the checks noticed in the text (personal data, a link to an unknown site): the card shows it. */
  warnings?: string[]
}
/** personal: the person's own preference; project / instance: an instruction for everyone; suggest: a proposed project instruction for review. */
export type MemoryTarget = 'personal' | 'project' | 'suggest' | 'instance'
/**
 * 2026-11-24 (assistant tools): a tool call that changes something, held until the person clicks Run (or Cancel) on its
 * card in the chat. Bound to exactly this call: ai_run_approvals (tool, arguments hash, single use; src/ai/runtime/approvals.ts).
 */
export interface HeldCall {
  approvalId: string; tool: string; title: string
  /** Why it waits: "write" (a change outside a proposal), "egress" (it reaches outside Separe), or the fixed floor's reason (delete, admin, …). */
  reason: string
  /** The arguments as the card shows them (sensitive ones masked, long values shortened). */
  args: { name: string; value: string }[]
  /** It deletes, publishes or otherwise changes live data at once (the tool's destructive hint or the floor). */
  destructive: boolean
  /** TES-931: the documents it publishes. While a proposed change to one of them waits in the conversation, the card offers "Apply and publish" and the server refuses the publish alone. */
  publishes?: string[]
  /** TES-769: the call is a dry run (`dryRun: true`): the real change needs another call after it. */
  dryRun?: true
  /** TES-933: the dry run Separe made before it asked (stored; readers get it as words in `preview.check`). */
  check?: CallCheck
  /** TES-933: what the call would do, in words, for who reads it now (never stored: src/agent/call-preview.ts). */
  preview?: CallPreview
  /** TES-935: what the conversation read that makes it wait, for who reads it now (never stored). */
  because?: TaintView
  status: 'pending' | 'ran' | 'failed' | 'cancelled' | 'expired'
  expiresAt: string
  /** After Run: what the tool returned, in one line, or its error. */
  result?: string
  error?: { code: string; message: string; hint?: string }
  decidedAt?: string
}
export interface ProposalView {
  id: string; documentId: string; dataset: string; type: string; typeTitle?: string; title: string; created: boolean
  changes: { path: string; label: string; before: unknown; after: unknown }[]
  summary: string; valid: boolean; errors: number; status: 'pending' | 'applied' | 'discarded' | 'expired'
  /** 0.43 (TES-378): when Apply stops working (a pending proposal past it reads as expired). */
  expiresAt?: string
  /** TES-456: "schema" for a schema change (documentId "schema:<type>"; the card is `schema`). Left out: a document proposal. */
  kind?: 'schema'
  schema?: SchemaCard
  /** TES-456 review: a schema change its requester sent to Tasks (the task id, "aiprop:<id>"); the card here is closed. */
  sentToTasks?: string
  /** TES-770: the fields applied when the person kept only some of the proposed ones (left out: all of them). */
  appliedPaths?: string[]
  /** TES-931: the older proposals for the same document this one replaced, and the newer one that replaced this. */
  replaces?: string[]
  replacedBy?: string
  /** TES-945: the assistant applied it itself (the conversation says Do it, ./mode.ts). */
  auto?: true
  /** TES-945: why it waits for a click although the conversation says Do it. */
  asks?: Asks
  /** TES-945, an applied schema change: the version it saved and what became of the first terms. */
  outcome?: SchemaOutcome
  /** TES-945: the person undid the applied schema change. */
  undone?: { at: string; version: number }
}
export interface SchemaOutcome { version: number; terms: { taxonomy: string; title: string; written: number; published: boolean; error?: { code: string; message: string } }[] }
export type { StoredProposal }
/**
 * 0.43 (TES-378): how a turn fitted the history into the context budget: the oldest turns were summarized (stored on
 * the conversation and reused), or dropped because the summary failed.
 */
export interface ContextNote { kind: 'summarized' | 'dropped' | 'cleared'; turns: number; throughSeq?: number; error?: string
  /** TES-551 (M3): tool results of older turns replaced by a placeholder (kind cleared, or before a summary). */
  cleared?: number }
export interface Citation { id: string; dataset: string; type: string; title: string; path: string
  /** 0.37 (K1): where the page sits in its tree (ancestor titles, root first); left out for top-level pages. */
  breadcrumb?: string[]
  /** TES-770: the reader cannot open it (no access any more, or deleted): id, title and path are left out. */
  unavailable?: true }
/** TES-770: a docs page cited by the assistant (read_docs, search_docs): dataset "docs", the id is its path. */
export const DOCS_DATASET = 'docs'
export interface Totals { inputTokens: number; outputTokens: number; cachedTokens: number; costUsd: number }

export interface Conversation extends Totals {
  /** TES-781: null for a conversation of the instance scope (outside every project; scope "instance"). */
  id: string; projectId: string | null; scope: 'project' | 'instance'; userId: string; dataset: string; title: string; documentId: string | null
  /** TES-551: the agent that answers in this thread (the built-in assistant). */
  agentId: string | null
  messageCount: number; model: string | null; createdAt: string; updatedAt: string
  /** 0.43 (TES-378): the summary of the oldest turns (messages up to `throughSeq`), or null. */
  summary: { text: string; throughSeq: number; at: string } | null
  /** TES-551 (M3): tool results of the turns through this message are replayed as a placeholder (compaction step 1). */
  clearedSeq: number | null
  /** TES-777: the persona the assistant answers as (its id); null: the default of the scope. */
  persona: string | null
  /** TES-945: `ask`: every change waits for a click; `do`: the assistant makes safe changes itself (./mode.ts). */
  mode: AssistantMode
  /** TES-1000: where it lives: the assistant's panel or the Craft screen (./craft.ts). */
  surface: AssistantSurface
  /** TES-1000: the plan of a Craft conversation, as the model last set it. */
  plan: CraftPlan | null
  /** TES-770: an earlier turn read untrusted input (the "Remember this?" card warns and offers no direct save for everyone). */
  tainted: boolean
  /**
   * TES-815: where the title came from: `first` (the person's first message), `auto` (written by the model after the
   * third turn), `kept` (that attempt failed; the first title stays) or `person` (renamed; never replaced).
   */
  titleSource: TitleSource
}
/** TES-815: see Conversation.titleSource. */
export type TitleSource = 'first' | 'auto' | 'kept' | 'person'
export interface Message extends Totals {
  id: string; conversationId: string; seq: number; role: 'user' | 'assistant'; content: string
  steps: StepView[]; proposals: ProposalView[]; citations: Citation[]; transcript: ChatMessage[]
  callIds: string[]; model: string | null; error: { code: string; message: string; hint?: string } | null; createdAt: string
  /** 0.43 (TES-378): set when the turn summarized or dropped older turns to fit the context budget. */
  context?: ContextNote | null
  /** TES-551: the run that answered (assistant messages). */
  runId?: string | null
  /** TES-776: where the person was in the Studio when they asked (their messages, when the client sent a location). */
  location?: StoredLocation | null
  /** TES-777: the persona the person's message was sent with (the transcript marks a switch). */
  persona?: string | null
}

const toConversation = (r: Row): Conversation => ({
  id: r.id, projectId: r.project_id ?? null, scope: r.project_id ? 'project' : 'instance', userId: r.user_id, dataset: r.dataset, title: r.title, documentId: r.document_id ?? null, agentId: r.agent_id ?? null,
  messageCount: num(r.message_count), inputTokens: num(r.input_tokens), outputTokens: num(r.output_tokens), cachedTokens: num(r.cached_tokens),
  costUsd: Math.round(num(r.cost_usd) * 1e6) / 1e6, model: r.model ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
  summary: typeof r.summary === 'string' && r.summary ? { text: r.summary, throughSeq: num(r.summary_seq), at: r.summary_at ?? r.updated_at } : null,
  clearedSeq: r.cleared_seq === null || r.cleared_seq === undefined ? null : num(r.cleared_seq),
  persona: r.persona ?? null,
  mode: r.mode === 'do' ? 'do' : 'ask',
  surface: r.surface === 'craft' ? 'craft' : 'assistant',
  plan: storedPlan(r.plan),
  tainted: num(r.tainted) === 1,
  titleSource: r.title_source === 'auto' || r.title_source === 'kept' || r.title_source === 'person' ? r.title_source : 'first',
})
/** A pending proposal past its expiry reads as expired (the row says so once someone tries it). */
const viewOf = (p: ProposalView, now: string): ProposalView => (p.status === 'pending' && p.expiresAt && p.expiresAt < now ? { ...p, status: 'expired' } : p)
const toMessage = (r: Row): Message => ({
  id: r.id, conversationId: r.conversation_id, seq: num(r.seq), role: r.role, content: r.content,
  steps: parseJsonColumn(r.steps, []), proposals: parseJsonColumn(r.proposals, []), citations: parseJsonColumn(r.citations, []), transcript: parseJsonColumn(r.transcript, []),
  inputTokens: num(r.input_tokens), outputTokens: num(r.output_tokens), cachedTokens: num(r.cached_tokens), costUsd: Math.round(num(r.cost_usd) * 1e6) / 1e6,
  callIds: parseJsonColumn(r.call_ids, []), model: r.model ?? null, error: parseJsonColumn(r.error, null), createdAt: r.created_at, context: parseJsonColumn(r.context, null), runId: r.run_id ?? null, location: parseJsonColumn(r.location, null), persona: r.persona ?? null,
})
/** TES-539: the sort keys of the conversation list (the paging contract; default the last activity, newest first). */
export const CONVERSATION_SORTS = ['updated', 'created', 'messages', 'tokens', 'cost'] as const
export type ConversationSort = typeof CONVERSATION_SORTS[number]
const CONVERSATION_SORT_SQL: Record<ConversationSort, string> = { updated: 'updated_at', created: 'created_at', messages: 'message_count', tokens: '(input_tokens + output_tokens)', cost: 'cost_usd' }

export interface ConversationFilter {
  /** A project's conversations; null: the instance scope's (TES-781); left out: every scope. */
  projectId?: string | null; userId?: string; model?: string; from?: string; to?: string; q?: string
  /** 'project': every project's conversations, none of the instance scope (with projectId left out). */
  scope?: 'project'
  /** TES-1000: only the conversations of this surface. */
  surface?: AssistantSurface
}

export class ConversationStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  /** TES-781: projectId null starts a conversation of the instance scope (dataset ''). */
  create(c: { projectId: string | null; userId: string; dataset: string; title: string; documentId?: string | null; agentId?: string | null; persona?: string | null; mode?: AssistantMode; surface?: AssistantSurface }): Conversation {
    const now = nowIso()
    const id = `conv_${randomUUID().replace(/-/g, '').slice(0, 20)}`
    this.db.prepare('INSERT INTO ai_threads (id, project_id, user_id, agent_id, dataset, title, document_id, persona, mode, surface, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, c.projectId, c.userId, c.agentId ?? null, c.dataset, c.title.slice(0, 200), c.documentId ?? null, c.persona ?? null, c.mode === 'do' ? 'do' : null, c.surface ?? 'assistant', now, now)
    return this.get(id)!
  }
  /** TES-777: the persona of a conversation from its next message on. */
  setPersona(id: string, persona: string) { this.db.prepare('UPDATE ai_threads SET persona = ? WHERE id = ?').run(persona, id) }
  /** TES-945: whether the assistant asks or acts in a conversation, from now on. */
  setMode(id: string, mode: AssistantMode) { this.db.prepare('UPDATE ai_threads SET mode = ? WHERE id = ?').run(mode === 'do' ? 'do' : null, id) }
  /** TES-1000: "Open in Craft": the conversation moves from the panel to Craft (one way) and is answered by Craft's agent from now on. */
  moveToCraft(id: string, agentId: string | null) { this.db.prepare('UPDATE ai_threads SET surface = ?, agent_id = COALESCE(?, agent_id) WHERE id = ?').run('craft', agentId, id) }
  /** TES-1000: the plan of a Craft conversation (each call replaces it). */
  setPlan(id: string, plan: CraftPlan) { this.db.prepare('UPDATE ai_threads SET plan = ? WHERE id = ?').run(JSON.stringify(plan), id) }
  /** TES-777: the persona of the person's latest conversation in a scope (a project, or null for outside projects): their default for a new one. */
  lastPersona(userId: string, projectId: string | null): string | null {
    const r = (projectId === null
      ? this.db.prepare('SELECT persona FROM ai_threads WHERE user_id = ? AND project_id IS NULL AND persona IS NOT NULL ORDER BY updated_at DESC, id DESC LIMIT 1').get(userId)
      : this.db.prepare('SELECT persona FROM ai_threads WHERE user_id = ? AND project_id = ? AND persona IS NOT NULL ORDER BY updated_at DESC, id DESC LIMIT 1').get(userId, projectId)) as Row | undefined
    return r?.persona ?? null
  }
  get(id: string): Conversation | null {
    const r = this.db.prepare('SELECT * FROM ai_threads WHERE id = ?').get(id) as Row | undefined
    return r ? toConversation(r) : null
  }
  /** The person renames a conversation (TES-815: its title is theirs from now on, never retitled). */
  rename(id: string, title: string) { this.db.prepare('UPDATE ai_threads SET title = ?, title_source = ? WHERE id = ?').run(title.slice(0, 200), 'person', id) }
  /**
   * TES-815: the one retitle after the third turn: `title` replaces the first message's (null keeps it, marked `kept`).
   * Only while the title is still the first message's: a rename in the meantime wins. Answers whether it changed.
   */
  retitle(id: string, title: string | null): boolean {
    const r = this.db.prepare('UPDATE ai_threads SET title = COALESCE(?, title), title_source = ? WHERE id = ? AND title_source IS NULL').run(title === null ? null : title.slice(0, 200), title === null ? 'kept' : 'auto', id)
    return Number(r.changes) > 0 && title !== null
  }
  /** TES-770: called before a conversation is deleted (its attachments go with it: src/ai/assistant/attachments.ts). */
  onDelete: ((id: string) => void) | null = null
  /** A conversation with its messages, proposals and (TES-551 review) its runs and their steps: the person's text is in them too. */
  delete(id: string) {
    this.onDelete?.(id)
    proposalStore(this.db).deleteForConversation(id)
    this.db.prepare('DELETE FROM ai_run_steps WHERE run_id IN (SELECT id FROM ai_runs WHERE thread_id = ?)').run(id)
    this.db.prepare('DELETE FROM ai_run_artifacts WHERE run_id IN (SELECT id FROM ai_runs WHERE thread_id = ?)').run(id) // TES-551 (M3): stored tool results
    this.db.prepare('DELETE FROM ai_runs WHERE thread_id = ?').run(id)
    this.db.prepare('DELETE FROM ai_messages WHERE conversation_id = ?').run(id)
    this.db.prepare('DELETE FROM ai_threads WHERE id = ?').run(id)
  }

  /** Newest first; `total` for paging. */
  list(f: ConversationFilter, page: Paging & { sort: ConversationSort }): { conversations: Conversation[]; total: number } {
    const where: string[] = [], params: unknown[] = []
    if (f.projectId) { where.push('project_id = ?'); params.push(f.projectId) }
    else if (f.projectId === null) where.push('project_id IS NULL')
    else if (f.scope === 'project') where.push('project_id IS NOT NULL')
    if (f.surface) { where.push('surface = ?'); params.push(f.surface) }
    if (f.userId) { where.push('user_id = ?'); params.push(f.userId) }
    if (f.model) { where.push('model = ?'); params.push(f.model) }
    if (f.from) { where.push('updated_at >= ?'); params.push(f.from) }
    if (f.to) { where.push('updated_at <= ?'); params.push(f.to) }
    // TES-770: the words in the title or in a message of the conversation (the person's and the assistant's).
    if (f.q) {
      const like = `%${likeEscape(f.q.toLowerCase())}%`
      where.push(`(LOWER(title) LIKE ? ${LIKE_ESCAPE} OR id IN (SELECT conversation_id FROM ai_messages WHERE LOWER(content) LIKE ? ${LIKE_ESCAPE}))`)
      params.push(like, like)
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const total = num((this.db.prepare(`SELECT COUNT(*) AS n FROM ai_threads ${w}`).get(...(params as never[])) as Row).n)
    const dir = page.order === 'asc' ? 'ASC' : 'DESC'
    const rows = this.db.prepare(`SELECT * FROM ai_threads ${w} ORDER BY ${CONVERSATION_SORT_SQL[page.sort]} ${dir}, updated_at ${dir}, id ${dir} LIMIT ? OFFSET ?`).all(...(params as never[]), page.pageSize, page.offset) as Row[]
    return { conversations: rows.map(toConversation), total }
  }

  /** The messages, oldest first; a pending proposal (or held call) past its expiry reads as expired. */
  messages(conversationId: string): Message[] {
    const now = nowIso()
    return (this.db.prepare('SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY seq').all(conversationId) as Row[]).map(toMessage)
      .map((m) => (m.proposals.length ? { ...m, proposals: m.proposals.map((p) => viewOf(p, now)) } : m))
      .map((m) => (m.steps.some((s) => s.held) ? { ...m, steps: m.steps.map((s) => (s.held?.status === 'pending' && s.held.expiresAt < now ? { ...s, held: { ...s.held, status: 'expired' as const } } : s)) } : m))
  }
  /** 2026-11-24 (assistant tools): one message by id. */
  message(id: string): Message | null {
    const r = this.db.prepare('SELECT * FROM ai_messages WHERE id = ?').get(id) as Row | undefined
    return r ? toMessage(r) : null
  }
  /** 2026-11-24 (assistant tools): change a message's steps (a held call's card) and transcript (the decision the model reads next turn). */
  updateMessage(id: string, m: { steps?: StepView[]; transcript?: ChatMessage[] }) {
    if (m.steps) this.db.prepare('UPDATE ai_messages SET steps = ? WHERE id = ?').run(m.steps.length ? JSON.stringify(m.steps) : null, id)
    if (m.transcript) this.db.prepare('UPDATE ai_messages SET transcript = ? WHERE id = ?').run(m.transcript.length ? JSON.stringify(m.transcript) : null, id)
  }

  /** Append a message and add its totals to the conversation. */
  addMessage(m: Omit<Message, 'id' | 'seq' | 'createdAt'> & { id?: string }): Message {
    const now = nowIso()
    const id = m.id ?? `msg_${randomUUID().replace(/-/g, '').slice(0, 20)}`
    const seq = num((this.db.prepare('SELECT MAX(seq) AS s FROM ai_messages WHERE conversation_id = ?').get(m.conversationId) as Row | undefined)?.s) + 1
    this.db.prepare(`INSERT INTO ai_messages (id, conversation_id, seq, role, content, steps, proposals, citations, transcript, input_tokens, output_tokens, cached_tokens, cost_usd, call_ids, model, error, context, run_id, location, persona, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, m.conversationId, seq, m.role, m.content,
      m.steps.length ? JSON.stringify(m.steps) : null, m.proposals.length ? JSON.stringify(m.proposals) : null, m.citations.length ? JSON.stringify(m.citations) : null,
      m.transcript.length ? JSON.stringify(m.transcript) : null, m.inputTokens, m.outputTokens, m.cachedTokens, m.costUsd,
      m.callIds.length ? JSON.stringify(m.callIds) : null, m.model, m.error ? JSON.stringify(m.error) : null, m.context ? JSON.stringify(m.context) : null, m.runId ?? null, m.location ? JSON.stringify(m.location) : null, m.persona ?? null, now)
    this.db.prepare(`UPDATE ai_threads SET message_count = message_count + 1, input_tokens = input_tokens + ?, output_tokens = output_tokens + ?,
      cached_tokens = cached_tokens + ?, cost_usd = cost_usd + ?, model = COALESCE(?, model), updated_at = ? WHERE id = ?`)
      .run(m.inputTokens, m.outputTokens, m.cachedTokens, m.costUsd, m.model, now, m.conversationId)
    return { ...m, id, seq, createdAt: now }
  }

  /** 0.43 (TES-378): the summary of the oldest turns, through message `throughSeq` (replaces an earlier one). */
  setSummary(conversationId: string, text: string, throughSeq: number) {
    this.db.prepare('UPDATE ai_threads SET summary = ?, summary_seq = ?, summary_at = ? WHERE id = ?').run(text, throughSeq, nowIso(), conversationId)
  }

  /** TES-551 (M3): tool results of the turns through message `throughSeq` are cleared from now on. */
  setCleared(conversationId: string, throughSeq: number) {
    this.db.prepare('UPDATE ai_threads SET cleared_seq = ? WHERE id = ? AND (cleared_seq IS NULL OR cleared_seq < ?)').run(throughSeq, conversationId, throughSeq)
  }

  // -------------------------------------------------------------------------------------------- proposals (0.43, TES-378)
  /** TES-551: the proposal itself lives in the one proposal store; the message keeps its view (status included). */
  proposal(id: string): StoredProposal | null { return proposalStore(this.db).get(id) }

  /** Update one proposal's status inside the message that holds it. */
  setProposalStatus(conversationId: string, proposalId: string, status: ProposalView['status'], extra: Partial<Pick<ProposalView, 'sentToTasks' | 'appliedPaths' | 'replacedBy' | 'outcome' | 'undone'>> = {}): ProposalView | null {
    for (const m of (this.db.prepare('SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY seq').all(conversationId) as Row[]).map(toMessage)) {
      const p = m.proposals.find((x) => x.id === proposalId)
      if (!p) continue
      p.status = status
      Object.assign(p, extra)
      this.db.prepare('UPDATE ai_messages SET proposals = ? WHERE id = ?').run(JSON.stringify(m.proposals), m.id)
      return p
    }
    return null
  }

  /** Retention: conversations of a project (null: of the instance scope) without activity since `before` (with their messages and proposals). Returns how many. */
  sweep(projectId: string | null, before: string): number {
    const ids = (projectId === null
      ? this.db.prepare('SELECT id FROM ai_threads WHERE project_id IS NULL AND updated_at < ?').all(before)
      : this.db.prepare('SELECT id FROM ai_threads WHERE project_id = ? AND updated_at < ?').all(projectId, before)) as Row[]
    for (const id of ids.map((r) => String(r.id))) this.delete(id)
    return ids.length
  }

  /** Projects that have conversations or AI runs (the daily retention job prunes both). */
  projectIds(): string[] {
    return (this.db.prepare(`SELECT project_id FROM ai_threads WHERE project_id IS NOT NULL AND ${notInTrash()} UNION SELECT project_id FROM ai_runs WHERE project_id IS NOT NULL AND ${notInTrash()}`).all() as Row[]).map((r) => String(r.project_id))
  }
}
