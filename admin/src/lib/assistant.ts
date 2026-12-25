// 0.37 (A1, TES-373): Studio client for the AI assistant (side panel): status, conversations, proposals and one turn
// streamed over SSE (fetch + ReadableStream, so the POST body and the CSRF header go along).
import type { CallPreview } from './agent'
import type { ReadBefore } from './ai-agents'
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, ApiError, getCsrf, studioHeaders } from './api'
import { sseFrames } from './sse'
import { create } from '@/components/app/store'
import type { SentLocation } from './assistant-context'
import { useOptionalProject } from './project'
import { helpHref } from './docs'
import type { AssistantPause } from './assistant-errors'
import type { CraftPlan } from './craft'

/** TES-1000: which screen a conversation belongs to: the side panel, or Craft (the full screen for longer work). */
export type AssistantSurface = 'assistant' | 'craft'
/** TES-1000: may a person speak a message here: the server's transcription model, or why there is none. */
export type VoiceStatus = { available: true; maxSeconds: number } | { available: false; reason: { code: string; message: string; hint?: string } }

export interface AssistantStatus {
  available: boolean
  name: string
  /** TES-781: outside projects, "instance", with the person's role there (it decides the tools). */
  scope?: 'project' | 'instance'
  surface?: AssistantSurface
  voice?: VoiceStatus
  role?: 'instance_admin' | 'organization_admin' | 'member' | null
  model?: string
  canPropose: boolean
  /** TES-945: this person may switch a conversation to Do it here (a project, signed in themselves). */
  canDoIt?: boolean
  canAudit: boolean
  reason?: { code: string; message: string; hint?: string }
  /** TES-934: it is this person's assistant, but it cannot answer now (the budget, no model): the chat stays readable. */
  paused?: AssistantPause
  /** TES-934: the names of the tools it can use for this person here (the suggested questions follow them). */
  tools?: string[]
  limits: { stepsPerTurn: number; messageChars: number; messagesPerMinute: number }
  /** TES-777: the personas that are on here (the picker), the default of the place and this person's (their last choice, else the default). */
  personas?: PersonaOption[]
  defaultPersona?: string
  persona?: string
  /** TES-770: what "Remember" may save here (before a chat reads untrusted input). */
  memory?: { options: MemoryTarget[] }
  /** TES-770: what the model reads besides text: images, PDFs and text files, with the limits. */
  /** TES-815: `pdfAs` is how a PDF reaches the model: the file itself, or its text (the model does not read PDF files). */
  attachments?: { images: boolean; pdf: boolean; pdfAs?: 'file' | 'text' | null; text: boolean; limits: { perMessage: number; imageBytes: number; pdfBytes: number; textBytes: number } }
}
/** TES-770: personal: your own preference; project / instance: an instruction for everyone here; suggest: a proposed project instruction for review. */
export type MemoryTarget = 'personal' | 'project' | 'suggest' | 'instance'
/** TES-770: a "Remember this?" card (server: src/ai/assistant/store.ts MemoryCard). */
export interface MemoryCard {
  title: string; body: string; reason?: string; level: 'user' | 'project' | 'instance'; tainted: boolean; options: MemoryTarget[]
  status: 'pending' | 'saved' | 'dismissed'
  saved?: { target: MemoryTarget; instructionId: string; status: 'active' | 'pending'; at: string }
  warnings?: string[]
}
/** TES-770: a file attached to a message (server: src/ai/assistant/attachments.ts). */
export interface Attachment { id: string; name: string; kind: 'image' | 'pdf' | 'text'; mime: string; size: number; width: number | null; height: number | null; estTokens: number; createdAt: string
  /** TES-815: a PDF this model reads as its text. */
  readAs?: 'text' }
/** TES-777: a persona the person picks in the chat (how the assistant answers; never what it may do). */
export interface PersonaOption { id: string; name: string; description: string; icon: string | null; effort: 'low' | 'medium' | 'high' | null; starters: string[]; source: string }
export interface Totals { inputTokens: number; outputTokens: number; cachedTokens: number; costUsd: number }
/** One tool call of an answer. 2026-11-24: `title` is the tool's; a call that changes something waits for your click
 *  (status "held", `held` is its card); a load_tools step records the toolsets loaded after it. */
export interface Step { id: string; tool: string; title?: string; args: string; status: 'running' | 'ok' | 'error' | 'held'; summary?: string; held?: HeldCall; toolsets?: string[]
  /** TES-770: the card: what it worked on, whether it only read, its time, its input and output (JSON, capped). */
  target?: string; read?: boolean; ms?: number; input?: string; output?: string
  /** TES-934: while it runs, what it does in words (server: src/agent/call-words.ts). */
  doing?: string
  /** TES-770: a "Remember this?" card the assistant offered. */
  memory?: MemoryCard }
/** 2026-11-24: a tool call held until the person clicks Run or Cancel (server: src/ai/assistant/store.ts HeldCall). */
export interface HeldCall {
  approvalId: string; tool: string; title: string; reason: string
  /** TES-935: what the conversation read that makes it wait. */ because?: ReadBefore | null
  args: { name: string; value: string }[]
  destructive: boolean
  /** TES-769: a dry run; the change itself needs another call (another card). */
  dryRun?: true
  /** TES-933: what it would do, in words (the server's description: components/agent/CallPreview). */
  preview?: CallPreview
  /** TES-931: the documents it publishes; while a proposed change to one waits, the card is "Apply and publish". */
  publishes?: string[]
  status: 'pending' | 'ran' | 'failed' | 'cancelled' | 'expired'
  expiresAt: string
  result?: string
  error?: { code: string; message: string; hint?: string }
  decidedAt?: string
}
export interface Change { path: string; label: string; before: unknown; after: unknown }
export interface Proposal {
  id: string; documentId: string; dataset: string; type: string; typeTitle?: string; title: string; created: boolean
  changes: Change[]; summary: string; valid: boolean; errors: number; status: 'pending' | 'applied' | 'discarded' | 'expired'
  /** 0.43 (TES-378): Apply works until then. */
  expiresAt?: string
  /** TES-456: a schema change (documentId "schema:<type>"): the card is `schema`. */
  kind?: 'schema'
  schema?: SchemaCard
  /** TES-456: a schema change sent to Tasks for approval (the task id). */
  sentToTasks?: string
  /** TES-770: the fields applied when the person kept only some (left out: all). */
  appliedPaths?: string[]
  /** TES-931: the older undecided proposals this one replaced, and the newer one that replaced this (status discarded). */
  replaces?: string[]
  replacedBy?: string
  /** TES-945: the assistant applied it itself (Do it), or why it asks although the conversation says Do it. */
  auto?: true
  asks?: { reason: string; text: string }
  /** TES-945: what an applied schema change saved, and when the person undid it. */
  outcome?: SchemaOutcome
  undone?: { at: string; version: number }
}
/** TES-945 (server: src/ai/assistant/mode.ts): ask: every change waits for a click; do: safe changes are made at once. */
export type AssistantMode = 'ask' | 'do'
export interface SchemaOutcome { version: number; terms: { taxonomy: string; title: string; written: number; published: boolean; error?: { code: string; message: string } }[] }
/** TES-456: one change of a schema proposal (the schema diff, in plain words). */
export interface SchemaCardChange { kind: string; path: string; label: string; text: string; breaking: boolean; destructive: boolean; before?: string | null; after?: string | null }
export interface SchemaCardType {
  name: string; title: string; created: boolean; changes: SchemaCardChange[]
  renames: { from: string; to: string; label: string; documents: number | null }[]
  impact: { documents: number; wouldFail: number; sample: string[] } | null
  removedWithData: { path: string; label: string; documents: number }[]
  /** The type as defineType code (a schema managed in code). */
  code?: string
  /** TES-945, a new type: its kind, its fields' titles, and of a taxonomy its first terms. */
  kind?: 'standard' | 'singleton' | 'tree' | 'notion'
  fields?: string[]
  taxonomy?: { hierarchical: boolean }
  terms?: { count: number; sample: { title: string; depth: number }[] }
}
/** TES-456: the schema proposal card (server: src/ai/schema-change.ts). */
export interface SchemaCard {
  owner: 'code' | 'live'; baseVersion: number; types: SchemaCardType[]
  /** TES-945: the change and what happens to stored content, in plain sentences (cards stored before have none). */
  words?: string[]
  alsoAffects: { name: string; title: string; documents: number; wouldFail: number; sample: string[] }[]
  problems: { path: string; message: string; data?: true }[]
  breaking: boolean; destructive: boolean; forceRequired: boolean
  /** Null, with impactHidden, for people who could not apply the change: they see the diff and the check only. */
  documents: number | null; impactHidden: boolean
  warnings: { code: string; message: string }[]
  apply: { can: boolean; reason: string | null; who: string }
  command: string
  /** Renames on a schema in code: the commands that move the values after the deploy. */
  moveValues?: string[]
}
/** 0.43 (TES-378): the turn summarized (or dropped) the oldest turns of a long conversation. */
export interface ContextNote { kind: 'summarized' | 'dropped' | 'cleared'; turns: number; throughSeq?: number; error?: string; /** TES-551 (M3): tool results cleared */ cleared?: number }
export interface Citation { id: string; dataset: string; type: string; title: string; path: string; /** 0.37 (K1): ancestor titles, root first */ breadcrumb?: string[]
  /** TES-770: you cannot open it now (no access, or deleted): no title or id. */
  unavailable?: true }
/** TES-770: a Separe docs page the assistant read (dataset "docs", path its file). */
export const DOCS_DATASET = 'docs'
/** Where a citation opens. Images and files open on their Media page; conversations stored before 2026-11-24 kept a
 *  content path for them, which the desk cannot show. TES-770: a docs page opens in Help. */
export const citationPath = (c: Citation) =>
  c.dataset === DOCS_DATASET ? helpHref(c.path)
    : c.type === 'separe.imageAsset' || c.type === 'separe.fileAsset' ? c.path.replace(/\/content\/separe\.(?:image|file)Asset\//, '/media/') : c.path
export interface Conversation extends Totals {
  /** TES-781: null (scope "instance") for a conversation outside every project. */
  id: string; projectId: string | null; scope?: 'project' | 'instance'; dataset: string; title: string; documentId: string | null; messageCount: number; model: string | null
  createdAt: string; updatedAt: string; user?: { id: string; email: string; name: string }
  /** 0.43 (TES-378): the summary of the oldest turns (text only when one conversation is read). */
  summary?: { throughSeq: number; at: string; text?: string } | null
  /** TES-777: the persona the person picked for it (null: it follows the default). */
  persona?: string | null
  /** TES-770: an earlier turn read untrusted input ("Remember" then saves for you only, or suggests). */
  tainted?: boolean
  /** TES-945: whether the assistant asks before each change. */
  mode?: AssistantMode
  /** TES-1000: the screen it belongs to, and the plan Craft keeps for it. */
  surface?: AssistantSurface
  plan?: CraftPlan | null
}
export interface Message extends Totals {
  id: string; seq: number; role: 'user' | 'assistant'; content: string; steps: Step[]; proposals: Proposal[]; citations: Citation[]
  model: string | null; error: { code: string; message: string; hint?: string } | null; createdAt: string
  context?: ContextNote | null
  /** TES-551: the run of the assistant agent that answered (GET /v1/projects/:pid/ai/runs/:id has its steps). */
  runId?: string | null
  runSummary?: RunSummary | null
  /** TES-777: the persona the person's message was sent with. */
  persona?: string | null
  /** TES-770: the files sent with the person's message. */
  attachments?: Attachment[]
}
/** TES-551 (W-G2): a run in one line (counts only), with the done event and each stored answer. */
export interface RunSummary { status: string; modelCalls: number; toolCalls: number; failed: number; ms: number | null }
export type AssistantEvent =
  | { type: 'conversation'; id: string; title: string; created: boolean; /** TES-777 */ persona?: { id: string; name: string } }
  | { type: 'text'; text: string }
  | ({ type: 'tool'; id: string; name: string; title?: string; args: string; status: Step['status']; summary?: string } & Pick<Step, 'target' | 'read' | 'ms' | 'input' | 'output' | 'memory' | 'doing'>)
  | { type: 'call'; stepId: string; call: HeldCall }
  | { type: 'proposal'; proposal: Proposal }
  | { type: 'context'; context: ContextNote }
  /** TES-1000: Craft wrote or changed its plan (the whole plan each time). */
  | { type: 'plan'; plan: CraftPlan }
  /** TES-815: a better title after the third turn (the header and the history pick it up when the turn ends). */
  | { type: 'title'; id: string; title: string }
  | { type: 'done'; messageId: string; runId?: string; runSummary?: RunSummary | null; usage: Totals; conversation: Totals & { messageCount: number }; citations: Citation[]; model: string | null; steps: number; /** TES-770 */ tainted?: boolean }
  | { type: 'error'; code: string; message: string; hint?: string }

/** The document the editor has open: the panel shows it as a context chip and reloads it after an applied proposal. */
export interface DocContext { id: string; type: string; typeTitle: string; title: string; reload: () => Promise<void> | void; flush: () => Promise<boolean> }

/** Panel state: open (the sheet, or minimized to a floating pill, or docked: a small button in the editor's bottom bar,
 *  else on the top bar's Ask button), wide or not, the conversation shown, and a message to send on open (⌘K "Ask …").
 *  `unread` counts the runs that ended (an answer, an error, a call held for the person, a stopped run) while the chat
 *  was not in view; opening the chat resets it. `running` mirrors the panel's stream for the buttons outside the panel.
 *  The host keeps it per person and project (TES-781: and outside projects) in this browser (all but `running` and
 *  `draft`), so the chat survives navigation and reloads. */
export interface AssistantPanelState {
  open: boolean; minimized: boolean; maximized: boolean; conversationId: string | null; draft?: string
  /** TES-770: "Continue in chat": the run the messages are about (a removable chip; sent with every message until removed or a new chat). */
  run?: AssistantRunRef | null
  /** 2026-12-10: minimized further, into the editor's bottom bar (or the top bar's Ask button). Only with `minimized`. */
  docked: boolean
  unread: number
  running: boolean
}
export const ASSISTANT_CLOSED: AssistantPanelState = { open: false, minimized: false, maximized: false, conversationId: null, docked: false, unread: 0, running: false }
export const assistantStore = create<AssistantPanelState>(ASSISTANT_CLOSED)
export const assistantDocStore = create<DocContext | null>(null)
/**
 * TES-1000: Craft. `open` while its screen is on: the side panel, its pill and its buttons are away then, and what would
 * open the panel (Ask, ⌘J, ⌘K) goes to Craft's composer: `draft` is text for it (`scope`: only for Craft there), `focus` counts the requests to focus it.
 */
export const craftStore = create<{ open: boolean; draft?: { text: string; scope?: string }; focus: number }>({ open: false, focus: 0 })
/** Text for the next message in Craft, on this screen or on the one that opens next. Nothing is sent. */
export const draftInCraft = (text?: string, scope?: string) => craftStore.set((s) => ({ ...s, focus: s.focus + 1, ...(text ? { draft: { text, scope } } : {}) }))
/** 2026-12-10: the editor bottom bars on screen (desk panes can show several). A docked assistant sits in the last one;
 *  the floating pill never covers any of them. */
export const assistantDockStore = create<HTMLElement[]>([])
/** Whether the chat itself is on screen (the sheet), as opposed to closed, minimized or docked. */
export const chatInView = (s: AssistantPanelState) => s.open && !s.minimized
/** TES-770: an AI agent run or an automation run the person asks about, with its label for the chip. */
export interface AssistantRunRef { kind: 'agent' | 'automation'; id: string; label: string }
/** Open the chat; with `run` (TES-770, "Continue in chat") a new conversation about that run starts. */
export const openAssistant = (o: { draft?: string; conversationId?: string | null; run?: AssistantRunRef } = {}) =>
  craftStore.get().open ? draftInCraft(o.draft) : assistantStore.set((s) => ({ ...s, open: true, minimized: false, docked: false, ...(o.draft !== undefined ? { draft: o.draft } : {}), ...(o.conversationId !== undefined ? { conversationId: o.conversationId } : {}),
    ...(o.run ? { run: o.run, conversationId: null } : {}) }))
/** The accessible name of a button that opens the chat: "Ask Ada, 2 unread replies". */
export const assistantLabel = (label: string, unread: number, running = false) =>
  [label, running ? 'answering' : null, unread ? `${unread} unread repl${unread === 1 ? 'y' : 'ies'}` : null].filter(Boolean).join(', ')

/**
 * TES-781: where the assistant works. In a project (its dataset, its tools, proposals), or outside every project (the
 * instance scope: the project list, organization screens, Account, Server admin), where its tools follow the person's
 * role on the server. The same panel, conversations and cards in both.
 */
export type AssistantScope = { kind: 'project'; pid: string; ds: string } | { kind: 'instance' }
export const INSTANCE_SCOPE: AssistantScope = { kind: 'instance' }
/** The scope's id in query keys and the panel's saved state: the project id, or "instance". */
export const scopeId = (s: AssistantScope) => (s.kind === 'project' ? s.pid : 'instance')
const base = (s: AssistantScope) => (s.kind === 'project' ? `/p/${encodeURIComponent(s.pid)}/v1/ai/assistant` : '/v1/ai/assistant')
/** Where a turn goes: the project's dataset, or the instance route. */
const turnPath = (s: AssistantScope) => (s.kind === 'project' ? `${base(s)}/${encodeURIComponent(s.ds)}` : base(s))
export const assistantKeys = {
  status: (id: string, ds: string, surface: AssistantSurface = 'assistant') => ['assistant-status', id, ds, surface] as const,
  list: (id: string) => ['assistant-conversations', id] as const,
  one: (id: string, convId: string) => ['assistant-conversation', id, convId] as const,
}

/** The scope of the assistant here: the open project (and dataset), else the instance. */
export function useAssistantScope(): AssistantScope {
  const p = useOptionalProject()
  const pid = p?.pid, ds = p?.ds
  return useMemo(() => (pid && ds ? { kind: 'project', pid, ds } : INSTANCE_SCOPE), [pid, ds])
}

/**
 * Whether the assistant has a place on screen: it can answer, or it is this person's and only paused (TES-934: its
 * conversations stay readable; TES-781: an instance admin outside projects sets up the first model from it).
 */
export const assistantShown = (st: AssistantStatus | undefined): st is AssistantStatus => !!st && (st.available || !!st.paused)

export function useAssistantStatus(scope: AssistantScope, enabled = true, surface: AssistantSurface = 'assistant') {
  const aiOn = useOptionalProject()?.moduleOn('ai') ?? true // 0.54: no assistant (and no request) while the AI module is off
  const on = scope.kind === 'instance' || aiOn // outside projects the server says whether the module is on
  const ds = scope.kind === 'project' ? scope.ds : ''
  const q = useQuery({ queryKey: assistantKeys.status(scopeId(scope), ds, surface), queryFn: () => api<AssistantStatus>(`${base(scope)}/status`, { query: { ...(scope.kind === 'project' ? { dataset: ds } : {}), ...(surface === 'craft' ? { surface } : {}) } }),
    staleTime: 60_000, retry: false, enabled: enabled && on,
    refetchInterval: (r) => (r.state.data?.paused ? 60_000 : false) }) // a raised budget or a new period brings the composer back
  return on ? q : { ...q, data: undefined } // a status cached before the module went off must not show the assistant
}

export const assistantApi = (scope: AssistantScope, surface: AssistantSurface = 'assistant') => ({
  /** TES-770: q searches the titles and the messages of your conversations here. */
  conversations: (q = '') => api<{ conversations: Conversation[]; total: number }>(`${base(scope)}/conversations`, { query: { pageSize: 100, ...(surface === 'craft' ? { surface } : {}), ...(q.trim() ? { q: q.trim() } : {}) } }),
  conversation: (id: string) => api<{ conversation: Conversation; readOnly: boolean; messages: Message[] }>(`${base(scope)}/conversations/${encodeURIComponent(id)}`),
  rename: (id: string, title: string) => api(`${base(scope)}/conversations/${encodeURIComponent(id)}`, { method: 'PATCH', body: { title } }),
  setMode: (id: string, mode: AssistantMode) => api(`${base(scope)}/conversations/${encodeURIComponent(id)}`, { method: 'PATCH', body: { mode } }),
  /** TES-1000: "Open in Craft": your conversation moves there, with everything in it (one way). */
  moveToCraft: (id: string) => api(`${base(scope)}/conversations/${encodeURIComponent(id)}`, { method: 'PATCH', body: { surface: 'craft' } }),
  /** TES-1000: a recording as text, for the composer. The server does not keep the recording. */
  transcribe: (audio: Blob, signal?: AbortSignal) => transcribeAudio(`${turnPath(scope)}/transcribe`, audio, signal),
  remove: (id: string) => api(`${base(scope)}/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** TES-456: send a schema change you cannot apply to Tasks, for people with schema:write. */
  request: (ds: string, conversationId: string, proposalId: string) =>
    api<{ ok: boolean; status: Proposal['status']; taskId: string }>(`${base(scope)}/${encodeURIComponent(ds)}/proposals/${encodeURIComponent(proposalId)}/request`, { body: { conversationId } }),
  /** 2026-11-24: run (once, with your access) or cancel a held call of your conversation. TES-931: `apply`: proposals applied first. */
  decideCall: (conversationId: string, callId: string, decision: 'run' | 'cancel', apply?: string[]) =>
    api<{ ok: boolean; status: 'ran' | 'failed' | 'cancelled'; call: HeldCall; applied?: string[]; error?: { code: string; message: string; hint?: string }; /** shown once, never stored */ secrets?: { path: string; value: string }[] }>(`${turnPath(scope)}/calls/${encodeURIComponent(callId)}/${decision}`, { body: { conversationId, ...(apply?.length ? { apply } : {}) } }),
  /** TES-770: `paths` applies only the fields the person kept. */
  decide: (ds: string, conversationId: string, proposalId: string, decision: 'apply' | 'discard', o: { force?: boolean; paths?: string[] } = {}) =>
    api<{ ok: boolean; status: Proposal['status']; documentId?: string; type?: string; kind?: 'schema'; types?: string[]; schemaVersion?: number; appliedPaths?: string[]; outcome?: SchemaOutcome }>(`${base(scope)}/${encodeURIComponent(ds)}/proposals/${encodeURIComponent(proposalId)}/${decision}`, { body: { conversationId, ...(o.force ? { force: true } : {}), ...(o.paths ? { paths: o.paths } : {}) } }),
  /** TES-945: undo an applied schema change; 409 schema_undo_loses_content (details.losses) without `confirm` when content uses it. */
  undo: (ds: string, conversationId: string, proposalId: string, confirm: boolean) =>
    api<{ ok: boolean; status: 'undone'; schemaVersion: number }>(`${base(scope)}/${encodeURIComponent(ds)}/proposals/${encodeURIComponent(proposalId)}/undo`, { body: { conversationId, ...(confirm ? { confirm: true } : {}) } }),
  /** TES-770: save what to remember (your click), dismiss a card, or undo a save of this conversation. */
  remember: (b: { conversationId: string; target: MemoryTarget | 'dismiss'; title?: string; body?: string; messageId?: string; stepId?: string }) =>
    api<{ saved?: { target: MemoryTarget; instructionId: string; status: 'active' | 'pending'; level: string; title: string; at: string }; card: MemoryCard | null }>(`${turnPath(scope)}/memory`, { body: b }),
  forget: (instructionId: string, b: { conversationId: string; messageId?: string; stepId?: string }) =>
    api<{ deleted: boolean; card: MemoryCard | null }>(`${turnPath(scope)}/memory/${encodeURIComponent(instructionId)}/undo`, { body: b }),
  /** TES-770: an attachment for the next message (the raw file; the server checks its kind from the bytes). */
  upload: (file: File, signal?: AbortSignal) => uploadAttachment(`${turnPath(scope)}/attachments`, file, signal),
  removeAttachment: (id: string) => api(`${turnPath(scope)}/attachments/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  attachmentUrl: (id: string) => `${turnPath(scope)}/attachments/${encodeURIComponent(id)}`,
})

/** A file or a form to the assistant; `source` names the action in the request's headers. */
async function postBody<T>(url: string, source: string, body: BodyInit, headers: Record<string, string>, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { method: 'POST', credentials: 'same-origin', signal, body, headers: { ...studioHeaders(url, source), ...headers, ...(getCsrf() ? { 'x-csrf-token': getCsrf() } : {}) } })
  let data: any = null
  try { data = await res.json() } catch { /* not JSON */ }
  if (!res.ok) throw new ApiError(res.status, data?.error ?? { message: res.statusText })
  return data as T
}
const uploadAttachment = async (path: string, file: File, signal?: AbortSignal) =>
  (await postBody<{ attachment: Attachment }>(`${path}?filename=${encodeURIComponent(file.name || 'pasted')}`, 'studio.assistant.attach', file, { 'content-type': 'application/octet-stream' }, signal)).attachment
/** What a recording is called: the server reads its kind from the bytes, some models from the name. */
const audioName = (type: string) => `voice.${/mp4|m4a/.test(type) ? 'm4a' : /ogg/.test(type) ? 'ogg' : /wav/.test(type) ? 'wav' : 'webm'}`
function transcribeAudio(path: string, audio: Blob, signal?: AbortSignal) {
  const form = new FormData()
  form.append('file', audio, audioName(audio.type))
  return postBody<{ text: string; language: string | null; seconds: number | null }>(path, 'studio.assistant.transcribe', form, {}, signal)
}

/** Sends one message and calls `onEvent` for each streamed event. Resolves when the stream ends. */
export async function streamTurn(scope: AssistantScope, body: { message: string; conversationId?: string | null; documentId?: string | null; /** TES-776: where the person is; TES-770: only the context chips that are left */ location?: SentLocation; /** 2026-11-24: continue after this decided call; TES-945: or this applied schema change */ continueAfter?: string; /** TES-945 */ mode?: AssistantMode; /** TES-777: answer as this persona from this message on */ persona?: string; /** TES-770: uploaded attachment ids */ attachments?: string[]; /** TES-770: the run this message is about */ run?: { kind: 'agent' | 'automation'; id: string }; /** TES-1000 */ surface?: 'craft' }, onEvent: (e: AssistantEvent) => void, signal?: AbortSignal): Promise<void> {
  const path = turnPath(scope)
  let res: Response
  try {
    res = await fetch(path, { method: 'POST', credentials: 'same-origin', signal,
      headers: { ...studioHeaders(path, 'studio.assistant.message'), 'content-type': 'application/json', accept: 'text/event-stream', ...(getCsrf() ? { 'x-csrf-token': getCsrf() } : {}) },
      body: JSON.stringify(body) })
  } catch (e) {
    if ((e as Error).name === 'AbortError') return
    throw new ApiError(0, { code: 'network', message: 'Cannot reach the Separe server', hint: (e as Error).message })
  }
  if (!res.ok || !res.headers.get('content-type')?.includes('text/event-stream')) {
    let data: any = null
    try { data = await res.json() } catch { /* not JSON */ }
    throw new ApiError(res.status, data?.error ?? { message: res.statusText })
  }
  try {
    for await (const f of sseFrames(res.body!)) {
      if (!f.event) continue
      try { onEvent({ type: f.event, ...JSON.parse(f.data) } as AssistantEvent) } catch { /* a malformed frame is skipped */ }
    }
  } catch (e) {
    if ((e as Error).name !== 'AbortError') throw e
  }
}

/** "1.2k tokens · $0.0012" */
/**
 * TES-825: a call's one-line outcome for people: the server's internal ids (a run, an approval: "run_" and 20 letters
 * and digits) are left out, so "Done: run_…" reads "Done". Document ids stay (they name what changed).
 */
export function plainResult(text: string): string {
  return text.replace(/\s*\(?\b[a-z]{2,8}_[0-9a-hjkmnp-tv-z]{20}\b\)?/g, '').replace(/:\s*$/, '').replace(/\s{2,}/g, ' ').trim()
}

export function totalsLabel(t: Pick<Totals, 'inputTokens' | 'outputTokens' | 'costUsd'>): string {
  const n = t.inputTokens + t.outputTokens
  const tokens = n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n)
  const cost = t.costUsd > 0 ? ` · $${t.costUsd < 0.01 ? t.costUsd.toFixed(4) : t.costUsd.toFixed(2)}` : ''
  return `${tokens} tokens${cost}`
}
