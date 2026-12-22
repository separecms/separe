// TES-925: "New project from a snapshot": from the snapshot's page (project and snapshot are given), Organization
// settings › Backups (both are chosen here) and Deleted projects (the project is given). It says before what comes along,
// what is off and what stays behind (a dry run of the server), and lists it after with links into the new project.
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Loader2 } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { toastError } from '@/lib/toast'
import { andList, formatBytes, plural } from '@/lib/format'
import { fullDate } from '@/lib/time'
import { deletedProjectsKey } from '@/lib/deleted-projects'
import { kindLabel } from '@/lib/snapshots'
import { projectSnapshotsApi, projectSnapshotsKey, useSourceProjects, type NewProjectFromSnapshot, type SetUpAgain, type SourceProject, type SourceSnapshot, type SourceState } from '@/lib/project-snapshots'
import { ErrorState } from '@/components/app/common'
import { Notice } from '@/components/app/Notice'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'

/** What the dialog starts from: nothing (choose a project), a project, or one of its snapshots. */
export interface NewProjectSource { project?: { id: string; name: string }; snapshot?: { id: string; targetId: string } }

const GROUPS: [SourceState, string][] = [['live', 'Projects'], ['deleted', 'Deleted projects'], ['gone', 'Deleted for good']]
const keyOf = (s: { id: string; targetId: string }) => `${s.targetId}/${s.id}`
const snapshotLine = (s: SourceSnapshot) => `${s.label || `${kindLabel(s.kind)} snapshot`}, ${plural(s.documents, 'document')}, ${s.target}`

export function NewProjectFromSnapshotDialog({ oid, from, onOpenChange }: { oid: string; /** null: closed. */ from: NewProjectSource | null; onOpenChange: (open: boolean) => void }) {
  const [busy, setBusy] = useState(false)
  const [made, setMade] = useState<NewProjectFromSnapshot | null>(null)
  const close = (o: boolean) => { if (!busy && !o) onOpenChange(false) }
  // What it shows stays while it closes; the next start begins anew.
  const [shown, setShown] = useState({ from, n: 0 })
  if (from && from !== shown.from) { setShown({ from, n: shown.n + 1 }); setMade(null) }
  return (
    <Dialog open={!!from} onOpenChange={close}>
      <DialogContent className="max-h-[calc(100dvh-4rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-2xl" data-testid="new-project-from-snapshot">
        {made ? <Result r={made} onClose={() => onOpenChange(false)} /> : shown.from && <Form key={shown.n} oid={oid} from={shown.from} busy={busy} setBusy={setBusy} onMade={setMade} onCancel={() => close(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function Form({ oid, from, busy, setBusy, onMade, onCancel }: { oid: string; from: NewProjectSource; busy: boolean; setBusy: (b: boolean) => void; onMade: (r: NewProjectFromSnapshot) => void; onCancel: () => void }) {
  const qc = useQueryClient()
  const { refresh } = useAuth()
  const [picked, setPicked] = useState<SourceProject | null>(null)
  const source = from.project ?? picked
  const projects = useSourceProjects(oid, !from.project)
  const list = useQuery({ queryKey: [...projectSnapshotsKey(oid), source?.id], queryFn: () => projectSnapshotsApi.snapshots(oid, source!.id), enabled: !!source && !from.snapshot })
  const [chosen, setChosen] = useState('')
  const snapshots = list.data?.snapshots ?? []
  const snapshot = from.snapshot ?? snapshots.find((s) => keyOf(s) === chosen) ?? snapshots[0]
  // The suggested name follows the project until the person writes one.
  const [typed, setTyped] = useState<string | null>(null)
  const name = typed ?? (source ? `${source.name} (restored)` : '')
  const preview = useQuery({
    queryKey: [...projectSnapshotsKey(oid), source?.id, snapshot && keyOf(snapshot), 'preview'], staleTime: 0, retry: false,
    queryFn: () => projectSnapshotsApi.make(oid, source!.id, snapshot!.id, { target: snapshot!.targetId, dryRun: true }), enabled: !!source && !!snapshot,
  })
  const submit = async () => {
    if (busy || !preview.data || !name.trim()) return
    setBusy(true)
    try {
      const r = await projectSnapshotsApi.make(oid, source!.id, snapshot!.id, { target: snapshot!.targetId, name: name.trim() })
      await Promise.all([qc.invalidateQueries({ queryKey: ['projects'] }), qc.invalidateQueries({ queryKey: ['organization'] }), qc.invalidateQueries({ queryKey: deletedProjectsKey }), refresh()])
      onMade(r)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <form className="contents" onSubmit={(e) => { e.preventDefault(); void submit() }}>
      <DialogHeader>
        <DialogTitle>New project from a snapshot</DialogTitle>
        <DialogDescription>Makes another project in this organization with the content of the snapshot. {from.project ? <>“{from.project.name}”</> : 'The project it comes from'} is not changed.</DialogDescription>
      </DialogHeader>
      <div className="-mx-6 min-h-0 space-y-5 overflow-y-auto px-6 py-1">
        {!from.project && (projects.error ? <ErrorState size="compact" error={projects.error} onRetry={() => projects.refetch()} /> : (
          <div className="space-y-2">
            <Label htmlFor="nps-project">Project</Label>
            <Select value={picked?.id ?? ''} disabled={busy || !projects.data?.projects.length} onValueChange={(id) => { setPicked(projects.data!.projects.find((p) => p.id === id) ?? null); setChosen('') }}>
              <SelectTrigger id="nps-project" className="w-full" data-testid="nps-project"><SelectValue placeholder={projects.isLoading ? 'Loading' : projects.data?.projects.length ? 'Choose a project' : 'No project has a snapshot yet'} /></SelectTrigger>
              <SelectContent>{GROUPS.map(([state, label]) => { const xs = projects.data?.projects.filter((p) => p.state === state) ?? []; return xs.length > 0 && (
                <SelectGroup key={state}><SelectLabel>{label}</SelectLabel>{xs.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}{p.unknownOwner && <span className="text-muted-foreground">of an unknown organization</span>}</SelectItem>)}</SelectGroup>) })}</SelectContent>
            </Select>
          </div>))}
        {source && !from.snapshot && (list.error ? <ErrorState size="compact" error={list.error} onRetry={() => list.refetch()} /> : (
          <div className="space-y-2">
            <Label htmlFor="nps-snapshot">Snapshot</Label>
            {!list.data ? <Skeleton className="h-9" /> : snapshots.length ? (
              <Select value={snapshot ? keyOf(snapshot) : ''} disabled={busy} onValueChange={setChosen}>
                <SelectTrigger id="nps-snapshot" className="w-full" data-testid="nps-snapshot"><SelectValue /></SelectTrigger>
                <SelectContent>{snapshots.map((s) => <SelectItem key={keyOf(s)} value={keyOf(s)}><span className="tabular-nums">{fullDate(s.createdAt)}</span><span className="truncate text-muted-foreground">{snapshotLine(s)}</span></SelectItem>)}</SelectContent>
              </Select>
            ) : <p className="text-sm text-muted-foreground">No snapshot of this project can be read.</p>}
            {!!list.data?.more && <p className="text-xs text-muted-foreground">The newest {snapshots.length} are listed; {plural(list.data.more, 'older snapshot')} {list.data.more === 1 ? 'is' : 'are'} stored too.</p>}
            {list.data?.unreadable.map((u) => <Notice key={u.targetId} size="sm">“{u.name}” did not answer: {u.error}</Notice>)}
          </div>))}
        {source && snapshot && <>
          <div className="space-y-2">
            <Label htmlFor="nps-name">Name of the new project</Label>
            <Input id="nps-name" value={name} maxLength={120} disabled={busy} autoComplete="off" onChange={(e) => setTyped(e.target.value)} data-testid="nps-name" />
          </div>
          {preview.error ? <ErrorState size="compact" error={preview.error} onRetry={() => preview.refetch()} /> : !preview.data || preview.isFetching
            ? <div className="space-y-3" aria-busy="true" aria-label="Reading the snapshot"><Skeleton className="h-14" /><Skeleton className="h-36" /></div> : <Preview r={preview.data} />}
        </>}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button disabled={busy || preview.isFetching || !preview.data || !name.trim()} data-testid="nps-submit">{busy && <Loader2 className="animate-spin" />}{busy ? 'Making the project' : 'Make the project'}</Button>
      </DialogFooter>
    </form>
  )
}

function Preview({ r }: { r: NewProjectFromSnapshot }) {
  const b = r.brings
  const more = [b.files && `${plural(b.files, 'file')} (${formatBytes(b.bytes)})`, b.comments && plural(b.comments, 'comment'), b.discussions && plural(b.discussions, 'discussion'), b.redirects && plural(b.redirects, 'redirect'), b.roles && plural(b.roles, 'custom role')].filter((x): x is string => !!x)
  return (
    <div className="space-y-5" data-testid="nps-preview">
      <section className="space-y-1.5">
        <h3 className="text-sm font-medium">Comes along</h3>
        <p className="text-muted-foreground">{andList([plural(b.types, 'type'), ...b.datasets.map((d) => `${plural(d.documents, 'document')} in ${d.name} (${d.visibility}${d.drafts ? `, ${plural(d.drafts, 'draft')}` : ''})`), ...more])}.</p>
      </section>
      <Again title="Off in the new project" items={r.off} testId="nps-off" />
      <Again title="Does not come along" items={r.notBrought} testId="nps-not-brought" />
      <Remarks r={r} />
    </div>
  )
}

const Remarks = ({ r }: { r: NewProjectFromSnapshot }) => <>
  {r.filesMissing > 0 && <Notice size="sm">{plural(r.filesMissing, 'file')} of the snapshot {r.filesMissing === 1 ? 'is' : 'are'} missing. The documents that use {r.filesMissing === 1 ? 'it' : 'them'} come without.</Notice>}
  {r.warnings.map((w) => <Notice key={w} size="sm">{w}</Notice>)}
</>

/** What a person sets up again; with `to` each one is a link into the new project. */
function Again({ title, items, to, testId }: { title: ReactNode; items: SetUpAgain[]; to?: (screen: string) => string; testId: string }) {
  return (
    <section className="space-y-1.5">
      <h3 className="text-sm font-medium">{title}</h3>
      <ul className="divide-y rounded-md border" data-testid={testId}>
        {items.map((x) => {
          const text = <div className="min-w-0 flex-1"><div className="font-medium">{x.title}{!!x.count && <span className="font-normal text-muted-foreground"> ({x.count.toLocaleString('en')} in the original)</span>}</div><div className="text-xs text-muted-foreground">{x.note}</div></div>
          return <li key={x.key} data-key={x.key}>{to ? <Link to={to(x.screen)} className="flex items-center gap-3 px-3 py-2 outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">{text}<ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden /></Link> : <div className="flex px-3 py-2">{text}</div>}</li>
        })}
      </ul>
    </section>
  )
}

function Result({ r, onClose }: { r: NewProjectFromSnapshot; onClose: () => void }) {
  const p = r.project!, base = `/p/${p.id}/${p.dataset}`
  const to = (screen: string) => `${base}/${screen}`
  return (
    <>
      <DialogHeader>
        <DialogTitle className="[overflow-wrap:anywhere]">“{p.name}” is ready</DialogTitle>
        <DialogDescription>From the snapshot of “{r.source.name}”, {fullDate(r.snapshot.createdAt)}. Set up what the new project needs:</DialogDescription>
      </DialogHeader>
      <div className="-mx-6 min-h-0 space-y-5 overflow-y-auto px-6 py-1" data-testid="nps-result" data-project={p.id}>
        <Remarks r={r} />
        <Again title="Off in the new project" items={r.off} to={to} testId="nps-off" />
        <Again title="Did not come along" items={r.notBrought} to={to} testId="nps-not-brought" />
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>Close</Button>
        <Button asChild><Link to={base} data-testid="nps-open">Open the project</Link></Button>
      </DialogFooter>
    </>
  )
}
