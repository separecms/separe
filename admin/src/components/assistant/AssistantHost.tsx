// 0.37 (A1, TES-373): the AI assistant's entry points in the main chunk: the host (mounted once per shell, loads the
// panel on first open), the top bar button and the hook through which the editor shares its open document.
// Everything here renders nothing unless the server says this person may use the assistant here.
// TES-781: one assistant everywhere. Inside a project it is the project's assistant (ProjectLayout); outside every
// project (the project list, organization screens, Account, Server admin: InstanceShell) it works in the instance
// scope, on the server's model, with the tools of the person's role there. The scope comes from where it is mounted.
import { lazy, Suspense, useEffect, useState } from 'react'
import { useLocation } from 'react-router'
import { useAuth } from '@/lib/auth'
import { storage, useShortcut } from '@/lib/hooks'
import { comboCaps, SHORTCUTS } from '@/lib/shortcuts'
import { isMac } from '@/components/app/common'
import { ASSISTANT_CLOSED, assistantDockStore, assistantDocStore, assistantLabel, assistantShown, assistantStore, chatInView, craftStore, openAssistant, scopeId, useAssistantScope, useAssistantStatus, type AssistantPanelState, type DocContext } from '@/lib/assistant'
import { isCraftPath } from '@/lib/assistant-craft'
import { Button } from '@/components/ui/button'
import { AssistantIcon, CountBadge } from './AssistantDock'

const AssistantPanel = lazy(() => import('./AssistantPanel'))

/** Mounted in the project layout and in the shell outside projects. The panel chunk loads the first time it opens (or on load, when it was left open). */
export function AssistantHost() {
  const scope = useAssistantScope()
  const state = assistantStore.use()
  const status = useAssistantStatus(scope)
  const { me } = useAuth()
  const [used, setUsed] = useState(false)
  if (state.open && !used) setUsed(true)
  // The panel state is kept per person and project (or outside projects) in this browser (storage is guarded: private
  // mode just forgets it). A project switch restores that project's state; leaving the project closes the panel.
  const key = me ? `assistant.${me.user.id}.${scopeId(scope)}` : null
  useEffect(() => {
    if (!key) return
    const saved = storage.get<Partial<AssistantPanelState>>(key, {})
    assistantStore.set({ ...ASSISTANT_CLOSED, open: saved.open === true, minimized: saved.minimized === true, maximized: saved.maximized === true, conversationId: typeof saved.conversationId === 'string' ? saved.conversationId : null,
      docked: saved.docked === true, unread: typeof saved.unread === 'number' && saved.unread > 0 ? Math.floor(saved.unread) : 0 })
    return () => assistantStore.set(ASSISTANT_CLOSED)
  }, [key])
  useEffect(() => {
    if (!key) return
    const c = assistantStore.get() // the current value, not this render's (the restore above may have just set it)
    storage.set(key, { open: c.open, minimized: c.minimized, maximized: c.maximized, conversationId: c.conversationId, docked: c.docked, unread: c.unread })
  }, [key, state])
  // 2026-12-10: the chat on screen has nothing unread (whichever way it opened: the pill, the docked button, Ask, ⌘K).
  useEffect(() => { if (chatInView(state) && state.unread) assistantStore.set((s) => ({ ...s, unread: 0 })) }, [state])
  // TES-1000: one chat at a time. While Craft is open the panel is away: a chat that was on screen waits minimized (an
  // answer that still comes goes on in it), and comes back when the person leaves Craft.
  const craft = craftStore.use().open
  const { pathname } = useLocation() // a panel that was open does not flash while Craft's screen loads
  useEffect(() => { if (craft) assistantStore.set((s) => (chatInView(s) ? { ...s, minimized: true } : s)) }, [craft, state.open])
  // TES-786: ⌘J opens the chat, or closes it while it is on screen; in Craft it goes to the message box.
  useShortcut('assistant', (e) => {
    e.preventDefault()
    if (chatInView(assistantStore.get())) assistantStore.set((s) => ({ ...s, open: false, minimized: false, docked: false }))
    else openAssistant()
  }, assistantShown(status.data))
  if (!used || !assistantShown(status.data)) return null
  return <Suspense fallback={null}><AssistantPanel status={status.data} scope={scope} away={craft || isCraftPath(pathname)} /></Suspense>
}

/** The "Ask <name>" button of the top bar, shown only when the assistant is available: an icon with "Ask" from
 *  1024 px (an icon below), so the assistant is one click away on every screen, the editor included. 2026-12-10: while
 *  the chat is closed, or docked on a screen without an editor bar, it is the assistant's place: the spinner while it
 *  answers and the unread badge. */
export function AssistantButton() {
  const scope = useAssistantScope()
  const status = useAssistantStatus(scope)
  const s = assistantStore.use()
  const bars = assistantDockStore.use()
  const craft = craftStore.use().open
  if (craft || !assistantShown(status.data)) return null // TES-1000: Craft is the chat then
  const here = !s.open || (s.minimized && s.docked && bars.length === 0)
  const running = here && s.running
  const unread = here ? s.unread : 0
  const label = assistantLabel(`Ask ${status.data.name}`, unread, running)
  const keys = comboCaps(SHORTCUTS.assistant.keys[0], isMac).join(isMac ? '' : '+') // TES-786
  return (
    <>
      <Button variant="ghost" size="sm" className="relative hidden shrink-0 gap-1.5 px-2 lg:inline-flex" aria-label={label} aria-keyshortcuts="Meta+J Control+J" title={`${label} (${keys})`} data-testid="assistant-open-topbar" data-tour="ask" data-scope={scope.kind} data-assistant-target={here && s.open ? true : undefined} onClick={() => openAssistant()}>
        <AssistantIcon running={running} />Ask
        <CountBadge count={unread} />
      </Button>
      <Button variant="ghost" size="icon-sm" className="relative lg:hidden" aria-label={label} aria-keyshortcuts="Meta+J Control+J" data-testid="assistant-open-phone" data-scope={scope.kind} data-assistant-target={here && s.open ? true : undefined} onClick={() => openAssistant()}>
        <AssistantIcon running={running} />
        <CountBadge count={unread} />
      </Button>
    </>
  )
}

/** The editor shares its open document with the panel (context chip, reload after Apply). */
export function useAssistantDocument(doc: DocContext | null) {
  const key = doc ? `${doc.id}|${doc.type}|${doc.title}` : ''
  useEffect(() => {
    assistantDocStore.set(doc)
    return () => { if (assistantDocStore.get()?.id === doc?.id) assistantDocStore.set(null) }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps -- the callbacks change on every render; the key is what matters
  // Keep the latest callbacks without re-rendering subscribers.
  const cur = assistantDocStore.get()
  if (doc && cur && cur.id === doc.id) { cur.reload = doc.reload; cur.flush = doc.flush }
}
