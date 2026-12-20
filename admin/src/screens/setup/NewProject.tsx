// /new: create a project from its name (instance admins). 0.14: one screen, no wizard; the project starts empty and
// its dashboard guides the rest. Beside the form: how to let an agent create it (components/project-setup/NewProjectForm.tsx).
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { FolderPlus } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { BrandMark } from '@/components/app/Brand'
import { ThemeToggle } from '@/components/app/theme'
import { UserMenu } from '@/components/app/UserMenu'
import { EmptyState, PageHeader } from '@/components/app/common'
import { AgentCreateCard, NewProjectForm } from '@/components/project-setup/NewProjectForm'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { canCreateIn, useCurrentOrg } from '@/lib/organizations' // 0.18 (WS-O2)
import { BackLink } from '@/components/app/detail-page'

export function NewProjectPage() {
  const { me } = useAuth()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [name, setName] = useState('')
  // 0.18: developers and administrators of an organization create projects in it; the superadmin anywhere. With
  // several such organizations the form asks which one (the current one preselected, or ?org=).
  const orgs = useCurrentOrg(params.get('org') ?? undefined)
  const eligible = orgs.orgs.filter((o) => canCreateIn(o, orgs.superadmin))
  const [picked, setPicked] = useState<string | null>(null)
  const orgId = picked ?? (eligible.some((o) => o.id === orgs.current?.id) ? orgs.current!.id : eligible[0]?.id)
  const allowed = orgs.supported ? eligible.length > 0 : !!me?.user.isInstanceAdmin
  const orgField = orgs.supported && eligible.length > 1 ? (
    <div className="space-y-2">
      <Label htmlFor="project-org">Organization</Label>
      <Select value={orgId} onValueChange={setPicked}>
        <SelectTrigger id="project-org" className="w-full sm:w-80" data-testid="new-project-org"><SelectValue placeholder="Pick an organization" /></SelectTrigger>
        <SelectContent>{eligible.map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">Its members, modules and quotas apply to the project. An administrator can transfer it later.</p>
    </div>
  ) : null
  const singleOrg = orgs.supported && eligible.length === 1 ? eligible[0] : undefined
  return (
    <div className="min-h-svh bg-muted/20">
      <header className="flex h-12 items-center gap-2 border-b bg-background px-4">
        <Link to="/projects" className="rounded-md focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" aria-label="Projects"><BrandMark /></Link>
        <div className="flex-1" />
        <ThemeToggle />
        <UserMenu />
      </header>
      <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-10">
        <BackLink to="/projects" testId="new-project-back" className="mb-4">Projects</BackLink>
        {allowed ? (
          <div className="space-y-6">
            <PageHeader title="New project" description={<>Give it a name{singleOrg && orgs.orgs.length > 1 ? <> (in <span className="font-medium text-foreground">{singleOrg.name}</span>)</> : ''}. You build the content model afterwards, by hand or with an agent.</>} />
            <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <section aria-label="Create a project" className="rounded-xl border bg-card p-5 shadow-sm sm:p-6">
                <NewProjectForm name={name} onNameChange={setName} onCreated={(p) => navigate(`/p/${p.id}`)} organizationId={orgs.supported ? orgId : undefined} orgField={orgField}
                  leading={<Button type="button" variant="ghost" asChild><Link to="/projects">Cancel</Link></Button>} />
              </section>
              <AgentCreateCard name={name} />
            </div>
          </div>
        ) : orgs.isLoading ? <div className="space-y-4" aria-busy="true"><Skeleton className="h-8 w-48" /><Skeleton className="h-64 rounded-xl" /></div> : (
          <EmptyState icon={FolderPlus} title={orgs.supported ? 'You cannot create projects here' : 'Only instance admins create projects'} action={<Button variant="outline" asChild><Link to="/projects">Back to projects</Link></Button>}>
            {orgs.supported ? 'Creating projects needs the Developer or Administrator role in an organization (that is not suspended). Ask an organization administrator.' : 'Ask an instance admin to create the project and invite you.'}
          </EmptyState>
        )}
      </main>
    </div>
  )
}
