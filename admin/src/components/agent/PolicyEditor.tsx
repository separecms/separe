// WS-O (TES-203), simplified in 0.17 (WS-C): an agent policy only says which MCP tools wait for a person's approval.
// What the credential may do at all is its role. Used by Settings → Agents (project tokens) and Account → Connections.
import { useQuery } from '@tanstack/react-query'
import { agentAccessApi, accessKeys, EMPTY_POLICY, PUBLIC_MEDIA, PUBLIC_MEDIA_RUNS, type AgentPolicy, type ToolGroup } from '@/lib/agent'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'
import { cn } from '@/lib/utils'

const WRITES = 'writes'

/** Approval editor. `value` may be null (= nothing waits for approval). */
export function PolicyEditor({ value, onChange, idPrefix = 'pol' }: { value: AgentPolicy | null; onChange: (p: AgentPolicy) => void; idPrefix?: string }) {
  const q = useQuery({ queryKey: accessKeys.groups, queryFn: agentAccessApi.groups, staleTime: 10 * 60_000 })
  const policy = value ?? EMPTY_POLICY
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10 rounded-md" />)}</div>
  const groups: ToolGroup[] = q.data.groups.filter((g) => g.name !== 'context')
  const all = policy.requireApproval.includes(WRITES)
  const set = (entries: string[]) => onChange({ requireApproval: [...new Set(entries)] })
  // TES-982: making media public asks unless it is turned off, so its switch works the other way round.
  const toggle = (name: string, on: boolean) => name === PUBLIC_MEDIA ? set([...policy.requireApproval.filter((e) => e !== PUBLIC_MEDIA && e !== PUBLIC_MEDIA_RUNS), ...(on ? [] : [PUBLIC_MEDIA_RUNS])]) : set(on ? [...policy.requireApproval, name] : policy.requireApproval.filter((e) => e !== name))
  // TES-694: a group also waits when a parent entry ("admin" for admin.members) or its changes-only form ("writes:admin") is listed.
  const covering = (name: string) => policy.requireApproval.find((e) => { const g = e.startsWith('writes:') ? e.slice(7) : e; return e !== name && (g === name || name.startsWith(`${g}.`)) })
  const presetActive = (p: AgentPolicy) => [...p.requireApproval].sort().join() === [...policy.requireApproval].sort().join()
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <Label className="text-sm">Start from a preset</Label>
        <div className="grid gap-2 sm:grid-cols-2">
          {[['none', { title: 'Never ask', description: 'Runs every tool its role allows. Only making private media public still waits, unless you turn that off below.', policy: EMPTY_POLICY }] as const, ...Object.entries(q.data.presets)].map(([key, pr]) => (
            <button key={key} type="button" onClick={() => onChange(pr.policy)} aria-pressed={presetActive(pr.policy)}
              className={cn('rounded-lg border p-3 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', presetActive(pr.policy) && 'border-foreground/40 bg-muted/50')}>
              <span className="block text-sm font-medium">{pr.title}</span>
              <span className="block text-xs text-muted-foreground">{pr.description}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
        <Label htmlFor={`${idPrefix}-writes`} className="flex-col items-start gap-0.5"><span>Ask before every change</span><span className="font-normal text-muted-foreground">Reading needs no approval; every tool that changes something waits for a person (in the Inbox).</span></Label>
        <Switch id={`${idPrefix}-writes`} checked={all} onCheckedChange={(v) => toggle(WRITES, v)} />
      </div>
      {!all && (
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-medium">Ask before these tool groups</legend>
          <ul className="divide-y rounded-lg border">
            {groups.map((g) => (
              <li key={g.name} className="flex items-start justify-between gap-3 p-3">
                <Label htmlFor={`${idPrefix}-${g.name}`} className="min-w-0 flex-col items-start gap-0.5">
                  <span className="flex items-center gap-2">{g.title}<code className="font-mono text-[11px] font-normal text-muted-foreground">{g.name}</code></span>
                  <span className="font-normal text-xs text-muted-foreground">{g.description}</span>
                  {covering(g.name) && <span className="font-normal text-xs text-foreground">{covering(g.name)!.startsWith('writes:') ? 'Changes wait, reading does not' : 'Waits'} (<code className="font-mono text-[11px]">{covering(g.name)}</code>). Choose another preset to change it.</span>}
                </Label>
                <Switch id={`${idPrefix}-${g.name}`} checked={policy.requireApproval.includes(g.name) || !!covering(g.name) || (g.name === PUBLIC_MEDIA && !policy.requireApproval.includes(PUBLIC_MEDIA_RUNS))} disabled={!!covering(g.name) && !policy.requireApproval.includes(g.name)} onCheckedChange={(v) => toggle(g.name, v)} className="mt-0.5 shrink-0" />
              </li>
            ))}
          </ul>
        </fieldset>
      )}
    </div>
  )
}
