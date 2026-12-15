// TES-556: share a document with chosen people (like a private page in Notion). The editor's Share button opens a
// popover: who may open the document and at which level, a people picker, and lifting the restriction. The Restricted
// badge marks such documents in the editor header and in the lists. Agents: get_document_access, share_document,
// unshare_document (src/mcp/tools/sharing.ts). The server decides everything again (src/sharing/service.ts).
// TES-852: General access (Restricted / Can view / Can comment) for everyone not on the list; Can view and Can comment
// lock the document (everyone reads it, only the list with Can edit or Full changes it). Lock editing and Unlock are
// also actions of the editor's document menu (useLockActions); the Locked badge says who may edit.
import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Loader2, LockKeyhole, Search, UserLock, UserPlus, Users, X } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'
import { ACCESS_LEVELS, GENERAL_ACCESS, GENERAL_HINT, GENERAL_LABEL, LEVEL_HINT, LEVEL_LABEL, editorsPhrase, sharingApi, type AccessChange, type AccessLevel, type DocumentAccess, type GeneralAccess, type ListedDocument } from '@/lib/sharing'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'

export const RESTRICTED_HINT = 'Restricted: only the people it is shared with and project admins can open it'

/** The mark of a restricted document. `inline`: inside a link or a row (no focus stop of its own). */
export function RestrictedBadge({ inline, className }: { inline?: boolean; className?: string }) {
  if (inline) return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn('inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground', className)} data-testid="restricted-icon">
          <UserLock className="size-3.5" aria-hidden /><span className="sr-only"> (restricted)</span>
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{RESTRICTED_HINT}</TooltipContent>
    </Tooltip>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} aria-label={RESTRICTED_HINT} data-testid="restricted-badge"
          className={cn('inline-flex h-5 shrink-0 items-center gap-1 rounded-md border px-1.5 text-[11px] font-medium text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/60', className)}>
          <UserLock className="size-3" aria-hidden />Restricted
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{RESTRICTED_HINT}</TooltipContent>
    </Tooltip>
  )
}

export const LOCKED_HINT = 'Locked: everyone can open it; only the people it is shared with at Can edit or Full access, and project admins, can change it'

/**
 * TES-852: the mark of a locked document. `inline`: inside a link or a row (no focus stop of its own). In the editor
 * header it says who may edit ("Locked · Mira and 2 others can edit"), the tooltip names them.
 */
export function LockBadge({ inline, info, className }: { inline?: boolean; info?: DocumentAccess; className?: string }) {
  const { me } = useAuth()
  if (inline || !info) return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn('inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground', className)} data-testid="locked-icon">
          <LockKeyhole className="size-3.5" aria-hidden /><span className="sr-only"> (locked)</span>
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{LOCKED_HINT}</TooltipContent>
    </Tooltip>
  )
  const phrase = editorsPhrase(info.people, me?.user.id)
  const editors = info.people.filter((x) => x.level === 'edit' || x.level === 'full')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} aria-label={`Locked. ${phrase}`} data-testid="locked-badge"
          className={cn('inline-flex h-5 min-w-0 shrink items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-1.5 text-[11px] font-medium text-amber-800 outline-none focus-visible:ring-2 focus-visible:ring-ring/60 dark:text-amber-300', className)}>
          <LockKeyhole className="size-3 shrink-0" aria-hidden /><span className="truncate">Locked · {phrase}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">
        <p>Everyone can open it. {editors.length ? `${editors.map((x) => x.name).join(', ')} and project admins can change it.` : 'Only project admins can change it.'}</p>
        {!info.own && info.inheritedFrom && <p className="mt-1 opacity-80">Locked with the page above it.</p>}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * TES-850: the one mark of a restricted or locked document in a row, a card or the page tree (lists, tables, boards,
 * galleries). `mark`: the document's entry of useRestrictedIds; `testid`: the prefix of the marks' test ids
 * (`<testid>-restricted`, `<testid>-locked`).
 */
export function AccessMark({ mark, testid = 'row' }: { mark: ListedDocument | undefined; testid?: string }) {
  if (!mark || (!mark.restricted && !mark.locked)) return null
  return (
    <>
      {mark.restricted && <span className="inline-flex shrink-0" data-testid={`${testid}-restricted`}><RestrictedBadge inline /></span>}
      {mark.locked && <span className="inline-flex shrink-0" data-testid={`${testid}-locked`}><LockBadge inline /></span>}
    </>
  )
}

const initials = (name: string) => name.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?'

function Person({ name, email, children }: { name: string; email?: string; children?: ReactNode }) {
  return (
    <li className="flex min-h-9 items-center gap-2.5 py-1" data-testid="share-person">
      <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-medium text-muted-foreground">{initials(name)}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{name}</span>
        {email && <span className="block truncate text-xs text-muted-foreground">{email}</span>}
      </span>
      {children}
    </li>
  )
}

function LevelSelect({ value, onChange, disabled, label }: { value: AccessLevel; onChange: (v: AccessLevel) => void; disabled?: boolean; label: string }) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as AccessLevel)} disabled={disabled}>
      <SelectTrigger size="sm" className="h-7 w-32 shrink-0 text-xs" aria-label={label} data-testid="share-level"><SelectValue /></SelectTrigger>
      <SelectContent align="end">
        {ACCESS_LEVELS.map((l) => (
          <SelectItem key={l} value={l} className="text-xs" title={LEVEL_HINT[l]}>{LEVEL_LABEL[l]}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** The people picker: members who read the document's type and are not on its list yet. */
function AddPeople({ id, busy, onAdd, initial = 'view' }: { id: string; busy: boolean; onAdd: (user: string, level: AccessLevel) => void; /** TES-852: Can edit on a locked document (everyone already reads it). */ initial?: AccessLevel }) {
  const p = useProject()
  const s = sharingApi(p.pid, p.ds)
  const [q, setQ] = useState('')
  const [level, setLevel] = useState<AccessLevel>(initial)
  const people = useQuery({ queryKey: s.key('people', id, q), queryFn: () => s.people(id, q), staleTime: 10_000 })
  return (
    <div className="space-y-2 border-t pt-3" data-testid="share-add">
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Add people by name or email" aria-label="Find people to add" className="h-8 pl-7 text-sm" data-testid="share-search" />
        </div>
        <LevelSelect value={level} onChange={setLevel} label="Level for people you add" />
      </div>
      {people.isLoading ? <div className="space-y-1.5"><Skeleton className="h-7 w-full" /><Skeleton className="h-7 w-2/3" /></div>
        : people.error ? <ErrorState size="compact" error={people.error} onRetry={() => people.refetch()} />
        : (people.data ?? []).length === 0 ? <p className="px-1 text-xs text-muted-foreground" data-testid="share-no-people">{q ? 'Nobody else matches.' : 'Everyone who can read it is already on the list.'}</p>
        : (
          <ul className="max-h-40 overflow-y-auto" aria-label="People you can add">
            {(people.data ?? []).slice(0, 8).map((u) => (
              <Person key={u.id} name={u.name} email={u.email}>
                <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={() => { onAdd(u.id, level); setQ('') }} aria-label={`Add ${u.name} (${LEVEL_LABEL[level].toLowerCase()})`} data-testid="share-add-person">
                  <UserPlus />Add
                </Button>
              </Person>
            ))}
          </ul>
        )}
    </div>
  )
}

function Body({ id, typeTitle, info, busy, change }: { id: string; typeTitle: string; info: DocumentAccess; busy: boolean; change: (c: AccessChange, done?: string) => void }) {
  const p = useProject()
  const locks = useLockActions(id, typeTitle)
  if (info.unavailable) return <p className="text-sm text-muted-foreground" data-testid="share-unavailable">{info.unavailable}.</p>
  if (!info.restricted && !info.locked) return (
    <div className="space-y-3" data-testid="share-open">
      <div className="flex gap-2.5">
        <Users className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <p className="text-sm">Everyone in this project who can read {typeTitle} can open it, and change it as their role allows.</p>
      </div>
      {info.canLock && <>
        <p className="text-xs text-muted-foreground">Lock editing: everyone keeps reading it, only you, the people you add and project admins change it. Pages below it follow.</p>
        <Button size="sm" variant="outline" className="w-full" disabled={busy || locks.busy} onClick={() => void locks.lock()} data-testid="share-lock">
          {locks.busy ? <Loader2 className="animate-spin" /> : <LockKeyhole />}Lock editing
        </Button>
      </>}
      {info.canRestrict ? <>
        <p className="text-xs text-muted-foreground">Restrict it to chosen people: only you, the people you add and project admins will open it. It becomes private, so it never reaches the website. Pages below it follow.</p>
        <Button size="sm" className="w-full" disabled={busy} onClick={() => change({ restricted: true }, 'Restricted to chosen people')} data-testid="share-restrict">
          {busy ? <Loader2 className="animate-spin" /> : <UserLock />}Restrict to chosen people
        </Button>
      </> : !info.canLock ? <p className="text-xs text-muted-foreground">Someone who can publish {typeTitle} can lock it or restrict it to chosen people.</p>
        : info.restrictUnavailable ? <p className="text-xs text-muted-foreground" data-testid="share-no-restrict">It cannot be restricted: {info.restrictUnavailable.charAt(0).toLowerCase() + info.restrictUnavailable.slice(1)}.</p> : null}
    </div>
  )
  const manage = info.canManage && info.own
  const onlyMe = info.people.length === 1 && info.level === 'full'
  const general = info.generalAccess ?? 'restricted'
  const setGeneral = async (g: GeneralAccess) => {
    if (g === general) return
    if (g === 'restricted') {
      const ok = await confirmDialog({ title: 'Restrict to the people on the list?', description: `Everyone else in this project stops seeing it, and the pages below it. It becomes private, so it never reaches the website.`, confirmLabel: 'Restrict' })
      if (!ok) return
    }
    change({ generalAccess: g }, g === 'restricted' ? 'Restricted to chosen people' : `Everyone ${g === 'view' ? 'can view' : 'can comment'}; only the list edits`)
  }
  return (
    <div className="space-y-3" data-testid={info.locked ? 'share-locked' : 'share-restricted'}>
      {!info.own && info.inheritedFrom && (
        <p className="text-xs text-muted-foreground" data-testid="share-inherited">
          {info.locked ? 'Locked' : 'Shared'} like the page above it. <Link className="underline underline-offset-2 hover:text-foreground" to={p.to('content', info.type, info.inheritedFrom)}>Open that page</Link> to change who has access.
        </p>
      )}
      <ul aria-label="People with access">
        {info.people.map((x) => (
          <Person key={x.userId} name={x.name} email={x.email}>
            {manage
              ? <>
                  <LevelSelect value={x.level} disabled={busy} label={`Level of ${x.name}`} onChange={(level) => change({ add: [{ user: x.userId, level }] }, 'Access changed')} />
                  <Button size="icon-sm" variant="ghost" disabled={busy} aria-label={`Remove ${x.name}`} onClick={() => change({ remove: [x.userId] }, `${x.name} removed`)} data-testid="share-remove"><X /></Button>
                </>
              : <span className="shrink-0 text-xs text-muted-foreground">{LEVEL_LABEL[x.level]}</span>}
          </Person>
        ))}
        <Person name="Project admins"><span className="shrink-0 text-xs text-muted-foreground">Always full access</span></Person>
      </ul>
      {onlyMe && manage && <p className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground" data-testid="share-empty">{info.locked ? 'Only you and project admins can change it.' : 'Only you and project admins can open it.'} Add people below.</p>}
      {manage && <AddPeople key={info.locked ? 'locked' : 'restricted'} id={id} busy={busy} initial={info.locked ? 'edit' : 'view'} onAdd={(user, level) => change({ add: [{ user, level }] }, 'Shared')} />}
      <div className="space-y-1.5 border-t pt-3" data-testid="share-general">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 text-sm font-medium" id={`general-${id}`}>General access</span>
          <Select value={general} onValueChange={(v) => void setGeneral(v as GeneralAccess)} disabled={!manage || busy}>
            <SelectTrigger size="sm" className="h-7 w-32 shrink-0 text-xs" aria-labelledby={`general-${id}`} data-testid="share-general-access"><SelectValue /></SelectTrigger>
            <SelectContent align="end">
              {GENERAL_ACCESS.map((g) => (
                <SelectItem key={g} value={g} className="text-xs" disabled={g === 'restricted' && !!info.restrictUnavailable && general !== 'restricted'} title={g === 'restricted' && info.restrictUnavailable ? info.restrictUnavailable : GENERAL_HINT[g]}>{GENERAL_LABEL[g]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="text-xs text-muted-foreground" data-testid="share-general-hint">{GENERAL_HINT[general]}</p>
      </div>
      {manage && (
        <div className="flex justify-end border-t pt-2">
          {info.locked
            ? <Button size="sm" variant="ghost" disabled={busy || locks.busy} data-testid="share-unlock" onClick={() => void locks.unlock()}>Unlock</Button>
            : <Button size="sm" variant="ghost" disabled={busy} data-testid="share-lift" onClick={async () => {
                const ok = await confirmDialog({ title: 'Open to all members?', description: `Everyone in this project who can read ${typeTitle} will open it, and the pages below it. It stays private (off the website) until someone makes it public.`, confirmLabel: 'Open to all members' })
                if (ok) change({ restricted: false }, 'Open to all members')
              }}>Open to all members</Button>}
        </div>
      )}
      {!info.canManage && <p className="text-xs text-muted-foreground">Ask someone with full access to change who can {info.locked ? 'edit' : 'open'} it.</p>}
    </div>
  )
}

/** The access of a document (one query for the Share button, the header's badges and the editor's read-only state). */
export function useDocumentAccess(id: string, enabled = true) {
  const p = useProject()
  const s = sharingApi(p.pid, p.ds)
  return useQuery({ queryKey: s.key('doc', id), queryFn: () => s.get(id), staleTime: 15_000, enabled })
}

/**
 * TES-852: Lock editing and Unlock (the editor's document menu, the palette, the Share popover). Lock gives the document
 * a list with general access Can view (the person who locks it gets full); Unlock asks the server first who edits it
 * again (a dry run) and says so in the confirmation.
 */
export function useLockActions(id: string, typeTitle: string) {
  const p = useProject()
  const qc = useQueryClient()
  const s = sharingApi(p.pid, p.ds)
  const [busy, setBusy] = useState(false)
  const run = async (body: AccessChange, done: string) => {
    setBusy(true)
    try {
      const next = await s.update(id, body)
      qc.setQueryData(s.key('doc', id), next)
      await qc.invalidateQueries({ queryKey: ['document-access', p.pid, p.ds] })
      toast.success(done)
    } catch (err) { const d = describeError(err); toast.error(d.title, { description: d.description }) }
    finally { setBusy(false) }
  }
  const lock = async () => {
    const ok = await confirmDialog({ title: 'Lock editing?', description: `Everyone keeps reading this ${typeTitle.toLowerCase()} and its pages below. Only you, the people you add in Share with Can edit, and project admins can change it.`, confirmLabel: 'Lock editing' })
    if (ok) await run({ generalAccess: 'view' }, 'Locked: only the people you share it with can edit')
  }
  const unlock = async () => {
    let names = ''
    try {
      const dry = await s.update(id, { restricted: false, dryRun: true })
      const back = dry.editBack
      if (back && back.count) names = `${back.names.join(', ')}${back.count > back.names.length ? ` and ${back.count - back.names.length} more` : ''}`
    } catch (err) { const d = describeError(err); toast.error(d.title, { description: d.description }); return }
    const ok = await confirmDialog({ title: 'Unlock editing?', description: names ? `Everyone whose role can edit ${typeTitle} can change it again: ${names}.` : `Everyone whose role can edit ${typeTitle} can change it again.`, confirmLabel: 'Unlock' })
    if (ok) await run({ restricted: false }, 'Unlocked')
  }
  return { lock, unlock, busy }
}

/** The editor's Share button and its popover. */
export function ShareButton({ id, typeTitle, open, onOpenChange }: { id: string; typeTitle: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const s = sharingApi(p.pid, p.ds)
  const q = useDocumentAccess(id)
  const [busy, setBusy] = useState(false)
  const change = async (c: AccessChange, done?: string) => {
    setBusy(true)
    try {
      const next = await s.update(id, c)
      qc.setQueryData(s.key('doc', id), next)
      await qc.invalidateQueries({ queryKey: ['document-access', p.pid, p.ds] })
      if (done) toast.success(done)
    } catch (err) { const d = describeError(err); toast.error(d.title, { description: d.description }) }
    finally { setBusy(false) }
  }
  const restricted = !!q.data?.restricted
  const locked = !!q.data?.locked
  const label = restricted ? 'Share: restricted to chosen people' : locked ? 'Share: locked, only chosen people edit' : 'Share'
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant={open ? 'secondary' : 'ghost'} size="icon-sm" aria-label={label} data-testid="share-button" data-restricted={restricted ? 'true' : 'false'} data-locked={locked ? 'true' : 'false'}>
              {restricted ? <UserLock /> : locked ? <LockKeyhole /> : <Users />}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-96 max-w-[calc(100vw-2rem)] space-y-3" data-testid="share-popover">
        <div>
          <h2 className="text-sm font-semibold">Share</h2>
          <p className="text-xs text-muted-foreground">Who can open and change this document in the Studio and through the API</p>
        </div>
        {q.isLoading ? <div className="space-y-2"><Skeleton className="h-8 w-full" /><Skeleton className="h-8 w-3/4" /></div>
          : q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
          : q.data ? <Body id={id} typeTitle={typeTitle} info={q.data} busy={busy} change={change} /> : null}
      </PopoverContent>
    </Popover>
  )
}
