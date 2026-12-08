// 0.34 (TES-365): how long activity stays in the database and what happens after. A project's Settings › Activity,
// and the Settings tab of the organization's and the instance's Activity page. Retention 7–3650 days (default 90);
// older events move into monthly compressed archive files (kept for N months, 0 = forever) that are copied to the
// backup targets, or are deleted when the archive is off (TES-370). The server says where archives are copied
// (`backupTargets`). The instance also sets how client IPs of instance and organization events are kept.
// TES-485: what is recorded: the categories (security and access always, plus what the instance requires), and on a
// project whether agents' MCP reads are events. Values above the instance's limits are disabled with the reason.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, Bot, HardDrive, ListChecks, Lock, Timer } from 'lucide-react'
import { toast } from 'sonner'
import { ALL_CATEGORIES, CATEGORY_LABEL, activityKeys, type ActivityApi, type ActivityIp, type ActivitySettings } from '@/lib/activity'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'
import { KeptFor } from '@/screens/settings/shared'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { UnsavedChangesGuard } from '@/lib/unsaved-guard'

const PRESETS = [30, 90, 180, 365, 730]
/** TES-485: what each category holds, for the "What is recorded" checklist. */
export const CATEGORY_HINT: Record<string, string> = {
  content: 'Documents: created, edited, published, deleted, releases, schedules, redirects',
  media: 'Uploads, replacements, metadata, deletions',
  schema: 'Schema saves, field renames, the schema owner',
  access: 'Members, invitations, roles, tokens, OAuth consents',
  settings: 'Project, dataset, webhook, email, analytics, structure and language settings',
  plugins: 'Plugins turned on or off, their options and settings pages',
  automations: 'Automations saved, enabled, paused, run; their secrets',
  data: 'Exports, imports, backups, snapshots, archives, downloads',
  security: 'Sign-ins, failed sign-ins, passwords, two-factor, sessions, refused requests, the firewall',
  agents: 'MCP calls, AI actions, the AI assistant, agent reviews and approvals',
  system: 'Anything else',
}
const IP_RANK: Record<ActivityIp, number> = { none: 0, hash: 1, truncate: 2, full: 3 }
const IP: { id: ActivityIp; label: string; desc: string }[] = [
  { id: 'truncate', label: 'Truncate', desc: 'Keep the network only (203.0.113.0). Default.' },
  { id: 'hash', label: 'Hash', desc: 'A keyed hash that changes every day.' },
  { id: 'full', label: 'Full address', desc: 'Useful against abuse; personal data under the GDPR.' },
  { id: 'none', label: "Don't store", desc: 'No IP in instance and organization events.' },
]

export function ActivitySettingsPanel({ api, scopeKey, canEdit, scopeName, backupsPath, retentionPath, className }: {
  api: ActivityApi
  /** Query-key scope (the project id, "org:<id>", "instance"). */
  scopeKey: string
  canEdit: boolean
  /** "project", "organization" or "server", for the copy. */
  scopeName: string
  /** Where the backup targets are configured (a project's Settings › Data › Backups). */
  backupsPath?: string
  /** TES-517 (B14): a project's retention is edited on Settings › Data retention; given, the days are shown with a link. */
  retentionPath?: string
  className?: string
}) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: activityKeys.of(scopeKey, 'settings'), queryFn: () => api.settings() })
  const [s, setS] = useState<ActivitySettings | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (q.data) setS(q.data.settings) }, [q.data])
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data || !s) return <div className={cn('max-w-3xl space-y-3', className)} aria-busy="true"><Skeleton className="h-36" /><Skeleton className="h-44" /></div>
  const { limits, defaults, backupTargets, instanceLimits, level } = q.data
  const required = new Set(instanceLimits.requiredCategories)
  const editable = canEdit && q.data.canManage
  const [minD, maxD] = limits.retentionDays
  const [minM, maxM] = limits.archiveMonths
  const dirty = JSON.stringify(s) !== JSON.stringify(q.data.settings)
  const invalid = !Number.isInteger(s.retentionDays) || s.retentionDays < minD || s.retentionDays > maxD ? `Keep events between ${minD} and ${maxD} days.`
    : s.archiveEnabled && (!Number.isInteger(s.archiveMonths) || s.archiveMonths < minM || s.archiveMonths > maxM) ? `Keep archive files between ${minM} and ${maxM} months (0 keeps them forever).` : null
  const save = async () => {
    if (invalid) return
    setBusy(true)
    try {
      const r = await api.saveSettings(s, level)
      qc.setQueryData(activityKeys.of(scopeKey, 'settings'), r)
      qc.invalidateQueries({ queryKey: activityKeys.of(scopeKey, 'archive') })
      toast.success('Activity settings saved')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <form className={cn('max-w-3xl space-y-4', className)} onSubmit={(e) => { e.preventDefault(); save() }} data-testid="activity-settings">
      {!editable && <p className="flex items-center gap-2 rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground"><Lock className="size-4" />Only admins of this {scopeName} can change these settings.</p>}
      <fieldset disabled={!editable || busy} className="space-y-4">
        <section className="rounded-xl border bg-card p-4" data-testid="activity-categories">
          <h2 className="flex items-center gap-2 text-sm font-semibold"><ListChecks className="size-4 text-muted-foreground" />What is recorded</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">The areas this {scopeName}'s log records. Security and access are always recorded{instanceLimits.requiredCategories.length > 2 ? ', and so is what this server requires' : ''}. Turning an area off does not delete its earlier events.</p>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2">
            {ALL_CATEGORIES.map((c) => {
              const locked = required.has(c)
              const on = locked || s.categories.includes(c)
              return (
                <li key={c}>
                  <label className="flex h-full cursor-pointer items-start gap-3 rounded-lg border p-3 has-[:disabled]:cursor-default">
                    <Checkbox checked={on} disabled={locked} className="mt-0.5" aria-describedby={`act-cat-${c}`} data-testid={`activity-category-${c}`}
                      onCheckedChange={(v) => setS({ ...s, categories: v ? [...new Set([...s.categories, c])] : s.categories.filter((x) => x !== c) })} />
                    <span className="min-w-0 text-sm"><span className="font-medium">{CATEGORY_LABEL[c] ?? c}</span>{locked && <span className="ml-1.5 text-xs text-muted-foreground">always</span>}
                      <span id={`act-cat-${c}`} className="block text-xs text-muted-foreground">{CATEGORY_HINT[c]}</span></span>
                  </label>
                </li>
              )
            })}
          </ul>
          {level === 'project' && (
            <div className="mt-3 flex items-start justify-between gap-4 rounded-lg border p-3">
              <div className="grid gap-0.5">
                <Label htmlFor="act-agent-reads" className="flex items-center gap-1.5"><Bot className="size-4 text-muted-foreground" />Record agents' reads</Label>
                <p id="act-agent-reads-hint" className="text-xs text-muted-foreground">
                  {instanceLimits.agentReads
                    ? 'Every MCP read tool call (queries, documents, the schema) becomes an mcp.read event: who read what, through which tool. Off by default: reads are in Analytics, without the arguments.'
                    : 'This server does not record agents\' reads (an instance limit).'}
                </p>
              </div>
              <Switch id="act-agent-reads" checked={!!s.agentReads && instanceLimits.agentReads} disabled={!instanceLimits.agentReads || !s.categories.includes('agents')} onCheckedChange={(v) => setS({ ...s, agentReads: v })} aria-describedby="act-agent-reads-hint" data-testid="activity-agent-reads" />
            </div>
          )}
        </section>
        <section className="rounded-xl border bg-card p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold"><Timer className="size-4 text-muted-foreground" />Retention</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">How long events stay in the database, searchable and filterable here and over MCP. Default {defaults.retentionDays} days.</p>
          {retentionPath ? <KeptFor className="mt-4" label="Events are kept for" kept={`${s.retentionDays} days`} to={retentionPath} /> : (
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="act-retention">Keep events for</Label>
              <div className="flex items-center gap-2">
                <Input id="act-retention" type="number" inputMode="numeric" min={minD} max={maxD} value={Number.isFinite(s.retentionDays) ? s.retentionDays : ''} className="w-28 tabular-nums"
                  onChange={(e) => setS({ ...s, retentionDays: e.target.value === '' ? NaN : Math.round(Number(e.target.value)) })} aria-describedby="act-retention-hint" />
                <span className="text-sm text-muted-foreground">days</span>
              </div>
            </div>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Common periods">
              {PRESETS.filter((d) => d <= maxD).map((d) => <Button key={d} type="button" size="sm" variant={s.retentionDays === d ? 'secondary' : 'ghost'} className="h-8 px-2 text-xs" onClick={() => setS({ ...s, retentionDays: d })}>{d >= 365 ? `${d / 365} year${d === 365 ? '' : 's'}` : `${d} days`}</Button>)}
            </div>
          </div>
          )}
          <p id="act-retention-hint" className="mt-2 text-xs text-muted-foreground">From {minD} to {maxD} days{maxD < 3650 ? ' (the most this server allows)' : ''}. A daily job {s.archiveEnabled ? 'moves older events into the archive' : 'deletes older events'} and frees their space in the database.</p>
        </section>
        <section className="rounded-xl border bg-card p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold"><Archive className="size-4 text-muted-foreground" />Archive</h2>
          <div className="mt-3 flex items-start justify-between gap-4 rounded-lg border p-3">
            <div className="grid gap-0.5">
              <Label htmlFor="act-archive">Keep an archive</Label>
              <p id="act-archive-hint" className="text-xs text-muted-foreground">
                {s.archiveEnabled
                  ? 'Older events are not lost: they go into one compressed file per month, which you can download and search on the Archive tab (read-only).'
                  : `Events older than ${Number.isFinite(s.retentionDays) ? s.retentionDays : defaults.retentionDays} days are deleted for good. Files archived earlier stay ${s.archiveMonths > 0 ? `until they are ${s.archiveMonths} months old` : 'until you delete them'}.`}
              </p>
            </div>
            <Switch id="act-archive" checked={s.archiveEnabled} onCheckedChange={(v) => setS({ ...s, archiveEnabled: v })} aria-describedby="act-archive-hint" data-testid="activity-archive-switch" />
          </div>
          {s.archiveEnabled && <div className="mt-4 space-y-4">
            <div className="grid gap-1.5">
              <Label htmlFor="act-months">Keep archive files for</Label>
              <div className="flex items-center gap-2">
                <Input id="act-months" type="number" inputMode="numeric" min={minM} max={maxM} value={Number.isFinite(s.archiveMonths) ? s.archiveMonths : ''} className="w-28 tabular-nums"
                  onChange={(e) => setS({ ...s, archiveMonths: e.target.value === '' ? NaN : Math.round(Number(e.target.value)) })} />
                <span className="text-sm text-muted-foreground">months</span>
              </div>
              <p className="text-xs text-muted-foreground">0 keeps them forever. Default {defaults.archiveMonths} months ({Math.round(defaults.archiveMonths / 12)} years).</p>
            </div>
            <div className="space-y-1.5">
              <p className="flex items-center gap-2 text-sm font-medium"><HardDrive className="size-4 text-muted-foreground" />Copied to</p>
              {backupTargets?.length ? (
                <ul className="flex flex-wrap gap-1.5" data-testid="archive-targets">{backupTargets.map((t) => <li key={t.id} className="rounded-md border bg-muted/40 px-2 py-0.5 text-xs">{t.name}{t.kind && <span className="ml-1 text-muted-foreground">{t.kind}</span>}</li>)}</ul>
              ) : <p className="text-xs text-muted-foreground" data-testid="archive-targets-none">{backupTargets ? "This server's data folder only" : "This server's data folder"} (<span className="font-mono">archive/activity/</span>){backupTargets ? '' : ", and the project's backup targets"}.</p>}
              <p className="text-xs text-muted-foreground">
                {scopeName === 'project'
                  ? <>Archive files go to the same backup targets as this project's backups{backupsPath ? <>, configured in <Link className="underline underline-offset-4" to={backupsPath}>Backups</Link></> : ''}.</>
                  : <>Archives of this {scopeName}'s own events have no backup targets: keep <span className="font-mono">data/archive/</span> in your server backups. Each project's archives go to that project's backup targets.</>}
                </p>
            </div>
          </div>}
        </section>
        {s.ip !== undefined && (
          <section className="rounded-xl border bg-card p-4">
            <h2 className="text-sm font-semibold">Client IP addresses</h2>
            <p className="mt-0.5 mb-3 text-xs text-muted-foreground">For instance and organization events (sign-ins, users, organizations). Project events follow each project's analytics IP setting.</p>
            <RadioGroup value={s.ip} onValueChange={(v) => setS({ ...s, ip: v as ActivityIp })} aria-label="Client IP addresses" className="gap-2 sm:grid-cols-2">
              {IP.map((o) => (
                <label key={o.id} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[:disabled]:cursor-default has-[:disabled]:opacity-60 has-[[data-state=checked]]:border-foreground/30 has-[[data-state=checked]]:bg-muted/40">
                  <RadioGroupItem value={o.id} className="mt-0.5" disabled={!!instanceLimits.maxIp && IP_RANK[o.id] > IP_RANK[instanceLimits.maxIp]} />
                  <span className="text-sm"><span className="font-medium">{o.label}</span><span className="block text-xs text-muted-foreground">{o.desc}</span></span>
                </label>
              ))}
            </RadioGroup>
          </section>
        )}
        <section className="rounded-xl border bg-card p-4 text-xs text-muted-foreground">
          <h2 className="mb-1 text-sm font-semibold text-foreground">Privacy</h2>
          {s.ip === undefined ? 'IP addresses follow the analytics IP setting (truncated by default). ' : ''}The log never stores content values (only the changed field paths), secrets or request bodies. Events of private datasets are visible only to readers of that dataset; exports and archive downloads are recorded too.
        </section>
      </fieldset>
      {editable && (
        <div className="flex items-center justify-end gap-2">
          {invalid && <p className="mr-auto text-xs text-destructive" role="alert">{invalid}</p>}
        <UnsavedChangesGuard dirty={dirty} />
          <Button type="button" variant="ghost" disabled={!dirty || busy} onClick={() => setS(q.data!.settings)}>Reset</Button>
          <Button type="submit" disabled={!dirty || busy || !!invalid}>Save</Button>
        </div>
      )}
    </form>
  )
}
