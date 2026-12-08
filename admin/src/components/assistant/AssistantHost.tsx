// 0.37 (A1, TES-373): the AI assistant's entry points in the main chunk: the host (mounted once per project, loads the
// panel on first open), the editor header button and the hook through which the editor shares its open document.
// Everything here renders nothing unless the server says this person may use the assistant here.
import { lazy, Suspense, useEffect, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { storage } from '@/lib/hooks'
import { ASSISTANT_CLOSED, assistantDocStore, assistantStore, openAssistant, useAssistantStatus, type AssistantPanelState, type DocContext } from '@/lib/assistant'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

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
    assistantStore.set({ open: saved.open === true, minimized: saved.minimized === true, maximized: saved.maximized === true, conversationId: typeof saved.conversationId === 'string' ? saved.conversationId : null })
    return () => assistantStore.set(ASSISTANT_CLOSED)
  }, [key])
  useEffect(() => {
    if (!key) return
    const c = assistantStore.get() // the current value, not this render's (the restore above may have just set it)
    storage.set(key, { open: c.open, minimized: c.minimized, maximized: c.maximized, conversationId: c.conversationId })
  }, [key, state])
  if (!used || !status.data?.available) return null
  return <Suspense fallback={null}><AssistantPanel status={status.data} /></Suspense>
}

/** The "Ask <name>" button, shown only when the assistant is available: an icon in the editor header, and in the project
 *  top bar an icon with "Ask" from 1024 px (an icon below), so the assistant is one click away on every screen. */
export function AssistantButton({ placement = 'editor' }: { placement?: 'editor' | 'topbar' }) {
  const p = useProject()
  const status = useAssistantStatus(p.pid, p.ds)
  if (!status.data?.available) return null
  const label = `Ask ${status.data.name}`
  if (placement === 'topbar') return (
    <>
      <Button variant="ghost" size="sm" className="hidden shrink-0 gap-1.5 px-2 lg:inline-flex" aria-label={label} title={label} data-testid="assistant-open-topbar" onClick={() => openAssistant()}>
        <Sparkles className="text-brand" />Ask
      </Button>
      <Button variant="ghost" size="icon-sm" className="lg:hidden" aria-label={label} data-testid="assistant-open-phone" onClick={() => openAssistant()}>
        <Sparkles className="text-brand" />
      </Button>
    </>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={label} data-testid="assistant-open" onClick={() => openAssistant()}>
          <Sparkles className="text-brand" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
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
