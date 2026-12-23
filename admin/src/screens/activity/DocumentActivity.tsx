// 0.34 (TES-365): one document's activity, the History sheet's Activity tab. Everyone who can read the document sees
// it (GET …/activity/documents/<id>?dataset=, no activity:read needed): edits (coalesced), publishing, MCP tool calls that touched
// it, denied and failed attempts. A row with a revision opens that revision's diff in the Revisions tab.
// TES-485: filters by actor kind, channel and outcome (the same names as the Activity page; no IP filter here, the
// tab does not show addresses).
import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { History } from 'lucide-react'
import { useProject } from '@/lib/project'
import { ACTOR_KIND_LABEL, VIA_LABEL, activityApi, activityKeys, type ActivityEvent } from '@/lib/activity'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ago } from '@/lib/time'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { EmptyState, ErrorState } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { ActorAvatar, actorName, CoalescedNote, EventTime, FieldPaths, OutcomeBadge, ViaBadge } from './parts'
import { activityBase } from './source'

export function DocumentActivity({ id, onRevision }: { id: string; onRevision?: (rev: string, e: ActivityEvent) => void }) {
  const p = useProject()
  const docId = id.replace(/^drafts\./, '')
  const api = activityApi(activityBase('project', p.pid))
  const [kind, setKind] = useState('all'), [via, setVia] = useState('all'), [outcome, setOutcome] = useState('all')
  const filters = { ...(kind !== 'all' ? { actorKind: kind } : {}), ...(via !== 'all' ? { via } : {}), ...(outcome !== 'all' ? { outcome: outcome === 'problems' ? 'denied,failed' : outcome } : {}) }
  const filtered = Object.keys(filters).length > 0
  const q = useQuery({
    queryKey: activityKeys.of(p.pid, 'document', { ds: p.ds, docId, ...filters }),
    queryFn: () => api.document(docId, { dataset: p.ds, page: 1, pageSize: 100, sort: 'time', order: 'desc', ...filters }),
  })
  const bar = (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Filter this document's activity" data-testid="document-activity-filters">
      <FilterSelect label="Actor kind" value={kind} onChange={setKind} options={[['all', 'Everyone'], ...['user', 'agent', 'token', 'automation', 'plugin', 'system'].map((k) => [k, ACTOR_KIND_LABEL[k]] as [string, string])]} />
      <FilterSelect label="Channel" value={via} onChange={setVia} options={[['all', 'Every channel'], ...['studio', 'mcp', 'api', 'cli', 'automation', 'plugin', 'system'].map((k) => [k, VIA_LABEL[k]] as [string, string])]} />
      <FilterSelect label="Outcome" value={outcome} onChange={setOutcome} options={[['all', 'Any outcome'], ['success', 'Success'], ['problems', 'Denied or failed']]} />
      {filtered && <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" onClick={() => { setKind('all'); setVia('all'); setOutcome('all') }}>Clear</Button>}
    </div>
  )
  if (q.error) return <ErrorState className="m-4" error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <div className="space-y-3 p-4" aria-busy="true">{bar}{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12" />)}</div>
  const items = q.data.items
  const more = p.can('activity:read') ? `${p.to('activity')}?${new URLSearchParams({ target: docId, range: '1y', ...filters })}` : null
  if (!items.length && !filtered) return <EmptyState className="m-4" icon={History} title="No activity yet">Edits, publishing and agent changes to this document show up here.</EmptyState>
  return (
    <div className="space-y-3 p-4" data-testid="document-activity">
      {bar}
      {!items.length && <p className="rounded-lg border p-4 text-sm text-muted-foreground">No events match these filters.</p>}
      {items.length > 0 && <ol className="divide-y overflow-hidden rounded-lg border">
        {items.map((e) => (
          <li key={e.id} className={cn('flex gap-2.5 px-3 py-2', e.outcome !== 'success' && 'bg-amber-500/[0.04]')} data-testid="document-activity-row" data-action={e.action}>
            <ActorAvatar e={e} size="sm" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-sm leading-snug break-words">{e.summary} <OutcomeBadge e={e} /></p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <span className="font-medium text-foreground/80">{actorName(e)}</span>
                <ViaBadge e={e} drill={false} />
                <EventTime iso={e.ts}>{ago(e.ts)}</EventTime>
                <CoalescedNote e={e} />
              </div>
              <FieldPaths paths={e.changes.length ? e.changes : e.documents.find((d) => d.id.replace(/^drafts\./, '') === docId)?.changes} type={e.docType} schema={p.schema} />
            </div>
            {e.revision && onRevision && <Button size="sm" variant="ghost" className="h-7 shrink-0 self-start px-2 text-xs" onClick={() => onRevision(e.revision!, e)}>Diff</Button>}
          </li>
        ))}
      </ol>}
      {(q.data.total > items.length || more) && (
        <p className="text-xs text-muted-foreground">
          {q.data.total > items.length ? `The latest ${items.length} of ${q.data.total} events. ` : ''}
          {more && <Link className="underline underline-offset-4" to={more}>Open in Activity</Link>}
        </p>
      )}
    </div>
  )
}

function FilterSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="sm" className="h-8 w-auto min-w-0 text-xs" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>{options.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
    </Select>
  )
}
