// TES-911: Content › Relations: how the documents of the open dataset point at each other. By type first when the
// dataset is large, by document when it is small; around one type or one document; as a map or as a list. The panel
// beside it says the relations of the chosen point in words, or, with nothing chosen, what stands out.
// Everything is read through the person's own access (lib/relations.ts); the view is in the URL, so it can be linked:
// by, focus (a type), doc and depth (a document), types, kinds, limit, show=list.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { ListFilter, Waypoints, X } from 'lucide-react'
import { docPath } from '@/lib/links'
import { typeIcon } from '@/lib/icons'
import { useProject } from '@/lib/project'
import {
  KINDS, MAP_DOCUMENTS, MAP_MORE, OTHER, OPENS_AS_DOCUMENTS, plural, typeColours, useDocumentGraph, useTypeGraph, type DocumentGraph, type RelationKind, type TypeGraph,
} from '@/lib/relations'
import { namedType, typeLabel } from '@/lib/schema'
import { useSearchParams } from '@/lib/search-params'
import { EmptyState, NoMatches, PageHeader } from '@/components/app/layout'
import { ErrorState } from '@/components/app/StateScreen'
import { DocumentPicker } from '@/components/app/DocumentPicker'
import { Notice } from '@/components/app/Notice'
import { useTheme } from '@/components/app/theme'
import type { MapHandle } from '@/components/relations/MapCanvas'
import type { MapLine, MapPoint } from '@/components/relations/layout'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { RelationsPanel } from './RelationsPanel'
import { DocumentsTable, TypesTable } from './RelationsList'

const MapCanvas = lazy(() => import('@/components/relations/MapCanvas'))
const listOf = (v: string | null) => (v ?? '').split(',').filter(Boolean)

export function RelationsPage() {
  const p = useProject()
  const navigate = useNavigate()
  const { resolved } = useTheme()
  const [sp, setSp] = useSearchParams()
  const patch = useCallback((changes: Record<string, string | null>, push = false) => setSp((cur) => {
    const n = new URLSearchParams(cur)
    for (const [k, v] of Object.entries(changes)) { if (v) n.set(k, v); else n.delete(k) }
    return n
  }, { replace: !push }), [setSp])

  const doc = sp.get('doc'), focus = doc ? null : sp.get('focus')
  const depth = sp.get('depth') === '2' ? 2 : 1
  const typesParam = sp.get('types'), kindsParam = sp.get('kinds')
  const types = useMemo(() => listOf(typesParam), [typesParam])
  const kinds = useMemo(() => listOf(kindsParam).filter((k) => KINDS.some((x) => x.kind === k)), [kindsParam])
  const limit = Number(sp.get('limit')) === MAP_MORE ? MAP_MORE : MAP_DOCUMENTS
  const asList = sp.get('show') === 'list'

  const whole = useTypeGraph({ types, kinds })
  const inAll = whole.data?.types.reduce((n, t) => n + t.documents, 0) ?? 0
  const by = sp.get('by') === 'document' || sp.get('by') === 'type' ? sp.get('by')! : inAll <= OPENS_AS_DOCUMENTS ? 'document' : 'type'
  const byType = !doc && !focus && by === 'type'
  const wants = !!doc || !!focus || (by === 'document' && (!!sp.get('by') || !!whole.data))
  const near = useDocumentGraph({ id: doc ?? undefined, depth, focus: focus ?? undefined, types, kinds, limit }, wants)
  const q = byType ? whole : near
  const graph = q.data as (TypeGraph & Partial<DocumentGraph>) | DocumentGraph | undefined
  const documents = byType ? undefined : near.data?.documents

  // ---- the chosen point: a type or a document; the document in the middle to begin with
  const [selected, setSelected] = useState<string | null>(doc)
  useEffect(() => setSelected(doc), [doc, focus, byType])
  const map = useRef<MapHandle>(null)

  const order = useMemo(() => p.schema.types.map((t) => t.name), [p.schema])
  const colour = useMemo(() => typeColours(whole.data?.types ?? near.data?.types ?? [], order, resolved), [whole.data?.types, near.data?.types, order, resolved])
  const drawn = useMemo((): { points: MapPoint[]; lines: MapLine[] } => {
    if (byType) {
      const g = whole.data
      if (!g) return { points: [], lines: [] }
      const shown = g.types.filter((t) => !types.length || types.includes(t.type))
      const most = Math.max(...shown.map((t) => t.documents))
      return {
        points: shown.map((t) => ({ id: t.type, group: t.type, label: t.title, sub: plural(t.documents, 'document'), r: 12 + 32 * Math.sqrt(t.documents / most), colour: colour(t.type), weight: t.documents })),
        lines: g.relations.map((r) => ({ from: r.from, to: r.to, width: 1 + Math.min(5, Math.log10(r.relations) * 1.4), arrow: true })),
      }
    }
    const g = near.data
    if (!g) return { points: [], lines: [] }
    // One line between two documents, however many relations it stands for.
    const pairs = new Map<string, MapLine>()
    for (const r of g.relations) pairs.set(`${r.from}\0${r.to}`, { from: r.from, to: r.to, width: 1 })
    return {
      points: g.documents.map((d) => ({ id: d.id, group: d.type, label: d.title, r: (d.id === doc ? 7 : 3.5) + Math.min(11, Math.sqrt(d.in) * 1.5), colour: colour(d.type), hollow: d.status === 'draft', weight: d.in + d.out * 0.2 })),
      lines: [...pairs.values()],
    }
  }, [byType, whole.data, near.data, types, colour, doc])

  const open = useCallback((id: string) => {
    if (byType) { patch({ focus: id, by: null }, true); return }
    const d = documents?.find((x) => x.id === id)
    if (d) navigate(docPath(p.to, d.type, d.id))
  }, [byType, documents, navigate, p.to, patch])
  /** A document named by the panel or the search: on this map when it is there, else the map around it. */
  const find = useCallback((id: string) => {
    if (documents?.some((d) => d.id === id)) { setSelected(id); map.current?.show(id) }
    else patch({ doc: id, focus: null, by: null, depth: null }, true)
  }, [documents, patch])
  const describe = (id: string) => {
    if (byType) { const t = whole.data?.types.find((x) => x.type === id); return t ? `${t.title}, ${plural(t.documents, 'document')}` : '' }
    const d = documents?.find((x) => x.id === id)
    return d ? `${d.title}, ${typeLabel(p.schema, d.type)}. Points at ${d.out}, pointed at by ${d.in}` : ''
  }

  const filtered = types.length > 0 || kinds.length > 0
  const clear = () => patch({ types: null, kinds: null })
  const empty = !!whole.data && inAll === 0
  const noRelations = !!whole.data && !empty && !Object.keys(whole.data.kinds).length && !doc && !focus
  const nothing = !!graph && !drawn.points.length
  const about = doc ? near.data?.documents?.find((d) => d.id === doc)?.title : focus ? typeLabel(p.schema, focus) : null
  const shownTypes = documents ? (whole.data?.types ?? near.data!.types).filter((t) => documents.some((d) => d.type === t.type)) : []

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="relations-page">
      <div className="shrink-0 space-y-4 border-b px-4 pt-6 pb-3 sm:px-6">
        <PageHeader title="Relations" description="How your documents point at each other: relation fields, mentions, links in text and the page tree." actions={<>
          <DocumentPicker label="Find a document" emptyLabel="Find a document…" value="" onChange={(id) => { if (id) find(id) }} className="w-56" />
          <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={asList ? 'list' : 'map'} onValueChange={(v) => { if (v) patch({ show: v === 'list' ? 'list' : null }) }} aria-label="Show as" data-testid="relations-show">
            <ToggleGroupItem value="map" className="px-3">Map</ToggleGroupItem>
            <ToggleGroupItem value="list" className="px-3">List</ToggleGroupItem>
          </ToggleGroup>
        </>} />
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="View and filters">
          <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={doc || focus ? '' : by} aria-label="Show" data-testid="relations-by"
            onValueChange={(v) => { if (v || doc || focus) patch({ by: v || by, doc: null, focus: null, depth: null }, true) }}>
            <ToggleGroupItem value="type" className="px-3">Types</ToggleGroupItem>
            <ToggleGroupItem value="document" className="px-3">Documents</ToggleGroupItem>
          </ToggleGroup>
          {(doc || focus) && (
            <span className="flex h-8 min-w-0 items-center gap-1 rounded-md border bg-accent/50 pr-1 pl-2.5 text-sm" data-testid="relations-about">
              <span className="shrink-0 text-muted-foreground">{doc ? 'Around' : 'Only'}</span>
              <span className="max-w-56 truncate font-medium">{about ?? '…'}</span>
              <Button type="button" variant="ghost" size="icon-xs" aria-label="Show the whole project" onClick={() => patch({ doc: null, focus: null, depth: null }, true)}><X /></Button>
            </span>
          )}
          {doc && (
            <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={String(depth)} onValueChange={(v) => { if (v) patch({ depth: v === '2' ? '2' : null }) }} aria-label="Steps from the document" data-testid="relations-depth">
              <ToggleGroupItem value="1" className="px-3">1 step</ToggleGroupItem>
              <ToggleGroupItem value="2" className="px-3">2 steps</ToggleGroupItem>
            </ToggleGroup>
          )}
          <Choices label="Types" all="All types" testId="relations-types" value={types} onChange={(v) => patch({ types: v.join(',') || null })}
            options={(whole.data?.types ?? []).map((t) => ({ value: t.type, label: t.title, count: t.documents }))} />
          <Choices label="Relations" all="All relations" testId="relations-kinds" value={kinds} onChange={(v) => patch({ kinds: v.join(',') || null })}
            options={KINDS.filter((k) => whole.data?.kinds[k.kind] || kinds.includes(k.kind)).map((k) => ({ value: k.kind, label: k.label, count: whole.data?.kinds[k.kind as RelationKind] ?? 0 }))} />
        </div>
      </div>

      {!byType && near.data?.truncated && (
        <Notice tone="info" bar="top" size="sm" data-testid="relations-limit"
          actions={limit < MAP_MORE ? <Button type="button" size="xs" variant="outline" onClick={() => patch({ limit: String(MAP_MORE) })}>Show up to {MAP_MORE.toLocaleString('en')}</Button> : undefined}>
          {near.data.documents.length < near.data.total.documents
            ? <>The {near.data.documents.length.toLocaleString('en')} most linked of {near.data.total.documents.toLocaleString('en')} documents. Choose types, or open one type, to see the others.</>
            : <>{near.data.relations.length.toLocaleString('en')} of {near.data.total.relations.toLocaleString('en')} relations. Choose types or relations to see the others.</>}
        </Notice>
      )}

      <div className="flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1" aria-busy={q.isFetching || undefined}>
          {q.error && !graph ? <div className="flex h-full items-center justify-center p-6"><ErrorState framed={false} error={q.error} onRetry={() => q.refetch()}
              title={doc && (q.error as { status?: number }).status === 404 ? 'This document is not here' : undefined}
              description={doc && (q.error as { status?: number }).status === 404 ? 'It was deleted, or you do not have access to it.' : undefined}
              action={doc ? <Button type="button" size="sm" variant="outline" onClick={() => patch({ doc: null, depth: null })}>Show the whole project</Button> : undefined} /></div>
            : empty ? <div className="flex h-full items-center justify-center"><EmptyState icon={Waypoints} title="No documents yet">The map fills up as you write documents and point them at each other.</EmptyState></div>
            : noRelations ? <div className="flex h-full items-center justify-center"><EmptyState icon={Waypoints} title="No relations yet">Documents point at each other through a relation field, a mention or a link in text. Add a relation field to a type, or type @ in a text.</EmptyState></div>
            : !graph ? <MapSkeleton />
            : nothing ? <div className="flex h-full items-center justify-center">{filtered ? <NoMatches filtered onClear={clear} /> : <EmptyState icon={Waypoints} title="No documents of this type">There is nothing to show around it.</EmptyState>}</div>
            : asList ? (
              <div className="h-full overflow-y-auto p-4 sm:p-6">
                {byType ? <TypesTable graph={whole.data!} selected={selected} onSelect={setSelected} />
                  : <DocumentsTable documents={near.data!.documents} selected={selected} onSelect={setSelected} />}
              </div>
            ) : (
              <Suspense fallback={<MapSkeleton />}>
                <MapCanvas ref={map} points={drawn.points} lines={drawn.lines} centre={doc ?? undefined} roomy={byType} selected={selected} onSelect={setSelected} onOpen={open} describe={describe}
                  label={byType ? `Map of ${plural(drawn.points.length, 'type')}` : `Map of ${plural(drawn.points.length, 'document')}`} />
                {!byType && <Legend types={shownTypes} colour={colour} drafts={documents!.some((d) => d.status === 'draft')} />}
              </Suspense>
            )}
        </div>
        {!empty && <RelationsPanel whole={whole.data} loading={whole.isLoading} error={whole.error} onRetry={() => whole.refetch()} byType={byType} selected={selected} centre={doc} colour={colour}
          onClear={() => setSelected(null)} onFind={find} onType={(t) => patch({ focus: t, doc: null, by: null }, true)} onSelectType={setSelected} onAround={(id) => patch({ doc: id, focus: null, by: null, depth: null }, true)} />}
      </div>
    </div>
  )
}

/** Which colour is which type; the shape for drafts. */
function Legend({ types, colour, drafts }: { types: { type: string; title: string }[]; colour: (t: string) => string; drafts: boolean }) {
  const p = useProject()
  const { resolved } = useTheme()
  const named = types.filter((t) => colour(t.type) !== OTHER[resolved])
  return (
    <div className="pointer-events-none absolute bottom-3 left-3 max-w-[calc(100%-5rem)] rounded-lg border bg-background/90 px-3 py-2 text-xs" data-testid="relations-legend">
      <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5" aria-label="Colours">
        {named.map((t) => { const Icon = typeIcon(namedType(p.schema, t.type)); return <li key={t.type} className="flex items-center gap-1.5"><Icon className="size-3.5" style={{ color: colour(t.type) }} aria-hidden />{t.title}</li> })}
        {types.length > named.length && <li className="text-muted-foreground">{plural(types.length - named.length, 'other type')}</li>}
        {drafts && <li className="text-muted-foreground">An outline is a draft</li>}
      </ul>
    </div>
  )
}

function Choices({ label, all, options, value, onChange, testId }: { label: string; all: string; options: { value: string; label: string; count: number }[]; value: string[]; onChange: (v: string[]) => void; testId: string }) {
  const chosen = options.filter((o) => value.includes(o.value))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" data-testid={testId} aria-label={`${label}: ${value.length ? chosen.map((o) => o.label).join(', ') : all}`}>
          <ListFilter />{!value.length ? all : chosen.length === 1 ? chosen[0].label : `${value.length} ${label.toLowerCase()}`}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 min-w-60 overflow-y-auto">
        {options.map((o) => (
          <DropdownMenuCheckboxItem key={o.value} checked={value.includes(o.value)} onSelect={(e) => e.preventDefault()} onCheckedChange={(on) => onChange(on ? [...value, o.value] : value.filter((v) => v !== o.value))}>
            <span className="min-w-0 flex-1 truncate">{o.label}</span><span className="pl-4 text-xs text-muted-foreground tabular-nums">{o.count.toLocaleString('en')}</span>
          </DropdownMenuCheckboxItem>
        ))}
        {!options.length && <p className="px-2 py-1.5 text-sm text-muted-foreground">Nothing to choose from yet.</p>}
        {value.length > 0 && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => onChange([])}>{all}</DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function MapSkeleton() {
  return (
    <div className="flex h-full items-center justify-center" role="status" aria-label="Loading the map">
      <div className="relative h-56 w-80">
        {[[0, 40, 40], [90, 0, 28], [130, 90, 64], [230, 30, 36], [260, 150, 28], [50, 160, 32]].map(([left, top, s], i) => <Skeleton key={i} className="absolute rounded-full" style={{ left, top, width: s, height: s }} />)}
      </div>
    </div>
  )
}
