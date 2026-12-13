// "Connect an agent": the one place the Studio explains how an MCP client connects (TES-517 B13). It is used by the
// project (Settings › API › Connections, the Getting started checklist), the account (Account › Connections), the
// organization (Tokens & connections) and the New project page, as a dialog (ConnectAgentDialog) or inline (ConnectAgentSteps).
// TES-446 (decision D): people connect with their account (OAuth, no secret to copy); inside a project the connection
// makes that project the default. Robots (CI, builds, servers, shared bots) get a token instead: the dialog links to
// the one place that creates it (Settings › API › Tokens with the kind "Agent or robot", or a personal agent token).
// mcpUrl() and mcpSnippets() are the connection snippets for a secret the Studio does not hold (organization tokens).
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { AlertTriangle, Bot, Check, ChevronDown, ExternalLink, KeyRound } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useOptionalProject } from '@/lib/project'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { CodeBlock } from '@/components/app/common'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Skeleton } from '@/components/ui/skeleton'
import { AGENT_CLIENTS, accessKeys, accountConnection, agentAccessApi, agentClientSetup, type AgentClientId } from '@/lib/agent' // TES-446; TES-713: the toolsets; TES-778: by client
import { cn } from '@/lib/utils'
import { ErrorState } from '@/components/app/StateScreen' // TES-808

export const AGENT_PERMISSIONS = ['content:read', 'content:write', 'assets:write']

/** The MCP endpoint of this instance (the Studio is served by the same server). */
export const mcpUrl = () => `${location.origin}/mcp`
/** Claude Code command and MCP JSON config for a token, as the server returns them when it creates one. */
export function mcpSnippets(secret: string) {
  const url = mcpUrl()
  return {
    claudeCode: `claude mcp add --transport http separe ${url} --header "Authorization: Bearer ${secret}"`,
    json: JSON.stringify({ mcpServers: { separe: { type: 'http', url, headers: { Authorization: `Bearer ${secret}` } } } }, null, 2),
  }
}

/** Where a robot's token is created from here: the project's token dialog with the agent kind, or a personal agent token. */
export const NEW_PROJECT_AGENT_TOKEN = 'new=agent'
export const NEW_PERSONAL_AGENT_TOKEN = '/account/connections?agent-token=new'

/**
 * How to connect an MCP client with your account, per client. One connection per server reaches all the projects you
 * choose on the consent screen; with `projectId` that project is the default (a repository's agent works there unless
 * asked otherwise).
 */
export function ConnectAgentSteps({ projectId, className }: { projectId?: string; className?: string }) {
  const c = accountConnection(location.origin, projectId)
  const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1'
  return (
    <div className={cn('min-w-0 space-y-3', className)} data-testid="connect-account">
      <Tabs defaultValue="terminal" className="min-w-0">
        <TabsList variant="segmented" className="w-full" aria-label="MCP client">
          <TabsTrigger value="terminal" className="min-w-0 flex-1 px-1.5 text-xs sm:px-3 sm:text-sm">Terminal</TabsTrigger>
          <TabsTrigger value="claude-code" className="min-w-0 flex-1 px-1.5 text-xs sm:px-3 sm:text-sm">Claude Code</TabsTrigger>
          <TabsTrigger value="json" aria-label="JSON config" className="min-w-0 flex-1 px-1.5 text-xs sm:px-3 sm:text-sm"><span className="sm:hidden">JSON</span><span className="hidden sm:inline">JSON config</span></TabsTrigger>
          <TabsTrigger value="claude-ai" className="min-w-0 flex-1 px-1.5 text-xs sm:px-3 sm:text-sm">claude.ai</TabsTrigger>
        </TabsList>
        <TabsContent value="terminal" className="space-y-2">
          <CodeBlock lang="bash" code={c.configure} />
          <p className="text-xs text-muted-foreground">{projectId ? 'Run it in the website\'s repository.' : <>In a website repository, add <code className="font-mono">--scope project --project &lt;project id&gt;</code> to make that project the default.</>} It sets up Claude Code, Cursor, VS Code, Codex and others.</p>
        </TabsContent>
        <TabsContent value="claude-code"><CodeBlock lang="bash" code={c.claudeCode} /></TabsContent>
        <TabsContent value="json" className="space-y-2">
          <CodeBlock lang="json" code={c.json} />
          <p className="text-xs text-muted-foreground"><code className="font-mono">.mcp.json</code>, <code className="font-mono">.cursor/mcp.json</code> and similar: only the URL, no secret.</p>
        </TabsContent>
        <TabsContent value="claude-ai" className="space-y-2">
          <CodeBlock label="MCP server URL" code={c.url} />
          <p className="text-xs text-muted-foreground">claude.ai and Claude Desktop: Settings › Connectors › Add custom connector.</p>
          {local && <Alert><AlertTriangle /><AlertTitle>claude.ai needs a public HTTPS URL</AlertTitle><AlertDescription>Connectors are called from Anthropic's servers. Deploy Separe or use a tunnel; Claude Code works with localhost.</AlertDescription></Alert>}
        </TabsContent>
      </Tabs>
      <p className="text-xs text-muted-foreground">The first use opens Separe in your browser. You choose the projects and the permissions on the consent screen (read and drafts by default), and manage the connection under Account › Connections.</p>
      <ToolsetPicker url={c.url} />
    </div>
  )
}

/**
 * TES-778: the same account connection, by client: pick Claude, Cursor, Codex, ChatGPT or another MCP client and get its
 * exact snippet or one-click link (lib/agent.ts agentClientSetup). The welcome's "Connect your agent" dialog leads with it
 * (ConnectAgentDialog byClient); the other places show the general steps with the toolsets.
 */
export function ConnectAgentClients({ projectId, className }: { projectId?: string; className?: string }) {
  const [client, setClient] = useState<AgentClientId>('claude')
  const setup = agentClientSetup(client, location.origin, projectId)
  const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1'
  return (
    <div className={cn('min-w-0 space-y-3', className)} data-testid="connect-clients">
      <ToggleGroup type="single" variant="outline" size="sm" value={client} onValueChange={(v) => { if (v) setClient(v as AgentClientId) }} className="w-full flex-wrap" aria-label="Your AI client">
        {AGENT_CLIENTS.map((x) => <ToggleGroupItem key={x.id} value={x.id} className="flex-1" data-client={x.id} aria-label={x.id === 'other' ? 'Other MCP client' : undefined}>{x.label}</ToggleGroupItem>)}
      </ToggleGroup>
      <div className="space-y-2" data-testid={`connect-client-${client}`}>
        {setup.parts.map((part) => part.kind === 'link'
          ? <Button key={part.label} asChild variant="outline" size="sm"><a href={part.href}><ExternalLink />{part.label}</a></Button>
          : <CodeBlock key={part.label} label={part.label} code={part.code} lang={part.lang} />)}
        <p className="text-xs text-muted-foreground">{setup.note}</p>
        {setup.remote && local && <Alert><AlertTriangle /><AlertTitle>This needs a public HTTPS address</AlertTitle><AlertDescription>The client connects from its own servers. Deploy Separe or use a tunnel; Claude Code, Cursor and Codex work with localhost.</AlertDescription></Alert>}
      </div>
    </div>
  )
}

/**
 * TES-713: more tools in the client's list. The core tools are listed and every other tool runs by name (call_tool);
 * a client that offers its model only listed tools lists a toolset's tools when the URL names it (?toolsets=core,…).
 * The names and titles are the server's (GET /v1/agent/tool-groups), as get_project_context and the agent editor show them.
 */
function ToolsetPicker({ url }: { url: string }) {
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const q = useQuery({ queryKey: accessKeys.groups, queryFn: agentAccessApi.groups, staleTime: 10 * 60_000, enabled: open })
  const withToolsets = picked.length ? `${url}${url.includes('?') ? '&' : '?'}toolsets=${['core', ...picked].join(',')}` : null
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="min-w-0 rounded-lg border" data-testid="connect-toolsets">
      <CollapsibleTrigger asChild>
        <Button variant="ghost" className="h-auto w-full justify-between px-3 py-2 text-left text-sm font-normal whitespace-normal">
          <span className="min-w-0">More tools in the list <span className="text-muted-foreground">(optional)</span></span>
          <ChevronDown className={cn('shrink-0 transition-transform', open && 'rotate-180')} aria-hidden />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 px-3 pb-3">
        <p className="text-xs text-muted-foreground">The agent lists the core tools and runs any other tool by its name. For a client that only uses listed tools, add toolsets to the URL; each tool is in one toolset.</p>
        {q.isPending ? <div className="flex flex-wrap gap-2" aria-label="Loading toolsets">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-8 w-24" />)}</div>
          : q.isError ? <ErrorState size="compact" title="The toolsets could not be loaded" error={q.error} onRetry={() => q.refetch()} />
          : (
            <ToggleGroup type="multiple" variant="outline" size="sm" value={picked} onValueChange={setPicked} className="w-full flex-wrap" aria-label="Toolsets" data-testid="connect-toolset-options">
              {q.data.toolsets.map((t) => <ToggleGroupItem key={t.name} value={t.name} title={t.description} data-toolset={t.name}>{t.title}</ToggleGroupItem>)}
            </ToggleGroup>
          )}
        {withToolsets && <CodeBlock label="MCP server URL with these toolsets" code={withToolsets} />}
      </CollapsibleContent>
    </Collapsible>
  )
}

/**
 * The dialog around the steps. Inside a project (or with `projectId`) the connection defaults to that project and the
 * robot path is a project token; elsewhere it is a personal agent token. `byClient` (the welcome) leads with the
 * snippet per client (ConnectAgentClients) instead of the general steps.
 */
export function ConnectAgentDialog({ children, projectId, byClient }: { children: ReactNode; projectId?: string; byClient?: boolean }) {
  const [open, setOpen] = useState(false)
  const p = useOptionalProject()
  const pid = projectId ?? p?.pid
  const inProject = !!p && p.pid === pid
  const robot = inProject
    ? (p.can('admin') ? { to: `${p.to('settings', 'api', 'tokens')}?${NEW_PROJECT_AGENT_TOKEN}`, label: 'New agent token', text: 'CI, builds, servers and shared bots must not depend on a person. Give them a project token: it keeps working when people leave.' }
      : { to: null, label: '', text: 'CI, builds, servers and shared bots use a project token. A project admin creates it under Settings › API › Tokens.' })
    : { to: NEW_PERSONAL_AGENT_TOKEN, label: 'New personal agent token', text: 'A client without OAuth sends a personal agent token as a Bearer header. Robots that must outlive a person use a project token (Settings › API › Tokens) or an organization token.' }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl [&>*]:min-w-0" data-testid="connect-agent-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Bot className="size-5" />Connect an agent</DialogTitle>
          <DialogDescription>
            {inProject
              ? <>Give Claude Code, Cursor, claude.ai or any MCP client access to <span className="font-medium text-foreground">{p.project.name}</span>. It signs in as you, with your role. Agents work on drafts; people review and publish.</>
              : 'Claude Code, Cursor, claude.ai or any MCP client signs in as you and reaches the projects you choose, in all your organizations.'}
          </DialogDescription>
        </DialogHeader>
        {byClient ? <ConnectAgentClients projectId={pid} /> : <ConnectAgentSteps projectId={pid} />}
        <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-3 sm:flex-row sm:items-center" data-testid="connect-robot">
          <KeyRound className="hidden size-4 shrink-0 text-muted-foreground sm:block" aria-hidden />
          <p className="min-w-0 flex-1 text-sm text-muted-foreground"><span className="font-medium text-foreground">A robot instead? </span>{robot.text}</p>
          {robot.to && <Button variant="outline" size="sm" asChild className="shrink-0 self-start sm:self-auto"><Link to={robot.to} onClick={() => setOpen(false)}>{robot.label}</Link></Button>}
        </div>
        <DialogFooter><Button onClick={() => setOpen(false)}><Check />Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
