// The chat of the assistant: one conversation's state and everything a person can do in it (send, stop, send again, apply
// and undo changes, run held calls, remember), shared by the side panel (AssistantPanel) and Craft (screens/craft/CraftScreen). The
// surface decides where the conversation is kept (`conversationId`, `setConversation`) and what goes along with a
// message (`here`, `doc`, `run`); the messages, the composer and the cards take the returned `chat`.
// TES-551 (W-G2): proposals live in the one proposal store: a second Apply (409 proposal_decided, another tab) shows the
// outcome the store has, an expired one (410 proposal_expired) says so.
// 2026-11-24 (assistant tools): a call that changes something waits as a card until the person clicks Run (it runs once,
// with their access) or Cancel.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { confirmDialog } from '@/components/app/confirm'
import { useMyFeedback } from '@/components/ai/AnswerFeedback'
import { preferencesKey } from '@/lib/ai-memory'
import { ApiError, describeError } from '@/lib/api'
import { applyAllOf, type CraftPlan } from '@/lib/craft'
import { assistantApi, assistantDocStore, assistantKeys, plainResult, scopeId, streamTurn, type AssistantMode, type AssistantRunRef, type AssistantScope, type AssistantStatus, type AssistantSurface, type Attachment, type Citation, type ContextNote, type DocContext, type HeldCall, type MemoryCard, type MemoryTarget, type Message, type Proposal, type RunSummary, type Step, type Totals } from '@/lib/assistant'
import { contextChips, contextPayload, type AssistantLocation, type ContextKind } from '@/lib/assistant-context'
import { isAbort, STOPPED_CODES, type TurnError, type TurnErrorWho } from '@/lib/assistant-errors'
import { useAuth } from '@/lib/auth'
import { instructionKeys } from '@/lib/instructions'
import { useOptionalProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { toastError } from '@/lib/toast'
import { useAttachments } from './Attachments'

export interface Turn {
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

/** What "Remember" needs from the chat (TES-770). */
export interface MemoryActions {
  busy: string | null; can: boolean
  save: (t: Turn, stepId: string | null, target: MemoryTarget | 'dismiss', text?: { title: string; body: string }) => Promise<void>
  undo: (t: Turn, stepId: string | null, card: MemoryCard) => Promise<void>
  start: (t: Turn) => void
  view: (c: MemoryCard) => MemoryCard
}
const NO_TURNS: Turn[] = []
/** The card whose decision is on its way. */
export type Busy = { id: string; kind: 'apply' | 'discard' | 'request' | 'undo' | 'run' | 'cancel' }

export interface ChatOptions {
  status: AssistantStatus
  scope: AssistantScope
  /** The conversation on screen; null: a new one, stored with its first message. */
  conversationId: string | null
  /** Another conversation is on screen: the new one was stored, a new chat started, or this one is gone. */
  setConversation: (id: string | null) => void
  /** Where the person is, sent with every message (a removable chip per part); null: nothing is. */
  here: AssistantLocation | null
  /** The open document: sent along, saved before a change to it, loaded again after one. */
  doc: DocContext | null
  /** TES-770: "Continue in chat": the run the messages are about. */
  run?: AssistantRunRef | null
  /** TES-1000: the screen the conversation belongs to. Craft keeps the conversation in the address, so it can change at any time (Back, a link). */
  surface?: AssistantSurface
}
export type Chat = ReturnType<typeof useAssistantChat>

export function useAssistantChat({ status, scope, conversationId: convId, setConversation, here, doc, run: aboutRun = null, surface = 'assistant' }: ChatOptions) {
  // TES-781: a project's assistant, or the one outside projects (the instance scope: no dataset, documents, proposals,
  // ratings or run pages; its tools follow the person's role on the server).
  const instance = scope.kind === 'instance'
  const pid = scope.kind === 'project' ? scope.pid : ''
  const ds = scope.kind === 'project' ? scope.ds : ''
  const sid = scopeId(scope)
  const { me } = useAuth()
  const qc = useQueryClient()
  const aapi = useMemo(() => assistantApi(scope, surface), [scope, surface])
  const [turns, setTurns] = useState<Turn[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [totals, setTotals] = useState<Totals | null>(null)
  // TES-770: the context chips (the open document, the selection, the screen); a removed one is not sent.
  const [removed, setRemoved] = useState<ReadonlySet<ContextKind>>(new Set())
  const ctxDoc = doc && !instance ? { id: doc.id, typeTitle: doc.typeTitle, title: doc.title } : null
  const chips = contextChips(here, ctxDoc).filter((c) => !removed.has(c.kind))
  const removeChip = (k: ContextKind) => { setRemoved((r) => new Set([...r, k])); focus() }
  const [secrets, setSecrets] = useState<Record<string, { path: string; value: string }[]>>({})
  const continueAfter = useRef<string | null>(null)
  const [busy, setBusy] = useState<Busy | null>(null)
  const abort = useRef<AbortController | null>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const ratings = useMyFeedback(pid, instance ? null : convId) // ratings belong to a project's AI (Settings › AI)
  // TES-777: the persona. `picked`: chosen here and not sent yet; `live`: what the last answer of this conversation used.
  const personas = useMemo(() => status.personas ?? [], [status.personas])
  const [picked, setPicked] = useState<string | null>(null)
  const [live, setLive] = useState<string | null>(null)
  // TES-945: Ask or Do it. Kept on the conversation; a new one starts with Ask, and its first message carries the choice.
  const [modePick, setModePick] = useState<AssistantMode | null>(null)
  // TES-770: the chat read outside content (a file, a submission): "Remember" then saves for you, or suggests.
  const [tainted, setTainted] = useState(false)
  // TES-1000: Craft's plan, and the answer whose waiting changes are being applied one after the other.
  const [plan, setPlan] = useState<CraftPlan | null>(null)
  const [applyingAll, setApplyingAll] = useState<{ key: string; done: number; total: number } | null>(null)
  const files = useAttachments(aapi, status.attachments)
  // TES-934: no answers now (the AI budget, no model): the chat stays to read, a note takes the composer's place. A
  // reply that is still coming keeps its Stop button.
  const paused = !streaming && !status.available ? status.paused ?? null : null
  const project = useOptionalProject()
  const [memBusy, setMemBusy] = useState<string | null>(null)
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
  const shown = useRef(convId) // the conversation on screen when a decision comes back
  shown.current = convId
  // TES-1000: the address went to another conversation: an answer that still comes belongs to the one before, and so do
  // the persona and the mode picked there. (The panel changes conversations with pick and newChat.)
  useEffect(() => {
    if (surface !== 'craft' || loadedFor.current === convId) return
    abort.current?.abort()
    continueAfter.current = null
    setPicked(null); setLive(null); setModePick(null)
  }, [convId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!convId) { if (!streaming) { setTurns([]); setTotals(null); setTainted(false); setPlan(null); loadedFor.current = null } return }
    if (conv.data && loadedFor.current !== convId && !streaming) {
      loadedFor.current = convId
      setTurns(conv.data.messages.filter((m) => !fromSepare(m)).map(fromMessage))
      setTotals(conv.data.conversation)
      setTainted(!!conv.data.conversation.tainted)
      setPlan(conv.data.conversation.plan ?? null)
    }
  }, [convId, conv.data, streaming])
  const herePath = here?.path?.split('?')[0]
  useEffect(() => { setRemoved(new Set()) }, [doc?.id, herePath])
  useEffect(() => () => abort.current?.abort(), [])
  // A remembered conversation that no longer exists (deleted, or retention removed it) starts a new chat. Craft's is an
  // address somebody opened: its screen says that it is not there.
  useEffect(() => {
    if (surface !== 'craft' && conv.error instanceof ApiError && conv.error.status === 404) { loadedFor.current = null; setConversation(null) }
  }, [conv.error]) // eslint-disable-line react-hooks/exhaustive-deps
  const focus = () => { setTimeout(() => textarea.current?.focus(), 0) }
  const newChat = () => { const at = document.activeElement; abort.current?.abort(); loadedFor.current = null; setConversation(null); setTurns([]); setTotals(null); setTainted(false); setPicked(null); setLive(null); setModePick(null); 
    // Unless the person is somewhere else already (a control under the message box).
    setTimeout(() => { const now = document.activeElement; if (!now || now === at || now === document.body) textarea.current?.focus() }, 0)
  }
  const pick = (id: string) => { loadedFor.current = null; setConversation(id); setPicked(null); setLive(null); setModePick(null); focus() }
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
    setStreaming(true)
    const ac = new AbortController()
    abort.current = ac
    setTurns((ts) => [...ts, ...(o.continueAfter ? [] : [{ key: `u${Date.now()}`, role: 'user' as const, content: message, steps: [], proposals: [], citations: [], persona: personaId, attachments: sentFiles }]),
      { key: `a${Date.now()}`, role: 'assistant', content: '', steps: [], proposals: [], citations: [], streaming: true }])
    let current = convId
    let wrote = false // TES-945: Do it changed something the Studio shows
    try {
      if (mode === 'do' && doc) await doc.flush() // the assistant then works on what the person typed
      await streamTurn(scope, { message, conversationId: convId, ...contextPayload(here, ctxDoc, removed), ...(o.continueAfter ? { continueAfter: o.continueAfter } : {}), ...(picked ? { persona: picked } : {}), ...(!convId && mode === 'do' ? { mode } : {}), ...(surface === 'craft' ? { surface } : {}), ...(sentFiles.length ? { attachments: sentFiles.map((a) => a.id) } : {}), ...(aboutRun && !instance ? { run: { kind: aboutRun.kind, id: aboutRun.id } } : {}) }, (e) => {
        if (e.type === 'conversation') {
          current = e.id; loadedFor.current = e.id
          if (e.created) setConversation(e.id)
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
        else if (e.type === 'plan') setPlan(e.plan)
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
      focus()
    }
  }

  /** The assistant changed something: every screen that shows it reloads (all but the chat itself), and the open document. */
  const refreshAll = async () => {
    await qc.invalidateQueries({ predicate: (q) => !String(q.queryKey[0] ?? '').startsWith('assistant-') })
    await assistantDocStore.get()?.reload()
  }
  // TES-945: a change applied while an answer still came: the assistant goes on when that answer ends.
  useEffect(() => {
    if (streaming || !continueAfter.current || busy || applyingAll) return
    const next = continueAfter.current
    continueAfter.current = null
    void send('', { continueAfter: next })
  }, [streaming, busy, applyingAll]) // eslint-disable-line react-hooks/exhaustive-deps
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
  /** Resolves to whether it went through (Apply all stops at the first that did not); `quiet`: without the toast of a success. */
  const decide = async (pr: Proposal, kind: 'apply' | 'discard', { quiet, ...o }: { force?: boolean; paths?: string[]; quiet?: boolean } = {}): Promise<boolean> => {
    if (!convId) return false
    setBusy({ id: pr.id, kind })
    try {
      const sameDoc = doc && doc.id === pr.documentId
      if (kind === 'apply' && sameDoc && !(await doc.flush())) throw new Error('Save your changes first (the draft could not be saved).')
      const r = await aapi.decide(pr.dataset, convId, pr.id, kind, o)
      setProposal(pr.id, r.status, r.appliedPaths)
      if (kind === 'apply' && pr.kind === 'schema') {
        // TES-456: the schema changed: every screen that reads it (the editor, the schema screen, the type builder) reloads.
        if (!quiet) toast.success('Schema updated', { description: `${pr.title}${r.schemaVersion ? ` · schema version ${r.schemaVersion}` : ''}` })
        await qc.invalidateQueries({ queryKey: qk.schema(pid) })
        for (const k of ['docs', 'issues', 'overview', 'schema-code', 'integrity']) qc.invalidateQueries({ queryKey: [k, pid] })
        // TES-945: the card says what was made, and the assistant finishes the task (once).
        if (r.outcome) { patchProposal(pr.id, { outcome: r.outcome }); if (shown.current === convId) continueAfter.current = pr.id }
      } else if (kind === 'apply') {
        const n = r.appliedPaths?.length ?? pr.changes.length
        if (!quiet) toast.success('Applied to the draft', { description: `${pr.title}: ${n === pr.changes.length ? '' : `${n} of `}${pr.changes.length} field${pr.changes.length === 1 ? '' : 's'}` })
        if (sameDoc) await doc.reload()
        qc.invalidateQueries({ queryKey: ['docs', pid, ds] })
      }
      return true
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
        return outcome === 'applied' && kind === 'apply'
      } else {
        const d = describeError(err)
        toast.error(d.title, { description: d.description })
      }
      return false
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
  const decideCall = async (c: HeldCall, kind: 'run' | 'cancel', quiet = false): Promise<boolean> => {
    if (!convId) return false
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
        if (!quiet) toast.success(`${c.title}: done`, said && said !== 'Done' ? { description: said } : undefined)
        // The call may have changed anything the Studio shows: documents, releases, notes, comments, settings.
        await qc.invalidateQueries({ predicate: (q) => !String(q.queryKey[0] ?? '').startsWith('assistant-') })
        if (doc) await doc.reload()
      } else if (r.status === 'failed') toast.error(`${c.title} failed`, { description: r.error?.message })
      // After Run the assistant goes on with the outcome (once), so the person reads the answer without typing. After
      // Cancel it does not: the person says what next.
      if (r.status !== 'cancelled' && shown.current === convId) continueAfter.current = c.approvalId
      return r.status !== 'failed'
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
      return false
    } finally { setBusy(null) } // then the assistant goes on (the effect on continueAfter)
  }
  /** TES-1000: Apply all: the waiting changes of one answer that need no look of their own, in order, until one does not go through. */
  const applyAll = async (t: Turn) => {
    const { items } = applyAllOf(t, tainted)
    if (!convId || applyingAll || !items.length) return
    let done = 0
    setApplyingAll({ key: t.key, done, total: items.length })
    try {
      for (const x of items) {
        if (!(x.kind === 'proposal' ? await decide(x.proposal, 'apply', { quiet: true }) : await decideCall(x.call, 'run', true))) break
        setApplyingAll({ key: t.key, done: ++done, total: items.length })
      }
    } finally { setApplyingAll(null) }
    const left = items.length - done
    if (!left) toast.success(`${done} change${done === 1 ? '' : 's'} applied`)
    else if (left > 1) toast.info(`Stopped after ${done} of ${items.length} changes`, { description: `${left - 1 === 1 ? 'The one after it still waits' : `The ${left - 1} after it still wait`} for you.` })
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

  const title = convId ? (conv.data?.conversation.title ?? '') : ''
  // TES-1000: another conversation is in the address and its messages are still on their way: the ones here are not its.
  const stale = surface === 'craft' && loadedFor.current !== convId && !streaming
  return {
    status, scope, surface, instance, pid, ds, api: aapi, conversationId: convId, title, turns: stale ? NO_TURNS : turns, input, setInput, textarea, focus, streaming, stop: () => abort.current?.abort(), send, retry, newChat, pick,
    /** TES-1000: a conversation of somebody else (an admin reads it), or one that lives in the side panel. */
    readOnly: !!convId && !!conv.data?.readOnly, elsewhere: surface === 'craft' && !!convId && !!conv.data && (conv.data.conversation.surface ?? 'assistant') !== 'craft',
    plan: stale ? null : plan, tainted, applyAll, applyingAll,
    loading: !!convId && (conv.isLoading || (stale && !conv.error)), loadError: convId ? conv.error : null, reload: () => conv.refetch(), totals, paused, files,
    chips, removed, removeChip, screenId: here?.screen.id, aboutRun: instance ? null : aboutRun,
    personas, persona, personaName, pickPersona: (id: string) => setPicked(id === (live ?? conv.data?.conversation.persona ?? null) ? null : id), mode, setMode,
    busy, decide, request, undo, decideCall, appliesFirst, secrets, memory, ratings, errorWho,
  }
}
