// TES-782: what the persona list, its detail and its editor share: the persona's icon, where it is available, the
// instructions limited to it (its own "How it answers" is the instruction persona-<id> at the persona's level), the
// toolsets of the server (GET /v1/agent/tool-groups, the list get_project_context and the agent editor show) and a
// preview of how a persona shows in the chat.
import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { BookOpen, Check, ChevronDown, Code, Sparkles, UserRound, Zap, type LucideIcon } from 'lucide-react'
import { accessKeys, agentAccessApi } from '@/lib/agent'
import { useInstructionList, type Instruction, type InstructionScope } from '@/lib/instructions'
import { personaInstructionSlug, SOURCE_LABEL, type Persona } from '@/lib/personas'
import { cn } from '@/lib/utils'

const ICONS: Record<string, LucideIcon> = { sparkles: Sparkles, zap: Zap, 'book-open': BookOpen, code: Code }
export function PersonaIcon({ icon, className }: { icon: string | null | undefined; className?: string }) {
  const Icon = (icon && ICONS[icon]) || UserRound
  return <div className={cn('flex size-9 shrink-0 items-center justify-center rounded-full bg-brand/10 text-brand', className)}><Icon className="size-4" aria-hidden /></div>
}

export const LEVEL_NAME: Record<InstructionScope['kind'], string> = { instance: 'the server', organization: 'the organization', project: 'the project' }
export const OFF_BY: Record<string, string> = { instance: 'Off for the server', organization: 'Off for the organization', project: 'Off here', default: 'Off' }
/** The levels from the most general: a level cannot turn on what one above keeps off. */
const LEVEL_RANK: Record<string, number> = { default: 0, instance: 1, organization: 2, project: 3 }
/** Off at a level above this one: the switch is locked here. */
export const offAbove = (p: Pick<Persona, 'enabled' | 'switchSource'>, scope: InstructionScope) => !p.enabled && LEVEL_RANK[p.switchSource] > 0 && LEVEL_RANK[p.switchSource] < LEVEL_RANK[scope.kind]
/** Separe is always on; a persona off above is switched on there. */
export const switchLocked = (p: Persona, scope: InstructionScope) => p.id === 'separe' || offAbove(p, scope)
export const lockedWhy = (p: Persona) => p.id === 'separe' ? 'Separe is always on: there is always a working default' : `${OFF_BY[p.switchSource]}: switch it on there`

/** The persona is this level's own (it can be edited and deleted here). */
export const isOwn = (p: Persona, scope: InstructionScope) => p.source === scope.kind
export const sourceLabel = (p: Persona) => (p.plugin ? `Plugin ${p.plugin}` : SOURCE_LABEL[p.source])
/** Where a persona can be picked, in one line. */
export function availability(p: Persona): string {
  switch (p.source) {
    case 'builtin': return 'Built into Separe: in every project and outside projects, unless an admin switches it off.'
    case 'plugin': return `From the plugin ${p.plugin}: in the projects where that plugin is on.`
    case 'instance': return 'Made on this server: in every project and outside projects.'
    case 'organization': return 'Made by the organization: in each of its projects.'
    case 'project': return 'Made in this project: only here.'
  }
}

/** The instructions a level sees (its own and what it inherits), loaded when a detail or the editor is open. */
export function usePersonaInstructions(scope: InstructionScope, enabled: boolean) {
  const q = useInstructionList(scope, {}, enabled)
  const own = q.data?.instructions ?? []
  const all = [...(q.data?.inherited ?? []), ...own]
  const level = scope.kind
  return {
    q,
    /** Every instruction limited to the persona, its own text first. */
    limitedTo: (id: string): Instruction[] => all.filter((i) => i.appliesTo.personas?.includes(id))
      .sort((a, b) => Number(b.slug === personaInstructionSlug(id) && b.level === level) - Number(a.slug === personaInstructionSlug(id) && a.level === level)),
    /** The persona's own text at this level (How it answers). */
    ownOf: (id: string): Instruction | undefined => own.find((i) => i.level === level && i.slug === personaInstructionSlug(id)),
  }
}
export const isOwnText = (i: Instruction, id: string, scope: InstructionScope) => i.level === scope.kind && i.slug === personaInstructionSlug(id)

/** The server's toolsets with their titles and descriptions (the same list agents and the agent editor use). */
export const useToolsets = (enabled: boolean) => useQuery({ queryKey: accessKeys.groups, queryFn: agentAccessApi.groups, staleTime: 10 * 60_000, enabled, select: (r) => r.toolsets })

/** One section of the detail or the editor: a heading, a plain line under it, its content. */
export function Section({ title, hint, id, children, action }: { title: string; hint?: ReactNode; id?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="min-w-0 space-y-2.5" aria-labelledby={id}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <h3 id={id} className="text-sm font-semibold">{title}</h3>
          {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

/**
 * How a persona shows in the chat: the picker under the message box ("Answer as: …"), its line in the picker's menu
 * and the suggestions of an empty chat. A picture, not the chat itself (nothing here is clickable).
 */
export function PersonaPreview({ name, description, starters }: { name: string; description: string; starters: string[] }) {
  const shown = name.trim() || 'New persona'
  return (
    <div className="space-y-3" data-testid="persona-preview" aria-label={`Preview of ${shown} in the chat`} role="img">
      <div className="overflow-hidden rounded-xl border bg-background">
        <div className="flex flex-col items-center gap-2 px-3 py-5 text-center">
          <div className="flex size-8 items-center justify-center rounded-full bg-brand/10"><Sparkles className="size-4 text-brand" aria-hidden /></div>
          <p className="text-xs font-medium">Ask the assistant</p>
          {starters.length ? (
            <div className="flex flex-wrap justify-center gap-1.5" data-testid="persona-preview-starters">
              {starters.map((s, i) => <span key={i} className="rounded-md border bg-card px-2 py-1 text-[11px] leading-snug [overflow-wrap:anywhere]">{s}</span>)}
            </div>
          ) : <p className="text-[11px] text-muted-foreground">No suggested questions: the chat shows its general ones.</p>}
        </div>
        <div className="border-t px-2.5 py-2">
          <div className="rounded-md border px-2 py-1.5 text-[11px] text-muted-foreground">Message the assistant…</div>
          <p className="mt-1 flex min-w-0 items-center gap-1 px-1 text-[11px] text-muted-foreground" data-testid="persona-preview-picker">
            <span className="truncate">Answer as: <span className="font-medium text-foreground">{shown}</span></span><ChevronDown className="size-3 shrink-0" aria-hidden />
          </p>
        </div>
      </div>
      <div className="rounded-xl border bg-popover p-1 shadow-xs">
        <p className="px-2 pt-1 pb-1.5 text-[11px] text-muted-foreground">In the picker</p>
        <div className="flex items-start gap-2 rounded-md bg-accent/60 px-2 py-1.5">
          <Check className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0"><span className="block text-xs font-medium [overflow-wrap:anywhere]">{shown}</span>{description.trim() && <span className="block text-[11px] text-muted-foreground [overflow-wrap:anywhere]">{description.trim()}</span>}</span>
        </div>
      </div>
    </div>
  )
}
