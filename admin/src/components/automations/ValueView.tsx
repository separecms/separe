// TES-857: a run's value (a step's input or output, the trigger's data or input) as a readable list: labelled rows,
// documents as links with their titles, dates and links in words, long text collapsed, nested values indented
// (value-rows.ts decides what each value is). **JSON** shows the raw value as a tree for developers; the choice is
// remembered. Copy copies the JSON either way.
import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { ChevronRight, ExternalLink, FileText, KeyRound, Lock } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useStoredState } from '@/lib/hooks'
import { useProjectMembers } from '@/lib/queries'
import { fullDate } from '@/lib/time'
import { typeLabel } from '@/lib/schema'
import { titleSelectExpr } from '@/lib/preview'
import type { TypeDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { CopyButton } from '@/components/app/common'
import { JsonTree } from '@/components/app/JsonTree'
import { describeTop, type Row, type Shown, type ValueSchema } from './value-rows'

type View = 'readable' | 'json'

/**
 * A labelled box with a value: readable rows, or the JSON tree. `copy` adds a Copy button (the JSON). `skip` leaves keys
 * out of the readable rows that the page shows elsewhere (the JSON keeps them); `scroll={false}` lets the box grow
 * with the page instead of scrolling inside it.
 */
export function ValueBox({ label, value, schema, copy, className, testId, skip, scroll = true }: { label: string; value: unknown; schema?: unknown; copy?: boolean; className?: string; testId?: string; skip?: string[]; scroll?: boolean }) {
  const [view, setView] = useStoredState<View>('automations.valueView', 'readable')
  return (
    <div className={cn('space-y-1', className)} data-testid={testId} data-view={view}>
      <div className="flex min-h-6 items-center gap-2 text-xs font-medium text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <ToggleGroup type="single" size="sm" variant="outline" value={view} onValueChange={(v) => v && setView(v as View)} aria-label={`Show ${label.toLowerCase()} as`} className="h-6">
          <ToggleGroupItem value="readable" className="h-6 px-2 text-[11px] font-normal" data-testid="value-view-readable">Readable</ToggleGroupItem>
          <ToggleGroupItem value="json" className="h-6 px-2 text-[11px] font-normal" data-testid="value-view-json">JSON</ToggleGroupItem>
        </ToggleGroup>
        {copy && <CopyButton text={JSON.stringify(value, null, 2) ?? 'null'} size="icon-sm" variant="ghost" label={`Copy ${label.toLowerCase()} as JSON`} className="size-6" />}
      </div>
      <div className={cn('rounded-md border bg-muted/30', scroll ? 'max-h-96 overflow-auto' : 'overflow-x-auto')}>
        {view === 'json'
          ? <div className="py-1.5"><JsonTree value={value} openDepth={1} label={label} /></div>
          : <div className="px-3 py-2"><ValueList value={value} schema={schema as ValueSchema | undefined} label={label} skip={skip} /></div>}
      </div>
    </div>
  )
}

/** A value as labelled rows (an object) or as one value. */
export function ValueList({ value, schema, label, skip }: { value: unknown; schema?: ValueSchema; label?: string; skip?: string[] }) {
  const top = describeTop(value, schema, skip)
  if ('rows' in top) return <Rows rows={top.rows} label={label} />
  return <div className="text-sm"><ShownValue s={top.shown} /></div>
}

function Rows({ rows, label, nested }: { rows: Row[]; label?: string; nested?: boolean }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">Nothing</p>
  return (
    // Labels beside their values where there is room (a container of 18 rem or more), above them where there is not
    // (deeply nested values in a narrow card).
    <div className={cn('@container min-w-0', nested && 'border-l pl-3')}>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 text-sm @2xs:grid-cols-[minmax(5rem,min(11rem,35%))_minmax(0,1fr)]" aria-label={label}>
        {rows.map((r) => (
          <div key={r.key} className="contents" data-key={r.key}>
            <dt className="min-w-0 truncate pt-px text-muted-foreground @max-2xs:-mb-1 @max-2xs:text-xs" title={r.label === r.key ? r.key : `${r.label} (${r.key})`}>{r.label}</dt>
            <dd className="min-w-0 [overflow-wrap:anywhere]"><ShownValue s={r.shown} /></dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/** A person by name (the project's members), with the agent that acted for them; the id as its tooltip. */
function PersonValue({ s }: { s: Extract<Shown, { kind: 'person' }> }) {
  const p = useProject()
  const members = useProjectMembers(p.pid, !s.label)
  const name = s.label ?? members.data?.find((m) => m.id === s.id)?.name ?? null
  return (
    <span title={s.id}>
      {name ?? <span className="font-mono text-xs [overflow-wrap:anywhere]">{s.id}</span>}
      {s.agent && <span className="text-muted-foreground"> through {s.agent}</span>}
    </span>
  )
}

/** One value in words, without a label (a value-rows `Shown`). */
export function ShownValue({ s }: { s: Shown }): ReactNode {
  switch (s.kind) {
    case 'empty': return <span className="text-muted-foreground">Empty</span>
    case 'bool': return <span>{s.value ? 'Yes' : 'No'}</span>
    case 'number': return <span className="tabular-nums">{s.value.toLocaleString()}</span>
    case 'date': return <time dateTime={s.value} title={s.value}>{fullDate(s.value)}</time>
    case 'url': return <a href={s.value} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-center gap-1 underline-offset-4 hover:underline"><span className="min-w-0 truncate">{s.value}</span><ExternalLink className="size-3 shrink-0 text-muted-foreground" aria-hidden /></a>
    case 'secret': return <Badge variant="outline" className="gap-1 font-normal" title="A stored secret; its value is never shown"><KeyRound className="size-3" aria-hidden />Secret <span className="font-mono">{s.name}</span></Badge>
    case 'text': return s.long ? <LongText text={s.value} /> : <span className="whitespace-pre-wrap" title={s.raw}>{s.value}</span>
    case 'document': return <DocumentValue s={s} />
    case 'person': return <PersonValue s={s} />
    case 'list': return (
      <span className="flex flex-wrap items-center gap-1">
        {s.items.map((x, i) => x.kind === 'document' ? <DocumentValue key={i} s={x} /> : <Badge key={i} variant="secondary" className="max-w-full font-normal [overflow-wrap:anywhere] whitespace-normal"><ShownValue s={x} /></Badge>)}
        {s.more > 0 && <span className="text-xs text-muted-foreground">and {s.more} more</span>}
      </span>
    )
    case 'items': return (
      <ol className="space-y-1.5">
        {s.items.map((x, i) => (
          <li key={i} className="flex min-w-0 gap-2">
            <span className="w-5 shrink-0 pt-px text-right text-xs tabular-nums text-muted-foreground">{i + 1}.</span>
            <div className="min-w-0 flex-1">{x.kind === 'group' ? <Rows rows={x.rows} nested /> : <ShownValue s={x} />}</div>
          </li>
        ))}
        {s.more > 0 && <li className="pl-7 text-xs text-muted-foreground">and {s.more} more (see JSON)</li>}
      </ol>
    )
    case 'group': return <Rows rows={s.rows} nested />
    case 'json': return <code className="font-mono text-xs [overflow-wrap:anywhere]">{JSON.stringify(s.value)}</code>
  }
}

/** Long text: the first lines, and all of it on request. */
function LongText({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <span className="block space-y-0.5">
      <span className={cn('block whitespace-pre-wrap', !open && 'line-clamp-3')}>{text}</span>
      <Button type="button" size="xs" variant="link" className="h-auto p-0 text-xs" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Show less' : `Show all (${text.length.toLocaleString()} characters)`}</Button>
    </span>
  )
}

/** A document: a link with its title (looked up for an id), its type, and its fields on request. */
export function DocumentValue({ s, compact }: { s: Extract<Shown, { kind: 'document' }>; /** the title alone (a sentence) */ compact?: boolean }) {
  const p = useProject()
  const [open, setOpen] = useState(false)
  const docTypes = p.schema.types.filter((t): t is TypeDef => t.type === 'document' && p.canReadType(t.name))
  // An id or a reference: its type and title from the server (drafts first), once per id.
  const brief = useQuery({
    queryKey: ['automation-value-doc', p.pid, p.ds, s.id],
    queryFn: () => p.papi.query<{ _type: string; title: unknown } | null>(p.ds, `*[_id in [$id, "drafts." + $id]] | order(_id desc)[0]{_type, "title": ${titleSelectExpr(docTypes)}}`, { id: s.id, lang: p.defaultLocale }, 'raw', 'studio.automation-run'),
    enabled: !s.type && !s.restricted && docTypes.length > 0, staleTime: 60_000, retry: false,
  })
  if (s.restricted) return <span className="inline-flex items-center gap-1 text-muted-foreground" title={s.id}><Lock className="size-3.5" aria-hidden />A document you cannot see</span>
  const type = s.type ?? brief.data?._type
  const title = s.title ?? (typeof brief.data?.title === 'string' && brief.data.title !== s.id ? brief.data.title : undefined)
  const linkable = !!type && docTypes.some((t) => t.name === type)
  const name = <>{title ?? <span className="font-mono text-xs">{s.id}</span>}</>
  return (
    // Open, its fields take the row's whole width (a shrink-to-fit box would squeeze nested rows to a letter per line).
    <span className={cn('max-w-full flex-col', open ? 'flex w-full' : 'inline-flex')}>
      <span className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5" data-document={s.id}>
        <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        {linkable ? <Link to={p.to('content', type, s.id)} className="min-w-0 font-medium underline-offset-4 hover:underline">{name}</Link> : <span className="min-w-0">{name}</span>}
        {type && !compact && <span className="text-xs text-muted-foreground">{typeLabel(p.schema, type)}</span>}
        {!type && brief.isSuccess && !brief.data && <span className="text-xs text-muted-foreground">not found</span>}
        {title && !compact && <span className="font-mono text-[11px] text-muted-foreground">{s.id}</span>}
        {!!s.fields?.length && !compact && (
          <Button type="button" size="xs" variant="ghost" className="h-5 gap-0.5 px-1 text-xs font-normal text-muted-foreground" onClick={() => setOpen(!open)} aria-expanded={open}>
            <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} aria-hidden />{open ? 'Hide fields' : `${s.fields.length} field${s.fields.length === 1 ? '' : 's'}`}
          </Button>
        )}
      </span>
      {open && s.fields && <span className="mt-1.5 block"><Rows rows={s.fields} nested /></span>}
    </span>
  )
}
