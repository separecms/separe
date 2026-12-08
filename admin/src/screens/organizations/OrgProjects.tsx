// 0.18 (WS-O2): Organization › Projects. Everyone sees the projects they can open; developers and administrators
// create projects here (quota checked); administrators transfer a project to another organization where they are a
// developer or administrator (the superadmin: any), with a dry-run preview and a confirmation.
import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRightLeft, FolderKanban, FolderPlus, Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { orgApi, orgKeys, quotaMessage, type OrgProject } from '@/lib/organizations'
import { ago } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { DataTable, type Column } from '@/components/app/data-table'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState, ErrorState } from '@/components/app/common'
import { QuotaAlert } from '@/components/organizations/QuotaAlert'
import { TransferDialog } from '@/components/organizations/TransferDialog'
import { SettingsHeader } from '@/screens/settings/shared'
import { useOrg } from './context'

function ErrorAlert({ error }: { error: unknown }) {
  if (!error) return null
  if (quotaMessage(error)) return <QuotaAlert error={error} />
  const d = describeError(error)
  return <Alert variant="destructive" role="alert"><AlertTitle>{d.title}</AlertTitle>{d.description && <AlertDescription>{d.description}</AlertDescription>}</Alert>
}

export function OrgProjects() {
  const { oid, org, access, suspended } = useOrg()
  const q = useQuery({ queryKey: orgKeys.projects(oid), queryFn: () => orgApi.projects(oid) })
  const [createOpen, setCreateOpen] = useState(false)
  const [transfer, setTransfer] = useState<OrgProject | null>(null)
  const canCreate = access.developer && !suspended
  const canTransfer = access.admin && !suspended
  const projects = q.data ?? []
  return (
    <>
      <SettingsHeader title="Projects" description={access.member && !access.developer ? 'The projects of this organization you can open.' : `Every project of ${org.name}. Its members, modules and quotas apply to them.`}
        actions={canCreate && <Button onClick={() => setCreateOpen(true)} data-testid="org-new-project"><Plus />New project</Button>} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? <Skeleton className="h-40 rounded-xl" /> : projects.length === 0 ? (
        <EmptyState icon={FolderKanban} variant="card" title={canCreate ? 'No projects yet' : 'No projects you can open'}
          action={canCreate && <Button onClick={() => setCreateOpen(true)}><FolderPlus />Create a project</Button>}>
          {canCreate ? 'A project is one website\'s content, media, forms and settings.' : 'A project admin can invite you to a project of this organization.'}
        </EmptyState>
      ) : (
        <DataTable label="Projects" testId="org-projects" rows={projects} rowKey={(p) => p.id} maxHeight={null} hidePager
          rowProps={(p) => ({ 'data-testid': `org-project-${p.id}` })}
          columns={[
            { id: 'project', header: 'Project', cell: (p) => <>
              <Link to={`/p/${p.id}`} className="font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">{p.name}</Link>
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs text-muted-foreground">{p.id}{p.archivedAt && <Badge variant="outline" className="h-4 px-1 font-sans text-[10px]">Archived</Badge>}</div>
            </> },
            { id: 'created', header: 'Created', showFrom: 'lg', className: 'text-muted-foreground', cell: (p) => (p.createdAt ? ago(p.createdAt) : '–') },
            ...(canTransfer ? [{ id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (p) => (
              <Button variant="ghost" size="icon-sm" aria-label={`Transfer ${p.name} to another organization`} title="Transfer to another organization" onClick={() => setTransfer(p)} data-testid={`transfer-${p.id}`}><ArrowRightLeft /></Button>
            ) } satisfies Column<OrgProject>] : []),
          ] satisfies Column<OrgProject>[]} />
      )}
      <CreateProjectDialog open={createOpen} onOpenChange={setCreateOpen} />
      <TransferDialog project={transfer} from={{ id: oid, name: org.name }} onClose={() => setTransfer(null)} />
    </>
  )
}

function CreateProjectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { oid, org } = useOrg()
  const qc = useQueryClient()
  const { refresh } = useAuth()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const close = (o: boolean) => { if (!o) { setName(''); setError(null) } onOpenChange(o) }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      const r = await orgApi.createProject(oid, { name: name.trim() })
      await Promise.all([refresh(), qc.invalidateQueries({ queryKey: ['organization', oid] }), qc.invalidateQueries({ queryKey: orgKeys.list }), qc.invalidateQueries({ queryKey: ['projects'] })])
      toast.success(`“${r.project.name}” created`)
      close(false)
      navigate(`/p/${r.project.id}`)
    } catch (err) { setError(err) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="space-y-5">
          <DialogHeader><DialogTitle>New project in {org.name}</DialogTitle><DialogDescription>It starts empty; its dashboard walks you through the content model, forms and the website.</DialogDescription></DialogHeader>
          <div className="space-y-2"><Label htmlFor="org-project-name">Project name</Label><Input id="org-project-name" required autoFocus maxLength={120} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme website" /></div>
          <ErrorAlert error={error} />
          <DialogFooter><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button><Button disabled={busy || !name.trim()} data-testid="org-create-project">{busy && <Loader2 className="animate-spin" />}Create project</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Pick the target, preview the transfer (dry run), then confirm. */
