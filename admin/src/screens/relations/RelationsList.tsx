// TES-911: the relation map as tables: the same data for the keyboard and for screen readers. A row chooses the point,
// and the panel beside the table says its relations.
import { typeLabel } from '@/lib/schema'
import { useProject } from '@/lib/project'
import type { GraphDocument, GraphTypeRelation, TypeGraph } from '@/lib/relations'
import { relationWords } from '@/lib/relations'
import { StatusBadge } from '@/components/app/common'
import { DataTable, pageRows, useTableState, type Column } from '@/components/app/data-table'

interface Props { selected: string | null; onSelect: (id: string) => void }

export function DocumentsTable({ documents, selected, onSelect }: Props & { documents: GraphDocument[] }) {
  const p = useProject()
  const state = useTableState({ defaultSort: 'in', resetOn: documents.length })
  const type = (d: GraphDocument) => typeLabel(p.schema, d.type)
  const { rows, total } = pageRows(documents, state, (d, sort) => (sort === 'type' ? type(d) : d[sort as 'title' | 'in' | 'out' | 'status']))
  const columns: Column<GraphDocument>[] = [
    { id: 'title', header: 'Document', sortable: true, firstOrder: 'asc', primary: true, cell: (d) => <span className="font-medium">{d.title}</span> },
    { id: 'type', header: 'Type', sortable: true, firstOrder: 'asc', cell: type },
    { id: 'status', header: 'Status', sortable: true, firstOrder: 'asc', cell: (d) => <StatusBadge status={d.status} />, width: '8rem' },
    { id: 'in', header: 'Pointed at by', title: 'Documents that point at it', sortable: true, align: 'right', cell: (d) => d.in.toLocaleString('en'), width: '9rem' },
    { id: 'out', header: 'Points at', title: 'Documents it points at', sortable: true, align: 'right', cell: (d) => d.out.toLocaleString('en'), width: '8rem' },
  ]
  return <DataTable label="Documents and their relations" columns={columns} rows={rows} total={total} state={state} rowKey={(d) => d.id} onRowClick={(d) => onSelect(d.id)} rowLabel={(d) => d.title} selectedKey={selected} itemLabel="documents" maxHeight={null} testId="relations-documents" />
}

export function TypesTable({ graph, selected, onSelect }: Props & { graph: TypeGraph }) {
  const state = useTableState({ defaultSort: 'relations', resetOn: graph.relations.length })
  const title = (t: string) => graph.types.find((x) => x.type === t)?.title ?? t
  const { rows, total } = pageRows(graph.relations, state, (r, sort) => (sort === 'relations' ? r.relations : title(sort === 'from' ? r.from : r.to)))
  const columns: Column<GraphTypeRelation>[] = [
    { id: 'from', header: 'From', sortable: true, firstOrder: 'asc', primary: true, cell: (r) => <span className="font-medium">{title(r.from)}</span> },
    { id: 'fields', header: 'Through', cell: (r) => <span className="text-muted-foreground">{[...new Set(r.fields.map(relationWords))].join(', ')}</span> },
    { id: 'to', header: 'To', sortable: true, firstOrder: 'asc', cell: (r) => title(r.to) },
    { id: 'relations', header: 'Relations', sortable: true, align: 'right', cell: (r) => r.relations.toLocaleString('en'), width: '8rem' },
  ]
  return <DataTable label="Relations between types" columns={columns} rows={rows} total={total} state={state} rowKey={(r) => `${r.from} ${r.to}`} onRowClick={(r) => onSelect(r.from)} rowLabel={(r) => `${title(r.from)} to ${title(r.to)}`}
    rowProps={(r) => ({ 'data-from': r.from, 'aria-current': r.from === selected ? true : undefined })} itemLabel="relations" maxHeight={null} testId="relations-types-table" empty="No relations between these types." />
}
