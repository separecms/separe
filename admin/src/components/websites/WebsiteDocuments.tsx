// TES-960: which websites the documents that are on none of them get. Shown before the second website is added
// (AddWebsite.tsx), and on Settings › Websites when documents are on no website: a type that lets its documents choose
// later than the websites were made, or a restored copy of older content.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { FileQuestion, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { plural } from '@/lib/format'
import { qk } from '@/lib/queries'
import { i18nApi, i18nKeys, type SiteAssignment, type Unassigned } from '@/lib/sites'
import type { Site } from '@/lib/types'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ActionError } from '@/components/app/common'

/** Per type: the one website its documents go to, or every website. */
export type DocumentChoice = Record<string, string>
const EVERY = '__every'

export function assignmentOf(sites: readonly Pick<Site, 'id'>[], types: Unassigned['types'], choice: DocumentChoice): SiteAssignment {
  const first = sites[0].id
  const other = types.filter((t) => (choice[t.type] ?? first) !== first)
  return { sites: [first], ...(other.length ? { types: Object.fromEntries(other.map((t) => [t.type, choice[t.type] === EVERY ? sites.map((s) => s.id) : [choice[t.type]]])) } : {}) }
}

/** The types with documents on no website, each with the website they go to (the first one unless changed). */
export function DocumentWebsites({ unassigned, sites, choice, onChange, disabled }: {
  unassigned: Unassigned; sites: readonly Pick<Site, 'id' | 'name'>[]; choice: DocumentChoice; onChange: (choice: DocumentChoice) => void; disabled?: boolean
}) {
  return (
    <ul className="max-h-64 divide-y overflow-y-auto rounded-lg border" data-testid="document-websites">
      {unassigned.types.map((t) => (
        <li key={t.type} className="flex items-center gap-3 px-3 py-2">
          <span className="min-w-0 flex-1"><span className="block truncate font-medium">{t.title}</span><span className="block text-xs text-muted-foreground tabular-nums">{plural(t.documents, 'document')}</span></span>
          <Select value={choice[t.type] ?? sites[0].id} onValueChange={(v) => onChange({ ...choice, [t.type]: v })} disabled={disabled}>
            <SelectTrigger size="sm" className="w-52 shrink-0" aria-label={`Websites of ${t.title}`}><SelectValue /></SelectTrigger>
            <SelectContent>
              {sites.map((s) => <SelectItem key={s.id} value={s.id}>Only {s.name}</SelectItem>)}
              <SelectItem value={EVERY}>{sites.length === 2 ? 'Both websites' : 'Every website'}</SelectItem>
            </SelectContent>
          </Select>
        </li>
      ))}
    </ul>
  )
}

/** On Settings › Websites: documents that no website shows, with the way to give them to one. */
export function UnassignedNotice({ sites }: { sites: Site[] }) {
  const p = useProject()
  const [open, setOpen] = useState(false)
  const q = useQuery({ queryKey: [...i18nKeys.unassigned(p.pid), sites.map((s) => s.id).join()], queryFn: () => i18nApi(p.papi).putSites(sites, { dryRun: true }), staleTime: 30_000 })
  const found = q.data?.unassigned
  if (!found) return null
  return (<>
    <Alert variant="warn" data-testid="unassigned-notice">
      <FileQuestion />
      <AlertTitle>{plural(found.documents, 'document')} {found.documents === 1 ? 'is' : 'are'} on no website</AlertTitle>
      <AlertDescription>
        <p>{found.types.slice(0, 3).map((t) => `${t.title} (${t.documents.toLocaleString('en')})`).join(', ')}{found.types.length > 3 ? ` and ${plural(found.types.length - 3, 'more type')}` : ''}. They were saved before their type could choose websites.</p>
        <Button type="button" variant="outline" size="sm" className="mt-2 text-foreground" onClick={() => setOpen(true)}>Choose their websites</Button>
      </AlertDescription>
    </Alert>
    <GiveDocuments open={open} onOpenChange={setOpen} sites={sites} unassigned={found} />
  </>)
}

function GiveDocuments({ open, onOpenChange, sites, unassigned }: { open: boolean; onOpenChange: (open: boolean) => void; sites: Site[]; unassigned: Unassigned }) {
  const p = useProject()
  const qc = useQueryClient()
  const [choice, setChoice] = useState<DocumentChoice>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const save = async () => {
    setBusy(true); setError(null)
    try {
      const r = await i18nApi(p.papi).putSites(sites, { assign: assignmentOf(sites, unassigned.types, choice) })
      onOpenChange(false)
      toast.success(`Websites chosen for ${plural(r.assigned ?? 0, 'document')}`)
      await Promise.all([qc.invalidateQueries({ queryKey: i18nKeys.unassigned(p.pid) }), qc.invalidateQueries({ queryKey: qk.project(p.pid) })])
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) { onOpenChange(o); setError(null) } }}>
      <DialogContent className="sm:max-w-xl" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>Choose websites for {plural(unassigned.documents, 'document')}</DialogTitle>
          <DialogDescription>Drafts and published documents of every dataset. You can change it later in each document.</DialogDescription>
        </DialogHeader>
        <DocumentWebsites unassigned={unassigned} sites={sites} choice={choice} onChange={setChoice} disabled={busy} />
        {error != null && <ActionError error={error} />}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button type="button" onClick={save} disabled={busy}>{busy && <Loader2 className="animate-spin" />}{busy ? 'Saving' : 'Save'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
