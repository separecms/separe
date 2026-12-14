// TES-827: Add documents to a release from its page. The Studio's document picker (search across the types the person
// may write, several at once, each with its type and status; the release's own documents are marked and cannot be
// picked again), then one request of version.create actions: the path of MCP add_to_release, one transaction, all or
// nothing. Each version starts from the document's draft (or its published document when there is no draft).
// TES-841: a failed add (the release was scheduled, archived or deleted meanwhile, a document went away) refreshes the
// page behind the dialog at once and keeps the dialog open with the server's message; Add stays off once the release is
// no longer active.
import { useEffect, useMemo, useState } from 'react'
import { Loader2, Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { documentTypes } from '@/lib/schema'
import { isFormType } from '@/lib/forms'
import { STATE_STYLE, releasesApi, type Release } from '@/lib/releases'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DocumentPicker, type PickedDocument } from '@/components/app/DocumentPicker'
import { ActionError } from '@/components/app/common'

const plural = (n: number) => `${n} document${n === 1 ? '' : 's'}`

export function AddDocumentsDialog({ release, inRelease, open, onOpenChange, onChanged }: {
  release: Pick<Release, 'id' | 'title' | 'state'>
  /** Ids of the documents already in the release. */
  inRelease: string[]
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The release may have changed (documents added, or a failed add that found it changed): refresh the page. */
  onChanged: () => void
}) {
  const p = useProject()
  const [picked, setPicked] = useState<PickedDocument[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  useEffect(() => { if (open) { setPicked([]); setError(null) } }, [open])
  // The types whose documents the person may put in a release: writable, not locked, not form submissions.
  const types = useMemo(() => documentTypes(p.schema).filter((t) => p.canWriteType(t.name) && !p.typeLocked(t.name) && !isFormType(t)).map((t) => t.name), [p])
  const marked = useMemo(() => new Map(inRelease.map((id) => [id, 'In this release'])), [inRelease])
  const selected = useMemo(() => new Set(picked.map((d) => d.id)), [picked])
  const editable = release.state === 'active'
  const toggle = (d: PickedDocument) => { setError(null); setPicked((cur) => (cur.some((x) => x.id === d.id) ? cur.filter((x) => x.id !== d.id) : [...cur, d])) }

  const submit = async () => {
    if (!picked.length || !editable) return
    setBusy(true)
    setError(null)
    try {
      await releasesApi(p.pid, p.ds).addDocuments(release.id, picked.map((d) => d.id))
      toast.success(`Added ${plural(picked.length)} to “${release.title}”`)
      onChanged()
      onOpenChange(false)
    } catch (e) { setError(e); onChanged() } finally { setBusy(false) }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o) }}>
      <DialogContent className="flex max-h-[min(42rem,calc(100dvh-2rem))] flex-col gap-4 sm:max-w-xl" data-testid="add-documents-dialog">
        <DialogHeader>
          <DialogTitle>Add documents</DialogTitle>
          <DialogDescription>Each document's draft becomes its version in “{release.title}”. The draft itself is not changed.</DialogDescription>
        </DialogHeader>
        {types.length
          ? <DocumentPicker inline status types={types} multiple={{ selected, onToggle: toggle }} marked={marked} label="Documents to add" placeholder="Search documents…" />
          : <p className="rounded-md border p-3 text-sm text-muted-foreground" role="status">You cannot edit documents of any type in this project, so you cannot add them to a release.</p>}
        {picked.length > 0 && (
          <div className="min-h-0 space-y-1.5" data-testid="add-documents-selected">
            <p className="text-xs text-muted-foreground" aria-live="polite">{plural(picked.length)} selected</p>
            <ul className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto" aria-label="Selected documents">
              {picked.map((d) => (
                <li key={d.id}>
                  <Badge variant="secondary" className="max-w-56 gap-1 pr-0.5 font-normal">
                    <span className="truncate">{d.title}</span>
                    <button type="button" onClick={() => toggle(d)} aria-label={`Remove ${d.title}`} disabled={busy}
                      className="rounded-sm p-0.5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"><X className="size-3" /></button>
                  </Badge>
                </li>
              ))}
            </ul>
          </div>
        )}
        {error != null && <ActionError title="Nothing was added" error={error} data-testid="add-documents-error" />}
        {!editable && (
          <p className="text-sm text-muted-foreground" role="status" data-testid="add-documents-locked">
            This release is {STATE_STYLE[release.state].label.toLowerCase()} now, so documents can't be added.{release.state === 'scheduled' && ' Unschedule it to add documents.'}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button type="button" onClick={submit} disabled={!picked.length || busy || !editable} data-testid="add-documents-submit">
            {busy ? <Loader2 className="animate-spin" /> : <Plus />}{picked.length ? `Add ${plural(picked.length)}` : 'Add documents'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
