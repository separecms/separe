// TES-586: a note (the notes part). The page editor on the left, as on a handbook page: the cover, the emoji icon, the
// title, the note's own properties ("Add property") and the body (rich text with images, mentions of people and
// documents, the slash menu and writing mode), saved as you type through the notes API. On the right: the
// notebook, Pinned to top, who can read it (Personal or Shared), the linked documents, Subscribers, Versions (the
// history with Click to compare: the Portable Text diff) and Reminders. Below the body: the discussion (the comment
// engine, numbered threads, reactions and files), with or without the comments part. ?history opens the versions
// full width (the editor's HistoryView).
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { TimeAgo } from '@/components/app/TimeAgo'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BellRing, Check, Clock, CopyPlus, Folder, History, Loader2, Lock, MoreHorizontal, Pin, Plus, Trash2, UserPlus, Users, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { qk, useProjectMembers } from '@/lib/queries'
import { ApiError } from '@/lib/api'
import { ago, fullDate } from '@/lib/time'
import { toastError } from '@/lib/toast'
import { undoable } from '@/lib/undo'
import { invalidateNotes, noteKeys, notesApi, NOTE_PAGE_FIELDS, NOTE_TYPEDEF, type NoteDetail, type NotePatch, type PersonRef } from '@/lib/notes'
import { inboxKeys } from '@/lib/inbox' // TES-879: a note's notices are Inbox updates
import type { Doc, TypeDef } from '@/lib/types'
import { FormCtx, issueIndex, type FormContextValue } from '@/fields/context'
import { CompactReferences } from '@/fields/ReferenceInput'
import { Avatar } from '@/fields/UserInput'
import { FollowersSection } from '@/components/app/FollowersSection' // TES-824
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ErrorState } from '@/components/app/common'
import { PageCrumbs, ScreenTitle } from '@/components/app/layout'
import { cn } from '@/lib/utils'
import { confirmDialog } from '@/components/app/confirm'
import { DiscussionSection } from '@/components/comments/Discussion'
import { DocumentPage } from '@/screens/editor/DocumentPage'
import { HISTORY_PARAM, HISTORY_REVISIONS, HistoryView, type RestorePart } from '@/screens/editor/HistoryView'
import { useAutosave } from '@/screens/editor/useAutosave'
import { CopyToPageDialog, useCopyTargets } from './CopyToPageDialog'
import { NoteNotFound } from './NotesPage'

const NONE = '__none'

export function NotePage() {
  const { noteId = '' } = useParams()
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const location = useLocation()
  const [sp, setSp] = useSearchParams()
  const api = useMemo(() => notesApi(p.pid, p.ds), [p.pid, p.ds])
  const key = noteKeys.note(p.pid, p.ds, noteId)
  const q = useQuery({ queryKey: key, queryFn: () => api.get(noteId), retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2, refetchInterval: 30_000, refetchOnWindowFocus: true })
  const typeQ = useQuery({ queryKey: noteKeys.type(p.pid, p.ds), queryFn: () => api.type(), staleTime: 300_000, retry: false })
  const typeDef: TypeDef = typeQ.data ?? NOTE_TYPEDEF
  const note = q.data
  const [doc, setDoc] = useState<Record<string, any> | null>(null)
  const knownRev = useRef<string | null>(null)
  const refresh = useCallback(() => invalidateNotes(qc, p.pid, p.ds), [qc, p.pid, p.ds])

  const autosave = useAutosave({
    papi: p.papi, ds: p.ds, id: noteId,
    save: async ({ set, unset, ifRevisionID }) => {
      const patch: Record<string, unknown> = { ...(ifRevisionID ? { ifRevisionID } : {}) }
      // The page's fields under their API names (extraProperties is "properties"); a cleared title is empty, the rest null.
      for (const [field, name] of Object.entries(NOTE_PAGE_FIELDS)) {
        if (set && field in set) patch[name] = set[field]
        if (unset?.includes(field)) patch[name] = field === 'title' ? '' : null
      }
      const n = await api.update(noteId, patch as NotePatch)
      knownRev.current = n.rev
      qc.setQueryData(key, n)
      return { rev: n.rev }
    },
    onSaved: () => { void qc.invalidateQueries({ queryKey: ['notes', p.pid, p.ds, 'list'] }); void qc.invalidateQueries({ queryKey: qk.history(p.pid, p.ds, noteId) }) },
    onConflict: async () => { const r = await q.refetch(); if (r.data) load(r.data) },
  })
  const load = (n: NoteDetail) => {
    setDoc({ _id: n.id, _type: typeDef.name, _rev: n.rev, title: n.title, body: n.body, ...(n.icon ? { icon: n.icon } : {}), ...(n.cover ? { cover: n.cover } : {}), ...(n.properties?.length ? { extraProperties: n.properties } : {}) })
    knownRev.current = n.rev
    autosave.reset({ _rev: n.rev }, true)
  }
  // The first copy, and changes made elsewhere while nothing waits to be saved here.
  useEffect(() => {
    if (!note) return
    if (!doc || doc._id !== note.id) { load(note); return }
    if (note.rev !== knownRev.current && !autosave.hasPending()) load(note)
  }, [note]) // eslint-disable-line react-hooks/exhaustive-deps
  // Opening a note marks its notices read (the Inbox's Updates).
  useEffect(() => {
    if (!note?.id) return
    void api.markRead(note.id).then((r) => { if (r.read) void qc.invalidateQueries({ queryKey: inboxKeys.all(p.pid) }) }, () => undefined)
  }, [note?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const onField = (name: string, v: unknown) => {
    setDoc((d) => { const n = { ...d }; if (v === undefined) delete n[name]; else n[name] = v; return n })
    autosave.queue(name, v)
  }
  const canEdit = !!note?.can.edit
  const formCtx = useMemo<FormContextValue | null>(() => doc && ({
    pid: p.pid, ds: p.ds, papi: p.papi, schema: p.schema, typeDef, locale: p.defaultLocale, locales: p.locales, defaultLocale: p.defaultLocale,
    issueMap: issueIndex({ errors: [], warnings: [] }), focus: null, readOnly: !canEdit, doc, to: p.to, setField: onField,
  }), [p.pid, p.ds, p.schema, typeDef, doc, canEdit]) // eslint-disable-line react-hooks/exhaustive-deps

  // A new note focuses its title.
  const fresh = (location.state as { fresh?: boolean } | null)?.fresh
  const focusedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!fresh || !doc || focusedFor.current === noteId) return
    focusedFor.current = noteId // once per note: never again while the person types
    const t = setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) document.querySelector<HTMLElement>('[data-testid="document-page"] [data-testid="page-title"]')?.focus() }, 50)
    return () => clearTimeout(t)
  }, [fresh, !!doc, noteId]) // eslint-disable-line react-hooks/exhaustive-deps

  const update = async (patch: Parameters<typeof api.update>[1], done?: string) => {
    try {
      await autosave.flush()
      const n = await api.update(noteId, patch)
      knownRev.current = n.rev
      autosave.reset({ _rev: n.rev }, true)
      qc.setQueryData(key, n)
      void refresh()
      if (done) toast.success(done)
    } catch (e) { toastError(e) }
  }
  const replace = (n: NoteDetail) => { qc.setQueryData(key, n); load(n); void refresh() }
  const remove = async () => {
    if (!note) return
    if (!(await confirmDialog({ title: `Delete “${note.title || 'Untitled note'}”?`, description: note.reminder.pending ? `Its ${note.reminder.pending === 1 ? 'reminder is' : `${note.reminder.pending} reminders are`} cancelled. You can undo this right after.` : 'You can undo this right after.', confirmLabel: 'Delete note', destructive: true }))) return
    try {
      await autosave.cancel()
      await api.remove(note.id)
      await refresh()
      navigate(p.to('notes'))
      undoable('Note deleted', { description: note.title || undefined, undone: 'Note restored', undo: async () => { await api.restore(note.id); void refresh(); navigate(p.to('notes', note.id)) } }) // TES-787
    } catch (e) { toastError(e) }
  }

  const canCopy = useCopyTargets().length > 0 && !!note?.can.share // the author's alone, like sharing
  const [copying, setCopying] = useState(false)
  const historyOpen = sp.has(HISTORY_PARAM)
  const openHistory = (rev?: string) => setSp((cur) => { const n = new URLSearchParams(cur); n.set(HISTORY_PARAM, rev ?? HISTORY_REVISIONS); return n })

  if (q.error) return (q.error instanceof ApiError && q.error.status === 404) ? <NoteNotFound /> : <div className="p-6"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>
  // The editor is built once from the type's body members: wait for the resolved type (the fallback only if it fails),
  // so the slash menu and the blocks are the note's own from the start.
  if (!note || !doc || !formCtx || typeQ.isPending) return (
    <div className="grid w-full gap-8 px-4 py-6 sm:px-6 sm:py-8 lg:grid-cols-[minmax(0,1fr)_18rem] xl:grid-cols-[minmax(0,1fr)_20rem]" aria-busy="true" aria-label="Loading the note">
      <div className="space-y-4"><Skeleton className="h-10 w-2/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" /><Skeleton className="h-4 w-4/6" /></div>
      <div className="space-y-3"><Skeleton className="h-9" /><Skeleton className="h-9" /><Skeleton className="h-24" /></div>
    </div>
  )

  const saving = autosave.state === 'saving' || autosave.state === 'dirty'
  return (
    <FormCtx.Provider value={formCtx}>
      <div className="flex h-full min-h-0 flex-col" data-testid="note-page" data-note={note.id}>
        {copying && <CopyToPageDialog note={note} onClose={() => setCopying(false)} />}
        {/* 2026-12-21: one way back, the Studio's breadcrumb (the arrow before it led to the same place); the title is the page's <h1> */}
        <ScreenTitle>{doc.title || 'Untitled note'}</ScreenTitle>
        <header className="flex min-h-12 items-center gap-2 border-b px-4 py-2 sm:px-6">
          <PageCrumbs className="flex-1" crumbs={[
            { label: 'Notes', to: p.to('notes') },
            ...(note.notebook ? [{ label: note.notebook.title, to: `${p.to('notes')}?notebook=${encodeURIComponent(note.notebook.id)}` }] : []),
            { label: `${doc.icon ? `${doc.icon} ` : ''}${doc.title || 'Untitled note'}` },
          ]} />
          <span className="hidden text-xs text-muted-foreground sm:inline" aria-live="polite" data-testid="note-save-state">
            {autosave.state === 'error' ? 'Not saved' : autosave.state === 'offline' ? 'Offline · kept' : saving ? 'Saving…' : autosave.savedAt ? 'Saved' : `Edited ${ago(note.updatedAt)}`}
          </span>
          {note.visibility === 'personal' ? <span className="flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground" title="Only you can read this note"><Lock className="size-3" />Personal</span>
            : <span className="flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground" title="Everyone in the project who uses notes can read it"><Users className="size-3" />Shared</span>}
          {(note.can.delete || true) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Note actions" data-testid="note-menu"><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => openHistory()}><History />Versions</DropdownMenuItem>
                {canCopy && <DropdownMenuItem onSelect={() => void autosave.flush().then(() => setCopying(true), toastError)} data-testid="note-page-copy"><CopyPlus />Copy to a page…</DropdownMenuItem>}
                {note.can.delete && <DropdownMenuItem variant="destructive" onSelect={() => void remove()} data-testid="note-page-delete"><Trash2 />Delete note</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </header>
        {historyOpen ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <HistoryView id={note.id} typeDef={typeDef} title={doc.title || 'Untitled note'} currentRev={note.rev} current={doc as Doc} canWrite={canEdit}
              onRestore={(rev) => void api.restoreRevision(note.id, { revision: rev }).then((n) => { replace(n); toast.success('Earlier version restored'); setSp((cur) => { const x = new URLSearchParams(cur); x.delete(HISTORY_PARAM); return x }) }, toastError)}
              onRestorePart={async (rev: string, part: RestorePart) => { const n = await api.restoreRevision(note.id, 'fields' in part ? { revision: rev, fields: part.fields.map((f) => NOTE_PAGE_FIELDS[f] ?? f) } : { revision: rev, block: part.block }); replace(n); toast.success('Restored') }} />
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            {/* With a cover the page starts with it (full width on phones, below a margin beside the side column on wide screens). */}
            {/* 2026-12-21: the full width of the page like every tool page: the page centres its own text, the details sit at the right edge. */}
            <div className={cn('grid w-full gap-x-8 gap-y-6 px-0 lg:grid-cols-[minmax(0,1fr)_18rem] lg:grid-rows-[auto_1fr] lg:px-6 xl:grid-cols-[minmax(0,1fr)_20rem]', doc.cover?.asset?._ref ? 'pt-0 lg:pt-6' : 'pt-4 sm:pt-8')}>
              {/* Phones: the page, the details, then the discussion; wide screens: the details in a column on the right. */}
              <div className="min-w-0 lg:col-start-1 lg:row-start-1">
                <DocumentPage typeDef={typeDef} doc={doc} onField={onField} canWrite={canEdit} noNewProperties />
              </div>
              <div className="lg:col-start-2 lg:row-span-2 lg:row-start-1"><NoteAside note={note} typeDef={typeDef} onUpdate={update} onReplace={replace} onHistory={openHistory} /></div>
              <div className="min-w-0 lg:col-start-1 lg:row-start-2">
                <DiscussionSection documentId={note.id} onOpenPanel={() => undefined} numbered className="max-w-none" />
              </div>
            </div>
          </div>
        )}
      </div>
    </FormCtx.Provider>
  )
}

function Section({ title, children, action, testId }: { title: string; children: React.ReactNode; action?: React.ReactNode; testId?: string }) {
  return (
    <section className="space-y-2 border-b pb-4 last:border-b-0" data-testid={testId}>
      <div className="flex items-center justify-between gap-2"><h2 className="text-xs font-medium text-muted-foreground">{title}</h2>{action}</div>
      {children}
    </section>
  )
}

function NoteAside({ note, typeDef, onUpdate, onReplace, onHistory }: {
  note: NoteDetail; typeDef: TypeDef
  onUpdate: (patch: Parameters<ReturnType<typeof notesApi>['update']>[1], done?: string) => Promise<void>
  onReplace: (n: NoteDetail) => void
  onHistory: (rev?: string) => void
}) {
  const p = useProject()
  const notebooks = useQuery({ queryKey: [...noteKeys.all(p.pid, p.ds), 'notebooks'], queryFn: () => notesApi(p.pid, p.ds).notebooks(), staleTime: 30_000 })
  // The document types a note links to: the targets of the body's mentions (the server resolves them per schema).
  const linkField = useMemo(() => {
    const body = typeDef.fields.find((f) => f.name === 'body')
    const members = (body?.of ?? []).flatMap((m: { type: string; of?: { type: string }[] }) => [m, ...(m.of ?? [])]) // mentions are inline: members of the block member
    const mention = members.find((m: { type: string }) => m.type === 'mention') as { to?: { type: string }[] } | undefined
    return { name: 'links', title: 'Linked documents', type: 'array', of: [{ type: 'reference', to: mention?.to ?? [], weak: true }] }
  }, [typeDef])
  return (
    <aside className="space-y-4 px-4 pb-4 lg:sticky lg:top-0 lg:self-start lg:px-0 lg:pt-2 lg:pb-10" aria-label="Note details" data-testid="note-aside">
      <Section title="Notebook">
        <Select value={note.notebook?.id ?? NONE} disabled={!note.can.edit} onValueChange={(v) => void onUpdate({ notebook: v === NONE ? null : v }, 'Moved')}>
          <SelectTrigger className="w-full *:data-[slot=select-value]:flex-1" aria-label="Notebook" data-testid="note-notebook">{!note.notebook?.icon && <Folder className="text-muted-foreground" />}<SelectValue /></SelectTrigger>
          <SelectContent>
            {(notebooks.data ?? []).map((b) => <SelectItem key={b.id} value={b.id}>{b.icon && <span aria-hidden>{b.icon}</span>}{b.title}</SelectItem>)}
            <SelectItem value={NONE}>No notebook</SelectItem>
          </SelectContent>
        </Select>
      </Section>
      <Section title="Options">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="note-pinned" className="flex items-center gap-2 font-normal"><Pin className="size-4 text-muted-foreground" />Pinned to top</Label>
          <Switch id="note-pinned" checked={note.pinned} disabled={!note.can.edit} onCheckedChange={(v) => void onUpdate({ pinned: v }, v ? 'Pinned to the top' : 'Unpinned')} data-testid="note-pinned" />
        </div>
        <div className="space-y-1.5 pt-1">
          <span className="text-sm" id="note-visibility-label">Who can read it</span>
          <ToggleGroup type="single" variant="outline" size="sm" className="w-full" value={note.visibility} disabled={!note.can.share} aria-labelledby="note-visibility-label"
            onValueChange={(v) => { if (v && v !== note.visibility) void confirmShare(v as 'personal' | 'shared', note, onUpdate) }} data-testid="note-visibility">
            <ToggleGroupItem value="personal" className="flex-1" data-testid="note-visibility-personal"><Lock />Personal</ToggleGroupItem>
            <ToggleGroupItem value="shared" className="flex-1" data-testid="note-visibility-shared"><Users />Shared</ToggleGroupItem>
          </ToggleGroup>
          <p className="text-xs text-muted-foreground">{note.visibility === 'personal' ? 'Only you. Not even project admins can read it.' : 'Everyone in the project who uses notes.'}{!note.can.share && note.author ? ` Only ${note.author.name} can change this.` : ''}</p>
        </div>
      </Section>
      <Section title="Linked documents" testId="note-links">
        <CompactReferences field={linkField} multiple value={note.links.filter((l) => l.readable).map((l) => ({ _key: l.id, _type: 'reference', _ref: l.id, _weak: true }))} id="note-links"
          path="links" readOnly={!note.can.edit} onChange={(v) => void onUpdate({ links: (Array.isArray(v) ? v : []).map((r: { _ref: string }) => r._ref) })} />
        {note.links.some((l) => !l.readable) && <p className="text-xs text-muted-foreground">{note.links.filter((l) => !l.readable).length} linked document you cannot open.</p>}
      </Section>
      <Subscribers note={note} onReplace={onReplace} />
      <Versions note={note} onHistory={onHistory} />
      <Reminders note={note} onReplace={onReplace} />
    </aside>
  )
}

async function confirmShare(to: 'personal' | 'shared', note: NoteDetail, onUpdate: (patch: { visibility: 'personal' | 'shared' }, done?: string) => Promise<void>) {
  const ok = to === 'shared'
    ? await confirmDialog({ title: 'Share this note with the project?', description: 'Everyone in the project who uses notes can read it, comment on it and edit it. You can make it personal again.', confirmLabel: 'Share note' })
    : await confirmDialog({ title: 'Make this note personal?', description: `Only you can read it then. ${note.subscribers > 1 ? 'The other subscribers stop following it. ' : ''}Comments stay with the note.`, confirmLabel: 'Make personal' })
  if (ok) await onUpdate({ visibility: to }, to === 'shared' ? 'Shared with the project' : 'Only you can read it now')
}

/** TES-824: the note's followers on the shared FollowersSection, with Add people for a shared note. */
function Subscribers({ note, onReplace }: { note: NoteDetail; onReplace: (n: NoteDetail) => void }) {
  const p = useProject()
  const api = notesApi(p.pid, p.ds)
  const [open, setOpen] = useState(false)
  const people = useQuery({ queryKey: [...noteKeys.note(p.pid, p.ds, note.id), 'people'], queryFn: () => api.people(note.id), enabled: open, staleTime: 30_000 })
  const run = async (fn: () => Promise<NoteDetail>, done?: string) => { try { onReplace(await fn()); if (done) toast.success(done) } catch (e) { toastError(e) } }
  const ids = new Set(note.subscriberList.map((s) => s.id))
  return (
    <div className="border-b pb-4 last:border-b-0">
      <FollowersSection people={note.subscriberList} following={!!note.subscribed} canFollow={note.can.subscribe}
        onFollow={(f) => void run(() => api.follow(note.id, f), f ? 'You follow this note' : 'You no longer follow this note')}
        onRemove={note.can.edit ? (s) => void run(() => api.follow(note.id, false, [s.id])) : undefined}
        empty="Nobody follows this note." hint="Followers hear about changes, comments and reminders."
        testIds={{ section: 'note-subscribers', follow: 'note-subscribe', unfollow: 'note-unsubscribe', person: 'note-subscriber' }}
        add={note.can.edit && note.visibility === 'shared' && (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild><Button variant="outline" size="sm" className="w-full" data-testid="note-add-subscriber"><UserPlus />Add people</Button></PopoverTrigger>
            <PopoverContent className="w-72 p-0" align="end">
              <Command>
                <CommandInput placeholder="Find a person…" />
                <CommandList>
                  {people.isLoading ? <div className="flex justify-center p-4"><Loader2 className="size-4 animate-spin text-muted-foreground" /></div>
                    : people.error ? <ErrorState size="compact" framed={false} className="p-3" title="Could not load the people" error={people.error} onRetry={() => people.refetch()} /> : <CommandEmpty>Nobody else can read this note.</CommandEmpty>}
                  <CommandGroup>
                    {(people.data ?? []).filter((x: PersonRef) => !ids.has(x.id)).map((x: PersonRef) => (
                      <CommandItem key={x.id} value={`${x.name} ${x.id}`} onSelect={() => { setOpen(false); void run(() => api.follow(note.id, true, [x.id]), `${x.name} follows this note`) }} className="gap-2">
                        <Avatar id={x.id} name={x.name} /><span className="truncate">{x.name}</span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
        )} />
    </div>
  )
}

function Versions({ note, onHistory }: { note: NoteDetail; onHistory: (rev?: string) => void }) {
  const p = useProject()
  const groups = useQuery({ queryKey: qk.history(p.pid, p.ds, note.id), queryFn: () => p.papi.historyGroups(p.ds, note.id), staleTime: 15_000 })
  const members = useProjectMembers(p.pid)
  const who = (id: string) => { const m = members.data?.find((x) => x.id === id); return m ? (m.name || m.email) : id.startsWith('usr_') ? 'Former member' : 'An agent' }
  const list = groups.data ?? []
  return (
    <Section title={`Versions${list.length ? ` · ${list.length}` : ''}`} testId="note-versions"
      action={list.length > 1 && <Button variant="ghost" size="xs" onClick={() => onHistory()} data-testid="note-versions-all"><History />All</Button>}>
      {groups.isLoading ? <Skeleton className="h-16" /> : groups.error ? <ErrorState size="compact" title="Could not load the versions" error={groups.error} onRetry={() => groups.refetch()} /> : (
        <ol className="space-y-1">
          {list.slice(0, 4).map((g, i) => (
            <li key={g.rev}>
              <button type="button" disabled={i === 0} onClick={() => onHistory(g.rev)} data-testid="note-version"
                className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-default disabled:hover:bg-transparent">
                <Clock className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{i === 0 ? 'Current version' : who(g.author)}{g.count > 1 ? <span className="text-muted-foreground"> · {g.count} saves</span> : null}</span>
                  <time dateTime={g.to} title={fullDate(g.to)} className="block text-xs text-muted-foreground">{i === 0 ? `by ${who(g.author)}, ` : ''}{ago(g.to)}{i > 0 && ' · Click to compare'}</time>
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </Section>
  )
}

/** A date and time input's value for an instant (local time), and back. */
const localInput = (iso: string) => { const d = new Date(iso); const pad = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}` }

function Reminders({ note, onReplace }: { note: NoteDetail; onReplace: (n: NoteDetail) => void }) {
  const p = useProject()
  const api = notesApi(p.pid, p.ds)
  const [adding, setAdding] = useState(false)
  const [at, setAt] = useState(() => localInput(new Date(Date.now() + 864e5).toISOString().replace(/T.*/, 'T09:00:00')))
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = note.reminders.filter((r) => !r.sentAt)
  const sent = note.reminders.filter((r) => r.sentAt).slice(0, 3)
  const add = async () => {
    const when = new Date(at)
    if (Number.isNaN(when.getTime())) return
    setBusy(true)
    try { onReplace(await api.addReminder(note.id, when.toISOString(), text.trim() || undefined)); setAdding(false); setText(''); toast.success('Reminder set', { description: fullDate(when.toISOString()) }) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Section title="Reminders" testId="note-reminders"
      action={note.can.edit && !adding && <Button variant="ghost" size="xs" onClick={() => setAdding(true)} data-testid="note-add-reminder"><Plus />Add</Button>}>
      {adding && (
        <form className="space-y-2 rounded-md border p-2" onSubmit={(e) => { e.preventDefault(); void add() }} data-testid="note-reminder-form">
          <Label htmlFor="note-reminder-at" className="text-xs">When</Label>
          <DateTimeInput kind="datetime" id="note-reminder-at" timeLabel="Time of the reminder" dateClassName="w-auto flex-1" timeClassName="w-24" value={at} onChange={setAt} required />
          <Label htmlFor="note-reminder-text" className="text-xs">What to do (optional)</Label>
          <Input id="note-reminder-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={200} placeholder="Check the figures" />
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" size="sm" onClick={() => setAdding(false)}>Cancel</Button>
            <Button type="submit" size="sm" disabled={busy} data-testid="note-reminder-save">{busy ? <Loader2 className="animate-spin" /> : <Check />}Set reminder</Button>
          </div>
        </form>
      )}
      <ul className="space-y-1.5">
        {pending.map((r) => (
          <li key={r.id} className="group flex items-start gap-2 text-sm" data-testid="note-reminder">
            <BellRing className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
            <span className="min-w-0 flex-1"><time dateTime={r.at} className="block">{fullDate(r.at)}</time>{r.text && <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{r.text}</span>}</span>
            {note.can.edit && <Button variant="ghost" size="icon-xs" className="opacity-60 group-hover:opacity-100 focus-visible:opacity-100" aria-label={`Remove the reminder of ${fullDate(r.at)}`} onClick={() => void api.removeReminder(note.id, r.id).then(onReplace, toastError)}><X /></Button>}
          </li>
        ))}
        {sent.map((r) => (
          <li key={r.id} className="flex items-start gap-2 text-sm text-muted-foreground" data-testid="note-reminder-sent">
            <Check className="mt-0.5 size-3.5 shrink-0" aria-hidden /><span className="min-w-0 flex-1">Sent <TimeAgo date={r.sentAt!} />{r.text ? ` · ${r.text}` : ''}</span>
          </li>
        ))}
        {!pending.length && !sent.length && !adding && <li className="text-sm text-muted-foreground">No reminders. A reminder notifies the subscribers once, at the time you pick.</li>}
      </ul>
    </Section>
  )
}
