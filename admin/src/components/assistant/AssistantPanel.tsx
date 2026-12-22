// 0.37 (A1, TES-373): the AI assistant side panel. A chat that streams the answer, shows each tool step (collapsible),
// proposals as diffs with Apply to draft / Discard, citations as links, the open document as a removable context chip,
// and the person's conversations (new, rename, delete) with their token and cost totals. A non-modal sheet on the right
// (full width at 375 px); Esc closes it. The assistant acts with the person's own access and never publishes.
// TES-551 (W-G2): each answer is a run of the assistant agent: its steps (model calls and tool calls, with status, time
// and result size) load from GET /v1/projects/:pid/ai/runs/:id when the steps are opened (collapsed by default).
// Proposals live in the one proposal store: a second Apply (409 proposal_decided, another tab) shows the outcome the
// store has, an expired one (410 proposal_expired) says so. Images in answers are never loaded (AssistantMarkdown).
// 2026-11-24 (assistant tools): the assistant reaches the person's other tools too (load_tools); a call that changes
// something waits as a card (CallCard) until the person clicks Run (it runs once, with their access) or Cancel.
// TES-551 (M5): each finished answer (one with its server message id) has thumbs up / down (AnswerFeedback).
// TES-777: "Answer as" picks the persona of the conversation (PersonaPicker): it applies from the next message, the
// transcript marks the switch, the header names it and the empty chat shows its starters.
// TES-770: tool steps are compact cards (StepCards, shared with the audit transcript); the empty chat suggests questions
// for the screen and the person's role (assistant-suggestions.ts); the conversation list searches; "Remember this?"
// cards save only on the person's click, with the options their role allows (RememberCard); citations are numbered;
// files attach by the paperclip, paste or drop (Attachments).
import { fullDate, shortDate } from '@/lib/time'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type Ref } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { instructionKeys } from '@/lib/instructions'
import { aiAgentKeys, aiRunsApi } from '@/lib/ai-agents' // TES-772: the run timeline reads the run
import { RunTimeline } from '@/components/ai/runs/RunTimeline' // TES-772
import { Link, useLocation } from 'react-router'
import { AlertCircle, ArrowDown, ArrowUp, BookOpen, ListChecks, RotateCcw, Bookmark, Bot, Check, ChevronRight, FileText, History, Loader2, MapPin, Maximize2, MessageSquarePlus, Minimize2, Minus, MoreHorizontal, Pencil, ScrollText, Sparkles, Square, Trash2, Upload, WandSparkles, Workflow, X } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { describeError, ApiError } from '@/lib/api'
import { assistantApi, assistantDockStore, assistantDocStore, citationPath, DOCS_DATASET, assistantKeys, assistantStore, plainResult, scopeId, streamTurn, totalsLabel, type AssistantMode, type AssistantScope, type RunSummary, type AssistantStatus, type Attachment, type Citation, type ContextNote, type Conversation, type HeldCall, type MemoryCard, type MemoryTarget, type Message, type Proposal, type Step, type Totals } from '@/lib/assistant'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { confirmDialog } from '@/components/app/confirm'
import { CopyButton, EmptyState, Kbd, NoMatches } from '@/components/app/common'
import { Notice } from '@/components/app/Notice'
import { SearchField } from '@/components/app/SearchField'
import { cn } from '@/lib/utils'
import { assistantLocationStore, currentLocation } from '@/lib/assistant-location'
import { contextChips, contextPayload, type ContextKind } from '@/lib/assistant-context'
import { AssistantMarkdown } from './AssistantMarkdown'
import { ProposalCard } from './ProposalCard'
import { SchemaProposalCard } from './SchemaProposalCard'
import { CallCard } from './CallCard'
import { AssistantPill, assistantSide, useRunEnds } from './AssistantPill'
import { qk } from '@/lib/queries'
import { toastError } from '@/lib/toast'
import { AnswerFeedback, useMyFeedback, type FeedbackValue } from '@/components/ai/AnswerFeedback'
import { PersonaPicker } from './PersonaPicker'
import { ModePicker } from './ModePicker' // TES-945
import { StepCards, duration, stepLabel } from '@/components/ai/StepCards'
import { RememberCard } from './RememberCard'
import { AttachButton, AttachmentChips, MessageAttachments, attachRules, useAttachments } from './Attachments'
import { CiteNumber, keepChat } from './AssistantMarkdown'
import { suggestionsFor } from '@/lib/assistant-suggestions'
import { useOptionalProject } from '@/lib/project'
import { preferencesKey } from '@/lib/ai-memory'
import { fmtTokens, fmtUsd } from '@/lib/ai-governance'
import { SaveAsActionDialog } from './SaveAsAction'
import { ActionError, ErrorState } from '@/components/app/StateScreen' // TES-808, TES-809
import { isAbort, pauseWords, STOPPED_CODES, turnErrorNext, type AssistantPause, type TurnError, type TurnErrorWho } from '@/lib/assistant-errors'

interface Turn {
  key: string; role: 'user' | 'assistant'; content: string; steps: Step[]; proposals: Proposal[]; citations: Citation[]
  error?: TurnError | null; usage?: Totals; streaming?: boolean;
  /** TES-934: the last thing the stream brought was text: the answer is being written (no live line then). */
  writing?: boolean; context?: ContextNote | null
  /** TES-770: the person stopped the reply (Stop): what came so far stays, without an error. */
  stopped?: boolean
  /** TES-770: a failed turn the person sent again (its Send again is gone). */
  retried?: boolean
  /** TES-551: the run that answered (its durable steps), and its one-line summary. */
  runId?: string | null
  runSummary?: RunSummary | null
  /** TES-551 (M5): the stored answer (what a rating is for). */
  messageId?: string | null
  /** TES-777: the persona the person's message was sent with. */
  persona?: string | null
  /** TES-770: the files sent with the person's message; the model of the answer; a "Remember" the person started. */
  attachments?: Attachment[]
  model?: string | null
  remember?: MemoryCard | null
}
/** 2026-11-24: a message Separe sent for the person (the continuation after Run or Cancel): not shown as theirs. */
const fromSepare = (m: Pick<Message, 'role' | 'content'>) => m.role === 'user' && m.content.startsWith('[Separe] ')
const fromMessage = (m: Message): Turn => ({ key: m.id, role: m.role, content: m.content, steps: m.steps, proposals: m.proposals, citations: m.citations,
  ...(m.error && STOPPED_CODES.has(m.error.code) ? { error: null, stopped: true } : { error: m.error }), usage: m.role === 'assistant' ? m : undefined, context: m.context, runId: m.runId ?? null, runSummary: m.runSummary ?? null, messageId: m.role === 'assistant' ? m.id : null, persona: m.persona ?? null, attachments: m.attachments, model: m.model })

export default function AssistantPanel({ status, scope }: { status: AssistantStatus; scope: AssistantScope }) {
  // TES-781: a project's assistant, or the one outside projects (the instance scope: no dataset, documents, proposals,
  // ratings or run pages; its tools follow the person's role on the server).
  const instance = scope.kind === 'instance'
  const pid = scope.kind === 'project' ? scope.pid : ''
  const ds = scope.kind === 'project' ? scope.ds : ''
  const sid = scopeId(scope)
  const { me } = useAuth()
  const qc = useQueryClient()
  const state = assistantStore.use()
  const doc = assistantDocStore.use()
  // TES-776: where the person is (the route, and what the screens on it declare), sent with every message.
  const route = useLocation()
  const declared = assistantLocationStore.use()
  const here = useMemo(() => currentLocation({ pathname: route.pathname, search: route.search, dataset: ds, declared }), [route.pathname, route.search, ds, declared])
  const aapi = useMemo(() => assistantApi(scope), [scope])
  const [view, setView] = useState<'chat' | 'list'>('chat')
  const [turns, setTurns] = useState<Turn[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [totals, setTotals] = useState<Totals | null>(null)
  // TES-770: the context chips (the open document, the selection, the screen); a removed one is not sent.
  const [removed, setRemoved] = useState<ReadonlySet<ContextKind>>(new Set())
  const ctxDoc = doc && !instance ? { id: doc.id, typeTitle: doc.typeTitle, title: doc.title } : null
  const chips = contextChips(here, ctxDoc).filter((c) => !removed.has(c.kind))
  const removeChip = (k: ContextKind) => { setRemoved((r) => new Set([...r, k])); setTimeout(() => textarea.current?.focus(), 0) }
  const [secrets, setSecrets] = useState<Record<string, { path: string; value: string }[]>>({})
  const continueAfter = useRef<string | null>(null)
  const [busy, setBusy] = useState<{ id: string; kind: 'apply' | 'discard' | 'request' | 'undo' | 'run' | 'cancel' } | null>(null)
  const abort = useRef<AbortController | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const convId = state.conversationId
  const name = status.name
  const ratings = useMyFeedback(pid, instance ? null : convId) // ratings belong to a project's AI (Settings › AI)
  // TES-777: the persona. `picked`: chosen here and not sent yet; `live`: what the last answer of this conversation used.
  const personas = useMemo(() => status.personas ?? [], [status.personas])
  const [picked, setPicked] = useState<string | null>(null)
  const [live, setLive] = useState<string | null>(null)
  // TES-945: Ask or Do it. Kept on the conversation; a new one starts with Ask, and its first message carries the choice.
  const [modePick, setModePick] = useState<AssistantMode | null>(null)
  // TES-770: the chat read outside content (a file, a submission): "Remember" then saves for you, or suggests.
  const [tainted, setTainted] = useState(false)
  const files = useAttachments(aapi, status.attachments)
  // TES-934: no answers now (the AI budget, no model): the chat stays to read, a note takes the composer's place. A
  // reply that is still coming keeps its Stop button.
  const paused = !streaming && !status.available ? status.paused ?? null : null
  const pausedNote = useRef<HTMLDivElement>(null)
  const rules = attachRules(status.attachments)
  const [dragging, setDragging] = useState(false)
  const project = useOptionalProject()
  const [memBusy, setMemBusy] = useState<string | null>(null)
  // TES-770: "Continue in chat": the run these messages are about (removable); "Save as action": its dialog.
  const aboutRun = state.run ?? null
  const [saveAsAction, setSaveAsAction] = useState(false)
  const canSaveAction = !instance && !!project?.can('content:write')
  // TES-770: who reads a failed turn (the next step links only to settings they may open).
  const errorWho: TurnErrorWho = { pid: pid || null, ds: ds || null, projectAdmin: !!project?.can('admin'), instanceAdmin: !!me?.user.isInstanceAdmin }

  // The stored conversation (when one is picked and nothing is streaming into it).
  const conv = useQuery({ queryKey: assistantKeys.one(sid, convId ?? ''), queryFn: () => aapi.conversation(convId!), enabled: !!convId && !streaming, staleTime: 30_000, retry: false })
  // A new conversation starts with the person's last choice; one without its own persona follows the default.
  const personaId = picked ?? live ?? (convId ? conv.data?.conversation.persona ?? status.defaultPersona : status.persona) ?? 'separe'
  const persona = personas.find((p) => p.id === personaId) ?? personas[0] ?? null
  const personaName = (id: string | null | undefined) => personas.find((p) => p.id === id)?.name ?? id ?? ''
  const mode: AssistantMode = status.canDoIt ? modePick ?? (convId ? conv.data?.conversation.mode : null) ?? 'ask' : 'ask'
  const setMode = async (m: AssistantMode) => {
    setModePick(m)
    if (!convId) return
    try { await aapi.setMode(convId, m); qc.invalidateQueries({ queryKey: assistantKeys.one(sid, convId) }) } catch (e) { setModePick(m === 'do' ? 'ask' : 'do'); toastError(e) }
  }
  const loadedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!convId) { if (!streaming) { setTurns([]); setTotals(null); setTainted(false); loadedFor.current = null } return }
    if (conv.data && loadedFor.current !== convId && !streaming) {
      loadedFor.current = convId
      setTurns(conv.data.messages.filter((m) => !fromSepare(m)).map(fromMessage))
      setTotals(conv.data.conversation)
      setTainted(!!conv.data.conversation.tainted)
    }
  }, [convId, conv.data, streaming])
  useEffect(() => { setRemoved(new Set()) }, [doc?.id, route.pathname])
  useEffect(() => {
    if (state.open && state.draft !== undefined) { setInput(state.draft); assistantStore.set((s) => ({ ...s, draft: undefined })) }
  }, [state.open, state.draft])
  // The latest message is in view on every new turn and whenever the chat is shown again (opened, restored from
  // minimized, back from the conversation list): the sheet mounts its content anew, so the scroll position starts at the top.
  // TES-770: a person who scrolled up to read stays where they are while the answer streams; "Latest" brings them down.
  const chatVisible = state.open && !state.minimized && view === 'chat'
  const follow = useRef(true)
  const lastTop = useRef(0)
  const [behind, setBehind] = useState(false)
  const toBottom = (smooth = false) => { const el = scroller.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' }); follow.current = true; setBehind(false) }
  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    // TES-945: only scrolling up stops following: a card that grew since the last scroll must not.
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48 || (follow.current && el.scrollTop >= lastTop.current)
    lastTop.current = el.scrollTop
    if (follow.current) setBehind(false)
  }
  useEffect(() => { if (chatVisible) follow.current = true }, [chatVisible])
  useEffect(() => {
    if (!chatVisible) return
    const frame = requestAnimationFrame(() => { if (follow.current) toBottom(); else setBehind(true) })
    return () => cancelAnimationFrame(frame)
  }, [turns, chatVisible])
  useEffect(() => () => abort.current?.abort(), [])
  // The focus goes to the note when the composer it was in goes away (else the keyboard would fall out of the chat).
  useEffect(() => { if (paused && chatVisible && document.activeElement === document.body) pausedNote.current?.focus() }, [!paused, chatVisible]) // eslint-disable-line react-hooks/exhaustive-deps
  useRunEnds(streaming) // 2026-12-10: the spinner and the unread badge outside the panel

  // Minimize keeps the chat (and a reply that is still streaming) in a floating pill, which can be docked further
  // (AssistantPill); Close hides it too. Both keep the conversation: the next open shows it again, + starts a new one.
  const close = () => assistantStore.set((s) => ({ ...s, open: false, minimized: false, docked: false }))
  const minimize = () => assistantStore.set((s) => ({ ...s, minimized: true }))
  const restore = () => assistantStore.set((s) => ({ ...s, minimized: false, docked: false }))
  const toggleMax = () => assistantStore.set((s) => ({ ...s, maximized: !s.maximized }))
  // 2026-12-11: from `sm` the chat is a window in the bottom corner of the side the minimized pill sits on, above the
  // editor's bottom bar (Publish stays in reach); Expand makes it the tall side panel under the top bar. Phones: full screen.
  const side = useMemo(() => (state.open ? assistantSide() : 'right'), [state.open, state.minimized])
  const bars = assistantDockStore.use()
  const [lift, setLift] = useState(0)
  useLayoutEffect(() => {
    if (!state.open || state.minimized) return
    const measure = () => setLift(Math.max(0, ...bars.filter((b) => b.isConnected && b.offsetParent !== null).map((b) => Math.round(window.innerHeight - b.getBoundingClientRect().top))))
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [bars, state.open, state.minimized])
  // A remembered conversation that no longer exists (deleted, or retention removed it) starts a new chat.
  useEffect(() => {
    if (conv.error instanceof ApiError && conv.error.status === 404) { loadedFor.current = null; assistantStore.set((s) => ({ ...s, conversationId: null })) }
  }, [conv.error])
  const newChat = () => { abort.current?.abort(); loadedFor.current = null; assistantStore.set((s) => ({ ...s, conversationId: null, run: null })); setTurns([]); setTotals(null); setTainted(false); setPicked(null); setLive(null); setModePick(null); setView('chat'); setTimeout(() => textarea.current?.focus(), 0) }
  const pick = (id: string) => { loadedFor.current = null; assistantStore.set((s) => ({ ...s, conversationId: id })); setPicked(null); setLive(null); setModePick(null); setView('chat'); setTimeout(() => textarea.current?.focus(), 0) }
  /** TES-770: Send again after a failed turn: the question before it, once. */
  const retry = (t: Turn) => {
    const i = turns.findIndex((x) => x.key === t.key)
    const asked = turns.slice(0, i).reverse().find((x) => x.role === 'user')
    if (!asked?.content) return
    patchTurn(t.key, (x) => ({ ...x, retried: true }))
    void send(asked.content)
  }

  const patchAssistant = (fn: (t: Turn) => Turn) => setTurns((ts) => ts.map((t, i) => (i === ts.length - 1 && t.role === 'assistant' ? fn(t) : t)))

  /** Send a message; or (2026-11-24) continue after a decided call, without a message of the person. */
  const send = async (text: string, o: { continueAfter?: string } = {}) => {
    const message = text.trim()
    if (!status.available || (!message && !o.continueAfter) || streaming || (!o.continueAfter && files.uploading)) return
    const sentFiles = o.continueAfter ? [] : files.ready
    if (!o.continueAfter) { setInput(''); files.clear() }
    follow.current = true
    setStreaming(true)
    const ac = new AbortController()
    abort.current = ac
    setTurns((ts) => [...ts, ...(o.continueAfter ? [] : [{ key: `u${Date.now()}`, role: 'user' as const, content: message, steps: [], proposals: [], citations: [], persona: personaId, attachments: sentFiles }]),
      { key: `a${Date.now()}`, role: 'assistant', content: '', steps: [], proposals: [], citations: [], streaming: true }])
    let current = convId
    let wrote = false // TES-945: Do it changed something the Studio shows
    try {
      if (mode === 'do' && doc) await doc.flush() // the assistant then works on what the person typed
      await streamTurn(scope, { message, conversationId: convId, ...contextPayload(here, ctxDoc, removed), ...(o.continueAfter ? { continueAfter: o.continueAfter } : {}), ...(picked ? { persona: picked } : {}), ...(!convId && mode === 'do' ? { mode } : {}), ...(sentFiles.length ? { attachments: sentFiles.map((a) => a.id) } : {}), ...(aboutRun && !instance ? { run: { kind: aboutRun.kind, id: aboutRun.id } } : {}) }, (e) => {
        if (e.type === 'conversation') {
          current = e.id; loadedFor.current = e.id
          if (e.created) assistantStore.set((s) => ({ ...s, conversationId: e.id }))
          if (e.persona) { setLive(e.persona.id); setPicked(null) } // the persona this answer uses
        }
        else if (e.type === 'text') patchAssistant((t) => ({ ...t, content: t.content + e.text, writing: true }))
        else if (e.type === 'tool') { if (mode === 'do' && e.status === 'ok' && !e.read) wrote = true; patchAssistant((t) => {
          const exists = t.steps.some((s) => s.id === e.id)
          const step: Step = { id: e.id, tool: e.name, title: e.title, args: e.args, status: e.status, summary: e.summary, target: e.target, read: e.read, ms: e.ms, input: e.input, output: e.output, doing: e.doing, ...(e.memory ? { memory: e.memory } : {}) }
          return { ...t, writing: false, steps: exists ? t.steps.map((s) => (s.id === e.id ? { ...s, ...step } : s)) : [...t.steps, step] }
        }) }
        else if (e.type === 'call') patchAssistant((t) => ({ ...t, steps: t.steps.map((s) => (s.id === e.stepId ? { ...s, held: e.call } : s)) }))
        else if (e.type === 'proposal') {
          if (e.proposal.auto) wrote = true
          const { id, replaces } = e.proposal // TES-931: the older undecided cards of the same document close
          if (replaces?.length) setTurns((ts) => ts.map((t) => ({ ...t, proposals: t.proposals.map((x) => (replaces.includes(x.id) ? { ...x, status: 'discarded' as const, replacedBy: id } : x)) })))
          patchAssistant((t) => ({ ...t, proposals: [...t.proposals, e.proposal] }))
        }
        else if (e.type === 'context') patchAssistant((t) => ({ ...t, context: e.context }))
        else if (e.type === 'error') patchAssistant((t) => (STOPPED_CODES.has(e.code) ? { ...t, stopped: true } : { ...t, error: { code: e.code, message: e.message, hint: e.hint } }))
        else if (e.type === 'done') {
          patchAssistant((t) => ({ ...t, citations: e.citations, usage: e.usage, streaming: false, runId: e.runId ?? t.runId ?? null, runSummary: e.runSummary ?? null, messageId: e.messageId ?? null, model: e.model }))
          setTotals(e.conversation)
          if (e.tainted !== undefined) setTainted(e.tainted)
        }
      }, ac.signal)
    } catch (err) {
      if (isAbort(err) || ac.signal.aborted) patchAssistant((t) => ({ ...t, stopped: true }))
      else {
        const d = describeError(err)
        patchAssistant((t) => ({ ...t, error: { code: err instanceof ApiError ? err.code : 'network_error', message: d.title, hint: d.description } }))
      }
    } finally {
      // streamTurn ends quietly on Stop (no AbortError): the reply is marked Stopped here.
      patchAssistant((t) => ({ ...t, streaming: false, ...(ac.signal.aborted && !t.error ? { stopped: true } : {}) }))
      setStreaming(false)
      abort.current = null
      if (wrote) void refreshAll()
      qc.invalidateQueries({ queryKey: assistantKeys.list(sid) })
      qc.invalidateQueries({ queryKey: ['assistant-status', sid] }) // TES-777: the person's last persona is their next default
      if (current) qc.invalidateQueries({ queryKey: assistantKeys.one(sid, current) })
      setTimeout(() => textarea.current?.focus(), 0)
    }
  }

  /** The assistant changed something: every screen that shows it reloads (all but the chat itself), and the open document. */
  const refreshAll = async () => {
    await qc.invalidateQueries({ predicate: (q) => !String(q.queryKey[0] ?? '').startsWith('assistant-') })
    await assistantDocStore.get()?.reload()
  }
  // TES-945: a change applied while an answer still came: the assistant goes on when that answer ends.
  useEffect(() => {
    if (streaming || !continueAfter.current || busy) return
    const next = continueAfter.current
    continueAfter.current = null
    void send('', { continueAfter: next })
  }, [streaming, busy]) // eslint-disable-line react-hooks/exhaustive-deps
  const patchProposal = (id: string, patch: Partial<Proposal>) => setTurns((ts) => ts.map((t) => ({ ...t, proposals: t.proposals.map((x) => (x.id === id ? { ...x, ...patch } : x)) })))
  const setProposal = (id: string, status: Proposal['status'], appliedPaths?: string[]) => setTurns((ts) => ts.map((t) => ({ ...t, proposals: t.proposals.map((x) => (x.id === id ? { ...x, status, ...(appliedPaths ? { appliedPaths } : {}) } : x)) })))
  /** TES-456: a schema change you cannot apply goes to Tasks for people with schema:write. */
  const request = async (pr: Proposal) => {
    if (!convId) return
    setBusy({ id: pr.id, kind: 'request' })
    try {
      const r = await aapi.request(pr.dataset, convId, pr.id)
      setTurns((ts) => ts.map((t) => ({ ...t, proposals: t.proposals.map((x) => (x.id === pr.id ? { ...x, status: r.status, sentToTasks: r.taskId } : x)) })))
      toast.success('Sent for approval', { description: 'It waits in the Inbox › All tasks; people who may change the schema apply it there.' })
    } catch (err) {
      const d = describeError(err)
      toast.error(d.title, { description: d.description })
    } finally { setBusy(null) }
  }
  const decide = async (pr: Proposal, kind: 'apply' | 'discard', o: { force?: boolean; paths?: string[] } = {}) => {
    if (!convId) return
    setBusy({ id: pr.id, kind })
    try {
      const sameDoc = doc && doc.id === pr.documentId
      if (kind === 'apply' && sameDoc && !(await doc.flush())) throw new Error('Save your changes first (the draft could not be saved).')
      const r = await aapi.decide(pr.dataset, convId, pr.id, kind, o)
      setProposal(pr.id, r.status, r.appliedPaths)
      if (kind === 'apply' && pr.kind === 'schema') {
        // TES-456: the schema changed: every screen that reads it (the editor, the schema screen, the type builder) reloads.
        toast.success('Schema updated', { description: `${pr.title}${r.schemaVersion ? ` · schema version ${r.schemaVersion}` : ''}` })
        await qc.invalidateQueries({ queryKey: qk.schema(pid) })
        for (const k of ['docs', 'issues', 'overview', 'schema-code', 'integrity']) qc.invalidateQueries({ queryKey: [k, pid] })
        // TES-945: the card says what was made, and the assistant finishes the task (once).
        if (r.outcome) { patchProposal(pr.id, { outcome: r.outcome }); continueAfter.current = pr.id }
      } else if (kind === 'apply') {
        const n = r.appliedPaths?.length ?? pr.changes.length
        toast.success('Applied to the draft', { description: `${pr.title}: ${n === pr.changes.length ? '' : `${n} of `}${pr.changes.length} field${pr.changes.length === 1 ? '' : 's'}` })
        if (sameDoc) await doc.reload()
        qc.invalidateQueries({ queryKey: ['docs', pid, ds] })
      }
    } catch (err) {
      const code = err instanceof ApiError ? err.code : ''
      if (code === 'proposal_expired') {
        setProposal(pr.id, 'expired')
        toast.error('This proposal expired', { description: 'Proposals can be applied for 30 minutes. Ask the assistant to propose the change again.' })
      } else if (code === 'schema_proposal_stale') {
        toast.error('The schema changed since this proposal', { description: 'Nothing was applied. Ask the assistant again for the change on the schema as it is now.' })
      } else if (code === 'proposal_replaced') {
        const by = err instanceof ApiError ? (err.details as { replacedBy?: string } | undefined)?.replacedBy : undefined
        setTurns((ts) => ts.map((t) => ({ ...t, proposals: t.proposals.map((x) => (x.id === pr.id ? { ...x, status: 'discarded' as const, replacedBy: by ?? 'newer' } : x)) })))
        toast.info('A newer proposal replaced this one', { description: 'Nothing was applied. Decide the newer card.' })
      } else if (code === 'proposal_decided') {
        // Decided elsewhere (another tab): the store knows how; show that outcome instead of the stale buttons.
        const fresh = await aapi.conversation(convId).catch(() => null)
        const status = fresh?.messages.flatMap((m) => m.proposals).find((x) => x.id === pr.id)?.status
        const outcome: Proposal['status'] = status && status !== 'pending' ? status : /discarded/.test((err as Error).message) ? 'discarded' : /expired/.test((err as Error).message) ? 'expired' : 'applied'
        setProposal(pr.id, outcome)
        if (outcome === 'applied' && doc && doc.id === pr.documentId) await doc.reload()
        if (outcome === 'expired') toast.error('This proposal expired', { description: 'Proposals can be applied for 30 minutes. Ask the assistant to propose the change again.' })
        else toast.info(outcome === 'applied' ? 'Already applied to the draft' : 'Already discarded', { description: 'This proposal was decided in another tab or window.' })
      } else {
        const d = describeError(err)
        toast.error(d.title, { description: d.description })
      }
    } finally { setBusy(null) }
  }

  /** TES-945: undo an applied schema change; when content uses it since, the server says what that would lose and the person confirms. */
  const undo = async (pr: Proposal, confirm = false): Promise<void> => {
    if (!convId) return
    setBusy({ id: pr.id, kind: 'undo' })
    try {
      const r = await aapi.undo(pr.dataset, convId, pr.id, confirm)
      patchProposal(pr.id, { undone: { at: new Date().toISOString(), version: r.schemaVersion } })
      toast.success('Change undone', { description: `${pr.title}: the types are as they were before it.` })
      await refreshAll()
    } catch (err) {
      const losses = err instanceof ApiError && err.code === 'schema_undo_loses_content' ? (err.details as { losses?: string[] } | undefined)?.losses ?? [] : null
      if (!losses) { toastError(err); return }
      setBusy(null)
      if (await confirmDialog({ title: 'Undo although content uses it?', destructive: true, confirmLabel: 'Undo anyway', confirmTestId: 'proposal-undo-confirm', testId: 'proposal-undo-dialog',
        description: <><ul className="list-disc space-y-1 pl-4 text-left">{losses.map((l) => <li key={l}>{l}.</li>)}</ul><p className="mt-2 text-left">Nothing is deleted from the database: the content comes back when the type or field does.</p></> })) await undo(pr, true)
    } finally { setBusy(null) }
  }

  const setCall = (id: string, patch: Partial<HeldCall>) => setTurns((ts) => ts.map((t) => ({ ...t, steps: t.steps.map((s) => (s.held?.approvalId === id ? { ...s, held: { ...s.held, ...patch } } : s)) })))
  /** 2026-11-24: Run (once, with your access) or Cancel a call the assistant holds for you. */
  /** TES-931: the changes that wait for the documents a call publishes: its button applies them first (the server refuses the publish alone). */
  const appliesFirst = (c: HeldCall) => (c.publishes?.length ? turns.flatMap((t) => t.proposals).filter((x) => x.status === 'pending' && x.kind !== 'schema' && c.publishes!.includes(x.documentId)) : [])
  const decideCall = async (c: HeldCall, kind: 'run' | 'cancel') => {
    if (!convId) return
    setBusy({ id: c.approvalId, kind })
    try {
      const first = kind === 'run' ? appliesFirst(c) : []
      if (doc && c.publishes?.includes(doc.id) && kind === 'run' && !(await doc.flush())) throw new Error('Save your changes first (the draft could not be saved).')
      const r = await aapi.decideCall(convId, c.approvalId, kind, first.map((x) => x.id))
      for (const id of r.applied ?? []) setProposal(id, 'applied')
      setCall(c.approvalId, r.call)
      // Secrets the call returned (a new token, a hook key) are shown on the card once; they are not stored.
      if (r.secrets?.length) setSecrets((m) => ({ ...m, [c.approvalId]: r.secrets! }))
      if (r.status === 'ran') {
        const said = r.call.result ? plainResult(r.call.result) : '' // TES-825: no internal ids in the toast
        toast.success(`${c.title}: done`, said && said !== 'Done' ? { description: said } : undefined)
        // The call may have changed anything the Studio shows: documents, releases, notes, comments, settings.
        await qc.invalidateQueries({ predicate: (q) => !String(q.queryKey[0] ?? '').startsWith('assistant-') })
        if (doc) await doc.reload()
      } else if (r.status === 'failed') toast.error(`${c.title} failed`, { description: r.error?.message })
      // After Run the assistant goes on with the outcome (once), so the person reads the answer without typing. After
      // Cancel it does not: the person says what next.
      if (r.status !== 'cancelled') continueAfter.current = c.approvalId
    } catch (err) {
      const code = err instanceof ApiError ? err.code : ''
      if (code === 'call_expired') setCall(c.approvalId, { status: 'expired' })
      else if (code === 'call_decided') {
        // Decided in another tab: show the stored outcome.
        const fresh = await aapi.conversation(convId).catch(() => null)
        const stored = fresh?.messages.flatMap((m) => m.steps).find((s) => s.held?.approvalId === c.approvalId)?.held
        if (stored) setCall(c.approvalId, stored)
      }
      const d = describeError(err)
      toast.error(d.title, { description: d.description })
    } finally { setBusy(null) } // then the assistant goes on (the effect on continueAfter)
  }

  // TES-770: "Remember this?". A card the assistant offered sits on its step; one the person started sits on the answer.
  // Nothing is saved without a click here, and the server checks the option against the person's role and the chat.
  const memoryOptions = (base: MemoryTarget[] = status.memory?.options ?? []): MemoryTarget[] => {
    if (!tainted) return base
    const safe = base.filter((o) => o !== 'project' && o !== 'instance')
    return !instance && base.includes('project') && !safe.includes('suggest') ? [...safe, 'suggest'] : safe
  }
  const patchTurn = (key: string, fn: (t: Turn) => Turn) => setTurns((ts) => ts.map((t) => (t.key === key ? fn(t) : t)))
  const setStepCard = (key: string, stepId: string, card: MemoryCard | null) => patchTurn(key, (t) => ({ ...t, steps: t.steps.map((s) => (s.id === stepId ? { ...s, memory: card ?? undefined } : s)) }))
  const afterMemory = () => { qc.invalidateQueries({ queryKey: preferencesKey }); qc.invalidateQueries({ queryKey: instructionKeys.all }) }
  const saveMemory = async (t: Turn, stepId: string | null, target: MemoryTarget | 'dismiss', text?: { title: string; body: string }) => {
    if (target === 'dismiss' && !stepId) { patchTurn(t.key, (x) => ({ ...x, remember: null })); return } // the person's own card: nothing stored yet
    if (!convId) return
    setMemBusy(stepId ?? t.key)
    try {
      const r = await aapi.remember({ conversationId: convId, target, ...(text ? text : {}), ...(stepId && t.messageId ? { messageId: t.messageId, stepId } : {}) })
      if (stepId) setStepCard(t.key, stepId, r.card)
      else if (target === 'dismiss') patchTurn(t.key, (x) => ({ ...x, remember: null }))
      else if (r.saved) { const saved = r.saved; patchTurn(t.key, (x) => ({ ...x, remember: x.remember ? { ...x.remember, ...text, status: 'saved', saved: { target: saved.target, instructionId: saved.instructionId, status: saved.status, at: saved.at } } : null })) }
      if (r.saved) afterMemory()
    } catch (err) { toastError(err) } finally { setMemBusy(null) }
  }
  const undoMemory = async (t: Turn, stepId: string | null, card: MemoryCard) => {
    if (!convId || !card.saved) return
    setMemBusy(stepId ?? t.key)
    try {
      const r = await aapi.forget(card.saved.instructionId, { conversationId: convId, ...(stepId && t.messageId ? { messageId: t.messageId, stepId } : {}) })
      if (stepId) setStepCard(t.key, stepId, r.card)
      else patchTurn(t.key, (x) => ({ ...x, remember: null }))
      afterMemory()
      toast.success('Removed', { description: 'The assistant no longer follows it.' })
    } catch (err) { toastError(err) } finally { setMemBusy(null) }
  }
  /** The person's own "Remember": the text of their message before this answer, to edit before saving. */
  const startRemember = (t: Turn) => {
    const i = turns.findIndex((x) => x.key === t.key)
    const asked = turns.slice(0, i).reverse().find((x) => x.role === 'user')?.content ?? ''
    patchTurn(t.key, (x) => ({ ...x, remember: { title: '', body: asked.slice(0, 2000), level: 'user', tainted, options: memoryOptions(), status: 'pending' } }))
  }
  // A card offered before the chat read outside content shows what it may do now (the server decides on the click).
  const cardView = (c: MemoryCard): MemoryCard => (tainted && c.status === 'pending' && !c.tainted ? { ...c, tainted: true, options: memoryOptions(c.options) } : c)
  const memory: MemoryActions = { busy: memBusy, can: !!convId && (status.memory?.options.length ?? 0) > 0, save: saveMemory, undo: undoMemory, start: startRemember, view: cardView }

  const onSubmit = (e: FormEvent) => { e.preventDefault(); void send(input) }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(input) }
  }
  const title = convId ? (conv.data?.conversation.title ?? '') : ''
  // TES-770: a persona's starters win; else questions for this screen that the person may act on.
  // TES-934: which those are follows the tools the server says the assistant has for them.
  const ideas = persona?.starters.length ? persona.starters : suggestionsFor(here, {
    scope: scope.kind, role: status.role ?? null, tools: status.tools ?? [], docType: ctxDoc && !removed.has('document') ? ctxDoc.typeTitle : null,
  })
  const doingNow = streaming ? liveLine(turns.at(-1)) : null
  const onPaste = (e: React.ClipboardEvent) => { const f = [...e.clipboardData.files]; if (f.length) { e.preventDefault(); files.add(f) } }
  const onDrop = (e: React.DragEvent) => { e.preventDefault(); setDragging(false); const f = [...e.dataTransfer.files]; if (f.length) files.add(f) }
  const pathOf = (pr: Proposal) => (pr.kind === 'schema' ? `/p/${pid}/${pr.dataset}/schema/${pr.type}?edit=1` : `/p/${pid}/${pr.dataset}/content/${pr.type}/${pr.documentId}`)

  return (
    <>
    {state.open && state.minimized && !state.docked && <AssistantPill name={name} title={title} onRestore={restore} onClose={close} />}
    <Sheet open={state.open && !state.minimized} onOpenChange={(o) => { if (!o) minimize() }} modal={false}>
      <SheetContent side={side} showCloseButton={false} data-testid="assistant-panel" data-maximized={state.maximized || undefined} data-side-placed={side}
        style={{ '--assistant-lift': `${lift}px` } as CSSProperties}
        className={cn('w-full! gap-0 p-0', state.maximized
          // TES-730: the expanded panel starts under the top bar (3rem), so search, notifications and the account stay in reach.
          ? 'sm:top-12! sm:h-[calc(100%-3rem)]! sm:max-w-[min(64rem,85vw)]! sm:border-t'
          : cn('sm:top-auto! sm:bottom-[calc(var(--assistant-lift)+1rem)]! sm:h-[min(42rem,calc(100dvh-5rem-var(--assistant-lift)))]! sm:w-[26rem]! sm:max-w-[calc(100vw-2rem)]!',
            'sm:overflow-hidden sm:rounded-xl sm:border sm:shadow-2xl data-open:slide-in-from-bottom-4 data-closed:slide-out-to-bottom-4', side === 'left' ? 'sm:left-4!' : 'sm:right-4!'))}
        onInteractOutside={(e) => e.preventDefault()}
        onOpenAutoFocus={(e) => { e.preventDefault(); (textarea.current ?? pausedNote.current ?? (e.currentTarget as HTMLElement | null))?.focus() }}
        // TES-770: focus follows the assistant: to the minimized pill, else to the button that opens it again.
        onCloseAutoFocus={(e) => { e.preventDefault(); focusAssistantEntry() }}>
        <header className="flex h-12 shrink-0 items-center gap-1 border-b px-3">
          <Sparkles className="size-4 shrink-0 text-brand" aria-hidden />
          {/* TES-770: the name on its own line, never cut by badges; under it, quietly: which assistant, the persona and the conversation. */}
          <div className="min-w-0 flex-1 pl-1">
            <SheetTitle className="truncate text-sm leading-tight font-semibold">{view === 'list' ? 'Conversations' : name}</SheetTitle>
            <div className="flex min-w-0 items-center gap-1 text-[11px] leading-tight text-muted-foreground">
              {/* TES-781: which assistant this is: the server's (outside projects) or this project's. */}
              <span className="shrink-0" data-testid="assistant-scope" data-scope={scope.kind} title={instance ? 'Outside projects: help with this server, your organizations and Separe' : 'In this project: its content and settings'}>{instance ? 'Server' : 'Project'}</span>
              {/* TES-777: the persona it answers as, when there is a choice. */}
              {view === 'chat' && status.available && persona && personas.length > 1 && (
                <><span aria-hidden>·</span><span className="max-w-[8rem] shrink-0 truncate" data-testid="assistant-persona" data-persona={persona.id} title={`Answers as ${persona.name}: ${persona.description}`}>{persona.name}</span></>
              )}
              {view === 'chat' && title && <><span aria-hidden>·</span><span className="min-w-0 truncate" title={title} data-testid="assistant-title">{title}</span></>}
            </div>
            <SheetDescription className="sr-only">{instance ? `Chat with ${name}, the AI assistant of this server. It acts with your access, and every change waits for your click.` : `Chat with ${name}, the AI assistant. It acts with your access and proposes changes for you to apply.`}</SheetDescription>
          </div>
          {/* TES-825: a calmer header: Conversations, New and Close; Expand, Save as action and Minimize in ⋯ (Esc minimizes too). */}
          <Tooltip><TooltipTrigger asChild>
            <Button variant={view === 'list' ? 'secondary' : 'ghost'} size="icon-sm" aria-label="Conversations" aria-pressed={view === 'list'} onClick={() => setView(view === 'list' ? 'chat' : 'list')} data-testid="assistant-history"><History /></Button>
          </TooltipTrigger><TooltipContent>Conversations</TooltipContent></Tooltip>
          <Tooltip><TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="New conversation" onClick={newChat} disabled={streaming || !!paused} data-testid="assistant-new"><MessageSquarePlus /></Button>
          </TooltipTrigger><TooltipContent>New conversation</TooltipContent></Tooltip>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="More" data-testid="assistant-more"><MoreHorizontal /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem className="hidden sm:flex" onSelect={toggleMax} data-testid="assistant-maximize">{state.maximized ? <Minimize2 /> : <Maximize2 />}{state.maximized ? 'Back to the chat window' : 'Expand to a side panel'}</DropdownMenuItem>
              {view === 'chat' && status.available && canSaveAction && convId && turns.length > 0 && (
                <DropdownMenuItem onSelect={() => setSaveAsAction(true)} disabled={streaming} data-testid="assistant-save-action"><WandSparkles />Save as action</DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={minimize} data-testid="assistant-minimize"><Minus />Minimize<DropdownMenuShortcut>Esc</DropdownMenuShortcut></DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Tooltip><TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={close} data-testid="assistant-close"><X /></Button>
          </TooltipTrigger><TooltipContent>Close</TooltipContent></Tooltip>
        </header>

        {/* TES-934: what the assistant is doing, for screen readers: outside the messages, calm (never each step of a quick row). */}
        <LiveStatus text={doingNow} />
        {view === 'list' ? <ConversationList scope={scope} current={convId} onPick={pick} onNew={newChat} /> : (
          <>
            <div className="relative flex min-h-0 flex-1 flex-col">
            <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3" aria-live="polite" aria-busy={streaming} data-testid="assistant-messages">
              {convId && conv.isLoading && !turns.length ? <div className="space-y-3" aria-label="Loading the conversation"><Skeleton className="ml-auto h-9 w-2/3" /><Skeleton className="h-20 w-full" /></div>
                : convId && conv.error && !turns.length ? <ErrorState size="compact" title="Could not load the conversation" error={conv.error} onRetry={() => conv.refetch()} />
                : !turns.length ? (paused ? (paused.reason === 'model' && paused.canChange ? <SetUp instance={instance} /> : <PausedEmpty name={name} onList={() => setView('list')} />) : instance
                  ? <Welcome name={name} ideas={ideas} text="It answers from the Separe documentation and works with your access. Every change waits for your click on Run." onPick={(s) => void send(s)} />
                  : <Welcome name={name} ideas={ideas} text={mode === 'do' ? 'It works with your access and shows every step. It makes safe changes itself; the others wait for your click.' : 'It works with your access and shows every step. Edits come as diffs to apply; other changes wait for your click on Run.'} onPick={(s) => void send(s)}
                      note={me?.user.isInstanceAdmin ? <>For server settings, open the assistant in <Link to="/instance" className="text-brand underline-offset-2 hover:underline">Server admin</Link>.</> : null} />)
                : (
                  <ol className="space-y-4">
                    {turns.map((t, i) => {
                      // TES-777: where the person switched the persona (their message carries the one it was sent with).
                      const before = t.role === 'user' && t.persona ? turns.slice(0, i).reverse().find((x) => x.role === 'user' && x.persona)?.persona : undefined
                      return (
                      <li key={t.key} className={cn('min-w-0', t.role === 'user' && 'flex flex-col items-end gap-2')}>
                        {before && before !== t.persona && (
                          <div className="flex w-full items-center gap-2 text-[11px] text-muted-foreground" role="note" data-testid="assistant-persona-switch" data-persona={t.persona}>
                            <span className="h-px flex-1 bg-border" aria-hidden /><span className="shrink-0">Now answering as {personaName(t.persona)}</span><span className="h-px flex-1 bg-border" aria-hidden />
                          </div>
                        )}
                        {t.role === 'user' && !!t.attachments?.length && <MessageAttachments items={t.attachments} urlOf={aapi.attachmentUrl} />}
                        {t.role === 'user'
                          ? <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-3 py-2 text-sm whitespace-pre-wrap text-primary-foreground" data-testid="assistant-user-message">{t.content}</div>
                          : <AssistantTurn turn={t} pid={pid} ds={ds} busy={busy} pathOf={pathOf} onDecide={decide} onRequest={request} onUndo={(x) => void undo(x)} name={name} onCall={decideCall} appliesFirst={appliesFirst} secrets={secrets} memory={memory}
                              rated={t.messageId ? ratings.byMessage.get(t.messageId) ?? null : null} onRated={(v) => t.messageId && ratings.set(t.messageId, v)}
                              errorWho={errorWho} onRetry={!streaming && !paused && i === turns.length - 1 ? () => retry(t) : undefined} />}
                      </li>
                    )})}
                  </ol>
                )}
            </div>
            {behind && (
              <Button type="button" size="xs" variant="secondary" className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full shadow-md" onClick={() => toBottom(true)} data-testid="assistant-latest">
                <ArrowDown />Latest
              </Button>
            )}
            </div>

            {paused ? (paused.reason === 'model' && paused.canChange && !turns.length ? null : <PausedNote ref={pausedNote} pause={paused} name={name} pid={pid || null} />) : <form onSubmit={onSubmit} className={cn('relative shrink-0 border-t p-3', dragging && 'bg-brand/5')}
              onDragOver={(e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); setDragging(true) } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false) }} onDrop={onDrop}>
              {dragging && <div className="pointer-events-none absolute inset-1 z-10 flex items-center justify-center gap-2 rounded-lg border-2 border-dashed border-brand/60 bg-background/90 text-xs font-medium text-brand" data-testid="assistant-drop"><Upload className="size-4" aria-hidden />Drop {rules.words} to attach</div>}
              <AttachmentChips items={files.items} onRemove={files.remove} />
              {aboutRun && !instance && (
                <div className="mb-2 flex">
                  <span className="inline-flex max-w-full items-center gap-1.5 rounded-md border bg-muted/50 py-0.5 pr-0.5 pl-2 text-xs" data-testid="assistant-run-chip" data-kind={aboutRun.kind} data-run={aboutRun.id}>
                    {aboutRun.kind === 'agent' ? <Bot className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : <Workflow className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
                    <span className="truncate"><span className="text-muted-foreground">About · </span>{aboutRun.label}</span>
                    <Button type="button" variant="ghost" size="icon-xs" className="size-5" aria-label={`Stop asking about ${aboutRun.label}`} title="Send the next messages without the run" onClick={() => assistantStore.set((s) => ({ ...s, run: null }))}><X className="size-3" /></Button>
                  </span>
                </div>
              )}
              {chips.length > 0 && (
                <ul className="mb-2 flex flex-wrap gap-1.5" aria-label="Sent with your message" data-testid="assistant-context-chips">
                  {chips.map((c) => {
                    const Icon = c.kind === 'document' ? FileText : c.kind === 'selection' ? ListChecks : MapPin
                    return (
                      <li key={c.kind} className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border bg-muted/50 py-0.5 pr-0.5 pl-2 text-xs" title={`Sent with your message: ${c.sends}`}
                        data-testid="assistant-context-chip" data-kind={c.kind} data-screen={c.kind === 'screen' ? here.screen.id : undefined}>
                        <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="truncate">{c.kind === 'document' && c.detail ? <><span className="text-muted-foreground">{c.detail} · </span>{c.label}</> : <>{c.label}{c.detail && <span className="text-muted-foreground"> · {c.detail}</span>}</>}</span>
                        <Button type="button" variant="ghost" size="icon-xs" className="size-5" aria-label={`Do not send ${c.kind === 'document' ? `“${c.label}”` : c.kind === 'selection' ? 'the selection' : `this screen (${c.label})`}`} title="Send without it" onClick={() => removeChip(c.kind)} data-testid="assistant-context-remove"><X className="size-3" /></Button>
                      </li>
                    )
                  })}
                </ul>
              )}
              <div className="relative">
                <Textarea ref={textarea} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKey} onPaste={onPaste} rows={2} maxLength={status.limits.messageChars}
                  placeholder={`Ask ${name}…`} aria-label={`Message to ${name}`} className="max-h-40 min-h-16 resize-none pr-11 text-sm" data-testid="assistant-input" />
                {streaming
                  ? <Button type="button" size="icon-sm" variant="secondary" className="absolute right-2 bottom-2" aria-label="Stop" onClick={() => abort.current?.abort()} data-testid="assistant-stop"><Square className="fill-current" /></Button>
                  : <Button type="submit" size="icon-sm" className="absolute right-2 bottom-2" aria-label={files.uploading ? 'Send (waiting for the upload)' : 'Send'} disabled={!input.trim() || files.uploading} data-testid="assistant-send"><ArrowUp /></Button>}
              </div>
              {/* TES-770: one quiet row: attach, the persona, what a message can change, and what this chat cost so far. */}
              <div className="mt-1.5 flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
                <AttachButton accept={rules.accept} words={rules.words} disabled={streaming || files.items.filter((x) => x.status !== 'error').length >= files.max} onFiles={files.add} />
                {persona && <PersonaPicker personas={personas} value={persona.id} onChange={(id) => setPicked(id === (live ?? conv.data?.conversation.persona ?? null) ? null : id)} disabled={streaming} />}
                {status.canDoIt && <ModePicker value={mode} onChange={(m) => void setMode(m)} disabled={streaming || (!!convId && conv.isLoading)} />}
                {!instance && !status.canPropose
                  ? <span className="truncate" data-testid="assistant-read-only">Read-only here</span>
                  : !status.canDoIt && !(totals && totals.inputTokens + totals.outputTokens > 0) && <span className="truncate" title={instance ? 'Every change waits for your click on Run.' : 'Edits come as proposals to apply; other changes wait for your click on Run.'}>{instance ? 'Changes wait for you' : 'Nothing changes without you'}</span>}
                {totals && (totals.inputTokens + totals.outputTokens > 0) && <span className="ml-auto min-w-0 truncate tabular-nums" data-testid="assistant-totals" title={`This conversation: ${fmtTokens(totals.inputTokens)} tokens in, ${fmtTokens(totals.outputTokens)} out, ${fmtUsd(totals.costUsd)}`}>{totalsLabel(totals)}</span>}
              </div>
            </form>}
          </>
        )}
      </SheetContent>
    </Sheet>
    {canSaveAction && <SaveAsActionDialog open={saveAsAction} onOpenChange={setSaveAsAction} conversationId={convId} />}
    </>
  )
}

/** TES-770: after the chat closes, the focus goes to the minimized pill or the docked button, else to the Ask button. */
function focusAssistantEntry() {
  const shown = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].find((e) => e.offsetParent !== null || e.getClientRects().length > 0)
  setTimeout(() => {
    // Only when the focus went with the panel (a click elsewhere keeps it where the person put it).
    const a = document.activeElement
    if (a && a !== document.body && !a.closest('[data-testid="assistant-panel"]')) return
    ;(shown('[data-assistant-target]') ?? shown('[data-testid="assistant-open-topbar"], [data-testid="assistant-open-phone"]'))?.focus()
  }, 0)
}

/** TES-770: what "Remember" needs from the panel. */
interface MemoryActions {
  busy: string | null; can: boolean
  save: (t: Turn, stepId: string | null, target: MemoryTarget | 'dismiss', text?: { title: string; body: string }) => Promise<void>
  undo: (t: Turn, stepId: string | null, card: MemoryCard) => Promise<void>
  start: (t: Turn) => void
  view: (c: MemoryCard) => MemoryCard
}

function Welcome({ name, ideas, text, note, onPick }: { name: string; ideas: string[]; text: string; note?: React.ReactNode; onPick: (s: string) => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-2 py-8 text-center" data-testid="assistant-empty">
      <div className="flex size-10 items-center justify-center rounded-full bg-brand/10"><Sparkles className="size-5 text-brand" /></div>
      <div>
        <p className="text-sm font-medium">Ask {name}</p>
        <p className="mt-1 text-xs text-muted-foreground">{text}</p>
      </div>
      <div className="flex flex-wrap justify-center gap-1.5">
        {ideas.map((s) => <Button key={s} type="button" variant="outline" size="sm" className="h-auto py-1 text-xs whitespace-normal" onClick={() => onPick(s)} data-testid="assistant-suggestion">{s}</Button>)}
      </div>
      {note && <p className="text-[11px] text-muted-foreground" data-testid="assistant-server-note">{note}</p>}
    </div>
  )
}

/** TES-934: what the assistant is doing in a reply that is still coming; nothing while the answer itself is being written. */
function liveLine(t: Turn | undefined): string | null {
  if (!t?.streaming || t.role !== 'assistant') return null
  const step = t.steps.findLast((s) => s.status === 'running')
  return step ? step.doing ?? stepLabel(step) : t.writing ? null : 'Thinking'
}

/**
 * TES-934: the live line for screen readers. Steps can change several times a second: a new text is said after the last one
 * had time to be read, and only the newest one; nothing is said for a reply that comes at once.
 */
function LiveStatus({ text }: { text: string | null }) {
  const [said, setSaid] = useState('')
  const at = useRef(0)
  useEffect(() => {
    if (!text) { setSaid(''); return }
    const t = setTimeout(() => { at.current = Date.now(); setSaid(text) }, Math.max(1000, at.current + 5000 - Date.now()))
    return () => clearTimeout(t)
  }, [text])
  return <div role="status" aria-live="polite" className="sr-only" data-testid="assistant-live">{said}</div>
}

/** TES-934: in the composer's place while the assistant cannot answer: what happened, until when, who can change it. */
function PausedNote({ ref, pause, name, pid }: { ref: Ref<HTMLDivElement>; pause: AssistantPause; name: string; pid: string | null }) {
  const w = pauseWords(pause, { name, pid, date: (iso) => shortDate(iso, { time: true }) })
  return (
    <Notice ref={ref} tabIndex={-1} tone="info" size="sm" bar="bottom" title={w.title} className="outline-none" data-testid="assistant-paused" data-reason={pause.reason}
      actions={w.link && <Button asChild size="xs" variant="outline"><Link to={w.link.to} onClick={keepChat} data-testid="assistant-paused-link">{w.link.label}</Link></Button>}>{w.text}</Notice>
  )
}

/** TES-934: an empty chat while it is paused has no questions to pick: the way to the conversations. */
function PausedEmpty({ name, onList }: { name: string; onList: () => void }) {
  return (
    <EmptyState icon={Sparkles} size="compact" title={`${name} cannot answer now`} className="h-full p-2" data-testid="assistant-paused-empty"
      action={<Button type="button" size="xs" variant="outline" onClick={onList}><History />Your conversations</Button>}>
      You can read what you asked before.
    </EmptyState>
  )
}

/** TES-781: an instance admin sees the assistant before the server has a model: how to set one up (Server admin › AI). */
function SetUp({ instance }: { instance: boolean }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 py-8 text-center" data-testid="assistant-setup">
      <div className="flex size-10 items-center justify-center rounded-full bg-brand/10"><Sparkles className="size-5 text-brand" /></div>
      <div>
        <p className="text-sm font-medium">Set up a model for the assistant</p>
        <p className="mt-1 text-xs text-muted-foreground">This server has no AI model yet. Add a provider and its key in Server admin › AI; the assistant then helps {instance ? 'everyone with the server, their organizations and Separe' : 'everyone who may use AI in this project'}.</p>
      </div>
      <Button asChild size="sm"><Link to="/instance/ai/providers" onClick={() => assistantStore.set((s) => ({ ...s, minimized: true }))}>Open Server admin › AI</Link></Button>
    </div>
  )
}

/**
 * TES-770: a failed turn on the shared error state (compact): what happened, and the next step: Send again, the
 * settings that fix it (for someone who may change them), or who can help.
 */
function TurnErrorView({ error, who, onRetry }: { error: TurnError; who: TurnErrorWho; onRetry?: () => void }) {
  const next = turnErrorNext(error, who)
  const err = useMemo(() => new ApiError(next.status, { code: error.code, message: error.message, hint: error.hint }), [next.status, error.code, error.message, error.hint])
  return (
    <ErrorState size="compact" error={err} title={next.title ?? error.message} description={next.description} className="text-left"
      action={<>
        {next.retry && onRetry && <Button type="button" size="xs" variant="outline" onClick={onRetry} data-testid="assistant-retry"><RotateCcw />Send again</Button>}
        {next.link && <Button asChild size="xs" variant="outline"><Link to={next.link.to} onClick={keepChat} data-testid="assistant-error-link">{next.link.label}</Link></Button>}
      </>} />
  )
}

/** TES-770: copy an answer's text (Markdown) to the clipboard. */
function CopyAnswer({ text }: { text: string }) {
  return <CopyButton text={text} size="icon-xs" variant="ghost" className="text-muted-foreground [&_svg]:size-3.5" label="Copy the answer" toast="Answer copied" testId="assistant-copy" />
}

function AssistantTurn({ turn: t, pid, ds, busy, pathOf, onDecide, onRequest, onUndo, name, onCall, appliesFirst, secrets, rated, onRated, memory, errorWho, onRetry }: { turn: Turn; pid: string; ds: string; busy: { id: string; kind: 'apply' | 'discard' | 'request' | 'undo' | 'run' | 'cancel' } | null; pathOf: (p: Proposal) => string; onDecide: (p: Proposal, k: 'apply' | 'discard', o?: { force?: boolean; paths?: string[] }) => void; onRequest: (p: Proposal) => void; onUndo: (p: Proposal) => void; name: string; onCall: (c: HeldCall, k: 'run' | 'cancel') => void; appliesFirst: (c: HeldCall) => Proposal[]; secrets: Record<string, { path: string; value: string }[]>; rated: FeedbackValue | null; onRated: (v: FeedbackValue | null) => void; memory: MemoryActions; errorWho: TurnErrorWho; onRetry?: () => void }) {
  const line = liveLine(t)
  const card = (stepId: string | null, c: MemoryCard, editable = false) => (
    <RememberCard key={stepId ?? 'manual'} card={memory.view(c)} pid={pid} ds={ds} editable={editable} busy={!!t.streaming || memory.busy === (stepId ?? t.key)}
      onSave={(target, text) => void memory.save(t, stepId, target, text)} onDismiss={() => void memory.save(t, stepId, 'dismiss')} onUndo={() => void memory.undo(t, stepId, c)} />
  )
  const used = t.usage && t.usage.inputTokens + t.usage.outputTokens > 0
  return (
    <div className="space-y-2" data-testid="assistant-answer">
      {t.context && <ContextMarker note={t.context} />}
      {/* TES-770: one compact line per tool step; reads in a row fold into one; a click shows the input and output. */}
      <StepCards steps={t.streaming ? t.steps.filter((s) => s.status !== 'running') : t.steps} extra={(s) => (s.memory ? <div className="mt-1.5">{card(s.id, s.memory)}</div> : null)} />
      {t.content && <div className={cn(t.streaming && 'assistant-streaming')} data-streaming={t.streaming || undefined}><AssistantMarkdown text={t.content} pid={pid} ds={ds} citations={t.citations} /></div>}
      {/* TES-934: one line that says what it is doing now; the finished steps are above it. LiveStatus reads it out. */}
      {line && <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground" data-testid="assistant-doing"><Loader2 className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden /><span className="min-w-0 truncate" title={line}>{line}…</span></div>}
      {t.proposals.map((pr) => pr.kind === 'schema' && pr.schema
        ? <SchemaProposalCard key={pr.id} proposal={{ ...pr, schema: pr.schema }} href={pathOf(pr)} tasksHref={`/p/${pid}/${pr.dataset}/inbox?tab=tasks&view=review`} busy={busy?.id === pr.id && busy.kind !== 'run' && busy.kind !== 'cancel' ? busy.kind : null} onApply={(o) => onDecide(pr, 'apply', o)} onDiscard={() => onDecide(pr, 'discard')} onRequest={() => onRequest(pr)} onUndo={() => onUndo(pr)} name={name} termsHref={(x) => `/p/${pid}/${pr.dataset}/content/${encodeURIComponent(x)}`} />
        : <ProposalCard key={pr.id} proposal={pr} name={name} href={pathOf(pr)} readOnly={false} busy={busy?.id === pr.id && (busy.kind === 'apply' || busy.kind === 'discard') ? busy.kind : null} onApply={(paths) => onDecide(pr, 'apply', paths ? { paths } : {})} onDiscard={() => onDecide(pr, 'discard')} />)}
      {t.steps.filter((s) => s.held).map((s) => (
        <CallCard key={s.held!.approvalId} call={s.held!} {...(pid ? { to: (...x: (string | undefined)[]) => `/p/${pid}/${ds}/${x.map((s) => encodeURIComponent(s ?? '')).join('/')}`, dataset: ds, onNavigate: keepChat } : {})} appliesFirst={appliesFirst(s.held!)} secrets={secrets[s.held!.approvalId]} busy={busy?.id === s.held!.approvalId && (busy.kind === 'run' || busy.kind === 'cancel') ? busy.kind : null}
          onRun={() => onCall(s.held!, 'run')} onCancel={() => onCall(s.held!, 'cancel')} />
      ))}
      {t.citations.length > 0 && <Sources citations={t.citations} />}
      {t.error && <div data-testid="assistant-error" data-code={t.error.code}><TurnErrorView error={t.error} who={errorWho} onRetry={t.retried ? undefined : onRetry} /></div>}
      {t.stopped && !t.error && <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground" role="status" data-testid="assistant-stopped"><Square className="size-2.5 fill-current" aria-hidden />Stopped{t.content ? '' : ' before an answer'}
        {onRetry && !t.retried && <Button type="button" size="xs" variant="ghost" onClick={onRetry} data-testid="assistant-ask-again"><RotateCcw />Ask again</Button>}</p>}
      {t.remember && card(null, t.remember, t.remember.status === 'pending')}
      {!t.streaming && ((t.messageId && t.content) || used || t.runId) && (
        <RunLine runId={t.runId ?? null} summary={t.runSummary ?? null} usage={used ? t.usage! : null} model={t.model ?? null} pid={pid} ds={ds}
          leading={<>
            {t.content && <CopyAnswer text={t.content} />}
            {t.messageId && t.content && pid && <AnswerFeedback pid={pid} target={{ messageId: t.messageId }} value={rated} onChange={onRated} />}
            {memory.can && t.content && !t.remember && (
              <Tooltip><TooltipTrigger asChild>
                <Button type="button" variant="ghost" size="icon-xs" className="size-6 text-muted-foreground" aria-label="Remember something from this chat" onClick={() => memory.start(t)} data-testid="assistant-remember-start"><Bookmark className="size-3.5" /></Button>
              </TooltipTrigger><TooltipContent>Remember…</TooltipContent></Tooltip>
            )}
          </>} />
      )}
    </div>
  )
}

/** TES-770: the sources of an answer, numbered like the chips in its text; one the person cannot open is unavailable. */
function Sources({ citations }: { citations: Citation[] }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-0.5" aria-label="Sources" data-testid="assistant-sources">
      <span className="text-[11px] text-muted-foreground">Sources</span>
      {citations.map((c, i) => c.unavailable ? (
        <span key={`gone-${i}`} className="inline-flex items-center gap-1 rounded-md border border-dashed px-1.5 py-0.5 text-[11px] text-muted-foreground" title="You cannot open this document now (no access, or it was deleted)" aria-disabled data-testid="assistant-citation-unavailable">
          <CiteNumber n={i + 1} /><span>Unavailable</span>
        </span>
      ) : (
        <Link key={`${c.dataset}/${c.id}`} to={citationPath(c)} onClick={keepChat} title={c.breadcrumb?.length ? [...c.breadcrumb, c.title].join(' › ') : c.dataset === DOCS_DATASET ? `Separe docs: ${c.path}` : undefined}
          className="inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" data-testid="assistant-citation" data-kind={c.dataset === DOCS_DATASET ? 'docs' : 'document'}>
          <CiteNumber n={i + 1} />{c.dataset === DOCS_DATASET ? <BookOpen className="size-3 shrink-0" aria-hidden /> : <FileText className="size-3 shrink-0" aria-hidden />}<span className="truncate">{c.title}</span>
        </Link>
      ))}
    </div>
  )
}

/** 0.43 (TES-378): where the oldest turns of a long conversation were summarized, or left out when that failed. */
function ContextMarker({ note }: { note: ContextNote }) {
  const turns = `${note.turns} earlier message${note.turns === 1 ? '' : 's'}`
  return (
    <div className="flex items-center gap-2 text-[11px] text-muted-foreground" role="note" data-testid="assistant-context" data-kind={note.kind}>
      <span className="h-px flex-1 bg-border" aria-hidden />
      <span className="flex shrink-0 items-center gap-1">
        {note.kind === 'summarized' ? <><ScrollText className="size-3" aria-hidden />{turns} summarized to fit the model</>
          : note.kind === 'cleared' ? <><ScrollText className="size-3" aria-hidden />Old tool results cleared to fit the model</>
          : <><AlertCircle className="size-3" aria-hidden />{turns} left out: the summary failed</>}
      </span>
      <span className="h-px flex-1 bg-border" aria-hidden />
    </div>
  )
}

/**
 * TES-770: the muted line under an answer (TES-825: "Details"): its run (model calls, tools, time), what it cost, the
 * model and the tokens. TES-551: a click opens the run's durable steps (GET …/ai/runs/:id: model calls and tool calls, with
 * status, time and result size), loaded when opened.
 */
function RunLine({ runId, summary, usage, model, pid, ds, leading }: { runId: string | null; summary: RunSummary | null; usage: Totals | null; model: string | null; pid: string; ds: string; leading?: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const run = useQuery({ queryKey: aiAgentKeys.run(pid, runId ?? ''), queryFn: () => aiRunsApi(pid).get(runId!), enabled: open && !!runId && !!pid, retry: false, staleTime: 60_000 })
  const durable = run.data?.steps ?? null
  const errors = durable ? durable.filter((s) => s.status === 'error').length : summary?.failed ?? 0
  const models = durable ? durable.filter((s) => s.kind === 'model').length : summary?.modelCalls ?? 0
  const tools = durable ? durable.filter((s) => s.kind === 'tool').length : summary?.toolCalls ?? 0
  const ms = run.data?.run.startedAt && run.data.run.finishedAt ? Date.parse(run.data.run.finishedAt) - Date.parse(run.data.run.startedAt) : summary?.ms ?? null
  const runText = durable || summary ? [`${models} model call${models === 1 ? '' : 's'}`, `${tools} tool${tools === 1 ? '' : 's'}`, ms !== null ? duration(ms) : null].filter(Boolean).join(' · ') : null
  // TES-770: the model, quietly, at the end (its last path segment: "anthropic/claude-x" reads "claude-x").
  const shortModel = model ? model.split('/').pop()!.slice(0, 32) : null
  const label = [runText, errors ? `${errors} failed` : null, usage ? totalsLabel(usage) : null, shortModel].filter(Boolean).join(' · ')
  const canOpen = !!runId && !!pid
  const detail = usage ? [model, `${fmtTokens(usage.inputTokens)} in · ${fmtTokens(usage.outputTokens)} out`, usage.cachedTokens ? `${fmtTokens(usage.cachedTokens)} cached` : null, fmtUsd(usage.costUsd)].filter(Boolean).join(' · ') : model
  const cls = 'flex min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-left text-[10.5px] text-muted-foreground/90 tabular-nums'
  // TES-825: the run's numbers (calls, time, tokens, cost, model) are not in the default view: "Details" opens them with
  // the run's steps.
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
        {leading}
        {canOpen && label && (
          <button type="button" className={cn(cls, 'hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none')} onClick={() => setOpen(!open)} aria-expanded={open} data-testid="assistant-steps" aria-label={`${open ? 'Hide' : 'Show'} the details of this answer`}>
            <ChevronRight className={cn('size-3 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />Details
            {open && run.isFetching && <Loader2 className="size-3 shrink-0 animate-spin" aria-label="Loading the run" />}
          </button>
        )}
      </div>
      {open && (
        <div className="mt-1 ml-2.5 space-y-1.5 border-l pl-3">
          <p className="text-[10.5px] text-muted-foreground tabular-nums [overflow-wrap:anywhere]" data-testid="assistant-run-summary">{label}{detail && detail !== model ? <span className="block" data-testid="assistant-usage-detail">{detail}</span> : null}</p>
          {/* TES-551: the run page (rate it, turn it into an eval case of the assistant). */}
          {runId && pid && ds && <Link to={`/p/${pid}/${ds}/settings/ai/calls/${encodeURIComponent(runId)}`} onClick={keepChat} className="inline-flex items-center gap-1 text-[10.5px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" data-testid="assistant-run-open">Open the run<ChevronRight className="size-3" aria-hidden /></Link>}
          {run.data && (
            // TES-772: the run's steps as the one run timeline (compact), the same as on the run page.
            <div data-testid="assistant-run" data-run={runId ?? undefined} data-status={run.data.run.status}>
              <RunTimeline d={run.data} compact testId="assistant-run-steps" stepTestId="assistant-step" />
              {run.data.run.error && <ActionError error={run.data.run.error} title="The run failed" framed={false} className="text-xs" data-testid="assistant-run-error" />}
            </div>
          )}
          {run.error && <ErrorState size="compact" framed={false} title="The run’s details could not be loaded" error={run.error} onRetry={() => run.refetch()} />}
        </div>
      )}
    </div>
  )
}

/** TES-770: the search of the conversation list: words in a title or a message, your own conversations here. */
function useDebounced(value: string, ms = 250) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

function ConversationList({ scope, current, onPick, onNew }: { scope: AssistantScope; current: string | null; onPick: (id: string) => void; onNew: () => void }) {
  const sid = scopeId(scope)
  const qc = useQueryClient()
  const aapi = assistantApi(scope)
  const [q, setQ] = useState('')
  const term = useDebounced(q.trim())
  const search = useRef<HTMLInputElement>(null)
  const list = useQuery({ queryKey: [...assistantKeys.list(sid), term], queryFn: () => aapi.conversations(term), staleTime: 15_000, placeholderData: (prev) => prev })
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null)
  // `/` or ⌘F / Ctrl+F focuses the search while the list is open.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))
      if ((e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f')) { e.preventDefault(); search.current?.focus(); search.current?.select() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const remove = async (c: Conversation) => {
    if (!(await confirmDialog({ title: 'Delete this conversation?', description: `“${c.title}” and its messages are deleted, with the files sent in it. Changes you applied stay in the drafts.`, confirmLabel: 'Delete', destructive: true }))) return
    try {
      await aapi.remove(c.id)
      if (c.id === current) onNew()
      qc.invalidateQueries({ queryKey: assistantKeys.list(sid) })
    } catch (e) { toastError(e) }
  }
  const rename = async () => {
    if (!editing?.title.trim()) { setEditing(null); return }
    try { await aapi.rename(editing.id, editing.title.trim()); qc.invalidateQueries({ queryKey: assistantKeys.list(sid) }); qc.invalidateQueries({ queryKey: assistantKeys.one(sid, editing.id) }) }
    catch (e) { toastError(e) }
    setEditing(null)
  }
  const rows = list.data?.conversations ?? []
  const searching = !!term
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b p-2">
        <SearchField ref={search} autoFocus type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search conversations" aria-label="Search your conversations" maxLength={200} inputClassName="h-8 pr-14 text-sm" data-testid="assistant-search"
          onKeyDown={(e) => { if (e.key === 'Escape' && q) { e.stopPropagation(); setQ('') } }}>
          {list.isFetching && searching ? <Loader2 className="absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" aria-label="Searching" />
            : !q && <Kbd className="absolute top-1/2 right-2 -translate-y-1/2">/</Kbd>}
        </SearchField>
      </div>
      {list.isLoading ? <div className="space-y-2 p-3" aria-label="Loading conversations">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        : list.error ? <div className="p-3"><ErrorState size="compact" title="Could not load conversations" error={list.error} onRetry={() => list.refetch()} /></div>
        : !rows.length && searching ? (
          <div className="flex flex-1 items-center justify-center p-2" data-testid="assistant-search-empty">
            <NoMatches query={term} size="compact" onClear={() => { setQ(''); search.current?.focus() }}>The search looks at the titles and messages of your own conversations here.</NoMatches>
          </div>
        ) : !rows.length ? (
          <EmptyState icon={History} size="compact" title="No conversations yet" className="flex-1 p-2" data-testid="assistant-list-empty"
            action={<Button size="xs" variant="outline" onClick={onNew}><MessageSquarePlus />New conversation</Button>}>
            Your conversations are private to you and kept while you use them.
          </EmptyState>
        ) : (
          <ul className="min-h-0 flex-1 divide-y overflow-y-auto" data-testid="assistant-conversations" aria-busy={list.isFetching}>
            {rows.map((c) => (
              <li key={c.id} className={cn('group flex items-center gap-1 px-2 py-1.5', c.id === current && 'bg-muted/60')}>
                {editing?.id === c.id ? (
                  <form className="flex flex-1 items-center gap-1" onSubmit={(e) => { e.preventDefault(); void rename() }}>
                    <Input autoFocus value={editing.title} maxLength={200} aria-label="Conversation title" className="h-8 text-sm" onChange={(e) => setEditing({ id: c.id, title: e.target.value })} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setEditing(null) } }} />
                    <Button type="submit" size="icon-sm" variant="ghost" aria-label="Save title"><Check /></Button>
                  </form>
                ) : (
                  <>
                    <button type="button" onClick={() => onPick(c.id)} className="min-w-0 flex-1 rounded-md px-1.5 py-1 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" aria-current={c.id === current || undefined} data-testid="assistant-conversation">
                      <span className="block truncate text-sm">{c.title}</span>
                      <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                        <span>{fullDate(c.updatedAt)}</span>
                        {scope.kind === 'project' && c.dataset !== scope.ds && <Badge variant="outline" className="h-4 px-1 text-[10px]">{c.dataset}</Badge>}
                        <span className="ml-auto tabular-nums">{totalsLabel(c)}</span>
                      </span>
                    </button>
                    <Button size="icon-sm" variant="ghost" aria-label={`Rename “${c.title}”`} className="opacity-60 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => setEditing({ id: c.id, title: c.title })}><Pencil /></Button>
                    <Button size="icon-sm" variant="ghost" aria-label={`Delete “${c.title}”`} className="opacity-60 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => void remove(c)}><Trash2 /></Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
    </div>
  )
}
