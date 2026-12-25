// `terms` field widget: searchable tree select with multi-select chips, breadcrumbs and inline create (WS-H).
// Works for single terms fields (a reference) and multiple ones (an array of references), and for a term's own
// `parent` field (its own subtree is excluded).
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, ChevronsUpDown, CornerDownRight, Loader2, Plus, Star, Tags, TriangleAlert, X } from 'lucide-react'
import { toast } from 'sonner'
import { newKey } from '@/lib/pt'
import { useOptionalProject } from '@/lib/project'
import { Button } from '@/components/ui/button'
import { StatusDot } from '@/components/app/common'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { useForm, issuesUnder, type WidgetProps } from '@/fields/context'
import { IssueList } from '@/fields/Field'
import { indexTree, invalidateTerms, termLabel, useTermTree, type TermNode } from './api'
import { toastError } from '@/lib/toast'
import { ErrorState } from '@/components/app/StateScreen'

type Ref = { _type: 'reference'; _ref: string; _key?: string; _weak?: boolean }

export function TermsInput({ field, value, onChange, id, readOnly, path }: WidgetProps) {
  const f = useForm()
  const project = useOptionalProject()
  const qc = useQueryClient()
  const multiple = field.type === 'array'
  const taxonomy: string = field.taxonomy
  const leafOnly = !!(field.leafOnly ?? field.of?.[0]?.leafOnly)
  const canCreate = !!field.allowCreate && !readOnly && !!project?.can('content:write') && project.canCreateType(taxonomy)
  const max = typeof field.max === 'number' ? field.max : undefined
  const isParentField = f.typeDef?.name === taxonomy && field.name === 'parent'
  const taxType = f.schema.types.find((t) => t.name === taxonomy)
  const label = (taxType?.title ?? taxonomy).toLowerCase()
  const labels = /[^s]s$/.test(label) ? label : /[^aeiou]y$/.test(label) ? `${label.slice(0, -1)}ies` : /(s|x|z|ch|sh)$/.test(label) ? `${label}es` : `${label}s` // a taxonomy is often named in the plural (Topics)

  const refs: Ref[] = multiple ? (Array.isArray(value) ? value : []) : value?._ref ? [value] : []
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  useEffect(() => { const h = setTimeout(() => setDebounced(search), 200); return () => clearTimeout(h) }, [search])
  const [expanded, setExpanded] = useState<Set<string> | null>(null)
  // Large taxonomies load per level (the expanded terms), search on the server and look up the selected terms by id.
  const treeQ = useTermTree(f.papi, f.pid, f.ds, taxonomy, { opened: expanded ?? undefined, search: debounced, ids: refs.map((r) => r._ref) })
  const partial = treeQ.partial
  const terms = treeQ.data?.terms ?? []
  const idx = useMemo(() => indexTree(terms, { partial, known: treeQ.byId }), [terms, partial, treeQ.byId])
  const selected = new Set(refs.map((r) => r._ref))
  const excluded = useMemo(() => (isParentField ? idx.subtree(String(f.doc?._id ?? '').replace(/^drafts\./, '')) : new Set<string>()), [idx, isParentField, f.doc?._id])

  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  // Default: everything open for small trees, only roots for big ones.
  const isOpen = (tid: string) => (expanded ? expanded.has(tid) : !partial && terms.length <= 60)
  const toggle = (tid: string) => setExpanded((cur) => {
    const base = cur ?? new Set(!partial && terms.length <= 60 ? terms.map((t) => t.id) : [])
    const n = new Set(base)
    if (n.has(tid)) n.delete(tid); else n.add(tid)
    return n
  })

  // 0.44 (TES-424): a terms field with options.primary (expanded to { field, title }): one term is primary, kept in a
  // top-level sibling field. The first term is primary until another is starred; removing it moves it to the next.
  const po = field.options?.primary
  const primary = multiple && f.setField && path === field.name && po && typeof po === 'object' && typeof po.field === 'string' ? po as { field: string; title?: string } : null
  const storedPrimary: string | undefined = primary ? f.doc?.[primary.field]?._ref : undefined
  const primaryRef = primary ? (storedPrimary && refs.some((r) => r._ref === storedPrimary) ? storedPrimary : refs[0]?._ref) : undefined
  const setPrimary = (ref: string | undefined) => f.setField!(primary!.field, ref ? { _type: 'reference', _ref: ref } : undefined)
  const emit = (next: Ref[]) => {
    if (multiple) onChange(next.length ? next : undefined)
    else onChange(next[0] ?? undefined)
    if (!primary) return
    const want = storedPrimary && next.some((r) => r._ref === storedPrimary) ? storedPrimary : next[0]?._ref
    if (want !== storedPrimary) setPrimary(want)
  }
  const pick = (t: TermNode) => {
    if (leafOnly && !idx.isLeaf(t.id)) { toggle(t.id); return }
    if (multiple) {
      if (selected.has(t.id)) emit(refs.filter((r) => r._ref !== t.id))
      else if (max !== undefined && refs.length >= max) toast.warning(`At most ${max} ${max === 1 ? label : labels}`)
      else emit([...refs, { _type: 'reference', _ref: t.id, _key: newKey() }])
      setSearch('')
    } else {
      emit(selected.has(t.id) ? [] : [{ ...(value?._key ? { _key: value._key } : {}), _type: 'reference', _ref: t.id }])
      setOpen(false)
    }
  }
  const remove = (ref: string) => emit(refs.filter((r) => r._ref !== ref))

  // Search: flat matches over title, code, slug and the breadcrumb path.
  const q = search.trim().toLowerCase()
  const options = terms.filter((t) => !t.mergedInto && !excluded.has(t.id))
  const matches = !q ? [] : partial
    ? (treeQ.searchResult ?? []).filter((t) => t.match && !t.mergedInto && !excluded.has(t.id))
    : options.filter((t) => `${termLabel(t, f.locale)} ${t.code ?? ''} ${t.slug ?? ''} ${idx.crumbs(t.id, f.locale).join(' ')}`.toLowerCase().includes(q))
  // Inline create checks names against every term the client knows (partial trees: loaded levels and search results).
  const pool = partial ? [...treeQ.byId.values()].filter((t) => !t.mergedInto && !excluded.has(t.id)) : options
  const error = treeQ.error ?? treeQ.searchError
  const searching = treeQ.searching || (partial && !!q && q !== debounced.trim().toLowerCase())
  // Whether a name is taken is known only with the terms (of a large taxonomy: the server's answer) at hand.
  const loaded = !!treeQ.data && !error && !searching
  const visible = q ? matches : options.filter((t) => t.path.every((a) => isOpen(a)))

  // Inline create: "Parent / Child" creates Child under an existing Parent.
  const createPlan = useMemo(() => {
    if (!canCreate || !loaded || !q) return null
    const parts = search.split('/').map((s) => s.trim()).filter(Boolean)
    const title = parts.pop() ?? ''
    if (!title) return null
    let parent: TermNode | undefined
    if (parts.length && treeQ.data?.taxonomy.hierarchical) {
      const want = parts.join(' / ').toLowerCase()
      parent = pool.find((t) => [...idx.crumbs(t.id, f.locale), termLabel(t, f.locale)].join(' / ').toLowerCase() === want)
        ?? pool.find((t) => termLabel(t, f.locale).toLowerCase() === parts[parts.length - 1].toLowerCase())
      if (!parent) return null
    }
    const exists = pool.some((t) => termLabel(t, f.locale).toLowerCase() === title.toLowerCase() && (t.parent ?? null) === (parent?.id ?? null))
    return exists ? null : { title, parent }
  }, [canCreate, loaded, q, search, pool, idx, f.locale])

  const create = async () => {
    if (!createPlan) return
    setCreating(true)
    try {
      const titleField = taxType?.fields.find((x) => x.name === 'title')
      const attributes: Record<string, unknown> = { title: titleField?.localized ? { [f.defaultLocale]: createPlan.title, ...(f.locale !== f.defaultLocale ? { [f.locale]: createPlan.title } : {}) } : createPlan.title }
      if (createPlan.parent) attributes.parent = createPlan.parent.id
      const canPublish = project?.can('content:publish') ?? false
      const r = await f.papi.actions(f.ds, [{ actionType: 'sanity.action.document.create', attributes: { _type: taxonomy, ...attributes } }])
      const newId = (r.results.find((x) => x.operation === 'create')?.id ?? '').replace(/^drafts\./, '')
      // Terms are tiny and shared: publish right away when allowed, so this document can be published.
      let live = false // TES-584: a rule may want a review first
      if (canPublish && newId) await f.papi.actions(f.ds, [{ actionType: 'sanity.action.document.publish', publishedId: newId }]).then(() => { live = true }, () => undefined)
      invalidateTerms(qc, f.pid, f.ds, taxonomy)
      await treeQ.refetch()
      if (multiple) emit([...refs, { _type: 'reference', _ref: newId, _key: newKey() }])
      else { emit([{ _type: 'reference', _ref: newId }]); setOpen(false) }
      setSearch('')
      toast.success(`Added “${createPlan.title}” to ${taxType?.title ?? taxonomy}`, { description: live ? undefined : 'Created as a draft: publish it before publishing this document.' })
    } catch (e) { toastError(e) } finally { setCreating(false) }
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Backspace' && !search && multiple && refs.length) { e.preventDefault(); remove(refs[refs.length - 1]._ref); return }
    if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !q) {
      const el = listRef.current?.querySelector<HTMLElement>('[cmdk-item][data-selected=true]')
      const tid = el?.dataset.termId
      if (!tid || idx.isLeaf(tid)) return
      if ((e.key === 'ArrowRight') !== isOpen(tid)) { e.preventDefault(); toggle(tid) }
    }
  }

  const chip = (r: Ref) => {
    const t = idx.byId.get(r._ref) ?? treeQ.byId.get(r._ref)
    const crumbs = t ? idx.crumbs(t.id, f.locale) : []
    const missing = !t && !treeQ.isLoading && !treeQ.lookingUp && !!treeQ.data
    return (
      <span key={r._key ?? r._ref} className={cn('inline-flex h-7 max-w-full min-w-0 items-center gap-1 rounded-md border bg-background pr-1 pl-2 text-sm shadow-xs',
        missing && 'border-destructive/50 bg-destructive/5 text-destructive')}>
        {missing ? <><TriangleAlert className="size-3.5 shrink-0" /><span className="truncate">Missing <code className="text-xs">{r._ref}</code></span></>
          : !t ? <Skeleton className="h-3.5 w-16" />
          : <Tooltip><TooltipTrigger asChild>
              <span className="flex min-w-0 items-center gap-1">
                {t.status === 'draft' && <StatusDot status="draft" label="draft term" />}
                {crumbs.length > 0 && <span className="hidden truncate text-muted-foreground sm:inline">{crumbs.join(' / ')} /</span>}
                <span className="truncate font-medium">{termLabel(t, f.locale)}</span>
              </span>
            </TooltipTrigger><TooltipContent>{[...crumbs, termLabel(t, f.locale)].join(' / ')}{t.code ? ` · ${t.code}` : ''}{t.status === 'draft' ? ' · draft term' : ''}</TooltipContent></Tooltip>}
        {primary && (r._ref === primaryRef || !readOnly) && (
          <button type="button" disabled={readOnly || r._ref === primaryRef} aria-pressed={r._ref === primaryRef} data-primary={r._ref === primaryRef || undefined}
            aria-label={r._ref === primaryRef ? `${primary.title ?? 'Primary'}: ${t ? termLabel(t, f.locale) : r._ref}` : `Make ${t ? termLabel(t, f.locale) : r._ref} the ${(primary.title ?? 'primary item').toLowerCase()}`}
            onClick={(e) => { e.stopPropagation(); setPrimary(r._ref) }}
            className="rounded-sm p-0.5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:hover:bg-transparent">
            <Star className={cn('size-3.5', r._ref === primaryRef && 'fill-amber-400 text-amber-500')} />
          </button>
        )}
        {!readOnly && <button type="button" onClick={() => remove(r._ref)} aria-label={`Remove ${t ? termLabel(t, f.locale) : r._ref}`}
          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"><X className="size-3.5" /></button>}
      </span>
    )
  }

  const row = (t: TermNode, flat: boolean) => {
    const leaf = idx.isLeaf(t.id)
    const blocked = leafOnly && !leaf
    const crumbs = idx.crumbs(t.id, f.locale)
    return (
      <CommandItem key={t.id} value={t.id} data-term-id={t.id} data-checked={selected.has(t.id)} onSelect={() => pick(t)}
        className={cn('gap-1.5', blocked && 'text-muted-foreground')} style={flat ? undefined : { paddingLeft: 8 + t.depth * 16 }}>
        {!flat && (leaf ? <span className="w-4" /> : (
          <button type="button" tabIndex={-1} aria-label={isOpen(t.id) ? 'Collapse' : 'Expand'} onPointerDown={(e) => e.preventDefault()}
            onClick={(e) => { e.stopPropagation(); toggle(t.id) }} className="flex size-4 items-center justify-center rounded text-muted-foreground hover:bg-accent">
            {isOpen(t.id) ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </button>
        ))}
        {multiple && <span className={cn('flex size-4 shrink-0 items-center justify-center rounded-[4px] border', selected.has(t.id) ? 'border-primary bg-primary text-primary-foreground' : 'border-input', blocked && 'opacity-40')}>
          {selected.has(t.id) && <svg viewBox="0 0 16 16" className="size-3" aria-hidden><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>}
        </span>}
        <span className="min-w-0 flex-1 truncate">
          {flat && crumbs.length > 0 && <span className="text-muted-foreground">{crumbs.join(' / ')} / </span>}
          <span className={cn(!blocked && 'text-foreground')}>{termLabel(t, f.locale)}</span>
        </span>
        {t.code && <span className="font-mono text-[11px] text-muted-foreground">{t.code}</span>}
        {blocked && <span className="text-[11px] text-muted-foreground">{t.children} inside</span>}
        {t.status === 'draft' && <StatusDot status="draft" label="draft" />}
      </CommandItem>
    )
  }

  const itemIssues = issuesUnder(f.issueMap, path).filter((i) => i.path !== path)
  const full = max !== undefined && refs.length >= max

  return (
    <div className="space-y-1.5">
      <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setSearch('') }}>
        <PopoverAnchor asChild>
          <div className={cn('flex min-h-10 w-full flex-wrap items-center gap-1.5 rounded-md border bg-transparent p-1.5 shadow-xs transition-colors dark:bg-input/30',
            !readOnly && 'cursor-pointer hover:bg-accent/30', open && 'border-ring ring-3 ring-ring/50')}
            onClick={(e) => { if (!readOnly && (e.target as HTMLElement).closest('button[aria-label^="Remove"], button[aria-pressed]') == null) setOpen(true) }}>
            {refs.map(chip)}
            {!readOnly && (multiple || refs.length === 0) && (
              <button id={id} type="button" role="combobox" aria-expanded={open} aria-haspopup="listbox" disabled={full}
                className={cn('inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50',
                  refs.length === 0 && 'flex-1 justify-start')}
                onClick={(e) => { e.stopPropagation(); setOpen(true) }}>
                {refs.length === 0 ? <><Tags className="size-4" />Select {multiple ? labels : label}…<ChevronsUpDown className="ml-auto size-3.5 opacity-50" /></> : <><Plus className="size-3.5" />{full ? `Max ${max}` : 'Add'}</>}
              </button>
            )}
            {readOnly && refs.length === 0 && <span className="px-2 text-sm text-muted-foreground">None</span>}
          </div>
        </PopoverAnchor>
        <PopoverContent className="w-(--radix-popover-trigger-width) min-w-80 p-0" align="start">
          <Command shouldFilter={false} loop onKeyDown={onKeyDown}>
            <CommandInput value={search} onValueChange={setSearch} placeholder={treeQ.data?.taxonomy.hierarchical && canCreate ? `Search or create (Parent / New)…` : `Search ${labels}…`} />
            <CommandList ref={listRef} className="max-h-80">
              {treeQ.isLoading ? <div className="flex justify-center p-4"><Loader2 className="size-4 animate-spin text-muted-foreground" /></div>
                : error ? <ErrorState size="compact" framed={false} className="p-3" title={`Could not load the ${labels}`} error={error} onRetry={() => treeQ.refetch()} />
                : !createPlan && <CommandEmpty>{searching ? 'Searching…' : terms.length ? 'No matching terms.' : `No ${labels} yet.`}</CommandEmpty>}
              {visible.length > 0 && <CommandGroup>{visible.map((t) => row(t, !!q))}</CommandGroup>}
              {createPlan && <>
                {visible.length > 0 && <CommandSeparator />}
                <CommandGroup>
                  <CommandItem value="__create__" onSelect={create} disabled={creating}>
                    {creating ? <Loader2 className="animate-spin" /> : createPlan.parent ? <CornerDownRight /> : <Plus />}
                    <span className="truncate">Create “{createPlan.title}”{createPlan.parent && <span className="text-muted-foreground"> in {[...idx.crumbs(createPlan.parent.id, f.locale), termLabel(createPlan.parent, f.locale)].join(' / ')}</span>}</span>
                  </CommandItem>
                </CommandGroup>
              </>}
            </CommandList>
            <div className="flex items-center gap-3 border-t px-3 py-1.5 text-[11px] text-muted-foreground">
              <span>↑↓ move</span><span>↵ {multiple ? 'toggle' : 'select'}</span>{!q && treeQ.data?.taxonomy.hierarchical && <span>←→ fold</span>}
              {leafOnly && <span className="ml-auto">Leaf terms only</span>}
              {multiple && refs.length > 0 && <Button type="button" variant="ghost" size="xs" className="ml-auto -mr-2 h-5 px-1.5 text-[11px]" onClick={() => emit([])}>Clear all</Button>}
            </div>
          </Command>
        </PopoverContent>
      </Popover>
      <IssueList issues={itemIssues} />
    </div>
  )
}
