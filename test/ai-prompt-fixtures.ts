// TES-551: the guidance the prompt snapshots run with (test/ai-prompt-snapshots.test.ts), and how to read a system prompt.
// Before M1 it was the persona, the house rules and an always-on AI context entry; now the same texts are instructions
// (design 13.4): the persona a stored instruction of the assistant, the house rules a project instruction, the brand
// voice a project instruction for the action surface. More show the layers (an instance default, a dataset rule) and
// the activations (an auto instruction for posts, an on-request one in the catalog).
import { systemString, type ChatRequest } from '../src/ai/provider.ts'
import { builtinAgent } from '../src/ai/agents.ts'
import { instructionStore, scopeColumns } from '../src/ai/instructions/service.ts'
import type { Instruction } from '../src/ai/instructions/model.ts'

interface Harness { app: any; call: (m: string, p: string, o?: any) => Promise<{ status: number; text: string; json: any }>; pid: string }

/**
 * TES-966: an instruction of the assistant as a project stored it before the assistant stopped taking new ones (creating
 * one is refused). It keeps working: it is in the assistant's prompts and stays editable.
 */
export function storedAssistantInstruction(app: any, pid: string, i: { slug: string; title: string; body: string }): Instruction {
  return instructionStore(app).insert({ ...i, ...scopeColumns({ level: 'agent', projectId: pid, agentId: builtinAgent(app, pid, 'assistant').id }, app),
    description: '', activation: 'always', appliesTo: {}, locked: false, replaces: null, enabled: true, status: 'active', origin: 'person', createdBy: null } as unknown as Parameters<ReturnType<typeof instructionStore>['insert']>[0])
}

export async function guidance(h: Harness) {
  // Instructions of one level are ordered by creation time, then id: a millisecond between them keeps the order stable.
  const ok = async (r: { status: number; text: string }) => { if (r.status >= 300) throw new Error(r.text); await new Promise((d) => setTimeout(d, 2)) }
  const P = `/v1/projects/${h.pid}/ai`
  await ok(await h.call('PUT', `${P}/agents/assistant`, { body: { name: 'Ada', enabled: true } }))
  await ok(await h.call('POST', '/v1/instance/ai/instructions', { body: { slug: 'plain-language', title: 'Plain language', body: 'Short sentences and common words.' } }))
  await ok(await h.call('POST', `${P}/instructions`, { body: { slug: 'house-rules', title: 'House rules', body: 'Write in a friendly, concise tone. Always provide alt text for images.' } }))
  await ok(await h.call('POST', `${P}/instructions`, { body: { slug: 'brand-voice', title: 'Brand voice', body: 'We say "you", never "the customer".', appliesTo: { surfaces: ['action'] } } }))
  await ok(await h.call('POST', `${P}/instructions`, { body: { level: 'dataset', dataset: 'production', slug: 'live-content', title: 'Live content', body: 'This dataset is the live website: no placeholder text.' } }))
  storedAssistantInstruction(h.app, h.pid, { slug: 'persona', title: 'Persona', body: 'You are Ada, warm and precise.' })
  await new Promise((d) => setTimeout(d, 2))
  // New in M1: an auto instruction (posts only) and an on-request one (a catalog entry; a saved action names it).
  await ok(await h.call('POST', `${P}/instructions`, { body: { slug: 'posts', title: 'Posts', activation: 'auto', appliesTo: { types: ['post'] }, body: 'Posts end with one sentence that invites the reader to the next step.' } }))
  await ok(await h.call('POST', `${P}/instructions`, { body: { slug: 'press-release', title: 'Press releases', activation: 'on_request', description: 'Read it before you write a press release.', body: 'Headline, then who, what, when and where in the first paragraph.' } }))
}

export const systemOf = (req: ChatRequest): string => systemString(req.system)
