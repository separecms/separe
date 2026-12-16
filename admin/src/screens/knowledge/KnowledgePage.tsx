// TES-763 (M2, M3): Knowledge (the knowledge module). The project's knowledge bases: pick one (?base=), build it (BuildPanel:
// a preview, then a build into a release; its report), read its outline as a
// tree (path, title, tag, summary) with a badge on entries whose cited sources changed since they were written, filter
// it, open an entry in the normal editor (Content), write a new one, and (admins) change the bases in a dialog: name,
// purpose, target dataset and sources (GROQ filters over datasets). Server: src/knowledge/, src/server/routes/knowledge.ts.
import { useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, BookMarked, Loader2, Plus, Settings2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { toastError } from '@/lib/toast'
import { ENTRY_TYPE, knowledgeApi, knowledgeKeys, type KnowledgeBase, type KnowledgeSource, type OutlineItem } from '@/lib/knowledge'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState, ErrorState, NoMatches, Page, PageHeader } from '@/components/app/common'
import { SearchInput } from '@/components/app/filter-bar'
import { createDocument } from '@/screens/desk/actions'
import { BuildPanel } from './BuildPanel' // TES-763 (M3)

const enc = encodeURIComponent

export function KnowledgePage() {
  const p = useProject()
  const qc = useQueryClient()
  const [sp, setSp] = useSearchParams()
  const api = useMemo(() => knowledgeApi(p.pid), [p.pid])
  const view = useQuery({ queryKey: knowledgeKeys.all(p.pid), queryFn: api.get })
  const [editing, setEditing] = useState(false)
  const isAdmin = p.can('admin')
  const bases = view.data?.bases ?? []
  const picked = sp.get('base')
  const base = bases.find((b) => b.id === picked) ?? bases.find((b) => b.dataset === p.ds) ?? bases[0]
  const refresh = () => qc.invalidateQueries({ queryKey: knowledgeKeys.all(p.pid) })

  return (
    <Page className="space-y-5" data-testid="knowledge-page">
      <PageHeader title="Knowledge" icon={BookMarked}
        description="One clean entry per topic, with an outline agents read first. A build writes the entries from the sources into a release for review; you edit them like any other document, and each one says when a source it cites changed after it was written."
        actions={isAdmin && bases.length > 0 && <Button variant="outline" onClick={() => setEditing(true)} data-testid="knowledge-settings"><Settings2 />Knowledge bases</Button>} />

      {view.error ? <ErrorState error={view.error} onRetry={() => view.refetch()} />
        : !view.data ? <div className="space-y-2" aria-busy="true" aria-label="Loading the knowledge bases">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14 rounded-lg" />)}</div>
        : !base ? (
          <EmptyState variant="card" icon={BookMarked} title="No knowledge base yet" data-testid="knowledge-empty"
            action={isAdmin && <Button onClick={() => setEditing(true)} data-testid="knowledge-create"><Plus />Create a knowledge base</Button>}>
            {isAdmin ? 'Name what it is for and where its entries live. Agents read its outline first, then open the entries they need.' : 'A project admin creates one. Agents read its outline first, then open the entries they need.'}
          </EmptyState>
        ) : (
          <>
            {bases.length > 1 && (
              <ToggleGroup type="single" variant="outline" size="sm" value={base.id} onValueChange={(v) => { if (v) setSp((cur) => { const n = new URLSearchParams(cur); n.set('base', v); return n }, { replace: true }) }} aria-label="Knowledge base">
                {bases.map((b) => <ToggleGroupItem key={b.id} value={b.id} className="px-3" data-testid="knowledge-base-pick">{b.name}</ToggleGroupItem>)}
              </ToggleGroup>
            )}
            <BaseOutline base={base} />
          </>
        )}
      {editing && view.data && <BasesDialog bases={bases} datasets={view.data.datasets} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); void refresh() }} />}
    </Page>
  )
}

function BaseOutline({ base }: { base: KnowledgeBase }) {
  const p = useProject()
  const navigate = useNavigate()
  const api = useMemo(() => knowledgeApi(p.pid), [p.pid])
  const outline = useQuery({ queryKey: knowledgeKeys.outline(p.pid, base.id), queryFn: () => api.outline(base.id), refetchOnWindowFocus: true })
  const [q, setQ] = useState('')
  const [staleOnly, setStaleOnly] = useState(false)
  const [creating, setCreating] = useState(false)
  const canWrite = p.can('content:write') && p.canReadType(ENTRY_TYPE) && base.dataset === p.ds
  const hrefOf = (id: string) => `/p/${enc(p.pid)}/${enc(base.dataset)}/content/${ENTRY_TYPE}/${enc(id)}`
  const entries = outline.data?.entries ?? []
  const words = q.trim().toLowerCase()
  const shown = entries.filter((e) => (!staleOnly || e.stale) && (!words || `${e.title} ${e.path} ${e.summary}`.toLowerCase().includes(words)))
  const core = entries.filter((e) => e.tag === 'core').length

  const write = async () => {
    setCreating(true)
    try {
      const id = await createDocument(p, ENTRY_TYPE, { title: 'Untitled entry', tag: 'core' })
      navigate(hrefOf(id))
    } catch (e) { toastError(e) } finally { setCreating(false) }
  }

  return (
    <section className="space-y-4" aria-labelledby="knowledge-base-title" data-testid="knowledge-base" data-base={base.id}>
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-xs sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <h2 id="knowledge-base-title" className="font-semibold">{base.name}</h2>
          <p className="max-w-3xl text-sm text-muted-foreground [overflow-wrap:anywhere]">{base.purpose || 'No purpose written yet.'}</p>
          <p className="text-xs text-muted-foreground">
            Entries in <span className="font-mono">{base.dataset}</span>
            {base.sources.length > 0 && <> · built from {base.sources.map((s, i) => <span key={i}>{i > 0 && ', '}<span className="font-mono">{s.dataset}{s.filter ? ` [${s.filter}]` : ''}</span></span>)}</>}
          </p>
        </div>
        {canWrite && <Button onClick={() => void write()} disabled={creating} className="shrink-0" data-testid="knowledge-new-entry">{creating ? <Loader2 className="animate-spin" /> : <Plus />}New entry</Button>}
      </div>

      <BuildPanel base={base} />

      {outline.error ? <ErrorState error={outline.error} onRetry={() => outline.refetch()} />
        : !outline.data ? <div className="space-y-2" aria-busy="true" aria-label="Loading the outline">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-12 rounded-lg" />)}</div>
        : !entries.length ? (
          <EmptyState variant="card" icon={BookMarked} title="No entries yet" data-testid="knowledge-no-entries"
            action={canWrite && <Button onClick={() => void write()} disabled={creating}><Plus />Write the first entry</Button>}>
            One entry per topic: a short summary agents see in the outline, the body, the facts to state exactly, and citations of the passages it is built from.
            {base.dataset !== p.ds && ` Switch to the ${base.dataset} dataset to write one.`}
          </EmptyState>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="w-full min-w-0 sm:w-auto sm:max-w-xs sm:flex-1"><SearchInput value={q} onChange={(v) => setQ(v ?? '')} placeholder="Filter the outline" label="Filter the outline" /></div>
              <div className="flex items-center gap-2">
                <Switch id="knowledge-stale" checked={staleOnly} onCheckedChange={setStaleOnly} data-testid="knowledge-stale-only" />
                <Label htmlFor="knowledge-stale" className="font-normal">Only entries with changed sources</Label>
              </div>
              <p className="text-sm text-muted-foreground tabular-nums sm:ml-auto" data-testid="knowledge-stats">
                {outline.data.total} {outline.data.total === 1 ? 'entry' : 'entries'} · {core} core{outline.data.stale > 0 && <> · <span className="text-amber-700 dark:text-amber-400">{outline.data.stale} with changed sources</span></>}
              </p>
            </div>
            {!shown.length ? <NoMatches onClear={() => { setQ(''); setStaleOnly(false) }} /> : (
              <ul className="divide-y rounded-xl border bg-card" data-testid="knowledge-outline">
                {shown.map((e) => <OutlineRow key={e.id} entry={e} href={hrefOf(e.id)} indent={!words && !staleOnly} />)}
              </ul>
            )}
            {outline.data.truncated && <p className="text-sm text-muted-foreground">Showing the first {entries.length} of {outline.data.total} entries.</p>}
          </div>
        )}
    </section>
  )
}

function OutlineRow({ entry: e, href, indent }: { entry: OutlineItem; href: string; indent: boolean }) {
  return (
    <li className="relative flex items-start gap-3 px-4 py-3 focus-within:bg-accent/50 hover:bg-accent/40" data-testid="knowledge-entry" data-path={e.path} data-stale={e.stale || undefined}>
      <div className="min-w-0 flex-1" style={indent ? { paddingLeft: `${Math.min(e.depth, 6) * 1.25}rem` } : undefined}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Link to={href} className="font-medium [overflow-wrap:anywhere] after:absolute after:inset-0 focus-visible:outline-none" data-testid="knowledge-entry-link">{e.title}</Link>
          <span className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{e.path}</span>
        </div>
        {e.summary && <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground [overflow-wrap:anywhere]">{e.summary}</p>}
      </div>
      <div className="relative z-10 flex shrink-0 items-center gap-1.5">
        {e.stale && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge variant="outline" tabIndex={0} className="border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300" data-testid="knowledge-stale">
                <AlertTriangle aria-hidden />Source changed
              </Badge>
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">A source this entry cites changed after it was written, or is gone. Check the entry against its sources and update it.</TooltipContent>
          </Tooltip>
        )}
        {e.tag && <Badge variant={e.tag === 'core' ? 'secondary' : 'outline'} data-testid="knowledge-tag">{e.tag === 'core' ? 'Core' : 'Peripheral'}</Badge>}
      </div>
    </li>
  )
}

interface Draft { id: string; name: string; purpose: string; dataset: string; sources: KnowledgeSource[]; isNew?: boolean }

/** The bases as a form: each with its name, purpose, target dataset and sources; saved together (PUT replaces the list). */
function BasesDialog({ bases, datasets, onClose, onSaved }: { bases: KnowledgeBase[]; datasets: string[]; onClose: () => void; onSaved: () => void }) {
  const p = useProject()
  const fresh = (): Draft => ({ id: '', name: '', purpose: '', dataset: datasets.find((d) => !bases.some((b) => b.dataset === d)) ?? p.ds, sources: [], isNew: true })
  const [drafts, setDrafts] = useState<Draft[]>(() => (bases.length ? bases.map(({ entries: _e, ...b }) => ({ ...b, sources: b.sources.map((s) => ({ ...s })) })) : [fresh()]))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (i: number, patch: Partial<Draft>) => setDrafts((cur) => cur.map((d, j) => (j === i ? { ...d, ...patch } : d)))
  const setSource = (i: number, k: number, patch: Partial<KnowledgeSource>) => set(i, { sources: drafts[i].sources.map((s, j) => (j === k ? { ...s, ...patch } : s)) })

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await knowledgeApi(p.pid).save(drafts.map((d) => ({ ...(d.id ? { id: d.id } : {}), name: d.name.trim(), purpose: d.purpose.trim(), dataset: d.dataset, sources: d.sources.map((s) => ({ dataset: s.dataset, ...(s.filter?.trim() ? { filter: s.filter.trim() } : {}) })) })) as never)
      toast.success('Knowledge bases saved')
      onSaved()
    } catch (e) {
      setError((e as { message?: string }).message ?? 'Could not save')
      toastError(e)
    } finally { setSaving(false) }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl" data-testid="knowledge-bases-dialog">
        <DialogHeader>
          <DialogTitle>Knowledge bases</DialogTitle>
          <DialogDescription>One base per dataset: its entries live there. The purpose steers what the entries cover; the sources are what they are built from (a GROQ filter, e.g. <span className="font-mono">_type == "handbook"</span>).</DialogDescription>
        </DialogHeader>
        <div className="space-y-6">
          {drafts.map((d, i) => (
            <fieldset key={i} className="space-y-3 rounded-lg border p-4" data-testid="knowledge-base-form">
              <legend className="px-1 text-sm font-medium">{d.name || 'New knowledge base'}</legend>
              <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
                <div className="space-y-1.5"><Label htmlFor={`kb-name-${i}`}>Name</Label><Input id={`kb-name-${i}`} value={d.name} maxLength={80} onChange={(e) => set(i, { name: e.target.value })} placeholder="Support handbook" data-testid="knowledge-base-name" /></div>
                <div className="space-y-1.5">
                  <Label htmlFor={`kb-dataset-${i}`}>Entries in</Label>
                  <Select value={d.dataset} onValueChange={(v) => set(i, { dataset: v })}>
                    <SelectTrigger id={`kb-dataset-${i}`} className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>{datasets.map((x) => <SelectItem key={x} value={x}>{x}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1.5"><Label htmlFor={`kb-purpose-${i}`}>Purpose</Label><Textarea id={`kb-purpose-${i}`} rows={2} maxLength={1000} value={d.purpose} onChange={(e) => set(i, { purpose: e.target.value })} placeholder="Answer customer questions about orders, returns and shipping." data-testid="knowledge-base-purpose" /></div>
              <div className="space-y-2">
                <Label>Sources</Label>
                {!d.sources.length && <p className="text-sm text-muted-foreground">None: the documents of its own dataset.</p>}
                {d.sources.map((s, k) => (
                  <div key={k} className="flex items-center gap-2">
                    <Select value={s.dataset} onValueChange={(v) => setSource(i, k, { dataset: v })}>
                      <SelectTrigger className="w-40 shrink-0" aria-label="Source dataset"><SelectValue /></SelectTrigger>
                      <SelectContent>{datasets.map((x) => <SelectItem key={x} value={x}>{x}</SelectItem>)}</SelectContent>
                    </Select>
                    <Input value={s.filter ?? ''} onChange={(e) => setSource(i, k, { filter: e.target.value })} placeholder='_type == "handbook"' className="font-mono" aria-label="GROQ filter" data-testid="knowledge-source-filter" />
                    <Button variant="ghost" size="icon-sm" aria-label="Remove the source" onClick={() => set(i, { sources: d.sources.filter((_s, j) => j !== k) })}><Trash2 /></Button>
                  </div>
                ))}
                <Button variant="outline" size="sm" onClick={() => set(i, { sources: [...d.sources, { dataset: d.dataset, filter: '' }] })} data-testid="knowledge-add-source"><Plus />Add a source</Button>
              </div>
              {drafts.length > 1 || bases.length > 0 ? (
                <div className="flex justify-end"><Button variant="ghost" size="sm" className="text-destructive" onClick={() => setDrafts((cur) => cur.filter((_x, j) => j !== i))}><Trash2 />Remove this base</Button></div>
              ) : null}
            </fieldset>
          ))}
          {drafts.length < datasets.length && <Button variant="outline" onClick={() => setDrafts((cur) => [...cur, fresh()])} data-testid="knowledge-add-base"><Plus />Add a knowledge base</Button>}
          {drafts.length === 0 && <p className="text-sm text-muted-foreground">Saving removes every knowledge base. Their entries stay in Content.</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => void save()} disabled={saving || drafts.some((d) => !d.name.trim())} data-testid="knowledge-save">{saving && <Loader2 className="animate-spin" />}Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
