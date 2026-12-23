// TES-586: Notes (the notes part). TES-891: one list of the person's notes and the pages they work with; each card says
// in words what it is and who reads it, and "New page" starts any of the three (personal note, shared note, page).
// Notebooks as a filter row (All, each notebook, No notebook) with Create notebook, and the notes as cards grouped by date (Pinned first, then Today, Yesterday, This week, …): the icon and
// title, an excerpt, the author, the date, the comment count and a ⋯ menu (pin, move to a notebook, share or make
// personal, copy to a page, delete with Undo). A notebook may have an emoji icon (Create or Edit notebook). A grid on wide screens, a
// list at 375 px. The filters live in the URL.
import { useMemo, useState, type ComponentType } from 'react'
import { Link } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, BookText, CopyPlus, Folder, FolderPlus, Loader2, Lock, MessageSquare, MoreHorizontal, NotebookPen, Pencil, Pin, PinOff, SmilePlus, Trash2, Users } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { dateGroup, invalidateNotes, noteKeys, notesApi, type Note, type Notebook, type WorkedOnPage } from '@/lib/notes'
import { NOTE_KINDS, PAGE_READERS, isPageType } from '@/lib/pages'
import { ago, fullDate } from '@/lib/time'
import { toastError } from '@/lib/toast'
import { undoable } from '@/lib/undo'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { EmptyState, ErrorState, Page, PageHeader, RowStatus } from '@/components/app/common'
import { TimeAgo } from '@/components/app/TimeAgo'
import { NewDocument } from '@/components/templates/NewDocument'
import { useNewPage } from '@/components/templates/useNewPage'
import { SearchInput } from '@/components/app/filter-bar'
import { confirmDialog } from '@/components/app/confirm'
import { Avatar } from '@/fields/UserInput'
import { EmojiPicker, Picker } from '@/fields/properties'
import { CopyToPageDialog, useCopyTargets } from './CopyToPageDialog'

const ALL = 'all'
const NONE = 'none'
/** The filter that leaves the pages only (the notes API's own visibilities are personal and shared). */
const PAGES = 'pages'

export function NotesPage() {
  const p = useProject()
  const qc = useQueryClient()
  const [sp, setSp] = useSearchParams()
  const notebook = sp.get('notebook') ?? ALL
  const visibility = sp.get('visibility') ?? ALL
  const search = sp.get('q') ?? ''
  const set = (k: string, v: string | null) => setSp((cur) => { const n = new URLSearchParams(cur); if (!v || v === ALL) n.delete(k); else n.set(k, v); return n }, { replace: true })
  const query = { notebook: notebook === ALL ? undefined : notebook, visibility: visibility === ALL || visibility === PAGES ? undefined : visibility, q: search || undefined, withPages: 'true' as const }
  const api = useMemo(() => notesApi(p.pid, p.ds), [p.pid, p.ds])
  const list = useQuery({ queryKey: noteKeys.list(p.pid, p.ds, query), queryFn: () => api.list(query), placeholderData: (prev) => prev, refetchOnWindowFocus: true })
  const canWrite = p.can('content:write')
  const [notebookDialog, setNotebookDialog] = useState<{ edit?: Notebook } | null>(null)
  const [copying, setCopying] = useState<Note | null>(null)
  const notebooks = list.data?.notebooks ?? []
  const current = notebooks.find((b) => b.id === notebook)
  const refresh = () => invalidateNotes(qc, p.pid, p.ds)

  const newPage = useNewPage({ notebook: current?.id })
  const add = <NewDocument types={newPage.types} notes={newPage.notes ? newPage.createNote : undefined} create={newPage.createPage} onCreated={(id, t) => void newPage.openPage(id, t)}
    hrefFor={(id, t) => p.to('content', t.name, id)} busy={newPage.busy} label="New page" describe testId="notes-new" />
  // For who can work with pages, or has: a viewer's list has none.
  const hasPages = visibility === PAGES || !!list.data?.workedOn?.length || (canWrite && p.schema.types.some((t) => isPageType(t) && p.canReadType(t.name)))

  const groups = useMemo(() => {
    // Pinned notes first; then everything by date: a note by when it was written, a page by when this person last worked on it.
    const items: Item[] = [
      ...(visibility === PAGES ? [] : list.data?.notes ?? []).map((note): Item => ({ id: note.id, at: note.createdAt, pinned: note.pinned, note })),
      ...(visibility === ALL || visibility === PAGES ? list.data?.workedOn ?? [] : []).map((page): Item => ({ id: page.id, at: page.editedAt, page })),
    ].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.at.localeCompare(a.at))
    const out: { label: string; items: Item[] }[] = []
    for (const i of items) {
      const label = i.pinned ? 'Pinned' : dateGroup(i.at)
      const g = out.find((x) => x.label === label)
      if (g) g.items.push(i); else out.push({ label, items: [i] })
    }
    return out
  }, [list.data, visibility])
  const filtered = notebook !== ALL || visibility !== ALL || !!search

  return (
    <Page className="space-y-5" data-testid="notes-page">
      <PageHeader title="Notes"
        description="Notes and the pages you work with, in one list. Each one says who can read it."
        actions={canWrite && <>
          <Button variant="outline" onClick={() => setNotebookDialog({})} data-testid="notes-new-notebook"><FolderPlus />Create notebook</Button>
          {add}
        </>} />

      <div className="space-y-3">
        <div className="-mx-1 flex items-center gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:thin]" data-testid="notes-notebooks">
          <ToggleGroup type="single" variant="outline" size="sm" value={notebook} onValueChange={(v) => { if (v) setSp((cur) => { const n = new URLSearchParams(cur); if (v === ALL) n.delete('notebook'); else n.set('notebook', v); if (n.get('visibility') === PAGES) n.delete('visibility'); return n }, { replace: true }) }} aria-label="Notebook">
            <ToggleGroupItem value={ALL} className="whitespace-nowrap px-3" data-testid="notebook-all"><BookOpen />All notebooks</ToggleGroupItem>
            {notebooks.map((b) => (
              <ToggleGroupItem key={b.id} value={b.id} className="whitespace-nowrap px-3" data-testid="notebook-filter" data-notebook={b.title}>
                {b.icon ? <span aria-hidden className="text-sm leading-none">{b.icon}</span> : <Folder />}{b.title}<span className="text-xs text-muted-foreground tabular-nums">{b.notes}</span>
              </ToggleGroupItem>
            ))}
            {notebooks.length > 0 && <ToggleGroupItem value={NONE} className="whitespace-nowrap px-3" data-testid="notebook-none">No notebook</ToggleGroupItem>}
          </ToggleGroup>
          {current && (current.can.edit || current.can.delete) && <NotebookMenu notebook={current} onRename={() => setNotebookDialog({ edit: current })} onDeleted={() => { set('notebook', null); void refresh() }} />}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-full min-w-0 sm:w-auto sm:max-w-xs sm:flex-1"><SearchInput value={search} onChange={(v) => set('q', v)} placeholder="Search notes and pages" label="Search notes and pages" /></div>
          <ToggleGroup type="single" variant="outline" size="sm" value={visibility} onValueChange={(v) => { if (v) setSp((cur) => { const n = new URLSearchParams(cur); if (v === ALL) n.delete('visibility'); else n.set('visibility', v); if (v === PAGES) n.delete('notebook'); return n }, { replace: true }) }} aria-label="What to show">
            <ToggleGroupItem value={ALL} className="px-3">Everything</ToggleGroupItem>
            <ToggleGroupItem value="shared" className="px-3" data-testid="notes-filter-shared"><Users />Shared notes</ToggleGroupItem>
            <ToggleGroupItem value="personal" className="px-3" data-testid="notes-filter-personal"><Lock />Personal notes</ToggleGroupItem>
            {hasPages && <ToggleGroupItem value={PAGES} className="px-3" data-testid="notes-filter-pages"><BookText />Pages you work with</ToggleGroupItem>}
          </ToggleGroup>
        </div>
      </div>

      {list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} />
        : !list.data ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-busy="true" aria-label="Loading notes">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-36 rounded-xl" />)}</div>
        ) : !groups.length ? (
          filtered
            ? <EmptyState variant="card" icon={NotebookPen} title={visibility === PAGES && !search ? 'No pages yet' : 'Nothing matches'} action={<Button variant="outline" onClick={() => setSp(new URLSearchParams(), { replace: true })}>Show everything</Button>} data-testid="notes-empty-filtered">{visibility === PAGES && !search ? 'Pages you create or change in the last 90 days show up here. Every page is in Content.' : 'Try another filter or notebook, or search for other words.'}</EmptyState>
            : <EmptyState variant="card" icon={NotebookPen} title="Nothing here yet" data-testid="notes-empty" action={canWrite && add}>
                {canWrite ? 'Keep meeting notes, decisions and ideas next to the content. New page asks who it is for: only you, the project, or the readers of a knowledge base.' : 'Notes shared with the project show up here.'}
              </EmptyState>
        ) : (
          <div className="space-y-6" data-testid="notes-groups">
            {groups.map((g) => (
              <section key={g.label} aria-labelledby={`notes-${g.label}`} className="space-y-2" data-testid="notes-group" data-group={g.label}>
                <h2 id={`notes-${g.label}`} className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground">{g.label === 'Pinned' && <Pin className="size-3.5" aria-hidden />}{g.label}</h2>
                <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {g.items.map((i) => <li key={i.id}>{i.note ? <NoteCard note={i.note} notebooks={notebooks} onChanged={refresh} onCopy={() => setCopying(i.note!)} /> : <PageCard page={i.page!} />}</li>)}
                </ul>
              </section>
            ))}
            {list.data.pages > 1 && visibility !== PAGES && <p className="text-sm text-muted-foreground">Showing the {list.data.notes.length} most recent of {list.data.total} notes. Search or pick a notebook to find older ones.</p>}
          </div>
        )}
      {copying && <CopyToPageDialog note={copying} onClose={() => setCopying(null)} />}
      {notebookDialog && <NotebookDialog edit={notebookDialog.edit} onClose={() => setNotebookDialog(null)} onSaved={(b) => { setNotebookDialog(null); void refresh(); if (!notebookDialog.edit) set('notebook', b.id) }} />}
    </Page>
  )
}

interface Item { id: string; at: string; pinned?: boolean; note?: Note; page?: WorkedOnPage }

/** What the card is and who reads it, in words. */
function Kind({ icon: Icon, what, who }: { icon: ComponentType<{ className?: string }>; what: string; who: string }) {
  return <p className="flex items-start gap-1.5 text-xs text-muted-foreground" data-testid="card-kind"><Icon className="mt-px size-3.5 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-medium text-foreground/80">{what}</span>: {who[0].toLowerCase() + who.slice(1)}</span></p>
}

/** TES-891: a page the person works with. It opens in Content; its actions are there. */
function PageCard({ page }: { page: WorkedOnPage }) {
  const p = useProject()
  const readers = PAGE_READERS[page.readers]
  return (
    <article className="group relative flex h-full flex-col gap-2 rounded-xl border bg-card p-4 shadow-xs transition-colors focus-within:ring-3 focus-within:ring-ring/50 hover:border-primary/40" data-testid="page-card" data-page={page.id}>
      <div className="flex items-start gap-2">
        {page.icon && <span className="-mt-0.5 shrink-0 text-lg leading-none select-none" aria-hidden>{page.icon}</span>}
        <h3 className="min-w-0 flex-1 text-sm leading-snug font-semibold [overflow-wrap:anywhere]">
          <Link to={p.to('content', page.type, page.id)} className="after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none" data-testid="page-card-link">{page.title || <span className="text-muted-foreground">Untitled page</span>}</Link>
        </h3>
      </div>
      <Kind icon={readers.icon} what={page.typeTitle} who={readers.text} />
      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs text-muted-foreground">
        <span>You worked on it <TimeAgo date={page.editedAt} /></span>
        <RowStatus status={page.status} />
      </div>
    </article>
  )
}

function NoteCard({ note: n, notebooks, onChanged, onCopy }: { note: Note; notebooks: Notebook[]; onChanged: () => Promise<unknown>; onCopy: () => void }) {
  const p = useProject()
  const canCopy = useCopyTargets().length > 0 && n.can.share // the author's alone, like sharing
  const kind = NOTE_KINDS.find((k) => k.visibility === n.visibility)!
  const api = notesApi(p.pid, p.ds)
  const href = p.to('notes', n.id)
  const run = async (fn: () => Promise<unknown>, done?: string) => { try { await fn(); await onChanged(); if (done) toast.success(done) } catch (e) { toastError(e) } }
  const remove = async () => {
    if (!(await confirmDialog({ title: `Delete “${n.title || 'Untitled note'}”?`, description: n.reminder.pending ? `Its ${n.reminder.pending === 1 ? 'reminder is' : `${n.reminder.pending} reminders are`} cancelled. You can undo this right after.` : 'You can undo this right after.', confirmLabel: 'Delete note', destructive: true }))) return
    try {
      await api.remove(n.id)
      await onChanged()
      undoable('Note deleted', { description: n.title || undefined, undone: 'Note restored', undo: async () => { await api.restore(n.id); await onChanged() } }) // TES-787
    } catch (e) { toastError(e) }
  }
  return (
    <article className="group relative flex h-full flex-col gap-2 rounded-xl border bg-card p-4 shadow-xs transition-colors focus-within:ring-3 focus-within:ring-ring/50 hover:border-primary/40" data-testid="note-card" data-note={n.id} data-pinned={n.pinned || undefined}>
      <div className="flex items-start gap-2">
        {n.icon && <span className="-mt-0.5 shrink-0 text-lg leading-none select-none" aria-hidden data-testid="note-card-icon">{n.icon}</span>}
        <h3 className="min-w-0 flex-1 text-sm leading-snug font-semibold [overflow-wrap:anywhere]">
          <Link to={href} className="after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none" data-testid="note-card-link">{n.title || <span className="text-muted-foreground">Untitled note</span>}</Link>
        </h3>
        {n.pinned && <Pin className="mt-0.5 size-3.5 shrink-0 text-primary" aria-label="Pinned" />}
        {(n.can.edit || n.can.delete) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-xs" className="relative z-10 -mt-1 -mr-1 shrink-0" aria-label={`Actions for ${n.title || 'Untitled note'}`} data-testid="note-card-menu"><MoreHorizontal /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {n.can.edit && <DropdownMenuItem onSelect={() => void run(() => api.update(n.id, { pinned: !n.pinned }), n.pinned ? 'Unpinned' : 'Pinned to the top')} data-testid="note-pin">{n.pinned ? <PinOff /> : <Pin />}{n.pinned ? 'Unpin' : 'Pin to top'}</DropdownMenuItem>}
              {n.can.edit && notebooks.length > 0 && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger data-testid="note-move"><Folder />Move to notebook</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuRadioGroup value={n.notebook?.id ?? NONE} onValueChange={(v) => void run(() => api.update(n.id, { notebook: v === NONE ? null : v }), 'Moved')}>
                      {notebooks.map((b) => <DropdownMenuRadioItem key={b.id} value={b.id}>{b.icon && <span aria-hidden>{b.icon}</span>}{b.title}</DropdownMenuRadioItem>)}
                      <DropdownMenuSeparator />
                      <DropdownMenuRadioItem value={NONE}>No notebook</DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}
              {n.can.share && (n.visibility === 'personal'
                ? <DropdownMenuItem onSelect={() => void run(() => api.update(n.id, { visibility: 'shared' }), 'Shared with the project')} data-testid="note-share"><Users />Share with the project</DropdownMenuItem>
                : <DropdownMenuItem onSelect={() => void run(() => api.update(n.id, { visibility: 'personal' }), 'Only you can read it now')} data-testid="note-make-personal"><Lock />Make personal</DropdownMenuItem>)}
              {canCopy && <DropdownMenuItem onSelect={onCopy} data-testid="note-copy"><CopyPlus />Copy to a page…</DropdownMenuItem>}
              {n.can.delete && <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={() => void remove()} data-testid="note-delete"><Trash2 />Delete</DropdownMenuItem></>}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <Kind icon={kind.icon} what={kind.label} who={kind.readers} />
      {n.excerpt ? <p className="line-clamp-3 text-sm text-muted-foreground [overflow-wrap:anywhere]">{n.excerpt}</p> : <p className="text-sm text-muted-foreground italic">No text yet</p>}
      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs text-muted-foreground">
        {n.author && <span className="flex min-w-0 items-center gap-1.5"><Avatar id={n.author.id} name={n.author.name} className="size-5" /><span className="truncate">{n.author.name}</span></span>}
        <time dateTime={n.createdAt} title={`Written ${fullDate(n.createdAt)}${n.updatedAt !== n.createdAt ? `, edited ${fullDate(n.updatedAt)}` : ''}`}>{ago(n.createdAt)}</time>
        {n.notebook && <span className="flex min-w-0 items-center gap-1">{n.notebook.icon ? <span aria-hidden>{n.notebook.icon}</span> : <Folder className="size-3" aria-hidden />}<span className="truncate">{n.notebook.title}</span></span>}
        {n.comments.comments > 0 && <span className="ml-auto flex items-center gap-1 tabular-nums" aria-label={`${n.comments.comments} comments`} data-testid="note-card-comments"><MessageSquare className="size-3.5" aria-hidden />{n.comments.comments}</span>}
      </div>
    </article>
  )
}

function NotebookMenu({ notebook, onRename, onDeleted }: { notebook: Notebook; onRename: () => void; onDeleted: () => void }) {
  const p = useProject()
  const remove = async () => {
    if (!(await confirmDialog({ title: `Delete the notebook “${notebook.title}”?`, description: notebook.notes ? `Its ${notebook.notes === 1 ? 'note stays' : `${notebook.notes} notes stay`}, without a notebook.` : 'It has no notes.', confirmLabel: 'Delete notebook', destructive: true }))) return
    try { await notesApi(p.pid, p.ds).deleteNotebook(notebook.id); toast.success('Notebook deleted'); onDeleted() } catch (e) { toastError(e) }
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" className="shrink-0 gap-1.5 text-muted-foreground" aria-label={`Notebook ${notebook.title}`} data-testid="notebook-menu"><MoreHorizontal /><span className="max-sm:sr-only">Notebook options</span></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-52 whitespace-nowrap">
        <DropdownMenuLabel className="max-w-56 truncate">{notebook.title}</DropdownMenuLabel>
        {notebook.can.edit && <DropdownMenuItem onSelect={onRename}><Pencil />Edit notebook</DropdownMenuItem>}
        {notebook.can.delete && <DropdownMenuItem variant="destructive" onSelect={() => void remove()}><Trash2 />Delete notebook</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function NotebookDialog({ edit, onClose, onSaved }: { edit?: Notebook; onClose: () => void; onSaved: (b: Notebook) => void }) {
  const p = useProject()
  const [title, setTitle] = useState(edit?.title ?? '')
  const [icon, setIcon] = useState<string | null>(edit?.icon ?? null)
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    if (!title.trim()) return
    setBusy(true)
    try {
      const api = notesApi(p.pid, p.ds)
      onSaved(edit ? await api.updateNotebook(edit.id, { title: title.trim(), ...(icon !== edit.icon ? { icon } : {}) }) : await api.createNotebook(title.trim(), { icon }))
      toast.success(edit ? 'Notebook saved' : 'Notebook created')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md" data-testid="notebook-dialog">
        <form onSubmit={(e) => { e.preventDefault(); void save() }} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{edit ? 'Edit notebook' : 'Create notebook'}</DialogTitle>
            <DialogDescription>{edit ? 'Every note in it keeps its place.' : 'Group notes by team, client or topic. Every note belongs to one notebook or to none.'}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="notebook-title">Name</Label>
            <div className="flex gap-2">
              <Picker open={picking} onOpenChange={setPicking} title="Notebook icon" className="w-80" trigger={
                <Button type="button" variant="outline" size="icon" className="shrink-0 text-lg" aria-label={icon ? `Change icon ${icon}` : 'Add an icon'} data-testid="notebook-icon">{icon ?? <SmilePlus className="text-muted-foreground" />}</Button>
              }>
                <EmojiPicker value={icon ?? undefined} onPick={(e) => { setIcon(e); setPicking(false) }} onRemove={icon ? () => { setIcon(null); setPicking(false) } : undefined} />
              </Picker>
              <Input id="notebook-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="For example: Clients" autoFocus data-testid="notebook-title" />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !title.trim()} data-testid="notebook-save">{busy && <Loader2 className="animate-spin" />}{edit ? 'Save' : 'Create notebook'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** A note that does not exist for the caller (deleted, or someone else's personal note). */
export function NoteNotFound() {
  const p = useProject()
  return <EmptyState className="h-full" icon={NotebookPen} title="Note not found" action={<Button variant="outline" asChild><Link to={p.to('notes')}>Back to Notes</Link></Button>}>It may have been deleted, or it is someone else's personal note.</EmptyState>
}
