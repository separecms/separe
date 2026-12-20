// AI › Calls (Server admin › AI › Calls and a project's Settings › AI › Calls): the lists behind the numbers of AI ›
// Usage (./AiUsage). One list at a time, picked with `?show=`: calls (the AI log, ./AiLog), conversations (the
// assistant's, read-only for audit, ./AiConversations) and, in a project, runs (the assistant's turns and the background
// runs of custom agents, ./agents/RunsView). The period stays when the list changes; the other filters belong to the
// list and are cleared. A row opens its page at `<calls>/<id>` (aic_, conv_ and run_ ids), whose back link returns
// here with the same list and filters.
import { useId } from 'react'
import { useSearchParams } from '@/lib/search-params'
import { Bot, ListTree, MessagesSquare, ScrollText, type LucideIcon } from 'lucide-react'
import type { AiActivityKind } from '@/lib/detail-pages'
import type { AiScope } from '@/lib/ai-governance'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { EmptyState } from '@/components/app/common'
import { AiLogView } from './AiLog'
import { AiConversationsView } from './AiConversations'
import { RunsView } from './agents/RunsView'

const KIND: Record<AiActivityKind, { label: string; icon: LucideIcon; hint: string }> = {
  calls: { label: 'Calls', icon: ScrollText, hint: 'Every call to a language model: who, which feature and model, tokens, cost, latency, and for admins the prompt and response.' },
  conversations: { label: 'Conversations', icon: MessagesSquare, hint: 'Every person’s conversations with the assistant, read-only for audit. Each one you open is recorded in the activity log.' },
  runs: { label: 'Runs', icon: ListTree, hint: 'Every run of an AI agent: the assistant’s answers and the background runs of custom agents, with their steps, cost and writes.' },
}
/** The URL keys the period keeps; everything else is a list's own filter or view and goes when the list changes. */
const KEEP = ['range', 'from', 'to', 'tz']

export interface AiCallsProps {
  scope: AiScope
  /** The Calls page's own address; details are `<calls>/<id>`. */
  path: string
  /** The lists this person may see, in order; the first is the default. */
  kinds: AiActivityKind[]
}

export function AiCallsView({ scope, path, kinds }: AiCallsProps) {
  const [params, setParams] = useSearchParams()
  const asked = params.get('show') as AiActivityKind | null
  const show: AiActivityKind | undefined = asked && kinds.includes(asked) ? asked : kinds[0]
  const headingId = useId()
  const pick = (k: string) => {
    if (!k || k === show) return
    setParams((cur) => {
      const n = new URLSearchParams()
      for (const key of KEEP) { const v = cur.get(key); if (v) n.set(key, v) }
      n.set('show', k)
      return n
    }, { replace: true })
  }
  return (
    <section className="space-y-4" aria-labelledby={headingId} data-testid="ai-calls" data-show={show ?? ''}>
      <div className="space-y-2">
        <h2 id={headingId} className="sr-only">{show ? KIND[show].label : 'AI calls'}</h2>
        {kinds.length > 1 && (
          <div className="-mx-4 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0">
            <ToggleGroup type="single" variant="outline" size="sm" value={show} onValueChange={pick} aria-label="Show" data-testid="ai-calls-show">
              {kinds.map((k) => {
                const Icon = KIND[k].icon
                return <ToggleGroupItem key={k} value={k} className="gap-1.5 px-3" data-testid={`ai-calls-show-${k}`}><Icon className="size-3.5" aria-hidden />{KIND[k].label}</ToggleGroupItem>
              })}
            </ToggleGroup>
          </div>
        )}
        {show && <p className="text-sm text-muted-foreground">{KIND[show].hint}</p>}
      </div>
      {!show ? <EmptyState icon={Bot} title="Nothing to show" variant="card">Your role sees no AI calls in this project.</EmptyState>
        : show === 'runs' ? <RunsView listPath={path} />
        : show === 'calls' ? <AiLogView scope={scope} callsPath={path} />
        : <AiConversationsView scope={scope} listPath={path} />}
    </section>
  )
}
