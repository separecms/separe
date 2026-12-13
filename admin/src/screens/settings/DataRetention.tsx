// TES-517 (B14): Settings › Data retention. Every log and store of the project that deletes by age, in one list:
// how long it keeps data, what happens to older data, and where the data is read. The days are edited here and saved
// where they were (activity, analytics, email, AI, history, client details and preview link settings) through one route, PATCH
// /v1/projects/:pid/retention (agents: update_settings { section: "retention" }). Fixed and per-item values are
// listed with where they are set. Below the list: how revision history is kept and grouped, and the clean-up.
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, Timer } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { EmptyState } from '@/components/app/common'
import { DataTable, type Column } from '@/components/app/data-table'
import { ReadOnlyNotice, SettingsHeader } from './shared'
import { toastError } from '@/lib/toast'
import { RevisionHistoryCard } from './HistoryRetention'
import { SaveBar } from '@/components/app/SaveBar'

export interface RetentionItem {
  id: string; title: string; description: string; days: number | null; kept: string; after: string | null
  editable: boolean; note: string | null; min: number | null; max: number | null; nullable: boolean; setting: string; href: string | null
}
export interface RetentionList { items: RetentionItem[]; keys: string[] }
export const retentionKey = (pid: string) => ['retention', pid] as const

/** A draft value per editable log: a number of days, '' while typing, or null (keep everything). */
type Draft = Record<string, number | '' | null>

export function DataRetentionSettings() {
  const p = useProject()
  const qc = useQueryClient()
  const admin = p.can('admin')
  const q = useQuery({ queryKey: retentionKey(p.pid), queryFn: () => p.papi.get<RetentionList>('/retention'), enabled: admin })
  const [draft, setDraft] = useState<Draft>({})
  const [busy, setBusy] = useState(false)
  useEffect(() => { setDraft({}) }, [q.data])
  const ro = !admin || !!p.project.archivedAt
  const items = q.data?.items
  const value = (i: RetentionItem) => (i.id in draft ? draft[i.id] : i.days)
  const problem = (i: RetentionItem): string | null => {
    const v = value(i)
    if (v === null) return i.nullable ? null : 'Enter a number of days.'
    if (v === '' || !Number.isInteger(v) || v < i.min! || v > i.max!) return `From ${i.min} to ${i.max} days.`
    return null
  }
  const changed = useMemo(() => (items ?? []).filter((i) => i.editable && i.id in draft && draft[i.id] !== i.days), [items, draft])
  const invalid = changed.some((i) => problem(i))
  const save = async () => {
    setBusy(true)
    try {
      const r = await p.papi.send<RetentionList>('/retention', { method: 'PATCH', body: Object.fromEntries(changed.map((i) => [i.id, draft[i.id]])) })
      qc.setQueryData(retentionKey(p.pid), r)
      // The values live in other settings too: refresh the screens that show them.
      await Promise.all([qc.invalidateQueries({ queryKey: qk.project(p.pid) }), qc.invalidateQueries({ queryKey: ['history-retention', p.pid] }), qc.invalidateQueries({ queryKey: ['activity'] }), qc.invalidateQueries({ queryKey: ['analytics'] }), qc.invalidateQueries({ queryKey: ['email'] }), qc.invalidateQueries({ queryKey: ['client-details'] }), qc.invalidateQueries({ queryKey: ['preview-links'] })])
      toast.success('Retention saved')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }

  const columns: Column<RetentionItem>[] = [
    { id: 'log', header: 'Data', cell: (i) => (
      <div className="min-w-0 py-0.5">
        <div className="font-medium">{i.title}</div>
        {/* Phones show the name and the days; the description from a wider table, and what happens to older data under
            it until that has a column of its own. */}
        <div className="hidden text-xs text-muted-foreground @md:block">{i.description}</div>
        {i.after && <div className="mt-1 hidden text-xs text-muted-foreground @md:block @2xl:hidden">{i.after}.</div>}
      </div>
    ) },
    { id: 'kept', header: 'Kept for', width: '11rem', cell: (i) => {
      if (!i.editable || ro) return <div className="py-0.5"><div className="tabular-nums">{i.kept}</div>{i.note && <div className="text-xs text-muted-foreground">{i.note}</div>}</div>
      const v = value(i)
      const err = i.id in draft ? problem(i) : null
      return (
        <div className="space-y-1 py-0.5" data-testid={`retention-${i.id}`}>
          <div className="flex items-center gap-2">
            {i.nullable && <Switch checked={v !== null} onCheckedChange={(on) => setDraft({ ...draft, [i.id]: on ? i.days ?? 90 : null })} aria-label={`Delete old data: ${i.title}`} />}
            {v === null ? <span className="text-sm text-muted-foreground">Everything is kept</span> : (
              <>
                <Input type="number" inputMode="numeric" min={i.min ?? 1} max={i.max ?? undefined} value={v} aria-label={`${i.title}: days kept`} aria-invalid={!!err || undefined}
                  className="h-8 w-16 tabular-nums" onChange={(e) => setDraft({ ...draft, [i.id]: e.target.value === '' ? '' : Math.round(Number(e.target.value)) })} />
                {/* The row with a switch is the widest: on a phone its unit is left to the other rows (and the input's label). */}
                <span className={cn('text-sm text-muted-foreground', i.nullable && 'hidden @md:inline')}>days</span>
              </>
            )}
          </div>
          {err && <p className="text-xs text-destructive" role="alert">{err}</p>}
        </div>
      )
    } },
    { id: 'after', header: 'Older data', showFrom: '2xl', className: 'text-sm text-muted-foreground', cell: (i) => (i.after ? `${i.after}.` : 'Deleted by a daily job.') },
    { id: 'open', header: <span className="sr-only">Open</span>, width: '3rem', align: 'right', cell: (i) => i.href
      ? <Button variant="ghost" size="icon-sm" asChild><Link to={p.to(...i.href.split('/'))} aria-label={`Open ${i.title}`} title={`Open ${i.title}`}><ArrowUpRight /></Link></Button>
      : null },
  ]

  return (
    <div className="space-y-6">
      <SettingsHeader title="Data retention" description="How long this project keeps each log and its history. A daily job deletes what is older. One list for all of them: change the days here." />
      <ReadOnlyNotice hidden="How long each log is kept" />
      {admin && (
        <DataTable label="Data retention" columns={columns} rows={items} rowKey={(i) => i.id} maxHeight={null} hidePager
          loading={q.isLoading} error={q.error} onRetry={() => q.refetch()} rowProps={(i) => ({ 'data-testid': 'retention-row', 'data-id': i.id, className: cn(i.id in draft && draft[i.id] !== i.days && 'bg-muted/40') })}
          empty={<EmptyState icon={Timer} title="Nothing is deleted by age">This project has no logs yet.</EmptyState>} />
      )}
      {/* The Save row of every settings form (General, Media, Websites): under the list, not in the page header. */}
      {!ro && items && <SaveBar dirty={changed.length > 0} saving={busy} disabled={invalid} onSave={save} onReset={() => setDraft({})}
        label={`Save${changed.length ? ` ${changed.length} change${changed.length === 1 ? '' : 's'}` : ''}`} saveTestId="retention-save" />}
      {admin && <RevisionHistoryCard readOnly={ro} />}
    </div>
  )
}
