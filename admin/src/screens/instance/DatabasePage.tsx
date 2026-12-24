// Server admin › Database & storage (2026-11-16): a read-only dashboard of the instance's databases, for instance admins.
//   /instance/database              Overview: engine and version, size by area, the database files and settings, health
//                                   facts, sizes by table, files on disk and quick links
//   /instance/database/maintenance  optimize, check, vacuum and reindex (DatabaseMaintenance.tsx, TES-460)
//   /instance/database/files        TES-825: the stored files of every project (StoragePage.tsx, TES-587; /instance/storage before)
// TES-642: no table browser and no row preview: rows are read with sqlite3 or psql on the server.
// Data: GET /v1/instance/database (lib/database.ts). Agents: MCP get_instance_status { part: "database" }, call_api POST /v1/instance/database/maintenance.
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  ArrowRight, ArrowUpRight, CircleAlert, CircleCheck, CircleMinus, Database, DatabaseBackup, Download, FileText, FolderTree, HardDrive, Layers,
  Loader2, Play, RefreshCw, Server, Stethoscope, Table2, Wrench, type LucideIcon,
} from 'lucide-react'
import { count, databaseApi, dbKeys, percent, uptime, useDatabaseOverview, type AnalyticsStatus, type Overview, type DatabaseInfo } from '@/lib/database'
import { backupsApi } from '@/lib/backups'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState, PageHeader, SectionCard } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { DatabaseMaintenance } from './DatabaseMaintenance'
import { StoragePanel } from './StoragePage'
import { useAdminSub } from './nav'
import { toastError } from '@/lib/toast'
import { formatBytes } from '@/lib/format'
import { TimeAgo } from '@/components/app/TimeAgo'

/** Server admin › Database & storage: the overview, Maintenance or Stored files, from the URL. */
export function DatabasePanel() {
  const sub = useAdminSub()
  if (sub === 'maintenance') return <DatabaseMaintenance />
  if (sub === 'files') return <StoragePanel />
  return <DatabaseOverview />
}

/** Re-measure now (the server measures at most every few seconds). */
function useRefreshDatabase() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => databaseApi.overview(true),
    onSuccess: (o) => { qc.setQueryData(dbKeys.overview, o) },
    onError: (e) => { toastError(e) },
  })
}

function MeasuredLine({ at, ms, className }: { at?: string; ms?: number; className?: string }) {
  if (!at) return <Skeleton className={cn('h-4 w-56', className)} />
  return (
    <p className={cn('text-xs text-muted-foreground', className)} aria-live="polite" data-testid="db-measured">
      Measured <TimeAgo date={at} />{ms !== undefined ? ` in ${ms} ms` : ''}. Measurements are reused for a minute.
    </p>
  )
}

// The size-by-area bar: the five largest areas in the chart colours, the rest as Other.
const SWATCH = ['bg-chart-1', 'bg-chart-2', 'bg-chart-3', 'bg-chart-4', 'bg-chart-5']
const OTHER = 'bg-muted-foreground/35'

function DatabaseOverview() {
  const q = useDatabaseOverview()
  const refresh = useRefreshDatabase()
  const o = q.data
  return (
    <>
      <PageHeader title="Database" description="Statistics of this server's databases: the engine, where the data lives, and sizes by area and by table. Maintenance has its own page."
        actions={<Button variant="outline" onClick={() => refresh.mutate()} disabled={refresh.isPending || !o} data-testid="db-refresh"><RefreshCw className={cn(refresh.isPending && 'animate-spin')} />Measure again</Button>} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !o ? <OverviewSkeleton /> : (
        <div className="space-y-6" data-testid="db-overview" data-engine={o.engine}>
          <MeasuredLine at={o.measuredAt} ms={o.measureMs} className="-mt-3" />
          <StatCards o={o} />
          <AreaBar o={o} />
          <div className="grid gap-6 lg:grid-cols-2">
            <DatabasesCard o={o} />
            <HealthCard o={o} />
          </div>
          <TableSizes o={o} />
          <div className="grid gap-6 lg:grid-cols-2">
            <DiskCard o={o} />
            <QuickLinks o={o} />
          </div>
        </div>
      )}
    </>
  )
}

function OverviewSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading the database statistics" data-testid="db-loading">
      <Skeleton className="h-4 w-64" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 rounded-xl" />)}</div>
      <Skeleton className="h-40 rounded-xl" />
      <div className="grid gap-6 lg:grid-cols-2"><Skeleton className="h-72 rounded-xl" /><Skeleton className="h-72 rounded-xl" /></div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ stat cards

function Stat({ icon: Icon, label, value, sub, testId }: { icon: LucideIcon; label: string; value: ReactNode; sub?: ReactNode; testId: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border bg-card p-4" data-testid={testId}>
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground"><Icon className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{label}</span></div>
      <div className="truncate text-xl font-semibold tabular-nums sm:text-2xl" data-testid={`${testId}-value`}>{value}</div>
      {sub && <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{sub}</div>}
    </div>
  )
}

const Approx = ({ c }: { c: { rows: number; exact: boolean } | null | undefined }) => !c ? <>—</> : <>{c.exact ? '' : '≈ '}{count(c.rows)}</>

function StatCards({ o }: { o: Overview }) {
  const tables = o.databases.reduce((n, d) => n + d.tables, 0)
  const where = o.location.kind === 'postgres' ? `${o.location.host ?? 'local socket'} · ${o.location.database ?? ''} · schema ${o.location.schema}` : 'One file in the data directory'
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat icon={Server} label="Engine" value={o.engineVersion.split(' ')[0]} sub={<><span className="tabular-nums">{o.engineVersion.split(' ').slice(1).join(' ').split(' (')[0]}</span> · {where}</>} testId="db-stat-engine" />
      <Stat icon={HardDrive} label="Database size" value={formatBytes(o.bytes.databases)}
        sub={<>{count(tables)} tables in {o.databases.filter((d) => d.exists).length} database{o.databases.filter((d) => d.exists).length === 1 ? '' : 's'}{o.bytes.postgresDatabase ? ` · whole Postgres database ${formatBytes(o.bytes.postgresDatabase)}` : ''}</>} testId="db-stat-size" />
      <Stat icon={FileText} label="Documents" value={<Approx c={o.totals.documents} />}
        sub={<>{o.totals.revisions ? <><Approx c={o.totals.revisions} /> revisions · </> : ''}{count(o.totals.projects?.rows)} project{o.totals.projects?.rows === 1 ? '' : 's'} · {count(o.totals.users?.rows)} user{o.totals.users?.rows === 1 ? '' : 's'}</>} testId="db-stat-documents" />
      <Stat icon={Layers} label="Media" value={o.media.kind === 'local' ? formatBytes(o.media.bytes) : 'S3'}
        sub={<>{o.totals.assets ? `${count(o.totals.assets.rows)} asset${o.totals.assets.rows === 1 ? '' : 's'} (${formatBytes(o.totals.assets.bytes)})` : ''}{o.media.kind === 's3' ? ` · ${o.media.bucket}${o.media.prefix ? `/${o.media.prefix}` : ''}` : o.media.truncated ? ' · more files than counted' : ''}</>} testId="db-stat-media" />
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ size by area

function AreaBar({ o }: { o: Overview }) {
  const top = o.areas.filter((a) => a.bytes > 0).slice(0, 5)
  const rest = o.areas.filter((a) => !top.includes(a))
  const restBytes = rest.reduce((n, a) => n + a.bytes, 0)
  const total = o.areas.reduce((n, a) => n + a.bytes, 0)
  const segments = [...top.map((a, i) => ({ key: a.id, label: a.label, bytes: a.bytes, share: a.share, cls: SWATCH[i] })), ...(restBytes ? [{ key: 'rest', label: 'Other areas', bytes: restBytes, share: total ? restBytes / total : 0, cls: OTHER }] : [])]
  return (
    <SectionCard title="Size by area" description={<>Tables and their indexes, {formatBytes(total)} in all. Each table belongs to the part of Separe that owns it.</>}>
      {total === 0 ? <p className="text-sm text-muted-foreground">No table has data yet.</p> : (
        <div className="space-y-4" data-testid="db-areas">
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted" role="img" aria-label={`Size by area: ${segments.map((s) => `${s.label} ${percent(s.share)}`).join(', ')}`}>
            {segments.map((s) => <div key={s.key} className={cn('h-full min-w-0.5 border-r border-card last:border-r-0', s.cls)} style={{ width: `${Math.max(s.share * 100, 0.4)}%` }} title={`${s.label}: ${formatBytes(s.bytes)} (${percent(s.share)})`} />)}
          </div>
          <ul className="grid gap-x-6 gap-y-1 sm:grid-cols-2 lg:grid-cols-3" aria-label="Areas">
            {o.areas.map((a) => {
              const i = top.indexOf(a)
              return (
                <li key={a.id} data-area={a.id} title={a.description} className="flex items-center gap-2 py-1 text-sm">
                  <span className={cn('size-2.5 shrink-0 rounded-[3px]', i >= 0 ? SWATCH[i] : OTHER)} aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{a.label}<span className="text-muted-foreground"> · {a.tables} table{a.tables === 1 ? '' : 's'}</span></span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">{formatBytes(a.bytes)} · {percent(a.share)}</span>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </SectionCard>
  )
}

// ------------------------------------------------------------------------------------------------ databases

function Row({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-4 py-1.5 text-sm">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className={cn('min-w-0 text-right [overflow-wrap:anywhere]', mono && 'font-mono text-xs')}>{children}</dd>
    </div>
  )
}

function DatabasesCard({ o }: { o: Overview }) {
  return (
    <SectionCard title={<span className="flex items-center gap-2"><Database className="size-4 text-muted-foreground" aria-hidden />Databases</span>}
      description="Where this server keeps its data.">
      <div className="space-y-5 divide-y" data-testid="db-databases">
        {o.engine === 'postgres' && o.location.kind === 'postgres' && <PostgresBlock o={o} />}
        {o.databases.map((d) => <DatabaseBlock key={d.id} d={d} analytics={d.id === 'analytics' ? o.analytics : undefined} />)}
      </div>
    </SectionCard>
  )
}

function PostgresBlock({ o }: { o: Overview }) {
  if (o.location.kind !== 'postgres') return null
  const pg = o.postgres
  const l = o.location
  return (
    <div className="space-y-2 pb-5" data-testid="db-postgres">
      <div className="flex flex-wrap items-center gap-2"><span className="text-sm font-medium">Postgres server</span>{pg && <Badge variant="secondary" className="font-normal">{pg.version.split(' ')[0]}</Badge>}</div>
      <dl className="divide-y">
        <Row label="Connection" mono>{l.url}</Row>
        <Row label="Database · schema">{l.database} · {l.schema}</Row>
        <Row label="User">{l.user ?? '—'}{l.ssl ? ` · sslmode ${l.ssl}` : ''}</Row>
        {pg ? <>
          <Row label="Whole database">{formatBytes(pg.databaseBytes)} <span className="text-muted-foreground">(this schema {formatBytes(pg.schemaBytes)})</span></Row>
          <Row label="Connections">{pg.connections.total} of {pg.connections.max} <span className="text-muted-foreground">({pg.connections.active} active{pg.connections.idleInTransaction ? `, ${pg.connections.idleInTransaction} idle in a transaction` : ''})</span></Row>
          <Row label="Cache hit ratio">{pg.cacheHitRatio === null ? '—' : `${(pg.cacheHitRatio * 100).toFixed(1)}%`}</Row>
          <Row label="Uptime">{uptime(pg.uptimeSeconds)}</Row>
          <Row label="Settings">shared_buffers {pg.settings.sharedBuffers} · autovacuum {pg.settings.autovacuum} · checksums {pg.settings.dataChecksums}</Row>
        </> : <p className="py-2 text-sm text-destructive">{o.postgresError ?? 'The server statistics could not be read.'}</p>}
      </dl>
    </div>
  )
}

/** What is missing of the analytics since the server started, or null. */
const lostText = (a: AnalyticsStatus) => (a.lost.requests || a.lost.logRows ? `${count(a.lost.requests)} requests are missing from the charts and ${count(a.lost.logRows)} from the request log since the server started.` : null)

/** TES-995: where the analytics are is a setting of the server; the command changes it. */
function AnalyticsPlace({ a }: { a: AnalyticsStatus }) {
  return (
    <p className="pb-3 text-xs text-muted-foreground" data-testid="db-analytics-place">
      {a.kind === 'postgres' ? 'Server backups do not contain it. ' : ''}To move the analytics {a.kind === 'postgres' ? 'to another database' : 'to Postgres'}, run <code className="font-mono">separe-server analytics setup</code> on the server (<Link to="/help/self-hosting/analytics#keep-the-analytics-in-postgres" className="underline underline-offset-2">how</Link>).
    </p>
  )
}

function DatabaseBlock({ d, analytics }: { d: DatabaseInfo; analytics?: AnalyticsStatus }) {
  const s = d.sqlite
  return (
    <div className="space-y-2 pt-5 first:pt-0" data-testid={`db-database-${d.id}`} data-exists={d.exists}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{d.label}</span>
        <Badge variant="outline" className="font-normal">{d.engine === 'postgres' ? 'Postgres schema' : 'SQLite'}</Badge>
        {d.exists && !d.error && <span className="ml-auto text-sm tabular-nums">{formatBytes(d.bytes)}</span>}
      </div>
      <p className="text-xs text-muted-foreground">{d.role}</p>
      {!d.exists ? <p className="text-sm text-muted-foreground">Not created yet: the server creates it when it first needs it.</p> : (
        <dl className="divide-y">
          {d.files.map((f) => <Row key={f.name} label={f.role === 'database' ? 'File' : f.role === 'wal' ? 'Write-ahead log' : 'Shared memory'} mono><span title={f.path}>{f.name}</span> <span className="font-sans text-muted-foreground">{formatBytes(f.bytes)}</span></Row>)}
          {d.location && <Row label="Location" mono>{d.location}</Row>}
          {!d.error && <>
            <Row label="Tables">{count(d.tables)} · {count(d.rows)} rows</Row>
            <Row label="Data · indexes">{formatBytes(d.dataBytes)} · {formatBytes(d.indexBytes)}</Row>
          </>}
          {s && <>
            <Row label="Pages">{count(s.pageCount)} × {formatBytes(s.pageSize)}{s.freelistCount ? <span className="text-muted-foreground"> · {count(s.freelistCount)} free ({formatBytes(s.freeBytes)})</span> : ''}</Row>
            <Row label="Journal · auto-vacuum">{s.journalMode.toUpperCase()} · {s.autoVacuum}</Row>
            {s.foreignKeys !== undefined && <Row label="Foreign keys · synchronous">{s.foreignKeys ? 'on' : 'off'} · {s.synchronous}</Row>}
          </>}
          {d.error && <p className="py-2 text-sm text-destructive">Could not measure: {d.error}</p>}
        </dl>
      )}
      {analytics && <AnalyticsPlace a={analytics} />}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ health

type Tone = 'ok' | 'warn' | 'fail' | 'info'
const TONE_ICON: Record<Tone, LucideIcon> = { ok: CircleCheck, warn: CircleAlert, fail: CircleAlert, info: CircleMinus }
const TONE_CLASS: Record<Tone, string> = { ok: 'text-emerald-600 dark:text-emerald-400', warn: 'text-amber-600 dark:text-amber-400', fail: 'text-destructive', info: 'text-muted-foreground' }
const TONE_LABEL: Record<Tone, string> = { ok: 'OK', warn: 'Warning', fail: 'Problem', info: 'Note' }

function Fact({ tone, title, children, id }: { tone: Tone; title: string; children: ReactNode; id: string }) {
  const Icon = TONE_ICON[tone]
  return (
    <li className="flex items-start gap-3 py-2.5" data-fact={id} data-tone={tone}>
      <Icon className={cn('mt-0.5 size-4 shrink-0', TONE_CLASS[tone])} aria-label={TONE_LABEL[tone]} />
      <div className="min-w-0 flex-1"><div className="text-sm font-medium">{title}</div><div className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{children}</div></div>
    </li>
  )
}

function HealthCard({ o }: { o: Overview }) {
  const main = o.databases[0]
  const s = main.sqlite
  const wal = main.files.find((f) => f.role === 'wal')
  const integ = o.backups.integrity
  const m = o.migrations
  const pg = o.postgres
  const freeShare = s && s.pageCount ? s.freelistCount / s.pageCount : 0
  const diskShare = o.disk ? o.disk.freeBytes / o.disk.totalBytes : null
  return (
    <SectionCard title={<span className="flex items-center gap-2"><Stethoscope className="size-4 text-muted-foreground" aria-hidden />Health</span>}
      description="What the numbers say. Maintenance fixes most of it."
      actions={<Button variant="ghost" size="sm" asChild><Link to="/instance/health">All checks<ArrowRight /></Link></Button>}>
      <ul className="-my-2.5 divide-y" data-testid="db-health">
        <Fact id="integrity" tone={integ.status === 'ok' ? 'ok' : integ.status === 'failed' ? 'fail' : 'info'} title="Integrity">
          {integ.checkedAt ? <>{integ.status === 'ok' ? 'Passed' : 'Failed'} <TimeAgo date={integ.checkedAt} />. {integ.message}.</> : integ.message}
        </Fact>
        <Fact id="migrations" tone={m.pending.length ? 'warn' : 'ok'} title="Migrations">
          {m.applied} applied{m.latest ? <>, the latest <code className="font-mono text-xs">{m.latest.name}</code></> : ''}.{m.pending.length ? ` Restart the server to apply ${m.pending.length} migration${m.pending.length === 1 ? '' : 's'}: ${m.pending.join(', ')}.` : ' None pending.'}
        </Fact>
        {s && <Fact id="free-pages" tone={freeShare > 0.25 && s.freeBytes > 64 * 1024 * 1024 ? 'warn' : 'ok'} title="Free space inside the file">
          {s.freelistCount ? <>{formatBytes(s.freeBytes)} in {count(s.freelistCount)} free pages ({percent(freeShare)}). {s.autoVacuum === 'incremental' ? 'Maintenance › Return free pages gives them back to the disk.' : 'Maintenance › Vacuum (full) gives them back to the disk.'}</> : 'No free pages: the file holds data only.'}
        </Fact>}
        {wal && <Fact id="wal" tone={wal.bytes > 256 * 1024 * 1024 ? 'warn' : 'ok'} title="Write-ahead log">
          {formatBytes(wal.bytes)}. {wal.bytes > 256 * 1024 * 1024 ? 'Large: a long read may keep checkpoints from finishing. Maintenance › Optimize folds it into the file.' : 'Checkpoints copy it into the database file as the server runs.'}
        </Fact>}
        {s && <Fact id="statistics" tone="info" title="Query planner statistics">
          {s.analyzed ? 'ANALYZE has run on this file (SQLite does not record when).' : 'ANALYZE has not run on this file. SQLite plans well without it; Maintenance › Optimize helps large databases.'}
        </Fact>}
        {pg && <>
          <Fact id="cache" tone={pg.cacheHitRatio !== null && pg.cacheHitRatio < 0.9 ? 'warn' : 'ok'} title="Cache hit ratio">
            {pg.cacheHitRatio === null ? 'No reads yet.' : `${(pg.cacheHitRatio * 100).toFixed(1)}% of block reads came from memory.`}{pg.cacheHitRatio !== null && pg.cacheHitRatio < 0.9 ? ' Consider more shared_buffers.' : ''}
          </Fact>
          <Fact id="connections" tone={pg.connections.total > pg.connections.max * 0.8 ? 'warn' : 'ok'} title="Connections">{pg.connections.total} of {pg.connections.max} in use.</Fact>
        </>}
        {o.analytics.kind === 'postgres' && <Fact id="analytics" tone={!o.analytics.available || lostText(o.analytics) ? 'warn' : 'ok'} title="Analytics database">
          {o.analytics.available ? 'Answers.' : <>Stopped answering <TimeAgo date={o.analytics.since!} />: {o.analytics.problem?.message}. The content is not affected. {count(o.analytics.waiting.requests)} requests wait in memory.{o.analytics.problem?.hint ? ` ${o.analytics.problem.hint}.` : ''}</>}
          {lostText(o.analytics) && <> {lostText(o.analytics)}</>}
        </Fact>}
        {o.disk && diskShare !== null && <Fact id="disk"  tone={diskShare < 0.1 ? 'warn' : 'ok'} title="Disk">
          {formatBytes(o.disk.freeBytes)} free of {formatBytes(o.disk.totalBytes)} ({percent(diskShare)}).
        </Fact>}
        <Fact id="backup" tone={!o.backups.lastServerBackup ? 'warn' : o.backups.lastServerBackup.status === 'ok' ? 'ok' : 'fail'} title="Last server backup">
          {!o.backups.lastServerBackup ? 'None yet.' : <>{o.backups.lastServerBackup.status === 'ok' ? 'Done' : 'Failed'} {o.backups.lastServerBackup.finishedAt ? <TimeAgo date={o.backups.lastServerBackup.finishedAt} /> : ''}{o.backups.lastServerBackup.bytes ? `, ${formatBytes(o.backups.lastServerBackup.bytes)}` : ''}.</>}
        </Fact>
      </ul>
    </SectionCard>
  )
}

// ------------------------------------------------------------------------------------------------ largest tables

/** Sizes by table (TES-642): the largest first, all of them one click away. No rows: sqlite3 or psql on the server reads those. */
const TOP_TABLES = 10
function TableSizes({ o }: { o: Overview }) {
  const [all, setAll] = useState(false)
  const shown = all ? o.tables : o.tables.slice(0, TOP_TABLES)
  const max = Math.max(1, ...o.tables.map((t) => t.totalBytes))
  const cli = o.engine === 'postgres' ? 'psql' : 'sqlite3'
  return (
    <SectionCard title={<span className="flex items-center gap-2"><Table2 className="size-4 text-muted-foreground" aria-hidden />Sizes by table</span>}
      description={<>Data and indexes of each table, largest first. To read rows, use <code className="font-mono text-xs">{cli}</code> on the server (<Link to="/help/self-hosting/database#read-the-tables" className="underline underline-offset-2">how</Link>).</>}>
      {!o.tables.length ? <p className="text-sm text-muted-foreground">No tables measured.</p> : (
        <div className="space-y-3">
          <ul className="-my-1 space-y-0.5" data-testid="db-table-sizes" id="db-table-sizes">
            {shown.map((t) => (
              <li key={`${t.database}.${t.name}`} className="py-1.5" data-table={t.name}>
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate"><span className="font-mono text-[13px]">{t.name}</span><span className="text-xs text-muted-foreground"> · {t.areaLabel}{t.database !== 'main' ? ` · ${t.database}` : ''}</span></span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">{t.rowsExact ? '' : '≈ '}{count(t.rows)} rows · {formatBytes(t.totalBytes)}<span className="hidden sm:inline"> · {percent(t.share)}</span></span>
                </div>
                <div className="mt-1 h-1.5 rounded-full bg-muted" aria-hidden><div className="h-full rounded-full bg-primary/70" style={{ width: `${(t.totalBytes / max) * 100}%` }} /></div>
              </li>
            ))}
          </ul>
          {o.tables.length > TOP_TABLES && (
            <Button variant="ghost" size="sm" onClick={() => setAll((v) => !v)} aria-expanded={all} aria-controls="db-table-sizes" data-testid="db-all-tables">
              {all ? 'Show the largest only' : `Show all ${o.tables.length} tables`}
            </Button>
          )}
        </div>
      )}
    </SectionCard>
  )
}

// ------------------------------------------------------------------------------------------------ files

const ENTRY_LABEL: Record<string, string> = {
  blobs: 'Media originals', cache: 'Caches (image variants, S3 read-through)', backups: 'Server backups', upgrades: 'Upgrade backups', 'separe.db': 'Main database', 'separe.db-wal': 'Main database: write-ahead log',
  'separe.db-shm': 'Main database: shared memory', 'analytics.db': 'Analytics', 'analytics.db-wal': 'Analytics: write-ahead log', 'analytics.db-shm': 'Analytics: shared memory',
  'firewall-shared.db': 'Firewall shared state', 'admin.db': 'Admin database', 'admin.db-wal': 'Admin database: write-ahead log', 'private-media': 'Private files (form uploads)', activity: 'Activity archives', snapshots: 'Project snapshots', 'secret.key': 'Secret key file', 'firewall-shared.db-wal': 'Firewall shared state: write-ahead log', tmp: 'Temporary files',
}

function EntryList({ entries, total, testId }: { entries: { name: string; kind: string; bytes: number; files: number }[]; total: number; testId: string }) {
  const shown = entries.filter((e) => e.bytes > 0).slice(0, 12)
  if (!shown.length) return <p className="text-sm text-muted-foreground">Empty.</p>
  return (
    <ul className="space-y-2.5" data-testid={testId}>
      {shown.map((e) => (
        <li key={e.name} className="space-y-1">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate"><span className="font-mono text-[13px]">{e.name}{e.kind === 'dir' ? '/' : ''}</span>{ENTRY_LABEL[e.name] && <span className="text-muted-foreground"> · {ENTRY_LABEL[e.name]}</span>}</span>
            <span className="shrink-0 text-muted-foreground tabular-nums">{formatBytes(e.bytes)}{e.kind === 'dir' ? ` · ${count(e.files)} files` : ''}</span>
          </div>
          <div className="h-1.5 rounded-full bg-muted"><div className="h-full rounded-full bg-primary/60" style={{ width: `${total ? (e.bytes / total) * 100 : 0}%` }} /></div>
        </li>
      ))}
    </ul>
  )
}

function DiskCard({ o }: { o: Overview }) {
  const d = o.dataDirectory
  return (
    <SectionCard title={<span className="flex items-center gap-2"><FolderTree className="size-4 text-muted-foreground" aria-hidden />Data directory</span>}
      description={d ? <span className="font-mono text-xs [overflow-wrap:anywhere]">{d.path}</span> : undefined}>
      {!d?.exists ? <p className="text-sm text-muted-foreground">The data directory cannot be read.</p> : (
        <div className="space-y-4">
          <p className="text-sm">{formatBytes(d.bytes)} in {count(d.files)} files{d.truncated ? ' (at least: the count stopped early)' : ''}.{o.media.kind === 's3' ? ` Media originals are in S3 (${o.media.bucket}).` : ''}</p>
          <EntryList entries={d.entries} total={d.bytes} testId="db-data-dir" />
        </div>
      )}
    </SectionCard>
  )
}

// ------------------------------------------------------------------------------------------------ quick links

function LinkRow({ icon: Icon, title, children, action, id }: { icon: LucideIcon; title: string; children: ReactNode; action: ReactNode; id: string }) {
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 @lg:flex-row @lg:items-center @lg:justify-between" data-quick={id}>
      <div className="flex min-w-0 gap-3"><Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden /><div className="min-w-0"><div className="text-sm font-medium">{title}</div><div className="text-sm text-muted-foreground">{children}</div></div></div>
      <div className="flex shrink-0 flex-wrap gap-2 pl-7 @lg:pl-0">{action}</div>
    </li>
  )
}

function QuickLinks({ o }: { o: Overview }) {
  const run = useMutation({
    mutationFn: backupsApi.run,
    onSuccess: () => toast.success('Server backup started', { description: 'Server admin › Backups shows its progress.' }),
    onError: (e) => { toastError(e) },
  })
  return (
    <SectionCard title="Quick links" description="Backups, checks and maintenance for this server.">
      <ul className="@container divide-y" data-testid="db-quick-links">
        <LinkRow id="backup" icon={DatabaseBackup} title="Server backup" action={<>
            <Button size="sm" variant="outline" onClick={() => run.mutate()} disabled={run.isPending} data-testid="db-backup-now">{run.isPending ? <Loader2 className="animate-spin" /> : <Play />}Back up now</Button>
            <Button size="sm" variant="ghost" asChild><Link to="/instance/backups">Backups<ArrowRight /></Link></Button></>}>
            Databases and media in one archive; each copy is checked with PRAGMA quick_check.
        </LinkRow>
        <LinkRow id="snapshots" icon={Download} title="Project snapshots" action={<Button size="sm" variant="ghost" asChild><Link to="/instance/backups/projects">Projects<ArrowRight /></Link></Button>}>
          Every project's backups and exports at a glance.
        </LinkRow>
        <LinkRow id="health" icon={Stethoscope} title="Health checks" action={<Button size="sm" variant="ghost" asChild><Link to="/instance/health">Health<ArrowRight /></Link></Button>}>
          The checks of <code className="font-mono text-xs">separe doctor</code>: database, migrations, disk, backups.
        </LinkRow>
        <LinkRow id="storage" icon={HardDrive} title="Move to Postgres or S3" action={<Button size="sm" variant="ghost" asChild><Link to="/help/self-hosting/storage">Guide<ArrowUpRight /></Link></Button>}>
          {o.engine === 'postgres' ? 'This server runs on Postgres.' : <><code className="font-mono text-xs">separe-server instance move</code> copies every table to Postgres.</>}
        </LinkRow>
        <LinkRow id="maintenance" icon={Wrench} title="Maintenance" action={<Button size="sm" variant="outline" asChild><Link to="/instance/database/maintenance" data-testid="db-maintenance-link">Maintenance<ArrowRight /></Link></Button>}>
          {o.engine === 'postgres' ? 'Analyze, vacuum, rebuild indexes and an integrity check' : 'Optimize, integrity check, vacuum and rebuild indexes'}, one action at a time.
        </LinkRow>
      </ul>
    </SectionCard>
  )
}
