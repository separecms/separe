// TES-1012: how to connect to an MCP server that exists: its address, the ready settings of the common clients, its tokens
// (made here, shown once) and the people who connected with their account.
import { useState } from 'react'
import { KeyRound, Loader2, Plus, Trash2, UserRound } from 'lucide-react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { clientName, mcpServerKeys, mcpServersApi, type McpServer, type ServerConnection, type ServersView, type ServerToken } from '@/lib/mcp-servers'
import { toastError } from '@/lib/toast'
import { dateOnly } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'
import { CodeBlock, CopyButton, EmptyState, SectionCard } from '@/components/app/common'
import { Advanced } from '@/components/app/Advanced'
import { confirmDialog } from '@/components/app/confirm'
import { DataTable } from '@/components/app/data-table'
import { Notice } from '@/components/app/Notice'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge } from '@/components/app/ToneBadge'
import { ConnectAgentClients, mcpSnippets } from '@/components/agent/ConnectAgentDialog'
import { OptionCard, TokenCreatedView, TokenDialog, TokenName, useRevokeToken, type StepUpRun } from '@/components/access/TokenParts'
import { Field } from './shared'

export function ServerConnect({ server: s, view, disabled }: { server: McpServer; view: ServersView; disabled: boolean }) {
  const p = useProject(), qc = useQueryClient()
  const api = mcpServersApi(p.papi), keys = [mcpServerKeys.list(p.pid)]
  const [open, setOpen] = useState(false)
  const target = { url: s.url, name: clientName(s.title) }
  const nobody = Array.isArray(s.definition.people) && !s.definition.people.length
  const revoke = useRevokeToken<ServerToken>({ revoke: (t) => api.deleteToken(s.id, t.id), effect: 'Whatever uses this token stops working at once.', keys })
  const disconnect = useMutation({
    mutationFn: (c: ServerConnection) => api.disconnect(s.id, c.id),
    onSuccess: (_, c) => { toast.success(`${c.user.name} is disconnected`); void qc.invalidateQueries({ queryKey: keys[0] }) }, onError: toastError,
  })
  const askDisconnect = async (c: ServerConnection) => {
    if (await confirmDialog({ title: `Disconnect ${c.client} of ${c.user.name}?`, description: 'It stops working at once. The person can connect again while they are allowed to.', confirmLabel: 'Disconnect', destructive: true })) disconnect.mutate(c)
  }
  const full = s.tokens.length >= view.limits.tokens
  const newToken = !disabled && <Button size="sm" variant="outline" onClick={() => setOpen(true)} disabled={full} title={full ? `A server has at most ${view.limits.tokens} tokens` : undefined} data-testid="mcp-token-new"><Plus />New token</Button>
  return (
    <SectionCard title="Connect" data-testid="mcp-server-connect">
      <div className="grid gap-8">
        {s.state !== 'on' && <Notice size="sm" title={s.state === 'off' ? 'The server is off: this address answers nobody' : 'The server is stopped: this address answers nobody'}>{s.state === 'off' ? 'Turn it on at the top of the page.' : 'Take it over at the top of the page.'}</Notice>}
        <div className="grid gap-1.5">
          <Label htmlFor="mcp-server-url">Address</Label>
          <div className="flex items-center gap-2">
            <Input id="mcp-server-url" readOnly value={s.url} className="font-mono text-sm" onFocus={(e) => e.target.select()} data-testid="mcp-server-url" />
            <CopyButton text={s.url} size="icon-sm" label="Copy the address" />
          </div>
          <p className="text-xs text-muted-foreground">It stays the same when you rename the server. The address alone opens nothing: a token or an account does.</p>
        </div>

        <section className="space-y-3" aria-labelledby="mcp-tokens-title">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-0.5"><h3 id="mcp-tokens-title" className="text-sm font-medium">Tokens</h3><p className="text-sm text-muted-foreground">For a program: a chat on your website, a bot, an automation. A token opens this server only.</p></div>
            {s.tokens.length > 0 && newToken}
          </div>
          <DataTable label="Tokens of this server" testId="mcp-tokens" rows={s.tokens} rowKey={(t) => t.id} maxHeight={null} hidePager rowProps={() => ({ 'data-testid': 'mcp-token-row' })}
            empty={<EmptyState size="compact" icon={KeyRound} title="No tokens yet" action={newToken} />}
            columns={[
              { id: 'label', header: 'Token', primary: true, cell: (t) => <TokenName label={t.label} prefix={t.prefix}>{t.allowedIps && <div className="text-xs text-muted-foreground">Only from {t.allowedIps.join(', ')}</div>}</TokenName> },
              { id: 'access', header: 'What it does', showFrom: 'sm', className: 'whitespace-normal', cell: (t) => (t.access === 'read' ? 'Only reads' : 'What the server allows') },
              { id: 'expires', header: 'Works until', className: 'whitespace-nowrap text-muted-foreground', cell: (t) => (t.expired ? <ToneBadge tone="bad">Expired</ToneBadge> : dateOnly(t.expiresAt)) },
              { id: 'lastUsed', header: 'Last used', showFrom: 'md', className: 'whitespace-nowrap text-muted-foreground', cell: (t) => <TimeAgo date={t.lastUsedAt} fallback="Never" /> },
              { id: 'by', header: 'Made by', showFrom: 'xl', className: 'text-muted-foreground', cell: (t) => t.createdBy?.name ?? 'Somebody who left' },
              { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (t) => <Button variant="ghost" size="icon-sm" aria-label={`Revoke ${t.label}`} title="Revoke" onClick={() => void revoke(t)}><Trash2 /></Button> },
            ]} />
        </section>

        <section className="space-y-3" aria-labelledby="mcp-people-title">
          <div className="space-y-0.5"><h3 id="mcp-people-title" className="text-sm font-medium">People with their own account</h3><p className="text-sm text-muted-foreground">{nobody ? 'Nobody may connect with an account: only tokens open this server. You can change that under “What it can do”.' : 'Pick the AI client and follow the steps. No token is needed.'}</p></div>
          {!nobody && <ConnectAgentClients server={target} />}
          {s.connections.length > 0 && (
            <ul className="divide-y rounded-lg border" aria-label="Connected people" data-testid="mcp-connections">
              {s.connections.map((c) => (
                <li key={c.id} className="flex items-center gap-3 px-3 py-2.5">
                  <UserRound className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{c.user.name}</p><p className="truncate text-xs text-muted-foreground">{c.client}, connected <TimeAgo date={c.createdAt} />, last used <TimeAgo date={c.lastUsedAt} fallback="never" /></p></div>
                  <Button type="button" variant="outline" size="sm" disabled={disconnect.isPending} aria-label={`Disconnect ${c.client} of ${c.user.name}`} onClick={() => void askDisconnect(c)}>{disconnect.isPending && disconnect.variables?.id === c.id && <Loader2 className="animate-spin" />}Disconnect</Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {open && <NewToken server={s} view={view} target={target} onClose={() => setOpen(false)} onCreated={() => void qc.invalidateQueries({ queryKey: keys[0] })} />}
    </SectionCard>
  )
}

const listOf = (text: string) => text.split(/[\s,;]+/).filter(Boolean)

function NewToken({ server: s, view, target, onClose, onCreated }: { server: McpServer; view: ServersView; target: { url: string; name: string }; onClose: () => void; onCreated: () => void }) {
  const p = useProject()
  const [label, setLabel] = useState('')
  const [access, setAccess] = useState<'read' | 'server'>('read')
  const [days, setDays] = useState(String(view.limits.tokenDefaultDays))
  const [ips, setIps] = useState('')
  const max = view.limits.tokenDays, n = Number(days)
  const daysOk = !!days.trim() && Number.isInteger(n) && n >= 1 && n <= max
  const admin = p.can('admin')
  const submit = async (confirm: StepUpRun) => {
    const allowed = listOf(ips)
    const body = { label: label.trim(), access, expiresInDays: n, ...(allowed.length ? { allowedIps: allowed } : {}) }
    const r = await confirm({ action: 'admin-token', title: 'Create a token that can write?', confirmLabel: 'Create token', description: `Whoever has it can do what “${s.title}” allows, until it expires or you revoke it.` }, (proof) => mcpServersApi(p.papi).createToken(s.id, { ...body, ...proof }))
    if (r) onCreated()
    return r
  }
  return (
    <TokenDialog title="New token" description={`It opens “${s.title}” and nothing else.`} className="sm:max-w-lg" testId="mcp-token-form" actionTestId="mcp-token-create" valid={!!label.trim() && daysOk} submit={submit} onClose={onClose}
      created={(r) => {
        const x = mcpSnippets(r.secret, target)
        return (
          <TokenCreatedView description={`${r.token.label}, works until ${dateOnly(r.token.expiresAt)}`} once="It will not be shown again. Keep it on your server, never in a web page." secret={r.secret} mcp={x.claudeCode} onDone={onClose} secretTestId="mcp-token-secret" doneTestId="mcp-token-done">
            <CodeBlock label="JSON config (Cursor, Claude Desktop and others)" lang="json" code={x.json} />
          </TokenCreatedView>
        )
      }}>
      <Field id="mcp-token-label" label="Name" hint="Where it is used, so that you know which one to revoke."><Input id="mcp-token-label" autoFocus maxLength={100} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Chat on the website" /></Field>
      {admin ? (
        <fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">What it does</legend>
          <RadioGroup value={access} onValueChange={(v) => setAccess(v as 'read' | 'server')} className="gap-2" aria-label="What it does">
            <OptionCard value="read" id="mcp-token-read" title="Only reads" use="It never changes anything, also when the server writes." />
            <OptionCard value="server" id="mcp-token-server" title="What the server allows" use={s.definition.access === 'read' ? 'The server only reads now. When you let it write, this token writes too.' : s.definition.access === 'draft' ? 'It reads and writes drafts.' : 'It reads, writes and publishes.'} />
          </RadioGroup>
        </fieldset>
      ) : <p className="text-sm text-muted-foreground">This token only reads. A project admin can make one that writes.</p>}
      <Field id="mcp-token-days" label="Works for" error={daysOk ? undefined : `A whole number of days from 1 to ${max}.`} hint={daysOk ? `Until ${dateOnly(new Date(Date.now() + n * 864e5))}. Then it stops by itself.` : undefined}>
        <div className="flex items-center gap-2"><Input id="mcp-token-days" inputMode="numeric" className="w-24 tabular-nums" value={days} onChange={(e) => setDays(e.target.value)} aria-invalid={!daysOk || undefined} /><span className="text-sm text-muted-foreground">days</span></div>
      </Field>
      <Advanced hint="Only from some addresses">
        <Field id="mcp-token-ips" label="Allowed addresses" hint={`The network (IP) addresses of the servers that use it, one per line. Empty: from anywhere. At most ${view.limits.allowedIps}.`}>
          <Textarea id="mcp-token-ips" rows={2} className="min-h-0 font-mono text-sm" value={ips} onChange={(e) => setIps(e.target.value)} placeholder="203.0.113.7" />
        </Field>
      </Advanced>
    </TokenDialog>
  )
}
