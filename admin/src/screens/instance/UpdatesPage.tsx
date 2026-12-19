// TES-355: Server admin › Updates, for instance admins. Newer Separe releases (from the server's daily, anonymous check of the
// npm registry) with highlights and the security flag, and the exact steps for this installation.
// The Studio never upgrades the server: a web process must not be able to rewrite its own code; the steps run on the host.
// TES-775: with the opt-in updater (a separate service), an instance admin asks it to update (UpdaterPanel.tsx).
import { Link } from 'react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowUpRight, BellOff, CircleCheck, CloudOff, RefreshCw, ShieldAlert, TriangleAlert } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { ago } from '@/lib/time'
import { instanceUpdatesKey, useInstanceUpdates, type InstanceUpdates, type UpdateVersion } from '@/lib/updates'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { CodeBlock, EmptyState, ErrorState, PageHeader, SectionCard } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { withCode } from '@/components/app/code-text' // `code` spans in messages and highlights (plain text from the server)
import { UpdaterSection, updaterReady, useUpdateFlow } from './UpdaterPanel' // TES-775

const METHOD: Record<InstanceUpdates['install']['method'], string> = {
  npm: 'npm install: separe-server upgrade backs up the database, installs and verifies the new version (--rollback undoes it)',
  git: 'Git checkout: back up the database, check out the release tag, install and build, restart',
  docker: 'Docker: keep the running image, back up the volume, rebuild from the release tag',
  unknown: 'Back up the database, install the new version, restart',
}
/** TES-750: an install by the install script upgrades by running the script again. */
const INSTALLER = 'Install script: run it again. It backs up the data first and keeps the previous image for a rollback'
/** TES-775: the host command the script installed runs the script for this install. */
const HOST_COMMAND = (cmd: string) => `Host command: sudo ${cmd} upgrade runs the install script for this server. It backs up the data first and keeps the previous image; sudo ${cmd} upgrade --rollback goes back`
const code = 'font-mono text-xs'

function SecurityFlag({ security }: { security?: boolean | number }) {
  return security ? <Badge variant="destructive" className="gap-1" data-testid="flag-security"><ShieldAlert />Security fixes</Badge> : null
}

function VersionRow({ v, onUpdate }: { v: UpdateVersion; onUpdate?: (version: string) => void }) {
  return (
    <li className="space-y-2 py-4 first:pt-0 last:pb-0" data-testid="update-version" data-version={v.version}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="font-mono text-sm font-semibold">{v.version}</span>
        <Badge variant="secondary" className="capitalize">{v.kind}</Badge>
        <SecurityFlag security={v.notes?.security} />
        {v.deprecated && <Badge variant="destructive">Deprecated</Badge>}
        {v.published && <TimeAgo date={v.published} className="text-xs text-muted-foreground" />}
        {onUpdate && <Button variant="outline" size="sm" className="ml-auto" onClick={() => onUpdate(v.version)} data-testid="update-to">Update to {v.version}</Button>}
        <a href={v.url} target="_blank" rel="noreferrer" className={cn(!onUpdate && 'ml-auto', 'inline-flex items-center gap-1 text-sm text-muted-foreground underline-offset-2 hover:text-foreground hover:underline')}>
          Release notes<ArrowUpRight className="size-3.5" aria-hidden /><span className="sr-only"> for {v.version} (opens in a new tab)</span>
        </a>
      </div>
      {v.deprecated && <p className="text-sm text-destructive break-words">{v.deprecated}</p>}
      {v.notes?.highlights.length ? (
        <ul className="list-disc space-y-1 pl-5 text-sm text-foreground/80">{v.notes.highlights.map((h) => <li key={h} className="break-words">{withCode(h)}</li>)}</ul>
      ) : <p className="text-sm text-muted-foreground">No highlights could be read; the release notes have the details.</p>}
    </li>
  )
}

/** Server admin › Updates (/instance/updates). */
export function UpdatesPanel() {
  const q = useInstanceUpdates()
  const qc = useQueryClient()
  const refresh = useMutation({
    mutationFn: () => api<InstanceUpdates>('/v1/instance/updates', { query: { refresh: '1' } }),
    onSuccess: (r) => { qc.setQueryData(instanceUpdatesKey, r); toast.success(r.updateAvailable ? `Separe ${r.latest} is available` : r.status === 'ok' ? 'Up to date' : 'Checked: no update source') },
    onError: (e) => { if (e instanceof ApiError && e.status === 429) toast.info(e.message); else toastError(e) },
  })
  const r = q.data
  const checking = (q.isFetching && !r?.updater?.busy) || refresh.isPending
  const flow = useUpdateFlow(r)
  const ready = updaterReady(r?.updater)
  return (
    <>
      <PageHeader title="Updates" description="New Separe releases for this server. It asks the npm registry at most once a day (no instance id, no telemetry) and never updates itself."
        actions={r?.status !== 'off' && <Button variant="outline" onClick={() => refresh.mutate()} disabled={checking || !r} data-testid="updates-check-now"><RefreshCw className={cn(checking && 'animate-spin')} />Check now</Button>} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !r ? (
          <div className="space-y-3" aria-busy="true" data-testid="updates-loading"><Skeleton className="h-6 w-64" /><Skeleton className="h-28" /><Skeleton className="h-40" /></div>
        ) : (
          <div className="space-y-6" data-testid="updates" data-status={r.status}>
            <p className="text-sm text-muted-foreground" aria-live="polite">
              This server runs Separe <span className="font-mono text-foreground">{r.current}</span>
              {r.checkedAt && <> · checked {ago(r.checkedAt)}</>}
              {r.status === 'unavailable' && r.nextCheckAt && <> · next check {ago(r.nextCheckAt)}</>}
            </p>
            {r.currentDeprecated && (
              <Alert variant="destructive"><TriangleAlert /><AlertTitle>{r.current} is deprecated</AlertTitle><AlertDescription><p className="break-words">{r.currentDeprecated}</p></AlertDescription></Alert>
            )}
            {r.status === 'off' ? (
              <EmptyState variant="card" icon={BellOff} title="Update checks are off">The server sets <code className="font-mono text-xs">SEPARE_UPDATE_CHECK=0</code>. Remove it to learn about new releases here, or read the <a className="underline underline-offset-2" href="https://github.com/separecms/separe/releases" target="_blank" rel="noreferrer">releases</a> yourself.</EmptyState>
            ) : r.status === 'unavailable' ? (
              <EmptyState variant="card" icon={CloudOff} title="No update source">{r.message} Nothing is wrong with this server; it tries again tomorrow.</EmptyState>
            ) : !r.latest ? (
              <EmptyState variant="card" icon={CloudOff} title="No release to compare with yet">{r.message}</EmptyState>
            ) : !r.updateAvailable ? (
              <EmptyState variant="card" icon={CircleCheck} title={r.latest === r.current ? `Separe ${r.current} is up to date` : `Separe ${r.current} is newer than the latest release`}>{r.message}</EmptyState>
            ) : (
              <>
                <Alert data-testid="update-available" className={cn(r.summary?.security && 'border-destructive/40')}>
                  {r.summary?.security ? <ShieldAlert className="text-destructive" /> : <CircleCheck />}
                  <AlertTitle className="flex flex-wrap items-center gap-2">Separe {r.latest} is available<SecurityFlag security={r.summary?.security} /></AlertTitle>
                  <AlertDescription>
                    <p>
                      {r.versions.length} newer release{r.versions.length === 1 ? '' : 's'}.{' '}
                      {r.summary?.security ? 'The span has security fixes: upgrade soon. ' : ''}
                      Read the release notes before upgrading.
                    </p>
                    {r.notes === 'unavailable' && <p>The release notes could not be read here; open them on GitHub.</p>}
                    {ready && r.latest && <div className="pt-2"><Button onClick={() => flow.open(r.latest!)} data-testid="update-latest">Update to {r.latest}</Button></div>}
                  </AlertDescription>
                </Alert>
                <SectionCard title="How to upgrade" description={r.install.hostCommand ? HOST_COMMAND(r.install.hostCommand) : r.install.installer ? INSTALLER : METHOD[r.install.method]}>
                  <div className="space-y-3">
                    <CodeBlock lang="bash" code={r.install.steps.join('\n')} label={`${r.install.installer === 'local' ? 'On this computer' : 'On the server'}${r.install.dir ? ` (${r.install.dir})` : ''}`} />
                    {r.install.steps.some((s) => s.includes('<your install folder>')) && (
                      <p className="text-sm text-muted-foreground" data-testid="updates-install-folder">
                        Replace <code className={code}>&lt;your install folder&gt;</code> with the folder of this install: <code className={cn(code, 'break-all')}>{r.install.installer === 'local' ? '~/separe' : '/opt/separe'}</code> unless <code className={code}>--dir</code> chose another (then add <code className={code}>--dir</code> with it to the first line too). The next upgrade by the install script writes it into <code className={code}>.env</code> as <code className={code}>SEPARE_INSTALL_DIR</code>, and this page then shows it.
                      </p>
                    )}
                    {r.install.installer === 'server' && !r.install.hostCommand && (
                      <p className="text-sm text-muted-foreground" data-testid="updates-host-command">
                        The next upgrade with the install script also installs the host command <code className={code}>separe-server</code> (or says why it cannot), and this page then shows <code className={code}>sudo separe-server upgrade</code>.
                      </p>
                    )}
                    <p className="text-sm text-muted-foreground">
                      {r.updater?.installed && r.updater.supported ? 'The updater runs the same command for you; it also works on its own, on the host.' : 'The Studio does not upgrade the server itself: a web process must not be able to rewrite its own code. Run the steps on the host.'}{' '}
                      <Link to={r.install.installer ? '/help/self-hosting/install-script#upgrade' : '/help/self-hosting/deployment#upgrading'} className="underline underline-offset-2 hover:text-foreground">Upgrading guide</Link>
                    </p>
                  </div>
                </SectionCard>
                <SectionCard title="Newer versions" description="Newest first. Agents read the same list with the MCP tool get_instance_status (part updates).">
                  <ul className="divide-y" data-testid="update-versions">{r.versions.map((v) => <VersionRow key={v.version} v={v} onUpdate={ready ? flow.open : undefined} />)}</ul>
                </SectionCard>
              </>
            )}
            <UpdaterSection r={r} />
          </div>
        )}
      {flow.dialog}
    </>
  )
}
