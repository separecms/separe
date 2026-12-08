// WS-N: the suppression list: addresses the project never sends to (hard bounces, spam complaints, manual entries).
import { useDeferredValue, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, Plus, Search, ShieldBan, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ago, fullDate } from '@/lib/time'
import { emailApi, emailKeys, type EmailSuppression } from '@/lib/email'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { EmptyState } from '@/components/app/common'
import { LogList } from '@/components/app/LogList'
import { pageRows, useTableState, type Column } from '@/components/app/data-table'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { SearchField } from '@/components/app/SearchField'

const REASON: Record<string, string> = { bounce: 'Hard bounce', complaint: 'Spam complaint', manual: 'Added by hand' }
/** The list route answers at most this many addresses (newest first); a search finds the others. */
const PAGE = 200

export function Suppressions() {
  const p = useProject()
  const qc = useQueryClient()
  // TES-604: everyone but project admins sees the addresses masked (j***@example.com), searches by domain and cannot add
  // or remove addresses by hand (the list would confirm a guessed address).
  const admin = p.can('admin')
  const canManage = admin && p.can('email:manage')
  const [search, setSearch] = useState('')
  const term = useDeferredValue(search.trim().toLowerCase())
  const sent = !admin && term.includes('@') ? term.slice(term.lastIndexOf('@') + 1) : term
  const q = useQuery({ queryKey: [...emailKeys.suppressions(p.pid), sent], queryFn: () => emailApi(p.pid).suppressions(sent || undefined) })
  const [address, setAddress] = useState('')
  const [detail, setDetail] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const fail = (e: unknown) => { toastError(e) }
  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy('add')
    try {
      const r = await emailApi(p.pid).suppress(address.trim(), detail.trim() || undefined)
      toast.success(r.created ? `${r.address} is suppressed` : `${r.address} was already suppressed`)
      setAddress(''); setDetail('')
      qc.invalidateQueries({ queryKey: emailKeys.suppressions(p.pid) })
    } catch (err) { fail(err) } finally { setBusy(null) }
  }
  const remove = async (a: string, reason: string) => {
    const ok = await confirmDialog({ title: `Send to ${a} again?`, description: reason === 'manual' ? 'The address is removed from the suppression list.' : `The provider reported a ${REASON[reason]?.toLowerCase()} for this address. Remove it only when you know the address works again; repeated bounces and complaints hurt your sender reputation.`, confirmLabel: 'Remove', destructive: reason !== 'manual' })
    if (!ok) return
    setBusy(a)
    try { await emailApi(p.pid).unsuppress(a); toast.success(`${a} removed`); qc.invalidateQueries({ queryKey: emailKeys.suppressions(p.pid) }) } catch (err) { fail(err) } finally { setBusy(null) }
  }
  const t = useTableState({ local: true, defaultPageSize: 50, resetOn: term })
  const page = pageRows(q.data, t)
  const columns: Column<EmailSuppression>[] = [
    { id: 'address', header: 'Address', className: 'max-w-0', cell: (s) => <>
      <div className="flex min-w-0 flex-wrap items-center gap-2"><span className="truncate text-sm font-medium">{s.address}</span><Badge variant="outline" className="h-5 text-[10px] font-normal @xl:hidden">{REASON[s.reason] ?? s.reason}</Badge></div>
      <div className="truncate text-xs text-muted-foreground empty:hidden"><span className="@md:hidden" title={fullDate(s.createdAt)}>{ago(s.createdAt)}{s.detail ? ' · ' : ''}</span>{s.detail}</div>
    </> },
    { id: 'reason', header: 'Reason', width: '9rem', showFrom: 'xl', cell: (s) => <Badge variant="outline" className="h-5 text-[10px] font-normal">{REASON[s.reason] ?? s.reason}</Badge> },
    { id: 'added', header: 'Added', width: '7rem', showFrom: 'md', className: 'text-xs text-muted-foreground', cell: (s) => <TimeAgo date={s.createdAt} /> },
    ...(canManage ? [{ id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', align: 'right', cell: (s) => (
      <Button variant="ghost" size="sm" onClick={() => remove(s.address, s.reason)} disabled={busy === s.address} aria-label={`Remove ${s.address}`}>{busy === s.address ? <Loader2 className="animate-spin" /> : <Trash2 />}<span className="hidden @xl:inline">Remove</span></Button>
    ) } satisfies Column<EmailSuppression>] : []),
  ]
  return (
    <div className="space-y-4" data-testid="email-suppressions">
      <p className="max-w-3xl text-sm text-muted-foreground">Emails to these addresses are not sent; the log records them as suppressed. Hard bounces and spam complaints are added automatically when the provider reports them (Settings › Email › Delivery). Account emails such as password resets always go out.{!admin && ' Addresses are masked: only project admins see them in full and add or remove them.'}</p>
      {canManage && (
        <form onSubmit={add} className="flex flex-wrap items-end gap-2 rounded-xl border bg-card p-3">
          <label className="min-w-0 flex-1 basis-56 space-y-1.5 text-sm"><span className="text-muted-foreground">Email address</span><Input type="email" required value={address} onChange={(e) => setAddress(e.target.value)} placeholder="someone@example.com" /></label>
          <label className="min-w-0 flex-1 basis-56 space-y-1.5 text-sm"><span className="text-muted-foreground">Note (optional)</span><Input value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="Asked not to get emails" maxLength={300} /></label>
          <Button type="submit" disabled={!address.trim() || busy === 'add'}>{busy === 'add' ? <Loader2 className="animate-spin" /> : <Plus />}Suppress</Button>
        </form>
      )}
      {/* TES-468: the shared log list (the route answers the newest PAGE addresses; the table pages them here). */}
      <LogList label="Suppressed addresses" columns={columns} rows={page.rows} total={page.total} rowKey={(s) => `${s.address}|${s.createdAt}|${s.messageId ?? ''}`} state={t} itemLabel="addresses" maxHeight={null}
        loading={q.isLoading} fetching={q.isFetching && !q.isLoading} error={q.error} onRetry={() => q.refetch()} rowProps={(s) => ({ 'data-address': s.address })}
        footer={(q.data?.length ?? 0) >= PAGE && <span data-testid="email-suppressions-more">The newest {PAGE} addresses are shown. Search to find an older one.</span>}
        toolbar={
          <SearchField className="w-full max-w-sm" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={admin ? 'Search addresses' : 'Search by domain'} aria-label="Search suppressed addresses" data-testid="email-suppressions-search" />
        }
        empty={term
          ? <EmptyState icon={Search} title="No address matches">No suppressed address contains “{term}”.</EmptyState>
          : <EmptyState icon={ShieldBan} title="No suppressed addresses">Bounced and complaining addresses appear here once a provider reports them.</EmptyState>} />
    </div>
  )
}
