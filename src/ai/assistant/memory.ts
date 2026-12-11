// TES-770: "Remember this?" in the Studio assistant (design §7: no hidden memory; the person confirms every save).
//
// The model never stores anything from a chat. On the assistant surface propose_instruction only offers a card
// (src/mcp/tools/ai-memory.ts → env.suggestMemory); the person may also click "Remember" on any message. What a click
// may do is decided here, from the person's access and the conversation's taint, never from the card:
//
//  - personal: the person's own preference (level user). Anyone signed in, in any role; only they see, change or remove it.
//  - project: a project instruction, saved directly. Only who may write project instructions (admin), and never from a
//    conversation that read untrusted input (prompt injection must not reach everyone's prompt through one click).
//  - suggest: a proposed project instruction for the review queue (content:write, as propose_instruction).
//  - instance: an instance instruction (instance-scope chats), for an instance admin, untainted, as a person.
//
// Only a title and a body are saved: nothing locks, replaces or switches off another instruction, and the locked
// instructions above keep their slugs (src/ai/instructions/service.ts). Agents, tokens and "see as" never save here.
// Each save keeps its source (the chat, the run, when) and can be undone by the person who saved it.
import type { App } from '../../server/context.ts'
import type { Access, Principal } from '../../auth/permissions.ts'
import { can, isSuperadmin, principalKey } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'
import { nowIso } from '../../lib/ids.ts'
import { isObj } from '../../lib/json.ts'
import { MAX_TITLE, slugOf, type ProposalInfo } from '../instructions/model.ts'
import { deleteInstruction, instructionStore, saveInstruction, scopeIdOf, type Editor, type InstructionScope } from '../instructions/service.ts'
import { MAX_PROPOSAL_BODY, proposeInstruction, textProblems } from '../memory.ts'
import type { MemoryCard, MemoryTarget } from './store.ts'

/** Who remembers, and where: a project chat (with the person's project access) or an instance chat. */
export interface MemoryWho { kind: 'project' | 'instance'; projectId: string | null; principal: Principal; access: Access | null }

/** "Remember this?" cards one answer may offer. */
export const MAX_MEMORY_CARDS = 3

/** A person at the keyboard: not an agent credential, a token or an admin seeing as someone else. */
const isPerson = (p: Principal) => p.kind === 'user' && !p.agent && !p.seeAs

/** What this person may do with a memory here (the card's buttons, and what the save route accepts). */
export function memoryOptions(who: MemoryWho, tainted: boolean): MemoryTarget[] {
  if (!isPerson(who.principal)) return []
  const out: MemoryTarget[] = ['personal']
  if (who.kind === 'project' && who.access) {
    const admin = can(who.access, 'admin')
    if (admin && !tainted) out.push('project')
    else if (can(who.access, 'content:write')) out.push('suggest')
  }
  if (who.kind === 'instance' && !tainted && isSuperadmin(who.principal, { notSeeAs: true, notAgent: true })) out.push('instance')
  return out
}

/** The text of a memory, checked: a title and a body only (nothing else can be set from a chat). */
export function memoryText(b: Record<string, unknown>): { title: string; body: string } {
  const title = typeof b.title === 'string' ? b.title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) : ''
  const body = typeof b.body === 'string' ? b.body.trim() : ''
  if (!body) throw new SepareError(400, 'invalid_ai_instruction', 'body: what to remember is required', { details: { field: 'body' }, hint: 'Send { "body": "Answer in Slovak", "title": "Language" }' })
  if (body.length > MAX_PROPOSAL_BODY) throw new SepareError(400, 'invalid_ai_instruction', `body: a memory has at most ${MAX_PROPOSAL_BODY} characters (it has ${body.length})`, { details: { field: 'body' }, hint: 'Keep it to one or two sentences: one preference or convention' })
  return { title: title || body.replace(/\s+/g, ' ').slice(0, 60), body }
}

/** The card the assistant offers (nothing is saved): the person's options and what the checks noticed. */
export function memoryCard(app: App, who: MemoryWho, m: { title: string; body: string; reason?: string; level: 'user' | 'project' | 'instance' }, tainted: boolean): MemoryCard {
  const { title, body } = memoryText(m as unknown as Record<string, unknown>)
  const warnings = textProblems(app, who.projectId, `${title}\n${body}`).map((p) => p.message)
  return { title, body, ...(m.reason ? { reason: m.reason.slice(0, 300) } : {}), level: m.level, tainted, options: memoryOptions(who, tainted), status: 'pending', ...(warnings.length ? { warnings } : {}) }
}

const refused = (target: MemoryTarget, tainted: boolean) => tainted && (target === 'project' || target === 'instance')
  ? new SepareError(403, 'ai_memory_tainted', 'This chat read content from outside (a form submission, a web page, an attachment), so it cannot save an instruction for everyone', { hint: 'Save it as your own preference, or suggest it for review (a project admin accepts it), or add the instruction yourself in Settings › AI › Instructions' })
  : new SepareError(403, 'forbidden', target === 'project' ? 'Saving a project instruction needs the admin role' : target === 'instance' ? 'Saving an instance instruction needs an instance admin' : target === 'suggest' ? 'Suggesting a project instruction needs content:write' : 'Only the person signed in saves their own preferences', {
    details: { target }, hint: target === 'project' ? 'Suggest it for review instead (target "suggest"), or save it as your own preference (target "personal")' : 'Save it as your own preference (target "personal")',
  })

/** The source stored with the saved row: this chat, its run, the person, when. */
function sourceOf(who: MemoryWho, conversationId: string, runId: string | null): ProposalInfo {
  const p = who.principal
  const name = p.kind === 'user' && p.user.name && !p.user.name.includes('@') ? p.user.name : 'A member'
  return { by: principalKey(p), byLabel: `${name} (assistant)`, userId: p.kind === 'user' ? p.user.id : null, via: 'assistant', runId, threadId: conversationId, projectId: who.projectId, reason: 'Saved from a chat', at: nowIso() }
}

/** A free slug for a memory in its scope ("language", "language-2"). */
function freeSlug(app: App, scope: InstructionScope, title: string): string {
  const store = instructionStore(app)
  const base = slugOf(title.slice(0, MAX_TITLE) || 'note').slice(0, 44) || 'note'
  let slug = base
  for (let n = 2; store.bySlug(scope.level, scopeIdOf(scope), slug); n++) slug = `${base}-${n}`
  return slug
}

export interface SavedMemory { target: MemoryTarget; instructionId: string; status: 'active' | 'pending'; level: string; title: string; at: string }

/**
 * Save a memory the person clicked (the route checked the conversation is theirs, in this scope). `tainted`: the
 * conversation read untrusted input. Refused: any target this person may not use here (403 with a hint).
 */
export function saveMemory(app: App, who: MemoryWho, o: { conversationId: string; runId: string | null; target: unknown; title: string; body: string; tainted: boolean }): SavedMemory {
  const target = o.target as MemoryTarget
  if (!['personal', 'project', 'suggest', 'instance'].includes(String(o.target))) throw new SepareError(400, 'bad_request', 'target must be personal, project, suggest or instance', { details: { field: 'target' }, hint: 'GET …/ai/assistant/status lists the targets you may use here (memory.options)' })
  if (!isPerson(who.principal)) throw new SepareError(403, 'human_required', 'Only a person signed in to the Studio saves a memory from a chat; agents and tokens cannot', { hint: 'Agents propose instead (propose_instruction): a person accepts the proposal' })
  if (!memoryOptions(who, o.tainted).includes(target)) throw refused(target, o.tainted)
  const p = who.principal as Extract<Principal, { kind: 'user' }>
  const editor: Editor = { actor: who.access ?? p, principal: p }
  const source = sourceOf(who, o.conversationId, o.runId)
  const at = source.at
  if (target === 'suggest') {
    const r = proposeInstruction(app, who.access!, { level: 'project', title: o.title, body: o.body, reason: 'Suggested from a chat with the assistant' }, { surface: 'assistant', runId: o.runId, threadId: o.conversationId })
    return { target, instructionId: r.instruction.id, status: 'pending', level: 'project', title: r.instruction.title, at }
  }
  const scope: InstructionScope = target === 'personal' ? { level: 'user', userId: p.user.id } : target === 'instance' ? { level: 'instance' } : { level: 'project', projectId: who.projectId! }
  const r = saveInstruction(app, editor, scope, { slug: freeSlug(app, scope, o.title), title: o.title, body: o.body }, null, { source })
  return { target, instructionId: r.instruction.id, status: 'active', level: scope.level, title: r.instruction.title, at }
}

/**
 * Undo a save from its card: only the person who saved it, only a row this conversation saved, and only while they
 * may still write it (a pending suggestion is always theirs to withdraw).
 */
export function undoMemory(app: App, who: MemoryWho, o: { conversationId: string; instructionId: unknown }) {
  const notFound = () => new SepareError(404, 'ai_memory_not_found', 'This chat saved no such memory', { hint: 'Remove an instruction in Account › AI (your preferences) or Settings › AI › Instructions' })
  if (!isPerson(who.principal)) throw new SepareError(403, 'human_required', 'Only a person signed in to the Studio undoes a memory from a chat', { hint: 'Delete the instruction with its own route instead' })
  const p = who.principal as Extract<Principal, { kind: 'user' }>
  const i = typeof o.instructionId === 'string' ? instructionStore(app).get(o.instructionId) : null
  if (!i || !i.proposal || i.proposal.via !== 'assistant' || i.proposal.threadId !== o.conversationId || (i.proposal.by !== `user:${p.user.id}` && i.proposal.userId !== p.user.id)) throw notFound()
  let scope: InstructionScope
  if (i.level === 'user') {
    if (i.userId !== p.user.id) throw notFound()
    scope = { level: 'user', userId: p.user.id }
  } else if (i.level === 'project') {
    if (who.kind !== 'project' || i.projectId !== who.projectId) throw notFound()
    if (i.status !== 'pending' && !can(who.access!, 'admin')) throw refused('project', false)
    scope = { level: 'project', projectId: who.projectId! }
  } else if (i.level === 'instance') {
    if (who.kind !== 'instance' || !isSuperadmin(p, { notSeeAs: true, notAgent: true })) throw refused('instance', false)
    scope = { level: 'instance' }
  } else throw notFound()
  return deleteInstruction(app, { actor: who.access ?? p, principal: p }, scope, i.id)
}

/** The body fields the save route takes (everything else is refused: no lock, replace or switch from a chat). */
export function memoryBody(b: unknown): Record<string, unknown> {
  const o = isObj(b) ? b : {}
  const extra = Object.keys(o).filter((k) => !['conversationId', 'messageId', 'stepId', 'target', 'title', 'body'].includes(k))
  if (extra.length) throw new SepareError(400, 'bad_request', `${extra[0]}: a memory from a chat has only a title and a body`, { details: { field: extra[0] }, hint: 'Send { "conversationId", "target", "title", "body" } (messageId and stepId when it answers a card); lock or replace instructions in Settings › AI › Instructions' })
  return o
}
