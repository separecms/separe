// TES-561: preview links in the Studio. One set of parts for the places a link is managed: the Preview link part of the
// Share dialog of a document, a release or files (make a link, see its links; TES-888: components/sharing/ShareDialog.tsx),
// and Settings › Preview links (every link of the project, and who can share). Agents use create_preview_link,
// list_preview_links, update_preview_link and revoke_preview_links.
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Ban, ExternalLink, Link2, Loader2, MoreHorizontal, Pencil, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { useProject } from '@/lib/project'
import { fullDate } from '@/lib/time'
import { cn } from '@/lib/utils'
import {
  PREVIEW_STATUS, daysLabel, endOfLocalDay, expiryPresets, localDay, previewLinksApi, usePreviewSharing,
  type PreviewLink, type PreviewLinkSettingsView, type PreviewTarget,
} from '@/lib/preview-links'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ActionError, CopyButton, EmptyState, ErrorState, SecretOnce } from '@/components/app/common'
import { TimeAgo } from '@/components/app/TimeAgo'
import { confirmDialog } from '@/components/app/confirm'
import { Notice } from '@/components/app/Notice'
import { QrCode } from '@/components/identity/QrCode'

const CUSTOM = 'custom'

export function PreviewStatusBadge({ link }: { link: PreviewLink }) {
  const s = PREVIEW_STATUS[link.status]
  return (
    <Badge variant="outline" className="shrink-0 gap-1.5 font-normal" title={link.revokedReason === 'target_deleted' ? 'Revoked: what it showed was deleted' : s.hint} data-testid="preview-link-status" data-status={link.status}>
      <span aria-hidden className={cn('size-1.5 rounded-full', s.dot)} />{s.label}
    </Badge>
  )
}

/** The expiry of a new or changed link: the usual lengths within the project's maximum, or a day of the user's choice. */
function ExpiryField({ id, settings, value, onChange, day, onDay, disabled }: {
  id: string; settings: PreviewLinkSettingsView['effective']; value: string; onChange: (v: string) => void; day: string; onDay: (v: string) => void; disabled?: boolean
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Valid for</Label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Select value={value} onValueChange={onChange} disabled={disabled}>
          <SelectTrigger id={id} className="w-full sm:w-48" data-testid="preview-expiry"><SelectValue /></SelectTrigger>
          <SelectContent>
            {expiryPresets(settings).map((d) => <SelectItem key={d} value={String(d)}>{daysLabel(d)}{d === settings.defaultExpiryDays ? ' (default)' : ''}</SelectItem>)}
            <SelectItem value={CUSTOM}>Until a date…</SelectItem>
          </SelectContent>
        </Select>
        {value === CUSTOM && (
          <DateTimeInput aria-label="Valid until the end of" dateClassName="w-full sm:w-44" value={day} min={localDay(0)} max={localDay(settings.maxExpiryDays)} onChange={onDay} disabled={disabled} required data-testid="preview-expiry-date" />
        )}
      </div>
      <p className="text-xs text-muted-foreground">At most {daysLabel(settings.maxExpiryDays)} from now in this project. The link stops by itself then; you can extend or revoke it any time.</p>
    </div>
  )
}

const expiryBody = (value: string, day: string, max: number) => (value === CUSTOM ? { expiresAt: endOfLocalDay(day, max) } : { expiresInDays: Number(value) })

/** Files: may the visitor download them. Honest about what "off" does. */
function DownloadField({ id, checked, onChange, disabled, noPreview = 0 }: { id: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; noPreview?: number }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2.5">
        <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} aria-describedby={`${id}-hint`} data-testid="preview-allow-download" />
        <Label htmlFor={id}>Allow download</Label>
      </div>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {checked ? 'Visitors can download the original files.' : <>Visitors only see the files. This does not stop a copy: what a browser shows can be saved.{noPreview > 0 && <> {noPreview === 1 ? '1 file has' : `${noPreview} files have`} no preview, so only the name shows.</>}</>}
      </p>
    </div>
  )
}

/** The link, ready to hand over: the address, Copy, Open and a QR code for a phone. */
export function LinkResult({ url, shownOnce, what = 'read the preview' }: { url: string; shownOnce?: boolean; /** What whoever has it can do. */ what?: string }) {
  return (
    <div className="space-y-3" data-testid="preview-link-result">
      {shownOnce && <SecretOnce title="Copy the link now" description="This server does not keep links (no SEPARE_SECRET_KEY), so it cannot show this one again. You can always make a new link." />}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <QrCode value={url} size={148} label="QR code of the preview link" className="mx-auto shrink-0 sm:mx-0" />
        <div className="min-w-0 flex-1 space-y-2">
          <Label htmlFor="preview-link-url">Preview link</Label>
          <Input id="preview-link-url" readOnly value={url} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} data-testid="preview-link-url" />
          <div className="flex flex-wrap gap-2">
            <CopyButton text={url} label="Copy link" />
            <Button asChild variant="outline" size="sm"><a href={url} target="_blank" rel="noreferrer"><ExternalLink />Open</a></Button>
          </div>
          <p className="text-xs text-muted-foreground">Anyone with this link can {what} until it expires or you revoke it. Send it only to the person it is for.</p>
        </div>
      </div>
    </div>
  )
}

/** Change a link's label or expiry, and whether files can be downloaded. */
function EditLinkDialog({ link, settings, onClose, onSaved }: { link: PreviewLink | null; settings: PreviewLinkSettingsView['effective'] | undefined; onClose: () => void; onSaved: () => void }) {
  const p = useProject()
  const papi = previewLinksApi(p.pid)
  const id = useId()
  const [label, setLabel] = useState('')
  const [expiry, setExpiry] = useState('keep')
  const [day, setDay] = useState('')
  const [download, setDownload] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  useEffect(() => { if (link) { setLabel(link.label); setDownload(link.allowDownload !== false); setExpiry('keep'); setDay(localDay(1)); setError(null) } }, [link])
  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!link || !settings) return
    setBusy(true); setError(null)
    try {
      await papi.update(link.id, { ...(label.trim() !== link.label ? { label: label.trim() } : {}), ...(expiry === 'keep' ? {} : expiryBody(expiry, day, settings.maxExpiryDays)), ...(link.allowDownload !== null && download !== link.allowDownload ? { allowDownload: download } : {}) })
      toast.success('Preview link changed')
      onSaved(); onClose()
    } catch (err) { setError(err) } finally { setBusy(false) }
  }
  return (
    <Dialog open={!!link} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={save} className="space-y-4" data-testid="preview-link-edit">
          <DialogHeader>
            <DialogTitle>Change the preview link</DialogTitle>
            <DialogDescription>The address stays the same. {link && <>It {link.status === 'expired' ? 'expired' : 'expires'} <TimeAgo date={link.expiresAt} />.</>}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-label`}>For whom</Label>
            <Input id={`${id}-label`} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} placeholder="For example: Jana, the client's legal team" disabled={busy} data-testid="preview-edit-label" />
          </div>
          {settings && (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-expiry`}>Expiry</Label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Select value={expiry} onValueChange={setExpiry} disabled={busy}>
                  <SelectTrigger id={`${id}-expiry`} className="w-full sm:w-56" data-testid="preview-edit-expiry"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="keep">Keep as it is</SelectItem>
                    {expiryPresets(settings).map((d) => <SelectItem key={d} value={String(d)}>{daysLabel(d)} from now</SelectItem>)}
                    <SelectItem value={CUSTOM}>Until a date…</SelectItem>
                  </SelectContent>
                </Select>
                {expiry === CUSTOM && <DateTimeInput aria-label="Valid until the end of" dateClassName="w-full sm:w-44" value={day} min={localDay(0)} max={localDay(settings.maxExpiryDays)} onChange={setDay} disabled={busy} required />}
              </div>
              <p className="text-xs text-muted-foreground">Extend or shorten it, at most {daysLabel(settings.maxExpiryDays)} from now.</p>
            </div>
          )}
          {link?.target.kind === 'files' && <DownloadField id={`${id}-download`} checked={download} onChange={setDownload} disabled={busy} />}
          {error ? <ActionError error={error} /> : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={busy || !settings} data-testid="preview-edit-save">{busy && <Loader2 className="animate-spin" />}Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export async function revokeLinks(pid: string, links: PreviewLink[]): Promise<boolean> {
  const one = links.length === 1
  const ok = await confirmDialog({
    title: one ? 'Revoke this preview link?' : `Revoke ${links.length} preview links?`,
    description: one ? `${links[0].label ? `“${links[0].label}”` : 'The link'} stops opening at once and cannot be turned on again. You can make a new link any time.` : 'They stop opening at once and cannot be turned on again. You can make new links any time.',
    confirmLabel: one ? 'Revoke link' : 'Revoke links', destructive: true,
  })
  if (!ok) return false
  try {
    await previewLinksApi(pid).revoke(links.map((l) => l.id))
    toast.success(one ? 'Preview link revoked' : `${links.length} preview links revoked`)
    return true
  } catch (err) { const d = describeError(err); toast.error(d.title, { description: d.description }); return false }
}

/**
 * Links as rows that stack on a phone: who it is for, what it shows, its status, who made it and when, when it ends,
 * how often it was opened; Copy (when the server keeps links), Change, Revoke. `selected` adds a checkbox per row.
 */
export function PreviewLinkList({ links, settings, onChanged, showTarget, targetHref, selected, onSelect }: {
  links: PreviewLink[]; settings: PreviewLinkSettingsView['effective'] | undefined; onChanged: () => void
  showTarget?: boolean; targetHref?: (l: PreviewLink) => string | null; selected?: Set<string>; onSelect?: (id: string, on: boolean) => void
}) {
  const p = useProject()
  const [editing, setEditing] = useState<PreviewLink | null>(null)
  return (
    <>
      <ul className="divide-y rounded-lg border" data-testid="preview-link-list">
        {links.map((l) => {
          const href = showTarget ? targetHref?.(l) : null
          const open = l.status !== 'revoked'
          return (
            <li key={l.id} className="flex items-start gap-3 p-3" data-testid="preview-link-row" data-link={l.id}>
              {selected && onSelect && <Checkbox className="mt-1" checked={selected.has(l.id)} disabled={!open} onCheckedChange={(v) => onSelect(l.id, v === true)} aria-label={`Select the link ${l.label || l.target.title || l.id}`} />}
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className={cn('min-w-0 truncate text-sm font-medium', !l.label && 'text-muted-foreground')} title={l.label || undefined}>{l.label || 'No label'}</span>
                  <PreviewStatusBadge link={l} />
                </div>
                {showTarget && (
                  <p className="truncate text-sm">
                    <span className="text-muted-foreground">{l.target.kind === 'release' ? 'Release' : l.target.kind === 'files' ? (l.files?.shared === 1 ? 'File' : 'Files') : 'Document'}: </span>
                    {href ? <Link to={href} className="underline-offset-2 hover:underline">{l.target.title || l.target.id}</Link> : l.target.title || l.target.id}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  {l.createdBy.name || 'Someone'} · made <TimeAgo date={l.createdAt} /> · {l.status === 'revoked' ? <>revoked <TimeAgo date={l.revokedAt} /></> : <>{Date.parse(l.expiresAt) > Date.now() ? 'expires' : 'expired'} <TimeAgo date={l.expiresAt} title={fullDate(l.expiresAt)} /></>}
                  {' · '}{l.openCount === 0 ? 'never opened' : <>opened {l.openCount === 1 ? 'once' : `${l.openCount} times`}, last <TimeAgo date={l.lastOpenedAt} /></>}
                  {l.files && <>{!l.allowDownload && ' · view only'}{(l.allowDownload || !!l.downloadCount) && ` · ${l.downloadCount === 1 ? '1 download' : `${l.downloadCount} downloads`}`}{l.files.private > 0 && ` · ${l.files.private} private`}{l.files.count < l.files.shared && l.files.count > 0 && ` · shows ${l.files.count} of ${l.files.shared} files`}</>}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {l.url && open && <CopyButton text={l.url} label="Copy link" size="icon-sm" variant="ghost" />}
                {open && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for the link ${l.label || l.id}`} data-testid="preview-link-menu"><MoreHorizontal /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-52">
                      {l.url && <DropdownMenuItem asChild><a href={l.url} target="_blank" rel="noreferrer"><ExternalLink />Open the preview</a></DropdownMenuItem>}
                      {!p.suspended && <DropdownMenuItem onSelect={() => setEditing(l)} data-testid="preview-link-edit-item"><Pencil />{l.target.kind === 'files' ? 'Change the link…' : 'Change label or expiry'}</DropdownMenuItem>}
                      <DropdownMenuItem variant="destructive" onSelect={async () => { if (await revokeLinks(p.pid, [l])) onChanged() }} data-testid="preview-link-revoke"><Ban />Revoke</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            </li>
          )
        })}
      </ul>
      <EditLinkDialog link={editing} settings={settings} onClose={() => setEditing(null)} onSaved={onChanged} />
    </>
  )
}

/** The Share dialog's line about a preview link of this target. */
export function previewDescription(target: PreviewTarget): ReactNode {
  const n = target.files?.ids.length ?? 0
  if (target.kind === 'files') return <>A page with {n === 1 ? (target.title ? `“${target.title}”` : 'this file') : `these ${n} files`}. No account needed, and nothing else of the project is visible.</>
  return target.kind === 'release'
    ? <>A read-only page with the documents of {target.title ? `“${target.title}”` : 'this release'} as they will be once it is published. No account needed.</>
    : <>A read-only page with the current draft{target.title ? <> of “{target.title}”</> : ''}. No account needed, and nothing else of the project is visible.</>
}

/**
 * The Preview link part of the Share dialog (TES-888): make a link to a document, a release or files, and see and manage the
 * links it already has. `active` while it is shown (it loads then); `onDone` closes the dialog. Who can share decides
 * whether a link can be made here: the others read why and where it is changed.
 */
export function SharePreviewPanel({ target, active, onDone, before }: {
  target: PreviewTarget; active: boolean; onDone: () => void
  /** Runs before a link is made (the editor saves the draft first, so the link shows what is on screen). */
  before?: () => Promise<unknown>
}) {
  const p = useProject()
  const qc = useQueryClient()
  const papi = previewLinksApi(p.pid)
  const id = useId()
  const open = active
  const enabled = active && p.can('preview:share')
  const settingsQ = usePreviewSharing(enabled)
  const files = target.files
  // The links of one file are every link it is in; a selection has no list of its own.
  const listed = !files || files.ids.length === 1
  const filter = files ? { file: files.ids[0] } : target.kind === 'release' ? { release: target.id } : { document: target.id }
  const listQ = useQuery({ queryKey: papi.key('target', p.ds, target.kind, target.id), queryFn: () => papi.list({ dataset: p.ds, ...filter, pageSize: 200 }), enabled: enabled && listed })
  const s = settingsQ.data?.effective
  const [tab, setTab] = useState('new')
  const [label, setLabel] = useState('')
  const [expiry, setExpiry] = useState('')
  const [day, setDay] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [download, setDownload] = useState(true)
  const [made, setMade] = useState<{ url: string; shownOnce: boolean } | null>(null)
  useEffect(() => { if (open) { setTab('new'); setLabel(''); setMade(null); setError(null); setDay(localDay(1)); setDownload(true) } }, [open, target.id])
  useEffect(() => { if (s && !expiry) setExpiry(String(s.defaultExpiryDays)) }, [s, expiry])
  const refresh = () => { void qc.invalidateQueries({ queryKey: papi.key() }) }
  const links = listQ.data?.links ?? []
  const live = links.filter((l) => l.status === 'active' || l.status === 'expiring').length
  const releasesOff = target.kind === 'release' && s && !s.releases

  const create = async (e: FormEvent) => {
    e.preventDefault()
    if (!s) return
    setBusy(true); setError(null)
    try {
      await before?.()
      const r = await papi.create({ dataset: p.ds, ...(files ? { files: files.ids, allowDownload: download } : filter), label: label.trim() || undefined, ...expiryBody(expiry, day, s.maxExpiryDays) })
      setMade({ url: r.url, shownOnce: r.shownOnce })
      refresh()
    } catch (err) { setError(err) } finally { setBusy(false) }
  }

  const noShare = settingsQ.data && !settingsQ.data.canShare
  const anyone = files && files.ids.length === 1 ? 'open the file' : files ? 'open the files' : undefined
  let body: ReactNode
  if (settingsQ.error) body = <ErrorState error={settingsQ.error} onRetry={() => settingsQ.refetch()} />
  else if (!s) body = <div className="space-y-3" aria-busy="true" aria-label="Loading"><Skeleton className="h-9" /><Skeleton className="h-9" /><Skeleton className="h-20" /></div>
  else {
    body = (
      <Tabs value={tab} onValueChange={setTab}>
        {listed && <TabsList variant="segmented" className="w-full sm:w-auto">
          <TabsTrigger value="new" data-testid="preview-tab-new">New link</TabsTrigger>
          <TabsTrigger value="links" data-testid="preview-tab-links">Links{links.length > 0 && <span className="ml-1.5 text-xs text-muted-foreground tabular-nums">{links.length}</span>}</TabsTrigger>
        </TabsList>}
        <TabsContent value="new" className={cn(listed && 'pt-3')}>
          {noShare ? (
            <EmptyState size="compact" variant="card" icon={Link2} title={s.share === 'nobody' ? 'Preview links are off in this project' : 'Only project admins share preview links here'} data-testid="preview-share-off">
              {s.share === 'nobody' ? 'Nobody makes preview links, and the links already made do not open.' : 'Ask a project admin for a link.'} {p.can('admin') ? <Link className="underline underline-offset-2 hover:text-foreground" to={p.to('settings', 'preview-links', 'settings')}>Change who can share</Link> : 'A project admin changes it in Settings › Preview links.'}
            </EmptyState>
          ) : releasesOff ? (
            <EmptyState size="compact" variant="card" icon={Link2} title="Releases are not shared in this project">A project admin allows it in Settings › Preview links. Single documents can be shared from their editor.</EmptyState>
          ) : made ? (
            <div className="space-y-4">
              <LinkResult url={made.url} shownOnce={made.shownOnce} what={anyone} />
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => { setMade(null); setLabel('') }}><Plus />Another link</Button>
                <Button onClick={onDone} data-testid="preview-done">Done</Button>
              </div>
            </div>
          ) : (
            <form onSubmit={create} className="space-y-4" data-testid="preview-link-form">
              {files && files.private > 0 && (
                <Notice size="sm" data-testid="preview-private-files" title={files.ids.length === 1 ? 'This file is private' : files.private === files.ids.length ? `All ${files.private} files are private` : `${files.private} of these ${files.ids.length} files ${files.private === 1 ? 'is' : 'are'} private`}>
                  Anybody with the link can open {files.private === 1 ? 'it' : 'them'} until the link expires or you revoke it. Everywhere else {files.private === 1 ? 'it stays' : 'they stay'} private.
                </Notice>
              )}
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-label`}>For whom <span className="font-normal text-muted-foreground">(optional)</span></Label>
                <Input id={`${id}-label`} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} placeholder="For example: Jana, the client's legal team" disabled={busy} data-testid="preview-label" />
                <p className="text-xs text-muted-foreground">Only your team sees this, in the list of links. One link per person makes it easy to revoke one.</p>
              </div>
              <ExpiryField id={`${id}-expiry`} settings={s} value={expiry} onChange={setExpiry} day={day} onDay={setDay} disabled={busy} />
              {files && <DownloadField id={`${id}-download`} checked={download} onChange={setDownload} disabled={busy} noPreview={files.noPreview} />}
              {error ? <ActionError error={error} /> : null}
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-muted-foreground">{live > 0 ? `${live} ${live === 1 ? 'link is' : 'links are'} valid now.` : ''}</p>
                <Button type="submit" disabled={busy || !expiry || (expiry === CUSTOM && !day)} data-testid="preview-create">{busy ? <Loader2 className="animate-spin" /> : <Link2 />}Create link</Button>
              </div>
            </form>
          )}
        </TabsContent>
        <TabsContent value="links" className="pt-3">
          {listQ.error ? <ErrorState error={listQ.error} onRetry={() => listQ.refetch()} />
            : !listQ.data ? <div className="space-y-2" aria-busy="true" aria-label="Loading the links"><Skeleton className="h-16" /><Skeleton className="h-16" /></div>
              : !links.length ? <EmptyState size="compact" variant="card" icon={Link2} title="No preview links yet">Links you make for this {files ? 'file' : target.kind} are listed here, with who opened them and when they end.</EmptyState>
                : <div className="max-h-[50svh] overflow-y-auto"><PreviewLinkList links={links} settings={s} onChanged={refresh} /></div>}
        </TabsContent>
      </Tabs>
    )
  }

  return <div data-testid="share-preview-panel">{body}</div>
}
