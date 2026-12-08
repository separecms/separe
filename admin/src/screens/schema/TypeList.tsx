// Schema screen: the list of types. Document types are grouped like Content (the shared type tree,
// components/structure/typeTree.ts: the Structure's folders with counts, titled dividers as sub-headings, "Other types"
// last; folders of private types start folded and remember being folded), then Taxonomies and Object types (own, then
// per plugin). Search filters by title, name and description. Keyboard: Tab reaches the search and every row;
// ↑ ↓ Home End move between rows; ← → fold and open a folder.
import { useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ChevronRight, Puzzle, SearchX, X } from 'lucide-react'
import type { TypeDef } from '@/lib/types'
import { useProject } from '@/lib/project'
import { useStoredState } from '@/lib/hooks'
import { Button } from '@/components/ui/button'
import { PrivateIcon, isPrivate } from '@/components/app/Private'
import { TypeLockIcon } from '@/components/app/TypeLock' // TES-684
import { structureIcon, FolderIcon } from '@/components/structure/icons'
import { isCollapsed, type TypeTreeGroupNode } from '@/components/structure/typeTree'
import { cn } from '@/lib/utils'
import { count, filterSections, groupsOf, type TypeSections, type TypeTreeNode } from './model'
import { schemaTypeIcon } from './icons'
import { EmptyState } from '@/components/app/common'
import { SearchField } from '@/components/app/SearchField'

function onListKeyDown(e: KeyboardEvent<HTMLElement>) {
  const el = e.target as HTMLElement
  if (!el.matches('[data-schema-item]')) return
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-schema-item]')]
  const i = items.indexOf(el)
  switch (e.key) {
    case 'ArrowDown': e.preventDefault(); items[Math.min(i + 1, items.length - 1)]?.focus(); break
    case 'ArrowUp': e.preventDefault(); items[Math.max(i - 1, 0)]?.focus(); break
    case 'Home': e.preventDefault(); items[0]?.focus(); break
    case 'End': e.preventDefault(); items[items.length - 1]?.focus(); break
    case 'ArrowRight': if (el.getAttribute('aria-expanded') === 'false') { e.preventDefault(); el.click() } break
    case 'ArrowLeft': if (el.getAttribute('aria-expanded') === 'true') { e.preventDefault(); el.click() } break
  }
}

const pad = (depth: number) => ({ paddingLeft: `${0.5 + depth * 0.25}rem` })

export function TypeList({ sections, byName, selected, hrefOf, onNavigate, className, stray }: {
  sections: TypeSections; byName: ReadonlyMap<string, TypeDef>; selected: string | null
  hrefOf: (name: string) => string; onNavigate?: () => void; className?: string
  /** TES-514: per type, the stored document versions that hold data the schema does not describe (Data check). */
  stray?: ReadonlyMap<string, number>
}) {
  const { pid } = useProject()
  const [query, setQuery] = useState('')
  // The same per-screen memory as the other type trees (TypeTreeList): folders keep being folded.
  const [saved, setSaved] = useStoredState<Record<string, boolean>>(`typeTree.schema.${pid}`, {})
  const shown = useMemo(() => filterSections(sections, query, byName), [sections, query, byName])
  const filtering = query.trim().length > 0
  const folded = (g: TypeTreeGroupNode) => !filtering && isCollapsed(g, saved)
  const toggle = (g: TypeTreeGroupNode) => setSaved((s) => ({ ...(s ?? {}), [g.key]: !isCollapsed(g, s) }))
  // The selected type's folders open (a link from elsewhere, a type created in a folded folder).
  useEffect(() => {
    if (!selected) return
    const keys = groupsOf(sections.content, selected)
    const closed = keys.filter((k) => { const g = findGroup(sections.content, k); return g && isCollapsed(g, saved) })
    if (closed.length) setSaved((s) => ({ ...(s ?? {}), ...Object.fromEntries(closed.map((k) => [k, false])) }))
  }, [selected, sections]) // eslint-disable-line react-hooks/exhaustive-deps
  const docCount = count(shown.content)
  const objectCount = shown.objects.length + shown.plugins.reduce((n, p) => n + p.types.length, 0)
  const total = docCount + shown.taxonomies.length + objectCount

  const row = (name: string, depth: number, label?: string) => {
    const t = byName.get(name)
    if (!t) return null
    const Icon = schemaTypeIcon(t)
    const active = name === selected
    const title = label || t.title || name
    return (
      <li key={name}>
        <Link to={hrefOf(name)} data-schema-item aria-current={active ? 'page' : undefined} onClick={onNavigate} title={`${t.title || name} (${name})`}
          className={cn('group/row flex h-8 min-w-0 items-center gap-2 rounded-md pr-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
            active ? 'bg-accent font-medium text-accent-foreground' : 'text-foreground/90 hover:bg-accent/50')}
          style={pad(depth)}>
          <Icon className={cn('size-4 shrink-0', active ? 'text-accent-foreground' : 'text-muted-foreground')} aria-hidden />
          <span className="min-w-0 flex-1 truncate">{title}</span>
          {isPrivate(t) && <PrivateIcon inline />}
          <TypeLockIcon type={name} inline />
          {!!stray?.get(name) && <span className="shrink-0 rounded-full bg-amber-500/15 px-1.5 text-[11px] font-semibold text-amber-700 tabular-nums dark:text-amber-400" data-testid="type-stray-count" title={`${stray.get(name)} stored document versions hold data the schema does not describe (Data check)`}>{stray.get(name)}<span className="sr-only"> stored document versions with stray data</span></span>}
        </Link>
      </li>
    )
  }
  const nodes = (list: readonly TypeTreeNode[], depth: number): ReactNode => list.map((n) => {
    if (n.kind === 'type') return row(n.type, depth, n.title)
    if (n.kind === 'section') return (
      <li key={n.key}>
        <div className="px-2 pt-2 pb-0.5 text-[11px] font-medium text-muted-foreground" style={pad(depth)}>{n.title}</div>
        <ul role="list" aria-label={n.title} className="space-y-px">{nodes(n.children, depth)}</ul>
      </li>
    )
    const open = !folded(n)
    const Icon = structureIcon(n.icon, FolderIcon)
    return (
      <li key={n.key}>
        <button type="button" data-schema-item aria-expanded={open} onClick={() => !filtering && toggle(n)}
          className="flex h-8 w-full min-w-0 items-center gap-2 rounded-md pr-2 text-sm outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/60"
          style={pad(depth)} title={n.other ? 'No item of the Content structure opens these types' : undefined}>
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className={cn('min-w-0 flex-1 truncate text-left', n.other && 'text-muted-foreground')}>{n.title}</span>
          {n.private && <PrivateIcon inline />}
          <span className="text-xs text-muted-foreground tabular-nums">{n.types.length}</span>
          <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden />
        </button>
        {open && <ul role="list" aria-label={n.title} className="relative ml-[1.05rem] space-y-px border-l border-border/80 pl-1.5">{nodes(n.children, depth + 1)}</ul>}
      </li>
    )
  })
  const section = (title: string, n: number, body: ReactNode, hint?: string) => (
    <section aria-label={title} className="space-y-0.5">
      <h3 className="flex items-center gap-1.5 px-2 pb-1 text-xs font-semibold text-muted-foreground" title={hint}>{title}<span className="ml-auto font-normal tabular-nums">{n}</span></h3>
      <ul role="list" className="space-y-px">{body}</ul>
    </section>
  )

  return (
    <div className={cn('flex min-h-0 flex-col', className)}>
      <div className="border-b p-3">
        <SearchField value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a type" aria-label="Find a type" inputClassName="h-8 pr-8"
            onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery('') } }}>
          {query && <Button variant="ghost" size="icon-sm" className="absolute top-1/2 right-0.5 size-7 -translate-y-1/2" aria-label="Clear search" onClick={() => setQuery('')}><X /></Button>}
        </SearchField>
        {filtering && <p role="status" className="mt-2 px-1 text-xs text-muted-foreground">{total} {total === 1 ? 'type' : 'types'}</p>}
      </div>
      <nav aria-label="Types" className="min-h-0 flex-1 space-y-5 overflow-y-auto p-3" onKeyDown={onListKeyDown} data-testid="schema-type-list">
        {total === 0 && (
          <EmptyState icon={SearchX} size="compact" className="py-8" title={`No type matches “${query.trim()}”`} action={<Button size="xs" variant="outline" onClick={() => setQuery('')}>Clear search</Button>} />
        )}
        {docCount > 0 && section('Document types', docCount, nodes(shown.content, 0), 'Grouped like Content')}
        {shown.taxonomies.length > 0 && section('Taxonomies', shown.taxonomies.length, shown.taxonomies.map((n) => row(n, 0)), 'Categories, regions and code lists: document types with the taxonomy option')}
        {objectCount > 0 && section('Object types', objectCount, <>
          {shown.objects.map((n) => row(n, 0))}
          {shown.plugins.map((p) => (
            <li key={p.plugin}>
              <div className="flex items-center gap-1.5 px-2 pt-2 pb-0.5 text-[11px] font-medium text-muted-foreground"><Puzzle className="size-3" aria-hidden />From plugin {p.plugin}</div>
              <ul role="list" aria-label={`From plugin ${p.plugin}`} className="space-y-px">{p.types.map((n) => row(n, 0))}</ul>
            </li>
          ))}
        </>, 'Shapes used inside documents: fields, list items and page sections')}
      </nav>
    </div>
  )
}

function findGroup(nodes: readonly TypeTreeNode[], key: string): TypeTreeGroupNode | null {
  for (const n of nodes) {
    if (n.kind === 'type') continue
    if (n.kind === 'group' && n.key === key) return n
    const inner = findGroup(n.children, key)
    if (inner) return inner
  }
  return null
}
