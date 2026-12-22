// TES-935: "Can / Asks first / Cannot": what a custom agent does alone, computed on the server from its settings with the
// function that decides every call of its runs (src/ai/abilities.ts). The agent form (from its dry run), the agent page
// and the template gallery show the same list; nothing here works out a rule of its own. Also the warning about types
// whose private content the agent does not get, shown before its first run.
import type { ReactNode } from 'react'
import { ABILITY_WORDS, abilityReason, type AgentAbilities, type AgentAbility, type AbilityOutcome, type UnreadableType } from '@/lib/ai-agents'
import { Notice } from '@/components/app/Notice'
import { cn } from '@/lib/utils'

const COLUMNS: { outcome: AbilityOutcome; title: string; none: string }[] = [
  { outcome: 'can', title: 'Can', none: 'Nothing: it only reads.' },
  { outcome: 'asks', title: 'Asks first', none: 'Nothing.' },
  { outcome: 'cannot', title: 'Cannot', none: 'Nothing.' },
]

export function AbilityList({ abilities, stale, className }: { abilities: AgentAbilities; /** A newer check is running. */ stale?: boolean; className?: string }) {
  return (
    <dl className={cn('grid gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-3', stale && 'opacity-60 transition-opacity', className)} data-testid="agent-abilities" aria-busy={stale || undefined}>
      {COLUMNS.map((c) => {
        const rows = abilities.list.filter((x) => x.outcome === c.outcome)
        return (
          <div key={c.outcome} className="min-w-0 space-y-1.5 bg-card px-3 py-2.5" data-testid={`agent-abilities-${c.outcome}`}>
            <dt className="text-xs font-medium text-muted-foreground">{c.title}</dt>
            {rows.length ? rows.map((x) => <Row key={x.id} x={x} />) : <dd className="text-sm text-muted-foreground">{c.none}</dd>}
          </div>
        )
      })}
    </dl>
  )
}

function Row({ x }: { x: AgentAbility }) {
  const why = abilityReason(x)
  return (
    <dd className="text-sm" data-testid="agent-ability" data-id={x.id} data-outcome={x.outcome}>
      {ABILITY_WORDS[x.id] ?? x.title}
      {why && <span className="block text-xs text-muted-foreground">{why}</span>}
    </dd>
  )
}

/**
 * Private types the agent gets nothing from. A warning when `text` (its instructions, the task) names one of them,
 * otherwise a plain note. `action`: a way to change it for the types shown (the form), or nothing.
 */
export function UnreadableTypes({ types, text = '', action }: { types: UnreadableType[] | undefined; text?: string; action?: (types: UnreadableType[]) => ReactNode }) {
  if (!types?.length) return null
  const said = text.toLowerCase()
  const named = types.filter((t) => said.includes(t.title.toLowerCase()) || said.includes(t.type.toLowerCase()))
  const shown = named.length ? named : types
  const names = shown.map((t) => t.title)
  const list = names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]
  return (
    <Notice size="sm" tone={named.length ? 'warn' : 'muted'} title={<>It cannot read {list}</>} actions={action?.(shown)} data-testid="agent-unreadable" data-named={named.length || undefined}>
      {shown.length === 1 ? 'This type is private' : 'These types are private'}, so it gets no documents from {shown.length === 1 ? 'it' : 'them'}. {named.length ? 'It would find nothing, although the text names it: ' : 'If its work needs that, '}add {shown.length === 1 ? 'it' : 'them'} to “Reads types” (Advanced).
    </Notice>
  )
}
