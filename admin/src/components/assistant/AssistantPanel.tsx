// 0.37 (A1, TES-373): the AI assistant side panel: the chat in a non-modal window beside the screen the person is on, with
// the open document, the selection and the screen as removable context, and the person's conversations (new, rename,
// delete). Esc minimizes it. The assistant acts with the person's own access and never publishes. The chat itself is
// shared: useAssistantChat has its state and decisions, ChatMessages, Composer and ConversationList its parts.
// TES-777: the header names the persona the chat answers as, and the empty chat shows its starters; else TES-770 the
// questions for the screen and the person's role (assistant-suggestions.ts).
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useLocation, useNavigate } from 'react-router'
import { Hammer, History, Maximize2, MessageSquarePlus, Minimize2, Minus, MoreHorizontal, Sparkles, WandSparkles, X } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { assistantDockStore, assistantDocStore, assistantKeys, assistantStore, draftInCraft, scopeId, type AssistantScope, type AssistantStatus } from '@/lib/assistant'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { assistantLocationStore, currentLocation } from '@/lib/assistant-location'
import { craftPath, useCraftOn } from '@/lib/assistant-craft'
import { suggestionsFor } from '@/lib/assistant-suggestions'
import { useOptionalProject } from '@/lib/project'
import { toastError } from '@/lib/toast'
import { AssistantPill, assistantSide, useRunEnds } from './AssistantPill'
import { liveLine } from './AnswerTurn'
import { ChatMessages } from './ChatMessages'
import { LiveStatus, PausedEmpty, PausedNote, SetUp, Welcome } from './ChatStates'
import { Composer } from './Composer'
import { ConversationList } from './ConversationList'
import { SaveAsActionDialog } from './SaveAsAction'
import { useAssistantChat } from './useAssistantChat'

export default function AssistantPanel({ status, scope, away = false }: { status: AssistantStatus; scope: AssistantScope; /** TES-1000: Craft is open: nothing of the panel shows, a running answer goes on. */ away?: boolean }) {
  // TES-781: a project's assistant, or the one outside projects (the instance scope: no dataset, documents, proposals,
  // ratings or run pages; its tools follow the person's role on the server).
  const instance = scope.kind === 'instance'
  const ds = scope.kind === 'project' ? scope.ds : ''
  const { me } = useAuth()
  const state = assistantStore.use()
  const doc = assistantDocStore.use()
  // TES-776: where the person is (the route, and what the screens on it declare), sent with every message.
  const route = useLocation()
  const declared = assistantLocationStore.use()
  const here = useMemo(() => currentLocation({ pathname: route.pathname, search: route.search, dataset: ds, declared }), [route.pathname, route.search, ds, declared])
  const [view, setView] = useState<'chat' | 'list'>('chat')
  const chat = useAssistantChat({ status, scope, conversationId: state.conversationId, setConversation: (id) => assistantStore.set((s) => ({ ...s, conversationId: id })), here, doc, run: state.run ?? null })
  const { conversationId: convId, title, turns, streaming, paused, persona, personas, mode, textarea } = chat
  const name = status.name
  const pausedNote = useRef<HTMLDivElement>(null)
  // TES-770: "Save as action": its dialog.
  const project = useOptionalProject()
  const [saveAsAction, setSaveAsAction] = useState(false)
  const canSaveAction = !instance && !!project?.can('content:write')
  useEffect(() => {
    if (state.open && state.draft !== undefined) { chat.setInput(state.draft); assistantStore.set((s) => ({ ...s, draft: undefined })) }
  }, [state.open, state.draft]) // eslint-disable-line react-hooks/exhaustive-deps
  const chatVisible = state.open && !state.minimized && view === 'chat'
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
  const newChat = () => { chat.newChat(); assistantStore.set((s) => ({ ...s, run: null })); setView('chat') }
  const pick = (id: string) => { chat.pick(id); setView('chat') }
  // TES-1000: "Open in Craft": the conversation moves there (one way) and opens; a new chat takes its text along.
  const craftOn = useCraftOn(scope)
  const navigate = useNavigate()
  const qc = useQueryClient()
  const openInCraft = async () => {
    try { if (convId) await chat.api.moveToCraft(convId) } catch (e) { toastError(e); return }
    if (convId) { void qc.invalidateQueries({ queryKey: assistantKeys.list(scopeId(scope)) }); qc.removeQueries({ queryKey: assistantKeys.one(scopeId(scope), convId) }) }
    if (chat.input.trim()) { draftInCraft(chat.input, scopeId(scope)); chat.setInput('') }
    newChat()
    close()
    navigate(craftPath(scope, convId))
  }
  // TES-770: a persona's starters win; else questions for this screen that the person may act on.
  // TES-934: which those are follows the tools the server says the assistant has for them.
  const ideas = persona?.starters.length ? persona.starters : suggestionsFor(here, {
    scope: scope.kind, role: status.role ?? null, tools: status.tools ?? [], docType: doc && !instance && !chat.removed.has('document') ? doc.typeTitle : null,
  })
  const doingNow = streaming ? liveLine(turns.at(-1)) : null

  return (
    <>
    {state.open && state.minimized && !state.docked && !away && <AssistantPill name={name} title={title} onRestore={restore} onClose={close} />}
    <Sheet open={state.open && !state.minimized && !away} onOpenChange={(o) => { if (!o) minimize() }} modal={false}>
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
              {craftOn && <DropdownMenuItem onSelect={() => void openInCraft()} disabled={streaming} data-testid="assistant-open-in-craft"><Hammer />Open in Craft</DropdownMenuItem>}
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
            <ChatMessages chat={chat} visible={chatVisible} empty={
              paused ? (paused.reason === 'model' && paused.canChange ? <SetUp instance={instance} /> : <PausedEmpty name={name} onList={() => setView('list')} />) : instance
                ? <Welcome name={name} ideas={ideas} text="It answers from the Separe documentation and works with your access. Every change waits for your click on Run." onPick={(s) => void chat.send(s)} />
                : <Welcome name={name} ideas={ideas} text={mode === 'do' ? 'It works with your access and shows every step. It makes safe changes itself; the others wait for your click.' : 'It works with your access and shows every step. Edits come as diffs to apply; other changes wait for your click on Run.'} onPick={(s) => void chat.send(s)}
                    note={me?.user.isInstanceAdmin ? <>For server settings, open the assistant in <Link to="/instance" className="text-brand underline-offset-2 hover:underline">Server admin</Link>.</> : null} />} />
            {paused ? (paused.reason === 'model' && paused.canChange && !turns.length ? null : <PausedNote ref={pausedNote} pause={paused} name={name} pid={chat.pid || null} />)
              : <Composer chat={chat} onRemoveRun={() => assistantStore.set((s) => ({ ...s, run: null }))} />}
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
