// TES-649: the team's deleted things in the one Trash screen (?kind=comments, notes or discussions), beside documents
// and media. Each list holds what you may restore: your own comments, notes and discussions, and as a project admin
// everyone's comments and discussions and the shared notes. Restore puts one back where it was (a comment into its
// thread, a reply into its discussion). Delete forever: project admins for a comment; for a note, a discussion or a
// reply (TES-660) whoever may restore it. The rest leaves the Trash when it empties (Settings › Data retention).
// Server: src/content/team-trash.ts.
import { useMemo, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, MessageSquare, MessagesSquare, NotebookPen, RotateCcw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject, type ProjectCtxValue } from '@/lib/project'
import { ago, fullDate } from '@/lib/time'
import { namedType, humanize } from '@/lib/schema'
import { teamTrashApi, trashKey, type TeamKind, type TeamTrashItem } from '@/lib/trash'
import { commentKeys } from '@/lib/comments'
import { toastError } from '@/lib/toast'
import { EmptyState, Toolbar } from '@/components/app/common'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { SearchInput } from '@/components/app/filter-bar'
import { confirmDialog } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { TimeAgo } from '@/components/app/TimeAgo'

export const TEAM_TABS: { id: TeamKind; label: string; icon: typeof Trash2; shows: (p: ProjectCtxValue) => boolean }[] = [
  { id: 'comments', label: 'Comments', icon: MessageSquare, shows: (p) => p.moduleOn('comments') && p.can('content:read') },
  { id: 'notes', label: 'Notes', icon: NotebookPen, shows: (p) => p.moduleOn('notes') && p.can('content:read') },
  { id: 'discussions', label: 'Discussions', icon: MessagesSquare, shows: (p) => p.moduleOn('discussions') && p.can('discussions:read') },
]

const WHAT: Record<TeamKind, { empty: string; intro: string; noun: string }> = {
  comments: { empty: 'Comments you or others move to the Trash appear here, ready to restore.', intro: 'Comments you deleted (an admin: everyone\'s).', noun: 'comments' },
  notes: { empty: 'Notes you delete appear here, ready to restore.', intro: 'Notes you deleted (an admin: also the shared ones).', noun: 'notes' },
  discussions: { empty: 'Discussions and replies moved to the Trash appear here, ready to restore.', intro: 'Discussions and replies you deleted (an admin: everyone\'s). They belong to the project, so every dataset shows them.', noun: 'items' },
}
const KIND_LABEL: Record<TeamTrashItem['kind'], string> = { comment: 'Comment', note: 'Note', discussion: 'Discussion', post: 'Reply' }
/** What "Delete forever" asks before it deletes one of each kind. */
const PURGE: Record<TeamTrashItem['kind'], { title: string; description: string }> = {
  comment: { title: 'Delete this comment forever?', description: 'Its text is deleted at once and cannot be restored, not even from a backup or snapshot. If others replied to it, the thread keeps an empty place for it.' },
  note: { title: 'Delete this note forever?', description: 'The note, its earlier versions and the files only it used are deleted at once. It cannot be restored, not even from a backup or snapshot.' },
  discussion: { title: 'Delete this discussion forever?', description: 'The discussion and every reply in it, with their files, are deleted at once. It cannot be restored, not even from a backup or snapshot.' },
  post: { title: 'Delete this reply forever?', description: 'Its text and files are deleted at once and cannot be restored, not even from a backup or snapshot.' },
}

export function TeamTrash({ kind, tabs, header }: { kind: TeamKind; tabs: ReactNode; header: (intro: ReactNode) => ReactNode }) {
  const p = useProject()
  const qc = useQueryClient()
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const setQ = (v: string | null) => setParams((cur) => { const n = new URLSearchParams(cur); if (v) n.set('q', v); else n.delete('q'); n.delete('page'); return n }, { replace: true })
  const t = useTableState({ defaultSort: 'deletedAt', resetOn: { kind, q } })
  const api = useMemo(() => teamTrashApi(p.pid, p.ds), [p.pid, p.ds])
  const list = useQuery({
    queryKey: [...trashKey(p.pid, p.ds), 'team', kind, q, t.query], placeholderData: (prev) => prev,
    queryFn: () => api.list(kind, { q, page: t.query.page, pageSize: t.query.pageSize, order: t.query.order }),
  })
  const [busy, setBusy] = useState<string | null>(null)
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: trashKey(p.pid, p.ds) }), qc.invalidateQueries({ queryKey: commentKeys.all(p.pid) }),
    qc.invalidateQueries({ queryKey: ['discussions', p.pid] }), qc.invalidateQueries({ queryKey: ['notes', p.pid, p.ds] })])
  const restore = async (it: TeamTrashItem) => {
    setBusy(`restore:${it.id}`)
    try { await api.restore(kind, it.id); toast.success(`${KIND_LABEL[it.kind]} restored`, { description: it.title || undefined }); await refresh() } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const purge = async (it: TeamTrashItem) => {
    const ok = await confirmDialog({ ...PURGE[it.kind], confirmLabel: 'Delete forever', destructive: true })
    if (!ok) return
    setBusy(`purge:${it.id}`)
    try { await api.purge(kind, it.id); toast.success(`${KIND_LABEL[it.kind]} deleted forever`, { description: it.title || undefined }); await refresh() } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const onLabel = (it: TeamTrashItem) => {
    if (!it.on) return null
    if (it.kind === 'post') return `In “${it.on.title}”`
    const type = it.on.type ? namedType(p.schema, it.on.type)?.title ?? humanize(it.on.type) : null
    return `On ${type ? `${type} ` : ''}“${it.on.title}”`
  }

  const columns: Column<TeamTrashItem>[] = [
    {
      id: 'title', header: 'Item', primary: true,
      cell: (it) => (
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 rounded bg-muted px-1.5 text-[11px] font-medium text-muted-foreground">{KIND_LABEL[it.kind]}</span>
            <span className="truncate font-medium">{it.title || <span className="text-muted-foreground italic">No text</span>}</span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {onLabel(it) && <span className="truncate">{onLabel(it)}</span>}
            {it.author && <span>by {it.author}</span>}
            <span className="@sm:hidden">· deleted {ago(it.deletedAt)}</span>
          </div>
        </div>
      ),
    },
    {
      id: 'deletedAt', header: 'Deleted', showFrom: 'sm',
      cell: (it) => <div className="text-sm"><TimeAgo date={it.deletedAt} /><div className="truncate text-xs text-muted-foreground">{it.deletedBy}</div></div>,
    },
    {
      id: 'expires', header: 'Kept until', showFrom: 'lg', title: 'Items leave the Trash with the revision history (Settings › Data retention)',
      cell: (it) => <span className="text-sm text-muted-foreground" title={it.expiresAt ? fullDate(it.expiresAt) : undefined}>{it.expiresAt ? ago(it.expiresAt) : 'No limit'}</span>,
    },
    {
      id: 'actions', header: <span className="sr-only">Actions</span>, align: 'right', width: '8.5rem',
      cell: (it) => (
        <div className="flex items-center justify-end gap-1">
          {it.can.purge && (
            <Button size="icon-sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => void purge(it)} disabled={!!busy} aria-label={`Delete ${it.title || `this ${KIND_LABEL[it.kind].toLowerCase()}`} forever`} title="Delete forever" data-testid="team-trash-purge">
              {busy === `purge:${it.id}` ? <Loader2 className="animate-spin" /> : <Trash2 />}
            </Button>
          )}
          {it.can.restore && (
            <Button size="sm" variant="outline" onClick={() => void restore(it)} disabled={!!busy} aria-label={`Restore ${it.title || KIND_LABEL[it.kind]}`} data-testid="team-trash-restore">
              {busy === `restore:${it.id}` ? <Loader2 className="animate-spin" /> : <RotateCcw />}<span className="hidden @sm:inline">Restore</span>
            </Button>
          )}
        </div>
      ),
    },
  ]

  return (
    <>
      {header(WHAT[kind].intro)}
      {tabs}
      <Toolbar label="Filters">
        <SearchInput value={q} onChange={setQ} placeholder="Search by text or title" label={`Search deleted ${WHAT[kind].noun}`} />
      </Toolbar>
      <DataTable label={`Deleted ${WHAT[kind].noun}`} columns={columns} rows={list.data?.items} total={list.data?.total} rowKey={(it) => it.id} state={t}
        loading={list.isLoading} fetching={list.isFetching} error={list.error} onRetry={() => list.refetch()} itemLabel={WHAT[kind].noun} pageKeys testId="team-trash"
        rowProps={(it) => ({ 'data-testid': 'team-trash-row', 'data-id': it.id, 'data-kind': it.kind })}
        empty={q
          ? <EmptyState icon={Trash2} title="Nothing matches this search" action={<Button size="sm" variant="outline" onClick={() => setQ('')}>Clear search</Button>} />
          : <EmptyState icon={Trash2} title="Nothing here">{WHAT[kind].empty}</EmptyState>} />
    </>
  )
}
