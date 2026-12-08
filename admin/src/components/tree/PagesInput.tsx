// TES-410: the picker of a reference (or an array of references) whose targets are all one tree type. Like the taxonomy
// terms picker (components/taxonomy/TermsInput.tsx): a searchable tree, browsed when the search box is empty (←→ fold
// branches), search results and chips with the page's path, so pages with the same title can be told apart. Large trees
// load level by level and search on the server (TES-411). The field's options.filter is evaluated by the server as the
// caller (pages outside it are shown for structure but cannot be picked). TES-412: a translatable tree shows the tree of
// the referencing document's language. A tree page's own `parent` field leaves out the page and its subtree.
// 0.43 follow-ups: "Create …" adds a page in place (at the top level, in the page last highlighted in the tree, or next
// to the referencing page), site-scoped trees show the selected site's pages, and long levels load in parts. Rows and
// chips show the page's featured image or preview media (TES-413) as a thumbnail.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Link } from 'react-router'
import { ChevronDown, ChevronRight, ChevronsUpDown, CornerDownRight, ExternalLink, FileText, Loader2, Plus, Star, TriangleAlert, X } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { newKey } from '@/lib/pt'
import { namedType } from '@/lib/schema'
import type { FieldDef, MemberDef, SchemaDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command'
import { useOptionalProject } from '@/lib/project'
import { createDocument } from '@/screens/desk/actions'
import { invalidateDesk } from '@/components/structure/api'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Skeleton } from '@/components/ui/skeleton'
import { Thumb, statusDot } from '@/components/app/common'
import { typeIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useForm, issuesUnder, type WidgetProps } from '@/fields/context'
import { IssueList } from '@/fields/Field'
import { LEVEL_LIMIT, usePageMedia, filterQuery, indexPages, invalidatePageTree, newPageAttributes, titleFieldOf, treeSite, usePageNodes, type PageNode } from './api'
import { toastError } from '@/lib/toast'

type Ref = { _type: 'reference'; _ref: string; _key?: string; _weak?: boolean }

/** The one tree type a reference field (or an array of only references) points at, else undefined (mixed or no tree targets). */
export function treeTargetOf(field: FieldDef | MemberDef, schema: SchemaDef | undefined): string | undefined {
  const refs = field.type === 'reference' ? [field] : field.type === 'array' && field.of?.length && field.of.every((m) => m.type === 'reference') ? field.of : []
  const names = new Set(refs.flatMap((r) => (r.to ?? []).map((t) => t.type)))
  if (names.size !== 1 || refs.some((r) => !r.to?.length)) return undefined
  const name = [...names][0]
  return namedType(schema, name)?.tree ? name : undefined
}

export function PagesInput({ field, value, onChange, id, readOnly, path }: WidgetProps) {
  const f = useForm()
  const project = useOptionalProject()
  const qc = useQueryClient()
  const multiple = field.type === 'array'
  const member: FieldDef | MemberDef = multiple ? field.of![0] : field
  const type = treeTargetOf(field, f.schema)!
  const typeDef = namedType(f.schema, type)
  const label = typeDef?.title ?? type
  const lang = typeDef?.i18n === 'document' ? String(f.doc?._lang ?? f.defaultLocale) : undefined
  const max = typeof field.validation?.max === 'number' ? field.validation.max : undefined
  const selfId = String(f.doc?._id ?? '').replace(/^drafts\./, '')
  const isParentField = f.typeDef?.name === type && field.name === 'parent'
  const filter = useMemo(() => filterQuery(member.options?.filter, { lang: f.locale, ...(member.options?.filterParams ?? {}) }), [member.options?.filter, member.options?.filterParams, f.locale])

  const refs: Ref[] = multiple ? (Array.isArray(value) ? value : []) : value?._ref ? [value] : []
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  useEffect(() => { const h = setTimeout(() => setDebounced(search), 200); return () => clearTimeout(h) }, [search])
  const [expanded, setExpanded] = useState<Set<string> | null>(null)
  // Site-scoped trees: the selected site's pages, like the desk tree and Move to… (a page whose parent is on another site is at the top level).
  const site = treeSite(typeDef, project?.site)
  // "Create …" next to the referencing page: its parent, when the document is itself a page of this tree.
  const natural = f.typeDef?.name === type && typeof f.doc?.parent?._ref === 'string' ? String(f.doc.parent._ref) : undefined
  const treeQ = usePageNodes(f, type, { lang, site, opened: expanded ?? undefined, search: debounced, ids: [...refs.map((r) => r._ref), ...(natural ? [natural] : [])], filter, enabled: open || refs.length > 0 })
  const partial = treeQ.partial
  const nodes = treeQ.data?.nodes ?? []
  const idx = useMemo(() => indexPages(nodes), [nodes])
  const find = (pid: string) => idx.byId.get(pid) ?? treeQ.byId.get(pid)
  const crumbs = (n: PageNode) => n.path.map((a) => find(a)?.title || a)
  const selected = new Set(refs.map((r) => r._ref))
  const excluded = (n: PageNode) => isParentField && !!selfId && (n.id === selfId || n.path.includes(selfId))
  const pickable = (n: PageNode) => n.selectable !== false && !excluded(n)
  const listRef = useRef<HTMLDivElement>(null)

  // Default: everything open for small trees, only the top level for big ones.
  const isOpen = (pid: string) => (expanded ? expanded.has(pid) : !partial && nodes.length <= 60)
  const toggle = (pid: string) => setExpanded((cur) => {
    const n = new Set(cur ?? (!partial && nodes.length <= 60 ? nodes.map((x) => x.id) : []))
    if (n.has(pid)) n.delete(pid); else n.add(pid)
    return n
  })

  // TES-427: options.primary (expanded to { field, title }) on an array of pages: one page is primary, kept in a top-level
  // sibling field, starred on its chip like the terms picker. The first page is primary until another is starred;
  // removing it moves it to the next.
  const po = field.options?.primary
  const primary = multiple && f.setField && path === field.name && po && typeof po === 'object' && typeof po.field === 'string' ? po as { field: string; title?: string } : null
  const storedPrimary: string | undefined = primary ? f.doc?.[primary.field]?._ref : undefined
  const primaryRef = primary ? (storedPrimary && refs.some((r) => r._ref === storedPrimary) ? storedPrimary : refs[0]?._ref) : undefined
  const setPrimary = (pid: string | undefined) => f.setField!(primary!.field, pid ? { _type: 'reference', _ref: pid } : undefined)
  const emit = (next: Ref[]) => {
    if (multiple) onChange(next.length ? next : undefined)
    else onChange(next[0] ?? undefined)
    if (!primary) return
    const want = storedPrimary && next.some((r) => r._ref === storedPrimary) ? storedPrimary : next[0]?._ref
    if (want !== storedPrimary) setPrimary(want)
  }
  const ref = (pid: string, key?: string): Ref => ({ ...(key ? { _key: key } : {}), _type: 'reference', _ref: pid, ...(member.weak ? { _weak: true } : {}) })
  const pick = (n: PageNode) => {
    if (!pickable(n)) return
    if (multiple) {
      if (selected.has(n.id)) emit(refs.filter((r) => r._ref !== n.id))
      else if (max !== undefined && refs.length >= max) toast.warning(`At most ${max} pages`)
      else emit([...refs, ref(n.id, newKey())])
      setSearch('')
    } else {
      emit(selected.has(n.id) ? [] : [ref(n.id, value?._key)])
      setOpen(false)
    }
  }
  const remove = (pid: string) => emit(refs.filter((r) => r._ref !== pid))

  const q = search.trim().toLowerCase()
  const matches = !q ? [] : partial
    ? (treeQ.searchResult ?? []).filter((n) => n.match && !excluded(n))
    : nodes.filter((n) => !excluded(n) && n.selectable !== false && `${n.title} ${crumbs(n).join(' ')} ${n.id}`.toLowerCase().includes(q))
  const visible = q ? matches : nodes.filter((n) => !excluded(n) && n.path.every((a) => isOpen(a)))
  // 0.43 (TES-413): thumbnails (featured image or preview media) of the listed pages and the chips.
  const pageMedia = usePageMedia(f, typeDef, [...(open ? visible.map((n) => n.id) : []), ...refs.map((r) => r._ref)], { lang, stamp: treeQ.stamp })
  const TypeIcon = typeIcon(typeDef)
  const thumbOf = (pid: string) => pageMedia.enabled && <Thumb media={pageMedia.media.get(pid)} icon={TypeIcon} pid={f.pid} ds={f.ds} size={20} className="rounded-sm" />

  // Long levels load in parts: a "Show more" item ends the loaded part of each open one.
  const moreAfter = new Map<string, string[]>()
  if (!q) for (const level of treeQ.more.keys()) {
    const last = level === '' ? visible[visible.length - 1] : isOpen(level) ? [...visible].reverse().find((n) => n.path.includes(level)) : undefined
    if (last) moreAfter.set(last.id, [...(moreAfter.get(last.id) ?? []), level])
  }
  const moreItem = (level: string) => {
    const info = treeQ.more.get(level)!
    const depth = level ? (find(level)?.depth ?? 0) + 1 : 0
    return (
      <CommandItem key={`more:${level}`} value={`__more__${level}`} onSelect={() => treeQ.loadMore(level)} className="text-xs text-muted-foreground" style={{ paddingLeft: 28 + depth * 16 }} data-testid="pages-load-more">
        {treeQ.loadingLevels.has(level) ? <Loader2 className="animate-spin" /> : <Plus />}
        Show {Math.min(LEVEL_LIMIT, info.total - info.loaded).toLocaleString()} more ({info.loaded.toLocaleString()} of {info.total.toLocaleString()})
      </CommandItem>
    )
  }

  // Create a page in place: a draft in this document's language (and site), placed last among its new siblings.
  const titleField = typeDef ? titleFieldOf(typeDef) : null
  const canCreate = !readOnly && !!typeDef && !!titleField && !!project?.can('content:write') && project.canWriteType(type)
  const maxDepth = typeDef?.tree?.maxDepth ?? null
  // The highlighted item (cmdk reports it only when controlled) and the last highlighted page while browsing.
  const [active, setActive] = useState('')
  const [anchor, setAnchor] = useState<string | null>(null)
  // Only a page the person moved to counts (cmdk highlights the first row by itself when the list opens).
  const moved = useRef(false)
  useEffect(() => { if (!open) { moved.current = false; setAnchor(null) } }, [open])
  const [creating, setCreating] = useState(false)
  const roomUnder = (n: PageNode | undefined) => !!n && !excluded(n) && (!maxDepth || n.depth + 1 < maxDepth)
  const title = search.trim()
  const createTargets: { parent: PageNode | null; key: string }[] = !canCreate || !title ? [] : [
    { parent: null, key: 'top' },
    ...[anchor, natural].filter((x, i, a): x is string => !!x && a.indexOf(x) === i).map((x) => find(x)).filter((n): n is PageNode => roomUnder(n)).map((n) => ({ parent: n, key: n.id })),
  ]
  const create = async (parent: PageNode | null) => {
    if (!typeDef || creating) return
    setCreating(true)
    try {
      const attrs = newPageAttributes(typeDef, idx.children.get(parent?.id ?? null) ?? [], parent?.id ?? null, title, lang ?? f.locale, lang, site)
      const newId = await createDocument({ papi: f.papi, ds: f.ds }, type, attrs)
      await invalidatePageTree(qc, f.pid, f.ds, type)
      invalidateDesk(qc, f.pid, f.ds)
      if (multiple) { emit([...refs, ref(newId, newKey())]); setSearch('') }
      else { emit([ref(newId, value?._key)]); setOpen(false) }
      toast.success(`Created “${title}”${parent ? ` in “${parent.title || 'Untitled'}”` : ''} as a draft`, { description: 'Publish it before publishing this document.' })
    } catch (e) { toastError(e) } finally { setCreating(false) }
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') moved.current = true
    if (e.key === 'Backspace' && !search && multiple && refs.length) { e.preventDefault(); remove(refs[refs.length - 1]._ref); return }
    if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !q) {
      const el = listRef.current?.querySelector<HTMLElement>('[cmdk-item][data-selected=true]')
      const pid = el?.dataset.pageId
      const n = pid ? find(pid) : undefined
      if (!n || n.children === 0) return
      if ((e.key === 'ArrowRight') !== isOpen(n.id)) { e.preventDefault(); toggle(n.id) }
    }
  }

  const chip = (r: Ref) => {
    const n = find(r._ref)
    const trail = n ? crumbs(n) : []
    const missing = !n && !treeQ.isLoading && !treeQ.lookingUp && !!treeQ.data
    return (
      <span key={r._key ?? r._ref} data-testid="page-chip" className={cn('inline-flex h-auto min-h-7 max-w-full min-w-0 items-center gap-1 rounded-md border bg-background py-0.5 pr-1 pl-2 text-sm shadow-xs',
        missing && 'border-destructive/50 bg-destructive/5 text-destructive')}>
        {missing ? <><TriangleAlert className="size-3.5 shrink-0" /><span className="truncate">Missing <code className="text-xs">{r._ref}</code></span></>
          : !n ? <Skeleton className="h-3.5 w-16" />
          : <Tooltip><TooltipTrigger asChild>
              <span className="flex min-w-0 items-center gap-1.5">
              {thumbOf(n.id)}
              <span className="flex min-w-0 flex-col leading-tight">
                <span className="flex min-w-0 items-center gap-1">
                  {n.status === 'draft' && <span className={cn('size-1.5 shrink-0 rounded-full', statusDot('draft'))} aria-label="draft page" />}
                  <span className="truncate font-medium">{n.title || 'Untitled'}</span>
                </span>
                {trail.length > 0 && <span className="truncate text-[11px] text-muted-foreground" data-testid="page-chip-path">{trail.join(' › ')}</span>}
              </span>
              </span>
            </TooltipTrigger><TooltipContent>{[...trail, n.title || 'Untitled'].join(' › ')}{n.status === 'draft' ? ' · draft' : ''}</TooltipContent></Tooltip>}
        {primary && (r._ref === primaryRef || !readOnly) && (
          <button type="button" disabled={readOnly || r._ref === primaryRef} aria-pressed={r._ref === primaryRef} data-primary={r._ref === primaryRef || undefined}
            aria-label={r._ref === primaryRef ? `${primary.title ?? 'Primary'}: ${n?.title || r._ref}` : `Make ${n?.title || r._ref} the ${(primary.title ?? 'primary item').toLowerCase()}`}
            onClick={(e) => { e.stopPropagation(); setPrimary(r._ref) }}
            className="rounded-sm p-0.5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:hover:bg-transparent">
            <Star className={cn('size-3.5', r._ref === primaryRef && 'fill-amber-400 text-amber-500')} />
          </button>
        )}
        {n && <Link to={f.to('content', type, n.id)} aria-label={`Open ${n.title || 'page'}`} onClick={(e) => e.stopPropagation()}
          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"><ExternalLink className="size-3.5" /></Link>}
        {!readOnly && <button type="button" onClick={(e) => { e.stopPropagation(); remove(r._ref) }} aria-label={`Remove ${n?.title || r._ref}`}
          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"><X className="size-3.5" /></button>}
      </span>
    )
  }

  const row = (n: PageNode, flat: boolean) => {
    const leaf = n.children === 0
    const can = pickable(n)
    const trail = crumbs(n)
    return (
      <CommandItem key={n.id} value={n.id} data-page-id={n.id} data-checked={selected.has(n.id)} onSelect={() => (can ? pick(n) : toggle(n.id))}
        aria-disabled={!can || undefined} className={cn('gap-1.5', !can && 'text-muted-foreground')} style={flat ? undefined : { paddingLeft: 8 + n.depth * 16 }}>
        {!flat && (leaf ? <span className="w-4 shrink-0" /> : (
          <button type="button" tabIndex={-1} aria-label={isOpen(n.id) ? `Collapse ${n.title}` : `Expand ${n.title}`} onPointerDown={(e) => e.preventDefault()}
            onClick={(e) => { e.stopPropagation(); toggle(n.id) }} className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent pointer-coarse:size-7">
            {treeQ.loadingLevels.has(n.id) ? <Loader2 className="size-3 animate-spin" /> : isOpen(n.id) ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </button>
        ))}
        {multiple && <span className={cn('flex size-4 shrink-0 items-center justify-center rounded-[4px] border', selected.has(n.id) ? 'border-primary bg-primary text-primary-foreground' : 'border-input', !can && 'opacity-40')}>
          {selected.has(n.id) && <svg viewBox="0 0 16 16" className="size-3" aria-hidden><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>}
        </span>}
        {pageMedia.enabled ? thumbOf(n.id) : !multiple && flat && <FileText className="text-muted-foreground" />}
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate', can && 'text-foreground')}>{n.title || <span className="italic">Untitled</span>}</span>
          {flat && trail.length > 0 && <span className="block truncate text-[11px] text-muted-foreground" data-testid="page-option-path">{trail.join(' › ')}</span>}
        </span>
        {!can && n.selectable === false && <span className="shrink-0 text-[11px] text-muted-foreground">not allowed</span>}
        {n.status === 'draft' && <span className={cn('size-1.5 shrink-0 rounded-full', statusDot('draft'))} aria-label="draft" />}
      </CommandItem>
    )
  }

  const itemIssues = issuesUnder(f.issueMap, path).filter((i) => i.path !== path)
  const full = max !== undefined && refs.length >= max
  const empty = treeQ.error ? null : treeQ.searching || (partial && q && q !== debounced.trim().toLowerCase()) ? 'Searching…' : nodes.length ? 'No matching pages.' : 'No pages yet.'

  return (
    <div className="space-y-1.5" data-testid="pages-input">
      <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setSearch('') }}>
        <PopoverAnchor asChild>
          <div className={cn('flex min-h-10 w-full min-w-0 flex-wrap items-center gap-1.5 rounded-md border bg-transparent p-1.5 shadow-xs transition-colors dark:bg-input/30',
            !readOnly && 'cursor-pointer hover:bg-accent/30', open && 'border-ring ring-3 ring-ring/50')}
            onClick={(e) => { if (!readOnly && !(e.target as HTMLElement).closest('button[aria-label^="Remove"],button[aria-pressed],a')) setOpen(true) }}>
            {refs.map(chip)}
            {!readOnly && (multiple || refs.length === 0) && (
              <button id={id} type="button" role="combobox" aria-expanded={open} aria-haspopup="listbox" disabled={full}
                className={cn('inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50',
                  refs.length === 0 && 'min-w-0 flex-1 justify-start')}
                onClick={(e) => { e.stopPropagation(); setOpen(true) }}>
                {refs.length === 0 ? <><FileText className="size-4 shrink-0" /><span className="truncate">{multiple ? 'Add' : 'Select'} {label}…</span><ChevronsUpDown className="ml-auto size-3.5 shrink-0 opacity-50" /></> : <><Plus className="size-3.5" />{full ? `Max ${max}` : 'Add'}</>}
              </button>
            )}
            {readOnly && refs.length === 0 && <span className="px-2 text-sm text-muted-foreground">None</span>}
          </div>
        </PopoverAnchor>
        <PopoverContent className="w-(--radix-popover-trigger-width) max-w-[calc(100vw-1rem)] min-w-[min(20rem,calc(100vw-1rem))] p-0" align="start" data-testid="pages-picker">
          <Command shouldFilter={false} loop onKeyDown={onKeyDown} value={active} onValueChange={(v) => { setActive(v); if (!q && v && moved.current && find(v)) setAnchor(v) }}>
            <CommandInput value={search} onValueChange={setSearch} placeholder={`Search ${label}…`} />
            <CommandList ref={listRef} className="max-h-80" onPointerMove={() => { moved.current = true }}>
              {treeQ.isLoading ? <div className="flex justify-center p-4" aria-busy="true"><Loader2 className="size-4 animate-spin text-muted-foreground" /><span className="sr-only">Loading pages…</span></div>
                : treeQ.error ? <p className="flex items-start gap-2 p-3 text-sm text-destructive" role="alert"><TriangleAlert className="mt-0.5 size-4 shrink-0" />Could not load the pages: {describeError(treeQ.error).title}</p>
                : !createTargets.length && <CommandEmpty>{empty}</CommandEmpty>}
              {visible.length > 0 && <CommandGroup>{visible.flatMap((n) => [row(n, !!q), ...(moreAfter.get(n.id) ?? []).sort((a, b) => (find(b)?.depth ?? -1) - (find(a)?.depth ?? -1)).map(moreItem)])}</CommandGroup>}
              {createTargets.length > 0 && !treeQ.isLoading && <>
                {visible.length > 0 && <CommandSeparator />}
                <CommandGroup heading="Create a page">
                  {createTargets.map((c) => (
                    <CommandItem key={`create:${c.key}`} value={`__create__${c.key}`} disabled={creating} onSelect={() => create(c.parent)} data-testid="pages-create">
                      {creating ? <Loader2 className="animate-spin" /> : c.parent ? <CornerDownRight /> : <Plus />}
                      <span className="min-w-0 flex-1 truncate">Create “{title}” {c.parent ? <span className="text-muted-foreground">in {[...crumbs(c.parent), c.parent.title || 'Untitled'].join(' › ')}</span> : <span className="text-muted-foreground">at the top level</span>}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>}
            </CommandList>
            <div className="flex items-center gap-3 border-t px-3 py-1.5 text-[11px] text-muted-foreground">
              <span>↑↓ move</span><span>↵ {multiple ? 'toggle' : 'select'}</span>{!q && <span className="hidden sm:inline">←→ fold</span>}
              {lang && <span className="font-mono uppercase" title="The page tree of this document's language">{lang}</span>}
              {multiple && refs.length > 0 && <Button type="button" variant="ghost" size="xs" className="ml-auto -mr-2 h-5 px-1.5 text-[11px]" onClick={() => emit([])}>Clear all</Button>}
            </div>
          </Command>
        </PopoverContent>
      </Popover>
      <IssueList issues={itemIssues} />
      {primary && <IssueList issues={f.issueMap.get(primary.field) ?? []} />}
      {primary && refs.length > 1 && !readOnly && !field.description && <p className="text-xs text-muted-foreground">The starred page is the {(primary.title ?? 'primary item').toLowerCase()}. Breadcrumbs, the article section and URLs use it.</p>}
    </div>
  )
}
