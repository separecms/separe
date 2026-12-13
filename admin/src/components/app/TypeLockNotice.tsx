// TES-684: the notice of a locked document type, at the top of its documents' editor (and in the type's settings on the
// Schema screen, `variant="panel"`). Everyone reads why the documents are read-only; project admins get the control:
// Unlock… (for 1, 8 or 24 hours, or until locked again) on a locked type, Lock now during a temporary unlock, and Lock
// again when an admin unlocked a type the schema locks. Lock on a type nothing locks is LockTypeMenuItem (the type's
// menu on the Schema screen). The editor's read-only mode itself comes from `canWriteType` (lib/project.tsx), the same
// mode as a role that may not write the type.
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ChevronDown, Loader2, LockKeyhole, LockKeyholeOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useOptionalProject } from '@/lib/project'
import { UNLOCK_PRESETS, lockSourceText, lockedNow, typeLocksApi, typeLocksKey, unlockEndsAt, untilText } from '@/lib/type-locks'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'

export function TypeLockNotice({ type, title, variant = 'bar' }: { type: string; title?: string; variant?: 'bar' | 'panel' }) {
  const p = useOptionalProject()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const lock = p?.typeLock(type) ?? null
  if (!p || !p.moduleOn('type_locks')) return null // the module is off: nothing is locked, no control
  const admin = p.can('admin')
  const locked = lockedNow(lock)
  const until = unlockEndsAt(lock)
  // An admin unlocked a type its schema locks (no time limit): the schema's lock is not in effect.
  const overridden = !!lock && !locked && !until && lock.schema
  const name = title ?? type
  // TES-825: only while something is locked or unlocked for a while; Lock on a type nothing locks is in the type's menu
  // (LockTypeMenuItem).
  if (!locked && !until && !overridden) return null

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(true)
    try { await fn(); await qc.invalidateQueries({ queryKey: typeLocksKey(p.pid) }); toast.success(label) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const api = typeLocksApi(p.pid)
  const unlockFor = (ms: number) => run(`${name} is unlocked until ${untilText(new Date(Date.now() + ms).toISOString())}`, () => api.set(type, { locked: false, until: new Date(Date.now() + ms).toISOString() }))
  const unlock = () => run(`${name} is unlocked`, () => api.set(type, { locked: false }))
  // Locking again: back to the schema's lock when the schema locks the type, else the Studio's lock.
  const lockAgain = () => run(`${name} is locked`, () => (lock?.schema ? api.reset(type) : api.set(type, { locked: true })))

  const Icon = locked ? LockKeyhole : LockKeyholeOpen
  const text = locked
    ? <><span className="font-medium">This type is locked.</span> Documents cannot be edited. <span className="text-amber-900/80 dark:text-amber-200/80">{lock ? lockSourceText(lock) : 'Locked'}.</span></>
    : until
      ? <><span className="font-medium">Unlocked until {untilText(until)}</span>, then locked again.{lock?.override?.by?.label ? <span className="text-muted-foreground"> Unlocked by {lock.override.by.label}{lock.override.note ? ` (${lock.override.note})` : ''}.</span> : null}</>
      : overridden
        ? <><span className="font-medium">The schema locks this type</span>, but an admin unlocked it{lock?.override?.by?.label ? ` (${lock.override.by.label})` : ''}.</>
        : null
  const unlockMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" className="h-7 bg-background" disabled={busy} data-testid="type-unlock">
          {busy ? <Loader2 className="animate-spin" /> : <LockKeyholeOpen />}Unlock…<ChevronDown className="opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Make {name} editable</DropdownMenuLabel>
        {UNLOCK_PRESETS.map((u) => <DropdownMenuItem key={u.ms} onSelect={() => unlockFor(u.ms)} data-testid={`type-unlock-${u.ms / 3_600_000}h`}>{u.label}</DropdownMenuItem>)}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={unlock} data-testid="type-unlock-open">Until locked again</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
  return (
    <div role="status" data-testid="type-lock-notice" data-state={locked ? 'locked' : until ? 'unlocked-until' : overridden ? 'overridden' : 'unlocked'}
      className={cn('flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-xs',
        variant === 'bar' ? 'border-b px-3 py-2 sm:px-4' : 'rounded-md border px-3 py-2',
        locked ? 'bg-amber-50 text-amber-950 dark:bg-amber-950/40 dark:text-amber-100' : 'bg-muted/40 text-foreground')}>
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">{text}</p>
      {admin && (
        <div className="flex shrink-0 gap-1.5">
          {locked && unlockMenu}
          {(until || overridden) && <Button size="sm" variant="outline" className="h-7 bg-background" disabled={busy} onClick={lockAgain} data-testid="type-lock-again">{busy ? <Loader2 className="animate-spin" /> : <LockKeyhole />}Lock now</Button>}
        </div>
      )}
    </div>
  )
}

/** TES-825: Lock in a type's menu (the Schema screen) for project admins, on a type nothing locks. */
export function LockTypeMenuItem({ type, title }: { type: string; title?: string }) {
  const p = useOptionalProject()
  const qc = useQueryClient()
  if (!p || !p.moduleOn('type_locks') || !p.can('admin')) return null
  const lock = p.typeLock(type) ?? null
  if (lockedNow(lock) || unlockEndsAt(lock) || lock?.schema) return null
  const name = title ?? type
  const onLock = async () => {
    try {
      await typeLocksApi(p.pid).set(type, { locked: true })
      await qc.invalidateQueries({ queryKey: typeLocksKey(p.pid) })
      toast.success(`${name} is locked`, { description: 'Its documents are read-only for everyone, admins and agents included.' })
    } catch (e) { toastError(e) }
  }
  return <DropdownMenuItem onSelect={() => void onLock()} data-testid="type-lock"><LockKeyhole />Lock the type</DropdownMenuItem>
}
