// C14 (TES-517): the rows of a document list, one component for the desk pane and the List layout (TES-522).
// Title first: the image (or the type's icon, or the page's emoji), the title and a second line (a list view's chosen
// properties, else the preview subtitle, else when it was last edited), the document's badges (private, language,
// sites, release), its problems and its status. In the desk pane a table or board view shows as these rows too, until
// the pane is wide enough for the layout itself. Each row is one link (`data-desk-item`, the desk's arrow keys);
// while selecting, a checkbox button. The end of the list loads more by itself (infinite scroll) or by its button.
// TES-527: `compact` is the page sidebar of a Notion-style type without a tree (FlatPages.tsx): one line per row (the
// page's icon, the title, a status dot) with slots for the editable icon, an inline rename and the row menu.
import { useRestrictedIds } from '@/lib/sharing' // TES-556
import { AccessMark } from '@/components/sharing/Share' // TES-850: the one Restricted / Locked mark
import { lazy, Suspense, useEffect, useRef, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Check, Loader2, type LucideIcon } from 'lucide-react'
import { useProject } from '@/lib/project'
import { ListPresence } from '@/components/realtime/Presence'
import { ago } from '@/lib/time'
import type { TypeDef } from '@/lib/types'
import type { DocRow } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { CommentCount } from '@/components/comments/CommentCount' // TES-521
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { RowStatus, Thumb } from '@/components/app/common'
import { PrivateIcon } from '@/components/app/Private'
import { DocRowBadges, RowProblems } from '@/components/sites/DeskExtras'
import { EmbargoBadge } from '@/components/app/Embargo' // TES-559
import { documentVisibility, hasDocumentVisibility } from '@/lib/forms' // TES-455
import { PageStatus } from './PageStatus'
import type { ViewField } from './fields'
import { Snippet } from '@/components/app/Snippet' // TES-432
import { contextSnippet } from '@/lib/search'
import { peekAttrs } from '@/lib/peek' // TES-788
import { ErrorState } from '@/components/app/StateScreen' // TES-808

// TES-527: a list view's properties (the property renderers) load with the first list that shows them, so the desk's
// plain rows paint without them; until then a row shows its second line.
const CellValue = lazy(() => import('./CellValue').then((m) => ({ default: m.CellValue })))

/** One row of a list: a view's row or (lists of several types) a desk row, in one shape. */
export interface ListItem {
  id: string
  type: string
  title: string
  subtitle?: string
  /** TES-432: with a search, where the words matched (shown in place of the subtitle). */
  snippet?: string
  media?: { ref?: string; url?: string } | null
  /** A page's emoji (document-mode types with `editor.icon`). */
  icon?: string | null
  status?: 'draft' | 'changed' | 'published'
  updatedAt?: string
  values?: Record<string, unknown>
  lang?: string
  sites?: string[]
  translationOf?: string
  visibility?: 'public' | 'private'
  errors?: number
  stray?: number
  /** TES-559: the value of the type's embargo field (the badge shows while it is ahead and the row is not published). */
  embargo?: unknown
}

export interface ListViewProps {
  items: ListItem[]
  /** A list view's properties, on each row's second line. */
  columns?: ViewField[]
  label: string
  selected?: string
  hrefFor: (id: string) => string
  typeOf: (type: string) => TypeDef
  /** The fallback image of a row (the type's icon). */
  iconOf: (type: string) => LucideIcon
  /** Rows show the private mark (types with per-document visibility). */
  perDocument?: boolean
  /** TES-533: rows are checkboxes; Shift-click selects a range (`range`), Ctrl/⌘+A selects all, Escape stops. */
  selecting?: { picked: Set<string>; toggle: (id: string, range?: boolean) => void; stop: () => void; selectAll?: () => void; clear?: () => void }
  /** TES-883: rows picked in the wide list, marked while the rows are links (nothing is being selected here). */
  marked?: ReadonlySet<string>
  busy?: boolean
  footer?: ReactNode
  /** TES-527: one line per row (the page sidebar): the icon, the title and a status dot; no image, second line or badges. */
  compact?: boolean
  /** Instead of the image: e.g. the page's icon as a button that changes it. */
  lead?: (r: ListItem) => ReactNode
  /** Instead of the title link, while it returns something: e.g. an inline rename. */
  editing?: (r: ListItem) => ReactNode | null
  /** After the status: e.g. the row's menu. */
  actions?: (r: ListItem) => ReactNode
}

/** A row of the desk's list query (lib/doclist.ts) as a list item. */
export function itemOfDocRow(r: DocRow, icon?: string | null): ListItem {
  return { id: r.id, type: r.type, title: r.title, subtitle: r.subtitle, snippet: r.snippet, media: r.media, icon, status: r.status, updatedAt: r.updatedAt, lang: r.lang, sites: r.sites, translationOf: r.translationOf, visibility: r.visibility, errors: r.errors, stray: r.stray, embargo: r.embargo }
}

export function ListView({ items, columns = [], label, selected, hrefFor, typeOf, iconOf, perDocument, selecting, marked, busy, footer, compact, lead, editing, actions }: ListViewProps) {
  const p = useProject()
  const restricted = useRestrictedIds(p.pid, p.ds) // TES-556: the Restricted mark; TES-852: and the Locked one
  return (
    <ul role="list" aria-label={label} aria-busy={busy || undefined} data-testid="doc-list" data-peek-off="" className={cn('@container/doclist p-1.5 transition-opacity', busy && 'opacity-70')}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && selecting) { e.preventDefault(); selecting.stop() }
        if (e.key.toLowerCase() === 'a' && (e.metaKey || e.ctrlKey) && selecting?.selectAll) { e.preventDefault(); selecting.selectAll() }
      }}>
      {items.map((r) => {
        const t = typeOf(r.type)
        const picked = selecting?.picked.has(r.id)
        const isSel = selecting ? picked : selected === r.id
        const rowCls = cn('group/row flex w-full items-center rounded-md text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50', compact ? 'h-8 gap-1.5 pr-1 pl-2 text-sm' : 'gap-3 px-2 py-1.5', isSel ? 'bg-accent' : 'hover:bg-accent/60')
        const shown = columns.filter((c) => r.values && r.values[c.id] !== undefined && r.values[c.id] !== null && r.values[c.id] !== '' && !(Array.isArray(r.values[c.id]) && !(r.values[c.id] as unknown[]).length) && !(c.field?.type === 'boolean' && r.values[c.id] !== true))
        // A list view's properties may hold links of their own (a referenced document): the row's link then covers the
        // row from its title (a stretched link), so no link sits inside another. While selecting, rows show no properties.
        const props = columns.length > 0 && !selecting
        // Slots with buttons of their own (the page icon, the row menu) need the same stretched link; while a slot edits
        // the title, the row has no link at all.
        const edit = !selecting ? editing?.(r) ?? null : null
        const stretched = props || (!selecting && !!(lead || actions))
        // TES-748: a title in a regular row takes up to two lines before it is cut (a narrow pane next to an open
        // document); the whole title is on hover.
        const title = <span className={cn('block', compact ? cn('truncate', isSel && 'font-medium') : 'line-clamp-2 text-sm font-medium [overflow-wrap:anywhere]')} title={r.title || undefined}>{r.title || <span className="text-muted-foreground italic">Untitled</span>}</span>
        const over = (n: ReactNode) => (n ? <span className="relative z-10 flex shrink-0 items-center">{n}</span> : null)
        if (compact) {
          const body = (<>
            {selecting && <Checkbox checked={!!picked} tabIndex={-1} aria-hidden className="pointer-events-none" />}
            {lead && !selecting ? over(lead(r)) : r.icon
              ? <span className="flex size-5 shrink-0 items-center justify-center text-[15px] leading-none" aria-hidden data-testid="sidebar-page-icon">{r.icon}</span>
              : (() => { const I = iconOf(r.type); return <I className="mx-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden /> })()}
            <span className="flex min-w-0 items-center gap-1.5">
              {edit ?? (stretched
                ? <Link to={hrefFor(r.id)} title={r.title || 'Untitled'} aria-current={selected === r.id ? 'page' : undefined} data-desk-item="" className="min-w-0 rounded-md outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring/60">{title}</Link>
                : title)}
              {!edit && <PageStatus status={r.status} className="mx-0.5" />}
              {!edit && <AccessMark mark={restricted.get(r.id)} testid="sidebar" />}{/* TES-850: as in the full list */}
            </span>
            <span className="flex-1" />
            {!selecting && <ListPresence id={r.id} />}{/* TES-434: who is in it */}
            {!selecting && <CommentCount id={r.id} />}{/* TES-521 */}
            {!selecting && actions?.(r)}{/* the row menu comes as HoverActions, over the row's end */}
          </>)
          return (
            <li key={r.id} data-id={r.id} {...(selecting || edit ? {} : peekAttrs({ id: r.id, type: r.type, title: r.title, href: hrefFor(r.id) }))}>
              {stretched || edit
                ? <div className={cn(rowCls, 'relative')}>{body}</div>
                : selecting
                ? <button type="button" role="checkbox" aria-checked={!!picked} onClick={(e) => selecting.toggle(r.id, e.shiftKey)} onMouseDown={(e) => { if (e.shiftKey) e.preventDefault() }} data-desk-item="" className={rowCls}>{body}</button>
                : <Link to={hrefFor(r.id)} title={r.title || 'Untitled'} aria-current={selected === r.id ? 'page' : undefined} data-desk-item="" className={rowCls}>{body}</Link>}
            </li>
          )
        }
        // TES-849: a search snippet runs under the title and the badges (the whole width after the picture), so badges
        // never squeeze it into the title's column; it starts near its first match.
        const snippet = r.snippet ? <Snippet snippet={r.snippet} focus className="col-span-2 col-start-2 block text-xs text-muted-foreground" /> : null
        const badges = (<>
          {perDocument && hasDocumentVisibility(t) && documentVisibility(t, { _visibility: r.visibility }) === 'private' && <span data-testid="row-private"><PrivateIcon inline kind="document" /></span>}
          <AccessMark mark={restricted.get(r.id)} />{/* TES-556, TES-852: Restricted, Locked */}
          <DocRowBadges row={{ id: r.id, lang: r.lang, sites: r.sites, translationOf: r.translationOf } as DocRow} typeDef={t} />
          <EmbargoBadge value={r.embargo} status={r.status} />{/* TES-559 */}
          <RowProblems row={{ errors: r.errors ?? 0, stray: r.stray }} />
          <ListPresence id={r.id} />{/* TES-434: who is in it (one subscription per dataset) */}
          <CommentCount id={r.id} />{/* TES-521: open comment threads (DocumentList provides the counts) */}
        </>)
        // TES-883: the status in words, at the start of the second line (after the badges of a search result).
        const status = columns.some((c) => c.status) ? null : r.status
        const thumb = r.icon && !r.media
          ? <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-md border bg-muted/50 text-lg leading-none', snippet && 'row-span-2')} aria-hidden>{r.icon}</span>
          : <Thumb media={r.media} icon={iconOf(r.type)} pid={p.pid} ds={p.ds} className={snippet ? 'row-span-2' : undefined} />
        const titleCell = props
          ? <Link to={hrefFor(r.id)} aria-current={selected === r.id ? 'page' : undefined} data-desk-item="" className="block rounded-md outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring/50">{title}</Link>
          : title
        const body = snippet ? (<>
          {selecting && <Checkbox checked={!!picked} tabIndex={-1} aria-hidden className="pointer-events-none" />}
          <span className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5" data-testid="list-row-with-snippet">
            {thumb}
            <span className="min-w-0">{titleCell}</span>
            <span className="flex items-center gap-3">{badges}{status && <RowStatus status={status} />}</span>
            {snippet}
          </span>
        </>) : (<>
          {selecting ? <Checkbox checked={!!picked} tabIndex={-1} aria-hidden className="pointer-events-none" />
            : marked?.has(r.id) && <Check className="size-4 shrink-0 text-primary" role="img" aria-label="Selected" data-testid="row-marked" />}
          {thumb}
          <span className="min-w-0 flex-1">
            {titleCell}
            {props
              ? <span className="flex min-w-0 items-center gap-x-3 overflow-hidden text-xs text-muted-foreground" data-testid="list-properties">
                  {status && <RowStatus status={status} />}
                  {shown.length
                    ? <Suspense fallback={<span className="truncate">{r.subtitle || (r.updatedAt ? ago(r.updatedAt) : '')}</span>}>
                        {shown.map((c) => <span key={c.id} className="flex min-w-0 max-w-[14rem] shrink items-center gap-1 overflow-hidden whitespace-nowrap [&_*]:text-xs" title={c.label}><CellValue vf={c} value={r.values![c.id]} /></span>)}
                      </Suspense>
                    : <span className="truncate">{r.subtitle || (r.updatedAt ? ago(r.updatedAt) : '')}</span>}
                </span>
              : <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">{status && <RowStatus status={status} sep />}<span className="truncate">{r.subtitle || (r.updatedAt ? ago(r.updatedAt) : '')}</span></span>}
          </span>
          {badges}
        </>)
        // The row names its document for the preload on intent (TES-787). Content has no Peek: the editor opens beside
        // the list (the list carries data-peek-off, components/app/PeekHost.tsx).
        const named = !selecting ? { id: r.id, type: r.type, title: r.title, href: hrefFor(r.id) } : null
        return (
          <li key={r.id} data-id={r.id} {...(named ? peekAttrs(named) : {})}>
            {props
              ? <div className={cn(rowCls, 'relative')}>{body}</div>
              : selecting
              ? <button type="button" role="checkbox" aria-checked={!!picked} onClick={(e) => selecting.toggle(r.id, e.shiftKey)} onMouseDown={(e) => { if (e.shiftKey) e.preventDefault() }} data-desk-item="" className={rowCls}>{body}</button>
              : <Link to={hrefFor(r.id)} aria-current={selected === r.id ? 'page' : undefined} data-desk-item="" className={rowCls}>{body}</Link>}
          </li>
        )
      })}
      {footer}
    </ul>
  )
}

export const PAGE_SIZE = 50

/**
 * TES-199: the end of a paged list: "Showing n of m" plus a "Load more" button. The button also loads by itself when it
 * scrolls into view (infinite scroll); keyboard and screen-reader users press it.
 */
export function LoadMore({ loaded, total, hasMore, loading, error, onLoad, as: As = 'li' }: { loaded: number; total?: number; hasMore: boolean; loading: boolean; error: unknown; onLoad: () => void; as?: 'li' | 'div' }) {
  const ref = useRef<HTMLButtonElement>(null)
  const auto = useRef(onLoad)
  auto.current = onLoad
  useEffect(() => {
    const el = ref.current
    if (!el || !hasMore || loading || error || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) auto.current() }, { rootMargin: '200px' })
    io.observe(el)
    return () => io.disconnect()
  }, [hasMore, loading, error, loaded])
  if (!hasMore && (total === undefined || loaded >= total)) {
    return total !== undefined && total > PAGE_SIZE ? <As className="col-span-full px-2 py-3 text-center text-xs text-muted-foreground" data-testid="list-end">All {total.toLocaleString()} shown</As> : null
  }
  return (
    <As className="col-span-full flex flex-col items-center gap-1.5 px-2 py-3">
      {error ? <ErrorState size="compact" className="w-full max-w-md" title="Could not load more" error={error} /> : null}
      <Button ref={ref} variant="outline" size="sm" onClick={onLoad} disabled={loading} data-testid="load-more" aria-busy={loading}>
        {loading && <Loader2 className="animate-spin" />}{error ? 'Retry' : 'Load more'}
      </Button>
      {total !== undefined && <span className="text-xs text-muted-foreground tabular-nums" aria-live="polite">Showing {loaded.toLocaleString()} of {total.toLocaleString()}</span>}
    </As>
  )
}

/** A view's row as a list item (the badges' values come from the rows request's `meta`). */
export function itemOfRow(r: import('@/lib/types').ViewRow, type: string, problems?: (id: string) => { errors: number; stray: number }): ListItem {
  const m = r.meta ?? {}
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  const media = r.media
  return {
    id: r._id, type, title: r.title, subtitle: r.subtitle, snippet: contextSnippet(r.highlights, r.title), icon: r.icon, status: r.status, updatedAt: r._updatedAt, values: r.values,
    media: !media ? null : typeof media === 'string' ? (/^(private-)?image-/.test(media) ? { ref: media } : { url: media })
      : typeof media === 'object' && (media as { asset?: { _ref?: string } }).asset?._ref ? { ref: (media as { asset: { _ref: string } }).asset._ref }
      : typeof (media as { url?: unknown }).url === 'string' ? { url: (media as { url: string }).url } : null,
    lang: str(m.lang), sites: Array.isArray(m.sites) ? m.sites.filter((x): x is string => typeof x === 'string') : undefined, translationOf: str(m.translationOf),
    visibility: m.visibility === 'public' || m.visibility === 'private' ? m.visibility : undefined,
    ...(m.embargo !== undefined && m.embargo !== null ? { embargo: m.embargo } : {}), // TES-559
    ...(problems ? problems(r._id) : {}),
  }
}
