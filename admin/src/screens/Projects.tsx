// Projects (/projects; 0.17: the Studio opens the last project, this list is one click away). 0.12 WS-B: each card says what the project needs next (the Getting started checklist) and, for its
// admins, whether something is failing (email, webhooks, backups); "New project" opens /new (0.14: just a name), and a
// new instance gets an invitation to create the first one. Data: GET /v1/projects?include=status.
// 0.16 WS-J: inside InstanceShell like every other instance page (the instance nav replaces the Users and Health cards).
// 0.18 (WS-O2): grouped by organization for people in several; "New project" creates in the current organization.
// TES-416 (0.43): with organizations, /projects opens the current organization's home (screens/organizations/OrgHome.tsx)
// and the grouped list moved to All organizations (AllOrganizations.tsx); both reuse the project list from here.
import { useState } from 'react'
import { Link, Navigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Archive, Blocks, Check, FolderPlus, Globe, Inbox, Plus } from 'lucide-react'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import type { Project } from '@/lib/types'
import { ago } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { needsDocumentLoad } from '@/lib/csp'
import { InstanceShell } from '@/screens/identity/Shell'
import { EmptyState, ErrorState, PageHeader } from '@/components/app/common'
import { TimeAgo } from '@/components/app/TimeAgo'
import { EntityMark } from '@/components/branding/BrandImages' // TES-830
import { orgHomePath, useCurrentOrg } from '@/lib/organizations' // 0.18 (WS-O2); TES-416

interface HealthIssue { id: string; level: 'warning' | 'error'; title: string; detail: string; href: string }
export interface ProjectStatus { done: number; total: number; members?: number; next: { id: string; title: string; description: string; href: string } | null; health?: { status: 'ok' | 'warning' | 'error' | 'setup'; issues: HealthIssue[] } }
export type ProjectWithStatus = Project & { status?: ProjectStatus }

export function ProjectsPage() {
  // TES-416: with organizations the home belongs to the current organization (/organizations/<id>); every organization
  // with its projects is /organizations. This list stays for servers without organizations.
  const orgs = useCurrentOrg()
  if (orgs.supported && orgs.current) return <Navigate to={orgHomePath(orgs.current.id)} replace />
  const waiting = orgs.isLoading && orgs.fetchStatus !== 'idle'
  return <InstanceShell wide>{waiting ? <ProjectsSkeleton /> : <PlainProjects />}</InstanceShell>
}

/** The project list without organizations: every project the person can open. */
function PlainProjects() {
  const { me } = useAuth()
  // WS-G (TES-209): archived projects are hidden unless "Show archived" is on.
  const [showArchived, setShowArchived] = useState(false)
  const q = useQuery({ queryKey: ['projects', showArchived, 'status'], queryFn: () => api<{ projects: ProjectWithStatus[]; archivedCount?: number }>('/v1/projects', { query: { include: 'status', ...(showArchived ? { archived: 'include' } : {}) } }) })
  const projects = q.data?.projects
  const archivedCount = q.data?.archivedCount ?? 0
  const admin = !!me?.user.isInstanceAdmin
  return (
    <>
      <PageHeader title="Projects" description={admin ? 'Open a project to edit its content, or set up a new website.' : 'Open a project to edit its content.'}
        actions={admin && !!projects?.length && <Button asChild><Link to="/new"><Plus />New project</Link></Button>} />
      {(archivedCount > 0 || showArchived) && <ShowArchived checked={showArchived} onChange={setShowArchived} count={archivedCount} className="-mt-4" />}
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? <ProjectsSkeleton grid /> : projects!.length === 0 ? (
        archivedCount > 0 ? <AllArchived onShow={() => setShowArchived(true)} />
          : admin ? <FirstProject /> : <EmptyState icon={FolderPlus} title="No projects yet">Ask an admin to invite you to a project.</EmptyState>
      ) : <ProjectList projects={projects!} />}
    </>
  )
}

/** "Show archived (n)": archived projects are hidden from project lists unless this is on. */
export function ShowArchived({ checked, onChange, count, className }: { checked: boolean; onChange: (v: boolean) => void; count: number; className?: string }) {
  return (
    <label className={cn('flex w-fit items-center gap-2 text-sm text-muted-foreground', className)} data-testid="show-archived">
      <Switch checked={checked} onCheckedChange={onChange} aria-label="Show archived projects" />
      Show archived{count ? ` (${count})` : ''}
    </label>
  )
}

export function AllArchived({ onShow }: { onShow: () => void }) {
  return <EmptyState icon={Archive} title="All projects are archived" action={<Button variant="outline" onClick={onShow}>Show archived projects</Button>}>Archived projects are read-only. Open one to unarchive it.</EmptyState>
}

/** Placeholder rows while a project list loads. */
export function ProjectsSkeleton({ grid }: { grid?: boolean }) {
  return (
    <div className="space-y-6" aria-busy="true">
      {!grid && <Skeleton className="h-8 w-48" />}
      <div className="divide-y overflow-hidden rounded-xl border bg-card">{[0, 1, 2].map((i) => <div key={i} className="p-4 sm:px-5"><Skeleton className="h-10 w-full" /></div>)}</div>
    </div>
  )
}

// One project per row, like a table, so the full name and every detail are visible; the three-column
// cards truncated long names ("Example: Agency client – rest…"). From lg the row is a grid with a column header; below
// it the same cells stack. Columns: project, health, your role, members, languages, created.
// TES-518: with `setup` (the organization dashboard) a Setup column follows the project: the Getting started progress of
// each project, linking to its dashboard, instead of one aggregate figure above the list.
// TES-820: a column nobody's row fills is left out (an editor sees no project's health or members: only its admins do).
type Cols = { setup: boolean; health: boolean; members: boolean; /** TES-830: some project of the list has a mark (the rows keep its room) */ marks?: boolean }
const COL_WIDTHS = { project: 'minmax(0,2.4fr)', setup: '8rem', health: '8.5rem', role: '7.5rem', members: '6rem', languages: 'minmax(5rem,0.8fr)', created: '7.5rem' }
const rowGrid = (c: Cols) => ({
  className: 'lg:grid lg:grid-cols-(--project-cols) lg:items-center lg:gap-x-6',
  style: { '--project-cols': [COL_WIDTHS.project, c.setup && COL_WIDTHS.setup, c.health && COL_WIDTHS.health, COL_WIDTHS.role, c.members && COL_WIDTHS.members, COL_WIDTHS.languages, COL_WIDTHS.created].filter(Boolean).join(' ') } as React.CSSProperties,
})

/** The projects, one per row. */
export function ProjectList({ projects, setup }: { projects: ProjectWithStatus[]; /** a Setup column with each project's Getting started progress */ setup?: boolean }) {
  const cols: Cols = { setup: !!setup && projects.some((p) => !!p.status), health: projects.some((p) => !!p.status?.health || !!p.archivedAt), members: projects.some((p) => p.status?.members !== undefined), marks: projects.some((p) => !!p.brand?.mark) }
  const grid = rowGrid(cols)
  return (
    <div className="overflow-hidden rounded-xl border bg-card shadow-xs" data-testid="project-list">
      <div className={cn('hidden border-b bg-muted/40 px-5 py-2 text-xs font-medium text-muted-foreground', grid.className)} style={grid.style} aria-hidden>
        <span>Project</span>{cols.setup && <span>Setup</span>}{cols.health && <span>Health</span>}<span>Your role</span>{cols.members && <span>Members</span>}<span>Languages</span><span className="text-right">Created</span>
      </div>
      <ul className="divide-y">{projects.map((p) => <ProjectRow key={p.id} p={p} cols={cols} />)}</ul>
    </div>
  )
}

/** A new instance: create the first project. */
export function FirstProject({ href = '/new' }: { href?: string }) {
  const steps = [
    { icon: FolderPlus, title: 'Name it', text: 'A project starts empty: no predefined website types, nothing to undo.' },
    { icon: Blocks, title: 'Model the content', text: 'Define the document types your website needs in code and deploy them, or let an agent read your site and do it.' },
    { icon: Inbox, title: 'Add forms', text: 'With the fields your website\'s forms have; submissions land privately in the Submissions screen.' },
    { icon: Globe, title: 'Connect your website', text: 'Allow its address, set up previews and give it a read token. The dashboard guides each step.' },
  ]
  return (
    <section className="overflow-hidden rounded-xl border bg-card shadow-xs" aria-labelledby="first-project" data-testid="first-project">
      <div className="space-y-2 border-b p-6 sm:p-8">
        <h2 id="first-project" className="text-lg font-semibold tracking-tight">Set up your first project</h2>
        <p className="max-w-prose text-sm text-muted-foreground">A project is one website's content, media, forms and settings. Give it a name, or let an agent with your personal agent token create it over MCP.</p>
      </div>
      <ol className="grid gap-px bg-border sm:grid-cols-2">
        {steps.map((s, i) => (
          <li key={s.title} className="flex gap-3 bg-card p-5">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full border bg-muted/50 text-xs font-medium tabular-nums">{i + 1}</span>
            <span className="min-w-0"><span className="flex items-center gap-1.5 text-sm font-medium"><s.icon className="size-4 text-muted-foreground" />{s.title}</span><span className="mt-0.5 block text-sm text-muted-foreground">{s.text}</span></span>
          </li>
        ))}
      </ol>
      <div className="border-t p-6 sm:px-8"><Button asChild size="lg"><Link to={href}><Plus />Create a project</Link></Button></div>
    </section>
  )
}

// A health issue's detail (a webhook name, a backup error with a path) may be one long word, so it breaks anywhere.
export function ProjectRow({ p, cols }: { p: ProjectWithStatus; cols: Cols }) {
  const setup = cols.setup
  const grid = rowGrid(cols)
  const ds = p.settings?.defaultDataset ?? 'production'
  const st = p.status
  const href = (h: string) => (h.startsWith('/') ? h : `/p/${p.id}/${ds}/${h}`)
  const issues = st?.health?.issues.filter((i) => i.id !== 'archived') ?? []
  const locales = (p.settings?.i18n?.languages ?? []).map((l) => l.id.toUpperCase())
  return (
    <li className={cn('relative min-w-0 px-4 py-4 transition-colors focus-within:bg-muted/40 hover:bg-muted/40 sm:px-5', p.archivedAt && 'bg-muted/30')} data-testid={`project-${p.id}`}>
      <div className={cn('flex min-w-0 flex-col gap-3', grid.className)} style={grid.style}>
        <div className="flex min-w-0 items-start justify-between gap-3">
          {/* TES-830: the project's mark (its organization's without one of its own); rows without one keep the room. */}
          {cols.marks && <EntityMark brand={p.brand} name={p.name} className="mt-0.5 size-8 rounded-lg" fallback={<span className="mt-0.5 size-8 shrink-0" aria-hidden />} />}
          <div className="min-w-0 flex-1">
            {/* The whole row opens the project; the links in it sit above this one. TES-311: a project whose CSP needs its
                preview origins opens with one page load instead of booting the Studio twice. */}
            <Link to={`/p/${p.id}`} reloadDocument={needsDocumentLoad(p.id, p.settings)} className={cn('block font-medium [overflow-wrap:anywhere] outline-none after:absolute after:inset-0 focus-visible:underline', p.archivedAt && 'text-muted-foreground')}>{p.name}</Link>
            <div className="mt-0.5 flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs text-muted-foreground">{p.id}</span>
              {p.archivedAt && <Badge variant="outline" className="gap-1" title={`Archived ${ago(p.archivedAt)}`}><Archive className="size-3" />Archived</Badge>}
            </div>
          </div>
          <span className="lg:hidden"><HealthBadge status={st} archived={!!p.archivedAt} /></span>
        </div>
        {setup && <div className="hidden min-w-0 lg:block"><SetupProgress p={p} /></div>}
        {cols.health && <div className="hidden lg:flex"><HealthBadge status={st} archived={!!p.archivedAt} /></div>}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground lg:contents">
          {setup && st && !p.archivedAt && <span className="lg:hidden"><SetupProgress p={p} /></span>}
          <span>{p.customRole?.name ?? p.role ? <Badge variant="secondary" className="capitalize">{p.customRole?.name ?? p.role}</Badge> : "—"}</span>
          {cols.members && <span data-testid="project-members">{st?.members !== undefined
            ? <><span className="tabular-nums">{st.members}</span><span className="lg:hidden"> member{st.members === 1 ? '' : 's'}</span></>
            : <span className="hidden lg:inline" title="Only the project's admins see its members">—</span>}</span>}
          <span title="Languages">{locales.join(' · ') || '—'}</span>
          <span className="lg:hidden">Created <TimeAgo date={p.createdAt} /></span>
        </div>
        <TimeAgo date={p.createdAt} className="hidden text-right text-xs text-muted-foreground lg:block" />
      </div>
      {issues.length > 0 && (
        <Link to={href(issues[0].href)} className="relative z-10 mt-3 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-xs hover:bg-destructive/10 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
          <AlertTriangle className={cn('mt-px size-3.5 shrink-0', issues[0].level === 'error' ? 'text-destructive' : 'text-amber-600')} />
          <span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-medium">{issues[0].title}</span> <span className="text-muted-foreground">{issues[0].detail}</span>{issues.length > 1 && <span className="text-muted-foreground"> · +{issues.length - 1} more</span>}</span>
        </Link>
      )}
    </li>
  )
}

/** The project's Getting started progress; opens its dashboard, where the open steps are. Nothing without a status or when archived. */
function SetupProgress({ p }: { p: ProjectWithStatus }) {
  const st = p.status
  if (!st || !st.total || p.archivedAt) return null
  const complete = st.done >= st.total
  const cls = 'relative z-10 inline-flex items-center gap-2 rounded text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50'
  if (complete) return <span className={cls} data-testid="project-setup"><Check className="size-3.5 text-emerald-600" aria-hidden />Set up</span>
  return (
    <Tooltip><TooltipTrigger asChild>
      <Link to={`/p/${p.id}/${p.settings?.defaultDataset ?? 'production'}/dashboard`} className={cn(cls, 'hover:text-foreground')} data-testid="project-setup" aria-label={`Setup: ${st.done} of ${st.total} steps done${st.next ? `. Next: ${st.next.title}` : ''}`}>
        <span className="block h-1.5 w-12 overflow-hidden rounded-full bg-muted" aria-hidden><span className="block h-full rounded-full bg-emerald-600" style={{ width: `${Math.round((st.done / st.total) * 100)}%` }} /></span>
        <span className="tabular-nums">{st.done} of {st.total}</span>
      </Link>
    </TooltipTrigger><TooltipContent>{st.next ? `Next step: ${st.next.title}` : 'Open the project to finish its setup'}</TooltipContent></Tooltip>
  )
}

/**
 * The project's health. TES-791: `setup` (nothing fails, but no content model or nothing published yet) is a neutral
 * "Not set up", never the green "Healthy" of a project in use.
 */
function HealthBadge({ status, archived }: { status?: ProjectStatus; archived: boolean }) {
  const health = status?.health
  if (!status || !health || archived) return null
  const label = health.status === 'ok' ? 'Healthy' : health.status === 'error' ? 'Needs attention' : health.status === 'setup' ? 'Not set up' : 'Check'
  const tip = health.status === 'ok' ? 'Email, webhooks and backups have no failures'
    : health.status === 'setup' ? `Not in use yet: ${status.done} of ${status.total} setup steps done${status.next ? `. Next: ${status.next.title}` : ''}. Email, webhooks and backups have no failures.`
    : health.issues.map((i) => i.title).join(' · ')
  return (
    <Tooltip><TooltipTrigger asChild>
      <span tabIndex={0} aria-label={`${label}. ${tip}`} className={cn('relative z-10 flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50', health.status === 'setup' && 'text-muted-foreground')} data-testid="project-health" data-status={health.status}>
        <span className={cn('size-1.5 rounded-full', health.status === 'ok' ? 'bg-emerald-500' : health.status === 'error' ? 'bg-destructive' : health.status === 'setup' ? 'bg-muted-foreground/50' : 'bg-amber-500')} aria-hidden />{label}
      </span>
    </TooltipTrigger><TooltipContent className="max-w-72">{tip}</TooltipContent></Tooltip>
  )
}
