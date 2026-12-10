// 0.37 (A1, TES-373): the AI assistant's entry points in the main chunk: the host (mounted once per project, loads the
// panel on first open), the editor header button and the hook through which the editor shares its open document.
// Everything here renders nothing unless the server says this person may use the assistant here.
import { lazy, Suspense, useEffect, useState } from 'react'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { storage } from '@/lib/hooks'
import { ASSISTANT_CLOSED, assistantDockStore, assistantDocStore, assistantLabel, assistantStore, chatInView, openAssistant, useAssistantStatus, type AssistantPanelState, type DocContext } from '@/lib/assistant'
import { Button } from '@/components/ui/button'
import { AssistantIcon, CountBadge } from './AssistantDock'

const AssistantPanel = lazy(() => import('./AssistantPanel'))

/** Mounted in the project layout. The panel chunk loads the first time it opens (or on load, when it was left open). */
export function AssistantHost() {
  const p = useProject()
  const state = assistantStore.use()
  const status = useAssistantStatus(p.pid, p.ds)
  const { me } = useAuth()
  const [used, setUsed] = useState(false)
  if (state.open && !used) setUsed(true)
  // The panel state is kept per person and project in this browser (storage is guarded: private mode just forgets it).
  // A project switch restores that project's state; leaving the project closes the panel.
  const key = me ? `assistant.${me.user.id}.${p.pid}` : null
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
  if (!used || !status.data?.available) return null
  return <Suspense fallback={null}><AssistantPanel status={status.data} /></Suspense>
}

/** The "Ask <name>" button of the project top bar, shown only when the assistant is available: an icon with "Ask" from
 *  1024 px (an icon below), so the assistant is one click away on every screen, the editor included. 2026-12-10: while
 *  the chat is closed, or docked on a screen without an editor bar, it is the assistant's place: the spinner while it
 *  answers and the unread badge. */
export function AssistantButton() {
  const p = useProject()
  const status = useAssistantStatus(p.pid, p.ds)
  const s = assistantStore.use()
  const bars = assistantDockStore.use()
  if (!status.data?.available) return null
  const here = !s.open || (s.minimized && s.docked && bars.length === 0)
  const running = here && s.running
  const unread = here ? s.unread : 0
  const label = assistantLabel(`Ask ${status.data.name}`, unread, running)
  return (
    <>
      <Button variant="ghost" size="sm" className="relative hidden shrink-0 gap-1.5 px-2 lg:inline-flex" aria-label={label} title={label} data-testid="assistant-open-topbar" data-assistant-target={here && s.open ? true : undefined} onClick={() => openAssistant()}>
        <AssistantIcon running={running} />Ask
        <CountBadge count={unread} />
      </Button>
      <Button variant="ghost" size="icon-sm" className="relative lg:hidden" aria-label={label} data-testid="assistant-open-phone" data-assistant-target={here && s.open ? true : undefined} onClick={() => openAssistant()}>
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
