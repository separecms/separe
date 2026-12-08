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
import { parseJsonColumn, str as s } from '../lib/json.ts'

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
}

type Row = Record<string, unknown>
const toProposal = (r: Row): StoredProposal => ({
  id: String(r.id), projectId: String(r.project_id), dataset: String(r.dataset), source: r.source as ProposalSource, conversationId: s(r.conversation_id), messageId: s(r.message_id),
  runId: s(r.run_id), owner: String(r.owner), userId: s(r.user_id), documentId: String(r.document_id), actions: parseJsonColumn(r.actions, []), tag: parseJsonColumn(r.tag, {} as AgentTag),
  summary: String(r.summary ?? ''), result: parseJsonColumn(r.result, null), idempotencyKey: s(r.idempotency_key), status: r.status as ProposalStatus, createdAt: String(r.created_at),
  expiresAt: String(r.expires_at), decidedAt: s(r.decided_at), decidedBy: s(r.decided_by),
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
    return this.get(id)!
  }
  get(id: string): StoredProposal | null {
    const r = stmt(this.db, 'SELECT * FROM ai_proposals WHERE id = ?').get(id) as Row | undefined
    return r ? toProposal(r) : null
  }
  /** Moves a proposal from `from` to `to` once: false when another request decided it first. */
  transition(id: string, from: ProposalStatus, to: ProposalStatus, by?: string | null): boolean {
    const r = stmt(this.db, 'UPDATE ai_proposals SET status = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status = ?').run(to, to === 'pending' ? null : nowIso(), to === 'pending' ? null : by ?? null, id, from)
    return Number(r.changes) === 1
  }
  /** A pending proposal past its expiry reads as expired. */
  statusOf(p: StoredProposal, now = nowIso()): ProposalStatus { return p.status === 'pending' && p.expiresAt < now ? 'expired' : p.status }

  /** Retention: decided or expired proposals older than `before`. */
  prune(before: string): number {
    return Number(stmt(this.db, "DELETE FROM ai_proposals WHERE source = 'action' AND (status != 'pending' OR expires_at < ?) AND created_at < ?").run(nowIso(), before).changes)
  }
  deleteForConversation(conversationId: string) { stmt(this.db, 'DELETE FROM ai_proposals WHERE conversation_id = ?').run(conversationId) }
  /** GDPR: every proposal a person made. */
  deleteForUser(userId: string) { stmt(this.db, 'DELETE FROM ai_proposals WHERE user_id = ? OR owner = ?').run(userId, `user:${userId}`) }
}

const stores = new WeakMap<DatabaseSync, ProposalStore>()
/** The proposal store of an admin database. */
export function proposalStore(db: DatabaseSync): ProposalStore {
  let p = stores.get(db)
  if (!p) stores.set(db, (p = new ProposalStore(db)))
  return p
}
