// TES-775: Server admin › Updates with the opt-in updater (docs/self-hosting/updater.md). The dialog before an update
// (highlights, breaking changes, the Upgrade notes, the updater's release check), the step-up confirmation, the running
// job's log and the history; without the updater, how to add it (or why this install keeps the command).
import { useState } from 'react'
import { Link } from 'react-router'
import Markdown, { type Components } from 'react-markdown'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowUpRight, CircleCheck, Loader2, ShieldCheck, TriangleAlert, Undo2 } from 'lucide-react'
import { api } from '@/lib/api'
import { ago, timeOnly } from '@/lib/time'
import { instanceUpdatesKey, updateNoticeKey, useUpdateNotes, type InstanceUpdates, type UpdateJob, type UpdateOutcome, type UpdatePhase, type UpdatePlan, type UpdaterView } from '@/lib/updates'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CodeBlock, SectionCard } from '@/components/app/common'
import { ActionError } from '@/components/app/StateScreen'
import { useStepUp } from '@/components/identity/StepUp'
import { withCode } from '@/components/app/code-text'
import { cn } from '@/lib/utils'
import { TimeAgo } from '@/components/app/TimeAgo'

const PHASE: Record<UpdatePhase, string> = {
  verifying: 'Checking the release', checking: 'Checking the server', updating: 'Running the installer',
  confirming: 'Checking the new version', rolling_back: 'Rolling back', finished: 'Finished',
}
const OUTCOME: Record<UpdateOutcome, { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }> = {
  updated: { label: 'Updated', variant: 'default' }, rolled_back: { label: 'Rolled back', variant: 'secondary' },
  unchanged: { label: 'Nothing changed', variant: 'outline' }, failed: { label: 'Failed', variant: 'destructive' },
}
const HELP = '/help/self-hosting/updater'
const code = 'font-mono text-xs'

/** Upgrade notes are Markdown from the release's tag: text, lists, code and links (no HTML, no images). */
const MD: Components = {
  a: ({ href, children }) => (href && /^https?:\/\//.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 break-all">{children}</a> : <span>{children}</span>),
  p: ({ children }) => <p className="my-1.5 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="my-1.5 list-disc space-y-1 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="my-1.5 list-decimal space-y-1 pl-5">{children}</ol>,
  h3: ({ children }) => <h4 className="mt-2 text-sm font-medium">{children}</h4>,
  h4: ({ children }) => <h4 className="mt-2 text-sm font-medium">{children}</h4>,
  code: ({ children }) => <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">{children}</code>,
  pre: ({ children }) => <pre className="my-2 overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs">{children}</pre>,
}
const ALLOWED = ['p', 'strong', 'em', 'code', 'pre', 'a', 'ul', 'ol', 'li', 'blockquote', 'br', 'h3', 'h4']

/** Who may press Update: the updater answers and runs nothing. */
export const updaterReady = (u: UpdaterView | undefined) => !!u?.installed && u.reachable && !u.busy

/** The dialog before an update: what changes, what the updater checked, then the button. */
function UpdateDialog({ version, current, onClose, onConfirm }: { version: string | null; current: string; onClose: () => void; onConfirm: (version: string) => void }) {
  const notes = useUpdateNotes(version)
  // The updater checks the release (dry run) as soon as the dialog opens: the button waits for it.
  const plan = useQuery({
    queryKey: ['instance-update-plan', version],
    queryFn: () => api<UpdatePlan>('/v1/instance/updates/start', { body: { version, dryRun: true } }),
    enabled: !!version, retry: false, staleTime: 60_000,
  })
  const n = notes.data
  return (
    <Dialog open={!!version} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-2xl" data-testid="update-dialog">
        <DialogHeader>
          <DialogTitle>Update to Separe {version}</DialogTitle>
          <DialogDescription>From {current}. Read what changes first: the server restarts once, and the updater rolls back when the new version is not healthy.</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
          {notes.isLoading ? <div className="space-y-2" aria-busy="true"><Skeleton className="h-5 w-48" /><Skeleton className="h-20" /></div>
            : notes.error ? <ActionError error={notes.error} title="The release notes could not be read" onRetry={() => notes.refetch()} />
            : n && (
              <>
                {n.breaking && (
                  <Alert className="border-amber-500/40" data-testid="update-breaking">
                    <TriangleAlert className="text-amber-600" />
                    <AlertTitle>This update has breaking changes</AlertTitle>
                    <AlertDescription>
                      <p>{n.upgradeNotes.length ? 'Check the Upgrade notes below before you update.' : 'Read the breaking changes below, and the release notes, before you update.'} Some changes need something from you, before or after the update.</p>
                    </AlertDescription>
                  </Alert>
                )}
                {n.upgradeNotes.map((u) => (
                  <section key={u.version} className="rounded-lg border p-3 text-sm" data-testid="update-upgrade-notes" aria-label={`Upgrade notes of ${u.version}`}>
                    <h3 className="mb-1.5 flex items-center gap-2 font-medium">Upgrade notes · <span className="font-mono">{u.version}</span>
                      <a href={u.url} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-xs font-normal text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">On GitHub<ArrowUpRight className="size-3" aria-hidden /></a>
                    </h3>
                    <div className="text-foreground/85"><Markdown allowedElements={ALLOWED} unwrapDisallowed skipHtml components={MD}>{u.notes}</Markdown></div>
                  </section>
                ))}
                <ul className="divide-y" aria-label="Releases in this update">
                  {n.versions.map((v) => (
                    <li key={v.version} className="space-y-1.5 py-3 first:pt-0" data-testid="update-dialog-version">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold">{v.version}</span>
                        <Badge variant="secondary" className="capitalize">{v.kind}</Badge>
                        {v.security > 0 && <Badge variant="destructive">Security fixes</Badge>}
                        {v.published && <TimeAgo date={v.published} className="text-xs text-muted-foreground" />}
                      </div>
                      {v.breaking.length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm text-amber-700 dark:text-amber-400">{v.breaking.map((b) => <li key={b}>Breaking: {withCode(b)}</li>)}</ul>}
                      {/* The highlights lead with the breaking entries, listed above already. */}
                      {v.highlights.filter((h) => !h.startsWith('Breaking: ')).length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm text-foreground/80">{v.highlights.filter((h) => !h.startsWith('Breaking: ')).map((h) => <li key={h} className="break-words">{withCode(h)}</li>)}</ul>}
                    </li>
                  ))}
                </ul>
              </>
            )}
          <div className="rounded-lg border bg-muted/40 p-3 text-sm" role="status" aria-live="polite" data-testid="update-plan">
            {plan.isLoading ? <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden />The updater checks the release (npm provenance, the tag, the installer's checksum)…</p>
              : plan.error ? <ActionError error={plan.error} title="The updater refuses this update" framed={false} onRetry={() => plan.refetch()} data-testid="update-plan-error" />
              : plan.data && (
                <div className="space-y-2">
                  <p className="flex items-center gap-2 font-medium"><ShieldCheck className="size-4 text-emerald-600" aria-hidden />Release checked: {plan.data.plan.release.tag}, npm provenance, installer {plan.data.plan.release.installer.sha256.slice(0, 12)}…</p>
                  <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">{plan.data.plan.steps.map((s) => <li key={s} className="break-words">{s}</li>)}</ol>
                </div>
              )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => version && onConfirm(version)} disabled={!plan.data} data-testid="update-confirm">Update to {version}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The update dialog and the step-up confirmation; `open(version)` starts with the dialog. */
export function useUpdateFlow(r: InstanceUpdates | undefined) {
  const [target, setTarget] = useState<string | null>(null)
  const stepUp = useStepUp()
  const qc = useQueryClient()
  const confirm = (version: string) => {
    setTarget(null)
    stepUp.ask({
      title: `Update to Separe ${version}?`, action: 'server-update', confirmLabel: `Update to ${version}`,
      description: 'The updater backs up the databases, installs the new version and checks it. The server restarts once; editors see a notice meanwhile.',
      busyNote: 'Starting the update…',
      run: async (proof) => {
        await api('/v1/instance/updates/start', { body: { version, ...proof } })
        await Promise.all([qc.invalidateQueries({ queryKey: instanceUpdatesKey }), qc.invalidateQueries({ queryKey: updateNoticeKey })])
        toast.success(`The update to ${version} started`, { description: 'Follow it under Update progress on this page.' })
      },
    })
  }
  const dialog = (
    <>
      <UpdateDialog version={target} current={r?.current ?? ''} onClose={() => setTarget(null)} onConfirm={confirm} />
      {stepUp.dialog}
    </>
  )
  return { open: setTarget, dialog }
}

function JobLog({ job }: { job: UpdateJob }) {
  return (
    <ol className="max-h-80 space-y-0.5 overflow-y-auto rounded-md border bg-muted/40 p-3 font-mono text-xs" aria-label="Update log" data-testid="update-log">
      {job.log.map((l, i) => (
        <li key={i} className={cn('break-words', l.level === 'error' && 'text-destructive', l.level === 'warn' && 'text-amber-700 dark:text-amber-400')}>
          <time className="mr-2 text-muted-foreground" dateTime={l.at}>{timeOnly(l.at, { seconds: true })}</time>{l.text}
        </li>
      ))}
    </ol>
  )
}

/** The updater's section of Server admin › Updates (also when no update is available: the last job and the history). */
export function UpdaterSection({ r }: { r: InstanceUpdates }) {
  const u = r.updater
  if (!u) return null
  if (!u.installed) {
    if (!u.supported) {
      return (
        <p className="text-sm text-muted-foreground" data-testid="updater-unsupported">
          Updating from the Studio needs the updater, which a Docker install by the install script on a server can add. Here, upgrade with the command this page shows when a release is out.{' '}
          <Link to={HELP} className="underline underline-offset-2 hover:text-foreground">Update from the Studio</Link>
        </p>
      )
    }
    return (
      <SectionCard title="Update from the Studio" description="Add the updater, and instance admins update this server here (and agents, with a person's approval). Optional: it is a service with rights over Docker on the host.">
        <div className="space-y-3" data-testid="updater-add">
          {u.addCommand && <CodeBlock lang="bash" code={u.addCommand} label="On the server" />}
          <p className="text-sm text-muted-foreground">It upgrades to the latest release and starts the updater next to Separe. <Link to={HELP} className="underline underline-offset-2 hover:text-foreground">How the updater works, and what it may do</Link></p>
        </div>
      </SectionCard>
    )
  }
  if (!u.reachable) {
    return (
      <Alert variant="destructive" data-testid="updater-problem">
        <TriangleAlert />
        <AlertTitle>The updater does not answer</AlertTitle>
        <AlertDescription>
          <p className="break-words">{u.problem?.message}</p>
          {u.problem?.hint && <p className="break-words">{withCode(u.problem.hint)}</p>}
          <p>Until it does, upgrade with the command this page shows when a release is out. <Link to={`${HELP}#troubleshooting`} className="underline underline-offset-2">Troubleshooting</Link></p>
        </AlertDescription>
      </Alert>
    )
  }
  const j = u.job
  return (
    <SectionCard title="Update progress" description={`The updater ${u.version} on this server. One update at a time, at most three a day.`}
      actions={<Link to={HELP} className="text-sm text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">How it works</Link>}>
      <div className="space-y-4" data-testid="updater" data-busy={u.busy ? '1' : '0'}>
        {!j ? <p className="text-sm text-muted-foreground">No update has run here yet.</p> : (
          <div className="space-y-3" data-testid="update-job" data-outcome={j.outcome ?? ''}>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium">{j.from ?? '?'} → <span className="font-mono">{j.version}</span></span>
              {j.outcome ? <Badge variant={OUTCOME[j.outcome].variant}>{OUTCOME[j.outcome].label}</Badge>
                : <Badge variant="secondary" className="gap-1"><Loader2 className="size-3 animate-spin" aria-hidden />{PHASE[j.phase]}</Badge>}
              <span className="text-muted-foreground">{j.requestedBy ? `asked by ${j.requestedBy}, ` : ''}{ago(j.requestedAt)}</span>
            </div>
            {j.outcome && j.message && (
              <Alert variant={j.outcome === 'failed' ? 'destructive' : 'default'}>
                {j.outcome === 'updated' ? <CircleCheck /> : j.outcome === 'rolled_back' ? <Undo2 /> : <TriangleAlert />}
                <AlertTitle className="break-words">{j.message}</AlertTitle>
                {j.hint && <AlertDescription><p className="break-words">{withCode(j.hint)}</p></AlertDescription>}
              </Alert>
            )}
            <JobLog job={j} />
          </div>
        )}
        {u.history.length > 1 && (
          <div>
            <h3 className="mb-1.5 text-sm font-medium">Earlier updates</h3>
            <ul className="divide-y text-sm" data-testid="update-history">
              {u.history.slice(1, 6).map((h) => (
                <li key={h.id} className="flex flex-wrap items-center gap-2 py-1.5">
                  <span className="font-mono">{h.from ?? '?'} → {h.version}</span>
                  {h.outcome && <Badge variant={OUTCOME[h.outcome].variant}>{OUTCOME[h.outcome].label}</Badge>}
                  <TimeAgo date={h.requestedAt} className="text-muted-foreground" />
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="text-xs text-muted-foreground">To go back after an update, roll back on the server: <code className={code}>sudo separe-server upgrade --rollback</code></p>
      </div>
    </SectionCard>
  )
}
