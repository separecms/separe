// Notifications › Channels: where the level's rules, digests and automations send. One form per kind (kinds.ts); addresses
// and credentials are stored encrypted and never shown again. Agents use the notification channel routes.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery } from '@tanstack/react-query'
import { Loader2, MessageSquareText, MoreHorizontal, Pencil, Plus, Power, Send, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { chatConnectionsApi } from '@/lib/chat'
import { useOptionalProject } from '@/lib/project'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { PageHeader } from '@/components/app/layout'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ActionError, EmptyState, SecretField } from '@/components/app/common'
import { DataTable, type Column } from '@/components/app/data-table'
import { StatusChip } from '@/components/app/ToneBadge'
import { TimeAgo } from '@/components/app/TimeAgo'
import { confirmDialog } from '@/components/app/confirm'
import { CHANNEL_KINDS, channelKind, type ChannelKind } from './kinds'
import { CHANNEL_STATUS, PROVIDERS, kindLabel, useChannels, useRefresh, type Channel, type Provider } from './api'

const lines = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean)

/** The channels that need attention, over the lists that send through them. */
export function FailingChannels({ channels, channelsTo }: { channels?: Channel[]; channelsTo?: string }) {
  const failing = (channels ?? []).filter((c) => c.state === 'paused' || c.state === 'failing')
  if (!failing.length) return null
  const [c] = failing
  return (
    <Alert variant="destructive" data-testid="notifications-failing">
      <AlertTitle>{failing.length === 1 ? `The channel “${c.name}” ${c.state === 'paused' ? 'is paused' : 'is failing'}` : `${failing.length} channels need attention`}</AlertTitle>
      <AlertDescription><p>{c.pausedReason ?? c.lastError ?? 'Its last attempts failed.'} Check it in {channelsTo ? <Link className="underline underline-offset-4" to={channelsTo}>Channels</Link> : 'the list'} with Send a test, then resume it.</p></AlertDescription>
    </Alert>
  )
}

/** The channels of a level. `?channel=<id>` opens one (the links of a chat connection that channels still use). */
export function ChannelsPage({ base }: { base: string }) {
  const refresh = useRefresh(base)
  const q = useChannels(base)
  const canManage = q.data?.canManage ?? false
  const [editing, setEditing] = useState<Channel | 'new' | null>(null)
  const [search, setSearch] = useSearchParams()
  const linked = search.get('channel')
  useEffect(() => {
    if (!linked || !q.data) return
    const hit = q.data.channels.find((c) => c.id === linked)
    if (hit && q.data.canManage) setEditing(hit)
    setSearch((s) => { s.delete('channel'); return s }, { replace: true })
  }, [linked, q.data, setSearch])
  const [testing, setTesting] = useState<string | null>(null)
  const [result, setResult] = useState<{ name: string; ok: boolean; status: number | null; response: string | null; error: string | null } | null>(null)
  const test = async (c: Channel) => {
    setTesting(c.id); setResult(null)
    try {
      const r = await api<{ ok: boolean; status: number | null; response: string | null; error: string | null }>(`${base}/notification-channels/${c.id}/test`, { method: 'POST' })
      setResult({ name: c.name, ...r }); refresh()
    } catch (e) { toastError(e) } finally { setTesting(null) }
  }
  const resume = async (c: Channel) => {
    try { await api(`${base}/notification-channels/${c.id}`, { method: 'PATCH', body: { paused: false, enabled: true } }); toast.success('Channel resumed', { description: 'Waiting messages go out now.' }); refresh() } catch (e) { toastError(e) }
  }
  const remove = async (c: Channel) => {
    const used = c.usedBy?.length ?? 0
    if (!(await confirmDialog({ title: `Delete the channel “${c.name}”?`, description: used ? `${used === 1 ? 'One rule sends' : `${used} rules send`} to it (${c.usedBy!.map((r) => r.name).join(', ')}); they lose this channel. Its delivery log is deleted too.` : 'Its delivery log is deleted too.', confirmLabel: 'Delete channel', destructive: true }))) return
    try { await api(`${base}/notification-channels/${c.id}`, { method: 'DELETE' }); toast.success('Channel deleted', { description: c.name }); refresh() } catch (e) { toastError(e) }
  }
  const columns: Column<Channel>[] = [
    { id: 'name', header: 'Name', primary: true, cell: (c) => { const Icon = channelKind(c.kind).icon; return <span className="flex min-w-44 items-center gap-2.5"><Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0"><span className="block font-medium">{c.name}</span><span className="block text-xs text-muted-foreground">{kindLabel(c)}</span></span></span> } },
    { id: 'target', header: 'Where', showFrom: 'md', className: 'max-w-64', cell: (c) => <span className="block truncate font-mono text-xs text-muted-foreground" title={c.target ?? undefined}>{c.target}</span> },
    { id: 'status', header: 'Status', cell: (c) => <><StatusChip status={c.state} map={CHANNEL_STATUS} />{c.state !== 'active' && (c.pausedReason || c.lastError) && <div className="mt-1 max-w-56 truncate text-xs text-destructive" title={c.pausedReason ?? c.lastError ?? undefined}>{c.pausedReason ?? c.lastError}</div>}</> },
    { id: 'last', header: 'Last sent', showFrom: 'lg', className: 'whitespace-nowrap text-muted-foreground', cell: (c) => (c.lastSentAt ? <TimeAgo date={c.lastSentAt} /> : 'Never') },
    { id: 'actions', header: <span className="sr-only">Actions</span>, width: '11rem', cell: (c) => canManage && (
      <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
        {c.state === 'paused' ? <Button size="xs" variant="outline" onClick={() => void resume(c)}><Power />Resume</Button>
          : <Button size="xs" variant="outline" onClick={() => void test(c)} disabled={testing !== null}>{testing === c.id ? <Loader2 className="animate-spin" /> : <Send />}Send a test</Button>}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${c.name}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setEditing(c)}><Pencil />Edit</DropdownMenuItem>
            {c.state === 'paused' && <DropdownMenuItem onSelect={() => void test(c)}><Send />Send a test</DropdownMenuItem>}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => void remove(c)}><Trash2 />Delete</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    ) },
  ]
  return (
    <div className="space-y-6" data-testid="notification-channels-page">
      <PageHeader title="Channels" description="Where rules, digests and automations send: a team chat, any URL, email addresses or phones. Every message is retried and logged, and a channel that keeps failing pauses itself."
        actions={canManage && (q.data?.channels.length ?? 0) > 0 ? <Button onClick={() => setEditing('new')} data-testid="notifications-new-channel"><Plus />New channel</Button> : null} />
      <FailingChannels channels={q.data?.channels} />
      {result && (
        <Alert variant={result.ok ? 'default' : 'destructive'} data-testid="channel-test-result">
          <AlertTitle className="flex items-center justify-between gap-2">{result.ok ? `Test sent to “${result.name}”` : `The test to “${result.name}” failed`}{result.status ? ` · HTTP ${result.status}` : ''}
            <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={() => setResult(null)}><X /></Button></AlertTitle>
          <AlertDescription>{result.error && <p>{result.error}</p>}{result.response && <code className="block max-h-24 overflow-auto font-mono text-xs break-all">{result.response}</code>}</AlertDescription>
        </Alert>
      )}
      <DataTable label="Notification channels" columns={columns} rows={q.data?.channels} rowKey={(c) => c.id} loading={q.isLoading} error={q.error} onRetry={() => q.refetch()} maxHeight={null} hidePager itemLabel="channels"
        onRowClick={canManage ? (c) => setEditing(c) : undefined} rowLabel={(c) => `Edit the channel ${c.name}`} rowProps={(c) => ({ 'data-channel': c.id })} testId="notification-channels"
        empty={<EmptyState icon={MessageSquareText} title="No channels yet" variant="card" action={canManage ? <Button onClick={() => setEditing('new')}><Plus />New channel</Button> : undefined}>A channel is where messages go: a Google Chat space, a Slack, Teams or Discord channel, any URL, email addresses or phones.</EmptyState>} />
      {editing && <ChannelSheet base={base} channel={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={refresh} />}
    </div>
  )
}

function ChannelSheet({ base, channel, onClose, onSaved }: { base: string; channel: Channel | null; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState<ChannelKind>(channel?.kind ?? 'slack')
  const [name, setName] = useState(channel?.name ?? '')
  const [enabled, setEnabled] = useState(channel?.enabled ?? true)
  const [threads, setThreads] = useState(channel?.config.threads !== false)
  const [url, setUrl] = useState('')
  const [addresses, setAddresses] = useState((channel?.config.addresses ?? []).join('\n'))
  const [provider, setProvider] = useState<Provider>(channel?.config.provider ?? 'twilio')
  const [numbers, setNumbers] = useState((channel?.config.numbers ?? []).join('\n'))
  const [sender, setSender] = useState(channel?.config.sender ?? '')
  const [cap, setCap] = useState(String(channel?.config.dailyCap ?? 50))
  const [short, setShort] = useState(channel ? channel.config.shortLinks === true : true) // TES-847: on for a new SMS channel
  const [sid, setSid] = useState(channel?.config.accountSid ?? '')
  const [apiKey, setApiKey] = useState(channel?.config.apiKey ?? '')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [signing, setSigning] = useState<string | null>(null)
  // Google Chat takes a webhook URL or, in a project with a chat app, a space the app was added to.
  const project = useOptionalProject()
  const projectId = project && base === `/v1/projects/${encodeURIComponent(project.pid)}` ? project.pid : null
  const connections = useQuery({ queryKey: chatConnectionsApi(projectId ?? '').key(), queryFn: chatConnectionsApi(projectId ?? '').list, enabled: !!projectId && kind === 'google_chat' && project!.moduleOn('ai') })
  const apps = (connections.data ?? []).filter((c) => c.platform === 'google_chat')
  const [connectionId, setConnectionId] = useState(channel?.config.connectionId ?? '')
  const viaApp = kind === 'google_chat' && !!connectionId
  const [space, setSpace] = useState(channel?.config.space ?? '')
  const has = (k: string) => !!channel?.secrets[k]?.set
  const info = channelKind(kind)
  const save = async () => {
    setBusy(true); setError(null)
    const b: Record<string, unknown> = { name: name.trim(), enabled, ...(channel ? {} : { kind }) }
    if (viaApp) Object.assign(b, { connectionId, space: space.trim() })
    else if (info.url && url.trim()) b.url = url.trim()
    if (kind === 'google_chat') { b.threads = threads; if (!viaApp && channel?.config.connectionId) b.connectionId = null }
    if (kind === 'email') b.addresses = lines(addresses)
    if (kind === 'sms') {
      Object.assign(b, { provider, numbers: lines(numbers), sender: sender.trim(), dailyCap: Number(cap), shortLinks: short })
      if (provider === 'twilio') { b.accountSid = sid.trim(); if (secret.trim()) b.authToken = secret.trim() }
      if (provider === 'vonage') { b.apiKey = apiKey.trim(); if (secret.trim()) b.apiSecret = secret.trim() }
      if (provider === 'http') { if (url.trim()) b.url = url.trim(); if (secret.trim()) b.token = secret.trim() }
    }
    try {
      const r = await api<{ warnings: string[]; signingSecret?: string }>(channel ? `${base}/notification-channels/${channel.id}` : `${base}/notification-channels`, { method: channel ? 'PATCH' : 'POST', body: b })
      for (const w of r.warnings ?? []) toast.warning(w)
      toast.success(channel ? 'Channel saved' : 'Channel added', { description: name })
      onSaved()
      if (r.signingSecret) setSigning(r.signingSecret)
      else onClose()
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  return (
    <>
      <Sheet open={!signing} onOpenChange={(o) => { if (!o) onClose() }}>
        <SheetContent side="right" className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl" data-testid="notification-channel-sheet">
          <SheetHeader className="border-b">
            <SheetTitle>{channel ? `Edit “${channel.name}”` : 'New channel'}</SheetTitle>
            <SheetDescription>Addresses and credentials are stored encrypted and never shown again.</SheetDescription>
          </SheetHeader>
          <form className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4" onSubmit={(e) => { e.preventDefault(); void save() }}>
            {!channel && (
              <div className="space-y-1.5"><Label>Kind</Label>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Kind">
                  {CHANNEL_KINDS.map((k) => { const Icon = k.icon; return (
                    <button key={k.id} type="button" role="radio" aria-checked={kind === k.id} onClick={() => setKind(k.id)} data-testid={`channel-kind-${k.id}`}
                      className={cn('flex flex-col items-center gap-1 rounded-lg border p-3 text-center text-sm focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none', kind === k.id ? 'border-primary bg-accent/40 font-medium' : 'hover:bg-accent/40')}>
                      <Icon className="size-5" aria-hidden />{k.label}
                    </button>
                  ) })}
                </div></div>
            )}
            <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
              <div className="space-y-1.5"><Label htmlFor="ch-name">Name</Label><Input id="ch-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={info.example} maxLength={100} autoFocus /></div>
              <div className="flex items-center gap-2 pb-2"><Switch id="ch-on" checked={enabled} onCheckedChange={setEnabled} /><Label htmlFor="ch-on">On</Label></div>
            </div>
            {kind === 'google_chat' && (apps.length > 0 || viaApp) && (
              <div className="space-y-1.5"><Label htmlFor="ch-via">Posts through</Label>
                <Select value={connectionId || 'webhook'} onValueChange={(v) => setConnectionId(v === 'webhook' ? '' : v)}><SelectTrigger id="ch-via" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="webhook">The space's webhook</SelectItem>
                    {apps.map((c) => <SelectItem key={c.id} value={c.id}>Chat app: {c.name}{c.state !== 'active' ? ` (${c.state})` : ''}</SelectItem>)}
                    {viaApp && !apps.some((c) => c.id === connectionId) && <SelectItem value={connectionId}>{connections.isLoading ? 'Loading the chat app…' : 'A chat app that is not available'}</SelectItem>}
                  </SelectContent></Select></div>
            )}
            {viaApp && <div className="space-y-1.5"><Label htmlFor="ch-space">Space</Label>
              <Input id="ch-space" value={space} onChange={(e) => setSpace(e.target.value)} placeholder="spaces/AAAA…" className="font-mono text-xs" autoComplete="off" spellCheck={false} />
              <p className="text-xs text-muted-foreground">Add the app to the space first. The space's address ends with /space/&lt;id&gt;: write spaces/&lt;id&gt;.</p></div>}
            {info.url && !viaApp && <div className="space-y-1.5"><Label htmlFor="ch-url">{kind === 'webhook' ? 'URL' : 'Webhook URL'}</Label>
              <Input id="ch-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={has('url') ? `Saved (${channel?.target ?? 'hidden'}). Paste a new URL to replace it.` : info.url.placeholder} autoComplete="off" spellCheck={false} className="font-mono text-xs" />
              <p className="text-xs text-muted-foreground">{info.url.help}{kind !== 'webhook' && ' Treat the URL as a password: anyone with it can post to the channel.'}</p></div>}
            {kind === 'google_chat' && <div className="flex items-start gap-3 rounded-lg border p-3">
              <Switch id="ch-threads" checked={threads} onCheckedChange={setThreads} className="mt-0.5" />
              <div className="space-y-0.5"><Label htmlFor="ch-threads">Reply in threads</Label>
                <p className="text-xs text-muted-foreground">Messages about the same document, rule or run go to one thread of the space.</p></div>
            </div>}
            {kind === 'email' && <div className="space-y-1.5"><Label htmlFor="ch-addresses">Email addresses</Label>
              <Textarea id="ch-addresses" rows={3} value={addresses} onChange={(e) => setAddresses(e.target.value)} placeholder="web-team@example.org" />
              <p className="text-xs text-muted-foreground">One per line, up to 20. Sent through this level's email settings, with their limits and suppressions.</p></div>}
            {kind === 'sms' && <>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="ch-provider">Connector</Label>
                  <Select value={provider} onValueChange={(v) => setProvider(v as Provider)}><SelectTrigger id="ch-provider" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>{PROVIDERS.map((x) => <SelectItem key={x.id} value={x.id}>{x.label}</SelectItem>)}</SelectContent></Select></div>
                <div className="space-y-1.5"><Label htmlFor="ch-cap">Most messages a day</Label><Input id="ch-cap" type="number" min={1} max={1000} value={cap} onChange={(e) => setCap(e.target.value)} /></div>
              </div>
              <div className="space-y-1.5"><Label htmlFor="ch-numbers">Phone numbers</Label><Textarea id="ch-numbers" rows={2} value={numbers} onChange={(e) => setNumbers(e.target.value)} placeholder="+421900123456" />
                <p className="text-xs text-muted-foreground">One per line, with a plus and the country code. Every message costs money; the daily cap stops the rest.</p></div>
              <div className="space-y-1.5"><Label htmlFor="ch-sender">Sender</Label><Input id="ch-sender" value={sender} onChange={(e) => setSender(e.target.value)} placeholder={provider === 'twilio' ? '+15005550006 or a Messaging Service SID' : provider === 'vonage' ? 'Separe or +15005550006' : 'Optional'} /></div>
              {provider === 'twilio' && <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="ch-sid">Account SID</Label><Input id="ch-sid" value={sid} onChange={(e) => setSid(e.target.value)} placeholder="AC…" className="font-mono text-xs" /></div>
                <div className="space-y-1.5"><Label htmlFor="ch-secret">Auth token</Label><Input id="ch-secret" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={has('authToken') ? 'Saved' : ''} autoComplete="off" /></div></div>}
              {provider === 'vonage' && <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="ch-key">API key</Label><Input id="ch-key" value={apiKey} onChange={(e) => setApiKey(e.target.value)} className="font-mono text-xs" /></div>
                <div className="space-y-1.5"><Label htmlFor="ch-secret">API secret</Label><Input id="ch-secret" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={has('apiSecret') ? 'Saved' : ''} autoComplete="off" /></div></div>}
              {provider === 'http' && <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="ch-url">Gateway URL</Label><Input id="ch-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={has('url') ? 'Saved' : 'https://sms.example.com/send'} className="font-mono text-xs" autoComplete="off" /></div>
                <div className="space-y-1.5"><Label htmlFor="ch-secret">Bearer token</Label><Input id="ch-secret" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={has('token') ? 'Saved' : 'Optional'} autoComplete="off" /></div></div>}
              <div className="flex items-start gap-3 rounded-lg border p-3">
                <Switch id="ch-short" checked={short} onCheckedChange={setShort} className="mt-0.5" data-testid="channel-short-links" />
                <div className="space-y-0.5"><Label htmlFor="ch-short">Short links</Label>
                  <p className="text-xs text-muted-foreground">The link in the text is a short one of this server (/n/…), which opens the Studio page. It leaves room for the title and works for 30 days.</p></div>
              </div>
            </>}
            {channel?.state === 'paused' && <Alert variant="destructive"><AlertTitle>Paused</AlertTitle><AlertDescription>{channel.pausedReason} Save, then resume it from the list.</AlertDescription></Alert>}
            {error ? <ActionError error={error} /> : null}
            <button type="submit" hidden />
          </form>
          <SheetFooter className="mt-0 flex-row justify-end gap-2 border-t bg-background">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="button" onClick={() => void save()} disabled={busy || !name.trim()}>{busy && <Loader2 className="animate-spin" />}{channel ? 'Save channel' : 'Add channel'}</Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
      <Dialog open={!!signing} onOpenChange={(o) => { if (!o) { setSigning(null); onClose() } }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Signing secret</DialogTitle><DialogDescription>The receiver checks the separe-signature header with it.</DialogDescription></DialogHeader>
          {signing && <SecretField label="Signing secret" secret={signing} autoFocus valueTestId="channel-secret" />}
          <DialogFooter><Button onClick={() => { setSigning(null); onClose() }}>Done</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

