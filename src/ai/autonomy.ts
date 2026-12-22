// TES-551 (M1): autonomy (internal/ai-foundation-design.md §6.1). How far an agent acts without a person:
//
//   suggest   it reads and proposes; nothing is written until a person applies a proposal (the Studio assistant)
//   approve   it writes drafts; every tool its requireApproval covers waits in Tasks (the default for new agents)
//   auto      it acts within its scope, budget and limits; TES-551 review: the ask-first list (the agent's
//             requireApproval united with the starting credential's policy) still holds calls; an admin lets an auto
//             agent act alone by taking entries off the agent's own list. The starter's policy is never skipped.
//
// The floor is fixed in code and holds at every level, whatever a policy or an agent profile says: deleting content,
// datasets, projects or assets; members, roles, tokens, agents, agent policies, organization and instance settings;
// restoring snapshots and copying to another server; AI configuration (instructions, their restores and locks, AI
// settings); and sending data out or publishing after the run read text from outside, or sending data out after it read
// private content of the project's members (src/ai/runtime/taint.ts). M1 uses
// suggest (the assistant) and approve; `auto` exists so the floor is tested at every level (an admin can set it on a
// custom agent in M2, only when the agent's role may publish).
import { covers } from '../mcp/policy.ts'
import type { ToolAnnotations } from '../mcp/registry.ts'

// TES-773: trust per action. An agent's `trust` maps a tool name or a policy entry (a group such as content.write or
// content.publish, "media", "automations") to how it acts on calls it covers, inside its autonomy and under the floor:
//
//   propose   the change becomes a proposal a person applies (also when the autonomy would write)
//   notify    it acts and tells the run's starter (activity ai.agent.acted; the Inbox shows it as an update)
//   silent    it acts and tells nobody (the timeline and the activity log still have it)
//
// The floor holds first, then the ask-first list (the agent's requireApproval united with the starter's policy): trust
// never lifts either. notify and silent let an agent at autonomy suggest act on that action; a run started lower than
// its agent (a delegated run, a replay or a goal's fixes as proposals) does not raise (`raise: false`).
export const TRUST_LEVELS = ['propose', 'notify', 'silent'] as const
export type TrustLevel = (typeof TRUST_LEVELS)[number]

/** The trust entry that covers a call: its tool name first, else the longest entry that covers it; null when none. */
export function trustOf(trust: Readonly<Record<string, TrustLevel>> | null | undefined, facts: { name: string; group: string; readOnly: boolean; also?: string[] }): TrustLevel | null {
  if (!trust) return null
  if (trust[facts.name]) return trust[facts.name]
  let best: string | null = null
  for (const k of Object.keys(trust)) if (covers(k, facts) && (!best || k.length > best.length)) best = k
  return best ? trust[best] : null
}

/**
 * TES-844: a trust entry the ask-first list overrides: an ask-first entry covers every call the trust entry covers (it is
 * the same entry, a wider group, "writes" or "*"), so the trust entry never decides (decideCall checks the list first).
 * The one exception is "propose" on an agent at autonomy suggest: suggest decides before the list, so it stays. Returns
 * the first conflict, or null. `toolOf` gives a tool's group (a trust entry may name a tool), when it is known.
 */
export function trustOverride(autonomy: Autonomy, requireApproval: readonly string[], trust: Readonly<Record<string, TrustLevel>>,
  toolOf: (name: string) => { group: string; also?: string[] } | null = () => null): { entry: string; level: TrustLevel; by: string } | null {
  for (const [entry, level] of Object.entries(trust)) {
    if (autonomy === 'suggest' && level === 'propose') continue
    const t = toolOf(entry)
    const facts = { name: entry, group: t?.group ?? entry, readOnly: false, also: t?.also }
    const by = requireApproval.find((e) => covers(e, facts))
    if (by) return { entry, level, by }
  }
  return null
}

export const AUTONOMY_LEVELS = ['suggest', 'approve', 'auto'] as const
export type Autonomy = (typeof AUTONOMY_LEVELS)[number]
export const DEFAULT_AUTONOMY: Autonomy = 'approve'

/** Why a call always waits for a person. */
export type FloorReason = 'boundary' | 'delete' | 'admin' | 'people' | 'tokens' | 'agents' | 'snapshots' | 'copy' | 'organization' | 'instance' | 'ai' | 'egress_after_untrusted' | /** TES-935 */ 'egress_after_internal' | 'exposes_private'

/** What the runtime knows about a tool when it decides (from the registry, never from the model). */
export interface RuntimeToolFacts {
  name: string
  /** TES-856: the agent boundaries put this call in the approval tier: it waits for a person at every autonomy level. */
  approval?: boolean
  group: string
  annotations?: ToolAnnotations
  also?: string[]
  /** The tool can send data out of Separe (webhooks, http.request, email, fetching a URL with data in it). */
  egress?: boolean
  /** The tool's output is untrusted (form submissions, outsiders' comments, fetched URLs, imports). */
  untrustedOutput?: boolean | 'documents'
  /** The tool only stores a proposal a person applies later; it writes no content (propose_edit, propose_create). */
  proposes?: boolean
  /**
   * TES-551 review: this call destroys data whatever its group (a delete or release delete through run_document_actions
   * or mutate, discarding a draft that was never published): the floor holds it like a delete.
   */
  destroys?: boolean
  /** TES-587 (D5): this call gives a private file a public address (copy_file_to_library to the library). */
  exposes?: boolean
  /** TES-551 (M3): this call changes what is live (content.publish): after untrusted input it waits like egress. */
  publishes?: boolean
  /** TES-551 (M3, review 3): this call starts another AI run (start_ai_run): after untrusted input it waits too. */
  launches?: boolean
}
/** The state of the run the call belongs to. */
export interface RunFacts {
  /** The run read text from outside earlier (src/ai/runtime/taint.ts): publishing and sending data out wait. */
  tainted: boolean
  /** TES-935: it read private content of the project's members (and nothing from outside): only sending data out waits. */
  internal?: boolean
}

const readOnly = (t: RuntimeToolFacts) => t.annotations?.readOnlyHint === true

/** Groups, tools and policy entries the floor covers (checked with the same matcher as agent policies). */
const FLOOR: { entry: string; reason: FloorReason }[] = [
  { entry: 'admin.members', reason: 'people' },
  { entry: 'admin.tokens', reason: 'tokens' },
  { entry: 'admin.agents', reason: 'agents' },
  { entry: 'admin.datasets', reason: 'delete' },
  { entry: 'admin', reason: 'admin' },
  { entry: 'ops.backups', reason: 'snapshots' },
  { entry: 'ops.copy', reason: 'copy' },
  { entry: 'organizations', reason: 'organization' },
  { entry: 'instance', reason: 'instance' },
  // TES-551 review: an agent never rewrites the instructions it runs under (writes, restores, lock changes, AI settings).
  { entry: 'ai', reason: 'ai' },
]
/** Tool names that delete (documents, assets, datasets, projects), whatever their group. */
const DELETES = /(^|_)(delete|purge|destroy|remove|empty_trash)(_|$)/
/**
 * TES-551 (M2): the document lifecycle (publish, unpublish, discard a draft, restore a revision) is marked destructive
 * for MCP clients because it changes what is live, but it is not a delete: the agent's requireApproval decides it
 * (content.publish waits by default), and the write pipeline refuses real deletes inside a run anyway.
 */
const LIFECYCLE_GROUPS = new Set(['content.write', 'content.publish'])

/**
 * Why this call must wait for a person whatever the autonomy level, or null. Read-only tools never hit the floor, except
 * a read that reaches outside Separe (egress, open-world) after untrusted input. decideCall also lets the ask-first
 * list hold such reads, as MCP agent policies do (src/mcp/server.ts judges them as writes too).
 */
export function floorReason(t: RuntimeToolFacts, run: RunFacts): FloorReason | null {
  if (t.exposes) return 'exposes_private' // TES-587 (D5): before the egress rule, so the reason says what it is
  if (t.egress && run.tainted) return 'egress_after_untrusted'
  if (t.egress && run.internal) return 'egress_after_internal'
  if (readOnly(t) || t.proposes) return null
  if (t.destroys || DELETES.test(t.name) || (t.annotations?.destructiveHint === true && !LIFECYCLE_GROUPS.has(t.group))) return 'delete'
  // TES-551 (M3): publishing is a way out too (src/ai/runtime/taint.ts).
  if ((t.publishes || t.launches) && run.tainted) return 'egress_after_untrusted'
  // TES-935: text members wrote is trusted for publishing. Another run is not only a publish: starting one still waits.
  if (t.launches && run.internal) return 'egress_after_internal'
  const facts = { name: t.name, group: t.group, readOnly: false, also: t.also }
  for (const f of FLOOR) if (covers(f.entry, facts)) return f.reason
  return t.approval ? 'boundary' : null // TES-856: modules, plugins, webhooks, CORS, promoting and settings files
}

/** What the runtime does with one tool call. */
export type CallDecision =
  /** TES-773: `notify`: the agent's trust says to tell the run's starter after it acted. */
  | { kind: 'run'; notify?: boolean }
  /** suggest: the change becomes a proposal (or, for a tool without a proposal form, it is refused with a hint). */
  | { kind: 'propose' }
  /** The call waits for a person in Tasks; `floor` when the fixed floor decided, not the policy. */
  | { kind: 'approval'; floor: FloorReason | null }

/**
 * Decide one call: the floor first (every level), then the level. `requireApproval` is the union of the credential's
 * policy and the agent's own list (a union only adds checkpoints).
 */
export function decideCall(autonomy: Autonomy, t: RuntimeToolFacts, run: RunFacts, requireApproval: readonly string[] = [],
  /** TES-773: the agent's trust per action; `raise` false keeps a lowered run from acting above its autonomy. */
  o: { trust?: Readonly<Record<string, TrustLevel>> | null; raise?: boolean } = {}): CallDecision {
  const floor = floorReason(t, run)
  if (floor) return { kind: 'approval', floor }
  if (t.proposes) return { kind: 'run' }
  if (readOnly(t)) {
    // TES-551 (M3, security review): a read that reaches outside Separe (an embed, a geocoder, a preview fetch) is held
    // by the ask-first list like a write ("writes", its group or its name), as MCP agent policies hold it.
    if (t.egress && requireApproval.some((e) => covers(e, { name: t.name, group: t.group, readOnly: false, also: t.also }))) return { kind: 'approval', floor: null }
    return { kind: 'run' }
  }
  const facts = { name: t.name, group: t.group, readOnly: false, also: t.also }
  const level = trustOf(o.trust, facts)
  if (autonomy === 'suggest' && !(level && level !== 'propose' && o.raise !== false)) return { kind: 'propose' }
  // TES-551 review: approve and auto alike: the ask-first list holds (the starter's policy is part of it).
  if (requireApproval.some((e) => covers(e, facts))) return { kind: 'approval', floor: null }
  if (level === 'propose') return { kind: 'propose' }
  return level === 'notify' ? { kind: 'run', notify: true } : { kind: 'run' }
}
