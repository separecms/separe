// "Connect an agent": the one place the Studio explains how an MCP client connects (TES-517 B13). It is used by the
// project (Settings › API › Connections, the Getting started checklist), the account (Account › Connections), the
// organization (API), the welcome and the New project page, as a dialog (ConnectAgentDialog), the
// compact card that opens it (ConnectAgentCard) or inline (ConnectAgentClients: one picker by client, TES-824).
// TES-446 (decision D): people connect with their account (OAuth, no secret to copy); inside a project the connection
// makes that project the default. Robots (CI, builds, servers, shared bots) get a token instead: the dialog links to
// the one place that creates it (Settings › API › Tokens with the kind "Agent or robot", or a personal agent token).
// TES-1012: with a `secret` the same picker shows the setup with a token (the token dialogs, TokenCreatedView).
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { AlertTriangle, Bot, Check, ChevronDown, ExternalLink, KeyRound, Plus } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useOptionalProject } from '@/lib/project'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { CodeBlock } from '@/components/app/common'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Skeleton } from '@/components/ui/skeleton'
import { AGENT_CLIENTS, accessKeys, accountConnection, agentAccessApi, agentClientSetup, TOKEN_CLIENTS, tokenClientSetup, type AgentClientId, type McpTarget } from '@/lib/agent' // TES-446; TES-713: the toolsets; TES-778: by client
import { cn } from '@/lib/utils'
import { ErrorState } from '@/components/app/StateScreen' // TES-808
import { AgentCredentialsNotice } from '@/components/identity/TwoFactorPolicy' // TES-846

export const AGENT_PERMISSIONS = ['content:read', 'content:write', 'assets:write']

/** The MCP endpoint of this instance (the Studio is served by the same server). */
export const mcpUrl = () => `${location.origin}/mcp`

/** Where a robot's token is created from here: the project's token dialog with the agent kind, or a personal agent token. */
export const NEW_PROJECT_AGENT_TOKEN = 'new=agent'
export const NEW_PERSONAL_AGENT_TOKEN = '/account/connections?agent-token=new'

/**
 * TES-778, TES-824: the one picker for connecting an MCP client with your account, by client: pick Claude, Cursor,
 * Codex, ChatGPT or another MCP client and get its exact snippet or one-click link (lib/agent.ts agentClientSetup;
 * Other has the `npx separe agents mcp` command that sets up any client). One connection per server reaches all the
 * projects you choose on the consent screen; with `projectId` that project is the default (a repository's agent works
 * there unless asked otherwise). `toolsets` adds "More tools in the list" (the dialog). TES-1012: `server` is a custom
 * MCP server, which has nothing to choose on the consent screen but whether it may write. With a `secret` (just made)
 * each client that takes a token has one block with it.
 */
export function ConnectAgentClients({ projectId, className, toolsets = false, server, secret }: { projectId?: string; className?: string; toolsets?: boolean; server?: McpTarget; secret?: string }) {
  const [client, setClient] = useState<AgentClientId>('claude')
  const setup = agentClientSetup(client, location.origin, projectId, server)
  const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1'
  const withToken = secret ? tokenClientSetup(client === 'chatgpt' ? 'other' : client, server ?? { url: mcpUrl(), name: 'separe' }, secret) : null
  return (
    <div className={cn('min-w-0 space-y-3', className)} data-testid="connect-clients">
      <ToggleGroup type="single" variant="outline" size="sm" value={client} onValueChange={(v) => { if (v) setClient(v as AgentClientId) }} className="w-full flex-wrap" aria-label="Your AI client">
        {(secret ? TOKEN_CLIENTS : AGENT_CLIENTS).map((x) => <ToggleGroupItem key={x.id} value={x.id} className="flex-1" data-client={x.id} aria-label={x.id === 'other' ? 'Other MCP client' : undefined}>{x.label}</ToggleGroupItem>)}
      </ToggleGroup>
      {withToken ? (
        // One height for every client, so nothing jumps when the tab changes.
        <div className="space-y-2" data-testid={`connect-client-${client}`}>
          <CodeBlock label={withToken.label} code={withToken.code} copyText={withToken.copy} lang={withToken.lang} fill className="h-52" />
          <p className="min-h-8 text-xs text-muted-foreground">{withToken.note} The token is shortened here. Copy gives you all of it.</p>
        </div>
      ) : <><div className="space-y-2" data-testid={`connect-client-${client}`}>
        {setup.parts.map((part) => part.kind === 'link'
          ? <Button key={part.label} asChild variant="outline" size="sm"><a href={part.href}><ExternalLink />{part.label}</a></Button>
          : <CodeBlock key={part.label} label={part.label} code={part.code} lang={part.lang} wrap={false} />)}
        <p className="text-xs text-muted-foreground">{setup.note}</p>
        {setup.remote && local && <Alert><AlertTriangle /><AlertTitle>This needs a public HTTPS address</AlertTitle><AlertDescription>The client connects from its own servers. Deploy Separe or use a tunnel; Claude Code, Cursor and Codex work with localhost.</AlertDescription></Alert>}
      </div>
      <p className="text-xs text-muted-foreground">{server ? 'The first use opens Separe in the browser: the person signs in and allows the access.' : 'The first use opens Separe in your browser. You choose the projects and the permissions on the consent screen (read and drafts by default), and manage the connection under Account › Connections.'}</p></>}
      {toolsets && <ToolsetPicker url={accountConnection(location.origin, projectId).url} />}
    </div>
  )
}

/**
 * TES-824: the compact "Connect an agent" card of Settings › API › Connections and Account › Connections: what an
 * agent connection is, the button that opens the dialog, and the screen's own buttons (`actions`).
 */
export function ConnectAgentCard({ description, actions, projectId, testId, id }: { description: ReactNode; actions?: ReactNode; projectId?: string; testId?: string; id?: string }) {
  return (
    // Side by side only when the card itself is wide enough (a settings column is narrow).
    <div id={id} className="@container rounded-xl border bg-muted/30 p-5" data-testid={testId}>
      <div className="flex flex-col gap-4 @xl:flex-row @xl:items-center">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-background"><Bot className="size-5" aria-hidden /></div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="font-medium">Connect an agent</div>
          <div className="text-sm text-muted-foreground">{description}</div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <ConnectAgentDialog projectId={projectId}><Button><Plus />Connect an agent</Button></ConnectAgentDialog>
          {actions}
        </div>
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
        <AgentCredentialsNotice what="New connections" />{/* TES-846: a policy asks for two-factor authentication first */}
        {/* TES-824: one picker by client; the welcome's dialog (byClient) leads with it, without the toolsets. */}
        <ConnectAgentClients projectId={pid} toolsets={!byClient} />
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
