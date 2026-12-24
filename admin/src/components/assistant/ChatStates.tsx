// The states of the assistant's chat around its messages: the empty chat with its questions, paused (no budget, no
// model) with who can change it, setting up the first model, and the live line for screen readers.
import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { Link } from 'react-router'
import { History, Sparkles } from 'lucide-react'
import { EmptyState } from '@/components/app/common'
import { Notice } from '@/components/app/Notice'
import { Button } from '@/components/ui/button'
import { assistantStore } from '@/lib/assistant'
import { pauseWords, type AssistantPause } from '@/lib/assistant-errors'
import { shortDate } from '@/lib/time'
import { keepChat } from './AssistantMarkdown'

export function Welcome({ name, ideas, text, note, onPick }: { name: string; ideas: string[]; text: string; note?: ReactNode; onPick: (s: string) => void }) {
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

/**
 * TES-934: the live line for screen readers. Steps can change several times a second: a new text is said after the last one
 * had time to be read, and only the newest one; nothing is said for a reply that comes at once.
 */
export function LiveStatus({ text }: { text: string | null }) {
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
export function PausedNote({ ref, pause, name, pid, page }: { ref?: Ref<HTMLDivElement>; /** Craft: a box in the column, not a strip. */ page?: boolean; pause: AssistantPause; name: string; pid: string | null }) {
  const w = pauseWords(pause, { name, pid, date: (iso) => shortDate(iso, { time: true }) })
  return (
    <Notice ref={ref} tabIndex={-1} tone="info" size="sm" bar={page ? undefined : 'bottom'} title={w.title} className="outline-none" data-testid="assistant-paused" data-reason={pause.reason}
      actions={w.link && <Button asChild size="xs" variant="outline"><Link to={w.link.to} onClick={keepChat} data-testid="assistant-paused-link">{w.link.label}</Link></Button>}>{w.text}</Notice>
  )
}

/** TES-934: an empty chat while it is paused has no questions to pick: the way to the conversations. */
export function PausedEmpty({ name, onList }: { name: string; onList: () => void }) {
  return (
    <EmptyState icon={Sparkles} size="compact" title={`${name} cannot answer now`} className="h-full p-2" data-testid="assistant-paused-empty"
      action={<Button type="button" size="xs" variant="outline" onClick={onList}><History />Your conversations</Button>}>
      You can read what you asked before.
    </EmptyState>
  )
}

/** TES-781: an instance admin sees the assistant before the server has a model: how to set one up (Server admin › AI). */
export function SetUp({ instance }: { instance: boolean }) {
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
