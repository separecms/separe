// WS-A (TES-251): instance-wide analytics for instance admins: every project's traffic, a per-project breakdown, routes,
// queries, the request log and agent usage across the server (GET /v1/instance/analytics/*). Same tabs as a project's page.
// 0.32 (TES-362, TES-363): the same AnalyticsView as a project's Analytics page; the project is a filter dimension.
import { useMemo } from 'react'
import { useParams } from 'react-router'
import { FolderKanban } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import type { Project } from '@/lib/types'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useFilters } from './shared'
import { AnalyticsSourceProvider, useInstanceSource } from './source'
import { ALL_TABS, AnalyticsView } from './AnalyticsPage'
import { useProjects } from '@/lib/queries'

/** Server admin › Analytics (0.17: a tab of the Server admin area, /instance/analytics/<tab>/<item>). */
export function InstanceAnalyticsPanel() {
  const { me } = useAuth()
  const projects = useProjects(!!me?.user.isInstanceAdmin)
  const names = useMemo(() => new Map((projects.data ?? []).map((p) => [p.id, p.name])), [projects.data])
  const source = useInstanceSource(names)
  const { sub, item } = useParams() // TES-357/358: item = a request id or a query fingerprint
  return (
    <div className="space-y-5" data-testid="analytics-page">
      <AnalyticsSourceProvider value={source}>
        <AnalyticsView tabs={ALL_TABS.map((t) => t.id).filter((t) => t !== 'media') /* TES-983: files belong to a project */} tab={sub} item={item} extraFilters={<ProjectPicker projects={projects.data ?? []} names={names} />}
          title="Analytics" description="Every request this server answered: all projects, sign-in, MCP and the management API. Narrow to one project with the project filter; a project's alert rules are in its own analytics settings." />
      </AnalyticsSourceProvider>
    </div>
  )
}

/** One project, instance traffic only, or all: a shortcut for the `project` filter. */
function ProjectPicker({ projects, names }: { projects: Project[]; names: Map<string, string> }) {
  const { f, setDim } = useFilters()
  const cur = f.dims.project
  const value = !cur ? '*' : cur.in.length === 1 && !cur.not.length ? cur.in[0] : 'custom'
  return (
    <Select value={value} onValueChange={(v) => v !== 'custom' && setDim('project', v === '*' ? null : { in: [v], not: [] })}>
      <SelectTrigger size="sm" className="w-full shrink-0 lg:w-[12rem]" aria-label="Project"><FolderKanban className="size-3.5 opacity-60" /><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="*">All projects</SelectItem>
        <SelectItem value="-">Instance traffic only</SelectItem>
        {projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
        {value !== '*' && value !== '-' && value !== 'custom' && !names.has(value) && <SelectItem value={value}>{value}</SelectItem>}
        {value === 'custom' && <SelectItem value="custom">Several (see the filter)</SelectItem>}
      </SelectContent>
    </Select>
  )
}
