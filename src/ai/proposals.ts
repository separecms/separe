// TES-551 (M1): the one store of AI proposals (ai_proposals, design §6.2). A proposal is a change an AI computed and a
// person applies or discards: from an assistant thread (source conversation), a run (run, M2) or a dry run of an AI
// action or saved action (action: the editor's ✨ menus, ctx.llm.action). It is stored, so a restart or a second server
// process never loses it; it moves from pending exactly once (applied, discarded or expired).
import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { nowIso } from '../lib/ids.ts'
import { stmt } from '../store/sqlite/db.ts'
import type { Action } from '../content/service.ts'
import type { AgentTag } from '../store/types.ts'
import type { SchemaApplied } from './schema-change.ts'
import { isObj, parseJsonColumn, str as s } from '../lib/json.ts'
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

export const PROPOSAL_SOURCES = ['conversation', 'run', 'action'] as const
export type ProposalSource = (typeof PROPOSAL_SOURCES)[number]
export type ProposalStatus = 'pending' | 'applied' | 'discarded' | 'expired'
/** How long a conversation or action proposal can be applied. */
export const PROPOSAL_TTL_MS = 30 * 60_000

export interface StoredProposal {
  id: string; projectId: string; dataset: string; source: ProposalSource
  conversationId: string | null; messageId: string | null; runId: string | null
  /** The principal key that proposed it (`user:<id>`, `token:<id>`): only it applies or discards a conversation or action proposal. */
  owner: string; userId: string | null; documentId: string
  actions: Action[]; tag: AgentTag; summary: string
  /** An action's preview, returned again when it is applied. */
  result: unknown
  idempotencyKey: string | null
  status: ProposalStatus; createdAt: string; expiresAt: string; decidedAt: string | null; decidedBy: string | null
  /** TES-771: how a person decided it (054_review_decisions): the reason of a rejection, the fields kept or edited. */
  decision: ProposalDecision | null
}

/**
 * TES-771: a person's decision on a proposal, beyond its status. `reason`: why it was rejected (the agent reads it on its
 * run); `appliedPaths`/`skippedPaths`: the fields kept when only some were applied; `editedPaths`: fields the person
 * changed before approving (written as the person, so the history and the AI stamp say a person wrote them);
 * `instructionId`: the proposed instruction the reason became. TES-931, closed without a person's decision: `replacedBy`
 * is the newer proposal for the same document, `reverted` says its run was reverted.
 */
export interface ProposalDecision { reason?: string; appliedPaths?: string[]; skippedPaths?: string[]; editedPaths?: string[]; instructionId?: string; replacedBy?: string; reverted?: true
  /** TES-945: what an applied schema change left behind, and its undo from the conversation (src/ai/schema-undo.ts). */
  schema?: SchemaApplied; undone?: { at: string; version: number } }

type Row = Record<string, unknown>
const toProposal = (r: Row): StoredProposal => ({
  id: String(r.id), projectId: String(r.project_id), dataset: String(r.dataset), source: r.source as ProposalSource, conversationId: s(r.conversation_id), messageId: s(r.message_id),
  runId: s(r.run_id), owner: String(r.owner), userId: s(r.user_id), documentId: String(r.document_id), actions: parseJsonColumn(r.actions, []), tag: parseJsonColumn(r.tag, {} as AgentTag),
  summary: String(r.summary ?? ''), result: parseJsonColumn(r.result, null), idempotencyKey: s(r.idempotency_key), status: r.status as ProposalStatus, createdAt: String(r.created_at),
  expiresAt: String(r.expires_at), decidedAt: s(r.decided_at), decidedBy: s(r.decided_by), decision: parseJsonColumn(r.decision, null),
})

export type NewProposal = Pick<StoredProposal, 'projectId' | 'dataset' | 'source' | 'owner' | 'documentId' | 'actions' | 'tag'> &
  Partial<Pick<StoredProposal, 'id' | 'conversationId' | 'messageId' | 'runId' | 'userId' | 'summary' | 'result' | 'idempotencyKey' | 'expiresAt'>>

export class ProposalStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  /** Store a proposal. With an idempotency key that was used before, the stored one comes back (a resumed step). */
  add(p: NewProposal): StoredProposal {
    if (p.idempotencyKey) {
      const again = stmt(this.db, 'SELECT * FROM ai_proposals WHERE idempotency_key = ?').get(p.idempotencyKey) as Row | undefined
      if (again) return toProposal(again)
    }
    const now = nowIso()
    const id = p.id ?? randomUUID()
    stmt(this.db, `INSERT INTO ai_proposals (id, project_id, dataset, source, conversation_id, message_id, run_id, owner, user_id, document_id, actions, tag, summary, result, idempotency_key,
      status, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)`).run(id, p.projectId, p.dataset, p.source, p.conversationId ?? null, p.messageId ?? null, p.runId ?? null,
      p.owner, p.userId ?? null, p.documentId, JSON.stringify(p.actions), JSON.stringify(p.tag), (p.summary ?? '').slice(0, 500), p.result === undefined || p.result === null ? null : JSON.stringify(p.result),
      p.idempotencyKey ?? null, now, p.expiresAt ?? new Date(Date.now() + PROPOSAL_TTL_MS).toISOString())
    const added = this.get(id)!
    this.#replaceOlder(added)
    return added
  }
  /**
   * TES-931: a newer proposal for a document replaces the undecided ones of the same conversation or run, so two cards
   * never offer two versions of one change. Schema changes add up and have their own staleness check; only two that
   * make the same new type exclude each other, and then the newer one stays.
   */
  #replaceOlder(p: StoredProposal) {
    const scope = p.source === 'conversation' && p.conversationId ? { conversationId: p.conversationId } : p.source === 'run' && p.runId ? { runId: p.runId } : null
    if (!scope) return
    const makes = newTypes(p)
    const same = (old: StoredProposal) => schemaProposal(p) ? newTypes(old).some((t) => makes.includes(t)) : old.documentId === p.documentId && !schemaProposal(old)
    for (const old of this.undecided(scope)) {
      if (old.id !== p.id && old.dataset === p.dataset && same(old)) this.close(old.id, { replacedBy: p.id })
    }
  }
  /** TES-931: close an undecided proposal without a person's decision (replaced, or its run was reverted). */
  close(id: string, why: Pick<ProposalDecision, 'replacedBy' | 'reverted'>): boolean {
    if (!this.transition(id, 'pending', 'discarded')) return false
    this.setDecision(id, why)
    return true
  }
  /**
   * The proposals nobody decided in a conversation, or of a run and the runs it continues (TES-932: one piece of work;
   * `only`: just this run), the expired ones too (statusOf), oldest first.
   */
  undecided(scope: { conversationId: string } | { runId: string; only?: boolean }): StoredProposal[] {
    const of = (col: 'conversation_id' | 'run_id', id: string) => (stmt(this.db, `SELECT * FROM ai_proposals WHERE ${col} = ? AND status = 'pending' ORDER BY created_at, id`).all(id) as Row[]).map(toProposal)
    if ('conversationId' in scope) return of('conversation_id', scope.conversationId)
    return (scope.only ? [scope.runId] : this.#continued(scope.runId)).reverse().flatMap((id) => of('run_id', id))
  }
  /** The run and the runs it goes on with, newest first. */
  #continued(runId: string): string[] {
    const out = [runId]
    for (let id: string | null = runId; id && out.length < 100;) {
      const r = stmt(this.db, 'SELECT origin FROM ai_runs WHERE id = ?').get(id) as { origin: string | null } | undefined
      const origin = r?.origin ? JSON.parse(r.origin) as { kind?: string; runId?: string } : null
      id = origin?.kind === 'continue' && origin.runId && !out.includes(origin.runId) ? origin.runId : null
      if (id) out.push(id)
    }
    return out
  }
  /** The proposals a newer one replaced. */
  replacedBy(p: StoredProposal): StoredProposal[] {
    // A schema change is stored under its first type, which may differ between two versions of it.
    const rows = schemaProposal(p)
      ? stmt(this.db, "SELECT * FROM ai_proposals WHERE project_id = ? AND document_id LIKE 'schema:%' AND status = 'discarded' AND created_at <= ?").all(p.projectId, p.createdAt)
      : stmt(this.db, "SELECT * FROM ai_proposals WHERE project_id = ? AND document_id = ? AND status = 'discarded'").all(p.projectId, p.documentId)
    return (rows as Row[]).map(toProposal).filter((x) => x.decision?.replacedBy === p.id)
  }
  get(id: string): StoredProposal | null {
    const r = stmt(this.db, 'SELECT * FROM ai_proposals WHERE id = ?').get(id) as Row | undefined
    return r ? toProposal(r) : null
  }
  /** The proposals of a run, oldest first: its report (TES-772) and what became of each on the run page (TES-771). */
  forRun(runId: string, limit = 200): StoredProposal[] {
    return (stmt(this.db, 'SELECT * FROM ai_proposals WHERE run_id = ? ORDER BY created_at, id LIMIT ?').all(runId, limit) as Row[]).map(toProposal)
  }
  /** Moves a proposal from `from` to `to` once: false when another request decided it first. */
  transition(id: string, from: ProposalStatus, to: ProposalStatus, by?: string | null): boolean {
    const r = stmt(this.db, 'UPDATE ai_proposals SET status = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status = ?').run(to, to === 'pending' ? null : nowIso(), to === 'pending' ? null : by ?? null, id, from)
    return Number(r.changes) === 1
  }
  /** TES-771: record how a person decided it (merged into what is there). */
  setDecision(id: string, d: ProposalDecision) {
    const cur = this.get(id)?.decision ?? {}
    stmt(this.db, 'UPDATE ai_proposals SET decision = ? WHERE id = ?').run(JSON.stringify({ ...cur, ...d }), id)
  }
  /** A pending proposal past its expiry reads as expired. */
  statusOf(p: StoredProposal, now = nowIso()): ProposalStatus { return p.status === 'pending' && p.expiresAt < now ? 'expired' : p.status }

  /** Retention: decided or expired proposals older than `before`. */
  prune(before: string): number {
    return Number(stmt(this.db, `DELETE FROM ai_proposals WHERE source = 'action' AND (status != 'pending' OR expires_at < ?) AND created_at < ? AND ${notInTrash()}`).run(nowIso(), before).changes)
  }
  deleteForConversation(conversationId: string) { stmt(this.db, 'DELETE FROM ai_proposals WHERE conversation_id = ?').run(conversationId) }
  /** GDPR: every proposal a person made. */
  deleteForUser(userId: string) { stmt(this.db, 'DELETE FROM ai_proposals WHERE user_id = ? OR owner = ?').run(userId, `user:${userId}`) }
}

/** A change to the content model (its actions are empty, the plan is in the result), not to a document. */
/** The types a proposed schema change makes. None for a document's, and none for one sent to All tasks: that is a request of its own. */
const newTypes = (p: StoredProposal): string[] => {
  const r = p.result as { requested?: unknown; schemaPlan?: { base?: Record<string, string | null> } } | null
  return Object.entries((r?.requested ? null : r?.schemaPlan?.base) ?? {}).filter(([, stored]) => stored === null).map(([name]) => name)
}
export const schemaProposal = (p: Pick<StoredProposal, 'documentId'>) => p.documentId.startsWith('schema:')
/** Why nobody can decide a proposal any more, when no person did it. */
export const closedReason = (d: ProposalDecision | null): string | null =>
  d?.replacedBy ? 'A newer proposal for the same document replaced this one' : d?.reverted ? 'The run was reverted' : null

const stores = new WeakMap<DatabaseSync, ProposalStore>()
/** The proposal store of an admin database. */
export function proposalStore(db: DatabaseSync): ProposalStore {
  let p = stores.get(db)
  if (!p) stores.set(db, (p = new ProposalStore(db)))
  return p
}

/**
 * TES-770: a proposal's actions with only the kept fields: an edit's set and unset, a new document's attributes.
 * TES-815: shared by the assistant's proposals and the editor's AI assist (apply some of the fields).
 */
export function keptFields(actions: StoredProposal['actions'], keep: ReadonlySet<string>): StoredProposal['actions'] {
  return actions.map((a) => {
    const x = a as Record<string, unknown>
    if (x.actionType === 'edit' && isObj(x.patch)) {
      const set = isObj(x.patch.set) ? Object.fromEntries(Object.entries(x.patch.set).filter(([k]) => keep.has(k))) : {}
      const unset = Array.isArray(x.patch.unset) ? (x.patch.unset as string[]).filter((k) => keep.has(k)) : []
      return { ...x, patch: { ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) } } as typeof a
    }
    if (x.actionType === 'create' && isObj(x.attributes)) return { ...x, attributes: Object.fromEntries(Object.entries(x.attributes).filter(([k]) => keep.has(k))) } as typeof a
    return a
  })
}
