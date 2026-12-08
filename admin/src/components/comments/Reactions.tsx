// feat/comment-attachments: emoji reactions on a comment (docs/guides/comments.md#reactions). Chips under the comment
// show each emoji with its count, highlighted when you reacted; a click toggles yours; the tooltip names who reacted
// (names, never emails). The picker is the Studio's emoji picker (fields/properties/EmojiPicker.tsx) with the reaction
// set below as its first group, in a popover (Escape closes).
import { useState } from 'react'
import { SmilePlus } from 'lucide-react'
import type { EmojiGroup } from '@/fields/properties/emoji'
import { EmojiPicker } from '@/fields/properties/EmojiPicker'
import type { Reaction } from '@/lib/comments'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

const REACTIONS: [string, string][] = [
  ['👍', 'thumbs up yes ok agree'], ['❤️', 'heart love'], ['🎉', 'party tada celebrate'], ['😄', 'smile happy laugh'], ['🙏', 'thanks please'],
  ['👀', 'eyes looking review'], ['✅', 'done check yes'], ['🚀', 'rocket ship launch'], ['🔥', 'fire hot'], ['💯', 'hundred perfect'],
  ['👎', 'thumbs down no'], ['😕', 'confused unsure'], ['🤔', 'thinking hmm'], ['😂', 'joy laugh tears'], ['👏', 'clap applause'], ['💡', 'idea'],
]
const GROUPS: EmojiGroup[] = [{ name: 'Reactions', items: REACTIONS }]

export function ReactionBar({ reactions, canReact, onToggle, busy }: { reactions: Reaction[]; canReact: boolean; onToggle: (emoji: string, on: boolean) => void; busy?: boolean }) {
  if (!reactions.length && !canReact) return null
  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="comment-reactions">
      {reactions.map((r) => {
        const who = r.people.map((x) => x.name)
        const label = `${r.emoji} ${r.count}: ${who.slice(0, 10).join(', ')}${who.length > 10 ? ` and ${r.count - 10} more` : ''}`
        return (
          <Tooltip key={r.emoji}>
            <TooltipTrigger asChild>
              <button type="button" disabled={!canReact || busy} aria-pressed={r.mine} aria-label={`${r.mine ? 'Remove your' : 'Add a'} ${r.emoji} reaction (${r.count})`} onClick={() => onToggle(r.emoji, !r.mine)}
                data-testid="comment-reaction" data-emoji={r.emoji} data-mine={r.mine || undefined}
                className={cn('inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs tabular-nums transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-default',
                  r.mine ? 'border-primary/50 bg-primary/10 text-primary' : 'bg-background hover:bg-accent')}>
                <span aria-hidden className="text-sm leading-none">{r.emoji}</span>{r.count}
              </button>
            </TooltipTrigger>
            <TooltipContent className="max-w-64">{label}</TooltipContent>
          </Tooltip>
        )
      })}
      {canReact && <ReactionPicker onPick={(e) => onToggle(e, !reactions.some((r) => r.emoji === e && r.mine))} disabled={busy} />}
    </div>
  )
}

export function ReactionPicker({ onPick, disabled }: { onPick: (emoji: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" className="size-6 rounded-full text-muted-foreground" aria-label="Add a reaction" title="Add a reaction" disabled={disabled} data-testid="comment-react"><SmilePlus className="size-3.5" /></Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(20rem,calc(100vw-1rem))] p-0">
        {open && <EmojiPicker groups={GROUPS} random={false} recentKey="separe.reactions.recent" onPick={(e) => { onPick(e); setOpen(false) }} />}
      </PopoverContent>
    </Popover>
  )
}
