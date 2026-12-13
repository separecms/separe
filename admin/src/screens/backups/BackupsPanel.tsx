// TES-430: Server admin › Services › Backups, the hub for every backup on the server. Sub-pages (nav.ts):
//   Server    status, Back up now with progress, the archives (download, verify, restore, delete), the last restore
//   Projects  every project's backups grouped by organization, with the per-project switch    (BackupsHub.tsx)
//   History   one timeline of server backups and project snapshots, filtered and paged          (BackupsHub.tsx)
//   Space     sizes per target and project, the backup disk, a 30-day trend, the next prune      (BackupsHub.tsx)
//   Settings  schedule, retention with a preview, media, compression, encryption, targets      (BackupsSettings.tsx)
// TES-441: Restore… on an archive opens RestoreDialog.tsx (review, confirmation, progress); RestoreStatusCard shows a
// restore that waits for a restart and the result of the last one. The command-line restore stays for new servers.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, CheckCircle2, CircleAlert, DatabaseBackup, Download, KeyRound, Loader2, MoreHorizontal, Play, RotateCcw, ShieldCheck, Trash2, TriangleAlert, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import { useStepUpFields, useStepUpRetry } from '@/components/identity/StepUp' // TES-537
import { FormError } from '@/components/project-setup/parts'
import { ago, fullDate } from '@/lib/time'
import { backupsApi, bkeys, duration, ratio, SOURCE_LABEL, type Archive as ArchiveRow, type BackupsView, type VerifyResult } from '@/lib/backups'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ActionError, CodeBlock, EmptyState, ErrorState, PageHeader } from '@/components/app/common'
import { DataTable, type Column } from '@/components/app/data-table'
import { confirmDialog } from '@/components/app/confirm'
import { Section } from '@/screens/identity/Shell'
import { cn } from '@/lib/utils'
import { adminHref, useAdminSub } from '@/screens/instance/nav'
import { BackupsProjects, BackupsHistory, BackupsSpace } from './BackupsHub'
import { BackupsSettingsPage } from './BackupsSettings'
import { RestoreDialog } from './RestoreDialog'
import { toastError } from '@/lib/toast'
import { formatBytes } from '@/lib/format'
import { AdminSubNav } from '@/screens/instance/AdminSubNav'
import { TimeAgo } from '@/components/app/TimeAgo'

export { toastError }

/** The module's status; polls every second while a backup runs. */
export function useBackupsView() {
  return useQuery({ queryKey: bkeys.view, queryFn: backupsApi.view, refetchInterval: (q) => (q.state.data?.running ? 1000 : false) })
}

const PAGES: Record<string, { title: string; description: string; render: () => ReactNode }> = {
  server: { title: 'Backups', description: 'Backups of the whole server: every database, the media, the settings and, in an encrypted archive, the secret key. They run on a schedule while the server runs; restore one from here (Restore… on an archive) or with a command.', render: () => <ServerPage /> },
  projects: { title: 'Project backups', description: 'Every project\'s own snapshots at a glance, grouped by organization. Turn a project\'s backups off here; its admins see that and why.', render: () => <BackupsProjects /> },
  history: { title: 'Backup history', description: 'Every backup on this server, server archives and project snapshots, newest first.', render: () => <BackupsHistory /> },
  space: { title: 'Backup space', description: 'What backups take, where, and what the next prune frees. Sizes are stored (compressed) sizes.', render: () => <BackupsSpace /> },
  settings: { title: 'Backup settings', description: 'When the server is backed up, what is kept, what goes in, how it is protected and where it is stored.', render: () => <BackupsSettingsPage /> },
}

export function InstanceBackupsPanel() {
  const sub = useAdminSub() ?? 'server'
  const page = PAGES[sub] ?? PAGES.server
  return (
    <div className="space-y-6" data-testid="backups-panel" data-page={sub}>
      <PageHeader title={page.title} description={page.description} />
      <AdminSubNav item="backups" current={sub} label="Backups pages" />
      {page.render()}
    </div>
  )
}


/** TES-825: the server's warnings as one amber notice listing them (a failure keeps its own red one). "No server backup
 *  yet" is left out: the Last backup line and the empty archive list already say it, with Back up now next to them. */
const RED = new Set(['failing', 'verify_failed', 'passphrase_unreadable'])
export function Warnings({ v }: { v: BackupsView }) {
  const shown = v.warnings.filter((w) => w.code !== 'never')
  if (!shown.length) return null
  const red = shown.filter((w) => RED.has(w.code))
  const amber = shown.filter((w) => !RED.has(w.code))
  const line = (w: BackupsView['warnings'][number]) => <>{w.message}{(w.hint || w.at) && <span className="text-muted-foreground">. {w.at && `Last one: ${fullDate(w.at)}. `}{w.hint}</span>}</>
  return (
    <div className="space-y-2" data-testid="backups-warnings">
      {red.map((w) => (
        <Alert key={w.code} variant="destructive" data-code={w.code}>
          <TriangleAlert /><AlertTitle>{w.message}</AlertTitle>{(w.hint || w.at) && <AlertDescription>{w.at && `Last one: ${fullDate(w.at)}. `}{w.hint}</AlertDescription>}
        </Alert>
      ))}
      {amber.length === 1 ? (
        <Alert className="border-amber-500/40 bg-amber-500/5 [&>svg]:text-amber-600 dark:[&>svg]:text-amber-400" data-code={amber[0].code}>
          <TriangleAlert /><AlertTitle>{amber[0].message}</AlertTitle>{(amber[0].hint || amber[0].at) && <AlertDescription>{amber[0].at && `Last one: ${fullDate(amber[0].at)}. `}{amber[0].hint}</AlertDescription>}
        </Alert>
      ) : amber.length > 1 && (
        <Alert className="border-amber-500/40 bg-amber-500/5 [&>svg]:text-amber-600 dark:[&>svg]:text-amber-400">
          <TriangleAlert /><AlertTitle>{amber.length} things to check</AlertTitle>
          <AlertDescription><ul className="list-disc space-y-1 pl-4">{amber.map((w) => <li key={w.code} data-code={w.code}>{line(w)}</li>)}</ul></AlertDescription>
        </Alert>
      )}
    </div>
  )
}

function ServerPage() {
  const qc = useQueryClient()
  const q = useBackupsView()
  const archives = useQuery({ queryKey: bkeys.archives, queryFn: backupsApi.archives, refetchInterval: q.data?.running ? 3000 : false })
  // TES-537: a run that sends the secret key to a target asks "Confirm it's you" (the server decides when).
  const stepUp = useStepUpRetry()
  const run = useMutation({
    mutationFn: () => stepUp.run({ action: 'backups', title: 'Back up now?', description: 'The archive holds the secret key and goes to your targets.', confirmLabel: 'Back up now' }, (proof) => backupsApi.run(proof)),
    onSuccess: (r) => { if (!r) return; toast.success('Backup started', { description: 'It runs in the background; this page shows its progress.' }); void qc.invalidateQueries({ queryKey: bkeys.view }) },
    onError: toastError,
  })
  const v = q.data
  const [restoring, setRestoring] = useState<ArchiveRow | null>(null) // TES-441
  // When a run ends, refresh the list and the history.
  const runningId = v?.running?.runId ?? null
  const prevRun = useRef<string | null>(null)
  useEffect(() => { if (prevRun.current && !runningId) void qc.invalidateQueries({ queryKey: ['backups'] }); prevRun.current = runningId }, [runningId, qc])
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!v) return <div className="space-y-4" aria-busy="true"><Skeleton className="h-40 rounded-xl" /><Skeleton className="h-64 rounded-xl" /></div>
  const last = v.last
  return (
    <div className="space-y-6">
      <RestoreStatusCard archives={archives.data?.archives} onRestore={setRestoring} />
      <Warnings v={v} />
      <Section title={<span className="flex items-center gap-2"><DatabaseBackup className="size-4 text-muted-foreground" />Status</span>}
        actions={<Button onClick={() => run.mutate()} disabled={!!v.running || run.isPending} data-testid="backup-now">{v.running || run.isPending ? <Loader2 className="animate-spin" /> : <Play />}Back up now</Button>}>
        {v.running ? <RunningProgress p={v.running} /> : null}
        <dl className={cn('grid gap-4 text-sm sm:grid-cols-3', v.running && 'mt-4')}>
          <div className="space-y-1">
            <dt className="text-muted-foreground">Last backup</dt>
            <dd data-testid="backup-last">{last ? (
              <span className="flex flex-wrap items-center gap-2">
                {last.status === 'ok' ? <CheckCircle2 className="size-4 text-emerald-600" aria-hidden /> : <XCircle className="size-4 text-destructive" aria-hidden />}
                <TimeAgo date={last.at} />
                <span className="text-muted-foreground">{last.status === 'ok' ? `${formatBytes(last.bytes)} · ${duration(last.durationMs)}` : 'failed'}</span>
              </span>) : <span className="text-muted-foreground">Never</span>}</dd>
            {last?.status === 'error' && <dd className="text-xs text-destructive">{last.error}{last.hint ? ` ${last.hint}` : ''}</dd>}
          </div>
          <div className="space-y-1"><dt className="text-muted-foreground">Last success</dt><dd title={fullDate(v.lastSuccessAt)}>{v.lastSuccessAt ? ago(v.lastSuccessAt) : <span className="text-muted-foreground">None yet</span>}</dd></div>
          <div className="space-y-1"><dt className="text-muted-foreground">Next run</dt><dd>{v.nextRunAt ? <TimeAgo date={v.nextRunAt} /> : <span className="text-muted-foreground">None scheduled</span>}</dd>
            <dd className="text-xs text-muted-foreground"><Link to={adminHref('backups', 'settings')} className="underline-offset-4 hover:underline">{v.schedule}</Link></dd></div>
        </dl>
      </Section>
      <Section title="Archives" description="Stored sizes after compression; the original size is the data before it.">
        <ArchiveTable archives={archives} view={v} onRun={() => run.mutate()} onRestore={setRestoring} />
      </Section>
      <RestoreCard v={v} />
      <RestoreDialog archive={restoring} onClose={() => setRestoring(null)} />
      {stepUp.dialog}
    </div>
  )
}

function RunningProgress({ p }: { p: NonNullable<BackupsView['running']> }) {
  const pct = p.filesTotal ? Math.min(100, Math.round((p.files / p.filesTotal) * 100)) : null
  const phase: Record<string, string> = { databases: 'Copying the databases', media: 'Adding media', archive: 'Finishing the archive', upload: 'Storing on the targets', prune: 'Applying retention', verify: 'Verifying' }
  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-3" role="status" aria-live="polite" data-testid="backup-progress">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="flex items-center gap-2 font-medium"><Loader2 className="size-4 animate-spin" aria-hidden />{phase[p.phase] ?? p.phase}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{p.bytes ? formatBytes(p.bytes) : ''} · started {ago(p.startedAt)}</span>
      </div>
      <Progress value={pct ?? undefined} aria-label="Backup progress" className={cn(pct === null && 'animate-pulse')} />
      <p className="text-xs text-muted-foreground">{p.message}{p.filesTotal ? ` (${p.files} of ${p.filesTotal})` : ''}</p>
    </div>
  )
}

function ArchiveTable({ archives, view, onRun, onRestore }: { archives: ReturnType<typeof useQuery<{ archives: ArchiveRow[] }>>; view: BackupsView; onRun: () => void; onRestore: (a: ArchiveRow) => void }) {
  const qc = useQueryClient()
  const [downloading, setDownloading] = useState<ArchiveRow | null>(null)
  const [verifying, setVerifying] = useState<string | null>(null)
  const [verified, setVerified] = useState<VerifyResult | null>(null)
  const verify = async (a: ArchiveRow) => {
    setVerifying(a.id)
    try { const r = await backupsApi.verify(a.id); setVerified(r); void qc.invalidateQueries({ queryKey: bkeys.archives }) } catch (e) { toastError(e) } finally { setVerifying(null) }
  }
  const remove = async (a: ArchiveRow) => {
    if (!(await confirmDialog({ title: 'Delete this backup?', description: `${a.file} is deleted from ${a.targets.filter((t) => t.ok).map((t) => t.name).join(', ')}. This cannot be undone.`, confirmLabel: 'Delete backup', destructive: true }))) return
    try { await backupsApi.remove(a.id); toast.success('Backup deleted'); void qc.invalidateQueries({ queryKey: ['backups'] }) } catch (e) { toastError(e) }
  }
  const columns: Column<ArchiveRow>[] = [
    { id: 'created', header: 'Backup', primary: true, cell: (a) => <>
      <div className="flex flex-wrap items-center gap-1.5">
        <TimeAgo date={a.createdAt} className="font-medium" />
        <Badge variant="secondary" className="font-normal">{SOURCE_LABEL[a.source] ?? a.source}</Badge>
        {a.encrypted ? <Badge variant="outline" className="gap-1 font-normal"><ShieldCheck className="size-3" />encrypted</Badge> : <Badge variant="outline" className="font-normal text-muted-foreground">plain</Badge>}
        {a.secretKey && <Badge variant="outline" className="gap-1 font-normal"><KeyRound className="size-3" />secret key</Badge>}
        {!a.media && <Badge variant="outline" className="font-normal">no media</Badge>}
        {a.protected && <Badge variant="outline" className="gap-1 font-normal" title="Kept whatever the retention says, until the restore is confirmed"><ShieldCheck className="size-3" />{a.protected.reason === 'safety' ? 'kept: before restore' : 'kept: restoring'}</Badge>}
      </div>
      <div className="break-all font-mono text-xs text-muted-foreground">{a.file}</div>
      <div className="text-xs text-muted-foreground tabular-nums @sm:hidden">{formatBytes(a.bytes)}{a.originalBytes ? ` of ${formatBytes(a.originalBytes)}` : ''}</div></> },
    { id: 'size', header: 'Size', align: 'right', showFrom: 'sm', className: 'tabular-nums', cell: (a) => <>
      <div>{formatBytes(a.bytes)}</div>
      <div className="text-xs text-muted-foreground" title="Original size and the stored share of it">{a.originalBytes ? `${formatBytes(a.originalBytes)} · ${ratio(a.ratio)}` : ''}</div></> },
    { id: 'targets', header: 'Stored on', showFrom: 'md', className: 'text-sm', cell: (a) => (
      <div className="flex flex-wrap gap-1">{a.targets.map((t) => <span key={t.id} className={cn('inline-flex items-center gap-1', !t.ok && 'text-destructive')} title={t.error}>{t.ok ? null : <CircleAlert className="size-3.5" aria-label="failed" />}{t.name}</span>)}</div>) },
    { id: 'verify', header: 'Verified', showFrom: 'lg', className: 'text-sm text-muted-foreground', cell: (a) => (a.verify ? <span className={cn('inline-flex items-center gap-1', a.verify.status === 'failed' && 'text-destructive')} title={a.verify.error ?? fullDate(a.verify.at)}>
      {a.verify.status === 'ok' ? <CheckCircle2 className="size-3.5 text-emerald-600" aria-hidden /> : <XCircle className="size-3.5" aria-hidden />}{a.verify.status === 'ok' ? ago(a.verify.at) : 'Failed'}</span> : 'Not yet') },
    { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (a) => (
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for backup ${a.file}`} disabled={verifying === a.id}>{verifying === a.id ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}</Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setDownloading(a)}><Download />Download…</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onRestore(a)} disabled={!!view.running}><RotateCcw />Restore…</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => verify(a)} disabled={!!view.running}><ShieldCheck />Verify</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => remove(a)}><Trash2 />Delete…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>) },
  ]
  return (
    <>
      <DataTable label="Server backups" columns={columns} rows={archives.data?.archives} rowKey={(a) => a.id} loading={archives.isLoading} error={archives.error} onRetry={() => archives.refetch()} maxHeight={null}
        rowProps={(a) => ({ 'data-archive': a.id })}
        empty={<EmptyState icon={Archive} title="No server backups yet" action={<Button variant="outline" onClick={onRun} disabled={!!view.running}><Play />Back up now</Button>}>
          The first backup copies every database and the media. Later ones follow the schedule in Settings.</EmptyState>} />
      <DownloadDialog archive={downloading} onOpenChange={(o) => !o && setDownloading(null)} />
      <VerifyDialog result={verified} onOpenChange={(o) => !o && setVerified(null)} />
    </>
  )
}

function DownloadDialog({ archive, onOpenChange }: { archive: ArchiveRow | null; onOpenChange: (o: boolean) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const go = async () => {
    if (!archive) return
    setBusy(true); setError(null)
    try {
      const t = await backupsApi.download(archive.id, archive.secretKey ? stepUp.proof : undefined)
      const a = document.createElement('a')
      a.href = t.url
      a.download = t.file
      document.body.appendChild(a); a.click(); a.remove()
      toast.success('Download started', { description: t.file })
      onOpenChange(false)
    } catch (e) { stepUp.reset(); setError(e) } finally { setBusy(false) }
  }
  // TES-537: an archive with the secret key needs the step-up confirmation (password, code, a link or a recent sign-in).
  const stepUp = useStepUpFields(!!archive?.secretKey, 'download', { disabled: busy, idPrefix: 'dl' })
  return (
    <Dialog open={!!archive} onOpenChange={(o) => { if (!o) setError(null); onOpenChange(o) }}>
      <DialogContent className="sm:max-w-md">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void go() }}>
          <DialogHeader>
            <DialogTitle>Download backup</DialogTitle>
            <DialogDescription>{archive?.file} · {formatBytes(archive?.bytes)}{archive?.encrypted ? '. It is encrypted: restoring it needs the backup passphrase.' : '. It is not encrypted: keep the file somewhere safe.'}</DialogDescription>
          </DialogHeader>
          {archive?.secretKey && (
            <div className="space-y-3">
              <Alert><KeyRound /><AlertTitle>This archive contains the secret key</AlertTitle><AlertDescription>Confirm it's you to download it.</AlertDescription></Alert>
              {stepUp.fields}
            </div>
          )}
          <FormError error={error} />
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={busy || (!!archive?.secretKey && !stepUp.ready)}>{busy ? <Loader2 className="animate-spin" /> : <Download />}Download</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function VerifyDialog({ result, onOpenChange }: { result: VerifyResult | null; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={!!result} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">{result?.ok ? <CheckCircle2 className="size-5 text-emerald-600" /> : <XCircle className="size-5 text-destructive" />}{result?.ok ? 'The backup is intact' : 'The backup is damaged'}</DialogTitle>
          <DialogDescription>{result?.entries} entries read back from {result?.target === 'local' ? 'the server disk' : 'a target'}; every checksum compared, every database opened in a temporary directory.</DialogDescription>
        </DialogHeader>
        <ul className="divide-y rounded-lg border text-sm" data-testid="verify-result">
          {result?.databases.map((d) => (
            <li key={d.name} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="font-mono text-xs">{d.name}</span>
              <span className={cn('text-xs tabular-nums', d.ok ? 'text-muted-foreground' : 'text-destructive')}>{d.ok ? `${d.tables} tables · ${d.rows?.toLocaleString('en')} rows` : d.problem}</span>
            </li>
          ))}
        </ul>
        {!!result?.problems.length && <ul className="list-disc space-y-1 pl-5 text-sm text-destructive">{result.problems.slice(0, 8).map((p) => <li key={p}>{p}</li>)}</ul>}
        <DialogFooter><Button onClick={() => onOpenChange(false)}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RestoreCard({ v }: { v: BackupsView }) {
  const docker = 'docker compose stop separe\ndocker compose run --rm separe backup server restore /data/backups/server/<file> --dry-run\ndocker compose run --rm separe backup server restore /data/backups/server/<file> --yes\ndocker compose start separe'
  const plain = `# 1. Stop the server (systemctl stop separe, or stop the process)\n# 2. Check the archive (changes nothing), then restore\nnpx separe-server backup server restore <file> --dry-run\nnpx separe-server backup server restore <file> --yes\n# 3. Start the server again`
  return (
    <Section title="Restore with the command line" description="Restore… on an archive above does it from here. On a new server, or when the Studio does not start, restore with a command while the server is stopped. It checks the archive first, keeps the current files in <data>/pre-restore-<time>/ and needs the passphrase of an encrypted archive (SEPARE_BACKUP_PASSPHRASE or --passphrase-file).">
      <div className="space-y-3">
        <CodeBlock code={plain} label="On the server" lang="bash" />
        <CodeBlock code={docker} label="Docker" lang="bash" />
        <p className="text-xs text-muted-foreground">Archives on S3 or rclone targets: download the file first (Download… above), copy it to the server, then pass its path. Backups are in <span className="break-all font-mono">{v.environment.backupDir}</span>.</p>
      </div>
    </Section>
  )
}

/** TES-441: a restore waiting for a restart, one running in another tab, or the result of the last one until it is confirmed. */
function RestoreStatusCard({ archives, onRestore }: { archives?: ArchiveRow[]; onRestore: (a: ArchiveRow) => void }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: bkeys.restore, queryFn: backupsApi.restoreStatus, refetchInterval: (x) => (x.state.data?.job && x.state.data.job.phase !== 'failed' ? 2000 : false) })
  const [busy, setBusy] = useState(false)
  const s = q.data
  if (!s) return null
  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true)
    try { await fn(); toast.success(done); void qc.invalidateQueries({ queryKey: ['backups'] }) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  if (s.pending) {
    return (
      <Alert data-testid="restore-pending-card"><RotateCcw /><AlertTitle>A restore waits for the next start</AlertTitle>
        <AlertDescription className="space-y-2">
          <p>{s.pending.archiveFile} (made {fullDate(s.pending.archiveCreatedAt)}), requested by {s.pending.requestedBy} {ago(s.pending.requestedAt)}. The server answers in maintenance mode until it restarts.</p>
          {s.supervisor.restartCommand && <CodeBlock code={s.supervisor.restartCommand} label="Restart" lang="bash" />}
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void act(backupsApi.cancelRestore, 'Restore cancelled')}>Cancel the restore</Button>
        </AlertDescription></Alert>
    )
  }
  if (s.job && s.job.phase !== 'failed') {
    return <Alert role="status"><Loader2 className="animate-spin" /><AlertTitle>A restore is in progress</AlertTitle><AlertDescription>{s.job.message}: {s.job.archiveFile}, started by {s.job.by} {ago(s.job.startedAt)}.</AlertDescription></Alert>
  }
  const last = s.last
  if (!last || last.confirmedAt) return null
  const safety = archives?.find((a) => a.id === last.safetyBackupId)
  if (last.status === 'failed') {
    return (
      <div data-testid="restore-last" data-status="failed">
        <ActionError title={`The restore of ${last.archiveFile} failed ${ago(last.appliedAt)}`} error={{ message: last.error, hint: last.hint }}>
          <Button variant="outline" size="sm" className="mt-1.5" disabled={busy} onClick={() => void act(backupsApi.confirmRestore, 'Dismissed')}>Dismiss</Button>
        </ActionError>
      </div>
    )
  }
  return (
    <Alert data-testid="restore-last" data-status="ok"><CheckCircle2 className="text-emerald-600" /><AlertTitle>Restored from the backup of {fullDate(last.archiveCreatedAt)}</AlertTitle>
      <AlertDescription className="space-y-2">
        <p>{last.requestedBy.email} restored {last.archiveFile} {ago(last.appliedAt)}{last.migrated ? `; the databases were migrated to Separe ${last.serverVersion}` : ''}. The state before it is in the safety backup, kept until you confirm. Check the content, then keep the restored state.</p>
        {last.warnings.map((w) => <p key={w} className="text-xs">{w}</p>)}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} onClick={() => void act(backupsApi.confirmRestore, 'The safety backup follows the retention again')} data-testid="restore-keep">Keep the restored state</Button>
          {safety && <Button size="sm" variant="outline" disabled={busy} onClick={() => onRestore(safety)}><RotateCcw />Undo: restore the safety backup…</Button>}
        </div>
      </AlertDescription></Alert>
  )
}
