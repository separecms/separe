// TES-1000: Craft, the full screen for longer work with the AI: the person's conversations on the left, one reading
// column with a large message box in the middle, the plan and the changes on the right. The chat is the assistant's
// (components/assistant: one hook, the same messages, cards and message box); what is Craft's own is this layout, the
// conversation in the address and the way in (starters that fit the project). Two scopes: a project, and the server
// outside every project (InstanceShell). While it is open the side panel is away (craftStore, AssistantHost).
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useParams } from 'react-router'
import { ArrowRight, Hammer, MessageCircleOff, MoreHorizontal, SquarePen, WandSparkles } from 'lucide-react'
import { liveLine } from '@/components/assistant/AnswerTurn'
import { ChatMessages, COLUMN } from '@/components/assistant/ChatMessages'
import { LiveStatus, PausedEmpty, PausedNote, SetUp } from '@/components/assistant/ChatStates'
import { Composer } from '@/components/assistant/Composer'
import { ConversationList } from '@/components/assistant/ConversationList'
import { SaveAsActionDialog } from '@/components/assistant/SaveAsAction'
import { useAssistantChat } from '@/components/assistant/useAssistantChat'
import { EmptyState, ErrorState } from '@/components/app/common'
import { ModuleOff } from '@/components/app/ModuleOff'
import { Notice } from '@/components/app/Notice'
import { PanelToggle } from '@/components/app/PanelToggle'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ApiError } from '@/lib/api'
import { assistantApi, assistantKeys, assistantShown, craftStore, draftInCraft, INSTANCE_SCOPE, scopeId, useAssistantScope, useAssistantStatus, type AssistantScope, type AssistantStatus } from '@/lib/assistant'
import { craftPath } from '@/lib/assistant-craft'
import { craftStarters, type CraftContext } from '@/lib/assistant-suggestions'
import { useAuth } from '@/lib/auth'
import { changesOf, planProgress, projectCreated, type CraftChange } from '@/lib/craft'
import { storage, useMediaQuery, useStoredState } from '@/lib/hooks'
import { useOptionalProject } from '@/lib/project'
import { toastError } from '@/lib/toast'
import { useUnsavedChangesGuard } from '@/lib/unsaved-guard'
import { InstanceShell } from '@/screens/identity/Shell'
import { CraftPane } from './CraftPane'

/** Craft in a project (the tool's route). */
export function CraftPage() {
  return <CraftScreen scope={useAssistantScope()} />
}

/** Craft outside projects: this server, its organizations, a new project. */
export function CraftOutsidePage() {
  return <InstanceShell bare><div className="h-[calc(100svh-3rem)] bg-background"><CraftScreen scope={INSTANCE_SCOPE} /></div></InstanceShell>
}

const Centered = ({ children }: { children: ReactNode }) => <div className="flex h-full items-center justify-center overflow-y-auto p-6">{children}</div>

function CraftScreen({ scope }: { scope: AssistantScope }) {
  const status = useAssistantStatus(scope, true, 'craft')
  if (status.error instanceof ApiError && status.error.code === 'module_disabled') return <Centered><ModuleOff module="craft" /></Centered>
  if (status.error) return <Centered><ErrorState title="Craft could not be loaded" error={status.error} onRetry={() => status.refetch()} /></Centered>
  if (!status.data) {
    return (
      <div className="flex h-full items-center px-6" aria-busy="true" aria-label="Loading Craft"><div className={`${COLUMN} space-y-5`}><Skeleton className="mx-auto h-9 w-2/3" /><Skeleton className="h-32 w-full rounded-2xl" /></div></div>
    )
  }
  const { reason } = status.data
  const shown: boolean = assistantShown(status.data)
  if (!shown) {
    if (reason?.code === 'module_disabled') return <Centered><ModuleOff module="craft" /></Centered>
    return <Centered><EmptyState icon={Hammer} title="Craft is not available to you here" data-testid="craft-unavailable">{reason ? [reason.message, reason.hint].filter(Boolean).join('. ') : 'Ask an admin of this project for access to AI.'}</EmptyState></Centered>
  }
  return <CraftChat key={scopeId(scope)} scope={scope} status={status.data} />
}

function CraftChat({ scope, status }: { scope: AssistantScope; status: AssistantStatus }) {
  const conversationId = useParams().conversationId ?? null
  const navigate = useNavigate()
  const project = useOptionalProject()
  const chat = useAssistantChat({ status, scope, conversationId, setConversation: (id) => navigate(craftPath(scope, id), { replace: true }), here: null, doc: null, surface: 'craft' })
  const { turns, streaming, paused, title } = chat
  const canSaveAction = scope.kind === 'project' && !!project?.can('content:write')
  const [saveAsAction, setSaveAsAction] = useState(false)

  // The side panel gives way, and what would open it (Ask, ⌘J, ⌘K) lands in this message box.
  const { draft, focus } = craftStore.use()
  useEffect(() => { craftStore.set((s) => ({ ...s, open: true })); return () => craftStore.set((s) => ({ ...s, open: false })) }, [])
  useEffect(() => {
    if (draft && (!draft.scope || draft.scope === scopeId(scope))) {
      chat.setInput((v) => (v.trim() ? `${v.trimEnd()}\n${draft.text}` : draft.text))
      craftStore.set((s) => ({ ...s, draft: undefined }))
    }
    chat.focus()
  }, [draft, focus]) // eslint-disable-line react-hooks/exhaustive-deps

  useUnsavedChangesGuard(streaming, 'Craft is still working on the answer. It stops when you leave. What it made until then is kept.', { title: 'Leave while Craft is working?' })
  // Esc stops the answer; an open menu or dialog and a recording (useVoice) take it first.
  useEffect(() => {
    if (!streaming) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('[role=dialog],[role=alertdialog],[role=menu],[role=listbox]')) { e.preventDefault(); chat.stop() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [streaming]) // eslint-disable-line react-hooks/exhaustive-deps

  const fresh = !conversationId && !turns.length
  // The message box moves from the middle to the bottom with the first message: the keyboard stays in it.
  useEffect(() => { chat.focus() }, [fresh, conversationId]) // eslint-disable-line react-hooks/exhaustive-deps

  // The panes: the person's choice is kept in this browser. Without one the list makes room for the plan on a small screen.
  const changes = useMemo(() => changesOf(turns), [turns])
  const plan = chat.plan?.steps.length ? chat.plan : null
  const filled = !!plan || changes.length > 0
  const [paneWanted, setPaneWanted] = useStoredState('craft.pane', true)
  const paneOpen = filled && paneWanted
  const roomy = useMediaQuery('(min-width: 1440px)')
  const [listWanted, setListWanted] = useStoredState<boolean | null>('craft.list', null)
  const listOpen = listWanted ?? (roomy || !paneOpen)
  const hrefOf = (c: CraftChange) => (c.to && scope.kind === 'project' ? `/p/${scope.pid}/${c.to.dataset ?? scope.ds}/${c.to.segments.map(encodeURIComponent).join('/')}` : null)
  const waiting = changes.filter((c) => c.state === 'waiting').length
  const paneLabel = plan ? `Plan ${planProgress(plan).done}/${plan.steps.length}` : 'Changes'

  const newChat = () => { navigate(craftPath(scope)); chat.focus() }
  const missing = chat.loadError instanceof ApiError && chat.loadError.status === 404
  const live = streaming ? liveLine(turns.at(-1)) ?? 'Writing the answer' : turns.at(-1)?.role === 'assistant' && turns.at(-1)?.usage ? `The answer is ready${waiting ? `. ${waiting} change${waiting === 1 ? ' waits' : 's wait'} for you` : ''}` : null

  const foot = paused ? (paused.reason === 'model' && paused.canChange && !turns.length ? null : <PausedNote page pause={paused} name={status.name} pid={chat.pid || null} />)
    : chat.readOnly ? <Notice tone="info" size="sm" data-testid="craft-read-only">This is another person's conversation. You can read it; only they can continue it.</Notice>
    : chat.elsewhere ? <MoveHere scope={scope} id={conversationId!} onMoved={() => void chat.reload()} />
    : <Composer page chat={chat} placeholder={fresh ? 'Describe what you want to build or change' : 'Reply to Craft'} />

  return (
    <div className="flex h-full min-h-0" data-testid="craft" data-scope={scope.kind}>
      {listOpen && (
        <nav aria-label="Conversations" className="flex w-60 shrink-0 flex-col border-r bg-muted/20" data-testid="craft-list">
          <div className="flex h-12 shrink-0 items-center gap-2 pr-2 pl-4">
            <span className="min-w-0 flex-1 truncate text-sm font-semibold">Craft</span>
            <PanelToggle open label="Hide the conversations" onClick={() => setListWanted(false)} data-testid="craft-list-toggle" />
          </div>
          <div className="shrink-0 px-2"><Button variant="outline" size="sm" className="w-full justify-start" onClick={newChat} data-testid="craft-new"><SquarePen />New conversation</Button></div>
          <ConversationList page scope={scope} current={conversationId} onPick={(id) => navigate(craftPath(scope, id))} onNew={newChat} />
        </nav>
      )}
      <ResizablePanelGroup orientation="horizontal" className="min-w-0 flex-1">
        <ResizablePanel id="chat" minSize={420}>
          <div className="flex h-full min-w-0 flex-col">
            <header className="flex h-12 shrink-0 items-center gap-1 px-2">
              {!listOpen && <>
                <PanelToggle open={false} label="Show the conversations" onClick={() => setListWanted(true)} data-testid="craft-list-toggle" />
                <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="New conversation" onClick={newChat} data-testid="craft-new"><SquarePen /></Button></TooltipTrigger><TooltipContent>New conversation</TooltipContent></Tooltip>
              </>}
              <h1 className={fresh ? 'sr-only' : 'min-w-0 truncate px-2 text-sm font-medium'} data-testid="craft-title">{title || 'Craft'}</h1>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                {status.available && canSaveAction && conversationId && turns.length > 0 && !chat.readOnly && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="More" data-testid="craft-more"><MoreHorizontal /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-48"><DropdownMenuItem onSelect={() => setSaveAsAction(true)} disabled={streaming}><WandSparkles />Save as action</DropdownMenuItem></DropdownMenuContent>
                  </DropdownMenu>
                )}
                {filled && !paneOpen && <PanelToggle open={false} side="right" label="Show the plan and changes" text={<span className="tabular-nums">{paneLabel}{waiting ? ` · ${waiting} waiting` : ''}</span>} onClick={() => setPaneWanted(true)} data-testid="craft-pane-open" />}
              </div>
            </header>
            <LiveStatus text={live} />
            {fresh && !paused ? <Start scope={scope} status={status} onPick={(text) => { chat.setInput(text); draftInCraft() }}>{foot}</Start> : missing ? (
              <Centered><EmptyState icon={MessageCircleOff} title="This conversation is not here" action={<Button size="sm" variant="outline" onClick={newChat}><SquarePen />New conversation</Button>} data-testid="craft-missing">It was deleted, or it belongs to someone else.</EmptyState></Centered>
            ) : <>
              <ChatMessages page chat={chat} after={!streaming && <ContinueInProject chat={chat} />}
                empty={paused ? (paused.reason === 'model' && paused.canChange ? <SetUp instance={chat.instance} /> : <PausedEmpty name={status.name} onList={() => setListWanted(true)} />) : null} />
              {foot && !chat.loadError && <div className="shrink-0 px-6 pb-4"><div className={COLUMN}>{foot}</div></div>}
            </>}
          </div>
        </ResizablePanel>
        {paneOpen && <>
          <ResizableHandle />
          <ResizablePanel id="pane" defaultSize={storage.get('craft.paneWidth', 320)} minSize={260} maxSize={560} groupResizeBehavior="preserve-pixel-size" onResize={(size) => storage.set('craft.paneWidth', Math.round(size.inPixels))}>
            <CraftPane plan={plan} changes={changes} hrefOf={hrefOf} onClose={() => setPaneWanted(false)} />
          </ResizablePanel>
        </>}
      </ResizablePanelGroup>
      {canSaveAction && <SaveAsActionDialog open={saveAsAction} onOpenChange={setSaveAsAction} conversationId={conversationId} />}
    </div>
  )
}

/** The empty Craft: a line, the message box and four ways to begin. A starter is text to finish: nothing is sent. */
function Start({ scope, status, onPick, children }: { scope: AssistantScope; status: AssistantStatus; onPick: (text: string) => void; children: ReactNode }) {
  const project = useOptionalProject()
  const types = useMemo(() => (project?.schema.types ?? []).filter((t) => t.type === 'document' && !t.form && project!.canReadType(t.name)).map((t) => t.name), [project])
  const count = useQuery({
    queryKey: ['docs', project?.pid, project?.ds, 'craft-count'], enabled: !!project && types.length > 0, staleTime: 60_000, retry: false,
    queryFn: () => project!.papi.query<number>(project!.ds, 'count(*[_type in $types])', { types }, 'drafts', 'studio.craft'),
  })
  const state: CraftContext['project'] = !types.length ? 'empty' : count.data === 0 ? 'types' : 'content'
  const starters = craftStarters({ scope: scope.kind, tools: status.tools ?? [], ...(project ? { project: state } : {}) })
  const name = project ? project.brand?.name ?? project.project.name : ''
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6" data-testid="craft-start">
      <div className={`${COLUMN} my-auto pt-4 pb-[12vh]`}>
        <h2 className="mb-6 text-center font-display text-3xl font-semibold tracking-tight text-balance">{!project ? 'What do you want to set up?' : state === 'empty' ? `What should we build in ${name}?` : `What should we work on in ${name}?`}</h2>
        {children}
        {!count.isLoading && (
          <ul className="mt-4 grid gap-2 sm:grid-cols-2" aria-label="Ways to begin">
            {starters.map((s) => (
              <li key={s.label}>
                <button type="button" onClick={() => onPick(s.draft)} data-testid="craft-starter" className="flex h-full w-full flex-col rounded-xl border px-4 py-3 text-left transition-colors outline-none hover:border-ring/40 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50">
                  <span className="block text-sm font-medium">{s.label}</span>
                  <span className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{s.draft.trim()}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

/** Outside projects, after a project was created here: go on in it, with the same request as the draft of the first message. */
function ContinueInProject({ chat }: { chat: ReturnType<typeof useAssistantChat> }) {
  const { me } = useAuth()
  const navigate = useNavigate()
  const name = chat.instance ? projectCreated(chat.turns) : null
  const made = name ? (me?.projects ?? []).filter((p) => p.name === name && !p.archivedAt).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0] : undefined
  if (!made) return null
  const open = () => {
    const to: AssistantScope = { kind: 'project', pid: made.id, ds: made.settings.defaultDataset }
    draftInCraft(chat.turns.find((t) => t.role === 'user')?.content ?? '', scopeId(to))
    navigate(craftPath(to))
  }
  return <Button onClick={open} data-testid="craft-continue">Continue in {made.name}<ArrowRight /></Button>
}

/** An address of the side panel's conversation: it can move here (one way). */
function MoveHere({ scope, id, onMoved }: { scope: AssistantScope; id: string; onMoved: () => void }) {
  const qc = useQueryClient()
  const move = async () => {
    try { await assistantApi(scope).moveToCraft(id); void qc.invalidateQueries({ queryKey: assistantKeys.list(scopeId(scope)) }); onMoved() } catch (e) { toastError(e) }
  }
  return <Notice tone="info" size="sm" actions={<Button size="xs" variant="outline" onClick={() => void move()}>Move it to Craft</Button>} data-testid="craft-elsewhere">This conversation is in the side panel. Move it here to continue it.</Notice>
}
