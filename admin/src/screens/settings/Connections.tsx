// TES-628: Settings › API › Connections (settings/api/connections): how external MCP clients and agent tokens connect to
// this project. "Agents" is only Separe's own AI agents (Settings › AI › Agents).
import { Link } from 'react-router'
import { BookText, ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { toastError } from '@/lib/toast'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/app/common'
import { ConnectAgentCard, AGENT_PERMISSIONS, NEW_PROJECT_AGENT_TOKEN } from '@/components/agent/ConnectAgentDialog'
import { SettingRow, SettingsHeader } from './shared'
import { AiAssistStatus, ConnectedApps, TokenLimits } from '@/components/agent/AgentGovernance' // WS-D
import { tasksTo } from '@/lib/inbox' // TES-879: All tasks is a tab of the Inbox

export function ConnectionsSettings() {
  const p = useProject()
  const mcpUrl = `${location.origin}/mcp`
  const links: [string, string, string][] = [
    ['Agent guide', `/p/${p.pid}/v1/llms.txt`, 'Schema, conventions and API recipes for this project'],
    ['Schema JSON', `/p/${p.pid}/v1/schema.json`, 'Machine-readable types, locales and validation'],
    ['TypeScript types', `/v1/projects/${p.pid}/schema/typescript`, 'Generated from the current schema'],
    ['Instance guide', '/llms.txt', 'How agents find projects on this server'],
  ]
  return (
    <div className="space-y-6">
      <SettingsHeader title="Connections" description={<>Connect Claude Code, Cursor or any MCP client: it reads the schema, writes drafts, validates and uploads assets. People review and publish.
        {p.moduleOn('ai') && <> Separe's own agents, which work inside the project, are in <Link to={p.to('settings', 'ai', 'agents')} className="underline underline-offset-4" data-testid="connections-ai-agents">AI › Agents</Link>.</>}</>} />
      <ConnectAgentCard id="connect-agent"
        description={<>People connect with their own account (no secret to copy). CI, builds and shared bots get an agent token from the Tokens tab (draft-only: {AGENT_PERMISSIONS.map((x, i) => <span key={x}>{i ? ', ' : ''}<code className="font-mono text-xs">{x}</code></span>)}).</>}
        actions={p.can('admin') && <Button variant="outline" asChild><Link to={`${p.to('settings', 'api', 'tokens')}?${NEW_PROJECT_AGENT_TOKEN}`}>New agent token</Link></Button>} />
      <div className="divide-y">
        <SettingRow label="MCP server" description="Streamable HTTP. Agents connect with just this URL and sign in with OAuth; ?project=<id> makes a project the default. Robots send a project token (the Tokens tab, kind “Agent or robot”) as a Bearer header.">
          <div className="flex items-center gap-2"><code className="flex h-9 min-w-0 flex-1 items-center truncate rounded-md border bg-muted/40 px-3 font-mono text-sm">{mcpUrl}</code><CopyButton text={mcpUrl} size="icon-sm" label="Copy MCP URL" /></div>
        </SettingRow>
        <PublicDescription />
        <HttpCaching />
        <SettingRow label="Agent guide and schema" description={p.project.settings.exposeSchema ? 'The API description is public, so these work without a token.' : 'These need a token unless “Public API description” is on.'}>
          <ul className="space-y-2">{links.map(([label, href, desc]) => (
            <li key={href}><a href={href} target="_blank" rel="noreferrer" className="group flex items-start gap-3 rounded-lg border p-3 hover:bg-accent">
              <span className="min-w-0 flex-1"><span className="flex items-center gap-1.5 text-sm font-medium">{label}<ExternalLink className="size-3 text-muted-foreground" /></span><span className="block truncate font-mono text-xs text-muted-foreground">{href}</span><span className="block text-xs text-muted-foreground">{desc}</span></span>
            </a></li>
          ))}</ul>
        </SettingRow>
        <SettingRow label="Instructions" description="What agents connected over MCP read when they start (initialize, get_project_context and a resource): your tone, conventions and things to avoid. The same instructions every AI in the project follows.">
          {p.moduleOn('ai')
            ? <Button variant="outline" size="sm" asChild><Link to={p.to('settings', 'ai', 'instructions')} data-testid="agents-open-instructions"><BookText />Open Settings › AI › Instructions</Link></Button>
            : <p className="text-sm text-muted-foreground">Instructions belong to the AI module, which is off here.</p>}
        </SettingRow>
        <SettingRow label="AI assist" description="Server-side agent actions: generate, rewrite, translate, summarize, SEO and alt text.">
          <AiAssistStatus />
        </SettingRow>
        <SettingRow label="Connected apps" description="MCP clients connected with OAuth. Each one acts with the permissions granted on the consent screen.">
          <ConnectedApps />
        </SettingRow>
        <SettingRow label="Agent permissions" description="Per token: rate limit, writable types, and the agent policy (which tools wait for a person's approval in All tasks). Tokens are created and revoked on the Tokens tab; personal agent tokens by each person under Account › Connections.">
          <TokenLimits />
        </SettingRow>
        <SettingRow label="Review" description="Drafts written by agents, and tool calls that need approval, wait in the review queue. Tasks in the sidebar shows them when there are any.">
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" asChild><Link to={tasksTo(p.to, 'drafts')}>Open review queue</Link></Button>
            <Button variant="outline" size="sm" asChild><Link to={tasksTo(p.to, 'requests')}>Approval requests</Link></Button>
          </div>
        </SettingRow>
      </div>
    </div>
  )
}

/** TES-968: settings.exposeSchema. One switch, saved at once. */
function PublicDescription() {
  const p = useProject()
  const qc = useQueryClient()
  const save = useMutation({
    mutationFn: (exposeSchema: boolean) => p.papi.patchProject({ settings: { exposeSchema } }),
    onSuccess: async (_, on) => { await qc.invalidateQueries({ queryKey: qk.project(p.pid) }); toast.success(on ? 'The API description is public' : 'The API description needs a token') },
    onError: toastError,
  })
  const on = save.isPending ? save.variables : !!p.project.settings.exposeSchema
  return (
    <SettingRow label="Public API description" htmlFor="api-public-description" description="Anyone can read the schema and the API guide for agents (schema.json and llms.txt of the API) without a token. Content still needs a public dataset. Your website's own llms.txt is separate.">
      <Switch id="api-public-description" checked={on} disabled={!p.can('admin') || !!p.project.archivedAt || save.isPending} onCheckedChange={(v) => save.mutate(v)} data-testid="api-public-description" />
    </SettingRow>
  )
}

/** The defaults of settings.cache (keep in sync with src/cache/settings.ts). */
const CACHE_DEFAULTS = { maxAge: 60, staleWhileRevalidate: 600 }

/** TES-968: how long public answers are cached is set over the API; a project with its own values sees them here. */
function HttpCaching() {
  const c = useProject().project.settings.cache ?? {}
  const maxAge = c.maxAge ?? CACHE_DEFAULTS.maxAge, shared = c.sMaxAge ?? maxAge, stale = c.staleWhileRevalidate ?? CACHE_DEFAULTS.staleWhileRevalidate
  if (maxAge === CACHE_DEFAULTS.maxAge && shared === maxAge && stale === CACHE_DEFAULTS.staleWhileRevalidate) return null
  return (
    <SettingRow label="HTTP caching" description={<>This project has its own times for public answers. Change them over the API (<code className="text-xs">settings.cache</code>).</>}>
      <p className="text-sm tabular-nums" data-testid="api-http-caching">Browsers keep an answer for {maxAge} s, a CDN for {shared} s. Both may serve it for {stale} s more while they fetch a new one.</p>
    </SettingRow>
  )
}
