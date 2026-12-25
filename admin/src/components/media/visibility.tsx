// TES-982: private and public files and folders of the media library: the one lock (on tiles, rows, folders and the file
// page), and the one way to change who may open files. Every change that can make a file private or public (a selection,
// a folder, a move, a deleted folder) asks the server first what it does (a dry run) and shows those numbers.
import { useMemo, useState, type ReactNode } from 'react'
import { Link as RouterLink } from 'react-router'
import { Lock, LockOpen } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { choiceDialog, confirmDialog } from '@/components/app/confirm'
import { useProject } from '@/lib/project'
import { toastError } from '@/lib/toast'
import { undoable } from '@/lib/undo'
import { cn } from '@/lib/utils'
import type { AssetDoc } from '@/lib/types'
import { mediaApi, useInvalidateMedia, type AssetDetail, type AssetFolder, type Visibility, type VisibilityEffect, type WithVisibility } from './api'

export const files = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'file' : 'files'}`

/** What the lock says: why the file or folder is private, and where the same file is public all the same. */
export function privateReason(of: WithVisibility | AssetDoc, what: 'file' | 'folder' = 'file'): string {
  const x = of as WithVisibility
  const by = x.privateBecauseOf
  const base = by ? `Private because of “${by.name}”` : what === 'folder' ? 'Private: only members and granted tokens open the files in it' : 'Private: only members and granted tokens open it'
  return x.publicCopies?.length ? `${base}. The same file is public in ${datasets(x.publicCopies)}, so its address stays open` : base
}
export const datasets = (names: string[]) => `${names.length === 1 ? 'the dataset' : 'the datasets'} ${names.map((n) => `“${n}”`).join(', ')}`

/**
 * The lock of a private file or folder; nothing for a public one (the usual state). Muted when a folder above makes it
 * private. Inside links, buttons and tree rows, so it is no focus stop: its text is part of the item's name.
 */
export function PrivateLock({ of: x, what = 'file', className }: { of: WithVisibility | AssetDoc; what?: 'file' | 'folder'; className?: string }) {
  const of = x as WithVisibility
  if (of.visibility !== 'private') return null
  const inherited = of.ownVisibility !== 'private' && !!of.privateBecauseOf
  const text = privateReason(of, what)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn('inline-flex shrink-0 items-center', inherited ? 'text-muted-foreground/70' : 'text-foreground/80', className)} data-testid="media-private" data-inherited={inherited || undefined}>
          <Lock className="size-3.5" aria-hidden /><span className="sr-only">, {text}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{text}</TooltipContent>
    </Tooltip>
  )
}

// ---------------------------------------------------------------- what a change does
/** The numbers of a change, whatever it was: files (added up over their batches) or a folder. */
export type EffectNumbers = Omit<VisibilityEffect<number>, 'publicCopies'> & { publicCopies: number }
export const changesAccess = (e: EffectNumbers | null | undefined): e is EffectNumbers => !!e && (e.toPrivate > 0 || e.toPublic > 0)

function added(a: EffectNumbers | null, e: VisibilityEffect<string[]>): EffectNumbers {
  const known = new Set(a?.documents.map((d) => d.id))
  const fresh = e.documents.filter((d) => !known.has(d.id))
  return {
    toPrivate: (a?.toPrivate ?? 0) + e.toPrivate.length, toPublic: (a?.toPublic ?? 0) + e.toPublic.length, already: (a?.already ?? 0) + e.already,
    stayPrivate: { byFolder: (a?.stayPrivate.byFolder ?? 0) + e.stayPrivate.byFolder, own: (a?.stayPrivate.own ?? 0) + e.stayPrivate.own },
    documents: [...(a?.documents ?? []), ...fresh], documentCount: (a?.documentCount ?? 0) + fresh.length + (e.documentCount - e.documents.length),
    publicCopies: (a?.publicCopies ?? 0) + e.publicCopies.length, allowed: (a?.allowed ?? true) && e.allowed,
  }
}

/** The effect in words (`project` as a prop: the confirmation is drawn outside the project's context): what becomes private or public, what stays, and which published documents lose a file. */
export function EffectSummary({ effect: e, asked, project: p }: { effect: EffectNumbers; asked?: Visibility; project: { to: (...parts: string[]) => string } }) {
  const lines: ReactNode[] = []
  if (e.toPublic) lines.push(<><strong className="font-medium text-foreground">{files(e.toPublic)} {e.toPublic === 1 ? 'becomes' : 'become'} public.</strong> Anyone with the address can open {e.toPublic === 1 ? 'it' : 'them'}, and public queries list {e.toPublic === 1 ? 'it' : 'them'}.</>)
  if (e.toPrivate) lines.push(<><strong className="font-medium text-foreground">{files(e.toPrivate)} {e.toPrivate === 1 ? 'becomes' : 'become'} private.</strong> The website and public queries no longer get {e.toPrivate === 1 ? 'it' : 'them'}. Copies that browsers already keep can stay there.</>)
  if (asked && e.already) lines.push(`${files(e.already)} ${e.already === 1 ? 'is' : 'are'} already ${asked}.`)
  if (e.stayPrivate.byFolder) lines.push(`${files(e.stayPrivate.byFolder)} ${e.stayPrivate.byFolder === 1 ? 'stays' : 'stay'} private because of ${e.stayPrivate.byFolder === 1 ? 'its' : 'their'} folder: move ${e.stayPrivate.byFolder === 1 ? 'it' : 'them'} out to publish.`)
  if (e.stayPrivate.own) lines.push(`${files(e.stayPrivate.own)} ${e.stayPrivate.own === 1 ? 'stays' : 'stay'} private: set to private on ${e.stayPrivate.own === 1 ? 'its' : 'their'} own.`)
  if (e.publicCopies) lines.push(`${files(e.publicCopies)} ${e.publicCopies === 1 ? 'is' : 'are'} also public in another dataset, so the address stays open.`)
  return (
    <div className="space-y-2 text-sm text-muted-foreground" data-testid="visibility-effect">
      {lines.map((l, i) => <p key={i}>{l}</p>)}
      {e.documentCount > 0 && (
        <div className="space-y-1.5">
          <p className="text-amber-800 dark:text-amber-300">{e.documentCount === 1 ? '1 published document loses' : `${e.documentCount.toLocaleString()} published documents lose`} a file on the website:</p>
          <ul className="max-h-40 divide-y overflow-y-auto rounded-md border text-left" aria-label="Published documents that lose a file">
            {e.documents.map((d) => <li key={d.id}><RouterLink to={p.to('content', d.type, d.id)} target="_blank" className="block truncate px-3 py-1.5 text-foreground outline-none hover:bg-accent focus-visible:bg-accent">{d.title || d.id}</RouterLink></li>)}
            {e.documentCount > e.documents.length && <li className="px-3 py-1.5">and {(e.documentCount - e.documents.length).toLocaleString()} more</li>}
          </ul>
        </div>
      )}
    </div>
  )
}

/** The server's limit of files per bulk action (src/media/library.ts): larger selections go in batches, with progress. */
const BATCH = 500
export const NEEDS_PUBLISH = 'Making a file public is publishing it: it needs the permission to publish.'

/** "Make public" in a menu (a folder's, a selection's): without the permission to publish it stays there and says so. */
export function MakePublicItem({ disabled, onSelect, 'data-testid': testId }: { disabled?: boolean; onSelect: () => void; 'data-testid'?: string }) {
  const p = useProject()
  if (p.can('content:publish')) return <DropdownMenuItem disabled={disabled} onSelect={onSelect} data-testid={testId}><LockOpen />Make public</DropdownMenuItem>
  return (
    <DropdownMenuItem disabled className="flex-col items-start gap-0.5" data-testid={testId}>
      <span className="flex items-center gap-2"><LockOpen />Make public</span>
      <span className="pl-6 text-xs text-muted-foreground">Needs the permission to publish.</span>
    </DropdownMenuItem>
  )
}

/** The changes that decide who may open files. Each resolves to whether it was done. */
export function useVisibility() {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const m = useMemo(() => mediaApi(p.papi.base, p.ds), [p.papi.base, p.ds])
  const canOpen = p.can('content:publish')
  return useMemo(() => {
    /** One update of many files, in batches. `label` names the running toast. */
    const batches = async (ids: string[], change: { folder?: string; visibility?: Visibility }, dryRun: boolean, label: string) => {
      const progress = ids.length > BATCH ? toast.loading(`${label}…`) : undefined
      let effect: EffectNumbers | null = null
      const updated: string[] = []
      try {
        for (let i = 0; i < ids.length; i += BATCH) {
          const r = await m.bulk({ action: 'update', ids: ids.slice(i, i + BATCH), ...change, dryRun })
          updated.push(...(r.updated ?? []))
          if (r.effect) effect = added(effect, r.effect)
          if (progress !== undefined) toast.loading(`${label}: ${Math.min(i + BATCH, ids.length).toLocaleString()} of ${ids.length.toLocaleString()}…`, { id: progress })
        }
        return { effect, updated }
      } catch (e) {
        if (updated.length && !dryRun) toast.info(`Changed ${updated.length} of ${files(ids.length)} before the error`)
        throw e
      } finally { if (progress !== undefined) toast.dismiss(progress) }
    }
    const ask = (effect: EffectNumbers, title: string, confirmLabel: string, asked?: Visibility) =>
      confirmDialog({ title, description: <EffectSummary effect={effect} asked={asked} project={p} />, confirmLabel, testId: 'visibility-dialog', confirmTestId: 'visibility-confirm' })
    const refused = (e: EffectNumbers | null | undefined) => {
      if (!e || e.allowed) return false
      toast.error(`This would make ${files(e.toPublic)} public`, { description: NEEDS_PUBLISH })
      return true
    }
    const done = (message: string, to: Visibility, undo: () => Promise<unknown>) => {
      // Undo of "Make private" opens the files again, which only somebody who may publish can do.
      if (to === 'public' || canOpen) undoable(message, { undo: async () => { try { await undo() } finally { void invalidate() } } })
      else toast.success(message)
    }
    return {
      canOpen,
      /** What moving the files does, for the move's own dialog (folders.tsx). */
      planMove: async (ids: string[], folder: string) => (await batches(ids, { folder }, true, 'Checking the files')).effect,
      /** Asks when a move or a folder change makes files private or public; true: go on. */
      confirmChange: async (effect: EffectNumbers | null | undefined, title: string, confirmLabel: string) => !refused(effect) && (!changesAccess(effect) || ask(effect, title, confirmLabel)),
      /** Make private or Make public for one file or a selection: the numbers, one confirmation, Undo. */
      setFiles: async (ids: string[], to: Visibility, name?: string): Promise<boolean> => {
        try {
          const plan = await batches(ids, { visibility: to }, true, 'Checking the files')
          if (!plan.effect || refused(plan.effect)) return false
          const what = name ? `“${name}”` : files(ids.length)
          if (!plan.updated.length) { toast.info(`${name ? what : ids.length === 1 ? 'The file' : 'The files'} ${ids.length === 1 ? 'is' : 'are'} already ${to}`); return false }
          if (!(await ask(plan.effect, `Make ${what} ${to}?`, to === 'private' ? 'Make private' : 'Make public', to))) return false
          const r = await batches(ids, { visibility: to }, false, `Making ${files(ids.length)} ${to}`)
          const n = r.effect ? (to === 'private' ? r.effect.toPrivate : r.effect.toPublic) : 0
          done(n ? `${name ? what : files(n)} ${n === 1 ? 'is' : 'are'} ${to} now` : `Saved. ${name ? what : 'The files'} ${ids.length === 1 ? 'stays' : 'stay'} private because of the folder`, to,
            () => batches(r.updated, { visibility: to === 'private' ? 'public' : 'private' }, false, 'Undoing'))
          return true
        } catch (e) { toastError(e); return false } finally { void invalidate() }
      },
      setFolder: async (folder: AssetFolder, to: Visibility): Promise<boolean> => {
        try {
          const { effect } = await m.updateFolder(folder.id, { visibility: to, dryRun: true })
          if (refused(effect)) return false
          const quiet = !effect.toPrivate && !effect.toPublic && !effect.stayPrivate.own && !effect.stayPrivate.byFolder
          const description = <div className="space-y-2">
            <p>{to === 'private' ? 'Every file in it and in the folders below it is private, also the ones added later.' : 'Files added to it later are public, unless they are set to private.'}{quiet && folder.totalCount === 0 ? ' It is empty now.' : ''}</p>
            <EffectSummary effect={effect} asked={to} project={p} />
          </div>
          if (!(await confirmDialog({ title: `Make the folder “${folder.name}” ${to}?`, description, confirmLabel: to === 'private' ? 'Make private' : 'Make public', testId: 'visibility-dialog', confirmTestId: 'visibility-confirm' }))) return false
          const r = await m.updateFolder(folder.id, { visibility: to })
          const n = to === 'private' ? r.effect.toPrivate : r.effect.toPublic
          done(`“${folder.name}” is ${r.folder.visibility} now${n ? `, with ${files(n)}` : ''}`, to, () => m.updateFolder(folder.id, { visibility: to === 'private' ? 'public' : 'private' }))
          return true
        } catch (e) { toastError(e); return false } finally { void invalidate() }
      },
    }
  }, [m, canOpen]) // eslint-disable-line react-hooks/exhaustive-deps
}

// ---------------------------------------------------------------- the file page
/** The Visibility card of a file: its state, why, and the button that changes it (at once, not with Save). */
export function FileVisibility({ detail, canWrite, onNavigate }: { detail: AssetDetail; canWrite: boolean; onNavigate?: () => void }) {
  const p = useProject()
  const access = useVisibility()
  const [busy, setBusy] = useState(false)
  const a = detail.asset
  const name = a.title || a.originalFilename || a._id
  const closed = a.visibility === 'private'
  const by = a.ownVisibility !== 'private' ? a.privateBecauseOf : null
  const set = async (to: Visibility) => { setBusy(true); await access.setFiles([a._id], to, name); setBusy(false) }
  // A file of a private document is no library file: it is private as long as the document is.
  const follows = a.private ? detail.usage.documents[0] : undefined
  // In a private folder the file's own state changes nothing now, so the page offers no button that seems to.
  const changeable = canWrite && !a.private && !detail.replacedBy && !by
  return (
    <div className="space-y-3 text-sm" data-testid="file-visibility" data-visibility={a.visibility}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="flex items-center gap-1.5 font-medium">{closed && <Lock className="size-3.5 shrink-0" aria-hidden />}{closed ? 'Private' : 'Public'}</p>
          <p className="text-xs text-muted-foreground">
            {a.private ? (follows ? <>It follows the document <RouterLink className="text-primary hover:underline" to={p.to('content', follows.type, follows.id)} onClick={onNavigate}>{follows.title || follows.id}</RouterLink>.</> : 'It is stored outside the library and follows the document that uses it.')
              : by ? <>Because of the folder “{by.name}”. Move it to a public folder to publish it.</>
              : closed ? 'Only members and granted tokens open it. Its address answers 403 to everyone else.'
              : 'Anyone with the address can open it, and public queries list it.'}
          </p>
          {closed && a.ownVisibility === 'private' && a.privateBecauseOf && <p className="text-xs text-muted-foreground">The folder “{a.privateBecauseOf.name}” is private too.</p>}
          {detail.replacedBy && <p className="text-xs text-muted-foreground">An earlier version: change the file in use, its versions follow.</p>}
        </div>
        {changeable && (a.ownVisibility === 'private'
          ? <Button size="sm" variant="outline" className="shrink-0" disabled={busy || !access.canOpen} title={access.canOpen ? undefined : NEEDS_PUBLISH} onClick={() => void set('public')} data-testid="file-make-public"><LockOpen />Make public</Button>
          : <Button size="sm" variant="outline" className="shrink-0" disabled={busy} onClick={() => void set('private')} data-testid="file-make-private"><Lock />Make private</Button>)}
      </div>
      {closed && !!a.publicCopies?.length && <p className="rounded-md bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-300" data-testid="file-public-copy">The same file is public in {datasets(a.publicCopies)}, so its address stays open. Make it private there too.</p>}
      {changeable && a.ownVisibility === 'private' && !access.canOpen && <p className="text-xs text-muted-foreground">{NEEDS_PUBLISH}</p>}
    </div>
  )
}

// ---------------------------------------------------------------- publishing a page that uses private files
/**
 * TES-982: a page about to be published uses private files (the validation warning `asset_private`): the website would not
 * show them. Asks what to do; false: do not publish.
 */
export function usePrivateFilesCheck() {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  return async (warnings: readonly { code: string; received?: unknown }[]): Promise<boolean> => {
    const ids = [...new Set(warnings.filter((w) => w.code === 'asset_private' && typeof w.received === 'string').map((w) => String(w.received)))].slice(0, BATCH)
    if (!ids.length) return true
    const m = mediaApi(p.papi.base, p.ds)
    // Who may not change media still gets the warning, without the offer to open the files.
    const effect = p.can('assets:write') ? (await m.bulk({ action: 'update', ids, visibility: 'public', dryRun: true })).effect : undefined
    const opens = effect && effect.allowed ? effect.toPublic.length : 0
    const stuck = effect?.stayPrivate.byFolder ?? 0
    const choice = await choiceDialog({
      title: `${files(ids.length)} on this page ${ids.length === 1 ? 'is' : 'are'} private`,
      description: <div className="space-y-2">
        <p>The website does not show {ids.length === 1 ? 'it' : 'them'} until {ids.length === 1 ? 'it is' : 'they are'} public.</p>
        {stuck > 0 && <p>{files(stuck)} {stuck === 1 ? 'is' : 'are'} in a private folder. Move {stuck === 1 ? 'it' : 'them'} out of the folder in Media to publish {stuck === 1 ? 'it' : 'them'}.</p>}
        {effect && !effect.allowed && <p>{NEEDS_PUBLISH}</p>}
      </div>,
      choices: [{ value: 'keep', label: 'Publish anyway', primary: !opens }, ...(opens ? [{ value: 'open', label: 'Make public and publish', primary: true }] : [])],
    })
    if (choice === null) return false
    if (choice === 'open') { await m.bulk({ action: 'update', ids, visibility: 'public' }); void invalidate() }
    return true
  }
}
