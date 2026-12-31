// TES-1012: Settings › API › MCP servers (settings/api/mcp-servers): the MCP server of the whole installation first, then the
// project's own ones, each a smaller doorway with chosen content. /<id> is one server, /new makes one (McpServerPage).
// Only while the module is on and for who has mcp:manage (lib/nav.ts).
import { Link, useNavigate } from 'react-router'
import { Copy, MoreHorizontal, Pencil, Plug, Plus, Power, Trash2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { typeLabel } from '@/lib/schema'
import { describeDefinition, stopWords, type McpServer } from '@/lib/mcp-servers'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { CopyButton, EmptyState, copy } from '@/components/app/common'
import { DataTable, type Column } from '@/components/app/data-table'
import { TimeAgo } from '@/components/app/TimeAgo'
import { SettingsHeader } from '../shared'
import { McpServerPage } from './McpServerPage'
import { ServerState, useMcpServers, useServerActions } from './shared'

export function McpServersSettings({ item }: { item?: string }) {
  return item ? <McpServerPage key={item} id={item} /> : <ServerList />
}

function ServerList() {
  const p = useProject()
  const navigate = useNavigate()
  const q = useMcpServers()
  const { toggle, remove } = useServerActions()
  const v = q.data
  const full = !!v && v.servers.length >= v.limits.perProject
  const open = (id: string) => p.to('settings', 'api', 'mcp-servers', id)
  const title = (t: string) => typeLabel(p.schema, t)
  const newButton = <Button onClick={() => navigate(open('new'))} disabled={!v || full} title={full ? `A project has at most ${v!.limits.perProject} MCP servers` : undefined} data-testid="mcp-server-new"><Plus />New MCP server</Button>
  const columns: Column<McpServer>[] = [
    { id: 'title', header: 'Name', primary: true, cell: (s) => <span className="font-medium [overflow-wrap:anywhere]">{s.title}</span> },
    { id: 'gives', header: 'What it gives', showFrom: 'md', className: 'max-w-72 whitespace-normal text-xs text-muted-foreground', cell: (s) => describeDefinition(s.definition, title) },
    { id: 'state', header: 'State', className: 'max-w-52 whitespace-normal', cell: (s) => (
      <div className="space-y-1"><ServerState state={s.state} />
        {s.state === 'stopped' && <p className="text-xs text-muted-foreground">{stopWords(s)}</p>}
        {s.state !== 'stopped' && s.problems.length > 0 && <p className="text-xs text-amber-700 dark:text-amber-400">Needs a look: the content changed.</p>}
      </div>) },
    { id: 'lastUsed', header: 'Last used', showFrom: 'sm', className: 'whitespace-nowrap text-muted-foreground', cell: (s) => <TimeAgo date={s.lastUsedAt} fallback="Never" /> },
    { id: 'calls', header: 'Calls, 7 days', align: 'right', showFrom: 'lg', title: 'What AI clients asked this server in the last 7 days', cell: (s) => <span className="tabular-nums">{s.usage.calls.toLocaleString()}{s.usage.errors > 0 && <span className="block text-xs text-muted-foreground">{s.usage.errors.toLocaleString()} failed</span>}</span> },
    { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (s) => (
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${s.title}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => navigate(open(s.id))}><Pencil />Open</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void copy(s.url, 'Address copied')}><Copy />Copy address</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => toggle.mutate(s)} data-testid="mcp-server-row-toggle"><Power />{s.enabled ? 'Turn off' : 'Turn on'}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => void remove(s)}><Trash2 />Delete…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>) },
  ]
  return (
    <div className="space-y-6" data-testid="mcp-servers">
      <SettingsHeader title="MCP servers" description="How AI gets to your content. Make a server for a chat on your website, a support assistant or a partner: it shows the content you choose and nothing else." actions={newButton} />
      <section aria-labelledby="mcp-global-title" className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border bg-muted/30 px-4 py-4 sm:px-5" data-testid="mcp-global">
        <div className="min-w-0 flex-1 basis-72 space-y-0.5">
          <h2 id="mcp-global-title" className="text-sm font-semibold">Separe’s own MCP server</h2>
          <p className="text-sm text-muted-foreground">For your team. Each person signs in and gets what their role allows, in all their projects. Who is connected is on <Link to={p.to('settings', 'api', 'connections')} className="underline underline-offset-4 hover:text-foreground">Connections</Link>.</p>
        </div>
        {v && <div className="flex max-w-full min-w-0 items-center gap-2"><code className="truncate rounded-md border bg-background px-2.5 py-1.5 font-mono text-xs">{v.global.url}</code><CopyButton text={v.global.url} size="icon-sm" label="Copy the address" /></div>}
      </section>
      <DataTable label="MCP servers" testId="mcp-server-table" columns={columns} rows={v?.servers} rowKey={(s) => s.id} rowHref={(s) => open(s.id)} rowLabel={(s) => s.title} maxHeight={null}
        loading={q.isPending} error={q.error} onRetry={() => q.refetch()} rowProps={(s) => ({ 'data-testid': 'mcp-server-row', 'data-state-of': s.state })}
        empty={<EmptyState icon={Plug} title="No servers of your own yet" action={newButton}>Start from an example, such as a website assistant or a translator, and change what it may see and do.</EmptyState>} />
    </div>
  )
}
