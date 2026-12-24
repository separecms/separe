// The messages of the assistant's chat: the person's messages with their files, the answers (AnswerTurn), where the persona
// changed, and the scroll: the newest message stays in view until the person scrolls up to read; "Latest" brings them
// back down. Loading, a failed load and the empty chat (`empty`) take the messages' place. In Craft (`page`) they are one
// reading column in the middle of the screen.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDown } from 'lucide-react'
import { ErrorState } from '@/components/app/StateScreen'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { AnswerTurn } from './AnswerTurn'
import { MessageAttachments } from './Attachments'
import type { Chat } from './useAssistantChat'

/** The width of Craft's reading column and its message box. */
export const COLUMN = 'mx-auto w-full max-w-[47.5rem]'

export function ChatMessages({ chat, visible = true, empty, page, after }: { chat: Chat; /** Under the last answer. */ after?: ReactNode; /** Craft: a reading column, larger text. */ page?: boolean; /** The chat is on screen (shown again, it starts at the newest message). */ visible?: boolean; empty: ReactNode }) {
  const { turns, streaming, conversationId } = chat
  // The latest message is in view on every new turn and whenever the chat is shown again (opened, restored from
  // minimized, back from the conversation list): the sheet mounts its content anew, so the scroll position starts at the top.
  // TES-770: a person who scrolled up to read stays where they are while the answer streams; "Latest" brings them down.
  const scroller = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const lastTop = useRef(0)
  const [behind, setBehind] = useState(false)
  const toBottom = (smooth = false) => { const el = scroller.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' }); follow.current = true; setBehind(false) }
  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    // TES-945: only scrolling up stops following: a card that grew since the last scroll must not.
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48 || (follow.current && el.scrollTop >= lastTop.current)
    lastTop.current = el.scrollTop
    if (follow.current) setBehind(false)
  }
  const newest = turns.at(-1)?.key
  useEffect(() => { if (visible) follow.current = true }, [visible, newest]) // a sent message, another conversation
  useEffect(() => {
    if (!visible) return
    const frame = requestAnimationFrame(() => { if (follow.current) toBottom(); else setBehind(true) })
    return () => cancelAnimationFrame(frame)
  }, [turns, visible])
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scroller} onScroll={onScroll} className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain', page ? 'px-6 pt-6 pb-10' : 'px-3 py-3')} {...(page ? { role: 'region', 'aria-label': 'Conversation', tabIndex: 0 } : { 'aria-live': 'polite' as const })} aria-busy={streaming} data-testid="assistant-messages">
        {chat.loading && !turns.length ? <div className={cn('space-y-3', page && COLUMN)} aria-label="Loading the conversation"><Skeleton className="ml-auto h-9 w-2/3" /><Skeleton className="h-20 w-full" /></div>
          : conversationId && chat.loadError && !turns.length ? <ErrorState size="compact" title="Could not load the conversation" error={chat.loadError} onRetry={chat.reload} className={page ? COLUMN : undefined} />
          : !turns.length ? empty
          : (
            <ol className={page ? cn(COLUMN, 'space-y-8') : 'space-y-4'} data-chat-page={page || undefined}>
              {turns.map((t, i) => {
                // TES-777: where the person switched the persona (their message carries the one it was sent with).
                const before = t.role === 'user' && t.persona ? turns.slice(0, i).reverse().find((x) => x.role === 'user' && x.persona)?.persona : undefined
                return (
                  <li key={t.key} className={cn('min-w-0', t.role === 'user' && 'flex flex-col items-end gap-2')}>
                    {before && before !== t.persona && (
                      <div className="flex w-full items-center gap-2 text-[11px] text-muted-foreground" role="note" data-testid="assistant-persona-switch" data-persona={t.persona}>
                        <span className="h-px flex-1 bg-border" aria-hidden /><span className="shrink-0">Now answering as {chat.personaName(t.persona)}</span><span className="h-px flex-1 bg-border" aria-hidden />
                      </div>
                    )}
                    {t.role === 'user' && !!t.attachments?.length && <MessageAttachments items={t.attachments} urlOf={chat.api.attachmentUrl} />}
                    {t.role === 'user'
                      ? <div className={cn('max-w-[85%] rounded-2xl whitespace-pre-wrap', page ? 'bg-muted px-4 py-2.5 text-[15px] leading-relaxed [overflow-wrap:anywhere]' : 'rounded-br-md bg-primary px-3 py-2 text-sm text-primary-foreground')} data-testid="assistant-user-message">{t.content}</div>
                      : <AnswerTurn turn={t} chat={chat} onRetry={!streaming && !chat.paused && i === turns.length - 1 ? () => chat.retry(t) : undefined} />}
                  </li>
                )
              })}
              {after && <li>{after}</li>}
            </ol>
          )}
      </div>
      {behind && (
        <Button type="button" size="xs" variant="secondary" className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full shadow-md" onClick={() => toBottom(true)} data-testid="assistant-latest">
          <ArrowDown />Latest
        </Button>
      )}
    </div>
  )
}
