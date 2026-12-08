// TES-626: one Activity report of AI (Settings › AI › Activity and, with a project filter, Server admin › AI ›
// Activity, the AI report of TES-651). The usage on top (cost and tokens per day, the totals by model, feature, person
// and project, the budget, and in a project the cost and prompt cache per agent), then one list whose filter `?show=`
// picks what it lists: runs (a project's AI runs: the assistant's turns and the background runs of custom agents), calls
// (the AI log) or conversations (the assistant's conversations, read-only for audit). The period, feature, model and
// project are the report's filters (the usage bar) and also narrow the calls and conversations; each list adds its own.
// Every filter lives in the URL. A row opens its detail page at `<activity>/<id>` (run_, aic_ and conv_ ids), whose back
// link returns here with the same `show` and filters.
import { lazy, Suspense, useId } from 'react'
import { useSearchParams } from 'react-router'
import { Bot, ListTree, MessagesSquare, ScrollText, type LucideIcon } from 'lucide-react'
import type { AiActivityKind } from '@/lib/detail-pages'
import type { AiScope } from '@/lib/ai-governance'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { EmptyState } from '@/components/app/common'
import { AiLogView } from './AiLog'
import { AiConversationsView } from './AiConversations'
import { AgentUsage } from './AgentUsage'
import { RunsView } from './agents/RunsView'

// The usage brings the charts: its own chunk.
const AiUsageView = lazy(() => import('./AiUsage').then((m) => ({ default: m.AiUsageView })))
const usageFallback = <div className="space-y-3" aria-busy="true"><Skeleton className="h-9 w-full max-w-lg" /><Skeleton className="h-64 rounded-xl" /></div>

const KIND: Record<AiActivityKind, { label: string; icon: LucideIcon; hint: string }> = {
  runs: { label: 'Runs', icon: ListTree, hint: 'Every run of an AI agent: the assistant’s answers and the background runs of custom agents, with their steps, cost and writes.' },
  calls: { label: 'Calls', icon: ScrollText, hint: 'Every call to a language model: who, which feature and model, tokens, cost, and for admins the prompt and response.' },
  conversations: { label: 'Conversations', icon: MessagesSquare, hint: 'Every person’s conversations with the assistant, read-only for audit. Each one you open is recorded in the activity log.' },
}
/** The URL keys of one list's own filters; switching the list drops them (the report's period, feature, model and project stay). */
const OWN_KEYS = ['state', 'agent', 'trigger', 'kind', 'status', 'user', 'conversation', 'q', 'page', 'pageSize', 'sort', 'order']

export interface AiActivityProps {
  scope: AiScope
  /** The Activity page's own address; details are `<activity>/<id>`. */
  activity: string
  /** The lists this person may see, in order; the first is the default. */
  kinds: AiActivityKind[]
  /** The usage on top (needs analytics:read or admin in a project). */
  usage: boolean
}

export function AiActivityView({ scope, activity, kinds, usage }: AiActivityProps) {
  const [params, setParams] = useSearchParams()
  const asked = params.get('show') as AiActivityKind | null
  const show: AiActivityKind | undefined = asked && kinds.includes(asked) ? asked : kinds[0]
  const headingId = useId()
  const pick = (k: string) => {
    if (!k || k === show) return
    setParams((cur) => {
      const n = new URLSearchParams(cur)
      for (const key of OWN_KEYS) n.delete(key)
      n.set('show', k)
      return n
    }, { replace: true })
  }
  return (
    <div className="space-y-8" data-testid="ai-activity" data-show={show ?? ''}>
      {usage && (
        <section className="space-y-4" aria-label="Usage" data-testid="ai-activity-usage">
          <Suspense fallback={usageFallback}><AiUsageView scope={scope} /></Suspense>
          {scope.kind === 'project' && <AgentUsage pid={scope.pid} />}
        </section>
      )}
      <section className="space-y-4" aria-labelledby={headingId} data-testid="ai-activity-list">
        <div className="space-y-2">
          <h2 id={headingId} className="text-sm font-semibold">{show ? KIND[show].label : 'Activity'}</h2>
          {kinds.length > 1 && (
            <div className="-mx-4 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0">
              <ToggleGroup type="single" variant="outline" size="sm" value={show} onValueChange={pick} aria-label="Show" data-testid="ai-activity-show">
                {kinds.map((k) => {
                  const Icon = KIND[k].icon
                  return <ToggleGroupItem key={k} value={k} className="gap-1.5 px-3" data-testid={`ai-activity-show-${k}`}><Icon className="size-3.5" aria-hidden />{KIND[k].label}</ToggleGroupItem>
                })}
              </ToggleGroup>
            </div>
          )}
          {show && <p className="text-sm text-muted-foreground">{KIND[show].hint}</p>}
        </div>
        {!show ? <EmptyState icon={Bot} title="Nothing to show" variant="card">Your role sees no AI activity in this project.</EmptyState>
          : show === 'runs' ? <RunsView activityPath={activity} />
          : show === 'calls' ? <AiLogView scope={scope} logPath={activity} inReport={usage} />
          : <AiConversationsView scope={scope} listPath={activity} inReport={usage} />}
      </section>
    </div>
  )
}
