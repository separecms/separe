// Trash › <item> (/trash/:id): one deleted document or media file on a page of its own, replacing the narrow preview
// sheet. The header says what it is and the deletion facts (who, when, kept until, what it was);
// the actions are Restore, Restore as draft, Copy JSON and, apart from them, Delete permanently (admins). The body is
// the deleted version, read-only and laid out like the editor (DocumentView), or a media file's preview and facts.
// The back link keeps the list's search and filters (they travel in the query string). API: GET /trash/:dataset/:id.
import { useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Bot, Copy, File as FileIcon, Image as ImageIcon, KeyRound, Loader2, MoreHorizontal, Puzzle, RotateCcw, SearchX, Sparkles, Trash2, Workflow, type LucideIcon } from 'lucide-react'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { ago, fullDate } from '@/lib/time'
import { sentenceCase, isObj, namedType } from '@/lib/schema'

import { typeIcon } from '@/lib/icons'
import type { Doc, TypeDef } from '@/lib/types'
import { trashApi, trashKey, trashPreviewUrl, type TrashDetail } from '@/lib/trash'
import { initials } from '@/lib/format'
import { copy, CopyButton, EmptyState, ErrorState, Page, SectionCard } from '@/components/app/common'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useMediaQuery } from '@/lib/hooks'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import { ASSET_LABEL, useTrashActions } from './actions'
import { DocumentView } from './DocumentView'
import { deleter, wasLabel, type DeleterKind } from './model'
import { formatBytes } from '@/lib/format'
import { TimeAgo } from '@/components/app/TimeAgo'

/** The list's address with its search and filters, and the item to highlight when you get there. */
function useBack(id: string) {
  const p = useProject()
  const { search } = useLocation()
  return { to: `${p.to('trash')}${search}`, state: { from: id } }
}

function BackToTrash({ id }: { id: string }) {
  const back = useBack(id)
  return (
    <Link to={back.to} state={back.state} data-testid="trash-back"
      className="inline-flex items-center gap-1 rounded-sm text-sm text-muted-foreground outline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
      <ArrowLeft className="size-3.5" aria-hidden />Trash
    </Link>
  )
}

export function TrashDetailPage() {
  const p = useProject()
  const { id = '' } = useParams()
  const q = useQuery({ queryKey: [...trashKey(p.pid, p.ds), 'item', id], enabled: !!id, queryFn: () => trashApi(p.pid, p.ds).item(id) })
  if (q.error) {
    const missing = q.error instanceof ApiError && q.error.status === 404
    return (
      <Page data-testid="trash-detail" data-state={missing ? 'not-found' : 'error'}>
        <BackToTrash id={id} />
        {missing ? (
          <EmptyState variant="card" icon={SearchX} title="Not in the Trash" action={<Button variant="outline" asChild><Link to={p.to('trash')}>Back to the Trash</Link></Button>}>
            Nothing with the ID <span className="font-mono [overflow-wrap:anywhere]">{id}</span> is in the Trash of {p.ds}. It may have been restored, deleted permanently, or removed when its time in the Trash ran out.
          </EmptyState>
        ) : <><h1 className="text-xl font-semibold tracking-tight">Deleted item</h1><ErrorState error={q.error} onRetry={() => q.refetch()} /></>}
      </Page>
    )
  }
  if (!q.data) {
    return (
      <Page data-testid="trash-detail" data-state="loading" aria-busy="true" aria-label="Loading the deleted item">
        <Skeleton className="h-4 w-16" />
        <div className="flex items-center gap-3"><Skeleton className="size-10 rounded-lg" /><div className="space-y-2"><Skeleton className="h-6 w-64 max-w-full" /><Skeleton className="h-4 w-40" /></div></div>
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
      </Page>
    )
  }
  return <TrashDetailBody key={q.data.id} it={q.data} />
}

function TrashDetailBody({ it }: { it: TrashDetail }) {
  const p = useProject()
  const navigate = useNavigate()
  const back = useBack(it.id)
  const leave = () => navigate(back.to, { replace: true })
  const a = useTrashActions({ onRestored: leave, onPurged: leave })
  const [version, setVersion] = useState<'draft' | 'published'>('draft')
  const both = !!(it.versions.published && it.versions.draft)
  const doc = (version === 'published' ? it.versions.published : it.versions.draft) ?? it.document
  const asset = it.kind === 'asset'
  const typeDef = asset ? undefined : namedType(p.schema, it.type)
  const typeTitle = ASSET_LABEL[it.type] ?? typeDef?.title ?? sentenceCase(it.type)
  const Icon = asset ? (it.type === 'separe.imageAsset' ? ImageIcon : FileIcon) : typeIcon(typeDef)
  const restorable = a.canRestore(it)
  const title = it.title || 'Untitled'
  const draftToo = restorable && !asset && it.restoreAs === 'published'
  // The menu replaces the buttons only when there is more than Restore and one other action to show.
  const phone = useMediaQuery('(max-width: 639px)')
  const compact = phone && restorable && [draftToo, !!doc, a.isAdmin].filter(Boolean).length > 1

  return (
    <Page data-testid="trash-detail" data-state="ready" data-id={it.id}>
      <header className="space-y-4">
        <BackToTrash id={it.id} />
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-muted-foreground"><Icon className="size-5" aria-hidden /></span>
            <div className="min-w-0 space-y-1">
              <h1 className={cn('text-xl font-semibold tracking-tight [overflow-wrap:anywhere]', !it.title && 'text-muted-foreground italic')}>{title}</h1>
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
                <Badge variant="outline">{typeTitle}</Badge>
                <span>Deleted {ago(it.deletedAt)}</span>
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Actions" data-testid="trash-actions">
            {compact ? (
              // TES-730: on a phone Restore takes the row and the other actions are in a menu.
              <>
              {restorable && (
                <Button onClick={() => a.restore(it)} disabled={!!a.busy} data-testid="trash-restore" className={cn(compact && 'flex-1')}>
                  {a.busy === `restore:${it.id}` ? <Loader2 className="animate-spin" /> : <RotateCcw />}Restore{!asset && it.restoreAs === 'draft' ? ' as draft' : ''}
                </Button>
              )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild><Button variant="outline" size="icon" aria-label="More actions" data-testid="trash-more"><MoreHorizontal /></Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-48">
                    {draftToo && <DropdownMenuItem disabled={!!a.busy} onSelect={() => a.restore(it, 'draft')} data-testid="trash-restore-draft"><RotateCcw />Restore as draft</DropdownMenuItem>}
                    {doc && <DropdownMenuItem onSelect={() => void copy(JSON.stringify(doc, null, 2))}><Copy />Copy JSON</DropdownMenuItem>}
                    {a.isAdmin && (draftToo || !!doc) && <DropdownMenuSeparator />}
                    {a.isAdmin && <DropdownMenuItem variant="destructive" disabled={!!a.busy} onSelect={() => a.purge([it])} data-testid="trash-purge"><Trash2 />Delete permanently</DropdownMenuItem>}
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            ) : (
              <>
            {a.isAdmin && (
              // Apart from the other actions: before them from `sm` up, under them on phones.
              <div className="order-last flex w-full items-center sm:order-none sm:w-auto">
                <Button variant="ghost" className="-ml-3 text-destructive hover:bg-destructive/10 hover:text-destructive sm:ml-0" onClick={() => a.purge([it])} disabled={!!a.busy} data-testid="trash-purge">
                  {a.busy === 'purge' ? <Loader2 className="animate-spin" /> : <Trash2 />}Delete permanently
                </Button>
                <span aria-hidden className="mx-1 hidden h-6 w-px bg-border sm:block" />
              </div>
            )}
            {doc && <CopyButton text={JSON.stringify(doc, null, 2)} label="Copy JSON" size="sm" className="h-9" />}
            {draftToo && (
              <Button variant="outline" onClick={() => a.restore(it, 'draft')} disabled={!!a.busy} data-testid="trash-restore-draft">Restore as draft</Button>
            )}
            {restorable && (
              <Button onClick={() => a.restore(it)} disabled={!!a.busy} data-testid="trash-restore" className={cn(compact && 'flex-1')}>
                {a.busy === `restore:${it.id}` ? <Loader2 className="animate-spin" /> : <RotateCcw />}Restore{!asset && it.restoreAs === 'draft' ? ' as draft' : ''}
              </Button>
            )}
              </>
            )}
          </div>
        </div>
        {!restorable && !a.isAdmin && (
          <p className="text-sm text-muted-foreground" data-testid="trash-readonly-note">You can look at this item. Restoring it needs write access to {asset ? 'media' : typeTitle}; ask an admin.</p>
        )}
      </header>

      <Facts it={it} doc={doc} />

      {!!it.children?.length && <ChildPages items={it.children} />}

      {both && (
        <div className="space-y-2">
          <Tabs value={version} onValueChange={(v) => setVersion(v as 'draft' | 'published')}>
            <TabsList aria-label="Version"><TabsTrigger value="draft">Draft</TabsTrigger><TabsTrigger value="published">Published</TabsTrigger></TabsList>
          </Tabs>
          <p className="text-xs text-muted-foreground">
            {/* TES-620: a draft restore brings back the draft only; the published version stays in the document's History. */}
            {it.restoreAs === 'draft'
              ? 'It had unpublished changes. Restore brings back the draft only. The published version stays in the document’s History, where someone who may publish can restore it.'
              : 'It had unpublished changes. Restore brings back both versions. Restore as draft brings back the draft only.'}
          </p>
        </div>
      )}

      {!doc ? <EmptyState variant="card" title="No content to show">The Trash kept no version of this item.</EmptyState>
        : asset ? <AssetView doc={doc} />
        : <DocumentView doc={doc} typeDef={typeDef ?? fallbackType(it.type)} />}
    </Page>
  )
}

/** A type that is no longer in the schema: every value lands in "Other data". */
const fallbackType = (name: string): TypeDef => ({ name, type: 'document', fields: [] })

// ---------------------------------------------------------------- facts

function Fact({ label, children, testId, wide }: { label: string; children: ReactNode; testId?: string; /** both columns on narrow screens */ wide?: boolean }) {
  return (
    <div className={cn('min-w-0 space-y-1', wide && 'col-span-2 @3xl:col-span-1')} data-testid={testId}>
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}

const KIND_ICON: Record<Exclude<DeleterKind, 'person'>, LucideIcon> = { agent: Bot, automation: Workflow, plugin: Puzzle, token: KeyRound, ai: Sparkles }
const KIND_TINT: Record<Exclude<DeleterKind, 'person'>, string> = {
  agent: 'bg-amber-500/10 text-amber-700 dark:text-amber-300', ai: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
  automation: 'bg-pink-500/10 text-pink-700 dark:text-pink-300', plugin: 'bg-sky-500/10 text-sky-700 dark:text-sky-300', token: 'bg-muted text-muted-foreground',
}

function DeletedBy({ it }: { it: TrashDetail }) {
  const d = deleter(it.via)
  const Icon = d.kind === 'person' ? null : KIND_ICON[d.kind]
  return (
    <span className="flex min-w-0 items-center gap-2" data-kind={d.kind}>
      {Icon
        ? <span aria-hidden className={cn('flex size-7 shrink-0 items-center justify-center rounded-full', KIND_TINT[d.kind as Exclude<DeleterKind, 'person'>])}><Icon className="size-3.5" /></span>
        : <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-medium text-primary">{initials(it.deletedBy.label, undefined)}</span>}
      <span className="min-w-0">
        <span className="block truncate font-medium">{it.deletedBy.label}</span>
        {d.note && <span className="block text-xs text-muted-foreground">{d.note}</span>}
      </span>
    </span>
  )
}

function Facts({ it, doc }: { it: TrashDetail; doc: Doc | null }) {
  const p = useProject()
  const lang = typeof doc?._lang === 'string' ? doc._lang : null
  const sites = Array.isArray(doc?._sites) ? (doc._sites as unknown[]).filter((s): s is string => typeof s === 'string') : []
  return (
    <section aria-label="Deletion" className="@container rounded-xl border bg-card px-4 py-4 sm:px-5" data-testid="trash-facts">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 @3xl:grid-cols-4">
        <Fact label="Deleted by" testId="trash-deleted-by" wide><DeletedBy it={it} /></Fact>
        <Fact label="Deleted" testId="trash-deleted-at">
          <When iso={it.deletedAt} />
        </Fact>
        <Fact label="Kept until" testId="trash-kept-until">
          {it.expiresAt ? <When iso={it.expiresAt} /> : <>Until deleted permanently<span className="block text-xs text-muted-foreground">Revision history is kept without a limit</span></>}
        </Fact>
        <Fact label="Before it was deleted" testId="trash-was">
          <Badge variant={it.published ? 'secondary' : 'outline'}>{wasLabel(it)}</Badge>
          {it.kind === 'document' && <span className="mt-1 block text-xs text-muted-foreground">Restore {it.restoreAs === 'published' ? 'publishes it again' : 'brings it back as a draft'}</span>}
        </Fact>
        <Fact label="ID" testId="trash-id" wide>
          <span className="flex min-w-0 items-center gap-1"><span className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">{it.id}</span><CopyButton text={it.id} label="Copy ID" size="icon-sm" variant="ghost" /></span>
        </Fact>
        {lang && <Fact label="Language" testId="trash-lang"><Badge variant="outline" className="font-mono uppercase" title={p.locales.find((l) => l.id === lang)?.title}>{lang}</Badge></Fact>}
        {sites.length > 0 && (
          <Fact label={sites.length === 1 ? 'Site' : 'Sites'} testId="trash-sites">
            <span className="flex flex-wrap gap-1">{sites.map((s) => <Badge key={s} variant="outline">{p.sites.find((x) => x.id === s)?.name ?? s}</Badge>)}</span>
          </Fact>
        )}
        {typeof doc?._createdAt === 'string' && <Fact label="Created"><When iso={doc._createdAt} /></Fact>}
        {typeof doc?._updatedAt === 'string' && <Fact label="Last edited"><When iso={doc._updatedAt} /></Fact>}
      </dl>
    </section>
  )
}

/** TES-472: one date format on the Trash pages: when, relative ("3 days ago", "in 25 days"), with the exact time under it. */
function When({ iso }: { iso: string }) {
  return <><TimeAgo date={iso} data-testid="trash-when" /><span className="block text-xs text-muted-foreground">{fullDate(iso)}</span></>
}

// ---------------------------------------------------------------- child pages (TES-389)

const CHILD_STATE = { back: 'Moves back on restore', moved: 'Moved since: stays', missing: 'Deleted since' } as const

/** The child pages this page's deletion moved up one level, and what Restore does with each. */
function ChildPages({ items }: { items: NonNullable<TrashDetail['children']> }) {
  return (
    <div data-testid="trash-children">
      <SectionCard title="Child pages moved up when it was deleted" bodyClassName="p-0 sm:p-0">
        <ul className="divide-y">
          {items.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2.5 text-sm sm:px-5">
              <span className="min-w-0 [overflow-wrap:anywhere]">{c.title || <span className="font-mono text-xs">{c.id}</span>}</span>
              <Badge variant={c.state === 'back' ? 'secondary' : 'outline'} className="shrink-0">{CHILD_STATE[c.state]}</Badge>
            </li>
          ))}
        </ul>
      </SectionCard>
    </div>
  )
}

// ---------------------------------------------------------------- media files

/** A deleted media file: its preview (served by the Trash, since its own URLs stop working there) and its facts. */
function AssetView({ doc }: { doc: Doc }) {
  const p = useProject()
  const [noPreview, setNoPreview] = useState(false)
  const preview = trashPreviewUrl(p.pid, p.ds, String(doc._id))
  const image = doc._type === 'separe.imageAsset'
  const dims = isObj(doc.metadata) && isObj(doc.metadata.dimensions) ? doc.metadata.dimensions : null
  const tags = Array.isArray(doc.tags) ? doc.tags.filter((t: unknown) => typeof t === 'string') as string[] : []
  const rows: [string, ReactNode][] = ([
    ['File name', doc.originalFilename], ['Title', doc.title], ['Alt text', typeof doc.altText === 'string' ? doc.altText : undefined],
    ['Description', doc.description], ['Credit', doc.creditLine], ['Type', doc.mimeType],
    ['Size', typeof doc.size === 'number' ? formatBytes(doc.size) : undefined],
    ['Dimensions', dims ? `${dims.width} × ${dims.height} px` : undefined],
    ['Tags', tags.length ? <span className="flex flex-wrap gap-1">{tags.map((t) => <Badge key={t} variant="secondary">{t}</Badge>)}</span> : undefined],
    ['Uploaded', typeof doc._createdAt === 'string' ? <When iso={doc._createdAt} /> : undefined],
  ] as [string, ReactNode][]).filter(([, v]) => v !== undefined && v !== null && v !== '')
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]" data-testid="trash-asset">
      <div className="flex min-h-48 items-center justify-center overflow-hidden rounded-xl border bg-muted/40 p-4">
        {!noPreview
          ? <img src={preview} alt={typeof doc.altText === 'string' ? doc.altText : image ? '' : `Preview of ${String(doc.originalFilename ?? 'the file')}`} onError={() => setNoPreview(true)}
              className="max-h-[28rem] w-auto max-w-full rounded-md object-contain" data-testid="trash-asset-preview" />
          : (
            <div className="flex flex-col items-center gap-2 text-center text-sm text-muted-foreground" data-testid="trash-asset-nopreview">
              {image ? <ImageIcon className="size-10" aria-hidden /> : <FileIcon className="size-10" aria-hidden />}
              <span className="font-mono text-xs uppercase">{String(doc.extension ?? doc.mimeType ?? 'file')}</span>
              <span>No preview. Restore it to open the file.</span>
            </div>
          )}
      </div>
      <SectionCard title="File">
        <dl className="space-y-3">
          {rows.map(([k, v]) => <Fact key={k} label={k}>{v}</Fact>)}
        </dl>
      </SectionCard>
    </div>
  )
}
