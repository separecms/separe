// TES-772: a quiet chip in the document header while an AI agent run handed this document is active (queued, running,
// or waiting for a person): a link to the run. It lists the runs you may see (yours; project admins every run) through
// GET …/ai/runs?document=<id>&active=1, polled while the editor is open. Nothing shows while the AI or agents module is
// off, or for people without read access.
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Bot, Loader2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { aiAgentKeys, aiRunsApi } from '@/lib/ai-agents'

export function AgentRunChip({ id }: { id: string }) {
  const p = useProject()
  const on = p.moduleOn('ai') && p.moduleOn('agents') && p.can('content:read')
  const q = useQuery({
    queryKey: [...aiAgentKeys.runs(p.pid), 'document', p.ds, id], enabled: on, retry: false, staleTime: 5_000,
    queryFn: () => aiRunsApi(p.pid).list({ document: id, active: '1', dataset: p.ds }),
    refetchInterval: (query) => (query.state.data?.length ? 5_000 : 30_000),
  })
  const runs = on ? q.data ?? [] : []
  if (!runs.length) return null
  const first = runs[0]
  const name = first.agent?.name ?? 'An agent'
  const label = runs.length === 1 ? `${name} ${first.status === 'waiting' ? 'is waiting' : 'is working'}` : `${runs.length} agent runs`
  return (
    <Link to={p.to('settings', 'ai', 'calls', first.id)} className="inline-flex h-5 max-w-48 shrink-0 items-center gap-1 rounded-md bg-violet-500/10 px-1.5 text-xs font-medium text-violet-700 outline-none hover:bg-violet-500/15 focus-visible:ring-2 focus-visible:ring-ring/50 dark:text-violet-300"
      title={runs.length === 1 ? `${name} is working on this document: open the run` : `${runs.length} agent runs are working on this document: open the newest`} data-testid="agent-run-chip" data-run={first.id} data-status={first.status}>
      {first.status === 'waiting' ? <Bot className="size-3 shrink-0" aria-hidden /> : <Loader2 className="size-3 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />}
      <span className="truncate">{label}</span>
    </Link>
  )
}
