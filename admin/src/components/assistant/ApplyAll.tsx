// TES-1000: one click for the waiting changes of an answer that need no look of their own (lib/craft.ts applyAllOf): never
// one that takes something away, publishes, or comes after text from outside. In order, until one does not go through.
import { CheckCheck, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { applyAllOf } from '@/lib/craft'
import type { Chat, Turn } from './useAssistantChat'

export function ApplyAll({ turn: t, chat }: { turn: Turn; chat: Chat }) {
  const running = chat.applyingAll?.key === t.key ? chat.applyingAll : null
  const { items, others } = applyAllOf(t, chat.tainted)
  if (chat.readOnly || (!running && items.length < 2)) return null
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2 rounded-lg bg-muted/60 px-3 py-2" data-testid="craft-apply-all-bar">
      <p className="mr-auto text-sm text-muted-foreground" role="status">
        {running ? `Applying ${Math.min(running.done + 1, running.total)} of ${running.total}` : `${items.length} changes wait for you.${others ? ` ${others} more ${others === 1 ? 'needs' : 'need'} a click of ${others === 1 ? 'its' : 'their'} own.` : ''}`}
      </p>
      <Button size="sm" onClick={() => void chat.applyAll(t)} disabled={!!chat.busy || !!chat.applyingAll} data-testid="craft-apply-all">{running ? <Loader2 className="animate-spin" /> : <CheckCheck />}Apply all</Button>
    </div>
  )
}
