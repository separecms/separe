// TES-560: AI provenance and proof of human review (EU AI Act Article 50(4)).
//
// Every stored version of a document carries a server-managed `_ai` stamp once an AI agent wrote or changed it:
//
//   _ai: { generated: "generated" | "assisted", writtenAt, reviewedAt?, review?: "edit" | "publish" | "mark" | "approval" }
//
//   generated   an AI agent created the document (its first version, a translation or a copy an agent made)
//   assisted    an AI agent changed a document a person (or a non-AI client) created
//   writtenAt   the last AI write
//   reviewedAt  the first human review after that write; absent = nobody reviewed it yet
//   review      how: a person edited it, published it, marked it reviewed, or approved the AI's change in Tasks
//
// The write pipeline (src/content/write.ts) computes it from the write itself: who writes (the principal and the agent
// tag that history records), what kind of write it is, and whether a person approved this very change (the approval
// scope below). Input never sets it. The stamp holds no person or agent names: it is part of the published document,
// which anonymous readers see. Who wrote and who reviewed is read from history for signed-in readers (`provenanceOf`).
//
// The type rule `ai: { requireHumanReview: true }` refuses (409 human_review_required) to store a published version
// whose AI-written content no person reviewed, on every publish path: they all write through the pipeline.
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Doc } from '../query/index.ts'
import type { AgentTag, Dataset, RevisionMeta } from '../store/types.ts'
import type { Access } from '../auth/permissions.ts'
import type { TypeDef } from '../schema/types.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj, stableStringify } from '../lib/json.ts'

export type AiGenerated = 'generated' | 'assisted'
export type AiReview = 'edit' | 'publish' | 'mark' | 'approval'
export interface AiStamp { generated: AiGenerated; writtenAt: string; reviewedAt?: string; review?: AiReview
  /**
   * TES-551 (M3, security review 3): an AI run that had read untrusted input (a tainted run, src/ai/runtime/taint.ts)
   * wrote this content, and no person reviewed it since. A run that reads it is tainted; no version with it is
   * published without a person's review, on any path (untrusted_ai_content). A review drops it.
   */
  untrusted?: true
  /**
   * TES-935: the AI run that wrote this draft had read private content of the project's members (nothing from outside).
   * It may be published; a run that reads it cannot send data out without a person. A review or a publish drops it.
   */
  internal?: true }

const GENERATED = new Set(['generated', 'assisted'])
const REVIEWS = new Set(['edit', 'publish', 'mark', 'approval'])
const ISO = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/

/** A stored stamp in its exact shape, or undefined (anything else is dropped, never trusted). */
export function stampOf(v: unknown): AiStamp | undefined {
  if (!isObj(v) || !GENERATED.has(v.generated as string) || typeof v.writtenAt !== 'string' || !ISO.test(v.writtenAt)) return undefined
  const out: AiStamp = { generated: v.generated as AiGenerated, writtenAt: v.writtenAt }
  if (typeof v.reviewedAt === 'string' && ISO.test(v.reviewedAt)) {
    out.reviewedAt = v.reviewedAt
    if (REVIEWS.has(v.review as string)) out.review = v.review as AiReview
  } else if (v.untrusted === true) out.untrusted = true
  else if (v.internal === true) out.internal = true
  return out
}

/** A stamp without its review: an imported review is never trusted (an archive can say anything). */
export function unreviewed(s: AiStamp | undefined): AiStamp | undefined {
  return s ? { generated: s.generated, writtenAt: s.writtenAt, ...(s.untrusted ? { untrusted: true as const } : s.internal ? { internal: true as const } : {}) } : undefined
}

/**
 * Whether a write's tag says an AI agent made it: a server-side model call (the assistant, AI actions, saved actions,
 * translations, transcripts, an automation's AI step, custom agents' runs) or an agent client over MCP (an MCP token,
 * a personal agent token, an OAuth grant). A plain API token (`via: "api"`) is a script as far as Separe can tell.
 */
export function isAiTag(tag: AgentTag | null | undefined): boolean {
  return !!tag && (tag.kind === 'llm' || tag.via === 'mcp' || !!tag.agentId || !!tag.aiRunId)
}

/**
 * Whether the principal is an agent whatever route it calls: a person's session the assistant (or an agent credential)
 * acts through, a custom AI agent's token, a personal agent token, an OAuth grant (an MCP client a person connected), or
 * a project token made for an agent (it has an agent policy, the Studio's agent tokens). Any other project API token is
 * an agent only over MCP.
 */
export function isAiPrincipal(access: Pick<Access, 'principal'>): boolean {
  const p = access.principal
  if (p.kind === 'user') return !!p.agent
  if (p.kind === 'personal') return true
  if (p.kind !== 'token') return false
  return !!p.token.agentId || p.token.credential === 'personal' || !!p.token.origin?.client || !!p.token.agentPolicy
}

/**
 * The agent tag a write records (history) and is judged by: the caller's override, the access's own, else the agent a
 * person's principal carries (the assistant's tools that call routes, which resolve access again from the principal).
 */
export function writeTag(access: Pick<Access, 'principal' | 'agent'>, override?: AgentTag | null): AgentTag | null {
  const p = access.principal
  return override ?? access.agent ?? (p.kind === 'user' ? p.agent : undefined) ?? null
}

/** A person signed in to the Studio (or a session cookie on the API): not an agent acting for its user, not "see as". */
export function isPerson(access: Pick<Access, 'principal'>): boolean {
  const p = access.principal
  return p.kind === 'user' && !p.agent && !p.seeAs
}

/** The assistant's access: the person's own, with the assistant's tag on the principal (an AI agent acting for them). */
export function asAssistant<C extends { access: Access }>(ctx: C, tag: AgentTag): C {
  const principal = ctx.access.principal
  if (principal.kind !== 'user') return ctx
  return { ...ctx, access: { ...ctx.access, principal: { ...principal, agent: tag }, agent: tag } }
}

// ------------------------------------------------------------------ approvals
/**
 * A person approved one AI change: a held tool call, an AI agent's proposal, a previewed suggestion. `heldAt`: when it
 * was held or proposed. The person judged the documents as they were then: an AI change after it is not covered.
 */
export interface HumanApproval { userId: string; tag: AgentTag | null; heldAt: string; /** The Inbox task of a held call: the others who approved it are its votes (TES-584). */ task?: string }
const approvals = new AsyncLocalStorage<HumanApproval>()

/**
 * Run `fn` as the change a person approved. Only the writes that carry the approved agent tag itself count as approved
 * (the content the person saw in the call's arguments or the proposal): text an AI action generates inside the call, an
 * automation it starts or anything else with another tag is not.
 */
export function runApprovedBy<T>(approval: HumanApproval, fn: () => T): T { return approvals.run(approval, fn) }

/** The approval that covers a write with this tag, if any. */
export function approvalFor(tag: AgentTag | null | undefined): HumanApproval | null {
  const a = approvals.getStore()
  if (!a || !tag || !a.tag || !a.userId) return null
  return a.tag === tag || stableStringify(a.tag) === stableStringify(tag) ? a : null
}

// ------------------------------------------------------------------ the stamp after a write
/** What a write is, as far as provenance goes. */
export interface Writer {
  /** An AI agent writes (isAiTag). */
  ai: boolean
  /** A person writes (isPerson, without an AI tag). */
  person: boolean
  /** A person approved this AI change (approvalFor). */
  approved: boolean
  /** With `approved`: when the approved call was held (HumanApproval.heldAt). */
  heldAt?: string
  /** TES-551 (M3): the AI writer had read untrusted input (its run is tainted, or this very call read some). */
  untrusted?: boolean
  /** TES-935: the AI writer had read private content of the project's members, and nothing from outside. */
  internal?: boolean
}

/** Whether ISO time `a` is at or before `b` (formats of the stores may differ; unparsable is never before). */
export function atOrBefore(a: string, b: string): boolean {
  const x = Date.parse(a), y = Date.parse(b)
  return Number.isFinite(x) && Number.isFinite(y) && x <= y
}

/**
 * An approved publish (or review) of AI content that an AI agent changed after the call was held: the person approved
 * something else than what would go live.
 */
export function isStaleApproval(base: AiStamp | undefined, w: Writer, kind: string): boolean {
  return !!base && !base.reviewedAt && w.approved && !w.person && (kind === 'publish' || kind === 'review') && !!w.heldAt && !atOrBefore(base.writtenAt, w.heldAt)
}

export function approvalStale(id: string, stamp: AiStamp, heldAt: string): SepareError {
  return new SepareError(409, 'approval_stale', `${id} was changed by an AI agent after this call was held for approval; the approval does not cover the new content`, {
    details: { id, ai: stamp, heldAt },
    hint: 'Nothing was published. Ask for approval again (the new call shows the current content), or have a person review the document in the Studio',
  })
}

/** Revision kinds that do not change what a document says. */
const NEUTRAL = new Set(['sync', 'visibility', 'cleanup', 'sites'])

/**
 * The stamp of a version after a write. `base` is the stamp of the content the version holds now (the version before
 * the write, the draft a publish copies, the release version, the revision a restore brings back). `created`: the
 * document did not exist before this write.
 */
export function nextStamp(base: AiStamp | undefined, w: Writer, o: { kind: string; created: boolean; now: string; restoring?: boolean; /** a person's single-document edit of this version (not a query patch, a bulk change, a copy) */ personEdit?: boolean }): AiStamp | undefined {
  // TES-551 (M3): a review drops the untrusted mark with the rest of what it settles.
  const reviewed = (b: AiStamp, review: AiReview): AiStamp => { const { untrusted: _u, internal: _i, ...rest } = b; return { ...rest, reviewedAt: o.now, review } }
  if (o.kind === 'publish' || o.kind === 'review' || o.kind === 'unpublish') {
    if (!base || base.reviewedAt || o.kind === 'unpublish') return base
    if (w.person) return reviewed(base, o.kind === 'publish' ? 'publish' : 'mark')
    // An approved publish covers the content as it was when the call was held (isStaleApproval refuses the rest).
    if (w.approved && (!w.heldAt || atOrBefore(base.writtenAt, w.heldAt))) return reviewed(base, 'approval')
    // TES-935: published content is what everyone may read: the mark of an internal draft goes (it is not for visitors).
    if (o.kind === 'publish' && base.internal) { const { internal: _i, ...rest } = base; return rest }
    return base
  }
  // A restore (of a revision, a field, a block, the Trash) brings stored content back: it writes nothing new, whoever
  // runs it. An agent that restores what a person wrote does not turn it into AI content.
  if (NEUTRAL.has(o.kind) || o.restoring || o.kind === 'restore') return base
  if (w.ai) {
    const s: AiStamp = { generated: base?.generated ?? (o.created ? 'generated' : 'assisted'), writtenAt: o.now }
    // An approval covers the change the person saw, not AI content the version held before that nobody reviewed.
    if (w.approved && (!base || base.reviewedAt)) { s.reviewedAt = o.now; s.review = 'approval' }
    // TES-551 (M3): a tainted run's write is untrusted, and stays so under a later AI write until a person reviews it
    // (a clean run cannot launder it).
    else if (w.untrusted || (base?.untrusted && !base.reviewedAt)) s.untrusted = true
    else if (w.internal || (base?.internal && !base.reviewedAt)) s.internal = true
    return s
  }
  // Only a person's edit of this very document is a review (a duplicate, translation, template copy, restored revision,
  // query patch or bulk change carries the AI content along unreviewed).
  if (w.person && base && !base.reviewedAt && o.kind === 'edit' && o.personEdit) return reviewed(base, 'edit')
  return base
}

// ------------------------------------------------------------------ the type rule
/** The type option `ai: { requireHumanReview: true }`. */
export function requiresHumanReview(def: TypeDef | undefined): boolean {
  const ai = (def as { ai?: unknown } | undefined)?.ai
  return isObj(ai) && ai.requireHumanReview === true
}

export const REVIEW_HINT = 'A person reviews it in the Studio: edits the draft, marks it reviewed (Review), approves the change in the Inbox, or publishes it. An agent asks for review: the draft waits in the Inbox as a draft review. Agents, API tokens, automations and the scheduler cannot review'

/** TES-551 (M3): content a tainted AI run wrote goes live only after a person's review, for every type. */
export function untrustedContent(id: string, type: string, stamp: AiStamp): SepareError {
  return new SepareError(409, 'untrusted_ai_content', `${id} holds content an AI agent wrote after it read untrusted input (a form submission, an outsider's comment, a fetched page); a person reviews it before it is published`, {
    details: { id, type, ai: stamp, rule: 'untrusted_ai_content' }, hint: REVIEW_HINT,
  })
}

export function humanReviewRequired(id: string, type: string, stamp: AiStamp): SepareError {
  return new SepareError(409, 'human_review_required', `${id} holds AI-written content that no person reviewed; ${type} documents are published only after a person's review`, {
    details: { id, type, ai: stamp, rule: 'ai.requireHumanReview' }, hint: REVIEW_HINT,
  })
}

/** Checks of the type option (src/schema/meta.ts). */
export function checkAiOption(t: TypeDef, path: string): { path: string; message: string }[] {
  const ai = (t as { ai?: unknown }).ai
  if (ai === undefined) return []
  const p = `${path}.ai`
  if (!isObj(ai)) return [{ path: p, message: 'ai must be an object: { "requireHumanReview": true }' }]
  const out: { path: string; message: string }[] = []
  if (t.type !== 'document') out.push({ path: p, message: 'ai applies to document types only' })
  for (const k of Object.keys(ai)) if (k !== 'requireHumanReview') out.push({ path: `${p}.${k}`, message: `Unknown ai option "${k}" (requireHumanReview)` })
  if (ai.requireHumanReview !== undefined && typeof ai.requireHumanReview !== 'boolean') out.push({ path: `${p}.requireHumanReview`, message: 'requireHumanReview must be true or false' })
  return out
}

// ------------------------------------------------------------------ the detail for signed-in readers
export interface AiWriter { agent: string; via: string | null; model: string | null; at: string; approvedBy: string | null }
export interface AiProvenance {
  /** The current version's stamp (the draft when there is one, else the published version). */
  current: AiStamp | null
  draft: AiStamp | null
  published: AiStamp | null
  /** The latest AI writes in the history that is kept (newest first, at most five). */
  writers: AiWriter[]
  /** Who reviewed the current version's AI content (from history; null when unknown or not reviewed). */
  reviewedBy: { id: string; name: string } | null
  /** Whether the type requires a person's review before publishing. */
  requireHumanReview: boolean
}

/** The agent's name for people: the AI agent, the MCP client or the action; never a token secret. */
export function agentName(tag: AgentTag): string {
  if (tag.agentName) return tag.agentName
  if (tag.client) return tag.client
  if (tag.kind === 'llm') return tag.action ? `AI ${tag.action.replace(/_/g, ' ')}` : 'AI'
  return tag.label ?? 'Agent'
}

/**
 * Who wrote and who reviewed, from history (both versions, newest first). Read through the caller's own access: only
 * callers who read the document get here (documentInfo). The stamp is the truth; history may be shorter (retention).
 */
export function provenanceOf(o: { history: (ds: Dataset, id: string, limit: number) => RevisionMeta[]; userName: (id: string) => string | null; ds: Dataset; id: string; draft: Doc | null; published: Doc | null; def: TypeDef | undefined }): AiProvenance | null {
  const draft = stampOf(o.draft?._ai) ?? null
  const published = stampOf(o.published?._ai) ?? null
  const current = o.draft ? draft : published
  if (!draft && !published) return null
  const revs = o.history(o.ds, o.id, 200)
  const writers: AiWriter[] = []
  let lastAi = -1
  revs.forEach((r, i) => {
    if (!r.agent || !isAiTag(r.agent)) return
    if (lastAi === -1) lastAi = i
    if (writers.length < 5) writers.push({ agent: agentName(r.agent), via: r.agent.via ?? null, model: r.agent.model ?? null, at: r.createdAt, approvedBy: (r.agent as { approvedBy?: string }).approvedBy ? o.userName((r.agent as { approvedBy?: string }).approvedBy!) : null })
  })
  let reviewedBy: AiProvenance['reviewedBy'] = null
  if (current?.reviewedAt && lastAi >= 0) {
    // The first review at or after the last AI write: a person's own revision, or the AI write a person approved.
    for (let i = lastAi; i >= 0; i--) {
      const r = revs[i]
      const approver = (r.agent as { approvedBy?: string } | null | undefined)?.approvedBy
      const id = approver ?? (!r.agent && !NEUTRAL.has(r.kind) && r.kind !== 'unpublish' && !r.deleted && o.userName(r.author) ? r.author : null)
      if (id && (i < lastAi || approver)) { reviewedBy = { id, name: o.userName(id) ?? 'Former member' }; break }
    }
  }
  return { current, draft, published, writers, reviewedBy, requireHumanReview: requiresHumanReview(o.def) }
}
