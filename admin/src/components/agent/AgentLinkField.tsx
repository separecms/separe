// TES-551: link a project token to a custom agent (it then acts as the agent: the agent's role, tools, approvals and
// switch apply on top of the token's own access). Used where tokens are created (Settings › API › New token) and
// edited (Settings › API › Connections › Edit). Server: POST …/tokens { agentId }, PATCH …/tokens/:id { agentId | null }
// (src/server/routes/agent-access.ts, src/ai/agent-link.ts); MCP: create_token, update_token with agentId.
import { Link } from 'react-router'
import { useProject } from '@/lib/project'
import { useAgentList, type AgentView } from '@/lib/ai-agents'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const NONE = '__none__'

/** The custom agents a token may act as (built-in agents never). */
export const linkableAgents = (agents: AgentView[] | undefined) => (agents ?? []).filter((a) => a.kind === 'custom')

/**
 * "Acts as an AI agent": none, or one of the project's custom agents. Hidden while the agents module is off (and the
 * token has no link to show). A link to an agent that was deleted shows as such, so it can be removed.
 */
export function AgentLinkField({ value, onChange, id, disabled }: { value: string | null; onChange: (agentId: string | null) => void; id: string; disabled?: boolean }) {
  const p = useProject()
  const on = p.moduleOn('agents')
  const q = useAgentList(p.pid, on)
  if (!on && !value) return null
  const agents = linkableAgents(q.data?.agents)
  const gone = !!value && !q.isLoading && !q.error && !agents.some((a) => a.id === value)
  const help = <p className="text-sm text-muted-foreground" id={`${id}-help`}>The token then works as the agent: the agent's role, tools, approvals and on/off switch apply on top of the token's own access. Its writes name the agent.</p>
  return (
    <div className="space-y-2" data-testid="token-agent-field">
      <Label htmlFor={id}>Acts as an AI agent</Label>
      {q.isLoading ? <Skeleton className="h-9 w-full" data-testid="token-agent-loading" aria-label="Loading the agents" />
        : q.error ? (
          <p role="alert" className="flex flex-wrap items-center gap-x-2 text-sm text-destructive" data-testid="token-agent-error">
            The agents could not be loaded.<Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => q.refetch()}>Try again</Button>
          </p>
        ) : !agents.length && !value ? (
          <p className="text-sm text-muted-foreground" data-testid="token-agent-empty">
            No custom agents yet. Create one in <Link to={p.to('settings', 'ai', 'agents')} className="font-medium text-foreground underline underline-offset-4">Settings › AI › Agents</Link> to link a token to it.
          </p>
        ) : (
          <Select value={value ?? NONE} onValueChange={(v) => onChange(v === NONE ? null : v)} disabled={disabled}>
            <SelectTrigger id={id} className="w-full" aria-describedby={`${id}-help`} data-testid="token-agent-select"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>No agent: the token's own access</SelectItem>
              {agents.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}{a.enabled ? '' : ' (off)'}</SelectItem>)}
              {gone && <SelectItem value={value!}>A deleted agent (the token is refused)</SelectItem>}
            </SelectContent>
          </Select>
        )}
      {help}
    </div>
  )
}
