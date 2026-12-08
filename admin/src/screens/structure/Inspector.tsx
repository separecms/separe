// Settings › Structure: everything about the item selected in the preview: what it is, where it lives in the desk and in
// the JSON, which documents it lists (types, the GROQ filter with its parameters, ordering, initial values, the live
// count), the JSON fragment and the `S` builder code that produces it.
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { ArrowUpRight, Braces, ExternalLink, Info } from 'lucide-react'
import { useProject } from '@/lib/project'
import { namedType } from '@/lib/schema'
import { typeIcon } from '@/lib/icons'
import { fullDate } from '@/lib/time'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { CopyButton } from '@/components/app/common'
import { highlight, type Lang } from '@/components/app/CodeEditor'
import { cn } from '@/lib/utils'
import { safeHref } from '@/lib/urls'
import type { ResolvedItem, ResolvedPane, ResolveResult, Structure, StructureItem } from '@/components/structure/api'
import { CountBadge, itemIcon } from '@/components/structure/StructurePane'
import { structureIcon } from '@/components/structure/icons'
import { usePaneDocs, useDocExists } from './data'
import { badgeLabel, builderCode, dynamicSourceLabel, getAtPath, KIND_LABEL, rowKindLabel } from './model'
import type { PreviewSelection } from './Preview'

/** The selected row, the pane it opens and its place in the JSON. */
export interface InspectTarget { row: ResolvedItem | null; pane: ResolvedPane | null; deskPath: string[]; fragment: StructureItem | undefined }

export function inspectTarget(data: ResolveResult | undefined, sel: PreviewSelection, structure: Structure): InspectTarget | null {
  const panes = data?.panes ?? []
  if (!panes.length) return null
  const depth = Math.min(sel.path.length, panes.length - 1)
  const list = panes[depth]
  if (sel.leaf && list?.kind === 'list') {
    const row = list.items.find((x) => x.id === sel.leaf) ?? null
    return { row, pane: null, deskPath: sel.path.slice(0, depth), fragment: frag(structure, row) }
  }
  if (depth === 0) return { row: null, pane: panes[0], deskPath: [], fragment: undefined }
  const parent = panes[depth - 1]
  const row = parent?.kind === 'list' ? parent.items.find((x) => x.id === sel.path[depth - 1]) ?? null : null
  return { row, pane: panes[depth], deskPath: sel.path.slice(0, depth), fragment: frag(structure, row) }
}
const frag = (structure: Structure, row: ResolvedItem | null) => (row?.source ? getAtPath(structure, row.source) as StructureItem | undefined : undefined)

export function Inspector({ target, structure, meta, onShowJson, className }: {
  target: InspectTarget | null
  structure: Structure
  meta: { source: 'custom' | 'default'; version: number; updatedAt: string | null }
  onShowJson: (path: string) => void
  className?: string
}) {
  const p = useProject()
  if (!target) return <aside className={cn('rounded-lg border bg-background p-4', className)} aria-label="Inspector"><Skeleton className="h-5 w-40" /><Skeleton className="mt-4 h-24 w-full" /></aside>
  const { row, pane, deskPath, fragment } = target

  // Root: the Structure itself.
  if (!row) {
    const kinds = new Map<string, number>()
    const walk = (items: StructureItem[]) => { for (const it of items) { kinds.set(it.kind, (kinds.get(it.kind) ?? 0) + 1); if (it.children) walk(it.children) } }
    walk(structure.items)
    const top = pane?.kind === 'list' ? pane.items.filter((x) => x.kind !== 'divider').length : 0
    return (
      <aside className={cn('min-w-0 space-y-4 rounded-lg border bg-background p-4', className)} aria-label="Inspector" data-testid="structure-inspector">
        <Head icon={null} title={structure.title || 'Content'} kind="Structure root" href={p.to('content')} />
        <p className="text-sm text-muted-foreground">Select an item in the preview to see its definition, the documents it lists, its JSON and the builder code that produces it.</p>
        <Facts>
          <Fact label="Source">{meta.source === 'custom' ? `Custom Structure, version ${meta.version}` : 'Default, generated from the schema'}</Fact>
          {meta.updatedAt && <Fact label="Last change">{fullDate(meta.updatedAt)}</Fact>}
          <Fact label="Top-level rows">{top} you can see</Fact>
          <Fact label="Items in the JSON">
            <span className="flex flex-wrap gap-1">{[...kinds].map(([k, n]) => <Badge key={k} variant="secondary" className="font-normal">{n} × {KIND_LABEL[k as keyof typeof KIND_LABEL] ?? k}</Badge>)}</span>
          </Fact>
        </Facts>
      </aside>
    )
  }

  const Icon = itemIcon(row, (t) => typeIcon(namedType(p.schema, t)))
  const list = pane?.kind === 'documents' ? pane.list : null
  const types = list?.types ?? (row.type ? [row.type] : fragment?.types ?? [])
  const openHref = row.opens === 'link' ? row.url : row.opens === 'tool' ? undefined : p.to('content', ...deskPath)
  const params = list ? Object.fromEntries(Object.entries(list.params).filter(([k, v]) => !(k === 'site' && v === null))) : {}
  const query = list ? `*[_type in $_types${list.filter ? ` && (${list.filter})` : ''}${list.siteTypes.length ? ' && (!(_type in $_siteTypes) || $site in _sites)' : ''}]` : ''
  const note = fragment?.kind === 'documentTypes' ? 'One of the rows S.documentTypeListItems() (kind "documentTypes") expands to: one per document type.'
    : fragment?.kind === 'type' && row.kind === 'document' ? 'A type item for a singleton type opens its one document instead of a list.'
    : row.dynamic ? `Generated by the dynamic item "${row.dynamic}" from the data; the JSON below is its child template ($value and $title are filled in per row).`
    : null
  const parentDynamic = row.dynamic && row.source ? getAtPath(structure, row.source.replace(/\.child$/, '')) as StructureItem | undefined : undefined

  return (
    <aside className={cn('min-w-0 space-y-5 rounded-lg border bg-background p-4', className)} aria-label="Inspector" data-testid="structure-inspector">
      <Head icon={<Icon className="size-4" />} title={row.title || 'Untitled'} kind={rowKindLabel(row, fragment)} href={openHref} external={row.opens === 'link'} />
      {note && <p className="flex gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground"><Info className="mt-px size-3.5 shrink-0" />{note}</p>}
      <Facts>
        {row.opens !== 'link' && row.opens !== 'tool' && <Fact label="Desk path"><code className="font-mono text-xs break-all">/content/{deskPath.join('/')}</code></Fact>}
        <Fact label="ID (URL segment)"><code className="font-mono text-xs">{row.id}</code></Fact>
        {row.source && (
          <Fact label="JSON path">
            <button type="button" onClick={() => onShowJson(row.source!)} className="inline-flex items-center gap-1 rounded font-mono text-xs underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50" data-testid="inspector-json-path">
              <Braces className="size-3.5" />{row.source}
            </button>
          </Fact>
        )}
        <Fact label="Icon">
          <span className="inline-flex items-center gap-1.5"><Icon className="size-4 text-muted-foreground" />{row.icon ? <code className="font-mono text-xs">{row.icon}</code> : <span className="text-muted-foreground">default</span>}</span>
        </Fact>
        {types.length > 0 && (
          <Fact label={types.length === 1 ? 'Document type' : 'Document types'}>
            <span className="flex flex-wrap gap-1">{types.map((t) => <TypeChip key={t} name={t} />)}</span>
          </Fact>
        )}
        {list && <Fact label="Documents"><DocCount list={list} /></Fact>}
        {pane?.kind === 'list' && <Fact label="Child items">{pane.items.filter((x) => x.kind !== 'divider').length}</Fact>}
        {pane?.kind === 'document' && <Fact label="Document"><DocState id={pane.documentId} /></Fact>}
        {row.badge && <Fact label="Badge"><span className="inline-flex flex-wrap items-center gap-2"><CountBadge badge={row.badge} />{fragment?.badge !== undefined && <span className="text-xs text-muted-foreground">{badgeLabel(fragment.badge)}</span>}</span></Fact>}
        {parentDynamic && <Fact label="Generated from">{dynamicSourceLabel(parentDynamic.source)}{list?.params.value !== undefined && <> · <code className="font-mono text-xs">$value = {JSON.stringify(list.params.value)}</code></>}</Fact>}
        {fragment?.kind === 'dynamic' && <Fact label="Rows from">{dynamicSourceLabel(fragment.source)}{fragment.limit ? ` (at most ${fragment.limit})` : ''}</Fact>}
        {row.url && <Fact label="URL"><a href={safeHref(row.url)} target="_blank" rel="noreferrer" className="font-mono text-xs break-all underline underline-offset-4">{row.url}</a></Fact>}
        {row.plugin && <Fact label="Plugin tool"><code className="font-mono text-xs">{row.plugin} › {row.tool}</code></Fact>}
        {(fragment?.roles?.length || fragment?.hiddenFor?.length || fragment?.sites?.length) ? (
          <Fact label="Visible to">
            {[fragment.roles?.length ? `roles ${fragment.roles.join(', ')}` : null, fragment.hiddenFor?.length ? `not ${fragment.hiddenFor.join(', ')}` : null, fragment.sites?.length ? `websites ${fragment.sites.join(', ')}` : null].filter(Boolean).join(' · ')}
          </Fact>
        ) : null}
        {row.description && <Fact label="Description">{row.description}</Fact>}
      </Facts>

      {list && (
        <section className="space-y-2" aria-label="Query">
          <h3 className="text-xs font-medium text-muted-foreground">What the list runs</h3>
          <Code code={query} lang="groq" label="GROQ filter" testId="inspector-filter" />
          <Code code={JSON.stringify({ _types: list.types, ...params, ...(list.siteTypes.length ? { _siteTypes: list.siteTypes } : {}) }, null, 2)} lang="json" label="Parameters" />
          <Facts>
            <Fact label="Ordering">{list.ordering.length ? list.ordering.map((o) => `${o.field} ${o.direction ?? 'asc'}`).join(', ') : <span className="text-muted-foreground">last edited first (editors can change the sort)</span>}</Fact>
            <Fact label="Initial values">{Object.keys(list.initialValues).length ? <code className="font-mono text-xs break-all">{JSON.stringify(list.initialValues)}</code> : <span className="text-muted-foreground">none</span>}</Fact>
          </Facts>
        </section>
      )}

      {fragment && <Code code={JSON.stringify(fragment, null, 2)} lang="json" label={`JSON · ${row.source}`} testId="inspector-json" />}
      {fragment && <Code code={builderCode(fragment)} lang="groq" label="Builder code (separe/structure)" testId="inspector-builder" />}
    </aside>
  )
}

function Head({ icon, title, kind, href, external }: { icon: ReactNode; title: string; kind: string; href?: string; external?: boolean }) {
  return (
    <header className="flex flex-wrap items-start gap-x-3 gap-y-2">
      <div className="min-w-0 flex-1">
        <h2 className="flex min-w-0 items-center gap-2 text-base font-semibold">{icon && <span className="shrink-0 text-muted-foreground">{icon}</span>}<span className="truncate">{title}</span></h2>
        <p className="mt-0.5 text-xs text-muted-foreground" data-testid="inspector-kind">{kind}</p>
      </div>
      {href && (
        <Button variant="outline" size="sm" asChild data-testid="inspector-open">
          {external ? <a href={safeHref(href)} target="_blank" rel="noreferrer">Open link<ExternalLink /></a> : <Link to={href}>Open in Content<ArrowUpRight /></Link>}
        </Button>
      )}
    </header>
  )
}

function Facts({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-1 gap-x-4 gap-y-2.5 text-sm sm:grid-cols-[minmax(8rem,auto)_minmax(0,1fr)]">{children}</dl>
}
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <><dt className="text-xs font-medium text-muted-foreground sm:pt-0.5">{label}</dt><dd className="min-w-0 break-words">{children}</dd></>
}

function TypeChip({ name }: { name: string }) {
  const p = useProject()
  const t = namedType(p.schema, name)
  const Icon = structureIcon(undefined, typeIcon(t))
  return (
    <Link to={p.to('schema', name)} className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50" title={`Open the ${name} type in Schema`}>
      <Icon className="size-3.5 text-muted-foreground" />{name}
    </Link>
  )
}

function DocCount({ list }: { list: NonNullable<Parameters<typeof usePaneDocs>[1]> }) {
  const p = useProject()
  const q = usePaneDocs(p, list)
  const total = q.data?.pages[0]?.total
  if (q.error) return <span className="text-destructive">{(q.error as Error).message}</span>
  return total === undefined ? <Skeleton className="h-4 w-16" /> : <span data-testid="inspector-count">{total} matching now</span>
}

function DocState({ id }: { id: string }) {
  const p = useProject()
  const q = useDocExists(p, id)
  return <span><code className="font-mono text-xs">{id}</code> · {q.isLoading ? '…' : q.data ? <>exists, edited {fullDate(q.data._updatedAt)}</> : 'not created yet'}</span>
}

/** A read-only, syntax-highlighted code block with a Copy button. */
export function Code({ code, lang, label, testId, className, maxHeight = 'max-h-80' }: { code: string; lang: Lang; label: string; testId?: string; className?: string; maxHeight?: string }) {
  return (
    <div className={cn('min-w-0 overflow-hidden rounded-lg border bg-muted/30', className)} data-testid={testId}>
      <div className="flex min-h-8 items-center justify-between gap-2 border-b bg-muted/40 py-0.5 pr-1 pl-3">
        <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">{label}</span>
        <CopyButton text={code} size="xs" variant="ghost" className="shrink-0" label="Copy" />
      </div>
      <pre className={cn('overflow-auto p-3 font-mono text-xs leading-5 break-words whitespace-pre-wrap [overflow-wrap:anywhere]', maxHeight)}>{highlight(code, lang)}</pre>
    </div>
  )
}
