// TES-434: presence and live changes in the editor (internal/realtime-design.md; docs/guides/collaboration.md).
//   PresenceAvatars  the header: who else has the document open (up to three avatars, then +n; a popover lists names
//                    and fields; one avatar and the count at phone width)
//   FieldPresence    next to a field's label: who is in that field, and who changed it a moment ago
//   ConflictNotice   under the header: both changed the same thing; this person's version was kept ("Use theirs")
//   ListPresence     a row of a document list: who is in that document (lib/realtime/list-presence.ts)
import { createContext, useContext } from 'react'
import { Bot, Pencil, Users, X } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { Avatar } from '@/fields/UserInput'
import { cn } from '@/lib/utils'
import { presenceName, type PresenceEntry } from '@/lib/realtime/presence'
import { useListPresence } from '@/lib/realtime/list-presence'
import { useProject } from '@/lib/project'

/** Who changed a field a moment ago (a remote change or an agent's write). */
export interface FieldChange { who: string; kind: string; at: number }
export interface PresenceValue {
  /** Others in each top-level field. */
  byField: Map<string, PresenceEntry[]>
  /** Top-level fields someone else just changed. */
  changed: Map<string, FieldChange>
  /** The label of a field (for the header popover). */
  label: (field: string) => string
}
export const PresenceCtx = createContext<PresenceValue | null>(null)

export function EntryAvatar({ e, className }: { e: Pick<PresenceEntry, 'kind' | 'id' | 'name'>; className?: string }) {
  if (e.kind === 'agent' || e.kind === 'token') {
    return <span aria-hidden className={cn('flex size-6 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300', className)}><Bot className="size-3.5" /></span>
  }
  return <Avatar id={e.id} name={e.name} className={className} />
}

const where = (e: PresenceEntry, label: (f: string) => string) => {
  const f = e.path ? e.path.split(/[.[]/)[0] : null
  const verb = e.kind === 'agent' ? 'Editing' : e.state === 'editing' ? 'In' : 'Viewing'
  return f ? `${verb} ${label(f)}` : 'Viewing the document'
}

/** The header: the others who have this document open. */
export function PresenceAvatars({ others, label, compact }: { others: PresenceEntry[]; label: (f: string) => string; compact?: boolean }) {
  if (!others.length) return null
  // One avatar per person or agent (several tabs of one person count once).
  const people = [...new Map(others.map((e) => [`${e.kind}:${e.id}:${e.self ? 'self' : ''}`, e])).values()]
  const shown = people.slice(0, compact ? 1 : 3)
  const more = people.length - shown.length
  const names = people.map(presenceName)
  const summary = names.length === 1 ? `${names[0]} is here` : `${names.length} others are here`
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" data-testid="presence-avatars" data-count={people.length} aria-label={`${summary}: ${names.join(', ')}`}
          className="flex shrink-0 items-center rounded-full p-0.5 hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
          <span className="flex -space-x-1.5">
            {shown.map((e) => <EntryAvatar key={`${e.kind}:${e.id}`} e={e} className="ring-2 ring-background" />)}
          </span>
          {more > 0 && <span className="ml-1 text-xs text-muted-foreground tabular-nums">+{more}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-2" data-testid="presence-list">
        <p className="flex items-center gap-1.5 px-2 pt-1 pb-2 text-xs font-medium text-muted-foreground"><Users className="size-3.5" aria-hidden />In this document now</p>
        <ul className="space-y-0.5">
          {people.map((e) => (
            <li key={`${e.kind}:${e.id}:${e.session}`} className="flex items-center gap-2.5 rounded-md px-2 py-1.5">
              <EntryAvatar e={e} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{presenceName(e)}{e.kind === 'agent' && <span className="ml-1.5 text-xs text-muted-foreground">Agent</span>}</span>
                <span className="block truncate text-xs text-muted-foreground">{where(e, label)}</span>
              </span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

/** Next to a top-level field's label: who is in it, and who just changed it. */
export function FieldPresence({ field }: { field: string }) {
  const p = useContext(PresenceCtx)
  if (!p) return null
  const here = p.byField.get(field) ?? []
  const change = p.changed.get(field)
  if (!here.length && !change) return null
  const people = [...new Map(here.map((e) => [`${e.kind}:${e.id}`, e])).values()]
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {people.length > 0 && (
        <Tooltip>
          <TooltipTrigger asChild>
            <span tabIndex={0} data-testid={`field-presence-${field}`} className="flex -space-x-1 rounded-full focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
              aria-label={`${people.map(presenceName).join(', ')} ${people.length === 1 ? 'is' : 'are'} in this field`}>
              {people.slice(0, 2).map((e) => <EntryAvatar key={`${e.kind}:${e.id}`} e={e} className="size-5 text-[8px] ring-2 ring-background" />)}
            </span>
          </TooltipTrigger>
          <TooltipContent>{people.map((e) => `${presenceName(e)}${e.kind === 'agent' ? ' (agent)' : ''}`).join(', ')}</TooltipContent>
        </Tooltip>
      )}
      {change && (
        <span data-testid={`field-changed-${field}`} className="inline-flex h-5 max-w-40 items-center gap-1 rounded-md bg-sky-500/10 px-1.5 text-[11px] text-sky-800 animate-in fade-in motion-reduce:animate-none dark:text-sky-200">
          {change.kind === 'agent' ? <Bot className="size-3 shrink-0" aria-hidden /> : <Pencil className="size-3 shrink-0" aria-hidden />}
          <span className="truncate">{change.who}</span>
        </span>
      )}
    </span>
  )
}

/** Both changed the same thing at the same time: this person's version was kept; "Use theirs" puts the other back. */
export function ConflictNotice({ fields, who, onUseTheirs, onDismiss }: { fields: { field: string; label: string }[]; who: string; onUseTheirs: () => void; onDismiss: () => void }) {
  const names = fields.map((f) => f.label)
  return (
    <div data-testid="merge-conflict" role="status" aria-live="polite"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b bg-amber-50 px-3 py-2 text-xs text-amber-950 sm:px-4 dark:bg-amber-950/40 dark:text-amber-100 animate-in fade-in slide-in-from-top-1 motion-reduce:animate-none">
      <p className="min-w-0 flex-1"><span className="font-medium">{who}</span> changed {names.join(', ')} at the same time. Your version was kept.</p>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button variant="ghost" size="sm" className="h-7 text-current hover:bg-amber-100 dark:hover:bg-amber-900/60" onClick={onUseTheirs} data-testid="merge-conflict-theirs">Use theirs</Button>
        <Button variant="ghost" size="icon-sm" className="size-7 text-current hover:bg-amber-100 dark:hover:bg-amber-900/60" aria-label="Dismiss" onClick={onDismiss}><X className="size-3.5" /></Button>
      </div>
    </div>
  )
}

/**
 * A row of a document list: who else is in that document now (two avatars, then +n). Rows are links, so this is no
 * control of its own: the names are its label and title, like the comment count beside it.
 */
export function ListPresence({ id, className }: { id: string; className?: string }) {
  const p = useProject()
  const people = useListPresence(p.pid, p.ds, id)
  if (!people.length) return null
  const names = people.map((e) => `${presenceName(e)}${e.kind === 'agent' ? ' (agent)' : ''}`)
  const label = `${names.join(', ')} ${people.length === 1 ? 'is' : 'are'} in this document`
  return (
    <span role="img" aria-label={label} title={label} data-testid="row-presence" data-count={people.length}
      className={cn('flex shrink-0 items-center animate-in fade-in motion-reduce:animate-none', className)}>
      <span className="flex -space-x-1">
        {people.slice(0, 2).map((e) => <EntryAvatar key={`${e.kind}:${e.id}`} e={e} className="size-5 text-[8px] ring-2 ring-background" />)}
      </span>
      {people.length > 2 && <span className="ml-0.5 text-[11px] text-muted-foreground tabular-nums" aria-hidden>+{people.length - 2}</span>}
    </span>
  )
}
