// TES-945: "Changes: Ask" or "Changes: Do it" next to the chat input: whether the assistant waits for a click before each
// change of this conversation, or makes safe ones itself. A new conversation starts with Ask. The server decides which
// changes are safe (src/ai/assistant/mode.ts) and keeps the choice on the conversation; nobody gets more access by it.
import { Check, ChevronDown, Hand, Zap } from 'lucide-react'
import type { AssistantMode } from '@/lib/assistant'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

const MODES: { id: AssistantMode; name: string; icon: typeof Hand; text: string }[] = [
  { id: 'ask', name: 'Ask', icon: Hand, text: 'Every change waits for your click.' },
  { id: 'do', name: 'Do it', icon: Zap, text: 'It makes new types, fields, terms and drafts itself. It still asks before it deletes, publishes, or changes something that would damage or hide stored content.' },
]

export function ModePicker({ value, onChange, disabled }: { value: AssistantMode; onChange: (m: AssistantMode) => void; disabled?: boolean }) {
  const current = MODES.find((m) => m.id === value) ?? MODES[0]
  const Icon = current.icon
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="h-6 shrink-0 gap-1 px-1.5 text-[11px] font-normal text-muted-foreground" disabled={disabled}
          aria-label={`Changes: ${current.name}. Choose whether the assistant asks before it changes something`} data-testid="assistant-mode-picker" data-mode={current.id}>
          <Icon className={cn('size-3 shrink-0', current.id === 'do' && 'text-brand')} aria-hidden />
          <span>Changes: <span className="font-medium text-foreground">{current.name}</span></span>
          <ChevronDown className="size-3 shrink-0" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-72">
        <DropdownMenuLabel className="text-xs text-muted-foreground">Changes in this conversation</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {MODES.map((m) => (
          <DropdownMenuItem key={m.id} onSelect={() => { if (m.id !== current.id) onChange(m.id) }} className="items-start gap-2" data-testid="assistant-mode-option" data-mode={m.id}>
            <Check className={m.id === current.id ? 'mt-0.5 size-3.5 shrink-0' : 'mt-0.5 size-3.5 shrink-0 opacity-0'} aria-hidden />
            <span className="min-w-0"><span className="block text-sm">{m.name}</span><span className="block text-xs text-muted-foreground">{m.text}</span></span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
