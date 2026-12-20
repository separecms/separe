// Settings › Data › Promote (it was Settings → Deploy): promote one dataset into another (staging → production) and copy the project to
// another Separe server (C4: it was "deploy"), both with a diff preview before anything is written. WS-E.
import { useMemo, useState } from 'react'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Loader2, Rocket, Send, Server } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { dataopsApi, dkeys, type PromoteResult, type RestoreResult } from '@/lib/dataops'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EmptyState } from '@/components/app/common'
import { CommentRestoreLine, DiffCounts, DiffList, RedirectRestoreLine } from '@/components/dataops/DiffView'
import { ReadOnlyNotice, SettingRow, SettingsHeader } from '@/screens/settings/shared'
import { toastError } from '@/lib/toast'

export function DeploySettings() {
  const p = useProject()
  const admin = p.can('admin')
  return (
    <div className="space-y-6">
      <SettingsHeader title="Promote" description="Promote content between datasets of this project, or copy this project to another Separe server. Every write takes a safety snapshot of what it replaces." />
      <ReadOnlyNotice />
      {admin && <><PromoteCard /><CopyToServerCard /></>}
    </div>
  )
}

function PromoteCard() {
  const p = useProject()
  const d = useMemo(() => dataopsApi(p.papi), [p.papi])
  const qc = useQueryClient()
  const names = p.datasets.map((x) => x.name)
  // ?from=<name>&to=<name> (from a dataset's detail page) preselect the datasets.
  const [params] = useSearchParams()
  const known = (v: string | null) => (v && names.includes(v) ? v : null)
  const [from, setFrom] = useState(known(params.get('from')) ?? names.find((n) => n !== p.project.settings.defaultDataset) ?? names[0])
  const [to, setTo] = useState(known(params.get('to')) ?? (from === p.project.settings.defaultDataset ? names.find((n) => n !== from) ?? from : p.project.settings.defaultDataset))
  const [all, setAll] = useState(false)
  const [deleteMissing, setDeleteMissing] = useState(false)
  // TES-750: the managed redirects go along by default (the CLI's --no-redirects turns that off).
  const [redirects, setRedirects] = useState(true)
  const [preview, setPreview] = useState<PromoteResult | null>(null)
  const diff = preview?.diff ?? null
  const [busy, setBusy] = useState(false)
  const body = (dryRun: boolean) => ({ to, mode: all ? 'all' as const : 'published' as const, deleteMissing, dryRun, redirects })
  const reset = () => setPreview(null)
  const previewRun = async () => { setBusy(true); try { setPreview(await d.promote(from, body(true))) } catch (e) { toastError(e) } finally { setBusy(false) } }
  const rd = preview?.redirects
  const redirectChanges = rd?.carried ? rd.created + rd.updated : 0
  const promote = async () => {
    setBusy(true)
    try {
      const r = await d.promote(from, body(false))
      const rr = r.redirects.carried ? ` Redirects: ${r.redirects.created} added, ${r.redirects.updated} changed.` : ''
      toast.success(`Promoted ${from} → ${to}`, { description: `${r.result?.upserted ?? 0} written, ${r.result?.deleted ?? 0} removed.${rr} Safety snapshot: ${r.safetySnapshot ?? '—'}` })
      setPreview(null); qc.invalidateQueries()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  if (names.length < 2) return <section className="rounded-xl border"><EmptyState icon={ArrowRight} title="Promote needs two datasets">Create a “staging” dataset under Settings › Data › Datasets to stage content before it goes live.</EmptyState></section>
  return (
    <section aria-labelledby="promote-h" className="rounded-xl border px-5">
      <h2 id="promote-h" className="sr-only">Promote dataset</h2>
      <SettingRow label="Promote dataset" description="Copies published documents and assets. Drafts in the target stay untouched unless you mirror everything.">
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <Select value={from} onValueChange={(v) => { setFrom(v); reset() }}><SelectTrigger className="min-w-0 flex-1 sm:w-40 sm:flex-none" aria-label="From dataset"><SelectValue /></SelectTrigger><SelectContent>{names.map((n) => <SelectItem key={n} value={n}>{n}</SelectItem>)}</SelectContent></Select>
            <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <Select value={to} onValueChange={(v) => { setTo(v); reset() }}><SelectTrigger className="min-w-0 flex-1 sm:w-40 sm:flex-none" aria-label="To dataset"><SelectValue /></SelectTrigger><SelectContent>{names.filter((n) => n !== from).map((n) => <SelectItem key={n} value={n}>{n}</SelectItem>)}</SelectContent></Select>
          </div>
          <div className="flex flex-wrap gap-6">
            <label className="flex items-center gap-2 text-sm"><Switch checked={deleteMissing} onCheckedChange={(v) => { setDeleteMissing(v); reset() }} />Remove published documents missing in {from}</label>
            <label className="flex items-center gap-2 text-sm"><Switch checked={all} onCheckedChange={(v) => { setAll(v); reset() }} />Mirror exactly (drafts too)</label>
            <label className="flex items-center gap-2 text-sm"><Switch checked={redirects} onCheckedChange={(v) => { setRedirects(v); reset() }} />Promote redirects</label>
          </div>
          {preview && diff && (
            <div className="space-y-2">
              <DiffCounts diff={diff} /><DiffList diff={diff} />
              <PromoteNotes preview={preview} from={from} to={to} />
            </div>
          )}
          <div className="flex gap-2">
            <Button variant="outline" onClick={previewRun} disabled={busy || from === to}>{busy && !diff && <Loader2 className="animate-spin" />}Preview</Button>
            <Button onClick={promote} disabled={busy || !diff || from === to || diff.added + diff.changed + diff.removed + redirectChanges === 0}>{busy && diff ? <Loader2 className="animate-spin" /> : <Rocket />}Promote</Button>
          </div>
        </div>
      </SettingRow>
    </section>
  )
}

/** TES-750: what the promotion does with the redirects and which drafts stay behind (from the dry run). */
function PromoteNotes({ preview, from, to }: { preview: PromoteResult; from: string; to: string }) {
  const rd = preview.redirects
  return (
    <div className="space-y-1 text-xs text-muted-foreground" data-testid="promote-notes">
      {rd.carried ? (
        <>
          <p data-testid="promote-redirects">Redirects: {rd.created} added, {rd.updated} changed, {rd.unchanged} unchanged; {rd.kept} of {to} kept.</p>
          {rd.conflicts.length > 0 && (
            <div className="space-y-1">
              <p>{rd.conflicts.length} redirect{rd.conflicts.length === 1 ? '' : 's'} of {to} {rd.conflicts.length === 1 ? 'goes' : 'go'} to another destination; {from}'s wins:</p>
              <ul className="max-h-32 space-y-0.5 overflow-y-auto rounded-md border bg-muted/30 p-2 font-mono">
                {rd.conflicts.slice(0, 50).map((c) => <li key={`${c.site ?? ''}|${c.lang ?? ''}|${c.from}`} className="break-all">{c.from}: {c.target.to} → {c.source.to}</li>)}
              </ul>
            </div>
          )}
        </>
      ) : <p data-testid="promote-redirects">Redirects: not promoted; {rd.left} stay in {from}.</p>}
      {preview.draftsLeft > 0 && <p data-testid="promote-drafts-left">{preview.draftsLeft} draft{preview.draftsLeft === 1 ? '' : 's'} of {from} stay behind (only published documents are promoted).</p>}
    </div>
  )
}

function CopyToServerCard() {
  const p = useProject()
  const d = useMemo(() => dataopsApi(p.papi), [p.papi])
  const targets = useQuery({ queryKey: dkeys.targets(p.pid), queryFn: d.targets })
  const remotes = targets.data?.targets.filter((t) => t.kind === 'separe') ?? []
  const [target, setTarget] = useState('')
  const [schema, setSchema] = useState(true)
  const [settings, setSettings] = useState(true)
  const [preview, setPreview] = useState<RestoreResult | null>(null)
  const [busy, setBusy] = useState(false)
  const chosen = target || remotes[0]?.id || ''
  const run = async (dryRun: boolean) => {
    setBusy(true)
    try {
      const r = await d.copyToServer({ target: chosen, schema, settings, dryRun })
      if (dryRun) setPreview(r.remote)
      else { toast.success(`Copied to ${r.target}`, { description: `Snapshot ${r.snapshotId}. The remote kept safety snapshot ${r.remote.safetySnapshot ?? '—'}.` }); setPreview(null) }
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <section aria-labelledby="deploy-h" className="rounded-xl border px-5">
      <h2 id="deploy-h" className="sr-only">Copy to another server</h2>
      <SettingRow label="Copy to another server" description="Snapshots this project (content, schema, assets) and restores it on a project of another Separe server, for example from your laptop to production. Only new asset files are uploaded.">
        {targets.isLoading ? <Skeleton className="h-24" /> : !remotes.length ? (
          <EmptyState icon={Server} title="No Separe targets" variant="card" size="compact">Add a target of type “Separe instance” under Settings › Data › Backups, with an admin token of the remote project.</EmptyState>
        ) : (
          <div className="space-y-4">
            <Select value={chosen} onValueChange={(v) => { setTarget(v); setPreview(null) }}><SelectTrigger className="w-full" aria-label="Remote server"><SelectValue /></SelectTrigger>
              <SelectContent>{remotes.map((t) => <SelectItem key={t.id} value={t.id}>{t.name} · {String(t.config.url)}</SelectItem>)}</SelectContent></Select>
            <div className="flex flex-wrap gap-6">
              <label className="flex items-center gap-2 text-sm"><Switch checked={schema} onCheckedChange={(v) => { setSchema(v); setPreview(null) }} />Schema</label>
              <label className="flex items-center gap-2 text-sm"><Switch checked={settings} onCheckedChange={(v) => { setSettings(v); setPreview(null) }} />Settings (locales, sites)</label>
            </div>
            {preview && (
              <div className="space-y-3 rounded-lg border bg-muted/30 p-3">
                <p className="text-sm">Remote schema: <span className="font-medium">{preview.schema === 'restored' ? `${preview.schemaChanges} change(s)` : preview.schema}</span></p>
                {preview.datasets.map((x) => x.diff && <div key={x.dataset} className="space-y-2"><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{x.dataset}</span><DiffCounts diff={x.diff} /></div><DiffList diff={x.diff} max={50} /><CommentRestoreLine comments={x.comments} /><RedirectRestoreLine redirects={x.redirects} /></div>)}
              </div>
            )}
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => run(true)} disabled={busy}>{busy && !preview && <Loader2 className="animate-spin" />}Preview on remote</Button>
              <Button onClick={() => run(false)} disabled={busy || !preview}>{busy && preview ? <Loader2 className="animate-spin" /> : <Send />}Copy to server</Button>
            </div>
          </div>
        )}
      </SettingRow>
    </section>
  )
}
