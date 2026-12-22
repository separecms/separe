// TES-770: "Save as action" in the assistant. A good conversation becomes a saved AI action: the project's model reads
// the person's conversation (or a transcript an agent sends) and the document types a saved action can work on, and
// drafts the action's title, document type, target (the document or one field) and prompt. The draft is checked with
// the rules of a save (src/ai/saved-actions.ts): a type or field the caller cannot use falls back to one they can, and
// each fallback is a note. Nothing is saved: the person reviews and edits the draft, then saves it as any other action
// (POST /v1/projects/:pid/ai/actions, MCP upsert_ai_action), and it shows in the ✨ menu and the ⌘K palette.
//
// Who: content:write (saving needs it) and AI use (ai:use, the AI switch and budget, the actions agent's switch). Only
// the person's own conversations of this project: an admin's audit view of someone else's chat is not a source. A
// conversation that read untrusted input (a form submission, a file) still drafts, with `tainted: true`, because its
// text may carry instructions nobody here wrote: the Studio says so above the prompt.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import { assertCan } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import type { Doc } from '../query/index.ts'
import { aiProvider } from './access.ts'
import { compile, singleShot } from './compiler.ts'
import { promptUser } from './memory.ts'
import { actionDraftPlatform } from './platform.ts'
import { assertAgentEnabled, builtinAgent } from './agents.ts'
import { ACTION_ICONS, actionTypes, checkAction } from './saved-actions.ts'
import { assistant } from './assistant/service.ts'
import { wrapData } from './assistant/prompt.ts'

/** The transcript the model reads (the newest part when it is longer). */
export const MAX_TRANSCRIPT_CHARS = 16_000
const MAX_MESSAGE_CHARS = 2_000

export interface ActionDraft {
  draft: { title: string; type: string; target: 'document' | 'field'; path: string; fields: null; prompt: string; icon: string; visibility: 'private' }
  /** What Separe changed in the model's draft so that it saves (a type or field you cannot use), in plain words. */
  notes: string[]
  /** The conversation read untrusted input: check the prompt for instructions you did not write. */
  tainted: boolean
  model: string | null
}

const bad = (message: string, hint: string) => new SepareError(400, 'bad_request', message, { hint })

/** The conversation as text: the person's messages and the answers, oldest first, Separe's own notes left out. */
function conversationText(app: App, ctx: Ctx, conversationId: string): { text: string; documentType: string | null; tainted: boolean } {
  const svc = assistant(app)
  const conv = svc.store.get(conversationId)
  const userId = ctx.access.principal.kind === 'user' ? ctx.access.principal.user.id : null
  // Only your own conversation of this project; anything else does not exist for this call.
  if (!conv || conv.projectId !== ctx.project.id || !userId || conv.userId !== userId) {
    throw new SepareError(404, 'not_found', `Conversation ${conversationId} not found`, { hint: 'Pass one of your own assistant conversations in this project (GET /p/:pid/v1/ai/assistant/conversations), or send transcript instead' })
  }
  const lines = svc.store.messages(conv.id)
    .filter((m) => m.content.trim() && !m.content.startsWith('[Separe]'))
    .map((m) => `${m.role === 'user' ? 'Person' : 'Assistant'}: ${m.content.length > MAX_MESSAGE_CHARS ? `${m.content.slice(0, MAX_MESSAGE_CHARS)}…` : m.content}`)
  if (!lines.length) throw new SepareError(422, 'conversation_empty', 'The conversation has no messages to draft an action from', { hint: 'Ask the assistant first, then save the conversation as an action' })
  let doc: Doc | undefined
  if (conv.documentId) {
    const raw = app.store.load(ctx.ds)
    const base = conv.documentId.replace(/^drafts\./, '')
    doc = raw.get(`drafts.${base}`) ?? raw.get(base)
    if (doc && !app.content.canRead(ctx, doc)) doc = undefined
  }
  return { text: lines.join('\n\n'), documentType: typeof doc?._type === 'string' ? doc._type : null, tainted: conv.tainted || svc.runs.threadTainted(conv.id) }
}

/** Draft a saved action from a conversation (`conversationId`) or a transcript (`transcript`, for agents). Not saved. */
export async function draftAction(app: App, ctx: Ctx, body: { conversationId?: unknown; transcript?: unknown; type?: unknown }): Promise<ActionDraft> {
  assertCan(ctx.access, 'content:write', ctx.ds.name)
  const hasConv = typeof body.conversationId === 'string' && !!body.conversationId
  const hasText = typeof body.transcript === 'string' && !!body.transcript.trim()
  if (hasConv === hasText) throw bad('Send conversationId or transcript (one of them)', 'conversationId: one of your assistant conversations here; transcript: the conversation as text (an agent\'s own)')
  const source = hasConv ? conversationText(app, ctx, body.conversationId as string) : { text: String(body.transcript), documentType: null, tainted: true }
  const types = actionTypes(app, ctx)
  if (!types.length) throw new SepareError(422, 'ai_excluded', 'No document type here can have saved actions', { hint: 'Saved actions work on document types that AI is not turned off for (options.aiAssist.exclude) and that you can read' })
  const preferred = typeof body.type === 'string' && types.some((t) => t.name === body.type) ? body.type : source.documentType
  // The gates before the model call: AI use (module, ai:use, budget) and the actions agent's switch.
  const provider = aiProvider(app, ctx.access, 'saved_action', { dataset: ctx.ds.name, ...(hasConv ? { conversationId: body.conversationId as string } : {}), details: { purpose: 'draft', source: hasConv ? 'conversation' : 'transcript' } })
  assertAgentEnabled(app, ctx.project.id, 'actions')
  const transcript = source.text.length > MAX_TRANSCRIPT_CHARS ? `…${source.text.slice(-MAX_TRANSCRIPT_CHARS)}` : source.text
  const typeList = types.slice(0, 60).map((t) => `- ${t.name} (${t.title}): ${t.fields.slice(0, 30).map((f) => `${f.name} [${f.type}]`).join(', ')}`).join('\n')
  const { system, logDetails } = singleShot(compile({ app, project: ctx.project, surface: 'action', dataset: ctx.ds.name, agent: builtinAgent(app, ctx.project.id, 'actions'), writes: false, // it writes a prompt
    platform: { text: actionDraftPlatform({ projectName: ctx.project.name }) }, task: { type: preferred ?? null, locale: ctx.project.settings.i18n.defaultLanguage }, user: promptUser(ctx.access) }))
  const r = await provider.complete({
    system, logDetails, maxTokens: 1500,
    input: [
      `Document types a saved action can work on (name (title): fields [type]):\n${typeList}`,
      preferred ? `The conversation was about a ${preferred} document: prefer that type.` : '',
      `The conversation:\n${wrapData('conversation', transcript)}`,
      'Draft the saved action.',
    ].filter(Boolean).join('\n\n'),
    jsonSchema: { type: 'object', additionalProperties: false, required: ['title', 'type', 'target', 'path', 'prompt', 'icon'], properties: {
      title: { type: 'string', description: 'Menu label, at most 80 characters' },
      type: { type: 'string', description: 'A document type name from the list' },
      target: { type: 'string', enum: ['document', 'field'] },
      path: { type: 'string', description: 'The field path for target "field"; "" for "document"' },
      prompt: { type: 'string', description: 'The instruction for one run, with {{field:<path>}} / {{value}} placeholders' },
      icon: { type: 'string', enum: [...ACTION_ICONS] },
    } },
  })
  const out = isObj(r.output) ? r.output : null
  if (!out || typeof out.prompt !== 'string' || !out.prompt.trim()) throw new SepareError(502, 'agent_output_invalid', 'The model did not return an action', { hint: 'Try again, or write the action by hand (✨ menu › Save an action…)' })
  return { ...normalize(app, ctx, out, types, preferred ?? null), tainted: source.tainted, model: r.model ?? provider.model }
}

/** The model's draft made savable: each fallback (type, field, title, prompt length) is a note. */
function normalize(app: App, ctx: Ctx, out: Obj, types: ReturnType<typeof actionTypes>, preferred: string | null): Pick<ActionDraft, 'draft' | 'notes'> {
  const notes: string[] = []
  let type = typeof out.type === 'string' ? out.type : ''
  if (!types.some((t) => t.name === type)) {
    const next = preferred && types.some((t) => t.name === preferred) ? preferred : types[0].name
    if (type) notes.push(`The type "${type}" is not one you can use here; the draft uses ${next}.`)
    type = next
  }
  let target: 'document' | 'field' = out.target === 'field' ? 'field' : 'document'
  let path = target === 'field' && typeof out.path === 'string' ? out.path.trim() : ''
  if (target === 'field' && !path) target = 'document'
  let title = typeof out.title === 'string' && out.title.trim() ? out.title.trim().slice(0, 80) : 'Action from a chat'
  let prompt = String(out.prompt).trim()
  if (prompt.length > 4000) { prompt = prompt.slice(0, 4000); notes.push('The prompt was cut to 4,000 characters.') }
  const icon = (ACTION_ICONS as readonly unknown[]).includes(out.icon) ? String(out.icon) : 'Sparkles'
  const attempt = () => checkAction(app, ctx, { title, prompt, type, target, ...(target === 'field' ? { path } : {}), icon, visibility: 'private' })
  try { attempt() } catch (e) {
    const se = e as SepareError
    if (target === 'field') {
      notes.push(`The field "${path}" cannot be written by a saved action (${se.message}); the draft works on the whole document.`)
      target = 'document'; path = ''
      try { attempt() } catch (e2) { notes.push(`Check the prompt: ${(e2 as SepareError).message}.`) }
    } else notes.push(`Check the prompt: ${se.message}.`)
  }
  if (!title) title = 'Action from a chat'
  return { draft: { title, type, target, path, fields: null, prompt, icon, visibility: 'private' }, notes }
}
