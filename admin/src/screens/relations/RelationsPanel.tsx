// TES-911: the panel beside the relation map. A document or a type is chosen: its relations in words. Nothing is
// chosen: what stands out in the dataset (nothing points at it, the most linked, targets missing or not published).
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ArrowUpRight, ChevronRight, FileText, X } from 'lucide-react'
import { docPath } from '@/lib/links'
import { typeIcon } from '@/lib/icons'
import { useProject } from '@/lib/project'
import { plural, relationWords, useNeighbours, type FindingRelation, type GraphDocument, type GraphRelation, type TypeGraph } from '@/lib/relations'
import { namedType, typeLabel } from '@/lib/schema'
import { cn } from '@/lib/utils'
import { StatusBadge } from '@/components/app/common'
import { ErrorState } from '@/components/app/StateScreen'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

export interface RelationsPanelProps {
  whole: TypeGraph | undefined
  loading: boolean
  error: unknown
  onRetry: () => unknown
  byType: boolean
  selected: string | null
  centre: string | null
  colour: (type: string) => string
  onClear: () => void
  /** Show a document on the map. */
  onFind: (id: string) => void
  /** The documents of a type. */
  onType: (type: string) => void
  onSelectType: (type: string) => void
  onAround: (id: string) => void
}

export function RelationsPanel(props: RelationsPanelProps) {
  const { byType, selected, whole } = props
  return (
    <aside className="flex w-80 shrink-0 flex-col overflow-y-auto border-l" aria-label={selected ? 'Relations' : 'What stands out'} data-testid="relations-panel">
      {selected && byType && whole ? <TypeRelations key={selected} {...props} type={selected} whole={whole} />
        : selected && !byType ? <DocumentRelations key={selected} {...props} id={selected} />
        : props.error && !whole ? <div className="p-4"><ErrorState size="compact" framed={false} error={props.error} onRetry={props.onRetry} /></div>
        : !whole ? <div className="space-y-3 p-4" role="status" aria-label="Loading">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-7 w-full" />)}</div>
        : <Findings {...props} whole={whole} />}
    </aside>
  )
}

function Head({ icon, title, sub, onClear, children }: { icon: ReactNode; title: string; sub: ReactNode; onClear: () => void; children?: ReactNode }) {
  return (
    <div className="space-y-3 border-b p-4">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center" aria-hidden>{icon}</span>
        <div className="min-w-0 flex-1"><h2 className="text-sm font-semibold [overflow-wrap:anywhere]">{title}</h2><div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">{sub}</div></div>
        <Button type="button" variant="ghost" size="icon-xs" aria-label="Close" onClick={onClear}><X /></Button>
      </div>
      {children}
    </div>
  )
}

const FIRST = 12
/** A titled list in the panel; long ones open further. */
function Group<T>({ title, total, whole = total, items, empty, row, open: start = true, note, testId }: { title: string; total: number; /** Entries there are, when `total` counts something else. */ whole?: number; items: T[]; empty: string; row: (item: T, i: number) => ReactNode; open?: boolean; note?: ReactNode; testId?: string }) {
  const [open, setOpen] = useState(start)
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, FIRST)
  return (
    <section className="border-b px-2 py-2 last:border-b-0" data-testid={testId}>
      <h3>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm font-medium outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50">
          <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />
          <span className="min-w-0 flex-1">{title}</span><span className="text-xs font-normal text-muted-foreground tabular-nums">{total.toLocaleString('en')}</span>
        </button>
      </h3>
      {open && (
        <div className="pb-1">
          {note && <p className="px-2 pt-0.5 pb-1.5 text-xs text-muted-foreground">{note}</p>}
          {items.length ? <ul>{shown.map((x, i) => <li key={i}>{row(x, i)}</li>)}</ul> : <p className="px-2 py-1 text-xs text-muted-foreground">{empty}</p>}
          {items.length > shown.length && <Button type="button" variant="ghost" size="xs" className="ml-1 text-muted-foreground" onClick={() => setAll(true)}>Show {items.length - shown.length} more</Button>}
          {shown.length === items.length && whole > items.length && <p className="px-2 py-1 text-xs text-muted-foreground">The first {items.length} of {whole.toLocaleString('en')}.</p>}
        </div>
      )}
    </section>
  )
}

function Row({ type, icon, title, sub, meta, onClick, colour }: { type: string; icon?: string | null; title: string; sub?: ReactNode; meta?: ReactNode; onClick: () => void; colour?: string }) {
  const p = useProject()
  const Icon = typeIcon(namedType(p.schema, type)) ?? FileText
  return (
    <button type="button" onClick={onClick} data-testid="relations-row" className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50">
      <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-[13px] leading-none" aria-hidden>{icon || <Icon className="size-4 text-muted-foreground" style={colour ? { color: colour } : undefined} />}</span>
      <span className="min-w-0 flex-1"><span className="block truncate">{title}</span>{sub && <span className="block truncate text-xs text-muted-foreground">{sub}</span>}</span>
      {meta !== undefined && <span className="mt-0.5 shrink-0 text-xs text-muted-foreground tabular-nums">{meta}</span>}
    </button>
  )
}

function DocumentRelations({ id, centre, colour, onClear, onFind, onAround }: RelationsPanelProps & { id: string }) {
  const p = useProject()
  const q = useNeighbours(id)
  if (q.error) return <div className="p-4"><ErrorState size="compact" framed={false} error={q.error} onRetry={() => q.refetch()} /></div>
  const doc = q.data?.documents.find((d) => d.id === id)
  if (!q.data || !doc) return <div className="space-y-3 p-4" role="status" aria-label="Loading">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-8 w-full" />)}</div>
  const byId = new Map(q.data.documents.map((d) => [d.id, d]))
  const side = (rows: GraphRelation[], end: 'from' | 'to') => {
    const out = new Map<string, { d: GraphDocument; words: Set<string> }>()
    for (const r of rows) { const d = byId.get(r[end]); if (!d) continue; const e = out.get(d.id); if (e) e.words.add(relationWords(r)); else out.set(d.id, { d, words: new Set([relationWords(r)]) }) }
    return [...out.values()]
  }
  const out = side(q.data.relations.filter((r) => r.from === id), 'to'), into = side(q.data.relations.filter((r) => r.to === id), 'from')
  const Icon = typeIcon(namedType(p.schema, doc.type)) ?? FileText
  const row = ({ d, words }: { d: GraphDocument; words: Set<string> }) => <Row type={d.type} icon={d.icon} title={d.title} sub={[...words].join(', ')} colour={colour(d.type)} onClick={() => onFind(d.id)} />
  return (
    <>
      <Head icon={doc.icon || <Icon className="size-4" style={{ color: colour(doc.type) }} />} title={doc.title} sub={<><span className="truncate">{typeLabel(p.schema, doc.type)}</span><StatusBadge status={doc.status} /></>} onClear={onClear}>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" asChild><Link to={docPath(p.to, doc.type, doc.id)} data-testid="relations-open">Open<ArrowUpRight /></Link></Button>
          {id !== centre && <Button type="button" size="sm" variant="outline" onClick={() => onAround(id)} data-testid="relations-around">Show around it</Button>}
        </div>
      </Head>
      <Group title="Points at" total={doc.out} items={out} empty="Nothing yet." row={row} testId="relations-out" />
      <Group title="Pointed at by" total={doc.in} items={into} empty="No document points at it." row={row} testId="relations-in" />
    </>
  )
}

function TypeRelations({ type, whole, colour, onClear, onType, onSelectType }: RelationsPanelProps & { type: string; whole: TypeGraph }) {
  const p = useProject()
  const t = whole.types.find((x) => x.type === type)
  if (!t) return null
  const Icon = typeIcon(namedType(p.schema, type)) ?? FileText
  const title = (x: string) => whole.types.find((y) => y.type === x)?.title ?? x
  const out = whole.relations.filter((r) => r.from === type), into = whole.relations.filter((r) => r.to === type)
  const sum = (l: { relations: number }[]) => l.reduce((n, r) => n + r.relations, 0)
  const row = (end: 'from' | 'to') => (r: TypeGraph['relations'][number]) =>
    <Row type={r[end]} title={title(r[end])} sub={[...new Set(r.fields.map(relationWords))].join(', ')} meta={r.relations.toLocaleString('en')} colour={colour(r[end])} onClick={() => onSelectType(r[end])} />
  return (
    <>
      <Head icon={<Icon className="size-4" style={{ color: colour(type) }} />} title={t.title} sub={plural(t.documents, 'document')} onClear={onClear}>
        <Button type="button" size="sm" onClick={() => onType(type)} data-testid="relations-show-type">Show its documents</Button>
      </Head>
      <Group title="Points at" total={sum(out)} whole={out.length} items={out} empty="Nothing." row={row('to')} testId="relations-out" />
      <Group title="Pointed at by" total={sum(into)} whole={into.length} items={into} empty="No type points at it." row={row('from')} testId="relations-in" />
    </>
  )
}

function Findings({ whole, onFind, colour }: RelationsPanelProps & { whole: TypeGraph }) {
  const p = useProject()
  const f = whole.findings
  const type = (t: string) => typeLabel(p.schema, t)
  const relation = (r: FindingRelation) => <Row type={r.from.type} title={r.from.title} sub={`${relationWords(r)}: ${r.to?.title ?? r.target}`} colour={colour(r.from.type)} onClick={() => onFind(r.from.id)} />
  return (
    <>
      <div className="border-b p-4"><h2 className="text-sm font-semibold">What stands out</h2><p className="mt-0.5 text-xs text-muted-foreground">Choose a point on the map to see its relations.</p></div>
      {f.missing.checked
        ? <Group title="Target is missing" total={f.missing.total} items={f.missing.relations} open={f.missing.total > 0} empty="Every relation leads to a document." note={f.missing.total > 0 && 'These documents point at one that does not exist.'} row={relation} testId="finding-missing" />
        : <div className="border-b px-4 py-3 text-xs text-muted-foreground" data-testid="finding-missing">Missing targets are listed only for people who can read every document.</div>}
      <Group title="Target is not published" total={f.unpublished.total} items={f.unpublished.relations} open={f.unpublished.total > 0} empty="Published documents point only at published ones." note={f.unpublished.total > 0 && 'Published documents that point at a draft: the website cannot follow the relation.'} row={relation} testId="finding-unpublished" />
      <Group title="Nothing points at it" total={f.unlinked.total} items={f.unlinked.documents} empty="Every document is linked from somewhere." row={(d) => <Row type={d.type} title={d.title} sub={type(d.type)} colour={colour(d.type)} onClick={() => onFind(d.id)} />} testId="finding-unlinked" />
      <Group title="Most linked" total={f.mostLinked.length} items={f.mostLinked} empty="No document is linked yet." row={(d) => <Row type={d.type} title={d.title} sub={type(d.type)} meta={d.links.toLocaleString('en')} colour={colour(d.type)} onClick={() => onFind(d.id)} />} testId="finding-most-linked" />
    </>
  )
}
