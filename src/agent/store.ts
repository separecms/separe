// SQLite persistence for agent governance (000_baseline.sql): review queue, token limits. 0.34 (TES-365): the
// activity feed moved to the activity log (src/activity/).
// Lives in the admin database.
import type { DatabaseSync } from 'node:sqlite'
import { nowIso } from '../lib/ids.ts'
import type { AgentTag, TypeScope } from '../store/types.ts'
import { typesJson } from '../auth/permissions.ts' // C15
import { runDeferred } from '../store/sqlite/db.ts' // WS-X
import { parseJsonColumn } from '../lib/json.ts'
import type { DraftChange } from './draft-change.ts' // TES-931

type Row = Record<string, any>

export interface Proposal {
  documentId: string
  datasetId: string
  projectId: string
  type: string
  agent: AgentTag
  actor: string
  actorLabel: string
  firstTransaction: string
  lastTransaction: string
  edits: number
  humanEdited: boolean
  /** TES-931: what the agent changed (./draft-change.ts); null: proposed before that was recorded. */
  change: DraftChange | null
  createdAt: string
  updatedAt: string
}

const toProposal = (r: Row): Proposal => ({
  documentId: r.document_id, datasetId: r.dataset_id, projectId: r.project_id, type: r.doc_type, agent: JSON.parse(r.agent),
  actor: r.actor, actorLabel: r.actor_label, firstTransaction: r.first_transaction, lastTransaction: r.last_transaction,
  edits: r.edits, humanEdited: !!r.human_edited, change: parseJsonColumn<DraftChange | null>(r.change, null), createdAt: r.created_at, updatedAt: r.updated_at,
})

export class AgentStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  // ---------- review queue ----------
  upsertProposal(p: { datasetId: string; projectId: string; documentId: string; type: string; agent: AgentTag; actor: string; actorLabel: string; transactionId: string; change: DraftChange | null }) {
    const now = nowIso()
    // WS-X: write-behind on Postgres outside a transaction (later reads on the connection run after it).
    runDeferred(this.db, `INSERT INTO agent_proposals (dataset_id,document_id,project_id,doc_type,agent,actor,actor_label,first_transaction,last_transaction,edits,human_edited,created_at,updated_at,change)
      VALUES (?,?,?,?,?,?,?,?,?,1,0,?,?,?)
      ON CONFLICT (dataset_id, document_id) DO UPDATE SET agent = excluded.agent, actor = excluded.actor, actor_label = excluded.actor_label,
        last_transaction = excluded.last_transaction, edits = edits + 1, updated_at = excluded.updated_at, change = excluded.change`,
      p.datasetId, p.documentId, p.projectId, p.type, JSON.stringify(p.agent), p.actor, p.actorLabel, p.transactionId, p.transactionId, now, now, p.change ? JSON.stringify(p.change) : null)
  }

  markHumanEdit(datasetId: string, documentId: string) {
    this.db.prepare('UPDATE agent_proposals SET human_edited = 1, updated_at = ? WHERE dataset_id = ? AND document_id = ?').run(nowIso(), datasetId, documentId)
  }

  /** The proposals of these documents, by document id. */
  proposalsOf(datasetId: string, documentIds: string[]): Map<string, Proposal> {
    const out = new Map<string, Proposal>()
    for (let i = 0; i < documentIds.length; i += 500) {
      const ids = documentIds.slice(i, i + 500)
      for (const r of this.db.prepare(`SELECT * FROM agent_proposals WHERE dataset_id = ? AND document_id IN (${ids.map(() => '?').join(',')})`).all(datasetId, ...ids) as Row[]) out.set(r.document_id, toProposal(r))
    }
    return out
  }

  /** Which of these documents have an open review, by dataset name (a run's report). */
  openReviews(projectId: string, documents: { dataset: string; documentId: string }[]): { dataset: string; documentId: string }[] {
    if (!documents.length) return []
    const rows = this.db.prepare('SELECT d.name AS dataset, p.document_id AS id FROM agent_proposals p JOIN datasets d ON d.id = p.dataset_id WHERE p.project_id = ?').all(projectId) as Row[]
    const open = new Set(rows.map((r) => `${r.dataset}\u0000${r.id}`))
    return documents.filter((d) => open.has(`${d.dataset}\u0000${d.documentId}`)).map(({ dataset, documentId }) => ({ dataset, documentId }))
  }

  /** Remove a proposal (its draft was published, discarded or deleted); returns what was removed. */
  resolveProposal(datasetId: string, documentId: string): Proposal | undefined {
    const r = this.db.prepare('SELECT * FROM agent_proposals WHERE dataset_id = ? AND document_id = ?').get(datasetId, documentId) as Row | undefined
    if (!r) return
    this.db.prepare('DELETE FROM agent_proposals WHERE dataset_id = ? AND document_id = ?').run(datasetId, documentId)
    return toProposal(r)
  }

  proposals(datasetId: string, limit = 200): Proposal[] {
    return (this.db.prepare('SELECT * FROM agent_proposals WHERE dataset_id = ? ORDER BY updated_at DESC LIMIT ?').all(datasetId, limit) as Row[]).map(toProposal)
  }

  proposalCount(datasetId: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM agent_proposals WHERE dataset_id = ?').get(datasetId) as Row).n
  }

  // ---------- token governance ----------
  /** WS-D: the rate limit and (C15) the type scope of a token; a key left out keeps its value. */
  setTokenGovernance(projectId: string, tokenId: string, patch: { rateLimit?: number | null; types?: TypeScope }): boolean {
    const r = this.db.prepare('SELECT rate_limit, types FROM api_tokens WHERE project_id = ? AND id = ?').get(projectId, tokenId) as Row | undefined
    if (!r) return false
    const rate = patch.rateLimit === undefined ? r.rate_limit : patch.rateLimit
    const types = patch.types === undefined ? r.types : typesJson(patch.types)
    this.db.prepare('UPDATE api_tokens SET rate_limit = ?, types = ? WHERE id = ?').run(rate ?? null, types, tokenId)
    return true
  }
}
