// 0.38 (TES-383): Server admin › AI › Projects › a project (/instance/ai/projects/<id>). Everything configurable about one
// project's AI in one place, for instance admins: access and roles, its own model set (or the instance default) with
// Test models, the budget per day, week or month with the period's spend and a small usage chart, the assistant and its
// persona, knowledge sources, and the AI log (retention, the latest calls). The form is the one of the project's
// Settings › AI (components/ai/ProjectAiForm.tsx), so both screens stay in sync.
// API: GET/PATCH /v1/projects/:pid/ai, POST /v1/projects/:pid/ai/test, GET /v1/projects/:pid (name, organization,
// datasets) and …/schema (document types).
import { useMemo } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Building2, ExternalLink, Settings2 } from 'lucide-react'
import { projectApi } from '@/lib/api'
import { documentTypes } from '@/lib/schema'
import { useProjectAi, type ProjectAiView } from '@/lib/ai-governance'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState, PageHeader } from '@/components/app/common'
import { ProjectAiForm, type AiProjectCtx } from '@/components/ai/ProjectAiForm'
import type { ProjectInfo, SchemaDef } from '@/lib/types'

export function InstanceAiProjectDetail({ pid }: { pid: string }) {
  const papi = useMemo(() => projectApi(pid), [pid])
  const ai = useProjectAi(pid)
  const info = useQuery({ queryKey: ['ai-project-info', pid], queryFn: () => papi.project(), retry: false })
  const schema = useQuery({ queryKey: ['ai-project-schema', pid], queryFn: () => papi.schema(), retry: false })
  const error = ai.error ?? info.error ?? schema.error
  const back = { to: '/instance/ai/projects', label: 'All AI projects' }
  if (error) {
    return (
      <div className="space-y-4">
        <PageHeader title="AI of a project" back={back} />
        <ErrorState error={error} onRetry={() => { void ai.refetch(); void info.refetch(); void schema.refetch() }} />
      </div>
    )
  }
  if (!ai.data || !info.data || !schema.data) {
    return (
      <div className="space-y-6" aria-busy="true">
        <PageHeader title={<Skeleton className="h-6 w-48" />} back={back} />
        <Skeleton className="h-40 rounded-xl" /><Skeleton className="h-56 rounded-xl" /><Skeleton className="h-56 rounded-xl" />
      </div>
    )
  }
  return <Loaded pid={pid} view={ai.data} info={info.data} schema={schema.data.resolved ?? schema.data.schema} />
}

function Loaded({ pid, view: v, info, schema }: { pid: string; view: ProjectAiView; info: ProjectInfo; schema: SchemaDef }) {
  const p = info.project
  const ds = info.datasets.some((d) => d.name === p.settings.defaultDataset) ? p.settings.defaultDataset : info.datasets[0]?.name ?? 'production'
  const ctx: AiProjectCtx = useMemo(() => ({
    pid, name: p.name, dataset: ds, datasets: info.datasets, types: documentTypes(schema), canLog: true, canUsage: true,
  }), [pid, p, ds, info.datasets, schema])
  const state = !v.effective.available ? { label: 'No model', cls: '' } : v.effective.source === 'organization' ? { label: 'Organization’s connection', cls: '' } : !v.settings.enabled ? { label: 'Not allowed', cls: '' }
    : v.usage.over ? { label: 'Over budget', cls: 'border-amber-500/40 text-amber-700 dark:text-amber-400' } : { label: 'Allowed', cls: 'border-emerald-500/30 text-emerald-700 dark:text-emerald-400' }
  return (
    <div className="space-y-6" data-testid="ai-project-detail" data-id={pid}>
      <PageHeader title={p.name} back={{ to: '/instance/ai/projects', label: 'All AI projects' }}
        badge={<Badge variant="outline" className={`font-normal ${state.cls}`} data-testid="ai-project-state">{state.label}</Badge>}
        description={
          <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-mono text-xs">{pid}</span>
            {info.organization && <span className="flex items-center gap-1"><Building2 className="size-3.5" aria-hidden />{info.organization.name}</span>}
            {p.archivedAt && <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">archived</Badge>}
            <span>All of the project's AI settings. Project admins change roles, the assistant and knowledge in the project's Settings › AI too.</span>
          </span>
        }
        actions={<>
          <Button asChild size="sm" variant="outline"><Link to={`/p/${pid}/${ds}`} data-testid="ai-project-open-project"><ExternalLink />Open project</Link></Button>
          <Button asChild size="sm" variant="outline"><Link to={`/p/${pid}/${ds}/settings/ai`} data-testid="ai-project-open-settings"><Settings2 />Settings › AI</Link></Button>
        </>} />
      <ProjectAiForm view={v} ctx={ctx} audience="instance" key={JSON.stringify(v.settings)} />
    </div>
  )
}
