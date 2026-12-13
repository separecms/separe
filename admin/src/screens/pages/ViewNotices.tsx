// C14, TES-527: what the database and the desk pane show above a view's rows: the parts of a saved view that no longer
// fit the schema, and the unsaved changes with Reset and Save (TES-825: items of the open view's ⋯ in its tab). A module of their own, so the desk pane does not load the
// full-width database (Database.tsx) to show them.
import { AlertTriangle, Loader2, Save, Undo2, UserRound } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import type { ViewState } from './viewState'

/** Parts of a saved view that no longer fit the schema (a removed field), left out by the server. */
export function Warnings({ warnings }: { warnings?: string[] }) {
  if (!warnings?.length) return null
  return (
    <p className="flex shrink-0 items-start gap-2 border-b bg-amber-500/10 px-4 py-2 text-xs text-amber-900 dark:text-amber-200" data-testid="view-warnings">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />Parts of this view no longer fit the schema and are left out: {warnings.join('; ')}
    </p>
  )
}

/**
 * Unsaved changes of the open view, as the first items of its tab's ⋯ menu (TES-825): Save view with write access,
 * Save for me (TES-487) and Reset. The tab says "Edited" meanwhile.
 */
export function UnsavedItems({ s, invalid }: { s: ViewState; invalid: boolean }) {
  const { view, busy, canKeep } = s
  if (!view || !s.dirty) return null
  return (
    <>
      <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Unsaved changes</DropdownMenuLabel>
      {canKeep(view) && <DropdownMenuItem onSelect={s.save} disabled={busy === 'save' || invalid} data-testid="view-save">{busy === 'save' ? <Loader2 className="animate-spin" /> : <Save />}Save view</DropdownMenuItem>}
      {/* TES-487: anyone can keep the changes as a personal view; shared views need write access. */}
      {!view.personal && <DropdownMenuItem onSelect={s.saveForMe} disabled={busy === 'mine' || invalid} data-testid="view-save-mine">{busy === 'mine' ? <Loader2 className="animate-spin" /> : <UserRound />}Save for me</DropdownMenuItem>}
      <DropdownMenuItem onSelect={s.reset} data-testid="view-reset"><Undo2 />Reset changes</DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  )
}
