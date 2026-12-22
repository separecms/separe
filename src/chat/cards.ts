// Chat channels (TES-833): the cards the app posts, platform-neutral (src/chat/types.ts ChatCard; each adapter renders
// them). Decisions happen in direct messages only: an item that waits for a person (a Needs you task), a call the
// assistant holds for the person's click, a change it proposes. A card is edited to its outcome once decided, and its
// buttons go.
import type { Task } from '../agent/task-types.ts'
import type { HeldCall, ProposalView } from '../ai/assistant/store.ts'
import type { CallPreview } from '../agent/call-preview.ts'
import { readable } from '../agent/call-words.ts'
import { clip } from '../activity/actions.ts'
import type { ChatButton, ChatCard } from './types.ts'

/** The actions a card's buttons carry (the click names one, with its parameters). */
export const CARD_ACTIONS = { task: 'separe.task', call: 'separe.call', proposal: 'separe.proposal' } as const
/** The card input that holds a rejection's reason. */
export const REASON_INPUT = 'reason'

const open = (url: string | null): ChatButton[] => (url ? [{ label: 'Open in Separe', url }] : [])
const when = (iso: unknown) => (typeof iso === 'string' && iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : null)

/** Kinds a person decides from a chat card (the rest are opened in Separe). */
const DECIDES = new Set(['draft_review', 'tool_call', 'automation_step', 'ai_call', 'ai_proposal', 'ai_instruction'])
/** Can this task be approved or rejected from a card? */
export const decidableInChat = (t: Task) => t.status === 'open' && t.canDecide && DECIDES.has(t.kind) && (!t.approval || t.approval.mayApprove)

/** TES-931: what Approve and Reject do to an agent's draft, said on the card: a chat click never publishes. */
function reviewText(t: Task): string | null {
  if (t.kind !== 'draft_review') return null
  const reject = (t.details.reject as { text?: string } | undefined)?.text
  return `Approve keeps the agent's change in the draft and publishes nothing.${reject ? ` Reject: ${reject}` : ''} Publish it in Separe.`
}

/** TES-933: what a held call would do, as the Studio's card says it (src/agent/call-preview.ts): its words, its documents and values as facts. */
function callWordsOf(p: CallPreview): { text: string; facts: { label: string; value: string }[] } {
  const docs = (p.documents ?? []).map((d) => (d.title === null ? `${d.id} (not found, or you may not read it)` : `${d.title}${d.typeTitle ? ` (${d.typeTitle})` : ''}`))
  const more = p.facts.length > MAX_CARD_FACTS ? `${p.facts.length - MAX_CARD_FACTS} more values are in Separe.` : null
  // What a person must not miss comes first: a long list of steps may be cut, and then the card says so.
  const lead = [p.consequence ?? p.about, p.check ? [p.check.text, ...p.check.problems].join('\n') : null, ...(p.notes ?? []), more].filter(Boolean).join('\n')
  const points = (p.points ?? []).join('\n')
  return {
    text: points ? `${lead}\n${points.length > 1500 ? `${clip(points, 1500)}\nThe rest is in Separe.` : points}` : lead,
    facts: [...(docs.length ? [{ label: docs.length === 1 ? 'Document' : 'Documents', value: clip(docs.join('\n'), 1000) }] : []), ...p.facts.slice(0, MAX_CARD_FACTS).map((f) => ({ label: f.label, value: f.value }))],
  }
}
const MAX_CARD_FACTS = 8

/** A Needs you item: what it is, who asked, its facts, Approve / Reject with a reason, Open in Separe. */
export function taskCard(t: Task, url: string | null, o: { project: string; outcome?: string | null; decide?: boolean } = { project: '' }): ChatCard {
  const d = t.details as { risk?: unknown; expiresAt?: unknown; dueAt?: unknown; preview?: CallPreview }
  const call = d.preview ? callWordsOf(d.preview) : null
  const facts = [
    ...(t.requestedBy ? [{ label: 'Asked by', value: t.requestedBy.label }] : []),
    ...(call ? call.facts : t.document ? [{ label: 'Document', value: `${t.document.title} (${t.document.type || 'document'})` }] : []),
    ...(typeof d.risk === 'string' ? [{ label: 'Risk', value: d.risk }] : []),
    ...(when(d.expiresAt ?? d.dueAt) ? [{ label: 'Decide by', value: when(d.expiresAt ?? d.dueAt)! }] : []),
    ...(t.approval ? [{ label: 'Approvals', value: `${t.approval.by.length} of ${t.approval.need}` }] : []),
  ]
  const decide = o.decide !== false && !o.outcome && decidableInChat(t)
  // TES-931: a change a person wrote over since cannot be undone from here: the editor decides.
  const rejectable = (t.details.reject as { does?: string } | undefined)?.does !== 'none'
  return {
    title: clip(t.title, 200), subtitle: `Waits for your decision · ${o.project}`, text: [call ? call.text : t.summary ? clip(t.summary, 1000) : null, decide ? reviewText(t) : null].filter(Boolean).join('\n\n') || null, facts, outcome: o.outcome ?? null,
    ...(decide && rejectable ? { input: { name: REASON_INPUT, label: 'Reason (needed to reject)', hint: 'Why you reject it; the agent or the author reads it' } } : {}),
    buttons: [
      ...(decide ? [
        { label: 'Approve', action: CARD_ACTIONS.task, params: { task: t.id, decision: 'approve' }, primary: true },
        ...(rejectable ? [{ label: 'Reject', action: CARD_ACTIONS.task, params: { task: t.id, decision: 'reject' }, danger: true }] : []),
      ] : []),
      ...open(url),
    ],
  }
}

/**
 * A call the assistant holds for the person: Run or Cancel (the same check as the Studio's card when clicked). TES-931:
 * `apply` are the proposed changes to the documents it publishes: one click applies them and publishes.
 */
export function callCard(h: HeldCall, conversationId: string, url: string | null, outcome: string | null = null, apply: string[] = []): ChatCard {
  const pending = h.status === 'pending' && !outcome
  const words = h.preview ? callWordsOf(h.preview) : null
  return {
    title: `${h.preview?.headline ?? (h.title || h.tool)}?`, ...(words ? { text: words.text } : {}), subtitle: h.destructive ? 'Changes live data at once' : h.dryRun ? 'A dry run' : 'Waits for your click',
    facts: words?.facts ?? h.args.slice(0, 8).map((a) => ({ label: a.name, value: clip(a.value, 300) })), outcome: outcome ?? (pending ? null : CALL_OUTCOME[h.status] ?? null),
    buttons: [
      ...(pending ? [
        { label: apply.length ? 'Apply and publish' : 'Run', action: CARD_ACTIONS.call, params: { conversation: conversationId, call: h.approvalId, decision: 'run', ...(apply.length ? { apply: apply.join(',') } : {}) }, primary: true },
        { label: 'Cancel', action: CARD_ACTIONS.call, params: { conversation: conversationId, call: h.approvalId, decision: 'cancel' } },
      ] : []),
      ...open(url),
    ],
  }
}
const CALL_OUTCOME: Record<string, string> = { ran: 'Ran.', failed: 'It ran and failed.', cancelled: 'Cancelled: it did not run.', expired: 'Expired: it did not run.' }

/** A change the assistant proposes: Apply or Discard. */
export function proposalCard(p: ProposalView, conversationId: string, url: string | null, outcome: string | null = null): ChatCard {
  const pending = p.status === 'pending' && !outcome
  return {
    title: `${p.created ? 'New' : 'Change'}: ${clip(p.title || p.documentId, 160)}`, subtitle: `${p.typeTitle ?? p.type} · ${p.changes.length} field${p.changes.length === 1 ? '' : 's'}${p.valid ? '' : ` · ${p.errors} validation error${p.errors === 1 ? '' : 's'}`}`,
    text: p.summary ? clip(p.summary, 1000) : null,
    facts: p.changes.slice(0, 6).map((c) => ({ label: c.label || c.path, value: readable(c.after, { max: 300 }).text })),
    outcome: outcome ?? (pending ? null : PROPOSAL_OUTCOME[p.status] ?? null),
    buttons: [
      ...(pending && p.kind !== 'schema' ? [
        { label: 'Apply', action: CARD_ACTIONS.proposal, params: { conversation: conversationId, proposal: p.id, decision: 'apply' }, primary: true },
        { label: 'Discard', action: CARD_ACTIONS.proposal, params: { conversation: conversationId, proposal: p.id, decision: 'discard' } },
      ] : []),
      ...open(url),
    ],
  }
}
const PROPOSAL_OUTCOME: Record<string, string> = { applied: 'Applied to the draft.', discarded: 'Discarded.', expired: 'Expired: open it in Separe.' }

/** A notice that needs no decision here (a report, a failed run): its title, text and a link. */
export function noticeCard(title: string, text: string | null, url: string | null, subtitle: string | null): ChatCard {
  return { title: clip(title, 200), subtitle, text: text ? clip(text, 1000) : null, buttons: open(url) }
}
