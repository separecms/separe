// Instance only: the curated user-agent lists in use (TES-269), the public sources that can feed them (WS-R: ai.robots.txt,
// crawler-user-agents), the dry-run check with its diff, apply, reset, and the activity log of the lists.
import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ChevronDown, ExternalLink, History, Loader2, Minus, Plus, RefreshCw, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { confirmDialog } from '@/components/app/confirm'
import { ApiError } from '@/lib/api'
import { ago, fullDate } from '@/lib/time'
import { cn } from '@/lib/utils'
import { LISTS_SOURCE_LABEL, type Counts, type DiffEntry, type FirewallApi, type ListsCheck, type ListsHistoryEntry, type ListsInfo, type ListSourcesInfo, type SharedInfo } from './api'
import { EmptyState } from '@/components/app/common'

const total = (c: Counts | undefined, k: 'added' | 'removed') => Object.values(c ?? {}).reduce((n, x) => n + x[k], 0)
const changesText = (c: Counts | undefined) => {
  const a = total(c, 'added'), r = total(c, 'removed')
  return a || r ? `+${a} −${r}` : 'no changes'
}
const shortVersion = (v: { etag?: string; sha256: string } | null | undefined) => (v ? (v.etag ?? v.sha256).replace(/^W\//, '').replace(/"/g, '').slice(0, 10) : null)
type ErrorInfo = { message: string; hint?: string }
const errorOf = (e: unknown): ErrorInfo => ({ message: (e as Error).message, hint: e instanceof ApiError ? e.hint : undefined })

export function ListsCard({ lists, shared, fw, canWrite, onChanged }: { lists: ListsInfo; shared?: SharedInfo; fw: FirewallApi; canWrite: boolean; onChanged: () => Promise<unknown> }) {
  const qc = useQueryClient()
  const src = useQuery({ queryKey: ['firewall-list-sources', fw.base], queryFn: fw.listSources })
  const [busy, setBusy] = useState<'check' | 'reset' | string | null>(null)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const [check, setCheck] = useState<ListsCheck | null>(null)
  const refresh = async () => { await Promise.all([qc.invalidateQueries({ queryKey: ['firewall-list-sources', fw.base] }), qc.invalidateQueries({ queryKey: ['firewall-lists-history', fw.base] }), onChanged()]) }
  const fromSources = Object.values(lists.added ?? {}).reduce((n, x) => n + x, 0)
  const titles = useMemo(() => Object.fromEntries((src.data?.sources ?? []).map((s) => [s.id, s.title])), [src.data])

  const toggle = async (id: string, on: boolean) => {
    if (!src.data) return
    const next = on ? [...src.data.selected, id] : src.data.selected.filter((x) => x !== id)
    setBusy(id); setError(null)
    try {
      const r = await fw.setListSources(next)
      qc.setQueryData(['firewall-list-sources', fw.base], r)
      await qc.invalidateQueries({ queryKey: ['firewall-lists-history', fw.base] })
      toast.success(`${titles[id] ?? id} ${on ? 'selected' : 'turned off'}`, { description: 'Check for updates to see and apply the change.' })
    } catch (e) { setError(errorOf(e)) } finally { setBusy(null) }
  }
  const runCheck = async () => {
    setBusy('check'); setError(null)
    try {
      const r = await fw.checkLists()
      await refresh()
      if (r.upToDate) toast.success('The lists are up to date', { description: r.sources.some((s) => s.error) ? 'A source could not be downloaded; see the last check.' : undefined })
      else setCheck(r)
    } catch (e) { setError(errorOf(e)) } finally { setBusy(null) }
  }
  const reset = async () => {
    if (!(await confirmDialog({ title: 'Go back to the built-in lists?', description: `The lists shipped with this release (${lists.builtinVersion}) replace the active ones${fromSources ? `, and the ${fromSources} entries from public sources are removed` : ''}. The selected sources stay selected.`, confirmLabel: 'Reset lists' }))) return
    setBusy('reset'); setError(null)
    try {
      const r = await fw.updateLists({ reset: true })
      await refresh()
      toast.success(r.changed ? 'Back to the built-in lists' : 'The built-in lists are already active')
    } catch (e) { setError(errorOf(e)) } finally { setBusy(null) }
  }

  const changed = lists.source !== 'builtin' || fromSources > 0
  return (
    <section aria-labelledby="fw-lists" className="space-y-4 rounded-xl border p-4" data-testid="fw-lists-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 id="fw-lists" className="flex flex-wrap items-center gap-2 text-sm font-semibold">Curated lists<Badge variant="outline" className="h-5 px-1.5 font-mono text-[11px] font-normal">{lists.version}</Badge></h2>
          <p className="text-sm text-muted-foreground">
            The user agents of AI crawlers, AI assistants, scrapers and HTTP tools that presets and list rules use: {LISTS_SOURCE_LABEL[lists.source]}{lists.updatedAt ? ` ${ago(lists.updatedAt)}` : ''}{lists.updatedBy ? ` by ${lists.updatedBy}` : ''}{fromSources ? `, with ${fromSources} entries from public sources` : ''}.
          </p>
        </div>
        {canWrite && (
          <div className="flex flex-wrap gap-2">
            {changed && <Button variant="outline" size="sm" disabled={!!busy} onClick={reset}>{busy === 'reset' ? <Loader2 className="animate-spin" /> : <RotateCcw />}Reset</Button>}
            <Button variant="outline" size="sm" disabled={!!busy || !src.data} onClick={runCheck}>{busy === 'check' ? <Loader2 className="animate-spin" /> : <RefreshCw />}Check for updates</Button>
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5" aria-label="Entries per list">
        {Object.entries(lists.names).map(([n, c]) => {
          const added = lists.added?.[n] ?? 0
          return (
            <span key={n} className={cn('rounded px-1.5 py-0.5 text-[11px] tabular-nums', lists.replaced.includes(n) || added ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground')}>
              {n} · {c}{added ? ` (${added} from sources)` : ''}
            </span>
          )
        })}
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-medium">Sources</h3>
        {src.isLoading && <Skeleton className="h-28 rounded-lg" />}
        {src.error && <p className="text-sm text-destructive" role="alert">Could not load the sources: {(src.error as Error).message} <Button variant="link" size="sm" className="h-auto p-0" onClick={() => src.refetch()}>Retry</Button></p>}
        {src.data && (
          <ul className="space-y-2">
            {src.data.sources.map((s) => (
              <li key={s.id} className={cn('flex items-start justify-between gap-3 rounded-lg border p-3 transition-colors', s.enabled && 'border-primary/40 bg-primary/[0.03]')}>
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span id={`fw-src-${s.id}`} className="text-sm font-medium">{s.title}</span>
                    <a href={s.licenceUrl} target="_blank" rel="noreferrer" className="rounded focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"><Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">{s.licence}</Badge></a>
                    {s.lists.map((l) => <span key={l} className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{l}</span>)}
                  </div>
                  <p className="text-xs text-muted-foreground">{s.description}</p>
                  <a href={s.homepage} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
                    <ExternalLink className="size-3" />{s.homepage.replace(/^https:\/\//, '')}
                  </a>
                  <span className="sr-only">© {s.attribution}</span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {busy === s.id && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
                  <Switch checked={s.enabled} disabled={!canWrite || !!busy} aria-labelledby={`fw-src-${s.id}`} onCheckedChange={(v) => toggle(s.id, v)} />
                </div>
              </li>
            ))}
            {src.data.custom.configured && (
              <li className="rounded-lg border border-dashed p-3">
                <p className="text-sm font-medium">Lists URL</p>
                <p className="text-xs break-all text-muted-foreground">{src.data.custom.url} (SEPARE_FIREWALL_LISTS_URL; checked with every update)</p>
              </li>
            )}
          </ul>
        )}
        {src.data && !src.data.selected.length && !src.data.custom.configured && (
          <p className="text-xs text-muted-foreground">No source is selected: the lists are the ones built into this release. You can also run <code className="font-mono break-all">separe firewall lists update --file lists.json</code> on the server.</p>
        )}
      </div>

      {src.data && <LastRun info={src.data} titles={titles} />}
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertTriangle /><AlertTitle>Could not update the lists</AlertTitle>
          <AlertDescription><p className="break-words">{error.message}</p>{error.hint && <p className="mt-1 break-words">{error.hint}</p>}</AlertDescription>
        </Alert>
      )}
      <HistoryList fw={fw} titles={titles} />
      {shared && (
        <p className="border-t pt-3 text-xs text-muted-foreground">
          {shared.backend === 'sqlite'
            ? `Rate limits, bans and firewall changes are shared with the other processes on this host (synced every ${shared.intervalMs} ms${shared.lastSyncAt ? `, last ${ago(shared.lastSyncAt)}` : ''}${shared.errors ? `, ${shared.errors} failed syncs` : ''}).`
            : 'Rate limits and bans are kept in this process. Set SEPARE_FIREWALL_SHARED=sqlite when several processes on this host serve the instance.'}
        </p>
      )}
      {check && <CheckDialog check={check} titles={titles} fw={fw} onClose={() => setCheck(null)} onApplied={refresh} />}
    </section>
  )
}

/** The last check and the last apply, in two lines. */
function LastRun({ info, titles }: { info: ListSourcesInfo; titles: Record<string, string> }) {
  const c = info.lastCheck, a = info.applied
  if (!c && !a) return null
  const failed = c?.sources.filter((s) => s.status === 'error') ?? []
  return (
    <dl className="grid gap-1 text-xs sm:grid-cols-[auto_1fr] sm:gap-x-3" data-testid="fw-lists-last">
      {c && (<>
        <dt className="font-medium">Last check</dt>
        <dd className="text-muted-foreground" title={fullDate(c.checkedAt)}>
          {ago(c.checkedAt)}{c.checkedBy ? ` by ${c.checkedBy}` : ''}: {c.upToDate ? 'up to date' : `${changesText(c.counts)}${c.appliedAt ? ', applied' : info.pending?.checkId === c.id ? ', not applied yet' : ''}`}
          {c.sources.filter((s) => s.version).map((s) => ` · ${titles[s.id] ?? s.id} ${shortVersion(s.version)}`).join('')}
          {failed.map((s) => <span key={s.id} className="block text-destructive">{titles[s.id] ?? s.id} failed: {s.error?.message}</span>)}
        </dd>
      </>)}
      {a && (<>
        <dt className="font-medium">Last applied</dt>
        <dd className="text-muted-foreground" title={fullDate(a.appliedAt)}>{ago(a.appliedAt)}{a.appliedBy ? ` by ${a.appliedBy}` : ''}: {a.selected.map((id) => titles[id] ?? id).join(' + ') || 'no sources'}</dd>
      </>)}
    </dl>
  )
}

/** The dry-run diff of a check, per list, with Apply. */
function CheckDialog({ check, titles, fw, onClose, onApplied }: { check: ListsCheck; titles: Record<string, string>; fw: FirewallApi; onClose: () => void; onApplied: () => Promise<unknown> }) {
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<ErrorInfo | null>(null)
  const n = total(check.counts, 'added') + total(check.counts, 'removed')
  const apply = async () => {
    setApplying(true); setError(null)
    try {
      const r = await fw.applyLists(check.id)
      await onApplied()
      toast.success(r.changed ? 'Curated lists updated' : 'The lists are up to date', { description: r.changed ? changesText(r.counts) : undefined })
      onClose()
    } catch (e) { setError(errorOf(e)) } finally { setApplying(false) }
  }
  const label = (s: string) => (s === 'builtin' ? 'built-in' : s === 'document' ? 'lists document' : titles[s] ?? s)
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !applying) onClose() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl" data-testid="fw-lists-diff">
        <DialogHeader>
          <DialogTitle>Changes to the curated lists</DialogTitle>
          <DialogDescription>Checked {ago(check.checkedAt)}. Nothing changes until you apply: {changesText(check.counts)}.</DialogDescription>
        </DialogHeader>
        <ul className="space-y-1.5 text-xs">
          {check.sources.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <Badge variant="outline" className={cn('h-5 px-1.5 text-[11px]', s.status === 'error' ? 'border-destructive/40 text-destructive' : 'border-success/40 text-success')}>{s.status === 'error' ? 'Failed' : 'Fetched'}</Badge>
              <span className="font-medium">{s.title}</span>
              {s.version && <span className="font-mono text-muted-foreground">{shortVersion(s.version)}</span>}
              <span className="text-muted-foreground">
                {s.error ? `${s.error.message}; keeps its ${s.kept ?? 0} entries` : `${s.total} in the source, ${s.merged} new, ${Object.values(s.skipped).reduce((x, y) => x + y, 0)} skipped`}
              </span>
            </li>
          ))}
          {check.custom && <li className="text-muted-foreground"><span className="font-medium text-foreground">Lists URL</span> {check.custom.status}{check.custom.version ? ` (${check.custom.version})` : ''}{check.custom.error ? `: ${check.custom.error.message}` : ''}</li>}
        </ul>
        <div className="space-y-3">
          {Object.entries(check.diff).map(([list, d]) => <ListDiff key={list} list={list} added={d.added} removed={d.removed} label={label} />)}
        </div>
        {check.skippedTotal > 0 && <Skipped check={check} label={label} />}
        {error && (
          <Alert variant="destructive" role="alert"><AlertTriangle /><AlertTitle>Could not apply</AlertTitle>
            <AlertDescription><p className="break-words">{error.message}</p>{error.hint && <p className="mt-1 break-words">{error.hint}</p>}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={applying}>Cancel</Button>
          <Button onClick={apply} disabled={applying || !n}>{applying && <Loader2 className="animate-spin" />}Apply {n} {n === 1 ? 'change' : 'changes'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const PREVIEW = 12
function ListDiff({ list, added, removed, label }: { list: string; added: DiffEntry[]; removed: DiffEntry[]; label: (s: string) => string }) {
  const [all, setAll] = useState(false)
  const rows = [...removed.map((e) => ({ ...e, kind: 'removed' as const })), ...added.map((e) => ({ ...e, kind: 'added' as const }))]
  const shown = all ? rows : rows.slice(0, PREVIEW)
  return (
    <section aria-label={`${list}: ${added.length} added, ${removed.length} removed`} className="rounded-lg border">
      <h3 className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-sm font-medium">
        <span className="font-mono">{list}</span>
        <span className="text-xs tabular-nums"><span className="text-success">+{added.length}</span> <span className="text-destructive">−{removed.length}</span></span>
      </h3>
      <ul className="divide-y text-xs">
        {shown.map((e) => (
          <li key={`${e.kind}:${e.pattern}`} className="flex items-start gap-2 px-3 py-1.5">
            {e.kind === 'added' ? <Plus className="mt-0.5 size-3 shrink-0 text-success" aria-label="Added" /> : <Minus className="mt-0.5 size-3 shrink-0 text-destructive" aria-label="Removed" />}
            <span className="min-w-0 flex-1 break-words" title={e.token ? e.pattern : undefined}>
              <code className={cn('font-mono break-all', e.kind === 'removed' && 'text-muted-foreground line-through')}>{e.token ?? e.pattern}</code>
              {e.token && <span className="text-muted-foreground"> (as a product token)</span>}
            </span>
            <span className="shrink-0 text-right text-muted-foreground">{label(e.source)}{e.category ? <span className="hidden sm:inline"> · {e.category}</span> : null}</span>
          </li>
        ))}
      </ul>
      {rows.length > PREVIEW && (
        <Button variant="ghost" size="sm" className="w-full rounded-t-none border-t text-xs" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</Button>
      )}
    </section>
  )
}

function Skipped({ check, label }: { check: ListsCheck; label: (s: string) => string }) {
  const byReason: Record<string, number> = {}
  for (const s of check.sources) for (const [r, c] of Object.entries(s.skipped)) byReason[r] = (byReason[r] ?? 0) + c
  return (
    <Collapsible>
      <CollapsibleTrigger className="group inline-flex items-center gap-1 rounded text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
        <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />{check.skippedTotal} entries skipped
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2 space-y-2 text-xs">
        <ul className="space-y-0.5">{Object.entries(byReason).sort((a, b) => b[1] - a[1]).map(([r, c]) => <li key={r}><span className="font-mono">{r}</span> {c}: <span className="text-muted-foreground">{check.skipReasons[r] ?? ''}</span></li>)}</ul>
        <ul className="max-h-48 space-y-0.5 overflow-y-auto rounded-md bg-muted/50 p-2">
          {check.skipped.filter((s) => s.reason !== 'excluded_category' && s.reason !== 'duplicate').slice(0, 60).map((s) => (
            <li key={`${s.source}:${s.name}`} className="break-all"><code className="font-mono">{s.name}</code> <span className="text-muted-foreground">({label(s.source)}, {s.reason}{s.detail ? `: ${s.detail}` : ''})</span></li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

const ACTION_TEXT: Record<string, string> = { 'firewall.lists.check': 'Checked', 'firewall.lists.apply': 'Applied', 'firewall.lists.reset': 'Reset', 'firewall.lists.sources': 'Sources', 'firewall.lists.update': 'Lists document' }
function historyText(e: ListsHistoryEntry, titles: Record<string, string>): string {
  const d = e.details
  const names = (ids: unknown) => (Array.isArray(ids) && ids.length ? ids.map((x) => titles[x] ?? x).join(', ') : 'none')
  switch (e.action) {
    case 'firewall.lists.sources': return names(d.sources)
    case 'firewall.lists.check': return `${d.upToDate ? 'up to date' : changesText(d.counts)}${Array.isArray(d.errors) && d.errors.length ? `, ${d.errors.length} failed` : ''} (${names(d.sources)})`
    case 'firewall.lists.apply': return d.changed ? `${changesText(d.counts)} (${names(d.sources)})` : 'up to date'
    case 'firewall.lists.reset': return `back to the built-in lists (${changesText(d.counts)})`
    case 'firewall.lists.update': return `${d.version ?? ''} (${d.source ?? ''})`
    default: return ''
  }
}

function HistoryList({ fw, titles }: { fw: FirewallApi; titles: Record<string, string> }) {
  const [open, setOpen] = useState(false)
  const q = useQuery({ queryKey: ['firewall-lists-history', fw.base], queryFn: () => fw.listsHistory(20), enabled: open })
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="group inline-flex items-center gap-1.5 rounded text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
        <History className="size-3.5" />List updates<ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2" data-testid="fw-lists-history">
        {q.isLoading && <Skeleton className="h-16 rounded-md" />}
        {q.error && <p className="text-xs text-destructive" role="alert">{(q.error as Error).message}</p>}
        {q.data && !q.data.length && <EmptyState size="compact" title="No list updates yet" />}
        {q.data && q.data.length > 0 && (
          <ol className="divide-y rounded-md border text-xs">
            {q.data.map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-3 py-1.5">
                <span className="font-medium">{ACTION_TEXT[e.action] ?? e.action}</span>
                <span className="min-w-0 flex-1 break-words text-muted-foreground">{historyText(e, titles)}</span>
                <span className="shrink-0 text-muted-foreground" title={fullDate(e.at)}>{e.actor.label ?? e.actor.kind} · {ago(e.at)}</span>
              </li>
            ))}
          </ol>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
