// TES-770: where an instruction or a preference came from when someone saved it with "Remember" in an assistant chat:
// "Saved from a chat on 11 Dec 2026", with a link to the chat. The person who saved it opens the conversation in the
// assistant; an admin of the level opens it read-only on the AI calls page (recorded as an audit view). Everyone else
// sees the sentence without the link (the server leaves the conversation out of what they read).
import { useNavigate } from 'react-router'
import { MessageSquareText } from 'lucide-react'
import { openAssistant } from '@/lib/assistant'
import type { Instruction } from '@/lib/instructions'
import { useAuth } from '@/lib/auth'
import { cn } from '@/lib/utils'

const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

/** Was it saved from a chat (the person's click on "Remember"), rather than proposed by a model? */
export const savedFromChat = (i: Pick<Instruction, 'proposal' | 'status'>) => i.status !== 'pending' && i.proposal?.via === 'assistant' && i.proposal.reason === 'Saved from a chat'

/**
 * The line. `audit`: the path of the conversation's read-only page for an admin of the level (null: no link but the
 * owner's own). Inside a button (a list row), pass `plain` for text only.
 */
export function SavedFromChat({ i, audit = null, plain = false, className }: { i: Pick<Instruction, 'proposal' | 'status'>; audit?: ((threadId: string, projectId: string | null) => string | null) | null; plain?: boolean; className?: string }) {
  const { me } = useAuth()
  const navigate = useNavigate()
  const p = i.proposal
  if (!p || p.via !== 'assistant' || i.status === 'pending') return null
  const thread = p.threadId ?? null
  const projectId = p.projectId ?? null
  const mine = !!thread && !!me && p.userId === me.user.id
  const auditTo = thread && !mine && audit ? audit(thread, projectId) : null
  const text = <>{savedFromChat(i) ? 'Saved from a chat' : 'From the assistant'} on {day(p.at)}</>
  const open = () => {
    if (!thread) return
    if (mine) {
      // The conversation lives where it was held: in its project, or outside projects.
      if (projectId) navigate(`/p/${encodeURIComponent(projectId)}`)
      else if (window.location.pathname.includes('/admin/p/')) navigate('/')
      openAssistant({ conversationId: thread })
    } else if (auditTo) navigate(auditTo)
  }
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground', className)} data-testid="instruction-source" data-thread={thread ?? undefined}>
      <MessageSquareText className="size-3 shrink-0" aria-hidden />
      {!plain && (mine || auditTo)
        ? <button type="button" onClick={open} className="underline-offset-2 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" data-testid="instruction-source-open">{text}</button>
        : <span>{text}</span>}
    </span>
  )
}
