// TES-1000: Craft, the full screen for longer work with the AI: its plan, the list of what a conversation changed, and
// which waiting changes "Apply all" may take. Everything is derived from the messages the screen has; nothing is stored
// here. No imports: the server's typecheck and node's test runner load it (test/craft-studio.test.ts), so the parts of a
// proposal and a held call these rules read are named here, and the Studio's own types (lib/assistant.ts) fit them.
interface ProposalFacts {
  id: string; title: string; type: string; typeTitle?: string; dataset: string; documentId: string; created: boolean
  status: 'pending' | 'applied' | 'discarded' | 'expired'; expiresAt?: string; undone?: object; replacedBy?: string; kind?: 'schema'
  asks?: { reason: string }
  schema?: { destructive: boolean; breaking: boolean; forceRequired: boolean; problems: unknown[]; apply: { can: boolean } }
}
interface CallFacts {
  approvalId: string; tool: string; title: string; reason: string; destructive: boolean; dryRun?: true; publishes?: string[]; because?: object | null
  args: { name: string; value: string }[]; status: 'pending' | 'ran' | 'failed' | 'cancelled' | 'expired'; expiresAt: string
  preview?: { title: string; headline?: string; effect: string; external: boolean; subject?: { to?: string[] }; documents?: { id: string; dataset: string; title: string | null; type: string | null }[] }
}

export type PlanStepStatus = 'todo' | 'doing' | 'done' | 'blocked'
export interface PlanStep { id: string; title: string; status: PlanStepStatus; note?: string }
/** The plan Craft keeps for a conversation (the whole plan with every change). */
export interface CraftPlan { title: string; steps: PlanStep[] }
export const planProgress = (p: CraftPlan) => ({ done: p.steps.filter((s) => s.status === 'done').length, total: p.steps.length })

/** What the rules here need of an answer. */
export interface CraftTurn<P extends ProposalFacts = ProposalFacts, C extends CallFacts = CallFacts> { key: string; role: 'user' | 'assistant'; content: string; proposals: P[]; steps: { held?: C }[]; streaming?: boolean }

export type ChangeState = 'waiting' | 'applied' | 'undone' | 'failed' | 'discarded' | 'expired'
/** One change of the conversation: a proposal, or a call that waited for the person. */
export interface CraftChange {
  id: string
  title: string
  /** What it is: the document's type, "Content model", or the kind of action. */
  kind: string
  state: ChangeState
  /** Where the thing is in the Studio: path segments in the project, in this dataset. */
  to?: { dataset: string | null; segments: string[] }
}

const late = (iso: string | undefined, now: number) => !!iso && Date.parse(iso) <= now

const proposalState = (p: ProposalFacts, now: number): ChangeState =>
  p.undone ? 'undone' : p.status === 'applied' ? 'applied' : p.status === 'discarded' ? 'discarded' : p.status === 'expired' || late(p.expiresAt, now) ? 'expired' : 'waiting'
const callState = (c: CallFacts, now: number): ChangeState =>
  c.status === 'ran' ? 'applied' : c.status === 'failed' ? 'failed' : c.status === 'cancelled' ? 'discarded' : c.status === 'expired' || late(c.expiresAt, now) ? 'expired' : 'waiting'

const callTo = (c: CallFacts): CraftChange['to'] => {
  if (c.preview?.subject?.to) return { dataset: null, segments: c.preview.subject.to }
  const d = c.preview?.documents?.find((x) => x.type && x.title !== null)
  return d ? { dataset: d.dataset, segments: ['content', d.type!, d.id] } : undefined
}

/** A call without a sentence of its own: the tool, and what it is about ("Create project: Recipes"). */
const callName = (c: CallFacts) => { const of = c.args.find((a) => a.name === 'name' || a.name === 'title')?.value; return of ? `${c.title}: ${of}` : c.title }

/** Every change of the conversation, oldest first. A proposal that a newer one replaced is left out: the newer one counts. */
export function changesOf(turns: readonly CraftTurn[], now = Date.now()): CraftChange[] {
  return turns.flatMap((t) => [
    ...t.proposals.filter((p) => !p.replacedBy).map((p): CraftChange => ({
      id: p.id, title: p.title, state: proposalState(p, now), kind: p.kind === 'schema' ? 'Content model' : `${p.created ? 'New ' : ''}${p.typeTitle ?? p.type}`,
      // A document or a type that was never made has no page.
      ...(p.created && p.status !== 'applied' ? {} : { to: p.kind === 'schema' ? { dataset: p.dataset, segments: ['schema', p.type] } : { dataset: p.dataset, segments: ['content', p.type, p.documentId] } }),
    })),
    ...t.steps.flatMap((s) => (s.held ? [s.held] : [])).map((c): CraftChange => ({ id: c.approvalId, title: c.preview?.headline ?? callName(c), kind: c.preview?.headline && c.preview.title && c.preview.title !== c.preview.headline ? c.preview.title : 'Action', state: callState(c, now), to: callTo(c) })),
  ])
}

/** The id of a change's card on the page. */
export const cardAnchor = (id: string) => `change-${id}`

export type Waiting<P = ProposalFacts, C = CallFacts> = { kind: 'proposal'; id: string; proposal: P } | { kind: 'call'; id: string; call: C }

/** The tools whose whole point is that something goes live, or stops being live. */
const PUBLISHES = /publish|schedule|release|promote/

/** May "Apply all" take this proposed change? Never one that takes something away, or that the server asks about because of outside text. */
function proposalAll(p: ProposalFacts): boolean {
  if (p.asks && (p.asks.reason === 'outside_text' || p.asks.reason === 'destructive')) return false
  if (p.kind !== 'schema') return true
  const s = p.schema
  return !!s && s.apply.can && !s.destructive && !s.breaking && !s.forceRequired && !s.problems.length
}
/** The same for a call: only one that waits as a plain change (not for a rule, a boundary or something it read). */
const callAll = (c: CallFacts): boolean =>
  c.reason === 'write' && !c.because && !c.destructive && !c.dryRun && !c.publishes?.length && !PUBLISHES.test(c.tool) && c.preview?.effect !== 'destructive' && !c.preview?.external

/**
 * The waiting changes of one answer that "Apply all" takes, in the order of their cards, and how many keep their own
 * click. `tainted`: the conversation read text from outside, so every card is the person's to read.
 */
export function applyAllOf<P extends ProposalFacts, C extends CallFacts>(t: CraftTurn<P, C>, tainted: boolean, now = Date.now()): { items: Waiting<P, C>[]; others: number } {
  if (t.streaming) return { items: [], others: 0 }
  const waiting: Waiting<P, C>[] = [
    ...t.proposals.filter((p) => proposalState(p, now) === 'waiting').map((proposal): Waiting<P, C> => ({ kind: 'proposal', id: proposal.id, proposal })),
    ...t.steps.flatMap((s) => (s.held && callState(s.held, now) === 'waiting' ? [{ kind: 'call' as const, id: s.held.approvalId, call: s.held }] : [])),
  ]
  const items = tainted ? [] : waiting.filter((w) => (w.kind === 'proposal' ? proposalAll(w.proposal) : callAll(w.call)))
  return { items, others: waiting.length - items.length }
}

/** The name of the project the conversation created last (its card ran), so the screen can offer to go on there. */
export function projectCreated(turns: readonly CraftTurn[]): string | null {
  const c = turns.flatMap((t) => t.steps).map((s) => s.held).findLast((h) => h?.tool === 'create_project' && h.status === 'ran')
  return c?.args.find((a) => a.name === 'name')?.value ?? null
}

/** Dictated words into a text at the selection, with a space where two words would touch; and where the caret goes. */
export function insertWords(text: string, start: number, end: number, words: string): { text: string; caret: number } {
  const before = text.slice(0, start), after = text.slice(end), said = words.trim()
  if (!said) return { text, caret: end }
  const lead = before && !/\s$/.test(before) ? ' ' : ''
  const trail = after && !/^[\s.,;:!?)]/.test(after) ? ' ' : ''
  return { text: before + lead + said + trail + after, caret: before.length + lead.length + said.length }
}

/** "0:07", "4:32". */
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
