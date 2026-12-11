// TES-770: "Remember this?" in the chat. The assistant offered to remember something (a card on its step), or the
// person clicked Remember on a message. Nothing is saved until the person clicks one of the options, which the server
// computed from their role and the chat (a chat that read outside content saves for the person only, or suggests it
// for review). Saved: "Saved · Undo" and where it lives (Account › AI, or the instructions screens).
import { useState } from 'react'
import { Link } from 'react-router'
import { AlertTriangle, Bookmark, Check, Loader2, Undo2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import type { MemoryCard, MemoryTarget } from '@/lib/assistant'
import { cn } from '@/lib/utils'

const TARGET_LABEL: Record<MemoryTarget, string> = { personal: 'Remember for me', project: 'Save for the project', suggest: 'Suggest for the project', instance: 'Save for the server' }
const SAVED_LABEL: Record<MemoryTarget, string> = { personal: 'Saved for you', project: 'Saved for the project', suggest: 'Suggested for review', instance: 'Saved for the server' }

export function RememberCard({ card, pid, ds, busy, editable = false, onSave, onDismiss, onUndo }: {
  card: MemoryCard; pid: string; ds: string; busy: boolean; editable?: boolean
  onSave: (target: MemoryTarget, text: { title: string; body: string }) => void
  onDismiss: () => void
  onUndo: () => void
}) {
  const [title, setTitle] = useState(card.title)
  const [body, setBody] = useState(card.body)
  // The person's own preference first; an option for everyone is the primary button only when it is the one suggested.
  const options = [...card.options].sort((a, b) => (a === 'personal' ? (card.level === 'user' ? -1 : 1) : b === 'personal' ? (card.level === 'user' ? 1 : -1) : 0))
  const where = card.saved?.target === 'personal' ? <Link to="/account/ai" className="underline-offset-2 hover:underline">Account › AI</Link>
    : card.saved?.target === 'instance' ? <Link to="/instance/ai/instructions" className="underline-offset-2 hover:underline">Server admin › AI</Link>
    : pid ? <Link to={`/p/${pid}/${ds}/settings/ai/instructions${card.saved?.status === 'pending' ? '?status=pending' : ''}`} className="underline-offset-2 hover:underline">Settings › AI</Link> : null
  if (card.status === 'dismissed') return null
  return (
    <div className="space-y-2 rounded-lg border bg-card p-2.5 text-xs" role="group" aria-label="Remember this?" data-testid="assistant-remember" data-status={card.status} data-tainted={card.tainted || undefined}>
      <div className="flex items-start gap-2">
        <Bookmark className="mt-0.5 size-3.5 shrink-0 text-brand" aria-hidden />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium">{card.status === 'saved' && card.saved ? SAVED_LABEL[card.saved.target] : 'Remember this?'}</p>
          {editable && card.status === 'pending' ? (
            <div className="space-y-1.5">
              <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} aria-label="Name" placeholder="Name, e.g. Language" className="h-7 text-xs" />
              <Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} rows={2} aria-label="What to remember" className="min-h-12 resize-none text-xs" data-testid="assistant-remember-body" />
            </div>
          ) : (
            <p className="[overflow-wrap:anywhere] text-muted-foreground"><span className="text-foreground">{card.title}</span>{card.title !== card.body ? `: ${card.body}` : ''}</p>
          )}
          {card.reason && card.status === 'pending' && <p className="text-muted-foreground">Why: {card.reason}</p>}
        </div>
        {card.status === 'pending' && <Button type="button" variant="ghost" size="icon-xs" className="-mt-0.5 -mr-1 size-6" aria-label="Not now" onClick={onDismiss} disabled={busy}><X className="size-3" /></Button>}
      </div>
      {card.tainted && card.status === 'pending' && (
        <p className="flex items-start gap-1.5 rounded-md bg-amber-500/10 px-2 py-1 text-amber-800 dark:text-amber-300" data-testid="assistant-remember-tainted">
          <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden />This chat read content from outside (a file, a form submission, a web page). Check the text: it can be saved for you, or suggested for review.
        </p>
      )}
      {card.warnings?.map((w) => <p key={w} className="text-amber-800 dark:text-amber-300">{w}</p>)}
      {card.status === 'pending' ? (
        <div className="flex flex-wrap gap-1.5">
          {options.length === 0 && <p className="text-muted-foreground">You cannot save memories here.</p>}
          {options.map((t, i) => (
            <Button key={t} type="button" size="sm" variant={i === 0 ? 'default' : 'outline'} className="h-7 text-xs" disabled={busy || !body.trim()} onClick={() => onSave(t, { title: title.trim() || body.trim().slice(0, 60), body: body.trim() })} data-testid="assistant-remember-save" data-target={t}>
              {busy && i === 0 ? <Loader2 className="animate-spin" /> : <Check />}{TARGET_LABEL[t]}
            </Button>
          ))}
        </div>
      ) : card.saved && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
          <span>{card.saved.status === 'pending' ? 'A project admin reviews it.' : 'It applies from the next message.'}{where && <> In {where}.</>}</span>
          <Button type="button" size="sm" variant="ghost" className={cn('ml-auto h-6 px-1.5 text-xs')} onClick={onUndo} disabled={busy} data-testid="assistant-remember-undo"><Undo2 />Undo</Button>
        </div>
      )}
    </div>
  )
}
