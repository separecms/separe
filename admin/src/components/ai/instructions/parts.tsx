// TES-551 (W-G2): small pieces the instruction screens share: badges for the level, the activation and the state, a
// source chip of the prompt preview, the always-on budget meter, and a multi-value picker for document types, fields
// and languages (options from the schema, or typed where there is no schema: the server and organization levels).
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { BookOpen, Bot, Building2, Check, ChevronsUpDown, Database, FolderKanban, Infinity as Always, Lock, Plus, Server, Sparkles, X, Zap, type LucideIcon } from 'lucide-react'
import { ACTIVATION_LABEL, LEVEL_LABEL, MAX_ALWAYS_CHARS, type Activation, type Instruction, type InstructionLevel, type PromptSource } from '@/lib/instructions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'

export const LEVEL_ICON: Record<string, LucideIcon> = { instance: Server, organization: Building2, project: FolderKanban, dataset: Database, agent: Bot, platform: Sparkles }
export const ACTIVATION_ICON: Record<Activation, LucideIcon> = { always: Always, auto: Zap, on_request: BookOpen }
export const agentIcon = (kind: string) => (kind === 'actions' ? Sparkles : Bot)

const QUIET = 'h-5 gap-1 px-1.5 text-[11px] font-normal'

/** Where an instruction comes from: Server, Organization, Project, Dataset · staging, Agent · Assistant. */
export function LevelBadge({ level, detail, className }: { level: InstructionLevel | string; detail?: string | null; className?: string }) {
  const Icon = LEVEL_ICON[level] ?? Sparkles
  return (
    <Badge variant="outline" className={cn(QUIET, 'text-muted-foreground', className)} data-testid="instruction-level" data-level={level}>
      <Icon aria-hidden />{LEVEL_LABEL[level as InstructionLevel] ?? level}{detail ? <span className="max-w-32 truncate font-mono">· {detail}</span> : null}
    </Badge>
  )
}

/** Always, Auto (with its conditions in the tooltip), On request. */
export function ActivationBadge({ i }: { i: Pick<Instruction, 'activation' | 'appliesTo'> }) {
  const Icon = ACTIVATION_ICON[i.activation]
  const cond = [...(i.appliesTo.types ?? []), ...(i.appliesTo.fields ?? []), ...(i.appliesTo.locales ?? []).map((l) => l.toUpperCase())]
  return (
    <Badge variant="secondary" className={cn(QUIET, 'dark:bg-input/60')} data-testid="instruction-activation" data-activation={i.activation}>
      <Icon aria-hidden />{ACTIVATION_LABEL[i.activation]}{i.activation === 'auto' && cond.length > 0 && <span className="max-w-40 truncate text-muted-foreground">· {cond.join(', ')}</span>}
    </Badge>
  )
}

const STATE_TONE: Record<string, Tone> = {
  active: 'ok', locked: 'brand', replaced: 'info', switched_off: 'muted', disabled: 'muted', pending: 'warn', dropped: 'warn', expired: 'muted',
}
const STATE_TEXT: Record<string, string> = { active: 'Active', locked: 'Locked', replaced: 'Replaced', switched_off: 'Switched off', disabled: 'Off', pending: 'Proposed', dropped: 'Over budget', expired: 'Expired' }
/** The state of a row as its scope sees it; `why` explains it in a tooltip. */
export function StateBadge({ state, why }: { state: string; why?: ReactNode }) {
  const badge = (
    <ToneBadge tone={STATE_TONE[state] ?? 'none'} className={cn(QUIET, 'font-medium')} data-testid="instruction-state" data-state={state} tabIndex={why ? 0 : undefined}>
      {state === 'locked' && <Lock aria-hidden />}{STATE_TEXT[state] ?? state}
    </ToneBadge>
  )
  if (!why) return badge
  return <Tooltip><TooltipTrigger asChild>{badge}</TooltipTrigger><TooltipContent className="max-w-72">{why}</TooltipContent></Tooltip>
}

/** One source of a prompt part: its level, title and version; an instruction links to its editor when `to` is given. */
export function SourceChip({ s, to }: { s: PromptSource; to?: string | null }) {
  const Icon = LEVEL_ICON[s.level] ?? Sparkles
  const label = s.title ?? s.slug ?? s.id ?? s.level
  const body = (
    <>
      <Icon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
      <span className="text-muted-foreground">{LEVEL_LABEL[s.level as InstructionLevel] ?? SOURCE_KIND[s.level] ?? s.level}</span>
      {label !== s.level && <span className="min-w-0 truncate font-medium">{label}</span>}
      {s.version !== undefined && s.version !== null && s.version !== '' && <span className="shrink-0 font-mono text-muted-foreground">{typeof s.version === 'number' ? `v${s.version}` : String(s.version).slice(0, 10)}</span>}
      {s.locked && <Lock className="size-3 shrink-0 text-brand" aria-label="Locked" />}
    </>
  )
  const cls = 'inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border bg-background px-1.5 py-0.5 text-[11px] transition-colors'
  return to
    ? <Link to={to} className={cn(cls, 'hover:border-brand/40 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none')} data-testid="prompt-source">{body}</Link>
    : <span className={cls} data-testid="prompt-source">{body}</span>
}
const SOURCE_KIND: Record<string, string> = { platform: 'Separe', plugin: 'Plugin', schema: 'Schema', location: 'Location', document: 'Document', clock: 'Clock' }

/**
 * Always-on characters of one prompt against the 24,000 budget. `before` (TES-551 review): the size before over-budget
 * rows were dropped; when it is larger, the meter shows it in red with how much was left out.
 */
export function BudgetMeter({ chars: kept, before, limit = MAX_ALWAYS_CHARS, label, className }: { chars: number; before?: number; limit?: number; label: ReactNode; className?: string }) {
  const leftOut = before !== undefined && before > kept ? before - kept : 0
  const chars = leftOut ? before! : kept
  const pct = Math.min(100, Math.round((chars / limit) * 100))
  const over = chars > limit
  const near = !over && chars > limit * 0.8
  return (
    <div className={cn('min-w-0 space-y-1.5', className)} data-testid="instruction-budget" data-over={over || undefined}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className={cn('tabular-nums', over ? 'font-medium text-destructive' : near ? 'text-amber-700 dark:text-amber-400' : 'text-foreground')}>
          {chars.toLocaleString('en')} / {limit.toLocaleString('en')} characters
          {leftOut > 0 && <span className="block text-right text-[11px] font-normal" data-testid="instruction-budget-left-out">{leftOut.toLocaleString('en')} characters left out</span>}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="meter" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={chars} aria-label="Always-on instructions against the budget">
        <div className={cn('h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none', over ? 'bg-destructive' : near ? 'bg-amber-500' : 'bg-brand')} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

export interface PickOption { value: string; label: string; hint?: string }
/**
 * Several values from a list (types, fields, languages), shown as removable chips. `free` also takes a typed value
 * (the server and organization levels have no schema to pick from).
 */
export function MultiPicker({ id, label, values, options, onChange, placeholder, free, disabled, invalid, fill }: {
  id: string; label: string; values: string[]; options: PickOption[]; onChange: (v: string[]) => void; placeholder: string; free?: boolean; disabled?: boolean
  /** Values to mark as not valid (TES-713: a stored name that is not a toolset). */
  invalid?: string[]
  /** The add button takes its column's width (pickers side by side in a grid) instead of a fixed one. */
  fill?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const labelOf = (v: string) => options.find((o) => o.value === v)?.label ?? v
  const toggle = (v: string) => onChange(values.includes(v) ? values.filter((x) => x !== v) : [...values, v])
  const typed = q.trim()
  const canAdd = free && typed && !options.some((o) => o.value === typed) && !values.includes(typed) && /^[A-Za-z0-9_.\-]{1,80}$/.test(typed)
  return (
    <div className="space-y-1.5" data-testid={`${id}-picker`}>
      {values.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={label}>
          {values.map((v) => (
            <li key={v}>
              <span className={cn('inline-flex h-7 max-w-full items-center gap-1 rounded-md border bg-muted/40 pr-0.5 pl-2 text-xs', invalid?.includes(v) && 'border-destructive/50 text-destructive')}>
                <span className="truncate">{labelOf(v)}</span>
                {labelOf(v) !== v && <span className="truncate font-mono text-[10px] text-muted-foreground">{v}</span>}
                {invalid?.includes(v) && <span className="sr-only"> (not valid)</span>}
                {!disabled && <Button type="button" variant="ghost" size="icon-xs" className="size-6" aria-label={`Remove ${labelOf(v)}`} onClick={() => toggle(v)}><X className="size-3" /></Button>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {!disabled && (
        <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ('') }}>
          <PopoverTrigger asChild>
            <Button id={id} type="button" variant="outline" size="sm" className={cn('w-full justify-between font-normal text-muted-foreground', !fill && 'sm:w-72')} aria-label={`${label}: add`}>
              <span className="flex items-center gap-1.5"><Plus className="size-3.5" />{placeholder}</span><ChevronsUpDown className="size-3.5 opacity-60" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 max-w-[calc(100vw-2rem)] p-0">
            <Command>
              <CommandInput placeholder={free ? 'Search or type a name…' : 'Search…'} value={q} onValueChange={setQ} aria-label={`Search ${label.toLowerCase()}`} />
              <CommandList className="max-h-64">
                {!canAdd && <CommandEmpty>{free ? 'Type a name to add it.' : 'Nothing found.'}</CommandEmpty>}
                {canAdd && <CommandGroup><CommandItem value={`__add ${typed}`} onSelect={() => { toggle(typed); setQ('') }}><Plus />Add “{typed}”</CommandItem></CommandGroup>}
                {options.length > 0 && (
                  <CommandGroup>
                    {options.map((o) => (
                      <CommandItem key={o.value} value={`${o.label} ${o.value}`} onSelect={() => toggle(o.value)} data-checked={values.includes(o.value) || undefined}>
                        <Check className={cn('size-3.5', values.includes(o.value) ? 'opacity-100' : 'opacity-0')} />
                        <span className="min-w-0 flex-1 truncate">{o.label}</span>
                        {o.label !== o.value && <span className="truncate font-mono text-[10px] text-muted-foreground">{o.value}</span>}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                )}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      )}
    </div>
  )
}
