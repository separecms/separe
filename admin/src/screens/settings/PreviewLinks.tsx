// TES-561: Settings › Preview links. "Links": every preview link of the project the person may manage, with search, a
// status filter, sorting, revoke and bulk revoke. "Settings" (project admins): who can share (TES-888: nobody, editors
// or project admins only), the default and the longest expiry, whether releases can be shared, and how long ended links
// are kept. Agents: list_preview_links, revoke_preview_links and update_settings { section: "previewLinks" }.
import { useEffect, useState, type FormEvent } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Ban, ChevronLeft, ChevronRight, Link2, Loader2, Search } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { useDebounced } from '@/lib/hooks'
import { docPath } from '@/lib/links'
import { PREVIEW_SHARE, PREVIEW_STATUS, PREVIEW_STATUSES, previewLinksApi, type PreviewLink, type PreviewLinkSettingsView, type PreviewLinkSort, type PreviewLinkStatus, type PreviewShare } from '@/lib/preview-links'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ActionError, EmptyState, ErrorState } from '@/components/app/common'
import { PreviewLinkList, revokeLinks } from '@/components/preview-links/PreviewLinks'
import { KeptFor, SettingRow, SettingsHeader } from './shared'
import { SearchField } from '@/components/app/SearchField'

const SORTS: { id: string; label: string; sort: PreviewLinkSort; order: 'asc' | 'desc' }[] = [
  { id: 'newest', label: 'Newest first', sort: 'createdAt', order: 'desc' },
  { id: 'expiry', label: 'Expires first', sort: 'expiresAt', order: 'asc' },
  { id: 'opened', label: 'Last opened', sort: 'lastOpenedAt', order: 'desc' },
  { id: 'opens', label: 'Most opened', sort: 'openCount', order: 'desc' },
  { id: 'label', label: 'Label, A to Z', sort: 'label', order: 'asc' },
  { id: 'target', label: 'What it shows, A to Z', sort: 'target', order: 'asc' },
  { id: 'status', label: 'Status', sort: 'status', order: 'asc' },
]
const PAGE_SIZE = 25

export function PreviewLinksSettings({ tab }: { tab: 'links' | 'settings' }) {
  return (
    <div className="space-y-6">
      <SettingsHeader title="Preview links" plain description="Links that show a draft, a release or files to someone without an account, on a page of this server. Make one with Share on a document, a release or a file." />
      {tab === 'settings' ? <SettingsForm /> : <AllLinks />}
    </div>
  )
}

function AllLinks() {
  const p = useProject()
  const qc = useQueryClient()
  const papi = previewLinksApi(p.pid)
  const [text, setText] = useState('')
  const q = useDebounced(text.trim(), 250)
  const [status, setStatus] = useState<'all' | 'open' | PreviewLinkStatus>('open')
  const [sortId, setSortId] = useState('newest')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const sort = SORTS.find((s) => s.id === sortId)!
  useEffect(() => { setPage(1); setSelected(new Set()) }, [q, status, sortId])
  const settingsQ = useQuery({ queryKey: papi.key('settings'), queryFn: papi.settings })
  const listQ = useQuery({
    queryKey: papi.key('all', p.ds, q, status, sortId, page),
    queryFn: () => papi.list({ dataset: p.ds, q: q || undefined, status: status === 'all' ? undefined : status === 'open' ? 'active,expiring,suspended' : status, sort: sort.sort, order: sort.order, page, pageSize: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  })
  const refresh = () => { setSelected(new Set()); void qc.invalidateQueries({ queryKey: papi.key() }) }
  const data = listQ.data
  const links = data?.links ?? []
  const filtered = !!q || status !== 'open'
  const chosen = links.filter((l) => selected.has(l.id))
  const revocable = links.filter((l) => l.status !== 'revoked')
  const href = (l: PreviewLink) => (l.revokedReason === 'target_deleted' ? null : l.target.kind === 'release' ? p.to('releases', l.target.id) : l.target.kind === 'files' ? (l.files?.shared === 1 ? p.to('media', l.target.id) : null) : l.target.type ? docPath(p.to, l.target.type, l.target.id) : null)

  return (
    <div className="space-y-4" data-testid="preview-links-all">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <SearchField type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search by label, title or person" aria-label="Search preview links" data-testid="preview-links-search" className="min-w-0 flex-1" />
        <div className="flex gap-2">
          <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
            <SelectTrigger className="min-w-0 flex-1 sm:w-44 sm:flex-none" aria-label="Status" data-testid="preview-links-status"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="open">Valid now</SelectItem>
              <SelectItem value="all">All links</SelectItem>
              {PREVIEW_STATUSES.map((s) => <SelectItem key={s} value={s}>{PREVIEW_STATUS[s].label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={sortId} onValueChange={setSortId}>
            <SelectTrigger className="min-w-0 flex-1 sm:w-44 sm:flex-none" aria-label="Sort by" data-testid="preview-links-sort"><SelectValue /></SelectTrigger>
            <SelectContent>{SORTS.map((s) => <SelectItem key={s.id} value={s.id}>{s.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>

      {listQ.error ? <ErrorState error={listQ.error} onRetry={() => listQ.refetch()} />
        : !data ? <div className="space-y-2" aria-busy="true" aria-label="Loading the preview links"><Skeleton className="h-16" /><Skeleton className="h-16" /><Skeleton className="h-16" /></div>
          : !links.length ? (
            filtered
              ? <EmptyState variant="card" icon={Search} title="No preview link matches" role="status" action={<Button variant="outline" size="sm" onClick={() => { setText(''); setStatus('open') }}>Clear the filters</Button>}>Try another word or status.</EmptyState>
              : <EmptyState variant="card" icon={Link2} title="No valid preview links" data-testid="preview-links-empty">Open a document, a release or a file and choose Share. Links that ended are under “All links”.</EmptyState>
          ) : (
            <>
              <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground" role="status">{chosen.length ? `${chosen.length} selected` : `${data.total} ${data.total === 1 ? 'link' : 'links'}`}</p>
                <div className="flex gap-2">
                  {revocable.length > 0 && <Button variant="ghost" size="sm" onClick={() => setSelected(chosen.length === revocable.length ? new Set() : new Set(revocable.map((l) => l.id)))}>{chosen.length === revocable.length ? 'Select none' : 'Select all on this page'}</Button>}
                  <Button variant="outline" size="sm" disabled={!chosen.length || busy} data-testid="preview-links-bulk-revoke"
                    onClick={async () => { setBusy(true); try { if (await revokeLinks(p.pid, chosen)) refresh() } finally { setBusy(false) } }}>{busy ? <Loader2 className="animate-spin" /> : <Ban />}Revoke selected</Button>
                </div>
              </div>
              <PreviewLinkList links={links} settings={settingsQ.data?.effective} onChanged={refresh} showTarget targetHref={href}
                selected={selected} onSelect={(id, on) => setSelected((prev) => { const next = new Set(prev); if (on) next.add(id); else next.delete(id); return next })} />
              {data.pages > 1 && (
                <nav className="flex items-center justify-between gap-2" aria-label="Pages of preview links">
                  <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft />Previous</Button>
                  <span className="text-sm text-muted-foreground tabular-nums">Page {data.page} of {data.pages}</span>
                  <Button variant="outline" size="sm" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Next<ChevronRight /></Button>
                </nav>
              )}
            </>
          )}
      {data && !data.canCopy && <p className="text-xs text-muted-foreground">This server shows a link once, when it is made. With SEPARE_SECRET_KEY set it keeps links encrypted, and their makers can copy them again here.</p>}
    </div>
  )
}

function SettingsForm() {
  const p = useProject()
  const qc = useQueryClient()
  const papi = previewLinksApi(p.pid)
  const q = useQuery({ queryKey: papi.key('settings'), queryFn: papi.settings })
  const v = q.data
  const [def, setDef] = useState('')
  const [max, setMax] = useState('')
  const [releases, setReleases] = useState(true)
  const [share, setShare] = useState<PreviewShare>('editors')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const reset = (x: PreviewLinkSettingsView) => {
    setDef(x.settings.defaultExpiryDays ? String(x.settings.defaultExpiryDays) : ''); setMax(x.settings.maxExpiryDays ? String(x.settings.maxExpiryDays) : '')
    setReleases(x.effective.releases); setShare(x.effective.share)
  }
  useEffect(() => { if (v) reset(v) }, [v]) // eslint-disable-line react-hooks/exhaustive-deps
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!v) return <div className="space-y-3" aria-busy="true" aria-label="Loading the preview link settings"><Skeleton className="h-24" /><Skeleton className="h-24" /></div>

  const num = (s: string) => (s.trim() ? Number(s) : null)
  const bad = (s: string, k: 'defaultExpiryDays' | 'maxExpiryDays' | 'retentionDays') => { const n = num(s); return n !== null && !(Number.isInteger(n) && n >= v.ranges[k][0] && n <= v.ranges[k][1]) }
  const maxNow = num(max) ?? v.defaults.maxExpiryDays
  const defOver = num(def) !== null && !bad(def, 'defaultExpiryDays') && num(def)! > maxNow
  const change: Record<string, unknown> = {}
  if ((num(def) ?? undefined) !== v.settings.defaultExpiryDays) change.defaultExpiryDays = num(def)
  if ((num(max) ?? undefined) !== v.settings.maxExpiryDays) change.maxExpiryDays = num(max)
  if (releases !== v.effective.releases) change.releases = releases === v.defaults.releases ? null : releases
  if (share !== v.effective.share) change.share = share === v.defaults.share ? null : share
  const invalid = bad(def, 'defaultExpiryDays') || bad(max, 'maxExpiryDays') || defOver
  const disabled = !v.canManage || busy
  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      qc.setQueryData(papi.key('settings'), await papi.saveSettings(change))
      toast.success('Preview link settings saved')
    } catch (err) { setError(err) } finally { setBusy(false) }
  }
  const days = (id: string, value: string, set: (s: string) => void, k: 'defaultExpiryDays' | 'maxExpiryDays' | 'retentionDays', extra?: string) => (
    <div className="max-w-xs space-y-1.5">
      <div className="flex items-center gap-2">
        <Input id={id} type="number" inputMode="numeric" min={v.ranges[k][0]} max={v.ranges[k][1]} placeholder={`${v.defaults[k]} (default)`} value={value} onChange={(e) => set(e.target.value)} disabled={disabled}
          aria-invalid={bad(value, k) || !!extra || undefined} aria-describedby={`${id}-unit`} data-testid={id} />
        <span id={`${id}-unit`} className="text-sm text-muted-foreground">days</span>
      </div>
      {bad(value, k) ? <p className="text-xs text-destructive">A whole number from {v.ranges[k][0]} to {v.ranges[k][1]}.</p> : extra ? <p className="text-xs text-destructive">{extra}</p> : null}
    </div>
  )
  return (
    <form onSubmit={save} className="space-y-6" data-testid="preview-links-settings">
      <div className="divide-y border-b">
        <SettingRow label="Who can share" htmlFor="pl-share" description="Who makes preview links of this project's drafts, releases and files. Everyone with access to the links still sees and revokes them.">
          <div className="max-w-sm space-y-1.5">
            <Select value={share} onValueChange={(x) => setShare(x as PreviewShare)} disabled={disabled}>
              <SelectTrigger id="pl-share" className="w-full sm:w-64" data-testid="pl-share"><SelectValue /></SelectTrigger>
              <SelectContent>
                {PREVIEW_SHARE.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}{o.value === v.defaults.share ? ' (default)' : ''}</SelectItem>)}
              </SelectContent>
            </Select>
            <p className={share === 'nobody' ? 'text-xs text-amber-700 dark:text-amber-400' : 'text-xs text-muted-foreground'} data-testid="pl-share-hint">{PREVIEW_SHARE.find((o) => o.value === share)?.hint}.</p>
          </div>
        </SettingRow>
        <SettingRow label="Default expiry" htmlFor="pl-default" description="How long a new link is valid when its maker does not choose.">
          {days('pl-default', def, setDef, 'defaultExpiryDays', defOver ? `Not more than the longest expiry (${maxNow} days).` : undefined)}
        </SettingRow>
        <SettingRow label="Longest expiry" htmlFor="pl-max" description="The longest a link may be valid, counted from when it is made or changed. Links that exist keep their expiry.">
          {days('pl-max', max, setMax, 'maxExpiryDays')}
        </SettingRow>
        <SettingRow label="Share releases" htmlFor="pl-releases" description="Off: only documents and files are shared, and links of releases stop opening until it is on again.">
          <Switch id="pl-releases" checked={releases} onCheckedChange={setReleases} disabled={disabled} data-testid="pl-releases" />
        </SettingRow>
        {/* TES-823: one home for retention: Data retention (PATCH …/retention { previewLinks }). */}
        <SettingRow label="Keep ended links" description="Expired and revoked links stay in the list this long, then they are deleted.">
          <KeptFor kept={`${v.effective.retentionDays} day${v.effective.retentionDays === 1 ? '' : 's'}`} to={v.canManage ? p.to('settings', 'retention') : null} />
        </SettingRow>
      </div>
      {error ? <ActionError error={error} /> : null}
      <div className="flex justify-end">
        {v.canManage ? <Button type="submit" disabled={disabled || invalid || !Object.keys(change).length} data-testid="preview-links-settings-save">{busy && <Loader2 className="animate-spin" />}Save</Button>
          : <p className="text-xs text-muted-foreground">Project admins change these settings.</p>}
      </div>
      <p className="text-xs text-muted-foreground">
        At most {v.limits.perTarget} links of one document, release or selection of files can be valid at a time. {v.canCopy ? 'This server keeps links encrypted, so their makers can copy them again.' : 'This server shows a link once, when it is made (set SEPARE_SECRET_KEY to keep links encrypted and copy them again).'}
      </p>
    </form>
  )
}
