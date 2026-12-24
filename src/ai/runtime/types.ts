// TES-551 (M1): what a registry tool gets when the agent runtime runs it (src/ai/runtime/loop.ts), besides the content
// context. MCP calls have no run: they pass nothing. Types only, so the tool registry (src/mcp/registry.ts) can name
// them without importing the runtime.
import type { Action } from '../../content/service.ts'
import type { AgentTag } from '../../store/types.ts'
import type { Citation, MemoryCard, ProposalView } from '../assistant/store.ts'
import type { CraftPlan } from '../assistant/craft.ts'

/** Where a tool is offered: to MCP clients, the Studio assistant, custom agent runs (M2). */
export type ToolSurface = 'mcp' | 'assistant' | 'agent_run'

export interface ToolRunEnv {
  surface: Exclude<ToolSurface, 'mcp'>
  /** The run and the step of this call: `idempotencyKey` ("<run>:<seq>") makes a resumed write find what it did. */
  runId: string
  seq: number
  idempotencyKey: string
  agent: { id: string; slug: string; name: string }
  /** The tag every write of the run carries ("<person> via AI", the agent, the run). */
  tag: AgentTag
  /** Datasets (and types) the agent reads as knowledge besides the open one, with the starter's own access. */
  knowledge: { dataset: string; types?: string[] }[]
  /** May the starter write in this dataset (the agent proposes only then)? */
  canPropose: boolean
  /** TES-551 (M5, security review): a dry run (an eval case): proposal tools check and store nothing. */
  dryRun?: boolean
  /** A document a tool returned: answers may cite it. */
  cite(c: Citation): void
  /**
   * Store a proposal of the run: the person applies it to the draft or discards it. `idempotencyKey`: the step's key, so
   * a resumed step gets the proposal it made back instead of a second one.
   */
  propose(p: { documentId: string; actions: Action[]; view: Omit<ProposalView, 'id' | 'status' | 'expiresAt'>; idempotencyKey: string
    /** TES-456: a schema change's plan (src/ai/schema-change.ts), stored with the proposal (result.schemaPlan); actions stay empty. */
    schema?: unknown }): ProposalView
  /**
   * TES-945 (the Studio assistant only): the conversation says Do it: apply the proposal just stored when the server
   * finds it safe. Answers it as it is now (applied, or pending with `asks`); in Ask it comes back unchanged.
   */
  settle?(proposalId: string): Promise<ProposalView>
  /**
   * 2026-11-24 (assistant tools): the toolsets of the conversation (the assistant only): load_tools loads toolsets or
   * single tools into it; the next model call of the turn is offered them (src/ai/assistant/toolsets.ts).
   */
  toolsets?: { load(names: string[]): { loaded: string[]; added: string[]; tools: string[]; unknown: string[]; dropped: string[]; tooLarge: string[] } }
  /**
   * TES-770 (the Studio assistant only): offer the person a "Remember this?" card instead of storing anything. Nothing is
   * saved until the person clicks one of the card's options (src/ai/assistant/memory.ts); the loop puts the card on the step.
   */
  suggestMemory?(m: { title: string; body: string; reason?: string; level: 'user' | 'project' | 'instance' }): MemoryCard
  /** TES-1000 (Craft only): store the plan of this conversation and show it (src/ai/assistant/craft.ts). */
  setPlan?(plan: CraftPlan): void
}
