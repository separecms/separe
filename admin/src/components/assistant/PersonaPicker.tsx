// TES-777: "Answer as: Separe" next to the chat input: the persona of this conversation (how the assistant answers).
// A switch applies from the next message; the transcript marks it. The choice is stored on the conversation, and the
// person's last choice is their default for a new one.
import { Check, ChevronDown } from 'lucide-react'
import type { PersonaOption } from '@/lib/assistant'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

export function PersonaPicker({ personas, value, onChange, disabled }: { personas: PersonaOption[]; value: string; onChange: (id: string) => void; disabled?: boolean }) {
  const current = personas.find((p) => p.id === value) ?? personas[0]
  if (!current || personas.length < 2) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="h-6 max-w-[60%] gap-1 px-1.5 text-[11px] font-normal text-muted-foreground" disabled={disabled}
          aria-label={`Answer as: ${current.name}. Change the persona`} data-testid="assistant-persona-picker" data-persona={current.id}>
          <span className="truncate">Answer as: <span className="font-medium text-foreground">{current.name}</span></span>
          <ChevronDown className="size-3 shrink-0" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-72">
        <DropdownMenuLabel className="text-xs text-muted-foreground">Answer as</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {personas.map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => onChange(p.id)} className="items-start gap-2" data-testid="assistant-persona-option" data-persona={p.id}>
            <Check className={p.id === current.id ? 'mt-0.5 size-3.5 shrink-0' : 'mt-0.5 size-3.5 shrink-0 opacity-0'} aria-hidden />
            <span className="min-w-0"><span className="block text-sm">{p.name}</span>{p.description && <span className="block text-xs text-muted-foreground">{p.description}</span>}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
