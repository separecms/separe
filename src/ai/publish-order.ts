// TES-931: "change it and publish it". A held call that publishes a document must not run while a change to the same
// document still waits for the person in the same conversation or run: the text without the change would go live. These
// are the facts both sides use: the server refuses the call, the card in the chat offers "Apply and publish".
import type { DatabaseSync } from 'node:sqlite'
import { SepareError } from '../lib/errors.ts'
import { routePathOf } from '../lib/route-path.ts'
import { isObj } from '../lib/json.ts'
import { proposalStore, schemaProposal, type StoredProposal } from './proposals.ts'

/** A document a call publishes; `dataset` only when the call names one of its own. */
export interface PublishTarget { id: string; dataset?: string }

const base = (id: unknown) => (typeof id === 'string' && id ? id.replace(/^drafts\./, '') : null)
const targets = (v: unknown, dataset?: string): PublishTarget[] => (Array.isArray(v) ? v : [v]).map(base).filter((x): x is string => !!x).map((id) => ({ id, ...(dataset ? { dataset } : {}) }))
const PUBLISH_ACTION = /(^|\.)publish$/

const actionTargets = (actions: unknown, dataset?: string) => (Array.isArray(actions) ? actions : [])
  .flatMap((a) => (isObj(a) && PUBLISH_ACTION.test(String(a.actionType ?? '')) ? targets(a.publishedId ?? a.draftId ?? a.id, dataset) : []))
const taskTargets = (b: Record<string, unknown>) => (b.decision !== 'publish' ? [] : [b.id, ...(Array.isArray(b.ids) ? b.ids : [])]
  .flatMap((t) => { const m = /^review:([^:]+):(.+)$/.exec(String(t ?? '')); return m ? targets(m[2], m[1]) : [] }))

/** What a call of an AI assistant or agent publishes, now or at a scheduled time; [] when it publishes no document (or only checks). */
export function publishTargets(tool: string, args: Record<string, unknown>): PublishTarget[] {
  if (args.dryRun === true) return []
  const ds = typeof args.dataset === 'string' && args.dataset ? args.dataset : undefined
  if (tool === 'publish') return targets(args.ids ?? args.id, ds)
  if (tool === 'schedule_document') return args.action === 'unpublish' ? [] : targets(args.documentId, ds)
  if (tool === 'run_document_actions') return actionTargets(args.actions, ds)
  if (tool === 'run_bulk_action') return args.action === 'publish' ? targets(args.ids, ds) : []
  if (tool === 'decide_task') return taskTargets(args)
  if (tool !== 'call_api' || String(args.method ?? 'GET').toUpperCase() !== 'POST') return []
  const b = isObj(args.body) ? args.body : {}
  if (b.dryRun === true) return []
  const m = /\/(data\/actions|data\/bulk|schedules|tasks)\/([^/?]+)/.exec(routePathOf(args.path))
  if (m?.[1] === 'data/actions') return actionTargets(b.actions, m[2])
  if (m?.[1] === 'data/bulk') return b.action === 'publish' ? targets(b.ids, m[2]) : []
  if (m?.[1] === 'schedules') return b.action === 'unpublish' ? [] : targets(b.documentId, m[2])
  return m?.[1] === 'tasks' && m[2] === 'decide' ? taskTargets(b) : []
}

export interface Blocking { pending: StoredProposal[]; expired: StoredProposal[] }
/**
 * The changes that must be decided before a call runs: the undecided proposals of its conversation or run for the
 * documents it publishes. An expired one blocks only the calls of the same answer (`callRunId`), which counted on it.
 */
export function blockingProposals(db: DatabaseSync, scope: { conversationId: string } | { runId: string }, dataset: string, publishes: PublishTarget[], callRunId: string): Blocking {
  if (!publishes.length) return { pending: [], expired: [] }
  const store = proposalStore(db)
  const open = store.undecided(scope).filter((p) => !schemaProposal(p) && publishes.some((t) => t.id === p.documentId && (t.dataset ?? dataset) === p.dataset))
  return { pending: open.filter((p) => store.statusOf(p) === 'pending'), expired: open.filter((p) => store.statusOf(p) === 'expired' && p.runId === callRunId) }
}

const titleOf = (p: StoredProposal) => (isObj(p.result) && typeof p.result.title === 'string' && p.result.title ? p.result.title : p.summary || p.documentId)

/** The refusal of a publish while changes to its documents wait (or expired undecided); null when nothing is in the way. */
export function publishBlocked(b: Blocking, hint: string): SepareError | null {
  const first = b.pending[0] ?? b.expired[0]
  if (!first) return null
  const list = b.pending.length ? b.pending : b.expired
  const details = { proposals: list.map((p) => ({ id: p.id, documentId: p.documentId, title: titleOf(p) })) }
  return b.pending.length
    ? new SepareError(409, 'proposal_pending', `The proposed change to "${titleOf(first)}" is not applied yet: publishing now would make the text without it live`, { details, hint })
    : new SepareError(409, 'proposal_pending', `The proposed change to "${titleOf(first)}" expired before it was applied: publishing now would make the text without it live`, { details, hint: 'Ask for the change again, or publish the document in the editor' })
}
