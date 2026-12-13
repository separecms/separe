// WS-T (TES-246): glossary: preferred translations per language and "do not translate" terms. The AI provider and
// agents get them as instructions; for every provider the results are checked against them; the AI translate action follows them too.
import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookA, Loader2, Pencil, Plus, ShieldBan, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { describeError } from '@/lib/api'
import { trKeys, translationApi, type GlossaryEntry } from '@/lib/translation'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState, NoMatches, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { SearchField } from '@/components/app/SearchField'

/** `adding`: the header's Add term (TranslationHub) opened the new-term dialog. */
export function GlossaryTab({ adding = false, onAddingChange }: { adding?: boolean; onAddingChange?: (open: boolean) => void } = {}) {
  const p = useProject()
  const qc = useQueryClient()
  const tr = useMemo(() => translationApi(p.papi, p.ds), [p.papi, p.ds])
  const q = useQuery({ queryKey: trKeys.glossary(p.pid), queryFn: () => tr.glossary() })
  const [search, setSearch] = useState('')
  const [edit, setEdit] = useState<GlossaryEntry | 'new' | null>(null)
  const canWrite = p.can('content:write')
  const invalidate = () => qc.invalidateQueries({ queryKey: trKeys.glossary(p.pid) })
  const entries = (q.data ?? []).filter((e) => !search.trim() || `${e.term} ${Object.values(e.translations).join(' ')}`.toLowerCase().includes(search.trim().toLowerCase()))
  const remove = async (e: GlossaryEntry) => {
    if (!(await confirmDialog({ title: `Delete “${e.term}”?`, confirmLabel: 'Delete', destructive: true }))) return
    try { await tr.deleteTerm(e.id); invalidate(); toast.success('Term deleted') } catch (err) { const d = describeError(err); toast.error(d.title, { description: d.description }) }
  }
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  return (
    <div className="space-y-3" data-testid="glossary-tab">
      <SearchField className="w-full" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search terms…" aria-label="Search glossary" inputClassName="h-8" />
      {q.isLoading ? <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div>
        : !entries.length ? (
          search.trim() ? <NoMatches query={search} onClear={() => setSearch('')} /> : <EmptyState icon={BookA} title="No glossary terms yet" action={!search && canWrite && <Button size="sm" variant="outline" onClick={() => setEdit('new')}><Plus />Add term</Button>}>
            {!search && 'Add brand and product names that must stay untranslated, and the preferred translation of key terms. Jobs and imports are checked against them.'}
          </EmptyState>
        ) : (
          <ul className="divide-y rounded-lg border">
            {entries.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5 text-sm">
                <span className="min-w-0 basis-40 font-medium break-words">{e.term}<span className="ml-1.5 font-mono text-[10px] text-muted-foreground uppercase">{e.sourceLocale}</span></span>
                <span className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                  {e.doNotTranslate ? <Badge variant="secondary" className="gap-1"><ShieldBan className="size-3" />Do not translate</Badge>
                    : Object.entries(e.translations).map(([l, t]) => <Badge key={l} variant="outline" className="font-normal"><span className="font-mono text-[10px] uppercase opacity-70">{l}</span>{t}</Badge>)}
                  {e.caseSensitive && <Badge variant="outline" className="text-[10px]">Aa</Badge>}
                  {e.note && <span className="w-full truncate text-xs text-muted-foreground">{e.note}</span>}
                </span>
                {canWrite && <span className="ml-auto flex gap-1">
                  <Button variant="ghost" size="icon-sm" onClick={() => setEdit(e)} aria-label={`Edit ${e.term}`}><Pencil /></Button>
                  <Button variant="ghost" size="icon-sm" onClick={() => remove(e)} aria-label={`Delete ${e.term}`}><Trash2 /></Button>
                </span>}
              </li>
            ))}
          </ul>
        )}
      <TermDialog entry={edit ?? (adding ? 'new' : null)} onClose={() => { setEdit(null); onAddingChange?.(false) }} onSaved={invalidate} />
    </div>
  )
}

function TermDialog({ entry, onClose, onSaved }: { entry: GlossaryEntry | 'new' | null; onClose: () => void; onSaved: () => void }) {
  const p = useProject()
  const tr = useMemo(() => translationApi(p.papi, p.ds), [p.papi, p.ds])
  const others = p.locales.filter((l) => l.id !== p.defaultLocale)
  const [term, setTerm] = useState('')
  const [dnt, setDnt] = useState(false)
  const [cs, setCs] = useState(false)
  const [note, setNote] = useState('')
  const [tx, setTx] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!entry) return
    const e = entry === 'new' ? null : entry
    setTerm(e?.term ?? ''); setDnt(e?.doNotTranslate ?? false); setCs(e?.caseSensitive ?? false); setNote(e?.note ?? ''); setTx(e?.translations ?? {})
  }, [entry])
  const save = async () => {
    setBusy(true)
    try {
      const translations = Object.fromEntries(others.map((l) => [l.id, dnt ? '' : (tx[l.id] ?? '').trim()]))
      await tr.saveTerm({ term: term.trim(), sourceLocale: entry && entry !== 'new' ? entry.sourceLocale : p.defaultLocale, doNotTranslate: dnt, caseSensitive: cs, note: note.trim() || null, translations }, entry && entry !== 'new' ? entry.id : undefined)
      onSaved(); onClose(); toast.success('Term saved')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const valid = !!term.trim() && (dnt || others.some((l) => (tx[l.id] ?? '').trim()))
  return (
    <Dialog open={!!entry} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md" data-testid="term-dialog">
        <DialogHeader>
          <DialogTitle>{entry === 'new' ? 'Add a glossary term' : 'Edit glossary term'}</DialogTitle>
          <DialogDescription>Terms are matched as whole words in the source language ({p.defaultLocale.toUpperCase()}).</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-1.5"><Label htmlFor="gl-term">Term</Label><Input id="gl-term" value={term} onChange={(e) => setTerm(e.target.value)} autoFocus /></div>
          <label className="flex items-center justify-between gap-3 text-sm"><span>Do not translate (brand or product name)</span><Switch checked={dnt} onCheckedChange={setDnt} aria-label="Do not translate" /></label>
          {!dnt && others.map((l) => (
            <div key={l.id} className="grid gap-1.5">
              <Label htmlFor={`gl-${l.id}`}>{l.title} <span className="font-mono text-xs text-muted-foreground uppercase">{l.id}</span></Label>
              <Input id={`gl-${l.id}`} value={tx[l.id] ?? ''} onChange={(e) => setTx((t) => ({ ...t, [l.id]: e.target.value }))} />
            </div>
          ))}
          <label className="flex items-center justify-between gap-3 text-sm"><span>Case sensitive</span><Switch checked={cs} onCheckedChange={setCs} aria-label="Case sensitive" /></label>
          <div className="grid gap-1.5"><Label htmlFor="gl-note">Note</Label><Input id="gl-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Context for translators" /></div>
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button onClick={save} disabled={!valid || busy}>{busy && <Loader2 className="animate-spin" />}Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
