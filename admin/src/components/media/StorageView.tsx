// RR: Media › Storage. How much space the library takes and where it goes: totals, storage by kind, growth per month,
// the largest files, unused files (and those of them that are public) and images without alt text (each with a link to the library filter), the
// project's datasets, the organization quota and (instance admins) the image transform cache. One request
// (GET /assets/:dataset/stats) under qk.assets, so uploads, edits and live media events refresh it.
import { useMemo, useState } from 'react'
import { ArrowRight, Files, HardDrive, ImageOff, Sparkles, Trash2, UploadCloud } from 'lucide-react'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { DataTable, type Column } from '@/components/app/data-table'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { EmptyState, ErrorState } from '@/components/app/common'
import { TimeChart } from '@/screens/analytics/charts'
import { Kpi, Panel } from '@/screens/analytics/shared'
import { ASSET_KINDS, useMediaStats, type AssetKind, type Bucket, type LargestFile, type MediaFilters, type MediaStats } from './api'
import { AssetVisual, KIND_ICONS, KIND_LABELS, KIND_PLURAL, checker } from './shared'
import { SourceUsage } from './other-files/SourceUsage' // TES-587
import { useSourceUsage } from './other-files/api'
import { formatBytes } from '@/lib/format'
import { formatDate } from '@/lib/time'

const files = (n: number) => `${n.toLocaleString('en')} ${n === 1 ? 'file' : 'files'}`
const pct = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0)

// Categorical colors per kind (reference palette, light / dark), in a fixed order so a kind keeps its color.
const KIND_COLOR: Record<AssetKind, string> = {
  image: 'bg-[#2a78d6] dark:bg-[#3987e5]',
  vector: 'bg-[#6250d6] dark:bg-[#9085e9]',
  pdf: 'bg-[#eb6834] dark:bg-[#d95926]',
  document: 'bg-[#1baf7a] dark:bg-[#199e70]',
  video: 'bg-[#d03b3b] dark:bg-[#e05555]',
  audio: 'bg-[#fab219] dark:bg-[#fab219]',
  archive: 'bg-[#8a6d3b] dark:bg-[#b08d57]',
  other: 'bg-[#8b8b8b] dark:bg-[#9a9a9a]',
}
const NOUN: Record<AssetKind, [string, string]> = {
  image: ['image', 'images'], vector: ['vector', 'vectors'], pdf: ['PDF', 'PDFs'], document: ['document', 'documents'], video: ['video', 'videos'],
  audio: ['audio file', 'audio files'], archive: ['archive', 'archives'], other: ['other file', 'other files'],
}
const kindCount = (k: AssetKind, n: number) => `${n.toLocaleString('en')} ${NOUN[k][n === 1 ? 0 : 1]}`
const GROWTH_COLOR = { light: '#2a78d6', dark: '#3987e5' }

export function StorageView({ onShow, onOpen, onUpload }: {
  /** Open the library with these filters (unused files, missing alt text). */
  onShow: (patch: Partial<MediaFilters>) => void
  /** Open an asset's details. */
  onOpen: (id: string) => void
  onUpload?: () => void
}) {
  const stats = useMediaStats()
  if (stats.error) return <ErrorState error={stats.error} onRetry={() => stats.refetch()} />
  if (stats.isLoading || !stats.data) return <StorageSkeleton />
  const s = stats.data
  if (s.totals.count === 0) {
    return (
      <EmptyState icon={UploadCloud} title="No files yet" variant="card" className="py-16" action={onUpload && <Button onClick={onUpload}><UploadCloud />Upload files</Button>}>
        The storage overview fills in as you upload images, PDFs, documents, video and audio.
      </EmptyState>
    )
  }
  return (
    <div className="space-y-4" data-testid="media-storage" aria-busy={stats.isFetching}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Storage used" icon={<HardDrive className="size-3.5" />} value={<span className="tabular-nums" data-testid="storage-total">{formatBytes(s.totals.bytes)}</span>} sub={<span>{files(s.totals.count)} in {s.dataset}</span>} />
        <Kpi label="Files" icon={<Files className="size-3.5" />} value={<span className="tabular-nums">{s.totals.count.toLocaleString('en')}</span>}
          sub={<span className="truncate">{topKinds(s.byKind)}</span>} />
        <Kpi label="Unused files" icon={<Trash2 className="size-3.5" />} value={<span className="tabular-nums" data-testid="storage-unused">{s.unused.count.toLocaleString('en')}</span>}
          sub={s.unused.count ? <ShowLink label={`${formatBytes(s.unused.bytes)} · Show`} aria={`Show ${files(s.unused.count)} not used anywhere`} onClick={() => onShow({ usage: 'unused' })} testId="storage-show-unused" /> : <span>Every file is used</span>} />
        <Kpi label="Images without alt text" icon={<ImageOff className="size-3.5" />} value={<span className="tabular-nums" data-testid="storage-missing-alt">{s.missingAlt.count.toLocaleString('en')}</span>}
          sub={s.missingAlt.count ? <ShowLink label={`of ${s.missingAlt.images.toLocaleString('en')} · Show`} aria={`Show ${s.missingAlt.count} images without alt text`} onClick={() => onShow({ alt: 'missing' })} testId="storage-show-missing-alt" />
            : <span>{s.missingAlt.images ? 'Every image has alt text' : 'No images'}</span>} />
      </div>

      {s.quota && <QuotaBar quota={s.quota} />}

      <div className="grid gap-4 lg:grid-cols-5">
        <Panel title="Storage by kind" description="Share of this dataset's storage" className="lg:col-span-2"><KindBreakdown byKind={s.byKind} total={s.totals} /></Panel>
        <Growth stats={s} className="lg:col-span-3" />
      </div>

      <Panel title="Largest files" description="The files that take the most space. Open one to see where it is used, replace or optimize it.">
        <LargestTable rows={s.largest} onOpen={onOpen} />
      </Panel>

      {s.unusedPublic && s.unusedPublic.count > 0 && (
        <Panel title="Public and not used anywhere" description={`${files(s.unusedPublic.count)}, ${formatBytes(s.unusedPublic.bytes)}. No document uses them, and anyone with the address can open them. Check other websites and emails before you delete one or make it private.`}
          actions={<Button variant="outline" size="sm" onClick={() => onShow({ usage: 'unused', visibility: 'public' })} aria-label={`Show ${files(s.unusedPublic.count)} that are public and not used anywhere`} data-testid="storage-show-unused-public">Show all</Button>}>
          <LargestTable rows={s.unusedPublic.files} onOpen={onOpen} label="Public files not used anywhere" testId="storage-unused-public" used={false} />
        </Panel>
      )}

      <ProjectPanel stats={s} />
      <SourcesPanel />
    </div>
  )
}

function topKinds(byKind: Record<AssetKind, Bucket>): string {
  return ASSET_KINDS.filter((k) => byKind[k].count > 0).sort((a, b) => byKind[b].count - byKind[a].count).slice(0, 3)
    .map((k) => kindCount(k, byKind[k].count)).join(' · ')
}

function ShowLink({ label, aria, onClick, testId }: { label: string; aria: string; onClick: () => void; testId: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={aria} data-testid={testId}
      className="inline-flex items-center gap-1 rounded-sm font-medium text-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50">
      {label}<ArrowRight className="size-3" aria-hidden />
    </button>
  )
}

function KindBreakdown({ byKind, total }: { byKind: Record<AssetKind, Bucket>; total: Bucket }) {
  const kinds = ASSET_KINDS.filter((k) => byKind[k].count > 0).sort((a, b) => byKind[b].bytes - byKind[a].bytes)
  return (
    <div className="space-y-4">
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted" role="img" aria-label={`Storage by kind: ${kinds.map((k) => `${KIND_PLURAL[k]} ${Math.round(pct(byKind[k].bytes, total.bytes))}%`).join(', ')}`}>
        {kinds.map((k) => <div key={k} className={cn('h-full border-r border-card last:border-r-0', KIND_COLOR[k])} style={{ width: `${pct(byKind[k].bytes, total.bytes)}%` }} />)}
      </div>
      <ul className="space-y-2 text-sm" data-testid="storage-kinds">
        {kinds.map((k) => {
          const Icon = KIND_ICONS[k]
          return (
            <li key={k} className="flex items-center gap-2">
              <span className={cn('size-2.5 shrink-0 rounded-[3px]', KIND_COLOR[k])} aria-hidden />
              <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{KIND_PLURAL[k]} <span className="text-muted-foreground tabular-nums">· {files(byKind[k].count)}</span></span>
              <span className="shrink-0 tabular-nums">{formatBytes(byKind[k].bytes)}</span>
              <span className="w-10 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{Math.round(pct(byKind[k].bytes, total.bytes))}%</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

const monthStart = (m: string) => { const [y, mo] = m.split('-').map(Number); return Date.UTC(y, mo - 1, 1) }
const monthLabel = (t: number, long: boolean) => formatDate(t, { month: 'short', ...(long ? { year: 'numeric' } : {}), timeZone: 'UTC' })

function Growth({ stats, className }: { stats: MediaStats; className?: string }) {
  const [mode, setMode] = useState<'total' | 'added'>('total')
  const data = useMemo(() => stats.growth.series.map((m) => ({ t: monthStart(m.month), total: m.totalBytes, added: m.bytes, files: m.count })), [stats])
  const added = stats.growth.series.reduce((n, m) => n + m.bytes, 0)
  const addedFiles = stats.growth.series.reduce((n, m) => n + m.count, 0)
  return (
    <Panel title="Growth" className={className}
      description={`${formatBytes(added)} in ${files(addedFiles)} uploaded in the last ${stats.growth.months} months. Deleted files are not counted.`}
      actions={
        <ToggleGroup type="single" variant="outline" size="sm" value={mode} onValueChange={(v) => v && setMode(v as 'total' | 'added')} aria-label="Growth chart">
          <ToggleGroupItem value="total" className="px-2.5 text-xs">Total</ToggleGroupItem>
          <ToggleGroupItem value="added" className="px-2.5 text-xs">Added</ToggleGroupItem>
        </ToggleGroup>
      }>
      <TimeChart data={data} interval={30 * 86400} kind={mode === 'total' ? 'area' : 'bar'} height={200} timeFormat={monthLabel}
        series={[mode === 'total' ? { key: 'total', label: 'Storage', color: GROWTH_COLOR } : { key: 'added', label: 'Added', color: GROWTH_COLOR }]}
        yFormat={formatBytes} axisFormat={axisBytes} label={mode === 'total' ? 'Storage at the end of each month' : 'Storage added per month'} />
    </Panel>
  )
}

/** Whole numbers on the axis ("95 MB"), so a label fits the axis on one line; the tooltip keeps the exact size. */
const axisBytes = (v: number) => formatBytes(v).replace(/\d+\.\d+/, (n) => String(Math.round(Number(n))))

function LargestTable({ rows, onOpen, label = 'Largest files', testId = 'storage-largest', used = true }: { rows: LargestFile[]; onOpen: (id: string) => void; label?: string; testId?: string; /** Show how many documents use each file. */ used?: boolean }) {
  const p = useProject()
  const canWrite = p.can('assets:write')
  return (
    <DataTable label={label} testId={testId} className="-mx-4 -mb-4 border-t" flush maxHeight={null} hidePager rows={rows} rowKey={(r) => r._id}
      columns={[
        { id: 'file', header: 'File', className: 'max-w-0 pl-4', headerClassName: 'pl-4', cell: (r) => {
          const name = r.title || r.originalFilename || r._id
          const asset = { _id: r._id, _type: r._type, url: r.url, mimeType: r.mimeType, extension: r.extension ?? '', kind: r.kind, metadata: r.thumbnail ? { thumbnail: { url: r.thumbnail, width: 0, height: 0 } } : undefined } as never
          return (
            <button type="button" onClick={() => onOpen(r._id)} className="flex w-full min-w-0 items-center gap-3 rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50" aria-label={`Open ${name}, ${formatBytes(r.size)}`}>
              <span className={cn('flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md border [&_svg]:size-4', checker)}><AssetVisual asset={asset} size={80} iconClassName="[&>span]:hidden" /></span>
              <span className="min-w-0">
                <span className="block truncate font-medium">{name}</span>
                <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="truncate @2xl:hidden">{KIND_LABELS[r.kind]}{r.usageCount || !used ? '' : ' · unused'}</span>
                  <span className="hidden truncate @2xl:inline">{r.usageCount || !used ? '' : 'Not used anywhere'}</span>
                  {r.optimizable && canWrite && (
                    <Tooltip>
                      <TooltipTrigger asChild><Badge variant="outline" className="h-4 gap-0.5 px-1 text-[10px]" data-testid="storage-optimizable"><Sparkles className="size-2.5" aria-hidden />Optimize</Badge></TooltipTrigger>
                      <TooltipContent>Stored before resizing on upload: Optimize in its details makes it smaller.</TooltipContent>
                    </Tooltip>
                  )}
                </span>
              </span>
            </button>
          )
        } },
        { id: 'kind', header: 'Kind', width: '6rem', showFrom: '2xl', className: 'text-muted-foreground', cell: (r) => KIND_LABELS[r.kind] },
        { id: 'dimensions', header: 'Dimensions', width: '8rem', showFrom: '3xl', className: 'text-muted-foreground tabular-nums', cell: (r) => (r.dimensions ? `${r.dimensions.width} × ${r.dimensions.height}` : '—') },
        { id: 'size', header: 'Size', width: '6rem', align: 'right', className: 'tabular-nums', cell: (r) => formatBytes(r.size) },
        ...(!used ? [] : [{ id: 'used', header: 'Used by', width: '6rem', align: 'right', showFrom: 'lg', className: 'pr-4 tabular-nums', headerClassName: 'pr-4', cell: (r) => <span className={cn(!r.usageCount && 'text-muted-foreground')}>{r.usageCount ? `${r.usageCount} ${r.usageCount === 1 ? 'doc' : 'docs'}` : '—'}</span> } as Column<LargestFile>]),
      ] satisfies Column<LargestFile>[]} />
  )
}

function QuotaBar({ quota }: { quota: { limit: number; used: number } }) {
  const share = Math.min(100, pct(quota.used, quota.limit))
  const tone = share >= 95 ? 'bg-[#d03b3b]' : share >= 80 ? 'bg-[#fab219]' : 'bg-[#2a78d6] dark:bg-[#3987e5]'
  return (
    <section className="rounded-xl border bg-card p-4" data-testid="storage-quota" aria-label="Organization storage quota">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
        <h2 className="font-semibold">Organization storage</h2>
        <span className="tabular-nums text-muted-foreground"><span className="font-medium text-foreground">{formatBytes(quota.used)}</span> of {formatBytes(quota.limit)} · {Math.round(share)}%</span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Organization storage used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share)}>
        <div className={cn('h-full rounded-full', tone)} style={{ width: `${share}%` }} />
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Every project of the organization counts. Uploads are refused once the quota is reached.</p>
    </section>
  )
}

function ProjectPanel({ stats }: { stats: MediaStats }) {
  const { project, transformCache } = stats
  if (project.datasets.length < 2 && !transformCache) return null
  return (
    <Panel title="Project storage" description={project.datasets.length > 1 ? 'Datasets share files: a file in several datasets is stored once.' : undefined}>
      <ul className="space-y-2 text-sm" data-testid="storage-datasets">
        {project.datasets.length > 1 && project.datasets.map((d) => (
          <li key={d.name} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-mono text-xs">{d.name}{d.name === stats.dataset && <span className="ml-1.5 font-sans text-muted-foreground">(this dataset)</span>}</span>
            <span className="shrink-0 text-muted-foreground tabular-nums">{files(d.count)}</span>
            <span className="w-20 shrink-0 text-right tabular-nums">{formatBytes(d.bytes)}</span>
          </li>
        ))}
        {project.datasets.length > 1 && (
          <li className="flex items-center gap-2 border-t pt-2 font-medium">
            <span className="min-w-0 flex-1">Stored for the project</span>
            <span className="shrink-0 text-muted-foreground tabular-nums">{files(project.count)}</span>
            <span className="w-20 shrink-0 text-right tabular-nums" data-testid="storage-project-total">{formatBytes(project.bytes)}</span>
          </li>
        )}
        {transformCache && (
          <li className={cn('flex flex-wrap items-center gap-x-2 text-muted-foreground', project.datasets.length > 1 && 'border-t pt-2')} data-testid="storage-transform-cache">
            <span className="min-w-0 flex-1">Image transform cache (whole server, instance admins only)</span>
            <span className="shrink-0 tabular-nums">{formatBytes(transformCache.bytes)} of {formatBytes(transformCache.maxBytes)}</span>
          </li>
        )}
      </ul>
    </Panel>
  )
}

function StorageSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading the storage overview">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Kpi key={i} label=" " value="" loading />)}</div>
      <div className="grid gap-4 lg:grid-cols-5"><Skeleton className="h-64 rounded-xl lg:col-span-2" /><Skeleton className="h-64 rounded-xl lg:col-span-3" /></div>
      <Skeleton className="h-80 rounded-xl" />
    </div>
  )
}

/** TES-587: the project's storage by source (the library, comment attachments, form uploads, private files), for people with files:manage. */
function SourcesPanel() {
  const p = useProject()
  const q = useSourceUsage(p.can('files:manage'))
  if (!p.can('files:manage') || q.error) return null
  return (
    <Panel title="Storage by source" description="Every stored file of this project, as the organization's storage quota counts it: the library and the files outside it (Media › Attachments).">
      {q.data ? <SourceUsage rows={q.data.bySource} /> : <Skeleton className="h-12" />}
    </Panel>
  )
}
