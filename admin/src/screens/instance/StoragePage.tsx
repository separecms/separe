// TES-587: Server admin › Database & storage › Stored files (TES-825; Server admin › Database & storage › Stored files before). Where the server keeps its files (local disk or S3, from GET /v1/instance/storage) and
// how much every project stores, by source: the media library, comment attachments, form uploads, files of private
// documents (GET /v1/instance/storage/usage). Each project opens on its Media › Attachments. Instance admins only.
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { HardDrive } from 'lucide-react'
import { api } from '@/lib/api'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'
import { EmptyState, PageHeader, SectionCard } from '@/components/app/layout'
import { DataTable, type Column } from '@/components/app/data-table'
import { SourceUsage } from '@/components/media/other-files/SourceUsage'
import { formatBytes, plural } from '@/lib/format'

interface UsageAnswer {
  sources: { id: string; label: string }[]
  total: number
  bySource: Record<string, number>
  projects: { id: string; name: string; organizationId: string; dataset: string; total: number; bySource: Record<string, number> }[]
  /** TES-925: projects in the trash; their files are not in the totals. */ deleted?: { projects: number; bytes: number }
}
interface StorageStatus { media: { kind: 'local' | 's3'; bucket?: string; prefix?: string; endpoint?: string | null; location?: string } }

export function StoragePanel() {
  const usage = useQuery({ queryKey: ['instance', 'storage', 'usage'], queryFn: () => api<UsageAnswer>('/v1/instance/storage/usage') })
  const status = useQuery({ queryKey: ['instance', 'storage'], queryFn: () => api<StorageStatus>('/v1/instance/storage') })
  const u = usage.data
  const columns: Column<UsageAnswer['projects'][number]>[] = [
    { id: 'name', header: 'Project', primary: true, className: 'min-w-40 max-w-60', cell: (p) => <span className="block truncate font-medium" title={p.name}>{p.name}</span> },
    ...(u?.sources ?? []).map((s, i): Column<UsageAnswer['projects'][number]> => ({
      id: s.id, header: s.label, align: 'right', width: '8.5rem', showFrom: (['md', 'lg', 'xl', '2xl', '3xl'] as const)[Math.min(i, 4)],
      className: 'text-muted-foreground tabular-nums', cell: (p) => formatBytes(p.bySource[s.id] ?? 0),
    })),
    { id: 'total', header: 'Total', align: 'right', width: '7rem', className: 'font-medium tabular-nums', cell: (p) => formatBytes(p.total) },
  ]
  const m = status.data?.media
  return (
    <div className="space-y-6" data-testid="instance-storage">
      <PageHeader title="Stored files" description="Every stored file of this server by project and source, as the organizations' storage quotas count them." />
      <SectionCard title={<span className="flex items-center gap-2"><HardDrive className="size-4 text-muted-foreground" />Where files are kept</span>}
        description={m ? (m.kind === 's3' ? <>S3 bucket <span className="font-mono">{m.bucket}</span>{m.prefix ? <> under <span className="font-mono">{m.prefix}</span></> : null}</> : <>Local disk{m.location ? <>: <span className="font-mono break-all">{m.location}</span></> : null}</>) : undefined}>
        {usage.error ? <ErrorState error={usage.error} onRetry={() => usage.refetch()} />
          : !u ? <Skeleton className="h-14" />
          : <div className="space-y-2">
              <p className="text-sm"><span className="font-semibold tabular-nums">{formatBytes(u.total)}</span> <span className="text-muted-foreground">in {u.projects.length} {u.projects.length === 1 ? 'project' : 'projects'}</span></p>
              <SourceUsage rows={u.sources.map((s) => ({ id: s.id, label: s.label, bytes: u.bySource[s.id] ?? 0 }))} />
              {!!u.deleted?.projects && <p className="text-sm text-muted-foreground" data-testid="storage-deleted">{plural(u.deleted.projects, 'deleted project')} {u.deleted.projects === 1 ? 'takes' : 'take'} another {formatBytes(u.deleted.bytes)}. <Link to="/instance/deleted-projects" className="underline underline-offset-4 hover:text-foreground">Deleted projects</Link></p>}
              <p className="text-xs text-muted-foreground">Move every file to another storage with <code className="font-mono">separe-server instance move</code>; orphaned private files are listed in each project's Media › Attachments.</p>
            </div>}
      </SectionCard>
      <DataTable label="Storage by project" testId="instance-storage-projects" rows={u?.projects} rowKey={(p) => p.id} loading={usage.isLoading} error={usage.error} onRetry={() => usage.refetch()}
        rowHref={(p) => `/p/${encodeURIComponent(p.id)}/${encodeURIComponent(p.dataset)}/media?files=other`} rowLabel={(p) => `${p.name}: attachments`} hidePager maxHeight={null}
        empty={<EmptyState icon={HardDrive} title="No projects yet">Projects and their files show here.</EmptyState>} columns={columns} />
    </div>
  )
}

