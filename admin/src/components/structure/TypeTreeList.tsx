// Type tree list: a list of document types grouped by the project's Content structure, the same
// hierarchy editors see in Content. Built once for the screens that switch something per type (SEO › Content types and
// sitemap settings, Share images › Types and templates, the plugins' Applies to settings) and exported to plugins from
// `@separecms/studio` as `useStructureTypes()` and `TypeTreeList`. The grouping itself is ./typeTree.ts (pure, tested).
//
// Groups are buttons with aria-expanded, show "2 of 3 get SEO" and remember being collapsed per screen (local
// storage, guarded); groups of private types only start collapsed with the lock. Rows keep the screen's own control.
import { useId, useMemo, type ReactNode } from 'react'
import { ChevronRightIcon, FileTextIcon, FolderIcon, Lock, RefreshCwIcon } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useStoredState } from '@/lib/hooks'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/app/layout'
import { PrivateBadge, PRIVATE_HINT } from '@/components/app/Private'
import { useStructureState } from './api'
import { structureIcon } from './icons'
import { isCollapsed, typeTree, type TypeTreeGroupNode, type TypeTreeNode, type TypeTreeTypeInfo, type TypeTreeTypeNode } from './typeTree'
import { plural } from '@/lib/format'

export type { TypeTreeGroupNode, TypeTreeNode, TypeTreeSectionNode, TypeTreeTypeNode } from './typeTree'

export interface StructureTypes {
  /** The types grouped by the Content structure; empty while it loads; the flat list by title when it failed. */
  tree: TypeTreeNode[]
  /** "custom" (the project's structure), "default" (generated from the schema), null while loading or after an error. */
  source: 'custom' | 'default' | null
  isLoading: boolean
  error: unknown
  refetch: () => void
}

/**
 * The document types grouped like Content. `types`: the type names a screen lists (default: every document type of
 * the schema). Names the schema does not know show under "Other types" by their name.
 */
export function useStructureTypes(types?: string[]): StructureTypes {
  const p = useProject()
  const q = useStructureState(p)
  const wanted = types ? types.join('\n') : null
  const list = useMemo<TypeTreeTypeInfo[]>(() => {
    const docTypes = (p.schema?.types ?? []).filter((t) => t.type === 'document')
    if (wanted === null) return docTypes
    const names = new Set(wanted.split('\n').filter(Boolean))
    const known = docTypes.filter((t) => names.has(t.name))
    const unknown = [...names].filter((n) => !known.some((t) => t.name === n)).map((name) => ({ name }))
    return [...known, ...unknown]
  }, [p.schema, wanted])
  const structure = q.data?.structure
  const tree = useMemo(() => (structure ? typeTree(structure, list) : q.error ? typeTree(null, list) : []), [structure, list, q.error])
  return { tree, source: q.data?.source ?? null, isLoading: q.isLoading, error: q.error ?? null, refetch: () => { void q.refetch() } }
}

export interface TypeTreeListProps<T extends { type: string }> {
  /** One row per document type the screen lists (`type` is the type name); the tree places them like Content. */
  rows: T[]
  /** Accessible name of the list ("Document types"). */
  label: string
  /** Remembers collapsed groups for this screen ("seo-content-types"). */
  storageKey: string
  /** The row's control (a switch, a select…), right of the title; it wraps below it on narrow screens. */
  renderControl?: (row: T, node: TypeTreeTypeNode) => ReactNode
  /** Why the row is on or off, after the type name in the secondary line. */
  renderDetail?: (row: T, node: TypeTreeTypeNode) => ReactNode
  /** Badges after the title (private types get the lock already), e.g. "Set in code". */
  renderBadges?: (row: T, node: TypeTreeTypeNode) => ReactNode
  /** Whether the row is on, for each group's summary. */
  isOn?: (row: T) => boolean
  /** The group summary from the rows that are on and all rows ("2 of 3 get SEO"). */
  summary?: (on: number, total: number) => string
  /** Extra attributes of the row's <li> (data-testid, data-on…). */
  rowProps?: (row: T) => Record<string, unknown>
  /** Shown when there are no rows. */
  empty?: ReactNode
  testId?: string
  className?: string
}

const INDENT = 24 // px per level: a row's icon lines up with its group's icon (chevron 16 + gap 8)
const pad = (depth: number) => ({ paddingLeft: 12 + depth * INDENT })

/** The document types of a screen grouped by the Content structure, with the screen's control on each row. */
export function TypeTreeList<T extends { type: string }>(props: TypeTreeListProps<T>) {
  const { rows, label, storageKey, testId, className } = props
  const { pid } = useProject()
  const names = useMemo(() => rows.map((r) => r.type), [rows])
  const { tree, isLoading, error, refetch } = useStructureTypes(names)
  const byType = useMemo(() => new Map(rows.map((r) => [r.type, r])), [rows])
  const [saved, setSaved] = useStoredState<Record<string, boolean>>(`typeTree.${storageKey}.${pid}`, {})
  if (!rows.length) {
    return <div className={cn('min-w-0', className)} data-testid={testId}>{props.empty ?? <EmptyState icon={FileTextIcon} title="No document types yet" variant="card">Add a document type to the schema first.</EmptyState>}</div>
  }
  if (isLoading && !tree.length) {
    return (
      <div className={cn('min-w-0 divide-y rounded-lg border', className)} aria-busy="true" aria-label={label} data-testid={testId}>
        {[0, 1, 2, 3].map((i) => <div key={i} className="flex items-center gap-3 px-3 py-3"><Skeleton className="size-4 rounded" /><Skeleton className="h-4 flex-1" /><Skeleton className="h-5 w-9 rounded-full" /></div>)}
      </div>
    )
  }
  const toggle = (g: TypeTreeGroupNode) => setSaved((s) => ({ ...(s ?? {}), [g.key]: !isCollapsed(g, s) }))
  const ctx: Ctx<T> = { props, byType, saved, toggle }
  return (
    <div className={cn('min-w-0 space-y-2', className)} data-testid={testId}>
      {error ? (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground" data-testid="type-tree-error">
          <span className="min-w-0 flex-1">The Content structure did not load, so the types are listed by title.</span>
          <Button type="button" variant="ghost" size="sm" className="h-7" onClick={refetch}><RefreshCwIcon className="size-3.5" aria-hidden />Retry</Button>
        </div>
      ) : null}
      <ul className="min-w-0 divide-y overflow-hidden rounded-lg border" aria-label={label} data-testid="type-tree">
        {tree.map((n) => <TreeNode key={n.key} node={n} ctx={ctx} />)}
      </ul>
    </div>
  )
}

interface Ctx<T extends { type: string }> {
  props: TypeTreeListProps<T>
  byType: Map<string, T>
  saved: Record<string, boolean>
  toggle: (g: TypeTreeGroupNode) => void
}

function TreeNode<T extends { type: string }>({ node, ctx }: { node: TypeTreeNode; ctx: Ctx<T> }): ReactNode {
  if (node.kind === 'type') return <TypeRow node={node} ctx={ctx} />
  if (node.kind === 'section') return <SectionNode node={node} ctx={ctx} />
  return <GroupNode node={node} ctx={ctx} />
}

function GroupNode<T extends { type: string }>({ node, ctx }: { node: TypeTreeGroupNode; ctx: Ctx<T> }) {
  const id = useId()
  const collapsed = isCollapsed(node, ctx.saved)
  const Icon = node.other ? FolderIcon : structureIcon(node.icon, FolderIcon)
  const { isOn, summary } = ctx.props
  const groupRows = node.types.map((t) => ctx.byType.get(t)).filter((r): r is T => !!r)
  const on = isOn ? groupRows.filter((r) => isOn(r)).length : 0
  const text = isOn ? (summary ? summary(on, groupRows.length) : `${on} of ${groupRows.length} on`) : plural(groupRows.length, 'type')
  return (
    <li className="min-w-0" data-testid="type-tree-group" data-group={node.key} data-collapsed={collapsed ? 'true' : 'false'}>
      <button type="button" aria-expanded={!collapsed} aria-controls={id} onClick={() => ctx.toggle(node)} style={pad(node.depth)}
        className="flex w-full min-w-0 items-center gap-2 bg-muted/40 py-2 pr-3 text-left text-sm font-medium outline-none transition-colors hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset">
        <ChevronRightIcon className={cn('size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', !collapsed && 'rotate-90')} aria-hidden />
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 break-words">{node.title}</span>
        {node.private ? (
          // Inside the button the lock is decorative (one focus stop); the hint stays as the tooltip and in the name.
          // On phones the lock alone, so the title keeps its room.
          <span title={PRIVATE_HINT.type} data-testid="private-badge" data-kind="type"
            className="inline-flex h-5 shrink-0 items-center gap-1 rounded-md border px-1.5 text-[11px] font-medium text-muted-foreground">
            <Lock className="size-3" aria-hidden /><span aria-hidden className="hidden sm:inline">Private</span><span className="sr-only">, private types only</span>
          </span>
        ) : null}
        <span className="ml-auto shrink-0 pl-2 text-xs font-normal text-muted-foreground tabular-nums" data-testid="type-tree-summary">{text}</span>
      </button>
      {collapsed ? null : (
        <ul id={id} className="min-w-0 divide-y border-t" aria-label={node.title}>
          {node.children.map((n) => <TreeNode key={n.key} node={n} ctx={ctx} />)}
        </ul>
      )}
    </li>
  )
}

function SectionNode<T extends { type: string }>({ node, ctx }: { node: Extract<TypeTreeNode, { kind: 'section' }>; ctx: Ctx<T> }) {
  const id = useId()
  return (
    <li className="min-w-0" data-testid="type-tree-section">
      <p id={id} className="pt-2.5 pr-3 pb-1 text-xs font-medium text-muted-foreground" style={pad(node.depth)}>{node.title}</p>
      <ul className="min-w-0 divide-y" aria-labelledby={id}>
        {node.children.map((n) => <TreeNode key={n.key} node={n} ctx={ctx} />)}
      </ul>
    </li>
  )
}

function TypeRow<T extends { type: string }>({ node, ctx }: { node: TypeTreeTypeNode; ctx: Ctx<T> }) {
  const row = ctx.byType.get(node.type)
  if (!row) return null
  const { renderControl, renderDetail, renderBadges, rowProps } = ctx.props
  const Icon = structureIcon(node.icon, FileTextIcon)
  const control = renderControl?.(row, node)
  const detail = renderDetail?.(row, node)
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 py-2.5 pr-3" style={pad(node.depth)} data-type={node.type} {...(rowProps?.(row) ?? {})}>
      <div className="flex min-w-0 flex-1 basis-36 items-start gap-2">
        <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
            <span className="min-w-0 truncate">{node.title}</span>
            {node.private ? <PrivateBadge kind="type" /> : null}
            {renderBadges?.(row, node)}
          </p>
          <p className="break-words text-xs text-muted-foreground">
            {node.typeTitle !== node.title ? <>{node.typeTitle} · </> : null}
            <span className="font-mono">{node.type}</span>
            {detail !== undefined && detail !== null && detail !== false && detail !== '' ? <> · {detail}</> : null}
          </p>
        </div>
      </div>
      {control ? <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-3">{control}</div> : null}
    </li>
  )
}
