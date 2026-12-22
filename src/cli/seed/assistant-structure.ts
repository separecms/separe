// TES-945: a conversation in which the AI assistant changed the content model: the demo admin asked for a taxonomy with
// its first terms and the field that uses it, in a conversation that says Do it. No model is called: the texts are
// written here, and everything the card shows is real: the proposal is built, checked and saved by the services the
// assistant uses, so its Undo works. The project's schema is edited in the Studio from then on (owner "live").
import { builtinAgent } from '../../ai/agents.ts'
import { ConversationStore } from '../../ai/assistant/store.ts'
import { argsSummary, schemaProposalView } from '../../ai/assistant/tools.ts'
import { proposalStore } from '../../ai/proposals.ts'
import { asAssistant } from '../../ai/provenance.ts'
import { applySchemaProposal, buildSchemaProposal, type SchemaOp } from '../../ai/schema-change.ts'
import type { AgentTag } from '../../store/types.ts'
import type { UseCaseKit } from './use-cases/kit.ts'

/** What the demo admin asks (the first message is the conversation's title). */
export interface StructureTalk { ask: string; summary: string; changes: SchemaOp[]; answer: string }

/** Runs once per project: a project that has the conversation keeps it. */
export async function seedAssistantStructure(k: UseCaseKit, talk: StructureTalk): Promise<string | null> {
  const { app, ctx, owner } = k
  if (!k.enabled('ai')) return null
  const pid = ctx.project.id
  const conversations = new ConversationStore(app.admin.db)
  const page = { page: 1, pageSize: 50, offset: 0, sort: 'updated', order: 'desc' } as const
  if (conversations.list({ projectId: pid, userId: owner.id }, page).conversations.some((c) => c.title === talk.ask)) return null
  app.schemas.setOwner(pid, 'live')
  const agent = builtinAgent(app, pid, 'assistant')
  const conv = conversations.create({ projectId: pid, userId: owner.id, agentId: agent.id, dataset: ctx.ds.name, title: talk.ask, mode: 'do' })
  const none = { proposals: [], citations: [], transcript: [], inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: 0, callIds: [], model: null, error: null }
  conversations.addMessage({ conversationId: conv.id, role: 'user', content: talk.ask, steps: [], ...none })
  const { plan, card } = await buildSchemaProposal(app, ctx.access, { ops: talk.changes })
  const shown = schemaProposalView(card, talk.summary, ctx.ds.name)
  const tag: AgentTag = { kind: 'llm', action: 'assistant', userId: owner.id, via: 'studio', label: `${owner.name || owner.email} via AI`, agentId: agent.id, agentName: agent.name }
  const proposals = proposalStore(app.admin.db)
  const messageId = `msg_${conv.id.slice(5, 17)}1`
  const stored = proposals.add({ source: 'conversation', conversationId: conv.id, messageId, projectId: pid, dataset: ctx.ds.name, owner: `user:${owner.id}`, userId: owner.id,
    documentId: shown.documentId, actions: [], tag, summary: talk.summary, result: { kind: 'schema', schemaPlan: plan } })
  const r = await applySchemaProposal(app, ctx.access, plan, { terms: { dataset: ctx.ds.name, access: asAssistant(ctx, tag).access } })
  proposals.transition(stored.id, 'pending', 'applied', `user:${owner.id}`)
  proposals.setDecision(stored.id, { schema: r.applied })
  const titleOf = (name: string) => card.types.find((t) => t.name === name)?.title ?? name
  conversations.addMessage({ id: messageId, conversationId: conv.id, role: 'assistant', content: talk.answer, ...none,
    steps: [{ id: `call_${conv.id.slice(5, 17)}`, tool: 'propose_schema_change', args: argsSummary({ summary: talk.summary }), status: 'ok', summary: shown.title }],
    proposals: [{ ...shown, id: stored.id, status: 'applied', auto: true, outcome: { version: r.saved.version, terms: r.applied.terms.map((t) => ({ taxonomy: t.taxonomy, title: titleOf(t.taxonomy), written: t.ids.length, published: t.published, ...(t.error ? { error: t.error } : {}) })) } }] })
  return conv.id
}
