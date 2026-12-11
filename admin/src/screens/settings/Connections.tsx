// TES-628: Settings › API › Connections (settings/api/connections): how external MCP clients and agent tokens connect to
// this project. "Agents" is only Separe's own AI agents (Settings › AI › Agents).
import { Link } from 'react-router'
import { BookText, Bot, ExternalLink, Plus } from 'lucide-react'
import { useProject } from '@/lib/project'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/app/common'
import { ConnectAgentDialog, AGENT_PERMISSIONS, NEW_PROJECT_AGENT_TOKEN } from '@/components/agent/ConnectAgentDialog'
import { SettingRow, SettingsHeader } from './shared'
import { AiAssistStatus, ConnectedApps, TokenLimits } from '@/components/agent/AgentGovernance' // WS-D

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
      <SettingsHeader title="Connections" description="Connect Claude Code, Cursor or any MCP client: it reads the schema, writes drafts, validates and uploads assets. People review and publish." />
      {/* Side by side only when the card itself is wide enough (the settings column is narrow at tablet widths). */}
      <div className="@container rounded-xl border bg-muted/30 p-5">
      <div className="flex flex-col gap-4 @xl:flex-row @xl:items-center">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-background"><Bot className="size-5" /></div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="font-medium">Connect an agent</div>
          <div className="text-sm text-muted-foreground">People connect with their own account (no secret to copy). CI, builds and shared bots get an agent token from the Tokens tab (draft-only: {AGENT_PERMISSIONS.map((x, i) => <span key={x}>{i ? ', ' : ''}<code className="font-mono text-xs">{x}</code></span>)}).</div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <ConnectAgentDialog><Button><Plus />Connect an agent</Button></ConnectAgentDialog>
          {p.can('admin') && <Button variant="outline" asChild><Link to={`${p.to('settings', 'api', 'tokens')}?${NEW_PROJECT_AGENT_TOKEN}`}>New agent token</Link></Button>}
        </div>
      </div>
      </div>
      <div className="divide-y">
        <SettingRow label="MCP server" description="Streamable HTTP. Agents connect with just this URL and sign in with OAuth; ?project=<id> makes a project the default. Robots send a project token (the Tokens tab, kind “Agent or robot”) as a Bearer header.">
          <div className="flex items-center gap-2"><code className="flex h-9 min-w-0 flex-1 items-center truncate rounded-md border bg-muted/40 px-3 font-mono text-sm">{mcpUrl}</code><CopyButton text={mcpUrl} size="icon-sm" label="Copy MCP URL" /></div>
        </SettingRow>
        <SettingRow label="Agent guide and schema" description={p.project.settings.exposeSchema ? 'The schema is public, so these work without a token.' : <>These need a token unless “Expose schema publicly” is on in <Link className="underline underline-offset-4" to={p.to('settings', 'general')}>General › Advanced</Link>.</>}>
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
        <SettingRow label="Agent permissions" description="Per token: rate limit, writable types, and the agent policy (which tools wait for a person's approval in Tasks). Tokens are created and revoked on the Tokens tab; personal agent tokens by each person under Account › Connections.">
          <TokenLimits />
        </SettingRow>
        <SettingRow label="Review" description="Drafts written by agents, and tool calls that need approval, wait in the review queue. Tasks in the sidebar shows them when there are any.">
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" asChild><Link to={`${p.to('tasks')}?tab=drafts`}>Open review queue</Link></Button>
            <Button variant="outline" size="sm" asChild><Link to={`${p.to('tasks')}?tab=requests`}>Approval requests</Link></Button>
          </div>
        </SettingRow>
      </div>
    </div>
  )
}
