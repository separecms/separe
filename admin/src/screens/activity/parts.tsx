// 0.34 (TES-365): the pieces every activity view shares: actor avatar, via and outcome badges, the summary sentence
// with its target linked, times with the absolute moment and zone, changed field paths, the document list of a bulk
// or MCP event, and click-to-filter values.
import { useState, type MouseEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Bot, ChevronRight, CircleCheck, Cog, FileText, KeyRound, Puzzle, ShieldX, SquareTerminal, TriangleAlert, User, UserX, Webhook, Workflow } from 'lucide-react'
import { actValueLabel, ACT_DIM, OUTCOME_LABEL, VIA_HINT, VIA_LABEL, type ActDim, type ActivityDoc, type ActivityEvent } from '@/lib/activity'
import { fmtHm, fmtFull, tzShort, displayTz } from '@/lib/analytics-filters'
import { initials } from '@/lib/format'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'
import { changedFields, fieldLabel, type LabelSchema } from '@/lib/detail-pages'
import { useActivityFilters, useOptionalActivitySource, type ActivitySource } from './source'

// ------------------------------------------------------------------------------------------------ click-to-filter
/** A value that filters on click (Alt-click excludes it). Outside a filterable page it is plain text. */
export function Drill({ dim, value, children, className, title }: { dim: ActDim; value: string | null | undefined; children?: ReactNode; className?: string; title?: string }) {
  const src = useOptionalActivitySource()
  const filters = useActivityFilters()
  if (!value) return <>{children}</>
  if (!src) return <span className={className}>{children ?? actValueLabel(dim, value)}</span>
  const label = actValueLabel(dim, value)
  const onClick = (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); filters.drill(dim, value, e.altKey) }
  return (
    <button type="button" onClick={onClick} title={title ?? `Filter to ${ACT_DIM[dim]?.label.toLowerCase()} ${label} (Alt-click to exclude)`} data-drill={dim}
      className={cn('max-w-full min-w-0 truncate rounded-sm text-left underline-offset-4 decoration-muted-foreground/50 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', className)}>
      {children ?? label}
    </button>
  )
}

// ------------------------------------------------------------------------------------------------ actor
const KIND_ICON = { user: User, token: KeyRound, agent: Bot, system: Cog, anonymous: UserX } as const
/** The actor's name: a person's name, the agent (and its MCP client), the token, the automation or plugin. */
export function actorName(e: ActivityEvent): string {
  const auto = e.details?.automation as { name?: string } | undefined
  if (e.via === 'automation') return auto?.name ?? (e.actor.kind === 'system' ? e.actor.label ?? 'An automation' : e.actor.label ?? 'An automation')
  // 0.121 (H): events recorded before onBehalfOf put the person in the label ("Laptop agent (jan@example.com)").
  if (e.actor.kind === 'agent') return e.actor.agent?.name ?? withoutPerson(e.actor.label, e) ?? e.client ?? 'Agent'
  return withoutPerson(e.actor.label, e) ?? e.actor.email ?? (e.actor.kind === 'system' ? 'System' : e.actor.kind === 'anonymous' ? 'Anonymous' : e.actor.id ?? 'Unknown')
}
const withoutPerson = (label: string | null, e: ActivityEvent) => (label && e.actor.onBehalfOf ? label.replace(/ \([^()]*(@|Member)[^()]*\)$/, '') : label)

/** 0.121 (H): the person an agent acted for ("Jan Horecny"), or null (people themselves, tokens, automations, the system). */
export const behalfName = (e: ActivityEvent): string | null => (e.actor.onBehalfOf ? e.actor.onBehalfOf.name ?? 'A former member' : null)

/** 0.121 (H): the channel in words: "MCP", "Studio", "API token", "CLI", "Automation", … */
export function channelName(e: ActivityEvent): string {
  const via = String(e.via)
  if (via === 'api') return e.actor.kind === 'user' ? 'API' : 'API token'
  // A person's change the server made for them without a request (an import, a scheduled job they set up).
  if (via === 'system' && e.actor.kind === 'user') return 'Server'
  return VIA_LABEL[via] ?? via
}

/**
 * 0.121 (H): the second line under a name: whose connection it is and the channel ("for Jan Horecny · MCP"; "Studio"
 * for a person). The person filters the list by them (what they did and what agents did for them).
 */
export function ActorContext({ e, className, drill = true }: { e: ActivityEvent; className?: string; drill?: boolean }) {
  const person = behalfName(e)
  return (
    <span className={cn('inline-flex min-w-0 max-w-full items-center gap-1 text-xs text-muted-foreground', className)} data-testid="actor-context">
      {person && <span className="min-w-0 truncate">for {drill ? <Drill dim="actor" value={e.actor.onBehalfOf!.id} className="inline text-foreground/80" title={`Filter to ${person}: what they did and what agents did for them (Alt-click to exclude)`}>{person}</Drill> : <span className="text-foreground/80">{person}</span>}</span>}
      {person && <span aria-hidden>·</span>}
      <span className="shrink-0">{channelName(e)}</span>
    </span>
  )
}
export function ActorAvatar({ e, size = 'md' }: { e: ActivityEvent; size?: 'sm' | 'md' | 'lg' }) {
  const box = size === 'sm' ? 'size-6 text-[10px]' : size === 'lg' ? 'size-10 text-sm' : 'size-8 text-xs'
  const icon = size === 'sm' ? 'size-3.5' : size === 'lg' ? 'size-5' : 'size-4'
  if (e.actor.kind === 'user') {
    return <span aria-hidden className={cn('flex shrink-0 items-center justify-center rounded-full bg-primary/10 font-medium text-primary', box)}>{initials(e.actor.label ?? undefined, e.actor.email ?? undefined)}</span>
  }
  const Icon = e.via === 'automation' ? Workflow : e.via === 'plugin' ? Puzzle : e.via === 'cli' ? SquareTerminal : e.via === 'webhook' ? Webhook : KIND_ICON[e.actor.kind] ?? Cog
  const tint = e.actor.kind === 'agent' || e.via === 'mcp' ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300' : e.via === 'automation' ? 'bg-pink-500/10 text-pink-700 dark:text-pink-300' : 'bg-muted text-muted-foreground'
  return <span aria-hidden className={cn('flex shrink-0 items-center justify-center rounded-full', tint, box)}><Icon className={icon} /></span>
}

// ------------------------------------------------------------------------------------------------ badges
const VIA_CLS: Record<string, string> = {
  studio: 'bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/30', mcp: 'bg-amber-500/10 text-amber-800 dark:text-amber-300 border-amber-500/30',
  api: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30', cli: 'bg-slate-500/10 text-slate-700 dark:text-slate-300 border-slate-500/30',
  automation: 'bg-pink-500/10 text-pink-700 dark:text-pink-300 border-pink-500/30', plugin: 'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/30',
}
/** "MCP · Claude Code", "API token", "Automation", "Studio": the surface, with the client for agents and tools. */
export function ViaBadge({ e, drill = true }: { e: ActivityEvent; drill?: boolean }) {
  const via = String(e.via)
  const label = via === 'api' ? 'API token' : VIA_LABEL[via] ?? via
  const detail = via === 'mcp' || via === 'cli' ? e.client : null
  const badge = (
    <span data-testid="via-badge" data-via={via} className={cn('inline-flex h-5 max-w-56 items-center gap-1 rounded border px-1.5 text-[11px] font-medium whitespace-nowrap', VIA_CLS[via] ?? 'border-border bg-muted text-muted-foreground')} title={VIA_HINT[via]}>
      {label}{detail && <><span aria-hidden className="opacity-50">·</span><span className="truncate font-normal">{detail}</span></>}
    </span>
  )
  return drill ? <Drill dim="via" value={via} className="no-underline hover:no-underline">{badge}</Drill> : badge
}
/** The outcome, once: Failed or Denied (the code and message on hover; the detail shows them). `showSuccess` for the detail's header. */
export function OutcomeBadge({ e, showSuccess, className }: { e: Pick<ActivityEvent, 'outcome' | 'error'>; showSuccess?: boolean; className?: string }) {
  if (e.outcome === 'success' && !showSuccess) return null
  const denied = e.outcome === 'denied', ok = e.outcome === 'success'
  const Icon = ok ? CircleCheck : denied ? ShieldX : TriangleAlert
  return (
    <span data-testid="outcome-badge" data-outcome={e.outcome} title={e.error ? `${e.error.code}${e.error.message ? `: ${e.error.message}` : ''}` : undefined}
      className={cn('inline-flex h-5 shrink-0 items-center gap-1 rounded border px-1.5 text-[11px] font-medium whitespace-nowrap',
        ok ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300' : denied ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300' : 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-400', className)}>
      <Icon className="size-3" aria-hidden />{OUTCOME_LABEL[e.outcome]}
    </span>
  )
}

// ------------------------------------------------------------------------------------------------ time
/** A time in the display zone ("14:03" / "2:03 PM"), the absolute moment and zone on hover and focus. */
export function EventTime({ iso, children, className }: { iso: string; children?: ReactNode; className?: string }) {
  const full = `${fmtFull(iso)} (${displayTz()})`
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time dateTime={iso} tabIndex={-1} aria-label={full} className={cn('whitespace-nowrap tabular-nums', className)}>{children ?? fmtHm(iso)}</time>
      </TooltipTrigger>
      <TooltipContent>{full}</TooltipContent>
    </Tooltip>
  )
}
/** "edited 14 times, 09:02–09:31" for a coalesced edit. */
export function CoalescedNote({ e }: { e: ActivityEvent }) {
  if (e.count <= 1) return null
  const span = e.firstTs ? <><EventTime iso={e.firstTs} />–<EventTime iso={e.ts} /></> : null
  return <span className="text-muted-foreground" data-testid="coalesced" data-count={e.count}>{e.action.endsWith('edited') || e.action.endsWith('.edit') ? 'edited' : 'saved'} {e.count} times{span && <>, {span}</>}</span>
}

// ------------------------------------------------------------------------------------------------ target and summary
/** The Studio path of an event's target (a document, asset, schema type, member, …). */
export function targetPath(src: ActivitySource | null, e: ActivityEvent): string | null {
  if (!src || !e.target?.id) return null
  const t = e.target.type
  if (t === 'document' || (e.docType && (!t || t === e.docType))) return src.docPath({ projectId: e.projectId, dataset: e.dataset, type: e.docType ?? null, id: e.target.id })
  if (t === 'asset') return src.assetPath({ projectId: e.projectId, dataset: e.dataset, id: e.target.id })
  if (t === 'schema' || t === 'type') return src.schemaPath({ projectId: e.projectId, dataset: e.dataset, type: t === 'type' ? e.target.id : null })
  return null
}
/** The summary sentence; the target's label inside it links to the target. */
export function Summary({ e, className }: { e: ActivityEvent; className?: string }) {
  const src = useOptionalActivitySource()
  const href = targetPath(src, e)
  const label = e.target?.label
  const i = href && label ? e.summary.indexOf(label) : -1
  if (!href || i < 0) return <span className={className} data-testid="event-summary">{e.summary}</span>
  return (
    <span className={className} data-testid="event-summary">
      {e.summary.slice(0, i)}
      <Link to={href} className="font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" onClick={(ev) => ev.stopPropagation()}>{label}</Link>
      {e.summary.slice(i + label!.length)}
    </span>
  )
}

/** The changed fields by their names in the editor ("Title", "Body › Text"), the stored path on hover; the first `max`, then "+N". */
export function FieldPaths({ paths, type = null, schema, max = 6, className }: { paths: string[] | null | undefined; type?: string | null; schema?: LabelSchema | null; max?: number; className?: string }) {
  if (!paths?.length) return null
  const fields = changedFields(paths, (x) => fieldLabel(x, type, schema))
  const shown = fields.slice(0, max)
  return (
    <span className={cn('inline-flex min-w-0 flex-wrap items-center gap-1', className)} aria-label={`Changed fields: ${fields.map((f) => f.label).join(', ')}`} data-testid="field-paths">
      {shown.map((f) => <span key={f.path} title={f.paths.join(', ')} className="max-w-48 truncate rounded bg-muted px-1 py-px text-[11px] text-muted-foreground">{f.label}</span>)}
      {fields.length > max && <span className="text-[11px] text-muted-foreground" title={fields.slice(max).map((f) => f.label).join(', ')}>+{fields.length - max}</span>}
    </span>
  )
}

/** The documents of a bulk or MCP event, each with its changed fields and links. */
export function DocumentList({ e, docs, compact, schema }: { e: ActivityEvent; docs: ActivityDoc[]; compact?: boolean; schema?: LabelSchema | null }) {
  const src = useOptionalActivitySource()
  return (
    <ul className={cn('divide-y rounded-lg border bg-card', compact && 'text-xs')} data-testid="event-documents">
      {docs.map((d) => {
        const href = src?.docPath({ projectId: e.projectId, dataset: e.dataset, type: d.type, id: d.id })
        const name = d.title || d.id.replace(/^drafts\./, '')
        return (
          <li key={d.id + (d.revision ?? '')} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-2.5 py-1.5 text-sm">
            <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            {href ? <Link to={href} className="min-w-0 truncate font-medium underline-offset-4 hover:underline">{name}</Link> : <span className="min-w-0 truncate font-medium">{name}</span>}
            {d.type && <span className="font-mono text-[11px] text-muted-foreground">{d.type}</span>}
            {d.action && <span className="text-[11px] text-muted-foreground">{d.action}</span>}
            <FieldPaths paths={d.changes} type={d.type} schema={schema} max={4} />
            {href && d.revision && <Link to={`${href}?history=${encodeURIComponent(d.revision)}`} className="ml-auto shrink-0 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">Diff</Link>}
          </li>
        )
      })}
    </ul>
  )
}
/** "12 documents ›": the list of a bulk or MCP event, collapsed in a timeline row. */
export function DocumentsToggle({ e }: { e: ActivityEvent }) {
  const [open, setOpen] = useState(false)
  if (e.documents.length < 2) return null
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <button type="button" onClick={(ev) => ev.stopPropagation()} data-testid="documents-toggle"
          className="inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
          <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} aria-hidden />{e.documents.length} documents
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-1.5" onClick={(ev) => ev.stopPropagation()}><DocumentList e={e} docs={e.documents} compact /></CollapsibleContent>
    </Collapsible>
  )
}

export const zoneNote = () => `${displayTz()} (${tzShort()})`
