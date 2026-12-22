// TES-833: Settings › Notifications › Chat app (the notifications module, with the ai module; project admins). A project's chat app connections (Google
// Chat): the events URL to paste into the app's configuration, the Cloud project number and the service account key
// (stored encrypted, never shown again), the dataset, shared spaces, on or off, a test, and the setup steps while the
// connection is not complete. People link their own chat account in Account › Chat accounts.
// Agents read them (call_api GET /v1/projects/<pid>/chat-connections); changes are Studio only (TES-856).
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BellRing, CircleCheck, Loader2, MessagesSquare, Plus, Send, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { CHAT_STATE, chatConnectionsApi, type ChatConnection, type ChatConnectionInput, type ChatTestResult } from '@/lib/chat'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ActionError, CopyButton, EmptyState, ErrorState } from '@/components/app/common'
import { SectionCard } from '@/components/app/layout'
import { ToneBadge } from '@/components/app/ToneBadge'
import { TimeAgo } from '@/components/app/TimeAgo'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { ApiError } from '@/lib/api'
import { PauseButton, PauseNotice, usePause } from '@/components/notifications/pause'
import { ReadOnlyNotice, SettingsHeader } from './shared'

const DEFAULT_DATASET = '__default'

export function ChatAppSettings() {
  const p = useProject()
  const qc = useQueryClient()
  const capi = chatConnectionsApi(p.pid)
  const admin = p.can('admin')
  const q = useQuery({ queryKey: capi.key(), queryFn: capi.list, enabled: admin })
  const pause = usePause(`/v1/projects/${encodeURIComponent(p.pid)}`, 'chat')
  const [adding, setAdding] = useState(false)
  const refresh = () => qc.invalidateQueries({ queryKey: capi.key() })
  return (
    <div className="space-y-6" data-testid="chat-app">
      <SettingsHeader title="Chat app" description="Connect a chat app, so people ask the AI assistant and decide what waits for them from their team chat. Each person links their own chat account once (Account › Chat accounts); the app then answers them with their own access. People who have not linked get instructions and nothing else."
        actions={admin && q.data && q.data.length > 0 && <><PauseButton control={pause} /><Button onClick={() => setAdding(true)} data-testid="chat-add"><Plus />Add a connection</Button></>} />
      <PauseNotice control={pause} level="project" />
      <ReadOnlyNotice hidden="Chat connections and their keys are shown to admins only." />
      {!admin ? null : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? <Skeleton className="h-64 rounded-xl" aria-busy="true" aria-label="Loading the chat connections" /> : q.data!.length === 0 ? (
        <EmptyState icon={MessagesSquare} title="No chat connected" variant="card" action={<Button onClick={() => setAdding(true)} data-testid="chat-add"><Plus />Connect Google Chat</Button>}>
          Connect a Google Chat app to this project. You get the address the app sends its messages to first; the Cloud project number and the key come after.
        </EmptyState>
      ) : (
        <div className="space-y-4">{q.data!.map((c) => <ConnectionCard key={`${c.id}:${c.updatedAt}`} conn={c} onChanged={refresh} />)}</div>
      )}
      <AddDialog open={adding} onOpenChange={setAdding} onSaved={refresh} />
    </div>
  )
}

function AddDialog({ open, onOpenChange, onSaved }: { open: boolean; onOpenChange: (v: boolean) => void; onSaved: () => void }) {
  const p = useProject()
  const [name, setName] = useState('Google Chat')
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      await chatConnectionsApi(p.pid).create({ name: name.trim() || 'Google Chat' })
      toast.success('Connection added', { description: 'Copy its events URL into the Chat app\'s configuration.' })
      onOpenChange(false)
      onSaved()
    } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Connect Google Chat</DialogTitle>
            <DialogDescription>Add the connection first: it gets the events URL the Chat app needs. You paste the Cloud project number and the key afterwards.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="chat-new-name">Name</Label>
            <Input id="chat-new-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoFocus data-testid="chat-new-name" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={busy} data-testid="chat-new-save">{busy && <Loader2 className="animate-spin" />}Add connection</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ConnectionCard({ conn, onChanged }: { conn: ChatConnection; onChanged: () => void }) {
  const p = useProject()
  const capi = chatConnectionsApi(p.pid)
  const [name, setName] = useState(conn.name)
  const [projectNumber, setProjectNumber] = useState(conn.projectNumber ?? '')
  const [key, setKey] = useState('')
  const [dataset, setDataset] = useState(conn.dataset ?? DEFAULT_DATASET)
  const [sharedSpaces, setSharedSpaces] = useState(conn.sharedSpaces)
  const [enabled, setEnabled] = useState(conn.enabled)
  const [busy, setBusy] = useState(false)
  const [space, setSpace] = useState('')
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<ChatTestResult | null>(null)
  // TES-833: the notification channels that still send through it (deleting is refused while there are any).
  const [inUse, setInUse] = useState<{ id: string; name: string }[] | null>(null)
  const state = CHAT_STATE[conn.state]
  const patch: ChatConnectionInput = {
    ...(name.trim() && name.trim() !== conn.name ? { name: name.trim() } : {}),
    ...(projectNumber.trim() !== (conn.projectNumber ?? '') ? { projectNumber: projectNumber.trim() || null } : {}),
    ...(key.trim() ? { serviceAccountKey: key.trim() } : {}),
    ...((dataset === DEFAULT_DATASET ? null : dataset) !== conn.dataset ? { dataset: dataset === DEFAULT_DATASET ? null : dataset } : {}),
    ...(sharedSpaces !== conn.sharedSpaces ? { sharedSpaces } : {}),
    ...(enabled !== conn.enabled ? { enabled } : {}),
  }
  const dirty = Object.keys(patch).length > 0
  const save = async (e?: FormEvent) => {
    e?.preventDefault()
    setBusy(true)
    try {
      await capi.update(conn.id, patch)
      toast.success('Connection saved', { description: conn.name })
      setKey('')
      onChanged()
    } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  const test = async () => {
    setTesting(true)
    setResult(null)
    try {
      const r = await capi.test(conn.id, space.trim() || undefined)
      setResult(r)
      if (r.ok) toast.success(space.trim() ? 'Test message sent' : 'The credentials work')
      onChanged()
    } catch (err) { toastError(err) } finally { setTesting(false) }
  }
  const remove = async () => {
    if (conn.channels.length) { setInUse(conn.channels); return }
    if (!(await confirmDialog({ title: `Remove “${conn.name}”?`, description: 'The app stops answering in this project. People keep their linked chat accounts, and Google Chat keeps the app until you remove it there.', confirmLabel: 'Remove connection', destructive: true }))) return
    try { await capi.remove(conn.id); toast.success('Connection removed'); onChanged() } catch (err) {
      // A channel made meanwhile (another tab, an agent): the server names it.
      if (err instanceof ApiError && err.code === 'chat_connection_in_use' && Array.isArray(err.details?.channels)) { setInUse(err.details.channels); onChanged() } else toastError(err)
    }
  }
  const missing = new Set(conn.missing)
  return (
    <SectionCard id={`chat-${conn.id}`}
      title={<span className="flex flex-wrap items-center gap-2">{conn.name}{conn.name !== conn.platformTitle && <span className="font-normal text-muted-foreground">{conn.platformTitle}</span>}<ToneBadge tone={state.tone} data-testid="chat-state">{state.label}</ToneBadge></span>}
      description={state.text}
      actions={<>
        <Button variant="ghost" size="sm" onClick={remove} aria-label={`Remove ${conn.name}`}><Trash2 />Remove</Button>
        <InUseDialog name={conn.name} channels={inUse} onClose={() => setInUse(null)} />
      </>}
      footer={<div className="flex justify-end"><Button size="sm" onClick={() => save()} disabled={!dirty || busy} data-testid="chat-save">{busy && <Loader2 className="animate-spin" />}Save</Button></div>}>
      <form onSubmit={save} className="space-y-6">
        {conn.state === 'setup' && <SetupSteps conn={conn} />}
        {conn.lastError && conn.state === 'failing' && (
          <ActionError error={conn.lastError} title="The last attempt failed" data-testid="chat-last-error" />
        )}
        <div className="space-y-1.5">
          <Label htmlFor={`chat-url-${conn.id}`}>Events URL</Label>
          <div className="flex gap-2">
            <Input id={`chat-url-${conn.id}`} value={conn.eventsUrl} readOnly className="font-mono text-xs" data-testid="chat-events-url" />
            <CopyButton text={conn.eventsUrl} label="Copy" />
          </div>
          <p className="text-sm text-muted-foreground">Paste it as the HTTP endpoint URL in the Google Chat API's configuration (Google Cloud console). Google signs every request; the server checks it.</p>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={`chat-name-${conn.id}`}>Name</Label>
            <Input id={`chat-name-${conn.id}`} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`chat-pn-${conn.id}`}>Cloud project number{missing.has('projectNumber') && <span className="ml-1 text-amber-700 dark:text-amber-400">(needed)</span>}</Label>
            <Input id={`chat-pn-${conn.id}`} value={projectNumber} onChange={(e) => setProjectNumber(e.target.value.replace(/\s/g, ''))} inputMode="numeric" placeholder="123456789012" data-testid="chat-project-number" />
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`chat-key-${conn.id}`}>Service account key{missing.has('serviceAccountKey') && <span className="ml-1 text-amber-700 dark:text-amber-400">(needed)</span>}</Label>
          {conn.serviceAccountKey.set && <p className="text-sm text-muted-foreground" data-testid="chat-key-set"><CircleCheck className="mr-1 inline size-4 text-emerald-600" aria-hidden />Stored encrypted for {conn.clientEmail}{conn.serviceAccountKey.updatedAt && <> · <TimeAgo date={conn.serviceAccountKey.updatedAt} /></>}. Paste a new key to replace it.</p>}
          <Textarea id={`chat-key-${conn.id}`} value={key} onChange={(e) => setKey(e.target.value)} rows={3} spellCheck={false} autoComplete="off" className="font-mono text-xs"
            placeholder='Paste the JSON key file: { "type": "service_account", "client_email": …, "private_key": … }' data-testid="chat-key" />
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={`chat-ds-${conn.id}`}>Dataset</Label>
            <Select value={dataset} onValueChange={setDataset}>
              <SelectTrigger id={`chat-ds-${conn.id}`} className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={DEFAULT_DATASET}>The project's default</SelectItem>
                {p.datasets.map((d) => <SelectItem key={d.name} value={d.name}>{d.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="text-sm text-muted-foreground">Where the assistant reads and proposes changes.</p>
          </div>
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-0.5"><Label htmlFor={`chat-shared-${conn.id}`}>Answer in shared spaces</Label><p className="text-sm text-muted-foreground">Off: direct messages only. Answers in a space are visible to everyone in it; decisions always stay in direct messages.</p></div>
              <Switch id={`chat-shared-${conn.id}`} checked={sharedSpaces} onCheckedChange={setSharedSpaces} data-testid="chat-shared" />
            </div>
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-0.5"><Label htmlFor={`chat-on-${conn.id}`}>On</Label><p className="text-sm text-muted-foreground">Off stops the app without removing it.</p></div>
              <Switch id={`chat-on-${conn.id}`} checked={enabled} onCheckedChange={setEnabled} data-testid="chat-enabled" />
            </div>
          </div>
        </div>
        <div className="space-y-2 rounded-lg border p-4" data-testid="chat-test">
          <div className="space-y-0.5">
            <h3 className="text-sm font-medium">Test the connection</h3>
            <p className="text-sm text-muted-foreground">Checks the key with Google. With a space (spaces/…, the app added to it), it also posts a test message there.</p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input value={space} onChange={(e) => setSpace(e.target.value)} placeholder="spaces/AAAA… (optional)" aria-label="Space for a test message" className="font-mono text-xs sm:max-w-xs" />
            <Button type="button" variant="outline" onClick={test} disabled={testing || conn.missing.length > 0 || dirty} data-testid="chat-test-button">{testing ? <Loader2 className="animate-spin" /> : <Send />}Test</Button>
          </div>
          {conn.missing.length > 0 && <p className="text-sm text-muted-foreground">Add the project number and the key first.</p>}
          {dirty && conn.missing.length === 0 && <p className="text-sm text-muted-foreground">Save your changes first.</p>}
          {result && (result.ok
            ? <p className="text-sm text-emerald-700 dark:text-emerald-400" role="status"><CircleCheck className="mr-1 inline size-4" aria-hidden />{result.checked.includes('message') ? 'The key works and the test message was sent.' : 'The key works.'}</p>
            : <ActionError error={result.error ?? 'The test failed'} title="The test failed" framed={false} data-testid="chat-test-error" />)}
        </div>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
          <Fact label="People who wrote to it">{conn.people}</Fact>
          <Fact label="Last message from the chat">{conn.lastEventAt ? <TimeAgo date={conn.lastEventAt} /> : 'Never'}</Fact>
          <Fact label="Last sent">{conn.lastSentAt ? <TimeAgo date={conn.lastSentAt} /> : 'Never'}</Fact>
        </dl>
      </form>
    </SectionCard>
  )
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="space-y-0.5"><dt className="text-muted-foreground">{label}</dt><dd className="tabular-nums">{children}</dd></div>
}

/** The steps in the Google Cloud console, while the connection is in its setup state. */
function SetupSteps({ conn }: { conn: ChatConnection }) {
  return (
    <ol className="list-decimal space-y-1.5 rounded-lg border bg-muted/30 py-4 pr-4 pl-9 text-sm" data-testid="chat-setup-steps">
      <li>In the Google Cloud console, pick or create a project and enable the <span className="font-medium">Google Chat API</span>.</li>
      <li>Under <span className="font-medium">IAM › Service accounts</span>, create a service account, then <span className="font-medium">Keys › Add key › JSON</span>. Paste the file below.</li>
      <li>In the Chat API's <span className="font-medium">Configuration</span>: name the app, choose <span className="font-medium">HTTP endpoint URL</span> and paste the events URL, and set the authentication audience to <span className="font-medium">Project number</span>.</li>
      <li>Copy the <span className="font-medium">project number</span> from the project's dashboard into the field below, save, and test.</li>
      <li>Tell people to open <span className="font-medium">Account › Chat accounts</span> in Separe and send their code to the app.</li>
      {conn.missing.length > 0 && <li className="list-none text-muted-foreground">Still needed: {conn.missing.map((m) => (m === 'projectNumber' ? 'the project number' : 'the service account key')).join(' and ')}.</li>}
    </ol>
  )
}

/** TES-833: a connection that notification channels still send through is not removed: the channels, each a link. */
function InUseDialog({ name, channels, onClose }: { name: string; channels: { id: string; name: string }[] | null; onClose: () => void }) {
  const p = useProject()
  const n = channels?.length ?? 0
  return (
    <Dialog open={!!channels} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent data-testid="chat-connection-in-use">
        <DialogHeader>
          <DialogTitle>“{name}” is still in use</DialogTitle>
          <DialogDescription>
            {n === 1 ? 'A notification channel sends' : `${n} notification channels send`} through this connection. Delete {n === 1 ? 'it' : 'them'}, or pick another chat connection in {n === 1 ? 'it' : 'them'}, then remove the connection.
          </DialogDescription>
        </DialogHeader>
        <ul className="divide-y rounded-md border text-sm" data-testid="chat-connection-channels">
          {channels?.map((c) => (
            <li key={c.id}>
              <Link className="flex items-center gap-2 px-3 py-2 underline-offset-4 hover:bg-muted/50 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                to={`${p.to('settings', 'notifications', 'channels')}?channel=${encodeURIComponent(c.id)}`} onClick={onClose}>
                <BellRing className="size-4 shrink-0 text-muted-foreground" aria-hidden />{c.name}
              </Link>
            </li>
          ))}
        </ul>
        <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
