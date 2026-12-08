// TES-281: the saved versions of an automation. 2026-11-16: the builder's Versions tab (/automations/<id>/versions,
// ?version=<n> selects one; it was a sheet): the version list with who saved it and when, a side-by-side diff of its
// JSON against the working draft or the active version (a unified diff on phones), restore as draft, enable a version.
import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { History, Loader2, Power, RotateCcw } from 'lucide-react'
import { fullDate } from '@/lib/time'
import { useProject } from '@/lib/project'
import { useMediaQuery } from '@/lib/hooks'
import { useVersions, type Automation, type AutomationDefinition, type AutomationVersion } from '@/lib/automations'
import { changedLines, diffLines } from '@/lib/diff'
import { SideBySide, Unified } from '@/components/app/LineDiff'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { EmptyState, ErrorState } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { useProjectMembers } from '@/lib/queries'
import { TimeAgo } from '@/components/app/TimeAgo'

/** The definition as compared: without `ui` (canvas positions are layout, not behaviour). */
export const pretty = (d: AutomationDefinition) => { const { ui: _ui, ...rest } = d; return JSON.stringify(rest, null, 2) }

export function VersionsView({ pid, automation, draft, canWrite, onRestore, onEnable }: {
  pid: string; automation: Automation; draft: AutomationDefinition; canWrite: boolean
  onRestore: (v: AutomationVersion) => void; onEnable: (v: AutomationVersion) => Promise<void>
}) {
  const p = useProject()
  const q = useVersions(pid, automation.id)
  // Who saved a version: a member's name (the API gives their id), else the id (an agent token).
  const members = useProjectMembers(p.pid)
  const who = (id: string) => { const m = members.data?.find((x) => x.id === id); return m?.name || m?.email || id || 'Unknown' }
  const [params, setParams] = useSearchParams()
  const [against, setAgainst] = useState<'draft' | 'active'>('draft')
  const [busy, setBusy] = useState(false)
  const wide = useMediaQuery('(min-width: 640px)')
  const versions = q.data ?? []
  const asked = Number(params.get('version'))
  const current = versions.find((v) => v.version === asked) ?? versions.find((v) => v.version === (automation.activeVersion ?? versions[0]?.version)) ?? versions[0]
  const select = (n: number) => setParams((cur) => { const x = new URLSearchParams(cur); x.set('version', String(n)); return x }, { replace: true })
  const active = versions.find((v) => v.version === automation.activeVersion)
  const base = against === 'active' && active ? active.definition : draft
  const lines = useMemo(() => (current ? diffLines(pretty(current.definition), pretty(base)) : []), [current, base])
  const changes = changedLines(lines)
  const baseLabel = against === 'active' && active ? `Active (v${active.version})` : 'Working draft'

  if (q.error) return <div className="mx-auto w-full max-w-6xl p-3 sm:p-4"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>
  if (q.isLoading) return <div className="mx-auto grid w-full max-w-6xl gap-4 p-3 sm:p-4 md:grid-cols-[16rem_1fr]" aria-busy="true"><Skeleton className="h-64 rounded-xl" /><Skeleton className="h-96 rounded-xl" /></div>
  if (!versions.length) return <div className="mx-auto w-full max-w-6xl p-3 sm:p-4"><EmptyState variant="card" icon={History} title="No versions yet">Save the draft to create the first version. Every save is a version, and runs record the version they used.</EmptyState></div>
  return (
    <div className="mx-auto grid w-full max-w-6xl items-start gap-4 p-3 sm:p-4 md:grid-cols-[16rem_minmax(0,1fr)]" data-testid="versions-view">
      <section className="min-w-0 overflow-hidden rounded-xl border bg-card" aria-labelledby="versions-h">
        <h2 id="versions-h" className="border-b px-3 py-2.5 text-sm font-semibold">Versions <span className="font-normal text-muted-foreground tabular-nums">{versions.length}</span></h2>
        <ul className="max-h-56 divide-y overflow-y-auto md:max-h-[70svh]" aria-label="Versions">
          {versions.map((v) => {
            const on = current?.version === v.version
            return (
              <li key={v.version}>
                <button type="button" onClick={() => select(v.version)} aria-current={on || undefined} data-testid="version-row" data-version={v.version}
                  className={cn('flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left text-sm outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset', on && 'bg-accent')}>
                  <span className="flex items-center gap-1.5 font-medium">v{v.version}
                    {v.version === automation.activeVersion && <Badge className="h-4 px-1 text-[10px]">Active</Badge>}
                    {v.version === automation.draftVersion && <Badge variant="secondary" className="h-4 px-1 text-[10px]">Draft</Badge>}
                  </span>
                  <span className="max-w-full truncate text-xs text-muted-foreground"><TimeAgo date={v.savedAt} /> · {who(v.savedBy)}</span>
                </button>
              </li>
            )
          })}
        </ul>
      </section>
      {current && (
        <section className="min-w-0 overflow-hidden rounded-xl border bg-card" aria-label={`Version ${current.version}`} data-testid="version-detail" data-version={current.version}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold">v{current.version} compared with {baseLabel.toLowerCase()}</h2>
              <p className="text-xs text-muted-foreground">Saved {fullDate(current.savedAt)} by {who(current.savedBy)} · <span data-testid="version-changes">{changes ? `${changes} changed line${changes === 1 ? '' : 's'}` : 'No differences'}</span></p>
            </div>
            <ToggleGroup type="single" size="sm" variant="outline" value={against} onValueChange={(v) => v && setAgainst(v as 'draft' | 'active')} aria-label="Compare with">
              <ToggleGroupItem value="draft">Working draft</ToggleGroupItem>
              <ToggleGroupItem value="active" disabled={!active}>Active</ToggleGroupItem>
            </ToggleGroup>
            {canWrite && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => onRestore(current)} data-testid="restore-version"><RotateCcw />Restore as draft</Button>
                {current.version !== automation.activeVersion && <Button size="sm" variant="outline" disabled={busy} onClick={async () => { setBusy(true); try { await onEnable(current) } finally { setBusy(false) } }}>{busy ? <Loader2 className="animate-spin" /> : <Power />}Enable v{current.version}</Button>}
              </div>
            )}
          </div>
          {wide ? <SideBySide lines={lines} left={`v${current.version}`} right={baseLabel} testId="version-diff" /> : <Unified lines={lines} left={`v${current.version}`} testId="version-diff" />}
        </section>
      )}
    </div>
  )
}
