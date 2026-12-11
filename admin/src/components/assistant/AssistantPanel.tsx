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
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { instructionKeys, runsApi, type AiRunStep } from '@/lib/instructions'
import { Link, useLocation } from 'react-router'
import { AlertCircle, ArrowUp, BrainCircuit, Check, ChevronRight, CircleSlash, FileText, History, Loader2, MapPin, Maximize2, MessageSquarePlus, Minimize2, Minus, Pencil, ScrollText, Sparkles, Square, Trash2, Wrench, X } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { describeError, ApiError } from '@/lib/api'
import { assistantApi, assistantDockStore, assistantDocStore, citationPath, assistantKeys, assistantStore, scopeId, streamTurn, totalsLabel, type AssistantScope, type RunSummary, type AssistantStatus, type Citation, type ContextNote, type Conversation, type HeldCall, type Message, type Proposal, type Step, type Totals } from '@/lib/assistant'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { confirmDialog } from '@/components/app/confirm'
import { cn } from '@/lib/utils'
import { assistantLocationStore, currentLocation } from '@/lib/assistant-location'
import { AssistantMarkdown } from './AssistantMarkdown'
import { ProposalCard } from './ProposalCard'
import { SchemaProposalCard } from './SchemaProposalCard'
import { CallCard } from './CallCard'
import { AssistantPill, assistantSide, useRunEnds } from './AssistantPill'
import { qk } from '@/lib/queries'
import { toastError } from '@/lib/toast'
import { AnswerFeedback, useMyFeedback, type FeedbackValue } from '@/components/ai/AnswerFeedback'
import { PersonaPicker } from './PersonaPicker'

interface Turn {
  key: string; role: 'user' | 'assistant'; content: string; steps: Step[]; proposals: Proposal[]; citations: Citation[]
  error?: { code: string; message: string; hint?: string } | null; usage?: Totals; streaming?: boolean; context?: ContextNote | null
  /** TES-551: the run that answered (its durable steps), and its one-line summary. */
  runId?: string | null
  runSummary?: RunSummary | null
  /** TES-551 (M5): the stored answer (what a rating is for). */
  messageId?: string | null
  /** TES-777: the persona the person's message was sent with. */
  persona?: string | null
}
/** 2026-11-24: a message Separe sent for the person (the continuation after Run or Cancel): not shown as theirs. */
const fromSepare = (m: Pick<Message, 'role' | 'content'>) => m.role === 'user' && m.content.startsWith('[Separe] ')
const fromMessage = (m: Message): Turn => ({ key: m.id, role: m.role, content: m.content, steps: m.steps, proposals: m.proposals, citations: m.citations, error: m.error, usage: m.role === 'assistant' ? m : undefined, context: m.context, runId: m.runId ?? null, runSummary: m.runSummary ?? null, messageId: m.role === 'assistant' ? m.id : null, persona: m.persona ?? null })

const TOOL_LABEL: Record<string, string> = {
  get_schema: 'Read the content model', query: 'Queried content', get_documents: 'Read documents', search_documents: 'Searched documents', search_knowledge: 'Searched the knowledge base',
  read_page: 'Read a page', list_child_pages: 'Listed child pages', propose_edit: 'Proposed an edit', propose_create: 'Proposed a new document',
  read_instruction: 'Read an instruction', propose_schema_change: 'Proposed a schema change', load_tools: 'Loaded tools',
}
/** A step's label: the assistant's own wording, else the tool's title (2026-11-24: any MCP tool), else its name. */
const stepLabel = (s: { tool: string; title?: string }) => TOOL_LABEL[s.tool] ?? s.title ?? s.tool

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
  // The context chip: the open document, or the screen. Removed, the message goes without either.
  const [withContext, setWithContext] = useState(true)
  const [secrets, setSecrets] = useState<Record<string, { path: string; value: string }[]>>({})
  const continueAfter = useRef<string | null>(null)
  const [busy, setBusy] = useState<{ id: string; kind: 'apply' | 'discard' | 'request' | 'run' | 'cancel' } | null>(null)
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

  // The stored conversation (when one is picked and nothing is streaming into it).
  const conv = useQuery({ queryKey: assistantKeys.one(sid, convId ?? ''), queryFn: () => aapi.conversation(convId!), enabled: !!convId && !streaming, staleTime: 30_000, retry: false })
  // A new conversation starts with the person's last choice; one without its own persona follows the default.
  const personaId = picked ?? live ?? (convId ? conv.data?.conversation.persona ?? status.defaultPersona : status.persona) ?? 'separe'
  const persona = personas.find((p) => p.id === personaId) ?? personas[0] ?? null
  const personaName = (id: string | null | undefined) => personas.find((p) => p.id === id)?.name ?? id ?? ''
  const loadedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!convId) { if (!streaming) { setTurns([]); setTotals(null); loadedFor.current = null } return }
    if (conv.data && loadedFor.current !== convId && !streaming) {
      loadedFor.current = convId
      setTurns(conv.data.messages.filter((m) => !fromSepare(m)).map(fromMessage))
      setTotals(conv.data.conversation)
    }
  }, [convId, conv.data, streaming])
  useEffect(() => { setWithContext(true) }, [doc?.id, route.pathname])
  useEffect(() => {
    if (state.open && state.draft !== undefined) { setInput(state.draft); assistantStore.set((s) => ({ ...s, draft: undefined })) }
  }, [state.open, state.draft])
  // The latest message is in view on every new turn and whenever the chat is shown again (opened, restored from
  // minimized, back from the conversation list): the sheet mounts its content anew, so the scroll position starts at the top.
  const chatVisible = state.open && !state.minimized && view === 'chat'
  useEffect(() => {
    if (!chatVisible) return
    const frame = requestAnimationFrame(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight })
    return () => cancelAnimationFrame(frame)
  }, [turns, chatVisible])
  useEffect(() => () => abort.current?.abort(), [])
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
  const newChat = () => { abort.current?.abort(); loadedFor.current = null; assistantStore.set((s) => ({ ...s, conversationId: null })); setTurns([]); setTotals(null); setPicked(null); setLive(null); setView('chat'); setTimeout(() => textarea.current?.focus(), 0) }
  const pick = (id: string) => { loadedFor.current = null; assistantStore.set((s) => ({ ...s, conversationId: id })); setPicked(null); setLive(null); setView('chat') }

  const patchAssistant = (fn: (t: Turn) => Turn) => setTurns((ts) => ts.map((t, i) => (i === ts.length - 1 && t.role === 'assistant' ? fn(t) : t)))

  /** Send a message; or (2026-11-24) continue after a decided call, without a message of the person. */
  const send = async (text: string, o: { continueAfter?: string } = {}) => {
    const message = text.trim()
    if ((!message && !o.continueAfter) || streaming) return
    if (!o.continueAfter) setInput('')
    setStreaming(true)
    const ac = new AbortController()
    abort.current = ac
    setTurns((ts) => [...ts, ...(o.continueAfter ? [] : [{ key: `u${Date.now()}`, role: 'user' as const, content: message, steps: [], proposals: [], citations: [], persona: personaId }]),
      { key: `a${Date.now()}`, role: 'assistant', content: '', steps: [], proposals: [], citations: [], streaming: true }])
    let current = convId
    try {
      await streamTurn(scope, { message, conversationId: convId, documentId: withContext && doc && !instance ? doc.id : null, ...(withContext ? { location: here } : {}), ...(o.continueAfter ? { continueAfter: o.continueAfter } : {}), ...(picked ? { persona: picked } : {}) }, (e) => {
        if (e.type === 'conversation') {
          current = e.id; loadedFor.current = e.id
          if (e.created) assistantStore.set((s) => ({ ...s, conversationId: e.id }))
          if (e.persona) { setLive(e.persona.id); setPicked(null) } // the persona this answer uses
        }
        else if (e.type === 'text') patchAssistant((t) => ({ ...t, content: t.content + e.text }))
        else if (e.type === 'tool') patchAssistant((t) => {
          const exists = t.steps.some((s) => s.id === e.id)
          const step: Step = { id: e.id, tool: e.name, title: e.title, args: e.args, status: e.status, summary: e.summary }
          return { ...t, steps: exists ? t.steps.map((s) => (s.id === e.id ? { ...s, ...step } : s)) : [...t.steps, step] }
        })
        else if (e.type === 'call') patchAssistant((t) => ({ ...t, steps: t.steps.map((s) => (s.id === e.stepId ? { ...s, held: e.call } : s)) }))
        else if (e.type === 'proposal') patchAssistant((t) => ({ ...t, proposals: [...t.proposals, e.proposal] }))
        else if (e.type === 'context') patchAssistant((t) => ({ ...t, context: e.context }))
        else if (e.type === 'error') patchAssistant((t) => ({ ...t, error: { code: e.code, message: e.message, hint: e.hint } }))
        else if (e.type === 'done') {
          patchAssistant((t) => ({ ...t, citations: e.citations, usage: e.usage, streaming: false, runId: e.runId ?? t.runId ?? null, runSummary: e.runSummary ?? null, messageId: e.messageId ?? null }))
          setTotals(e.conversation)
        }
      }, ac.signal)
    } catch (err) {
      const d = describeError(err)
      patchAssistant((t) => ({ ...t, error: { code: err instanceof ApiError ? err.code : 'error', message: d.title, hint: d.description } }))
    } finally {
      patchAssistant((t) => ({ ...t, streaming: false }))
      setStreaming(false)
      abort.current = null
      qc.invalidateQueries({ queryKey: assistantKeys.list(sid) })
      qc.invalidateQueries({ queryKey: ['assistant-status', sid] }) // TES-777: the person's last persona is their next default
      if (current) qc.invalidateQueries({ queryKey: assistantKeys.one(sid, current) })
      setTimeout(() => textarea.current?.focus(), 0)
    }
  }

  const setProposal = (id: string, status: Proposal['status']) => setTurns((ts) => ts.map((t) => ({ ...t, proposals: t.proposals.map((x) => (x.id === id ? { ...x, status } : x)) })))
  /** TES-456: a schema change you cannot apply goes to Tasks for people with schema:write. */
  const request = async (pr: Proposal) => {
    if (!convId) return
    setBusy({ id: pr.id, kind: 'request' })
    try {
      const r = await aapi.request(pr.dataset, convId, pr.id)
      setTurns((ts) => ts.map((t) => ({ ...t, proposals: t.proposals.map((x) => (x.id === pr.id ? { ...x, status: r.status, sentToTasks: r.taskId } : x)) })))
      toast.success('Sent to Tasks', { description: 'People who may change the schema can apply it there.' })
    } catch (err) {
      const d = describeError(err)
      toast.error(d.title, { description: d.description })
    } finally { setBusy(null) }
  }
  const decide = async (pr: Proposal, kind: 'apply' | 'discard', o: { force?: boolean } = {}) => {
    if (!convId) return
    setBusy({ id: pr.id, kind })
    try {
      const sameDoc = doc && doc.id === pr.documentId
      if (kind === 'apply' && sameDoc && !(await doc.flush())) throw new Error('Save your changes first (the draft could not be saved).')
      const r = await aapi.decide(pr.dataset, convId, pr.id, kind, o)
      setProposal(pr.id, r.status)
      if (kind === 'apply' && pr.kind === 'schema') {
        // TES-456: the schema changed: every screen that reads it (the editor, the schema screen, the type builder) reloads.
        toast.success('Schema updated', { description: `${pr.title}${r.schemaVersion ? ` · schema version ${r.schemaVersion}` : ''}` })
        await qc.invalidateQueries({ queryKey: qk.schema(pid) })
        for (const k of ['docs', 'issues', 'overview', 'schema-code', 'integrity']) qc.invalidateQueries({ queryKey: [k, pid] })
      } else if (kind === 'apply') {
        toast.success('Applied to the draft', { description: `${pr.title}: ${pr.changes.length} field${pr.changes.length === 1 ? '' : 's'}` })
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

  const setCall = (id: string, patch: Partial<HeldCall>) => setTurns((ts) => ts.map((t) => ({ ...t, steps: t.steps.map((s) => (s.held?.approvalId === id ? { ...s, held: { ...s.held, ...patch } } : s)) })))
  /** 2026-11-24: Run (once, with your access) or Cancel a call the assistant holds for you. */
  const decideCall = async (c: HeldCall, kind: 'run' | 'cancel') => {
    if (!convId) return
    setBusy({ id: c.approvalId, kind })
    try {
      const r = await aapi.decideCall(convId, c.approvalId, kind)
      setCall(c.approvalId, r.call)
      // Secrets the call returned (a new token, a hook key) are shown on the card once; they are not stored.
      if (r.secrets?.length) setSecrets((m) => ({ ...m, [c.approvalId]: r.secrets! }))
      if (r.status === 'ran') {
        toast.success(`${c.title}: done`, r.call.result ? { description: r.call.result } : undefined)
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
    } finally {
      setBusy(null)
      const next = continueAfter.current
      continueAfter.current = null
      if (next) void send('', { continueAfter: next })
    }
  }

  const onSubmit = (e: FormEvent) => { e.preventDefault(); void send(input) }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(input) }
  }
  const title = convId ? (conv.data?.conversation.title ?? '') : ''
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
        onOpenAutoFocus={(e) => { e.preventDefault(); textarea.current?.focus() }}>
        <header className="flex h-12 shrink-0 items-center gap-1 border-b px-3">
          <Sparkles className="size-4 shrink-0 text-brand" aria-hidden />
          <div className="min-w-0 flex-1 pl-1">
            <SheetTitle className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
              <span className="truncate">{view === 'list' ? 'Conversations' : name}</span>
              {/* TES-781: which assistant this is: the server's (outside projects) or this project's. */}
              <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px] font-normal" data-testid="assistant-scope" data-scope={scope.kind} title={instance ? 'Outside projects: help with this server, your organizations and Separe' : 'In this project: its content and settings'}>{instance ? 'Server' : 'Project'}</Badge>
              {/* TES-777: the persona it answers as, when there is a choice. */}
              {view === 'chat' && status.available && persona && personas.length > 1 && (
                <Badge variant="secondary" className="h-4 min-w-0 shrink px-1 text-[10px] font-normal" data-testid="assistant-persona" data-persona={persona.id} title={`Answers as ${persona.name}: ${persona.description}`}><span className="truncate">{persona.name}</span></Badge>
              )}
            </SheetTitle>
            <SheetDescription className={cn('truncate text-xs', view === 'chat' && title ? '' : 'sr-only')}>{view === 'chat' && title ? title : instance ? `Chat with ${name}, the AI assistant of this server. It acts with your access, and every change waits for your click.` : `Chat with ${name}, the AI assistant. It acts with your access and proposes changes for you to apply.`}</SheetDescription>
          </div>
          <Tooltip><TooltipTrigger asChild>
            <Button variant={view === 'list' ? 'secondary' : 'ghost'} size="icon-sm" aria-label="Conversations" aria-pressed={view === 'list'} onClick={() => setView(view === 'list' ? 'chat' : 'list')} data-testid="assistant-history"><History /></Button>
          </TooltipTrigger><TooltipContent>Conversations</TooltipContent></Tooltip>
          <Tooltip><TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="New conversation" onClick={newChat} disabled={streaming} data-testid="assistant-new"><MessageSquarePlus /></Button>
          </TooltipTrigger><TooltipContent>New conversation</TooltipContent></Tooltip>
          <Tooltip><TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="hidden sm:inline-flex" aria-label={state.maximized ? 'Back to the chat window' : 'Expand to a side panel'} aria-pressed={state.maximized} onClick={toggleMax} data-testid="assistant-maximize">{state.maximized ? <Minimize2 /> : <Maximize2 />}</Button>
          </TooltipTrigger><TooltipContent>{state.maximized ? 'Back to the chat window' : 'Expand to a side panel'}</TooltipContent></Tooltip>
          <Tooltip><TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Minimize" onClick={minimize} data-testid="assistant-minimize"><Minus /></Button>
          </TooltipTrigger><TooltipContent>Minimize <span className="text-muted-foreground">Esc</span></TooltipContent></Tooltip>
          <Tooltip><TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={close} data-testid="assistant-close"><X /></Button>
          </TooltipTrigger><TooltipContent>Close</TooltipContent></Tooltip>
        </header>

        {!status.available ? <SetUp status={status} /> : view === 'list' ? <ConversationList scope={scope} current={convId} onPick={pick} onNew={newChat} /> : (
          <>
            <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3" aria-live="polite" aria-busy={streaming} data-testid="assistant-messages">
              {convId && conv.isLoading && !turns.length ? <div className="space-y-3" aria-label="Loading the conversation"><Skeleton className="ml-auto h-9 w-2/3" /><Skeleton className="h-20 w-full" /></div>
                : convId && conv.error && !turns.length ? <Alert variant="destructive"><AlertCircle /><AlertTitle>Could not load the conversation</AlertTitle><AlertDescription>{describeError(conv.error).title}</AlertDescription></Alert>
                : !turns.length ? (instance
                  ? <Welcome name={name} ideas={persona?.starters.length ? persona.starters : INSTANCE_IDEAS[status.role ?? 'member']} text="It answers from the Separe documentation and works with your access. Every change waits for your click on Run." onPick={(s) => void send(s)} />
                  : <Welcome name={name} ideas={persona?.starters.length ? persona.starters : projectIdeas(status.canPropose, !!doc && withContext)} text="It works with your access and shows every step. Edits come as diffs to apply; other changes wait for your click on Run." onPick={(s) => void send(s)}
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
                        {t.role === 'user'
                          ? <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-3 py-2 text-sm whitespace-pre-wrap text-primary-foreground" data-testid="assistant-user-message">{t.content}</div>
                          : <AssistantTurn turn={t} pid={pid} ds={ds} busy={busy} pathOf={pathOf} onDecide={decide} onRequest={request} onCall={decideCall} secrets={secrets}
                              rated={t.messageId ? ratings.byMessage.get(t.messageId) ?? null : null} onRated={(v) => t.messageId && ratings.set(t.messageId, v)} />}
                      </li>
                    )})}
                  </ol>
                )}
            </div>

            <form onSubmit={onSubmit} className="shrink-0 border-t p-3">
              {withContext && (
                <div className="mb-2 flex">
                  <span className="inline-flex max-w-full items-center gap-1.5 rounded-md border bg-muted/50 py-0.5 pr-0.5 pl-2 text-xs" data-testid="assistant-context-chip" data-kind={doc ? 'document' : 'screen'} data-screen={here.screen.id}>
                    {doc ? <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : <MapPin className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
                    {doc
                      ? <span className="truncate"><span className="text-muted-foreground">{doc.typeTitle} · </span>{doc.title || 'Untitled'}</span>
                      : <span className="truncate">{here.screen.label}{(ds || here.selection) && <span className="text-muted-foreground">{ds ? ` · ${ds}` : ''}{here.selection ? ` · ${here.selection.count} selected` : ''}</span>}</span>}
                    <Button type="button" variant="ghost" size="icon-xs" className="size-5" aria-label={doc ? `Do not send “${doc.title || 'Untitled'}” and this screen as context` : `Do not send this screen (${here.screen.label}) as context`} title="Send this message without the context" onClick={() => setWithContext(false)}><X className="size-3" /></Button>
                  </span>
                </div>
              )}
              <div className="relative">
                <Textarea ref={textarea} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKey} rows={2} maxLength={status.limits.messageChars}
                  placeholder={`Ask ${name}…`} aria-label={`Message to ${name}`} className="max-h-40 min-h-16 resize-none pr-11 text-sm" data-testid="assistant-input" />
                {streaming
                  ? <Button type="button" size="icon-sm" variant="secondary" className="absolute right-2 bottom-2" aria-label="Stop" onClick={() => abort.current?.abort()}><Square className="fill-current" /></Button>
                  : <Button type="submit" size="icon-sm" className="absolute right-2 bottom-2" aria-label="Send" disabled={!input.trim()} data-testid="assistant-send"><ArrowUp /></Button>}
              </div>
              <div className="mt-1.5 flex items-center gap-2 text-[11px] text-muted-foreground">
                {persona && <PersonaPicker personas={personas} value={persona.id} onChange={(id) => setPicked(id === (live ?? conv.data?.conversation.persona ?? null) ? null : id)} disabled={streaming} />}
                <span className="truncate">{instance ? 'Nothing changes until you run it.' : status.canPropose ? 'Nothing changes until you apply or run it.' : 'Read-only: you cannot write in this dataset.'}</span>
                {totals && (totals.inputTokens + totals.outputTokens > 0) && <span className="ml-auto shrink-0 tabular-nums" data-testid="assistant-totals" title="Tokens and cost of this conversation">{totalsLabel(totals)}</span>}
              </div>
            </form>
          </>
        )}
      </SheetContent>
    </Sheet>
    </>
  )
}

const projectIdeas = (canPropose: boolean, hasDoc: boolean) => hasDoc
  ? ['Summarize this document', ...(canPropose ? ['Suggest a better title', 'Write a meta description for this page'] : ['What could be improved here?'])]
  : ['Which documents changed this week?', 'Find posts without a description', ...(canPropose ? ['Draft a post announcing our next release'] : [])]
/** TES-781: first questions outside projects, by the person's role on the server. */
const INSTANCE_IDEAS: Record<NonNullable<AssistantStatus['role']>, string[]> = {
  instance_admin: ['Is my server healthy?', 'Are my backups set up?', 'How do I upgrade Separe?'],
  organization_admin: ['Who are the members of my organization?', 'How do I invite someone?', 'Which modules are on for my organization?'],
  member: ['Which projects can I open?', 'How do I connect an AI agent?', 'What can I do in Separe?'],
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
        {ideas.map((s) => <Button key={s} type="button" variant="outline" size="sm" className="h-auto py-1 text-xs whitespace-normal" onClick={() => onPick(s)}>{s}</Button>)}
      </div>
      {note && <p className="text-[11px] text-muted-foreground" data-testid="assistant-server-note">{note}</p>}
    </div>
  )
}

/**
 * TES-781: outside projects an instance admin sees the assistant before the server has a model: how to set one up
 * (Server admin › AI). Everyone else sees no assistant until then.
 */
function SetUp({ status }: { status: AssistantStatus }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-8 text-center" data-testid="assistant-setup">
      <div className="flex size-10 items-center justify-center rounded-full bg-brand/10"><Sparkles className="size-5 text-brand" /></div>
      <div>
        <p className="text-sm font-medium">Set up a model for the assistant</p>
        <p className="mt-1 text-xs text-muted-foreground">{(status.reason?.message ?? 'This server has no language model yet').replace(/\.?$/, '.')} Add a provider and its key in Server admin › AI; the assistant then helps everyone with the server, their organizations and Separe.</p>
      </div>
      <Button asChild size="sm"><Link to="/instance/ai/providers" onClick={() => assistantStore.set((s) => ({ ...s, minimized: true }))}>Open Server admin › AI</Link></Button>
    </div>
  )
}

function AssistantTurn({ turn: t, pid, ds, busy, pathOf, onDecide, onRequest, onCall, secrets, rated, onRated }: { turn: Turn; pid: string; ds: string; busy: { id: string; kind: 'apply' | 'discard' | 'request' | 'run' | 'cancel' } | null; pathOf: (p: Proposal) => string; onDecide: (p: Proposal, k: 'apply' | 'discard', o?: { force?: boolean }) => void; onRequest: (p: Proposal) => void; onCall: (c: HeldCall, k: 'run' | 'cancel') => void; secrets: Record<string, { path: string; value: string }[]>; rated: FeedbackValue | null; onRated: (v: FeedbackValue | null) => void }) {
  const running = t.steps.some((s) => s.status === 'running')
  return (
    <div className="space-y-2" data-testid="assistant-answer">
      {t.context && <ContextMarker note={t.context} />}
      {(t.steps.length > 0 || (!!t.runId && !t.streaming)) && <Steps steps={t.steps} running={running} runId={t.streaming ? null : t.runId ?? null} summary={t.streaming ? null : t.runSummary ?? null} pid={pid} />}
      {t.content ? <AssistantMarkdown text={t.content} pid={pid} ds={ds} citations={t.citations} />
        : t.streaming && !running ? <div className="flex items-center gap-2 text-xs text-muted-foreground" role="status"><Loader2 className="size-3.5 animate-spin" />Thinking…</div> : null}
      {t.proposals.map((pr) => pr.kind === 'schema' && pr.schema
        ? <SchemaProposalCard key={pr.id} proposal={{ ...pr, schema: pr.schema }} href={pathOf(pr)} tasksHref={`/p/${pid}/${pr.dataset}/tasks?tab=agents`} busy={busy?.id === pr.id && busy.kind !== 'run' && busy.kind !== 'cancel' ? busy.kind : null} onApply={(o) => onDecide(pr, 'apply', o)} onDiscard={() => onDecide(pr, 'discard')} onRequest={() => onRequest(pr)} />
        : <ProposalCard key={pr.id} proposal={pr} href={pathOf(pr)} readOnly={false} busy={busy?.id === pr.id && (busy.kind === 'apply' || busy.kind === 'discard') ? busy.kind : null} onApply={() => onDecide(pr, 'apply')} onDiscard={() => onDecide(pr, 'discard')} />)}
      {t.steps.filter((s) => s.held).map((s) => (
        <CallCard key={s.held!.approvalId} call={s.held!} secrets={secrets[s.held!.approvalId]} busy={busy?.id === s.held!.approvalId && (busy.kind === 'run' || busy.kind === 'cancel') ? busy.kind : null}
          onRun={() => onCall(s.held!, 'run')} onCancel={() => onCall(s.held!, 'cancel')} />
      ))}
      {t.citations.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5" aria-label="Sources">
          <span className="text-[11px] text-muted-foreground">Sources</span>
          {t.citations.map((c) => (
            <Link key={`${c.dataset}/${c.id}`} to={citationPath(c)} title={c.breadcrumb?.length ? [...c.breadcrumb, c.title].join(' › ') : undefined} className="inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] hover:bg-muted" data-testid="assistant-citation">
              <FileText className="size-3 shrink-0" aria-hidden /><span className="truncate">{c.title}</span>
            </Link>
          ))}
        </div>
      )}
      {t.error && (
        <Alert variant="destructive" className="py-2"><AlertCircle /><AlertTitle className="text-sm">{t.error.message}</AlertTitle>{t.error.hint && <AlertDescription className="text-xs">{t.error.hint}</AlertDescription>}</Alert>
      )}
      {!t.streaming && ((t.messageId && t.content && pid) || (t.usage && t.usage.inputTokens + t.usage.outputTokens > 0)) && (
        <div className="flex min-w-0 items-center gap-2">
          {t.messageId && t.content && pid && <AnswerFeedback pid={pid} target={{ messageId: t.messageId }} value={rated} onChange={onRated} className="-ml-1" />}
          {t.usage && (t.usage.inputTokens + t.usage.outputTokens > 0) && <div className="text-[10px] text-muted-foreground/80 tabular-nums">{totalsLabel(t.usage)}</div>}
        </div>
      )}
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
 * The steps of an answer, collapsed by default. While it streams: the tool calls as they run. Once the turn is done
 * (TES-551): the run's durable steps from GET …/ai/runs/:id (model calls and tool calls, with status, time and result
 * size), loaded when opened; the streamed list stays as the fallback when the run cannot be read.
 */
function Steps({ steps, running, runId, summary, pid }: { steps: Step[]; running: boolean; runId: string | null; summary: RunSummary | null; pid: string }) {
  const [open, setOpen] = useState(false)
  const run = useQuery({ queryKey: instructionKeys.run(pid, runId ?? ''), queryFn: () => runsApi(pid).get(runId!), enabled: open && !!runId && !!pid, retry: false, staleTime: 60_000 })
  const durable = run.data?.steps ?? null
  // The summary comes with the answer (the done event, or the stored message), so the line reads the same collapsed.
  const errors = durable ? durable.filter((s) => s.status === 'error').length : summary ? summary.failed : steps.filter((s) => s.status === 'error').length
  const last = steps[steps.length - 1]
  const models = durable ? durable.filter((s) => s.kind === 'model').length : summary?.modelCalls ?? 0
  const tools = durable ? durable.filter((s) => s.kind === 'tool').length : summary ? summary.toolCalls : steps.length
  const ms = run.data?.run.startedAt && run.data.run.finishedAt ? Date.parse(run.data.run.finishedAt) - Date.parse(run.data.run.startedAt) : summary?.ms ?? null
  const label = running ? `${stepLabel(last)}…`
    : durable || summary ? [`${models} model call${models === 1 ? '' : 's'}`, `${tools} tool${tools === 1 ? '' : 's'}`, ms !== null ? duration(ms) : null].filter(Boolean).join(' · ')
    : tools ? `${tools} step${tools === 1 ? '' : 's'}` : 'Steps'
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <button type="button" className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-xs text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" data-testid="assistant-steps" aria-label={`${open ? 'Hide' : 'Show'} the steps: ${label}`}>
          <ChevronRight className={cn('size-3.5 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />
          {running ? <Loader2 className="size-3.5 shrink-0 animate-spin" /> : <Wrench className="size-3.5 shrink-0" aria-hidden />}
          <span className="truncate">{label}{errors ? ` · ${errors} failed` : ''}</span>
          {open && run.isFetching && <Loader2 className="ml-auto size-3 shrink-0 animate-spin" aria-label="Loading the run" />}
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {durable ? (
          <ol className="mt-1 ml-2.5 space-y-1 border-l pl-3" aria-label="Run steps" data-testid="assistant-run" data-run={runId ?? undefined} data-status={run.data!.run.status}>
            {durable.map((s) => <RunStepRow key={s.seq} s={s} />)}
            {run.data!.run.error && <li className="text-xs text-destructive">{run.data!.run.error.message}</li>}
          </ol>
        ) : (
          <ol className="mt-1 ml-2.5 space-y-1 border-l pl-3">
            {steps.map((s) => (
              <li key={s.id} className="min-w-0 text-xs" data-testid="assistant-step" data-kind="tool">
                <div className="flex items-center gap-1.5">
                  <StepIcon status={s.status} />
                  <span className="font-medium">{stepLabel(s)}</span>
                  {s.summary && <span className="truncate text-muted-foreground">· {s.summary}</span>}
                </div>
                {s.args && <code className="mt-0.5 block truncate font-mono text-[10px] text-muted-foreground" title={s.args}>{s.args}</code>}
              </li>
            ))}
            {run.error && <li className="text-[11px] text-muted-foreground">The run’s details could not be loaded.</li>}
          </ol>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}

function StepIcon({ status }: { status: string }) {
  if (status === 'running') return <Loader2 className="size-3 shrink-0 animate-spin" aria-label="Running" />
  if (status === 'ok') return <Check className="size-3 shrink-0 text-emerald-600" aria-label="Done" />
  if (status === 'skipped' || status === 'held') return <CircleSlash className="size-3 shrink-0 text-muted-foreground" aria-label={status === 'held' ? 'Waiting for a person' : 'Skipped'} />
  return <AlertCircle className="size-3 shrink-0 text-destructive" aria-label="Failed" />
}

const duration = (ms: number) => (ms < 1000 ? `${Math.max(0, ms)} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`)

function RunStepRow({ s }: { s: AiRunStep }) {
  const ms = s.finishedAt ? Date.parse(s.finishedAt) - Date.parse(s.startedAt) : null
  const name = s.kind === 'model' ? 'Model call' : s.kind === 'compaction' ? (s.name === 'clear_tool_results' ? 'Cleared old tool results' : 'Summarized earlier messages')
    : s.kind === 'note' && s.name === 'tainted' ? 'Read untrusted input' : TOOL_LABEL[s.name] ?? s.name
  return (
    <li className="min-w-0 text-xs" data-testid="assistant-step" data-kind={s.kind} data-status={s.status}>
      <div className="flex min-w-0 items-center gap-1.5">
        <StepIcon status={s.status} />
        {s.kind === 'model' && <BrainCircuit className="size-3 shrink-0 text-muted-foreground" aria-hidden />}
        <span className="shrink-0 font-medium">{name}</span>
        {s.kind === 'model' && s.name && <span className="min-w-0 truncate font-mono text-[10px] text-muted-foreground">{s.name}</span>}
        <span className="ml-auto shrink-0 pl-2 text-[10px] text-muted-foreground tabular-nums">{[s.resultChars !== null ? `${s.resultChars.toLocaleString('en')} chars` : null, ms !== null ? duration(ms) : null].filter(Boolean).join(' · ')}</span>
      </div>
      {s.kind !== 'model' && s.argsSummary && <code className="mt-0.5 block truncate font-mono text-[10px] text-muted-foreground" title={s.argsSummary}>{s.argsSummary}</code>}
      {s.error && <span className="mt-0.5 block text-[10px] text-destructive">{s.error}</span>}
    </li>
  )
}

function ConversationList({ scope, current, onPick, onNew }: { scope: AssistantScope; current: string | null; onPick: (id: string) => void; onNew: () => void }) {
  const sid = scopeId(scope)
  const qc = useQueryClient()
  const aapi = assistantApi(scope)
  const list = useQuery({ queryKey: assistantKeys.list(sid), queryFn: () => aapi.conversations(), staleTime: 15_000 })
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null)
  const remove = async (c: Conversation) => {
    if (!(await confirmDialog({ title: 'Delete this conversation?', description: `“${c.title}” and its messages are deleted. Changes you applied stay in the drafts.`, confirmLabel: 'Delete', destructive: true }))) return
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
  if (list.isLoading) return <div className="space-y-2 p-3" aria-label="Loading conversations">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
  if (list.error) return <div className="p-3"><Alert variant="destructive"><AlertCircle /><AlertTitle>Could not load conversations</AlertTitle><AlertDescription>{describeError(list.error).title}</AlertDescription></Alert></div>
  const rows = list.data?.conversations ?? []
  if (!rows.length) return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center" data-testid="assistant-list-empty">
      <History className="size-5 text-muted-foreground" />
      <p className="text-sm font-medium">No conversations yet</p>
      <p className="text-xs text-muted-foreground">Your conversations are private to you and kept while you use them.</p>
      <Button size="sm" variant="outline" onClick={onNew}><MessageSquarePlus />New conversation</Button>
    </div>
  )
  return (
    <ul className="min-h-0 flex-1 divide-y overflow-y-auto" data-testid="assistant-conversations">
      {rows.map((c) => (
        <li key={c.id} className={cn('group flex items-center gap-1 px-2 py-1.5', c.id === current && 'bg-muted/60')}>
          {editing?.id === c.id ? (
            <form className="flex flex-1 items-center gap-1" onSubmit={(e) => { e.preventDefault(); void rename() }}>
              <Input autoFocus value={editing.title} maxLength={200} aria-label="Conversation title" className="h-8 text-sm" onChange={(e) => setEditing({ id: c.id, title: e.target.value })} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setEditing(null) } }} />
              <Button type="submit" size="icon-sm" variant="ghost" aria-label="Save title"><Check /></Button>
            </form>
          ) : (
            <>
              <button type="button" onClick={() => onPick(c.id)} className="min-w-0 flex-1 rounded-md px-1.5 py-1 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" aria-current={c.id === current || undefined}>
                <span className="block truncate text-sm">{c.title}</span>
                <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span>{new Date(c.updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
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
  )
}
