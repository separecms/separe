// TES-891: "Copy to a page": the author's note as a new draft of a page type (POST …/notes/<dataset>/<id>/copy). The
// dialog asks the server first (a dry run) and says plainly who will be able to read the copy and what of the note the
// page type does not take. In a page tree the author picks the parent page, with the picker of "Move to…". A personal
// note is copied only after its author ticks that others will read it.
import { useId, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronsUpDown, FileText, Home, Loader2, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { isDocumentMode } from '@/fields/properties/model'
import { invalidateNotes, noteKeys, notesApi, type CopyPlan, type Note } from '@/lib/notes'
import { isPageType } from '@/lib/pages'
import { indexPages, invalidatePageTree, treeApi, treeSite, usePageNodes } from '@/components/tree/api'
import { MoveToDialog } from '@/components/tree/MoveToDialog'
import { toastError } from '@/lib/toast'
import type { TypeDef } from '@/lib/types'
import { ErrorState } from '@/components/app/common'
import { useCreatableTypes } from '@/components/templates/NewDocument'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

/** The page types this person may copy a note into: those with rich text, the Notion-style ones (they take the most of a note) first. */
export function useCopyTargets(): TypeDef[] {
  const p = useProject()
  const types = useCreatableTypes(p.schema.types.filter((t) => isPageType(t) && p.canReadType(t.name) && t.fields.some((f) => f.type === 'array' && (f.of ?? []).some((m) => m.type === 'block'))))
  return [...types].sort((a, b) => Number(isDocumentMode(b)) - Number(isDocumentMode(a)))
}

const READERS: Record<CopyPlan['readers'], string> = {
  people: 'Only the people its parent page is shared with, and project admins.',
  project: 'Everyone in the project whose role reads this type, and project admins. It never reaches the website.',
  website: 'Everyone in the project whose role reads this type. Once someone publishes it, the public website too.',
}
const plural = (what: string, n: number) => (n === 1 || ['text', 'audio', 'columns', 'private audio'].includes(what) ? what : what.endsWith('y') ? `${what.slice(0, -1)}ies` : what === 'table of contents' ? 'tables of contents' : `${what}s`)
const leftOutText = (x: CopyPlan['leftOut'][number]) => (x.how === 'plain_text' ? `${x.count} ${x.count === 1 ? 'paragraph keeps its words but loses' : 'paragraphs keep their words but lose'} some formatting` : `${x.count} ${plural(x.what, x.count)}`)

export function CopyToPageDialog({ note, onClose }: { note: Pick<Note, 'id' | 'title' | 'visibility' | 'rev'>; onClose: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const id = useId()
  const targets = useCopyTargets()
  const [type, setType] = useState(targets[0]?.name ?? '')
  /** The parent page, null for the top level of the tree. */
  const [parent, setParent] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const def = targets.find((t) => t.name === type)
  const site = treeSite(def, p.site) ?? undefined
  const api = notesApi(p.pid, p.ds)
  const place = { type, site, ...(parent ? { parent } : {}) }
  const check = useQuery({ queryKey: [...noteKeys.note(p.pid, p.ds, note.id), 'copy', type, site ?? '', parent ?? '', note.rev], queryFn: () => api.checkCopy(note.id, place), enabled: !!def, staleTime: 0, retry: false })
  const plan = check.data?.page
  const personal = note.visibility === 'personal'
  // The copy of a translatable type is made in the default language, so its parent is a page of that language's tree.
  const lang = def?.i18n === 'document' ? p.defaultLocale : undefined
  const tree = usePageNodes(p, def?.name, { lang, site, ids: parent ? [parent] : [], enabled: !!def?.tree })
  const pages = tree.data?.nodes ?? []
  const idx = useMemo(() => indexPages(pages), [pages])
  const parentTitle = parent ? tree.byId.get(parent)?.title || plan?.parent?.title || 'Untitled' : 'Top level'
  const parentPath = (parent ? tree.byId.get(parent)?.path ?? [] : []).map((a) => tree.byId.get(a)?.title || 'Untitled').join(' › ')
  const copy = async () => {
    if (!plan) return
    setBusy(true)
    try {
      const page = await api.copy(note.id, { ...place, ...(personal ? { personal: agreed } : {}), ...(plan.leftOut.length ? { leaveOut: true } : {}) })
      void invalidateNotes(qc, p.pid, p.ds)
      void qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds] })
      if (def?.tree) void invalidatePageTree(qc, p.pid, p.ds, type)
      toast.success('Copied to a page', { description: 'It is a draft. Your note is unchanged.' })
      onClose()
      navigate(p.to('content', type, page.id))
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent className="sm:max-w-lg" data-testid="note-copy-dialog">
        <DialogHeader className="min-w-0">
          <DialogTitle className="leading-snug [overflow-wrap:anywhere]">Copy “{note.title || 'Untitled note'}” to a page</DialogTitle>
          <DialogDescription>The copy is a new draft with the note's title and text. The note stays as it is, with its comments, reminders, followers and linked documents.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 text-sm">
          <div className="space-y-2">
            <Label htmlFor={`${id}-type`}>Where</Label>
            <Select value={type} onValueChange={(v) => { setType(v); setParent(null); setAgreed(false) }} disabled={busy}>
              <SelectTrigger id={`${id}-type`} className="w-full" data-testid="note-copy-type"><SelectValue /></SelectTrigger>
              <SelectContent>{targets.map((t) => <SelectItem key={t.name} value={t.name}>{t.title ?? t.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {def?.tree && (
            <div className="space-y-2">
              <Label id={`${id}-parent`} htmlFor={`${id}-parent-button`}>Parent page</Label>
              <Button id={`${id}-parent-button`} type="button" variant="outline" className="w-full min-w-0 justify-start font-normal" disabled={busy || tree.isLoading} aria-haspopup="dialog"
                aria-labelledby={`${id}-parent ${id}-parent-value`} aria-describedby={`${id}-parent-hint`} onClick={() => setPicking(true)} data-testid="note-copy-parent">
                {tree.isLoading ? <Loader2 className="animate-spin" /> : parent ? <FileText className="text-muted-foreground" /> : <Home className="text-muted-foreground" />}
                <span id={`${id}-parent-value`} className="min-w-0 truncate">{parentTitle}</span>
                {parentPath && <span className="min-w-0 flex-1 truncate text-left text-xs text-muted-foreground">{parentPath}</span>}
                <ChevronsUpDown className="ml-auto opacity-50" />
              </Button>
              <p id={`${id}-parent-hint`} className="text-xs text-muted-foreground">{parent ? 'The copy goes last among its child pages.' : 'The copy goes last at the top level.'}</p>
              {!!tree.error && <ErrorState size="compact" title="The pages could not be loaded" error={tree.error} onRetry={() => tree.refetch()} />}
            </div>
          )}
          {check.error ? <ErrorState size="compact" title="The copy could not be checked" error={check.error} onRetry={() => check.refetch()} />
            : !plan ? <div className="space-y-2" aria-busy="true" aria-label="Checking the copy"><Skeleton className="h-4 w-40" /><Skeleton className="h-10" /></div> : (
              <>
                <section className="space-y-1" data-testid="note-copy-readers">
                  <h3 className="font-medium">Who can read the copy</h3>
                  <p className="text-muted-foreground">{READERS[plan.readers]}</p>
                </section>
                {plan.leftOut.length > 0 && (
                  <section className="space-y-1" data-testid="note-copy-left-out">
                    <h3 className="font-medium">What does not fit in {plan.typeTitle}</h3>
                    <p className="text-muted-foreground">The copy goes without these. The note keeps them.</p>
                    <ul className="list-disc space-y-0.5 pl-5">{plan.leftOut.map((x) => <li key={`${x.how}:${x.what}`}>{leftOutText(x)}</li>)}</ul>
                    {plan.leftOut.some((x) => x.what.startsWith('private ')) && <p className="text-muted-foreground">Pictures and files of a note are private, so a page the website can show does not take them. Add them again on the page.</p>}
                  </section>
                )}
                {personal && (
                  <div className="flex items-start gap-3 rounded-lg border border-warning/50 bg-warning/10 p-3" data-testid="note-copy-personal">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                    <div className="space-y-2">
                      <p>This is a personal note: only you can read it now. Others will be able to read the copy.</p>
                      <div className="flex items-start gap-2">
                        <Checkbox id={`${id}-agree`} checked={agreed} onCheckedChange={(v) => setAgreed(v === true)} disabled={busy} data-testid="note-copy-agree" />
                        <Label htmlFor={`${id}-agree`} className="leading-snug">Copy it so that others can read it</Label>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => void copy()} disabled={busy || !plan || (personal && !agreed)} data-testid="note-copy-submit">{busy && <Loader2 className="animate-spin" />}{plan?.leftOut.length ? 'Copy without these' : 'Copy to a page'}</Button>
        </DialogFooter>
        {def?.tree && (
          <MoveToDialog page={picking ? { id: '', title: note.title || 'Untitled note', parent, order: null, depth: 0, path: [], children: 0 } : null} nodes={pages} idx={idx} maxDepth={tree.data?.type.maxDepth ?? null}
            remote={tree.partial ? { tapi: treeApi(p.papi, p.ds, type), lang, site, known: tree.byId } : undefined}
            words={{ title: 'Parent page of the copy', description: 'Pick the page the copy goes under, or the top level.', heading: 'Put it under', placeholder: 'Find a page…' }}
            onOpenChange={(o) => { if (!o) setPicking(false) }} onMove={(to) => { setPicking(false); setParent(to); setAgreed(false) }} />
        )}
      </DialogContent>
    </Dialog>
  )
}
