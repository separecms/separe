// TES-993: Server admin › Allowed addresses. The list of addresses people may use this server from, the switch, the
// switch for tokens and agents, a test, and the way back in. Every change is saved at once: there is no unsaved list. A
// change that counts now (the limit is on, or is being turned on) first asks the server what it would do (a dry run:
// the caller's own address, administrators who would be refused) and is then confirmed with "Confirm it's you".
import { useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { BookOpen, CircleCheck, CircleX, Loader2, MapPinPlus, Pencil, Plus, Search, Trash2, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { api, ApiError } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { fullDate } from '@/lib/time'
import { cn } from '@/lib/utils'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { confirmDialog } from '@/components/app/confirm'
import { ActionError, EmptyState, ErrorState } from '@/components/app/common'
import { DataTable, type Column } from '@/components/app/data-table'
import { PageHeader, SectionCard } from '@/components/app/layout'
import { RecoveryCommand } from '@/components/app/RecoveryCommand'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge } from '@/components/app/ToneBadge'
import { useStepUp, useStepUpRetry, type StepUpProof } from '@/components/identity/StepUp'

interface Entry { address: string; note: string; addedAt: string | null; addedBy: { id: string; name: string } | null }
interface AddressesView {
  enabled: boolean; credentials: boolean; revision: number; updatedAt: string | null; updatedBy: { id: string; name: string } | null
  entries: Entry[]
  /** The address this request came from, the entry that covers it, what "Add my address" adds, and why the server cannot tell. */
  you: { address: string; entry: string | null; suggestion: string | null; problem: { code: string; message: string; hint: string } | null }
  recovery: string; limits: { entries: number; note: number }
}
interface ShutOut { userId: string; email: string; name: string | null; address: string; lastSeenAt: string }
interface Change { enabled?: boolean; credentials?: boolean; entries?: { address: string; note: string }[] }

const KEY = ['instance-allowed-addresses'] as const
const PATH = '/v1/instance/allowed-addresses'
const plain = (entries: Entry[]) => entries.map(({ address, note }) => ({ address, note }))

export function AllowedAddressesPanel() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: KEY, queryFn: () => api<AddressesView>(PATH) })
  const v = q.data
  const stepUp = useStepUp()
  const retry = useStepUpRetry()
  const [editing, setEditing] = useState<Entry | { address: string; note: string; isNew: true } | null>(null)
  /** What was refused, shown at the control it belongs to. */
  const [problem, setProblem] = useState<{ at: 'enabled' | 'credentials' | 'list'; error: unknown } | null>(null)
  const [checking, setChecking] = useState<string | null>(null)

  const send = async (change: Change, proof: StepUpProof = {}) => {
    try {
      const next = await api<AddressesView>(PATH, { method: 'PATCH', body: { ...change, revision: v?.revision, ...proof } })
      qc.setQueryData(KEY, next)
      setProblem(null)
      return next
    } catch (e) {
      if (e instanceof ApiError && e.code === 'allowed_addresses_changed') void q.refetch()
      throw e
    }
  }
  /** Ask the server what a change would do, then confirm it. A refusal (your own address, the proxy) shows next to it. */
  const guarded = async (id: string, change: Change, ask: { title: string; confirmLabel: string; destructive?: boolean; description: ReactNode; done: string }) => {
    setProblem(null); setChecking(id)
    try {
      const dry = await api<{ shutOut: ShutOut[] }>(PATH, { method: 'PATCH', body: { ...change, revision: v?.revision, dryRun: true } })
      stepUp.ask({ action: 'allowed-addresses', title: ask.title, confirmLabel: ask.confirmLabel, destructive: ask.destructive,
        description: <><div>{ask.description}</div><ShutOutWarning people={dry.shutOut} /></>,
        run: async (proof) => { await send(change, proof); toast.success(ask.done) } })
    } catch (e) {
      setProblem({ at: id === 'enabled' || id === 'credentials' ? id : 'list', error: e })
      if (e instanceof ApiError && e.code === 'allowed_addresses_changed') void q.refetch()
    } finally { setChecking(null) }
  }
  const save = useMutation({ mutationFn: ({ change }: { change: Change; done: string }) => send(change), onSuccess: (_r, { done }) => toast.success(done), onError: toastError })

  const toggle = (on: boolean) => guarded('enabled', { enabled: on }, on
    ? { title: 'Limit access to the listed addresses?', confirmLabel: 'Turn on', done: 'Only the listed addresses can use this server now',
      description: `It starts at once and for everybody, administrators included. People connected from another address see a page that says so; they stay signed in.${v?.credentials ? ' Tokens and agents are limited too.' : ''}` }
    : { title: 'Let people in from every address?', confirmLabel: 'Turn off', destructive: true, done: 'People can use this server from every address now', description: `${v?.credentials ? 'Tokens and agents work from every address again too. ' : ''}The list is kept for when you turn the limit on again.` })
  const toggleCredentials = (on: boolean) => {
    if (!v?.enabled) { save.mutate({ change: { credentials: on }, done: on ? 'Tokens and agents are limited too once the limit is on' : 'Tokens and agents are not limited' }); return }
    void guarded('credentials', { credentials: on }, on
      ? { title: 'Limit tokens and agents too?', confirmLabel: 'Limit them', done: 'Tokens and agents are limited to the listed addresses now', description: 'Websites, integrations and AI tools that connect with a token from another address stop working at once.' }
      : { title: 'Let tokens and agents in from every address?', confirmLabel: 'Let them in', destructive: true, done: 'Tokens and agents work from every address now', description: 'A token that has its own list of addresses keeps it.' })
  }
  const remove = async (e: Entry) => {
    const change = { entries: plain(v!.entries.filter((x) => x.address !== e.address)) }
    if (v!.enabled) {
      return guarded(e.address, change, { title: `Remove ${e.address}?`, confirmLabel: 'Remove', destructive: true, done: `${e.address} removed`, description: 'People connected from it are refused at once, unless another entry covers their address.' })
    }
    if (await confirmDialog({ title: `Remove ${e.address}?`, description: 'The limit is off, so nobody is refused now.', confirmLabel: 'Remove', destructive: true })) save.mutate({ change, done: `${e.address} removed` })
  }
  const addMine = v?.you.suggestion && !v.you.entry && !v.you.problem ? () => setEditing({ address: v.you.suggestion!, note: '', isNew: true }) : undefined
  // Why the switch cannot be turned on yet, next to it.
  const blocked = !v || v.enabled || v.you.problem ? null : !v.you.entry ? 'Add it first, so you do not lock yourself out.' : null
  const full = !!v && v.entries.length >= v.limits.entries

  const refusal = (at: 'enabled' | 'credentials' | 'list', className = 'mt-3') => problem?.at === at && <ActionError error={problem.error} title="Nothing was changed" className={className} data-testid="allowed-addresses-error" />

  const columns: Column<Entry>[] = [
    { id: 'address', header: 'Address', className: 'whitespace-normal', cell: (e) => (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-mono text-xs font-medium break-all">{e.address}</span>
        {v?.you.entry === e.address && <ToneBadge tone="info" data-testid="your-address">Your address</ToneBadge>}
      </div>
    ) },
    { id: 'note', header: 'Note', className: 'max-w-80 whitespace-normal', cell: (e) => (e.note ? <span className="[overflow-wrap:anywhere]">{e.note}</span> : <span className="text-muted-foreground">No note</span>) },
    { id: 'added', header: 'Added', showFrom: 'lg', className: 'text-muted-foreground', cell: (e) => (e.addedAt
      ? <div title={fullDate(e.addedAt)}><TimeAgo date={e.addedAt} className="block" />{e.addedBy && <div className="max-w-40 truncate text-xs">{e.addedBy.name}</div>}</div> : '–') },
    { id: 'actions', header: <span className="sr-only">Actions</span>, width: '5.5rem', cell: (e) => (
      <div className="flex justify-end">
        <Button variant="ghost" size="icon-sm" aria-label={`Edit ${e.address}`} title="Edit" onClick={() => setEditing(e)}><Pencil /></Button>
        <Button variant="ghost" size="icon-sm" aria-label={`Remove ${e.address}`} title="Remove" disabled={checking === e.address} onClick={() => void remove(e)}>{checking === e.address ? <Loader2 className="animate-spin" /> : <Trash2 />}</Button>
      </div>
    ) },
  ]

  return (
    <>
      <PageHeader title="Allowed addresses" badge={v && <ToneBadge tone={v.enabled ? 'ok' : 'none'} data-testid="allowed-addresses-status">{v.enabled ? 'On' : 'Off'}</ToneBadge>}
        description="Let people sign in and work on this server only from the IP addresses you list, such as your office or VPN. Your websites and their visitors are not affected."
        actions={<Button variant="outline" size="sm" asChild><Link to="/help/self-hosting/security#allowed-addresses"><BookOpen />Guide</Link></Button>} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !v ? <div className="space-y-6" aria-busy="true" aria-label="Loading the allowed addresses"><Skeleton className="h-28 rounded-xl" /><Skeleton className="h-56 rounded-xl" /><Skeleton className="h-28 rounded-xl" /></div>
        : (
          <div className="space-y-6">
            {v.you.problem && (
              <Alert variant="warn" data-testid="client-address-problem">
                <TriangleAlert />
                <AlertTitle>{v.enabled ? 'The limit does not work as it should' : 'The limit cannot be turned on yet'}</AlertTitle>
                <AlertDescription><p>{v.you.problem.message}.</p><p>{v.you.problem.hint}, and open this page again. <Link to="/help/self-hosting/security#allowed-addresses" className="underline underline-offset-2">How to set up a proxy</Link></p></AlertDescription>
              </Alert>
            )}

            <SectionCard title="Limit people to these addresses" description="For everybody, administrators included. Changes on this page are saved at once."
              actions={(
                <span className="flex items-center gap-2">
                  {checking === 'enabled' && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Checking" />}
                  <Switch checked={v.enabled} disabled={!!checking || (!v.enabled && (!!blocked || !!v.you.problem))} onCheckedChange={(on) => void toggle(on)} aria-label="Limit people to these addresses" aria-describedby="allowed-addresses-you" data-testid="allowed-addresses-switch" />
                </span>
              )}>
              <div id="allowed-addresses-you" className="flex flex-wrap items-center gap-x-2 gap-y-2 text-sm" data-testid="allowed-addresses-you">
                <span>{v.you.problem ? 'Separe cannot see your address yet.' : <>You are connected from <span className="font-mono text-xs font-medium break-all">{v.you.address}</span>, which is {v.you.entry ? 'on the list' : 'not on the list'}.</>}</span>
                {blocked && <span className="text-muted-foreground">{blocked}</span>}
              </div>
              {refusal('enabled')}
            </SectionCard>

            <SectionCard title="Addresses" description="One address, or a range such as 203.0.113.0/24. An office usually has one address that everybody there shares."
              bodyClassName="p-0 sm:p-0" data-testid="allowed-addresses-list"
              actions={v.entries.length > 0 && <>{addMine && <Button variant="outline" size="sm" onClick={addMine} disabled={full}><MapPinPlus />Add my address</Button>}
                <Button size="sm" onClick={() => setEditing({ address: '', note: '', isNew: true })} disabled={full} title={full ? `The list holds at most ${v.limits.entries} entries` : undefined}><Plus />Add address</Button></>}>
              {refusal('list', 'mx-4 my-4 sm:mx-5')}
              {v.entries.length > 0 ? (
                <DataTable label="Allowed addresses" flush hidePager className="sm:[&_:is(td,th):first-child]:pl-5 sm:[&_:is(td,th):last-child]:pr-3.5" rows={v.entries} rowKey={(e) => e.address} columns={columns} rowProps={(e) => ({ 'data-testid': 'allowed-address-row', 'data-address': e.address })} />
              ) : (
                <EmptyState icon={MapPinPlus} title="No addresses yet"
                  action={<div className="flex flex-wrap justify-center gap-2">{addMine && <Button size="sm" onClick={addMine}><MapPinPlus />Add my address</Button>}<Button size="sm" variant={addMine ? 'outline' : 'default'} onClick={() => setEditing({ address: '', note: '', isNew: true })}><Plus />Add address</Button></div>}>
                  Start with the address you are connected from now, then add your other offices or your VPN.
                </EmptyState>
              )}
              {v.entries.length > 0 && <TestAddress key={v.revision} />}
            </SectionCard>

            <SectionCard title="Limit tokens and agents too" description="API tokens, organization and instance tokens, connected agents and AI tools (MCP)."
              actions={(
                <span className="flex items-center gap-2">
                  {checking === 'credentials' && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Checking" />}
                  <Switch checked={v.credentials} disabled={!!checking || save.isPending} onCheckedChange={toggleCredentials} aria-label="Limit tokens and agents too" aria-describedby="allowed-addresses-credentials" data-testid="allowed-addresses-credentials" />
                </span>
              )}>
              <p id="allowed-addresses-credentials" className="text-sm text-muted-foreground">
                Leave this off if a website on a hosting platform or an AI tool in the cloud connects with a token. Their addresses change, so they would stop working.{v.credentials && !v.enabled && ' It counts once the limit above is on.'}
              </p>
              {refusal('credentials')}
            </SectionCard>

            <SectionCard title="If nobody can get in" description="For example when your office gets a new address. Run this on the server: it turns the limit off within a few seconds and keeps the list.">
              <RecoveryCommand command={v.recovery} testId="allowed-addresses-recovery" />
            </SectionCard>
          </div>
        )}
      {editing && v && <EntryDialog entry={editing} view={v} onClose={() => setEditing(null)}
        save={async (entries, done) => {
          const r = await retry.run({ action: 'allowed-addresses', title: 'Change the allowed addresses?', confirmLabel: 'Save', description: 'The limit is on, so the change counts at once.' }, (proof) => send({ entries }, proof))
          if (r) toast.success(done)
          return !!r
        }} />}
      {stepUp.dialog}{retry.dialog}
    </>
  )
}

/** The administrators a change would shut out: a warning, the change can still be made. */
function ShutOutWarning({ people }: { people: ShutOut[] }) {
  if (!people.length) return null
  return (
    <Alert variant="warn" data-testid="shut-out-warning">
      <TriangleAlert />
      <AlertTitle>{people.length === 1 ? 'An administrator would be refused' : 'Administrators would be refused'}</AlertTitle>
      <AlertDescription>
        <p>They worked from these addresses in the last seven days:</p>
        <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto">{people.map((p) => <li key={`${p.userId} ${p.address}`} className="break-words">{p.name || p.email}, <span className="font-mono text-xs break-all">{p.address}</span></li>)}</ul>
      </AlertDescription>
    </Alert>
  )
}

function EntryDialog({ entry, view, onClose, save }: { entry: Entry | { address: string; note: string; isNew: true }; view: AddressesView; onClose: () => void; save: (entries: { address: string; note: string }[], done: string) => Promise<boolean> }) {
  const isNew = 'isNew' in entry
  const mine = isNew && !!entry.address
  const [address, setAddress] = useState(entry.address)
  const [note, setNote] = useState(entry.note)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const field = error instanceof ApiError ? (error.details as { problems?: { field: 'address' | 'note'; message: string; hint: string }[] } | undefined)?.problems?.[0] : undefined
  const submit = async (e: FormEvent) => {
    e.preventDefault(); e.stopPropagation()
    setBusy(true); setError(null)
    const now = { address, note }
    const entries = isNew ? [...plain(view.entries), now] : plain(view.entries).map((x) => (x.address === entry.address ? now : x))
    try { if (await save(entries, isNew ? 'Address added' : 'Address saved')) onClose() } catch (err) { setError(err) } finally { setBusy(false) }
  }
  const at = field?.field
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent className="sm:max-w-md" data-testid="allowed-address-dialog">
        <form className="space-y-5" onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>{isNew ? (mine ? 'Add my address' : 'Add an address') : 'Edit address'}</DialogTitle>
            <DialogDescription>{mine ? (entry.address.includes(':') ? 'The network you are connected from now. Devices change their IPv6 address inside it, so the whole network (/64) is added.' : 'The address you are connected from now.')
              : 'The address your office or VPN has on the internet. Whoever runs that network can tell you.'}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="allowed-address">Address or range</Label>
            <Input id="allowed-address" value={address} onChange={(e) => { setAddress(e.target.value); setError(null) }} autoFocus={!mine} required placeholder="203.0.113.0/24" autoComplete="off" autoCapitalize="none" spellCheck={false} className="font-mono" disabled={busy}
              aria-invalid={at === 'address' || undefined} aria-describedby="allowed-address-help" />
            <p id="allowed-address-help" className={cn('text-xs', at === 'address' ? 'text-destructive' : 'text-muted-foreground')} role={at === 'address' ? 'alert' : undefined}>
              {at === 'address' ? `${field!.message}. ${field!.hint}.` : 'IPv4 or IPv6: one address, or a range with a slash, such as 203.0.113.0/24.'}</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="allowed-address-note">Note <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input id="allowed-address-note" value={note} onChange={(e) => { setNote(e.target.value); setError(null) }} autoFocus={mine} maxLength={view.limits.note} placeholder="Main office" disabled={busy} aria-invalid={at === 'note' || undefined} aria-describedby={at === 'note' ? 'allowed-address-note-help' : undefined} />
            {at === 'note' && <p id="allowed-address-note-help" className="text-xs text-destructive" role="alert">{field!.message}. {field!.hint}.</p>}
          </div>
          {error !== null && !field && <ActionError error={error} />}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={busy} data-testid="allowed-address-save">{busy && <Loader2 className="animate-spin" />}{isNew ? 'Add' : 'Save'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Would this address get in? Against the saved list. */
function TestAddress() {
  const [address, setAddress] = useState('')
  const test = useMutation({ mutationFn: () => api<{ address: string; allowed: boolean; entry: { address: string; note: string } | null }>(`${PATH}/test`, { body: { address } }) })
  const r = test.data
  return (
    <form className="space-y-2 border-t px-4 py-4 sm:px-5" onSubmit={(e) => { e.preventDefault(); test.mutate() }} noValidate>
      <Label htmlFor="test-address">Check an address</Label>
      <div className="flex max-w-md gap-2">
        <Input id="test-address" value={address} onChange={(e) => { setAddress(e.target.value); test.reset() }} placeholder="198.51.100.7" autoComplete="off" autoCapitalize="none" spellCheck={false} className="font-mono" aria-invalid={!!test.error || undefined} aria-describedby="test-address-result" />
        <Button type="submit" variant="outline" disabled={!address.trim() || test.isPending}>{test.isPending ? <Loader2 className="animate-spin" /> : <Search />}Check</Button>
      </div>
      <p id="test-address-result" role="status" className="flex min-h-5 items-start gap-1.5 text-sm text-muted-foreground" data-testid="test-address-result" data-allowed={r ? String(r.allowed) : undefined}>
        {test.error ? <span className="text-destructive">{test.error.message}. {(test.error as ApiError).hint}.</span>
          : !r ? 'See whether somebody would get in from it.'
          : r.allowed ? <><CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden /><span className="min-w-0 [overflow-wrap:anywhere]"><span className="text-foreground">{r.address} is allowed</span> by {r.entry!.address}{r.entry!.note && ` (${r.entry!.note})`}.</span></>
          : <><CircleX className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden /><span className="min-w-0 [overflow-wrap:anywhere]"><span className="text-foreground">{r.address} is not on the list.</span> Nobody gets in from it while the limit is on.</span></>}
      </p>
    </form>
  )
}
